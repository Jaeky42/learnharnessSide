/**
 * FORK (voice, Phase 2 of docs/fork/plans/voice-session-plan.md): hearing the
 * learner. Pure, browser-safe, no timers: the clock is passed in.
 *
 *   - UtteranceCollector turns `session.input_transcript.delta` fragments into
 *     utterances. GPT-Live has no end-of-utterance event, so an utterance ends
 *     after a stretch with no new fragment: VOICE_ANSWER_SETTLE_MS for a
 *     multiple-choice answer and a confidence, VOICE_LONG_SETTLE_MS (rule 7)
 *     for a multi-select answer, a spoken explanation, a free answer and a
 *     message to the teacher.
 *   - recogniseAnswer / recogniseConfidence are the fixed rules (decision 13):
 *     they answer only when the WHOLE utterance is a clear case (a letter,
 *     "option B", an ordinal, an option's own words, "I don't know", a
 *     confidence said as a number), and null otherwise: they never guess.
 *     Everything else goes to the learner's own model (interpret.ts).
 */

import { CONFIDENCE_STOPS } from "../question-core.ts";
import type { VoiceQuestion } from "./handover.ts";

// ─── Utterances ──────────────────────────────────────────────────────────────

/** A multiple-choice answer (and a confidence) ends after this long with no new words: long enough that "B, because …, pretty sure" isn't cut after "B". A number to tune on the owner's iPhone. */
export const VOICE_ANSWER_SETTLE_MS = 1000;
/** Rule 7: a multi-select answer, a spoken explanation, a free answer and a message to the teacher end after 2 seconds of silence. */
export const VOICE_LONG_SETTLE_MS = 2000;

export interface Utterance { id: number; text: string }

/** Collects the learner's transcript fragments into utterances. */
export class UtteranceCollector {
	private text = "";
	private lastAt: number | null = null;
	private nextId = 1;

	/** One input transcript fragment (they carry their own spacing). */
	hear(delta: string, now: number): void {
		if (!delta) return;
		this.text += delta;
		this.lastAt = now;
	}

	/** Words heard and not yet taken. */
	get pending(): string { return this.text.trim(); }

	/** When the utterance under way ends, given how long it must settle; null with nothing heard. */
	dueAt(settleMs: number): number | null {
		return this.lastAt === null || !this.text.trim() ? null : this.lastAt + settleMs;
	}

	/** The utterance under way, once it has settled. */
	take(now: number, settleMs: number): Utterance | null {
		const due = this.dueAt(settleMs);
		if (due === null || now < due) return null;
		return this.takeNow();
	}

	/** The utterance under way, now, whatever its settle time (a delegation needs its words). */
	takeNow(): Utterance | null {
		const text = this.text.trim();
		this.text = "";
		this.lastAt = null;
		return text ? { id: this.nextId++, text } : null;
	}
}

// ─── Words ───────────────────────────────────────────────────────────────────

