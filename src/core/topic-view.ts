/**
 * FORK (multi-session topics): pure browser-safe derivation of a read-only
 * topic view on Cloud Sync protocol 3 from the folder graph, valid chat links,
 * and compact `TopicLearningRecord` evidence.
 *
 * Pure core law: zero node builtins, network, agent, server, or store imports.
 */

import type { ChatRecord } from "./contracts/chat.ts";
import type { TopicMeta } from "./contracts/topic.ts";
import type { SourceFolder } from "./source-organization.ts";
import { topologicalUnitOrder } from "./topic.ts";
import { buildTopicLearningRecord, type TopicLearningRecord } from "./topic-learning.ts";
import type { TopicView } from "./topic-navigation.ts";
import type { TopicProgressState } from "./topic-progress.ts";

/** Internal cache payload pairing the compact learning record with minimal
 *  flags that `TopicLearningRecord` does not expose directly. */
export interface TopicLearningCacheEntry {
	record: TopicLearningRecord;
	/** True when the underlying chat record has `kind === "practice"`. */
	isPractice?: boolean;
}

export interface TopicViewInput {
	folder: SourceFolder & { topic: TopicMeta };
	/** Valid readable candidate entries; deriveTopicView strictly filters by folderId and live tree unit IDs. */
	candidates: readonly TopicLearningCacheEntry[];
	/** Unit IDs whose map-assigned chat file could not be read right now. */
	unavailableUnitIds: ReadonlySet<string>;
	/** Unit IDs whose map-assigned chat was confirmed mismatched (wrong folder/unit, unlinked, or practice). */
	mismatchedAssignedUnitIds?: ReadonlySet<string>;
}

/** Build the compact internal cache entry from a canonical `ChatRecord`. */
export function buildTopicLearningCacheEntry(record: ChatRecord): TopicLearningCacheEntry {
	const isPractice = record.kind === "practice";
	return {
		record: buildTopicLearningRecord(record),
		...(isPractice ? { isPractice: true } : {}),
	};
}

function compareCreatedAt(a: string, b: string): number {
	const aMs = Date.parse(a);
	const bMs = Date.parse(b);
	if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
		return aMs < bMs ? -1 : 1;
	}
	if (a === b) return 0;
	return a < b ? -1 : 1;
}

function pickWinningCandidate(
	candidates: readonly TopicLearningCacheEntry[],
	assignedChatId: string | undefined,
): TopicLearningCacheEntry {
	let best = candidates[0]!;
	for (let i = 1; i < candidates.length; i++) {
		const next = candidates[i]!;
		if (next.record.hasWork !== best.record.hasWork) {
			if (next.record.hasWork) best = next;
			continue;
		}
		const nextAssigned = assignedChatId !== undefined && next.record.chatId === assignedChatId;
		const bestAssigned = assignedChatId !== undefined && best.record.chatId === assignedChatId;
		if (nextAssigned !== bestAssigned) {
			if (nextAssigned) best = next;
			continue;
		}
		const timeCmp = compareCreatedAt(next.record.createdAt, best.record.createdAt);
		if (timeCmp !== 0) {
			if (timeCmp < 0) best = next;
			continue;
		}
		if (next.record.chatId < best.record.chatId) best = next;
	}
	return best;
}

function hasValidNoContraryEvidence(winner: TopicLearningCacheEntry): boolean {
	const rec = winner.record;
	return rec.hasWork && rec.planVersion !== undefined && rec.allCovered && !rec.hasOpenQuestion;
}

function cloneFolderWithTopic(
	folder: SourceFolder & { topic: TopicMeta },
	unitSessions: Record<string, string>,
	completedUnitIds: string[],
): SourceFolder & { topic: TopicMeta } {
	return {
		id: folder.id,
		name: folder.name,
		parentId: folder.parentId,
		createdAt: folder.createdAt,
		...(folder.importPath !== undefined ? { importPath: folder.importPath } : {}),
		topic: {
			tree: structuredClone(folder.topic.tree),
			unitSessions,
			completedUnitIds,
			updatedAt: folder.topic.updatedAt,
		},
	};
}

/**
 * Pure read-only derivation of a topic's effective assignments, progress states,
 * completed units, and unavailable unit IDs from live folder + chat evidence.
 *
 * - Groups strictly by `(folder.id, unitId)` for unit IDs present in `folder.topic.tree.nodes`.
 * - Ignores removed units, mismatched links, and practice chats.
 * - Uses `Object.hasOwn`, `Map`/`Set`, and `Object.fromEntries` so inherited object
 *   keys (`__proto__`, `constructor`, `toString`, etc.) can never leak or pollute.
 * - Returns a safe cloned `folder` carrying zero derived fields.
 */
