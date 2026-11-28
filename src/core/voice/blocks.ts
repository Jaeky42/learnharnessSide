/**
 * FORK (voice): splits a teacher message's Markdown into prose pieces (which
 * the voice speaks) and visual pieces (which the board draws). Pure: no DOM,
 * no Node APIs. Safe for text that is still streaming: without `final`, the
 * last block is held back in `pending` until it is certainly complete, so for
 * any prefix P of T, `splitForVoice(P).pieces` is a prefix of
 * `splitForVoice(T).pieces` (and of the `final` split).
 */
import { readContentSpans } from "./../content-reader.ts";

export type VoiceVisualKind = "math" | "diagram" | "table" | "code";
export type VoicePiece =
	| { kind: "prose"; text: string }
	| { kind: "visual"; visual: VoiceVisualKind; source: string };
export interface VoiceSplit { pieces: VoicePiece[]; pending: string }

/** Fence languages the lesson draws as a picture: mermaid by the lesson's own
 * renderer (`BUILTIN_MERMAID_LANGUAGE`, components/plugin-renderers.tsx) and
 * smiles, abc and tikz by the Rich code blocks plugin
 * (`RICH_DRAWING_LANGUAGES`, components/phone/rich-drawing-frame.tsx). */
export const VOICE_DIAGRAM_LANGUAGES: readonly string[] = ["mermaid", "smiles", "abc", "tikz"];

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])\s+/;
const TABLE_DELIM = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const IMAGE_ONLY = /^!\[[^\]]*\]\([^)]*\)$/;

function fenceOpener(line: string): { char: string; len: number; lang: string } | null {
	const m = FENCE_OPEN.exec(line);
	if (!m) return null;
	if (m[1]![0] === "`" && m[2]!.includes("`")) return null;
	const lang = (m[2]!.trim().split(/\s+/)[0] ?? "").toLowerCase();
	return { char: m[1]![0]!, len: m[1]!.length, lang };
}
const fenceCloses = (line: string, open: { char: string; len: number }) => {
	const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
	return !!m && m[1]![0] === open.char && m[1]!.length >= open.len;
};
const isTableStart = (line: string, next: string | undefined) =>
	next !== undefined && line.includes("|") && TABLE_DELIM.test(next) && next.includes("-") && (next.includes("|") || line.trim().length > 0);
const interrupts = (line: string) => fenceOpener(line) !== null || HEADING.test(line) || HR.test(line);

