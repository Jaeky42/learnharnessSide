import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { rightPanelLayouts, type PanelLayout } from "../components/right-panel-layout.ts";
import { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY } from "../components/right-panel-state.ts";
import { NATIVE_PLAN_IDENTITY } from "../components/session-plan-opening.ts";
import type { LhMessage, PlanTree, SideChatThread, PluginSidePanelRegistration } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const KEY = "lh:right-panel-layout";
const sessionKey = ["session", "one"] as const;
const pluginIdentity = ["plugin", "fixture", "notes"] as const;
const earlier = { ...fauxAssistantMessage("Earlier synthetic explanation."), id: "earlier" };
const current = { ...fauxAssistantMessage("Current synthetic explanation."), id: "current" };
const messages: LhMessage[] = [earlier, { role: "user", id: "answer", timestamp: 2, content: "Understood." }, current];
const thread: SideChatThread = { id: "legacy-earlier", anchor: { messageId: "earlier", partId: "earlier-t0", blockIndex: 0, blockText: "Earlier synthetic explanation." },
	open: true, createdAt: "2026-11-06T00:00:00Z", messages: [
		{ id: "ask", role: "user", text: "Why this earlier step?", at: "2026-11-06T00:00:01Z" },
		{ id: "answer", role: "assistant", text: "Saved earlier answer.", at: "2026-11-06T00:00:02Z" },
	] };
const nativeIntent = { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread: { threadId: thread.id, segmentId: "earlier" } };
const stored = (layout: PanelLayout, version = 1) => new Map([[KEY, JSON.stringify({ version, views: [{ key: sessionKey, layout }] })]]);
const remembered = (visible: boolean): PanelLayout => ({ entries: [nativeIntent], recent: [NATIVE_SIDE_PANEL_IDENTITY], active: NATIVE_SIDE_PANEL_IDENTITY, visible });
const settled = () => new Response(`${JSON.stringify({ type: "thread", thread })}\n${JSON.stringify({ type: "done", thread })}\n`);
const listed = (threads = [thread], answering: Record<string, string> = {}) => Response.json({ threads, answering });

/** Real Chat, page boundary, right split, storage and plugin registration;
 * only the browser APIs and same-origin record reads are synthetic. */
async function fixture(storage = new Map<string, string>(), { list = () => listed(), recordMessages = messages }: {
	list?: () => Response | Promise<Response>; recordMessages?: LhMessage[];
} = {}) {
	let listRead = list, attachRead = settled as () => Response | Promise<Response>;
	let registration!: PluginSidePanelRegistration;
	const pluginMounts: AbortSignal[] = [], pluginCleanups: AbortSignal[] = [];
	const requests: { url: string; init?: RequestInit }[] = [];
	const chat = <Chat chatId="one" title="Native restoration fixture" initialMessages={recordMessages} initialConfigured={false} />;
	const view = (hidden = false) => <PathnameContext.Provider value={hidden ? "/" : "/chat/one"}>
		<React.Activity mode={hidden ? "hidden" : "visible"}>{chat}</React.Activity>
	</PathnameContext.Provider>;
	const f = await mountPluginChrome({ activate(ctx) {
		registration = ctx.registerSidePanel({ id: "notes", title: "Notes", mount(root, context) {
			pluginMounts.push(context.signal);
			const input = root.ownerDocument.createElement("input"); input.dataset.notesInput = ""; root.append(input);
			return () => { pluginCleanups.push(context.signal); };
		} });
	} }, view(), {
		pathname: "/chat/one",
		prepareDom(dom) {
			const previous: { object: object; key: string; descriptor?: PropertyDescriptor }[] = [];
			const define = (object: object, key: string, descriptor: PropertyDescriptor) => {
				previous.push({ object, key, descriptor: Object.getOwnPropertyDescriptor(object, key) });
				Object.defineProperty(object, key, { configurable: true, ...descriptor });
			};
			define(globalThis, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} } });
			define(dom.window, "location", { value: new URL("http://fixture/chat/one") });
			define(dom.window, "localStorage", { value: { getItem: (key: string) => storage.get(key) ?? null,
				setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
			define(dom.window.HTMLElement.prototype, "getAnimations", { value: () => [] });
			define(dom.window.HTMLElement.prototype, "animate", { value: () => ({ cancel() {}, finished: Promise.resolve() }) });
			define(dom.window.HTMLElement.prototype, "offsetWidth", { get(this: HTMLElement) { return this.clientWidth; } });
			return () => { for (const { object, key, descriptor } of previous.reverse()) {
				if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key);
			} };
		},
		fetch: async (input, init) => {
			const url = String(input);
			requests.push({ url, init });
			if (init?.method && init.method !== "GET") throw new Error(`Unexpected record mutation: ${init.method} ${url}`);
			if (url === "/api/chats/one/side-chats") return listRead();
			if (url === `/api/chats/one/side-chats/${thread.id}`) return attachRead();
			if (url === "/api/chats/one") return Response.json({ id: "one", messages: recordMessages });
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/chats") return Response.json({ chats: [] });
			if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: [] });
			if (url === "/api/graph/costs") return Response.json(null);
			throw new Error(`Unexpected fixture request: ${url}`);
		},
	});
	return { ...f, requests, pluginMounts, pluginCleanups,
		panel() { const panel = findCurrentSurfaceBoundary(document)?.rightPanel; assert.ok(panel); return panel; },
		layout: () => rightPanelLayouts(document).get(sessionKey),
		async enter(hidden = false) { await f.render(view(hidden)); },
		async openPlugin() { await act(async () => { registration.open(); }); },
		setList(read: typeof listRead) { listRead = read; },
		setAttach(read: typeof attachRead) { attachRead = read; },
		async clickSelector(selector: string) { const node = document.querySelector<HTMLElement>(selector); assert.ok(node, selector); await f.click(node); },
		assertReadOnly() { assert.deepEqual(requests.filter(({ init }) => init?.method && init.method !== "GET").map(({ url, init }) => `${init!.method} ${url}`), []); },
	};
}

