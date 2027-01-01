"use client";

// FORK (multi-session topics): accessible phone-first topic unit list, map
// selection preview, navigation action labels, spatial arrow-key navigation,
// and active-branch camera focusing shared by PlanPopup.

import { useEffect, useId, useRef } from "react";
import { ArrowRightIcon, CheckCircle2Icon, CircleAlertIcon, CircleDashedIcon, CircleDotIcon, ListIcon, WaypointsIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { fitGraphView, ZOOM_MAX, type Viewport } from "@/components/pan-zoom";
import type { LayoutNode, PlanLayout } from "@/components/plan-layout";
import { topicNavigation, type PlanNodeStatus, type PlanTree, type TopicChoice, type TopicMeta } from "@/src/core";

export type TopicNavigationView = ReturnType<typeof topicNavigation>;

export type TopicActionKind = "continue" | "open" | "start" | "start-early" | "unavailable";

export interface TopicChoiceAction {
	kind: TopicActionKind;
	label: string;
	disabled: boolean;
	note?: string;
}

/** Keep the 11px SVG labels above 12 CSS pixels on the focused branch. */
export const READABLE_BRANCH_ZOOM = 1.125;

/** Derive `topicNavigation` from legacy `TopicMapPopupConfig` fields when callers omit `navigation`. */
export function resolveTopicNavigation(topic: {
	tree: PlanTree;
	currentUnitId: string | null;
	statusOf: (unitId: string) => PlanNodeStatus;
	unitSessions: Readonly<Record<string, string>>;
	navigation?: TopicNavigationView;
}): TopicNavigationView {
	if (topic.navigation) return topic.navigation;
	const completedUnitIds = topic.tree.nodes
		.filter((node) => topic.statusOf(node.id) === "visited")
		.map((node) => node.id);
	const meta: TopicMeta = {
		tree: topic.tree,
		unitSessions: { ...topic.unitSessions },
		completedUnitIds,
		updatedAt: "",
	};
	return topicNavigation(meta, topic.currentUnitId);
}

/** Display title prefixed with order unless the title already starts with "Unit N". */
export function topicChoiceDisplayTitle(choice: Pick<TopicChoice, "order" | "title">): string {
	return new RegExp(`^Unit\\s+${choice.order}\\b`, "i").test(choice.title.trim())
		? choice.title
		: `Unit ${choice.order}: ${choice.title}`;
}

/** Human-readable progress state for a topic unit. */
export function topicChoiceStatusLabel(choice: Pick<TopicChoice, "state" | "unavailable">): string {
	if (choice.unavailable) {
		return choice.state === "complete" ? "Completed · Unavailable" : "Unavailable";
	}
	switch (choice.state) {
		case "complete":
			return "Completed";
		case "covered":
			return "Covered";
		case "needs-review":
			return "Needs review";
		case "in-progress":
			return "In progress";
		case "upcoming":
			return "Not started";
	}
}

export function topicPreviewMissingText(choice: Pick<TopicChoice, "missing">): string | null {
	return choice.missing.length > 0 ? `Missing prerequisites: ${choice.missing.join(", ")}` : null;
}

/** Action button contract for a topic choice — always distinct for explore vs launch vs unavailable. */
export function topicChoiceAction(choice: TopicChoice, activeUnitId: string | null): TopicChoiceAction {
	if (choice.unavailable) {
		return {
			kind: "unavailable",
			label: "Unavailable",
			disabled: true,
			note: "This lesson cannot be opened right now.",
		};
	}
	if (choice.chatId) {
		if (choice.unitId === activeUnitId && choice.state !== "complete") {
			return { kind: "continue", label: "Continue lesson", disabled: false };
		}
		return { kind: "open", label: "Open lesson", disabled: false };
	}
	if (choice.missing.length > 0) {
		return {
			kind: "start-early",
			label: "Start early",
			disabled: false,
			note: topicPreviewMissingText(choice) ?? undefined,
		};
	}
	return { kind: "start", label: "Start lesson", disabled: false };
}

/** Screen-reader label including order/title, role flags, status, missing prereqs, and action. */
export function topicChoiceAriaLabel(
	choice: TopicChoice,
	activeUnitId: string | null,
	flags?: { isCurrent?: boolean; isRecommended?: boolean; isAlternative?: boolean; reason?: string },
): string {
	const action = topicChoiceAction(choice, activeUnitId);
	const parts: string[] = [topicChoiceDisplayTitle(choice)];
	if (flags?.isCurrent) parts.push("current");
	if (flags?.isRecommended) parts.push(flags.reason ? `recommended (${flags.reason})` : "recommended");
	else if (flags?.isAlternative) parts.push("also ready");
	parts.push(topicChoiceStatusLabel(choice));
	const missing = topicPreviewMissingText(choice);
	if (missing) parts.push(missing);
	if (action.kind !== "unavailable") parts.push(action.label);
	return parts.join(", ");
}

/** Accessible name for an interactive SVG node on the full-topic DAG map. */
export function topicNodeAriaLabel(
	choice: TopicChoice,
	activeUnitId: string | null,
	isSelected: boolean,
): string {
	const parts = [topicChoiceDisplayTitle(choice), topicChoiceStatusLabel(choice)];
	const missing = topicPreviewMissingText(choice);
	if (missing) parts.push(missing);
	parts.push(topicChoiceAction(choice, activeUnitId).label);
	if (isSelected) parts.push("selected");
	parts.push("activate to preview");
	return parts.join(", ");
}

/**
 * Center the graphical topic map on `focusUnitId` at a legible scale when the
 * full-graph fit would shrink labels below `READABLE_BRANCH_ZOOM`; keep the
 * full fit view when the whole graph already fits legibly.
 */
export function branchFocusView(
	layout: PlanLayout,
	box: { w: number; h: number },
	viewport: { w: number; h: number },
	fitZoom: number,
	focusUnitId: string | null | undefined,
	pad: number,
): Viewport {
	if (!viewport.w || !viewport.h || !box.w || !box.h) return fitGraphView(box, viewport, fitZoom);
	if (!focusUnitId || fitZoom >= READABLE_BRANCH_ZOOM) {
		return fitGraphView(box, viewport, fitZoom);
	}
	const nx = layout.x.get(focusUnitId);
	const ny = layout.y.get(focusUnitId);
	const nw = layout.nodeW.get(focusUnitId);
	const nh = layout.nodeH.get(focusUnitId);
	if (nx === undefined || ny === undefined || nw === undefined || nh === undefined) {
		return fitGraphView(box, viewport, fitZoom);
	}
	const zoom = Math.min(ZOOM_MAX, Math.max(fitZoom, READABLE_BRANCH_ZOOM));
	const cx = nx + nw / 2 - (layout.originX ?? 0) + pad;
	const cy = ny + nh / 2 - (layout.originY ?? 0) + pad;
	const scaledW = box.w * zoom;
	const scaledH = box.h * zoom;
	const x = scaledW <= viewport.w
		? (viewport.w - scaledW) / 2
		: Math.min(0, Math.max(viewport.w - scaledW, viewport.w / 2 - cx * zoom));
	const y = scaledH <= viewport.h
		? (viewport.h - scaledH) / 2
		: Math.min(0, Math.max(viewport.h - scaledH, viewport.h / 2 - cy * zoom));
	return { zoom, x, y };
}

/** Spatial arrow-key target across DAG node centers, with ordered wrap/step fallback. */
export function arrowTargetUnitId(
	nodes: readonly LayoutNode[],
	layout: PlanLayout,
	currentId: string,
	key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
	orderedIds?: readonly string[],
): string | null {
	const ids = orderedIds && orderedIds.length > 0 ? orderedIds : nodes.map((n) => n.id);
	if (ids.length === 0) return null;
	const cx = (id: string) => (layout.x.get(id) ?? 0) + (layout.nodeW.get(id) ?? 0) / 2;
	const cy = (id: string) => (layout.y.get(id) ?? 0) + (layout.nodeH.get(id) ?? 0) / 2;
	const curX = cx(currentId);
	const curY = cy(currentId);

	let bestId: string | null = null;
	let bestScore = Number.POSITIVE_INFINITY;
	for (const id of ids) {
		if (id === currentId) continue;
		const dx = cx(id) - curX;
		const dy = cy(id) - curY;
		let primary = 0;
		let cross = 0;
		if (key === "ArrowDown") {
			if (dy <= 2) continue;
			primary = dy;
			cross = Math.abs(dx);
		} else if (key === "ArrowUp") {
			if (dy >= -2) continue;
			primary = -dy;
			cross = Math.abs(dx);
		} else if (key === "ArrowRight") {
			if (dx <= 2) continue;
			primary = dx;
			cross = Math.abs(dy);
		} else {
			if (dx >= -2) continue;
			primary = -dx;
			cross = Math.abs(dy);
		}
		const score = primary + cross * 2;
		if (score < bestScore) {
			bestScore = score;
			bestId = id;
		}
	}
	if (bestId) return bestId;

	const idx = ids.indexOf(currentId);
	if (idx < 0) return ids[0] ?? null;
	const step = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;
	const nextIdx = Math.min(ids.length - 1, Math.max(0, idx + step));
	return ids[nextIdx] ?? currentId;
}

function StatusIcon({ choice }: { choice: Pick<TopicChoice, "state" | "unavailable"> }) {
	if (choice.unavailable || choice.state === "needs-review") {
		return <CircleAlertIcon className="size-4 shrink-0" aria-hidden="true" />;
	}
	if (choice.state === "complete" || choice.state === "covered") {
		return <CheckCircle2Icon className="size-4 shrink-0" aria-hidden="true" />;
	}
	if (choice.state === "in-progress") {
		return <CircleDotIcon className="size-4 shrink-0" aria-hidden="true" />;
	}
	return <CircleDashedIcon className="size-4 shrink-0" aria-hidden="true" />;
}

function statusBadgeClass(choice: Pick<TopicChoice, "state" | "unavailable">): string {
	if (choice.unavailable) return "border-destructive/40 bg-destructive/10 text-destructive";
	switch (choice.state) {
		case "complete":
			return "border-primary/40 bg-primary/10 text-primary";
		case "covered":
			return "border-primary/30 bg-primary/5 text-foreground";
		case "needs-review":
			return "border-warning/40 bg-warning/10 text-warning";
		case "in-progress":
			return "border-border bg-accent text-foreground";
		case "upcoming":
			return "border-border/70 bg-muted/40 text-muted-foreground";
	}
}

function actionButtonClass(kind: TopicActionKind, primary: boolean): string {
	if (kind === "unavailable") {
		return "border border-border/70 bg-muted/40 text-muted-foreground";
	}
	if (primary || kind === "continue" || kind === "start") {
		return "border border-primary/50 bg-primary text-primary-foreground hover:bg-primary/90";
	}
	if (kind === "start-early") {
		return "border border-warning/40 bg-warning/10 text-foreground hover:bg-warning/20";
	}
	return "border border-border bg-card text-foreground hover:bg-accent";
}

function buttonBusyLabel(choice: TopicChoice, advancingUnitId: string | null | undefined, fallback: string): string {
	if (advancingUnitId && advancingUnitId === choice.unitId) {
		return choice.chatId ? "Opening…" : "Starting…";
	}
	return fallback;
}

/** Shared List / Map switcher bar rendered inside the Full-topic tab. */
export function TopicViewBar({
	surface,
	completedCount,
	totalCount,
	topicComplete,
	busy,
	onChangeSurface,
}: {
	surface: "list" | "map";
	completedCount: number;
	totalCount: number;
	topicComplete: boolean;
	busy?: boolean;
	onChangeSurface: (next: "list" | "map") => void;
}) {
	return (
		<div
			data-testid="topic-view-bar"
			data-phone="topic-view-bar"
			className="flex shrink-0 items-center justify-between gap-2 border-b border-border/40 bg-card/30 px-3 py-1.5"
		>
			<div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
				<span data-testid="topic-progress-summary" className="font-medium text-foreground">
					{topicComplete && totalCount > 0 ? `All ${totalCount} units completed` : `${completedCount} of ${totalCount} completed`}
				</span>
				{busy && <span className="text-muted-foreground">Updating…</span>}
			</div>
			<div role="group" aria-label="Topic view" className="flex shrink-0 items-center gap-1">
				<button
					type="button"
					data-testid="topic-toggle-list"
					aria-pressed={surface === "list"}
					onClick={() => onChangeSurface("list")}
					className={cn(
						"flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-ui text-xs transition-colors",
						surface === "list"
							? "border-primary/40 bg-accent text-foreground"
							: "border-border/60 bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
					)}
				>
					<ListIcon className="size-3.5 shrink-0" aria-hidden="true" />
					<span>List</span>
				</button>
				<button
					type="button"
					data-testid="topic-toggle-map"
					aria-pressed={surface === "map"}
					onClick={() => onChangeSurface("map")}
					className={cn(
						"flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-ui text-xs transition-colors",
						surface === "map"
							? "border-primary/40 bg-accent text-foreground"
							: "border-border/60 bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
					)}
				>
					<WaypointsIcon className="size-3.5 shrink-0" aria-hidden="true" />
					<span>Map</span>
				</button>
			</div>
		</div>
	);
}

interface UnitProps {
	choice: TopicChoice;
	activeUnitId: string | null;
	isCurrent: boolean;
	isRecommended: boolean;
	isAlternative?: boolean;
	reason?: string;
	busy?: boolean;
	advancingUnitId?: string | null;
	onAction: (unitId: string) => void;
}

/** A graph selection and a row have exactly the same status, warnings and actions. */
export function TopicUnitPreview({
	choice, activeUnitId, isCurrent, isRecommended, isAlternative, reason, busy,
	advancingUnitId, onAction, onSelectPreview, selected, testIdPrefix = "topic-preview",
}: UnitProps & {
	onSelectPreview?: (id: string) => void;
	selected?: boolean;
	testIdPrefix?: string;
}) {
	const noteId = useId();
	const action = topicChoiceAction(choice, activeUnitId);
	const note = topicPreviewMissingText(choice) ?? action.note;
	const disabled = action.disabled || Boolean(busy || advancingUnitId);
	const row = Boolean(onSelectPreview);
	const details = (
		<>
			<span className="block break-words text-sm font-medium text-foreground">{topicChoiceDisplayTitle(choice)}</span>
			<span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
				<span data-testid={row ? undefined : "topic-preview-status"}
					className={cn("inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px]", statusBadgeClass(choice))}>
					<StatusIcon choice={choice} />{topicChoiceStatusLabel(choice)}
				</span>
				{isCurrent && <span>Current</span>}
				{isAlternative && <span>Ready</span>}
				{isRecommended && reason && !isCurrent && <span className="text-primary">{reason}</span>}
			</span>
		</>
	);
	return (
		<div
			role={row ? undefined : "region"}
			aria-label={row ? undefined : `Selected unit: ${topicChoiceDisplayTitle(choice)}`}
			data-testid={row ? `${testIdPrefix}-${choice.unitId}` : testIdPrefix}
			data-phone={row ? "topic-choice-row" : "topic-preview"}
			data-unit-id={choice.unitId}
			data-selected={selected || undefined}
			data-action-kind={action.kind}
			className={cn("grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5",
				row ? "rounded-lg border p-2" : "border-t bg-card/90 px-3 py-2.5 backdrop-blur",
				selected && "bg-accent/60",
			)}
		>
			{onSelectPreview ? (
				<button type="button" data-testid={`${testIdPrefix}-select-${choice.unitId}`} aria-pressed={selected}
					onClick={() => onSelectPreview(choice.unitId)}
					className="min-h-11 min-w-0 cursor-pointer space-y-1 rounded-md px-1 py-1 text-left hover:bg-accent">
					{details}
				</button>
			) : (
				<div aria-live="polite" className="min-w-0 space-y-1">{details}</div>
			)}
			<button
				type="button"
				data-testid={row ? `${testIdPrefix}-action-${choice.unitId}` : "topic-preview-action"}
				data-action-kind={action.kind}
				disabled={disabled}
				aria-describedby={note ? noteId : undefined}
				aria-label={topicChoiceAriaLabel(choice, activeUnitId, { isCurrent, isRecommended, isAlternative, reason })}
				onClick={() => { if (!disabled) onAction(choice.unitId); }}
				className={cn(
					"flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-2 font-ui text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-55",
					actionButtonClass(action.kind, isRecommended),
				)}
			>
				{buttonBusyLabel(choice, advancingUnitId, action.label)}
				{!choice.unavailable && <ArrowRightIcon className="hidden size-3.5 shrink-0 sm:block" aria-hidden="true" />}
			</button>
			{note && (
				<p id={noteId} data-testid={row ? undefined : "topic-preview-missing"}
					className="col-span-2 break-words px-1 text-xs text-muted-foreground">{note}</p>
			)}
		</div>
	);
}

/** Put each lesson in exactly one group so that browsing past the current
 * unit always reveals another choice, even on the smallest phones. */
export function TopicChoicesList({
	navigation, activeUnitId, selectedUnitId, busy, advancingUnitId, onSelectPreview, onAction,
}: {
	navigation: TopicNavigationView;
	activeUnitId: string | null;
	selectedUnitId: string | null;
	busy?: boolean;
	advancingUnitId?: string | null;
	onSelectPreview: (unitId: string) => void;
	onAction: (unitId: string) => void;
}) {
	const list = useRef<HTMLDivElement>(null);
	useEffect(() => {
		// Browsing from the lesson strip can select a row well below the fold.
		const selected = list.current?.querySelector('[data-selected="true"]');
		selected?.scrollIntoView?.({ block: "nearest" });
	}, [selectedUnitId]);

	const { active, recommended, alternatives, choices } = navigation;
	const highlights = [...new Set([active, recommended].filter((c): c is TopicChoice => Boolean(c)))];
	const shown = new Set([...highlights, ...alternatives].map(c => c.unitId));
	const groups = [
		{ title: "Current & next", prefix: "topic-highlight", units: highlights },
		{ title: "Also ready", prefix: "topic-alt", units: alternatives },
		{ title: "Other units", prefix: "topic-unit-row", units: choices.filter(c => !shown.has(c.unitId)) },
	];
	return (
		<div ref={list} data-testid="topic-choices-list" data-phone="topic-choices-list"
			className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
			<div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
				{!choices.length && <p data-testid="topic-choices-empty">No units in this topic map yet.</p>}
				{navigation.complete && (
					<p data-testid="topic-complete-notice" className="rounded-lg bg-primary/10 px-3 py-2 text-xs">
						Topic complete! Open any lesson to review it.
					</p>
				)}
				{groups.map(({ title, prefix, units }) => units.length > 0 && (
					<section key={prefix} aria-label={title} className="space-y-2">
						<h3 className="font-ui text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{title}</h3>
						<ol className="flex flex-col gap-2">
							{units.map(choice => (
								<li key={choice.unitId}>
									<TopicUnitPreview
										choice={choice}
										activeUnitId={activeUnitId}
										selected={selectedUnitId === choice.unitId}
										isCurrent={choice.unitId === activeUnitId}
										isRecommended={recommended === choice}
										isAlternative={alternatives.includes(choice)}
										reason={recommended === choice ? navigation.reason : undefined}
										busy={busy}
										advancingUnitId={advancingUnitId}
										onSelectPreview={onSelectPreview}
										onAction={onAction}
										testIdPrefix={prefix}
									/>
								</li>
							))}
						</ol>
					</section>
				))}
			</div>
		</div>
	);
}
