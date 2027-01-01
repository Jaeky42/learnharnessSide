/**
 * Fork: money is not math (owner's decision; it replaces "instructions only").
 *
 * The owner's report: "comparing $73,000 with $70,000 measures the lifetime
 * gain" was drawn as one italic formula with both dollar signs gone, because
 * two bare "$" in a paragraph are a formula's start and end. The renderer now
 * tells the two apart (`isMoneyPair` in src/core/content-reader.ts): a pair
 * that opens on a digit, and whose closing dollar looks like the start of an
 * amount or a formula and not the end of one, is money. Only the opening
 * dollar is given up (escaped for display); the one that would have closed
 * it is read afresh, so it can still open a real formula.
 *
 * The owner's condition: math must still be displayed properly. So this file
 * is two halves: money stays text, and every shape of real math is untouched.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { Reasoning, ReasoningContent } from "../components/ai-elements/reasoning.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { QuestionPreview } from "../components/question-preview.tsx";
import { selectedHtmlToMarkdown } from "../components/selection-markdown.ts";
import { readSourceText, resolveCitationRange } from "../components/selection-text.ts";
import { createTextSelector } from "../src/core/citations.ts";
import { readContentSpans } from "../src/core/content-reader.ts";
import { isMoneyPair, mathCacheForTests, transformMathDelimiters } from "../src/core/math-delims.ts";

const render = (md: string) => renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
const renderTool = (md: string) => renderToStaticMarkup(<ToolContentResponse mode="static">{md}</ToolContentResponse>);
/** The rendered text, with each formula replaced by a marker. */
const shown = (html: string) => html
	.replace(/<span class="katex"[^>]*>[\s\S]*?<\/span><\/span><\/span>(<\/span>)*/g, "[math]")
	.replace(/<[^>]+>/g, "")
	.replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const formulas = (html: string) => (html.match(/<span class="katex"[ >]/g) ?? []).length;

describe("the rule", () => {
	it("opens on a digit, and the closing dollar starts the next amount or formula", () => {
		assert.equal(isMoneyPair("73,000 with ", "70"), true);
		assert.equal(isMoneyPair("100 is the price. Let ", "x$"), true, "a formula follows");
		assert.equal(isMoneyPair("5 fee and ", "\\f"), true, "a formula that starts with a command follows");
		assert.equal(isMoneyPair("5 and ", ".5"), true, "an amount under a dollar follows");
		assert.equal(isMoneyPair("100 (", "x$"), true, "after an opening bracket");
		assert.equal(isMoneyPair("5/", "6"), true, "straight after a separator, a digit follows");
		assert.equal(isMoneyPair("5-", "10"), true);
		assert.equal(isMoneyPair("100,", "20"), true);
	});
	it("while it is being written, the end of the text counts as a start", () => {
		assert.equal(isMoneyPair("73,000 with ", ""), true);
	});
	it("a formula that starts with a number is not money, whatever follows it", () => {
		for (const body of ["2x + 3 = 7", "5", "3", "2x", "40\\%", "3y", "36,000 \\times 40\\% = \\$14,400", "10^{-3}", "2(x+1)", "[0,1]", "5!", "2+2=", "1:", "3<"]) {
			for (const after of [" ", ".", "", "4", "5x", "a", ")"]) assert.equal(isMoneyPair(body, after), false, `${body} then ${JSON.stringify(after)}`);
		}
	});
	it("a formula typed with a space before its closing dollar stays math", () => {
		for (const after of [" a", ".", ", ", ") ", "\n", "; ", "! ", "? "]) {
			assert.equal(isMoneyPair("1 + 2 ", after), false, JSON.stringify(after));
			assert.equal(isMoneyPair("2x ", after), false, JSON.stringify(after));
		}
	});
	it("a pair that doesn't open on a digit is never money", () => {
		for (const body of ["x and ", "\\$5 and ", " 5 ", "x + y ", "-5 and "]) assert.equal(isMoneyPair(body, "5"), false, body);
	});
});

