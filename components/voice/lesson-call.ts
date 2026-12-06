/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): the call
 * engine of the voice view. Framework-free; every browser object it touches
 * (the peer connection, the microphone, fetch, timers, the clock, the voice's
 * audio output) is handed in, so tests and browser runs script it. The
 * browser parts are the trial's (components/voice/live-call.ts, whose types
 * this reuses): the microphone track and a data channel named "oai-events"
 * on a peer connection, the offer posted to this server, which posts it to
 * OpenAI and hands back the answer.
 *
 * What the engine adds for a lesson:
 *   - the route is the lesson's (`/api/chats/<id>/voice/session`), and the
 *     page's fetch moves the session here first (session-move.ts);
 *   - what the voice is handed comes from the speak driver
 *     (src/core/voice/speak.ts) through `handOver`, and goes out one
 *     commentary at a time through the pacer;
 *   - a delegation is answered at once, bound to its id, with Phase 1's
 *     sentence, unless the page takes it (onDelegation): then it is answered
 *     (answerDelegation) or closed silently (closeDelegation), bound to its id;
 *   - the silence rule: a call that has stayed paused VOICE_PAUSED_END_MS
 *     is ended; "Carry on" wakes a paused one;
 *   - leaving the page silences the voice's output and holds everything
 *     but silent context; coming back restores it;
 *   - a keep-alive to the server every VOICE_ALIVE_EVERY_MS (the server ends
 *     a call whose page has gone quiet), and the page's own 2-hour limit.
 * Nothing is saved: the captions live in memory only.
 */

import {
	addCaption,
	type CaptionLine,
	DELEGATION_NOT_A_QUESTION_NOTE,
	DELEGATION_NOT_YET,
	EMPTY_CALL_METER,
	HandoverPacer,
	NO_INTERRUPT_OFF_NOTE,
	NO_INTERRUPT_ON_NOTE,
	readLiveUsage,
	type CallMeter,
	VOICE_ALIVE_EVERY_MS,
	VOICE_ECHO_WINDOW_MS,
	VOICE_FAILURE,
	VOICE_PAUSED_END_MS,
	VOICE_QUIET_MS,
	VOICE_SERVER_MAX_MS,
	WAKE_NOTE,
	type VoiceOutgoing,
} from "@/src/core";
import type { DataChannelLike, FetchReply, PeerConnectionLike, StreamLike, TrackLike } from "./live-call";

type Listener = (event: unknown) => void;

