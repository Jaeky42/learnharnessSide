/**
 * FORK (voice debug): temporary, to be removed once voice works on the owner's server.
 *
 * The voice view's hidden readout: what the ear did with each utterance (the
 * numbers and names of VoiceTrace, never a word the learner, the teacher or
 * the question said) and, for a sentence that went to the interpreter, what
 * the server's models answered. Built because on the owner's iPhone, in the
 * home-screen app, there is nothing to open the dev tools with. The tone and
 * size follow components/phone/keyboard-debug.ts: terse, lower-case, no
 * sentences, for the developer; not product wording.
 *
 * Three taps on the voice view's status line within 1.5 seconds switch it on,
 * three more off. The view keeps the last 60 events in memory from the moment
 * it opens, so the learner can speak first and look afterwards. Nothing is
 * stored anywhere.
 */

import type { DiagStep, VoiceTrace } from "./voice-ear";

/** How many events are kept. */
export const VOICE_TRACE_KEEP = 60;
/** Three taps within this long switch the readout. */
export const VOICE_DEBUG_TAPS = 3;
export const VOICE_DEBUG_TAP_WINDOW_MS = 1500;

/** The tail of `taps` (tap times, ms) with `now` added, and whether the last three came within the window. */
export function noteDebugTap(taps: readonly number[], now: number): { taps: number[]; fire: boolean } {
	const next = [...taps.filter((at) => now - at <= VOICE_DEBUG_TAP_WINDOW_MS), now].slice(-VOICE_DEBUG_TAPS);
	const fire = next.length === VOICE_DEBUG_TAPS && now - next[0]! <= VOICE_DEBUG_TAP_WINDOW_MS;
	return { taps: fire ? [] : next, fire };
}

const diagLine = (steps: readonly DiagStep[]): string => steps.map((s) => `${s.by} ${s.what} ${s.ms}ms`).join(" > ");

/** One event as one compact line. */
export function formatVoiceTrace(event: VoiceTrace): string {
	if (event.t === "dlg") {
		// A delegation: its own number first, then the utterance it is bound to.
		const head = `dlg #${event.d}`;
		const on = event.n ? `#${event.n}` : event.to ?? "-";
		switch (event.step) {
			case "claim": return `${head} claim`;
			case "held": return `${head} held ->${on}`;
			case "bound": return `${head} ->${on}`;
			case "tutor": return `${head} tutor`;
			case "closed": return `${head} closed (${event.why ?? "-"})`;
		}
	}
	const head = `#${event.n} ${event.t}`;
	switch (event.t) {
		case "heard": return `${head} ${event.words}w ${event.settle} ${event.mode}`;
		case "dropped": return `${head} ${event.why}`;
		case "rule": return [head, event.rule, ...(event.letters?.length ? [event.letters.join("")] : []), ...(event.confidence != null ? [String(event.confidence)] : [])].join(" ");
		case "box": return `${head} ${event.op}`;
		case "asked": return `${head} ${event.mode}`;
		case "reading": {
			const parts = [event.status !== undefined ? String(event.status) : event.how ?? "-"];
			parts.push(event.code ?? event.kind);
			if (event.letters?.length) parts.push(event.letters.join(""));
			if (event.confidence != null) parts.push(String(event.confidence));
			if (event.reason) parts.push("+reason");
			if (event.failure && event.failure !== event.code) parts.push(event.failure);
			if (event.unread) parts.push("unread");
			parts.push(`${event.ms}ms`);
			return `${head} ${parts.join(" ")}${event.diag?.length ? ` | ${diagLine(event.diag)}` : ""}`;
		}
		case "net": return `${head} ${event.net} ${event.result ?? "-"}`;
		case "did": {
			const what = [event.did, ...(event.detail ? [event.detail] : [])].join(" ");
			return `${head} ${what}${event.note ? `${event.detail ? "," : ""} ${event.note}` : ""}`;
		}
		case "send": return `${head} ${event.step}`;
	}
}

/** The last VOICE_TRACE_KEEP events, in memory only; a new array at each change so a store can read it. */
export class VoiceTraceLog {
	private events: readonly VoiceTrace[] = [];
	private readonly listeners = new Set<() => void>();

	push = (event: VoiceTrace): void => {
		this.events = [...this.events, event].slice(-VOICE_TRACE_KEEP);
		for (const listener of [...this.listeners]) listener();
	};

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};

	snapshot = (): readonly VoiceTrace[] => this.events;
}

/** What the server's `diag` held, if it is the shape it should be (at most 3 steps of strings and a number), else nothing. */
export function readDiag(value: unknown): DiagStep[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const steps: DiagStep[] = [];
	for (const item of value.slice(0, 3)) {
		const step = item as { by?: unknown; what?: unknown; ms?: unknown } | null;
		if (!step || typeof step.by !== "string" || typeof step.what !== "string" || typeof step.ms !== "number") continue;
		steps.push({ by: step.by.slice(0, 80), what: step.what.slice(0, 120), ms: Math.round(step.ms) });
	}
	return steps.length ? steps : undefined;
}

/** The readout's first line: the call's state in one line (no words). */
export function formatVoiceDebugHeader(state: { phase: string; model: string; voice: string; noInterrupt: boolean; question: "quiz" | "ask" | "words" | "none" }): string {
	return `${state.phase} ${state.model} ${state.voice} ni:${state.noInterrupt ? "on" : "off"} q:${state.question}`;
}
