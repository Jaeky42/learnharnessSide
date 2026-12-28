/**
 * FORK (dictation): regression tests for Parakeet desktop-only UI/session
 * behavior while keeping cloud & custom dictation and upstream contracts intact.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import {
	DICTATION_ENGINES,
	PARAKEET_DESKTOP_ONLY_MESSAGE,
	dictationEnginesForMode,
	isDictationEngineId,
	selectedDictationEngine,
	type DictationEngineId,
} from "../src/core/dictation.ts";
import type { UserSettings } from "../src/core/settings.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { DictationEngineSetting, ParakeetDictationSettings } from "../components/settings/dictation-settings.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { useDictation, type Dictation } from "../components/dictation.tsx";

let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

function setupDom(options: { cookie: string; engine: DictationEngineId | null }) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { configurable: true, get: () => active });
	Object.defineProperty(doc, "cookie", { configurable: true, writable: true, value: options.cookie });
	Object.assign(win, { innerWidth: 1280, innerHeight: 900 });
	win.HTMLElement.prototype.focus = function () { active = this; };
	win.HTMLElement.prototype.scrollIntoView = () => {};
	win.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 200, bottom: 230, left: 400, right: 500, width: 100, height: 30, x: 400, y: 200, toJSON() {} });
	const state = {
		record: { version: 1, dictation: options.engine ? { engine: options.engine, language: "en" } : { language: "en" } } as UserSettings,
		selectedEngine: options.engine as DictationEngineId | null,
		localPolls: 0,
		writes: [] as Record<string, unknown>[],
		captures: 0,
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({
		React, window: win, document: doc, Element: win.Element, HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement, Event: win.Event, CustomEvent: win.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
		cancelAnimationFrame: clearTimeout,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => { state.captures++; return { getTracks: () => [{ stop() {} }] }; } } },
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/stt/local") {
				state.localPolls++;
				return Response.json({ model: { id: "parakeet-tdt-0.6b-v3-int8", label: "Parakeet v3", state: "missing", totalBytes: 670_000_000 } });
			}
			if (url === "/api/settings") {
				return Response.json({ settings: state.record, dictationEngine: state.selectedEngine });
			}
			if (url === "/api/settings/dictation" && init?.method === "PUT") {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				state.writes.push(body);
				state.record = { ...state.record, dictation: body };
				if (typeof body.engine === "string" && isDictationEngineId(body.engine)) state.selectedEngine = body.engine;
				return Response.json({ settings: state.record });
			}
			throw new Error(`Unexpected fetch: ${url}`);
		},
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	return { doc, state };
}

afterEach(async () => {
	await dispose?.();
	restore?.();
	dispose = undefined;
	restore = undefined;
});

test("upstream engine contract stays intact while server-mode helper filters only Parakeet", () => {
	assert.deepEqual(DICTATION_ENGINES.map((engine) => engine.id), ["deepgram", "parakeet", "custom", "openai", "groq"]);
	assert.equal(isDictationEngineId("parakeet"), true);
	assert.equal(selectedDictationEngine("parakeet", false), "parakeet");
	assert.equal(selectedDictationEngine(undefined, true), "deepgram");
	assert.deepEqual(dictationEnginesForMode(false).map((engine) => engine.id), ["deepgram", "parakeet", "custom", "openai", "groq"]);
	assert.deepEqual(dictationEnginesForMode(true).map((engine) => engine.id), ["deepgram", "custom", "openai", "groq"]);
});

test("server mode hides Parakeet in DictationEngineSetting and lets cloud/custom engines be chosen", async () => {
	const { doc, state } = setupDom({ cookie: "lh_server=1", engine: null });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => { root.render(<InteractionLayersProvider><DictationEngineSetting /></InteractionLayersProvider>); });
	await act(async () => { notifySettingsSaved("dictation"); });
	const trigger = doc.querySelector<HTMLButtonElement>('[data-testid="dictation-engine"]')!;
	assert.ok(trigger);
	await act(async () => { trigger.click(); });
	const menu = doc.querySelector<HTMLElement>('[data-testid="dictation-engine-menu"]')!;
	assert.ok(menu);
	assert.deepEqual(
		[...menu.querySelectorAll("button")].map((button) => button.dataset.testid),
		["dictation-engine-deepgram", "dictation-engine-custom", "dictation-engine-openai", "dictation-engine-groq"],
	);
	assert.equal(doc.querySelector('[data-testid="dictation-engine-parakeet"]'), null);
	await act(async () => { doc.querySelector<HTMLButtonElement>('[data-testid="dictation-engine-openai"]')!.click(); });
	assert.equal(state.record.dictation?.engine, "openai");
});

test("server mode renders desktop-only notice for ParakeetDictationSettings without polling /api/stt/local", async () => {
	const { doc, state } = setupDom({ cookie: "lh_server=1", engine: "parakeet" });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => {
		root.render(<InteractionLayersProvider><DictationEngineSetting /><ParakeetDictationSettings /></InteractionLayersProvider>);
	});
	await act(async () => { notifySettingsSaved("dictation"); });
	const trigger = doc.querySelector<HTMLButtonElement>('[data-testid="dictation-engine"]')!;
	assert.match(trigger.textContent ?? "", /Choose an engine/);
	const notice = doc.querySelector<HTMLElement>('[data-testid="parakeet-desktop-only"]')!;
	assert.ok(notice);
	assert.match(notice.textContent ?? "", new RegExp(PARAKEET_DESKTOP_ONLY_MESSAGE));
	assert.equal(state.localPolls, 0, "server mode must never poll /api/stt/local");
});

test("desktop mode offers Parakeet in DictationEngineSetting and polls /api/stt/local", async () => {
	const { doc, state } = setupDom({ cookie: "", engine: "parakeet" });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => {
		root.render(<InteractionLayersProvider><DictationEngineSetting /><ParakeetDictationSettings /></InteractionLayersProvider>);
	});
	await act(async () => { notifySettingsSaved("dictation"); });
	const trigger = doc.querySelector<HTMLButtonElement>('[data-testid="dictation-engine"]')!;
	assert.match(trigger.textContent ?? "", /Parakeet/);
	await act(async () => { trigger.click(); });
	assert.ok(doc.querySelector('[data-testid="dictation-engine-parakeet"]'));
	assert.equal(doc.querySelector('[data-testid="parakeet-desktop-only"]'), null);
	assert.ok(state.localPolls >= 1, "desktop mode checks /api/stt/local");
});

test("server mode refuses to start Parakeet recording before polling or opening the mic", async () => {
	const { doc, state } = setupDom({ cookie: "lh_server=1", engine: "parakeet" });
	const { createRoot } = await import("react-dom/client");
	let latest!: Dictation;
	function Harness() {
		latest = useDictation({ append: () => {} });
		return null;
	}
	const root = createRoot(doc.getElementById("root")!);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => { root.render(<Harness />); });
	await act(async () => { notifySettingsSaved("dictation"); });
	await act(async () => { latest.toggle(); });
	assert.equal(state.localPolls, 0);
	assert.equal(state.captures, 0);
	assert.equal(latest.phase, "idle");
	assert.equal(latest.error, PARAKEET_DESKTOP_ONLY_MESSAGE);
	assert.equal(latest.setupRow, "dictation");
});
