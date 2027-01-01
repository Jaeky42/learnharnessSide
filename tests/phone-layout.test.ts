/**
 * PHONE LAYOUT PINS (cloud sync Phase 3): the desktop can never get phone
 * styling, and the small rules the phone layout runs on.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { isPhoneViewport, PHONE_MAX_WIDTH, PHONE_QUERY } from "../components/phone/use-phone.ts";
import { enterSendsRule } from "../components/phone/enter-key.ts";
import { BUBBLE_SIZE, dockAnchor } from "../components/phone/use-dock-anchor.ts";
import { edgeScrollStep, HOLD_SLOP, stillHolding } from "../components/phone/long-press.ts";

const root = path.resolve(import.meta.dirname, "..");
/** A stylesheet without its comments. */
const readCss = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = readCss("app/phone.css");
/** The fork's phone-only stylesheets: phone.css, and one per phone-ready
 *  plugin (docs/fork/plans/phone-plugins-plan.md), which may have no rules yet. */
const PHONE_STYLESHEETS = ["app/phone.css", "app/phone-flashcards.css", "app/phone-rich-code-blocks.css", "app/phone-coding-questions.css"];

/** Top-level blocks of a stylesheet: { prelude, body }. */
function blocks(src: string): { prelude: string; body: string }[] {
	const out: { prelude: string; body: string }[] = [];
	let depth = 0;
	let preludeStart = 0;
	let bodyStart = 0;
	for (let i = 0; i < src.length; i++) {
		const c = src[i];
		if (c === "{") {
			if (depth === 0) bodyStart = i + 1;
			depth++;
		} else if (c === "}") {
			depth--;
			if (depth === 0) {
				out.push({ prelude: src.slice(preludeStart, bodyStart - 1).trim(), body: src.slice(bodyStart, i) });
				preludeStart = i + 1;
			}
		}
	}
	assert.equal(depth, 0, "the stylesheet has unbalanced braces");
	assert.equal(src.slice(preludeStart).trim(), "", "the stylesheet has a rule outside every block");
	return out;
}

/** Split a selector list on its top-level commas only. */
function selectors(list: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let from = 0;
	for (let i = 0; i < list.length; i++) {
		const c = list[i];
		if (c === "(" || c === "[") depth++;
		else if (c === ")" || c === "]") depth--;
		else if (c === "," && depth === 0) {
			out.push(list.slice(from, i).trim());
			from = i + 1;
		}
	}
	out.push(list.slice(from).trim());
	return out;
}

for (const file of PHONE_STYLESHEETS) describe(`${file} can't reach the desktop`, () => {
	const top = blocks(readCss(file));

	if (file === "app/phone.css") it("has rules", () => assert.ok(top.length > 0));

	it("puts every block inside the phone media query", () => {
		for (const b of top) assert.match(b.prelude, /^@media \(max-width: 639\.98px\)/, `outside the phone query: ${b.prelude}`);
	});

	it("matches the JS phone rule", () => {
		assert.equal(PHONE_QUERY, "(max-width: 639.98px)");
		assert.equal(PHONE_MAX_WIDTH, 640);
	});

	it("scopes every selector under html:not(.lh-electron), so the desktop app never matches", () => {
		let checked = 0;
		for (const media of top) {
			for (const rule of blocks(media.body)) {
				if (rule.prelude.startsWith("@keyframes")) continue;
				for (const selector of selectors(rule.prelude)) {
						assert.match(selector, /^html:not\(\.lh-electron\)( |$)/, `unscoped selector: ${selector}`);
					checked++;
				}
			}
		}
		if (file === "app/phone.css") assert.ok(checked > 10);
	});

	it("is loaded by the root layout", () => {
		assert.ok(readFileSync(path.join(root, "app/layout.tsx"), "utf8").includes(`import "./${path.basename(file)}";`));
	});
});

describe("phone rules", () => {
	it("the phone layout is a browser below 640 px, never the desktop app", () => {
		assert.equal(isPhoneViewport(390, false), true);
		assert.equal(isPhoneViewport(639, false), true);
		assert.equal(isPhoneViewport(640, false), false);
		assert.equal(isPhoneViewport(1280, false), false);
		// A zoomed-in desktop window can be narrower than 640 CSS px.
		assert.equal(isPhoneViewport(512, true), false);
	});

	it("Enter: the desktop sends, a touch phone makes a new line, ⌘/Ctrl+Enter always sends", () => {
		const k = (o: Partial<{ key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }>) => ({ key: "Enter", shiftKey: false, metaKey: false, ctrlKey: false, ...o });
		assert.equal(enterSendsRule(k({}), false), true);
		assert.equal(enterSendsRule(k({ shiftKey: true }), false), false);
		assert.equal(enterSendsRule(k({ ctrlKey: true }), false), true);
		assert.equal(enterSendsRule(k({}), true), false);
		assert.equal(enterSendsRule(k({ shiftKey: true }), true), false);
		assert.equal(enterSendsRule(k({ metaKey: true }), true), true);
		assert.equal(enterSendsRule(k({ key: "a" }), false), false);
	});

	it("the tutor bubble sits above the dock, or under the top bar when a question leaves no room", () => {
		assert.deepEqual(dockAnchor(560), { place: "above-dock", top: 560 - 12 - BUBBLE_SIZE });
		// The bubble's top must clear the 60px bar plus a 12px gap.
		assert.deepEqual(dockAnchor(60 + 12 + BUBBLE_SIZE + 12), { place: "above-dock", top: 72 });
		assert.deepEqual(dockAnchor(60 + 12 + BUBBLE_SIZE + 11), { place: "top" });
		assert.deepEqual(dockAnchor(null), { place: "top" });
	});

	it("the bubble clears the phone's real top bar, which is taller in the home-screen app (owner's iPhone)", async () => {
		const { topBarEnd, TOP_BAR } = await import("../components/phone/use-dock-anchor.ts");
		// The home-screen app: the bar ends at 148 (60 + the 62-point clock strip + 26 for iOS's blur).
		assert.equal(topBarEnd(true, 148), 148);
		// An opened question that reaches the bar (the dock's top at 180): with 60 assumed the
		// bubble sat at 116, on the bar's buttons; measured, it takes its place under the bar.
		assert.deepEqual(dockAnchor(180), { place: "above-dock", top: 116 });
		assert.deepEqual(dockAnchor(180, topBarEnd(true, 148)), { place: "top" });
		assert.deepEqual(dockAnchor(744, topBarEnd(true, 148)), { place: "above-dock", top: 744 - 12 - BUBBLE_SIZE }, "a folded question: above the dock as before");
		assert.deepEqual(dockAnchor(148 + 12 + BUBBLE_SIZE + 12, 148), { place: "above-dock", top: 160 });
		// A Safari tab's bar is the 60 px it was assumed to be; off the phone layout nothing is measured.
		assert.equal(topBarEnd(true, 60), TOP_BAR);
		assert.equal(topBarEnd(false, 148), TOP_BAR, "a computer keeps the 60 px");
		assert.equal(topBarEnd(true, null), TOP_BAR, "no top bar found");
	});

	it("the tutor sheet leaves its middle see-through, and sizes its typing row from the phone's 16px text", () => {
		const sheet = /\[data-phone="tutor-sheet"\] \{([^}]*)\}/.exec(css)?.[1] ?? "";
		// The window's parts paint themselves (the middle is darker and
		// see-through); a solid sheet behind them would close the middle up.
		// The sheet fills only the strip around its handle and the home-bar strip.
		const background = /(?:^|;)\s*background:([^;]*);/.exec(sheet)?.[1] ?? "";
		assert.match(background, /top \/ 100% 0\.75rem no-repeat/);
		assert.match(background, /bottom \/ 100% env\(safe-area-inset-bottom, 0px\) no-repeat/);
		assert.equal((background.match(/linear-gradient/g) ?? []).length, 2, "nothing else is painted");
		// Text boxes are 16px on a phone whatever the reading size, so the
		// Dictate and Send buttons take their height from that.
		assert.match(sheet, /--lh-tutor-text: 16px;/);
		assert.match(css, /:is\(textarea,[^{]*\{\s*font-size: 16px;/);
	});

	it("the dim behind the tutor sheet covers only the lesson above it, so the sheet's middle shows the lesson", () => {
		const sheet = /\[data-phone="tutor-sheet"\] \{([^}]*)\}/.exec(css)?.[1] ?? "";
		const dim = /\[data-phone="backdrop"\]\[data-phone-layer="sheet"\] \{([^}]*)\}/.exec(css)?.[1] ?? "";
		// The sheet starts 26% down and has rounded top corners; the dim ends
		// one corner radius below that, behind the sheet's solid top.
		assert.match(sheet, /top: calc\(var\(--lh-vvh, 100dvh\) \* 0\.26\);/);
		assert.match(sheet, /border-radius: 1\.125rem 1\.125rem 0 0;/);
		assert.match(dim, /height: calc\(var\(--lh-vvh, 100dvh\) \* 0\.26 \+ 1\.125rem\);/);
	});

	it("a hold survives a small drift but not a scroll", () => {
		assert.equal(stillHolding({ x: 100, y: 100 }, { x: 104, y: 106 }), true);
		assert.equal(stillHolding({ x: 100, y: 100 }, { x: 100, y: 100 + HOLD_SLOP + 1 }), false);
	});
});

