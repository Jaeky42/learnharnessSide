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
import { MicIcon, MicOffIcon } from "lucide-react";
import {
	LIVE_SPEAKER_LABEL,
	SpeakDriver,
	VOICE_BUTTON,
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
import { LessonCall, type LessonCallDeps, type LessonCallState } from "./lesson-call";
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
	/** The call engine (tests); the browser's own by default. */
	createCall?: (chatId: string, output: { setMuted: (muted: boolean) => void; play: (stream: unknown) => void }) => LessonCall;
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
	const state = useSyncExternalStore(call.subscribe, call.getState, call.getState);
	const visible = usePageVisible(() => call.pageGone());
	const rootRef = useRef<HTMLDivElement | null>(null);
	// A modal surface for the app's keyboard: the lesson's shortcuts (notes aside,
	// chat.tsx) don't reach the screen under it, and Esc is claimed and does nothing.
	useInteractionLayer({ kind: "modal", enabled: true, rootRef, onClose: () => "blocked" });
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

	// Open: everything the lesson already shows counts as handed over; the
	// call starts. Closing ends it (StrictMode's second run starts afresh).
	useEffect(() => {
		const driver = new SpeakDriver();
		driverRef.current = driver;
		const opening = driver.open(snapshotRef.current);
		call.setBusy(snapshotRef.current.streaming);
		call.handOver(opening.outgoing, opening.boardStep);
		showBoard(opening.boardStep);
		void call.start();
		return () => {
			driverRef.current = null;
			void call.end();
		};
	}, [call, showBoard]);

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
			className="fixed inset-x-0 top-0 z-40 flex flex-col bg-background text-foreground"
			style={{
				height: "var(--lh-vvh, 100dvh)",
				paddingTop: "calc(var(--lh-safe-top, env(safe-area-inset-top, 0px)) + var(--lh-tablet-top, 0px) + 0.5rem)",
				paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 0.5rem)",
			}}
		>
			<div className="flex items-center gap-3 px-4 pb-1.5">
				<p role="status" data-testid="voice-status" className={`min-w-0 flex-1 font-ui ${failed || state.phase === "ended" ? "text-sm text-error [overflow-wrap:anywhere]" : "truncate text-xs uppercase tracking-wide text-muted-foreground"}`}>
					{voiceStatusLine(state)}
				</p>
				<button type="button" className={buttonClass} onClick={close} data-testid="voice-back-to-text">{VOICE_BUTTON.backToText}</button>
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

			<div className="flex shrink-0 items-center justify-center gap-3 px-4 pt-1.5 [&_button]:py-1.5">
				{state.paused && state.phase === "live" && (
					<button type="button" className={buttonClass} onClick={() => call.wake()} data-testid="voice-carry-on">{VOICE_BUTTON.carryOn}</button>
				)}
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
