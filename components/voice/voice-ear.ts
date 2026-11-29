/**
 * FORK (voice, Phase 2 of docs/fork/plans/voice-session-plan.md): the voice
 * view's ear. Framework-free; the clock, the timers, the interpreter route,
 * the question box and the voice are handed in, so tests script them.
 *
 * What the learner says (input transcript only) is collected into utterances
 * (hear.ts). An utterance ends after VOICE_LONG_SETTLE_MS of silence; after
 * VOICE_ANSWER_SETTLE_MS the fixed rules are tried on what was said so far
 * and, if one takes it whole, it ends there (a multi-select question keeps the
 * long settle). An utterance that is the voice's own words heard back
 * through a loudspeaker (isVoiceEcho) is dropped first, in every mode. Each
 * other one is read for what is open on the lesson:
 *
 *   - a question with options: the fixed rules first (an answer, a confidence
 *     for a marked answer, a submit command). Anything else goes into "Your
 *     thinking" word for word at once, and then to the learner's own model
 *     (the interpreter route). Taken out of the box again when it turns out to
 *     be a question for the tutor, words to the voice, "submit", or an answer
 *     that carries no reason. An answer is marked in the real question box
 *     and sent through the box's own submit (the builder and grading a tap uses):
 *       - with a confidence (or "I don't know", or a kind with no bar): sent;
 *       - a quiz answer with no confidence (decision 11b): marked, the voice
 *         asks how sure; from then on a confidence said at any time, however
 *         many tries it takes, moves the bar and sends it, and "submit" sends
 *         it with the bar where it is; a bar the learner moved by hand wins;
 *       - the voice speaks only to ask how sure, to ask which option when the
 *         model says the learner tried to answer and it isn't clear, twice
 *         when a confidence isn't understood, and for "submit" with nothing
 *         marked. Thinking aloud, and a model that fails, are silent;
 *   - a question answered in words: every utterance is appended to "Your
 *     answer"; it is sent only by "submit" (or a tap). The model is asked only
 *     to catch a question for the tutor, words to the voice and "submit";
 *   - a question for the tutor: the voice's own delegation takes it, or,
 *     after DELEGATION_WAIT_MS, the page asks the Tutor itself (askTutor);
 *   - no question, and the lesson waiting for the learner: what they said is
 *     their message to the teacher, sent as typing it would be, once the
 *     voice is quiet (so an echo of what it is saying isn't sent);
 *   - anything else (the teacher writing, a plugin's question, the call not
 *     live): nothing; the voice handles it.
 *
 * An answer the box said it sent is watched until the question really leaves;
 * one that didn't is sent again within VOICE_SUBMIT_RETRY_MS.
 *
 * One use per utterance: an utterance sent as an answer or a message can't
 * also become a delegation's question, and one a delegation took is not
 * sent. One answer per question. A newer utterance supersedes an older one
 * still being worked out (its request is aborted); when the newer one goes to
 * the model too, the older words are joined onto it. While an utterance is
 * worked out the lesson's hand-overs are held.
 */

import {
	ASK_BACK_NOTE,
	ASK_CONFIDENCE_AGAIN_NOTE,
	ASK_CONFIDENCE_NOTE,
	CONFIDENCE_ON_SCREEN_NOTE,
	findSubmitCommand,
	isLetterWithOptionWords,
	isOptionWords,
	isVoiceEcho,
	looseChoice,
	looseConfidence,
	recogniseAnswer,
	recogniseConfidence,
	findStopPhrase,
	VOICE_STOP_HOLD_MS,
	UNCLEAR,
	UtteranceCollector,
	VOICE_ANSWER_SETTLE_MS,
	VOICE_LONG_SETTLE_MS,
	VOICE_MESSAGE_HOLD_MAX_MS,
	type InterpretMode,
	type Utterance,
	type VoiceInterpretation,
	type VoiceQuestion,
} from "@/src/core";
import type { QuestionVoiceDraft, QuestionVoiceHandle } from "@/components/question-dock";

export type EarContext =
	| { kind: "question"; toolCallId: string; question: VoiceQuestion }
	| { kind: "idle" }
	| { kind: "none" };

/**
 * Why the interpreter gave no reading: the model's call failed, timed out or
 * gave no text, the session has no model or key, or the server has no call.
 */
export type ReadingFailure = "model_failed" | "timeout" | "no_model" | "no_key" | "empty_reply" | "no_call";
export const READING_FAILURES: readonly ReadingFailure[] = ["model_failed", "timeout", "no_model", "no_key", "empty_reply", "no_call"];
/**
 * A reading, and when it is "unclear" because the service failed, why;
 * `unread` when the model replied but its reply didn't fit. Either way the
 * model couldn't read the words, and the safety nets (looseChoice,
 * looseConfidence) may.
 */
