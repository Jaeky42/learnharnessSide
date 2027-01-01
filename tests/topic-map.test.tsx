/**
 * FORK (multi-session topics): isolated unit and interaction tests for the
 * phone-first Full-topic unit list, map preview-before-action contract,
 * spatial arrow-key navigation, active-branch centering, Electron isolation,
 * split preview/blocked reason, and phone.css multi-session touch rules.
 */

import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { blockLayout, chartMeasure } from "../components/plan-layout.ts";
import { fitZoomFor } from "../components/pan-zoom.ts";
import { installModalDom } from "./modal-dom.ts";
import { topicNavigation, type PlanTree, type TopicChoice, type TopicMeta } from "../src/core/index.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
let phoneMatches = false;
let userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";

const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const navProxy = {
	get userAgent() {
		return userAgent;
	},
};

Object.assign(dom.window, {
	innerWidth: 1024,
	innerHeight: 768,
	matchMedia: (query: string) => ({
		matches: query === "(max-width: 639.98px)" ? phoneMatches : false,
		media: query,
		addEventListener() {},
		removeEventListener() {},
	}),
});
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	CustomEvent: dom.window.CustomEvent,
	HTMLElement: dom.window.HTMLElement,
	Element: dom.window.Element,
	SVGElement: dom.window.SVGElement ?? dom.window.Element,
});
Object.defineProperty(globalThis, "navigator", { configurable: true, value: navProxy });

const restoreModalDom = installModalDom(dom);
const baseGetComputedStyle = globalThis.getComputedStyle;
const withVars = ((el: Element) => Object.assign(baseGetComputedStyle(el), { getPropertyValue: () => "" })) as typeof getComputedStyle;
Object.assign(globalThis, {
	getComputedStyle: withVars,
	ResizeObserver: class {
		observe() {}
		unobserve() {}
		disconnect() {}
	},
	IntersectionObserver: class {
		observe() {}
		unobserve() {}
		disconnect() {}
	},
});
Object.assign(dom.window, { getComputedStyle: withVars });

after(() => {
	restoreModalDom();
	if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator);
});

const mountedRoots: { root: Root; host: HTMLElement }[] = [];

async function mount(node: React.ReactElement): Promise<HTMLElement> {
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoots.push({ root, host });
	await act(async () => {
		root.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
	});
	return host;
}

async function clickEl(el: Element): Promise<void> {
	await act(async () => {
		el.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
	});
}

async function keyDownEl(el: Element, key: string): Promise<void> {
	const ev = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(ev, { key });
	await act(async () => {
		el.dispatchEvent(ev);
	});
}

async function pointerEv(
	type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
	el: Element,
	props: { clientX: number; clientY: number; pointerType?: string; pointerId?: number; button?: number },
): Promise<void> {
	const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.assign(ev, {
		button: props.button ?? 0,
		pointerId: props.pointerId ?? 1,
		pointerType: props.pointerType ?? "mouse",
		isPrimary: true,
		clientX: props.clientX,
		clientY: props.clientY,
	});
	await act(async () => {
		el.dispatchEvent(ev);
	});
}

beforeEach(() => {
	phoneMatches = false;
	userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
});