describe("money stays text", () => {
	const OWNER_1 = "The break is **Year 2 total comprehensive income**: comparing $73,000 with $70,000 measures the lifetime gain, not Year 2's result.";
	const OWNER_2 = "You identified two Year 2 OCI effects: the $3,000 fair-value loss and removing the remaining $3,000 accumulated gain on sale. What is their **combined OCI effect**, and what do you get when you add it to Year 2 net income?";
	const OWNER_3 = "On January 1, a company purchases a debt security at its face value of $100,000, classified as **available for sale**. It receives $6,000 of interest; the fair value is $96,000.";

	for (const [surface, draw] of [["a message", render], ["a tool's text", renderTool]] as const) {
		it(`${surface}: the owner's garbled sentences come out as written`, () => {
			for (const source of [OWNER_1, OWNER_2, OWNER_3]) {
				const html = draw(source);
				assert.equal(formulas(html), 0, "no formula");
				assert.equal(shown(html), source.replace(/\*\*/g, ""));
				assert.match(html, /<(strong|span)[^>]*>(Year 2 total comprehensive income|combined OCI effect|available for sale)</, "the bold is intact");
			}
		});
	}

	it("the opening dollar of each money pair is escaped, and nothing else changes", () => {
		assert.equal(transformMathDelimiters("comparing $73,000 with $70,000 measures"), "comparing \\$73,000 with $70,000 measures", "the second has no partner left and needs no escape");
		assert.equal(transformMathDelimiters("Costs $5, $6 and $7."), "Costs \\$5, \\$6 and $7.");
		assert.equal(transformMathDelimiters("Your $3,000 net-income gain."), "Your $3,000 net-income gain.", "one amount alone was never a pair");
	});

	it("many amounts in one paragraph, a list and a table", () => {
		const para = render("Paid $1, then $2, then $3, then $4, then $5.");
		assert.equal(formulas(para), 0);
		assert.equal(shown(para), "Paid $1, then $2, then $3, then $4, then $5.");
		const list = render("1. Cash paid: $594,000\n2. Loss: $3,060\n3. Gain: $1");
		assert.equal(formulas(list), 0);
		assert.match(shown(list), /Cash paid: \$594,000[\s\S]*Loss: \$3,060[\s\S]*Gain: \$1/);
		const table = render("| Item | Amount |\n|---|---|\n| Interest | $6,000 |\n| Fair value | $96,000 |");
		assert.equal(formulas(table), 0);
		assert.match(shown(table), /Interest\s*\$6,000\s*Fair value\s*\$96,000/);
	});

	it("amounts across the lines of one paragraph", () => {
		const html = render("Year 1: $70,000\nYear 2: $73,000");
		assert.equal(formulas(html), 0);
		assert.match(shown(html), /Year 1: \$70,000\s*Year 2: \$73,000/);
	});

	it("code is left exactly as written", () => {
		const source = "Run `echo $5 and $6` here.\n\n```sh\ncost=$5; total=$6\n```";
		assert.equal(transformMathDelimiters(source), source);
		assert.equal(formulas(render(source)), 0);
	});

	it("amounts the model already escaped stay as they are", () => {
		const source = "A face value of \\$100,000 and interest of \\$6,000.";
		assert.equal(transformMathDelimiters(source), source);
		assert.equal(shown(render(source)), "A face value of $100,000 and interest of $6,000.");
	});
});

