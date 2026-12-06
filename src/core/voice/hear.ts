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
const LEADS = [
	["its"], ["it", "is"], ["i", "say"], ["id", "say"], ["i", "would", "say"], ["lets", "say"], ["i", "choose"], ["i", "pick"],
	["i", "go", "with"], ["ill", "go", "with"], ["i", "will", "go", "with"], ["id", "go", "with"], ["i", "would", "go", "with"], ["go", "with"],
	["my", "answer", "is"], ["the", "answer", "is"],
];
const NOUNS = new Set(["option", "answer", "letter", "choice"]);
const AFTER_ORDINAL = new Set(["one", "option", "answer", "choice"]);
const ORDINALS: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5, seventh: 6, eighth: 7, "1st": 0, "2nd": 1, "3rd": 2, "4th": 3, "5th": 4, "6th": 5 };
const COUNTED: Record<string, number> = { one: 0, two: 1, three: 2, four: 3, five: 4, six: 5, seven: 6, eight: 7, "1": 0, "2": 1, "3": 2, "4": 3, "5": 4, "6": 5, "7": 6, "8": 7 };
const HEDGES = new Set(["about", "around", "maybe", "like", "roughly", "probably", "at", "least", "im", "i", "am", "say", "id", "would", "be"]);
const SURE = new Set(["sure", "confident", "certain", "confidence"]);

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
 * The only words an answer may carry beside its choice and its confidence
 * (anything else sends the utterance to the model): these fillers anywhere,
 * "so" as the first word only, and a hedge right before or after the choice.
 */
