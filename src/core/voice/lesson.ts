/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): the fixed
 * parts of a call for a real lesson. Pure, browser-safe, no imports beyond
 * the trial's own rules.
 *
 *   - the voice's instructions, word for word as the owner approved them;
 *   - the session's startup config (the trial's default model, the voice
 *     `marin`, the speech wake policy and a 3-minute idle timeout);
 *   - the numbers of the silence rule and the server's limits;
 *   - a conservative token estimate and the split of a text to fit one
 *     appended commentary (at most 500 tokens, GPT-Live's limit).
 */

import { LIVE_DEFAULT_MODEL, LIVE_DEFAULT_VOICE, type LiveModel, type LiveSessionConfig, type LiveVoice } from "./live.ts";

/** The voice's instructions (fixed for a call). Approved by the owner with the plan; change a word only with the owner's approval. */
export const VOICE_LESSON_INSTRUCTIONS = [
	"You are the voice of a tutor in a learning app. The learner sees a screen with a board and a question box. You do not decide what is taught: the app hands you the lesson piece by piece, and you say it.",
	"",
	"- Always speak the language the lesson material is written in, whatever your voice's own accent.",
	"- Say each piece in your own words, naturally and briefly, the way a person explains something across a table. Do not add facts, examples or steps you were not given.",
	"- Formulas, diagrams and tables are on the board. Point to them (\"on the board you can see…\"). Do not read symbols out one by one.",
	"- When the learner speaks, stop and listen.",
	"- If the learner asks you to repeat or rephrase something you were given, do it.",
	"- If the learner asks anything that goes beyond what you were given, do not answer from your own knowledge. Say that you will check, and hand the question over.",
	"- When you are given a question to ask, ask it and read its options with their letters. Never hint at the answer. You do not know the answer until you are told the result.",
	"- When the learner answers, do not judge the answer yourself. Wait for the result, then tell them.",
	"- While the next part is being prepared you may say so in a few words. Do not fill the wait with new material.",
].join("\n");

/**
 * The note to the teacher (decision 9), approved by the owner with the plan:
 * added to the one model request of a turn the learner takes by voice, never
 * stored or shown. Change a word only with the owner's approval.
 */
export const VOICE_TEACHER_NOTE = "The learner is taking this part of the lesson by voice. A voice will speak your message aloud, and the learner sees a board that shows only your formulas, diagrams and tables. Keep this step short: one idea, three to five sentences of prose. Put anything that has to be seen in a block of its own (a formula, a diagram, a table) and refer to it in the prose. End with a question, as usual. Do not mention this note.";

// ─── The numbers ─────────────────────────────────────────────────────────────

/**
 * Rule 8, as the service allows it: the call pauses itself after this long with
 * nobody speaking. The plan said 3 minutes; GPT-Live refuses a session whose
 * idle_timeout_s is above 60 ("Expected a value <= 60", met on the owner's
 * iPhone), so it is the most the service takes, and the trial page's value.
 */
export const VOICE_IDLE_TIMEOUT_S = 60;
/** Rule 8: the page ends a call that has stayed paused this long. */
export const VOICE_PAUSED_END_MS = 10 * 60 * 1000;
/** Rule 8: the server ends any call this old. */
export const VOICE_SERVER_MAX_MS = 2 * 60 * 60 * 1000;
/** The page tells the server it is still there this often. */
export const VOICE_ALIVE_EVERY_MS = 60 * 1000;
/** The server ends a call whose page has said nothing for this long (a closed tab, a page that vanished). */
export const VOICE_SERVER_LEASE_MS = 10 * 60 * 1000;
/** At most this many lesson calls open on one server at once. */
export const VOICE_MAX_CALLS = 8;
/** GPT-Live's limit for one appended commentary, thinking or instruction. */
export const VOICE_COMMENTARY_MAX_TOKENS = 500;
/** The share of a commentary a lesson piece may take; the rest is the hand-over's own words. */
export const VOICE_PIECE_MAX_TOKENS = 400;

/** The session's startup config for a lesson call. */
export function lessonSessionConfig({ model = LIVE_DEFAULT_MODEL, voice = LIVE_DEFAULT_VOICE }: { model?: LiveModel; voice?: LiveVoice } = {}): LiveSessionConfig {
	return {
		model,
		audio: { output: { voice } },
		instructions: VOICE_LESSON_INSTRUCTIONS,
		delegation: { type: "client" },
		idle_timeout_s: VOICE_IDLE_TIMEOUT_S,
		wake_policy: { type: "speech" },
		store: false,
	};
}

// ─── Fitting a commentary ────────────────────────────────────────────────────

/**
 * A token count that never reads low: a character outside ASCII counts as a
 * whole token (Chinese, Japanese, accented letters), and ASCII text as one
 * token per three characters (English runs at about four).
 */
export function estimateVoiceTokens(text: string): number {
	let ascii = 0;
	let other = 0;
	for (const ch of text) {
		if (ch.charCodeAt(0) < 128) ascii++;
		else other++;
	}
	return Math.ceil(ascii / 3) + other;
}

/** Sentences, each with its trailing space, in order (joining them gives the text back). */
function sentences(text: string): string[] {
	const out: string[] = [];
	let start = 0;
	let i = 0;
	while (i < text.length) {
		const ch = text[i]!;
		let end = -1;
		if ("。！？".includes(ch)) {
			end = i + 1;
			while (end < text.length && "。！？".includes(text[end]!)) end++;
		} else if (".!?".includes(ch)) {
			let j = i + 1;
			while (j < text.length && ".!?".includes(text[j]!)) j++;
			if (j >= text.length || /\s/.test(text[j]!)) end = j;
			else { i = j; continue; }
		}
		if (end === -1) { i++; continue; }
		while (end < text.length && /\s/.test(text[end]!)) end++;
		out.push(text.slice(start, end));
		start = end;
		i = end;
	}
	if (start < text.length) out.push(text.slice(start));
	return out;
}

/** A run with no sentence end that is still too long: cut at spaces, then anywhere. */
function cutLong(text: string, budget: number): string[] {
	const out: string[] = [];
	let current = "";
	for (const word of text.split(/(?<=\s)/)) {
		if (estimateVoiceTokens(current + word) <= budget) { current += word; continue; }
		if (current) out.push(current);
		current = "";
		if (estimateVoiceTokens(word) <= budget) { current = word; continue; }
		// One "word" longer than the budget (no spaces: a long CJK run, a URL).
		let piece = "";
		for (const ch of word) {
			if (estimateVoiceTokens(piece + ch) > budget) { out.push(piece); piece = ""; }
			piece += ch;
		}
		current = piece;
	}
	if (current) out.push(current);
	return out;
}

/**
 * The text cut at sentence ends into parts of at most `budget` tokens each
 * (by estimateVoiceTokens), in order. A sentence that alone is too long is cut at
 * spaces, and a run with no space anywhere. Whitespace at the cuts is
 * trimmed; nothing else is changed or lost.
 */
export function splitToBudget(text: string, budget: number = VOICE_PIECE_MAX_TOKENS): string[] {
	const trimmed = text.trim();
	if (!trimmed) return [];
	if (estimateVoiceTokens(trimmed) <= budget) return [trimmed];
	const parts: string[] = [];
	let current = "";
	for (const sentence of sentences(trimmed)) {
		if (estimateVoiceTokens(current + sentence) <= budget) { current += sentence; continue; }
		if (current.trim()) parts.push(current.trim());
		current = "";
		if (estimateVoiceTokens(sentence) <= budget) { current = sentence; continue; }
		const cut = cutLong(sentence, budget);
		const tail = cut.pop() ?? "";
		for (const c of cut) if (c.trim()) parts.push(c.trim());
		current = tail;
	}
	if (current.trim()) parts.push(current.trim());
	return parts;
}
