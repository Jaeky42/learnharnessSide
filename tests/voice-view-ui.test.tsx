/**
 * The voice view of a lesson (components/voice/voice-view.tsx, its talk
 * control and its mount in components/chat.tsx; voice plan, Phase 1). The
 * real lesson screen in a linkedom page, with stand-ins for the browser's
 * WebRTC and microphone and a scripted server: the talk control on the
 * server's teaching lesson only; nothing asked when it is never opened;
 * opening it, the question box answered by tap through the lesson's own
 * answer path, the result handed to the voice, Back to text. Then the view
 * alone with a scripted call: a streamed step spoken, the board filled,
 * Mute and End.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
let cookie = "lh_server=1";
Object.defineProperty(dom.document, "cookie", { configurable: true, get: () => cookie, set: () => {} });
Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => "visible" });
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const computed = () => new Proxy({ getPropertyValue: () => "" } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : "") });
const raf = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 16) as unknown as number;
Object.assign(globalThis, {
	requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id),
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
	IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } },
	getComputedStyle: computed, localStorage: memory(), sessionStorage: memory(), location: new URL("http://localhost/chat/c1"),
});
Object.assign(dom.window, {
	requestAnimationFrame: raf, cancelAnimationFrame: globalThis.cancelAnimationFrame, getComputedStyle: computed,
	localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage, location: globalThis.location, scrollTo() {},
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
Object.assign(globalThis, { window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node });
const proto = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>;
proto.getAnimations ??= () => [];
proto.animate ??= () => ({ finished: Promise.resolve(), cancel() {}, finish() {}, onfinish: null, addEventListener() {} });
proto.scrollTo ??= () => {};
proto.scrollIntoView ??= () => {};
proto.select ??= () => {};
(dom.window.HTMLMediaElement?.prototype as unknown as Record<string, unknown> | undefined)?.play ?? Object.assign(proto, { play: () => Promise.resolve() });

// ─── The browser's WebRTC and microphone, scripted ──────────────────────────
type Listener = (event: unknown) => void;
class Emitter {
	private listeners = new Map<string, Listener[]>();
	addEventListener(type: string, listener: Listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
	emit(type: string, event: unknown = {}) { for (const l of this.listeners.get(type) ?? []) l(event); }
}
class FakeChannel extends Emitter {
	readyState = "open";
	sent: Array<Record<string, unknown>> = [];
	constructor(public label: string) { super(); }
	send(data: string) { this.sent.push(JSON.parse(data)); }
	close() { this.readyState = "closed"; }
	deliver(event: unknown) { this.emit("message", { data: JSON.stringify(event) }); }
}
const peers: FakePeer[] = [];
class FakePeer extends Emitter {
	connectionState = "new"; iceConnectionState = "new"; signalingState = "stable";
	localDescription: { sdp?: string } | null = null;
	channels: FakeChannel[] = [];
	closed = false;
	constructor() { super(); peers.push(this); }
	createDataChannel(label: string) { const c = new FakeChannel(label); this.channels.push(c); return c; }
	addTrack() {}
	async createOffer() { return { type: "offer", sdp: "v=0 offer" }; }
	async setLocalDescription(d: { sdp?: string }) { this.localDescription = d; }
	async setRemoteDescription() {}
	close() { this.closed = true; }
}
const track = { kind: "audio", readyState: "live", muted: false, enabled: true, stop() { this.readyState = "ended"; }, addEventListener() {} };
Object.assign(globalThis, { RTCPeerConnection: FakePeer, MediaStream: class { constructor(public tracks: unknown[]) {} } });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "test", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } } });

const { createRoot } = await import("react-dom/client");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { Chat } = await import("../components/chat.tsx");
const { ActivityProvider } = await import("../components/activity-dock.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { PluginsProvider } = await import("../components/plugins.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
const { SettingsDialogProvider } = await import("../components/settings/settings-dialog.tsx");
const { SidebarProvider } = await import("../components/sidebar.tsx");
const { DEFAULT_THEME } = await import("../src/core/themes.ts");
const { VoiceView } = await import("../components/voice/voice-view.tsx");
const { CloudProvider } = await import("../components/cloud/cloud-state.tsx");
const { KeyboardShortcuts } = await import("../components/keyboard-shortcuts.tsx");
const core = await import("../src/core/index.ts");
const { voiceCallHarness } = await import("./helpers/voice-call-fakes.ts");

const originalFetch = globalThis.fetch;
const roots: { root: Root; host: HTMLElement }[] = [];
afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	globalThis.fetch = originalFetch;
	interpretReplies = [];
	sideReply = null;
	cookie = "lh_server=1";
	peers.length = 0;
	globalThis.localStorage.clear();
});
const settle = (ms = 30) => act(async () => new Promise<void>((r) => setTimeout(r, ms)));
const byTest = (root: ParentNode, id: string) => root.querySelector(`[data-testid='${id}']`) as HTMLElement | null;
const click = async (el: Element | null) => { assert.ok(el, "the control exists"); await act(async () => { (el as HTMLElement).click(); }); await settle(); };

const QUIZ_INPUT = {
	type: "check", nodeId: "n1",
	question: "Why does a longer wire have more resistance?",
	options: [{ label: "More collisions", value: "collide" }, { label: "Voltage drops", value: "volt" }],
	explanation: "Electrons collide with more atoms.",
	correctAnswer: "collide",
};
const lesson = (withQuestion: boolean) => [
	{ id: "m_user", role: "user", content: "Teach me resistance", timestamp: 1 },
	{
		id: "m_teacher", role: "assistant", stopReason: withQuestion ? "toolUse" : "stop", timestamp: 2, api: "x", provider: "x", model: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{ type: "text", text: "Resistance grows with length.\n\n$$R = \\rho L / A$$" }, ...(withQuestion ? [{ type: "toolCall", id: "call_q1", name: "quiz", arguments: QUIZ_INPUT }] : [])],
	},
];

interface Scripted { urls: string[]; posts: Array<{ url: string; body: unknown }> }
/** Phase 2: the interpreter's and the side question's answers, in order. */
let interpretReplies: unknown[] = [];
let sideReply: string | null = null;
function scriptServer(initial: unknown[] = []): Scripted {
	const record = [...initial] as Array<Record<string, unknown>>;
	const urls: string[] = [];
	const posts: Array<{ url: string; body: unknown }> = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		urls.push(url);
		if ((init?.method ?? "GET") === "POST") posts.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
		if (url.startsWith("/api/models")) return Response.json({ providers: [{ id: "openrouter", name: "OpenRouter", keyPresent: true }], models: [], slots: {} });
		if (url.endsWith("/voice/session")) return Response.json({ sessionId: "live_1", sdp: "v=0 answer" });
		if (url.endsWith("/voice/hangup") || url.endsWith("/voice/alive")) return Response.json({ ok: true });
		if (url.endsWith("/voice/interpret")) {
			const next = interpretReplies.shift() ?? { kind: "unclear" };
			const failing = next as { status?: number; code?: string; diag?: unknown };
			if (failing.status) return Response.json({ code: failing.code, error: "x", ...(failing.diag ? { diag: failing.diag } : {}) }, { status: failing.status });
			return Response.json({ interpretation: next });
		}
		if (url === "/api/chats/c1/side-chats" && (init?.method ?? "GET") === "POST") {
			const lines = [{ type: "thread", thread: { id: "side_1", messages: [] } }, { type: "done", thread: { id: "side_1", messages: [{ role: "user", text: "q" }, { role: "assistant", text: sideReply ?? "" }] } }];
			return new Response(lines.map((l) => JSON.stringify(l)).join("\n") + "\n", { headers: { "content-type": "application/x-ndjson" } });
		}
		if (url === "/api/chat") {
			// The server saves the answer as the question call's result.
			const input = (JSON.parse(String(init?.body)) as { input: { type: string; toolCallId: string; answer: unknown } }).input;
			if (input.type === "answer" && !record.some((m) => m.id === "m_answer")) record.push({ id: "m_answer", role: "toolResult", toolCallId: input.toolCallId, toolName: "quiz", content: [{ type: "text", text: "{}" }], details: input.answer, isError: false, timestamp: 3 });
			return new Response("", { status: 200, headers: { "content-type": "application/x-ndjson" } });
		}
		if (url === "/api/chats/c1") return Response.json({ id: "c1", title: "Circuits", kind: "teach", messages: record });
		return Response.json({}, { status: 404 });
	}) as typeof fetch;
	return { urls, posts };
}

