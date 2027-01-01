/**
 * FORK (multi-session topics): UI & interaction tests for Multi-Session Topics:
 * - MultiSessionControl pill on DraftShell (teach vs practice) + startDraftSession payload
 * - Two-level PlanPopup ("This session" | "Full topic"), unit selection, split button,
 *   and tap-safe pan/zoom (6px finger/mouse slop, 12px Apple Pencil slop, post-pan click suppression)
 * - SidebarFolderRow Topic icon & completed/total unit progress count
 * - NotesDrawer "This topic" filter label & cross-unit sibling session scoping
 * - Chat lesson screen zero-extra-request invariant, Topic breadcrumb bar, inline cards, & 2-compaction split banner
 */

import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import type { PlanTree, SourceOrganization, TopicMeta } from "../src/core/index.ts";
import type { NotesTree, NotesTreeNote } from "../src/core/notes.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const localStore = new Map<string, string>();
const sessionStore = new Map<string, string>();

const makeStorage = (map: Map<string, string>) => ({
	getItem: (k: string) => map.get(k) ?? null,
	setItem: (k: string, v: string) => void map.set(k, String(v)),
	removeItem: (k: string) => void map.delete(k),
	clear: () => void map.clear(),
});

Object.assign(dom.window, {
	innerWidth: 1024,
	innerHeight: 768,
	localStorage: makeStorage(localStore),
	sessionStorage: makeStorage(sessionStore),
	matchMedia: () => ({
		matches: false,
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
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
});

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
after(restoreModalDom);

const originalFetch = globalThis.fetch;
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
	localStore.clear();
	sessionStore.clear();
});

afterEach(async () => {
	for (const { root, host } of mountedRoots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	globalThis.fetch = originalFetch;
	localStore.clear();
	sessionStore.clear();
});

const SESSION_TREE: PlanTree = {
	nodes: [
		{ id: "s1", title: "Session step 1" },
		{ id: "s2", title: "Session step 2" },
	],
	edges: [{ from: "s1", to: "s2" }],
	version: 1,
};

const TOPIC_TREE: PlanTree = {
	nodes: [
		{ id: "u1", title: "Unit 1: Vector Spaces" },
		{ id: "u2", title: "Unit 2: Linear Maps" },
		{ id: "u3", title: "Unit 3: Eigenvalues" },
	],
	edges: [
		{ from: "u1", to: "u2" },
		{ from: "u2", to: "u3" },
	],
	version: 1,
};

describe("1. MultiSessionControl on DraftShell & startDraftSession", async () => {
	const { DraftShell, startDraftSession } = await import("../components/new-session.tsx");

	it("renders and toggles Multi-session in teach mode, updates empty-state copy, and hides in practice mode", async () => {
		function Harness({ mode }: { mode: "teach" | "practice" }) {
			const [multi, setMulti] = useState(false);
			return (
				<DraftShell
					busy={false}
					text=""
					onChange={() => {}}
					onSend={() => {}}
					mode={mode}
					multiSession={multi}
					onToggleMultiSession={() => setMulti((v) => !v)}
				/>
			);
		}

		const teachHost = await mount(<Harness mode="teach" />);
		const pill = teachHost.querySelector('[data-testid="multi-session-pill"]');
		assert.equal(pill !== null, true, "multi-session pill renders in teach mode");
		assert.equal(pill!.getAttribute("data-phone"), "multi-session-pill");
		assert.equal(pill!.getAttribute("aria-pressed"), "false");
		assert.match(teachHost.textContent ?? "", /The teacher will open by probing what you already know\./);

		await clickEl(pill!);
		assert.equal(pill!.getAttribute("aria-pressed"), "true");
		assert.match(teachHost.textContent ?? "", /The teacher will probe your background and map out a multi-session topic\./);

		const practiceHost = await mount(<Harness mode="practice" />);
		assert.equal(practiceHost.querySelector('[data-testid="multi-session-pill"]') === null, true, "absent in practice mode");
	});

	it("startDraftSession sends multiSession: true only for teach drafts with multiSession enabled", async () => {
		const bodies: unknown[] = [];
		const fakeFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
			bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
			return new Response(JSON.stringify({ id: `chat_${bodies.length}` }), { status: 200 });
		}) as typeof fetch;

		const target1 = await startDraftSession("Learn linear algebra", fakeFetch, undefined, undefined, undefined, undefined, true);
		assert.equal(target1, "/chat/chat_1");
		assert.deepEqual(bodies[0], { title: "Learn linear algebra", multiSession: true });

		const target2 = await startDraftSession("Single lesson", fakeFetch, undefined, undefined, undefined, undefined, false);
		assert.equal(target2, "/chat/chat_2");
		assert.deepEqual(bodies[1], { title: "Single lesson" });

		const target3 = await startDraftSession("Practice vectors", fakeFetch, "practice", [], undefined, undefined, true);
		assert.equal(target3, "/chat/chat_3");
		assert.deepEqual(bodies[2], { title: "Practice vectors", kind: "practice" });
	});
});

