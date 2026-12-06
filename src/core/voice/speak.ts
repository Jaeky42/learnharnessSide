/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): what the
 * voice is handed, and when. Pure: no DOM, no timers, no requests; the clock
 * is passed in. Two parts:
 *
 * THE SPEAK DRIVER reads successive snapshots of the lesson as the page shows
 * it (its view messages, whether a turn is being written, the open
 * question, whether the page is visible) and answers what to hand over next,
 * each piece exactly once and in lesson order:
 *
 *   - the teacher's prose (the view's text parts, which is exactly what the
 *     lesson renders as prose: text and the output tool's message, never
 *     thinking or other tool arguments), cut by the splitter
 *     (src/core/voice/blocks.ts) into blocks and by splitToBudget into parts
 *     of at most VOICE_PIECE_MAX_TOKENS;
 *   - a note that something is on the board for each visual block (formulas,
 *     diagrams, tables, code), whose source goes to the board, never to the
 *     voice;
 *   - the open question (its text and options with their letters, never its
 *     answer), and the result once it has been answered, as the page graded it;
 *   - a note that the text view is needed, for a plugin's question, a demo
 *     or a figure (rule 5).
 *
 * The lesson's ids are not stable (a streamed message has a local id until
 * the record is read again), so a piece is known by its place: the n-th
 * prose block of the lesson, the n-th visual block, a question's tool call
 * id (which is stable). A block counts only once the splitter has let it go
 * (a block still being written stays in `pending`), and the splitter's
 * prefix rule keeps those places fixed as the text grows.
 *
 * A STEP is the teacher's writing from one learner input to the next: a
 * learner message starts one, and so does every question (the teacher's
 * reaction to an answer is a new step). The board shows the visual blocks of
 * the step the voice is on.
 *
 * THE PACER holds what the driver produced and lets it out one commentary at
 * a time. GPT-Live has no event that says an appended commentary has been
 * spoken (session.commentary.appended only says it was accepted; transcripts
 * have no "done"), so the next one goes once the voice has spoken since the
 * last one and both sides have then been quiet for VOICE_HANDOVER_QUIET_MS,
 * or once VOICE_HANDOVER_SILENT_MS has passed with no word at all. Silent
 * context (thinking) goes at once.
 */

import type { VoiceVisualKind } from "./blocks.ts";
import { splitForVoice, type VoicePiece } from "./blocks.ts";
import {
	askQuestion,
	AWAY_NOTE,
	BACK_NOTE,
	boardNote,
	continuePiece,
	lessonContext,
	openingNote,
	PREPARING_NOTE,
	resultNote,
	sayPiece,
	textViewOnly,
	type VoiceQuestion,
	type VoiceResult,
} from "./handover.ts";
import { estimateVoiceTokens, splitToBudget, VOICE_COMMENTARY_MAX_TOKENS, VOICE_PIECE_MAX_TOKENS } from "./lesson.ts";
import type { LhViewMessage } from "../view.ts";
import { displayedOptionLetter, optionLetterAt, questionDisplayOptions, type QuestionAnswerData } from "../question-core.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "../pending.ts";
import { parseAskInput, parseExplainInput, parseQuizInput } from "../tool-parts.ts";

// ─── What the driver reads ───────────────────────────────────────────────────

export interface VoiceLessonSnapshot {
	/** The lesson's view messages, as the page renders them. */
	messages: readonly LhViewMessage[];
	/** A turn is being written: the last text part may still grow. */
	streaming: boolean;
	/** The question the lesson's question box is on (its tool call id), or null. */
	pendingQuestionId: string | null;
	/** The page is on screen. */
	visible: boolean;
}