describe("math is still displayed properly", () => {
	/** Each of these must come out of the transform byte for byte as it went in. */
	const UNTOUCHED = [
		"Let $2x + 3 = 7$ and $3y$, so $40\\%$ of $5$ apples is $2$.",
		"The DDB rate is $\\frac{2}{5} = 40\\%$. Although the proposed Year 3 charge is right,",
		"The values $3$, $4$ and $5$ form a triple: $3^2 + 4^2 = 5^2$.",
		"With $10^{-3}$ mol and $2\\pi r$ we get $6.02 \\times 10^{23}$.",
		"If $0 < x < 1$ then $1/x > 1$.",
		"A $2 \\times 2$ matrix and a $3$-cycle.",
		"$$\n36{,}000 \\times 40\\% = 14{,}400\n$$",
		"Inline double dollars: $$5x + 3$$ and $$2$$ more.",
		"Let $x$ be the price and $y$ the cost.",
	];
	for (const source of UNTOUCHED) {
		it(`untouched: ${source.replace(/\n/g, "⏎")}`, () => {
			assert.equal(transformMathDelimiters(source), source);
			const html = render(source);
			assert.ok(!html.includes("katex-error"), "no KaTeX error");
			assert.ok(formulas(html) > 0, "it is still drawn as math");
		});
	}

	it("the owner's old chat: stand-alone inline currency becomes prose while formulas stay math", () => {
		const html = render("it would reduce carrying amount below the $\\$25{,}000$ residual value. The allowable charge is:\n\n$$\n\\$36{,}000 - \\$25{,}000 = \\$11{,}000.\n$$");
		assert.ok(!html.includes("katex-error"));
		assert.equal(formulas(html), 1);
		assert.match(shown(html), /below the \$25,000 residual value\./);
		const inline = render("so $\\$36{,}000 \\times 40\\% = \\$14{,}400$, which is too much.");
		assert.equal(formulas(inline), 1);
		assert.equal(shown(inline), "so [math], which is too much.");
	});

	it("counts: every formula in a mixed paragraph is still a formula", () => {
		assert.equal(formulas(render("Let $2x + 3 = 7$ and $3y$, so $40\\%$ of $5$ apples is $2$.")), 5);
		assert.equal(formulas(render("The values $3$, $4$ and $5$ form a triple: $3^2 + 4^2 = 5^2$.")), 4);
	});

	it("money and math in one paragraph: each is what it is", () => {
		const a = render("Each unit costs $5, so $x$ units cost $5x$ in total.");
		assert.ok(!a.includes("katex-error"));
		assert.equal(shown(a), "Each unit costs $5, so [math] units cost [math] in total.");
		const b = render("Pay $100 now (that is, $x$ each) or $200 later, where $x = 50$.");
		assert.equal(shown(b), "Pay $100 now (that is, [math] each) or $200 later, where [math].");
		const c = render("The $5 fee applies to $n$ items; the $6 fee to $m$ items; the $7 fee to $k$ items.");
		assert.equal(shown(c), "The $5 fee applies to [math] items; the $6 fee to [math] items; the $7 fee to [math] items.");
	});

	it("money, then a formula that starts with a number", () => {
		const a = render("Each unit costs $5, so $3$ units cost $15$ in all.");
		assert.ok(!a.includes("katex-error"));
		assert.equal(shown(a), "Each unit costs $5, so [math] units cost [math] in all.");
		const b = render("It costs $5 and $2x$ dollars for $x$ units, or $10 for $2x + 1$ units.");
		assert.equal(shown(b), "It costs $5 and [math] dollars for [math] units, or $10 for [math] units.");
	});

	it("a table with a money column beside a formula column", () => {
		const html = render("| Year | Depreciation | Formula |\n|---|---|---|\n| Year 3 | $11,000 | $36{,}000 - 25{,}000$ |\n| Year 4 | $0 | $0$ |\n| Year 5 | $7 | $x$ |");
		assert.ok(!html.includes("katex-error"));
		assert.equal(formulas(html), 3);
		assert.match(shown(html), /Year 3\s*\$11,000\s*\[math\]\s*Year 4\s*\$0\s*\[math\]\s*Year 5\s*\$7\s*\[math\]/);
	});

	// Found by the independent check of the first build: each of these was
	// right before the money rule and lost under its first form.
	it("a formula directly followed by a digit is still a formula", () => {
		for (const [source, count] of [["$3$4", 1], ["Formula $2x$5 weird", 1], ["Digit $2x$3 and $4y$5", 2], ["$5!$ and $5!$6", 2], ["$2+2=$4", 1], ["$10\\%$5", 1]] as const) {
			assert.equal(transformMathDelimiters(source), source);
			assert.equal(formulas(render(source)), count, source);
		}
	});

	it("a formula typed with a space before its closing dollar is still a formula, and so is the next one", () => {
		for (const [source, count] of [
			["Sum of $1 + 2 $ and $3$ here.", 2],
			["Equation $1 + 1 = 2 $ end", 1],
			["So $2x $, as said.", 1],
			["a $1 $ b", 1],
			["Now $3 \\times 4 $ end", 1],
		] as const) {
			assert.equal(transformMathDelimiters(source), source, source);
			const html = render(source);
			assert.ok(!html.includes("katex-error"));
			assert.equal(formulas(html), count, source);
		}
		assert.equal(shown(render("Sum of $1 + 2 $ and $3$ here.")), "Sum of [math] and [math] here.");
	});

	// Found by the second independent check.
	it("the same in a table cell, with the closing dollar against the pipe", () => {
		const source = "| a | b |\n|---|---|\n| $1 + 2 $| $3 |";
		assert.equal(transformMathDelimiters(source), source);
		assert.equal(formulas(render(source)), 1);
		assert.equal(isMoneyPair("1 + 2 ", "| "), false);
	});

	it("price ranges and amounts with no space between them are money", () => {
		for (const source of ["Between $5-$10 a month.", "Either $5/$6 or $7.", "Fees: $100,$200 and $300.", "Earn $5 (or $6) today.", "Fee $5 and $.50 more."]) {
			const html = render(source);
			assert.equal(formulas(html), 0, source);
			assert.equal(shown(html), source);
		}
	});

	it("old \\(…\\) and \\[…\\] math beside money still converts", () => {
		const html = render("It costs $5 or $6, and \\(x^2\\) is \\(y\\).");
		assert.equal(shown(html), "It costs $5 or $6, and [math] is [math].");
	});

	it("a formula being written never turns into text on the way", () => {
		mathCacheForTests.clear();
		const source = "Let $2x + 3 = 7$ and $40\\%$ of $5$ apples, so $3y = 12$ gives $4$.";
		for (let end = 1; end <= source.length; end++) {
			const prefix = source.slice(0, end);
			assert.equal(transformMathDelimiters(prefix), prefix, `changed at ${JSON.stringify(prefix)}`);
		}
	});

	it("money being written never becomes a formula on the way", () => {
		mathCacheForTests.clear();
		const source = "comparing $73,000 with $70,000 measures the gain, and $3,000 is left.";
		for (let end = 1; end <= source.length; end++) {
			assert.equal(formulas(render(source.slice(0, end))), 0, `a formula at ${JSON.stringify(source.slice(0, end))}`);
		}
	});
});

