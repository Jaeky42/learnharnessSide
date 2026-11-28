/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): every piece
 * of wording handed to the voice model other than its approved instructions
 * (src/core/voice/lesson.ts), in one place, as pure functions.
 *
 * ALL OF THESE ARE DRAFTS for the owner's approval. Each is short and
 * literal. What is handed over is commentary (the voice says it, in its own
 * words) unless it says "silent": that is thinking, context the voice keeps
 * but doesn't say. No function here is ever given a question's correct
 * answer while the question is open: the question's wording takes only its
 * text and its options; the result's wording takes the graded answer.
 */

import type { VoiceVisualKind } from "./blocks.ts";

// ─── The lesson's steps ──────────────────────────────────────────────────────

/** One piece of the teacher's prose, to be said. DRAFT. */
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

/** Something new is on the board. DRAFT. */
export function boardNote(visuals: readonly VoiceVisualKind[]): string {
	return `The board now shows ${boardList(visuals)}. Point the learner to it; don't read it out.`;
}

/** The lesson shows something only the text view can (rule 5). DRAFT. */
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

/** Ask the open question. DRAFT. */
export function askQuestion(question: VoiceQuestion): string {
	const parts = ["Ask the learner this question, then wait. Don't hint at the answer. The learner answers on the screen."];
	parts.push(`Question: ${question.prompt}`);
	if (question.details) parts.push(question.details);
	if (question.options.length > 0) {
		parts.push(`Options: ${question.options.map((o) => `${o.letter}: ${o.label}.`).join(" ")}`);
		if (question.multi) parts.push("More than one option can be chosen.");
		if (question.kind === "quiz") parts.push("They can also choose \"I don't know\".");
	} else {
		parts.push("They answer in their own words.");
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

/** The result to say once the learner answered. DRAFT. */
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

/** Silent: the latest step of the lesson, when the view opens mid-lesson (rule 9). DRAFT. */
export function lessonContext(text: string): string {
	return `Context only, don't say it: the lesson's latest part reads: ${text}`;
}

/** The first thing to say when the view opens. DRAFT. */
export function openingNote(midLesson: boolean): string {
	if (!midLesson) return "The learner has just switched to voice, at the start of the lesson. Greet them in a sentence and say the first part is being prepared.";
	return "The learner has just switched to voice in the middle of the lesson. In one sentence, say where the lesson stands, using only the context you were given. Don't go back over earlier steps.";
}

/** Silent: the page was hidden (another app, the lock screen). DRAFT. */
export const AWAY_NOTE = "The learner has left the screen and can't hear you. Stop talking and wait until you are told they are back.";

/** The page is shown again. DRAFT. */
export const BACK_NOTE = "The learner is back. Recap in one short sentence where you were, then carry on.";

/** The voice has said its last piece and the teacher is still writing the next. DRAFT. */
export const PREPARING_NOTE = "The next part is still being prepared. Say so in a few words, then wait.";

/** A tap on Carry on while the call is paused after silence. DRAFT. */
export const WAKE_NOTE = "The learner tapped to carry on. Say in a few words that you are listening.";

/** Phase 1's answer to a delegation, bound to its id. DRAFT. */
export const DELEGATION_NOT_YET = "You can't look that up by voice yet. Tell the learner so in a sentence, and that they can ask the Tutor in the text view.";

/** A long piece cut in parts: every part after the first. DRAFT. */
export function continuePiece(text: string): string {
	return `Carry on with this, in your own words: ${text}`;
}
