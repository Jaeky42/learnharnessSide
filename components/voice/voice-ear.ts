/**
 * FORK (voice, Phase 2 of docs/fork/plans/voice-session-plan.md): the voice
 * view's ear. Framework-free; the clock, the timers, the interpreter route,
 * the question box and the voice are handed in, so tests script them.
 *
 * What the learner says (input transcript only) is collected into utterances
 * (hear.ts). An utterance that is the voice's own words heard back through a
 * loudspeaker (isVoiceEcho) is dropped first, in every mode. Each other one is
 * read for what is open on the lesson:
 *
 *   - a question: the fixed rules first (a letter, an ordinal, an option's
 *     own words, "I don't know", a percentage), else the learner's own model
 *     (the interpreter route). An answer is marked in the real question box,
 *     where the learner sees it, and sent through the box's own submit (the
 *     builder and grading a tap uses):
 *       - with a confidence (or "I don't know", or a kind with no bar): sent;
 *       - a quiz answer with no confidence (decision 11b): marked, the voice
 *         asks how sure, the next utterance is read for it, then sent; still
 *         unclear, asked once more; unclear again, the voice says the bar can
 *         be set on screen and the answer stays marked for a tap on Submit;
 *       - a tap on the bar while it waits wins over a confidence said later;
 *       - "question" (asked the tutor something) and "to-voice": nothing sent;
 *       - "unclear": the voice asks back (decision 5); nothing sent;
 *       - the box can't send it now (compaction, a submission under way): it
 *         is tried again for a while, then left marked for a tap, and the
 *         voice says so.
 *   - no question, and the lesson waiting for the learner: what they said is
 *     their message to the teacher, sent as typing it would be, once the
 *     voice is quiet (so an echo of what it is saying isn't sent).
 *   - anything else (the teacher writing, a plugin's question, the call not
 *     live): nothing; the voice handles it.
 *
 * One use per utterance: an utterance sent as an answer or a message can't
 * also become a delegation's question, and one a delegation took is not
 * sent. One answer per question. A newer utterance supersedes an older one
 * still being worked out (its request is aborted); for a message or an
 * answer in words, the older words are joined onto the newer ones. While an
 * utterance is worked out the lesson's hand-overs are held.
 */

