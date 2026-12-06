"use client";
/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): the voice
 * view of a teaching lesson, on the server's site only. A full-screen layer
 * over the lesson screen at every width (phone first): the board, live
 * captions (both sides, live only, never stored: rule 4), the lesson's own
 * question box, Mute, End and Back to text. No Tutor bubble and no notes
 * drawer in it (rule 10): the lesson screen under it is made inert while it is open.
 *
 * It is the same lesson: what is taught, asked and answered goes through the
 * lesson as ever (an answer by tap takes the lesson's own answer path), so
 * Back to text shows all of it. The view only reads the lesson and hands it
 * to the voice (src/core/voice/speak.ts); the call is LessonCall
 * (components/voice/lesson-call.ts). Mounted only while open: a lesson that
 * never opens it renders nothing of it and asks nothing.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { EarOffIcon, MicIcon, MicOffIcon } from "lucide-react";
import {
	callFigure,
	DELEGATION_FAILED_NOTE,
	delegationAnswer,
	fitCommentary,
	formatCallFigure,
	LIVE_SPEAKER_LABEL,
	UNCLEAR,
	voiceQuestionOf,
	type InterpretMode,
	type VoiceInterpretation,
	SpeakDriver,
	VOICE_BUTTON,
	VOICE_NO_INTERRUPT_LABEL,
	VOICE_NEEDS_TEXT_VIEW,
	VOICE_REGION,
	VOICE_STATUS,
	type LhViewMessage,
	type Phase3,
	type QuestionAnswerData,
	type QuestionFormDraft,
	type VoiceBoardVisual,
	type VoiceLessonSnapshot,
} from "@/src/core";
import { QuestionDock } from "@/components/question-dock";
import type { PrepareBuiltinSubmission } from "@/components/plugin-submission-adapters";
import { fetchHere } from "@/components/cloud/session-move";
import { useSessionHeld } from "@/components/cloud/cloud-state";
import { useInteractionLayer } from "@/components/interaction-layers";
import { VoiceBoard } from "./voice-board";
import { READING_FAILURES, VoiceEar, type EarContext, type EarReading, type InterpretRequest, type ReadingFailure } from "./voice-ear";
// FORK (voice debug): temporary, to be removed once voice works on the owner's server.
import { formatVoiceDebugHeader, noteDebugTap, readDiag, VoiceTraceLog } from "./voice-debug";
import { VoiceDebugReadout } from "./voice-debug-readout";
import { askSideQuestion, sideAnswerProse, type SideQuestion } from "./voice-side";
import type { QuestionVoiceHandle } from "@/components/question-dock";
import { LessonCall, type LessonCallDeps, type LessonCallState } from "./lesson-call";
import type { CallMeter } from "@/src/core";
import { VoiceChoiceControl } from "./voice-choice";
import { readNoInterrupt, readVoiceChoice, writeNoInterrupt, writeVoiceChoice, type VoiceChoice } from "./voice-choice-store";
import type { PeerConnectionLike, StreamLike } from "./live-call";

const buttonClass = "rounded-full border border-border px-4 py-2 font-ui text-sm text-foreground transition-colors hover:bg-accent disabled:opacity-40";

export interface VoicePendingQuestion {
	tool: string;
	toolCallId: string;
	input: unknown;
	key: string;
}

export interface VoiceViewProps {
	chatId: string;
	/** The lesson's view messages, as the text view renders them. */
	messages: readonly LhViewMessage[];
	/** A turn is being written (or the lesson is otherwise busy). */
	busy: boolean;
	/** The question the lesson's question box is on. */
	pending: VoicePendingQuestion | null;
	/** A plugin's question is open: only the text view shows it (rule 5). */
	pluginQuestionOpen: boolean;
	phase?: Phase3;
	/** The lesson's own answer path, as the text view's question box gets it. */
	onSubmitAnswer: (output: QuestionAnswerData) => void;
	onPrepareSubmission?: PrepareBuiltinSubmission;
	initialDraft?: QuestionFormDraft;
	onSaveDraft?: (draft: QuestionFormDraft) => void;
	preparing?: boolean;
	compactionRunning?: boolean;
	/** Back to text, and End: the call ends and the text view shows again. */
	onClose: () => void;
	/** Phase 2: the learner's spoken message to the teacher, sent as typing it would be. */
	onSendMessage?: (text: string) => void;
	/** Phase 2: the lesson step a side question is about, and its side conversation if it has one. */
	sideSegment?: () => { segmentId: string; threadId?: string } | null;
	/** Phase 2: the interpreter route and the side-question route (tests); the browser's own by default. */
	interpret?: (text: string, mode: InterpretMode, request: InterpretRequest) => Promise<EarReading | null>;
	askSide?: (question: SideQuestion, signal: AbortSignal) => Promise<string | null>;
	/** The call engine (tests); the browser's own by default. */
	createCall?: (chatId: string, output: { setMuted: (muted: boolean) => void; play: (stream: unknown) => void }) => LessonCall;
}

/**
 * A change of voice or model restarts a live call this long after the last
 * change (Phase 3): quick changes in a row make one restart, with the last choice.
 */
export const VOICE_CHOICE_RESTART_MS = 250;

/** The page waits this long for the interpreter route (the route's own model limit is 20 seconds). */
export const VOICE_INTERPRET_CLIENT_TIMEOUT_MS = 25_000;

/**
 * The interpreter route. A 409 (the question changed, the call isn't live, a
 * newer utterance) is dropped silently (null); any other failure, the time
 * limit included, reads as unclear, so the voice asks back.
 */
function browserInterpret(chatId: string, onOutcome: (code: string) => void) {
	return async (text: string, mode: InterpretMode, request: InterpretRequest): Promise<EarReading | null> => {
		const controller = new AbortController();
		let timedOut = false;
		const stop = () => controller.abort();
		// FORK (voice debug): temporary. How the request ended, for the hidden readout; changes nothing below.
		const startedAt = Date.now();
		const report = (meta: { status?: number; code?: string; how?: "aborted" | "network" | "page timeout"; diag?: ReturnType<typeof readDiag> }) => {
			try { request.report?.({ ms: Date.now() - startedAt, ...(meta.status !== undefined ? { status: meta.status } : {}), ...(meta.code !== undefined ? { code: meta.code } : {}), ...(meta.how ? { how: meta.how } : {}), ...(meta.diag ? { diag: meta.diag } : {}) }); } catch { /* a diagnostic never disturbs the request */ }
		};
		request.signal.addEventListener("abort", stop, { once: true });
		const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, VOICE_INTERPRET_CLIENT_TIMEOUT_MS);
		const failed = (code: string): EarReading => {
			onOutcome(code);
			return (READING_FAILURES as readonly string[]).includes(code) ? { kind: "unclear", failure: code as ReadingFailure } : UNCLEAR;
		};
		try {
			const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/voice/interpret`, {
				method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal,
				headers: { "content-type": "application/json", "x-learnharness-voice": "1" },
				body: JSON.stringify({ text, mode, ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}) }),
			});
			const body = (await response.json().catch(() => ({}))) as { code?: unknown; outcome?: unknown; interpretation?: { kind?: unknown }; diag?: unknown };
			report({ status: response.status, ...(typeof body.code === "string" ? { code: body.code } : {}), diag: readDiag(body.diag) });
			const code = typeof body.code === "string" ? body.code : `http_${response.status}`;
			// The server has no call for this lesson: a failure of the service, counted like the others.
			if (response.status === 409 && code === "no_call") return failed(code);
			if (response.status === 409) { onOutcome(code); return null; }
			if (!response.ok) return failed(code);
			if (typeof body.outcome === "string") onOutcome(body.outcome);
			// The server read the model's reply strictly; here only its kind is checked.
			const kind = body.interpretation?.kind;
			if (kind === "answer" || kind === "question" || kind === "message" || kind === "to-voice" || kind === "thinking" || kind === "submit") return body.interpretation as VoiceInterpretation;
			return body.outcome === "not_understood" ? { kind: "unclear", unread: true } : UNCLEAR;
		} catch {
			if (timedOut) { report({ how: "page timeout" }); return failed("timeout"); }
			if (request.signal.aborted) { report({ how: "aborted" }); return null; }
			report({ how: "network" });
			return failed("network");
		} finally {
			window.clearTimeout(timer);
			request.signal.removeEventListener("abort", stop);
		}
	};
}

/**
 * Phase 3: the current call's time and cost, as figures with no words
 * ("3:12 · $0.16"): the service's usage once it has reported some, the
 * page's clock before that. Nothing before a call went live; nothing kept.
 */
function CallCost({ meter, running, clock }: { meter: CallMeter; running: boolean; clock: () => number }) {
	const [, setTick] = useState(0);
	useEffect(() => {
		if (!running || meter.usage) return;
		const timer = window.setInterval(() => setTick((n) => n + 1), 1000);
		return () => window.clearInterval(timer);
	}, [running, meter.usage]);
	const figure = callFigure(meter, clock());
	if (!figure) return null;
	return <span data-voice="cost" data-testid="voice-cost" className="shrink-0 font-ui text-xs tabular-nums text-muted-foreground">{formatCallFigure(figure)}</span>;
}

function browserCall(chatId: string, output: { setMuted: (muted: boolean) => void; play: (stream: unknown) => void }): LessonCall {
	const deps: LessonCallDeps = {
		createPeerConnection: () => new RTCPeerConnection() as unknown as PeerConnectionLike,
		getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints) as unknown as Promise<StreamLike>,
		// Starting the call is a write to the session: it moves here first (seamless sessions).
		// The keep-alive and the hangup never move it.
		fetch: (url, init) => {
			const request = { ...init, credentials: "same-origin" as const, cache: "no-store" as const };
			return url.endsWith("/voice/session") ? fetchHere(chatId, url, request) : fetch(url, request);
		},
		setTimeout: (run, ms) => window.setTimeout(run, ms),
		clearTimeout: (handle) => window.clearTimeout(handle as number),
		now: () => Date.now(),
		onRemoteStream: output.play,
		streamFromTrack: (track) => new MediaStream([track as MediaStreamTrack]),
		setOutputMuted: output.setMuted,
	};
	return new LessonCall(chatId, deps);
}

/** The one status line. */
export function voiceStatusLine(state: LessonCallState): string {
	switch (state.phase) {
		case "idle":
		case "starting": return VOICE_STATUS.microphone;
		case "connecting": return VOICE_STATUS.connecting;
		case "ending":
		case "ended": return state.endedText ?? VOICE_STATUS.ended;
		case "failed": return state.endedText ?? VOICE_STATUS.ended;
		case "live":
			if (state.paused) return VOICE_STATUS.paused;
			return state.muted ? VOICE_STATUS.muted : VOICE_STATUS.listening;
	}
}

/** Whether the page is on screen; `onGone` when it goes away for good (pagehide not kept for back/forward). */
function usePageVisible(onGone: () => void): boolean {
	const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
	const gone = useRef(onGone);
	gone.current = onGone;
	useEffect(() => {
		const read = () => setVisible(document.visibilityState !== "hidden");
		const hide = (event: Event) => {
			if ((event as PageTransitionEvent).persisted === false) gone.current();
			else setVisible(false);
		};
		document.addEventListener("visibilitychange", read);
		window.addEventListener("pagehide", hide);
		window.addEventListener("pageshow", read);
		return () => {
			document.removeEventListener("visibilitychange", read);
			window.removeEventListener("pagehide", hide);
			window.removeEventListener("pageshow", read);
		};
	}, []);
	return visible;
}

const sameBoard = (a: readonly VoiceBoardVisual[], b: readonly VoiceBoardVisual[]) =>
	a.length === b.length && a.every((v, i) => v.id === b[i]!.id && v.source === b[i]!.source);

export function VoiceView(props: VoiceViewProps) {
	const { chatId, messages, busy, pending, pluginQuestionOpen, onClose } = props;
	const audioRef = useRef<HTMLAudioElement | null>(null);
	const output = useMemo(() => ({
		setMuted: (muted: boolean) => { if (audioRef.current) audioRef.current.muted = muted; },
		play: (stream: unknown) => {
			const audio = audioRef.current;
			if (!audio) return;
			audio.srcObject = stream as MediaStream | null;
			void audio.play().catch(() => undefined);
		},
	}), []);
	const [call] = useState(() => (props.createCall ?? browserCall)(chatId, output));
	// Phase 3: the voice and GPT-Live version, per device. Read here, when the
	// view opens, and never by a lesson that doesn't open it.
	const [choice, setChoice] = useState<VoiceChoice>(readVoiceChoice);
	// Phase 3 (decision 21): the "Don't interrupt" mode, per device, read when the view opens.
	const [noInterrupt, setNoInterrupt] = useState<boolean>(readNoInterrupt);
	const noInterruptRef = useRef(noInterrupt);
	noInterruptRef.current = noInterrupt;
	const choiceRef = useRef(choice);
	/** What the running call was started with. */
	const callChoiceRef = useRef(choice);
	const restartTimer = useRef<number | null>(null);
	/** Counts the calls this view has started; work begun for an earlier one must not reach a later one. */
	const epoch = useRef(0);
	const state = useSyncExternalStore(call.subscribe, call.getState, call.getState);
	const visible = usePageVisible(() => call.pageGone());
	const rootRef = useRef<HTMLDivElement | null>(null);
	// A modal surface for the app's keyboard: the lesson's shortcuts (notes aside,
	// chat.tsx) don't reach the screen under it, and Esc is claimed and does nothing.
	useInteractionLayer({ kind: "modal", enabled: true, rootRef, onClose: () => "blocked" });

	// Phase 2: the ear. It reads what is open from the latest props, marks and
	// sends answers through the question box, and sends messages to the teacher.
	const dockRef = useRef<QuestionVoiceHandle | null>(null);
	/** Why the interpreter last gave no reading (its route's code), in memory only: a data attribute, no words on screen. */
	const [lastInterpret, setLastInterpret] = useState<string | null>(null);
	const live = useRef(props);
	live.current = props;
	// FORK (voice debug): temporary. The last events of the ear, in memory only, kept from the moment the view opens; the readout shows them once switched on.
	const [traceLog] = useState(() => new VoiceTraceLog());
	const [debugOn, setDebugOn] = useState(false);
	const debugTaps = useRef<number[]>([]);
	/** A question for the tutor no delegation took: asked by the page itself (set while the call's listeners are). */
	const askTutorRef = useRef<((text: string) => void) | null>(null);
	const [ear] = useState(() => new VoiceEar({
		now: () => Date.now(),
		setTimeout: (run, ms) => window.setTimeout(run, ms),
		clearTimeout: (handle) => window.clearTimeout(handle as number),
		context: (): EarContext => {
			// Nothing is read for the lesson unless the call is live.
			if (call.getState().phase !== "live") return { kind: "none" };
			const { pending: open, pluginQuestionOpen: plugin, busy: writing } = live.current;
			if (plugin) return { kind: "none" };
			if (open) {
				const question = voiceQuestionOf(open.tool, open.toolCallId, open.input);
				return question ? { kind: "question", toolCallId: open.toolCallId, question } : { kind: "none" };
			}
			return writing ? { kind: "none" } : { kind: "idle" };
		},
		interpret: (text, mode, request) => (live.current.interpret ?? browserInterpret(chatId, setLastInterpret))(text, mode, request),
		dock: () => dockRef.current,
		sendMessage: (text) => live.current.onSendMessage?.(text),
		say: (content) => call.say(content),
		setHeld: (held) => call.setHeld(held),
		expectTeacher: () => call.expectTeacher(),
		recentVoice: () => call.recentVoice(),
		voiceBusy: () => call.voiceBusy(),
		voiceTail: () => call.voiceTail(),
		noInterrupt: () => noInterruptRef.current,
		holdForStop: (held) => call.setStopHeld(held),
		askTutor: (text) => askTutorRef.current?.(text),
		trace: traceLog.push, // FORK (voice debug): temporary
	}));
	// Phase 2: a delegation's question is put to the side-question route, one at a time, in order.
	// The chain stops when the view closes or the call ends: no side question
	// (and no move of the session to this device) after that.
	const delegations = useRef<Promise<void>>(Promise.resolve());
	useEffect(() => {
		const closed = new AbortController();
		const over = (mine: number) => closed.signal.aborted || epoch.current !== mine || call.getState().phase !== "live";
		ear.resume();
		call.onLearnerDelta = (delta, now) => ear.hear(delta, now);
		// The Tutor's answer to the learner's words, as prose for the voice (the full answer is in the Tutor window).
		const askAbout = async (text: string | null): Promise<string[]> => {
			const segment = live.current.sideSegment?.() ?? null;
			const answer = text && segment ? await (live.current.askSide ?? askSideQuestion)({ chatId, ...segment, text }, closed.signal) : null;
			const prose = answer ? sideAnswerProse(answer) : "";
			return prose ? fitCommentary(delegationAnswer, prose) : [DELEGATION_FAILED_NOTE];
		};
		call.onDelegation = (id) => {
			const mine = epoch.current;
			// With a question open the delegation takes no words: the ear holds it until
			// the interpreter's reading says what they were. A question for the tutor (or
			// words to the voice) is asked of the Tutor, bound to the delegation; anything
			// else closes it with silent context, bound to it.
			const held = ear.holdDelegation((end) => {
				if (over(mine)) return;
				if (end.kind === "closed") { call.closeDelegation(id); return; }
				delegations.current = delegations.current.then(async () => {
					if (over(mine)) return;
					const parts = await askAbout(end.text);
					if (over(mine)) return;
					call.answerDelegation(id, parts);
					ear.noteDelegationAnswered();
				}).catch(() => undefined);
			});
			if (held) return;
			// No question open: the words under way (or the last, or the next) are its question.
			const words = ear.claimForDelegation();
			delegations.current = delegations.current.then(async () => {
				const text = await words;
				if (over(mine)) return;
				const parts = await askAbout(text);
				if (over(mine)) return;
				call.answerDelegation(id, parts);
				ear.noteDelegationAnswered();
			}).catch(() => undefined);
		};
		// A question for the tutor the voice didn't hand over: the same side question, in the
		// same queue, its answer handed to the voice as plain commentary (no delegation to bind to).
		askTutorRef.current = (text) => {
			const mine = epoch.current;
			delegations.current = delegations.current.then(async () => {
				if (over(mine)) return;
				const parts = await askAbout(text);
				if (over(mine)) return;
				for (const part of parts) call.say(part);
				ear.noteDelegationAnswered();
			}).catch(() => undefined);
		};
		return () => { closed.abort(); call.onLearnerDelta = null; call.onDelegation = null; askTutorRef.current = null; ear.dispose(); };
	}, [call, ear, chatId]);
	// The call ended, for any reason (End, a failure, the session moved, the
	// pause limit, the page gone): nothing in flight or scheduled may act.
	useEffect(() => {
		if (state.phase === "ended" || state.phase === "failed") ear.dispose();
	}, [state.phase, ear]);
	// The session went to another device: the call ends now, not at the next keep-alive.
	// Held when the view opened is the move that starting the call makes, so only
	// a change to held, after it had been here, counts.
	const held = useSessionHeld(chatId);
	const seenHere = useRef(false);
	useEffect(() => {
		if (!held) { seenHere.current = true; return; }
		if (seenHere.current && call.active) void call.end("moved");
	}, [held, call]);
	const driverRef = useRef<SpeakDriver | null>(null);
	const [board, setBoard] = useState<VoiceBoardVisual[]>([]);
	const captionsRef = useRef<HTMLDivElement | null>(null);

	const pendingId = pending?.toolCallId ?? null;
	const snapshot: VoiceLessonSnapshot = { messages, streaming: busy, pendingQuestionId: pendingId, visible };
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;

	const showBoard = useCallback((step: number) => {
		const next = driverRef.current?.board(step) ?? [];
		setBoard((previous) => (sameBoard(previous, next) ? previous : next));
	}, []);

	// The lesson screen under the view is inert while it is open (rule 10: no
	// Tutor bubble, no notes drawer, no keys reaching the text view's question box).
	useEffect(() => {
		const surface = document.querySelector<HTMLElement>("[data-session-surface]");
		if (!surface || surface.hasAttribute("inert")) return;
		surface.setAttribute("inert", "");
		return () => surface.removeAttribute("inert");
	}, []);

	// A call starts the way it opens mid-lesson: everything the lesson already
	// shows counts as handed over, the voice gets the latest step as silent
	// context, and the call starts with the learner's choice.
	const begin = useCallback((muted: boolean) => {
		const driver = new SpeakDriver();
		driverRef.current = driver;
		callChoiceRef.current = choiceRef.current;
		const opening = driver.open(snapshotRef.current);
		call.setBusy(snapshotRef.current.streaming);
		call.handOver(opening.outgoing, opening.boardStep);
		showBoard(opening.boardStep);
		call.setNoInterrupt(noInterruptRef.current);
		void call.start({ choice: choiceRef.current, muted });
	}, [call, showBoard]);

	// Open: the call starts. Closing ends it (StrictMode's second run starts afresh).
	useEffect(() => {
		begin(false);
		return () => {
			if (restartTimer.current !== null) window.clearTimeout(restartTimer.current);
			restartTimer.current = null;
			driverRef.current = null;
			void call.end();
		};
	}, [call, begin]);

	// Phase 3: GPT-Live can't change voice or model during a call, so a choice
	// made during one ends it and starts a new one in the same view (the lesson
	// and the open question stay; the microphone stays off if it was). With no
	// call live the choice just waits for the next start.
	const restart = useCallback(() => {
		restartTimer.current = null;
		if (!call.active) return;
		const now = choiceRef.current;
		const was = callChoiceRef.current;
		if (now.voice === was.voice && now.model === was.model) return;
		const muted = call.getState().muted;
		epoch.current++;
		ear.dispose();
		ear.resume();
		void call.end();
		begin(muted);
	}, [call, ear, begin]);
	const pick = useCallback((patch: Partial<VoiceChoice>) => {
		const before = choiceRef.current;
		const next = { ...before, ...patch };
		if (next.voice === before.voice && next.model === before.model) return;
		choiceRef.current = next;
		setChoice(next);
		writeVoiceChoice(next);
		if (!call.active) return;
		if (restartTimer.current !== null) window.clearTimeout(restartTimer.current);
		restartTimer.current = window.setTimeout(restart, VOICE_CHOICE_RESTART_MS);
	}, [call, restart]);

	// Each change of the lesson: hand over what is new, then follow the page's visibility.
	useEffect(() => {
		const driver = driverRef.current;
		if (!driver) return;
		call.setBusy(busy);
		call.handOver(driver.advance(snapshotRef.current));
		call.setVisible(visible);
		showBoard(call.getState().boardStep);
	}, [call, messages, busy, pendingId, visible, showBoard]);

	// The board follows the step of the last thing handed over.
	useEffect(() => { showBoard(state.boardStep); }, [state.boardStep, showBoard]);

	// Captions scroll with the words.
	const lines = state.captions.length;
	const lastLength = state.captions[lines - 1]?.text.length ?? 0;
	useEffect(() => {
		const box = captionsRef.current;
		if (box) box.scrollTop = box.scrollHeight;
	}, [lines, lastLength]);

	const close = () => { void call.end(); onClose(); };
	const failed = state.phase === "failed";
	const running = state.phase === "connecting" || state.phase === "live";

	return (
		<div
			ref={rootRef}
			role="dialog"
			aria-modal="true"
			aria-label={VOICE_REGION.view}
			data-voice="view"
			data-testid="voice-view"
			data-voice-last-interpret={lastInterpret ?? undefined}
			className="fixed inset-x-0 top-0 z-40 flex flex-col bg-background text-foreground"
			style={{
				height: "var(--lh-vvh, 100dvh)",
				paddingTop: "calc(var(--lh-safe-top, env(safe-area-inset-top, 0px)) + var(--lh-tablet-top, 0px) + 0.5rem)",
				paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 0.5rem)",
			}}
		>
			<div className="flex items-center gap-2 px-4 pb-1.5">
				{/* FORK (voice debug): temporary. Three taps within 1.5 s show or hide the readout; plain text otherwise. */}
				<p
					role="status"
					data-testid="voice-status"
					onClick={() => {
						const tap = noteDebugTap(debugTaps.current, Date.now());
						debugTaps.current = tap.taps;
						if (tap.fire) setDebugOn((on) => !on);
					}}
					style={{ touchAction: "manipulation", userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
					className={`min-w-0 flex-1 font-ui ${failed || state.phase === "ended" ? "text-sm text-error [overflow-wrap:anywhere]" : "truncate text-xs uppercase tracking-wide text-muted-foreground"}`}
				>
					{voiceStatusLine(state)}
				</p>
				<VoiceChoiceControl choice={choice} onPick={pick} />
				<button type="button" className={`${buttonClass} shrink-0`} onClick={close} data-testid="voice-back-to-text">{VOICE_BUTTON.backToText}</button>
			</div>
			{failed && state.detail && <p className="px-4 pb-2 text-xs text-error [overflow-wrap:anywhere]" data-testid="voice-detail">{state.detail}</p>}

			{/* With a question open the board takes only what its visuals need (a third
			    of the view at most, scrolling inside), and the question box the rest. */}
			<section
				aria-label={VOICE_REGION.board}
				data-testid="voice-board-area"
				className={pending ? "max-h-[33%] min-h-12 shrink-0 overflow-y-auto border-y border-border" : "min-h-0 flex-1 border-y border-border"}
			>
				<VoiceBoard visuals={board} />
			</section>

			{pending ? (
				<div className="min-h-0 flex-1 overflow-y-auto border-b border-border bg-card" data-testid="voice-question">
					<div className="mx-auto w-full max-w-3xl">
					<QuestionDock
						key={pending.key}
						toolName={pending.tool as "quiz" | "probe" | "ask_user_question" | "explain" | "recall"}
						toolCallId={pending.toolCallId}
						input={pending.input as never}
						expanded
						onExpand={() => undefined}
						onSubmit={props.onSubmitAnswer}
						onPrepareSubmission={props.onPrepareSubmission}
						initialDraft={props.initialDraft}
						onSaveDraft={props.onSaveDraft}
						preparing={props.preparing}
						compactionRunning={props.compactionRunning}
						phase={props.phase}
						voice={dockRef}
					/>
					</div>
				</div>
			) : pluginQuestionOpen ? (
				<p className="shrink-0 border-b border-border px-4 py-3 text-sm text-muted-foreground" data-testid="voice-needs-text">{VOICE_NEEDS_TEXT_VIEW}</p>
			) : null}

			<div
				ref={captionsRef}
				aria-label={VOICE_REGION.captions}
				aria-live="polite"
				data-testid="voice-captions"
				className={`mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-1 overflow-y-auto px-4 py-2 text-sm ${pending ? "h-12" : "h-28"}`}
			>
				{state.captions.slice(-6).map((line, i) => (
					<p key={`${state.captions.length}-${i}`} data-speaker={line.speaker} className={line.speaker === "tutor" ? "text-foreground" : "text-muted-foreground"}>
						<span className="font-ui text-xs text-muted-foreground">{LIVE_SPEAKER_LABEL[line.speaker]}: </span>{line.text}
					</p>
				))}
			</div>

			{/* FORK (voice debug): temporary. In the flow, above the bottom row, so it covers neither the question box's Submit nor the row. */}
			{debugOn && (
				<VoiceDebugReadout
					log={traceLog}
					header={formatVoiceDebugHeader({
						phase: state.phase, model: choice.model, voice: choice.voice, noInterrupt,
						question: !pending ? "none" : (() => { const q = voiceQuestionOf(pending.tool, pending.toolCallId, pending.input); return !q ? "none" : q.options.length === 0 ? "words" : q.kind === "quiz" ? "quiz" : "ask"; })(),
					})}
				/>
			)}

			<div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-4 pt-1.5 [&_button]:py-1.5">
				<CallCost meter={state.meter} running={state.phase === "live"} clock={() => call.now()} />
				{state.paused && state.phase === "live" && (
					<button type="button" className={buttonClass} onClick={() => call.wake()} data-testid="voice-carry-on">{VOICE_BUTTON.carryOn}</button>
				)}
				<button
					type="button"
					// Pressed: the colours inverted. buttonClass's own text and hover colours are swapped out, not stacked, since the later utility wouldn't win.
					className={noInterrupt
						? `${buttonClass.replace("text-foreground", "text-background").replace("hover:bg-accent", "hover:bg-foreground/85").replace("border-border", "border-foreground")} flex items-center gap-2 bg-foreground`
						: `${buttonClass} flex items-center gap-2`}
					aria-pressed={noInterrupt}
					title={VOICE_NO_INTERRUPT_LABEL}
					onClick={() => {
						const next = !noInterruptRef.current;
						noInterruptRef.current = next;
						setNoInterrupt(next);
						writeNoInterrupt(next);
						call.setNoInterrupt(next);
					}}
					data-testid="voice-no-interrupt"
					data-voice="no-interrupt"
				>
					<EarOffIcon className="size-4" aria-hidden />
					{/* On a narrow phone the icon alone; the words stay for screen readers and the tooltip. */}
					<span className="max-[480px]:sr-only">{VOICE_NO_INTERRUPT_LABEL}</span>
				</button>
				<button
					type="button"
					className={`${buttonClass} flex items-center gap-2`}
					disabled={!running}
					aria-pressed={state.muted}
					onClick={() => call.toggleMute()}
					data-testid="voice-mute"
				>
					{state.muted ? <MicOffIcon className="size-4" aria-hidden /> : <MicIcon className="size-4" aria-hidden />}
					{state.muted ? VOICE_BUTTON.unmute : VOICE_BUTTON.mute}
				</button>
				<button type="button" className={`${buttonClass} border-error/60 text-error`} onClick={close} data-testid="voice-end">{VOICE_BUTTON.end}</button>
			</div>
			<audio ref={audioRef} autoPlay playsInline className="hidden" data-testid="voice-audio" />
		</div>
	);
}