async function mountChat(kind: "teach" | "practice", messages: unknown[]) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	await act(async () => root.render(
		<AppRouterContext.Provider value={router}><PathnameContext.Provider value="/chat/c1">
			<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}><PluginsProvider>
				<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}><SidebarProvider><ActivityProvider>
					<InteractionLayersProvider><SettingsDialogProvider>
						<KeyboardShortcuts />
						<Chat chatId="c1" title="Circuits" kind={kind} initialMessages={messages as never} initialConfigured={true} />
					</SettingsDialogProvider></InteractionLayersProvider>
				</ActivityProvider></SidebarProvider></AppearanceProvider>
			</PluginsProvider></ServerEventsProvider>
		</PathnameContext.Provider></AppRouterContext.Provider>,
	));
	await settle(60);
	return host;
}

describe("the talk control", () => {
	it("is on the server's teaching lesson, beside Notes", async () => {
		const server = scriptServer();
		const host = await mountChat("teach", lesson(false));
		const talk = byTest(host, "voice-talk");
		assert.ok(talk);
		assert.equal(talk.getAttribute("aria-label"), core.VOICE_TALK_LABEL);
		assert.equal(talk.previousElementSibling?.getAttribute("data-testid") ?? talk.parentElement?.previousElementSibling?.getAttribute("data-testid"), "notes-chip");
		assert.equal(byTest(document.body, "voice-view"), null, "the view isn't there until opened");
		assert.ok(!server.urls.some((u) => u.includes("/voice/")), "nothing about voice is asked");
		assert.equal(peers.length, 0);
	});
	it("reads nothing about the voice and model choice until the view is opened", async () => {
		scriptServer();
		const reads: string[] = [];
		const storage = globalThis.localStorage as unknown as { getItem: (k: string) => string | null };
		const real = storage.getItem.bind(storage);
		storage.getItem = (k: string) => { reads.push(k); return real(k); };
		try {
			const host = await mountChat("teach", lesson(false));
			assert.ok(byTest(host, "voice-talk"));
			assert.deepEqual(reads.filter((k) => k.startsWith("lh:voice")), [], "the lesson never read the voice choice");
			await click(byTest(host, "voice-talk"));
			assert.ok(byTest(document.body, "voice-view"));
			assert.ok(reads.includes("lh:voice:voice") && reads.includes("lh:voice:model"), "opening the view reads it");
		} finally {
			storage.getItem = real;
		}
	});
	it("is not in a practice session", async () => {
		scriptServer();
		const host = await mountChat("practice", [lesson(false)[0]]);
		assert.equal(byTest(host, "voice-talk"), null);
	});
	it("is not outside server mode (the desktop app, local use)", async () => {
		cookie = "";
		scriptServer();
		const host = await mountChat("teach", lesson(false));
		assert.equal(byTest(host, "voice-talk"), null);
	});
});