export interface LessonCallDeps {
	createPeerConnection(): PeerConnectionLike;
	getUserMedia(constraints: { audio: { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean } }): Promise<StreamLike>;
	fetch(url: string, init: { method: string; headers: Record<string, string>; body?: string; keepalive?: boolean }): Promise<FetchReply>;
	setTimeout(run: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
	now(): number;
	/** The remote audio, for the page's <audio> element. */
	onRemoteStream?(stream: unknown): void;
	streamFromTrack?(track: unknown): unknown;
	/** Silence or restore the voice's audio output (the page's <audio> element). */
	setOutputMuted?(muted: boolean): void;
}

/** The learner's choices for one call (Phase 3): sent with the offer; the server checks both against its lists. */
export interface LessonCallChoice {
	voice: string;
	model: string;
}

export interface LessonCallStart {
	choice?: LessonCallChoice;
	/** A call started again after a change of voice or model keeps the microphone off if it was. */
	muted?: boolean;
}

export type LessonCallPhase = "idle" | "starting" | "connecting" | "live" | "ending" | "ended" | "failed";

export interface LessonCallState {
	phase: LessonCallPhase;
	sessionId: string | null;
	/** Why a call failed or ended, in plain words; null while it runs. */
	endedText: string | null;
	/** OpenAI's or the browser's own reason, when there is one. */
	detail: string | null;
	muted: boolean;
	paused: boolean;
	/** The page is hidden: the voice is silenced and nothing but silent context goes. */
	away: boolean;
	captions: CaptionLine[];
	/** The step the board shows: the step of the last thing handed over. */
	boardStep: number;
	/** Phase 3: this call's time and cost (callFigure); reset when a call starts. */
	meter: CallMeter;
}

/** How often the pacer is looked at while a call runs. */
export const LESSON_PUMP_MS = 250;
/**
 * The voice's tail: no word of its transcript for this long, nothing queued,
 * though it spoke within VOICE_QUIET_MS. With "Don't interrupt" on, a
 * confidence or "submit" begun then is not discarded (the voice has stopped
 * producing words). A ruling, for the owner to review.
 */
export const VOICE_TAIL_GAP_MS = 400;

function errorName(error: unknown): string {
	if (error && typeof error === "object") {
		const { name, message } = error as { name?: unknown; message?: unknown };
		if (typeof name === "string" && typeof message === "string" && message) return `${name}: ${message}`;
		if (typeof name === "string") return name;
		if (typeof message === "string") return message;
	}
	return String(error);
}

export class LessonCall {
	private readonly deps: LessonCallDeps;
	private readonly chatId: string;
	private state: LessonCallState;
	private readonly listeners = new Set<() => void>();
	private generation = 0;
	private stream: StreamLike | null = null;
	private track: TrackLike | null = null;
	private pc: PeerConnectionLike | null = null;
	private channels: DataChannelLike[] = [];
	private eventChannel: DataChannelLike | null = null;
	private readonly timers = new Set<unknown>();
	private pumpTimer: unknown = null;
	private pausedTimer: unknown = null;
	private aliveTimer: unknown = null;
	private limitTimer: unknown = null;
	private startedWall: number | null = null;
	private readonly pacer = new HandoverPacer();
	private busy = false;
	/** Phase 2: while the learner's words are being worked out, nothing new is handed over. */
	private held = false;
	/** Phase 3: a stop phrase was heard while the voice had more to say; hand-overs wait for the learner. */
	private stopHeld = false;
	/** Phase 3: the "Don't interrupt" mode, and whether the voice was told of it in this call. */
	private noInterrupt = false;
	private noInterruptTold = false;
	/** Phase 2: each of the learner's transcript fragments (the voice view's ear). */
	onLearnerDelta: ((delta: string, now: number) => void) | null = null;
	/** Phase 2: a delegation is answered by the page (a side question); without it, Phase 1's sentence. */
	onDelegation: ((id: string) => void) | null = null;
	/** Phase 2: the voice's own words of the last VOICE_ECHO_WINDOW_MS, to tell its echo from the learner. */
	private voiceWords: Array<{ text: string; at: number }> = [];
	private voiceSpokeAt: number | null = null;
	/** Something was handed over (or the learner spoke) since the voice's last words: its next words start a new caption line. */
	private tutorTurnEnded = true;
	/** Sent on the data channel, in order (tests and the browser run read it). */
	readonly sent: Array<{ type: string; content?: string; delegation_id?: string | null }> = [];

	constructor(chatId: string, deps: LessonCallDeps) {
		this.chatId = chatId;
		this.deps = deps;
		this.state = { phase: "idle", sessionId: null, endedText: null, detail: null, muted: false, paused: false, away: false, captions: [], boardStep: 0, meter: EMPTY_CALL_METER };
	}

	getState = (): LessonCallState => this.state;

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	private set(patch: Partial<LessonCallState>): void {
		this.state = { ...this.state, ...patch };
		for (const listener of this.listeners) listener();
	}

	private later(run: () => void, ms: number): unknown {
		const handle = this.deps.setTimeout(() => {
			this.timers.delete(handle);
			run();
		}, ms);
		this.timers.add(handle);
		return handle;
	}

	private cancel(handle: unknown): void {
		if (handle === null || handle === undefined) return;
		this.timers.delete(handle);
		this.deps.clearTimeout(handle);
	}

	get active(): boolean {
		return this.state.phase === "starting" || this.state.phase === "connecting" || this.state.phase === "live";
	}

	private url(what: "session" | "alive" | "hangup"): string {
		return `/api/chats/${encodeURIComponent(this.chatId)}/voice/${what}`;
	}

	// ─── What the voice is handed ────────────────────────────────────────────

	/** Queue hand-overs (they go once the call is live and the voice is free). */
	handOver(items: readonly VoiceOutgoing[], boardStep?: number): void {
		if (boardStep !== undefined && this.state.boardStep !== boardStep) this.set({ boardStep });
		if (items.length === 0) return;
		this.pacer.push(items);
		this.pump();
	}