export type EarReading = VoiceInterpretation & { failure?: ReadingFailure; unread?: boolean };

export interface InterpretRequest {
	signal: AbortSignal;
	/** The open question the words are read for (the server checks it is still the one open). */
	toolCallId?: string;
}

// ─── The learner's spoken words in the box ───────────────────────────────────

/** What one appended utterance changed in a field, so it can be taken out again. */
export interface SpokenMark {
	/** The field before the words were appended. */
	before: string;
	/** The field right after. */
	after: string;
	/** What was appended: the words, after one space unless the field was empty or ended in whitespace. */
	piece: string;
}

/** The field with the learner's words appended after one space (none in an empty field, or one that ends in whitespace). */
export function appendSpokenText(field: string, words: string): { value: string; mark: SpokenMark } | null {
	const said = words.trim();
	if (!said) return null;
	const piece = field === "" || /\s$/u.test(field) ? said : ` ${said}`;
	const value = field + piece;
	return { value, mark: { before: field, after: value, piece } };
}

/**
 * The field with those words taken out again, if they are still there
 * unchanged: the field as it was (anything appended after them kept), or the
 * words' only occurrence with its space. Null when they can't be found.
 */
export function removeSpokenText(current: string, mark: SpokenMark): string | null {
	if (current === mark.after) return mark.before;
	if (current.startsWith(mark.after)) {
		const rest = current.slice(mark.after.length);
		return mark.before ? mark.before + rest : rest.replace(/^\s+/u, "");
	}
	const bare = mark.piece.replace(/^\s+/u, "");
	const at = current.indexOf(bare);
	if (!bare || at < 0 || current.indexOf(bare, at + 1) >= 0) return null;
	let head = current.slice(0, at);
	let tail = current.slice(at + bare.length);
	if (head && !/\s$/u.test(head)) return null; // part of a longer word
	if (tail && !/^\s/u.test(tail)) return null;
	if (!head) tail = tail.replace(/^ /u, "");
	else if (!tail || tail.startsWith(" ")) head = head.replace(/ $/u, "");
	return head + tail;
}

// ─── The ear ──────────────────────────────────────────────────────────────────

export interface VoiceEarDeps {
	now(): number;
	setTimeout(run: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
	/** What is open on the lesson now ("none" unless the call is live). */
	context(): EarContext;
	/** The interpreter route; a failure reads as unclear, null means drop silently (the question changed). */
	interpret(text: string, mode: InterpretMode, request: InterpretRequest): Promise<EarReading | null>;
	/** The open question box's handle. */
	dock(): QuestionVoiceHandle | null;
	/** The learner's message to the teacher, as typing it would send it. */
	sendMessage(text: string): void;
	/** A note for the voice. */
	say(content: string): void;
	/** Hold (or release) the lesson's hand-overs while words are worked out. */
	setHeld(held: boolean): void;
	/** The learner's answer or message went to the teacher. */
	expectTeacher(): void;
	/** The voice's own words of the last VOICE_ECHO_WINDOW_MS. */
	recentVoice(): string;
	/** The voice is speaking, spoke within VOICE_QUIET_MS, or has pieces queued. */
	voiceBusy(): boolean;
	/** The voice's tail: it has stopped producing words and has nothing queued, but spoke within VOICE_QUIET_MS (absent: never). */
	voiceTail?(): boolean;
	/** Phase 3: whether the "Don't interrupt" mode is on (absent: off). */
	noInterrupt?(): boolean;
	/** Phase 3: hold (or release) the lesson's hand-overs for a learner who said a stop phrase. */
	holdForStop?(held: boolean): void;
	/** A question for the tutor no delegation took: the page asks the Tutor itself and hands the answer to the voice. */
	askTutor?(text: string): void;
}

/** A delegation takes the learner's last utterance as its question when it ended this recently. */
export const DELEGATION_UTTERANCE_MS = 15_000;
/** A delegation that came before its words waits this long for them to start; a question for the tutor waits this long for a delegation before the page asks itself. */
export const DELEGATION_WAIT_MS = 4000;
/** An answer the box couldn't send, or that didn't leave, is tried again for this long, every VOICE_SUBMIT_RETRY_EVERY_MS. */
export const VOICE_SUBMIT_RETRY_MS = 10_000;
export const VOICE_SUBMIT_RETRY_EVERY_MS = 500;
/** An answer the box said it sent must have left (the question is no longer the open one) within this long, or it is sent again. */
export const VOICE_SUBMIT_CONFIRM_MS = 3000;
/** How often a held message looks whether the voice has gone quiet. */
const QUIET_CHECK_MS = 250;

/** An utterance, with the ids of every utterance whose words it holds (a newer one joined onto an older). */
type Heard = Utterance & { ids: number[] };
interface Awaiting { toolCallId: string; tries: number; bar: number }
interface Reading { utterance: Heard; controller: AbortController; scope: string }
interface Waiter { resolve: (text: string | null) => void; timer: unknown }
interface Chosen { options?: number[]; dontKnow?: boolean; confidence?: number | null; text?: string }

const heardOf = (utterance: Utterance): Heard => ({ ...utterance, ids: [utterance.id] });

export class VoiceEar {
	private readonly deps: VoiceEarDeps;
	private readonly collector = new UtteranceCollector();
	private timer: unknown = null;
	private latest = 0;
	private awaiting: Awaiting | null = null;
	private readonly sent = new Set<string>();
	private readonly submitting = new Set<string>();
	/** Utterances a delegation took, or that were sent as an answer or a message, or asked of the Tutor. */
	private readonly used = new Set<number>();
	/** Each utterance's words in the open question's box, by utterance id. */
	private readonly box = new Map<number, { toolCallId: string; mark: SpokenMark }>();
	private last: { utterance: Heard; at: number } | null = null;
	private reading: Reading | null = null;
	private waiter: Waiter | null = null;
	private readonly timers = new Set<unknown>();
	private disposed = false;
	private inflight = 0;
	/** Phase 3: the utterance under way began while the voice had more to say (the mode on), and whether that was its tail. */
	private startedBusy = false;
	private startedTail = false;
	/** Phase 3: a stop phrase holds the hand-overs; until the follow-up is dealt with, or a delegation is answered. */
	private stop: { timer: unknown; forDelegation: boolean } | null = null;

