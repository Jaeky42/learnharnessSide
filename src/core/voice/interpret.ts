/**
 * FORK (voice, Phase 2 of docs/fork/plans/voice-session-plan.md): the
 * interpreter (decision 13). What the fixed rules (hear.ts) can't settle goes
 * to the learner's own teaching model with this prompt; its reply is read
 * strictly here, and anything that doesn't fit is "unclear". Pure,
 * browser-safe.
 *
 * The prompt is wording handed to a model, APPROVED BY THE OWNER with Phase 2
 * ("Approve both"): change a word only with the owner's approval. It is given the open question's words and options only, never
 * its correct answer or explanation (the server builds the question from the
 * record through voiceQuestionOf, which reads neither).
 */

import { snapConfidence } from "./hear.ts";
import type { VoiceQuestion } from "./handover.ts";

export type InterpretMode = "answer" | "confidence" | "idle";
export const INTERPRET_MODES: readonly InterpretMode[] = ["answer", "confidence", "idle"];

export interface VoiceInterpretation {
	/**
	 * "thinking": the learner is reasoning aloud and has given no answer;
	 * "submit": they asked for their answer to be sent as it is. Both only
	 * with a question open (modes answer and confidence); their other fields
	 * are always empty.
	 */
	kind: "answer" | "question" | "message" | "to-voice" | "thinking" | "submit" | "unclear";
	/** 0-based, in the question box's order. */
	options?: number[];
	dontKnow?: boolean;
	/** A written or free answer, or the message to the teacher. */
	text?: string;
	/** One of the bar's six stops; null when the learner gave none. */
	confidence?: number | null;
	/** The learner's own stated reason, in their words; null when none. */
	thinking?: string | null;
}

/** Longest utterance the interpreter takes. */
export const VOICE_UTTERANCE_MAX_CHARS = 2000;
/** Longest text or reason taken back from the model. */
const TEXT_MAX_CHARS = 2000;

export const UNCLEAR: VoiceInterpretation = { kind: "unclear" };

/**
 * The one more user message after a reply with no text at all (approved
 * wording): the server asks once more with it, on the same prompt.
 */
export const INTERPRET_RETRY_NOTE = "Your previous reply was empty. Reply now with the one JSON object and nothing else.";

const THINKING_BULLET = '- "thinking": they are thinking aloud or reasoning about the question and have not given an answer.';
const SUBMIT_BULLET = '- "submit": they asked for their answer to be sent as it is.';

const SHAPE = '{"kind": …, "options": [numbers], "dontKnow": true or false, "text": string or null, "confidence": 0, 30, 50, 70, 90, 100 or null, "thinking": string or null}';

function questionLines(question: VoiceQuestion): string[] {
	const lines = [`Question: ${question.prompt}`];
	if (question.details) lines.push(`Details: ${question.details}`);
	if (question.options.length > 0) {
		lines.push("Options, numbered from 0 in the order on screen:");
		question.options.forEach((option, i) => lines.push(`${i} = ${option.letter}: ${option.label}`));
		lines.push(question.multi ? "More than one option may be chosen." : "Exactly one option may be chosen.");
		if (question.kind === "ask") lines.push("An answer that is none of the options may be given in the learner's own words.");
		if (question.kind === "quiz") lines.push("The learner may also say they don't know.");
	} else {
		lines.push("It is answered in the learner's own words.");
	}
	return lines;
}

/**
 * The interpreter's prompt: a system text and the one user message (approved
 * wording). Short and literal; the model replies with one JSON object.
 */
