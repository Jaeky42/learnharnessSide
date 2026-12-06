"use client";

/**
 * CODING QUESTIONS ON A PHONE: TYPING CODE (fork; the owner's decisions 13
 * and 14 at the upstream 0.8.0 merge). Upstream's Coding questions plugin
 * mounts a CodeMirror editor in the dock (plugins/coding-questions/src/
 * editor.ts). While the cursor is in that editor on a touch phone:
 *
 *   - the editor gets the room (decision 14). The body carries
 *     data-lh-code-typing, which app/phone-coding-questions.css answers: the
 *     question's text (a teaching question's prompt, a practice problem's
 *     statement) shrinks to one line, marked here with data-lh-code-question;
 *     a tap on it shows it in full ("open"), another shrinks it again. "Your
 *     thinking", the practice thinking field and "Thinking while reading"
 *     are hidden, still mounted, so what was typed in them is kept and sent.
 *     The editor fills the room the dock has left, measured here (below), and
 *     Submit stays in view;
 *   - a slim row with two buttons sits at the bottom of the dock, just above
 *     the keyboard (decision 13): Indent and Unindent, the current line or
 *     selection, by the editor's own step (four spaces).
 *
 * THE EDITOR'S ROOM, MEASURED
 *   The dock's scrolling part ([data-dock-viewport]) gets its room from
 *   dock-height.ts (the lesson column less the stats row, the indent row
 *   and the gap under the top bar). While typing, everything in it that
 *   isn't the editor's scrolling part (the label, the one-line question, the
 *   editor's header, Submit's row, their spacing) is measured, never the
 *   editor itself, and the rest is the editor's: --lh-coding-editor-room on
 *   the body, which the stylesheet uses with a floor of three lines. It is
 *   measured again, at most once a frame, when the visible height, the dock
 *   or its room changes and when the question is opened or shrunk.
 *   When even the floor doesn't fit, the dock scrolls and is brought to rest
 *   at its end, the editor's last line just above Submit's row: when typing
 *   starts, when the room changes and when the question is shrunk again
 *   (not when it is opened: then the question is being read). Never while a
 *   finger is down; a touch ends the wait to rest (the learner scrolls).
 *
 * The row is inside the dock ([data-phone="dock"]), one of keep-keyboard.ts's
 * kept blocks, so a press on it (or on the one-line question) keeps the
 * keyboard up and the cursor and selection in the editor.
 *
 * HOW THE BUTTONS REACH THE EDITOR
 *   - Indent sends the editor a Tab keydown, the key a keyboard would send.
 *     The host's key path takes it (interaction-layers.tsx, plugin-question-
 *     keys.ts) and hands it to the plugin's own handleKeyDown, which runs
 *     CodeMirror's indentMore. Nothing else answers a Tab there.
 *   - Unindent: the plugin's editor has no Shift+Tab handling (the host lets
 *     Shift+Tab pass to the browser, and its Tab rule then stops it moving
 *     the focus: a computer's Shift+Tab does nothing in this editor). So the
 *     change is made through the editor's own view, found from its DOM, as
 *     CodeMirror's indentLess makes it: each line the selection touches loses
 *     one step of its leading indentation. The view's dispatch takes plain
 *     change objects, so this works with the plugin's own copy of CodeMirror.
 *
 * Installed once by phone-runtime.tsx; off the touch phone layout it marks
 * nothing and answers nothing. No file of the plugin is edited.
 */

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { IndentDecrease, IndentIncrease } from "lucide-react";
import { isTouchPhoneNow } from "@/components/phone/use-phone";

/** The plugin's editable code box (CodeMirror's content element). */
export const CODE_EDITOR = '.lh-coding-question .cm-content[contenteditable="true"]';
/** The lesson's bottom block, where the editor must be. */
export const CODE_DOCK = '[data-phone="dock"]';
/** On the body while the cursor is in the dock's code editor (touch phone). */
export const TYPING_ATTR = "data-lh-code-typing";
/** On the question's text while typing: "" one line, "open" in full. */
export const QUESTION_ATTR = "data-lh-code-question";
/** On the body while typing: the height the editor's scrolling part may take. */
export const ROOM_VAR = "--lh-coding-editor-room";
/** The dock's scrolling part (chat.tsx), whose room dock-height.ts sets. */
export const DOCK_VIEWPORT = "[data-dock-viewport]";
/** How long after a trigger the dock keeps being brought to its end while
 *  dock-height.ts catches up (it decides when the dock scrolls). */