describe("a dragged note scrolls the list near its edges", () => {
	// A list from y = 100 to y = 500; the scroll zones are the top and bottom 56 px.
	it("doesn't scroll while the finger is in the middle", () => {
		assert.equal(edgeScrollStep(300, 100, 500), 0);
		assert.equal(edgeScrollStep(156, 100, 500), 0);
		assert.equal(edgeScrollStep(444, 100, 500), 0);
	});
	it("scrolls up near the top and down near the bottom, faster towards the edge", () => {
		assert.equal(edgeScrollStep(128, 100, 500), -7);
		assert.equal(edgeScrollStep(100, 100, 500), -14);
		assert.equal(edgeScrollStep(472, 100, 500), 7);
		assert.equal(edgeScrollStep(500, 100, 500), 14);
	});
	it("never goes faster than its top speed, even with the finger past the list", () => {
		assert.equal(edgeScrollStep(20, 100, 500), -14);
		assert.equal(edgeScrollStep(700, 100, 500), 14);
	});
	it("leaves a list too short for two scroll zones alone", () => {
		assert.equal(edgeScrollStep(105, 100, 200), 0);
		assert.equal(edgeScrollStep(195, 100, 200), 0);
	});
});

describe("menus stay on a phone screen", async () => {
	const { clampMenuToScreen } = await import("../components/menu-shell.tsx");
	it("slides a menu that would open off the left edge back inside the margin", () => {
		const p = clampMenuToScreen({ side: "down", style: { right: 390 - 167, top: 100 }, maxHeight: 300 }, 208, 390);
		assert.deepEqual(p.style, { top: 100, left: 8, maxWidth: 374 });
	});
	it("leaves a menu that already fits where it was", () => {
		const p = clampMenuToScreen({ side: "up", style: { left: 40, bottom: 80 }, maxHeight: 300 }, 208, 390);
		assert.equal(p.style.left, 40);
	});
	it("keeps a menu wider than the screen inside both margins", () => {
		const p = clampMenuToScreen({ side: "up", style: { left: 0, bottom: 80 }, maxHeight: 300 }, 352, 360);
		assert.equal(p.style.left, 8);
		assert.equal(p.style.maxWidth, 344);
	});
});

describe("the app follows the visible area when the iPhone keyboard is up", async () => {
	const { viewportFit } = await import("../components/phone/phone-viewport.tsx");
	it("uses the visible height and Safari's pan", () => {
		assert.deepEqual(viewportFit({ height: 565.4, offsetTop: 320.2, scale: 1 }), { height: 565, top: 320 });
		assert.deepEqual(viewportFit({ height: 932, offsetTop: 0, scale: 1 }), { height: 932, top: 0 });
	});
	it("leaves the layout alone while the page is pinch-zoomed", () => {
		assert.equal(viewportFit({ height: 300, offsetTop: 120, scale: 2 }), null);
	});
});

