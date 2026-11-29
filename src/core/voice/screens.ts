/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): every word
 * the voice view and the talk control put on screen, in one place.
 *
 * APPROVED BY THE OWNER ("i approve them", after the Phase 1 review page):
 * change a word only with the owner's approval. Where the same thing is
 * said, the trial's words are reused (src/core/voice/live.ts and
 * src/server/voice-trial.ts). Pure, browser-safe.
 */

import { VOICE_TRIAL_TEXT } from "./live.ts";

/** The talk control in the lesson's top bar: its tooltip and its label for screen readers. */
export const VOICE_TALK_LABEL = "Talk through the lesson";

/** The voice view's buttons. */
export const VOICE_BUTTON = {
	backToText: "Back to text",
	end: "End",
	mute: "Mute",
	unmute: "Unmute",
	/** Shown while the call is paused after silence: a tap wakes it. */
	carryOn: "Carry on",
} as const;

/** The voice view's one status line. */
export const VOICE_STATUS = {
	microphone: "Asking for the microphone…",
	connecting: "Connecting…",
	listening: "Listening",
	muted: "Microphone off",
	paused: "Paused. Speak or tap Carry on.",
	ended: "Call ended.",
} as const;

/** How a call that ended or failed ended. The trial's words where the same thing is said. */
export const VOICE_FAILURE = {
	/** The trial's sentence (src/server/voice-trial.ts, VOICE_TRIAL_NO_KEY_MESSAGE). */
	noKey: VOICE_TRIAL_TEXT.noKey,
	/** The trial's sentence. */
	microphone: VOICE_TRIAL_TEXT.micRefused,
	/** The trial's sentence. */
	callFailed: VOICE_TRIAL_TEXT.callFailed,
	/** The trial's sentence. */
	callDropped: VOICE_TRIAL_TEXT.callDropped,
	timeLimit: "The call ended after 2 hours.",
	pausedLimit: "The call ended after 10 minutes paused.",
	closed: "The voice ended the call.",
	tooMany: "Too many voice calls are open on this server. End one, or wait a few minutes.",
} as const;

/** In the voice view, where the lesson shows something only the text view can (rule 5). */
export const VOICE_NEEDS_TEXT_VIEW = "This one needs the text view.";

/** Labels of the voice view's regions, for screen readers. */
export const VOICE_REGION = {
	view: "Voice",
	board: "Board",
	captions: "Captions",
} as const;

/**
 * Approved by the owner with Phase 3 ("Yes, with those words"); change a
 * word only with the owner's approval. The voice and model control in the
 * voice view's top row: the label is its tooltip and its label for screen
 * readers; the control itself is an icon.
 */
export const VOICE_CHOICE_LABEL = "Voice and model";

/** Approved by the owner with Phase 3; change a word only with the owner's approval. The two group headings of that control's menu. */
export const VOICE_CHOICE_GROUP = {
	voice: "Voice",
	model: "Model",
} as const;

/**
 * Approved by the owner with Phase 3 (decision 21: "Approve, build it");
 * change a word only with the owner's approval. The "Don't interrupt"
 * toggle in the voice view's bottom row: its words, tooltip and name for
 * screen readers.
 */
export const VOICE_NO_INTERRUPT_LABEL = "Don't interrupt";
