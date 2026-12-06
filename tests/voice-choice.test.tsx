/**
 * The voice and GPT-Live version choice in the voice view (voice plan, Phase 3):
 * the per-device store (defensive reads), the menu (every voice and model, the
 * current ones marked, closing on a pick, outside and Esc), the choice reaching
 * the session request, and a choice during a live call ending it and starting
 * one with the choice (once for rapid changes, the microphone state kept).
 * The call is the scripted harness; no browser, no OpenAI.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "cookie", { configurable: true, get: () => "lh_server=1", set: () => {} });
Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => "visible" });
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const computed = () => new Proxy({ getPropertyValue: () => "" } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : "") });
const raf = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 16) as unknown as number;
const storage = memory();
Object.assign(globalThis, {
	requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id),
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
	IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } },
	getComputedStyle: computed, localStorage: storage, sessionStorage: memory(), location: new URL("http://localhost/chat/c1"),
});
Object.assign(dom.window, {
	requestAnimationFrame: raf, cancelAnimationFrame: globalThis.cancelAnimationFrame, getComputedStyle: computed,
	localStorage: storage, sessionStorage: globalThis.sessionStorage, location: globalThis.location, scrollTo() {},
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	innerWidth: 390, innerHeight: 800,
});
Object.assign(globalThis, { window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "test" } });
const proto = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>;
proto.getAnimations ??= () => [];
proto.scrollTo ??= () => {};
proto.scrollIntoView ??= () => {};
(dom.window.HTMLMediaElement?.prototype as unknown as Record<string, unknown> | undefined)?.play ?? Object.assign(proto, { play: () => Promise.resolve() });

const { createRoot } = await import("react-dom/client");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { VoiceView, VOICE_CHOICE_RESTART_MS } = await import("../components/voice/voice-view.tsx");
const { readVoiceChoice, writeVoiceChoice, VOICE_VOICE_KEY, VOICE_MODEL_KEY } = await import("../components/voice/voice-choice-store.ts");
const { voiceName } = await import("../components/voice/voice-choice.tsx");
const core = await import("../src/core/index.ts");
const { voiceCallHarness } = await import("./helpers/voice-call-fakes.ts");

const roots: { root: Root; host: HTMLElement }[] = [];
beforeEach(() => storage.clear());
afterEach(async () => {
	for (const { root, host } of roots.splice(0)) { await act(async () => root.unmount()); host.remove(); }
	storage.clear();
});
const settle = (ms = 30) => act(async () => new Promise<void>((r) => setTimeout(r, ms)));
const byTest = (root: ParentNode, id: string) => root.querySelector(`[data-testid='${id}']`) as HTMLElement | null;
const click = async (el: Element | null) => { assert.ok(el, "the control exists"); await act(async () => { (el as HTMLElement).click(); }); await settle(); };

type Harness = ReturnType<typeof voiceCallHarness>;
async function mountView(h: Harness, closed: { n: number } = { n: 0 }) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => root.render(
		<InteractionLayersProvider>
			<VoiceView chatId="c1" messages={[]} busy={false} pending={null} pluginQuestionOpen={false} onSubmitAnswer={() => undefined} onClose={() => { closed.n++; }} createCall={() => h.call} />
		</InteractionLayersProvider>,
	));
	await h.flush();
	return { host, root, unmount: async () => { await act(async () => root.unmount()); host.remove(); roots.splice(roots.findIndex((r) => r.root === root), 1); } };
}
async function goLive(h: Harness) {
	await act(async () => { h.channel.open(); h.channel.deliver({ type: "session.started" }); });
}
const sessionPosts = (h: Harness) => h.requests.filter((r) => r.url.endsWith("/voice/session"));
const key = async (init: Record<string, unknown>) => {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, keyCode: 0, getModifierState: () => false, ...init });
	await act(async () => { document.body.dispatchEvent(event); });
	await settle();
};
const openMenu = async (host: HTMLElement) => { await click(byTest(host, "voice-choice")); return byTest(document.body, "voice-choice-menu")!; };
const rows = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>("[role='menuitemradio']")];

describe("the per-device store", () => {
	it("reads the defaults when nothing is stored, and what is stored when it is valid", () => {
		assert.deepEqual(readVoiceChoice(), { voice: core.LIVE_DEFAULT_VOICE, model: core.LIVE_DEFAULT_MODEL });
		writeVoiceChoice({ voice: "cedar", model: "gpt-live-1" });
		assert.equal(storage.getItem("lh:voice:voice"), "cedar");
		assert.equal(storage.getItem("lh:voice:model"), "gpt-live-1");
		assert.deepEqual(readVoiceChoice(), { voice: "cedar", model: "gpt-live-1" });
	});
	it("falls back to the default for an unknown value, each one on its own", () => {
		storage.setItem(VOICE_VOICE_KEY, "not-a-voice");
		storage.setItem(VOICE_MODEL_KEY, "gpt-live-1");
		assert.deepEqual(readVoiceChoice(), { voice: core.LIVE_DEFAULT_VOICE, model: "gpt-live-1" });
		storage.setItem(VOICE_VOICE_KEY, "echo");
		storage.setItem(VOICE_MODEL_KEY, "gpt-9");
		assert.deepEqual(readVoiceChoice(), { voice: "echo", model: core.LIVE_DEFAULT_MODEL });
	});
	it("survives storage that throws (a private window), reading and writing", () => {
		const real = dom.window.localStorage;
		const blocked = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
		Object.assign(dom.window, { localStorage: blocked });
		try {
			assert.deepEqual(readVoiceChoice(), { voice: core.LIVE_DEFAULT_VOICE, model: core.LIVE_DEFAULT_MODEL });
			assert.doesNotThrow(() => writeVoiceChoice({ voice: "cedar", model: "gpt-live-1" }));
			Object.defineProperty(dom.window, "localStorage", { configurable: true, get() { throw new Error("denied"); } });
			assert.deepEqual(readVoiceChoice(), { voice: core.LIVE_DEFAULT_VOICE, model: core.LIVE_DEFAULT_MODEL });
			assert.doesNotThrow(() => writeVoiceChoice({ voice: "cedar", model: "gpt-live-1" }));
		} finally {
			Object.defineProperty(dom.window, "localStorage", { configurable: true, writable: true, value: real });
		}
	});
});

describe("the control and its menu", () => {
	it("sits in the top row between the status and Back to text, labelled and finger-sized", async () => {
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h);
		const control = byTest(host, "voice-choice")!;
		assert.ok(control);
		assert.equal(control.getAttribute("aria-label"), core.VOICE_CHOICE_LABEL);
		assert.equal(control.getAttribute("title"), core.VOICE_CHOICE_LABEL);
		assert.match(control.className, /\bsize-10\b/, "40 px square");
		const row = byTest(host, "voice-status")!.parentElement!;
		assert.deepEqual([...row.children].map((c) => c.getAttribute("data-testid")), ["voice-status", "voice-choice", "voice-back-to-text"]);
		assert.match(row.className, /\bflex\b/);
		assert.doesNotMatch(row.className, /flex-wrap/, "one line");
	});

	it("lists every voice and model, the current ones marked, inside the view", async () => {
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h);
		const menu = await openMenu(host);
		assert.ok(menu);
		assert.ok(byTest(host, "voice-view")!.contains(menu), "opens above the view, inside its layer");
		assert.deepEqual([...menu.querySelectorAll("p")].map((p) => p.textContent), [core.VOICE_CHOICE_GROUP.model, core.VOICE_CHOICE_GROUP.voice]);
		const models = rows(byTest(menu, "voice-choice-models")!);
		const voices = rows(byTest(menu, "voice-choice-voices")!);
		assert.deepEqual(models.map((r) => r.textContent), [...core.LIVE_MODELS]);
		assert.deepEqual(voices.map((r) => r.textContent), core.LIVE_VOICES.map(voiceName));
		assert.deepEqual(models.filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent), [core.LIVE_DEFAULT_MODEL]);
		assert.deepEqual(voices.filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent), [voiceName(core.LIVE_DEFAULT_VOICE)]);
		assert.equal(voiceName("marin"), "Marin");
		for (const r of [...models, ...voices]) assert.match(r.className, /min-h-10/, "40 px rows");
	});

	it("closes on a pick, on a press outside, and on Esc, which does nothing else", async () => {
		const closed = { n: 0 };
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h, closed);
		await openMenu(host);
		await key({ key: "Escape" });
		assert.equal(byTest(document.body, "voice-choice-menu"), null, "Esc closes the menu");
		assert.ok(byTest(document.body, "voice-view"), "the view stays");
		assert.equal(closed.n, 0, "and Back to text wasn't run");
		await key({ key: "Escape" });
		assert.ok(byTest(document.body, "voice-view"), "a second Esc does nothing either (the view is modal)");
		assert.equal(closed.n, 0);
		await openMenu(host);
		await act(async () => { byTest(host, "voice-board-area")!.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })); });
		assert.equal(byTest(document.body, "voice-choice-menu"), null, "a press outside closes it");
		const menu = await openMenu(host);
		await act(async () => { menu.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })); });
		assert.ok(byTest(document.body, "voice-choice-menu"), "a press inside doesn't");
		await click(rows(byTest(menu, "voice-choice-voices")!).find((r) => r.textContent === "Cedar")!);
		assert.equal(byTest(document.body, "voice-choice-menu"), null, "a pick closes it");
	});
});

describe("the choice reaches the call", () => {
	it("the session request carries the stored choice", async () => {
		writeVoiceChoice({ voice: "cedar", model: "gpt-live-1" });
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h);
		assert.deepEqual(sessionPosts(h).map((r) => r.body), [{ sdp: "v=0 offer", voice: "cedar", model: "gpt-live-1" }]);
		const menu = await openMenu(host);
		const checked = (id: string) => rows(byTest(menu, id)!).filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
		assert.deepEqual(checked("voice-choice-voices"), ["Cedar"]);
		assert.deepEqual(checked("voice-choice-models"), ["gpt-live-1"]);
	});

	it("a bad stored value gives the default in the request", async () => {
		storage.setItem(VOICE_VOICE_KEY, "nobody");
		storage.setItem(VOICE_MODEL_KEY, "gpt-live-9");
		const h = voiceCallHarness({ chatId: "c1" });
		await mountView(h);
		assert.deepEqual(sessionPosts(h).map((r) => r.body), [{ sdp: "v=0 offer", voice: core.LIVE_DEFAULT_VOICE, model: core.LIVE_DEFAULT_MODEL }]);
	});

	it("a choice is stored and survives a remount", async () => {
		const h = voiceCallHarness({ chatId: "c1" });
		const first = await mountView(h);
		await goLive(h);
		const menu = await openMenu(first.host);
		await click(rows(byTest(menu, "voice-choice-voices")!).find((r) => r.textContent === "Verse")!);
		assert.equal(storage.getItem(VOICE_VOICE_KEY), "verse");
		assert.equal(storage.getItem(VOICE_MODEL_KEY), core.LIVE_DEFAULT_MODEL);
		await first.unmount();
		const second = voiceCallHarness({ chatId: "c1" });
		const again = await mountView(second);
		assert.equal(sessionPosts(second).at(-1)!.body.voice, "verse");
		const menu2 = await openMenu(again.host);
		assert.deepEqual(rows(byTest(menu2, "voice-choice-voices")!).filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent), ["Verse"]);
	});
});

describe("a choice during a call", () => {
	const pickVoice = async (host: HTMLElement, name: string) => {
		const menu = await openMenu(host);
		await click(rows(byTest(menu, "voice-choice-voices")!).find((r) => r.textContent === name)!);
	};
	const pickModel = async (host: HTMLElement, id: string) => {
		const menu = await openMenu(host);
		await click(rows(byTest(menu, "voice-choice-models")!).find((r) => r.textContent === id)!);
	};
	const wait = async (h: Harness) => { await settle(VOICE_CHOICE_RESTART_MS + 80); await h.flush(); };

	it("ends the live call and starts one with the choice, in the same view", async () => {
		const closed = { n: 0 };
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h, closed);
		await goLive(h);
		const firstChannel = h.channel;
		await pickVoice(host, "Ash");
		assert.equal(sessionPosts(h).length, 1, "nothing restarts before the quiet moment");
		await wait(h);
		assert.equal(sessionPosts(h).length, 2);
		assert.deepEqual(sessionPosts(h)[1]!.body, { sdp: "v=0 offer", voice: "ash", model: core.LIVE_DEFAULT_MODEL });
		assert.equal(firstChannel.closed, true, "the old call's channel is closed");
		assert.ok(firstChannel.sent.some((e) => e.type === "session.close"));
		assert.ok(h.requests.some((r) => r.url.endsWith("/voice/hangup")), "and hung up");
		assert.notEqual(h.channel, firstChannel);
		await goLive(h);
		assert.equal(h.call.getState().phase, "live");
		assert.ok(byTest(document.body, "voice-view"), "the view stays");
		assert.equal(closed.n, 0);
		assert.match(byTest(host, "voice-status")!.textContent ?? "", new RegExp(core.VOICE_STATUS.listening));
		// The new call opens the way a call opens mid-lesson: the voice gets the lesson's state.
		assert.ok(h.sentOf("session.commentary.append").length + h.sentOf("session.thinking.append").length > 0, "the new call is handed the opening note");
	});

	it("a model change restarts with the model, keeping the voice", async () => {
		writeVoiceChoice({ voice: "coral", model: "gpt-live-1.1" });
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h);
		await goLive(h);
		await pickModel(host, "gpt-live-1");
		await wait(h);
		assert.deepEqual(sessionPosts(h).at(-1)!.body, { sdp: "v=0 offer", voice: "coral", model: "gpt-live-1" });
	});

	it("rapid changes restart once, with the last choice; changing back restarts nothing", async () => {
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h);
		await goLive(h);
		await pickVoice(host, "Ash");
		await pickVoice(host, "Ballad");
		await pickModel(host, "gpt-live-1");
		await wait(h);
		assert.equal(sessionPosts(h).length, 2, "one restart");
		assert.deepEqual(sessionPosts(h)[1]!.body, { sdp: "v=0 offer", voice: "ballad", model: "gpt-live-1" });
		await goLive(h);
		await pickVoice(host, "Cedar");
		await pickVoice(host, "Ballad");
		await wait(h);
		assert.equal(sessionPosts(h).length, 2, "back to what the call runs with: no restart");
	});

	it("keeps the microphone off across the restart", async () => {
		const h = voiceCallHarness({ chatId: "c1" });
		const { host } = await mountView(h);
		await goLive(h);
		await act(async () => { byTest(host, "voice-mute")!.click(); });
		assert.equal(h.track.enabled, false);
		await pickVoice(host, "Ash");
		await wait(h);
		assert.equal(h.call.getState().muted, true);
		assert.equal(h.track.enabled, false, "the new call's microphone stays off");
		await goLive(h);
		assert.equal(h.sentOf("session.input_audio.mute").length, 1, "and the voice is told");
	});

	it("with no call live the choice is only kept, for the next start", async () => {
		const h = voiceCallHarness({ chatId: "c1", micRefused: true });
		const { host } = await mountView(h);
		assert.equal(h.call.getState().phase, "failed");
		await pickVoice(host, "Ash");
		await wait(h);
		assert.equal(sessionPosts(h).length, 0, "no session was asked for");
		assert.equal(h.call.getState().phase, "failed");
		assert.equal(storage.getItem(VOICE_VOICE_KEY), "ash");
	});

	it("closing the view cancels a restart still waiting", async () => {
		const h = voiceCallHarness({ chatId: "c1" });
		const view = await mountView(h);
		await goLive(h);
		await pickVoice(view.host, "Ash");
		await view.unmount();
		await wait(h);
		assert.equal(sessionPosts(h).length, 1);
		assert.equal(h.call.getState().phase, "ended");
	});
});
