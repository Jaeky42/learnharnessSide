/**
 * FORK (multi-session topics): server-side Topic coordinator, non-blocking tail
 * extraction flush, unit/split session handoff service, shared private Obsidian
 * Notes home-folder wiring, and dynamic per-turn runtime prompt context.
 */

import type { ExtractionPipeline } from "../agent/subagents/extraction.ts";
import type { TopicToolCoordinator } from "../agent/tools/topic.ts";
import type {
	ChatRecord,
	PlanTree,
	TopicAdvanceRequest,
	TopicAdvanceResponse,
	TopicMeta,
	TopicPlanToolDetails,
	TopicUnitCompleteDetails,
} from "../core/contracts.ts";
import { derivedNodeStatus, derivePlanStatusesLh } from "../core/contracts/plan.ts";
import { coverageOf } from "../core/coverage.ts";
import { hasUnresolvedQuestion } from "../core/native-messages.ts";
import { isValidName } from "../core/notes.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { createTree } from "../core/plan-tree.ts";
import type { ChatStore, GraphStore, SettingsStore, SourceOrganizationStore } from "../core/ports.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";
import { extractionEnabled, resolveSettings } from "../core/settings-resolution.ts";
import { placementOf, type SourceOrganization } from "../core/source-organization.ts";
import {
	adjacentTopicUnits,
	buildPedagogicalHandoffBrief,
	buildTopicSeedMessages,
	deriveTopicUnitStatuses,
	insertSplitContinuationUnit,
	nextReadyTopicUnits,
	splitRemainingPlanTree,
	topologicalUnitOrder,
	unitOrderMap,
} from "../core/topic.ts";
import { NotesError, notesStore, type NotesStore } from "../store/notes.ts";
import { extraction as defaultExtraction } from "./chat-handler.ts";
import { stores } from "./stores.ts";
import { isTurnRunning as defaultIsTurnRunning } from "./turn-liveness.ts";

export class TopicAdvanceError extends Error {
	readonly status: 400 | 404 | 409;

	constructor(status: 400 | 404 | 409, message: string) {
		super(message);
		this.name = "TopicAdvanceError";
		this.status = status;
	}
}

export type TopicNotesPort = Pick<NotesStore, "getHome" | "setHome" | "tree" | "createFolder">;

export interface TopicServiceDeps {
	chatStore?: ChatStore;
	sourceOrganizationStore?: SourceOrganizationStore;
	graphStore?: GraphStore;
	settingsStore?: SettingsStore;
	notes?: TopicNotesPort;
	isTurnRunning?: (chatId: string) => boolean;
	extraction?: ExtractionPipeline;
	allowTailExtractionInTest?: boolean;
}

function makeFolderId(existing: ReadonlyArray<{ id: string }>): string {
	const taken = new Set(existing.map((f) => f.id));
	let id = `folder_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
	while (taken.has(id)) {
		id = `folder_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
	}
	return id;
}

function sanitizeTopicNotesFolderName(title: string): string {
	const cleaned = title
		.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+/, "")
		.replace(/[. ]+$/, "")
		.slice(0, 120)
		.replace(/[. ]+$/, "")
		.trim();
	return cleaned && isValidName(cleaned) ? cleaned : "Topic Notes";
}

function ensureSharedTopicNotesHome(chatId: string, topicTitle: string, notes: TopicNotesPort): string | null {
	try {
		const existing = notes.getHome(chatId);
		if (existing) return existing;
		const st = notes.tree().status;
		if (!st.configured || !st.available) return null;
		const safeFolderName = sanitizeTopicNotesFolderName(topicTitle);
		try {
			notes.createFolder("", safeFolderName);
		} catch (err) {
			if (!(err instanceof NotesError && err.status === 409)) throw err;
		}
		notes.setHome(chatId, safeFolderName);
		return safeFolderName;
	} catch {
		return null;
	}
}

function propagateTopicNotesHome(
	sourceChatId: string,
	nextChatId: string,
	topicTitle: string,
	notes: TopicNotesPort,
): void {
	try {
		const home = notes.getHome(sourceChatId) ?? ensureSharedTopicNotesHome(sourceChatId, topicTitle, notes);
		if (home) notes.setHome(nextChatId, home);
	} catch {
		// Best-effort: never fail session advancement if vault is unreachable.
	}
}