	constructor(deps: VoiceEarDeps) {
		this.deps = deps;
	}

	/** One of the learner's transcript fragments. */
	hear(delta: string, now: number): void {
		if (this.disposed || !delta) return;
		// Phase 3: whether this utterance began while the voice had more to say.
		if (!this.collector.pending && delta.trim()) {
			this.startedBusy = this.deps.noInterrupt?.() === true && this.deps.voiceBusy();
			this.startedTail = this.startedBusy && this.deps.voiceTail?.() === true;
		}
		this.collector.hear(delta, now);
		// After a stop phrase, the hold lasts while the learner keeps talking.
		if (this.stop) this.armStopTimer();
		this.schedule();
	}

	/** Takes the "began while the voice was busy" marks of the utterance just taken. */
	private takeStartedBusy(): { busy: boolean; tail: boolean } {
		const marks = { busy: this.startedBusy, tail: this.startedTail };
		this.startedBusy = false;
		this.startedTail = false;
		return marks;
	}

	// ─── Phase 3: the "Don't interrupt" mode ─────────────────────────────────

	private startStop(): void {
		if (this.stop) return;
		this.stop = { timer: null, forDelegation: false };
		this.deps.holdForStop?.(true);
		this.armStopTimer();
	}

	private armStopTimer(): void {
		const stop = this.stop;
		if (!stop) return;
		this.cancel(stop.timer);
		stop.timer = this.later(() => this.endStop(), VOICE_STOP_HOLD_MS);
	}

	/** The held hand-overs resume, once. */
	private endStop(): void {
		const stop = this.stop;
		if (!stop) return;
		this.stop = null;
		this.cancel(stop.timer);
		this.deps.holdForStop?.(false);
	}

	/** A delegation's answer (or the page's own question to the Tutor) went to the voice: a stop that waited for it ends. */
	noteDelegationAnswered(): void {
		if (this.stop?.forDelegation) this.endStop();
	}

	// ─── When an utterance ends ──────────────────────────────────────────────

	/** Whether a confidence would be taken now for this question: an answer is marked on a question with a bar. */
	private wantsConfidence(toolCallId: string, question: VoiceQuestion): boolean {
		if (question.kind !== "quiz") return false;
		if (this.awaiting?.toolCallId === toolCallId) return true;
		return this.deps.dock()?.hasAnswer() === true;
	}