	/** Whether the teacher is writing (the pacer's "being prepared" note waits for this). */
	setBusy(busy: boolean): void {
		this.busy = busy;
	}

	/** Phase 2: hold the lesson's hand-overs while the learner's words are worked out (silent context still goes). */
	setHeld(held: boolean): void {
		this.held = held;
		if (!held) this.pump();
	}

	/** Phase 3: hold (or release) the hand-overs for a learner who said a stop phrase. */
	setStopHeld(held: boolean): void {
		this.stopHeld = held;
		if (!held) this.pump();
	}

	/**
	 * Phase 3: the "Don't interrupt" mode. Set before a call starts, the voice
	 * is told when the session starts; switched during a call, it is told at
	 * once (session.instructions.append); never restarts the call. A mode that
	 * was never on tells the voice nothing.
	 */
	setNoInterrupt(on: boolean): void {
		if (this.noInterrupt === on) return;
		this.noInterrupt = on;
		if (this.state.phase !== "live") return;
		if (on) this.tellNoInterrupt();
		else if (this.noInterruptTold) { this.instruct(NO_INTERRUPT_OFF_NOTE); this.noInterruptTold = false; }
	}

	private tellNoInterrupt(): void {
		if (this.instruct(NO_INTERRUPT_ON_NOTE)) this.noInterruptTold = true;
	}

	/** Developer instructions appended to the live conversation (session.instructions.append). */
	private instruct(content: string): boolean {
		return this.send({ type: "session.instructions.append", content, delegation_id: null });
	}

	/** Phase 2: what the voice said in the last VOICE_ECHO_WINDOW_MS (its output transcript). */
	recentVoice(): string {
		const now = this.deps.now();
		this.voiceWords = this.voiceWords.filter((w) => now - w.at <= VOICE_ECHO_WINDOW_MS);
		return this.voiceWords.map((w) => w.text).join("");
	}

	/** Phase 2: the voice is speaking, spoke within VOICE_QUIET_MS, or has lesson pieces still to say. */
	voiceBusy(): boolean {
		const now = this.deps.now();
		return (this.voiceSpokeAt !== null && now - this.voiceSpokeAt < VOICE_QUIET_MS) || this.pacer.length > 0;
	}

	/** The voice has stopped producing words and has nothing queued, but spoke within VOICE_QUIET_MS (VOICE_TAIL_GAP_MS). */
	voiceTail(): boolean {
		if (this.voiceSpokeAt === null || this.pacer.length > 0) return false;
		const since = this.deps.now() - this.voiceSpokeAt;
		return since >= VOICE_TAIL_GAP_MS && since < VOICE_QUIET_MS;
	}

	/** Phase 2: the learner's answer or message went to the teacher (the "being prepared" note may cover the wait). */
	expectTeacher(): void {
		this.pacer.expectTeacher();
	}

	/** Phase 2: a note for the voice, out of the lesson's order (asking back, asking how sure); it goes ahead of held pieces once the voice is free. */
	say(content: string): void {
		const item: VoiceOutgoing = { event: "commentary", content, what: "ear" };
		if (this.state.phase !== "live") return;
		if (this.send({ type: "session.commentary.append", content, delegation_id: null })) {
			this.pacer.sentOutside(item, this.deps.now());
			this.tutorTurnEnded = true;
		}
	}

	/** Phase 2: the answer to a delegation, bound to its id, in order (each part within the commentary limit). */
	answerDelegation(id: string, parts: readonly string[]): void {
		if (this.state.phase !== "live") return;
		for (const content of parts) {
			if (this.send({ type: "session.commentary.append", content, delegation_id: id })) this.tutorTurnEnded = true;
		}
		this.pacer.sentOutside({ event: "commentary", content: parts.join(" "), what: "delegation" }, this.deps.now());
	}

	/**
	 * A delegation the voice made with a question open whose words were the
	 * learner's answer or thinking: closed, bound to its id, with silent
	 * context (session.thinking.append), so the voice says nothing of it. It
	 * goes at once and doesn't count as a commentary for the pacer.
	 */
	closeDelegation(id: string): void {
		if (this.state.phase !== "live") return;
		this.send({ type: "session.thinking.append", content: DELEGATION_NOT_A_QUESTION_NOTE, delegation_id: id });
	}

