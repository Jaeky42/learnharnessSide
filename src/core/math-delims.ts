/** Shared Markdown/TeX boundaries for legacy delimiter compatibility and
 * display-only tool-content recovery. Source arguments are never rewritten. */
import {
	canParseTex, knownTexCommand, mapMathContent, numericPercentEscape, outsideTexComments,
	readContentSpans, recoverDocumentLayout, texRanges,
} from "./content-reader.ts";
export { isMoneyPair } from "./content-reader.ts";

/** FORK (performance): a bounded string-keyed memo for the two
 * pure text functions below, so an unchanged string isn't parsed again on a
 * remount or re-render. Oldest entries go first, by entry count and by the
 * characters held. A string that only extends the previous input is a
 * streaming prefix and is computed without being stored, so a reply being
 * written never fills the cache with its own prefixes. */
export const MATH_CACHE_MAX_ENTRIES = 1000;
export const MATH_CACHE_MAX_CHARS = 2_000_000;
function boundedMemo(compute: (text: string) => string) {
	const entries = new Map<string, string>();
	let chars = 0, previous = "";
	const fn = (text: string): string => {
		const hit = entries.get(text);
		if (hit !== undefined) return hit;
		const result = compute(text);
		const growing = previous !== "" && text.length > previous.length && text.startsWith(previous);
		previous = text;
		if (growing || text === "" || text.length + result.length > MATH_CACHE_MAX_CHARS / 4) return result;
		entries.set(text, result);
		chars += text.length + result.length;
		for (const [key, value] of entries) {
			if (entries.size <= MATH_CACHE_MAX_ENTRIES && chars <= MATH_CACHE_MAX_CHARS) break;
			entries.delete(key); chars -= key.length + value.length;
		}
		return result;
	};
	return { fn, stats: () => ({ entries: entries.size, chars }), clear: () => { entries.clear(); chars = 0; previous = ""; } };
}

const escaped = (text: string, i: number) => {
	let n = 0; while (i > 0 && text[--i] === "\\") n++;
	return n % 2 === 1;
};

/** Preserve the legacy list-continuation policy: indented display math
 * degrades to inline rather than disrupting list structure. Literal code
 * indentation is already protected by the shared reader. */
function indented(text: string, i: number): boolean {
	const prefix = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
	return prefix.length > 0 && /^[ \t]+$/.test(prefix);
}
function blockPosition(text: string, i: number): boolean {
	return /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", i - 1) + 1, i));
}

/** micromark closes native single-dollar spans at escaped dollars too.
 * Replace an intended literal dollar with equivalent dollar-free TeX before
 * tokenization. Code, prose, unbalanced spans and display dollars stay raw. */
function replaceEscapedDollars(content: string): string {
	let out = "";
	for (let i = 0; i < content.length; i++) {
		if (content[i] === "\\" && content[i + 1] === "$" && !escaped(content, i)) {
			out += "\\text{\\textdollar}"; i++;
		} else out += content[i];
	}
	return out;
}

/** Read old \(...\)/\[...\] syntax without touching literal content or
 * reparsing native math as Markdown. Dollar authoring remains native.
 * FORK (money is not math): the reader names the dollars that open a money
 * pair (`isMoneyPair` in content-reader.ts); each is escaped here so the
 * Markdown reader shows it as text and pairs the later dollars as the reader
 * did. Display only: the stored text is never rewritten. */