export const REST_WINDOW_MS = 400;
/** The hidden labels of the two buttons (wording added while building). */
export const INDENT_LABEL = "Indent";
export const UNINDENT_LABEL = "Unindent";

interface Typing { content: HTMLElement; dock: HTMLElement }
let typing: Typing | null = null;
const listeners = new Set<() => void>();
function setTyping(next: Typing | null) {
	if (typing === next) return;
	typing = next;
	for (const listener of [...listeners]) listener();
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}
/** The editor being typed in, if any (for tests and the row). */
export function codeTyping(): Typing | null {
	return typing;
}

/** Is `el` the dock's editable code box? Pure rule, exported for tests. */
export function dockCodeEditor(el: Element | null): { content: HTMLElement; dock: HTMLElement } | null {
	if (!el || typeof el.matches !== "function" || !el.matches(CODE_EDITOR)) return null;
	const dock = el.closest<HTMLElement>(CODE_DOCK);
	return dock ? { content: el as HTMLElement, dock } : null;
}

/** The question's text for the editor in `content`: in upstream's question
 *  dock, what sits between its label and the editor's box (not a status
 *  line, not the hidden mount root); in the practice dock, the statement.
 *  Exported for the structure test. */
export function questionTextOf(content: Element): HTMLElement[] {
	const practice = content.closest('[data-testid="practice-dock"]');
	if (practice) {
		const statement = practice.querySelector<HTMLElement>("[data-dock-scroll-area] .lh-prose");
		return statement ? [statement] : [];
	}
	if (!content.closest('[data-testid="plugin-question-dock"]')) return [];
	// The frame (.lh-coding-question) sits in the mount's container, which
	// sits in the dock's editor box; that box's siblings are the label, the
	// presentation and the status lines.
	const box = content.closest(".lh-coding-question")?.parentElement?.parentElement;
	const area = box?.parentElement;
	if (!box || !area) return [];
	const out: HTMLElement[] = [];
	for (const child of [...area.children].slice(1)) {
		if (child === box) break;
		if (!(child instanceof HTMLElement) || child.hidden || child.matches('[role="status"]')) continue;
		out.push(child);
	}
	return out;
}

/* ── The editor's room ─────────────────────────────────────────────────── */

/** What one measure reads, in px. */
export interface RoomMeasure {
	/** The room of the dock's scrolling part (its max-height). */
	viewportRoom: number;
	/** The height of everything in it, the editor's scrolling part included. */
	contentHeight: number;
	/** The editor's scrolling part as it is now. */
	editorHeight: number;
}

/** The height the editor's scrolling part may take: the scrolling part's
 *  room less everything else in it. The editor's own height cancels out, so
 *  writing the result never changes the next measure. Pure, for tests. */
export function editorRoom(m: RoomMeasure): number {
	return Math.max(0, Math.floor(m.viewportRoom - (m.contentHeight - m.editorHeight)));
}

/** What a measure remembers to decide on bringing the dock to its end. */
export interface RestKey { room: number; open: boolean }

/** Is the dock brought to rest at its end after this measure? When typing
 *  starts (no earlier measure), when the room changes, and when the question
 *  is shrunk again; not when it is opened, and never under a finger. */
export function restsAtEnd(prev: RestKey | null, next: RestKey, fingerDown: boolean): boolean {
	if (fingerDown) return false;
	if (!prev) return true;
	if (Math.abs(prev.room - next.room) > 1) return true;
	return prev.open && !next.open;
}

/** The scroll position that rests the dock at its end. Pure, for tests. */
export function endScrollTop(scrollHeight: number, clientHeight: number): number {
	return Math.max(0, scrollHeight - clientHeight);
}

/* ── Unindent ─────────────────────────────────────────────────────────── */