/** One thing the voice is to be handed, at its place in the lesson. */
export type VoiceUnit =
	| { key: string; step: number; type: "say"; text: string; part: number }
	| { key: string; step: number; type: "board"; visual: VoiceVisualKind }
	| { key: string; step: number; type: "question"; question: VoiceQuestion; toolCallId: string }
	| { key: string; step: number; type: "result"; result: VoiceResult; toolCallId: string }
	| { key: string; step: number; type: "text-only"; what: "question" | "demo" | "figure"; toolCallId: string };

/** A visual block for the board, with its step. */
export interface VoiceBoardVisual { id: string; visual: VoiceVisualKind; source: string; step: number }

/** What is sent on the data channel, once the pacer lets it go. */
export interface VoiceOutgoing {
	event: "commentary" | "thinking";
	content: string;
	/** The step this is about: the board follows it when it is sent. */
	step?: number;
	what: "say" | "board" | "question" | "result" | "text-only" | "context" | "opening" | "away" | "back" | "preparing" | "wake" | "delegation" | "ear";
	delegationId?: string;
}

// ─── Reading the lesson ──────────────────────────────────────────────────────

const QUESTION_PART_TYPES = new Set((QUESTION_TOOLS as readonly string[]).map((tool) => `tool-${tool}`));
const SPLIT_CACHE_MAX = 500;

interface Scan {
	/** Every unit present, in lesson order. */
	units: VoiceUnit[];
	/** Units from this index on wait for a question still being written. */
	readyTo: number;
	visuals: VoiceBoardVisual[];
	/** The last step that has anything in it. */
	lastStep: number;
	/** The prose of the last step that has prose, for silent context. */
	latestProse: string;
	/** Prose blocks counted (the lesson's prose so far). */
	proseBlocks: number;
}

/** The open question's words and options, never its answer. */
export function voiceQuestionOf(tool: string, toolCallId: string, input: unknown): VoiceQuestion | null {
	const kind = toolQuestionKind(tool);
	const canonical = tool === "probe" ? "quiz" : tool === "recall" ? "explain" : tool;
	const parsed = canonical === "quiz" ? parseQuizInput(input) : canonical === "explain" ? parseExplainInput(input) : parseAskInput(input);
	if (!parsed) return null;
	const multi = "multiSelect" in parsed && parsed.multiSelect === true;
	const rawOptions = kind === "explain" ? undefined : (parsed as { options?: Array<{ label: string; value?: string }> }).options;
	let options: Array<{ letter: string; label: string }> = [];
	if (rawOptions && rawOptions.length > 0) {
		// The question box's own order and letters (the same seeded shuffle).
		const { options: ordered, optionOrder } = questionDisplayOptions(rawOptions, kind, multi, toolCallId);
		options = ordered.map((option, i) => ({ letter: displayedOptionLetter(optionOrder, i + 1) ?? optionLetterAt(i + 1) ?? String(i + 1), label: option.label }));
	}
	const question: VoiceQuestion = { kind, prompt: parsed.question, options, multi };
	if (parsed.details) question.details = parsed.details;
	return question;
}

const letterOf = (answer: QuestionAnswerData, index: number) => displayedOptionLetter(answer.optionOrder, index) ?? optionLetterAt(index) ?? String(index);

/** The result to say, from the graded answer the lesson saved. */
export function voiceResultOf(answer: QuestionAnswerData): VoiceResult {
	if (answer.dismissed) return { type: "skipped" };
	const chosen = [
		...(Array.isArray(answer.answers) ? answer.answers : []).map((a) => `${letterOf(answer, a.index)}: ${a.label}`),
		...(answer.other ? [answer.other] : []),
	];
	if (answer.kind === "quiz") {
		const labels = new Map((answer.options ?? []).map((o) => [o.index, o.label]));
		const right = (answer.correctIndices ?? []).map((index) => `${letterOf(answer, index)}: ${labels.get(index) ?? ""}`.trim());
		const result: VoiceResult = { type: "quiz", dontKnow: answer.dontKnow, correct: answer.correct === true, chosen, right };
		if (answer.explanation?.trim()) result.explanation = answer.explanation.trim();
		return result;
	}
	if (answer.kind === "ask" && chosen.length > 0 && !answer.text) return { type: "choice", chosen };
	return { type: "sent" };
}

