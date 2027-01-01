/**
 * FORK (multi-session topics): read-only server-side derivation of topic views
 * and compact learning records using the store's bounded file-stamp cache.
 */

import type { ChatRecord, ChatSummary } from "../core/contracts/chat.ts";
import type { PlanTree } from "../core/contracts/plan.ts";
import type { TopicMeta } from "../core/contracts/topic.ts";
import type { ChatStore } from "../core/ports.ts";
import type { SourceFolder } from "../core/source-organization.ts";
import { buildTopicLearningRecord, type TopicLearningRecord } from "../core/topic-learning.ts";
import type { TopicView } from "../core/topic-navigation.ts";
import {
	buildTopicLearningCacheEntry,
	deriveTopicView,
	type TopicLearningCacheEntry,
} from "../core/topic-view.ts";

function readCacheEntry(chatStore: ChatStore, chatId: string, carriedPlan?: PlanTree): TopicLearningCacheEntry | null {
	if (chatStore.getTopicLearningEntry) {
		return chatStore.getTopicLearningEntry(chatId, carriedPlan);
	}
	const record = chatStore.getChat(chatId);
	return record ? buildTopicLearningCacheEntry(carriedPlan ? { ...record, tree: carriedPlan } : record) : null;
}

/** Return the compact learning record for `chatId` (using `known` directly when
 *  its ID matches, otherwise the store's stat-cached internal entry). */
export function topicLearningRecord(
	chatStore: ChatStore,
	chatId: string,
	known?: ChatRecord,
	carriedPlan?: PlanTree,
): TopicLearningRecord | null {
	if (known && known.id === chatId) {
		return buildTopicLearningRecord(carriedPlan ? { ...known, tree: carriedPlan } : known);
	}
	const entry = readCacheEntry(chatStore, chatId, carriedPlan);
	return entry ? entry.record : null;
}

/** Resolve the read-only effective `TopicView` for `folder` against `chatStore`,
 *  reusing `summaries` (or calling `chatStore.listChats()` once) and `known` to
 *  avoid redundant full-record reads. Returns `null` when `folder` has no topic. */
export function resolveTopicView(
	folder: SourceFolder,
	chatStore: ChatStore,
	known?: ChatRecord,
	summaries?: readonly ChatSummary[],
): TopicView | null {
	return resolveTopicEvidence(folder, chatStore, known, summaries)?.view ?? null;
}

/** Keep the compact inputs available to the caller for this operation only.
 * The public projection deliberately excludes the records and their contents. */
export function resolveTopicEvidence(
	folder: SourceFolder,
	chatStore: ChatStore,
	known?: ChatRecord,
	summaries?: readonly ChatSummary[],
) {
	if (!folder.topic) return null;
	const topicFolder = folder as SourceFolder & { topic: TopicMeta };
	const units = new Set(folder.topic.tree.nodes.map(node => node.id));
	const assigned = Object.entries(folder.topic.unitSessions).filter(([unitId, id]) => units.has(unitId) && id);
	const needed = new Set(assigned.map(([, id]) => id));
	const index = new Map<string, ChatSummary>();
	for (const summary of summaries ?? chatStore.listChats(undefined, known?.id)) {
		if (summary.topicFolderId === folder.id && summary.topicUnitId && units.has(summary.topicUnitId) && summary.kind !== "practice") {
			needed.add(summary.id);
		}
		if (needed.has(summary.id)) index.set(summary.id, summary);
	}
	if (known?.topicLink?.folderId === folder.id && known.topicLink.unitId && units.has(known.topicLink.unitId)) needed.add(known.id);

	const candidates: TopicLearningCacheEntry[] = [];
	const lessons = new Map<string, TopicLearningRecord>();
	const mismatched = new Set<string>();
	const unavailableUnitIds = new Set<string>();
	const missingCandidates = new Set<string>();
	for (const id of needed) {
		const item = known?.id === id ? buildTopicLearningCacheEntry(known)
			: index.get(id)?.kind === "practice" ? null : readCacheEntry(chatStore, id);
		if (!item) {
			// A matching summary still protects this unit while its evidence is
			// unreadable, even when another map write lost its assignment.
			const summary = index.get(id);
			if (summary?.topicFolderId === folder.id && summary.topicUnitId && summary.kind !== "practice") {
				missingCandidates.add(summary.topicUnitId);
			}
			continue;
		}
		const rec = item.record;
		if (item.isPractice || rec.folderId !== folder.id || !rec.unitId || !units.has(rec.unitId)) {
			mismatched.add(id);
			continue;
		}
		candidates.push(item);
		lessons.set(id, rec);
	}

	const mismatchedAssignedUnitIds = new Set<string>();
	for (const { record } of candidates) missingCandidates.delete(record.unitId!);
	for (const id of missingCandidates) unavailableUnitIds.add(id);
	for (const [unit, id] of assigned) {
		const lesson = lessons.get(id);
		if (lesson?.unitId === unit) continue;
		const summary = index.get(id);
		if (lesson || mismatched.has(id) || summary?.kind === "practice" ||
			(summary?.topicFolderId && summary.topicFolderId !== folder.id) ||
			(summary?.topicUnitId && summary.topicUnitId !== unit)) {
			mismatchedAssignedUnitIds.add(unit);
		} else {
			// A file that could not be read must never be treated as deleted.
			unavailableUnitIds.add(unit);
		}
	}
	const view = deriveTopicView({ folder: topicFolder, candidates, unavailableUnitIds, mismatchedAssignedUnitIds });
	return { view, lessons };
}