	/** Whether the fixed rules take these words whole for what is open: they end an utterance after the short settle. */
	private rulesTakeWhole(text: string): boolean {
		const context = this.deps.context();
		if (context.kind !== "question") return false;
		const words = this.deps.noInterrupt?.() === true ? (() => { const said = findStopPhrase(text); return said.found ? said.rest : text; })() : text;
		if (!words.trim()) return false;
		if (findSubmitCommand(words)?.rest === "") return true;
		const { question, toolCallId } = context;
		if (question.options.length === 0) return false;
		if (this.wantsConfidence(toolCallId, question) && recogniseConfidence(words) !== null) return true;
		return !question.multi && recogniseAnswer(words, question) !== null;
	}

	/** Whether the short settle's look at the rules applies for what is open now (a multi-select answer keeps the long one). */
	private shortLook(): boolean {
		const context = this.deps.context();
		if (context.kind !== "question") return false;
		if (context.question.options.length === 0) return true;
		return !context.question.multi || this.awaiting?.toolCallId === context.toolCallId;
	}

	private later(run: () => void, ms: number): unknown {
		const handle = this.deps.setTimeout(() => { this.timers.delete(handle); if (!this.disposed) run(); }, ms);
		this.timers.add(handle);
		return handle;
	}

	private cancel(handle: unknown): void {
		if (handle === null) return;
		this.timers.delete(handle);
		this.deps.clearTimeout(handle);
	}

	private schedule(): void {
		this.cancel(this.timer);
		this.timer = null;
		const lastAt = this.collector.dueAt(0);
		if (lastAt === null) return;
		const at = lastAt + (this.shortLook() ? VOICE_ANSWER_SETTLE_MS : VOICE_LONG_SETTLE_MS);
		this.timer = this.later(() => this.settle(), Math.max(0, at - this.deps.now()));
	}

	private settle(): void {
		this.timer = null;
		const lastAt = this.collector.dueAt(0);
		if (lastAt === null) return;
		const now = this.deps.now();
		if (now - lastAt < VOICE_LONG_SETTLE_MS && !this.rulesTakeWhole(this.collector.pending)) {
			// Not a clear case yet: keep collecting until the long settle.
			this.timer = this.later(() => this.settle(), lastAt + VOICE_LONG_SETTLE_MS - now);
			return;
		}
		const utterance = this.collector.takeNow();
		if (!utterance) return;
		const started = this.takeStartedBusy();
		if (this.waiter) { this.giveToWaiter(heardOf(utterance)); return; }
		void this.read(heardOf(utterance), started);
	}

	private giveToWaiter(utterance: Heard): void {
		const waiter = this.waiter;
		if (!waiter) return;
		this.waiter = null;
		this.cancel(waiter.timer);
		this.use(utterance);
		this.last = { utterance, at: this.deps.now() };
		waiter.resolve(utterance.text);
	}

	private use(utterance: Heard): void {
		for (const id of utterance.ids) this.used.add(id);
	}

	private isUsed(utterance: Heard): boolean {
		return utterance.ids.some((id) => this.used.has(id));
	}

	/**
	 * A delegation (the voice handed a question over): the learner's words it
	 * is about. The words under way, or the last utterance if it ended in the
	 * last DELEGATION_UTTERANCE_MS and wasn't used; otherwise (the delegation
	 * came before its words) the next utterance, waited for DELEGATION_WAIT_MS.
	 * The words taken are no longer read as an answer or a message, and come
	 * out of the question box again. Null: nothing to ask.
	 */
	claimForDelegation(): Promise<string | null> {
		if (this.disposed) return Promise.resolve(null);
		const now = this.collector.takeNow();
		this.takeStartedBusy();
		if (now) {
			if (this.stop) this.stop.forDelegation = true;
			this.cancel(this.timer);
			this.timer = null;
			const heard = heardOf(now);
			this.use(heard);
			this.last = { utterance: heard, at: this.deps.now() };
			return Promise.resolve(now.text);
		}
		const last = this.last;
		if (last && this.deps.now() - last.at <= DELEGATION_UTTERANCE_MS && !this.isUsed(last.utterance)) {
			if (this.stop) this.stop.forDelegation = true;
			this.use(last.utterance);
			this.takeOut(last.utterance);
			return Promise.resolve(last.utterance.text);
		}
		if (this.waiter) { const earlier = this.waiter; this.waiter = null; this.cancel(earlier.timer); earlier.resolve(null); }
		return new Promise((resolve) => {
			const timer = this.later(() => {
				if (this.waiter?.timer !== timer) return;
				const words = this.collector.takeNow();
				this.takeStartedBusy();
				if (words) { this.cancel(this.timer); this.timer = null; this.giveToWaiter(heardOf(words)); return; }
				this.waiter = null;
				resolve(null);
			}, DELEGATION_WAIT_MS);
			this.waiter = { resolve, timer };
		});
	}