/** A word, with nothing but letters and digits (option labels, the echo check). */
export function voiceWords(text: string): string[] {
	return text.toLowerCase()
		.replace(/%/g, " percent ")
		// A currency sign is a word of its own, so "$90" is never a percentage.
		.replace(/[$€£¥]/g, " money ")
		.replace(/['’]/g, "")
		.split(/[^a-z0-9]+/u)
		.filter(Boolean);
}
const words = voiceWords;

/**
 * The utterance as the rules read it: lower-case words, and the separators the
 * transcript itself gives ("," for a comma, semicolon or dash; "." for a full
 * stop or "!"; "?" for a question mark). `cap` says whether the word was
 * written as a capital letter alone ("A", not "a"): the transcript writes the
 * article "a" in lower case and the letter A in upper case.
 */
interface Lexed { t: string[]; cap: boolean[] }
function lex(text: string): Lexed {
	const t: string[] = [];
	const cap: boolean[] = [];
	const marked = text
		.replace(/%/g, " percent ")
		.replace(/[$€£¥]/g, " money ")
		.replace(/['’]/g, "")
		.replace(/[,;:–—]|\s-\s/g, " , ")
		.replace(/[.!]+(?=\s|$)/g, " . ")
		.replace(/\?/g, " ? ");
	for (const raw of marked.split(/\s+/u)) {
		if (raw === "," || raw === "." || raw === "?") { t.push(raw); cap.push(false); continue; }
		for (const piece of raw.split(/[^A-Za-z0-9]+/u)) {
			if (!piece) continue;
			t.push(piece.toLowerCase());
			cap.push(/^[A-Z]$/.test(piece));
		}
	}
	return { t, cap };
}
const SEPARATORS = new Set([",", "."]);

const FILLERS = new Set(["um", "umm", "uh", "uhh", "er", "erm", "hmm", "mm", "ok", "okay", "so", "well", "oh", "ah", "right", "yeah", "yes"]);
const LEADS = [["its"], ["it", "is"], ["i", "say"], ["id", "say"], ["i", "choose"], ["i", "pick"], ["i", "go", "with"], ["go", "with"], ["my", "answer", "is"], ["the", "answer", "is"]];
const NOUNS = new Set(["option", "answer", "letter", "choice"]);
const AFTER_ORDINAL = new Set(["one", "option", "answer", "choice"]);
const ORDINALS: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5, seventh: 6, eighth: 7, "1st": 0, "2nd": 1, "3rd": 2, "4th": 3, "5th": 4, "6th": 5 };
const COUNTED: Record<string, number> = { one: 0, two: 1, three: 2, four: 3, five: 4, six: 5, seven: 6, eight: 7, "1": 0, "2": 1, "3": 2, "4": 3, "5": 4, "6": 5, "7": 6, "8": 7 };
const JOINERS = new Set(["and", "or", "plus"]);
const HEDGES = new Set(["about", "around", "maybe", "like", "roughly", "probably", "at", "least", "im", "i", "am", "say", "id", "would", "be"]);
const SURE = new Set(["sure", "confident", "certain"]);

const UNITS: Record<string, number> = {
	zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
	thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** A number from 0 to 100 at `at`, said in digits or in words: [value, tokens used], or null. */
function numberAt(tokens: readonly string[], at: number): [number, number] | null {
	const t = tokens[at];
	if (t === undefined) return null;
	if (/^\d{1,3}$/.test(t)) { const n = Number(t); return n <= 100 ? [n, 1] : null; }
	if ((t === "a" || t === "one") && tokens[at + 1] === "hundred") return [100, 2];
	if (t === "hundred") return [100, 1];
	if (t in TENS) {
		const unit = tokens[at + 1];
		if (unit !== undefined && unit in UNITS && UNITS[unit]! > 0 && UNITS[unit]! < 10) return [TENS[t]! + UNITS[unit]!, 2];
		return [TENS[t]!, 1];
	}
	if (t in UNITS) return [UNITS[t]!, 1];
	return null;
}

/** The nearest of the confidence bar's stops (0, 30, 50, 70, 90, 100); exactly halfway between two, the higher (the owner's choice). */
export function snapConfidence(value: number): number {
	let best = CONFIDENCE_STOPS[0]!;
	for (const stop of CONFIDENCE_STOPS) if (Math.abs(stop - value) <= Math.abs(best - value)) best = stop;
	return best;
}

/**
 * A number said without "percent" is taken as a confidence by the rules only
 * from here up to 100 ("ninety", "seventy five"): "one", "three" or "ten"
 * after "how sure are you" may be a scale or a slip, and goes to the model.
 * A ruling, for the owner to review.
 */
export const VOICE_BARE_CONFIDENCE_FLOOR = 20;

/**
 * A confidence at `at`: hedges ("about", "I'm"), a number, then "percent"
 * (required unless `bare`, and then the number must be at least
 * VOICE_BARE_CONFIDENCE_FLOOR), then optional "sure"/"confident". Returns
 * [stop, tokens used] or null.
 */
function confidenceAt(tokens: readonly string[], at: number, bare: boolean): [number, number] | null {
	let i = at;
	while (i < tokens.length && HEDGES.has(tokens[i]!)) i++;
	const number = numberAt(tokens, i);
	if (!number) return null;
	i += number[1];
	if (tokens[i] === "percent") i++;
	else if (tokens[i] === "per" && tokens[i + 1] === "cent") i += 2;
	else if (!bare || number[0] < VOICE_BARE_CONFIDENCE_FLOOR) return null;
	if (SURE.has(tokens[i] ?? "")) i++;
	return [snapConfidence(number[0]), i - at];
}

function skipFillers(tokens: readonly string[], at: number): number {
	let i = at;
	while (i < tokens.length && (FILLERS.has(tokens[i]!) || SEPARATORS.has(tokens[i]!))) i++;
	return i;
}

function leadAt(tokens: readonly string[], at: number): number {
	for (const lead of LEADS) if (lead.every((w, k) => tokens[at + k] === w)) return lead.length;
	return 0;
}

const DONT_KNOW = [
	["i", "dont", "know"], ["dont", "know"], ["i", "do", "not", "know"], ["dunno"], ["no", "idea"], ["i", "have", "no", "idea"],
	["i", "dont", "know", "the", "answer"], ["no", "clue"], ["i", "have", "no", "clue"],
];

/**
 * One option at `at`: by letter, by position or by its own words. [index,
 * tokens used] or null. A letter is a letter only as a word of its own, and
 * "a" and "i", which are also English words, only with a carrier before them
 * ("option A", "it's A", `carried`) or as a capital "A" that ends the
 * utterance or is followed by a separator ("A", "A.", "A, 90 percent").
 */
function choiceAt(lexed: Lexed, at: number, question: VoiceQuestion, carried: boolean): [number, number] | null {
	const tokens = lexed.t;
	const count = question.options.length;
	// An option's own words, whole.
	for (let index = 0; index < count; index++) {
		const label = words(question.options[index]!.label);
		// A label of one letter ("a") is matched as a letter, below, never as words.
		if (label.length === 1 && label[0]!.length === 1) continue;
		if (label.length && label.every((w, k) => tokens[at + k] === w)) return [index, label.length];
	}
	let i = at;
	if (tokens[i] === "the") i++;
	const noun = NOUNS.has(tokens[i] ?? "") || tokens[i] === "number";
	if (noun) i++;
	const t = tokens[i];
	if (t === undefined) return null;
	// A letter, as the screen and the voice give it ("option B", or "number" with a count).
	const byLetter = question.options.findIndex((o) => o.letter.toLowerCase() === t);
	if (byLetter >= 0) {
		if (t === "a" || t === "i") {
			const next = tokens[i + 1];
			const alone = t === "a" && lexed.cap[i] === true && (next === undefined || SEPARATORS.has(next) || JOINERS.has(next) || next === "with");
			if (!(carried || noun || alone)) return null;
		}
		return [byLetter, i + 1 - at];
	}
	// A position: "the second one", "option two", "the last one".
	if (t in ORDINALS && ORDINALS[t]! < count) {
		let used = i + 1;
		if (AFTER_ORDINAL.has(tokens[used] ?? "")) used++;
		return [ORDINALS[t]!, used - at];
	}
	if (t === "last" && (tokens[i - 1] === "the" || noun)) {
		let used = i + 1;
		if (AFTER_ORDINAL.has(tokens[used] ?? "")) used++;
		return [count - 1, used - at];
	}
	if (noun && t in COUNTED && COUNTED[t]! < count) return [COUNTED[t]!, i + 1 - at];
	return null;
}

export interface SpokenAnswer {
	/** 0-based, in the question box's order. */
	options: number[];
	dontKnow: boolean;
	/** One of the bar's six stops, or null when none was said. */
	confidence: number | null;
}

/**
 * The fixed rules for an answer to the open question: the whole utterance
 * must be a clear case (fillers aside), or the answer is null. Recognised:
 * "B", "option B", "it's B", "the second one", "the last one", an option's
 * own words, "B and D" (multi-select), "I don't know"; each optionally
 * followed by a confidence with "percent" ("B, 90 percent"). A confidence is
 * kept only for a quiz (the only kind with a bar).
 */
export function recogniseAnswer(text: string, question: VoiceQuestion): SpokenAnswer | null {
	if (question.options.length === 0) return null;
	const lexed = lex(text);
	const tokens = lexed.t;
	// A question ("d'you mean B?") is never an answer by rule.
	if (tokens.includes("?")) return null;
	let i = skipFillers(tokens, 0);
	if (i >= tokens.length) return null;
	// "I don't know", whole.
	if (question.kind === "quiz") {
		for (const phrase of DONT_KNOW) {
			if (phrase.every((w, k) => tokens[i + k] === w) && skipFillers(tokens, i + phrase.length) >= tokens.length) {
				return { options: [], dontKnow: true, confidence: null };
			}
		}
	}
	const lead = leadAt(tokens, i);
	i += lead;
	const carried = lead > 0;
	const chosen: number[] = [];
	for (;;) {
		const choice = choiceAt(lexed, i, question, carried);
		if (!choice) break;
		if (!chosen.includes(choice[0])) chosen.push(choice[0]);
		i += choice[1];
		if (JOINERS.has(tokens[i] ?? "") && choiceAt(lexed, i + 1, question, false)) { i++; continue; }
		if (question.multi && tokens[i] === "," && choiceAt(lexed, i + 1, question, false)) { i++; continue; }
		if (question.multi && choiceAt(lexed, i, question, false)) continue;
		break;
	}
	if (chosen.length === 0) return null;
	if (!question.multi && chosen.length > 1) return null;
	let confidence: number | null = null;
	// Whatever follows the choice is a confidence, after a separator the
	// transcript gives (a comma, a full stop, "and", "with"), or nothing.
	while (i < tokens.length && FILLERS.has(tokens[i]!)) i++;
	if (i < tokens.length) {
		if (question.kind !== "quiz") return null;
		if (!(SEPARATORS.has(tokens[i]!) || tokens[i] === "and" || tokens[i] === "with")) return null;
		const at = skipFillers(tokens, i + 1);
		if (at >= tokens.length) return skipFillers(tokens, i) >= tokens.length ? { options: chosen.sort((a, b) => a - b), dontKnow: false, confidence: null } : null;
		const said = confidenceAt(tokens, at, false);
		if (!said) return null;
		confidence = said[0];
		i = at + said[1];
	}
	if (skipFillers(tokens, i) < tokens.length) return null;
	return { options: chosen.sort((a, b) => a - b), dontKnow: false, confidence };
}

/** The fixed rule for a reply to "how sure are you": the whole utterance is a number, "percent" optional from VOICE_BARE_CONFIDENCE_FLOOR up. */
export function recogniseConfidence(text: string): number | null {
	const tokens = lex(text).t;
	if (tokens.includes("?")) return null;
	const i = skipFillers(tokens, 0);
	const said = confidenceAt(tokens, i, true);
	if (!said) return null;
	return skipFillers(tokens, i + said[1]) >= tokens.length ? said[0] : null;
}

// ─── The voice's own words, heard back ───────────────────────────────────────

/** The voice's words of this long ago are kept, to tell its echo (a loudspeaker) from the learner. */
export const VOICE_ECHO_WINDOW_MS = 15_000;
/** An utterance is the voice's echo when this share of its word pairs is in the voice's recent words. */
export const VOICE_ECHO_SHARE = 0.6;
/** A message to the teacher waits while the voice speaks, or spoke this recently, or has pieces queued. */
export const VOICE_QUIET_MS = 1000;
/** A message held that long for the voice to go quiet is dropped. */
export const VOICE_MESSAGE_HOLD_MAX_MS = 10_000;

/**
 * Whether the utterance is the voice's own words heard back through the
 * microphone. Read as pairs of neighbouring words, in order: an echo repeats
 * the voice's phrases, while a learner who uses a word or two of the question
 * in a sentence of their own ("B, because the wire is longer") shares words
 * but hardly any pairs. An utterance of fewer than three words is never taken
 * for an echo: a single letter said right after the voice read the options
 * ("B") must reach the rules; a short echo in idle mode is held by the
 * quiet rule instead (VOICE_QUIET_MS).
 */
export function isVoiceEcho(utterance: string, recentVoice: string): boolean {
	const said = voiceWords(utterance);
	if (said.length < 3) return false;
	const heard = voiceWords(recentVoice);
	if (heard.length < 2) return false;
	const pairs = new Set<string>();
	for (let i = 1; i < heard.length; i++) pairs.add(`${heard[i - 1]} ${heard[i]}`);
	let shared = 0;
	for (let i = 1; i < said.length; i++) if (pairs.has(`${said[i - 1]} ${said[i]}`)) shared++;
	return shared / (said.length - 1) >= VOICE_ECHO_SHARE;
}
