/**
 * The session stamp the browser sees (perf round), ONE function for the full
 * GET, `?only=stamp` and the lesson page, so they can never disagree.
 *
 * It is the chat file's stat stamp plus a short digest of the four values the
 * browser adopts from a full read that are NOT in the file: turnError, plugin
 * question and problem availability, and pricing. A change in any of them
 * (a failure held in memory, a plugin switched off, prices arriving) changes
 * the stamp with no file write. coverage, turnInFlight and compacting are
 * deliberately out: the lesson screen doesn't adopt them from a full read.
 *
 * No stamp at all (null) while a plugin question is pending or a plugin problem
 * is active: the page's first read never adopted the availability values, and
 * `?only=stamp` doesn't reconcile (a full read may write at catch-up time what
 * it didn't at mount). The browser treats a non-string stamp as "unknown" and
 * does the full read, which is how those sessions always behaved.
 */

import { createHash } from "node:crypto";
import type { StoredChatRecord } from "../core/antigravity-resume.ts";
import type { SideChatThread } from "../core/contracts.ts";
import { activeProblemOf, pendingPluginQuestionOf, type LhMessage } from "../core/native-messages.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { chatStamp } from "./chats.ts";
import { getPluginHost, getPluginQuestionTypeResolver } from "./plugins.ts";
import { pluginProblemAvailabilityOf, type ProblemTypeResolver } from "./plugin-problems.ts";
import { pluginQuestionAvailabilityOf, type QuestionTypeResolver } from "./plugin-questions.ts";
import { sessionCost } from "./pricing.ts";
import { sideChats } from "./side-chat.ts";
import { stores } from "./stores.ts";
import { turnFailure } from "./turn-runs.ts";
import { publicTopicRecord } from "./topic-context.ts"; // FORK (multi-session topics)

export interface BrowserState {
	chat: StoredChatRecord;
	/** Read-only native pose projection (terminal error for an unsynchronized native continuation). */
	projectedMessages: LhMessage[];
	/** Read-only side-thread projection (terminal error for an unsynchronized native side answer). */
	projectedSideChats: SideChatThread[] | undefined;
	/** The composite stamp: file stat stamp + digest of the in-memory values below;
	 *  null while a plugin question is pending or a plugin problem is active. */
	stamp: string | null;
	pluginQuestionAvailability: ReturnType<typeof pluginQuestionAvailabilityOf>;
	pluginProblemAvailability: ReturnType<typeof pluginProblemAvailabilityOf>;
	pricing: ReturnType<typeof sessionCost>;
	turnError: string | undefined;
}

/** True while the conservative rule applies: no stamp is given. */
function stampless(messages: readonly LhMessage[]): boolean {
	return !!pendingPluginQuestionOf(messages) || !!activeProblemOf(messages)?.pluginProblem;
}

function projectedOf(chat: StoredChatRecord) {
	const projectedMessages = projectNativePoseMessages(chat);
	const projectedSideChats = chat.sideChats ? sideChats.projectThreads(chat) : undefined;
	return { projectedMessages, projectedSideChats };
}

function valuesOf(
	id: string,
	chat: StoredChatRecord,
	projectedMessages: LhMessage[],
	projectedSideChats: SideChatThread[] | undefined,
	questionResolver?: QuestionTypeResolver,
	problemResolver?: ProblemTypeResolver,
) {
	const projectedRecord = { messages: projectedMessages };
	return {
		// FORK (multi-session topics): prerequisite progress can refresh an
		// unopened seed even when the file for this session has not changed.
		...(chat.topicLink?.handoffBrief ? { topicRecap: chat.topicLink.handoffBrief } : {}),
		turnError: turnFailure(id),
		pluginQuestionAvailability: pluginQuestionAvailabilityOf(projectedRecord, questionResolver),
		pluginProblemAvailability: pluginProblemAvailabilityOf(projectedRecord, problemResolver),
		pricing: sessionCost(chat),
		// Include in-memory native continuation/side settlement overlays so
		// `?only=stamp` changes whenever one appears or clears without a file write.
		...(projectedMessages.length > chat.messages.length
			? { nativeProjected: projectedMessages.slice(chat.messages.length).map((m) => [m.id, m.role === "assistant" ? m.errorMessage : undefined]) }
			: {}),
		...(projectedSideChats && projectedSideChats.some((t, i) => t.messages.at(-1)?.error !== chat.sideChats?.[i]?.messages.at(-1)?.error)
			? { sideProjected: projectedSideChats.map((t) => [t.id, t.messages.at(-1)?.error]) }
			: {}),
	};
}

function compose(fileStamp: string | null, values: ReturnType<typeof valuesOf>): string {
	const digest = createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 16);
	return `${fileStamp ?? "none"}.${digest}`;
}

/** From a record just read (and the file stamp taken BEFORE that read): resolve
 *  the plugin types the way the full GET does, re-reading after each await
 *  (and re-taking the stamp first), and compute the projected state and stamp.
 *  Null when the session vanished. Never writes. */
export async function browserState(id: string, initial: { chat: StoredChatRecord; fileStamp: string | null }): Promise<BrowserState | null> {
	let { chat, fileStamp } = initial;
	const reread = (): boolean => {
		fileStamp = chatStamp(id);
		const next = stores.chatStore.getChat(id);
		if (!next) return false;
		chat = next;
		return true;
	};
	let questionResolver: QuestionTypeResolver | undefined;
	if (pendingPluginQuestionOf(projectNativePoseMessages(chat))) {
		try { questionResolver = await getPluginQuestionTypeResolver(); } catch { /* unavailable fallback */ }
		// No awaited plugin startup may separate this read from the response projection.
		if (!reread()) return null;
	}
	let problemResolver: ProblemTypeResolver | undefined;
	if (activeProblemOf(projectNativePoseMessages(chat))?.pluginProblem) {
		try { problemResolver = (await getPluginHost()).resolveProblemType; } catch { /* unavailable fallback */ }
		if (!reread()) return null;
	}
	chat = publicTopicRecord(chat); // FORK (multi-session topics)
	const { projectedMessages, projectedSideChats } = projectedOf(chat);
	const values = valuesOf(id, chat, projectedMessages, projectedSideChats, questionResolver, problemResolver);
	return {
		chat,
		projectedMessages,
		projectedSideChats,
		stamp: stampless(projectedMessages) ? null : compose(fileStamp, values),
		turnError: values.turnError,
		pluginQuestionAvailability: values.pluginQuestionAvailability,
		pluginProblemAvailability: values.pluginProblemAvailability,
		pricing: values.pricing,
	};
}

/** A fresh read for callers that need only the record and its stamp (`?only=stamp`,
 *  the page): stat first, then the record. Where a stamp is given it is exactly
 *  what browserState gives, and a stampless session needs no plugin resolvers. */
export async function readBrowserState(id: string): Promise<{ chat: StoredChatRecord; projectedMessages: LhMessage[]; projectedSideChats: SideChatThread[] | undefined; stamp: string | null } | null> {
	const fileStamp = chatStamp(id);
	let chat = stores.chatStore.getChat(id);
	if (!chat) return null;
	chat = publicTopicRecord(chat); // FORK (multi-session topics)
	const { projectedMessages, projectedSideChats } = projectedOf(chat);
	return {
		chat,
		projectedMessages,
		projectedSideChats,
		stamp: stampless(projectedMessages) ? null : compose(fileStamp, valuesOf(id, chat, projectedMessages, projectedSideChats)),
	};
}
