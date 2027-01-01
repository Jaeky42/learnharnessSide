"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { CrosshairIcon, MaximizeIcon, MinusIcon, PlusIcon, ScissorsIcon } from "lucide-react"; // FORK (multi-session topics)
import { cn } from "@/lib/utils";
import { fitGraphView, fitZoomFor, zoomedGraphView, type Viewport } from "@/components/pan-zoom";
import { usePinchZoom } from "@/components/phone/use-pinch-zoom";
import {
	blockLayout,
	chartMeasure,
	edgePathD,
	HEAD_H,
	HEAD_W,
	NODE_W_MIN,
	STROKE_W,
	type LabelMeasure,
	type LayoutNode,
	type PlanLayout,
} from "@/components/plan-layout";
import type { PlanBlockData, PlanNodeStatus, PlanTree, PluginSurfaceTarget, topicNavigation } from "@/src/core";
import { derivedNodeStatus, derivePlanStatuses } from "@/src/core";
import { useIsPhone } from "@/components/phone/use-phone";
import {
	arrowTargetUnitId,
	branchFocusView,
	resolveTopicNavigation,
	TopicChoicesList,
	topicChoiceAction,
	topicNodeAriaLabel,
	TopicUnitPreview,
	TopicViewBar,
} from "@/components/topic-choices";
import { Hint } from "@/components/ui/hint";
import { useAppearance } from "@/components/settings/appearance";
import { InteractionLayerOwner } from "./interaction-layers";
import { PageSurfaceFrame, usePageSurfaceLayer } from "./page-surface-frame";
import { createDockablePageWidget, PageWidgetPin, useWidgetDocked, type DockablePageWidget } from "./dockable-page-widget";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { NATIVE_PLAN_IDENTITY } from "./session-plan-opening";

/**
 * PLAN BLOCKS — the plan lives in the chat (wave 4): persisted
 * `data-plan-block` parts render as DAG blocks in the transcript flow, and
 * the right sidebar is retired.
 *
 * - kind "full": the whole DAG, BORDERLESS — no wrapping chrome, the SVG
 *   scales to the full column width (viewBox = layout extent + GRAPH_PAD,
 *   so strokes/glow never clip), natural height, labels capped at the
 *   chat's reading size (textCap: fills the column, never oversizes text).
 * - Clicking opens the full plan in a session-scoped focus overlay
 *   (absolute inside the session area, below the drag bar — chrome-melt
 *   wave, 2026-09-19; was a fixed inset-0 full-screen popup) —
 *   the LIVE plan: the latest tree from the transcript with statuses
 *   derived at click time (contracts/plan.ts derivePlanStatuses). Blocks
 *   are frozen snapshots rendered exactly as carried (never re-derived);
 *   the popup is the live view (user decision, 2026-09).
 *
 * Hand-built SVG everywhere (user decision): placement runs on dagre
 * (mermaid's engine) in components/plan-layout.ts; the skin is ours — no
 * coupling to the graph stream's internals. Box sizes come from the real
 * label text measured in the real font (usePlanLayout below, #671). Pan/zoom
 * in the popup is harvested from the retired tree panel's graph (fit-floor
 * semantics: fully zoomed out IS the fit; panning locks at the floor).
 */

// ─── Measuring the labels (#671) ──────────────────────────────────────────────

/** The label type every plan view draws its titles in. Width-relevant
 *  classes only (size + weight) — the probe measures with exactly these.
 *  font-medium is the HEAVIEST weight any status draws (the current node,
 *  TEXT.current below), so every box fits its text at any status and the
 *  layout never shifts when the current step moves (owner, #671 design). */
const LABEL_TYPE = "text-xs";
const PROBE_TYPE = `${LABEL_TYPE} font-medium`;
/** A fixed sample for size/visibility changes. It cannot represent every
 *  title's glyphs: font settings and completed font loads also invalidate
 *  measurement, even when this sample keeps exactly the same dimensions. */
const SENTINEL_TEXT = "Hamburgefonstiv 0123 漢字";

/** The hidden probe a diagram carries in a fixed-size sibling SVG. It
 *  inherits the same reading font (including subtree --font-prose overrides)
 *  without inheriting the diagram's changing viewBox scale:
 *  - sentinel: fixed text the ResizeObserver watches;
 *  - measurer: SVG <text> whose width answers `width(line)`;
 *  - breaker: HTML block where the browser's own line breaker lays out each
 *    title, answering `lines(title)`. */
interface PlanProbe {
	sentinel: RefObject<SVGTextElement | null>;
	measurer: RefObject<SVGTextElement | null>;
	breaker: RefObject<HTMLDivElement | null>;
}

/** Keep this outside the drawing's viewBox and any pan/zoom transform.
 * It shares the reading-font cascade and display:none ancestors. */