describe("the voice view in the lesson", () => {
	it("opens over an inert lesson, reads the open question, takes a tap through the lesson's answer path, then Back to text", async () => {
		const server = scriptServer(lesson(true));
		const host = await mountChat("teach", lesson(true));
		await click(byTest(host, "voice-talk"));
		const view = byTest(document.body, "voice-view");
		assert.ok(view);
		assert.ok(host.querySelector("[data-session-surface]")?.hasAttribute("inert"), "the text view is inert under it");
		assert.ok(server.posts.some((p) => p.url === "/api/chats/c1/voice/session"));
		const channel = peers[0]!.channels[0]!;
		await act(async () => { channel.deliver({ type: "session.started" }); });
		await settle();
		const sent = () => channel.sent.filter((e) => e.type === "session.commentary.append" || e.type === "session.thinking.append");
		assert.deepEqual(sent().map((e) => e.type), ["session.thinking.append", "session.commentary.append"]);
		assert.equal(sent()[1]!.content, core.openingNote(true));
		assert.ok(!JSON.stringify(sent()).includes("R = \\\\rho"), "the formula's source never goes to the voice");
		// The board shows the step's formula.
		assert.ok(byTest(view, "voice-question"), "the question box is in the view");
		assert.ok(view.querySelector("[data-voice='board'] [data-voice-visual='math']"));
		// The voice says the opening; then the question goes.
		await act(async () => { channel.deliver({ type: "session.output_transcript.delta", delta: "We were on resistance.", start_ms: 0, end_ms: 100 }); });
		await settle(core.VOICE_HANDOVER_QUIET_MS + 400);
		const ask = sent().at(-1)!;
		assert.match(String(ask.content), /Why does a longer wire have more resistance\?/);
		assert.ok(!String(ask.content).includes("collide") && !String(ask.content).includes("Electrons collide"), "never the answer");
		assert.match(byTest(view, "voice-captions")!.textContent ?? "", /We were on resistance\./);
		// Tap an option, then Submit answer, in the view's own question box.
		const option = [...view.querySelectorAll("[data-testid='voice-question'] button")].find((b) => b.textContent?.includes("Voltage drops"));
		await click(option ?? null);
		// Submit answer is the form's submit button (linkedom doesn't submit a form from a click).
		const form = view.querySelector("[data-testid='voice-question'] form");
		assert.ok(form);
		await act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
		await settle(60);
		const answer = server.posts.find((p) => p.url === "/api/chat");
		assert.ok(answer, "the answer took the lesson's own path");
		const input = (answer.body as { input: { type: string; toolCallId: string; answer: { answers: Array<{ value: string }>; correct: boolean } } }).input;
		assert.equal(input.type, "answer");
		assert.equal(input.toolCallId, "call_q1");
		assert.equal(input.answer.answers[0]!.value, "volt");
		assert.equal(input.answer.correct, false);
		// The result is handed over once the voice is free.
		await act(async () => { channel.deliver({ type: "session.output_transcript.delta", delta: "Question read.", start_ms: 200, end_ms: 300 }); });
		await settle(core.VOICE_HANDOVER_QUIET_MS + 400);
		assert.match(String(sent().at(-1)!.content), /That is not right; the answer is "[AB]: More collisions"/);
		// Back to text: the call ends and the lesson shows again, with the answer.
		await click(byTest(view, "voice-back-to-text"));
		await settle(60);
		assert.equal(byTest(document.body, "voice-view"), null);
		assert.ok(server.posts.some((p) => p.url === "/api/chats/c1/voice/hangup"));
		assert.equal(channel.sent.at(-1)!.type, "session.close");
		assert.equal(host.querySelector("[data-session-surface]")?.hasAttribute("inert"), false);
	});
});

describe("the voice view with a scripted call", () => {
	const text = (id: string, t: string) => ({ type: "text", id, text: t, state: "done" });
	const assistant = (id: string, t: string) => ({ id, role: "assistant" as const, parts: [{ type: "step-start" }, text(`${id}-t0`, t)] });

	it("speaks a streamed step a block at a time, fills the board, Mute, End", async () => {
		const h = voiceCallHarness({ chatId: "c2" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		let closed = 0;
		const render = (messages: unknown[], busy: boolean) => root.render(
			<InteractionLayersProvider><VoiceView chatId="c2" messages={messages as never} busy={busy} pending={null} pluginQuestionOpen={false} onSubmitAnswer={() => undefined} onClose={() => { closed++; }} createCall={() => h.call} /></InteractionLayersProvider>,
		);
		await act(async () => render([], false));
		await h.flush();
		await act(async () => { h.channel.open(); h.channel.deliver({ type: "session.started" }); });
		assert.deepEqual(h.sentOf("session.commentary.append").map((e) => e.content), [core.openingNote(false)]);
		assert.match(byTest(host, "voice-status")!.textContent ?? "", new RegExp(core.VOICE_STATUS.listening));
		await act(async () => render([assistant("local_1", "Ohm's law is simple.\n\n$$V = IR$$\n\nDouble")], true));
		h.tutorSays("Hello.");
		h.advance(core.VOICE_HANDOVER_QUIET_MS + 300);
		await settle();
		assert.equal(h.sentOf("session.commentary.append").at(-1)!.content, core.sayPiece("Ohm's law is simple."));
		h.tutorSays("Ohm's law.");
		h.advance(core.VOICE_HANDOVER_QUIET_MS + 300);
		await settle();
		// The formula's block is complete: the board shows it, and the voice is told.
		assert.ok(host.querySelector("[data-voice='board'] [data-voice-visual='math']"));
		assert.equal(h.sentOf("session.commentary.append").at(-1)!.content, core.boardNote(["math"]));
		await act(async () => { byTest(host, "voice-mute")!.click(); });
		assert.equal(h.call.getState().muted, true);
		assert.equal(byTest(host, "voice-mute")!.textContent, core.VOICE_BUTTON.unmute);
		await act(async () => { byTest(host, "voice-end")!.click(); });
		await h.flush();
		assert.equal(closed, 1);
		assert.equal(h.call.getState().phase, "ended");
		assert.ok(h.requests.some((r) => r.url === "/api/chats/c2/voice/hangup"));
	});

	it("ends the call at once when the session goes to another device, and on a page that is gone", async () => {
		cookie = "lh_server=1; lh_cloud=1";
		let held: Record<string, unknown> = {};
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			if (String(input) === "/api/cloud") return Response.json({ role: "server", held, sync: null, notices: [] });
			return Response.json({ ok: true });
		}) as typeof fetch;
		const handlers = new Map<string, (data: string) => void>();
		const source = { close() {}, onOpen() {}, onEvent: (name: string, cb: (data: string) => void) => { handlers.set(name, cb); } };
		const h = voiceCallHarness({ chatId: "c3" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		await act(async () => root.render(
			<ServerEventsProvider connect={() => source}><CloudProvider><InteractionLayersProvider>
				<VoiceView chatId="c3" messages={[]} busy={false} pending={null} pluginQuestionOpen={false} onSubmitAnswer={() => undefined} onClose={() => undefined} createCall={() => h.call} />
			</InteractionLayersProvider></CloudProvider></ServerEventsProvider>,
		));
		await h.flush();
		await act(async () => { h.channel.open(); h.channel.deliver({ type: "session.started" }); });
		await settle();
		assert.equal(h.call.getState().phase, "live");
		held = { c3: { id: "dev_pc", name: "Desktop", online: true, lastSeenAt: 1, word: "busy" } };
		await act(async () => handlers.get("cloud-changed")?.("{}"));
		await settle(60);
		await h.flush();
		assert.equal(h.call.getState().phase, "ended");
		assert.equal(h.call.getState().endedText, core.VOICE_FAILURE.callDropped);
		assert.equal(h.sentOf("session.close").length, 1);
	});

	it("Esc does nothing under the view; the notes shortcut doesn't reach the lesson under it", async () => {
		scriptServer(lesson(false));
		const host = await mountChat("teach", lesson(false));
		await click(byTest(host, "voice-talk"));
		assert.ok(byTest(document.body, "voice-view"));
		const key = async (init: Record<string, unknown>) => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, keyCode: 0, getModifierState: () => false, ...init });
			await act(async () => { document.body.dispatchEvent(event); });
			await settle();
		};
		await key({ key: "Escape" });
		assert.ok(byTest(document.body, "voice-view"), "the view stays");
		assert.equal(byTest(document.body, "abort-turn-dialog"), null);
		await key({ key: "N", ctrlKey: true, shiftKey: true, code: "KeyN" });
		assert.equal(document.querySelector("[data-testid='notes-drawer']"), null, "no notes drawer under the view");
		await key({ key: "F2", code: "F2" });
		assert.equal(document.querySelector("input[aria-label='Session title']"), null, "no rename under the view");
		await key({ key: "d", ctrlKey: true, code: "KeyD" });
		assert.equal(document.querySelector("[data-testid='dictation-toggle'][aria-pressed='true']"), null, "no dictation under the view");
		// The same key with the view closed opens the drawer (the check above means something).
		await click(byTest(document.body, "voice-back-to-text"));
		await key({ key: "N", ctrlKey: true, shiftKey: true, code: "KeyN" });
		assert.ok(document.querySelector("[data-testid='notes-drawer']"), "the drawer opens in the text view");
		await key({ key: "F2", code: "F2" });
		assert.ok(document.querySelector("input[aria-label='Session title']"), "F2 renames in the text view");
	});
});