	/** Listening again after dispose (an effect that runs twice in development). */
	resume(): void {
		this.disposed = false;
	}

	/** The call ended or the view closed: nothing scheduled or in flight may act. */
	dispose(): void {
		this.disposed = true;
		for (const handle of [...this.timers]) this.deps.clearTimeout(handle);
		this.timers.clear();
		this.timer = null;
		this.reading?.controller.abort();
		this.reading = null;
		this.awaiting = null;
		this.submitting.clear();
		if (this.waiter) { const waiter = this.waiter; this.waiter = null; waiter.resolve(null); }
		if (this.stop) { this.stop = null; this.deps.holdForStop?.(false); }
	}

	/** One reading at a time: a newer one aborts the older (whose words it may take over). */
	private async interpret(utterance: Heard, mode: InterpretMode, scope: string, toolCallId?: string): Promise<EarReading | null> {
		const id = ++this.latest;
		const controller = new AbortController();
		this.reading = { utterance, controller, scope };
		this.inflight++;
		this.deps.setHeld(true);
		let result: EarReading | null;
		try { result = await this.deps.interpret(utterance.text, mode, { signal: controller.signal, ...(toolCallId ? { toolCallId } : {}) }); }
		catch { result = UNCLEAR; }
		finally {
			this.inflight--;
			if (this.inflight === 0 && !this.disposed) this.deps.setHeld(false);
			if (this.reading?.controller === controller) this.reading = null;
		}
		if (id !== this.latest || this.disposed || controller.signal.aborted) return null; // superseded, or the call ended
		if (this.isUsed(utterance)) return null; // a delegation took these words
		return result;
	}

	/** A reading still in flight is aborted; with `join` (the newer words go to the model too), in the same scope, its words are joined onto these. */
	private supersede(utterance: Heard, scope: string, join: boolean): Heard {
		const older = this.reading;
		this.latest++; // anything older still being worked out no longer counts
		if (!older) return utterance;
		older.controller.abort();
		this.reading = null;
		if (!join || older.scope !== scope || this.isUsed(older.utterance)) return utterance;
		const joined: Heard = { id: utterance.id, ids: [...older.utterance.ids, ...utterance.ids], text: `${older.utterance.text} ${utterance.text}` };
		this.last = { utterance: joined, at: this.deps.now() };
		return joined;
	}

	/**
	 * Phase 3: with the "Don't interrupt" mode on, an utterance that began
	 * while the voice had more to say is let go, unless it holds a stop phrase,
	 * or it began in the voice's tail and the fixed rules take it whole as an
	 * awaited confidence or a submit command; a stop phrase then holds the
	 * hand-overs, and the words that came with it (or the learner's next
	 * utterance) are read as if the voice were quiet; once they are dealt
	 * with, or after VOICE_STOP_HOLD_MS with nothing more, the hand-overs
	 * resume. A stop phrase said to a quiet voice is just taken out of the
	 * words ("wait" alone is nothing). With the mode off: as before.
	 */
	private async read(heard: Heard, started: { busy: boolean; tail: boolean } = { busy: false, tail: false }): Promise<void> {
		if (this.disposed || this.deps.noInterrupt?.() !== true) return this.readNow(heard);
		const following = this.stop !== null;
		const said = findStopPhrase(heard.text);
		if (started.busy && !following && !said.found && !(started.tail && this.tailTakes(heard.text))) return; // talked over the voice: let go
		if (said.found && started.busy && !following) this.startStop();
		if (said.found && !said.rest) return; // the phrase alone: the next utterance is the learner's
		const words: Heard = said.found ? { ...heard, text: said.rest } : heard;
		const stopping = this.stop !== null;
		await this.readNow(words);
		// Dealt with (an answer, a message, an ask-back, nothing to take): the lesson goes on.
		// A question the voice handed over waits for its answer (noteDelegationAnswered).
		if (stopping && this.stop && !this.stop.forDelegation) this.endStop();
	}

	/** Said in the voice's tail: an awaited confidence or a submit command, by the fixed rules, is not let go. */
	private tailTakes(text: string): boolean {
		const context = this.deps.context();
		if (context.kind !== "question") return false;
		if (findSubmitCommand(text)?.rest === "") return true;
		return context.question.options.length > 0 && this.wantsConfidence(context.toolCallId, context.question) && recogniseConfidence(text) !== null;
	}