	private pump(): void {
		if (this.state.phase !== "live") return;
		for (;;) {
			const item = this.pacer.next(this.deps.now(), { busy: this.busy, hold: this.state.away || this.held || this.stopHeld });
			if (!item) break;
			this.deliver(item);
		}
	}

	private deliver(item: VoiceOutgoing): void {
		const type = item.event === "thinking" ? "session.thinking.append" : "session.commentary.append";
		this.send({ type, content: item.content, delegation_id: item.delegationId ?? null });
		if (item.event === "commentary") this.tutorTurnEnded = true;
		if (item.step !== undefined && item.step !== this.state.boardStep) this.set({ boardStep: item.step });
	}

	// ─── Start ───────────────────────────────────────────────────────────────

	async start(options: LessonCallStart = {}): Promise<void> {
		if (this.active || this.state.phase === "ending") return;
		const generation = ++this.generation;
		const muted = options.muted === true;
		// A call started again begins with nothing of the last one's voice in it.
		this.held = false;
		this.stopHeld = false;
		this.voiceWords = [];
		this.voiceSpokeAt = null;
		this.tutorTurnEnded = true;
		this.set({ phase: "starting", sessionId: null, endedText: null, detail: null, muted, paused: false, captions: [], meter: EMPTY_CALL_METER });
		this.startedWall = this.deps.now();
		this.limitTimer = this.later(() => { void this.end("limit"); }, VOICE_SERVER_MAX_MS);

		let stream: StreamLike;
		try {
			stream = await this.deps.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
		} catch (error) {
			if (generation === this.generation) this.fail(VOICE_FAILURE.microphone, errorName(error));
			return;
		}
		if (generation !== this.generation) {
			for (const track of stream.getTracks()) track.stop();
			return;
		}
		this.stream = stream;
		this.track = stream.getAudioTracks()[0] ?? null;
		if (muted && this.track) this.track.enabled = false;

		let pc: PeerConnectionLike;
		let sdp: string;
		try {
			pc = this.deps.createPeerConnection();
			this.pc = pc;
			this.watchPeer(pc);
			if (this.track) pc.addTrack(this.track, stream);
			this.attachChannel(pc.createDataChannel("oai-events"));
			this.set({ phase: "connecting" });
			const offer = await pc.createOffer();
			if (generation !== this.generation) return;
			await pc.setLocalDescription(offer);
			if (generation !== this.generation) return;
			sdp = pc.localDescription?.sdp || offer.sdp || "";
			if (!sdp) throw new Error("The offer has no SDP.");
		} catch (error) {
			if (generation === this.generation) this.fail(VOICE_FAILURE.callFailed, errorName(error));
			return;
		}

		let reply: FetchReply;
		try {
			reply = await this.deps.fetch(this.url("session"), {
				method: "POST",
				headers: { "content-type": "application/json", "x-learnharness-voice": "1" },
				body: JSON.stringify(options.choice ? { sdp, voice: options.choice.voice, model: options.choice.model } : { sdp }),
			});
		} catch {
			if (generation === this.generation) this.fail(VOICE_FAILURE.callFailed, "This server couldn't be reached.");
			return;
		}
		const body = (await reply.json().catch(() => ({}))) as { code?: unknown; message?: unknown; error?: unknown; sessionId?: unknown; sdp?: unknown };
		if (generation !== this.generation) {
			// Ended or left while OpenAI was opening the session: never leave it open there.
			if (reply.ok && typeof body.sessionId === "string") await this.hangup(body.sessionId);
			return;
		}
		if (!reply.ok) {
			const said = typeof body.message === "string" ? body.message : typeof body.error === "string" ? body.error : `The server answered ${reply.status}.`;
			if (reply.status === 503 && body.code === "no_key") this.fail(VOICE_FAILURE.noKey, null);
			else if (body.code === "too_many") this.fail(VOICE_FAILURE.tooMany, null);
			// The session couldn't be moved here (session-move.ts gives the approved sentence).
			else if (reply.status === 409 && body.code === "session_held_elsewhere") this.fail(said, null);
			else this.fail(VOICE_FAILURE.callFailed, said);
			return;
		}
		if (typeof body.sdp !== "string" || !body.sdp || typeof body.sessionId !== "string") {
			this.fail(VOICE_FAILURE.callFailed, "The server's answer had no SDP.");
			return;
		}
		this.set({ sessionId: body.sessionId });
		try {
			await pc.setRemoteDescription({ type: "answer", sdp: body.sdp });
		} catch (error) {
			if (generation === this.generation) this.fail(VOICE_FAILURE.callFailed, errorName(error));
			return;
		}
		if (generation !== this.generation) return;
		this.aliveTimer = this.later(() => this.keepAlive(generation), VOICE_ALIVE_EVERY_MS);
	}

