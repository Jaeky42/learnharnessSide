"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2Icon, MicIcon, SquareIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { DICTATION_SAMPLE_RATE } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { setDictationActive } from "@/components/dictation-state";
import { dispatchFocusedPluginShortcut } from "@/components/plugin-input-focus";
import { DICTATION_KEYLESS, DictationSetupError, DictationTransportError, startDictationSession, warmDeepgram, type DictationSession } from "@/components/dictation-engines";
// FORK (dictation after the app was away): the dead-engine and lost-mic rules.
import {
	DICTATION_MIC_DEAD,
	ENGINE_LAST_CHANCE_MS,
	ENGINE_RESUME_CAP_MS,
	ENGINE_SILENT_CHECK_MS,
	LOSS_GRACE_MS,
	captureErrorMessage,
	captureEvidence,
	captureLost,
	engineRunning,
	engineSilent,
	lossAction,
	pageHidden,
	resumeWithin,
} from "@/components/dictation-capture";
export { isDictationActive } from "@/components/dictation-state";
export { DICTATION_KEYLESS, WARM_TOKEN_TTL_MS, createWarmMinter, type WarmMinter } from "@/components/dictation-engines";
export { DICTATION_MIC_DEAD } from "@/components/dictation-capture"; // FORK (dictation after the app was away)

/** Shared recorder: one mic, a fixed destination, meter-only feedback, and
 * one deferred append. Engine sessions own transport and transcription, never
 * the input. The generation guard retires every pending await on cancellation.
 * Preserve the warmed audio graph and the owner's meter tuning. */
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
export const METER_CELLS = 48;
export const DEEPGRAM_KEY_ID = "DEEPGRAM_API_KEY";
export const DICTATION_ACTIVE_ELSEWHERE = "Dictation is active elsewhere";

let recordingOwner: symbol | null = null;
let recordingTarget: ((text: string) => unknown) | null = null;
const controllers = new Map<symbol, { primary: boolean; toggle: () => void; cancel: () => void }>();
function toggleGlobalDictation() {
	if (dispatchFocusedPluginShortcut("toggle-dictation")) return;
	for (const controller of controllers.values()) {
		if (controller.primary) { controller.toggle(); return; }
	}
}
function cancelGlobalDictation() {
	if (recordingOwner) controllers.get(recordingOwner)?.cancel();
}
function registerController(id: symbol, controller: { primary: boolean; toggle: () => void; cancel: () => void }) {
	if (controllers.size === 0) {
		window.addEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
		window.addEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
	}
	controllers.set(id, controller);
	return () => {
		controllers.delete(id);
		if (controllers.size === 0) {
			window.removeEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
			window.removeEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
		}
	};
}

let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;
/* FORK (Firefox sample rate): Firefox can't connect a MediaStream running
 * at the device rate (48000/44100) to a 16 kHz AudioContext (NotSupportedError,
 * Mozilla bug 1725336). Set after that exact failure; later runs then go
 * straight to a native-rate context + a worklet that converts to 16 kHz. */
let needsNativeRate = false;

function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = needsNativeRate ? new AudioContext() : new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((error: unknown) => {
			workletModule = null;
			throw error;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

/** FORK (Firefox sample rate): close and forget the shared context and its module memo. */
function dropAudioGraph(): void {
	const ctx = sharedCtx;
	sharedCtx = null;
	workletModule = null;
	try {
		void Promise.resolve(ctx?.close()).catch(() => {});
	} catch {}
}

/** FORK (Firefox sample rate): the one failure that means "this browser can't do a 16 kHz graph". */
function isGraphRateError(e: unknown): boolean {
	return typeof DOMException !== "undefined" && e instanceof DOMException && e.name === "NotSupportedError";
}

/** Test-only: start from a clean app-lifetime graph. */
export function __resetAudioGraphForTests(): void {
	dropAudioGraph();
	needsNativeRate = false;
}

export function rmsToMeter(rms: number): number {
	if (rms <= 0) return 0;
	const db = 20 * Math.log10(rms);
	return Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
}

let questionTarget: ((text: string) => void | Promise<void>) | null = null;
let composerTarget: ((text: string) => void) | null = null;

/** File references use the same default destination as dictation. */
export function appendToPrimaryInput(text: string): boolean {
	const target = questionTarget ?? composerTarget;
	if (!target) return false;
	target(text);
	return true;
}
let dictationFinisher: (() => Promise<void>) | null = null;
export function finishDictation(): Promise<void> {
	return dictationFinisher ? dictationFinisher() : Promise.resolve();
}
export function joinDictation(current: string, final: string): string {
	return current ? current.replace(/\s+$/, "") + " " + final : final;
}
export function usePluginQuestionDictationTarget(append: (text: string) => void | Promise<void>, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => {
			if (questionTarget === append) {
				if (recordingTarget === append) cancelGlobalDictation();
				questionTarget = null;
			}
		};
	}, [append, claimed]);
}
export function useDictationTarget(append: (text: string) => void, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => { if (questionTarget === append) questionTarget = null; };
	}, [append, claimed]);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";