export function interpreterPrompt(mode: InterpretMode, question: VoiceQuestion | null, utterance: string): { system: string; user: string } {
	const system = "You read what a learner said aloud in a spoken lesson and work out what they meant. You never answer the question yourself and never guess. Reply with one JSON object and nothing else.";
	const said = `The learner said: "${utterance}"`;
	if (mode === "idle" || !question) {
		return {
			system,
			user: [
				"No question is open. The lesson is waiting for the learner.",
				said,
				`Reply with JSON of this shape: ${SHAPE}`,
				'- "message": something for the teacher (a reply, a remark, a question about the lesson, a request to go on). "text": what they said, cleaned of filler words, in their words.',
				'- "to-voice": they asked the voice itself to repeat, slow down or wait.',
				'- "unclear": you can\'t tell, or it was only a sound or a filler.',
				'The other fields are null or empty.',
			].join("\n"),
		};
	}
	if (mode === "confidence") {
		return {
			system,
			user: [
				"The learner chose an answer to this question and was then asked how sure they are.",
				...questionLines(question),
				said,
				`Reply with JSON of this shape: ${SHAPE}`,
				'- "answer": they said how sure they are. "confidence": the nearest of 0, 30, 50, 70, 90, 100 to what they said (a value exactly between two goes to the higher). If they also changed their answer, "options" holds the new choice, otherwise [].',
				'- "question": they asked the tutor something instead.',
				'- "to-voice": they asked the voice itself to repeat, slow down or wait.',
				THINKING_BULLET,
				SUBMIT_BULLET,
				'- "unclear": you can\'t tell how sure they are.',
			].join("\n"),
		};
	}
	return {
		system,
		user: [
			"A question is open on the learner's screen.",
			...questionLines(question),
			said,
			`Reply with JSON of this shape: ${SHAPE}`,
			'- "answer": they answered. "options": the numbers of the options they chose. "dontKnow": true when they said they don\'t know. "text": their answer in their own words, when the question is answered in words or their answer is none of the options; otherwise null. "confidence": only when they said how sure they are, the nearest of 0, 30, 50, 70, 90, 100 (a value exactly between two goes to the higher); otherwise null. "thinking": only the reason they gave for their answer, in their words; otherwise null.',
			'- "question": they asked the tutor something instead of answering. A question is never an answer.',
			'- "to-voice": they asked the voice itself to repeat, slow down or wait.',
			THINKING_BULLET,
			SUBMIT_BULLET,
			'- "unclear": they tried to answer, but you can\'t tell which option they meant.',
		].join("\n"),
	};
}

/**
 * The one JSON object in the model's text, fenced or with prose around it;
 * null when there is none, or more than one (which of them the model meant
 * can't be told).
 */
function firstObject(raw: string): unknown {
	const found = objectsIn(raw);
	return found.length === 1 ? found[0] : null;
}

/** The top-level {…} in the text that close (strings and escapes respected) and parse as JSON, in order. */
function objectsIn(text: string): unknown[] {
	const found: unknown[] = [];
	let from = 0;
	for (let start = text.indexOf("{", from); start >= 0; start = text.indexOf("{", from)) {
		const end = closingBrace(text, start);
		if (end < 0) break;
		try { found.push(JSON.parse(text.slice(start, end + 1))); from = end + 1; }
		catch { from = start + 1; }
	}
	return found;
}

function closingBrace(text: string, start: number): number {
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = start; i < text.length; i++) {
		const c = text[i]!;
		if (inString) {
			if (escaped) escaped = false;
			else if (c === "\\") escaped = true;
			else if (c === "\"") inString = false;
			continue;
		}
		if (c === "\"") inString = true;
		else if (c === "{") depth++;
		else if (c === "}" && --depth === 0) return i;
	}
	return -1;
}

function boundedText(value: unknown): string | null | undefined {
	if (value === null || value === undefined) return null;
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	if (!text) return null;
	return text.length > TEXT_MAX_CHARS ? undefined : text;
}

/**
 * The model's reply, validated strictly against the mode and the open
 * question: indices in range and distinct, at most one for a single-select
 * question, a confidence a number from 0 to 100 snapped to the six stops
 * (and only for a quiz), "I don't know" only for a quiz, lengths bounded.
 * Anything else: unclear.
 *
 * What a real model may write instead, and is safely read: the object in a
 * ```json fence or with prose around it; an option given as its letter
 * ("B", the letter the voice read); a confidence as a number in a string
 * ("90", "90%"). An option number is always read from 0, as the prompt asks;
 * a number in a string ("2") is not read (whether the model counted from 0 or
 * from 1 can't be told), and a reply with more than one JSON object is unclear.
 */
export function parseInterpretation(raw: string, mode: InterpretMode, question: VoiceQuestion | null): VoiceInterpretation {
	return readInterpretation(raw, mode, question).interpretation;
}