	private async keepAlive(generation: number): Promise<void> {
		if (generation !== this.generation || !this.active) return;
		const sessionId = this.state.sessionId;
		try {
			const reply = await this.deps.fetch(this.url("alive"), {
				method: "POST",
				headers: { "content-type": "application/json", "x-learnharness-voice": "1" },
				body: JSON.stringify({ sessionId }),
			});
			if (generation !== this.generation) return;
			// The server no longer knows the call (a restart), or the session went to another device.
			if (reply.status === 404 || reply.status === 409) { void this.end("dropped"); return; }
		} catch { /* a blip: try again at the next beat */ }
		if (generation === this.generation && this.active) this.aliveTimer = this.later(() => this.keepAlive(generation), VOICE_ALIVE_EVERY_MS);
	}

	// ─── Watching the browser's objects ──────────────────────────────────────

	private watchPeer(pc: PeerConnectionLike): void {
		const generation = this.generation;
		const changed = () => {
			if (generation !== this.generation) return;
			if (pc.connectionState === "failed" && (this.state.phase === "connecting" || this.state.phase === "live")) this.fail(VOICE_FAILURE.callDropped, "The connection failed.");
		};
		pc.addEventListener("connectionstatechange", changed);
		pc.addEventListener("track", (event) => {
			if (generation !== this.generation) return;
			const { streams, track } = (event ?? {}) as { streams?: unknown[]; track?: unknown };
			const stream = streams?.[0] ?? (track && this.deps.streamFromTrack ? this.deps.streamFromTrack(track) : null);
			if (stream) this.deps.onRemoteStream?.(stream);
		});
		pc.addEventListener("datachannel", (event) => {
			if (generation !== this.generation) return;
			const channel = (event as { channel?: DataChannelLike } | null)?.channel;
			if (channel) this.attachChannel(channel);
		});
	}

	private attachChannel(channel: DataChannelLike): void {
		const generation = this.generation;
		this.channels.push(channel);
		channel.addEventListener("message", (event: unknown) => {
			if (generation !== this.generation) return;
			if (!this.eventChannel) this.eventChannel = channel;
			this.onMessage((event as { data?: unknown } | null)?.data);
		});
		(channel.addEventListener as (type: string, listener: Listener) => void)("error", () => undefined);
	}

	// ─── Events ──────────────────────────────────────────────────────────────

	private send(event: Record<string, unknown> & { type: string }): boolean {
		const open = (channel: DataChannelLike | null) => channel !== null && channel.readyState === "open";
		const channel = open(this.eventChannel) ? this.eventChannel : this.channels.find((c) => open(c)) ?? null;
		if (!channel) return false;
		try {
			channel.send(JSON.stringify(event));
		} catch {
			return false;
		}
		this.sent.push({ type: event.type, ...(typeof event.content === "string" ? { content: event.content } : {}), ...("delegation_id" in event ? { delegation_id: event.delegation_id as string | null } : {}) });
		return true;
	}