afterEach(async () => {
	for (const { root, host } of mountedRoots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
});

const TWELVE_UNIT_TREE: PlanTree = {
	nodes: [
		{ id: "u1", title: "Foundations of Derivatives" },
		{ id: "u2", title: "Chain Rule Mechanics" },
		{ id: "u3", title: "Logarithmic Functions" },
		{ id: "u4", title: "Exponential Growth" },
		{ id: "u5", title: "Logarithmic Differentiation" },
		{ id: "u6", title: "Implicit Curves" },
		{ id: "u7", title: "Related Rates" },
		{ id: "u8", title: "Linear Approximation" },
		{ id: "u9", title: "Extreme Values" },
		{ id: "u10", title: "Concavity Analysis" },
		{ id: "u11", title: "Optimization Problems" },
		{ id: "u12", title: "Curve Sketching Synthesis" },
	],
	edges: [
		{ from: "u1", to: "u2" },
		{ from: "u1", to: "u3" },
		{ from: "u1", to: "u4" },
		{ from: "u2", to: "u5" },
		{ from: "u3", to: "u5" },
		{ from: "u2", to: "u6" },
		{ from: "u6", to: "u7" },
		{ from: "u4", to: "u8" },
		{ from: "u5", to: "u9" },
		{ from: "u7", to: "u10" },
		{ from: "u9", to: "u11" },
		{ from: "u10", to: "u12" },
		{ from: "u11", to: "u12" },
	],
	version: 1,
};

const TWELVE_UNIT_META: TopicMeta = {
	tree: TWELVE_UNIT_TREE,
	unitSessions: { u1: "c1", u2: "c2", u3: "c3", u4: "c4" },
	completedUnitIds: ["u1", "u2"],
	updatedAt: "2026-12-20T00:00:00.000Z",
};

const SESSION_TREE: PlanTree = {
	nodes: [
		{ id: "s1", title: "Definitions" },
		{ id: "s2", title: "Domain and range" },
	],
	edges: [{ from: "s1", to: "s2" }],
	version: 1,
};

function makeChoice(overrides: Partial<TopicChoice>): TopicChoice {
	return {
		unitId: "u1",
		title: "Chain Rule",
		order: 1,
		state: "upcoming",
		missing: [],
		unavailable: false,
		...overrides,
	};
}

describe("topic-choices pure helpers", async () => {
	const {
		arrowTargetUnitId,
		branchFocusView,
		READABLE_BRANCH_ZOOM,
		resolveTopicNavigation,
		topicChoiceAction,
		topicChoiceAriaLabel,
		topicChoiceStatusLabel,
		topicNodeAriaLabel,
	} = await import("../components/topic-choices.tsx");

	it("maps every progress state and unavailable state to readable labels", () => {
		assert.equal(topicChoiceStatusLabel(makeChoice({ state: "upcoming" })), "Not started");
		assert.equal(topicChoiceStatusLabel(makeChoice({ state: "in-progress" })), "In progress");
		assert.equal(topicChoiceStatusLabel(makeChoice({ state: "needs-review" })), "Needs review");
		assert.equal(topicChoiceStatusLabel(makeChoice({ state: "covered" })), "Covered");
		assert.equal(topicChoiceStatusLabel(makeChoice({ state: "complete" })), "Completed");
		assert.equal(topicChoiceStatusLabel(makeChoice({ state: "in-progress", unavailable: true })), "Unavailable");
		assert.equal(topicChoiceStatusLabel(makeChoice({ state: "complete", unavailable: true })), "Completed · Unavailable");
	});

	it("distinguishes Continue lesson, Open lesson, Start lesson, Start early, and Unavailable actions", () => {
		assert.equal(topicChoiceAction(makeChoice({ unitId: "u2", chatId: "c2", state: "in-progress" }), "u2").label, "Continue lesson");
		assert.equal(topicChoiceAction(makeChoice({ unitId: "u2", chatId: "c2", state: "complete" }), "u2").label, "Open lesson");
		assert.equal(topicChoiceAction(makeChoice({ unitId: "u3", chatId: "c3", state: "in-progress" }), "u2").label, "Open lesson");
		assert.equal(topicChoiceAction(makeChoice({ unitId: "u5", missing: [] }), "u2").label, "Start lesson");

		const early = topicChoiceAction(makeChoice({ unitId: "u9", missing: ["Logarithmic Differentiation"] }), "u2");
		assert.equal(early.kind, "start-early");
		assert.equal(early.label, "Start early");
		assert.equal(early.disabled, false);
		assert.match(early.note ?? "", /Logarithmic Differentiation/);

		const unavailable = topicChoiceAction(makeChoice({ unitId: "u4", chatId: "c4", unavailable: true }), "u2");
		assert.equal(unavailable.kind, "unavailable");
		assert.equal(unavailable.disabled, true);
	});

	it("includes status, missing prerequisites, and action in accessible names", () => {
		const choice = makeChoice({ unitId: "u9", order: 9, title: "Extreme Values", state: "upcoming", missing: ["Logarithmic Differentiation"] });
		const rowLabel = topicChoiceAriaLabel(choice, "u2", { isRecommended: false });
		assert.match(rowLabel, /Unit 9: Extreme Values/);
		assert.match(rowLabel, /Not started/);
		assert.match(rowLabel, /Logarithmic Differentiation/);
		assert.match(rowLabel, /Start early/);

		const nodeLabel = topicNodeAriaLabel(choice, "u2", true);
		assert.match(nodeLabel, /selected/);
		assert.match(nodeLabel, /activate to preview/);
	});

	it("uses provided navigation verbatim and falls back to topicNavigation when omitted", () => {
		const nav = topicNavigation(TWELVE_UNIT_META, "u3", { u3: "needs-review" }, ["u4"]);
		assert.equal(
			resolveTopicNavigation({
				tree: TWELVE_UNIT_TREE,
				currentUnitId: "u3",
				statusOf: () => "upcoming",
				unitSessions: {},
				navigation: nav,
			}),
			nav,
		);

		const fallback = resolveTopicNavigation({
			tree: TWELVE_UNIT_TREE,
			currentUnitId: "u3",
			statusOf: (id) => (id === "u1" || id === "u2" ? "visited" : id === "u3" ? "current" : "upcoming"),
			unitSessions: TWELVE_UNIT_META.unitSessions,
		});
		assert.equal(fallback.choices.length, 12);
		assert.equal(fallback.choices.find((c) => c.unitId === "u1")?.state, "complete");
		assert.equal(fallback.choices.find((c) => c.unitId === "u5")?.missing.includes("Logarithmic Functions"), true);
	});

	it("centers dense 12-unit DAG near the active branch at a readable zoom on phones while preserving desktop fit", () => {
		const layout = blockLayout(TWELVE_UNIT_TREE.nodes, TWELVE_UNIT_TREE.edges, chartMeasure);
		const pad = 23;
		const box = { w: layout.width + 2 * pad, h: layout.height + 2 * pad };

		const phoneVp = { w: 320, h: 360 };
		const phoneFitZoom = fitZoomFor(box, phoneVp);
		assert.equal(phoneFitZoom < READABLE_BRANCH_ZOOM, true, "12-unit graph fit zoom is below readable scale on 320px");
		const focused = branchFocusView(layout, box, phoneVp, phoneFitZoom, "u5", pad);
		assert.equal(focused.zoom >= READABLE_BRANCH_ZOOM, true, "branchFocusView zooms to readable scale");
		const u5x = ((layout.x.get("u5") ?? 0) + (layout.nodeW.get("u5") ?? 0) / 2 - (layout.originX ?? 0) + pad) * focused.zoom + focused.x;
		const u5y = ((layout.y.get("u5") ?? 0) + (layout.nodeH.get("u5") ?? 0) / 2 - (layout.originY ?? 0) + pad) * focused.zoom + focused.y;
		assert.equal(u5x >= 0 && u5x <= phoneVp.w, true, "focused unit x is inside 320px viewport");
		assert.equal(u5y >= 0 && u5y <= phoneVp.h, true, "focused unit y is inside phone viewport");

		const desktopVp = { w: 1200, h: 900 };
		const desktopFit = fitZoomFor(box, desktopVp);
		if (desktopFit >= READABLE_BRANCH_ZOOM) {
			const view = branchFocusView(layout, box, desktopVp, desktopFit, "u5", pad);
			assert.equal(view.zoom, desktopFit);
		}
	});

	it("navigates spatially with arrow keys across branches and layers", () => {
		const layout = blockLayout(TWELVE_UNIT_TREE.nodes, TWELVE_UNIT_TREE.edges, chartMeasure);
		const down = arrowTargetUnitId(TWELVE_UNIT_TREE.nodes, layout, "u1", "ArrowDown");
		assert.equal(["u2", "u3", "u4"].includes(down ?? ""), true, "ArrowDown moves from root to second layer");
		const up = arrowTargetUnitId(TWELVE_UNIT_TREE.nodes, layout, down!, "ArrowUp");
		assert.equal(up, "u1", "ArrowUp moves back toward root");
		const right = arrowTargetUnitId(TWELVE_UNIT_TREE.nodes, layout, "u2", "ArrowRight");
		assert.equal(right !== null && right !== "u2", true, "ArrowRight moves across sibling branch");
	});
});

describe("PlanPopup Full-topic list, preview-before-action, and Electron isolation", async () => {
	const { PlanPopup } = await import("../components/plan-block.tsx");

	it("defaults to phone-first unit list under 640px in a browser, exposes all 12 units with current/recommended/alternatives, and opens map in one action", async () => {
		phoneMatches = true;
		const activated: string[] = [];
		const nav = topicNavigation(TWELVE_UNIT_META, "u2", { u3: "needs-review", u4: "in-progress" }, ["u4"]);

		const host = await mount(
			<PlanPopup
				messages={[]}
				initialView="topic"
				onClose={() => {}}
				topic={{
					title: "Single-Variable Calculus: Derivatives & Applications",
					tree: TWELVE_UNIT_TREE,
					currentUnitId: "u2",
					statusOf: (id) => (id === "u1" || id === "u2" ? "visited" : "upcoming"),
					unitSessions: TWELVE_UNIT_META.unitSessions,
					navigation: nav,
					onSelectUnit: (id) => activated.push(id),
				}}
			/>,
		);

		// Phone defaults to readable unit list, NOT tiny SVG map.
		assert.equal(host.querySelector('[data-testid="topic-choices-list"]') !== null, true);
		assert.equal(host.querySelector('[data-testid="plan-popup-viewport"]') === null, true);
		assert.match(host.querySelector('[data-testid="topic-progress-summary"]')?.textContent ?? "", /2 of 12 completed/);

		// All 12 units are rendered and reachable in the ordered list.
		const rows = host.querySelectorAll('[data-phone="topic-choice-row"]');
		assert.equal(rows.length, 12);
		assert.equal(new Set([...rows].map(row => row.getAttribute("data-unit-id"))).size, 12);
		assert.equal(host.querySelector('[data-testid="topic-unit-row-u12"]') !== null, true);
		// Recommended is u6 (direct dependent of completed u2); u3 is a ready alternative with Needs review; u4 is unavailable.
		assert.match(host.querySelector('[data-testid="topic-highlight-u6"]')?.textContent ?? "", /Builds on this lesson/);
		assert.match(host.querySelector('[data-testid="topic-alt-u3"]')?.textContent ?? "", /Needs review/);
		assert.equal(host.querySelector('[data-testid="topic-alt-u4"]'), null, "unavailable unit omitted from ready alternatives");
		assert.match(host.querySelector('[data-testid="topic-unit-row-u4"]')?.textContent ?? "", /Unavailable/);

		// Selecting a unit row highlights it WITHOUT calling onSelectUnit.
		await clickEl(host.querySelector('[data-testid="topic-unit-row-select-u9"]')!);
		assert.deepEqual(activated, [], "exploring list row must not create a session");
		assert.equal(host.querySelector('[data-testid="topic-unit-row-u9"]')?.getAttribute("data-selected"), "true");

		// Unavailable unit action button is disabled and does not invoke onSelectUnit.
		const unavailBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-unit-row-action-u4"]')!;
		assert.equal(unavailBtn.disabled, true);
		await clickEl(unavailBtn);
		assert.deepEqual(activated, []);

		// Early unit shows missing prerequisites and calls onSelectUnit ONLY on explicit Start early click.
		assert.match(host.querySelector('[data-testid="topic-unit-row-u9"]')?.textContent ?? "", /Missing prerequisites: Logarithmic Differentiation/);
		assert.match(host.querySelector('[data-testid="topic-unit-row-action-u9"]')?.textContent ?? "", /Start early/);
		await clickEl(host.querySelector('[data-testid="topic-unit-row-action-u9"]')!);
		assert.deepEqual(activated, ["u9"]);

		// One action away: switch to graphical map.
		await clickEl(host.querySelector('[data-testid="topic-toggle-map"]')!);
		assert.equal(host.querySelector('[data-testid="plan-popup-viewport"]') !== null, true);
		assert.equal(host.querySelector('[data-testid="topic-choices-list"]') === null, true);
		assert.equal(host.querySelector('[data-testid="plan-node-u9"]') !== null, true);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u9");
	});

	it("keeps desktop graphical map in Electron even when viewport matches < 640px", async () => {
		phoneMatches = true;
		userAgent = "Mozilla/5.0 LearnHarness Electron/44.9.3";
		const host = await mount(
			<PlanPopup
				messages={[]}
				initialView="topic"
				onClose={() => {}}
				topic={{
					title: "Calculus",
					tree: TWELVE_UNIT_TREE,
					currentUnitId: "u2",
					statusOf: () => "upcoming",
					unitSessions: { u2: "c2" },
					onSelectUnit: () => {},
				}}
			/>,
		);
		assert.equal(host.querySelector('[data-testid="plan-popup-viewport"]') !== null, true, "Electron keeps desktop map");
		assert.equal(host.querySelector('[data-testid="topic-choices-list"]') === null, true);
	});

	it("previews unit status, missing prereqs, and action on map tap, Enter, or Arrow keys before explicit action calls onSelectUnit", async () => {
		const activated: string[] = [];
		const nav = topicNavigation(TWELVE_UNIT_META, "u3", { u3: "in-progress" }, ["u4"]);

		const host = await mount(
			<PlanPopup
				messages={[]}
				initialView="topic"
				onClose={() => {}}
				topic={{
					title: "Calculus",
					tree: TWELVE_UNIT_TREE,
					currentUnitId: "u3",
					statusOf: (id) => (id === "u1" || id === "u2" ? "visited" : id === "u3" ? "current" : "upcoming"),
					unitSessions: TWELVE_UNIT_META.unitSessions,
					navigation: nav,
					onSelectUnit: (id) => activated.push(id),
				}}
			/>,
		);

		// Initially previews active unit u3 with Continue lesson.
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u3");
		assert.match(host.querySelector('[data-testid="topic-preview-action"]')?.textContent ?? "", /Continue lesson/);

		// Roving tabindex: only focused/selected node has tabIndex 0.
		assert.equal(host.querySelector('[data-testid="plan-node-u3"]')?.getAttribute("tabindex"), "0");
		assert.equal(host.querySelector('[data-testid="plan-node-u5"]')?.getAttribute("tabindex"), "-1");

		// Tap u5 (unstarted with missing prereq u3): previews without calling onSelectUnit.
		await clickEl(host.querySelector('[data-testid="plan-node-u5"]')!);
		assert.deepEqual(activated, []);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u5");
		assert.match(host.querySelector('[data-testid="topic-preview-missing"]')?.textContent ?? "", /Logarithmic Functions/);
		assert.match(host.querySelector('[data-testid="topic-preview-action"]')?.textContent ?? "", /Start early/);

		// Arrow key moves selection to another node without creating a session.
		await keyDownEl(host.querySelector('[data-testid="plan-node-u5"]')!, "ArrowDown");
		const afterArrow = host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id");
		assert.equal(afterArrow !== null && afterArrow !== "u5", true, "ArrowDown moved preview to another unit");
		assert.deepEqual(activated, [], "ArrowDown must never call onSelectUnit");

		// Enter previews node u4 (unavailable) without calling onSelectUnit; explicit action stays disabled.
		await keyDownEl(host.querySelector('[data-testid="plan-node-u4"]')!, "Enter");
		assert.deepEqual(activated, []);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u4");
		assert.match(host.querySelector('[data-testid="topic-preview-status"]')?.textContent ?? "", /Unavailable/);
		assert.equal(host.querySelector<HTMLButtonElement>('[data-testid="topic-preview-action"]')?.disabled, true);

		// Sub-slop pen wobble on u5 selects it; drag pan >= 6px suppresses selection change.
		const viewport = host.querySelector('[data-testid="plan-popup-viewport"]')!;
		const u5 = host.querySelector('[data-testid="plan-node-u5"]')!;
		await pointerEv("pointerdown", u5, { clientX: 50, clientY: 50, pointerType: "pen", pointerId: 3 });
		await pointerEv("pointermove", viewport, { clientX: 56, clientY: 58, pointerType: "pen", pointerId: 3 }); // 10px < 12px
		await pointerEv("pointerup", viewport, { clientX: 56, clientY: 58, pointerType: "pen", pointerId: 3 });
		await clickEl(u5);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u5");
		assert.deepEqual(activated, []);

		const u1 = host.querySelector('[data-testid="plan-node-u1"]')!;
		await pointerEv("pointerdown", u1, { clientX: 50, clientY: 50, pointerType: "touch", pointerId: 4 });
		await pointerEv("pointermove", viewport, { clientX: 70, clientY: 50, pointerType: "touch", pointerId: 4 }); // 20px >= 6px
		await pointerEv("pointerup", viewport, { clientX: 70, clientY: 50, pointerType: "touch", pointerId: 4 });
		await clickEl(u1);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u5", "drag suppressed selection change");

		// Explicit action button fires onSelectUnit("u5") once.
		await clickEl(host.querySelector('[data-testid="topic-preview-action"]')!);
		assert.deepEqual(activated, ["u5"]);
	});

	it("disables action buttons when busy and responds to external selectedUnitId via viewRequest", async () => {
		const activated: string[] = [];
		function Harness() {
			const [req, setReq] = useState(1);
			const [extSel, setExtSel] = useState<string | null>("u1");
			const [busy, setBusy] = useState(true);
			return (
				<>
					<button type="button" data-testid="bump" onClick={() => { setExtSel("u2"); setReq((n) => n + 1); setBusy(false); }}>
						browse u2
					</button>
					<PlanPopup
						messages={[]}
						initialView="topic"
						viewRequest={req}
						onClose={() => {}}
						topic={{
							title: "Calculus",
							tree: TWELVE_UNIT_TREE,
							currentUnitId: "u1",
							selectedUnitId: extSel,
							busy,
							statusOf: (id) => (id === "u1" ? "visited" : "upcoming"),
							unitSessions: TWELVE_UNIT_META.unitSessions,
							onSelectUnit: (id) => activated.push(id),
						}}
					/>
				</>
			);
		}

		const host = await mount(<Harness />);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u1");
		const actionBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-preview-action"]')!;
		assert.equal(actionBtn.disabled, true, "disabled when busy");
		await clickEl(actionBtn);
		assert.deepEqual(activated, []);

		await clickEl(host.querySelector('[data-testid="bump"]')!);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u2");
		await clickEl(host.querySelector('[data-testid="topic-preview-action"]')!);
		assert.deepEqual(activated, ["u2"]);
	});
});

describe("PlanPopup split preview label and blocked reason", async () => {
	const { PlanPopup } = await import("../components/plan-block.tsx");

	it("renders splitLabel preview on an enabled button and invokes onSplitRemaining", async () => {
		let splits = 0;
		const host = await mount(
			<PlanPopup
				messages={[]}
				treeOverride={SESSION_TREE}
				onClose={() => {}}
				onSplitRemaining={() => { splits++; }}
				splitLabel="Continue in a new lesson from Domain and range · 4 steps"
			/>,
		);
		const btn = host.querySelector<HTMLButtonElement>('[data-testid="plan-split-remaining"]')!;
		assert.equal(btn.disabled, false);
		assert.match(btn.textContent ?? "", /Continue in a new lesson from Domain and range · 4 steps/);
		await clickEl(btn);
		assert.equal(splits, 1);
	});

	it("renders disabled button with linked blocked splitReason when onSplitRemaining is absent", async () => {
		const host = await mount(
			<PlanPopup
				messages={[]}
				treeOverride={SESSION_TREE}
				onClose={() => {}}
				splitLabel="Split remaining"
				splitReason="Finish this check first"
			/>,
		);
		const btn = host.querySelector<HTMLButtonElement>('[data-testid="plan-split-remaining"]')!;
		const reason = host.querySelector('[data-testid="plan-split-reason"]')!;
		assert.equal(btn.disabled, true);
		assert.equal(btn.getAttribute("aria-describedby"), reason.id);
		assert.equal(reason.textContent, "Finish this check first");
		await clickEl(btn);
	});
});

describe("app/phone.css multi-session touch rules", () => {
	it("keeps tablet map targets separate from phone and Electron layouts", () => {
		const tablet = readFileSync(path.resolve(import.meta.dirname, "../app/topic-touch.css"), "utf8");
		assert.match(tablet, /@media \(any-pointer: coarse\) and \(min-width: 640px\) \{\s*html:not\(\.lh-electron\)/);
		assert.match(tablet, /\[data-phone="topic-strip"\][\s\S]*?min-height:\s*2\.75rem;/);
		assert.match(readFileSync(path.resolve(import.meta.dirname, "../app/layout.tsx"), "utf8"), /import "\.\/topic-touch\.css"/);
	});

	const css = readFileSync(path.resolve(import.meta.dirname, "../app/phone.css"), "utf8");
	const start = css.indexOf("Multi-session topics");
	const section = css.slice(start);

	it("uses 44px touch targets and wraps plan popup header/footer safely for 320px/390px", () => {
		assert.ok(start > 0, "multi-session section exists in app/phone.css");
		assert.match(section, /\[data-phone="topic-strip"\] button[\s\S]*?min-height:\s*2\.75rem;/);
		assert.match(section, /\[data-phone="topic-strip"\] \[data-testid="topic-unit-bar-map"\][\s\S]*?min-width:\s*0;/);
		assert.match(section, /\[data-phone="plan-popup-head"\][\s\S]*?flex-wrap:\s*wrap;/);
		assert.match(section, /\[data-phone="plan-popup-foot"\][\s\S]*?flex-wrap:\s*wrap;/);
		assert.match(section, /\[data-phone="topic-choice-row"\] button/);
		assert.match(section, /\[data-phone="topic-preview"\]/);
	});
});