function scanLesson(snapshot: VoiceLessonSnapshot, cache: Map<string, VoicePiece[]>): Scan {
	const units: VoiceUnit[] = [];
	const visuals: VoiceBoardVisual[] = [];
	let readyTo = -1;
	let step = 0;
	let stepHasContent = false;
	let lastStep = 0;
	let proseOrdinal = 0;
	let visualOrdinal = 0;
	let latestProse = "";
	let currentProse: string[] = [];
	const touch = () => { stepHasContent = true; lastStep = step; };
	const nextStep = () => {
		if (currentProse.length) latestProse = currentProse.join("\n\n");
		currentProse = [];
		if (stepHasContent) step++;
		stepHasContent = false;
	};
	const block = (at: number) => { if (readyTo === -1) readyTo = at; };

	const messages = snapshot.messages;
	const lastMessage = messages.length - 1;
	messages.forEach((message, mi) => {
		if (message.role === "user") { nextStep(); return; }
		message.parts.forEach((part, pi) => {
			if (part.type === "text") {
				const text = typeof part.text === "string" ? part.text : "";
				const growing = snapshot.streaming && mi === lastMessage && pi === message.parts.length - 1;
				let pieces: VoicePiece[];
				if (growing) pieces = splitForVoice(text).pieces;
				else {
					const cached = cache.get(text);
					if (cached) pieces = cached;
					else {
						pieces = splitForVoice(text, { final: true }).pieces;
						if (cache.size >= SPLIT_CACHE_MAX) cache.delete(cache.keys().next().value!);
						cache.set(text, pieces);
					}
				}
				for (const piece of pieces) {
					touch();
					if (piece.kind === "prose") {
						const ordinal = proseOrdinal++;
						currentProse.push(piece.text);
						splitToBudget(piece.text, VOICE_PIECE_MAX_TOKENS).forEach((text, k) => {
							units.push({ key: `p:${ordinal}:${k}`, step, type: "say", text, part: k });
						});
					} else {
						const ordinal = visualOrdinal++;
						visuals.push({ id: `v:${ordinal}`, visual: piece.visual, source: piece.source, step });
						units.push({ key: `v:${ordinal}`, step, type: "board", visual: piece.visual });
					}
				}
				return;
			}
			const id = typeof part.toolCallId === "string" ? part.toolCallId : null;
			if (!id) return;
			if (part.pluginQuestion) {
				if (part.state === "input-available") {
					touch();
					units.push({ key: `t:q:${id}`, step, type: "text-only", what: "question", toolCallId: id });
				}
				nextStep();
				return;
			}
			if (QUESTION_PART_TYPES.has(part.type)) {
				if (part.state === "output-error") return; // a rejected call the teacher retries
				const tool = part.type.slice("tool-".length);
				if (part.state === "output-available") {
					touch();
					const question = voiceQuestionOf(tool, id, part.input);
					if (question) units.push({ key: `q:${id}`, step, type: "question", question, toolCallId: id });
					if (part.output && typeof part.output === "object") units.push({ key: `r:${id}`, step, type: "result", result: voiceResultOf(part.output as QuestionAnswerData), toolCallId: id });
				} else if (part.state === "input-available" && id === snapshot.pendingQuestionId) {
					touch();
					const question = voiceQuestionOf(tool, id, part.input);
					if (question) units.push({ key: `q:${id}`, step, type: "question", question, toolCallId: id });
				} else {
					// Still being written, or waiting behind another question.
					block(units.length);
				}
				nextStep();
				return;
			}
			if ((part.type === "tool-demo" || part.type === "tool-visual") && part.state !== "output-error") {
				touch();
				units.push({ key: `t:${part.type === "tool-demo" ? "demo" : "figure"}:${id}`, step, type: "text-only", what: part.type === "tool-demo" ? "demo" : "figure", toolCallId: id });
			}
		});
	});
	if (currentProse.length) latestProse = currentProse.join("\n\n");
	return { units, readyTo: readyTo === -1 ? units.length : readyTo, visuals, lastStep, latestProse, proseBlocks: proseOrdinal };
}