	private onMessage(data: unknown): void {
		let event: Record<string, unknown> | null = null;
		if (typeof data === "string") {
			try {
				const parsed = JSON.parse(data) as unknown;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) event = parsed as Record<string, unknown>;
			} catch { /* not an event */ }
		}
		if (!event || typeof event.type !== "string") return;
		const now = this.deps.now();
		switch (event.type) {
			case "session.started":
				if (!this.active) return;
				this.set({ phase: "live", meter: { ...EMPTY_CALL_METER, liveAt: now } });
				// The "Don't interrupt" mode, before the first hand-over.
				this.noInterruptTold = false;
				if (this.noInterrupt) this.tellNoInterrupt();
				// A call started muted (after a change of voice) tells the voice so.
				if (this.state.muted) this.send({ type: "session.input_audio.mute" });
				this.pumpTimer = this.later(() => this.pumpLoop(), LESSON_PUMP_MS);
				this.pump();
				return;
			case "session.input_transcript.delta": {
				const fragment = this.fragment(event);
				if (!fragment.delta) return;
				this.pacer.noteLearnerWords(now);
				this.tutorTurnEnded = true;
				this.onLearnerDelta?.(fragment.delta, now);
				this.set({ captions: addCaption(this.state.captions, { speaker: "learner", ...fragment }) });
				return;
			}
			case "session.output_transcript.delta": {
				const fragment = this.fragment(event);
				if (!fragment.delta) return;
				this.pacer.noteTutorWords(now);
				this.voiceSpokeAt = now;
				this.voiceWords.push({ text: fragment.delta, at: now });
				const newLine = this.tutorTurnEnded;
				this.tutorTurnEnded = false;
				this.set({ captions: addCaption(this.state.captions, { speaker: "tutor", ...fragment, newLine }) });
				return;
			}
			case "session.delegation.created": {
				const id = (event.delegation as { id?: unknown } | undefined)?.id;
				if (typeof id !== "string" || !id) return;
				if (this.onDelegation) { this.onDelegation(id); return; }
				if (this.send({ type: "session.commentary.append", content: DELEGATION_NOT_YET, delegation_id: id })) this.tutorTurnEnded = true;
				return;
			}
			case "session.paused":
				this.set({ paused: true, meter: this.state.meter.pausedAt === null ? { ...this.state.meter, pausedAt: now } : this.state.meter });
				this.cancel(this.pausedTimer);
				this.pausedTimer = this.later(() => { if (this.state.paused) void this.end("paused"); }, VOICE_PAUSED_END_MS);
				return;
			case "session.resumed":
				this.cancel(this.pausedTimer);
				this.pausedTimer = null;
				this.set({ paused: false, meter: this.unpaused(now) });
				return;
			case "session.usage.updated": {
				const usage = readLiveUsage(event.usage);
				if (usage) this.set({ meter: { ...this.state.meter, usage } });
				return;
			}
			case "session.closed": {
				const usage = readLiveUsage(event.usage);
				if (usage) this.set({ meter: { ...this.state.meter, usage } });
				void this.end("closed");
				return;
			}
			default:
				return;
		}
	}

	/** The call's own clock (the meter's times are on it). */
	now(): number {
		return this.deps.now();
	}

	/** The meter with a pause that ended now counted. */
	private unpaused(now: number): CallMeter {
		const meter = this.state.meter;
		return meter.pausedAt === null ? meter : { ...meter, pausedMs: meter.pausedMs + Math.max(0, now - meter.pausedAt), pausedAt: null };
	}

	/** The meter stopped: a call that went live keeps its figure from the moment it ended. */
	private stopped(): CallMeter {
		const now = this.deps.now();
		const meter = this.unpaused(now);
		return meter.liveAt !== null && meter.endedAt === null ? { ...meter, endedAt: now } : meter;
	}

	private pumpLoop(): void {
		if (this.state.phase !== "live") return;
		this.pump();
		this.pumpTimer = this.later(() => this.pumpLoop(), LESSON_PUMP_MS);
	}

	private fragment(event: Record<string, unknown>): { delta: string; startMs?: number; endMs?: number } {
		const delta = typeof event.delta === "string" ? event.delta : "";
		const out: { delta: string; startMs?: number; endMs?: number } = { delta };
		if (typeof event.start_ms === "number") out.startMs = event.start_ms;
		if (typeof event.end_ms === "number") out.endMs = event.end_ms;
		return out;
	}

	// ─── The learner's controls ──────────────────────────────────────────────

	toggleMute(): void {
		if (this.state.phase !== "live" && this.state.phase !== "connecting") return;
		const muted = !this.state.muted;
		if (this.track) this.track.enabled = !muted;
		this.set({ muted });
		this.send({ type: muted ? "session.input_audio.mute" : "session.input_audio.unmute" });
	}