export function PlanLayoutProbe({ probe }: { probe: PlanProbe }) {
	return (
		<svg aria-hidden="true" visibility="hidden" data-plan-probe="" width={1} height={1}
			className="pointer-events-none absolute top-0 left-0 overflow-hidden"
			style={{ fontFamily: "var(--font-prose)" }}
		>
			<text ref={probe.sentinel} className={PROBE_TYPE}>{SENTINEL_TEXT}</text>
			<text ref={probe.measurer} className={PROBE_TYPE} />
			<foreignObject width={1} height={1} overflow="visible">
				<div
					ref={probe.breaker}
					className={PROBE_TYPE}
					style={{ width: "max-content", whiteSpace: "normal", overflowWrap: "normal", wordBreak: "normal", hyphens: "none" }}
				/>
			</foreignObject>
		</svg>
	);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const HANGUL = /\p{Script=Hangul}/u;

/** The lines the browser itself broke `title` into, read back from where
 *  each grapheme landed: a grapheme on a new row starts a new line. The
 *  breaker never splits words or hyphenates (CSS on the element), so this
 *  is the browser's word-level line breaking, every script's rules
 *  included. */
function browserLines(box: HTMLDivElement, title: string, maxWidth: number): string[] {
	box.style.maxWidth = `${maxWidth}px`;
	// Korean separates words with spaces, but browsers break Hangul between
	// any two syllables by default; keep-all keeps its words whole. Chinese
	// and Japanese have no spaces and break between characters by their own
	// rules, so they keep the default.
	box.style.wordBreak = HANGUL.test(title) ? "keep-all" : "normal";
	box.textContent = title;
	const text = box.firstChild;
	if (!text) return [""];
	const range = document.createRange();
	const lines: string[] = [];
	let line = "";
	let top: number | null = null;
	for (const { segment, index } of graphemes.segment(title)) {
		range.setStart(text, index);
		range.setEnd(text, index + segment.length);
		const rect = [...range.getClientRects()].find((r) => r.width > 0);
		if (rect && top !== null && Math.abs(rect.top - top) > rect.height / 2) {
			lines.push(line.trim());
			line = "";
		}
		if (rect) top = rect.top;
		line += segment;
	}
	lines.push(line.trim());
	const kept = lines.filter((l) => l !== "");
	return kept.length > 0 ? kept : [""];
}

/** The real-font measure: the breaker answers line breaks, the SVG
 *  measurer answers widths (PROBE_TYPE on both). Answers are cached per
 *  measure — a new measure is made whenever the font may have changed. */
function probeMeasure(el: SVGTextElement, box: HTMLDivElement): LabelMeasure {
	const widths = new Map<string, number>();
	const breaks = new Map<string, string[]>();
	return {
		fontSize: parseFloat(getComputedStyle(el).fontSize),
		width(text) {
			let w = widths.get(text);
			if (w === undefined) {
				el.textContent = text;
				w = el.getComputedTextLength();
				widths.set(text, w);
			}
			return w;
		},
		lines(title, maxWidth) {
			const key = `${maxWidth}\n${title}`;
			let lines = breaks.get(key);
			if (lines === undefined) {
				lines = browserLines(box, title, maxWidth);
				breaks.set(key, lines);
			}
			return lines;
		},
	};
}

/** Stable empties for "no plan yet" (the layout keys on identity). */
const NO_NODES: readonly LayoutNode[] = [];
const NO_EDGES: ReadonlyArray<{ from: string; to: string }> = [];

/**
 * One plan's layout, measured in the real font (null plan = empty layout).
 * Pass the result to the PlanDiagram that draws this plan.
 *
 * - Server render and the first client render lay out with `chartMeasure`
 *   (the Source Sans estimate), so the server HTML and hydration agree.
 * - Right after mount (layout effect, before paint) the real labels are
 *   measured and the layout is replaced.
 * - Reading-font changes and completed font loads invalidate measurement
 *   directly: a font can change a title without changing the sentinel.
 *   The scheduled frame reads AFTER the Appearance provider's layout
 *   effect applies the font variables (its effect runs after ours).
 * - A ResizeObserver covers changes to the sentinel's actual font metrics
 *   and hidden-to-visible transitions. The sentinel is never rewritten and
 *   its SVG is not scaled by the diagram's viewBox, so measuring and width
 *   drags don't retrigger it.
 *
 * Does NOT measure while the diagram has no layout box (an ancestor with
 * display:none reads 0 widths); the chart layout stays until it shows.
 */
export function usePlanLayout(plan: { nodes: readonly LayoutNode[]; edges: ReadonlyArray<{ from: string; to: string }> } | null) {
	// Canonical reads can recreate the same plan, and status changes do not
	// move its boxes. Key the chart and real-font probe on ordered geometry
	// inputs, not the identities of the record's arrays or view objects.
	const geometryKey = plan?.nodes.length ? JSON.stringify([
		plan.nodes.map(({ id, title }) => ({ id, title })),
		plan.edges.map(({ from, to }) => ({ from, to })),
	]) : "";
	const [nodes, edges] = useMemo((): readonly [readonly LayoutNode[], ReadonlyArray<{ from: string; to: string }>] => (
		geometryKey ? JSON.parse(geometryKey) : [NO_NODES, NO_EDGES]
	), [geometryKey]);
	const { appearance: { fontFamily } } = useAppearance();
	const sentinel = useRef<SVGTextElement>(null);
	const measurer = useRef<SVGTextElement>(null);
	const breaker = useRef<HTMLDivElement>(null);
	const chart = useMemo(() => blockLayout(nodes, edges, chartMeasure), [nodes, edges]);
	const [measured, setMeasured] = useState<{ nodes: typeof nodes; edges: typeof edges; layout: PlanLayout } | null>(null);
	useLayoutEffect(() => {
		const watch = sentinel.current;
		const el = measurer.current;
		const box = breaker.current;
		if (nodes.length === 0 || !watch || !el || !box || typeof el.getComputedTextLength !== "function") return;
		const measure = () => {
			if (watch.getComputedTextLength() === 0) return; // not rendered yet
			setMeasured({ nodes, edges, layout: blockLayout(nodes, edges, probeMeasure(el, box)) });
		};
		measure();
		const remeasure = () => flushSync(measure);
		const frame = requestAnimationFrame(remeasure);
		// A loaded subset may affect only glyphs absent from SENTINEL_TEXT.
		// Do not gate these notifications on the sentinel's dimensions.
		const fonts = document.fonts;
		fonts?.addEventListener("loadingdone", remeasure);
		let active = true;
		void fonts?.ready.then(() => { if (active) remeasure(); });
		let observer: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			let seen = watch.getBBox();
			observer = new ResizeObserver(() => {
				const now = watch.getBBox();
				if (now.width === seen.width && now.height === seen.height) return;
				seen = now;
				remeasure();
			});
			observer.observe(watch);
		}
		return () => {
			active = false;
			cancelAnimationFrame(frame);
			fonts?.removeEventListener("loadingdone", remeasure);
			observer?.disconnect();
		};
	}, [nodes, edges, fontFamily]);
	const layout = measured && measured.nodes === nodes && measured.edges === edges ? measured.layout : chart;
	const probe: PlanProbe = { sentinel, measurer, breaker };
	return { layout, probe };
}

/** SVG-unit padding around the layout extent: strokes are centered on the
 *  geometry (half bleeds outside the extent) and the glow halo reaches −4 —
 *  without this pad the outermost node borders clip at the svg edge. */
export const GRAPH_PAD = 8;
/** The current node's yellow glow: a fill blurred so it bleeds over the
 *  node's edges (owner). A Gaussian's visible spread is ≈3σ, so the glow
 *  reaches GLOW_MARGIN + 3·GLOW_BLUR past the node — any surface that
 *  shows the glow must pad its viewBox by GLOW_REACH or the blur clips
 *  at the frame edge (owner: extend the container padding to fit it). */
export const GLOW_MARGIN = 8;
export const GLOW_BLUR = 5;
export const GLOW_REACH = GLOW_MARGIN + 3 * GLOW_BLUR;

// ─── The owner's arrowhead (plan-graph round 5) ──────────────────────────────

/** Baked from arrowhead_1.svg (the CM/MJX long-arrow head), transform chain
 *  collapsed: viewBox 0 0 50.2 104, tip at (50.2, 52), notch mouth at
 *  x 27.2 with a 9.6-tall opening — at full height 104 the tail opening
 *  is ≈10, per the owner's spec. Solid strong-ink fill, no padding. */
export const ARROW_HEAD = "M48,55.2C49.4,54.6 50.2,53.4 50.2,52C50.2,50.6 49.4,49.4 48,48.8C38.2,45.6 29.2,38.8 21,28.4C15.2,21.4 11.4,13.2 9.6,3.8C9,1.2 7.4,0 4.8,0C1.6,0 0,1.6 0,5L0.2,5.6C3.6,23 12.6,36.8 27.2,47.2L27.2,56.8C12.6,67.2 3.6,81 0.2,98.4L0,99C0,102.4 1.6,104 4.8,104C7.4,104 9,102.8 9.6,100.2C11.4,90.8 15.2,82.6 21,75.6C29.2,65.2 38.2,58.4 48,55.2Z";

// ─── Status styling (the retired panel's color language, unchanged) ──────────

// The simple look (owner, plan-graph round 4): rectangular boxes,
// outlines/arrows/text in the strong line ink (white in dark, the
// foreground in light); no fill on visited, today's gray look on upcoming,
// and the current node carries a faint yellow glow (a blurred yellow fill
// bleeding over the edges). The IN-CHAT block is monochrome instead — no
// status language; the popup/window show the progression.
const BOX: Record<PlanNodeStatus, string> = {
	// 50%-opacity app background instead of true transparency: a routed
	// edge passing behind the box composites UNDER the fill — dimmed to
	// half, not shown straight through (owner, round 9).
	visited: "fill-background/50 stroke-line-strong",
	current: "fill-background/50 stroke-line-strong",
	// The grayed-out not-yet-visited look stays as-is (owner).
	upcoming: "fill-card stroke-border",
};
// Every label's size + weight must stay within PROBE_TYPE (the probe
// measures the heaviest of them), or boxes stop fitting their text.
const TEXT: Record<PlanNodeStatus, string> = {
	visited: `fill-line-strong ${LABEL_TYPE}`,
	current: `fill-line-strong ${LABEL_TYPE} font-medium`,
	upcoming: `fill-muted-foreground/80 ${LABEL_TYPE}`,
};
// The in-chat block speaks the dock language now (owner, plan-hug
// round 2026-10-07): boxes in the lighter background variant like
// the composer/dock shells — but the outlines STAY the strong line ink,
// white in dark (owner follow-up: the gray fill is good, white box edges).
const MONO_BOX = "fill-card stroke-line-strong";
const MONO_TEXT = `fill-foreground ${LABEL_TYPE}`;