/** Display math that opened and never closed, inside text already read. */
function unclosedAt(text: string): number {
	let at = -1;
	try {
		let offset = 0;
		for (const span of readContentSpans(text)) {
			if (span.kind === "prose") {
				const m = /(?:^|[^\\])(\$\$|\\\[)/.exec(span.raw);
				if (m) { at = offset + m.index + m[0].length - m[1]!.length; break; }
			}
			offset += span.raw.length;
		}
	} catch { /* unreadable: treat as closed */ }
	return at;
}

/** A paragraph-like block's text → pieces, with display math split out. */
function proseBlock(text: string, final: boolean): VoicePiece[] {
	const out: VoicePiece[] = [];
	let prose = "";
	const flush = () => {
		const t = prose.trim();
		prose = "";
		if (t) out.push({ kind: "prose", text: t });
	};
	const visual = (visual: VoiceVisualKind, source: string) => {
		flush();
		const s = source.trim();
		if (s) out.push({ kind: "visual", visual, source: s });
	};
	if (IMAGE_ONLY.test(text.trim())) return [{ kind: "visual", visual: "diagram", source: text.trim() }];
	let spans;
	try { spans = readContentSpans(text); } catch { spans = [{ kind: "prose" as const, raw: text }]; }
	for (const span of spans) {
		if (span.kind === "math" && (span.display || span.open.startsWith("$$") || span.open === "\\[")) visual("math", span.raw);
		else if (span.kind === "prose" && final) {
			const m = /(?:^|[^\\])(\$\$|\\\[)/.exec(span.raw);
			if (m) {
				const cut = m.index + m[0].length - m[1]!.length;
				prose += span.raw.slice(0, cut);
				visual("math", span.raw.slice(cut));
			} else prose += span.raw;
		} else prose += span.raw;
	}
	flush();
	return out;
}

export function splitForVoice(markdown: string, opts?: { final?: boolean }): VoiceSplit {
	const final = opts?.final === true;
	try {
		return run(String(markdown ?? "").replace(/\r\n?/g, "\n"), final);
	} catch {
		const whole = String(markdown ?? "");
		if (!final) return { pieces: [], pending: whole };
		const text = whole.trim();
		return { pieces: text ? [{ kind: "prose", text }] : [], pending: "" };
	}
}

function run(text: string, final: boolean): VoiceSplit {
	const all = text.split("\n");
	// The last element is a partial line unless the text is final.
	const partial = final ? undefined : all.pop()!;
	const lines = all;
	const pieces: VoicePiece[] = [];
	let i = 0;
	let consumedTo = 0; // index of the first line not yet emitted
	const rest = () => lines.slice(consumedTo).concat(partial === undefined ? [] : [partial]).join("\n");
	const done = (to: number) => { i = to; consumedTo = to; };
	const holdBack = (): VoiceSplit => ({ pieces, pending: rest() });

	while (i < lines.length) {
		const line = lines[i]!;
		if (!line.trim()) { done(i + 1); continue; }
		if (HR.test(line) && !LIST_ITEM.test(line)) { done(i + 1); continue; }
		if (HEADING.test(line)) {
			pieces.push({ kind: "prose", text: line.trim() });
			done(i + 1);
			continue;
		}
		const open = fenceOpener(line);
		if (open) {
			let j = i + 1;
			while (j < lines.length && !fenceCloses(lines[j]!, open)) j++;
			if (j >= lines.length) {
				if (!final) return holdBack();
				const source = lines.slice(i).join("\n").replace(/\s+$/, "");
				pieces.push({ kind: "visual", visual: VOICE_DIAGRAM_LANGUAGES.includes(open.lang) ? "diagram" : "code", source });
				done(lines.length);
				break;
			}
			pieces.push({
				kind: "visual",
				visual: VOICE_DIAGRAM_LANGUAGES.includes(open.lang) ? "diagram" : "code",
				source: lines.slice(i, j + 1).join("\n"),
			});
			done(j + 1);
			continue;
		}
		const next = i + 1 < lines.length ? lines[i + 1] : undefined;
		// A table: a header line over a delimiter row, then rows to a blank line.
		if (line.includes("|") && isTableStart(line, next)) {
			let j = i + 2;
			while (j < lines.length && lines[j]!.trim() && lines[j]!.includes("|")) j++;
			if (j >= lines.length && !final) return holdBack();
			pieces.push({ kind: "visual", visual: "table", source: lines.slice(i, j).join("\n").trim() });
			done(j);
			continue;
		}
		// A list: item lines, lazy and indented continuations, blank lines when
		// the next non-blank line still belongs to it.
		if (LIST_ITEM.test(line)) {
			let j = i + 1;
			let fence: { char: string; len: number } | null = null;
			let ended = false;
			while (j < lines.length) {
				const l = lines[j]!;
				if (fence) { if (fenceCloses(l.trim(), fence)) fence = null; j++; continue; }
				const f = fenceOpener(l.trim());
				if (!l.trim()) {
					let k = j + 1;
					while (k < lines.length && !lines[k]!.trim()) k++;
					if (k >= lines.length) { j = k; break; }
					const n = lines[k]!;
					if (/^ {2,}\S/.test(n) || LIST_ITEM.test(n)) { j = k; continue; }
					ended = true;
					break;
				}
				if (f && /^ {2,}/.test(l)) { fence = f; j++; continue; }
				if (!/^ /.test(l) && !LIST_ITEM.test(l) && interrupts(l)) { ended = true; break; }
				j++;
			}
			if (!ended && j >= lines.length && !final) return holdBack();
			let end = j;
			while (end > i && !lines[end - 1]!.trim()) end--;
			pieces.push({ kind: "prose", text: lines.slice(i, end).join("\n").trim() });
			done(Math.max(j, end));
			continue;
		}
		// A paragraph, blockquote or the like: to a blank line or an interrupt;
		// display math left open carries on over blank lines.
		let j = i + 1;
		for (;;) {
			while (j < lines.length && lines[j]!.trim() && !interrupts(lines[j]!)) j++;
			if (j < lines.length && unclosedAt(lines.slice(i, j).join("\n")) >= 0) { j++; continue; }
			break;
		}
		if (j >= lines.length) {
			if (!final) return holdBack();
		}
		const block = lines.slice(i, j).join("\n");
		if (!final && unclosedAt(block) >= 0) return holdBack();
		pieces.push(...proseBlock(block, final));
		done(j);
	}
	if (final) return { pieces, pending: "" };
	return { pieces, pending: rest() };
}