export interface DictationDestination { id: string; append: (text: string) => void | Promise<void> }
export type Dictation = {
	phase: DictationPhase;
	destinationId: string;
	blocked?: boolean;
	toggleFor: (destination: DictationDestination) => void;
	finishFor: (destinationId: string) => Promise<void>;
	error: string | null;
	/** Settings destination for missing setup, not a transport failure. */
	setupRow?: string | null;
	levelRef: { current: number };
	active: boolean;
	toggle: () => void;
	stop: () => void;
	/** Wait for the final transcript to reach its original destination. */
	finish: () => Promise<void>;
	cancel: () => void;
	clearError: () => void;
};

export function useDictation({ append, destination = "primary", disabled = false }: {
	append: (text: string) => void;
	destination?: "primary" | "explicit";
	disabled?: boolean;
}): Dictation {
	const primary = destination === "primary";
	const owner = useRef(Symbol("dictation")).current;
	const { confirmRecordingConfig, selectedEngine } = useDictationLanguage();
	const [phase, setPhaseState] = useState<DictationPhase>("idle");
	const phaseRef = useRef<DictationPhase>("idle");
	const setPhase = useCallback((next: DictationPhase) => { phaseRef.current = next; setPhaseState(next); }, []);
	const [destinationId, setDestinationId] = useState("main");
	const destinationRef = useRef<DictationDestination | null>(null);
	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;
	const [error, setError] = useState<string | null>(null);
	const [setupRow, setSetupRow] = useState<string | null>(null);
	const levelRef = useRef(0);
	const appendRef = useRef(append);
	appendRef.current = append;
	useEffect(() => {
		if (!primary) return;
		const target = (text: string) => appendRef.current(text);
		composerTarget = target;
		return () => { if (composerTarget === target) composerTarget = null; };
	}, [primary]);

	const controllerRef = useRef<AbortController | null>(null);
	const sessionRef = useRef<DictationSession | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	const flushRef = useRef<(() => void) | null>(null);
	const captureFailureRef = useRef<{ error: Error } | undefined>(undefined);
	const genRef = useRef(0);
	const waitersRef = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);
	const appendFailureRef = useRef<{ error: unknown } | null>(null);
	const appendPendingRef = useRef(false);
	const selectedRef = useRef(selectedEngine);
	selectedRef.current = selectedEngine;
	/* FORK (dictation after the app was away): the run's capture watchers (track,
	 * engine and page listeners plus the grace timer; the function removes them),
	 * the engine the run's graph is connected to, the silent-engine check's
	 * timer, and whether session.connect() has started for this run. */
	const captureWatchRef = useRef<(() => void) | null>(null);
	const runCtxRef = useRef<AudioContext | null>(null);
	const silentNetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const sessionConnectedRef = useRef(false);
	const disarmCapture = useCallback(() => {
		captureWatchRef.current?.();
		captureWatchRef.current = null;
		runCtxRef.current = null;
		if (silentNetRef.current) {
			clearTimeout(silentNetRef.current);
			silentNetRef.current = null;
		}
	}, []);
	// Warm only the selected streaming engine, not every mounted input.
	useEffect(() => { if (selectedEngine === "deepgram") warmDeepgram(); }, [selectedEngine]);
	useEffect(() => { if (phaseRef.current === "idle") { setError(null); setSetupRow(null); } }, [selectedEngine]);

	const stopMic = useCallback(() => {
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
	}, []);

	/** Tear down once; preserve finalized streaming words even on failure. */
	const cleanup = useCallback((text = "", failure?: { error: unknown }, warmNext = true) => {
		const endGen = ++genRef.current;
		const wasOwner = recordingOwner === owner;
		sessionConnectedRef.current = false;
		disarmCapture(); // FORK (dictation after the app was away)
		controllerRef.current?.abort(); controllerRef.current = null;
		sessionRef.current?.cancel(); sessionRef.current = null;
		flushRef.current?.(); flushRef.current = null;
		captureFailureRef.current = undefined;
		stopMic();
		workletRef.current?.disconnect(); workletRef.current = null;
		let appended: unknown;
		let deliveryFailure = appendPendingRef.current;
		if (deliveryFailure) failure = { error: new DOMException("Dictation transcript delivery canceled", "AbortError") };
		appendPendingRef.current = false;
		if (text && !deliveryFailure) {
			try { appended = (destinationRef.current?.append ?? appendRef.current)(text); }
			catch (error) { failure = { error }; deliveryFailure = true; }
		}
		const complete = (failed?: { error: unknown }) => {
			if (endGen !== genRef.current) return;
			appendPendingRef.current = false;
			appendFailureRef.current = deliveryFailure && failed ? failed : null;
			if (failed) {
				if (failed.error instanceof DictationSetupError) setSetupRow("dictation");
				setError(failed.error instanceof Error ? failed.error.message : "Dictation failed");
			}
			if (recordingOwner === owner) {
				recordingOwner = null; recordingTarget = null; setDictationActive(false);
			}
			setPhase("idle");
			for (const waiter of waitersRef.current.splice(0)) {
				if (failed) waiter.reject(failed.error); else waiter.resolve();
			}
			if (warmNext && wasOwner && selectedRef.current === "deepgram") warmDeepgram();
		};
		if (appended && typeof (appended as PromiseLike<unknown>).then === "function") {
			appendPendingRef.current = true;
			setPhase("stopping");
			void Promise.resolve(appended).then(() => complete(failure), (error: unknown) => { deliveryFailure = true; complete({ error }); });
		} else complete(failure);
	}, [disarmCapture, owner, setPhase, stopMic]);

	const stop = useCallback(() => {
		if (phaseRef.current !== "recording" && phaseRef.current !== "connecting") return;
		setPhase("stopping");
		disarmCapture(); // FORK (dictation after the app was away)
		const gen = genRef.current;
		const session = sessionRef.current;
		const worklet = workletRef.current;
		// A pending permission/setup with no capture graph has no audio to keep.
		if (!session || (!worklet && !sessionConnectedRef.current)) { cleanup(); return; }
		// FORK (dictation after the app was away): if Stop lands while the silent-engine
		// net is rebuilding the audio graph, the session is already live with words to keep.
		if (!worklet) { stopMic(); session.finish(); return; }
		// Ask the worklet to drain its final short frame while the source is
		// still live; stopping the track first races the flush handshake. If the
		// acknowledgement never arrives, finish the session with the audio and
		// finalized transcript already received instead of canceling it.
		let finished = false;
		const finish = (incomplete = false) => {
			if (finished) return;
			finished = true;
			flushRef.current = null;
			if (gen !== genRef.current) return;
			// Salvage the captured audio, but don't implicitly submit or leave
			// the draft when the final audio frame may not have arrived.
			if (incomplete) captureFailureRef.current = { error: new Error("Audio capture did not finish. Review the draft before continuing.") };
			stopMic();
			worklet.disconnect();
			if (workletRef.current === worklet) workletRef.current = null;
			session.finish();
		};
		if (typeof worklet.port.postMessage !== "function") { finish(); return; }
		const timer = setTimeout(() => finish(true), 1000);
		flushRef.current = () => { clearTimeout(timer); finish(); };
		try { worklet.port.postMessage({ type: "flush" }); }
		catch { clearTimeout(timer); finish(true); }
	}, [cleanup, disarmCapture, setPhase, stopMic]);

	const start = useCallback(async (destination?: DictationDestination) => {
		if (disabledRef.current || phaseRef.current !== "idle") return;
		if (recordingOwner !== null && recordingOwner !== owner) { setError(DICTATION_ACTIVE_ELSEWHERE); return; }
		const target = destination ?? { id: "main", append: primary ? questionTarget ?? appendRef.current : (text: string) => appendRef.current(text) };
		destinationRef.current = target; setDestinationId(target.id);
		recordingOwner = owner; recordingTarget = target.append; setDictationActive(true);
		setError(null); setSetupRow(null); appendFailureRef.current = null;
		sessionConnectedRef.current = false;
		setPhase("connecting");
		const gen = ++genRef.current;
		const controller = new AbortController();
		controllerRef.current = controller;
		try {
			const config = await confirmRecordingConfig();
			if (gen !== genRef.current) return;
			if (!config) throw new DictationSetupError("Choose a dictation engine in Settings.", "dictation");
			const session = await startDictationSession(config, {
				ready: () => { if (gen === genRef.current && phaseRef.current === "connecting") setPhase("recording"); },
				limit: () => { if (gen === genRef.current) stop(); },
				// FORK (dictation after the app was away): end cleanly without reconnect if capture was lost.
				captureLost: () => captureLost(streamRef.current?.getTracks() ?? [], runCtxRef.current),
			}, controller.signal);
			if (gen !== genRef.current) { session.cancel(); return; }
			sessionRef.current = session;
			void session.result.then(text => {
				if (gen === genRef.current) cleanup(text, captureFailureRef.current);
			}, error => {
				if (gen === genRef.current) cleanup(error instanceof DictationTransportError ? error.transcript : "", { error });
			});
			const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
			if (gen !== genRef.current) { for (const track of stream.getTracks()) track.stop(); return; }
			streamRef.current = stream;

			// FORK (Firefox sample rate): built by a function so a NotSupportedError
			// from the 16 kHz graph can retry once with a native-rate graph.
			/* FORK (dictation after the app was away): a kept engine that won't run
			 * (iOS leaves it "interrupted", or its resume never settles) is
			 * replaced once per run; a running engine costs nothing new. Resolves
			 * to null when the run went stale, throws DICTATION_MIC_DEAD when no
			 * engine will run. A kept engine gets the short wait (`cap`); one made
			 * in this run gets the patient one, since it may only be slow to start. */
			let replacedEngine = false;
			const runningEngine = async (kept: AudioContext, cap: number): Promise<AudioContext | null> => {
				if (engineRunning(kept)) return kept;
				await resumeWithin(kept, cap);
				if (gen !== genRef.current) return null;
				if (engineRunning(kept)) return kept;
				if (replacedEngine) throw new Error(DICTATION_MIC_DEAD);
				replacedEngine = true;
				dropAudioGraph();
				const fresh = ensureAudioGraph();
				await fresh.module;
				if (gen !== genRef.current) return null;
				if (!engineRunning(fresh.ctx)) await resumeWithin(fresh.ctx, ENGINE_LAST_CHANCE_MS);
				if (gen !== genRef.current) return null;
				if (!engineRunning(fresh.ctx)) throw new Error(DICTATION_MIC_DEAD);
				return fresh.ctx;
			};
			/* FORK (dictation after the app was away): stop as if Stop was tapped
			 * (words kept, no error) when the microphone is taken away; installed
			 * once the graph is connected, removed by disarmCapture(). */
			const watchCapture = (ctx: AudioContext) => {
				captureWatchRef.current?.();
				runCtxRef.current = ctx;
				let shownAt: number | null = null;
				let graceTimer: ReturnType<typeof setTimeout> | null = null;
				const live = () =>
					gen === genRef.current && (phaseRef.current === "connecting" || phaseRef.current === "recording");
				const lost = () => captureEvidence(streamRef.current?.getTracks() ?? [], ctx);
				const evaluate = () => {
					if (!live()) return;
					const action = lossAction(lost(), { hidden: pageHidden(), shownAt, now: Date.now() });
					if (action === "stop") stop();
					else if (action === "recheck" && !graceTimer) {
						graceTimer = setTimeout(() => {
							graceTimer = null;
							if (live() && lost()) stop();
						}, LOSS_GRACE_MS);
					}
				};
				const onVisibility = () => {
					if (!pageHidden()) shownAt = Date.now();
					evaluate();
				};
				const removals: Array<() => void> = [];
				const listen = (targetObj: unknown, types: string[], fn: () => void) => {
					const t = targetObj as { addEventListener?: unknown; removeEventListener?: unknown } | null;
					if (!t || typeof t.addEventListener !== "function" || typeof t.removeEventListener !== "function") return;
					const et = t as EventTarget;
					for (const type of types) et.addEventListener(type, fn);
					removals.push(() => {
						for (const type of types) et.removeEventListener(type, fn);
					});
				};
				for (const track of stream.getTracks()) listen(track, ["ended", "mute"], evaluate);
				listen(ctx, ["statechange"], evaluate);
				if (typeof document !== "undefined") listen(document, ["visibilitychange"], onVisibility);
				captureWatchRef.current = () => {
					for (const remove of removals) remove();
					if (graceTimer) clearTimeout(graceTimer);
					graceTimer = null;
				};
			};
			/* FORK (dictation after the app was away): a net that doesn't block the
			 * start. An engine that says it is running but neither clocks nor sends
			 * anything is replaced once per run (same stream; the session and
			 * queue are left alone); silent again, the run ends with DICTATION_MIC_DEAD.
			 * The check that would end the run waits the patient ENGINE_LAST_CHANCE_MS.
			 * Skipped where the engine has no clock (older stand-ins). */
			const armSilentNet = (ctx: AudioContext, worklet: AudioWorkletNode, heard: () => boolean) => {
				const clockAtArm = (ctx as { currentTime?: unknown }).currentTime;
				if (typeof clockAtArm !== "number") return;
				if (silentNetRef.current) clearTimeout(silentNetRef.current);
				silentNetRef.current = setTimeout(() => {
					silentNetRef.current = null;
					if (gen !== genRef.current || workletRef.current !== worklet) return;
					if (!engineSilent(heard(), clockAtArm, (ctx as { currentTime?: unknown }).currentTime)) return;
					if (replacedEngine) {
						cleanup("", { error: new Error(DICTATION_MIC_DEAD) });
						return;
					}
					replacedEngine = true;
					captureWatchRef.current?.();
					captureWatchRef.current = null;
					runCtxRef.current = null;
					try {
						sourceRef.current?.disconnect();
					} catch {}
					sourceRef.current = null;
					try {
						worklet.disconnect();
					} catch {}
					workletRef.current = null;
					dropAudioGraph();
					buildGraph().catch((e: unknown) => {
						// A run that is already stopping ends by itself, with its words and no error.
						if (gen !== genRef.current || phaseRef.current === "stopping") return;
						cleanup("", { error: new Error(captureErrorMessage(e)) });
					});
				}, replacedEngine ? ENGINE_LAST_CHANCE_MS : ENGINE_SILENT_CHECK_MS);
			};
			const buildGraph = async (): Promise<boolean> => {
				// FORK (dictation after the app was away): `keptCtx`, made to run below (was a suspended-only resume).
				const hadEngine = sharedCtx !== null;
				const { ctx: keptCtx, module } = ensureAudioGraph();
				await module;
				const ctx = await runningEngine(keptCtx, hadEngine ? ENGINE_RESUME_CAP_MS : ENGINE_LAST_CHANCE_MS);
				if (!ctx) return false;
				if (gen !== genRef.current) return false;
				// FORK (dictation after the app was away): a rebuild that outlives a tap on Stop wires nothing.
				if (phaseRef.current === "stopping") return false;

				let heard = false; // FORK (dictation after the app was away): the silent-engine net
				const worklet = needsNativeRate
					? new AudioWorkletNode(ctx, "pcm-capture", { processorOptions: { targetRate: DICTATION_SAMPLE_RATE } })
					: new AudioWorkletNode(ctx, "pcm-capture");
				workletRef.current = worklet;
				worklet.port.onmessage = (event) => {
					heard = true; // FORK (dictation after the app was away)
					if (gen !== genRef.current) return;
					const msg = event.data as { type: string; rms?: number; buffer?: Int16Array | ArrayBuffer };
					if (msg.type === "flushed") flushRef.current?.();
					else if (msg.type === "level") levelRef.current = msg.rms ?? 0;
					else if (msg.type === "audio" && msg.buffer) session.push(msg.buffer instanceof Int16Array ? msg.buffer : new Int16Array(msg.buffer));
				};
				const source = ctx.createMediaStreamSource(stream);
				sourceRef.current = source;
				source.connect(worklet); worklet.connect(ctx.destination);
				// FORK (dictation after the app was away): watch for a lost mic and a silent engine.
				watchCapture(ctx);
				armSilentNet(ctx, worklet, () => heard);
				return true;
			};
			try {
				if (!(await buildGraph())) return;
			} catch (graphError) {
				// FORK (Firefox sample rate): retry once, in this run, natively.
				if (needsNativeRate || !isGraphRateError(graphError)) throw graphError;
				if (gen !== genRef.current) return;
				try {
					sourceRef.current?.disconnect();
				} catch {}
				sourceRef.current = null;
				try {
					workletRef.current?.disconnect();
				} catch {}
				workletRef.current = null;
				dropAudioGraph();
				needsNativeRate = true;
				if (!(await buildGraph())) return;
			}
			sessionConnectedRef.current = true;
			session.connect();
		} catch (error) {
			if (gen !== genRef.current) return;
			if (error instanceof DictationSetupError) {
				// The next click opens the engine chooser, just as a keyless
				// Deepgram recording previously opened the key row.
				cleanup("", { error }, false);
				return;
			}
			const message = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")
				? "Microphone permission denied" : error instanceof Error ? error.message : "Dictation unavailable";
			cleanup("", { error: new Error(message) });
		}
	}, [confirmRecordingConfig, cleanup, owner, primary, setPhase, stop]);

	const cancel = useCallback(() => { if (phaseRef.current !== "idle") cleanup(); }, [cleanup]);
	const finishCurrent = useCallback((): Promise<void> => new Promise((resolve, reject) => {
		if (phaseRef.current === "idle") {
			if (appendFailureRef.current) reject(appendFailureRef.current.error); else resolve();
			return;
		}
		waitersRef.current.push({ resolve, reject });
		if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}), [stop]);
	const finishFor = useCallback((id: string) => destinationRef.current?.id === id ? finishCurrent() : Promise.resolve(), [finishCurrent]);
	const finish = useCallback(() => finishFor("main"), [finishFor]);
	useEffect(() => {
		if (!primary) return;
		dictationFinisher = finish;
		return () => { if (dictationFinisher === finish) dictationFinisher = null; };
	}, [finish, primary]);
	const toggleFor = useCallback((destination?: DictationDestination) => {
		if (phaseRef.current === "idle") void start(destination);
		else if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}, [start, stop]);
	const toggle = useCallback(() => toggleFor(), [toggleFor]);
	useEffect(() => () => cleanup("", undefined, false), [cleanup]);
	useEffect(() => registerController(owner, { primary, toggle, cancel }), [owner, primary, toggle, cancel]);
	return { phase, destinationId, toggleFor, finishFor, error, setupRow, levelRef, active: phase !== "idle", toggle, stop, finish, cancel, clearError: () => { setError(null); setSetupRow(null); } };
}