// ─── Turning units into what is sent ─────────────────────────────────────────

/**
 * Commentary text for a hand-over, cut to GPT-Live's limit: the content is
 * split so that each wrapped part fits VOICE_COMMENTARY_MAX_TOKENS; every
 * part after the first is wrapped as a continuation.
 */
export function fitCommentary(wrap: (text: string) => string, content: string): string[] {
	const room = VOICE_COMMENTARY_MAX_TOKENS - estimateVoiceTokens(wrap(""));
	return splitToBudget(content, Math.max(50, room)).map((part, i) => (i === 0 ? wrap(part) : continuePiece(part)));
}

/** A whole text, fitted: when even the wrapper with nothing in it is too long, it is cut as it is. */
function fitWhole(text: string): string[] {
	return estimateVoiceTokens(text) <= VOICE_COMMENTARY_MAX_TOKENS ? [text] : splitToBudget(text, VOICE_COMMENTARY_MAX_TOKENS);
}

/**
 * The units of one batch, as commentaries in order. Visual notes in a row are
 * one note; a note right before a prose part of the same step rides with it.
 */
export function outgoingFor(units: readonly VoiceUnit[]): VoiceOutgoing[] {
	const out: VoiceOutgoing[] = [];
	for (let i = 0; i < units.length; i++) {
		const unit = units[i]!;
		if (unit.type === "board") {
			const kinds: VoiceVisualKind[] = [unit.visual];
			while (units[i + 1]?.type === "board" && units[i + 1]!.step === unit.step) kinds.push((units[++i] as { visual: VoiceVisualKind }).visual);
			const next = units[i + 1];
			if (next && next.type === "say" && next.step === unit.step && next.part === 0) {
				i++;
				const note = boardNote(kinds);
				for (const content of fitCommentary((text) => `${note} ${sayPiece(text)}`, next.text)) out.push({ event: "commentary", content, step: unit.step, what: "say" });
				continue;
			}
			out.push({ event: "commentary", content: boardNote(kinds), step: unit.step, what: "board" });
			continue;
		}
		if (unit.type === "say") {
			const wrap = unit.part === 0 ? sayPiece : continuePiece;
			for (const content of fitCommentary(wrap, unit.text)) out.push({ event: "commentary", content, step: unit.step, what: "say" });
			continue;
		}
		if (unit.type === "question") {
			for (const content of fitWhole(askQuestion(unit.question))) out.push({ event: "commentary", content, step: unit.step, what: "question" });
			continue;
		}
		if (unit.type === "result") {
			for (const content of fitWhole(resultNote(unit.result))) out.push({ event: "commentary", content, step: unit.step, what: "result" });
			continue;
		}
		out.push({ event: "commentary", content: textViewOnly(unit.what), step: unit.step, what: "text-only" });
	}
	return out;
}

// ─── The driver ──────────────────────────────────────────────────────────────

/** At most this much of the latest step goes in as silent context at opening (in commentaries' worth). */
export const VOICE_CONTEXT_MAX_PARTS = 3;

export interface VoiceOpening {
	outgoing: VoiceOutgoing[];
	/** The step the board starts on. */
	boardStep: number;
}

export class SpeakDriver {
	private readonly emitted = new Set<string>();
	private readonly cache = new Map<string, VoicePiece[]>();
	private opened = false;
	private wasVisible = true;
	private proseBlocks = 0;
	private last: Scan | null = null;

