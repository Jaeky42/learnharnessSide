/**
 * FORK (voice, Phase 3 of docs/fork/plans/voice-session-plan.md, decision
 * 21): the "Don't interrupt" mode's stop phrases. Pure, browser-safe.
 *
 * With the mode on, what the learner says while the voice has more to say
 * is let go unless it holds one of these phrases (components/voice/voice-ear.ts).
 * Approved by the owner; change the list only with the owner's approval (the
 * note to the voice, NO_INTERRUPT_ON_NOTE in handover.ts, names it too).
 */

/** The stop phrases, approved by the owner. */
export const VOICE_STOP_PHRASES = ["stop", "wait", "hold on", "pause", "one moment", "excuse me"] as const;

/** With a stop phrase heard, the lesson's hand-overs wait this long at most for what the learner says next. */
export const VOICE_STOP_HOLD_MS = 10_000;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Whole words only, case-insensitive: "stopped", "waiting", "paused", "waiter" are not stop phrases.
const PATTERN = new RegExp(`(?<![\\p{L}\\p{N}'’])(?:${VOICE_STOP_PHRASES.map((phrase) => phrase.split(" ").map(escape).join("\\s+")).join("|")})(?![\\p{L}\\p{N}'’])`, "giu");

/**
 * Whether the utterance holds a stop phrase, and what is left of it with the
 * phrases taken out (punctuation and spaces around them tidied; "" when
 * nothing else was said).
 */
export function findStopPhrase(text: string): { found: boolean; rest: string } {
	PATTERN.lastIndex = 0;
	if (!PATTERN.test(text)) return { found: false, rest: text };
	PATTERN.lastIndex = 0;
	const rest = text.replace(PATTERN, " ")
		.replace(/\s+([,.;:!?])/g, "$1")
		.replace(/([,;:])(?:\s*[,;:])+/g, "$1")
		.replace(/^[\s,.;:!?–—-]+/, "")
		.replace(/\s+/g, " ")
		.trim();
	return { found: true, rest: /[\p{L}\p{N}]/u.test(rest) ? rest : "" };
}