	private async readNow(heard: Heard): Promise<void> {
		if (this.disposed) return;
		this.last = { utterance: heard, at: this.deps.now() };
		if (this.isUsed(heard)) return;
		const context = this.deps.context();
		// The voice's own words, heard back: in every mode, before anything else;
		// but with a question open, never an answer the fixed rules take, an
		// option's own words, or a letter said with option words (the learner
		// repeats what the voice just read).
		const answerLike = context.kind === "question" && (recogniseAnswer(heard.text, context.question) !== null
			|| isOptionWords(heard.text, context.question) || isLetterWithOptionWords(heard.text, context.question));
		if (!answerLike && isVoiceEcho(heard.text, this.deps.recentVoice())) return;
		if (context.kind === "none") return;
		if (context.kind === "idle") {
			const utterance = this.supersede(heard, "idle", true);
			const result = await this.interpret(utterance, "idle", "idle");
			if (!result) return;
			if (result.kind === "question") return this.forTutor(utterance);
			if (result.kind !== "message" || !result.text) return;
			this.sendWhenQuiet(utterance, result.text, this.deps.now());
			return;
		}
		const { toolCallId } = context;
		if (this.sent.has(toolCallId) || this.submitting.has(toolCallId)) return;
		if (this.awaiting && this.awaiting.toolCallId !== toolCallId) this.awaiting = null;
		if (context.question.options.length === 0) return this.hearWords(context, heard);
		return this.hearChoice(context, heard);
	}

	/** Whether the open question is still this one, and nothing has been sent for it. */
	private stillOpen(toolCallId: string): boolean {
		const now = this.deps.context();
		return now.kind === "question" && now.toolCallId === toolCallId && !this.sent.has(toolCallId) && !this.submitting.has(toolCallId);
	}

	/** A question with options: the fixed rules, else the words go into Your thinking and to the model. */
	private async hearChoice(context: Extract<EarContext, { kind: "question" }>, heard: Heard): Promise<void> {
		const { toolCallId, question } = context;
		const text = heard.text;
		// The fixed rules first: none of these goes into the box.
		if (this.wantsConfidence(toolCallId, question)) {
			const confidence = recogniseConfidence(text);
			if (confidence !== null) { this.supersede(heard, toolCallId, false); this.use(heard); return this.sendConfidence(toolCallId, confidence); }
		}
		const said = recogniseAnswer(text, question);
		if (said) {
			this.supersede(heard, toolCallId, false);
			this.use(heard);
			return this.choose(context, { options: said.options, dontKnow: said.dontKnow, confidence: said.confidence });
		}
		const command = findSubmitCommand(text);
		if (command) {
			this.supersede(heard, toolCallId, false);
			this.use(heard);
			if (command.rest) this.append(toolCallId, heard.id, command.rest);
			return this.submitMarked(context);
		}
		// Everything else is the learner's thinking, word for word, before any model call.
		this.append(toolCallId, heard.id, text);
		const utterance = this.supersede(heard, toolCallId, true);
		const confidenceMode = this.awaiting?.toolCallId === toolCallId;
		const result = await this.interpret(utterance, confidenceMode ? "confidence" : "answer", toolCallId, toolCallId);
		if (!result || !this.stillOpen(toolCallId)) return;
		const awaiting = this.awaiting?.toolCallId === toolCallId ? this.awaiting : null;
		switch (result.kind) {
			case "answer": {
				const chosen: Chosen = { options: result.options ?? [], dontKnow: result.dontKnow === true, confidence: result.confidence ?? null, ...(result.text ? { text: result.text } : {}) };
				const choice = (chosen.options?.length ?? 0) > 0 || chosen.dontKnow || !!chosen.text;
				if (!choice && chosen.confidence == null) {
					// An answer with nothing in it: the learner tried to answer, and it isn't clear.
					if (awaiting) return this.confidenceUnclear(awaiting);
					this.deps.say(ASK_BACK_NOTE);
					return;
				}
				// A bare answer or confidence in other words comes out of the box; one with a reason stays whole.
				if (!result.thinking) this.takeOut(utterance);
				this.use(utterance);
				if (!choice) {
					if (awaiting || this.deps.dock()?.hasAnswer()) return this.sendConfidence(toolCallId, chosen.confidence!);
					this.deps.say(ASK_BACK_NOTE);
					return;
				}
				return this.choose(context, chosen);
			}
			case "submit":
				this.takeOut(utterance);
				this.use(utterance);
				return this.submitMarked(context);
			case "question":
				this.takeOut(utterance);
				return this.forTutor(utterance);
			case "to-voice":
				this.takeOut(utterance);
				return;
			case "unclear": {
				if (result.failure || result.unread) {
					// The model couldn't read the words: the safety nets, which never guess.
					if (awaiting) {
						const confidence = looseConfidence(utterance.text);
						// The table takes only an utterance that is one of its phrases whole: a bare confidence, so it comes out of the box.
						if (confidence !== null) { this.takeOut(utterance); this.use(utterance); return this.sendConfidence(toolCallId, confidence); }
					}
					const loose = looseChoice(utterance.text, question);
					if (loose !== null) { this.use(utterance); return this.choose(context, { options: [loose], confidence: null }); }
					if (awaiting) return this.confidenceUnclear(awaiting);
					return; // the words stay in the box, in silence
				}
				if (awaiting) return this.confidenceUnclear(awaiting);
				this.deps.say(ASK_BACK_NOTE);
				return;
			}
			default:
				return; // thinking aloud (or anything else): the words stay in the box, in silence
		}
	}

