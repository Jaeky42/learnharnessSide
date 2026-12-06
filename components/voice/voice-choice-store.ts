/**
 * FORK (voice, Phase 3 of docs/fork/plans/voice-session-plan.md): the voice
 * and the GPT-Live version the learner picked in the voice view. Per device:
 * kept in this browser's local storage and nowhere else (nothing is synced
 * or stored on the server). It holds no words of the learner's, so it stays
 * at sign-out (components/settings/sign-out-storage.ts).
 *
 * Read only when the voice view opens, and defensively: a private window
 * throws, and a value that isn't one of the lists (a stale or edited one)
 * reads as the default.
 */

import {
	isLiveModel,
	isLiveVoice,
	LIVE_DEFAULT_MODEL,
	LIVE_DEFAULT_VOICE,
	type LiveModel,
	type LiveVoice,
} from "@/src/core";

export const VOICE_VOICE_KEY = "lh:voice:voice";
export const VOICE_MODEL_KEY = "lh:voice:model";

export interface VoiceChoice {
	voice: LiveVoice;
	model: LiveModel;
}

export const DEFAULT_VOICE_CHOICE: VoiceChoice = { voice: LIVE_DEFAULT_VOICE, model: LIVE_DEFAULT_MODEL };

function store(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

function read(key: string): string | null {
	try {
		return store()?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

/** The saved choice; a missing, unreadable or unknown value is the default. */
export function readVoiceChoice(): VoiceChoice {
	const voice = read(VOICE_VOICE_KEY);
	const model = read(VOICE_MODEL_KEY);
	return {
		voice: isLiveVoice(voice) ? voice : LIVE_DEFAULT_VOICE,
		model: isLiveModel(model) ? model : LIVE_DEFAULT_MODEL,
	};
}

/** Remember a choice; a browser that won't store it just forgets it. */
export function writeVoiceChoice(choice: VoiceChoice): void {
	try {
		const s = store();
		s?.setItem(VOICE_VOICE_KEY, choice.voice);
		s?.setItem(VOICE_MODEL_KEY, choice.model);
	} catch { /* blocked or full: the choice lasts for this view only */ }
}

/**
 * The "Don't interrupt" mode (decision 21), per device, off by default: the
 * same store, the same rules (no words of the learner's; it stays at sign-out).
 */
export const VOICE_NO_INTERRUPT_KEY = "lh:voice:no-interrupt";

/** Whether the mode was left on; anything but "on" (or an unreadable store) reads as off. */
export function readNoInterrupt(): boolean {
	return read(VOICE_NO_INTERRUPT_KEY) === "on";
}

/** Remember the mode; a browser that won't store it just forgets it. */
export function writeNoInterrupt(on: boolean): void {
	try {
		const s = store();
		if (on) s?.setItem(VOICE_NO_INTERRUPT_KEY, "on");
		else s?.removeItem(VOICE_NO_INTERRUPT_KEY);
	} catch { /* blocked or full: the mode lasts for this view only */ }
}