export function deriveTopicView(input: TopicViewInput): TopicView {
	const { folder, candidates, unavailableUnitIds, mismatchedAssignedUnitIds } = input;
	const { topic } = folder;
	const orderedUnits = topologicalUnitOrder(topic.tree);
	const validUnitIds = new Set(orderedUnits);
	const folderCompleted = new Set(topic.completedUnitIds.filter((id) => validUnitIds.has(id)));

	// Build outgoing edge lookup for split-predecessor verification.
	const outgoingByUnit = new Map<string, Set<string>>();
	for (const edge of topic.tree.edges) {
		if (!validUnitIds.has(edge.from) || !validUnitIds.has(edge.to)) continue;
		let targets = outgoingByUnit.get(edge.from);
		if (!targets) {
			targets = new Set<string>();
			outgoingByUnit.set(edge.from, targets);
		}
		targets.add(edge.to);
	}

	// Group valid non-practice candidates by unit ID, deduplicating by chatId.
	const candidatesByUnit = new Map<string, TopicLearningCacheEntry[]>();
	const splitChildrenByPreviousChat = new Map<string, Array<{ chatId: string; unitId: string }>>();
	const seenChatByUnit = new Map<string, Set<string>>();

	for (const entry of candidates) {
		if (entry.isPractice) continue;
		const { record } = entry;
		if (record.folderId !== folder.id || !record.unitId || !validUnitIds.has(record.unitId)) continue;
		let seen = seenChatByUnit.get(record.unitId);
		if (!seen) {
			seen = new Set<string>();
			seenChatByUnit.set(record.unitId, seen);
		}
		if (seen.has(record.chatId)) continue;
		seen.add(record.chatId);

		let group = candidatesByUnit.get(record.unitId);
		if (!group) {
			group = [];
			candidatesByUnit.set(record.unitId, group);
		}
		group.push(entry);

		if (record.spawnMode === "split" && record.previousChatId) {
			let list = splitChildrenByPreviousChat.get(record.previousChatId);
			if (!list) {
				list = [];
				splitChildrenByPreviousChat.set(record.previousChatId, list);
			}
			list.push({ chatId: record.chatId, unitId: record.unitId });
		}
	}

	const sessionEntries: Array<[string, string]> = [];
	const stateEntries: Array<[string, TopicProgressState]> = [];
	const completedUnitIds: string[] = [];
	const unavailable: string[] = [];

	for (const unitId of orderedUnits) {
		const rawAssigned = Object.hasOwn(topic.unitSessions, unitId) ? topic.unitSessions[unitId] : undefined;
		const assignedChatId = typeof rawAssigned === "string" && rawAssigned.trim().length > 0 ? rawAssigned : undefined;
		const folderFlagComplete = folderCompleted.has(unitId);

		if (unavailableUnitIds.has(unitId)) {
			// Unavailable assigned file stays unknown and blocked: keep its mapping,
			// omit progress state, omit from completedUnitIds, and record unitId.
			if (assignedChatId && !mismatchedAssignedUnitIds?.has(unitId)) sessionEntries.push([unitId, assignedChatId]);
			unavailable.push(unitId);
			continue;
		}

		const group = candidatesByUnit.get(unitId);
		if (group && group.length > 0) {
			const winner = pickWinningCandidate(group, assignedChatId);
			const winnerId = winner.record.chatId;
			sessionEntries.push([unitId, winnerId]);

			const outgoing = outgoingByUnit.get(unitId);
			const splitChildren = splitChildrenByPreviousChat.get(winnerId);
			const isSplitPredecessor = Boolean(
				outgoing &&
				splitChildren?.some(
					(child) => child.chatId !== winnerId && child.unitId !== unitId && outgoing.has(child.unitId),
				),
			);

			const legacyFlagUsable = folderFlagComplete && !winner.record.completionSuperseded && (!assignedChatId || winnerId === assignedChatId);
			const complete =
				winner.record.completed ||
				((isSplitPredecessor || legacyFlagUsable) && hasValidNoContraryEvidence(winner));

			if (complete) {
				completedUnitIds.push(unitId);
				stateEntries.push([unitId, "complete"]);
			} else {
				const fallbackState: TopicProgressState =
					winner.record.state === "complete"
						? (winner.record.allCovered ? "covered" : "in-progress")
						: winner.record.state;
				stateEntries.push([unitId, fallbackState]);
			}
			continue;
		}

		if (assignedChatId !== undefined && mismatchedAssignedUnitIds?.has(unitId)) {
			// Assigned chat exists but belongs elsewhere (or is unlinked/practice): ignore it.
			stateEntries.push([unitId, "upcoming"]);
			continue;
		}

		if (assignedChatId === undefined && folderFlagComplete) {
			// Conservative compatibility: preserve legacy flag with no linked chat and no contrary evidence.
			completedUnitIds.push(unitId);
			stateEntries.push([unitId, "complete"]);
			continue;
		}

		stateEntries.push([unitId, "upcoming"]);
	}

	return {
		folder: cloneFolderWithTopic(folder, Object.fromEntries(sessionEntries), completedUnitIds),
		linkedChatIds: [...seenChatByUnit.values()].flatMap(ids => [...ids]).sort(),
		states: Object.fromEntries(stateEntries),
		unavailable,
	};
}