	/**
	 * The view opens (rule 9): everything the lesson already shows counts as
	 * handed over, except the open question, which is read. The latest
	 * step's prose goes in as silent context, then a sentence on where the
	 * lesson stands.
	 */
	open(snapshot: VoiceLessonSnapshot): VoiceOpening {
		const scan = this.scan(snapshot);
		this.opened = true;
		this.wasVisible = snapshot.visible;
		this.proseBlocks = scan.proseBlocks;
		const held: VoiceUnit[] = [];
		scan.units.forEach((unit, i) => {
			const open = i < scan.readyTo && (
				(unit.type === "question" && unit.toolCallId === snapshot.pendingQuestionId && !scan.units.some((u) => u.key === `r:${unit.toolCallId}`))
				|| (unit.type === "text-only" && unit.what === "question"));
			if (open) held.push(unit);
			else this.emitted.add(unit.key);
		});
		for (const unit of held) this.emitted.add(unit.key);
		const outgoing: VoiceOutgoing[] = [];
		const midLesson = scan.proseBlocks > 0 || scan.units.length > 0;
		if (scan.latestProse.trim()) {
			const parts = fitCommentary(lessonContext, scan.latestProse);
			for (const content of parts.slice(-VOICE_CONTEXT_MAX_PARTS)) outgoing.push({ event: "thinking", content, what: "context" });
		}
		outgoing.push({ event: "commentary", content: openingNote(midLesson), step: scan.lastStep, what: "opening" });
		outgoing.push(...outgoingFor(held));
		return { outgoing, boardStep: scan.lastStep };
	}

	/**
	 * What to hand over now: everything new since the last call, in order,
	 * up to a question still being written. Nothing while the page is
	 * hidden; leaving says the learner is away (silent), and coming back
	 * says to pick up before the pieces that arrived meanwhile.
	 */
	advance(snapshot: VoiceLessonSnapshot): VoiceOutgoing[] {
		if (!this.opened) return this.open(snapshot).outgoing;
		const out: VoiceOutgoing[] = [];
		if (!snapshot.visible) {
			if (this.wasVisible) out.push({ event: "thinking", content: AWAY_NOTE, what: "away" });
			this.wasVisible = false;
			return out;
		}
		if (!this.wasVisible) {
			out.push({ event: "commentary", content: BACK_NOTE, what: "back" });
			this.wasVisible = true;
		}
		const scan = this.scan(snapshot);
		if (scan.proseBlocks < this.proseBlocks) {
			// The lesson shown has fewer prose blocks than before (read again in
			// another shape): count all of it as handed over rather than say it twice.
			for (const unit of scan.units) this.emitted.add(unit.key);
			this.proseBlocks = scan.proseBlocks;
			return out;
		}
		this.proseBlocks = scan.proseBlocks;
		const fresh: VoiceUnit[] = [];
		for (let i = 0; i < scan.readyTo; i++) {
			const unit = scan.units[i]!;
			if (this.emitted.has(unit.key)) continue;
			// A result belongs to a question this view read; one answered before it opened stays unsaid.
			if (unit.type === "result" && !this.emitted.has(`q:${unit.toolCallId}`)) { this.emitted.add(unit.key); continue; }
			this.emitted.add(unit.key);
			fresh.push(unit);
		}
		out.push(...outgoingFor(fresh));
		return out;
	}

	/** The board's visual blocks for a step (all of them that are complete). */
	board(step: number): VoiceBoardVisual[] {
		return (this.last?.visuals ?? []).filter((v) => v.step === step);
	}

	private scan(snapshot: VoiceLessonSnapshot): Scan {
		this.last = scanLesson(snapshot, this.cache);
		return this.last;
	}
}

// ─── The pacer ───────────────────────────────────────────────────────────────