/** The diagram itself: positioned nodes + bezier edges, drawn from the
 *  layout usePlanLayout hands it (`plan`) — every input is data, so SSR
 *  render tests pin the whole thing. The root sets font-family
 *  var(--font-prose): node titles render in the READING font, not the mono
 *  UI font (owner, 2026-09-26) — and the runtime var rides the Appearance
 *  reading-font override (the utility can't: @theme inline bakes literals —
 *  the --font-title trap). Its hidden sibling probe uses the same token. */
export function PlanDiagram({
	layout,
	nodes,
	edges,
	statusOf,
	glowId,
	markerId,
	viewBoxOverride,
	pad: padUnits,
	textCap,
	naturalSize,
	monochrome,
	fill,
	nodeLink,
	onNodeClick,
	onTopicNodeClick,
	onTopicNodeKeyDown,
	topicNodeLabel,
	selectedNodeId,
	focusableNodeId,
	disabledNodeIds,
}: {
	/** usePlanLayout's result for these same nodes + edges. */
	layout: PlanLayout;
	nodes: readonly LayoutNode[];
	edges: ReadonlyArray<{ from: string; to: string }>;
	statusOf: (id: string) => PlanNodeStatus;
	glowId?: string | null;
	markerId: string;
	/** A windowed viewBox (the plan window) instead of the full extent. */
	viewBoxOverride?: string;
	/** Pads the viewBox by this many svg units so centered strokes and the
	 *  glow halo never clip at the extent edges (full-extent renders only). */
	pad?: number;
	/** The largest on-screen label size (px): the diagram fills its column
	 *  but never scales labels past this. Callers pass the chat's reading
	 *  size (Appearance proseFontSize), so plan text never outgrows prose. */
	textCap?: number;
	/** Renders at the viewBox width in px (1 svg unit = 1 px at zoom 1) —
	 *  the popup's transform math depends on it; w-full inside the popup's
	 *  shrink-to-fit wrapper resolved to the popup width and broke fit. */
	naturalSize?: boolean;
	/** The in-chat block's mode: every node in the strong line ink (stroke
	 *  and text, no glow) — statuses never show in the transcript (owner). */
	monochrome?: boolean;
	/** Meet-fits the diagram inside a fixed box (h-full w-full — the svg's
	 *  default preserveAspectRatio centers + contains the viewBox): the
	 *  dock band's marginalia mode, where the diagram must fit BOTH the
	 *  flank's width and the band's height rather than run width-first. */
	fill?: boolean;
	/** Only the live popup provides navigation; frozen plan blocks stay diagrams. */
	nodeLink?: (id: string) => { href: string; label: string } | undefined;
	onNodeClick?: (href: string, event: React.MouseEvent<Element>) => void;
	// FORK (multi-session topics): interactive unit nodes in the full-topic DAG tab.
	onTopicNodeClick?: (nodeId: string) => void;
	onTopicNodeKeyDown?: (nodeId: string, event: React.KeyboardEvent<SVGGElement>) => void;
	topicNodeLabel?: (nodeId: string) => string;
	selectedNodeId?: string | null;
	focusableNodeId?: string | null;
	disabledNodeIds?: ReadonlySet<string>;
}) {
	// Pad only the full-extent render — the plan window's override viewBox is
	// a deliberate viewport crop, and the popup keeps its own fit margins.
	const pad = viewBoxOverride ? 0 : (padUnits ?? 0);
	const w = Math.max(layout.width, 1);
	const h = Math.max(layout.height, 1);
	const vbW = w + 2 * pad;
	const vbH = h + 2 * pad;
	// The origin rides the ink extent (owner, 2026-10-10): an arrow
	// bulging past zero shifts the viewBox with it instead of clipping.
	// Zero-origin plans (the ordinary case) render exactly as before.
	const ox = viewBoxOverride ? 0 : (layout.originX ?? 0);
	const oy = viewBoxOverride ? 0 : (layout.originY ?? 0);
	return (
		<svg
			viewBox={viewBoxOverride ?? `${ox - pad} ${oy - pad} ${vbW} ${vbH}`}
			className={`block ${fill ? "h-full w-full" : `h-auto${naturalSize ? "" : " w-full"}`}${textCap ? " mx-auto" : ""}`}
			style={{
				// The READING font (owner, 2026-09-26) — the same runtime token
				// consumed by font-prose, so Appearance changes reach SVG text.
				fontFamily: "var(--font-prose)",
				...(textCap
					? { maxWidth: `${Math.round(((vbW * textCap) / layout.fontSize) * 100) / 100}px` }
					: naturalSize
						? { width: `${vbW}px` }
						: {}),
			}}
			role={nodeLink || onTopicNodeClick ? "group" : "img"}
			aria-label="Plan diagram"
		>
			<defs>
				<marker
					id={markerId}
					viewBox="0 0 50.2 104"
					refX={27.2}
					refY={52}
					markerWidth={HEAD_W}
					markerHeight={HEAD_H}
					markerUnits="userSpaceOnUse"
					orient="auto"
				>
					{/* The owner's arrowhead. The mouth (x 27.2) sits at refX so the
					    line ends AT the notch — the tip beyond it is solid fill. */}
					<path d={ARROW_HEAD} className="fill-line-strong" />
				</marker>
				{/* Same head, grayed — arrows into not-yet-visited nodes are
				    grayed out like the nodes themselves (owner, round 6). */}
				<marker
					id={`${markerId}-dim`}
					viewBox="0 0 50.2 104"
					refX={27.2}
					refY={52}
					markerWidth={HEAD_W}
					markerHeight={HEAD_H}
					markerUnits="userSpaceOnUse"
					orient="auto"
				>
					<path d={ARROW_HEAD} className="fill-border" />
				</marker>
				{/* The current node's highlight: a faint yellow fill BLURRED so it
				    bleeds out over the node's edges (owner). Generous filter region
				    so the blur never clips at its own bounds. */}
				<filter id={`${markerId}-glow`} x="-60%" y="-60%" width="220%" height="220%">
					<feGaussianBlur stdDeviation={GLOW_BLUR} />
				</filter>
			</defs>
			{edges.map((e) => {
				// Dagre's route for this edge: border-intersected waypoints —
				// the line leaves/enters nodes on whatever side dagre chose
				// (mermaid's drawing, owner round 11). Unroutable edges
				// (dangling endpoints) draw nothing.
				const pts = layout.edgePts.get(`${e.from}->${e.to}`);
				if (!pts) return null;
				// The target's box — drives the docking gap + entry-angle clamp.
				const tx = layout.x.get(e.to);
				const ty = layout.y.get(e.to);
				const target =
					tx !== undefined && ty !== undefined
						? { x: tx, y: ty, w: layout.nodeW.get(e.to) ?? NODE_W_MIN, h: layout.nodeH.get(e.to) ?? 0 }
						: undefined;
				// An arrow is white only when BOTH its ends are white (owner,
				// 2026-09-26): origin AND terminal covered — a gray box's outgoing
				// arrows stay gray even when they point into covered territory
				// (supersedes round 6's target-only rule); the in-chat block
				// stays all-white.
				const dim =
					!monochrome &&
					(statusOf(e.from) === "upcoming" || statusOf(e.to) === "upcoming");
				return (
					<path
						key={`${e.from}->${e.to}`}
						d={edgePathD(pts, target)}
						className={dim ? "fill-none stroke-border" : "fill-none stroke-line-strong"}
						strokeWidth={STROKE_W}
						markerEnd={`url(#${markerId}${dim ? "-dim" : ""})`}
					/>
				);
			})}
			{nodes.map((n) => {
				const status = statusOf(n.id);
				const glow = n.id === glowId && !monochrome;
				const lines = layout.lines.get(n.id) ?? [n.title];
				// The box hugs its measured, wrapped lines; text centers in it
				// both ways — each line's middle sits on its own row's middle
				// (dominant-baseline central), so no font-specific baseline
				// offset is needed.
				const h = layout.nodeH.get(n.id) ?? 0;
				const w = layout.nodeW.get(n.id) ?? NODE_W_MIN;
				const y0 = (h - lines.length * layout.lineH) / 2 + layout.lineH / 2;
				const link = nodeLink?.(n.id);
				const isDisabled = Boolean(!link && onTopicNodeClick && disabledNodeIds?.has(n.id));
				const isSelected = Boolean(onTopicNodeClick && selectedNodeId !== undefined && selectedNodeId === n.id);
				const nodeAriaLabel = topicNodeLabel?.(n.id) ?? n.title;
				const rovingTabIndex = focusableNodeId !== undefined ? (focusableNodeId === n.id ? 0 : -1) : 0;
				const clickableProps = !link && onTopicNodeClick
					? isDisabled
						? {
								role: "button" as const,
								"aria-disabled": true,
								"aria-pressed": selectedNodeId !== undefined ? isSelected : undefined,
								"aria-label": nodeAriaLabel,
								className: "cursor-default opacity-60",
							}
						: {
								"data-plan-clickable": "true",
								role: "button" as const,
								tabIndex: rovingTabIndex,
								"aria-pressed": selectedNodeId !== undefined ? isSelected : undefined,
								"aria-label": nodeAriaLabel,
								className: "cursor-pointer outline-none focus-visible:[&>rect:first-of-type]:stroke-ring focus-visible:[&>rect:first-of-type]:stroke-2",
								onClick: (e: React.MouseEvent<SVGGElement>) => {
									e.stopPropagation();
									onTopicNodeClick(n.id);
								},
								onKeyDown: (e: React.KeyboardEvent<SVGGElement>) => {
									onTopicNodeKeyDown?.(n.id, e);
									if (e.defaultPrevented) return;
									if (e.key === "Enter" || e.key === " ") {
										e.preventDefault();
										e.stopPropagation();
										onTopicNodeClick(n.id);
									}
								},
							}
					: undefined;
				const node = (
					<g
						key={n.id}
						transform={`translate(${layout.x.get(n.id) ?? 0}, ${layout.y.get(n.id) ?? 0})`}
						data-testid={`plan-node-${n.id}`}
						data-status={status}
						data-selected={isSelected ? "true" : undefined}
						{...clickableProps}
					>
						{/* Rectangular — no corner rounding (owner). */}
						<rect
							width={w}
							height={h}
							className={cn(monochrome ? MONO_BOX : BOX[status], link && "transition-colors group-hover/plan-node:fill-accent group-focus-visible/plan-node:stroke-ring group-focus-visible/plan-node:stroke-2")}
							strokeWidth={STROKE_W}
						/>
						{isSelected && (
							<rect
								x={-3}
								y={-3}
								width={w + 6}
								height={h + 6}
								className="pointer-events-none fill-none stroke-primary"
								strokeWidth={2}
							/>
						)}
						{glow && (
							// The current node's highlight: faint yellow, blurred so it
							// bleeds over the edges — static, no pulse (owner, round 6).
							// Paints ABOVE the box fill (owner, round 10): the round-9
							// background fill no longer dims the glow inside the box,
							// while edges behind the box still dim under that fill.
							<rect
								x={-GLOW_MARGIN}
								y={-GLOW_MARGIN}
								width={w + 2 * GLOW_MARGIN}
								height={h + 2 * GLOW_MARGIN}
								className="fill-yellow-400/25"
								filter={`url(#${markerId}-glow)`}
							/>
						)}
						{lines.map((line, i) => (
							<text
								key={i}
								x={w / 2}
								y={y0 + i * layout.lineH}
								textAnchor="middle"
								dominantBaseline="central"
								className={monochrome ? MONO_TEXT : TEXT[status]}
							>
								{line}
							</text>
						))}
					</g>
				);
				return link ? <a key={n.id} href={link.href} aria-label={`${n.title}: ${link.label}`} className="group/plan-node cursor-pointer"
					onClick={event => onNodeClick?.(link.href, event)}>{node}</a> : node;
			})}
		</svg>
	);
}

