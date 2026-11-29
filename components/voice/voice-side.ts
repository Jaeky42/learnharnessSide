/**
 * FORK (voice, Phase 2 of docs/fork/plans/voice-session-plan.md): a
 * delegation's question put to upstream's side-question route, the engine the
 * Tutor window uses (`POST /api/chats/<id>/side-chats`, the body
 * components/use-side-thread.ts sends). The exchange is an ordinary side
 * conversation of the lesson's current step: it shows in the Tutor window and
 * the teacher receives it with its next turn, as for the Tutor. The answer
 * is read from the stream's final thread. A session another device holds
 * moves here first (fetchHere). Any failure or refusal answers null.
 */

import { splitForVoice } from "@/src/core";
import { fetchHere } from "@/components/cloud/session-move";

export interface SideQuestion {
	chatId: string;
	/** The lesson step the question is about (sideSegmentId of the lesson). */
	segmentId: string;
	/** That step's side conversation, when it has one. */
	threadId?: string;
	text: string;
}

type Fetch = (chatId: string, input: string, init: RequestInit) => Promise<Response>;

/** The side answer's prose, for the voice: formulas, diagrams and tables are left out (the board is the lesson's). */
export function sideAnswerProse(markdown: string): string {
	return splitForVoice(markdown, { final: true }).pieces.filter((piece) => piece.kind === "prose").map((piece) => (piece as { text: string }).text).join("\n\n");
}

/** A delegation's side question gets this long, so one stream that hangs can't hold the ones after it. */
export const VOICE_SIDE_TIMEOUT_MS = 60_000;

export async function askSideQuestion(question: SideQuestion, signal?: AbortSignal, send: Fetch = fetchHere, timeoutMs = VOICE_SIDE_TIMEOUT_MS): Promise<string | null> {
	const { chatId, segmentId, threadId, text } = question;
	// Closed before it started: nothing is sent, and the session is not moved here.
	if (signal?.aborted) return null;
	const controller = new AbortController();
	const stop = () => controller.abort();
	signal?.addEventListener("abort", stop, { once: true });
	const timer = setTimeout(stop, timeoutMs);
	try { return await ask(); }
	finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }

	async function ask(): Promise<string | null> {
		const requestId = `ask_${(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replaceAll("-", "").replace(".", "")}`;
		const body = {
			...(threadId ? { threadId } : { anchor: { messageId: segmentId, partId: `${segmentId}-t0`, blockIndex: 0, blockText: "This teaching segment and its question." } }),
			text, quotes: [], requestId,
		};
		let response: Response;
		try {
			response = await send(chatId, `/api/chats/${chatId}/side-chats`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
		} catch { return null; }
		if (!response.ok || !response.body) { await response.body?.cancel().catch(() => undefined); return null; }
		const reader = response.body.getReader();
		controller.signal.addEventListener("abort", () => { void reader.cancel().catch(() => undefined); }, { once: true });
		const decoder = new TextDecoder();
		let buffer = "";
		let answer: string | null = null;
		const line = (raw: string): boolean => {
			if (!raw.trim()) return false;
			let event: { type?: string; thread?: { messages?: Array<{ role?: string; text?: string }> } };
			try { event = JSON.parse(raw) as typeof event; } catch { return false; }
			if (event.type === "error") return true;
			if (event.type === "done") {
				const last = event.thread?.messages?.at(-1);
				answer = last?.role === "assistant" && typeof last.text === "string" && last.text.trim() ? last.text : null;
				return true;
			}
			return false;
		};
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) { buffer += decoder.decode(); if (line(buffer)) break; break; }
				buffer += decoder.decode(value, { stream: true });
				let newline: number;
				let ended = false;
				while ((newline = buffer.indexOf("\n")) >= 0) {
					if (line(buffer.slice(0, newline))) { ended = true; break; }
					buffer = buffer.slice(newline + 1);
				}
				if (ended) break;
			}
		} catch { return null; }
		finally { void reader.cancel().catch(() => undefined); }
		return controller.signal.aborted ? null : answer;
	}
}