/** The meter is the only live recording feedback. */
export function DictationBar({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
	const { phase, error, levelRef, toggle, active, clearError, blocked, setupRow } = dictation;
	const { open: openSettings } = useSettingsDialog();
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(() => setLevels(ring => [...ring.slice(1), rmsToMeter(levelRef.current)]), METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);
	useLayoutEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => setCellCount(Math.max(1, Math.min(METER_CELLS, Math.floor(el.clientWidth / 4))));
		fit();
		const ro = new ResizeObserver(fit); ro.observe(el);
		return () => ro.disconnect();
	}, [active]);
	if (!active) {
		return <Hint label={error ?? "Dictate"} action={error ? undefined : "toggle-dictation"} side="top">
			<button type="button" onClick={() => {
				if (row) { clearError(); openSettings("keys", row); } else toggle();
			}} disabled={disabled || blocked} aria-label={error ? `Dictation failed: ${error}` : "Dictate"}
				data-testid="dictation-toggle" data-dictation-error={error ? "" : undefined}
				className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground/70 shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground">
				<MicIcon aria-hidden className="size-3.5 shrink-0" />
				<span className="lh-dictate-label max-w-full truncate">
					<span className={error ? "lh-dictate-error" : undefined}>{error ?? "Dictate"}</span>
					{error && <span className="lh-dictate-retry hidden">Dictate</span>}
				</span>
			</button>
		</Hint>;
	}
	return <div className="flex w-full min-w-0 items-center gap-2" data-testid="dictation-bar">
		<Hint label="Stop dictation (Esc)" side="top">
			<button type="button" onClick={toggle} disabled={phase === "stopping"} aria-label="Stop dictation" data-testid="dictation-toggle"
				className="lh-dictation-stop flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20">
				{phase === "stopping" ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <>
					<MicIcon aria-hidden className="lh-dictation-stop-mic size-3.5" />
					<SquareIcon aria-hidden className="lh-dictation-stop-square hidden size-3.5" fill="currentColor" />
				</>}
				<span className="lh-dictation-stop-label">Stop</span>
			</button>
		</Hint>
		<span className="lh-dictation-recording-dot size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
		<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
			{levels.slice(-cellCount).map((v, i) => <span key={i} className="min-w-0 flex-1 rounded-full bg-foreground/40" style={{ height: `${2 + Math.round(v * 14)}px` }} />)}
		</div>
	</div>;
}