// ─── The transcript block ─────────────────────────────────────────────────────

/**
 * A persisted plan-block part, rendered as carried (snapshot statuses,
 * never re-derived): borderless and column-filling, it opens the live plan
 * popup. Full-only by design since the 2026-09-11 pivot (the neighborhood
 * fragments are retired — position derives live in the popup and the
 * future DAG window).
 */
export function PlanBlock({ data, onOpen }: { data: PlanBlockData; onOpen: () => void }) {
	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const statusMap = useMemo(() => new Map(data.nodes.map((n) => [n.id, n.status] as const)), [data]);
	const statusOf = (id: string): PlanNodeStatus => statusMap.get(id) ?? "upcoming";
	const plan = usePlanLayout(data);
	const { appearance } = useAppearance();
	return (
		<Hint label="Open the full plan" side="bottom">
<button
			type="button"
			data-testid="plan-block-full"
			aria-label="Open the full plan"
			onClick={onOpen}
			className="block w-full text-left"
		>
			{/* pad keeps centered strokes + the glow halo inside the frame; the
		    cap keeps node text at or below chat prose size while still filling
		    the column when it can (owner, plan-graph refinement round 1). */}
		<PlanDiagram
			layout={plan.layout}
			nodes={data.nodes}
			edges={data.edges}
			statusOf={statusOf}
			markerId={markerId}
			pad={GRAPH_PAD}
			textCap={appearance.proseFontSize}
			monochrome
		/>
		<PlanLayoutProbe probe={plan.probe} />
		</button>
</Hint>
	);
}

// ─── The live plan popup ──────────────────────────────────────────────────────

/** Minimal structural message slice (same trick as phases.ts). */
export interface PopupMessage {
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown }>;
}

/** The latest plan tree in the transcript (latest tool-plan_ output). */
export function latestTree(messages: readonly PopupMessage[]): PlanTree | null {
	for (let m = messages.length - 1; m >= 0; m--) {
		const parts = messages[m]?.parts;
		if (!parts) continue;
		for (let p = parts.length - 1; p >= 0; p--) {
			const part = parts[p]!;
			if (!part.type.startsWith("tool-plan_") || part.state !== "output-available") continue;
			const output = part.output as { tree?: PlanTree } | undefined;
			if (output?.tree && Array.isArray(output.tree.nodes)) return output.tree;
		}
	}
	return null;
}

/** The popup shows the glow, so its frame pads by the glow's reach —
 *  the in-chat block (monochrome, no glow) stays tight at GRAPH_PAD. */