/** The few parts of a CodeMirror view this uses (any copy of CodeMirror). */
export interface CodeView {
	state: {
		readOnly: boolean;
		tabSize: number;
		doc: { lineAt(pos: number): { from: number; number: number; text: string }; line(n: number): { from: number; number: number; text: string } };
		selection: { ranges: readonly { from: number; to: number; empty: boolean }[] };
	};
	dispatch(spec: { changes: { from: number; to: number; insert: string }[]; userEvent: string; scrollIntoView: boolean }): void;
}

/** The view behind a CodeMirror content element, found as CodeMirror's own
 *  EditorView.findFromDOM finds it (its tile in @codemirror/view 6.39 and
 *  later, its content view before). Null if neither is there. */
export function editorViewOf(content: Element): CodeView | null {
	const node = content as unknown as { cmTile?: { root?: { view?: unknown } }; cmView?: { rootView?: { view?: unknown } } };
	const view = (node.cmTile?.root?.view ?? node.cmView?.rootView?.view) as CodeView | undefined;
	return view && typeof view.dispatch === "function" && view.state ? view : null;
}

/** The column a run of leading whitespace reaches (tabs to the next stop). */
function columnOf(space: string, tabSize: number): number {
	let col = 0;
	for (const ch of space) col = ch === "\t" ? col + tabSize - (col % tabSize) : col + 1;
	return col;
}

/** The changes that take one step of indentation off every line the
 *  selection touches, as CodeMirror's indentLess does with a unit of
 *  `unit` spaces. Pure, exported for tests. */
export function unindentChanges(state: CodeView["state"], unit: number): { from: number; to: number; insert: string }[] {
	const seen = new Set<number>();
	const changes: { from: number; to: number; insert: string }[] = [];
	for (const range of state.selection.ranges) {
		const first = state.doc.lineAt(range.from).number;
		let last = state.doc.lineAt(range.to).number;
		// A selection that ends at the very start of a line leaves that line alone.
		if (!range.empty && last > first && state.doc.lineAt(range.to).from === range.to) last--;
		for (let n = first; n <= last; n++) {
			if (seen.has(n)) continue;
			seen.add(n);
			const line = state.doc.line(n);
			const space = /^[ \t]*/.exec(line.text)![0];
			if (!space) continue;
			const insert = " ".repeat(Math.max(0, columnOf(space, state.tabSize) - unit));
			let keep = 0;
			while (keep < space.length && keep < insert.length && space.charCodeAt(keep) === insert.charCodeAt(keep)) keep++;
			changes.push({ from: line.from + keep, to: line.from + space.length, insert: insert.slice(keep) });
		}
	}
	return changes;
}

/** Indent: a Tab keydown on the editor, through the host's key path. */
export function sendIndent(content: HTMLElement): void {
	const view = content.ownerDocument.defaultView as (Window & typeof globalThis) | null;
	const Key = view?.KeyboardEvent ?? KeyboardEvent;
	content.dispatchEvent(new Key("keydown", { key: "Tab", code: "Tab", bubbles: true, cancelable: true }));
}

/** Unindent: one step off each selected line, through the editor's own
 *  view. The step is the editor's tab size, which the plugin sets equal to
 *  its indent unit (four spaces; a test pins both). */
export function sendUnindent(content: HTMLElement): boolean {
	const view = editorViewOf(content);
	if (!view || view.state.readOnly) return false;
	const changes = unindentChanges(view.state, view.state.tabSize);
	if (changes.length) view.dispatch({ changes, userEvent: "delete.dedent", scrollIntoView: true });
	return true;
}

/* ── The typing state ─────────────────────────────────────────────────── */

const later = (doc: Document, run: () => void): (() => void) => {
	const win = doc.defaultView;
	if (win && typeof win.requestAnimationFrame === "function") {
		const id = win.requestAnimationFrame(run);
		return () => win.cancelAnimationFrame(id);
	}
	const id = setTimeout(run, 0);
	return () => clearTimeout(id);
};

