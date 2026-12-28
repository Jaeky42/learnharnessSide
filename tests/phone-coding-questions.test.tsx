/**
 * CODING QUESTIONS ON A PHONE (fork; the owner's decisions 12-14 at the
 * upstream 0.8.0 merge): app/phone-coding-questions.css and
 * components/phone/coding-questions-touch.tsx.
 *
 *   - the guard: every class, attribute and test id the stylesheet and the
 *     touch helper hang on, with the upstream file that makes it. It fails
 *     when upstream renames or drops one, or when the stylesheet grows a
 *     hook that isn't listed here;
 *   - the structure: the plugin's real front end (its activate(), its
 *     CodeMirror editor) mounted in the host's real docks (a teaching
 *     question and a practice problem) and in the answered card, checked
 *     for the shape each rule assumes;
 *   - the typing state and the indent row, with the real editor: Indent goes
 *     through the host's key path to the plugin's own Tab handling, Unindent
 *     through the editor's own view; a press keeps the keyboard up.
 *
 * linkedom has no layout: what is hidden, and how tall the editor is, are
 * the stylesheet's (pinned here by its selectors); a browser run shows them.
 */

import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const sheet = read("app/phone-coding-questions.css").replace(/\/\*[\s\S]*?\*\//g, "");
const helper = read("components/phone/coding-questions-touch.tsx");

/* ── The page: linkedom, with what CodeMirror needs to mount ─────────────── */

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
let layout: "desktop" | "touch" = "touch";
let active: Element = dom.document.body;
Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
dom.window.HTMLElement.prototype.focus = function (this: HTMLElement) { active = this; };
dom.window.HTMLElement.prototype.blur = function (this: HTMLElement) { if (active === this) active = dom.document.body; };
const selection = { rangeCount: 0, anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, getRangeAt() { throw new Error("no range"); }, removeAllRanges() {}, addRange() {}, collapse() {}, extend() {}, setBaseAndExtent() {} };
class KeyboardEventStub extends dom.window.Event {
	key: string; code: string; shiftKey = false; metaKey = false; ctrlKey = false; altKey = false; isComposing = false; keyCode = 0;
	constructor(type: string, init: { key?: string; code?: string; bubbles?: boolean; cancelable?: boolean } = {}) {
		super(type, init);
		this.key = init.key ?? ""; this.code = init.code ?? "";
	}
}
const frames: (() => void)[] = [];
const rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 };
Object.assign(dom.document, { getSelection: () => selection, hasFocus: () => true,
	createRange: () => ({ setStart() {}, setEnd() {}, collapse() {}, getClientRects: () => [], getBoundingClientRect: () => rect }) });