// FORK (Tutor) The fork never restores an upstream side-question dock. Its
// saved conversation still belongs to Tutor. Plan and plugin tabs stay usable.
for (const visible of [true, false]) test(`Tutor owns older answers with a saved ${visible ? "visible" : "hidden"} side tab`, async () => {
	const f = await fixture(stored(remembered(visible)));
	try {
		const check = () => {
			assert.equal(f.panel().getSnapshot().entries.some(entry => entry.id === NATIVE_SIDE_PANEL), false);
			assert.equal(document.querySelector("[data-side-segment-id], [data-testid=side-thread-input]"), null);
		};
		check();
		await f.openPlugin();
		assert.ok(f.panel().getSnapshot().entries.some(entry => entry.identity?.[0] === "plugin"));
		await f.enter(true);
		await f.enter();
		check();
		await f.clickSelector('[data-testid="side-tutor-toggle"]');
		assert.match(document.querySelector('[data-testid="side-tutor"]')!.textContent!, /Saved earlier answer/);
		f.assertReadOnly();
	} finally { await f.close(); }
});

const planTree = { version: 1, nodes: [{ id: "intro", title: "Synthetic plan node" }], edges: [] } satisfies PlanTree;
const planMessages: LhMessage[] = [
	{ ...fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: "graph TD\n  intro[Synthetic plan node]" }, { id: "plan_call" })], { stopReason: "toolUse" }), id: "plan_message" },
	{ id: "plan_result", role: "toolResult", toolName: "plan_init", toolCallId: "plan_call", isError: false, timestamp: 1,
		content: [{ type: "text", text: "Plan saved" }], details: { ok: true, tree: planTree } },
	...messages,
];
const planLayout: PanelLayout = { entries: [{ id: NATIVE_PLAN_IDENTITY }, { id: pluginIdentity }],
	recent: [NATIVE_PLAN_IDENTITY, pluginIdentity], active: pluginIdentity, visible: true };
const planPopup = () => document.querySelector<HTMLElement>('[data-testid="plan-popup"]');

test("actual Chat restores Plan straight into its tab from saved session content; Unpin returns only a live cover", async () => {
	const f = await fixture(stored(planLayout, 2), { recordMessages: planMessages });
	try {
		const panel = f.panel();
		const snapshot = panel.getSnapshot();
		const plan = snapshot.entries.find(entry => entry.identity?.[0] === NATIVE_PLAN_IDENTITY[0]);
		const popup = planPopup();
		assert.ok(plan);
		assert.ok(popup && plan.root.contains(popup));
		assert.match(popup.textContent!, /Synthetic plan node/);
		assert.equal(plan.root.hidden, true, "restoration must not select Plan over the saved active plugin tab");
		assert.equal(findCurrentSurfaceBoundary(document)?.controller.getTopLayer(), null, "pinned restoration does not register a cover");
		assert.deepEqual(f.layout(), planLayout);
		await act(async () => panel.select(plan.id));
		await f.clickSelector('[aria-label="Unpin Plan"]');
		assert.equal(planPopup(), popup, "Unpin moves the live diagram back to a cover without remounting it");
		assert.ok(popup.closest('[data-session-surface-mounts]'));
		assert.equal(f.layout().entries.some(entry => entry.id[0] === NATIVE_PLAN_IDENTITY[0]), false);
		assert.equal(f.layout().floating?.some(entry => entry.id[0] === NATIVE_PLAN_IDENTITY[0]) ?? false, false);
		await f.enter(true);
		await f.enter();
		assert.equal(planPopup(), null, "an unpinned native Plan cover does not reopen on re-entry");
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("actual Chat does not restore a saved Plan pin without a session plan", async () => {
	const f = await fixture(stored(planLayout, 2));
	try {
		assert.equal(planPopup(), null);
		assert.deepEqual(f.panel().getSnapshot().entries.map(entry => entry.identity), [pluginIdentity]);
		assert.deepEqual(f.layout(), { entries: [{ id: pluginIdentity }], recent: [pluginIdentity], active: pluginIdentity, visible: true });
		f.assertReadOnly();
	} finally { await f.close(); }
});
