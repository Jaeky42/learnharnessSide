/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): every piece
 * of wording handed to the voice model other than its approved instructions
 * (src/core/voice/lesson.ts), in one place, as pure functions.
 *
 * APPROVED BY THE OWNER ("i approve them", after the Phase 1 review page):
 * change a word only with the owner's approval. Each is short and
 * literal. What is handed over is commentary (the voice says it, in its own
 * words) unless it says "silent": that is thinking, context the voice keeps
 * but doesn't say. No function here is ever given a question's correct
 * answer while the question is open: the question's wording takes only its
 * text and its options; the result's wording takes the graded answer.
 */

import type { VoiceVisualKind } from "./blocks.ts";

// ─── The lesson's steps ──────────────────────────────────────────────────────

/** One piece of the teacher's prose, to be said. */
export function sayPiece(text: string): string {
	return `Say this next, in your own words: ${text}`;
}

const VISUAL_NAME: Record<VoiceVisualKind, [string, string]> = {
	math: ["a formula", "formulas"],
	diagram: ["a diagram", "diagrams"],
	table: ["a table", "tables"],
	code: ["some code", "pieces of code"],
};

function boardList(visuals: readonly VoiceVisualKind[]): string {
	const counts = new Map<VoiceVisualKind, number>();
	for (const v of visuals) counts.set(v, (counts.get(v) ?? 0) + 1);
	const names = [...counts].map(([v, n]) => (n === 1 ? VISUAL_NAME[v][0] : `${n} ${VISUAL_NAME[v][1]}`));
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Something new is on the board. */
export function boardNote(visuals: readonly VoiceVisualKind[]): string {
	return `The board now shows ${boardList(visuals)}. Point the learner to it; don't read it out.`;
}

/** The lesson shows something only the text view can (rule 5). */
export function textViewOnly(what: "question" | "demo" | "figure"): string {
	if (what === "question") return "The next question can only be answered in the text view. Tell the learner so in a sentence, and wait.";
	if (what === "demo") return "The lesson now has an interactive demo, which only the text view shows. Mention it in a sentence.";
	return "The lesson now has a figure, which only the text view shows. Mention it in a sentence.";
}

// ─── Questions and results ───────────────────────────────────────────────────

/** What the voice is given of an open question: its words and options, never its answer. */
export interface VoiceQuestion {
	/** quiz: graded options with "I don't know"; ask: options or free text; explain: free text. */
	kind: "quiz" | "ask" | "explain";
	prompt: string;
	details?: string;
	/** In the order the question box shows them, each with the letter the voice reads. */
	options: Array<{ letter: string; label: string }>;
	multi: boolean;
}

/** Ask the open question. */
export function askQuestion(question: VoiceQuestion): string {
	const parts = ["Ask the learner this question, then wait. Don't hint at the answer. The learner answers aloud or on the screen. They may think aloud first: while they do, stay silent. Don't reply, comment, repeat the question or prompt them. Speak only when you are handed something to say, or when they ask you something directly. Anything they say about this question, in any wording, including that they don't know or aren't sure, is their answer or their thinking: never hand it over, and never tell them what you can or can't do with it. Don't react to their answer; you will be told the result."];
	parts.push(`Question: ${question.prompt}`);
	if (question.details) parts.push(question.details);
	if (question.options.length > 0) {
		parts.push(`Options: ${question.options.map((o) => `${o.letter}: ${o.label}.`).join(" ")}`);
		if (question.multi) parts.push("More than one option can be chosen.");
		if (question.kind === "quiz") parts.push("They can also choose \"I don't know\".");
	} else {
		parts.push("They answer in their own words, and say \"submit\" when they are done. Tell them that in a few words.");
	}
	return parts.join(" ");
}

/** The graded result of a multiple-choice question, as the page graded it. */
export interface VoiceQuizResult {
	type: "quiz";
	dontKnow: boolean;
	correct: boolean;
	/** "A: label" for each option the learner chose. */
	chosen: string[];
	/** "A: label" for each right option. */
	right: string[];
	explanation?: string;
}
export type VoiceResult =
	| VoiceQuizResult
	| { type: "choice"; chosen: string[] }
	| { type: "sent" }
	| { type: "skipped" };

const quoted = (list: readonly string[]) => list.map((s) => `"${s}"`).join(" and ");

/** The result to say once the learner answered. */
export function resultNote(result: VoiceResult): string {
	switch (result.type) {
		case "quiz": {
			const why = result.explanation ? ` Explain in a sentence or two: ${result.explanation}` : "";
			if (result.dontKnow) return `The learner said they don't know. Tell them that's fine: the answer is ${quoted(result.right)}.${why}`;
			if (result.correct) return `The learner answered ${quoted(result.chosen)}. That is correct. Tell them so.${why}`;
			return `The learner answered ${quoted(result.chosen)}. That is not right; the answer is ${quoted(result.right)}. Tell them kindly.${why}`;
		}
		case "choice": return `The learner chose ${quoted(result.chosen)}. Acknowledge it in a few words.`;
		case "sent": return "The learner sent their answer. Say in a few words that it is being looked at. Don't judge it.";
		case "skipped": return "The learner skipped the question. Acknowledge it in a few words.";
	}
}

// ─── The call around the lesson ──────────────────────────────────────────────

/** Silent: the latest step of the lesson, when the view opens mid-lesson (rule 9). */
export function lessonContext(text: string): string {
	return `Context only, don't say it: the lesson's latest part reads: ${text}`;
}

/** The first thing to say when the view opens. */
export function openingNote(midLesson: boolean): string {
	if (!midLesson) return "The learner has just switched to voice, at the start of the lesson. Greet them in a sentence and say the first part is being prepared.";
	return "The learner has just switched to voice in the middle of the lesson. In one sentence, say where the lesson stands, using only the context you were given. Don't go back over earlier steps.";
}

/** Silent: the page was hidden (another app, the lock screen). */
export const AWAY_NOTE = "The learner has left the screen and can't hear you. Stop talking and wait until you are told they are back.";

/** The page is shown again. */
export const BACK_NOTE = "The learner is back. Recap in one short sentence where you were, then carry on.";

/** The voice has said its last piece and the teacher is still writing the next. */
export const PREPARING_NOTE = "The next part is still being prepared. Say so in a few words, then wait.";

/** A tap on Carry on while the call is paused after silence. */
export const WAKE_NOTE = "The learner tapped to carry on. Say in a few words that you are listening.";

/** Phase 1's answer to a delegation, bound to its id. */
export const DELEGATION_NOT_YET = "You can't look that up by voice yet. Tell the learner so in a sentence, and that they can ask the Tutor in the text view.";

/** A long piece cut in parts: every part after the first. */
export function continuePiece(text: string): string {
	return `Carry on with this, in your own words: ${text}`;
}

// ─── Phase 2: answers and questions by voice ─────────────────────────────────

/** Approved by the owner with Phase 2. Decision 11b: an answer was said with no confidence; the voice asks before it is sent. */
export const ASK_CONFIDENCE_NOTE = "The learner chose an answer but didn't say how sure they are. Ask them in a few words how sure they are. Don't comment on the answer.";

/** Approved by the owner with Phase 2. The reply to that question couldn't be understood: asked once more. */
export const ASK_CONFIDENCE_AGAIN_NOTE = "That wasn't clear. Ask once more, briefly, how sure they are, for example as a percentage.";

/** Approved by the owner with Phase 2. Still not understood: the answer stays marked on screen for a tap. */
export const CONFIDENCE_ON_SCREEN_NOTE = "Tell the learner in a sentence that they can say a percentage, say \"submit\" to send the answer as it is, or use the screen.";

/**
 * Approved by the owner. The learner clearly tried to answer (an utterance that
 * names or nearly names an option) but it wasn't clear which option; nothing
 * was sent. Said only then: thinking aloud is never asked back.
 */
export const ASK_BACK_NOTE = "The learner tried to answer, but it wasn't clear which option they meant. Nothing was sent. Ask them in a few words which option they mean.";

/** Approved by the owner with Phase 2. The answer to what the learner asked (a delegation), bound to its id. */
export function delegationAnswer(text: string): string {
	return `Here is the answer to what the learner asked. Say it in your own words, briefly: ${text}`;
}

/** Approved by the owner with Phase 2. The side question failed or was refused. */
export const DELEGATION_FAILED_NOTE = "That couldn't be looked up just now. Tell the learner so in a sentence.";

/**
 * Approved by the owner. Silent (session.thinking.append, bound to the
 * delegation's id): closes a hand-over the voice made with a question open
 * when the learner's words turned out to be their answer or their thinking,
 * not a question for the tutor.
 */
export const DELEGATION_NOT_A_QUESTION_NOTE = "That was not a question to look up. It was the learner's answer, or their thinking about the open question, and the app has taken it. Say nothing about it and wait.";

/**
 * Approved by the owner with Phase 3 (decision 21: "Approve, build it"); change
 * a word only with the owner's approval. Sent as session.instructions.append:
 * the "Don't interrupt" mode on (at the start of a call, and when switched on
 * during one), and off (when switched off during a call).
 */
export const NO_INTERRUPT_ON_NOTE = "From now on, keep speaking through background noise and other people's voices. Do not stop or react when you hear speech while you are talking, unless the learner says one of these: \"stop\", \"wait\", \"hold on\", \"pause\", \"one moment\", \"excuse me\". When you hear one of them, stop at once and listen.";
export const NO_INTERRUPT_OFF_NOTE = "From now on, stop and listen whenever the learner speaks, as before.";