describe("Phase 2 fix round: the call ending", () => {
	it("a reading still in flight when the call ends (the session moved) sends nothing", async () => {
		const h = voiceCallHarness({ chatId: "c4" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		const pending = core.pendingQuestionOf(lesson(true) as never)!;
		let release: (v: unknown) => void = () => {};
		let signal = null as AbortSignal | null;
		const submitted: unknown[] = [];
		await act(async () => root.render(
			<InteractionLayersProvider><VoiceView chatId="c4" messages={[]} busy={false} pending={pending} pluginQuestionOpen={false}
				onSubmitAnswer={(answer: unknown) => { submitted.push(answer); }} onClose={() => undefined} createCall={() => h.call}
				interpret={(_text, _mode, request) => { signal = request.signal; return new Promise((r) => { release = r as never; }); }} /></InteractionLayersProvider>,
		));
		await h.flush();
		await act(async () => { h.channel.open(); h.channel.deliver({ type: "session.started" }); });
		await act(async () => { h.channel.deliver({ type: "session.input_transcript.delta", delta: "the one about collisions", start_ms: 0, end_ms: 100 }); });
		await settle(core.VOICE_ANSWER_SETTLE_MS + 300);
		assert.ok(signal, "the words went to the model");
		await act(async () => { await h.call.end("moved"); });
		await h.flush();
		await settle();
		assert.equal((signal as AbortSignal | null)?.aborted, true, "the request is aborted when the call ends");
		release({ kind: "answer", options: [1], confidence: 90, thinking: null });
		await settle(200);
		assert.deepEqual(submitted, [], "nothing is submitted after the call ended");
	});
});

describe("Phase 2 fix round: the question box refusing a send", () => {
	it("a spoken answer the box can't send during compaction is sent once it can, once", async () => {
		const h = voiceCallHarness({ chatId: "c5" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		const pending = core.pendingQuestionOf(lesson(true) as never)!;
		const submitted: Array<{ confidence?: number }> = [];
		const render = (compacting: boolean) => root.render(
			<InteractionLayersProvider><VoiceView chatId="c5" messages={[]} busy={false} pending={pending} pluginQuestionOpen={false} compactionRunning={compacting}
				onSubmitAnswer={(answer: unknown) => { submitted.push(answer as never); }} onClose={() => undefined} createCall={() => h.call} /></InteractionLayersProvider>,
		);
		await act(async () => render(true));
		await h.flush();
		await act(async () => { h.channel.open(); h.channel.deliver({ type: "session.started" }); });
		await act(async () => { h.channel.deliver({ type: "session.input_transcript.delta", delta: "B, 90 percent", start_ms: 0, end_ms: 100 }); });
		await settle(core.VOICE_ANSWER_SETTLE_MS + 300);
		assert.equal(submitted.length, 0, "refused while compaction runs");
		await act(async () => render(false));
		await settle(800);
		assert.equal(submitted.length, 1, "sent once the box can");
		assert.equal(submitted[0]!.confidence, 90);
		await settle(1200);
		assert.equal(submitted.length, 1);
	});
});

describe("Phase 3: the call's time and cost in the view", () => {
	it("nothing before the call went live; the figure once it has; the service's usage preferred; nothing stored", async () => {
		const h = voiceCallHarness({ chatId: "c6" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		(globalThis.localStorage as Storage).clear();
		await act(async () => root.render(
			<InteractionLayersProvider><VoiceView chatId="c6" messages={[]} busy={false} pending={null} pluginQuestionOpen={false} onSubmitAnswer={() => undefined} onClose={() => undefined} createCall={() => h.call} /></InteractionLayersProvider>,
		));
		await h.flush();
		assert.equal(host.querySelector("[data-voice='cost']"), null, "no figure before a call went live");
		await act(async () => { h.channel.open(); h.channel.deliver({ type: "session.started" }); });
		const cost = () => host.querySelector("[data-voice='cost']")?.textContent ?? null;
		assert.match(cost() ?? "", /^0:0\d · (\$0\.00|<\$0\.01)$/);
		await act(async () => { h.channel.deliver({ type: "session.usage.updated", usage: { seconds: 192, active_seconds: 192 } }); });
		assert.equal(cost(), "3:12 · $0.16");
		assert.equal(host.querySelector("[data-voice='cost']")?.getAttribute("aria-label"), null, "plain text, no label");
		assert.equal((globalThis.localStorage as Storage).length, 0, "nothing stored");
	});
});

describe("Phase 3: the \"Don't interrupt\" button", () => {
	it("a toggle beside Mute, remembered per device, the voice told on and off; nothing read before the view opens", async () => {
		const local = globalThis.localStorage as Storage;
		local.clear();
		const reads: string[] = [];
		const getItem = local.getItem.bind(local);
		local.getItem = (key: string) => { reads.push(key); return getItem(key); };
		try {
			scriptServer(lesson(false));
			const lessonHost = await mountChat("teach", lesson(false));
			assert.ok(!reads.includes("lh:voice:no-interrupt"), "the lesson alone reads nothing of voice");
			assert.ok(byTest(lessonHost, "voice-talk"));
		} finally { local.getItem = getItem; }
		const h = voiceCallHarness({ chatId: "c7" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		const render = () => root.render(
			<InteractionLayersProvider><VoiceView chatId="c7" messages={[]} busy={false} pending={null} pluginQuestionOpen={false} onSubmitAnswer={() => undefined} onClose={() => undefined} createCall={() => h.call} /></InteractionLayersProvider>,
		);
		await act(async () => render());
		await h.flush();
		await act(async () => { h.channel.open(); h.channel.deliver({ type: "session.started" }); });
		const button = () => byTest(host, "voice-no-interrupt")!;
		assert.equal(button().getAttribute("aria-pressed"), "false", "off by default");
		assert.equal(button().getAttribute("title"), core.VOICE_NO_INTERRUPT_LABEL);
		assert.equal(button().textContent, core.VOICE_NO_INTERRUPT_LABEL);
		assert.equal(button().nextElementSibling?.getAttribute("data-testid"), "voice-mute", "beside Mute");
		assert.deepEqual(h.sentOf("session.instructions.append"), [], "nothing told while it was never on");
		await act(async () => { button().click(); });
		assert.equal(button().getAttribute("aria-pressed"), "true");
		// The pressed look inverts the colours: one text colour only, or the icon vanishes into the fill (seen in the browser run).
		const pressed = button().className.split(/\s+/);
		assert.ok(pressed.includes("text-background") && !pressed.includes("text-foreground"), button().className);
		assert.ok(pressed.includes("bg-foreground") && !pressed.includes("hover:bg-accent"), button().className);
		assert.equal(local.getItem("lh:voice:no-interrupt"), "on");
		assert.deepEqual(h.sentOf("session.instructions.append").map((e) => e.content), [core.NO_INTERRUPT_ON_NOTE]);
		await act(async () => { button().click(); });
		assert.equal(button().getAttribute("aria-pressed"), "false");
		assert.equal(local.getItem("lh:voice:no-interrupt"), null);
		assert.deepEqual(h.sentOf("session.instructions.append").map((e) => e.content), [core.NO_INTERRUPT_ON_NOTE, core.NO_INTERRUPT_OFF_NOTE]);
		assert.equal(h.call.getState().phase, "live", "switching never restarts the call");
		// Left on: the next view reads it, and the voice is told when its call starts.
		local.setItem("lh:voice:no-interrupt", "on");
		const k = voiceCallHarness({ chatId: "c8" });
		const host2 = document.createElement("div");
		document.body.appendChild(host2);
		const root2 = createRoot(host2);
		roots.push({ root: root2, host: host2 });
		await act(async () => root2.render(<InteractionLayersProvider><VoiceView chatId="c8" messages={[]} busy={false} pending={null} pluginQuestionOpen={false} onSubmitAnswer={() => undefined} onClose={() => undefined} createCall={() => k.call} /></InteractionLayersProvider>));
		await k.flush();
		await act(async () => { k.channel.open(); k.channel.deliver({ type: "session.started" }); });
		assert.equal(byTest(host2, "voice-no-interrupt")!.getAttribute("aria-pressed"), "true");
		assert.deepEqual(k.sentOf("session.instructions.append").map((e) => e.content), [core.NO_INTERRUPT_ON_NOTE]);
		local.clear();
	});
});

describe("the lesson screen and server mode", () => {
	it("the server-mode read lives in the talk control, not in the lesson screen's render", async () => {
		const { readFileSync } = await import("node:fs");
		const chat = readFileSync(new URL("../components/chat.tsx", import.meta.url), "utf8");
		assert.ok(!/useServerMode|isServerMode/.test(chat), "chat.tsx reads no server mode");
		const talk = readFileSync(new URL("../components/voice/voice-talk.tsx", import.meta.url), "utf8");
		assert.match(talk, /useServerMode\(\)/);
		// Outside server mode the control renders nothing.
		cookie = "";
		const { VoiceTalkControl } = await import("../components/voice/voice-talk.tsx");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		await act(async () => root.render(<VoiceTalkControl kind="teach" onOpen={() => undefined} />));
		await settle();
		assert.equal(host.innerHTML, "");
	});
});

describe("Phase 2: answering and asking by voice, through the real question box", () => {
	const chatPosts = (server: Scripted) => server.posts.filter((p) => p.url === "/api/chat").map((p) => (p.body as { input: Record<string, unknown> }).input);
	async function openVoice(withQuestion: boolean, messages: unknown[] = lesson(withQuestion)) {
		const server = scriptServer(messages);
		const host = await mountChat("teach", messages);
		await click(byTest(host, "voice-talk"));
		const channel = peers[0]!.channels[0]!;
		await act(async () => { channel.deliver({ type: "session.started" }); });
		await settle();
		let at = 1000;
		const say = async (words: string, wait: number) => {
			await act(async () => { channel.deliver({ type: "session.input_transcript.delta", delta: words, start_ms: at, end_ms: at + 300 }); });
			at += 400;
			await settle(wait);
		};
		const commentaries = () => channel.sent.filter((e) => e.type === "session.commentary.append");
		return { server, host, channel, say, commentaries, view: byTest(document.body, "voice-view")! };
	}
	// The letters are the box's own (a seeded order): B is whatever option shows second.
	const second = () => {
		const shown = core.voiceQuestionOf("quiz", "call_q1", QUIZ_INPUT)!.options[1]!.label;
		return QUIZ_INPUT.options.find((o) => o.label === shown)!.value;
	};
	type Answer = { answers: Array<{ value: string }>; confidence?: number; thinking?: string; dontKnow?: boolean };
	/** What the open question's visible field shows (Your thinking, or Your answer). */
	const fieldText = (view: HTMLElement, id: "thinking-field" | "answer-field") =>
		view.querySelector("[data-testid='voice-question']")?.querySelector(`[data-testid='${id}']`)?.querySelector("[role='textbox']")?.textContent ?? null;

	it("a letter and a confidence in one go: marked and sent through the lesson's answer path, flagged as a voice turn", async () => {
		const { server, say } = await openVoice(true);
		await say("B, 90 percent", core.VOICE_ANSWER_SETTLE_MS + 300);
		const posts = chatPosts(server);
		assert.equal(posts.length, 1);
		assert.equal(posts[0]!.type, "answer");
		assert.equal(posts[0]!.voice, true, "the turn carries the voice flag");
		const answer = posts[0]!.answer as Answer;
		assert.equal(answer.answers[0]!.value, second());
		assert.equal(answer.confidence, 90);
		assert.ok(!server.urls.some((u) => u.endsWith("/voice/interpret")), "the fixed rules needed no model");
	});

	it("a bare letter: marked, the voice asks how sure, then sent", async () => {
		const { server, say, commentaries, view } = await openVoice(true);
		await say("B", core.VOICE_ANSWER_SETTLE_MS + 300);
		assert.equal(chatPosts(server).length, 0, "not sent yet");
		assert.equal(commentaries().at(-1)!.content, core.ASK_CONFIDENCE_NOTE);
		const marked = [...view.querySelectorAll("[data-testid='voice-question'] [aria-pressed='true'], [data-testid='voice-question'] [aria-checked='true']")];
		assert.ok(marked.length >= 1, "the option shows as chosen in the box");
		await say("ninety", core.VOICE_ANSWER_SETTLE_MS + 300);
		const posts = chatPosts(server);
		assert.equal(posts.length, 1);
		assert.equal((posts[0]!.answer as Answer).confidence, 90);
	});

	it("a reason said with the answer: the whole utterance stays in Your thinking and goes with the answer", async () => {
		interpretReplies = [{ kind: "answer", options: [1], dontKnow: false, text: null, confidence: 70, thinking: "longer wire, more atoms" }];
		const { server, say } = await openVoice(true);
		await say("B I think, pretty sure, because a longer wire has more atoms in the way", core.VOICE_LONG_SETTLE_MS + 300);
		const interpret = server.posts.find((p) => p.url.endsWith("/voice/interpret"));
		assert.deepEqual(interpret?.body, { text: "B I think, pretty sure, because a longer wire has more atoms in the way", mode: "answer", toolCallId: "call_q1" }, "only the words, the mode and the open question's id are sent");
		const answer = chatPosts(server)[0]!.answer as Answer;
		assert.equal(answer.confidence, 70);
		assert.equal(answer.thinking, "B I think, pretty sure, because a longer wire has more atoms in the way", "the learner's own words, not the model's extract");
	});

	it("thinking aloud goes into Your thinking, in silence, and then goes with the answer", async () => {
		interpretReplies = [{ kind: "thinking" }, { kind: "thinking" }];
		const { server, say, commentaries, view } = await openVoice(true);
		const before = commentaries().length;
		await say("a longer wire means further to travel", core.VOICE_LONG_SETTLE_MS + 300);
		await say("so more bumping into atoms", core.VOICE_LONG_SETTLE_MS + 300);
		assert.equal(fieldText(view, "thinking-field"), "a longer wire means further to travel so more bumping into atoms", "the box shows the words");
		assert.equal(commentaries().length, before, "the voice says nothing");
		await say("B, 90 percent", core.VOICE_ANSWER_SETTLE_MS + 300);
		const answer = chatPosts(server)[0]!.answer as Answer;
		assert.equal(answer.thinking, "a longer wire means further to travel so more bumping into atoms");
		assert.equal(answer.confidence, 90);
	});

	it("a confidence not understood: asked again, told the screen, then silence; \"submit\" then sends with the bar where it is", async () => {
		interpretReplies = [{ kind: "unclear" }, { kind: "unclear" }, { kind: "unclear" }];
		const { server, say, commentaries } = await openVoice(true);
		await say("B", core.VOICE_ANSWER_SETTLE_MS + 300);
		await say("hmm well", core.VOICE_LONG_SETTLE_MS + 300);
		await say("kind of", core.VOICE_LONG_SETTLE_MS + 300);
		assert.deepEqual(commentaries().slice(-3).map((e) => e.content), [core.ASK_CONFIDENCE_NOTE, core.ASK_CONFIDENCE_AGAIN_NOTE, core.CONFIDENCE_ON_SCREEN_NOTE]);
		const told = commentaries().length;
		await say("sort of", core.VOICE_LONG_SETTLE_MS + 300);
		assert.equal(commentaries().length, told, "silence after that");
		assert.equal(chatPosts(server).length, 0);
		await say("submit", core.VOICE_ANSWER_SETTLE_MS + 300);
		const posts = chatPosts(server);
		assert.equal(posts.length, 1, "sent by voice");
		const answer = posts[0]!.answer as Answer;
		assert.equal(answer.answers[0]!.value, second());
		assert.equal(answer.confidence, 50, "the bar where it is");
		assert.equal(answer.thinking, "hmm well kind of sort of");
	});

	it("a confidence not understood, then a tap on Submit sends it, once", async () => {
		interpretReplies = [{ kind: "unclear" }];
		const { server, say, view } = await openVoice(true);
		await say("B", core.VOICE_ANSWER_SETTLE_MS + 300);
		await say("hmm well", core.VOICE_LONG_SETTLE_MS + 300);
		const form = view.querySelector("[data-testid='voice-question'] form")!;
		await act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
		await settle(60);
		assert.equal(chatPosts(server).length, 1);
		assert.equal(((chatPosts(server)[0]!.answer as Answer).answers[0]!).value, second());
	});

	it("a question answered in words: spoken words collect in Your answer, nothing is sent on silence, \"…, submit\" sends", async () => {
		const EXPLAIN = { question: "Explain resistance.", correctAnswer: "Electrons collide with atoms." };
		const messages = [lesson(false)[0], { ...lesson(false)[1], stopReason: "toolUse", content: [{ type: "text", text: "Your turn." }, { type: "toolCall", id: "call_e1", name: "explain", arguments: EXPLAIN }] }];
		interpretReplies = [{ kind: "answer", options: [], text: "Electrons collide", confidence: null, thinking: null }];
		const { server, say, view } = await openVoice(true, messages);
		await say("electrons collide with the atoms", core.VOICE_LONG_SETTLE_MS + 600);
		assert.equal(chatPosts(server).length, 0, "not sent on silence");
		assert.equal(fieldText(view, "answer-field"), "electrons collide with the atoms", "the words in Your answer");
		await say("in the wire, submit", core.VOICE_LONG_SETTLE_MS + 300);
		const posts = chatPosts(server);
		assert.equal(posts.length, 1);
		assert.equal((posts[0]!.answer as { text?: string }).text, "electrons collide with the atoms in the wire");
	});

	it("a tap on Submit while the voice asks how sure wins; what is said after sends nothing more", async () => {
		const { server, say, view } = await openVoice(true);
		await say("B", core.VOICE_ANSWER_SETTLE_MS + 300);
		const form = view.querySelector("[data-testid='voice-question'] form")!;
		await act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
		await settle(60);
		await say("ninety percent", core.VOICE_ANSWER_SETTLE_MS + 300);
		assert.equal(chatPosts(server).length, 1, "one answer");
	});

	it("fix round: words heard before the call ended are never sent after it", async () => {
		const { server, say, view } = await openVoice(true);
		await say("B, 90 percent", 100);
		await click(byTest(view, "voice-end"));
		await settle(core.VOICE_ANSWER_SETTLE_MS + 400);
		assert.equal(chatPosts(server).length, 0, "no answer after End");
		assert.ok(!server.urls.some((u) => u.endsWith("/voice/interpret")));
	});

	it("live fix round: the interpreter failing: silent, the words kept in Your thinking; the last failure is on the view", async () => {
		interpretReplies = [{ status: 502, code: "model_failed" }, { status: 502, code: "model_failed" }];
		const { server, say, commentaries, view } = await openVoice(true);
		const before = commentaries().length;
		await say("the one about collisions", core.VOICE_LONG_SETTLE_MS + 300);
		assert.equal(view.getAttribute("data-voice-last-interpret"), "model_failed");
		await say("the collisions one", core.VOICE_LONG_SETTLE_MS + 300);
		assert.equal(commentaries().length, before, "no ask-back for a failing model");
		assert.equal(fieldText(view, "thinking-field"), "the one about collisions the collisions one");
		assert.equal(chatPosts(server).length, 0);
		assert.equal(view.textContent?.includes("model_failed"), false, "no words on screen");
	});

	it("a question for the tutor the voice doesn't hand over is asked by the page, and the answer handed to the voice", async () => {
		interpretReplies = [{ kind: "question" }];
		sideReply = "Resistance is how much a material opposes current.";
		const { server, say, channel } = await openVoice(true);
		await say("what does resistance even mean", core.VOICE_LONG_SETTLE_MS + 300);
		assert.ok(!server.posts.some((p) => p.url === "/api/chats/c1/side-chats"), "the voice's own delegation gets the first chance");
		await settle(4300);
		const side = server.posts.filter((p) => p.url === "/api/chats/c1/side-chats");
		assert.equal(side.length, 1);
		assert.equal((side[0]!.body as { text: string }).text, "what does resistance even mean");
		const answer = channel.sent.filter((e) => e.type === "session.commentary.append" && e.content === core.delegationAnswer("Resistance is how much a material opposes current."));
		assert.equal(answer.length, 1);
		assert.equal(answer[0]!.delegation_id, null, "a plain commentary");
		assert.equal(chatPosts(server).length, 0);
	});

	it("a delegation mid-answer, a question open: the words aren't taken; read as \"I don't know\", sent; the delegation closed silently, bound to its id", async () => {
		interpretReplies = [{ kind: "answer", options: [], dontKnow: true, text: null, confidence: null, thinking: null }];
		const { server, say, channel, commentaries } = await openVoice(true);
		const before = commentaries().length;
		await say("I really have no idea", 300);
		await act(async () => { channel.deliver({ type: "session.delegation.created", delegation: { id: "del_7" } }); });
		await say(" about this one", core.VOICE_LONG_SETTLE_MS + 400);
		const interpret = server.posts.filter((p) => p.url.endsWith("/voice/interpret"));
		assert.equal(interpret.length, 1);
		assert.equal((interpret[0]!.body as { text: string }).text, "I really have no idea about this one", "the whole utterance, not cut");
		assert.equal((chatPosts(server)[0]!.answer as Answer).dontKnow, true);
		await settle(4300);
		assert.ok(!server.posts.some((p) => p.url === "/api/chats/c1/side-chats"), "no side question");
		const bound = channel.sent.filter((e) => e.delegation_id === "del_7");
		assert.deepEqual(bound, [{ type: "session.thinking.append", content: core.DELEGATION_NOT_A_QUESTION_NOTE, delegation_id: "del_7" }], "closed with the silent note, nothing said for it");
		assert.equal(commentaries().length, before, "the voice is told nothing to say");
	});

	it("a delegation held, a question open, the words read as a question for the tutor: one side question, answered bound to the delegation, the words out of the box", async () => {
		interpretReplies = [{ kind: "question" }];
		sideReply = "Resistance is how much a material opposes current.";
		const { server, say, channel, view } = await openVoice(true);
		await say("what does resistance", 300);
		await act(async () => { channel.deliver({ type: "session.delegation.created", delegation: { id: "del_8" } }); });
		await say(" even mean", core.VOICE_LONG_SETTLE_MS + 400);
		const side = server.posts.filter((p) => p.url === "/api/chats/c1/side-chats");
		assert.equal(side.length, 1);
		assert.equal((side[0]!.body as { text: string }).text, "what does resistance even mean");
		const bound = channel.sent.filter((e) => e.delegation_id === "del_8");
		assert.deepEqual(bound.map((e) => [e.type, e.content]), [["session.commentary.append", core.delegationAnswer("Resistance is how much a material opposes current.")]]);
		assert.equal(fieldText(view, "thinking-field") ?? "", "", "out of Your thinking");
		await settle(4300);
		assert.equal(server.posts.filter((p) => p.url === "/api/chats/c1/side-chats").length, 1, "the page doesn't ask it again");
		assert.equal(chatPosts(server).length, 0);
	});

	it("'I don't know' is sent at once", async () => {
		const { server, say } = await openVoice(true);
		await say("I don't know", core.VOICE_ANSWER_SETTLE_MS + 300);
		assert.equal((chatPosts(server)[0]!.answer as Answer).dontKnow, true);
	});

	it("with no question open, what is said is the learner's message to the teacher", async () => {
		interpretReplies = [{ kind: "message", text: "Can we do an example?" }];
		const { server, say } = await openVoice(false);
		await say("um can we do an example", core.VOICE_LONG_SETTLE_MS + 400);
		const posts = chatPosts(server);
		assert.equal(posts.length, 1);
		assert.equal(posts[0]!.type, "text");
		assert.equal(posts[0]!.text, "Can we do an example?");
		assert.equal(posts[0]!.voice, true);
	});

	it("a delegation is put to the side-question route for the current step and answered, bound to its id", async () => {
		sideReply = "A volt measures how hard the charge is pushed.\n\n$$V = IR$$";
		const { server, say, channel } = await openVoice(false);
		await say("what is a volt", 200);
		await act(async () => { channel.deliver({ type: "session.delegation.created", delegation: { id: "del_1" } }); });
		await settle(200);
		const side = server.posts.find((p) => p.url === "/api/chats/c1/side-chats");
		assert.ok(side, "asked through the side-question route");
		assert.equal((side.body as { text: string }).text, "what is a volt");
		assert.equal((side.body as { anchor?: { messageId: string } }).anchor?.messageId, "m_teacher", "about the lesson's current step");
		const bound = channel.sent.filter((e) => e.type === "session.commentary.append" && e.delegation_id === "del_1");
		assert.equal(bound.length, 1);
		assert.equal(bound[0]!.content, core.delegationAnswer("A volt measures how hard the charge is pushed."), "the prose only; the formula stays on the board's side");
		await settle(core.VOICE_LONG_SETTLE_MS + 200);
		assert.equal(chatPosts(server).length, 0, "the delegated words are not also a message");
	});
});

// FORK (voice debug): temporary, to be removed once voice works on the owner's server.
describe("the hidden readout (three taps on the status line)", () => {
	const MARK = "zebramarker";
	async function openVoice() {
		const messages = lesson(true);
		scriptServer(messages);
		const host = await mountChat("teach", messages);
		await click(byTest(host, "voice-talk"));
		const channel = peers[0]!.channels[0]!;
		await act(async () => { channel.deliver({ type: "session.started" }); });
		await settle();
		let at = 1000;
		const say = async (words: string, wait: number) => {
			await act(async () => { channel.deliver({ type: "session.input_transcript.delta", delta: words, start_ms: at, end_ms: at + 300 }); });
			at += 400;
			await settle(wait);
		};
		const status = () => byTest(document.body, "voice-status")!;
		const tap = async (times: number, gap = 0) => { for (let i = 0; i < times; i++) { if (i && gap) await settle(gap); await act(async () => { status().click(); }); } };
		const readout = () => document.body.querySelector("[data-voice='debug']") as HTMLElement | null;
		return { say, status, tap, readout };
	}
	const lines = (el: HTMLElement | null) => [...(el?.querySelectorAll("p") ?? [])].map((p) => p.textContent ?? "");

	it("hidden by default; the status line is plain text; nothing is written to storage", async () => {
		const local = globalThis.localStorage as Storage;
		local.clear();
		(globalThis.sessionStorage as Storage).clear();
		const { readout, status, say } = await openVoice();
		await say(`B, 90 percent ${MARK}`, core.VOICE_ANSWER_SETTLE_MS + 300);
		assert.ok(readout() === null, "off until asked for");
		assert.equal(status().tagName, "P");
		assert.equal(status().getAttribute("aria-label"), null, "no new label");
		assert.equal(status().getAttribute("role"), "status", "still a status line, not a button");
		assert.equal(local.length, 0);
		assert.equal((globalThis.sessionStorage as Storage).length, 0);
	});

	it("three quick taps show it, with the events from before; three more hide it; two taps or three slow ones do nothing", async () => {
		interpretReplies = [{ status: 503, code: "no_key", diag: [{ by: "openai:gpt-6-luna", what: "timeout after 6 s", ms: 6002 }, { by: "chatgpt:gpt-6.2-astra", what: "no key", ms: 2 }] }];
		const { say, tap, readout } = await openVoice();
		await say(`so the wire is longer ${MARK} so there is more stuff`, core.VOICE_LONG_SETTLE_MS + 300);
		await tap(2);
		assert.ok(readout() === null, "two taps are not enough");
		await settle(1600);
		await tap(3, 800);
		assert.ok(readout() === null, "three taps spread over more than 1.5 s do nothing");
		await settle(1600);
		await tap(3);
		const block = readout();
		assert.ok(block, "three quick taps show it");
		const shown = lines(block);
		assert.match(shown[0]!, /^live gpt-live\S* \S+ ni:off q:quiz$/, shown[0]);
		assert.ok(shown.some((l) => /^#1 heard \d+w 2s answer$/.test(l)), shown.join("\n"));
		assert.ok(shown.includes("#1 box +"), shown.join("\n"));
		assert.ok(shown.includes("#1 asked answer"));
		assert.ok(shown.some((l) => /^#1 reading 503 no_key \d+ms \| openai:gpt-6-luna timeout after 6 s 6002ms > chatgpt:gpt-6\.2-astra no key 2ms$/.test(l)), shown.join("\n"));
		assert.ok(shown.includes("#1 did silent"), shown.join("\n"));
		assert.ok(!block!.textContent!.includes(MARK), "none of the words");
		assert.ok(!block!.textContent!.includes("longer"), "none of the words");
		assert.equal(block!.getAttribute("data-voice"), "debug");
		await tap(3);
		assert.ok(readout() === null, "three more hide it");
		await tap(3);
		assert.ok(readout(), "and three more show it again");
	});

	it("a new event shows as it happens, the newest at the bottom; it sits above the bottom row and not over the question box", async () => {
		const { say, tap, readout } = await openVoice();
		await tap(3);
		assert.ok(readout());
		assert.deepEqual(lines(readout()).slice(1), []);
		await say("B, 90 percent", core.VOICE_ANSWER_SETTLE_MS + 300);
		const shown = lines(readout()).slice(1);
		assert.deepEqual(shown.slice(0, 3), ["#1 heard 3w 1s answer", "#1 rule answer B 90", "#1 did sent B 90"], shown.join("\n"));
		assert.ok(["#1 send sent", "#1 send left"].includes(shown.at(-1)!), `the newest is last: ${shown.join(" / ")}`);
		assert.deepEqual(shown.slice(3, 5), ["#1 send try", "#1 send sent"]);
		const root = byTest(document.body, "voice-view")!;
		const children = [...root.children];
		const at = children.indexOf(readout()!);
		assert.ok(at > children.findIndex((c) => c.getAttribute("data-testid") === "voice-captions"), "below the captions");
		assert.ok(at < children.findIndex((c) => c.querySelector("[data-testid='voice-end']")), "above the bottom row");
		assert.ok(!byTest(root, "voice-question")?.contains(readout()), "not inside the question box");
	});
});
