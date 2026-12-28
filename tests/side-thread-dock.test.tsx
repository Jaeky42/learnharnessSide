import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, type JsonObject } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import type { LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const explanation = { ...fauxAssistantMessage("A short synthetic lesson."), id: "explanation" };
const call = (name: string, args: JsonObject): LhMessage => ({ ...explanation, id: name, stopReason: "toolUse",
	content: [{ type: "toolCall", id: "call", name, arguments: args }] });
const quiz = call("quiz", { question: "Which number is even?", options: [{ label: "2", value: "two" }, { label: "3", value: "three" }], correctAnswer: "two", explanation: "Two is even." });
const problem = call("problem", { statement: "Find the next even number.", mode: "recall", modelSolution: "Four." });
const ack: LhMessage = { id: "ack", role: "toolResult", toolName: "problem", toolCallId: "call", isError: false, timestamp: 2,
	content: [{ type: "text", text: "Problem posed." }], details: null };

for (const [mode, selector, messages] of [
	["composer", '[data-testid="composer"]', [explanation]],
	["quiz", '[data-testid="question-dock"]', [explanation, quiz]],
	["practice", '[data-testid="practice-dock"]', [explanation, problem, ack]],
] as const) test(`Tutor stays available with the ${mode} dock without claiming Mod+J`, async () => {
	// FORK (Tutor) The same Tutor bubble serves every dock. Native side
	// questions would compete with it for focus and transcript space.
	const view = <><KeyboardShortcuts /><Chat chatId="one" title="Tutor fixture"
		kind={mode === "practice" ? "practice" : "teach"} initialMessages={[...messages]} initialConfigured={false} /></>;
	const f = await mountPluginChrome({ activate() {} }, view, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const proto = dom.window.HTMLElement.prototype;
			const animations = Object.getOwnPropertyDescriptor(proto, "getAnimations");
			const location = Object.getOwnPropertyDescriptor(dom.window, "location");
			Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			const saved = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
			Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
			return () => {
				if (animations) Object.defineProperty(proto, "getAnimations", animations);
				else Reflect.deleteProperty(proto, "getAnimations");
				if (location) Object.defineProperty(dom.window, "location", location);
				else Reflect.deleteProperty(dom.window, "location");
				if (saved) Object.defineProperty(globalThis, "ResizeObserver", saved);
				else Reflect.deleteProperty(globalThis, "ResizeObserver");
			};
		},
		fetch: async (input, init) => {
			assert.ok(!init?.method || init.method === "GET", `Unexpected mutation: ${init?.method} ${input}`);
			switch (String(input)) {
				case "/api/chats/one": return Response.json({ id: "one", messages });
				case "/api/chats/one/side-chats": return Response.json({ threads: [], answering: {} });
				case "/api/jobs?chatId=one": return Response.json({ jobs: [], turnInFlight: false });
				case "/api/models": return Response.json({ providers: [], models: [], slots: {} });
				default: return Response.json({});
			}
		},
	});
	try {
		const dock = document.querySelector(selector);
		assert.ok(dock);
		const press = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "j", code: "KeyJ", ctrlKey: true });
		await act(async () => { document.body.dispatchEvent(press); });
		assert.equal(press.defaultPrevented, false);
		assert.equal(document.querySelector("[data-side-segment-id]"), null);
		await f.click(document.querySelector<HTMLElement>('[data-testid="side-tutor-toggle"]')!);
		assert.ok(document.querySelector('[aria-label="Ask the side tutor"]'));
		await f.click(document.querySelector<HTMLElement>('[aria-label="Minimize the side tutor"]')!);
		assert.ok(document.querySelector('[data-testid="side-tutor-toggle"]'));
		assert.equal(document.querySelector(selector), dock);
	} finally { await f.close(); }
});