	/** A question answered in words: every utterance goes into Your answer; only "submit" (or a tap) sends it. */
	private async hearWords(context: Extract<EarContext, { kind: "question" }>, heard: Heard): Promise<void> {
		const { toolCallId } = context;
		const command = findSubmitCommand(heard.text);
		if (command) {
			this.supersede(heard, toolCallId, false);
			this.use(heard);
			if (command.rest) this.append(toolCallId, heard.id, command.rest);
			return this.submitMarked(context);
		}
		this.append(toolCallId, heard.id, heard.text);
		const utterance = this.supersede(heard, toolCallId, true);
		const result = await this.interpret(utterance, "answer", toolCallId, toolCallId);
		if (!result || !this.stillOpen(toolCallId)) return;
		if (result.kind === "question") { this.takeOut(utterance); return this.forTutor(utterance); }
		if (result.kind === "to-voice") { this.takeOut(utterance); return; }
		if (result.kind === "submit") { this.takeOut(utterance); this.use(utterance); return this.submitMarked(context); }
		// Anything else, a failure included: the words stay in the box, in silence.
	}

	/** The learner's words appended to the open question's visible field. */
	private append(toolCallId: string, id: number, words: string): void {
		const mark = this.deps.dock()?.appendSpoken(words);
		if (mark) this.box.set(id, { toolCallId, mark });
	}

	/** The utterance's words taken out of the box again, if still there unchanged (newest first). */
	private takeOut(utterance: Heard): void {
		const context = this.deps.context();
		const dock = this.deps.dock();
		for (const id of [...utterance.ids].reverse()) {
			const entry = this.box.get(id);
			if (!entry) continue;
			this.box.delete(id);
			if (dock && context.kind === "question" && context.toolCallId === entry.toolCallId) dock.removeSpoken(entry.mark);
		}
	}

	/**
	 * A question for the tutor: the voice's own delegation may take the words
	 * (claimForDelegation) for DELEGATION_WAIT_MS; if none does, the page asks
	 * the Tutor itself. Used once either way.
	 */
	private forTutor(utterance: Heard): void {
		if (this.stop) this.stop.forDelegation = true; // the hold waits for the answer
		this.later(() => {
			if (this.isUsed(utterance)) return; // a delegation took it
			this.use(utterance);
			this.deps.askTutor?.(utterance.text);
		}, DELEGATION_WAIT_MS);
	}

	/** A message waits while the voice speaks or has pieces queued; held too long, it is dropped. */
	private sendWhenQuiet(utterance: Heard, text: string, since: number): void {
		if (this.disposed || this.isUsed(utterance)) return;
		if (this.deps.context().kind !== "idle") return;
		// A learner who stopped the voice ("hold on, …") is not made to wait for it.
		if (this.deps.voiceBusy() && !this.stop) {
			if (this.deps.now() - since >= VOICE_MESSAGE_HOLD_MAX_MS) return;
			this.later(() => this.sendWhenQuiet(utterance, text, since), QUIET_CHECK_MS);
			return;
		}
		this.use(utterance);
		this.deps.sendMessage(text);
		this.deps.expectTeacher();
	}