function inheritChatSettings(
	chatStore: ChatStore,
	settingsStore: SettingsStore,
	targetChatId: string,
	sourceRecord: ChatRecord,
): void {
	if (sourceRecord.settings) {
		chatStore.saveSettings(targetChatId, structuredClone(sourceRecord.settings));
		return;
	}
	const strong = settingsStore.readSettings()?.models?.strong;
	if (strong?.model) {
		chatStore.saveSettings(targetChatId, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		});
	}
}

/**
 * Non-blocking tail extraction flush on unit/split session transition:
 * mirrors `triggerExtraction` in `turn-service.ts`, except triggers whenever
 * `uncoveredTokens > 0` (so `< 4,096` tail prose still enters the knowledge map).
 */
export function flushTailExtraction(chatId: string, deps?: TopicServiceDeps): void {
	if (process.env.NODE_ENV === "test" && !deps?.allowTailExtractionInTest) return;
	try {
		const chatStore = deps?.chatStore ?? stores.chatStore;
		const graphStore = deps?.graphStore ?? stores.graphStore;
		const settingsStore = deps?.settingsStore ?? stores.settingsStore;
		const effective = resolveSettings(settingsStore.readSettings());
		if (!extractionEnabled(effective.graph)) return;
		const record = chatStore.getChat(chatId);
		if (!record || record.kind === "practice") return;
		const covered = coverageOf(record.messages, graphStore.readCoverage(), chatId);
		if (covered.uncoveredTokens <= 0) return;
		const pipeline = deps?.extraction ?? defaultExtraction;
		void pipeline.runExtraction(chatId).catch((err) => {
			if (err instanceof ModelsNotConfiguredError) {
				console.info(
					`[chat ${chatId}] tail extraction skipped — ${err.envelope.error} (missing: ${err.envelope.missing.join(", ")})`,
				);
				return;
			}
			if (err instanceof ProviderKeyMissingError) {
				console.info(
					`[chat ${chatId}] tail extraction skipped — ${err.envelope.error} (provider: ${err.envelope.provider})`,
				);
				return;
			}
			console.error(`[chat ${chatId}] tail extraction pipeline failed:`, err);
		});
	} catch (err) {
		console.error(`[chat ${chatId}] tail extraction trigger failed:`, err);
	}
}

