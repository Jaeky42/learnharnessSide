import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(dom.window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
Object.assign(globalThis, { window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, ResizeObserver: class { observe() {} disconnect() {} } });
if (!("navigator" in globalThis) || !globalThis.navigator?.userAgent) Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "test" } });
const { createRoot } = await import("react-dom/client");
const { VoiceBoard } = await import("../components/voice/voice-board.tsx");

const roots: { root: Root; host: HTMLElement }[] = [];
afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
});
const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 30)));
async function mount(visuals: { id: string; visual: "math" | "diagram" | "table" | "code"; source: string }[]) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => root.render(<VoiceBoard visuals={visuals} />));
	await settle();
	return { host, root };
}

describe("the voice board", () => {
	it("renders no words and no children with no visuals", async () => {
		const { host } = await mount([]);
		const board = host.querySelector("[data-voice='board']");
		assert.ok(board);
		assert.equal((board.textContent ?? "").trim(), "");
		assert.equal(board.children.length, 0);
	});
	it("draws a formula, a table and code through the lesson's renderer", async () => {
		const { host } = await mount([
			{ id: "a", visual: "math", source: "$$V = IR$$" },
			{ id: "b", visual: "table", source: "| Quantity | Symbol |\n|---|---|\n| Voltage | V |" },
			{ id: "c", visual: "code", source: "```js\nconst x = 1;\n```" },
		]);
		const html = host.innerHTML;
		assert.equal(host.querySelectorAll("[data-voice-visual]").length, 3);
		assert.match(html, /katex|data-tex|V\s*=\s*IR/);
		assert.match(host.textContent ?? "", /Voltage/);
		assert.match(host.textContent ?? "", /const/);
	});
	it("gives a diagram its place (the mermaid renderer draws it in a browser)", async () => {
		const { host } = await mount([{ id: "d", visual: "diagram", source: "```mermaid\ngraph TD\n  A --> B\n```" }]);
		assert.equal(host.querySelectorAll("[data-voice-visual='diagram']").length, 1);
		assert.ok(host.querySelector("[data-testid='md-mermaid'], [data-streamdown^='mermaid']"), "drawn by the lesson's mermaid component (it reports an error without a real browser)");
	});
	it("scrolls the newest visual into view when one is added, and only then", async () => {
		const calls: unknown[] = [];
		(dom.window.HTMLElement.prototype as unknown as { scrollIntoView: (o: unknown) => void }).scrollIntoView = function (o) { calls.push([this, o]); };
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		const a = { id: "a", visual: "math" as const, source: "$$a$$" };
		await act(async () => root.render(<VoiceBoard visuals={[a]} />));
		await settle();
		const before = calls.length;
		await act(async () => root.render(<VoiceBoard visuals={[a]} />));
		assert.equal(calls.length, before);
		await act(async () => root.render(<VoiceBoard visuals={[a, { id: "b", visual: "math", source: "$$b$$" }]} />));
		await settle();
		assert.equal(calls.length, before + 1);
		assert.deepEqual((calls.at(-1) as [unknown, { block: string; behavior: string }])[1], { block: "end", behavior: "smooth" });
	});
});