/** The reading, and whether the reply could be read at all (false: it didn't fit; true: the model said what it meant, unclear included). */
export function readInterpretation(raw: string, mode: InterpretMode, question: VoiceQuestion | null): { interpretation: VoiceInterpretation; understood: boolean } {
	const read = readReply(typeof raw === "string" ? raw : "", mode, question);
	return read ? { interpretation: read, understood: true } : { interpretation: UNCLEAR, understood: false };
}

/** An option the model named: its number from 0, or its letter as the voice read it. */
function optionIndex(entry: unknown, question: VoiceQuestion): number | null {
	if (typeof entry === "number") return Number.isInteger(entry) ? entry : null;
	if (typeof entry !== "string") return null;
	const value = entry.trim();
	// A number in a string ("2") could be counted from 0 or from 1: it can't be told, so it isn't read.
	if (/^\d+$/.test(value)) return null;
	const letter = value.replace(/^(option|letter)\s+/i, "").replace(/[.)]$/, "").toUpperCase();
	const index = question.options.findIndex((option) => option.letter.toUpperCase() === letter);
	return index >= 0 ? index : null;
}

/** A confidence the model gave: a number, or a number in a string ("90", "90%"); null otherwise. */
function confidenceValue(value: unknown): number | null {
	const number = typeof value === "number" ? value
		: typeof value === "string" && /^\s*\d{1,3}(\.\d+)?\s*%?\s*$/.test(value) ? Number.parseFloat(value)
		: NaN;
	return Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
}

/** The reading of a reply, or null when it doesn't fit (UNCLEAR is the model saying so). */
function readReply(raw: string, mode: InterpretMode, question: VoiceQuestion | null): VoiceInterpretation | null {
	const UNCLEAR = null;
	const value = firstObject(raw);
	if (!value || typeof value !== "object" || Array.isArray(value)) return UNCLEAR;
	const o = value as Record<string, unknown>;
	const kind = o.kind;
	if (kind === "unclear" || kind === "to-voice") return { kind };
	if (mode === "idle" || !question) {
		if (kind !== "message") return UNCLEAR;
		const text = boundedText(o.text);
		return text ? { kind: "message", text } : UNCLEAR;
	}
	if (kind === "question") return { kind: "question" };
	// Only with a question open (idle reads them as not fitting, above); whatever else the model put beside them is not read.
	if (kind === "thinking" || kind === "submit") return { kind };
	if (kind !== "answer") return UNCLEAR;

	const count = question.options.length;
	const rawOptions = o.options ?? [];
	if (!Array.isArray(rawOptions)) return UNCLEAR;
	const options: number[] = [];
	for (const raw of rawOptions) {
		const entry = optionIndex(raw, question);
		if (entry === null || entry < 0 || entry >= count || options.includes(entry)) return UNCLEAR;
		options.push(entry);
	}
	if (!question.multi && options.length > 1) return UNCLEAR;
	const dontKnow = o.dontKnow === true;
	if (dontKnow && question.kind !== "quiz") return UNCLEAR;
	const text = boundedText(o.text);
	const thinking = boundedText(o.thinking);
	if (text === undefined || thinking === undefined) return UNCLEAR;
	// A number from 0 to 100 is snapped to the bar's stops (exactly between two: the higher); anything else is no confidence.
	const given = confidenceValue(o.confidence);
	const confidence: number | null = given !== null && question.kind === "quiz" ? snapConfidence(given) : null;
	options.sort((a, b) => a - b);

	if (mode === "confidence") {
		if (confidence === null || dontKnow) return UNCLEAR;
		return { kind: "answer", options, confidence, thinking };
	}
	if (dontKnow) {
		if (options.length > 0) return UNCLEAR;
		return { kind: "answer", options: [], dontKnow: true, confidence: null, thinking };
	}
	if (count === 0) {
		// A question answered in words: the text is the answer.
		if (!text || options.length > 0) return UNCLEAR;
		return { kind: "answer", options: [], text, confidence, thinking };
	}
	if (options.length === 0) {
		// Only an ask question takes an answer that is none of its options.
		if (question.kind !== "ask" || !text) return UNCLEAR;
		return { kind: "answer", options: [], text, confidence: null, thinking };
	}
	return { kind: "answer", options, confidence, thinking };
}