export function installCodingQuestionsTouch(doc: Document = document): () => void {
	let marked: HTMLElement[] = [];
	let cancelEnd: (() => void) | null = null;
	let observer: MutationObserver | null = null;
	const win = doc.defaultView as (Window & typeof globalThis) | null;

	// The editor's room (see the file's comment).
	let fingers = 0;
	let lastKey: RestKey | null = null;
	let restUntil = 0;
	let cancelMeasure: (() => void) | null = null;
	let watching: { resize?: ResizeObserver; style?: MutationObserver; viewport?: HTMLElement } = {};
	const now = () => (win?.performance ?? performance).now();
	const measure = () => {
		cancelMeasure = null;
		if (!typing) return;
		const viewport = typing.dock.querySelector<HTMLElement>(DOCK_VIEWPORT);
		const scroller = typing.content.closest<HTMLElement>(".cm-scroller");
		if (!viewport || !scroller) return;
		const box = viewport.getBoundingClientRect();
		let bottom = box.top;
		for (const child of viewport.children) bottom = Math.max(bottom, child.getBoundingClientRect().bottom);
		const room = editorRoom({
			viewportRoom: Number.parseFloat(viewport.style.maxHeight) || viewport.clientHeight,
			contentHeight: bottom - box.top + viewport.scrollTop,
			editorHeight: scroller.getBoundingClientRect().height,
		});
		const value = `${room}px`;
		if (doc.body && doc.body.style.getPropertyValue(ROOM_VAR) !== value) doc.body.style.setProperty(ROOM_VAR, value);
		const key: RestKey = { room: Number.parseFloat(viewport.style.maxHeight) || 0, open: marked.some(el => el.getAttribute(QUESTION_ATTR) === "open") };
		if (restsAtEnd(lastKey, key, fingers > 0)) restUntil = now() + REST_WINDOW_MS;
		lastKey = key;
		if (fingers === 0 && now() < restUntil) {
			viewport.scrollTop = endScrollTop(viewport.scrollHeight, viewport.clientHeight);
			// dock-height.ts may make the dock scroll a frame later: look again.
			scheduleMeasure();
		}
	};
	const scheduleMeasure = () => {
		if (!cancelMeasure && typing) cancelMeasure = later(doc, measure);
	};
	const watch = (dock: HTMLElement) => {
		const viewport = dock.querySelector<HTMLElement>(DOCK_VIEWPORT) ?? undefined;
		if (watching.viewport === viewport && watching.resize) return;
		unwatch();
		watching.viewport = viewport;
		const RO = win?.ResizeObserver ?? (typeof ResizeObserver === "undefined" ? undefined : ResizeObserver);
		if (RO) {
			watching.resize = new RO(scheduleMeasure);
			watching.resize.observe(dock);
			if (viewport) {
				watching.resize.observe(viewport);
				for (const child of viewport.children) watching.resize.observe(child);
			}
		}
		// dock-height.ts writes the room on the viewport's style.
		const MO = win?.MutationObserver ?? (typeof MutationObserver === "undefined" ? undefined : MutationObserver);
		if (MO && viewport) {
			watching.style = new MO(scheduleMeasure);
			watching.style.observe(viewport, { attributes: true, attributeFilter: ["style"] });
		}
		win?.visualViewport?.addEventListener("resize", scheduleMeasure);
		win?.addEventListener("resize", scheduleMeasure);
	};
	const unwatch = () => {
		watching.resize?.disconnect();
		watching.style?.disconnect();
		if (watching.resize || watching.style) {
			win?.visualViewport?.removeEventListener("resize", scheduleMeasure);
			win?.removeEventListener("resize", scheduleMeasure);
		}
		watching = {};
	};

	const unmark = () => {
		for (const el of marked) el.removeAttribute(QUESTION_ATTR);
		marked = [];
	};
	const end = () => {
		cancelEnd?.();
		cancelEnd = null;
		observer?.disconnect();
		observer = null;
		cancelMeasure?.();
		cancelMeasure = null;
		unwatch();
		lastKey = null;
		restUntil = 0;
		unmark();
		doc.body?.removeAttribute(TYPING_ATTR);
		doc.body?.style.removeProperty(ROOM_VAR);
		setTyping(null);
	};
	const start = (found: Typing) => {
		cancelEnd?.();
		cancelEnd = null;
		if (typing?.content !== found.content) {
			unmark();
			marked = questionTextOf(found.content);
			for (const el of marked) el.setAttribute(QUESTION_ATTR, "");
			lastKey = null;
		}
		doc.body?.setAttribute(TYPING_ATTR, "");
		setTyping(found);
		watch(found.dock);
		scheduleMeasure();
		// WebKit sends no blur for a focused box that leaves the page
		// (Submit replaces the dock's content): watch for the editor going.
		if (!observer) {
			const View = doc.defaultView as (Window & typeof globalThis) | null;
			const MO = View?.MutationObserver ?? (typeof MutationObserver === "undefined" ? undefined : MutationObserver);
			if (MO && doc.body) {
				observer = new MO(() => { if (typing && !typing.content.isConnected) end(); });
				observer.observe(doc.body, { childList: true, subtree: true });
			}
		}
	};

	const onFocusIn = (e: FocusEvent) => {
		if (!isTouchPhoneNow()) return;
		// Anywhere else, the focusout below ends the typing state.
		const found = dockCodeEditor(e.target as Element | null);
		if (found) start(found);
	};
	const onFocusOut = (e: FocusEvent) => {
		if (!typing || e.target !== typing.content) return;
		// Leave the layout as it is for the rest of this tap (its click must
		// land where the finger is), as phone-viewport.tsx does: one frame.
		cancelEnd?.();
		cancelEnd = later(doc, () => {
			cancelEnd = null;
			if (typing && doc.activeElement !== typing.content) end();
		});
	};
	const onClick = (e: MouseEvent) => {
		if (!typing) return;
		const target = e.target as Element | null;
		const question = target?.closest?.(`[${QUESTION_ATTR}]`) as HTMLElement | null;
		if (!question || !marked.includes(question)) return;
		const open = question.getAttribute(QUESTION_ATTR) === "open";
		// In full, a link or a button in the text acts; a tap elsewhere shrinks it.
		if (open && target!.closest("a, button")) return;
		if (!open) e.preventDefault();
		question.setAttribute(QUESTION_ATTR, open ? "" : "open");
		scheduleMeasure();
	};
	const onTouch = (e: TouchEvent) => {
		fingers = e.touches?.length ?? 0;
		// The learner's own touch: no more bringing the dock to its end.
		if (e.type === "touchstart") restUntil = 0;
	};

	doc.addEventListener("focusin", onFocusIn, true);
	doc.addEventListener("focusout", onFocusOut, true);
	doc.addEventListener("click", onClick, true);
	for (const type of ["touchstart", "touchend", "touchcancel"] as const) doc.addEventListener(type, onTouch, { capture: true, passive: true });
	return () => {
		doc.removeEventListener("focusin", onFocusIn, true);
		doc.removeEventListener("focusout", onFocusOut, true);
		doc.removeEventListener("click", onClick, true);
		for (const type of ["touchstart", "touchend", "touchcancel"] as const) doc.removeEventListener(type, onTouch, { capture: true });
		end();
	};
}

/** The indent row, at the bottom of the dock while the cursor is in its code
 *  editor. Mounted once by phone-runtime.tsx; renders nothing otherwise. */
export function CodingIndentRow() {
	const current = useSyncExternalStore(subscribe, codeTyping, () => null);
	if (!current) return null;
	const button = "pointer-events-auto flex size-10 items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
	return createPortal(
		<div data-phone="code-indent" className="pointer-events-auto flex items-center gap-1">
			<button type="button" aria-label={INDENT_LABEL} className={button} onClick={() => { if (codeTyping()) sendIndent(codeTyping()!.content); }}>
				<IndentIncrease className="size-4" aria-hidden="true" />
			</button>
			<button type="button" aria-label={UNINDENT_LABEL} className={button} onClick={() => { if (codeTyping()) sendUnindent(codeTyping()!.content); }}>
				<IndentDecrease className="size-4" aria-hidden="true" />
			</button>
		</div>,
		current.dock,
	);
}