export function createTopicToolCoordinator(deps?: {
	chatStore?: ChatStore;
	sourceOrganizationStore?: SourceOrganizationStore;
	notes?: TopicNotesPort;
}): TopicToolCoordinator {
	const chatStore = deps?.chatStore ?? stores.chatStore;
	const sourceOrganizationStore = deps?.sourceOrganizationStore ?? stores.sourceOrganizationStore;
	const notes = deps?.notes ?? notesStore;

	return {
		initOrUpdateTopicPlan({ chatId, title, tree }: { chatId: string; title: string; tree: PlanTree }):
			| TopicPlanToolDetails
			| { ok: false; error: string } {
			const record = chatStore.getChat(chatId);
			if (!record) return { ok: false, error: `Chat not found: ${chatId}` };
			if (record.kind === "practice") {
				return { ok: false, error: "Practice sessions cannot own a multi-session topic plan." };
			}

			const order = topologicalUnitOrder(tree);
			if (order.length === 0) {
				return { ok: false, error: "Topic plan must contain at least one unit." };
			}
			const orderMap = unitOrderMap(tree);
			const nowIso = new Date().toISOString();
			const org = sourceOrganizationStore.read();
			const nextOrg = structuredClone(org);

			const existingFolder = record.topicLink?.folderId
				? nextOrg.folders.find((f) => f.id === record.topicLink!.folderId)
				: undefined;

			let folderId: string;
			let activeUnitId: string;

			if (existingFolder) {
				folderId = existingFolder.id;
				existingFolder.name = title;
				const validUnitIds = new Set(tree.nodes.map((n) => n.id));
				const prevCompleted = existingFolder.topic?.completedUnitIds ?? [];
				const completedUnitIds = prevCompleted.filter((id) => validUnitIds.has(id));
				const unitSessions: Record<string, string> = {};
				for (const [uId, cId] of Object.entries(existingFolder.topic?.unitSessions ?? {})) {
					if (validUnitIds.has(uId)) unitSessions[uId] = cId;
				}
				activeUnitId =
					record.topicLink?.unitId && validUnitIds.has(record.topicLink.unitId)
						? record.topicLink.unitId
						: order[0]!;
				for (const [uId, cId] of Object.entries(unitSessions)) {
					if (cId === chatId && uId !== activeUnitId) delete unitSessions[uId];
				}
				unitSessions[activeUnitId] = chatId;
				existingFolder.topic = {
					tree,
					unitSessions,
					completedUnitIds,
					updatedAt: nowIso,
				};
				nextOrg.placements[chatId] = { ...placementOf(nextOrg, chatId), folderId };
				sourceOrganizationStore.write(nextOrg);

				// Keep sibling unit sessions' topological order badges aligned after a Topic map rewrite.
				for (const [uId, cId] of Object.entries(unitSessions)) {
					if (cId === chatId) continue;
					const sibling = chatStore.getChat(cId);
					const nextOrder = orderMap.get(uId);
					if (sibling?.topicLink && nextOrder !== undefined && sibling.topicLink.order !== nextOrder) {
						chatStore.saveTopicLink?.(cId, { ...sibling.topicLink, folderId, unitId: uId, order: nextOrder });
					}
				}
			} else {
				folderId = makeFolderId(nextOrg.folders);
				const rawParentId = placementOf(nextOrg, chatId)?.folderId ?? null;
				const parentId = rawParentId && nextOrg.folders.some((f) => f.id === rawParentId) ? rawParentId : null;
				activeUnitId = order[0]!;
				nextOrg.folders.push({
					id: folderId,
					name: title,
					parentId,
					createdAt: nowIso,
					topic: {
						tree,
						unitSessions: { [activeUnitId]: chatId },
						completedUnitIds: [],
						updatedAt: nowIso,
					},
				});
				nextOrg.placements[chatId] = { ...placementOf(nextOrg, chatId), folderId };
				sourceOrganizationStore.write(nextOrg);
			}

			chatStore.saveTopicLink?.(chatId, {
				...record.topicLink,
				folderId,
				unitId: activeUnitId,
				order: orderMap.get(activeUnitId) ?? 1,
			});

			ensureSharedTopicNotesHome(chatId, title, notes);

			return {
				ok: true,
				topicTitle: title,
				folderId,
				tree,
				activeUnitId,
			};
		},

		completeCurrentUnit({ chatId, summary }: { chatId: string; summary: string }):
			| TopicUnitCompleteDetails
			| { ok: false; error: string } {
			const record = chatStore.getChat(chatId);
			const folderId = record?.topicLink?.folderId;
			const unitId = record?.topicLink?.unitId;
			if (!record || !folderId || !unitId) {
				return { ok: false, error: "This session is not linked to an active multi-session topic unit." };
			}

			const org = sourceOrganizationStore.read();
			const folder = org.folders.find((f) => f.id === folderId);
			if (!folder?.topic) {
				return { ok: false, error: "Topic folder not found for this session." };
			}

			if (hasUnresolvedQuestion(record.messages)) {
				return { ok: false, error: "Resolve the open question before completing this unit." };
			}

			if (record.tree) {
				const statuses = derivePlanStatusesLh(record.tree, record.messages);
				const hasUpcoming = record.tree.nodes.some((node) => derivedNodeStatus(statuses, node.id) === "upcoming");
				if (hasUpcoming) {
					return {
						ok: false,
						error:
							"Upcoming nodes remain in this unit's plan. Teach and check them (or revise the unit plan with plan_init) before calling topic_unit_complete.",
					};
				}
			}

			const nextOrg = structuredClone(org);
			const nextFolder = nextOrg.folders.find((f) => f.id === folderId)!;
			const nextTopic = nextFolder.topic!;
			if (!nextTopic.completedUnitIds.includes(unitId)) {
				nextTopic.completedUnitIds.push(unitId);
			}
			nextTopic.updatedAt = new Date().toISOString();
			sourceOrganizationStore.write(nextOrg);

			const unitNode = nextTopic.tree.nodes.find((n) => n.id === unitId);
			const nextUnits = nextReadyTopicUnits(nextTopic, unitId);

			return {
				ok: true,
				folderId,
				topicTitle: nextFolder.name,
				completedUnitId: unitId,
				completedUnitTitle: unitNode?.title ?? unitId,
				summary,
				nextUnits,
			};
		},
	};
}

