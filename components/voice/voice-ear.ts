/**
 * FORK (voice, Phase 2 of docs/fork/plans/voice-session-plan.md): the voice
 * view's ear. Framework-free; the clock, the timers, the interpreter route,
 * the question box and the voice are handed in, so tests script them.
 *
 * What the learner says (input transcript only: the voice's own words never
 * reach here) is collected into utterances (hear.ts). Each one is read for
 * what is open on the lesson:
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
 *       - "unclear": the voice asks back (decision 5); nothing sent.
 *   - no question, and the lesson waiting for the learner: what they said is
 *     their message to the teacher, sent as typing it would be.
 *   - anything else (the teacher writing, a plugin's question): nothing; the
 *     voice handles it.
 *
 * One answer per question: once the ear has sent one, it sends no other, and
 * the box's own submit refuses a second while one is being prepared, so a tap
 * and the voice can't both send. A newer utterance supersedes an older one
 * still being worked out. While an utterance is worked out, the lesson's
 * hand-overs are held, so nothing new talks over it.
 */

import {
	ASK_BACK_NOTE,
	ASK_CONFIDENCE_AGAIN_NOTE,
	ASK_CONFIDENCE_NOTE,
	CONFIDENCE_ON_SCREEN_NOTE,
	recogniseAnswer,
	recogniseConfidence,
	UNCLEAR,
	UtteranceCollector,
	VOICE_ANSWER_SETTLE_MS,
	VOICE_LONG_SETTLE_MS,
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

export interface VoiceEarDeps {
	now(): number;
	setTimeout(run: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
	/** What is open on the lesson now. */
	context(): EarContext;
	/** The interpreter route; a failure reads as unclear. */
	interpret(text: string, mode: InterpretMode): Promise<VoiceInterpretation>;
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
}

/** A delegation takes the learner's last utterance as its question when it ended this recently. */
export const DELEGATION_UTTERANCE_MS = 15_000;

interface Awaiting { toolCallId: string; asks: number; marked: number }

export class VoiceEar {
	private readonly deps: VoiceEarDeps;
	private readonly collector = new UtteranceCollector();
	private timer: unknown = null;
	private latest = 0;
	private awaiting: Awaiting | null = null;
	private readonly sent = new Set<string>();
	private readonly claimed = new Set<number>();
	private last: { utterance: Utterance; at: number } | null = null;
	private disposed = false;
	private inflight = 0;

	constructor(deps: VoiceEarDeps) {
		this.deps = deps;
	}

	/** One of the learner's transcript fragments. */
	hear(delta: string, now: number): void {
		if (this.disposed || !delta) return;
		this.collector.hear(delta, now);
		this.schedule();
	}

	/** How long an utterance must settle for what is open now. */
	private settleMs(): number {
		const context = this.deps.context();
		if (context.kind !== "question") return VOICE_LONG_SETTLE_MS;
		if (this.awaiting?.toolCallId === context.toolCallId) return VOICE_ANSWER_SETTLE_MS;
		const q = context.question;
		return q.options.length > 0 && !q.multi ? VOICE_ANSWER_SETTLE_MS : VOICE_LONG_SETTLE_MS;
	}

	private schedule(): void {
		if (this.timer !== null) this.deps.clearTimeout(this.timer);
		const due = this.collector.dueAt(this.settleMs());
		if (due === null) { this.timer = null; return; }
		this.timer = this.deps.setTimeout(() => {
			this.timer = null;
			const utterance = this.collector.take(this.deps.now(), this.settleMs());
			if (utterance) void this.read(utterance);
			else this.schedule();
		}, Math.max(0, due - this.deps.now()));
	}

	/**
	 * A delegation (the voice handed a question over): the learner's words it
	 * is about, now, and they are no longer read as an answer or a message.
	 */
	claimForDelegation(): string | null {
		const now = this.collector.takeNow();
		if (now) { this.claimed.add(now.id); this.last = { utterance: now, at: this.deps.now() }; return now.text; }
		if (this.last && this.deps.now() - this.last.at <= DELEGATION_UTTERANCE_MS && !this.claimed.has(this.last.utterance.id)) {
			this.claimed.add(this.last.utterance.id);
			return this.last.utterance.text;
		}
		return null;
	}

	/** Listening again after dispose (an effect that runs twice in development). */
	resume(): void {
		this.disposed = false;
	}

	dispose(): void {
		this.disposed = true;
		if (this.timer !== null) this.deps.clearTimeout(this.timer);
		this.timer = null;
	}

	private async interpret(utterance: Utterance, mode: InterpretMode): Promise<VoiceInterpretation | null> {
		const id = ++this.latest;
		this.inflight++;
		this.deps.setHeld(true);
		let result: VoiceInterpretation;
		try { result = await this.deps.interpret(utterance.text, mode); }
		catch { result = UNCLEAR; }
		finally {
			this.inflight--;
			if (this.inflight === 0 && !this.disposed) this.deps.setHeld(false);
		}
		if (id !== this.latest || this.disposed) return null; // superseded by a newer utterance
		if (this.claimed.has(utterance.id)) return null; // a delegation took these words
		return result;
	}

	private async read(utterance: Utterance): Promise<void> {
		if (this.disposed) return;
		this.last = { utterance, at: this.deps.now() };
		if (this.claimed.has(utterance.id)) return;
		const context = this.deps.context();
		if (context.kind === "none") return;
		if (context.kind === "idle") {
			this.latest++; // supersede an older reading
			const result = await this.interpret(utterance, "idle");
			if (!result || result.kind !== "message" || !result.text) return;
			if (this.deps.context().kind !== "idle") return;
			this.deps.sendMessage(result.text);
			this.deps.expectTeacher();
			return;
		}
		const { toolCallId, question } = context;
		if (this.sent.has(toolCallId)) return;
		if (this.awaiting && this.awaiting.toolCallId !== toolCallId) this.awaiting = null;
		const confidenceMode = this.awaiting !== null;
		this.latest++; // a newer utterance supersedes an older one still being worked out

		// The fixed rules first.
		const said = recogniseAnswer(utterance.text, question);
		if (confidenceMode) {
			const confidence = recogniseConfidence(utterance.text);
			if (confidence !== null) return this.confidence(toolCallId, confidence, null);
		}
		if (said) {
			return this.answer(context, { kind: "answer", options: said.options, dontKnow: said.dontKnow, confidence: said.confidence, thinking: null });
		}
		const result = await this.interpret(utterance, confidenceMode ? "confidence" : "answer");
		if (!result) return;
		const now = this.deps.context();
		if (now.kind !== "question" || now.toolCallId !== toolCallId || this.sent.has(toolCallId)) return;
		if (result.kind === "answer") {
			if (confidenceMode && (result.options?.length ?? 0) === 0 && result.confidence != null) return this.confidence(toolCallId, result.confidence, result.thinking ?? null);
			return this.answer(context, result);
		}
		if (result.kind !== "unclear") return; // a question for the tutor, or one for the voice: nothing is sent
		if (confidenceMode && this.awaiting) {
			if (this.awaiting.asks < 2) { this.awaiting.asks++; this.deps.say(ASK_CONFIDENCE_AGAIN_NOTE); }
			else { this.awaiting = null; this.deps.say(CONFIDENCE_ON_SCREEN_NOTE); }
			return;
		}
		this.deps.say(ASK_BACK_NOTE);
	}

	private submit(toolCallId: string, draft: QuestionVoiceDraft): void {
		const dock = this.deps.dock();
		if (!dock || this.sent.has(toolCallId)) return;
		this.sent.add(toolCallId);
		this.awaiting = null;
		dock.apply(draft, true);
		this.deps.expectTeacher();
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
			dock.apply({ options, ...thinking }, false);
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