	/** "Carry on" while paused: a short commentary to wake the voice (rule 8). */
	wake(): void {
		if (this.state.phase !== "live" || !this.state.paused) return;
		const item: VoiceOutgoing = { event: "commentary", content: WAKE_NOTE, what: "wake" };
		if (this.send({ type: "session.commentary.append", content: item.content, delegation_id: null })) {
			this.pacer.sentOutside(item, this.deps.now());
			this.tutorTurnEnded = true;
		}
	}

	/** The page was hidden or shown again. */
	setVisible(visible: boolean): void {
		const away = !visible;
		if (away === this.state.away) return;
		this.deps.setOutputMuted?.(away);
		this.set({ away });
		if (visible && this.active && this.startedWall !== null && this.deps.now() - this.startedWall >= VOICE_SERVER_MAX_MS) {
			// Timers can be held while the page is in the background.
			void this.end("limit");
			return;
		}
		this.pump();
	}

	/**
	 * The page is going away for good (a closed tab, a navigation; pagehide
	 * that isn't kept for back/forward): session.close on the channel, and
	 * the hangup sent with keepalive so it outlives the page. A page only
	 * hidden is setVisible(false) instead.
	 */
	pageGone(): void {
		if (!this.active) return;
		this.generation++;
		const sessionId = this.state.sessionId;
		this.send({ type: "session.close" });
		this.release();
		this.set({ phase: "ended", endedText: null, paused: false, meter: this.stopped() });
		if (!sessionId) return;
		void this.deps.fetch(this.url("hangup"), {
			method: "POST",
			headers: { "content-type": "application/json", "x-learnharness-voice": "1" },
			body: JSON.stringify({ sessionId }),
			keepalive: true,
		}).catch(() => undefined);
	}

	// ─── End ─────────────────────────────────────────────────────────────────

	private release(): void {
		for (const handle of this.timers) this.deps.clearTimeout(handle);
		this.timers.clear();
		this.pumpTimer = this.pausedTimer = this.aliveTimer = this.limitTimer = null;
		for (const channel of this.channels) {
			try { channel.close(); } catch { /* already closed */ }
		}
		try { this.pc?.close(); } catch { /* already closed */ }
		for (const track of this.stream?.getTracks() ?? []) track.stop();
		this.channels = [];
		this.eventChannel = null;
		this.stream = null;
		this.track = null;
		this.pc = null;
		this.pacer.clear();
	}

	private async hangup(sessionId: string | null): Promise<void> {
		if (!sessionId) return;
		try {
			await this.deps.fetch(this.url("hangup"), {
				method: "POST",
				headers: { "content-type": "application/json", "x-learnharness-voice": "1" },
				body: JSON.stringify({ sessionId }),
			});
		} catch { /* the call is over on this side either way */ }
	}

	private fail(message: string, detail: string | null): void {
		this.generation++;
		const sessionId = this.state.sessionId;
		// As End does: the session is closed on the channel when one is open, and hung up below.
		this.send({ type: "session.close" });
		this.release();
		this.set({ phase: "failed", endedText: message, detail, paused: false, meter: this.stopped() });
		void this.hangup(sessionId);
	}

	/** Ends the call: session.close, then the channels, the connection, the microphone, and the hangup route. */
	async end(why: "user" | "limit" | "paused" | "closed" | "dropped" | "moved" = "user"): Promise<void> {
		if (!this.active) return;
		this.generation++;
		const sessionId = this.state.sessionId;
		this.set({ phase: "ending" });
		if (why !== "closed") this.send({ type: "session.close" });
		this.release();
		const endedText = why === "limit" ? VOICE_FAILURE.timeLimit
			: why === "paused" ? VOICE_FAILURE.pausedLimit
			: why === "closed" ? VOICE_FAILURE.closed
			: why === "dropped" || why === "moved" ? VOICE_FAILURE.callDropped
			: null;
		this.set({ phase: "ended", endedText, paused: false, meter: this.stopped() });
		this.deps.setOutputMuted?.(false);
		await this.hangup(sessionId);
	}
}