/** Both sides quiet this long after the voice spoke: the next commentary goes. */
export const VOICE_HANDOVER_QUIET_MS = 1200;
/** No word at all this long after a commentary: the next one goes anyway. */
export const VOICE_HANDOVER_SILENT_MS = 15_000;
/** The voice has said a result and the teacher is still writing: after this much quiet, say so once. */
export const VOICE_PREPARING_AFTER_MS = 6000;

export class HandoverPacer {
	private queue: VoiceOutgoing[] = [];
	private waiting: { sentAt: number; spoke: boolean } | null = null;
	private lastWordsAt = Number.NEGATIVE_INFINITY;
	private lastSent: VoiceOutgoing["what"] | null = null;
	private preparingSaid = false;
	/** Phase 2: the learner's spoken answer or message went to the teacher; the wait may be covered as after a result. */
	private teacherOwed = false;

	get length(): number { return this.queue.length; }

	/** Queue items in order; leaving and coming back go ahead of what is queued. */
	push(items: readonly VoiceOutgoing[]): void {
		const front: VoiceOutgoing[] = [];
		for (const item of items) {
			// Back before "away" was even sent: the away note is moot.
			if (item.what === "back") this.queue = this.queue.filter((queued) => queued.what !== "away");
			if (item.what === "away" || item.what === "back") front.push(item);
			else this.queue.push(item);
			if (item.event === "commentary") this.preparingSaid = false;
		}
		this.queue.unshift(...front);
	}

	/** The voice said something (an output transcript fragment). */
	noteTutorWords(now: number): void {
		this.lastWordsAt = now;
		if (this.waiting) this.waiting.spoke = true;
	}

	/** The learner said something: the next commentary waits until both are quiet. */
	noteLearnerWords(now: number): void {
		this.lastWordsAt = now;
	}

	/** A commentary sent outside the queue (coming back to the page) counts as the one being said. */
	sentOutside(item: VoiceOutgoing, now: number): void {
		if (item.event === "commentary") { this.waiting = { sentAt: now, spoke: false }; this.lastSent = item.what; }
	}

	/** The learner's answer or message (by voice) went to the teacher: "being prepared" may cover the wait, as after a result. */
	expectTeacher(): void {
		this.teacherOwed = true;
		this.preparingSaid = false;
	}

	/** Drop everything queued (the call ended). */
	clear(): void {
		this.queue = [];
		this.waiting = null;
	}

	private voiceFree(now: number): boolean {
		if (!this.waiting) return now - this.lastWordsAt >= VOICE_HANDOVER_QUIET_MS;
		if (this.waiting.spoke) return now - this.lastWordsAt >= VOICE_HANDOVER_QUIET_MS;
		return now - this.waiting.sentAt >= VOICE_HANDOVER_SILENT_MS;
	}

	/**
	 * What to send now, or nothing. Silent context goes at once; a commentary
	 * once the voice is free. With nothing queued, the voice free after a
	 * result, and the teacher still writing: one "being prepared" note.
	 * `hold` (the page is hidden) lets only silent context through.
	 */
	next(now: number, { busy, hold = false }: { busy: boolean; hold?: boolean }): VoiceOutgoing | null {
		const head = this.queue[0];
		if (head && head.event === "thinking") return this.queue.shift()!;
		// While the page is hidden only silent context goes.
		if (hold || !this.voiceFree(now)) return null;
		if (head) {
			this.queue.shift();
			this.waiting = { sentAt: now, spoke: false };
			this.lastSent = head.what;
			if (head.what === "say" || head.what === "board" || head.what === "question") this.teacherOwed = false;
			return head;
		}
		if (busy && (this.lastSent === "result" || this.teacherOwed) && !this.preparingSaid && now - this.lastWordsAt >= VOICE_PREPARING_AFTER_MS) {
			this.preparingSaid = true;
			const item: VoiceOutgoing = { event: "commentary", content: PREPARING_NOTE, what: "preparing" };
			this.waiting = { sentAt: now, spoke: false };
			this.lastSent = item.what;
			return item;
		}
		return null;
	}
}