const POPUP_PAD = GLOW_REACH;

// The pan/zoom math now lives in components/pan-zoom.ts (shared with the
// mermaid focus overlay since the session-overlay wave, 2026-09-19) — same
// fit-floor semantics: fully zoomed out IS the fit, panning locks at the
// floor, zoom ceiling 4× for reading node titles closely.

// FORK (multi-session topics): configuration for the Full-topic unit DAG tab inside PlanPopup.
export interface TopicMapPopupConfig {
	title: string;
	tree: PlanTree;
	currentUnitId: string | null;
	statusOf: (unitId: string) => PlanNodeStatus;
	unitSessions: Readonly<Record<string, string>>;
	onSelectUnit: (unitId: string, intent?: "open") => void;
	advancingUnitId?: string | null;
	navigation?: ReturnType<typeof topicNavigation>;
	selectedUnitId?: string | null;
	busy?: boolean;
}

/**
 * The full plan, live: latest tree + statuses derived at click time. Esc
 * or the X closes it; drag pans, wheel zooms to the cursor,
 * the zoom floor is the fit (panning locks at it — nothing to move).
 *
 * SESSION-SCOPED since the chrome-melt wave (2026-09-19): it mounts
 * ABSOLUTE inside the chat page's session-area div (chat.tsx) — below the
 * 60px drag bar, right of the sidebar — instead of a fixed inset-0 overlay.
 * The top bar stays sharp and draggable, and the X can never land in drag
 * territory. Surface 80% + blur (owner decision): the transcript ghosts
 * through while the focus owns the session area.
 */
interface PlanPopupProps {
	messages: readonly PopupMessage[];
	onClose: () => void;
	nodeLink?: (id: string) => { href: string; label: string } | undefined;
	onFollowNode?: (href: string, docked: boolean) => void;
	// FORK (multi-session topics)
	treeOverride?: PlanTree | null;
	topic?: TopicMapPopupConfig;
	initialView?: "session" | "topic";
	viewRequest?: number;
	onSplitRemaining?: () => void;
	splitLabel?: string;
	splitReason?: string;
	splitting?: boolean;
}

/** A stable portal lets the host move the live React diagram without
 * restarting its measurement, pointer handling, or pan/zoom state. */
export function SessionPlanPopup({ pageTarget, onDockChange, restored = false, ...props }: PlanPopupProps & {
	pageTarget: PluginSurfaceTarget;
	restored?: boolean;
	onDockChange(docked: boolean): void;
}) {
	const { onClose } = props;
	const [mount, setMount] = useState<{ target: HTMLElement; dock?: DockablePageWidget }>();
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(pageTarget);
		const original = boundary?.stack?.querySelector<HTMLElement>("[data-session-surface-mounts]");
		if (!boundary || !original?.isConnected) return;
		const doc = original.ownerDocument;
		const opener = doc.activeElement;
		const target = doc.createElement("div");
		target.style.display = "contents";
		const lifetime = new AbortController();
		const dock = createDockablePageWidget({ boundary, target, original, signal: lifetime.signal,
			opener: !restored && opener instanceof HTMLElement ? opener : null, title: () => "Plan", close: onClose, report: console.error,
			memory: { pinned: () => ({ id: NATIVE_PLAN_IDENTITY }), unpinned: () => undefined } });
		const retire = () => { lifetime.abort(); dock?.dispose(); target.remove(); };
		if (restored) {
			const intent = boundary.rightPanel?.getLayout().entries.find(entry => entry.id[0] === NATIVE_PLAN_IDENTITY[0]);
			if (!intent || !dock?.attachRestored(intent)) { retire(); return; }
		} else original.append(target);
		boundary.signal.addEventListener("abort", retire, { once: true });
		setMount({ target, dock });
		return () => { boundary.signal.removeEventListener("abort", retire); retire(); };
	}, [pageTarget, onClose, restored]);
	return mount ? createPortal(<PlanPopup {...props} dock={mount.dock} onDockChange={onDockChange} />, mount.target) : null;
}