export const VOICE_ANSWER_FILLERS: readonly string[] = ["um", "umm", "uh", "uhh", "er", "erm", "hmm", "ok", "okay", "please"];
export const VOICE_ANSWER_LEADING_ONLY: readonly string[] = ["so"];
export const VOICE_ANSWER_HEDGES: readonly string[] = ["i think", "i guess", "probably", "maybe"];
const ANSWER_FILLERS = new Set(VOICE_ANSWER_FILLERS);
const LEADING_ONLY = new Set(VOICE_ANSWER_LEADING_ONLY);
const ATTACHED = VOICE_ANSWER_HEDGES.map((h) => h.split(" "));
/** The only words that carry the letters "a" and "i", which are also English words. */
const STRICT_CARRIERS = new Set(["option", "answer", "letter"]);
/** Characters an answer by rule may hold; anything else (an emoji, a symbol) goes to the model. */
const PLAIN = /^[A-Za-z0-9\s.,;:!?%$€£¥'’\-–—]*$/u;

function skipAnswerFillers(tokens: readonly string[], at: number, leading: boolean): number {
	let i = at;
	while (i < tokens.length && (ANSWER_FILLERS.has(tokens[i]!) || SEPARATORS.has(tokens[i]!) || (leading && i === 0 && LEADING_ONLY.has(tokens[i]!)))) i++;
	return i;
}

function hedgeAt(tokens: readonly string[], at: number): number {
	for (const hedge of ATTACHED) if (hedge.every((w, k) => tokens[at + k] === w)) return hedge.length;
	return 0;
}

type ChoiceKind = "plain" | "strict" | "counted";

/**
 * One option at `at`: by letter, by position or by its own words. [index,
 * tokens used, kind] or null. A letter is a letter only as a word of its own.
 * "a" and "i", which are also English words, only right after "option",
 * "answer" or "letter", or as the first word of the utterance with nothing
 * after it but a separator ("strict": no other choice, and a confidence only
 * after a separator). A number for a position ("2", "number two",
 * "option 2") only when the question has that many options ("counted": the
 * utterance must be nothing else).
 */
/**
 * The longest run of words at `at` that is an option's own words: two or more
 * of its label's words in their order (or the whole label), with every option
 * whose label holds that run. Null when no run of that kind starts there.
 */
function labelPhraseAt(tokens: readonly string[], at: number, question: VoiceQuestion): { options: number[]; used: number } | null {
	let used = 0;
	let options: number[] = [];
	question.options.forEach((option, index) => {
		const label = words(option.label);
		if (label.length === 1 && label[0]!.length === 1) return; // a one-letter label is read as a letter
		let longest = 0;
		for (let start = 0; start < label.length; start++) {
			let k = 0;
			while (start + k < label.length && tokens[at + k] === label[start + k]) k++;
			if (k >= 2 || (k === label.length && k > 0)) longest = Math.max(longest, k);
		}
		if (longest === 0) return;
		if (longest > used) { used = longest; options = [index]; }
		else if (longest === used) options.push(index);
	});
	return used > 0 ? { options, used } : null;
}

/** A choice that names two different options: a letter with another option's words. */
const CONFLICT = -1;

/** The option a lone letter token names, or -1. */
function letterIndex(token: string | undefined, question: VoiceQuestion): number {
	return token !== undefined && token.length === 1 ? question.options.findIndex((o) => o.letter.toLowerCase() === token) : -1;
}

function choiceAt(lexed: Lexed, at: number, question: VoiceQuestion, bare: boolean): [number, number, ChoiceKind] | null {
	const tokens = lexed.t;
	const count = question.options.length;
	// An option's own words followed by its letter ("half as large, B"): one choice;
	// followed by another option's letter: the two disagree.
	const phrase = labelPhraseAt(tokens, at, question);
	if (phrase) {
		let j = at + phrase.used;
		if (SEPARATORS.has(tokens[j] ?? "")) j++;
		const letter = letterIndex(tokens[j], question);
		if (letter >= 0) return phrase.options.includes(letter) ? [letter, j + 1 - at, "plain"] : [CONFLICT, j + 1 - at, "plain"];
	}
	// An option's own words, whole.
	for (let index = 0; index < count; index++) {
		const label = words(question.options[index]!.label);
		// A label of one letter ("a") is matched as a letter, below, never as words.
		if (label.length === 1 && label[0]!.length === 1) continue;
		if (label.length && label.every((w, k) => tokens[at + k] === w)) return [index, label.length, "plain"];
	}
	let i = at;
	if (tokens[i] === "the") i++;
	const nounWord = tokens[i] ?? "";
	const noun = NOUNS.has(nounWord) || nounWord === "number";
	if (noun) i++;
	const t = tokens[i];
	if (t === undefined) return null;
	// A letter, as the screen and the voice give it ("option B").
	const byLetter = question.options.findIndex((o) => o.letter.toLowerCase() === t);
	if (byLetter >= 0) {
		// The letter with the option's own words after it ("B, half as large", "A unchanged"):
		// one choice, "a" and "i" included (the words settle that it is a letter);
		// with another option's words: the two disagree.
		let j = i + 1;
		if (SEPARATORS.has(tokens[j] ?? "")) j++;
		const own = labelPhraseAt(tokens, j, question);
		if (own) return own.options.includes(byLetter) ? [byLetter, j + own.used - at, "plain"] : [CONFLICT, j + own.used - at, "plain"];
		if (t === "a" || t === "i") {
			const next = tokens[i + 1];
			const carried = noun && STRICT_CARRIERS.has(nounWord) && tokens[at] !== "the";
			const alone = bare && i === at && (next === undefined || SEPARATORS.has(next) || next === "and" || next === "with");
			if (!(carried || alone)) return null;
			return [byLetter, i + 1 - at, "strict"];
		}
		return [byLetter, i + 1 - at, "plain"];
	}
	// A position: "the second one", "the last one".
	if (t in ORDINALS && ORDINALS[t]! < count) {
		let used = i + 1;
		if (AFTER_ORDINAL.has(tokens[used] ?? "")) used++;
		return [ORDINALS[t]!, used - at, "plain"];
	}
	if (t === "last" && (tokens[i - 1] === "the" || noun)) {
		let used = i + 1;
		if (AFTER_ORDINAL.has(tokens[used] ?? "")) used++;
		return [count - 1, used - at, "plain"];
	}
	// A count: "number two", "option 2", or a bare digit.
	const counted = t in COUNTED && (noun || (bare && i === at && /^\d$/.test(t)));
	if (counted && COUNTED[t]! < count) return [COUNTED[t]!, i + 1 - at, "counted"];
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
 * must be a clear case, or the answer is null and the model reads it.
 * Recognised: "B", "option B", "it's B", "the second one", "the last one",
 * an option's own words, "2" / "number two" alone, "B and D" (multi-select),
 * "I don't know"; each but the count optionally followed by a confidence with
 * "percent" ("B, 90 percent", "B 90 percent", "B with 90 percent
 * confidence"). Only the fillers and hedges listed above may go with it. "or"
 * anywhere, a question mark, a sign before a number or a character that is
 * neither a letter, a digit nor punctuation sends it to the model. A
 * confidence is kept only for a quiz (the only kind with a bar).
 */
export function recogniseAnswer(text: string, question: VoiceQuestion): SpokenAnswer | null {
	if (question.options.length === 0) return null;
	if (!PLAIN.test(text)) return null;
	// "-90 percent", "+90": not a confidence by rule.
	if (/[-−+±]\s*\d/u.test(text)) return null;
	const lexed = lex(text);
	const tokens = lexed.t;
	// A question ("d'you mean B?") or an alternative ("B or C") is never an answer by rule.
	if (tokens.includes("?") || tokens.includes("or")) return null;
	let i = skipAnswerFillers(tokens, 0, true);
	if (i >= tokens.length) return null;
	// "I don't know", whole.
	if (question.kind === "quiz") {
		for (const phrase of DONT_KNOW) {
			if (phrase.every((w, k) => tokens[i + k] === w) && skipAnswerFillers(tokens, i + phrase.length, false) >= tokens.length) {
				return { options: [], dontKnow: true, confidence: null };
			}
		}
	}
	const first = i;
	i += hedgeAt(tokens, i);
	i += leadAt(tokens, i);
	const chosen: number[] = [];
	const kinds: ChoiceKind[] = [];
	for (;;) {
		const choice = choiceAt(lexed, i, question, i === 0 && first === 0);
		if (!choice) break;
		if (choice[0] === CONFLICT) return null; // a letter and another option's words: the model reads it
		if (!chosen.includes(choice[0])) chosen.push(choice[0]);
		kinds.push(choice[2]);
		i += choice[1];
		if (!question.multi || choice[2] !== "plain") break;
		if ((tokens[i] === "and" || tokens[i] === "plus" || tokens[i] === ",") && choiceAt(lexed, i + 1, question, false)?.[2] === "plain") { i++; continue; }
		if (choiceAt(lexed, i, question, false)?.[2] === "plain") continue;
		break;
	}
	if (chosen.length === 0) return null;
	if (!question.multi && chosen.length > 1) return null;
	const strict = kinds.includes("strict");
	const counted = kinds.includes("counted");
	if ((strict || counted) && kinds.length > 1) return null;
	const done = (at: number) => skipAnswerFillers(tokens, at, false) >= tokens.length;
	const answer = (confidence: number | null): SpokenAnswer => ({ options: chosen.sort((a, b) => a - b), dontKnow: false, confidence });
	// A hedge right after the choice ("B, I think").
	let j = i;
	let k = i;
	while (k < tokens.length && (ANSWER_FILLERS.has(tokens[k]!) || tokens[k] === ",")) k++;
	if (hedgeAt(tokens, k) > 0) j = k + hedgeAt(tokens, k);
	if (done(j)) return answer(null);
	// A position given as a number is the whole utterance.
	if (counted || question.kind !== "quiz") return null;
	// What follows is a confidence with "percent": after a separator the
	// transcript gives (a comma, a full stop, "and", "with"), or straight after
	// a choice that isn't "a" or "i".
	let at = j;
	const separated = SEPARATORS.has(tokens[at] ?? "") || tokens[at] === "and" || tokens[at] === "with";
	if (separated) at = skipAnswerFillers(tokens, at + 1, false);
	else if (strict || at !== i) return null;
	const said = confidenceAt(tokens, at, false);
	if (!said) return null;
	return done(at + said[1]) ? answer(said[0]) : null;
}

/** The fixed rule for a reply to "how sure are you": the whole utterance is a number, "percent" optional from VOICE_BARE_CONFIDENCE_FLOOR up. */
export function recogniseConfidence(text: string): number | null {
	if (/[-−+±]\s*\d/u.test(text)) return null;
	const tokens = lex(text).t;
	if (tokens.includes("?")) return null;
	const i = skipFillers(tokens, 0);
	// A command lead-in before the number ("make it 90 percent"), then the same rules.
	for (const lead of CONFIDENCE_LEADS) {
		if (!lead.every((w, k) => tokens[i + k] === w)) continue;
		const led = confidenceAt(tokens, i + lead.length, true);
		if (led && skipFillers(tokens, i + lead.length + led[1]) >= tokens.length) return led[0];
	}
	const said = confidenceAt(tokens, i, true);
	if (!said) return null;
	return skipFillers(tokens, i + said[1]) >= tokens.length ? said[0] : null;
}

/** Lead-ins of a confidence said as a command ("make it 90 percent"), as lexed words (apostrophes dropped). */
const CONFIDENCE_LEADS: readonly string[][] = [
	["set", "my", "confidence", "to"], ["set", "the", "confidence", "to"], ["change", "my", "confidence", "to"], ["set", "confidence", "to"],
	["set", "it", "to"], ["set", "it", "at"], ["change", "it", "to"], ["make", "it"], ["make", "that"], ["put", "it", "at"], ["call", "it"],
	["i", "would", "say"], ["lets", "say"], ["id", "say"], ["say"],
];

// ─── Submitting by voice ─────────────────────────────────────────────────────

/** Said at the end of an utterance, these send the answer as it stands (a written answer, or a choice with a bar left where it is). */
export const VOICE_SUBMIT_PHRASES: readonly string[] = [
	"submit", "submit it", "submit that", "submit my answer", "send it", "send that", "send my answer", "that's my answer", "final answer", "I'm done",
];

const SUBMIT_PATTERN = (() => {
	const alternatives = [...VOICE_SUBMIT_PHRASES]
		.sort((a, b) => b.length - a.length)
		.map((p) => p.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’]/g, "['’]?").replace(/\s+/g, "\\s+"));
	const tail = "(?:[\\s.,!;:]|\\b(?:um|umm|uh|uhh|er|erm|hmm|ok|okay|please)\\b)*$";
	return new RegExp(`^(.*?)[\\s,;:.\\-–—]*(?<![A-Za-z0-9])(?:${alternatives.join("|")})(?![A-Za-z0-9])${tail}`, "isu");
})();
const LEADING_NOISE = /^(?:[\s,;:.]|\b(?:um|umm|uh|uhh|er|erm|hmm|mm|ok|okay|so|well|oh|ah|right|yeah|yes)\b)*$/iu;

/**
 * Whether the utterance ENDS with a submit phrase (whole words; only closing
 * punctuation and the answer fillers after it). `rest` is what came before it,
 * with the separator tidied away, or "" when the phrase (after leading fillers)
 * is the whole utterance. A phrase in the middle, a question mark anywhere, or
 * a longer word ("submitted") is not a command.
 */
export function findSubmitCommand(text: string): { rest: string } | null {
	if (text.includes("?")) return null;
	const match = SUBMIT_PATTERN.exec(text.trim());
	if (!match) return null;
	const rest = match[1]!.trim();
	return { rest: LEADING_NOISE.test(rest) ? "" : rest };
}

// ─── A confidence said in words, when the model can't be asked ──────────────

/** Approved by the owner. Only the safety net `looseConfidence` reads these. */
export const VOICE_CONFIDENCE_PHRASES: ReadonlyArray<{ stop: 0 | 30 | 50 | 70 | 90 | 100; phrases: readonly string[] }> = [
	{ stop: 100, phrases: ["certain", "positive", "definitely", "absolutely", "completely sure", "no doubt"] },
	{ stop: 90, phrases: ["very sure", "very confident", "really sure", "almost certain", "quite confident"] },
	{ stop: 70, phrases: ["pretty sure", "fairly sure", "quite sure", "fairly confident", "I think so", "probably"] },
	{ stop: 50, phrases: ["fifty fifty", "not sure", "unsure", "maybe", "could be either", "on the fence"] },
	{ stop: 30, phrases: ["not very sure", "not really sure", "doubtful", "a guess", "just guessing", "I doubt it"] },
	{ stop: 0, phrases: ["no idea", "total guess", "wild guess", "not sure at all"] },
];

const CONFIDENCE_PHRASE_STOPS = new Map<string, number>(
	VOICE_CONFIDENCE_PHRASES.flatMap(({ stop, phrases }) => phrases.map((p) => [words(p).join(" "), stop] as const)),
);
const CONFIDENCE_PHRASE_LEADS: readonly string[][] = [[], ["im"], ["i", "am"], ["id", "say"], ["i", "would", "say"], ["i", "feel"], ["its"], ["it", "is"], ["thats"], ["honestly"]];
const CONFIDENCE_PHRASE_ENDINGS: readonly string[][] = [[], ["about", "it"], ["about", "that"], ["i", "think"], ["i", "guess"]];

/**
 * An allow-list for the reply to "how sure are you" when the learner's model
 * can't read the words: after the fillers, at most one lead-in ("I'm", "I'd
 * say", "it's" …) and one ending ("about it", "I think" …), the utterance is
 * exactly ONE phrase of VOICE_CONFIDENCE_PHRASES (whole words; "fifty-fifty"
 * and "50/50" count as "fifty fifty"). The stop it stands for, or null.
 */
export function looseConfidence(text: string): number | null {
	const all = lex(text).t;
	if (all.includes("?")) return null;
	const tokens = all.filter((t, i) => !SEPARATORS.has(t) && !ANSWER_FILLERS.has(t) && !(i === 0 && LEADING_ONLY.has(t)));
	let found: number | null = null;
	for (const lead of CONFIDENCE_PHRASE_LEADS) {
		if (!lead.every((w, k) => tokens[k] === w)) continue;
		for (const ending of CONFIDENCE_PHRASE_ENDINGS) {
			if (lead.length + ending.length >= tokens.length) continue;
			if (!ending.every((w, k) => tokens[tokens.length - ending.length + k] === w)) continue;
			let phrase = tokens.slice(lead.length, tokens.length - ending.length).join(" ");
			if (phrase === "50 50") phrase = "fifty fifty";
			const stop = CONFIDENCE_PHRASE_STOPS.get(phrase);
			if (stop === undefined) continue;
			if (found !== null && found !== stop) return null;
			found = stop;
		}
	}
	return found;
}

// ─── When the learner's model can't be asked ─────────────────────────────────

const LOOSE_PREFIXES: readonly string[][] = [
	[], ["the", "answer", "is"], ["answer", "is"], ["its"], ["it", "is"],
	["ill", "go", "with"], ["i", "will", "go", "with"], ["id", "go", "with"], ["i", "would", "go", "with"],
	["i", "would", "say"], ["id", "say"], ["lets", "say"], ["i", "say"],
	["i", "think"], ["i", "guess"], ["i", "think", "its"], ["i", "think", "it", "is"], ["i", "guess", "its"], ["i", "guess", "it", "is"],
	["definitely"], ["probably"], ["maybe"],
];
const LOOSE_SUFFIXES: readonly string[][] = [[], ["is", "the", "answer"], ["for", "sure"], ["definitely"], ["i", "think"], ["please"]];

/** The whole of `tokens` as one choice: a letter B to H (optionally after option/answer/letter) or one option's own words. */
function looseChoiceAt(tokens: readonly string[], question: VoiceQuestion): number | null {
	// A letter with the same option's own words, in either order ("B half as large", "half as large B").
	const head = NOUNS.has(tokens[0] ?? "") ? 1 : 0;
	const first = letterIndex(tokens[head], question);
	if (first >= 0 && tokens.length > head + 1) {
		const words = labelPhraseAt(tokens, head + 1, question);
		return words && words.used === tokens.length - head - 1 && words.options.includes(first) ? first : null;
	}
	const last = letterIndex(tokens.at(-1), question);
	if (last >= 0 && tokens.length > 1) {
		const words = labelPhraseAt(tokens.slice(0, -1), 0, question);
		if (words && words.used === tokens.length - 1) return words.options.includes(last) ? last : null;
	}
	let said = tokens;
	if (said.length === 2 && (said[0] === "option" || said[0] === "answer" || said[0] === "letter")) said = said.slice(1);
	if (said.length === 1 && said[0]!.length === 1 && said[0] !== "a" && said[0] !== "i") {
		// A letter that is a word of an option ("vitamin C") isn't taken for a letter.
		if (question.options.some((o) => words(o.label).includes(said[0]!))) return null;
		const index = question.options.findIndex((o) => o.letter.toLowerCase() === said[0]);
		return index >= 0 ? index : null;
	}
	const phrase = tokens.join(" ");
	const matches = question.options.flatMap((o, index) => (words(o.label).join(" ") === phrase ? [index] : []));
	return matches.length === 1 ? matches[0]! : null;
}

/**
 * The fallback for when the learner's model can't read the words (its call
 * failed, timed out, gave no text or a reply that didn't fit): the answer
 * shapes the trial page took (spokenChoice in live.ts, which took a letter and
 * an option's own words on the owner's iPhone), as an allow-list. After the
 * fillers, the utterance must be exactly `<choice>`, with at most one of the
 * lead-ins ("the answer is", "it's", "I'll go with", "I'd say", "I think
 * it's", "maybe" …) or one of the endings ("is the answer", "for sure",
 * "definitely", "I think", "please"), optionally followed by "because …"
 * (the rest is ignored for the choice). `<choice>` is one letter B to H
 * (optionally after "option", "answer" or "letter") or one option's own words,
 * whole. Anything else, a question ("what is B", "can you repeat option B")
 * included, is not taken. Never for a multi-select question; the letters "a"
 * and "i" stay strict (the fixed rules only).
 */
export function looseChoice(text: string, question: VoiceQuestion): number | null {
	if (question.multi || question.options.length === 0 || !text.trim()) return null;
	const all = lex(text).t;
	if (all.includes("?")) return null;
	let tokens = all.filter((t, i) => !SEPARATORS.has(t) && !ANSWER_FILLERS.has(t) && !(i === 0 && LEADING_ONLY.has(t)));
	const because = tokens.indexOf("because");
	if (because >= 0) tokens = tokens.slice(0, because);
	if (tokens.length === 0) return null;
	const starts = (prefix: readonly string[]) => prefix.every((w, k) => tokens[k] === w);
	const ends = (suffix: readonly string[]) => suffix.length <= tokens.length && suffix.every((w, k) => tokens[tokens.length - suffix.length + k] === w);
	for (const prefix of LOOSE_PREFIXES) {
		if (!starts(prefix)) continue;
		for (const suffix of LOOSE_SUFFIXES) {
			if (prefix.length > 0 && suffix.length > 0) continue; // one lead-in or one ending, not both
			if (!ends(suffix) || prefix.length + suffix.length >= tokens.length) continue;
			const choice = looseChoiceAt(tokens.slice(prefix.length, tokens.length - suffix.length), question);
			if (choice !== null) return choice;
		}
	}
	return null;
}

/**
 * Whether the utterance is an option's own words: the whole label, or two or
 * more of its words in their order, and no other option's. Such an
 * utterance is never taken for the voice's echo while a question is open,
 * though the voice has just read those words (the learner repeats the option
 * they choose).
 */
export function isOptionWords(text: string, question: VoiceQuestion): boolean {
	const said = words(text).filter((w) => !FILLERS.has(w));
	if (said.length === 0) return false;
	const containing = question.options.filter((option) => {
		const label = words(option.label);
		if (said.length < 2 && said.join(" ") !== label.join(" ")) return false;
		for (let start = 0; start + said.length <= label.length; start++) {
			if (said.every((w, k) => label[start + k] === w)) return true;
		}
		return false;
	});
	return containing.length === 1;
}

/**
 * Whether the utterance is a letter said with option words ("B, half as
 * large", "twice as large, B"), after an optional lead-in and with an
 * optional confidence after it, whether or not the letter and the words name
 * the same option. With a question open such an utterance is the learner
 * answering (when they disagree, the model reads it), never the voice's echo.
 */
export function isLetterWithOptionWords(text: string, question: VoiceQuestion): boolean {
	let tokens = lex(text).t.filter((t) => !SEPARATORS.has(t) && !FILLERS.has(t) && t !== "?");
	tokens = tokens.slice(leadAt(tokens, 0));
	// A confidence at the end ("…, 90 percent", "… and I'm about 70 percent sure").
	for (let k = 1; k < tokens.length; k++) {
		const said = confidenceAt(tokens, k, false);
		if (said && k + said[1] === tokens.length) { tokens = tokens.slice(0, tokens[k - 1] === "and" || tokens[k - 1] === "with" ? k - 1 : k); break; }
	}
	if (tokens.length < 2) return false;
	const covers = (from: number, to: number) => labelPhraseAt(tokens.slice(0, to), from, question)?.used === to - from;
	let start = 0;
	if (NOUNS.has(tokens[0]!)) start = 1;
	if (letterIndex(tokens[start], question) >= 0 && covers(start + 1, tokens.length)) return true;
	return letterIndex(tokens.at(-1), question) >= 0 && covers(0, tokens.length - 1);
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