import {
	ASK_BACK_NOTE,
	ASK_CONFIDENCE_AGAIN_NOTE,
	ASK_CONFIDENCE_NOTE,
	CONFIDENCE_ON_SCREEN_NOTE,
	isLetterWithOptionWords,
	isOptionWords,
	isVoiceEcho,
	looseChoice,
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
 * The voice asks back each time (the owner's decision 17: keep asking).
 */
export type ReadingFailure = "model_failed" | "timeout" | "no_model" | "no_key" | "empty_reply" | "no_call";
export const READING_FAILURES: readonly ReadingFailure[] = ["model_failed", "timeout", "no_model", "no_key", "empty_reply", "no_call"];
/**
 * A reading, and when it is "unclear" because the service failed, why;
 * `unread` when the model replied but its reply didn't fit. Either way the
 * model couldn't read the words, and the trial's reading (looseChoice) may.
 */
export type EarReading = VoiceInterpretation & { failure?: ReadingFailure; unread?: boolean };

export interface InterpretRequest {
	signal: AbortSignal;
	/** The open question the words are read for (the server checks it is still the one open). */
	toolCallId?: string;
}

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
	/** Phase 3: whether the "Don't interrupt" mode is on (absent: off). */
	noInterrupt?(): boolean;
	/** Phase 3: hold (or release) the lesson's hand-overs for a learner who said a stop phrase. */
	holdForStop?(held: boolean): void;
}

/** A delegation takes the learner's last utterance as its question when it ended this recently. */
export const DELEGATION_UTTERANCE_MS = 15_000;
/** A delegation that came before its words waits this long for them to start. */
export const DELEGATION_WAIT_MS = 4000;
/** An answer the box couldn't send is tried again for this long, every VOICE_SUBMIT_RETRY_EVERY_MS. */
export const VOICE_SUBMIT_RETRY_MS = 10_000;
export const VOICE_SUBMIT_RETRY_EVERY_MS = 500;
/** How often a held message looks whether the voice has gone quiet. */
const QUIET_CHECK_MS = 250;

interface Awaiting { toolCallId: string; asks: number; marked: number }
interface Reading { utterance: Utterance; controller: AbortController; joinable: boolean; scope: string }
interface Waiter { resolve: (text: string | null) => void; timer: unknown }

export class VoiceEar {
	private readonly deps: VoiceEarDeps;
	private readonly collector = new UtteranceCollector();
	private timer: unknown = null;
	private latest = 0;
	private awaiting: Awaiting | null = null;
	private readonly sent = new Set<string>();
	private readonly submitting = new Set<string>();
	/** Utterances a delegation took, or that were sent as an answer or a message. */
	private readonly used = new Set<number>();
	private last: { utterance: Utterance; at: number } | null = null;
	private reading: Reading | null = null;
	private waiter: Waiter | null = null;
	private readonly timers = new Set<unknown>();
	private disposed = false;
	private inflight = 0;
	/** Phase 3: the utterance under way began while the voice had more to say (the mode on). */
	private startedBusy = false;
	/** Phase 3: a stop phrase holds the hand-overs; until the follow-up is dealt with, or a delegation is answered. */
	private stop: { timer: unknown; forDelegation: boolean } | null = null;

	constructor(deps: VoiceEarDeps) {
		this.deps = deps;
	}

	/** One of the learner's transcript fragments. */
	hear(delta: string, now: number): void {
		if (this.disposed || !delta) return;
		// Phase 3: whether this utterance began while the voice had more to say.
		if (!this.collector.pending && delta.trim()) this.startedBusy = this.deps.noInterrupt?.() === true && this.deps.voiceBusy();
		this.collector.hear(delta, now);
		// After a stop phrase, the hold lasts while the learner keeps talking.
		if (this.stop) this.armStopTimer();
		this.schedule();
	}

	/** Takes the "began while the voice was busy" mark of the utterance just taken. */
	private takeStartedBusy(): boolean {
		const busy = this.startedBusy;
		this.startedBusy = false;
		return busy;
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

	/** A delegation's answer went to the voice: a stop that waited for it ends. */
	noteDelegationAnswered(): void {
		if (this.stop?.forDelegation) this.endStop();
	}

	/** How long an utterance must settle for what is open now. */
	private settleMs(): number {
		const context = this.deps.context();
		if (context.kind !== "question") return VOICE_LONG_SETTLE_MS;
		if (this.awaiting?.toolCallId === context.toolCallId) return VOICE_ANSWER_SETTLE_MS;
		const q = context.question;
		return q.options.length > 0 && !q.multi ? VOICE_ANSWER_SETTLE_MS : VOICE_LONG_SETTLE_MS;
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
		const due = this.collector.dueAt(this.settleMs());
		if (due === null) { this.timer = null; return; }
		this.timer = this.later(() => {
			this.timer = null;
			const utterance = this.collector.take(this.deps.now(), this.settleMs());
			if (!utterance) { this.schedule(); return; }
			const startedBusy = this.takeStartedBusy();
			if (this.waiter) { this.giveToWaiter(utterance); return; }
			void this.read(utterance, startedBusy);
		}, Math.max(0, due - this.deps.now()));
	}

	private giveToWaiter(utterance: Utterance): void {
		const waiter = this.waiter;
		if (!waiter) return;
		this.waiter = null;
		this.cancel(waiter.timer);
		this.used.add(utterance.id);
		this.last = { utterance, at: this.deps.now() };
		waiter.resolve(utterance.text);
	}

	/**
	 * A delegation (the voice handed a question over): the learner's words it
	 * is about. The words under way, or the last utterance if it ended in the
	 * last DELEGATION_UTTERANCE_MS and wasn't used; otherwise (the delegation
	 * came before its words) the next utterance, waited for DELEGATION_WAIT_MS.
	 * The words taken are no longer read as an answer or a message. Null:
	 * nothing to ask.
	 */
	claimForDelegation(): Promise<string | null> {
		if (this.disposed) return Promise.resolve(null);
		const now = this.collector.takeNow();
		this.takeStartedBusy();
		if (now) {
			if (this.stop) this.stop.forDelegation = true;
			this.cancel(this.timer);
			this.timer = null;
			this.used.add(now.id);
			this.last = { utterance: now, at: this.deps.now() };
			return Promise.resolve(now.text);
		}
		const last = this.last;
		if (last && this.deps.now() - last.at <= DELEGATION_UTTERANCE_MS && !this.used.has(last.utterance.id)) {
			if (this.stop) this.stop.forDelegation = true;
			this.used.add(last.utterance.id);
			return Promise.resolve(last.utterance.text);
		}
		if (this.waiter) { const earlier = this.waiter; this.waiter = null; this.cancel(earlier.timer); earlier.resolve(null); }
		return new Promise((resolve) => {
			const timer = this.later(() => {
				if (this.waiter?.timer !== timer) return;
				const words = this.collector.takeNow();
				this.takeStartedBusy();
				if (words) { this.cancel(this.timer); this.timer = null; this.giveToWaiter(words); return; }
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
		if (this.waiter) { const waiter = this.waiter; this.waiter = null; waiter.resolve(null); }
		if (this.stop) { this.stop = null; this.deps.holdForStop?.(false); }
	}

	/** One reading at a time: a newer one aborts the older (whose words it may take over). */
	private async interpret(utterance: Utterance, mode: InterpretMode, scope: string, joinable: boolean, toolCallId?: string): Promise<EarReading | null> {
		const id = ++this.latest;
		const controller = new AbortController();
		this.reading = { utterance, controller, joinable, scope };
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
		if (this.used.has(utterance.id)) return null; // a delegation took these words
		return result;
	}

	/** A reading still in flight for the same scope is aborted; its words are joined onto these when both are words, not a choice. */
	private supersede(utterance: Utterance, scope: string, joinable: boolean): Utterance {
		const older = this.reading;
		if (!older) return utterance;
		older.controller.abort();
		this.reading = null;
		if (!joinable || !older.joinable || older.scope !== scope || this.used.has(older.utterance.id)) return utterance;
		return { id: utterance.id, text: `${older.utterance.text} ${utterance.text}` };
	}

	/**
	 * Phase 3: with the "Don't interrupt" mode on, an utterance that began
	 * while the voice had more to say is let go, unless it holds a stop phrase;
	 * a stop phrase then holds the hand-overs, and the words that came with it
	 * (or the learner's next utterance) are read as if the voice were quiet;
	 * once they are dealt with, or after VOICE_STOP_HOLD_MS with nothing more,
	 * the hand-overs resume. A stop phrase said to a quiet voice is just taken
	 * out of the words ("wait" alone is nothing). With the mode off: as before.
	 */
	private async read(heard: Utterance, startedBusy = false): Promise<void> {
		if (this.disposed || this.deps.noInterrupt?.() !== true) return this.readNow(heard);
		const following = this.stop !== null;
		const said = findStopPhrase(heard.text);
		if (startedBusy && !following && !said.found) return; // talked over the voice: let go
		if (said.found && startedBusy && !following) this.startStop();
		if (said.found && !said.rest) return; // the phrase alone: the next utterance is the learner's
		const words = said.found ? { id: heard.id, text: said.rest } : heard;
		const stopping = this.stop !== null;
		await this.readNow(words);
		// Dealt with (an answer, a message, an ask-back, nothing to take): the lesson goes on.
		// A question the voice handed over waits for its answer (noteDelegationAnswered).
		if (stopping && this.stop && !this.stop.forDelegation) this.endStop();
	}

	private async readNow(heard: Utterance): Promise<void> {
		if (this.disposed) return;
		this.last = { utterance: heard, at: this.deps.now() };
		if (this.used.has(heard.id)) return;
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
			const result = await this.interpret(utterance, "idle", "idle", true);
			if (!result || result.kind !== "message" || !result.text) return;
			this.sendWhenQuiet(utterance, result.text, this.deps.now());
			return;
		}
		const { toolCallId, question } = context;
		if (this.sent.has(toolCallId) || this.submitting.has(toolCallId)) return;
		if (this.awaiting && this.awaiting.toolCallId !== toolCallId) this.awaiting = null;
		const confidenceMode = this.awaiting !== null;
		const inWords = question.options.length === 0 && !confidenceMode;
		const utterance = this.supersede(heard, toolCallId, inWords);
		this.latest++; // anything older still being worked out no longer counts

		// The fixed rules first.
		if (confidenceMode) {
			const confidence = recogniseConfidence(utterance.text);
			if (confidence !== null) { this.used.add(utterance.id); return this.confidence(toolCallId, confidence, null); }
		}
		const said = recogniseAnswer(utterance.text, question);
		if (said) {
			this.used.add(utterance.id);
			return this.answer(context, { kind: "answer", options: said.options, dontKnow: said.dontKnow, confidence: said.confidence, thinking: null });
		}
		const result = await this.interpret(utterance, confidenceMode ? "confidence" : "answer", toolCallId, inWords, toolCallId);
		if (!result) return;
		const now = this.deps.context();
		if (now.kind !== "question" || now.toolCallId !== toolCallId || this.sent.has(toolCallId) || this.submitting.has(toolCallId)) return;
		if (result.kind === "answer") {
			this.used.add(utterance.id);
			if (confidenceMode && (result.options?.length ?? 0) === 0 && result.confidence != null) return this.confidence(toolCallId, result.confidence, result.thinking ?? null);
			return this.answer(context, result);
		}
		if (result.kind === "question" && this.stop) this.stop.forDelegation = true; // the voice hands it over: wait for the answer
		if (result.kind !== "unclear") return; // a question for the tutor, or one for the voice: nothing is sent
		// The model couldn't read the words: the trial's reading of a letter or an option's words, if it finds one.
		if ((result.failure || result.unread) && !confidenceMode) {
			const loose = looseChoice(utterance.text, question);
			if (loose !== null) {
				this.used.add(utterance.id);
				return this.answer(context, { kind: "answer", options: [loose], confidence: null, thinking: null });
			}
		}
		if (confidenceMode && this.awaiting) {
			if (this.awaiting.asks < 2) { this.awaiting.asks++; this.deps.say(ASK_CONFIDENCE_AGAIN_NOTE); }
			else { this.awaiting = null; this.deps.say(CONFIDENCE_ON_SCREEN_NOTE); }
			return;
		}
		this.deps.say(ASK_BACK_NOTE);
	}

	/** A message waits while the voice speaks or has pieces queued; held too long, it is dropped. */
	private sendWhenQuiet(utterance: Utterance, text: string, since: number): void {
		if (this.disposed || this.used.has(utterance.id)) return;
		if (this.deps.context().kind !== "idle") return;
		// A learner who stopped the voice ("hold on, …") is not made to wait for it.
		if (this.deps.voiceBusy() && !this.stop) {
			if (this.deps.now() - since >= VOICE_MESSAGE_HOLD_MAX_MS) return;
			this.later(() => this.sendWhenQuiet(utterance, text, since), QUIET_CHECK_MS);
			return;
		}
		this.used.add(utterance.id);
		this.deps.sendMessage(text);
		this.deps.expectTeacher();
	}

	private submit(toolCallId: string, draft: QuestionVoiceDraft): void {
		const dock = this.deps.dock();
		if (!dock || this.sent.has(toolCallId) || this.submitting.has(toolCallId)) return;
		this.submitting.add(toolCallId);
		this.awaiting = null;
		const started = this.deps.now();
		const settled = (ok: boolean) => {
			if (this.disposed) { this.submitting.delete(toolCallId); return; }
			if (ok) { this.submitting.delete(toolCallId); this.sent.add(toolCallId); this.deps.expectTeacher(); return; }
			// The box couldn't send it now: try again while the same question is open.
			const retry = () => {
				const context = this.deps.context();
				const box = this.deps.dock();
				if (context.kind !== "question" || context.toolCallId !== toolCallId || !box) { this.submitting.delete(toolCallId); return; }
				if (this.deps.now() - started >= VOICE_SUBMIT_RETRY_MS) {
					this.submitting.delete(toolCallId);
					this.deps.say(CONFIDENCE_ON_SCREEN_NOTE); // left marked for a tap on Submit answer
					return;
				}
				void box.apply({}, true).then(settled, () => settled(false));
			};
			this.later(retry, VOICE_SUBMIT_RETRY_EVERY_MS);
		};
		void dock.apply(draft, true).then(settled, () => settled(false));
	}

	private answer(context: Extract<EarContext, { kind: "question" }>, result: VoiceInterpretation): void {
		const { toolCallId, question } = context;
		const dock = this.deps.dock();
		if (!dock || this.sent.has(toolCallId)) return;
		const thinking = result.thinking ? { thinking: result.thinking } : {};
		const options = result.options ?? [];
		if (result.dontKnow) return this.submit(toolCallId, { dontKnow: true, ...thinking });
		if (question.kind === "quiz" && options.length > 0) {
			if (result.confidence != null) return this.submit(toolCallId, { options, confidence: result.confidence, ...thinking });
			// Decision 11b: marked, and the voice asks how sure before it is sent.
			void dock.apply({ options, ...thinking }, false);
			this.awaiting = { toolCallId, asks: 1, marked: dock.confidence() };
			this.deps.say(ASK_CONFIDENCE_NOTE);
			return;
		}
		if (options.length > 0) return this.submit(toolCallId, { options, ...thinking });
		if (result.text) {
			return this.submit(toolCallId, question.options.length > 0 ? { other: result.text, ...thinking } : { text: result.text });
		}
		this.deps.say(ASK_BACK_NOTE);
	}

	private confidence(toolCallId: string, confidence: number, thinking: string | null): void {
		const dock = this.deps.dock();
		const awaiting = this.awaiting;
		if (!dock || !awaiting || awaiting.toolCallId !== toolCallId) return;
		// A tap on the bar while the voice asked wins over what is said after it.
		const tapped = dock.confidence() !== awaiting.marked;
		this.submit(toolCallId, { ...(tapped ? {} : { confidence }), ...(thinking ? { thinking } : {}) });
	}
}