describe("the bottom block with the keyboard up (owner's iPhone)", async () => {
	const { keyboardMarker, keyboardUp } = await import("../components/phone/phone-viewport.tsx");
	const css = readCss("app/phone.css");
	const rule = (selector: string) => {
		const at = css.indexOf(`${selector} {`);
		assert.notEqual(at, -1, `no rule for ${selector}`);
		return css.slice(at, css.indexOf("}", at));
	};
	it("marks the body while the keyboard is up by its size, not by focus alone, and not while it closes", () => {
		const iphone = 894;
		assert.equal(keyboardMarker(keyboardUp({ height: 517, top: 0 }, iphone), false), true, "keyboard up");
		assert.equal(keyboardMarker(keyboardUp({ height: iphone, top: 0 }, iphone), false), false, "keyboard down, or a box focused before the keyboard arrives");
		assert.equal(keyboardMarker(keyboardUp({ height: 517, top: 0 }, iphone), true), false, "closing: the app already has its full height");
		const src = readFileSync(path.join(root, "components/phone/phone-viewport.tsx"), "utf8");
		assert.match(src, /if \(keyboardMarker\(keyboardShown, closing\)\) body\.dataset\.lhKeyboardUp = "";\s+else delete body\.dataset\.lhKeyboardUp;/);
	});
	it("is told the keyboard without innerHeight: a focused box and a visible area much shorter than its tallest (owner's iPhone)", async () => {
		const { keyboardByDrop, fullVisible, KEYBOARD_MIN_DROP } = await import("../components/phone/phone-viewport.tsx");
		// The owner's iPhone, home-screen app: 894 visible with the keyboard down, about 566 with it up,
		// while innerHeight stays within keyboardUp's 120 px of the visible height.
		assert.equal(keyboardUp({ height: 566, top: 0 }, 628), false, "the comparison with innerHeight misses it");
		let full = fullVisible(null, 440, 894);
		full = fullVisible(full, 440, 566);
		assert.deepEqual(full, { width: 440, height: 894 }, "the tallest seen is kept");
		assert.equal(keyboardByDrop(true, full.height, 566), true);
		assert.equal(keyboardByDrop(false, full.height, 566), false, "no text box has the focus: a window made shorter isn't a keyboard");
		assert.equal(keyboardByDrop(true, full.height, 894 - KEYBOARD_MIN_DROP), false, "Safari's toolbar growing isn't one either");
		assert.deepEqual(fullVisible(full, 956, 440), { width: 956, height: 440 }, "a new width starts again");
		const src = readFileSync(path.join(root, "components/phone/phone-viewport.tsx"), "utf8");
		assert.match(src, /const keyboardShown = keyboardBySize \|\| keyboardByDrop\(typing, full\.height, fit\.height\);\s+if \(keyboardMarker\(keyboardShown, closing\)\)/);
	});
	it("has a readout for the owner's iPhone, off until the word is typed (temporary)", async () => {
		const { keyboardDebugWord } = await import("../components/phone/keyboard-debug.ts");
		assert.equal(keyboardDebugWord(" kbdebug "), true);
		assert.equal(keyboardDebugWord("Kbdebug off"), false);
		assert.equal(keyboardDebugWord("kbdebug please"), null);
		assert.equal(keyboardDebugWord("because the debt is deferred"), null);
	});
	it("drops the home bar's room under the lesson's bottom block and the Tutor's sheet", () => {
		assert.match(rule(`html:not(.lh-electron) [data-phone="dock"]`), /padding-bottom: calc\(0\.75rem \+ env\(safe-area-inset-bottom, 0px\)\)/, "keyboard down: as it was");
		assert.match(rule(`html:not(.lh-electron) body[data-lh-keyboard-up] [data-phone="dock"]`), /padding-bottom: 0\.75rem;/, "a browser tab keeps its spacing");
		assert.match(rule(`html:not(.lh-electron) body[data-lh-standalone][data-lh-keyboard-up] [data-phone="dock"]`), /padding-bottom: 0;/, "the home-screen app: down to where the iPhone ends the visible area");
		const sheet = rule(`html:not(.lh-electron) body[data-lh-keyboard-up] [data-phone="tutor-sheet"]`);
		assert.match(sheet, /padding-bottom: 0;/);
		assert.doesNotMatch(sheet, /safe-area-inset-bottom/, "no home-bar strip painted under the typing row");
	});
	it("hides Thinking while reading only while the cursor is in the question's own box", () => {
		const selector = `html:not(.lh-electron) [data-phone="dock"] [data-testid="reading-thinking-field"]:has(~ [data-attachment-composer] :is([data-testid="thinking-field"], [data-testid="answer-field"]) :focus)`;
		assert.match(rule(selector), /display: none;/);
		// The names that rule hangs on, in upstream's files.
		assert.match(readFileSync(path.join(root, "components/reading-thinking.tsx"), "utf8"), /data-testid="reading-thinking-field"/);
		assert.match(readFileSync(path.join(root, "components/chat.tsx"), "utf8"), /data-attachment-composer=""/);
		assert.match(readFileSync(path.join(root, "components/question-dock.tsx"), "utf8"), /data-testid=\{qd\.mode === "text" \? "answer-field" : "thinking-field"\}/);
	});
	it("hides the Tutor's bubble while the keyboard is up", () => {
		assert.match(rule(`html:not(.lh-electron) body[data-lh-keyboard-up] [data-phone="tutor-bubble"]`), /display: none;/);
	});
	it("leaves the session-list button out of the chains view (owner's ask)", () => {
		assert.match(rule(`html:not(.lh-electron) [data-testid="chain-table"] > [data-phone="topbar"] > .sidebar-motion`), /display: none;/);
		// The names that rule hangs on, in upstream's files.
		const table = readFileSync(path.join(root, "components/chain-table.tsx"), "utf8");
		assert.match(table, /data-testid="chain-table"/);
		assert.match(table, /<TopBar sidebarToggle=\{!pickerChrome\}>/);
		const bar = readFileSync(path.join(root, "components/top-bar.tsx"), "utf8");
		assert.match(bar, /data-phone="topbar"/);
		assert.match(bar, /\{sidebarToggle && <SidebarToggle \/>\}\s*\{children\}/, "the button is the top bar's own first child");
		const sidebar = readFileSync(path.join(root, "components/sidebar.tsx"), "utf8");
		assert.match(sidebar, /export function SidebarToggle\(\) \{[\s\S]*?<span\s+className=\{cn\(sidebarToggleFootprint\(open\)/);
		assert.match(sidebar, /const sidebarToggleFootprint = .*?cn\("sidebar-motion /);
	});
});

describe("the keyboard's closing step waits a frame, and a removed box counts as a lost focus", async () => {
	const { boxGone } = await import("../components/phone/phone-viewport.tsx");
	const src = readFileSync(path.join(root, "components/phone/phone-viewport.tsx"), "utf8");
	// The effect's body, from its state to its clean-up.
	const body = src.slice(src.indexOf("let typing = typingTarget"));
	it("knows a box that left the page", () => {
		assert.equal(boxGone({ isConnected: false }), true);
		assert.equal(boxGone({ isConnected: true }), false);
		assert.equal(boxGone(null), false);
	});
	it("takes the full height inside a requestAnimationFrame, not in the focus handler", () => {
		const frame = body.slice(body.indexOf("requestAnimationFrame(() =>"));
		assert.match(frame, /^requestAnimationFrame\(\(\) => \{\s+closingFrame = 0;\s+closing = true;/);
		// closing is set to true in that one place only.
		assert.equal(body.match(/closing = true;/g)?.length, 1);
		const onFocus = body.slice(body.indexOf("const onFocus"), body.indexOf("\t\tsync();\n\t\tvv.addEventListener"));
		assert.doesNotMatch(onFocus, /closing = true/);
	});
	it("cancels the pending frame when closing ends, and when the effect is cleaned up", () => {
		const end = body.slice(body.indexOf("const endClosing"), body.indexOf("};", body.indexOf("const endClosing")));
		assert.match(end, /window\.cancelAnimationFrame\(closingFrame\)/);
		const cleanup = body.slice(body.indexOf("return () => {\n\t\t\tvv.removeEventListener"));
		assert.match(cleanup, /endClosing\(\);/);
		assert.match(cleanup, /observer\?\.disconnect\(\)/);
	});
	it("watches the focused box with a MutationObserver only while a box has focus", () => {
		assert.match(body, /observer\?\.observe\(document\.body, \{ childList: true, subtree: true \}\)/);
		assert.match(body, /if \(typing\) observer/);
	});
});

describe("Safari tab bleed", async () => {
	const { bleedFor, keyboardUp, BLEED_PX } = await import("../components/phone/phone-viewport.tsx");
	const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
	it("runs the page under the bars only in an iPhone Safari tab with the keyboard down", () => {
		assert.equal(bleedFor({ userAgent: safari, standalone: false, keyboard: false }), BLEED_PX);
		assert.equal(bleedFor({ userAgent: safari, standalone: true, keyboard: false }), 0, "the home-screen app already draws edge to edge");
		assert.equal(bleedFor({ userAgent: safari, standalone: false, keyboard: true }), 0, "keyboard handling stays as it was");
		assert.equal(bleedFor({ userAgent: safari.replace("Version/18.0", "CriOS/130.0"), standalone: false, keyboard: false }), 0);
		assert.equal(bleedFor({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36", standalone: false, keyboard: false }), 0);
	});
	it("takes the full height as soon as the keyboard starts closing", async () => {
		const { layoutHeight } = await import("../components/phone/phone-viewport.tsx");
		assert.equal(layoutHeight(470, 796, false), 470, "keyboard up: the visible part");
		assert.equal(layoutHeight(470, 796, true), 796, "closing: full height before Safari reports it");
		assert.equal(layoutHeight(796, 796, true), 796);
	});
	it("adds the clock strip back in the home-screen app, only when it is what's missing", async () => {
		const { standaloneGap } = await import("../components/phone/phone-viewport.tsx");
		const iphone = { innerWidth: 440, screenWidth: 440, screenHeight: 956, safeTop: 62 };
		assert.equal(standaloneGap({ ...iphone, standalone: true, innerHeight: 894 }), 62, "the owner's iPhone");
		assert.equal(standaloneGap({ ...iphone, standalone: true, innerHeight: 956 }), 0, "no quirk: nothing added");
		assert.equal(standaloneGap({ ...iphone, standalone: false, innerHeight: 796 }), 0, "a Safari tab");
		assert.equal(standaloneGap({ ...iphone, standalone: true, innerHeight: 894, safeTop: 0 }), 0);
	});
	it("treats a focused text box as the keyboard, before its size arrives", async () => {
		const { typingTarget } = await import("../components/phone/phone-viewport.tsx");
		assert.equal(keyboardUp({ height: 796, top: 0 }, 796, true), true);
		assert.equal(typingTarget({ tagName: "TEXTAREA" }), true);
		assert.equal(typingTarget({ tagName: "INPUT", type: "text" }), true);
		assert.equal(typingTarget({ tagName: "INPUT", type: "search" }), true);
		assert.equal(typingTarget({ tagName: "INPUT", type: "range" }), false, "the confidence slider");
		assert.equal(typingTarget({ tagName: "INPUT", type: "checkbox" }), false);
		assert.equal(typingTarget({ tagName: "DIV", isContentEditable: true }), true, "the notes editor");
		assert.equal(typingTarget({ tagName: "BUTTON" }), false);
		assert.equal(typingTarget(null), false);
	});
	it("treats a pan or a much shorter visible area as the keyboard", () => {
		assert.equal(keyboardUp({ height: 796, top: 0 }, 796), false);
		assert.equal(keyboardUp({ height: 796, top: 12 }, 796), true);
		assert.equal(keyboardUp({ height: 470, top: 0 }, 796), true);
		assert.equal(keyboardUp({ height: 700, top: 0 }, 796), false);
	});
});

describe("drag on the dock scrolls the lesson", async () => {
	const { innerCanTake, flingStep } = await import("../components/phone/use-dock-touch-scroll.ts");
	const box = (scrollTop: number, scrollHeight = 600, clientHeight = 300) => ({ scrollTop, scrollHeight, clientHeight });
	it("keeps a drag in a panel that can still move that way", () => {
		assert.equal(innerCanTake([box(100)], 20), true, "finger down, panel not at its top");
		assert.equal(innerCanTake([box(0)], 20), false, "finger down, panel at its top: the lesson takes it");
		assert.equal(innerCanTake([box(300)], -20), false, "finger up, panel at its bottom");
		assert.equal(innerCanTake([box(0, 300, 300)], 20), false, "a box with nothing to scroll");
		assert.equal(innerCanTake([box(0), box(50)], 20), true, "an outer panel can still move");
	});
	it("decides on the drag's first movement, before Safari starts its own scrolling", async () => {
		const { dragDecision } = await import("../components/phone/use-dock-touch-scroll.ts");
		const none = () => false;
		assert.equal(dragDecision(0, 0, true, none), "wait");
		assert.equal(dragDecision(0, 1, true, none), "take", "one pixel down is enough");
		assert.equal(dragDecision(3, 1, true, none), "native", "sideways");
		assert.equal(dragDecision(0, 2, true, () => true), "native", "a panel under the finger can scroll");
		assert.equal(dragDecision(0, 2, false, none), "native", "Safari already scrolling: leave it");
	});
	it("an Apple Pencil first moves 12 px, so its taps' wobble doesn't cancel the click (owner's iPad)", async () => {
		const { dragDecision, PENCIL_SLOP, isPencilTouch } = await import("../components/phone/use-dock-touch-scroll.ts");
		const none = () => false;
		assert.equal(PENCIL_SLOP, 12);
		assert.equal(dragDecision(0, 4, true, none, true), "wait", "a Pencil tap's wobble");
		assert.equal(dragDecision(6, 9, true, none, true), "wait", "under 12 px in any direction");
		assert.equal(dragDecision(0, 12, true, none, true), "take", "from 12 px it is a drag, decided as before");
		assert.equal(dragDecision(20, 5, true, none, true), "native", "a sideways Pencil drag");
		assert.equal(dragDecision(0, 4, false, none, true), "native", "Safari already scrolling");
		assert.equal(dragDecision(0, 1, true, none), "take", "a finger: unchanged");
		assert.equal(isPencilTouch({ touchType: "stylus" } as unknown as Touch), true);
		assert.equal(isPencilTouch({ touchType: "direct" } as unknown as Touch), false);
		assert.equal(isPencilTouch({} as Touch), false, "a browser that doesn't label touches: a finger");
	});
	it("replays a short tap that Safari swallowed because the lesson was moving", async () => {
		const { replayTap, TAP_MS } = await import("../components/phone/use-dock-touch-scroll.ts");
		assert.equal(replayTap(true, 120), true);
		assert.equal(replayTap(false, 120), false, "a still lesson: Safari's own click lands");
		assert.equal(replayTap(true, TAP_MS + 1), false, "a long press is not a tap");
	});
	it("slows a fling and stops it, by time rather than by frame", () => {
		assert.equal(flingStep(10), 9.5);
		assert.equal(flingStep(0.5), 0);
		assert.ok(Math.abs(flingStep(flingStep(10, 0.5), 0.5) - 9.5) < 1e-9, "two 120 fps frames = one 60 fps frame");
	});
	it("a glide to the bottom: arrived within the fold machine's reach, ended by a scroll back up, once more when it ends short, then gives up (owner's choice)", async () => {
		const { glideStep, GLIDE_ARRIVED_PX, GLIDE_QUIET_MS, GLIDE_RETRIES, GLIDE_PULLED_BACK_PX } = await import("../components/phone/use-dock-touch-scroll.ts");
		assert.equal(GLIDE_ARRIVED_PX, 16, "chat.tsx's EXPAND_DIST: where the question opens");
		assert.equal(GLIDE_RETRIES, 2);
		const g = (distance: number, quietMs: number, retries = 0, pulledBack = 0) => glideStep({ distance, quietMs, retries, pulledBack });
		assert.equal(g(10, 0), "arrived");
		assert.equal(g(GLIDE_ARRIVED_PX + 1, GLIDE_QUIET_MS - 1), "wait", "still moving");
		assert.equal(g(4000, GLIDE_QUIET_MS), "again", "ended short with nobody touching");
		assert.equal(g(4000, GLIDE_QUIET_MS, GLIDE_RETRIES - 1), "again");
		assert.equal(g(4000, GLIDE_QUIET_MS, GLIDE_RETRIES), "give-up");
		assert.equal(g(4000, 0, 0, GLIDE_PULLED_BACK_PX + 1), "interrupted", "something moved it back up: not a reason to glide again");
		assert.equal(g(4000, GLIDE_QUIET_MS, 0, GLIDE_PULLED_BACK_PX + 1), "interrupted");
		assert.equal(g(4000, GLIDE_QUIET_MS, 0, GLIDE_PULLED_BACK_PX), "again", "a rounding wobble isn't a scroll back up");
		assert.equal(g(10, 0, 0, 500), "arrived", "arrived wins");
	});
	it("a glide tells the browser's own shifts (scroll anchoring) from a scroll back up", async () => {
		const { anchoringShift, glideReach, glideStep, GLIDE_PULLED_BACK_PX, GLIDE_SHIFT_MS } = await import("../components/phone/use-dock-touch-scroll.ts");
		const f = (top: number, height: number) => ({ top, height });
		// The rule for one frame.
		assert.equal(anchoringShift(f(1000, 9000), f(700, 8700)), -300, "a fall with the height: the browser's");
		assert.equal(anchoringShift(f(1000, 9000), f(900, 8700)), -100, "the glide's own 200 px down in the same frame stays a move down");
		assert.equal(anchoringShift(f(1000, 9000), f(400, 8700)), -300, "a scroll up larger than the height's fall: the rest is a scroll");
		assert.equal(anchoringShift(f(1000, 9000), f(700, 9000)), 0, "a fall with the height unchanged: a real scroll up");
		assert.equal(anchoringShift(f(1000, 9000), f(700, 9500)), 0, "a fall while the lesson grows: a scroll");
		assert.equal(anchoringShift(f(1000, 9000), f(1000, 8000)), 0, "the height falling alone (messages ahead): nothing");
		assert.equal(anchoringShift(f(1000, 9000), f(2188, 10114)), 1114, "a rise with the height: that much is the browser's");
		assert.equal(anchoringShift(f(1000, 9000), f(1500, 10114)), 500, "never more than the rise");
		assert.equal(anchoringShift(f(1000, 9000), f(1500, 9000)), 0, "the glide's own move");
		// Over frames, as measured in Chromium at iPhone size: a frame in which the
		// lesson grew by 1,114 or 4,147 px above the screen and scrollTop jumped with
		// it, then the smooth scroll back on its course with no growth: the next
		// frame (rule on, run 12), or the second after a 33 ms frame (rule off,
		// run 4, a demo sizing itself).
		const walk = (frames: { t: number; top: number; height: number }[]) => {
			let marks = { start: frames[0]!.top - 30000, lowest: frames[0]!.top, credit: 0, creditAt: 0, taken: 0 };
			let worst = 0;
			for (let i = 1; i < frames.length; i++) {
				marks = glideReach(marks, frames[i - 1]!, frames[i]!, frames[i]!.t);
				worst = Math.max(worst, marks.lowest - frames[i]!.top);
			}
			return { marks, worst };
		};
		const ft = (t: number, top: number, height: number) => ({ t, top, height });
		const run12 = [ft(1011, 221658, 251184), ft(1027, 222788, 251184), ft(1044, 224976, 252298), ft(1061, 224882, 252298), ft(1077, 225850, 252298)];
		const run4 = [ft(1489, 266917, 270006), ft(1506, 267146, 270006), ft(1522, 268467, 271120), ft(1555, 268814, 271120), ft(1572, 267841, 271120), ft(1589, 267963, 271120), ft(1605, 268064, 271120)];
		const run14 = [ft(851, 194760, 242457), ft(868, 196541, 242457), ft(885, 202374, 246604), ft(901, 199821, 246604), ft(918, 201333, 246604)];
		for (const [name, frames, without] of [["run 12", run12, 94], ["run 4", run4, 973], ["run 14", run14, 2553]] as const) {
			const { worst } = walk([...frames]);
			assert.ok(worst <= GLIDE_PULLED_BACK_PX, `${name}: never read as pulled back (${worst} px)`);
			assert.equal(glideStep({ distance: 20000, quietMs: 0, retries: 0, pulledBack: worst }), "wait");
			// The same frames without the rule: what ended about 1 glide in 10 short.
			let lowest = frames[0]!.top;
			let pulled = 0;
			for (const x of frames) {
				lowest = Math.max(lowest, x.top);
				pulled = Math.max(pulled, lowest - x.top);
			}
			assert.equal(pulled, without, name);
		}
		const m = (start: number, lowest: number, credit = 0, creditAt = 0, taken = 0) => ({ start, lowest, credit, creditAt, taken });
		// A fall the browser makes moves both marks down; the glide then goes on.
		assert.deepEqual(glideReach(m(1000, 5000), f(5000, 90000), f(4400, 89400), 16), m(400, 4400));
		// A real scroll up, the height unchanged: as before.
		assert.deepEqual(glideReach(m(1000, 5000), f(5000, 90000), f(4200, 90000), 16), m(1000, 5000), "800 px pulled back");
		// A scroll up larger than the height's fall: the rest counts.
		assert.equal(glideReach(m(1000, 5000), f(5000, 90000), f(4000, 89700), 16).lowest - 4000, 700);
		// The height falling ahead of the screen: nothing moves down.
		assert.deepEqual(glideReach(m(1000, 5000), f(5000, 90000), f(5000, 88000), 16), m(1000, 5000));
		// A rise with the height, kept by the browser (no fall after it): the
		// lowest point catches up once the credit has run out.
		let marks = glideReach(m(1000, 5000), f(5000, 90000), f(6500, 91000), 16);
		assert.deepEqual(marks, m(1000, 5500, 1000, 16));
		marks = glideReach(marks, f(6500, 91000), f(6800, 91000), 32);
		assert.equal(marks.lowest, 5800, "still within the credit");
		marks = glideReach(marks, f(6800, 91000), f(7000, 91000), 16 + GLIDE_SHIFT_MS + 1);
		assert.equal(marks.lowest, 7000, "the credit has run out");
		// A fall larger than the credit, the height unchanged: the rest counts.
		marks = glideReach(m(1000, 5000), f(5000, 90000), f(6500, 91000), 16);
		marks = glideReach(marks, f(6500, 91000), f(4500, 91000), 32);
		assert.equal(marks.credit, 0);
		assert.equal(marks.lowest - 4500, 1000, "1,000 px up beyond the 1,000 px the browser had added");
		// A fall the credit covered, then a frame with no motion at all: not the
		// smooth scroll back on its course (it goes on) but a scroll that
		// cancelled it ("Show in the lesson"): it counts after all.
		marks = glideReach(m(1000, 5000), f(5000, 90000), f(9000, 94000), 16);
		marks = glideReach(marks, f(9000, 94000), f(6000, 94000), 32);
		assert.ok(marks.lowest - 6000 <= 0, "3,000 px up within the 4,000 px credit: not yet");
		assert.equal(marks.taken, 3000);
		marks = glideReach(marks, f(6000, 94000), f(6000, 94000), 48);
		assert.equal(marks.lowest - 6000, 3000, "then still: pulled back");
		assert.equal(glideStep({ distance: 20000, quietMs: 16, retries: 0, pulledBack: marks.lowest - 6000 }), "interrupted");
		// The smooth scroll back on its course goes on moving: nothing counts.
		marks = glideReach(m(1000, 5000), f(5000, 90000), f(9000, 94000), 16);
		marks = glideReach(marks, f(9000, 94000), f(6000, 94000), 32);
		marks = glideReach(marks, f(6000, 94000), f(6400, 94000), 48);
		assert.equal(marks.lowest, 6400);
		assert.equal(marks.taken, 0);
		assert.equal(marks.credit, 0, "the first fall after the rise ends the credit");
	});
	it("a glide in flight is re-aimed when the bottom moves away: once it has slowed, more than a few px, at most every 100 ms, never once it has ended", async () => {
		const { shouldRetarget, glideSpeed, GLIDE_RETARGET_PX, GLIDE_RETARGET_MS, GLIDE_RETARGET_SLOW, GLIDE_QUIET_MS } = await import("../components/phone/use-dock-touch-scroll.ts");
		assert.equal(GLIDE_RETARGET_MS, 100);
		assert.equal(GLIDE_RETARGET_SLOW, 0.6, "px per ms: 10 px a frame at 60 Hz, 5 at 120 Hz");
		const r = (bottom: number, aimed: number | null, sinceAimMs = GLIDE_RETARGET_MS, quietMs = 0, speed = 0.3, moved = true) => shouldRetarget({ bottom, aimed, moved, sinceAimMs, quietMs, speed });
		assert.equal(r(10000, 9000), true, "the lesson grew under a glide that has slowed");
		assert.equal(r(10000, 9000, GLIDE_RETARGET_MS, 0, 6), false, "still fast: a re-aim now could be a brake from full speed");
		assert.equal(r(10000, 9000, GLIDE_RETARGET_MS, 0, GLIDE_RETARGET_SLOW), false);
		assert.equal(r(10000, 9000, GLIDE_RETARGET_MS, 0, 0), true, "just come to a stop, not yet at rest");
		// The speed over the last frame or two, so one long frame doesn't read as slow.
		assert.equal(glideSpeed([{ t: 0, top: 0 }, { t: 8, top: 40 }, { t: 48, top: 60 }]), 1.25, "a 40 ms frame after a fast one");
		assert.equal(glideSpeed([{ t: 0, top: 100 }, { t: 8, top: 104 }, { t: 16, top: 108 }]), 0.5, "120 Hz, 4 px a frame");
		assert.equal(glideSpeed([{ t: 0, top: 100 }]), 0);
		assert.equal(r(9000 + GLIDE_RETARGET_PX, 9000), false, "a few px");
		assert.equal(r(9000, 9500), false, "the bottom came closer: the scroll ends there anyway");
		assert.equal(r(10000, 9000, GLIDE_RETARGET_MS - 1), false, "not more often than every 100 ms");
		assert.equal(r(10000, 9000, GLIDE_RETARGET_MS, GLIDE_QUIET_MS), false, "it has ended: the retry rule's case");
		assert.equal(r(10000, null), false, "not asked for yet (the stop's hidden frame still to come)");
		assert.equal(r(10000, 9000, GLIDE_RETARGET_MS, 0, 0, false), false, "asked for but not moving yet: its speed of 0 isn't \"slowed\"");
	});
	it("takes the throw from the last moments of the drag, not the last twitch", async () => {
		const { releaseVelocity, FLING_MAX } = await import("../components/phone/use-dock-touch-scroll.ts");
		// A steady flick down at 1px/ms, then a 3px twitch back 1ms later as the finger lifts.
		const flick = [0, 16, 32, 48, 64, 80].map((t) => ({ t, y: 100 + t }));
		const twitch = [...flick, { t: 81, y: 177 }];
		assert.ok(releaseVelocity(twitch, 82) > 0, "still a throw downwards");
		assert.equal(Math.round(releaseVelocity(flick, 82)), 16);
		assert.equal(releaseVelocity(flick, 200), 0, "the finger stopped before lifting");
		assert.equal(releaseVelocity([{ t: 0, y: 0 }, { t: 2, y: 5 }], 3), 0, "too short to measure");
		assert.equal(releaseVelocity([{ t: 0, y: 0 }, { t: 10, y: 400 }], 11), FLING_MAX, "capped");
	});
});

describe("model menu order (fork)", async () => {
	const { compareModels } = await import("../components/settings/model-menu.tsx");
	it("keeps the Claude Code models together at the bottom, alphabetically", () => {
		const models = [
			{ provider: "claude-code", id: "sonnet" }, { provider: "openai-codex", id: "gpt-6-astra" }, { provider: "claude-code", id: "fable" },
			{ provider: "claude-code", id: "haiku" }, { provider: "openrouter", id: "qwen-3" }, { provider: "claude-code", id: "opus" },
		];
		assert.deepEqual([...models].sort(compareModels).map((m) => m.id), ["gpt-6-astra", "qwen-3", "fable", "haiku", "opus", "sonnet"]);
	});
});

describe("upstream 0.6.0 on a phone", async () => {
	const { isPhoneHiddenSettingsSection, isPhoneLockedPlugin, isPluginSettingsSection, phoneSettingsBack, phoneSettingsSection, phoneShowsSettingsLink, PHONE_SIDEBAR_ENTRIES } = await import("../components/phone/phone-plugins.ts");
	/** The declarations of the rule whose selector list contains `needle`. */
	const ruleWith = (needle: string) => {
		for (const media of blocks(css)) for (const rule of blocks(media.body)) if (rule.prelude.includes(needle)) return rule.body;
		return "";
	};
	/** The declarations of the rule whose whole selector is `selector`. */
	const ruleFor = (selector: string) => {
		for (const media of blocks(css)) for (const rule of blocks(media.body)) if (rule.prelude === `html:not(.lh-electron) ${selector}`) return rule.body;
		return "";
	};

	it("hides every way into a plugin but Flashcards' session-list entry: the top bar's buttons, the other entries and the graph's buttons", () => {
		const hide = ruleWith('[data-testid="plugin-top-bar-actions"]');
		assert.match(hide, /display: none;/);
		const kept = PHONE_SIDEBAR_ENTRIES.map((key) => `:not([data-plugin-action="${key}"])`).join("");
		assert.deepEqual(PHONE_SIDEBAR_ENTRIES, ["flashcards/open-sidebar"]);
		for (const way of ['[data-testid="plugin-graph-actions"]', `[data-testid="sidebar-actions"] > [data-plugin-action]${kept})`]) {
			assert.ok(ruleWith(way) === hide, `${way} is hidden with the others`);
		}
		// The key's shape: `<plugin id>/<placement id>`, and Flashcards' placement id.
		assert.match(readFileSync(path.join(root, "components/plugin-chrome.tsx"), "utf8"), /key: `\$\{plugin\.info\.id\}\/\$\{placement\.id\}`/);
		assert.match(readFileSync(path.join(root, "plugins/flashcards/src/main.js"), "utf8"), /placeAction\(\{ id: 'open-sidebar', actionId: 'open', location: 'sidebar' \}\)/);
		assert.match(ruleFor('[data-testid="sidebar-actions"]'), /grid-template-columns: minmax\(0, 1fr\);/, "Teaching, Practice and Flashcards stay stacked");
	});

	it("the plugin sections of Settings are the management rows and every plugin's own page", () => {
		assert.equal(isPluginSettingsSection("core-plugins"), true);
		assert.equal(isPluginSettingsSection("plugins"), true);
		assert.equal(isPluginSettingsSection("plugin:flashcards"), true);
		for (const own of ["keys", "appearance", "general", "cloud", "account", "obsidian"]) assert.equal(isPluginSettingsSection(own), false, own);
	});

	it("a phone opens Core plugins and the phone-ready plugins' pages, and hides the other plugin sections", () => {
		for (const listed of ["core-plugins", "plugin:flashcards", "plugin:rich-code-blocks", "keys", "account"]) assert.equal(isPhoneHiddenSettingsSection(listed), false, listed);
		// Coding questions is phone-ready but has no settings page: a link to one lands on the list.
		for (const hidden of ["plugins", "plugin:drawing-pad", "plugin:coding-questions", "plugin:fixture"]) assert.equal(isPhoneHiddenSettingsSection(hidden), true, hidden);
	});

	it("on a phone Obsidian is shown inside Cloud, and a plugin's page goes back to Core plugins (owner's ask)", () => {
		assert.equal(phoneSettingsSection("obsidian"), "cloud");
		for (const own of ["keys", "agent", "appearance", "graph", "general", "cloud", "account", "core-plugins", "plugin:flashcards"]) assert.equal(phoneSettingsSection(own), own, own);
		for (const page of ["plugin:flashcards", "plugin:rich-code-blocks"]) assert.equal(phoneSettingsBack(page), "core-plugins", page);
		for (const other of ["core-plugins", "cloud", "keys", "account"]) assert.equal(phoneSettingsBack(other), "list", other);
	});

	it("a plugin that can't be used on a phone is locked there, on its Core plugins row only", () => {
		for (const id of ["drawing-pad"]) {
			assert.equal(isPhoneLockedPlugin(true, { id, origin: "core" }), true, id);
			assert.equal(isPhoneLockedPlugin(false, { id, origin: "core" }), false, `${id} off a phone`);
		}
		for (const id of ["flashcards", "rich-code-blocks", "coding-questions"]) assert.equal(isPhoneLockedPlugin(true, { id, origin: "core" }), false, id);
		assert.equal(isPhoneLockedPlugin(true, { id: "fixture", origin: "community" }), false);
	});

	it("a settings button shows on a phone only where the plugin's page opens there", () => {
		for (const id of ["flashcards", "rich-code-blocks"]) assert.equal(phoneShowsSettingsLink(true, id), true, id);
		for (const id of ["coding-questions", "drawing-pad", "fixture"]) {
			assert.equal(phoneShowsSettingsLink(true, id), false, id);
			assert.equal(phoneShowsSettingsLink(false, id), true, `${id} off a phone`);
		}
	});

	it("the plugin pages of Settings: a locked switch is greyed, the settings button and every switch's touch area are 40 px", () => {
		assert.match(ruleWith('[data-phone="plugin-locked"] > [role="switch"]'), /opacity: 0\.4;/);
		const link = ruleWith('[data-phone="plugin-settings-link"]');
		assert.match(link, /width: 2\.5rem;/);
		assert.match(link, /height: 2\.5rem;/);
		const area = ruleWith('[role="switch"]::after');
		assert.ok(ruleWith('[data-testid="section-core-plugins"]') === area && ruleWith('[data-testid^="section-plugin-"]') === area);
		// The switch is 32 × 18 with a 1 px border (controls.tsx); its ::after
		// spans its inside (30 × 16) plus the insets: 40 × 40.
		assert.match(area, /inset: -0\.75rem -0\.3125rem;/);
		assert.match(readFileSync(path.join(root, "components/settings/controls.tsx"), "utf8"), /"relative h-4\.5 w-8 shrink-0 rounded-full border border-border/);
	});

	it("Settings rows read as before the merge: no icon, the label at the left", () => {
		assert.match(ruleWith('[data-testid="settings-nav"] > button > svg'), /display: none;/);
	});

	it("the theme cards and the color rows of Appearance take one column", () => {
		assert.match(ruleWith('[data-testid="row-theme"]'), /grid-template-columns: minmax\(0, 1fr\);/);
		assert.ok(ruleWith('[data-testid="group-colors"]') === ruleWith('[data-testid="row-theme"]'));
	});

	it("a dialog's dim and box follow the visible height", () => {
		const dim = ruleFor('[data-interaction-layer][role="dialog"] > div > div.fixed');
		assert.match(dim, /bottom: auto;/);
		assert.match(dim, /height: var\(--lh-vvh, 100dvh\);/);
		assert.match(ruleFor('[data-interaction-layer][role="dialog"] > div > div.fixed > *'), /max-height: calc\(var\(--lh-vvh, 100dvh\) \* 0\.85\);/);
		// The shape those selectors rely on: HostDialog's boundary, then its isolation box, then the caller's backdrop.
		const host = readFileSync(path.join(root, "components/host-dialog.tsx"), "utf8");
		assert.match(host, /data-interaction-layer=\{layer\.id\}/);
		assert.match(host, /<div style=\{\{ isolation: "isolate" \}\}><div \{\.\.\.composedBackdrop\}>\{visual\}<\/div><\/div>/);
	});
});

describe("phone menus above their anchor are pinned by their top", async () => {
	const { phoneTopPlacement } = await import("../components/menu-shell.tsx");
	it("sits the menu's bottom just above the anchor, whatever the frame's height", () => {
		const up = { side: "up" as const, style: { left: 22, bottom: 43 }, maxHeight: 228 };
		assert.deepEqual(phoneTopPlacement(up, 341, 124).style, { left: 22, top: 341 - 4 - 124 });
		assert.deepEqual(phoneTopPlacement(up, 341, 900).style, { left: 22, top: 341 - 4 - 228 }, "capped at maxHeight");
		assert.deepEqual(phoneTopPlacement(up, 60, 400).style, { left: 22, top: 8 }, "never above the screen edge");
	});
	it("leaves a menu that opens downward alone", () => {
		const down = { side: "down" as const, style: { left: 22, top: 120 }, maxHeight: 300 };
		assert.deepEqual(phoneTopPlacement(down, 100, 200), down);
	});
});

describe("phone bottom footer layout survives upstream narrow-composer reflows", () => {
	const ruleFor = (selector: string) => {
		for (const media of blocks(css)) for (const rule of blocks(media.body)) if (rule.prelude === `html:not(.lh-electron) ${selector}`) return rule.body;
		return "";
	};

	it("disables desktop narrow-pane container queries on phone and keeps the single-row footer", () => {
		assert.match(ruleFor(".lh-composer-fit"), /container-type: normal;/);
		const layout = ruleFor(".lh-composer-fit .lh-composer-layout");
		assert.match(layout, /--lh-composer-layout: row;/);
		assert.match(layout, /--lh-composer-stats: full;/);
		assert.match(layout, /--lh-composer-mic: labeled;/);
		assert.match(layout, /--lh-composer-leading: inline;/);
		assert.match(ruleFor('[data-phone="stats"]'), /flex-wrap: nowrap;/);
		assert.match(ruleFor('[data-phone="stats"] > :is(.lh-composer-leading, .lh-composer-actions)'), /display: contents;/);
		assert.match(ruleFor('[data-phone="stats"] .lh-composer-stats-full'), /display: block;/);
		assert.match(ruleFor('[data-phone="stats"] .lh-composer-stats-compact'), /display: none;/);
	});

	it("prevents inline-size containment and clip-path from collapsing the dictation lane to 0px", () => {
		const lane = ruleFor('[data-phone="stats"] .lh-composer-dictation');
		assert.match(lane, /container-type: normal;/);
		assert.match(lane, /clip-path: none;/);
		assert.match(lane, /width: auto;/);
		assert.match(lane, /flex: none;/);
		const idle = ruleFor('[data-phone="stats"] [data-testid="dictation-toggle"]:not([class*="destructive"])');
		assert.match(idle, /width: 1\.75rem;/);
		assert.match(idle, /height: 1\.75rem;/);
		assert.match(idle, /padding: 0;/);
		assert.match(ruleFor('[data-phone="stats"] [data-testid="dictation-toggle"][data-dictation-error] > svg'), /color: var\(--lh-error\);/);
		assert.match(ruleFor('[data-phone="stats"] [data-testid="dictation-bar"]'), /flex-direction: row;/);
		assert.match(ruleFor('[data-phone="stats"] [data-testid="dictation-bar"] .lh-dictation-stop-label'), /display: none;/);
		assert.match(ruleFor('[data-phone="stats"] [data-testid="dictation-meter"]'), /width: 3\.5rem;/);
	});

	it("keeps Model and Thinking on one row and restores the stats popover hook", () => {
		const model = ruleFor('[data-phone="stats"] [data-testid="model-control"]');
		assert.match(model, /flex-direction: row;/);
		assert.match(model, /align-items: center;/);
		assert.match(ruleFor('[data-phone="stats"] [data-testid="model-control"] > button:last-of-type'), /flex: none;/);
		const popover = ruleFor('[data-phone="stats-popover"]');
		assert.match(popover, /left: max\(0\.75rem, env\(safe-area-inset-left, 0px\)\);/);
		assert.match(popover, /bottom: anchor\(top, calc\(3\.25rem \+ env\(safe-area-inset-bottom, 0px\)\)\);/);
		assert.match(ruleFor('body[data-lh-keyboard-up] [data-phone="stats-popover"]'), /bottom: anchor\(top, 3rem\);/);
		const statsBar = readFileSync(path.join(root, "components/stats-bar.tsx"), "utf8");
		assert.match(statsBar, /data-phone="stats"/);
		assert.match(statsBar, /data-phone="stats-popover"/);
		assert.match(readFileSync(path.join(root, "components/chat.tsx"), "utf8"), /<div ref=\{blockRef\} data-phone="dock"/);
	});

	it("handles compressed 320-360px Home and recording states while leaving 390px idle untouched", () => {
		const media = (prelude: string) => blocks(css).find((b) => b.prelude === prelude)?.body ?? "";
		const ruleIn = (prelude: string, selector: string) => {
			for (const rule of blocks(media(prelude))) if (rule.prelude === `html:not(.lh-electron) ${selector}`) return rule.body;
			return "";
		};
		// Stats legibility priority while recording: model-control shrinks before stats.
		assert.match(ruleFor('[data-phone="stats"] .lh-composer-stats'), /flex: none;/);
		assert.match(ruleFor('[data-phone="stats"] [data-testid="model-control"]'), /flex: 0 1 auto;/);
		// Responsive meter shrinks below 390px while keeping 3.5rem at 390px+.
		assert.match(ruleFor('[data-phone="stats"]:has(.lh-composer-stats) [data-testid="dictation-meter"]'), /width: clamp\(1\.5rem, calc\(100vw - 20\.5rem\), 3\.5rem\);/);
		assert.match(ruleFor('[data-phone="stats"]:has([data-testid="home-mode-switch"]) [data-testid="dictation-meter"]'), /width: clamp\(1\.25rem, calc\(100vw - 20\.5rem\), 3\.5rem\);/);
		// Home recording reclaims mode-switch and pill chrome without touching 390px idle.
		assert.match(ruleFor('[data-phone="stats"]:has([data-testid="dictation-bar"]) [data-testid="home-mode-switch"] svg'), /display: none;/);
		// Compact idle rules are strictly scoped to <=380px / <=340px so 390px idle stays unchanged.
		assert.match(ruleIn("@media (max-width: 639.98px) and (max-width: 380px)", '[data-phone="stats"]'), /gap: 0\.25rem;/);
		assert.match(ruleIn("@media (max-width: 639.98px) and (max-width: 340px)", '[data-phone="stats"] [data-testid="home-mode-switch"] svg'), /display: none;/);
	});
});
