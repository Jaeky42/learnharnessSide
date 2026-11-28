import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { splitForVoice, VOICE_DIAGRAM_LANGUAGES, type VoicePiece } from "../src/core/voice/blocks.ts";

const final = (t: string) => splitForVoice(t, { final: true });
const kinds = (ps: VoicePiece[]) => ps.map(p => (p.kind === "prose" ? "prose" : p.visual));

const LESSONS = [
	"Let's start with Ohm's law.\n\nThe voltage is $V = IR$ for a resistor.\n\n$$V = I R$$\n\nNow a picture:\n\n```mermaid\ngraph TD\n  A[Source] --> B[Resistor]\n```\n\n| Quantity | Symbol |\n|---|---|\n| Voltage | $V$ |\n| Current | $I$ |\n\nThat is the whole idea. It costs $5 and $6 here.\n",
	"## Step 2\n\n- one item\n- another with $x^2$\n\n  more text\n\n1. first\n2. second\n\n> a quote\n\n\\[\n\\int_0^1 x\\,dx = \\tfrac12\n\\]\n\nAfter that, `code` inline.\n\n```python\nprint('$$ not math $$')\n```\n",
	"Text before $$a + b$$ text after in one paragraph.\n\n![a graph](https://x.test/a.png)\n\nDone.",
];

describe("splitForVoice", () => {
	it("classifies each visual kind", () => {
		assert.deepEqual(kinds(final("$$x$$").pieces), ["math"]);
		assert.deepEqual(kinds(final("\\[x\\]").pieces), ["math"]);
		assert.deepEqual(kinds(final("```mermaid\ngraph TD\n```").pieces), ["diagram"]);
		for (const l of VOICE_DIAGRAM_LANGUAGES) assert.deepEqual(kinds(final("```" + l + "\nx\n```").pieces), ["diagram"]);
		assert.deepEqual(kinds(final("```js\nlet a\n```").pieces), ["code"]);
		assert.deepEqual(kinds(final("~~~\nplain\n~~~").pieces), ["code"]);
		assert.deepEqual(kinds(final("| a | b |\n|---|---|\n| 1 | 2 |").pieces), ["table"]);
		assert.deepEqual(kinds(final("![alt](a.png)").pieces), ["diagram"]);
	});
	it("keeps the visual's exact source", () => {
		const p = final("```js\nlet a\n```\n").pieces[0]!;
		assert.deepEqual(p, { kind: "visual", visual: "code", source: "```js\nlet a\n```" });
	});
	it("splits a paragraph around display math", () => {
		const r = final("Before $$a+b$$ after.");
		assert.deepEqual(r.pieces, [
			{ kind: "prose", text: "Before" },
			{ kind: "visual", visual: "math", source: "$$a+b$$" },
			{ kind: "prose", text: "after." },
		]);
	});
	it("keeps inline math in prose and money as prose", () => {
		assert.deepEqual(final("So $x$ and \\(y\\) hold.").pieces, [{ kind: "prose", text: "So $x$ and \\(y\\) hold." }]);
		assert.deepEqual(final("It costs $5 and $6 today.").pieces, [{ kind: "prose", text: "It costs $5 and $6 today." }]);
	});
	it("takes nothing in a code fence for math", () => {
		assert.deepEqual(kinds(final("```\n$$ x $$\n```").pieces), ["code"]);
	});
	it("keeps a list as one prose piece", () => {
		const r = final("- a\n- b\n\n  c\n- d\n\nAfter");
		assert.deepEqual(kinds(r.pieces), ["prose", "prose"]);
		assert.equal((r.pieces[0] as { text: string }).text, "- a\n- b\n\n  c\n- d");
	});
	it("handles empty and odd input without throwing", () => {
		assert.deepEqual(splitForVoice(""), { pieces: [], pending: "" });
		assert.deepEqual(final("  \n \n").pieces, []);
		for (const odd of ["```", "$$", "\\[", "|", "|--|", "- ", "> ", "\\", "$", "``` ``` ```", "\u0000\r\n\r", "\\n```\\n", "$$\n\n\n$$ x", "# ", "---", "![", "a|b\n-|-"]) {
			assert.doesNotThrow(() => splitForVoice(odd));
			assert.doesNotThrow(() => splitForVoice(odd, { final: true }));
			assert.equal(final(odd).pending, "");
		}
	});
	it("flushes an unclosed fence or formula with final", () => {
		assert.deepEqual(final("Intro\n\n```mermaid\ngraph TD\n  A --> B").pieces, [
			{ kind: "prose", text: "Intro" },
			{ kind: "visual", visual: "diagram", source: "```mermaid\ngraph TD\n  A --> B" },
		]);
		assert.deepEqual(final("Look:\n\n$$\nx = 1").pieces, [
			{ kind: "prose", text: "Look:" },
			{ kind: "visual", visual: "math", source: "$$\nx = 1" },
		]);
	});
	it("holds back what could still grow while streaming", () => {
		assert.deepEqual(splitForVoice("Hello there").pieces, []);
		assert.equal(splitForVoice("Hello there").pending, "Hello there");
		assert.deepEqual(splitForVoice("Hello\n\nSecond para").pieces, [{ kind: "prose", text: "Hello" }]);
		assert.equal(splitForVoice("```py\nx = 1\n").pieces.length, 0);
		assert.equal(splitForVoice("$$\nx\n").pieces.length, 0);
		assert.equal(splitForVoice("| a | b |\n|---|---|\n| 1 | 2 |\n").pieces.length, 0);
		assert.equal(splitForVoice("| a | b |\n|---|---|\n| 1 | 2 |\n\n").pieces.length, 1);
		assert.equal(splitForVoice("- a\n- b\n\n").pieces.length, 0);
	});
	for (const [n, lesson] of LESSONS.entries()) {
		it(`prefix property holds for every prefix of lesson ${n + 1}`, () => {
			const full = splitForVoice(lesson).pieces;
			const fin = final(lesson).pieces;
			assert.deepEqual(fin.slice(0, full.length), full);
			for (let k = 0; k <= lesson.length; k++) {
				const p = lesson.slice(0, k);
				const got = splitForVoice(p).pieces;
				assert.deepEqual(full.slice(0, got.length), got, `prefix ${k}`);
				assert.deepEqual(fin.slice(0, got.length), got, `prefix ${k} vs final`);
				const gf = final(p).pieces;
				assert.equal(final(p).pending, "");
				void gf;
			}
		});
	}
	it("finalised text covers the visuals of the lessons", () => {
		assert.deepEqual(kinds(final(LESSONS[0]!).pieces), ["prose", "prose", "math", "prose", "diagram", "table", "prose"]);
	});
	it("prefix property holds for random mixes of odd blocks", () => {
		const bits = ["text $a$", "$$", "x = 1", "\\[", "\\]", "```mermaid", "```", "~~~py", "| a | b |", "|---|---|", "| 1 | 2 |", "- item", "  more", "1. one", "> q", "# H", "---", "", "", "$5 and $6", "![i](u)", "$$y$$"];
		let seed = 7;
		const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		for (let n = 0; n < 150; n++) {
			const text = Array.from({ length: 3 + Math.floor(rnd() * 10) }, () => bits[Math.floor(rnd() * bits.length)]).join("\n") + (rnd() < 0.5 ? "\n" : "");
			const fin = final(text).pieces;
			for (let k = 0; k <= text.length; k++) {
				const got = splitForVoice(text.slice(0, k)).pieces;
				assert.deepEqual(fin.slice(0, got.length), got, JSON.stringify([text, k]));
			}
		}
	});
});