export function PlanPopup({
	messages,
	onClose,
	nodeLink,
	onFollowNode,
	dock,
	onDockChange,
	treeOverride,
	topic,
	initialView,
	viewRequest,
	onSplitRemaining,
	splitLabel,
	splitReason,
	splitting = false,
}: PlanPopupProps & {
	dock?: DockablePageWidget;
	onDockChange?(docked: boolean): void;
}) {
	const isPhone = useIsPhone();
	const splitReasonId = useId();
	const tree = useMemo(() => {
		const latest = latestTree(messages);
		if (treeOverride && (!latest || treeOverride.version > latest.version)) return treeOverride;
		return latest ?? treeOverride ?? null;
	}, [messages, treeOverride]);
	const statuses = useMemo(
		() => (tree ? derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1]) : null),
		[tree, messages],
	);
	const statusOf = (id: string): PlanNodeStatus => (statuses ? derivedNodeStatus(statuses, id) : "upcoming");

	// FORK (multi-session topics): two-level switcher ("This session" | "Full topic")
	// plus phone-first unit list / graphical map toggle using topicNavigation.
	const [activeTab, setActiveTab] = useState<"session" | "topic">(
		() => initialView ?? (tree ? "session" : topic ? "topic" : "session"),
	);
	const [topicSurfaceOverride, setTopicSurfaceOverride] = useState<"list" | "map" | null>(null);
	const isTopicTab = activeTab === "topic" && Boolean(topic);
	const topicSurface: "list" | "map" = topicSurfaceOverride ?? (isPhone ? "list" : "map");
	const isTopicListVisible = isTopicTab && topicSurface === "list";

	const navigation = useMemo(
		() => (topic ? resolveTopicNavigation(topic) : null),
		[topic],
	);
	const choicesById = useMemo(
		() => new Map(navigation?.choices.map((choice) => [choice.unitId, choice]) ?? []),
		[navigation],
	);
	const defaultTopicUnitId =
		topic?.selectedUnitId ??
		navigation?.active?.unitId ??
		navigation?.recommended?.unitId ??
		navigation?.choices[0]?.unitId ??
		null;
	const [selectedUnitId, setSelectedUnitId] = useState<string | null>(defaultTopicUnitId);
	const [focusUnitId, setFocusUnitId] = useState<string | null>(defaultTopicUnitId);
	const lastExternalSelectedRef = useRef<string | null | undefined>(topic?.selectedUnitId);

	useEffect(() => {
		if (topic?.selectedUnitId === lastExternalSelectedRef.current) return;
		lastExternalSelectedRef.current = topic?.selectedUnitId;
		if (topic?.selectedUnitId === undefined) return;
		const next = topic.selectedUnitId ?? navigation?.active?.unitId ?? navigation?.recommended?.unitId ?? navigation?.choices[0]?.unitId ?? null;
		setSelectedUnitId(next);
		setFocusUnitId(next);
	}, [topic?.selectedUnitId, navigation]);

	const resolvedSelectedUnitId = useMemo(() => {
		if (!navigation || navigation.choices.length === 0) return null;
		if (selectedUnitId && choicesById.has(selectedUnitId)) return selectedUnitId;
		return navigation.active?.unitId ?? navigation.recommended?.unitId ?? navigation.choices[0]?.unitId ?? null;
	}, [navigation, selectedUnitId, choicesById]);
	const selectedChoice = resolvedSelectedUnitId ? choicesById.get(resolvedSelectedUnitId) ?? null : null;
	const isTopicBusy = Boolean(topic?.busy || topic?.advancingUnitId);

	const shownTree = isTopicTab && topic ? topic.tree : tree;
	const shownStatusOf = isTopicTab && topic ? topic.statusOf : statusOf;
	const shownGlowId = isTopicTab && topic ? topic.currentUnitId : (statuses?.current ?? null);

	const rootRef = useRef<HTMLDivElement>(null);
	const docked = useWidgetDocked(dock);
	const layer = usePageSurfaceLayer({
		enabled: !docked, rootRef,
		onClose: () => { onClose(); return "closed"; },
	});

	useLayoutEffect(() => {
		onDockChange?.(docked);
		dock?.restoreFocus(() => rootRef.current?.focus({ preventScroll: true }));
	}, [dock, docked, onDockChange]);

	// ── pan/zoom viewport (harvested semantics: fit floor = the default) ──
	// The full canvas owns pan and fit. The close and zoom overlays don't
	// take space from it.
	const viewportRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	useEffect(() => {
		if (isTopicListVisible) return;
		const el = viewportRef.current;
		if (!el) return;
		const measure = () => setSize({ w: el.clientWidth || 0, h: el.clientHeight || 0 });
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, [isTopicListVisible]);

	// ONE layout for both the fit math and the drawing — measured once, so
	// the zoom-to-fit frames exactly the boxes on screen.
	const plan = usePlanLayout(shownTree);
	const { layout } = plan;
	// The fit box is the PADDED ink box — the diagram renders with POPUP_PAD
	// (= the glow's reach) so the blurred glow never clips at the frame, and
	// the fit must account for that padding.
	const box = useMemo(
		() => (shownTree ? { w: layout.width + 2 * POPUP_PAD, h: layout.height + 2 * POPUP_PAD } : { w: 0, h: 0 }),
		[shownTree, layout],
	);
	const showSplitControl = activeTab === "session" && Boolean(onSplitRemaining || splitReason);
	const footerReserve = showSplitControl ? (splitReason || splitLabel ? 64 : 48) : 0;
	const fitSize = useMemo(
		() => (footerReserve > 0 && size.w && size.h ? { w: size.w, h: Math.max(40, size.h - footerReserve) } : size),
		[size, footerReserve],
	);
	const fitZoom = useMemo(() => fitZoomFor(box, fitSize), [box, fitSize]);

	const [view, setView] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
	const userAdjustedRef = useRef(false);
	const laidOutSize = useRef(size);
	const atFloor = view.zoom <= fitZoom + 1e-9;
	// The transition stays off until the FIRST fit has been applied — the
	// popup paints at the fit directly instead of flying in from the initial
	// top-left zoom:1 state (owner, plan-graph round 4).
	const [settled, setSettled] = useState(false);

	// FORK (multi-session topics): Tab belongs to the app's field shortcuts.
	// Put focus on the selected node when a learner opens the interactive map.
	useEffect(() => {
		if (!isTopicTab || isTopicListVisible || !settled || rootRef.current?.closest("[hidden]")) return;
		viewportRef.current?.querySelector<SVGGElement>('[data-plan-clickable="true"][tabindex="0"]')?.focus?.({ preventScroll: true });
	}, [isTopicTab, isTopicListVisible, settled, viewRequest]);

	const switchTab = (next: "session" | "topic") => {
		if (next === activeTab) return;
		userAdjustedRef.current = false;
		setSettled(false);
		setActiveTab(next);
	};
	const switchTopicSurface = (next: "list" | "map") => {
		if (next === topicSurface) return;
		if (next === "map") {
			userAdjustedRef.current = false;
			setSettled(false);
			setFocusUnitId(resolvedSelectedUnitId ?? topic?.currentUnitId ?? navigation?.recommended?.unitId ?? null);
		}
		setTopicSurfaceOverride(next);
	};
	const lastViewRequest = useRef(viewRequest);
	useEffect(() => {
		if (viewRequest === undefined || viewRequest === lastViewRequest.current) return;
		lastViewRequest.current = viewRequest;
		if (initialView) switchTab(initialView);
		if (initialView === "topic") {
			setTopicSurfaceOverride(null);
			userAdjustedRef.current = false;
			setSettled(false);
			const nextSelected = topic?.selectedUnitId ?? navigation?.active?.unitId ?? navigation?.recommended?.unitId ?? navigation?.choices[0]?.unitId ?? null;
			setSelectedUnitId(nextSelected);
			setFocusUnitId(nextSelected);
		}
	}, [viewRequest, initialView, topic?.selectedUnitId, navigation]);

	useEffect(() => {
		if (atFloor) userAdjustedRef.current = false;
	}, [atFloor]);
	useEffect(() => {
		if (isTopicListVisible || !fitSize.w || !fitSize.h) return;
		const previous = laidOutSize.current;
		laidOutSize.current = fitSize;
		if (userAdjustedRef.current) {
			// Keep the same point under the viewport center. Retaining absolute
			// translation could put an enlarged cover graph entirely off a tab.
			const dx = (fitSize.w - previous.w) / 2, dy = (fitSize.h - previous.h) / 2;
			if (dx || dy) setView(view => ({ ...view, x: view.x + dx, y: view.y + dy }));
			return;
		}
		setView(
			isTopicTab
				? branchFocusView(layout, box, fitSize, fitZoom, focusUnitId, POPUP_PAD)
				: fitGraphView(box, fitSize, fitZoom),
		);
		// Enable the transition only AFTER the fit has painted: flipping
		// settled in the SAME commit lets the browser animate from the
		// initial top-left zoom:1 state — the fly-in the owner keeps
		// seeing (round 4's gate wasn't enough; round 7 fix).
		const raf = requestAnimationFrame(() => setSettled(true));
		return () => cancelAnimationFrame(raf);
	}, [isTopicListVisible, isTopicTab, layout, fitZoom, fitSize, box, focusUnitId]);

	useEffect(() => {
		if (isTopicListVisible) return;
		// Listen on this frame to include the sibling corner X, without
		// receiving wheel from other covers or portals.
		const frame = rootRef.current;
		const viewport = viewportRef.current;
		if (!frame || !viewport) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
			const factor = Math.exp(-dy * 0.0015);
			const rect = viewport.getBoundingClientRect();
			setView((v) =>
				zoomedGraphView(v, factor, fitZoom, { x: e.clientX - rect.left, y: e.clientY - rect.top }, box, size),
			);
			userAdjustedRef.current = true;
		};
		frame.addEventListener("wheel", onWheel, { passive: false });
		return () => frame.removeEventListener("wheel", onWheel);
	}, [isTopicListVisible, fitZoom, box, size]);

	// Smooth zoom: the transform eases between states (CSS retargets from the
	// current computed value, so chained wheel ticks stay fluid). Panning is
	// per-frame — the transition is off while dragging or it rubber-bands.
	// FORK (multi-session topics): defer pointer capture until pointer crosses
	// tap slop (6px mouse/touch, 12px Apple Pencil) so zoomed-in node taps fire
	// click cleanly while drags and 2-finger pinches suppress accidental clicks.
	const [panning, setPanning] = useState(false);
	const suppressClickUntilRef = useRef(0);
	const dragRef = useRef<{ pointerId: number; slop: number; px: number; py: number; x: number; y: number; link: Element | null; moved: boolean } | null>(null);
	const draggedLinkRef = useRef<Element | null>(null);
	const cancelActiveDrag = () => {
		const d = dragRef.current;
		if (d) {
			dragRef.current = null;
			const el = viewportRef.current;
			if (el) {
				if (d.moved && el.hasPointerCapture?.(d.pointerId)) {
					el.releasePointerCapture?.(d.pointerId);
				}
				el.classList.remove("cursor-grabbing");
			}
		}
		setPanning(false);
	};

	// PHONE (Phase 3): two-finger pinch zooms around the fingers.
	usePinchZoom(viewportRef, (factor, focus) => {
		cancelActiveDrag();
		suppressClickUntilRef.current = Date.now() + 350;
		setView((v) => zoomedGraphView(v, factor, fitZoom, focus, box, size));
		userAdjustedRef.current = true;
	});

	const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		if (dragRef.current && dragRef.current.pointerId !== e.pointerId) {
			// A second finger landed: cancel 1-finger pan so pinch owns the gesture cleanly.
			cancelActiveDrag();
			suppressClickUntilRef.current = Date.now() + 350;
			return;
		}
		if (e.button !== 0) return;
		const target = e.target as Element;
		if (target.closest?.("button")) return;
		draggedLinkRef.current = null;
		suppressClickUntilRef.current = 0;
		const link = target.closest?.("a") ?? null;
		// At fit there is nothing to pan, but a drag across a link/unit still isn't a click.
		if (atFloor && !link && !isTopicTab) return;
		const slop = e.pointerType === "pen" ? 12 : 6;
		dragRef.current = { pointerId: e.pointerId, slop, px: e.clientX, py: e.clientY, x: view.x, y: view.y, link, moved: false };
	};
	const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d || e.pointerId !== d.pointerId) return;
		const dx = e.clientX - d.px, dy = e.clientY - d.py;
		if (!d.moved) {
			if (Math.hypot(dx, dy) < d.slop) return;
			d.moved = true;
			if (!atFloor) {
				setPanning(true);
				e.currentTarget.classList.add("cursor-grabbing");
				(d.link ?? e.currentTarget).setPointerCapture?.(e.pointerId);
			}
		}
		setView((v) =>
			v.zoom <= fitZoom + 1e-9 ? v : { ...v, x: d.x + dx, y: d.y + dy },
		);
	};
	const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d || e.pointerId !== d.pointerId) return;
		dragRef.current = null;
		if (d.moved) {
			draggedLinkRef.current = d.link;
			suppressClickUntilRef.current = Date.now() + 250;
			if (!atFloor) userAdjustedRef.current = true;
			const capturer = d.link ?? e.currentTarget;
			if (capturer.hasPointerCapture?.(e.pointerId)) {
				capturer.releasePointerCapture?.(e.pointerId);
			}
		}
		setPanning(false);
		e.currentTarget.classList.remove("cursor-grabbing");
	};
	const clickNode = (href: string, e: React.MouseEvent<Element>) => {
		// Keyboard activation has no click count and is never part of a drag.
		if (e.detail !== 0 && draggedLinkRef.current === e.currentTarget) {
			draggedLinkRef.current = null;
			e.preventDefault();
			return;
		}
		if (!onFollowNode || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		e.preventDefault();
		onFollowNode(href, docked);
	};
	const stepZoom = (factor: number) => {
		userAdjustedRef.current = true;
		setView((v) => zoomedGraphView(v, factor, fitZoom, { x: size.w / 2, y: size.h / 2 }, box, size));
	};
	const fitView = () => {
		userAdjustedRef.current = false;
		if (!fitSize.w || !fitSize.h) return;
		setView(fitGraphView(box, fitSize, fitZoom));
	};
	const focusActiveBranch = () => {
		const target = topic?.currentUnitId ?? navigation?.recommended?.unitId ?? resolvedSelectedUnitId;
		if (!target || !fitSize.w || !fitSize.h) return;
		userAdjustedRef.current = false;
		setFocusUnitId(target);
		setView(branchFocusView(layout, box, fitSize, fitZoom, target, POPUP_PAD));
	};

	const disabledTopicNodeIds = useMemo(
		() => (isTopicTab && topic?.advancingUnitId ? new Set(topic.tree.nodes.map((n) => n.id)) : undefined),
		[isTopicTab, topic],
	);
	const handleTopicNodeClick = isTopicTab && topic
		? (unitId: string) => {
				if (Date.now() < suppressClickUntilRef.current) return;
				if (topic.advancingUnitId) return;
				setSelectedUnitId(unitId);
			}
		: undefined;
	const handleTopicNodeKeyDown = isTopicTab && topic && shownTree
		? (unitId: string, e: React.KeyboardEvent<SVGGElement>) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					e.stopPropagation();
					if (!isTopicBusy && !e.repeat) {
						setSelectedUnitId(unitId);
						// Enter selects a preview. A second explicit press activates
						// its named action, even with the app's global Tab shortcut.
						requestAnimationFrame(() => rootRef.current?.querySelector<HTMLButtonElement>('[data-testid="topic-preview-action"]')?.focus?.({ preventScroll: true }));
					}
					return;
				}
				if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
				e.preventDefault();
				e.stopPropagation();
				if (topic.advancingUnitId) return;
				const orderedIds = navigation?.choices.map((c) => c.unitId);
				const targetId = arrowTargetUnitId(shownTree.nodes, layout, unitId, e.key, orderedIds);
				if (!targetId || targetId === unitId) return;
				setSelectedUnitId(targetId);
				userAdjustedRef.current = false;
				setFocusUnitId(targetId);
				const targetEl = [...(viewportRef.current?.querySelectorAll<SVGGElement>('[data-plan-clickable="true"]') ?? [])]
					.find((el) => el.getAttribute("data-testid") === `plan-node-${targetId}`);
				targetEl?.focus?.({ preventScroll: true });
			}
		: undefined;
	const topicNodeLabel = isTopicTab && topic
		? (unitId: string) => {
				const choice = choicesById.get(unitId);
				if (!choice) return topic.tree.nodes.find((n) => n.id === unitId)?.title ?? unitId;
				return topicNodeAriaLabel(choice, topic.currentUnitId, resolvedSelectedUnitId === unitId);
			}
		: undefined;
	const handleActivateTopicUnit = (unitId: string) => {
		if (!topic || isTopicBusy) return;
		const choice = choicesById.get(unitId);
		if (!choice || choice.unavailable) return;
		topic.onSelectUnit(unitId, topicChoiceAction(choice, topic.currentUnitId).kind === "open" ? "open" : undefined);
	};
	const completedTopicCount = navigation ? navigation.choices.filter((c) => c.state === "complete").length : 0;
	const canTriggerSplit = Boolean(onSplitRemaining) && !splitReason;
	const splitDisabled = !canTriggerSplit || splitting;
	const defaultSplitLabel = <>Split remaining<span data-phone="hide"> into next session</span></>;

	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");

	return (
		<InteractionLayerOwner.Provider value={docked ? null : layer.id}>
		<PageSurfaceFrame ref={rootRef} data-testid="plan-popup" zIndex={layer.zIndex} docked={docked}
			role="region" aria-label="The full plan" tabIndex={dock ? -1 : undefined} className={dock ? "outline-none" : undefined}
			cornerPin={!docked && dock ? <PageWidgetPin title="Plan" dock={dock} corner /> : undefined}
			cornerClose={{ onClose, testId: "plan-popup-close", wrap: button => <Hint label="Close" binding="escape" side={dock ? "bottom" : "left"}>{button}</Hint> }}>
			{topic && (
				<div data-phone="plan-popup-head" className={cn("flex shrink-0 items-center gap-2 border-b border-border/50 px-3 py-2", !docked && "pr-20")}>
					<span data-phone="plan-popup-title" className="min-w-0 truncate text-sm font-medium">{isTopicTab ? topic.title : "The plan"}</span>
					<span data-phone="hide" className="text-xs text-muted-foreground">
						{isTopicTab
							? (topic.advancingUnitId ? "opening session…" : "select a unit to preview status and next action")
							: "live — statuses derive from your check outcomes"}
					</span>
					<div
						data-testid="plan-popup-tabs"
						data-phone="plan-popup-tabs"
						className="ml-auto flex shrink-0 items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5"
					>
						<button
							type="button"
							data-testid="plan-tab-session"
							aria-pressed={activeTab === "session"}
							onClick={() => switchTab("session")}
							className={cn(
								"cursor-pointer rounded-sm px-2 py-0.5 font-ui text-[11px] uppercase tracking-wider transition-colors",
								activeTab === "session" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
							)}
						>
							This session
						</button>
						<button
							type="button"
							data-testid="plan-tab-topic"
							aria-pressed={activeTab === "topic"}
							onClick={() => switchTab("topic")}
							className={cn(
								"cursor-pointer rounded-sm px-2 py-0.5 font-ui text-[11px] uppercase tracking-wider transition-colors",
								activeTab === "topic" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
							)}
						>
							Full topic
						</button>
					</div>
				</div>
			)}
			{isTopicTab && navigation && (
				<TopicViewBar
					surface={topicSurface}
					completedCount={completedTopicCount}
					totalCount={navigation.choices.length}
					topicComplete={navigation.complete}
					busy={isTopicBusy}
					onChangeSurface={switchTopicSurface}
				/>
			)}
			{isTopicListVisible && navigation && topic ? (
				<TopicChoicesList
					navigation={navigation}
					activeUnitId={topic.currentUnitId}
					selectedUnitId={resolvedSelectedUnitId}
					busy={topic.busy}
					advancingUnitId={topic.advancingUnitId}
					onSelectPreview={setSelectedUnitId}
					onAction={handleActivateTopicUnit}
				/>
			) : (
				<>
					<div
						ref={viewportRef}
						data-testid="plan-popup-viewport"
						data-plan-viewport=""
						className={cn(
							"relative min-h-0 flex-1 touch-none overflow-hidden select-none",
							atFloor ? "cursor-default" : "cursor-grab",
						)}
						onPointerDown={startDrag}
						onPointerMove={moveDrag}
						onPointerUp={endDrag}
						onPointerCancel={endDrag}
					>
						{shownTree ? (
							<>
								<div
									className="absolute top-0 left-0 origin-top-left"
									style={{
										transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
										// Hidden until the first fit has APPLIED — the fit runs in an
										// effect (after paint), so an opacity-gated chart can never flash
										// at the initial top-left zoom:1 state (same fix as the mermaid
										// overlay; transition-gating alone didn't hide the fly-in the
										// owner kept seeing in rounds 4–7).
										opacity: settled ? 1 : 0,
										transition:
											panning || !settled
												? "none"
												: "transform 180ms ease-out, opacity 160ms ease-out",
									}}
								>
									<PlanDiagram
										layout={plan.layout}
										nodes={shownTree.nodes}
										edges={shownTree.edges}
										statusOf={shownStatusOf}
										glowId={shownGlowId}
										markerId={markerId}
										pad={POPUP_PAD}
										nodeLink={isTopicTab ? undefined : nodeLink}
										onNodeClick={isTopicTab ? undefined : clickNode}
										naturalSize
										onTopicNodeClick={handleTopicNodeClick}
										onTopicNodeKeyDown={handleTopicNodeKeyDown}
										topicNodeLabel={topicNodeLabel}
										selectedNodeId={isTopicTab ? resolvedSelectedUnitId : undefined}
										focusableNodeId={isTopicTab ? (resolvedSelectedUnitId ?? shownGlowId ?? shownTree.nodes[0]?.id ?? null) : undefined}
										disabledNodeIds={disabledTopicNodeIds}
									/>
								</div>
								<PlanLayoutProbe probe={plan.probe} />
								<div data-phone="plan-popup-foot" className="pointer-events-none absolute inset-x-2 bottom-2 flex flex-wrap items-end justify-between gap-2">
									{showSplitControl ? (
										<div className="pointer-events-auto flex min-w-0 max-w-full flex-col items-start gap-1">
											<button
												type="button"
												data-testid="plan-split-remaining"
												disabled={splitDisabled}
												aria-disabled={splitDisabled || undefined}
												aria-describedby={splitReason ? splitReasonId : undefined}
												onClick={() => {
													if (!splitDisabled) onSplitRemaining?.();
												}}
												className="flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-card/85 px-2.5 py-1.5 text-left font-ui text-xs text-foreground backdrop-blur transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-55"
											>
												<ScissorsIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
												<span className={splitLabel ? "min-w-0 whitespace-normal break-words leading-tight" : "truncate"}>
													{splitting ? "Splitting…" : (splitLabel ?? defaultSplitLabel)}
												</span>
											</button>
											{splitReason && (
												<span
													id={splitReasonId}
													data-testid="plan-split-reason"
													className="max-w-full rounded bg-card/90 px-1.5 py-0.5 text-xs text-muted-foreground break-words backdrop-blur"
												>
													{splitReason}
												</span>
											)}
										</div>
									) : (
										<span data-phone="hide" className="min-w-0 text-xs text-muted-foreground/60">
											{isTopicTab ? "Arrow keys or tap to preview · drag to pan · scroll to zoom" : "Drag to pan · scroll to zoom"}
										</span>
									)}
									<div className="ml-auto flex max-w-full flex-wrap justify-end gap-1">
										{isTopicTab && (
											<Hint label="Center active branch" side="bottom">
												<button
													type="button"
													aria-label="Center active branch"
													onClick={focusActiveBranch}
													data-testid="plan-popup-focus-active"
													className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
												>
													<CrosshairIcon className="size-3.5" />
												</button>
											</Hint>
										)}
										<Hint label="Zoom out" side="bottom">
											<button
												type="button"
												aria-label="Zoom out"
												onClick={() => stepZoom(1 / 1.25)}
												className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
											>
												<MinusIcon className="size-3.5" />
											</button>
										</Hint>
										<Hint label="Fit plan to screen" side="bottom">
											<button
												type="button"
												aria-label="Fit plan to screen"
												onClick={fitView}
												data-testid="plan-popup-fit"
												className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
											>
												<MaximizeIcon className="size-3.5" />
											</button>
										</Hint>
										<Hint label="Zoom in" side="bottom">
											<button
												type="button"
												aria-label="Zoom in"
												onClick={() => stepZoom(1.25)}
												className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
											>
												<PlusIcon className="size-3.5" />
											</button>
										</Hint>
									</div>
								</div>
							</>
						) : (
							<div className="flex h-full items-center justify-center text-sm text-muted-foreground">
								No plan in this session yet.
							</div>
						)}
					</div>
					{isTopicTab && topic && navigation && selectedChoice && (
						<TopicUnitPreview
							choice={selectedChoice}
							activeUnitId={topic.currentUnitId}
							isCurrent={selectedChoice.unitId === (navigation.active?.unitId ?? topic.currentUnitId)}
							isRecommended={selectedChoice.unitId === navigation.recommended?.unitId}
							reason={selectedChoice.unitId === navigation.recommended?.unitId ? navigation.reason : undefined}
							busy={topic.busy}
							advancingUnitId={topic.advancingUnitId}
							onAction={handleActivateTopicUnit}
						/>
					)}
				</>
			)}
		</PageSurfaceFrame>
		</InteractionLayerOwner.Provider>
	);
}
