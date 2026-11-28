/**
 * FORK (voice, decision 9 of docs/fork/plans/voice-session-plan.md): the note
 * to the teacher while the learner takes the lesson by voice. When the turn
 * was sent from the voice view (the page's per-turn flag), the turn's FIRST
 * model request gets the approved note as one user message at the end of
 * the converted messages, and the note is used up there: it is never in the
 * agent's state, the record, sync or the events the page receives, and no
 * later request of the run carries it. Composes with the empty-reply nudge
 * (it wraps the conversion the nudge already wraps; the nudge can only arm
 * after a reply, so the two never ride the same request).
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { VOICE_TEACHER_NOTE } from "../core/voice/lesson.ts";

export { VOICE_TEACHER_NOTE };

export function withVoiceNote(
	on: boolean,
	convert: (messages: AgentMessage[]) => Message[],
): (messages: AgentMessage[]) => Message[] {
	if (!on) return convert;
	let pending = true;
	return (messages) => {
		const converted = convert(messages);
		if (!pending) return converted;
		pending = false;
		return [...converted, { role: "user", content: [{ type: "text", text: VOICE_TEACHER_NOTE }], timestamp: Date.now() }];
	};
}