describe("the transform's own properties", () => {
	it("is stable: running it on its own output changes nothing", () => {
		for (const source of [
			"comparing $73,000 with $70,000 measures",
			"Each unit costs $5, so $x$ units cost $5x$ in total.",
			"Costs $5, $6 and $7.",
		]) {
			const once = transformMathDelimiters(source);
			assert.equal(transformMathDelimiters(once), once);
		}
	});

	it("a long run of alternating money and math: every amount is text, every formula a formula", () => {
		const source = Array.from({ length: 60 }, (_, i) => `the $${i + 1} fee for $n_{${i}}$ items`).join("; ");
		const out = transformMathDelimiters(source);
		assert.equal(out.split("\\$").join("$"), source, "only backslashes before dollars were added");
		assert.equal(out.split("\\$").length - 1, 60, "one escape per amount");
		const html = render(source);
		assert.equal(formulas(html), 60);
		assert.ok(!html.includes("katex-error"));
	});

	it("the reader's other users see money as prose too (a repair never works on the text between two amounts)", () => {
		const spans = readContentSpans("comparing $73,000 with $70,000 and $x$");
		assert.deepEqual(spans.filter((s) => s.kind === "math").map((s) => s.raw), ["$x$"]);
	});

	it("an amount, then a formula in brackets", () => {
		const html = render("Pay $100 ($x$ each).");
		assert.equal(shown(html), "Pay $100 ([math] each).");
	});

	it("the known limit: a formula with a space before its closing dollar, at the very end of the text", () => {
		// Recorded, not wanted: the end of the text has to count as "money still
		// being written", or every money sentence would flash as a formula while
		// a reply streams. If this starts failing the limit is gone: update the docs.
		assert.equal(formulas(render("So the sum is $1 + 2 $")), 0);
		assert.equal(formulas(render("So the sum is $1 + 2 $.")), 1, "anything after it and it is math again");
	});
});