function gatherOrderedSourceRecords(
	topic: TopicMeta,
	chatStore: ChatStore,
	trailingRecord: ChatRecord,
): ChatRecord[] {
	const topo = topologicalUnitOrder(topic.tree);
	const seen = new Set<string>();
	const out: ChatRecord[] = [];
	for (const uId of topo) {
		const cId = topic.unitSessions[uId];
		if (!cId || seen.has(cId) || cId === trailingRecord.id) continue;
		const rec = chatStore.getChat(cId);
		if (rec) {
			seen.add(cId);
			out.push(rec);
		}
	}
	out.push(trailingRecord);
	return out;
}

export function advanceTopicSession(
	sourceChatId: string,
	request: TopicAdvanceRequest,
	deps?: TopicServiceDeps,
): TopicAdvanceResponse {
	const chatStore = deps?.chatStore ?? stores.chatStore;
	const sourceOrganizationStore = deps?.sourceOrganizationStore ?? stores.sourceOrganizationStore;
	const settingsStore = deps?.settingsStore ?? stores.settingsStore;
	const notes = deps?.notes ?? notesStore;
	const isTurnRunning = deps?.isTurnRunning ?? defaultIsTurnRunning;

	const sourceRecord = chatStore.getChat(sourceChatId);
	if (!sourceRecord || sourceRecord.kind === "practice") {
		throw new TopicAdvanceError(
			404,
			!sourceRecord ? "Session not found." : "Practice sessions do not support multi-session topic advancement.",
		);
	}
	if (isTurnRunning(sourceChatId)) {
		throw new TopicAdvanceError(409, "Wait for the current turn to finish before advancing to the next session.");
	}

	if (request.mode === "unit") {
		const unitId = typeof request.unitId === "string" ? request.unitId.trim() : "";
		if (!unitId) {
			throw new TopicAdvanceError(400, "A target unitId is required.");
		}
		const folderId = sourceRecord.topicLink?.folderId;
		const org = sourceOrganizationStore.read();
		const folder = folderId ? org.folders.find((f) => f.id === folderId) : undefined;
		if (!folder?.topic) {
			throw new TopicAdvanceError(400, "This session is not part of a multi-session topic.");
		}
		const targetNode = folder.topic.tree.nodes.find((n) => n.id === unitId);
		if (!targetNode) {
			throw new TopicAdvanceError(400, `Unknown topic unit "${unitId}".`);
		}

		const existingChatId = folder.topic.unitSessions[unitId];
		if (existingChatId && chatStore.getChat(existingChatId)) {
			return {
				chatId: existingChatId,
				folderId: folder.id,
				unitId,
				unitTitle: targetNode.title,
				existing: true,
			};
		}

		flushTailExtraction(sourceChatId, deps);

		const topo = topologicalUnitOrder(folder.topic.tree);
		const completedSet = new Set(folder.topic.completedUnitIds);
		const nodeById = new Map(folder.topic.tree.nodes.map((n) => [n.id, n]));
		const completedUnitTitles = topo
			.filter((id) => completedSet.has(id))
			.map((id) => nodeById.get(id)?.title ?? id);
		const upcomingUnitTitles = topo
			.filter((id) => !completedSet.has(id) && id !== unitId)
			.map((id) => nodeById.get(id)?.title ?? id);
		const sourceRecords = gatherOrderedSourceRecords(folder.topic, chatStore, sourceRecord);

		const { markdownBrief, assessment } = buildPedagogicalHandoffBrief({
			topicTitle: folder.name,
			targetUnitTitle: targetNode.title,
			targetMode: "unit",
			completedUnitTitles,
			upcomingUnitTitles,
			sourceRecords,
		});

		const orderMap = unitOrderMap(folder.topic.tree);
		const unitOrder = orderMap.get(unitId) ?? 1;
		const nextChat = chatStore.createChat(`${unitOrder}. ${targetNode.title}`);
		inheritChatSettings(chatStore, settingsStore, nextChat.id, sourceRecord);
		chatStore.saveMessages(nextChat.id, buildTopicSeedMessages({ assessment }));
		chatStore.saveTopicLink?.(nextChat.id, {
			folderId: folder.id,
			unitId,
			order: unitOrder,
			handoffBrief: markdownBrief,
			spawnMode: "unit",
			previousChatId: sourceChatId,
		});

		const nextOrg = structuredClone(org);
		const nextFolder = nextOrg.folders.find((f) => f.id === folder.id)!;
		nextFolder.topic = {
			...nextFolder.topic!,
			unitSessions: { ...nextFolder.topic!.unitSessions, [unitId]: nextChat.id },
			updatedAt: new Date().toISOString(),
		};
		nextOrg.placements[nextChat.id] = { folderId: folder.id };
		sourceOrganizationStore.write(nextOrg);

		propagateTopicNotesHome(sourceChatId, nextChat.id, folder.name, notes);

		return {
			chatId: nextChat.id,
			folderId: folder.id,
			unitId,
			unitTitle: targetNode.title,
			existing: false,
			openingPrompt: `Let's plan and begin Unit ${unitOrder}: ${targetNode.title}.`,
		};
	}

	if (request.mode === "split") {
		const split = splitRemainingPlanTree(sourceRecord.tree, sourceRecord.messages);
		if (!split) {
			throw new TopicAdvanceError(400, "There are no remaining upcoming plan nodes to split into a new session.");
		}

		flushTailExtraction(sourceChatId, deps);
		chatStore.saveTree(sourceChatId, split.keptTree);
		const updatedSourceRecord: ChatRecord = { ...sourceRecord, tree: split.keptTree };

		const org = sourceOrganizationStore.read();
		const nextOrg = structuredClone(org);
		const nowIso = new Date().toISOString();

		const existingFolder = sourceRecord.topicLink?.folderId
			? nextOrg.folders.find((f) => f.id === sourceRecord.topicLink!.folderId)
			: undefined;
		const existingCurrentUnitId = existingFolder?.topic
			? sourceRecord.topicLink?.unitId && existingFolder.topic.tree.nodes.some((n) => n.id === sourceRecord.topicLink!.unitId)
				? sourceRecord.topicLink.unitId
				: deriveTopicUnitStatuses(existingFolder.topic, sourceChatId).currentUnitId
			: null;

		let folderId: string;
		let topicTitle: string;
		let newUnitId: string;
		let newUnitTitle: string;
		let newOrder: number;
		let nextChatId: string;
		let completedUnitTitles: string[];
		let upcomingUnitTitles: string[];
		let sourceRecords: ChatRecord[];

		if (existingFolder?.topic && existingCurrentUnitId) {
			// Case B2: already inside an existing Topic folder.
			folderId = existingFolder.id;
			topicTitle = existingFolder.name;
			const currentUnitNode = existingFolder.topic.tree.nodes.find((n) => n.id === existingCurrentUnitId)!;
			const inserted = insertSplitContinuationUnit(
				existingFolder.topic,
				existingCurrentUnitId,
				currentUnitNode.title,
				"__pending__",
				nowIso,
			);
			const orderMap = unitOrderMap(inserted.topic.tree);
			newUnitId = inserted.newUnitId;
			newUnitTitle = inserted.newUnitTitle;
			newOrder = orderMap.get(newUnitId) ?? 2;

			const nextChat = chatStore.createChat(`${newOrder}. ${newUnitTitle}`);
			nextChatId = nextChat.id;
			inheritChatSettings(chatStore, settingsStore, nextChatId, sourceRecord);

			const updatedTopic: TopicMeta = {
				...inserted.topic,
				unitSessions: {
					...inserted.topic.unitSessions,
					[existingCurrentUnitId]: sourceChatId,
					[newUnitId]: nextChatId,
				},
			};
			existingFolder.topic = updatedTopic;
			nextOrg.placements[sourceChatId] = { ...placementOf(nextOrg, sourceChatId), folderId };
			nextOrg.placements[nextChatId] = { folderId };
			sourceOrganizationStore.write(nextOrg);

			// Update topological unit order stamps on existing sessions whose sequence shifted.
			for (const [uId, cId] of Object.entries(updatedTopic.unitSessions)) {
				if (cId === nextChatId) continue;
				const rec = chatStore.getChat(cId);
				const ord = orderMap.get(uId);
				if (
					rec &&
					ord !== undefined &&
					(rec.topicLink?.order !== ord || rec.topicLink?.unitId !== uId || rec.topicLink?.folderId !== folderId)
				) {
					chatStore.saveTopicLink?.(cId, { ...rec.topicLink, folderId, unitId: uId, order: ord });
				}
			}

			const topo = topologicalUnitOrder(updatedTopic.tree);
			const completedSet = new Set(updatedTopic.completedUnitIds);
			const nodeById = new Map(updatedTopic.tree.nodes.map((n) => [n.id, n]));
			completedUnitTitles = topo.filter((id) => completedSet.has(id)).map((id) => nodeById.get(id)?.title ?? id);
			upcomingUnitTitles = topo
				.filter((id) => !completedSet.has(id) && id !== newUnitId)
				.map((id) => nodeById.get(id)?.title ?? id);
			sourceRecords = gatherOrderedSourceRecords(updatedTopic, chatStore, updatedSourceRecord);
		} else {
			// Case B1: standalone session — upgrade into a 2-part Topic folder.
			topicTitle = sourceRecord.title;
			const part1Id = "part-1";
			const part2Id = "part-2";
			const part1Title = `${topicTitle} (Part 1)`;
			const part2Title = `${topicTitle} (Part 2)`;

			const nextChat = chatStore.createChat(part2Title);
			nextChatId = nextChat.id;
			inheritChatSettings(chatStore, settingsStore, nextChatId, sourceRecord);

			folderId = makeFolderId(nextOrg.folders);
			const rawParentId = placementOf(nextOrg, sourceChatId)?.folderId ?? null;
			const parentId = rawParentId && nextOrg.folders.some((f) => f.id === rawParentId) ? rawParentId : null;
			const topicTree = createTree(
				[
					{ id: part1Id, title: part1Title },
					{ id: part2Id, title: part2Title },
				],
				[{ from: part1Id, to: part2Id }],
			);
			const topicMeta: TopicMeta = {
				tree: topicTree,
				unitSessions: { [part1Id]: sourceChatId, [part2Id]: nextChatId },
				completedUnitIds: [part1Id],
				updatedAt: nowIso,
			};
			nextOrg.folders.push({
				id: folderId,
				name: topicTitle,
				parentId,
				createdAt: nowIso,
				topic: topicMeta,
			});
			nextOrg.placements[sourceChatId] = { ...placementOf(nextOrg, sourceChatId), folderId };
			nextOrg.placements[nextChatId] = { folderId };
			sourceOrganizationStore.write(nextOrg);

			chatStore.saveTopicLink?.(sourceChatId, {
				...sourceRecord.topicLink,
				folderId,
				unitId: part1Id,
				order: 1,
			});

			newUnitId = part2Id;
			newUnitTitle = part2Title;
			newOrder = 2;
			completedUnitTitles = [part1Title];
			upcomingUnitTitles = [];
			sourceRecords = [updatedSourceRecord];
		}

		const { markdownBrief, assessment } = buildPedagogicalHandoffBrief({
			topicTitle,
			targetUnitTitle: newUnitTitle,
			targetMode: "split",
			completedUnitTitles,
			upcomingUnitTitles,
			sourceRecords,
		});

		chatStore.saveTree(nextChatId, split.remainingTree);
		chatStore.saveMessages(nextChatId, buildTopicSeedMessages({ assessment, splitPlanTree: split.remainingTree }));
		chatStore.saveTopicLink?.(nextChatId, {
			folderId,
			unitId: newUnitId,
			order: newOrder,
			handoffBrief: markdownBrief,
			spawnMode: "split",
			previousChatId: sourceChatId,
		});

		propagateTopicNotesHome(sourceChatId, nextChatId, topicTitle, notes);

		const firstNodeTitle = split.remainingTree.nodes[0]!.title;
		return {
			chatId: nextChatId,
			folderId,
			unitId: newUnitId,
			unitTitle: newUnitTitle,
			existing: false,
			openingPrompt: `Continue teaching directly from the carried-over plan, starting with "${firstNodeTitle}".`,
		};
	}

	throw new TopicAdvanceError(400, 'Invalid topic advance mode. Expected "unit" or "split".');
}