describe("2. Interactive Two-Level PlanPopup & Tap-Safe Pan/Zoom", async () => {
	const { PlanPopup } = await import("../components/plan-block.tsx");

	const popupMessages = [
		{ parts: [{ type: "tool-plan_init", state: "output-available", output: { ok: true, tree: SESSION_TREE } }] },
		{ parts: [{ type: "tool-quiz", state: "output-available", input: { nodeId: "s1" }, output: { correct: true } }] },
	];

	it("switches between This session and Full topic tabs, renders Split remaining on This session, and previews a unit before launching", async () => {
		const selectedUnits: string[] = [];
		let splitClicks = 0;

		const host = await mount(
			<PlanPopup
				messages={popupMessages}
				onClose={() => {}}
				onSplitRemaining={() => {
					splitClicks++;
				}}
				topic={{
					title: "Linear Algebra",
					tree: TOPIC_TREE,
					currentUnitId: "u2",
					statusOf: (id) => (id === "u1" ? "visited" : id === "u2" ? "current" : "upcoming"),
					unitSessions: { u1: "c1", u2: "c2" },
					onSelectUnit: (unitId) => selectedUnits.push(unitId),
				}}
			/>,
		);

		const tabSession = host.querySelector('[data-testid="plan-tab-session"]');
		const tabTopic = host.querySelector('[data-testid="plan-tab-topic"]');
		assert.equal(tabSession !== null && tabTopic !== null, true);
		assert.equal(tabSession!.getAttribute("aria-pressed"), "true");
		assert.equal(tabTopic!.getAttribute("aria-pressed"), "false");

		// Session tab shows session nodes + Split remaining button.
		assert.equal(host.querySelector('[data-testid="plan-node-s1"]') !== null, true);
		assert.equal(host.querySelector('[data-testid="plan-node-u1"]') === null, true);
		const splitBtn = host.querySelector('[data-testid="plan-split-remaining"]');
		assert.equal(splitBtn !== null, true);
		assert.match(splitBtn!.textContent ?? "", /Split remaining into next session/);
		await clickEl(splitBtn!);
		assert.equal(splitClicks, 1);

		// Switch to Full topic tab.
		await clickEl(tabTopic!);
		assert.equal(tabTopic!.getAttribute("aria-pressed"), "true");
		assert.equal(host.querySelector('[data-testid="plan-split-remaining"]') === null, true, "split button only on session tab");
		assert.match(host.textContent ?? "", /Linear Algebra/);
		const u1 = host.querySelector('[data-testid="plan-node-u1"]');
		const u2 = host.querySelector('[data-testid="plan-node-u2"]');
		const u3 = host.querySelector('[data-testid="plan-node-u3"]');
		assert.equal(u1 !== null && u2 !== null && u3 !== null, true);
		assert.equal(u1!.getAttribute("data-status"), "visited");
		assert.equal(u2!.getAttribute("data-status"), "current");
		assert.equal(u3!.getAttribute("data-status"), "upcoming");
		assert.equal(u3!.getAttribute("data-plan-clickable"), "true");

		await clickEl(u3!);
		assert.deepEqual(selectedUnits, []);
		assert.equal(host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id"), "u3");
		await clickEl(host.querySelector('[data-testid="topic-preview-action"]')!);
		assert.deepEqual(selectedUnits, ["u3"]);
	});

	it("preserves unit tap when zoomed in (including sub-slop Pencil/finger wobble) and suppresses click after a drag pan", async () => {
		const selectedUnits: string[] = [];
		const host = await mount(
			<PlanPopup
				messages={popupMessages}
				onClose={() => {}}
				initialView="topic"
				topic={{
					title: "Linear Algebra",
					tree: TOPIC_TREE,
					currentUnitId: "u1",
					statusOf: (id) => (id === "u1" ? "current" : "upcoming"),
					unitSessions: { u1: "c1" },
					onSelectUnit: (unitId) => selectedUnits.push(unitId),
				}}
			/>,
		);

		// Zoom in so !atFloor (panning enabled).
		const zoomInBtn = host.querySelector('button[aria-label="Zoom in"]');
		assert.equal(zoomInBtn !== null, true);
		await clickEl(zoomInBtn!);

		const viewport = host.querySelector('[data-testid="plan-popup-viewport"]')!;
		const u2 = host.querySelector('[data-testid="plan-node-u2"]')!;

		// 1) Apple Pencil tap with 10px wobble (< 12px pen slop) selects a preview.
		await pointerEv("pointerdown", u2, { clientX: 100, clientY: 100, pointerType: "pen", pointerId: 7 });
		await pointerEv("pointermove", viewport, { clientX: 106, clientY: 108, pointerType: "pen", pointerId: 7 }); // hypot = 10 < 12
		await pointerEv("pointerup", viewport, { clientX: 106, clientY: 108, pointerType: "pen", pointerId: 7 });
		await clickEl(u2);
		const selected = () => host.querySelector('[data-testid="topic-preview"]')?.getAttribute("data-unit-id");
		assert.equal(selected(), "u2");
		assert.deepEqual(selectedUnits, []);
		await clickEl(host.querySelector('[data-testid="topic-preview-action"]')!);
		assert.deepEqual(selectedUnits, ["u2"]);

		// 2) Real drag pan (20px >= 6px slop) MUST suppress the trailing click!
		const u3 = host.querySelector('[data-testid="plan-node-u3"]')!;
		await pointerEv("pointerdown", u3, { clientX: 100, clientY: 100, pointerType: "touch", pointerId: 8 });
		await pointerEv("pointermove", viewport, { clientX: 125, clientY: 100, pointerType: "touch", pointerId: 8 }); // 25px >= 6px
		await pointerEv("pointerup", viewport, { clientX: 125, clientY: 100, pointerType: "touch", pointerId: 8 });
		await clickEl(u3);
		assert.equal(selected(), "u2", "post-drag click was cleanly suppressed");
		assert.deepEqual(selectedUnits, ["u2"]);
	});
});

describe("3. SidebarFolderRow Topic badge/progress", async () => {
	const { renderToStaticMarkup } = await import("react-dom/server");
	const { SidebarFolderRow } = await import("../components/sidebar-folders.tsx");

	it("renders unit progress count for Topic folders and omits it for plain folders", () => {
		const topicMeta: TopicMeta = {
			tree: TOPIC_TREE,
			unitSessions: { u1: "c1", u2: "c2" },
			completedUnitIds: ["u1"],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};
		const topicFolder = {
			id: "f_topic",
			name: "Linear Algebra",
			parentId: null,
			createdAt: "2026-12-10T00:00:00.000Z",
			topic: topicMeta,
		};
		const plainFolder = {
			id: "f_plain",
			name: "Misc",
			parentId: null,
			createdAt: "2026-12-10T00:00:00.000Z",
		};

		const topicHtml = renderToStaticMarkup(
			<SidebarFolderRow
				folder={topicFolder}
				depth={0}
				open={true}
				dropActive={false}
				renaming={false}
				draggable={true}
				onToggle={() => {}}
				onContextMenu={() => {}}
				onRename={async () => {}}
				onRenameDone={() => {}}
			/>,
		);
		assert.match(topicHtml, /data-testid="sidebar-folder-topic-count-f_topic"/);
		assert.match(topicHtml, />1\/3<\/span>/);

		const plainHtml = renderToStaticMarkup(
			<SidebarFolderRow
				folder={plainFolder}
				depth={0}
				open={true}
				dropActive={false}
				renaming={false}
				draggable={true}
				onToggle={() => {}}
				onContextMenu={() => {}}
				onRename={async () => {}}
				onRenameDone={() => {}}
			/>,
		);
		assert.doesNotMatch(plainHtml, /sidebar-folder-topic-count/);
	});
});

describe("4. NotesDrawer 'This topic' filter and sibling session scoping", async () => {
	const { NotesDrawer } = await import("../components/notes/notes-drawer.tsx");

	const makeNote = (path: string, sessions: string[]): NotesTreeNote => ({
		path,
		name: path.split("/").pop()!.replace(/\.md$/, ""),
		sessions,
		parent: null,
		words: 20,
		sections: 0,
		mtimeMs: 1,
	});

	it("shows 'This topic' and includes notes from sibling unit sessions when topicChatIds is passed", async () => {
		localStore.set("lh:notes-view", JSON.stringify("session"));
		const notesPayload: NotesTree = {
			status: {
				configured: true,
				vaultPath: "/vault",
				vaultName: "Vault",
				available: true,
				pending: 0,
				attachmentFolder: "LearnHarness/attachments",
			},
			folders: ["Algebra"],
			notes: [
				makeNote("Algebra/Basis.md", ["chat_u1"]),
				makeNote("Algebra/Kernel.md", ["chat_u2"]),
				makeNote("Algebra/Unrelated.md", ["chat_other"]),
			],
			backlinks: {},
		};
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) {
				return new Response(JSON.stringify({ homeFolder: "Algebra" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.startsWith("/api/notes")) {
				return new Response(JSON.stringify(notesPayload), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("{}", { status: 404 });
		}) as typeof fetch;

		const host = await mount(
			<NotesDrawer chatId="chat_u2" topicChatIds={["chat_u1", "chat_u2"]} onClose={() => {}} />,
		);
		await act(async () => new Promise((r) => setTimeout(r, 30)));

		const filterText = host.querySelector('[data-phone="notes-filter"]')?.textContent ?? "";
		assert.match(filterText, /This topic/);
		assert.doesNotMatch(filterText, /This session/);

		const noteNames = [...host.querySelectorAll('[data-testid="notes-tree-note"]')].map((el) => (el.textContent ?? "").trim());
		assert.equal(noteNames.some((t) => t.includes("Basis")), true, "includes sibling unit 1 note");
		assert.equal(noteNames.some((t) => t.includes("Kernel")), true, "includes current unit 2 note");
		assert.equal(noteNames.some((t) => t.includes("Unrelated")), false, "excludes non-topic session note");
	});
});

describe("5. Chat Topic Breadcrumb Bar, Inline Cards & 2-Compaction Split Banner", async () => {
	const { Chat } = await import("../components/chat.tsx");
	const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx");

	it("renders Topic unit bar, inline topic_unit_complete card, and dismissible 2-compaction split banner", async () => {
		const org: SourceOrganization = {
			version: 1,
			folders: [
				{
					id: "f_lin",
					name: "Linear Algebra",
					parentId: null,
					createdAt: "2026-12-10T00:00:00.000Z",
					topic: {
						tree: TOPIC_TREE,
						unitSessions: { u1: "chat_u1" },
						completedUnitIds: ["u1"],
						updatedAt: "2026-12-10T00:00:00.000Z",
					},
				},
			],
			placements: { chat_u1: { folderId: "f_lin" } },
		};

		const zeroUsage = {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};

		const messages: LhMessage[] = [
			{
				id: "m_topic_init",
				role: "assistant",
				provider: "fixture",
				api: "openai-completions",
				model: "fixture",
				stopReason: "toolUse",
				usage: zeroUsage,
				timestamp: 1,
				content: [
					{ type: "toolCall", id: "call_tinit", name: "topic_plan_init", arguments: {} },
					{ type: "toolCall", id: "call_pinit", name: "plan_init", arguments: {} },
					{ type: "toolCall", id: "call_q1", name: "quiz", arguments: { type: "check", explanation: "A is a basis.", nodeId: "s1", question: "Q1?", options: [{ value: "A", label: "A" }, { value: "B", label: "B" }], correctAnswer: "A" } },
				],
			},
			{
				id: "r_tinit",
				role: "toolResult",
				toolCallId: "call_tinit",
				toolName: "topic_plan_init",
				content: [{ type: "text", text: "ok" }],
				details: { ok: true, topicTitle: "Linear Algebra", folderId: "f_lin", tree: TOPIC_TREE, activeUnitId: "u1" } as never,
				isError: false,
				timestamp: 2,
			},
			{
				id: "r_pinit",
				role: "toolResult",
				toolCallId: "call_pinit",
				toolName: "plan_init",
				content: [{ type: "text", text: "ok" }],
				details: { ok: true, tree: SESSION_TREE } as never,
				isError: false,
				timestamp: 3,
			},
			{
				id: "r_q1",
				role: "toolResult",
				toolCallId: "call_q1",
				toolName: "quiz",
				content: [{ type: "text", text: "ok" }],
				details: {
					kind: "quiz",
					tool: "quiz",
					questionText: "Q1?",
					options: [{ index: 1, label: "A" }, { index: 2, label: "B" }],
					dontKnow: false,
					answers: [{ index: 1, label: "A" }],
					correct: true,
					correctIndices: [1],
					answeredAt: "2026-12-10T00:00:00.000Z",
				} as never,
				isError: false,
				timestamp: 4,
			},
			{
				id: "c_1",
				role: "custom",
				customType: "compaction",
				content: "[SESSION HISTORY COMPACTED] summary 1",
				display: false,
				details: { firstKeptMessageId: "m_topic_init", tokensBefore: 50000 },
				timestamp: 5,
			},
			{
				id: "c_2",
				role: "custom",
				customType: "compaction",
				content: "[SESSION HISTORY COMPACTED] summary 2",
				display: false,
				details: { firstKeptMessageId: "m_topic_init", tokensBefore: 60000 },
				timestamp: 6,
			},
			{
				id: "m_ucomplete",
				role: "assistant",
				provider: "fixture",
				api: "openai-completions",
				model: "fixture",
				stopReason: "toolUse",
				usage: zeroUsage,
				timestamp: 7,
				content: [
					{ type: "toolCall", id: "call_ucomp", name: "topic_unit_complete", arguments: {} },
				],
			},
			{
				id: "r_ucomp",
				role: "toolResult",
				toolCallId: "call_ucomp",
				toolName: "topic_unit_complete",
				content: [{ type: "text", text: "done" }],
				details: {
					ok: true,
					folderId: "f_lin",
					topicTitle: "Linear Algebra",
					completedUnitId: "u1",
					completedUnitTitle: "Unit 1: Vector Spaces",
					summary: "Mastered bases and dimension.",
					nextUnits: [{ unitId: "u2", title: "Unit 2: Linear Maps", order: 2 }],
				} as never,
				isError: false,
				timestamp: 8,
			},
			{
				id: "m_closing",
				role: "assistant",
				provider: "fixture",
				api: "openai-completions",
				model: "fixture",
				stopReason: "stop",
				usage: zeroUsage,
				timestamp: 9,
				content: [{ type: "text", text: "Ready for Unit 2 whenever you are!" }],
			},
		];

		let topicRequests = 0;
		let orgRequests = 0;
		const fixture = await mountPluginChrome(
			{ activate() {} },
			<Chat chatId="chat_u1" title="Unit 1: Vector Spaces" initialMessages={messages} />,
			{
				pathname: "/chat/chat_u1",
				prepareDom(d) {
					const proto = d.window.HTMLElement.prototype;
					const savedAnim = Object.getOwnPropertyDescriptor(proto, "getAnimations");
					const savedLoc = Object.getOwnPropertyDescriptor(d.window, "location");
					const savedLs = Object.getOwnPropertyDescriptor(d.window, "localStorage");
					const values = new Map<string, string>();
					Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
					Object.defineProperty(d.window, "location", { configurable: true, value: new URL("http://fixture/chat/chat_u1") });
					Object.defineProperty(d.window, "localStorage", {
						configurable: true,
						value: {
							getItem: (k: string) => values.get(k) ?? null,
							setItem: (k: string, v: string) => values.set(k, v),
							removeItem: (k: string) => values.delete(k),
						},
					});
					return () => {
						if (savedAnim) Object.defineProperty(proto, "getAnimations", savedAnim);
						if (savedLoc) Object.defineProperty(d.window, "location", savedLoc);
						if (savedLs) Object.defineProperty(d.window, "localStorage", savedLs);
					};
				},
				fetch: async (input) => {
					const url = String(input);
					if (url === "/api/chats/chat_u1/topic") {
						topicRequests++;
						return Response.json({ folder: org.folders[0], states: { u1: "complete", u2: "upcoming", u3: "upcoming" }, unavailable: [] });
					}
					if (url === "/api/graph/sources") {
						orgRequests++;
						return Response.json({ organization: org });
					}
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({});
					if (url.startsWith("/api/chats/chat_u1?only=turns") || url.startsWith("/api/chats/chat_u1?view=stats")) {
						return Response.json({ turns: [] });
					}
					if (url.startsWith("/api/graph/coverage") || url.includes("only=coverage")) {
						return Response.json({ coverage: null });
					}
					if (url === "/api/chats/chat_u1") return Response.json({ id: "chat_u1", messages });
					if (url === "/api/chats/chat_u1/side-chats") return Response.json({ threads: [] });
					if (url === "/api/jobs?chatId=chat_u1") return Response.json({ jobs: [], turnInFlight: false });
					return Response.json({});
				},
			},
		);

		try {
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			const doc = fixture.document;
			assert.equal(topicRequests, 1);
			assert.equal(orgRequests, 0, "no graph-wide request for a single topic");

			// Breadcrumb strip
			const strip = doc.querySelector('[data-testid="topic-unit-bar"]');
			assert.equal(strip !== null, true, "topic-unit-bar rendered");
			assert.match(strip!.querySelector('[data-testid="topic-unit-bar-map"]')?.getAttribute("aria-label") ?? "", /Linear Algebra · Unit 1 of 3/);
			assert.equal(doc.querySelector<HTMLButtonElement>('[data-testid="topic-unit-prev"]')?.disabled, true);
			assert.equal(doc.querySelector<HTMLButtonElement>('[data-testid="topic-unit-next"]')?.disabled, false);

			// Inline cards
			assert.equal(doc.querySelector('[data-testid="topic-plan-init-card"]') !== null, true);
			const completeCard = doc.querySelector('[data-testid="topic-unit-complete-card"]');
			assert.equal(completeCard !== null, true);
			assert.match(completeCard!.textContent ?? "", /Unit complete: Unit 1: Vector Spaces/);
			assert.match(completeCard!.textContent ?? "", /Continue · Unit 2: Linear Maps →/);

			// 2-compaction split banner + dismiss persistence
			const banner = doc.querySelector('[data-testid="topic-split-banner"]');
			assert.equal(banner !== null, true, "2-compaction split banner rendered");
			assert.match(banner!.textContent ?? "", /2 compactions reached/);
			const dismissBtn = doc.querySelector<HTMLElement>('[data-testid="topic-split-banner-dismiss"]')!;
			await fixture.click(dismissBtn);
			assert.equal(doc.querySelector('[data-testid="topic-split-banner"]') === null, true, "split banner dismissed");
		} finally {
			await fixture.close();
		}
	});

	it("makes zero topic or organization requests on a regular non-topic session", async () => {
		let orgRequests = 0;
		const fixture = await mountPluginChrome(
			{ activate() {} },
			<Chat chatId="chat_plain" title="Plain lesson" initialMessages={[]} />,
			{
				pathname: "/chat/chat_plain",
				prepareDom(d) {
					const proto = d.window.HTMLElement.prototype;
					const savedAnim = Object.getOwnPropertyDescriptor(proto, "getAnimations");
					const savedLoc = Object.getOwnPropertyDescriptor(d.window, "location");
					const savedLs = Object.getOwnPropertyDescriptor(d.window, "localStorage");
					const values = new Map<string, string>();
					Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
					Object.defineProperty(d.window, "location", { configurable: true, value: new URL("http://fixture/chat/chat_plain") });
					Object.defineProperty(d.window, "localStorage", {
						configurable: true,
						value: {
							getItem: (k: string) => values.get(k) ?? null,
							setItem: (k: string, v: string) => values.set(k, v),
							removeItem: (k: string) => values.delete(k),
						},
					});
					return () => {
						if (savedAnim) Object.defineProperty(proto, "getAnimations", savedAnim);
						if (savedLoc) Object.defineProperty(d.window, "location", savedLoc);
						if (savedLs) Object.defineProperty(d.window, "localStorage", savedLs);
					};
				},
				fetch: async (input) => {
					const url = String(input);
					if (url === "/api/chats/chat_plain/topic" || url === "/api/sources/organization" || url === "/api/graph/sources") {
						orgRequests++;
						return Response.json({ organization: { version: 1, folders: [], placements: {} } });
					}
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({});
					if (url === "/api/chats/chat_plain/side-chats") return Response.json({ threads: [] });
					if (url.startsWith("/api/chats/chat_plain")) return Response.json({ id: "chat_plain", messages: [], turns: [] });
					if (url === "/api/jobs?chatId=chat_plain") return Response.json({ jobs: [], turnInFlight: false });
					return Response.json({});
				},
			},
		);

		try {
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.equal(orgRequests, 0, "regular session must make ZERO organization requests");
			assert.equal(fixture.document.querySelector('[data-testid="topic-unit-bar"]') === null, true);
		} finally {
			await fixture.close();
		}
	});

	it("preserves initialPromptOwed and unconfirmed conversation state on synthetic topic-handoff seeds, and prefers trimmed treeOverride after a split", async () => {
		const { buildTopicSeedMessages, createTree } = await import("../src/core/index.ts");
		const { initialPromptOwed } = await import("../components/chat.tsx");
		const { SessionModel } = await import("../components/session-core.ts");
		const { PlanPopup } = await import("../components/plan-block.tsx");

		const splitSeedTree = createTree(
			[
				{ id: "n2", title: "Node 2" },
				{ id: "n3", title: "Node 3" },
			],
			[{ from: "n2", to: "n3" }],
		);
		const unitSeed = buildTopicSeedMessages({
			assessment: { strands: [{ strand: "Basics", assessment: "Solid." }], summary: "Unit 2" },
		});
		const splitSeed = buildTopicSeedMessages({
			assessment: { strands: [{ strand: "Part 1", assessment: "Covered Node 1." }], summary: "Part 2" },
			splitPlanTree: splitSeedTree,
		});

		assert.equal(initialPromptOwed(unitSeed, "Let's plan Unit 2."), true, "unit seed still owes opening prompt");
		assert.equal(initialPromptOwed(splitSeed, "Continue teaching Node 2."), true, "split seed still owes opening prompt");

		const model = new SessionModel({ chatId: "chat_spawned", initialMessages: splitSeed, fetch: async () => Response.json({}) });
		assert.equal(model.getState().hasConfirmedConversation, false, "synthetic seed must not clear stashed openingPrompt");

		// Gate 2 regression: higher-version record.tree (keptTree after split) overrides stale transcript plan_init
		const trimmedTree = { ...createTree([{ id: "n1", title: "Node 1 Only" }], []), version: 2 };
		const oldPlanMsg = {
			parts: [
				{
					type: "tool-plan_init",
					state: "output-available",
					output: {
						ok: true,
						tree: {
							...createTree(
								[
									{ id: "n1", title: "Node 1 Only" },
									{ id: "n2", title: "Carved Node 2" },
								],
								[{ from: "n1", to: "n2" }],
							),
							version: 1,
						},
					},
				},
			],
		};
		const host = await mount(<PlanPopup messages={[oldPlanMsg]} treeOverride={trimmedTree} onClose={() => {}} />);
		assert.equal(host.querySelector('[data-testid="plan-node-n1"]') !== null, true, "kept node renders");
		assert.equal(host.querySelector('[data-testid="plan-node-n2"]') === null, true, "carved node omitted after split");
	});
});
