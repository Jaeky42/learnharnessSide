// FORK (multi-session topics): carry exactly one explicit Start click through
// client navigation. Neither a URL alone nor a page load can trigger teaching.
import { randomHex } from "@/src/core";

let pending: { chatId: string; prompt: string; token: string } | undefined;

export function topicDestination(chatId: string, prompt?: string): string {
	const path = "/chat/" + encodeURIComponent(chatId);
	pending = prompt ? { chatId, prompt, token: randomHex(12) } : undefined;
	return pending ? path + "?topicStart=" + pending.token : path;
}

export function takeTopicOpening(chatId: string, search: string): string | undefined {
	const token = new URLSearchParams(search).get("topicStart");
	if (!pending || pending.chatId !== chatId || pending.token !== token) return;
	const { prompt } = pending;
	pending = undefined;
	return prompt;
}