export function buildTopicRuntimeInstruction(
	record: ChatRecord,
	org: SourceOrganization,
	phase: "prober" | "teacher",
): string | undefined {
	if (!record.topicLink) return undefined;

	if (phase === "prober") {
		if (!record.topicLink.multiSession) return undefined;
		return [
			"## Multi-Session Topic mode",
			"The learner explicitly requested a Multi-Session Topic spanning several focused sessions.",
			"Bracket their baseline across the broad subject efficiently without over-probing late-unit minutiae, then conclude cleanly via `probe_done` so the teacher can construct the Master Topic Map.",
		].join("\n");
	}

	// Teacher phase
	if (record.topicLink.multiSession && !record.topicLink.folderId) {
		return [
			"## Multi-Session Topic requested",
			"The learner requested a Multi-Session Topic for this subject.",
			"In your initial planning turn, call `topic_plan_init` once to define the Master Topic Map of session-sized units (3–12 units) AND call `plan_init` for Unit 1's session map (5–10 landmarks), then ask the learner to confirm before teaching begins.",
		].join("\n");
	}

	if (!record.topicLink.folderId) return undefined;

	const folder = org.folders.find((f) => f.id === record.topicLink!.folderId);
	const lines: string[] = ["## Multi-Session Topic context"];

	if (folder?.topic) {
		const topo = topologicalUnitOrder(folder.topic.tree);
		const nodeById = new Map(folder.topic.tree.nodes.map((n) => [n.id, n]));
		const unitId =
			record.topicLink.unitId ?? deriveTopicUnitStatuses(folder.topic, record.id).currentUnitId ?? topo[0];
		const adj = unitId ? adjacentTopicUnits(folder.topic, unitId) : null;
		const unitTitle = (unitId && nodeById.get(unitId)?.title) ?? record.title;
		const completedTitles = topo
			.filter((id) => folder.topic!.completedUnitIds.includes(id))
			.map((id) => nodeById.get(id)?.title ?? id);
		const nextReady = nextReadyTopicUnits(folder.topic, unitId)
			.filter((u) => u.unitId !== unitId)
			.map((u) => u.title);

		lines.push(`- Topic: ${folder.name}`);
		lines.push(
			`- Current unit: ${adj ? `${adj.index} of ${adj.total}` : (record.topicLink.order ?? 1)} — ${unitTitle}${unitId ? ` (${unitId})` : ""}`,
		);
		lines.push(`- Completed units: ${completedTitles.length > 0 ? completedTitles.join(", ") : "None yet"}`);
		lines.push(`- Next units: ${nextReady.length > 0 ? nextReady.join(", ") : "None remaining after this unit"}`);
		lines.push(
			"Once every landmark in this unit's `plan_init` map has landed and been checked (zero upcoming nodes remaining, no open question), wrap up and call `topic_unit_complete`.",
		);
	} else {
		lines.push(`- Current unit order: ${record.topicLink.order ?? 1}${record.topicLink.unitId ? ` (${record.topicLink.unitId})` : ""}`);
	}

	if (record.topicLink.spawnMode === "split" && phaseAt3Lh(record.messages) !== "teach") {
		lines.push(
			"IMPORTANT: This session is a mid-lesson split continuation whose plan_init tree is ALREADY confirmed by the learner. Do NOT re-present or ask to confirm the plan — greet briefly in 1 sentence and immediately begin teaching/checking the first node.",
		);
	}

	return lines.join("\n");
}