	/**
	 * Sent through the box's own submit. The box saying it sent is not
	 * enough: the question must leave (no longer the open one) within
	 * VOICE_SUBMIT_CONFIRM_MS, or it is sent again; refused, it is tried
	 * again every VOICE_SUBMIT_RETRY_EVERY_MS. After VOICE_SUBMIT_RETRY_MS
	 * the answer stays marked for a tap, or a later confidence or "submit",
	 * and the voice says so.
	 */
	private submit(toolCallId: string, draft: QuestionVoiceDraft): void {
		const dock = this.deps.dock();
		if (!dock || this.sent.has(toolCallId) || this.submitting.has(toolCallId)) return;
		this.submitting.add(toolCallId);
		const started = this.deps.now();
		const left = () => { const now = this.deps.context(); return now.kind !== "question" || now.toolCallId !== toolCallId; };
		const done = () => {
			this.submitting.delete(toolCallId);
			this.sent.add(toolCallId);
			if (this.awaiting?.toolCallId === toolCallId) this.awaiting = null;
			for (const [id, entry] of this.box) if (entry.toolCallId === toolCallId) this.box.delete(id);
			this.deps.expectTeacher();
		};
		const attempt = (d: QuestionVoiceDraft) => {
			const box = this.deps.dock();
			if (!box) { this.submitting.delete(toolCallId); return; }
			void box.apply(d, true).then(settled, () => settled(false));
		};
		const retry = () => {
			if (left()) { this.submitting.delete(toolCallId); return; } // answered by tap, or replaced
			if (this.deps.now() - started >= VOICE_SUBMIT_RETRY_MS) {
				this.submitting.delete(toolCallId);
				this.deps.say(CONFIDENCE_ON_SCREEN_NOTE); // left marked
				return;
			}
			attempt({});
		};
		const settled = (ok: boolean) => {
			if (this.disposed) { this.submitting.delete(toolCallId); return; }
			if (!ok) { this.later(retry, VOICE_SUBMIT_RETRY_EVERY_MS); return; }
			if (left()) { done(); return; }
			// The box said it sent: watch that the question really leaves.
			const sentAt = this.deps.now();
			const watch = () => {
				if (left()) { done(); return; }
				if (this.deps.now() - sentAt < VOICE_SUBMIT_CONFIRM_MS) { this.later(watch, VOICE_SUBMIT_RETRY_EVERY_MS); return; }
				retry();
			};
			this.later(watch, VOICE_SUBMIT_RETRY_EVERY_MS);
		};
		attempt(draft);
	}

	/** "Submit": the marked answer as it stands, the bar where it is; with nothing marked, the voice asks which option (a question answered in words: nothing). */
	private submitMarked(context: Extract<EarContext, { kind: "question" }>): void {
		const { toolCallId, question } = context;
		const dock = this.deps.dock();
		if (!dock || this.sent.has(toolCallId)) return;
		if (this.awaiting?.toolCallId === toolCallId || dock.hasAnswer()) return this.submit(toolCallId, {});
		if (question.options.length > 0) this.deps.say(ASK_BACK_NOTE);
	}

	/** A choice: marked, and sent when nothing more is needed. */
	private choose(context: Extract<EarContext, { kind: "question" }>, chosen: Chosen): void {
		const { toolCallId, question } = context;
		const dock = this.deps.dock();
		if (!dock || this.sent.has(toolCallId)) return;
		const options = chosen.options ?? [];
		if (chosen.dontKnow) return this.submit(toolCallId, { dontKnow: true });
		if (question.kind === "quiz" && options.length > 0) {
			if (chosen.confidence != null) return this.submit(toolCallId, { options, confidence: chosen.confidence });
			void dock.apply({ options }, false);
			// A new choice while a confidence is awaited changes the marked option; it is still awaited.
			if (this.awaiting?.toolCallId === toolCallId) return;
			// Decision 11b: marked, and the voice asks how sure before it is sent.
			this.awaiting = { toolCallId, tries: 0, bar: dock.confidence() };
			this.deps.say(ASK_CONFIDENCE_NOTE);
			return;
		}
		if (options.length > 0) return this.submit(toolCallId, { options });
		if (chosen.text) return this.submit(toolCallId, { other: chosen.text });
		this.deps.say(ASK_BACK_NOTE);
	}

	/** A confidence for the marked answer: moves the bar and sends it; a bar the learner moved by hand while it waited wins. */
	private sendConfidence(toolCallId: string, confidence: number): void {
		const dock = this.deps.dock();
		if (!dock) return;
		const awaiting = this.awaiting?.toolCallId === toolCallId ? this.awaiting : null;
		const tapped = awaiting !== null && dock.confidence() !== awaiting.bar;
		this.submit(toolCallId, tapped ? {} : { confidence });
	}

	/** A confidence not understood: asked once more, then told the screen, then silence; still listening. */
	private confidenceUnclear(awaiting: Awaiting): void {
		const tries = awaiting.tries++;
		if (tries === 0) this.deps.say(ASK_CONFIDENCE_AGAIN_NOTE);
		else if (tries === 1) this.deps.say(CONFIDENCE_ON_SCREEN_NOTE);
	}
}