const transformMemo = boundedMemo(transformMathDelimitersUncached);
export function transformMathDelimiters(markdown: string, streaming = false): string {
	// FORK (money is not math): while a price streams, micromark treats
	// the escaped dollar in an unfinished $\$90 as a closing delimiter.
	// Only repair that temporary suffix. Keep it out of the completed cache.
	const partial = streaming && /(?<![\\$])\$[ \t]*(?:\([ \t]*)?(?:[+−-][ \t]*)?(?:\\text\{[ \t]*(?:[+−-][ \t]*)?)?\\\$[\d,{}.;: \t]*\)?$/.exec(markdown);
	return partial ? transformMathDelimitersUncached(markdown, partial[0]) : transformMemo.fn(markdown);
}
function transformMathDelimitersUncached(markdown: string, partial?: string): string {
	const money: number[] = [];
	const spans = readContentSpans(markdown, money);
	let nextMoney = 0;
	/** A prose span with a backslash put before each money dollar in it. */
	const withMoneyEscaped = (raw: string, start: number): string => {
		const end = start + raw.length;
		while (nextMoney < money.length && money[nextMoney]! < start) nextMoney++;
		if (nextMoney >= money.length || money[nextMoney]! >= end) return raw;
		let out = "", from = 0;
		for (; nextMoney < money.length && money[nextMoney]! < end; nextMoney++) {
			const at = money[nextMoney]! - start;
			out += raw.slice(from, at) + "\\"; from = at;
		}
		return out + raw.slice(from);
	};
	let offset = 0;
	return spans.map(span => {
		const start = offset; offset += span.raw.length;
		if (span.kind === "prose") {
			if (partial && offset === markdown.length && span.raw.endsWith(partial)) {
				// Keep a loss after a bracketed label from becoming a link.
				const price = partial.slice(1).replace(/\\text\{|[{} \t]/g, "").replace("(", "&#40;");
				return withMoneyEscaped(span.raw.slice(0, -partial.length), start) + price;
			}
			return withMoneyEscaped(span.raw, start);
		}
		if (span.kind !== "math") return span.raw;
		if (span.open === "$") return "$" + replaceEscapedDollars(span.body) + span.close;
		if (span.open !== "\\(" && span.open !== "\\[") return span.raw;
		const body = span.body.trim();
		if (!body) return span.raw;
		if (span.open === "\\(") return `$$${body}$$`;
		if (indented(markdown, start)) return `$$${body.replace(/\s*\n\s*/g, " ")}$$`;
		const before = blockPosition(markdown, start) ? "" : "\n\n";
		const end = start + span.raw.length;
		const after = end === markdown.length || markdown[end] === "\n" ? "" : "\n\n";
		return `${before}$$\n${body}\n$$${after}`;
	}).join("");
}

const DEBRIS: Record<string, string> = {
	"\b": "\\b", "\t": "\\t", "\v": "\\v", "\f": "\\f", "\r": "\\r",
};

/** Recover JSON-swallowed command prefixes only in recognized math, never
 * in code or genuine TeX comments. Restore all debris in one pass. Physical
 * display newlines and CRLF remain source whitespace. Inline LF recovery is
 * limited to complete known n-command names. Under the approved typical-
 * model-authoring policy this includes newline+u→nu in inline math only;
 * already-correct commands are never decoded into whitespace. */
export function restoreMathEscapes(text: string): string {
	if (!/[\b\t\n\v\f\r]/.test(text)) return text;
	return mapMathContent(text, (body, display) => outsideTexComments(body, part => {
		const restored = part.replace(/[\b\t\v\f\r]/g, (char, offset: number) => {
			if (char === "\r" && part[offset + 1] === "\n") return char;
			const suffix = /^[A-Za-z]+/.exec(part.slice(offset + 1))?.[0];
			return suffix && knownTexCommand(DEBRIS[char]!.slice(1) + suffix) ? DEBRIS[char]! : char;
		});
		if (display) return restored;
		return restored.replace(/\n([A-Za-z]+)/g, (whole, suffix: string) =>
			knownTexCommand("n" + suffix) ? "\\n" + suffix : whole);
	}));
}

const commandSymbol = /[,;:!|{}%]/;
const UNIT_TEXT_COMMANDS = new Set([
	"text", "mathrm", "rm", "mathsf", "mathbf",
	"Omega", "mu", "circ", "degree",
]);

function isOverescapedControlSpace(
	inner: string,
	offset: number,
	runLength: number,
	allowBareInlineUnit: boolean,
): boolean {
	// A quantity followed by an equally encoded unit-like command is
	// evidence for a control space, not proof of the author's intent.
	if (!/[\d}\])][ \t]*$/.test(inner.slice(0, offset))) return false;
	const afterSpace = inner.slice(offset + runLength + 1);
	const follow = /^(\\+)([A-Za-z]+)/.exec(afterSpace);
	if (follow && follow[1]!.length === runLength) {
		return UNIT_TEXT_COMMANDS.has(follow[2]!) && knownTexCommand(follow[2]!);
	}
	// Bare unit symbols are less distinctive. Only infer them at the end of
	// an inline expression with independent evidence of the same escaping.
	return allowBareInlineUnit && /^[A-Za-z°Ωμ℃]{1,3}(?:\/[A-Za-z°Ωμ℃]{1,3})?(?:\^(?:\{[-+]?\d+\}|\d))?\s*$/.test(afterSpace);
}