describe("stand-alone inline LaTeX currency renders as prose", () => {
	const PROBE_LINE = "Inventory cost $\\$90$. Replacement $\\$74$; fair value $\\$86$; commission $\\$6$";

	it("uses prose in the actual probe and its choices, with only the calculation typeset", () => {
		const input = {
			question: PROBE_LINE,
			options: [
				{ label: "Net value $\\$80$; cost $\\$90$", value: "net" },
				{ label: "Net value \\(\\$74\\); cost $\\$90$", value: "cost" },
			],
			details: "Calculation: $\\$86 - \\$6$.",
			correctAnswer: "net", explanation: "Subtract the commission.",
		};
		const html = renderToStaticMarkup(<QuestionDock toolName="probe" toolCallId="inventory"
			input={input} expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} />);
		const { document } = parseHTML(html);
		const rows = [...document.querySelectorAll('[data-question-options] [role="radio"] .lh-prose')];
		assert.deepEqual(rows.map(row => row.textContent).sort(), ["Net value $74; cost $90", "Net value $80; cost $90"]);
		assert.equal(document.querySelector("[data-question-part] p")?.textContent, "Inventory cost $90. Replacement $74; fair value $86; commission $6");
		assert.equal(document.querySelectorAll(".katex").length, 1);
		assert.equal(document.querySelectorAll("[data-question-options] .katex, .katex-error").length, 0);
	});

	it("retains signs, grouping, decimals and the original precision", () => {
		for (const [body, expected] of [
			["\\$90", "$90"], ["\\$1{,}234.50", "$1,234.50"], ["\\$1,234.50", "$1,234.50"],
			[" \\$600{,}000 ", "$600,000"], ["\\$0.50", "$0.50"], ["\\$.50", "$.50"],
			["-\\$90", "-$90"], ["+\\$1{,}234.50", "+$1,234.50"], ["−\\$90", "−$90"],
			["€90", "€90"], ["£1{,}234.50", "£1,234.50"], ["¥500", "¥500"],
			["\\text{\\$90}", "$90"], ["\\text{\\$}12", "$12"], ["(\\$1{,}000.00)", "($1,000.00)"],
			["\\textdollar{}90", "$90"], ["\\text{\\textdollar}90", "$90"],
			["(\\$80.50),", "($80.50),"], ["\\text{\\$90};", "$90;"],
		] as const) {
			const html = render("Amount $" + body + "$.");
			assert.ok(!html.includes("katex"), body);
			assert.equal(shown(html), "Amount " + expected + ".");
		}
	});

	it("keeps losses beside bracketed labels as text, without creating a link", () => {
		const html = renderTool("[Loss]$(\\$1,000)$ and \\((\\$4.50)\\).");
		assert.doesNotMatch(html, /<a\b|katex/);
		assert.equal(shown(html), "[Loss]($1,000) and ($4.50).");
	});

	it("keeps punctuation inside or outside the math delimiters on the prose baseline", () => {
		const inside = renderTool("Cost $\\$90.$ Ask $\\$86,$ then \\(\\$7.50;\\) net $\\$6$.");
		const outside = renderTool("Cost $\\$90$. Ask $\\$86$, then \\(\\$7.50\\); net $\\$6$.");
		assert.equal(shown(inside), shown(outside));
		assert.doesNotMatch(inside + outside, /katex|lh-nobreak/);
		assert.equal(shown(inside), "Cost $90. Ask $86, then $7.50; net $6.");
	});

	it("leaves malformed groupings, units and expressions to the math renderer", () => {
		for (const body of ["x + 1", "\\$90 - \\$6", "3", "\\$5x", "5\\$10", "x = \\$5",
			"\\$90^2", "\\$1,2", "\\$", "n\\$5", "\\$30\\text{M}", "\\text{\\$12} + 4", "\\$5!"]) {
			const html = render("Math $" + body + "$.");
			assert.equal(formulas(html), 1, body);
			assert.ok(!html.includes("katex-error"), body);
		}
	});

	for (const [surface, draw] of [["a message", render], ["a tool's text", renderTool]] as const) {
		it(`${surface}: PROBE currency amounts render as normal prose with punctuation intact`, () => {
			const html = draw(PROBE_LINE);
			assert.equal(formulas(html), 0, "no KaTeX span");
			assert.ok(!html.includes("lh-nobreak"), "no inline-block punctuation wrapper");
			assert.equal(shown(html), "Inventory cost $90. Replacement $74; fair value $86; commission $6");
		});

		it(`${surface}: legacy \\(\\$1{,}234.50\\) and native $\\$1,234.50$ render as normal prose`, () => {
			const html = draw("Legacy \\(\\$1{,}234.50\\) and native $\\$1,234.50$, plus $-\\$90$ and **$\\$86$**.");
			assert.equal(formulas(html), 0);
			assert.ok(!html.includes("lh-nobreak"));
			assert.equal(shown(html), "Legacy $1,234.50 and native $1,234.50, plus -$90 and $86.");
			assert.equal(parseHTML(html).document.querySelector("strong")?.textContent, "$86");
		});

		it(`${surface}: prices preserve adjacent Markdown emphasis and literal code`, () => {
			for (const price of ["$\\$90$", "\\(\\$90\\)", "$\\text{\\$90}$"]) {
				const source = price + "**$x$** and `$€100$`, ``$\\$100$``.";
				const { document } = parseHTML(draw(source));
				assert.equal(document.querySelector("strong .katex")?.getAttribute("data-tex"), "x", source);
				assert.deepEqual([...document.querySelectorAll("code")].map(code => code.textContent), ["$€100$", "$\\$100$"]);
				assert.equal(document.querySelector("[data-price-tex]")?.textContent, "$90");
			}
		});

		it(`${surface}: keeps inline code between bare prices, wrapped prices and real formulas`, () => {
			const html = draw("Paid $5 and $6. Try `$\\$80$`, then `\\(x\\)`. Fee $\\$90$, sum $x + 1$.");
			assert.equal(shown(html), "Paid $5 and $6. Try $\\$80$, then \\(x\\). Fee $90, sum [math].");
			assert.deepEqual([...parseHTML(html).document.querySelectorAll("code")].map(node => node.textContent), ["$\\$80$", "\\(x\\)"]);
			const math = draw("The $5 + `x`$ formula and $\\text{`x`} = \\$90$.");
			assert.equal(formulas(math), 2);
			assert.doesNotMatch(math, /katex-error|<code/);
		});

		it(`${surface}: a price in another table cell cannot hide inline code`, () => {
			for (const [source, code, count] of [
				["| Cost | Fee | Example |\n|---|---|---|\n| $5 | \\$75 | `$HOME` |", "$HOME", 0],
				["| Cost | Fee | Example | Math |\n|---|---|---|---|\n| $5 | \\$75 | `\\(x\\)` | $x$ |", "\\(x\\)", 1],
			] as const) {
				const { document } = parseHTML(draw(source));
				assert.deepEqual([...document.querySelectorAll("td")].slice(0, 3).map(cell => cell.textContent), ["$5", "$75", code]);
				assert.equal(document.querySelectorAll(".katex").length, count);
			}
		});

		it(`${surface}: keeps real formulas, display math, code, escaped and bare currency working alongside`, () => {
			const source = [
				"Cost $\\$90$ (escaped \\$10, bare $5 and $6), margin $\\$90 - \\$6$, formula $x + 1$, integer $3$.",
				"",
				"$$",
				"\\$90",
				"$$",
				"",
				"Inline code `$\\$90$` and display \\[\\$74\\].",
			].join("\n");
			const html = draw(source);
			assert.ok(!html.includes("katex-error"), "no KaTeX error");
			assert.equal(formulas(html), 5, "three inline formulas plus two display equations stay math");
			assert.match(shown(html), /Cost \$90 \(escaped \$10, bare \$5 and \$6\), margin \[math\], formula \[math\], integer \[math\]\./);
			assert.match(html, /<code[^>]*>\$\\\$90\$<\/code>/);
		});
	}

	it("preserves streaming output without spurious formulas", () => {
		mathCacheForTests.clear();
		for (let end = 1; end <= PROBE_LINE.length; end++) {
			const html = renderToStaticMarkup(<MessageResponse streaming>{PROBE_LINE.slice(0, end)}</MessageResponse>);
			assert.doesNotMatch(html, /katex/, PROBE_LINE.slice(0, end));
		}
		for (const complete of [
			"Inventory cost $\\$90$.",
			"Inventory cost $\\$90$. Replacement $\\$74$;",
			PROBE_LINE,
		]) {
			const html = renderToStaticMarkup(<MessageResponse streaming>{complete}</MessageResponse>);
			assert.equal(formulas(html), 0);
			assert.ok(!html.includes("katex-error"), complete);
			assert.equal(html, render(complete));
		}
		for (const amount of ["\\(\\$1{,}234.50\\)", "$(\\$90)$", "$\\text{\\$90}$", "$\\text{\\$}90$", "$\\text{-\\$90}$", "$-\\$ 90$"]) {
			for (let end = 1; end <= amount.length; end++) {
				const prefix = amount.slice(0, end);
				const html = renderToStaticMarkup(<MessageResponse streaming>{prefix}</MessageResponse>);
				assert.doesNotMatch(html, /katex/, prefix);
			}
		}
		const mixed = "Cost $\\$90$; margin $\\$90 - \\$6$ and $x + 1$.";
		const streamed = renderToStaticMarkup(<MessageResponse streaming>{mixed}</MessageResponse>);
		assert.equal(formulas(streamed), 2);
		assert.ok(!streamed.includes("katex-error"));
		assert.equal(shown(streamed), "Cost $90; margin [math] and [math].");
	});

	it("repairs only a streaming amount at the end of prose, without changing the cached final output", () => {
		const partial = "Inventory $\\$1{,}234.5";
		for (const element of [
			<ToolContentResponse key="tool" streaming>{partial}</ToolContentResponse>,
			<Reasoning key="reasoning" open isStreaming><ReasoningContent>{partial}</ReasoningContent></Reasoning>,
		]) {
			const html = renderToStaticMarkup(element);
			assert.doesNotMatch(html, /katex/);
			assert.match(html, /Inventory \$1,234\.5/);
		}
		assert.equal(transformMathDelimiters(partial), partial);
		assert.equal(transformMathDelimiters(partial, true), "Inventory \\$1,234.5");
		assert.equal(transformMathDelimiters(partial), partial);
		assert.equal(transformMathDelimiters("Cost $x$\\$90", true), "Cost $x$\\$90");
		for (const source of ["`$\\$90`", "```tex\n$\\$90", "    $\\$90", "\\$\\$90", "$$\\$90"]) {
			assert.equal(transformMathDelimiters(source, true), source);
		}
	});

	it("is idempotent on stand-alone inline currency transforms", () => {
		for (const source of [PROBE_LINE, "\\(\\$1{,}234.50\\)", "$\\$1,234.50$", "$-\\$90$", "Cost $5 and $\\$90$."]) {
			const once = transformMathDelimiters(source);
			assert.equal(transformMathDelimiters(once), once, source);
		}
	});

	it("counts only typeset formulas in the collapsed question preview", () => {
		const source = "Paid $\\$90$; commission \\(\\$6\\); total $x$.";
		const { document } = parseHTML(renderToStaticMarkup(<QuestionPreview>{source}</QuestionPreview>));
		const line = document.querySelector("[data-preview-line]")!;
		assert.match(line.textContent!, /^Paid \$90; commission \$6; total /);
		assert.deepEqual([...line.querySelectorAll(".katex")].map(node => node.getAttribute("data-tex")), ["x"]);
	});

	it("keeps the Markdown used by earlier whole-table citations and copies", () => {
		const { document } = parseHTML(render("| Amount | Price |\n|---|---|\n| $\\$90$ | \\(\\$74\\) |"));
		const table = document.querySelector("[data-selection-markdown]")!;
		assert.equal(table.getAttribute("data-selection-markdown"),
			"| Amount | Price |\n| --- | --- |\n| $\\text{\\textdollar}90$ | $$\\$74$$ |");
		assert.deepEqual([...table.querySelectorAll("td")].map(cell => cell.textContent), ["$90", "$74"]);
		assert.doesNotMatch(table.innerHTML, /katex/);
	});

	it("resolves old price quotes, including their context, alongside current partial selections", () => {
		for (const [source, tex] of [["$\\$90$", "\\text{\\textdollar}90"], ["\\(\\$90\\)", "\\$90"]] as const) {
			const html = render("Paid " + source + ". Sold " + source + ".");
			const { document } = parseHTML('<html><body><div data-source-message-id="m">' + html + "</div></body></html>");
			// Linkedom doesn't implement text offsets. Record both real DOM endpoints.
			Object.assign(document, { createRange: () => ({
				setStart(node: Node, offset: number) { Object.assign(this, { startContainer: node, startOffset: offset }); },
				setEnd(node: Node, offset: number) { Object.assign(this, { endContainer: node, endOffset: offset }); },
			}) });
			const quote = "$" + tex + "$";
			const old = "Paid " + quote + ". Sold " + quote + ".";
			const current = "Paid $90. Sold $90.";
			const range = (text: string, target: string) => {
				const from = text.lastIndexOf(target);
				return resolveCitationRange(document.body, "m", createTextSelector(text, from, from + target.length)!);
			};
			const p = document.querySelector("p")!;
			const price = p.querySelectorAll("[data-price-tex]")[1]!;
			const oldPrice = range(old, quote)!;
			assert.equal(oldPrice.startContainer, p);
			assert.equal(p.childNodes[oldPrice.startOffset], price);
			assert.equal(oldPrice.endOffset, oldPrice.startOffset + 1);
			assert.equal(range(old, ".")?.startContainer, p.lastChild, "the old prefix identifies the second period");
			const digits = range(current, "90")!;
			assert.equal(digits.startContainer, price.firstChild);
			assert.deepEqual([digits.startOffset, digits.endOffset], [1, 3]);
			assert.equal(resolveCitationRange(document.body, "m", createTextSelector(quote, 0, quote.length)!), null);
		}
	});

	it("preserves selection text and Markdown copying for stand-alone currency beside formulas", () => {
		const html = render("Inventory cost $\\$90$; gain is $x + 1$.");
		const { document } = parseHTML(`<html><body><div data-source-message-id="m1">${html}</div></body></html>`);
		const source = document.querySelector('[data-source-message-id="m1"]')!;
		const { text } = readSourceText([source]);
		assert.equal(text, "Inventory cost $90; gain is $x + 1$.");
		const copyRoot = document.createElement("div");
		copyRoot.innerHTML = source.innerHTML;
		for (const katex of copyRoot.querySelectorAll(".katex")) {
			const marker = document.createElement("span");
			marker.setAttribute("data-selection-tex", katex.getAttribute("data-tex") ?? "");
			marker.textContent = "formula";
			katex.replaceWith(marker);
		}
		const copied = selectedHtmlToMarkdown(copyRoot);
		const rerendered = render(copied);
		assert.equal(formulas(rerendered), 1);
		assert.equal(shown(rerendered), "Inventory cost $90; gain is [math].");
	});
});
