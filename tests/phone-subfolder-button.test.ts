// The "New subfolder" button on a phone (owner's decision at the upstream
// 0.8.0 merge: a 40 px touch area, the same look). In the chains view the
// fork's rule only widens the area a finger hits; in Flashcards' picker the
// button itself is 40 px (tests/phone-flashcards.test.ts). This file guards
// the chains-view rule and the upstream markup it hangs on.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

const BUTTON = '[data-testid="chain-table"] [data-testid^="folder-new-subfolder-"]:not([data-plugin-knowledge-picker-pane] *)';

test("the chains view's New subfolder button has a 40 px touch area on a phone, with its look unchanged", () => {
	const css = read("app/phone.css");
	const own = css.indexOf(`html:not(.lh-electron) ${BUTTON} {`);
	const area = css.indexOf(`html:not(.lh-electron) ${BUTTON}::after {`);
	assert.ok(own > 0, "the button's own rule is in app/phone.css");
	assert.ok(area > own, "the touch area's rule follows it");
	const ownRule = css.slice(own, css.indexOf("}", own));
	// The button's own box is not resized: only what holds the touch area in place.
	assert.match(ownRule, /position:\s*relative;/);
	assert.doesNotMatch(ownRule, /\b(width|height|padding)\s*:/);
	const areaRule = css.slice(area, css.indexOf("}", area));
	assert.match(areaRule, /content:\s*"";/);
	assert.match(areaRule, /position:\s*absolute;/);
	// 24 px (upstream's size-6) plus 8 px on every side is 40 px.
	assert.match(areaRule, /inset:\s*-0\.5rem;/);
});

test("upstream still draws the button the rule hangs on: its test id, its 24 px size, and the chains view around it", () => {
	const tree = read("components/source-folder-tree.tsx");
	const at = tree.indexOf("data-testid={`folder-new-subfolder-${folder.id}`}");
	assert.ok(at > 0, "components/source-folder-tree.tsx names the button folder-new-subfolder-<id>");
	const button = tree.slice(at, tree.indexOf("</button>", at));
	assert.match(button, /className="[^"]*\bsize-6\b/, "the button is 24 px (size-6), which the 8 px inset turns into 40 px");
	assert.match(read("components/chain-table.tsx"), /data-testid="chain-table"/);
	assert.match(read("components/plugin-knowledge-picker.tsx"), /data-plugin-knowledge-picker-pane=""/);
});