/** Decode prefixes and row separators according to ORIGINAL TeX context.
 * A native pair is literal; an encoded pair supplies a factor, so an encoded
 * four-backslash row becomes TWO, never a command prefix. Unknown commands
 * without that structural evidence are left alone. */
function recoverCommandRuns(inner: string, display: boolean): string {
	const ranges = texRanges(inner);
	const inlineFactors = new Set<number>();
	if (!display) for (const m of inner.matchAll(/(\\+)([A-Za-z]+)/g)) {
		if (m[1]!.length % 2 !== 0 || m[2]!.length <= 1) continue;
		if (!ranges.some(r => m.index >= r.start && m.index < r.end) && knownTexCommand(m[2]!)) {
			inlineFactors.add(m[1]!.length);
		}
	}
	const recovered = inner.replace(/\\+/g, (run: string, offset: number) => {
		const contexts = ranges.filter(r => offset >= r.start && offset < r.end);
		if (contexts.some(r => r.kind === "row" || r.kind === "comment") || run.length % 2 !== 0) return run;
		const next = inner[offset + run.length] ?? "";
		const encoded = contexts.filter(r => r.kind === "encoded").at(-1);
		const word = /^[A-Za-z]+/.exec(inner.slice(offset + run.length))?.[0];
		if (encoded) {
			const factor = encoded.factor!;
			const rows = run.length % (2 * factor) === 0;
			const command = word
				? knownTexCommand(word)
				: next === " "
					? run.length === factor && isOverescapedControlSpace(inner, offset, run.length, false)
					: commandSymbol.test(next);
			if (run.length % factor === 0 && (rows || command)) return "\\".repeat(run.length / factor);
			return run;
		}
		if (next === "%") return numericPercentEscape(inner, offset + run.length) ? "\\" : run;
		if (word) return word.length > 1 && knownTexCommand(word) ? "\\" : run;
		if (next === " ") return isOverescapedControlSpace(inner, offset, run.length, inlineFactors.has(run.length)) ? "\\" : run;
		return next && commandSymbol.test(next) ? "\\" : run;
	});
	// Structural evidence is primary (parse success cannot prove row
	// preservation). As an additional guard, never turn parseable source into
	// a parse failure through partial command recovery.
	if (recovered !== inner && !canParseTex(recovered, display) && canParseTex(inner, display)) return inner;
	return recovered;
}

export function healOverescapedCommands(text: string): string {
	return text.includes("\\\\") ? mapMathContent(text, recoverCommandRuns) : text;
}

/** Presentation-only, language-independent recovery. Shape parsing, saved
 * identities, grading and model history must use the unprojected source. */
const repairMemo = boundedMemo(repairMathForDisplayUncached);
export const repairMathForDisplay: (text: string) => string = repairMemo.fn;
/** For tests: how much each cache holds, and emptying both. */
export const mathCacheForTests = {
	stats: () => ({ transform: transformMemo.stats(), repair: repairMemo.stats() }),
	clear: () => { transformMemo.clear(); repairMemo.clear(); },
};
function repairMathForDisplayUncached(text: string): string {
	return healOverescapedCommands(restoreMathEscapes(recoverDocumentLayout(text)));
}