Object.assign(dom.window, {
	matchMedia: (query: string) => ({
		matches: layout === "touch" && (query.includes("max-width") || query.includes("pointer: coarse")),
		addEventListener() {}, removeEventListener() {},
	}),
	getSelection: () => selection,
	getComputedStyle: () => ({ getPropertyValue: () => "", display: "", visibility: "", direction: "ltr", whiteSpace: "pre", tabSize: "4" }),
	KeyboardEvent: KeyboardEventStub,
	requestAnimationFrame: (run: () => void) => { frames.push(run); return frames.length; },
	cancelAnimationFrame: (id: number) => { frames[id - 1] = () => {}; },
});
for (const [key, value] of Object.entries({
	window: dom.window, self: dom.window, document: dom.document, navigator: { userAgent: "", platform: "" },
	Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Window: class {}, KeyboardEvent: KeyboardEventStub,
	MutationObserver: dom.window.MutationObserver, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	getComputedStyle: (dom.window as unknown as { getComputedStyle: unknown }).getComputedStyle,
	requestAnimationFrame: (dom.window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame,
	cancelAnimationFrame: (dom.window as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame,
	IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

const { createRoot } = await import("react-dom/client");
const { activate } = await import("../plugins/coding-questions/src/main.ts");
const { PluginQuestionDockContent } = await import("../components/plugin-question-dock.tsx");
const { PluginProblemDockContent } = await import("../components/plugin-problem-dock.tsx");
const { PluginQuestionAnswered } = await import("../components/plugin-question-slots.tsx");
const { ReadingThinkingField } = await import("../components/reading-thinking.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const touch = await import("../components/phone/coding-questions-touch.tsx");
const { keepsKeyboard } = await import("../components/phone/keep-keyboard.ts");
import type { PluginProblemSnapshot, PluginQuestionSnapshot, PluginSubmissionOccurrence } from "../src/core/index.ts";
import type { PluginProblemDraft, PluginQuestionDraft } from "../components/session-core.ts";
import type { ProblemRendererRegistration, QuestionRendererRegistration } from "../components/plugin-manager.ts";

/** The real plugin front end's registrations, through its own activate(). */
const registered: { question?: QuestionRendererRegistration["renderer"]; problem?: ProblemRendererRegistration["renderer"]; settings: number } = { settings: 0 };
const markdown = (container: HTMLElement, props: { text: string }) => {
	const node = document.createElement("div"); node.className = "lh-prose"; node.textContent = props.text; container.append(node);
	return { update(next: { text: string }) { node.textContent = next.text; }, dispose() { node.remove(); } };
};
const badge = (container: HTMLElement, props: { text: string }) => {
	const node = document.createElement("span"); node.textContent = props.text; container.append(node);
	return { update() {}, dispose() { node.remove(); } };
};
const deactivate = activate({
	registerQuestionRenderer(renderer: never) { registered.question = renderer; return () => {}; },
	registerProblemRenderer(renderer: never) { registered.problem = renderer; return () => {}; },
	registerSettings() { registered.settings++; return () => {}; },
	ui: { mountMarkdown: markdown, mountBadge: badge },
} as never);
const questionRegistration: QuestionRendererRegistration = { pluginId: "coding-questions", renderer: registered.question! };
const problemRegistration: ProblemRendererRegistration = { pluginId: "coding-questions", renderer: registered.problem! };

const occurrence = { messageId: "m", contentIndex: 0, toolCallId: "call", toolName: "coding_question" };
const questionSnapshot = (check = false): PluginQuestionSnapshot => ({
	protocolVersion: 1, pluginId: "coding-questions", typeId: "code", label: "Coding question", variant: check ? "teach" : "probe", questionId: "q1", contractVersion: 1,
	occurrence, input: { question: "Write **square** so that every test passes, on one long line of words.", ...(check ? { type: "check", nodeId: "node" } : {}), payload: { language: "Python", starterCode: "def square(x):\n    return x\n" } },
	questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: true, requiresAnswerRefinement: false,
} as unknown as PluginQuestionSnapshot);
const problemSnapshot = { protocolVersion: 1, pluginId: "coding-questions", typeId: "code", label: "Coding problem", problemId: "p1", contractVersion: 1,
	input: { statement: "Implement square, on one long line of words.", payload: { language: "Python", starterCode: "def square(x):\n    pass\n" } } } as unknown as PluginProblemSnapshot;

/* ── Mounting the host's real docks in chat.tsx's dock shape ───────────── */

const mounted: { root: import("react-dom/client").Root; host: HTMLElement }[] = [];
let uninstall: (() => void) | undefined;
afterEach(async () => {
	await act(async () => { uninstall?.(); }); uninstall = undefined;
	for (const { root, host } of mounted.splice(0)) { await act(async () => root.unmount()); host.remove(); }
	active = dom.document.body; frames.length = 0; layout = "touch";
});
const settle = () => act(async () => new Promise<void>(r => setTimeout(r, 10)));
async function mount(node: React.ReactNode) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host); mounted.push({ root, host });
	await act(async () => root.render(node)); await settle();
	return host;
}
/** chat.tsx's bottom block: [data-phone="dock"] > div > … > [data-attachment-composer] > the dock. */
function Dock({ children, reading }: { children: React.ReactNode; reading?: React.ReactNode }) {
	return <InteractionLayersProvider><div data-phone="dock"><div><div data-dock-viewport="">{reading}<div data-attachment-composer="">{children}</div></div></div><touch.CodingIndentRow /></div></InteractionLayersProvider>;
}
function QuestionHarness({ draft, check = false }: { draft: PluginQuestionDraft; check?: boolean }) {
	const reading = useRef<HTMLDivElement>(null);
	return <Dock reading={check ? <ReadingThinkingField inputRef={reading} value={draft.readingThinking} revision={0} onChange={value => { draft.readingThinking = value; }} claim={false} /> : null}>
		<PluginQuestionDockContent snapshot={questionSnapshot(check)} chatId="chat" draft={draft} expanded reveal={false} onExpand={() => {}} ready reconciliation="ready" available
			readingRef={reading} onMicAvailable={() => {}} send={async () => true} dismiss={async () => {}} registration={questionRegistration} />
	</Dock>;
}
function ProblemHarness({ draft }: { draft: PluginProblemDraft }) {
	return <Dock>
		<PluginProblemDockContent snapshot={problemSnapshot} occurrence={occurrence as unknown as PluginSubmissionOccurrence} chatId="chat" draft={draft} expanded onExpand={() => {}} ready available reconciliation="ready"
			send={async () => true} registration={problemRegistration} />
	</Dock>;
}
const editor = () => document.querySelector<HTMLElement>(touch.CODE_EDITOR)!;
/** The editor's text, as CodeMirror holds it. */
const code = () => touch.editorViewOf(editor())!.state.doc.toString();
/** The cursor goes into the editor (as a tap does): focus, then focusin. */
async function focusEditor() {
	await act(async () => { editor().focus(); editor().dispatchEvent(new dom.window.Event("focusin", { bubbles: true })); });
}
async function blurEditor() {
	await act(async () => {
		const el = editor(); el.blur(); el.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
		for (const run of frames.splice(0)) run();
	});
}
/** React's own handler (linkedom's click doesn't reach React here). */
async function press(element: Element) {
	const key = Object.keys(element).find(k => k.startsWith("__reactProps$"))!;
	await act(async () => { (element as unknown as Record<string, { onClick(): void }>)[key]!.onClick(); });
}
async function tap(element: Element) {
	await act(async () => { element.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
}
function select(anchor: number, head: number) {
	(touch.editorViewOf(editor()) as unknown as { dispatch(spec: unknown): void }).dispatch({ selection: { anchor, head } });
}

/* ── The guard ─────────────────────────────────────────────────────────── */

/** Every hook the stylesheet and the helper hang on, with the file that
 *  makes it and the text there that proves it. */
const HOOKS: [hook: string, file: string, proof: RegExp][] = [
	[".lh-coding-question", "plugins/coding-questions/src/editor.ts", /frame\.className = "lh-coding-question";/],
	[".cm-editor", "plugins/coding-questions/node_modules/@codemirror/view/dist/index.js", /"cm-editor"/],
	[".cm-scroller", "plugins/coding-questions/node_modules/@codemirror/view/dist/index.js", /"cm-scroller"/],
	[".cm-content", "plugins/coding-questions/node_modules/@codemirror/view/dist/index.js", /"cm-content"/],
	[".cm-gutters", "plugins/coding-questions/node_modules/@codemirror/view/dist/index.js", /this\.dom\.className = "cm-gutters cm-gutters-before";/],
	[".lh-coding-disclosure", "plugins/coding-questions/src/disclosure.ts", /root\.className = `lh-coding-disclosure lh-coding-\$\{kind\}`;/],
	[".lh-prose", "components/practice-dock.tsx", /<div className="lh-prose text-\[15px\]">/],
	['[data-phone="dock"]', "components/chat.tsx", /<div ref=\{blockRef\} data-phone="dock"/],
	["[data-attachment-composer]", "components/chat.tsx", /<div ref=\{shellRef\} data-attachment-composer=""/],
	['[data-testid="plugin-question-dock"]', "components/plugin-question-dock.tsx", /data-testid="plugin-question-dock"/],
	['[data-testid="thinking-field"]', "components/plugin-question-dock.tsx", /data-testid=\{snapshot\.showThinking \? "thinking-field" : undefined\}/],
	['[data-testid="plugin-problem-dock"]', "components/plugin-problem-dock.tsx", /data-testid="plugin-problem-dock"/],
	['[data-testid="practice-dock"]', "components/practice-dock.tsx", /data-testid="practice-dock"/],
	['[data-testid="practice-thinking-field"]', "components/practice-dock.tsx", /data-testid="practice-thinking-field"/],
	["[data-dock-scroll-area]", "components/practice-dock.tsx", /<div data-dock-scroll-area="" /],
	// The helper's only: the dock's scrolling part, whose room dock-height.ts writes on its style.
	["[data-dock-viewport]", "components/chat.tsx", /<div ref=\{viewportRef\} data-dock-viewport=""/],
	['[data-testid="reading-thinking-field"]', "components/reading-thinking.tsx", /data-testid="reading-thinking-field"/],
	['[data-testid="plugin-question-answered"]', "components/plugin-question-slots.tsx", /data-testid="plugin-question-answered"/],
	['[data-testid="plugin-problem-submitted"]', "components/plugin-problem-submitted.tsx", /data-testid="plugin-problem-submitted"/],
	// The fork's own, set by the helper.
	["[data-lh-code-typing]", "components/phone/coding-questions-touch.tsx", /TYPING_ATTR = "data-lh-code-typing"/],
	["[data-lh-code-question]", "components/phone/coding-questions-touch.tsx", /QUESTION_ATTR = "data-lh-code-question"/],
	['[data-phone="code-indent"]', "components/phone/coding-questions-touch.tsx", /data-phone="code-indent"/],
];
/** Element names the sheet may name. */
const TAGS = ["html", "body", "form", "button"];

describe("the guard", () => {
	it("every hook is still made upstream (or by the fork's helper)", () => {
		for (const [hook, file, proof] of HOOKS) assert.match(read(file), proof, `${hook} in ${file}`);
	});

	it("the stylesheet hangs on nothing that isn't listed", () => {
		const listed = new Set(HOOKS.map(([hook]) => hook.replace(/=.*\]$/, "]")));
		const prelude = sheet.replace(/\{[^{}]*\}/g, " ").replace(/@media[^{]*\{/g, " ");
		const used = new Set<string>();
		for (const m of prelude.matchAll(/\.[a-z][\w-]*|\[[\w-]+/g)) used.add(m[0].startsWith("[") ? `${m[0]}]` : m[0]);
		used.delete(".lh-electron");
		for (const hook of used) assert.ok(listed.has(hook), `unlisted hook ${hook}`);
		for (const m of prelude.matchAll(/(?:^|[\s>(,+~])([a-z]+)(?=[\s.[:>),{]|$)/gm)) {
			if (/^(and|not|is|has|max|min|width)$/.test(m[1]!)) continue;
			assert.ok(TAGS.includes(m[1]!), `unlisted element ${m[1]}`);
		}
		// Every attribute value the sheet names is one the hook's file makes.
		for (const m of prelude.matchAll(/\[data-(phone|testid)="([^"]+)"\]/g)) {
			assert.ok(HOOKS.some(([hook]) => hook === m[0]), `unlisted value ${m[0]}`);
		}
	});

	it("the helper's own selectors are listed hooks too", () => {
		assert.match(helper, /CODE_EDITOR = '\.lh-coding-question \.cm-content\[contenteditable="true"\]'/);
		assert.match(helper, /CODE_DOCK = '\[data-phone="dock"\]'/);
		for (const used of ['[data-testid="practice-dock"]', "[data-dock-scroll-area] .lh-prose", '[data-testid="plugin-question-dock"]', '.closest(".lh-coding-question")', '.closest<HTMLElement>(".cm-scroller")']) assert.ok(helper.includes(used), used);
		assert.match(helper, /DOCK_VIEWPORT = "\[data-dock-viewport\]"/);
		// dock-height.ts sets the scrolling part's room as its max-height, which the helper reads.
		assert.match(read("components/dock-height.ts"), /viewport\.style\.maxHeight = `\$\{budget\.viewportMaxHeight\}px`;/);
		// CodeMirror keeps its view on the content element (findFromDOM reads it).
		assert.match(read("plugins/coding-questions/node_modules/@codemirror/view/dist/index.js"), /dom\.cmTile = this;/);
	});

	it("the plugin's editor: Tab indents by its own unit, four spaces, which the Unindent button takes as the tab size", () => {
		const source = read("plugins/coding-questions/src/editor.ts");
		assert.match(source, /EditorState\.tabSize\.of\(4\)/);
		assert.match(source, /indentUnit\.of\(" {4}"\)/);
		assert.match(source, /if \(key === "Tab"\) \{ indentMore\(editor\.view\); return "handled"; \}/);
		assert.doesNotMatch(source, /Shift\+Tab|indentLess/, "the plugin has no un-indent of its own (if it gains one, use it)");
	});

	it("the plugin has no settings page, no page and no button anywhere: only its two renderers", () => {
		assert.equal(registered.settings, 0);
		const main = read("plugins/coding-questions/src/main.ts");
		assert.doesNotMatch(main, /registerSettings|registerView|registerAction|placeAction/);
		assert.deepEqual(JSON.parse(read("plugins/coding-questions/manifest.json")).id, "coding-questions");
	});
});

/* ── The stylesheet's rules ────────────────────────────────────────────── */

describe("the stylesheet", () => {
	/** The declarations of the first rule whose selector list ends with `selector`. */
	const rule = (selector: string) => {
		for (let at = sheet.indexOf(selector); at !== -1; at = sheet.indexOf(selector, at + 1)) {
			const rest = sheet.slice(at + selector.length);
			const open = /^\s*\{/.exec(rest);
			if (open) return rest.slice(open[0].length, rest.indexOf("}"));
		}
		return "";
	};
	it("the editor's text is 16 px in the dock, and its cap follows the visible screen, not 40vh", () => {
		assert.match(rule('[data-phone="dock"] .lh-coding-question .cm-editor'), /font-size: 16px;/);
		assert.match(sheet, /max-height: min\(24em, calc\(var\(--lh-vvh, 100dvh\) \* var\(--lh-coding-editor-share\)\)\);/);
		assert.doesNotMatch(sheet, /40vh|white-space|line-wrapping/, "long lines are left to scroll sideways");
	});
	it("while typing: the editor fills the visible screen, the question is one line, the thinking boxes go, Submit stays", () => {
		// The measured room, with an estimate until the first measure; a floor of three lines.
		assert.match(sheet, /height: max\(var\(--lh-coding-editor-min\), var\(--lh-coding-editor-room, calc\(var\(--lh-vvh, 100dvh\) - var\(--lh-coding-topbar\) - var\(--lh-coding-typing-chrome\)\)\)\);/);
		assert.match(sheet, /--lh-coding-editor-min: calc\(4\.8em \+ 1rem\);/);
		assert.equal(touch.ROOM_VAR, "--lh-coding-editor-room");
		assert.match(rule('[data-phone="dock"] [data-lh-code-question]'), /-webkit-line-clamp: 1;/);
		assert.match(rule('[data-phone="dock"] [data-lh-code-question="open"]'), /-webkit-line-clamp: none;/);
		assert.match(sheet, /\[data-testid="thinking-field"\], \[data-testid="plugin-problem-dock"\] \[data-testid="practice-thinking-field"\]\) > :not\(:last-child\),/);
		assert.match(rule('[data-testid="reading-thinking-field"]'), /display: none;/);
		assert.match(sheet, /position: sticky;\s*bottom: 0;/);
	});
	it("the line numbers: an opaque gutter in the editor's own background, and no sideways jump behind it on focus", () => {
		assert.match(rule(".lh-coding-question .cm-gutters"), /background: var\(--background, #141414\);/);
		assert.match(read("plugins/coding-questions/src/styles.css"), /\.lh-coding-question \{[^}]*background: var\(--background, #141414\);/, "the frame's background, which the gutter copies");
		assert.match(rule(".lh-coding-question .cm-scroller"), /scroll-padding-left: 2\.5rem;/);
	});
	it("Test output and Model solution: 40 px touch areas", () => {
		assert.match(rule(".lh-coding-disclosure > button"), /min-height: var\(--lh-coding-touch\);/);
		assert.match(sheet, /--lh-coding-touch: 2\.5rem;/);
	});
});

/* ── The structure, with the real plugin in the real docks ─────────────── */

describe("the plugin's real editor in the host's question dock", () => {
	it("has the shape the rules assume", async () => {
		const draft: PluginQuestionDraft = { answer: { status: "empty" }, thinking: "kept thinking", readingThinking: "" };
		await mount(<QuestionHarness draft={draft} />);
		const content = editor();
		assert.ok(content, "the editable code box");
		assert.equal(content.getAttribute("aria-label"), "Code answer");
		assert.ok(content.closest('[data-phone="dock"] [data-attachment-composer] [data-testid="plugin-question-dock"]'));
		const dock = content.closest('[data-testid="plugin-question-dock"]')!;
		// The question's text is what sits between the label and the editor's box.
		const question = touch.questionTextOf(content);
		assert.equal(question.length, 1);
		assert.match(question[0]!.textContent ?? "", /Write square so that every test passes/);
		assert.equal(question[0]!.contains(content), false);
		assert.doesNotMatch(question[0]!.textContent ?? "", /Coding question/, "not the label");
		// "Your thinking": its label and box come first, the row with Submit last.
		const field = dock.querySelector('[data-testid="thinking-field"]')!;
		const kids = [...field.children];
		assert.equal(kids.at(-1)!.querySelector('button[type="submit"]')?.textContent, "Submit answer");
		assert.deepEqual(kids.slice(0, -1).map(k => k.getAttribute("role") ?? k.textContent), ["Your thinking", "textbox"]);
		// Submit's form and the editor share a parent that spans the dock (the sticky pin's room).
		const form = dock.querySelector("form")!;
		assert.ok(form.parentElement!.contains(content));
		// The editor is in a frame of the plugin's, in CodeMirror's scroller.
		assert.ok(content.closest(".lh-coding-question .cm-editor .cm-scroller"));
	});

	it("a check: \"Thinking while reading\" sits in the same dock block", async () => {
		await mount(<QuestionHarness draft={{ answer: { status: "empty" }, thinking: "", readingThinking: "read" }} check />);
		assert.ok(document.querySelector('[data-phone="dock"] [data-testid="reading-thinking-field"]'));
	});
});

describe("the plugin's real editor in the host's practice dock", () => {
	it("has the shape the rules assume", async () => {
		const draft = { submission: { status: "empty" }, thinking: "kept practice thinking" } as unknown as PluginProblemDraft;
		await mount(<ProblemHarness draft={draft} />);
		const content = editor();
		assert.ok(content.closest('[data-phone="dock"] [data-attachment-composer] [data-testid="plugin-problem-dock"] [data-testid="practice-dock"]'));
		const question = touch.questionTextOf(content);
		assert.equal(question.length, 1);
		assert.ok(question[0]!.matches(".lh-prose"));
		assert.match(question[0]!.textContent ?? "", /Implement square/);
		assert.ok(question[0]!.closest("[data-dock-scroll-area]"));
		const field = document.querySelector('[data-testid="plugin-problem-dock"] [data-testid="practice-thinking-field"]')!;
		assert.equal(field.lastElementChild!.querySelector('[data-testid="practice-send"]')?.textContent, "Submit");
		assert.deepEqual([...field.children].slice(0, -1).map(k => k.getAttribute("role") ?? k.textContent), ["YOUR THINKING", "textbox"]);
		// The sticky field's parent holds the editor too.
		assert.ok(field.parentElement!.contains(content));
	});
});

describe("the answered card", () => {
	it("Test output and Model solution are the plugin's text buttons inside the card", async () => {
		const snapshot = { ...questionSnapshot(), requiresGrading: true, input: { ...questionSnapshot().input, payload: { ...(questionSnapshot().input as { payload: object }).payload, modelSolution: "def square(x): return x * x" } } } as unknown as PluginQuestionSnapshot;
		const answer = { questionId: snapshot.questionId, pluginId: snapshot.pluginId, typeId: snapshot.typeId, contractVersion: snapshot.contractVersion, answer: "def square(x):\n    return x * x\n", grading: { result: { status: "failed", exitCode: 1, stdout: "", stderr: "AssertionError", stdoutTruncated: false, stderrTruncated: false } } };
		await mount(<PluginQuestionAnswered snapshot={snapshot} answer={answer as never} chatId="chat" registration={questionRegistration} />);
		const card = document.querySelector('[data-testid="plugin-question-answered"]')!;
		assert.deepEqual([...card.querySelectorAll(".lh-coding-disclosure > button")].map(b => b.textContent), ["Test output", "Model solution"]);
		assert.ok(card.querySelector('.lh-coding-question .cm-content[contenteditable="false"]'), "the read-only code, not the dock's");
	});
});

/* ── The typing state and the indent row ───────────────────────────────── */

describe("while the cursor is in the code editor on a touch phone", () => {
	it("the typing state: the question is one line and opens on a tap; the thinking stays mounted with its text; the indent row shows", async () => {
		uninstall = touch.installCodingQuestionsTouch(document);
		const draft: PluginQuestionDraft = { answer: { status: "empty" }, thinking: "kept thinking", readingThinking: "" };
		await mount(<QuestionHarness draft={draft} />);
		assert.equal(document.body.hasAttribute(touch.TYPING_ATTR), false);
		assert.equal(document.querySelector('[data-phone="code-indent"]'), null, "no row before the cursor is in the editor");

		await focusEditor();
		assert.equal(document.body.hasAttribute(touch.TYPING_ATTR), true);
		const [question] = touch.questionTextOf(editor());
		assert.equal(question!.getAttribute(touch.QUESTION_ATTR), "");
		const row = document.querySelector('[data-phone="dock"] > [data-phone="code-indent"]')!;
		assert.ok(row, "the row is the dock block's last part");
		assert.equal(row.parentElement!.lastElementChild, row);
		assert.deepEqual([...row.querySelectorAll("button")].map(b => b.getAttribute("aria-label")), ["Indent", "Unindent"]);
		// The thinking box is still there, with what was typed.
		assert.match(document.querySelector('[data-testid="thinking-field"] [role="textbox"]')!.textContent ?? "", /kept thinking/);

		await tap(question!);
		assert.equal(question!.getAttribute(touch.QUESTION_ATTR), "open");
		await tap(question!);
		assert.equal(question!.getAttribute(touch.QUESTION_ATTR), "");

		// A tap on the question or the row keeps the keyboard up (keep-keyboard.ts).
		assert.equal(keepsKeyboard(editor(), question!), true);
		for (const button of row.querySelectorAll("button")) assert.equal(keepsKeyboard(editor(), button), true);

		// The keyboard closes: everything as before, one frame later.
		await blurEditor();
		assert.equal(document.body.hasAttribute(touch.TYPING_ATTR), false);
		assert.equal(question!.hasAttribute(touch.QUESTION_ATTR), false);
		assert.equal(document.querySelector('[data-phone="code-indent"]'), null);
		assert.equal(draft.thinking, "kept thinking");
	});

	it("the practice problem: its statement shrinks; the practice thinking stays mounted", async () => {
		uninstall = touch.installCodingQuestionsTouch(document);
		const draft = { submission: { status: "empty" }, thinking: "kept practice thinking" } as unknown as PluginProblemDraft;
		await mount(<ProblemHarness draft={draft} />);
		await focusEditor();
		const statement = document.querySelector('[data-testid="practice-dock"] [data-dock-scroll-area] .lh-prose')!;
		assert.equal(statement.getAttribute(touch.QUESTION_ATTR), "");
		assert.match(document.querySelector('[data-testid="practice-thinking-field"] [role="textbox"]')!.textContent ?? "", /kept practice thinking/);
		assert.ok(document.querySelector('[data-phone="code-indent"]'));
	});

	it("Indent sends the editor its own Tab; Unindent takes one step off each selected line", async () => {
		uninstall = touch.installCodingQuestionsTouch(document);
		const draft: PluginQuestionDraft = { answer: { status: "empty" }, thinking: "", readingThinking: "" };
		await mount(<QuestionHarness draft={draft} />);
		assert.equal(code(), "def square(x):\n    return x\n");
		await focusEditor();
		const [indent, unindent] = [...document.querySelectorAll('[data-phone="code-indent"] button')];
		// The cursor at the start of the first line: Tab (indentMore) indents it by four spaces.
		select(0, 0);
		await press(indent!);
		assert.equal(code(), "    def square(x):\n    return x\n");
		assert.deepEqual(draft.answer, { status: "ready", value: "    def square(x):\n    return x\n" }, "the host's draft follows, as for a typed change");
		// Both lines selected: one step off each.
		select(0, code().indexOf("return"));
		await press(unindent!);
		assert.equal(code(), "def square(x):\nreturn x\n");
		// Nothing left to take off: nothing changes.
		select(0, 3);
		await press(unindent!);
		assert.equal(code(), "def square(x):\nreturn x\n");
		// And Tab again on both lines.
		select(0, code().indexOf("return") + 2);
		await press(indent!);
		assert.equal(code(), "    def square(x):\n    return x\n");
		// The focus never left the editor.
		assert.equal(document.activeElement, editor());
	});

	it("is the plugin's own Tab handling: the same press does nothing when the host's key path isn't there", async () => {
		// The host's key owner answers only for its own dock's editor; a Tab sent elsewhere changes nothing.
		uninstall = touch.installCodingQuestionsTouch(document);
		await mount(<QuestionHarness draft={{ answer: { status: "empty" }, thinking: "", readingThinking: "" }} />);
		const before = code();
		await act(async () => { document.body.dispatchEvent(new KeyboardEventStub("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
		assert.equal(code(), before);
		await act(async () => { touch.sendIndent(editor()); });
		assert.notEqual(code(), before, "sent on the editor, the Tab reaches the plugin");
	});

	it("measures the room into the body's custom property, rests the dock at its end, and not under a finger", async () => {
		uninstall = touch.installCodingQuestionsTouch(document);
		await mount(<ProblemHarness draft={{ submission: { status: "empty" }, thinking: "" } as unknown as PluginProblemDraft} />);
		const viewport = document.querySelector<HTMLElement>('[data-phone="dock"] [data-dock-viewport]')!;
		const scroller = editor().closest<HTMLElement>(".cm-scroller")!;
		// A layout: the scrolling part has 176 px of room (dock-height.ts's max-height), its content is 273 px with a 102.4 px editor.
		// What is inside moves up as the scrolling part scrolls, as in a browser.
		const box = (top: number, height: number, inside = true) => () => {
			const at = top - (inside ? viewport.scrollTop || 0 : 0);
			return { ...rect, top: at, bottom: at + height, height, toJSON: () => ({}) } as DOMRect;
		};
		viewport.style.maxHeight = "176px";
		viewport.getBoundingClientRect = box(92, 176, false);
		for (const child of viewport.children) (child as HTMLElement).getBoundingClientRect = box(92, 273);
		scroller.getBoundingClientRect = box(194.6, 102.4);
		Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 273 });
		Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 176 });
		viewport.scrollTop = 0;
		const run = () => act(async () => { for (let i = 0; i < 3; i++) for (const step of frames.splice(0)) step(); });

		await focusEditor();
		await run();
		assert.equal(document.body.style.getPropertyValue(touch.ROOM_VAR), "5px", "176 less the 170.6 px that aren't the editor");
		assert.equal(viewport.scrollTop, 97, "at rest at its end");

		// The learner scrolls up with a finger: nothing pulls the dock back.
		await act(async () => { document.dispatchEvent(Object.assign(new dom.window.Event("touchstart", { bubbles: true }), { touches: [{}] })); });
		viewport.scrollTop = 10;
		await act(async () => { document.dispatchEvent(Object.assign(new dom.window.Event("touchend", { bubbles: true }), { touches: [] })); });
		await act(async () => { window.dispatchEvent(new dom.window.Event("resize")); });
		await run();
		assert.equal(viewport.scrollTop, 10, "the same room: left where the learner put it");

		// The keyboard shrinks the room: measured again, and at rest at the end again.
		viewport.style.maxHeight = "150px";
		Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 150 });
		await act(async () => { window.dispatchEvent(new dom.window.Event("resize")); });
		await run();
		assert.equal(viewport.scrollTop, 123);

		// The keyboard closes: the property goes with the typing state.
		await blurEditor();
		assert.equal(document.body.style.getPropertyValue(touch.ROOM_VAR), "");
	});

	it("nothing happens off the touch phone layout: no typing state, no row", async () => {
		layout = "desktop";
		uninstall = touch.installCodingQuestionsTouch(document);
		await mount(<QuestionHarness draft={{ answer: { status: "empty" }, thinking: "", readingThinking: "" }} />);
		await focusEditor();
		assert.equal(document.body.hasAttribute(touch.TYPING_ATTR), false);
		assert.equal(document.querySelector('[data-phone="code-indent"]'), null);
		assert.equal(document.querySelector(`[${touch.QUESTION_ATTR}]`), null);
	});

	it("the editor leaving the page (Submit replaces the dock) ends the typing state", async () => {
		uninstall = touch.installCodingQuestionsTouch(document);
		await mount(<QuestionHarness draft={{ answer: { status: "empty" }, thinking: "", readingThinking: "" }} />);
		await focusEditor();
		assert.equal(document.body.hasAttribute(touch.TYPING_ATTR), true);
		const { root, host } = mounted.pop()!;
		await act(async () => { root.unmount(); host.remove(); await new Promise<void>(r => setTimeout(r, 10)); });
		assert.equal(document.body.hasAttribute(touch.TYPING_ATTR), false);
		assert.equal(touch.codeTyping(), null);
	});

	it("Enter in the editor is a new line on a touch phone, never Submit", async () => {
		const sent: unknown[] = [];
		await mount(<Dock><PluginQuestionDockContent snapshot={questionSnapshot()} chatId="chat" draft={{ answer: { status: "empty" }, thinking: "", readingThinking: "" }} expanded reveal={false} onExpand={() => {}} ready reconciliation="ready" available
			readingRef={{ current: null }} onMicAvailable={() => {}} send={async input => { sent.push(input); return true; }} dismiss={async () => {}} registration={questionRegistration} /></Dock>);
		select(code().length, code().length);
		await act(async () => { editor().dispatchEvent(new KeyboardEventStub("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
		await settle();
		assert.equal(sent.length, 0);
		assert.match(code(), /\n\n?$/);
		assert.notEqual(code(), "def square(x):\n    return x\n");
	});
});

describe("the rules", () => {
	const state = (text: string, from: number, to = from) => {
		const lines = text.split("\n");
		const starts: number[] = []; let at = 0;
		for (const line of lines) { starts.push(at); at += line.length + 1; }
		const line = (n: number) => ({ from: starts[n - 1]!, number: n, text: lines[n - 1]! });
		const lineAt = (pos: number) => { let n = 1; while (n < lines.length && starts[n]! <= pos) n++; return line(n); };
		return { readOnly: false, tabSize: 4, doc: { line, lineAt }, selection: { ranges: [{ from, to, empty: from === to }] } };
	};
	it("Unindent takes one step (four columns) off each line the selection touches, as CodeMirror's indentLess", () => {
		assert.deepEqual(touch.unindentChanges(state("        a\n  b\nc", 0, 12), 4), [{ from: 4, to: 8, insert: "" }, { from: 10, to: 12, insert: "" }]);
		// A tab is a step to the next stop.
		assert.deepEqual(touch.unindentChanges(state("\ta", 0), 4), [{ from: 0, to: 1, insert: "" }]);
		// A selection that ends at the start of a line leaves that line alone.
		assert.deepEqual(touch.unindentChanges(state("    a\n    b", 0, 6), 4), [{ from: 0, to: 4, insert: "" }]);
		assert.deepEqual(touch.unindentChanges(state("a", 0), 4), []);
	});
	it("the editor's room: the scrolling part's room less everything in it but the editor, whatever the editor's own height", () => {
		// Measured in a browser at a 420 px visible height (practice problem): room 236, content 273 with a 102.4 px editor.
		assert.equal(touch.editorRoom({ viewportRoom: 236, contentHeight: 273, editorHeight: 102.4 }), 65);
		// No feedback: the editor at that room gives the same answer.
		assert.equal(touch.editorRoom({ viewportRoom: 236, contentHeight: 273 - 102.4 + 65, editorHeight: 65 }), 65);
		// The question opened (120 px more) takes room from the editor; nothing left is 0, not negative.
		assert.equal(touch.editorRoom({ viewportRoom: 236, contentHeight: 393, editorHeight: 102.4 }), 0);
		// Rounded down, so the content never overflows by a fraction.
		assert.equal(touch.editorRoom({ viewportRoom: 300.9, contentHeight: 200, editorHeight: 100 }), 200);
	});
	it("rests at the end: when typing starts, when the room changes, when the question is shrunk; never under a finger", () => {
		assert.equal(touch.restsAtEnd(null, { room: 176, open: false }, false), true, "typing starts");
		assert.equal(touch.restsAtEnd({ room: 236, open: false }, { room: 176, open: false }, false), true, "the keyboard grew");
		assert.equal(touch.restsAtEnd({ room: 176, open: false }, { room: 176.5, open: false }, false), false, "the same room");
		assert.equal(touch.restsAtEnd({ room: 176, open: false }, { room: 176, open: true }, false), false, "the question opened: it is being read");
		assert.equal(touch.restsAtEnd({ room: 176, open: true }, { room: 176, open: false }, false), true, "the question shrunk again");
		assert.equal(touch.restsAtEnd(null, { room: 176, open: false }, true), false, "a finger is down");
		assert.equal(touch.endScrollTop(273, 176), 97);
		assert.equal(touch.endScrollTop(150, 176), 0);
	});
	it("only the dock's editable code box counts", async () => {
		await mount(<QuestionHarness draft={{ answer: { status: "empty" }, thinking: "", readingThinking: "" }} />);
		assert.ok(touch.dockCodeEditor(editor()));
		assert.equal(touch.dockCodeEditor(document.querySelector('[data-testid="thinking-field"] [role="textbox"]')), null);
		const outside = document.createElement("div"); outside.innerHTML = '<div class="lh-coding-question"><div class="cm-content" contenteditable="true"></div></div>';
		document.body.append(outside);
		assert.equal(touch.dockCodeEditor(outside.querySelector(".cm-content")), null, "an editor outside the dock");
		outside.remove();
	});
});

process.on("exit", () => { try { (deactivate as () => void)(); } catch {} });
