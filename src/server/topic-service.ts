/**
 * FORK (multi-session topics): server-side Topic coordinator, non-blocking tail
 * extraction flush, unit/split session handoff service, and shared private
 * Obsidian Notes home-folder wiring.
 */

import type { ExtractionPipeline } from "../agent/subagents/extraction.ts";
import type { TopicToolCoordinator } from "../agent/tools/topic.ts";
import type {
	ChatRecord,
	ChatTopicLink,
	PlanTree,
	TopicAdvanceRequest,
	TopicAdvanceResponse,
	TopicMeta,
	TopicPlanToolDetails,
	TopicUnitCompleteDetails,
} from "../core/contracts.ts";
import { buildTopicLearningRecord } from "../core/topic-learning.ts";
import { SEND_TO_USER_TOOL, type LhMessage } from "../core/native-messages.ts";
import { readPluginQuestionMessageAnnotation } from "../core/plugin-questions.ts";
import { coverageOf } from "../core/coverage.ts";
import { createTree } from "../core/plan-tree.ts";
import type { ChatStore, GraphStore, SettingsStore, SourceOrganizationStore, TopicChatSeed } from "../core/ports.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";
import { extractionEnabled, resolveSettings } from "../core/settings-resolution.ts";
import { placementOf, type SourceFolder } from "../core/source-organization.ts";
import { topicSeedId, type TopicView } from "../core/topic-navigation.ts";
import { deriveTopicProgress } from "../core/topic-progress.ts";
import {
	buildTopicSeedMessages,
	insertSplitContinuationUnit,
	nextReadyTopicUnits,
	topologicalUnitOrder,
	topicSplitPreview,
	unitOrderMap,
} from "../core/topic.ts";
import { notesStore } from "../store/notes.ts";
import { extraction as defaultExtraction } from "./chat-handler.ts";
import { compactionInFlight } from "./compaction.ts";
import { stores } from "./stores.ts";
import { holdsSession as defaultHoldsSession, releasingSession as defaultReleasingSession } from "./sync/engine.ts";
import { topicHandoff } from "./topic-context.ts";
import { ensureTopicNotesHome, type TopicNotesPort } from "./topic-notes.ts";
import { resolveTopicEvidence, resolveTopicView } from "./topic-view.ts";
import { isTurnRunning as defaultIsTurnRunning } from "./turn-liveness.ts";
import { recordedTurnMessages } from "./turn-service.ts";

export { buildTopicRuntimeInstruction } from "./topic-context.ts";
export type { TopicNotesPort } from "./topic-notes.ts";

export class TopicAdvanceError extends Error {
	readonly status: 400 | 404 | 409;

	constructor(status: 400 | 404 | 409, message: string) {
		super(message);
		this.name = "TopicAdvanceError";
		this.status = status;
	}
}

export interface TopicServiceDeps {
	chatStore?: ChatStore;
	sourceOrganizationStore?: SourceOrganizationStore;
	graphStore?: GraphStore;
	settingsStore?: SettingsStore;
	notes?: TopicNotesPort;
	isTurnRunning?: (chatId: string) => boolean;
	holdsSession?: (chatId: string) => boolean;
	releasingSession?: (chatId: string) => boolean;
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

function resolveInheritedSettings(
	settingsStore: SettingsStore,
	sourceRecord: ChatRecord,
): ChatRecord["settings"] {
	if (sourceRecord.settings) {
		return structuredClone(sourceRecord.settings);
	}
	const strong = settingsStore.readSettings()?.models?.strong;
	if (strong?.model) {
		return {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		};
	}
	return undefined;
}

function sameSettings(a: ChatRecord["settings"], b: ChatRecord["settings"]): boolean {
	if (!a && !b) return true;
	if (!a || !b) return false;
	return (
		a.model?.provider === b.model?.provider &&
		a.model?.id === b.model?.id &&
		a.thinkingLevel === b.thinkingLevel
	);
}

function samePlanTree(a: PlanTree | undefined, b: PlanTree): boolean {
	if (!a || a.version !== b.version) return false;
	if (a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false;
	for (let i = 0; i < b.nodes.length; i++) {
		const an = a.nodes[i]!;
		const bn = b.nodes[i]!;
		if (an.id !== bn.id || an.title !== bn.title || an.summary !== bn.summary) return false;
	}
	for (let i = 0; i < b.edges.length; i++) {
		const ae = a.edges[i]!;
		const be = b.edges[i]!;
		if (ae.from !== be.from || ae.to !== be.to) return false;
	}
	return true;
}

function createDestinationChat(chatStore: ChatStore, title: string, expected: TopicChatSeed): ChatRecord {
	let chatId: string;
	if (chatStore.createTopicChat) {
		chatId = chatStore.createTopicChat(title, structuredClone(expected)).id;
	} else {
		// Older adapters commit each field separately. Verify before linking either way.
		chatId = chatStore.createChat(title).id;
		if (expected.settings) chatStore.saveSettings(chatId, structuredClone(expected.settings));
		chatStore.saveMessages(chatId, expected.messages);
		if (expected.tree) chatStore.saveTree(chatId, expected.tree);
		chatStore.saveTopicLink?.(chatId, expected.topicLink);
	}
	const dest = chatStore.getChat(chatId);
	if (!dest) {
		throw new Error(`Destination session "${chatId}" could not be verified after creation.`);
	}
	if (!sameSettings(dest.settings, expected.settings)) {
		throw new Error(`Destination session "${chatId}" settings did not match after save.`);
	}
	if (topicSeedId(dest.messages) === undefined || dest.messages.length !== expected.messages.length) {
		throw new Error(`Destination session "${chatId}" synthetic seed messages did not verify.`);
	}
	if (expected.tree && !samePlanTree(dest.tree, expected.tree)) {
		throw new Error(`Destination session "${chatId}" plan tree did not match after save.`);
	}
	const link = dest.topicLink;
	const exp = expected.topicLink;
	if (
		!link ||
		link.folderId !== exp.folderId ||
		link.unitId !== exp.unitId ||
		link.order !== exp.order ||
		link.spawnMode !== exp.spawnMode ||
		link.previousChatId !== exp.previousChatId ||
		link.handoffBrief !== exp.handoffBrief
	) {
		throw new Error(`Destination session "${chatId}" topic link did not match after save.`);
	}
	return dest;
}

function hasCompatibleTopicLink(record: ChatRecord, folderId: string, unitId: string): boolean {
	return (
		record.kind !== "practice" &&
		record.topicLink?.folderId === folderId &&
		record.topicLink?.unitId === unitId
	);
}

function unitOpeningPrompt(
	unitOrder: number,
	unitTitle: string,
	existing?: ChatRecord,
): string {
	if (existing?.topicLink?.spawnMode === "split" && existing.tree?.nodes[0]) {
		return `Continue teaching directly from the carried-over plan, starting with "${existing.tree.nodes[0].title}".`;
	}
	return `Let's plan and begin Unit ${unitOrder}: ${unitTitle}.`;
}

/**
 * Non-blocking tail extraction flush on unit/split session transition:
 * mirrors `triggerExtraction` in `turn-service.ts`, except triggers whenever
 * `uncoveredTokens > 0` (so `< 4,096` tail prose still enters the knowledge map).
 * Pass `knownRecord` to avoid re-reading the source chat from disk.
 */
export function flushTailExtraction(
	chatId: string,
	deps?: TopicServiceDeps,
	knownRecord?: ChatRecord,
): void {
	if (process.env.NODE_ENV === "test" && !deps?.allowTailExtractionInTest) return;
	try {
		const chatStore = deps?.chatStore ?? stores.chatStore;
		const graphStore = deps?.graphStore ?? stores.graphStore;
		const settingsStore = deps?.settingsStore ?? stores.settingsStore;
		const effective = resolveSettings(settingsStore.readSettings());
		if (!extractionEnabled(effective.graph)) return;
		const record = knownRecord && knownRecord.id === chatId ? knownRecord : chatStore.getChat(chatId);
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

function canWriteSession(deps: TopicServiceDeps | undefined, id: string) {
	return (deps?.holdsSession ?? defaultHoldsSession)(id) && !(deps?.releasingSession ?? defaultReleasingSession)(id);
}

// An unavailable lesson is unknown. Keep its stored flags across changes to
// other units, but never use them to unlock prerequisites while it is missing.
function topicForWrite(stored: TopicMeta, view: TopicView): TopicMeta {
	const topic = structuredClone(view.folder.topic);
	for (const id of view.unavailable) {
		if (stored.completedUnitIds.includes(id)) topic.completedUnitIds.push(id);
	}
	return topic;
}

// A streamed output tool request is not evidence that the learner received
// feedback. Require its successful result before counting it inside a turn.
function liveEvidence(messages: Parameters<typeof recordedTurnMessages>[0]) {
	const suffix = recordedTurnMessages(messages);
	const delivered = new Set(suffix.flatMap(message =>
		message.role === "toolResult" && !message.isError && message.toolName === SEND_TO_USER_TOOL ? [message.toolCallId] : []));
	return suffix.map(message => message.role === "assistant" ? {
		...message,
		// Preserve content indices so canonical lhQuestions annotations remain aligned.
		content: message.content.map(block =>
			block.type !== "toolCall" || block.name !== SEND_TO_USER_TOOL || delivered.has(block.id)
				? block
				: { type: "thinking" as const, thinking: "" }),
	} : message);
}

// A plugin question call later in the same assistant response has not run yet,
// so canonical ledger transformation can only mark it as an attempt. Any active
// registered plugin question call in this turn without a settled toolResult
// blocks premature completion until it fails validation or is posed and resolved.
function hasPendingPluginQuestionCall(
	messages: readonly LhMessage[],
	activePluginQuestionTools: readonly string[] | undefined,
): boolean {
	if (!activePluginQuestionTools || activePluginQuestionTools.length === 0) return false;
	const activeNames = new Set(activePluginQuestionTools);
	const toolResultsByCallId = new Map<string, Array<{ index: number; toolName: string }>>();
	const callOwners = new Map<string, number[]>();
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === "toolResult") {
			const list = toolResultsByCallId.get(message.toolCallId);
			if (list) list.push({ index: i, toolName: message.toolName });
			else toolResultsByCallId.set(message.toolCallId, [{ index: i, toolName: message.toolName }]);
		} else if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const block of message.content) {
				if (block.type !== "toolCall") continue;
				const owners = callOwners.get(block.id);
				if (owners) owners.push(i);
				else callOwners.set(block.id, [i]);
			}
		}
	}
	const consumed = new Set<number>();
	for (let mi = 0; mi < messages.length; mi++) {
		const message = messages[mi]!;
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		if (message.stopReason === "error" || message.stopReason === "aborted" || message.stopReason === "length") continue;
		for (let contentIndex = 0; contentIndex < message.content.length; contentIndex++) {
			const block = message.content[contentIndex]!;
			if (block.type !== "toolCall" || !activeNames.has(block.name)) continue;
			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			if (annotation.status !== "attempt" && annotation.status !== "absent") continue;
			const owners = callOwners.get(block.id);
			let nextOwner = Number.POSITIVE_INFINITY;
			if (owners) {
				for (const owner of owners) {
					if (owner > mi) { nextOwner = owner; break; }
				}
			}
			const entries = toolResultsByCallId.get(block.id);
			let matched = false;
			if (entries) {
				for (const entry of entries) {
					if (entry.index <= mi || entry.index >= nextOwner) continue;
					if (consumed.has(entry.index) || entry.toolName !== block.name) continue;
					consumed.add(entry.index);
					matched = true;
					break;
				}
			}
			if (!matched) return true;
		}
	}
	return false;
}

export function createTopicToolCoordinator(deps?: TopicServiceDeps): TopicToolCoordinator {
	const chatStore = deps?.chatStore ?? stores.chatStore;
	const sourceOrganizationStore = deps?.sourceOrganizationStore ?? stores.sourceOrganizationStore;
	const notes = deps?.notes ?? notesStore;

	return {
		initOrUpdateTopicPlan({ chatId, title, tree }: { chatId: string; title: string; tree: PlanTree }):
			| TopicPlanToolDetails
			| { ok: false; error: string } {
			const trimmedTitle = title.trim();
			if (!trimmedTitle) {
				return { ok: false, error: "Topic title must be non-empty." };
			}
			const record = chatStore.getChat(chatId);
			if (!record) return { ok: false, error: `Chat not found: ${chatId}` };
			if (record.kind === "practice") {
				return { ok: false, error: "Practice sessions cannot own a multi-session topic plan." };
			}
			if (!canWriteSession(deps, chatId)) {
				return { ok: false, error: "This session is currently held on another device." };
			}

			const order = topologicalUnitOrder(tree);
			if (order.length === 0) {
				return { ok: false, error: "Topic plan must contain at least one unit." };
			}
			const orderMap = unitOrderMap(tree);
			const nowIso = new Date().toISOString();
			const org = sourceOrganizationStore.read();

			if (record.topicLink?.unitId && !record.topicLink.folderId) {
				return { ok: false, error: "This session has an incomplete topic link (missing folderId)." };
			}

			if (record.topicLink?.folderId) {
				const folderId = record.topicLink.folderId;
				const existingRawFolder = org.folders.find((f) => f.id === folderId);
				if (!existingRawFolder?.topic) {
					return { ok: false, error: "Topic folder not found for this session; cannot revise topic map." };
				}
				const view = resolveTopicView(existingRawFolder, chatStore, record);
				if (!view) {
					return { ok: false, error: "Topic folder not found for this session; cannot revise topic map." };
				}

				const activeUnitId = record.topicLink.unitId;
				if (!activeUnitId) {
					return { ok: false, error: "This session is missing its topic unit ID and cannot revise the topic map." };
				}
				if (!view.folder.topic.tree.nodes.some((n) => n.id === activeUnitId)) {
					return {
						ok: false,
						error: `This session's unit ID ("${activeUnitId}") is no longer in the topic map.`,
					};
				}
				if (view.unavailable.includes(activeUnitId)) {
					return { ok: false, error: `Unit "${activeUnitId}" is temporarily unavailable.` };
				}
				if (view.folder.topic.unitSessions[activeUnitId] !== chatId) {
					return {
						ok: false,
						error: `Another session is currently assigned to unit "${activeUnitId}". Cannot revise this topic map from a stale session.`,
					};
				}

				// Protect every unit with an assigned chat, completion evidence, or unavailable assignment.
				const validUnitIds = new Set(tree.nodes.map((n) => n.id));
				const startedIds = new Set<string>();
				for (const node of view.folder.topic.tree.nodes) {
					const id = node.id;
					const hasSession = Object.hasOwn(view.folder.topic.unitSessions, id) && Boolean(view.folder.topic.unitSessions[id]);
					const isCompleted = view.folder.topic.completedUnitIds.includes(id);
					const isUnavailable = view.unavailable.includes(id);
					if (hasSession || isCompleted || isUnavailable || id === activeUnitId) {
						startedIds.add(id);
					}
				}
				const missingIds = [...startedIds].filter((id) => !validUnitIds.has(id));
				if (missingIds.length > 0) {
					return {
						ok: false,
						error:
							"Cannot remove started topic units from the map. Keep these unit IDs intact " +
							`(you may rename them or edit future unstarted units): ${missingIds.join(", ")}.`,
					};
				}

				// An exact title transfer is detectable even when both IDs survive.
				// Ordinary renaming, including corrections to a title, remains legal.
				const normalize = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
				for (const prior of view.folder.topic.tree.nodes) {
					if (!startedIds.has(prior.id)) continue;
					const title = normalize(prior.title);
					const renamed = tree.nodes.find(node => node.id === prior.id)!;
					if (normalize(renamed.title) !== title && tree.nodes.some(node =>
						node.id !== prior.id && normalize(node.title) === title &&
						!view.folder.topic.tree.nodes.some(old => old.id === node.id && normalize(old.title) === title))) {
						return { ok: false, error: `Keep started unit "${prior.title}" on ID "${prior.id}". Do not transfer it to another ID.` };
					}
				}
				const nextTree: PlanTree = {
					...tree,
					version: Math.max(tree.version, view.folder.topic.tree.version + 1),
				};
				const { completedUnitIds, unitSessions } = topicForWrite(existingRawFolder.topic, view);

				const nextOrg = structuredClone(org);
				const existingFolder = nextOrg.folders.find((f) => f.id === folderId)!;
				existingFolder.name = trimmedTitle;
				existingFolder.topic = {
					tree: nextTree,
					unitSessions,
					completedUnitIds,
					updatedAt: nowIso,
				};
				nextOrg.placements[chatId] = { ...placementOf(nextOrg, chatId), folderId };
				sourceOrganizationStore.write(nextOrg);

				chatStore.saveTopicLink?.(chatId, {
					...record.topicLink,
					folderId,
					unitId: activeUnitId,
					order: orderMap.get(activeUnitId) ?? 1,
				});

				// Refresh local non-held sibling order badges only; never touch remotely held siblings.
				for (const [uId, cId] of Object.entries(unitSessions)) {
					if (cId === chatId) continue;
					if (!canWriteSession(deps, cId)) continue;
					const sibling = chatStore.getChat(cId);
					const nextOrder = orderMap.get(uId);
					if (
						sibling &&
						hasCompatibleTopicLink(sibling, folderId, uId) &&
						sibling.topicLink &&
						nextOrder !== undefined &&
						sibling.topicLink.order !== nextOrder
					) {
						chatStore.saveTopicLink?.(cId, { ...sibling.topicLink, folderId, unitId: uId, order: nextOrder });
					}
				}

				ensureTopicNotesHome(notes, existingFolder, chatId, { chatStore, knownRecord: record });

				return {
					ok: true,
					topicTitle: trimmedTitle,
					folderId,
					tree: nextTree,
					activeUnitId,
				};
			}

			// Promotion / upfront initialization: no existing folderId or unitId on this session.
			const claimedByExisting = org.folders.some(
				(f) => f.topic && f.topic.tree.nodes.some((n) => f.topic!.unitSessions[n.id] === chatId),
			);
			if (claimedByExisting) {
				return {
					ok: false,
					error: "This session is already linked to a topic folder, but its topic link is missing.",
				};
			}

			const nextOrg = structuredClone(org);
			const folderId = makeFolderId(nextOrg.folders);
			const rawParentId = placementOf(nextOrg, chatId)?.folderId ?? null;
			const parentId = rawParentId && nextOrg.folders.some((f) => f.id === rawParentId) ? rawParentId : null;
			const activeUnitId = order[0]!;
			const newFolder: SourceFolder = {
				id: folderId,
				name: trimmedTitle,
				parentId,
				createdAt: nowIso,
				topic: {
					tree,
					unitSessions: { [activeUnitId]: chatId },
					completedUnitIds: [],
					updatedAt: nowIso,
				},
			};
			nextOrg.folders.push(newFolder);
			nextOrg.placements[chatId] = { ...placementOf(nextOrg, chatId), folderId };
			sourceOrganizationStore.write(nextOrg);

			chatStore.saveTopicLink?.(chatId, {
				...record.topicLink,
				folderId,
				unitId: activeUnitId,
				order: orderMap.get(activeUnitId) ?? 1,
			});

			ensureTopicNotesHome(notes, newFolder, chatId, { chatStore });

			return {
				ok: true,
				topicTitle: trimmedTitle,
				folderId,
				tree,
				activeUnitId,
			};
		},

		completeCurrentUnit({ chatId, summary, turnMessages, activePluginQuestionTools }):
			| TopicUnitCompleteDetails
			| { ok: false; error: string } {
			const trimmedSummary = summary.trim();
			if (!trimmedSummary) {
				return { ok: false, error: "Unit summary must be non-empty." };
			}
			const record = chatStore.getChat(chatId);
			const folderId = record?.topicLink?.folderId;
			const unitId = record?.topicLink?.unitId;
			if (!record || record.kind === "practice" || !folderId || !unitId) {
				return { ok: false, error: "This session is not linked to an active multi-session topic unit." };
			}
			if (!canWriteSession(deps, chatId)) {
				return { ok: false, error: "This session is currently held on another device." };
			}

			const org = sourceOrganizationStore.read();
			const folder = org.folders.find((f) => f.id === folderId);
			if (!folder?.topic) {
				return { ok: false, error: "Topic folder not found for this session." };
			}
			const view = resolveTopicView(folder, chatStore, record);
			if (!view) {
				return { ok: false, error: "Topic folder not found for this session." };
			}

			const unitNode = view.folder.topic.tree.nodes.find((n) => n.id === unitId);
			if (!unitNode) {
				return { ok: false, error: `Unit "${unitId}" is no longer in the topic map.` };
			}
			if (view.unavailable.includes(unitId)) {
				return { ok: false, error: `Unit "${unitId}" is temporarily unavailable.` };
			}
			if (view.folder.topic.unitSessions[unitId] !== chatId) {
				return {
					ok: false,
					error: `This session is not the active assigned lesson for unit "${unitId}".`,
				};
			}

			if (!record.tree || record.tree.nodes.length === 0) {
				return {
					ok: false,
					error:
						"Create this unit's lesson plan with plan_init and teach, check, and give feedback on every step before calling topic_unit_complete.",
				};
			}

			const suffix = turnMessages?.length ? liveEvidence(turnMessages) : [];
			const messages = suffix.length ? [...record.messages, ...suffix] : record.messages;
			const progress = deriveTopicProgress(record.tree, messages);
			if (progress.hasOpenQuestion || hasPendingPluginQuestionCall(suffix, activePluginQuestionTools)) {
				return { ok: false, error: "Resolve the open question before completing this unit." };
			}

			const uncovered = record.tree.nodes.filter((node) => !progress.steps.get(node.id)?.covered);
			if (!progress.allCovered || uncovered.length > 0) {
				const details = uncovered.map((node) => `${node.id} (${progress.steps.get(node.id)?.state ?? "upcoming"})`);
				return {
					ok: false,
					error:
						`Cannot complete this unit yet — uncovered steps remain: ${details.join(", ")}. ` +
						"Teach, check (predictions alone do not count), and deliver learner-facing feedback after each step's latest answer " +
						"(or revise the unit plan with plan_init) before calling topic_unit_complete.",
				};
			}

			// Settlement saves the successful tool result on this lesson. A
			// whole-folder write here would race independent edits and could
			// mark a unit complete even if the turn failed to persist.
			const nextUnits = nextReadyTopicUnits({
				...view.folder.topic, completedUnitIds: [...view.folder.topic.completedUnitIds, unitId],
			}, unitId).filter((u) => !view.unavailable.includes(u.unitId));

			return {
				ok: true,
				folderId,
				topicTitle: folder.name,
				completedUnitId: unitId,
				completedUnitTitle: unitNode.title,
				summary: trimmedSummary,
				nextUnits,
			};
		},
	};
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
	if (!canWriteSession(deps, sourceChatId)) {
		throw new TopicAdvanceError(409, "This session is currently held on another device.");
	}
	if (isTurnRunning(sourceChatId) || compactionInFlight(sourceChatId)) {
		throw new TopicAdvanceError(409, "Wait for the current turn to finish before advancing to the next session.");
	}

	if (request.mode === "unit") {
		const unitId = typeof request.unitId === "string" ? request.unitId.trim() : "";
		if (!unitId) {
			throw new TopicAdvanceError(400, "A target unitId is required.");
		}
		const folderId = sourceRecord.topicLink?.folderId;
		const org = sourceOrganizationStore.read();
		const rawFolder = folderId ? org.folders.find((f) => f.id === folderId) : undefined;
		if (!rawFolder?.topic) {
			throw new TopicAdvanceError(400, "This session is not part of a multi-session topic.");
		}
		const context = resolveTopicEvidence(rawFolder, chatStore, sourceRecord);
		if (!context) {
			throw new TopicAdvanceError(400, "This session is not part of a multi-session topic.");
		}

		const { view, lessons } = context;
		const targetNode = view.folder.topic.tree.nodes.find((n) => n.id === unitId);
		if (!targetNode) {
			throw new TopicAdvanceError(400, `Unknown topic unit "${unitId}".`);
		}
		if (view.unavailable.includes(unitId)) {
			throw new TopicAdvanceError(409, `Unit "${targetNode.title}" is temporarily unavailable.`);
		}

		const orderMap = unitOrderMap(view.folder.topic.tree);
		const unitOrder = orderMap.get(unitId) ?? 1;
		const existingChatId = Object.hasOwn(view.folder.topic.unitSessions, unitId)
			? view.folder.topic.unitSessions[unitId]
			: undefined;

		if (existingChatId) {
			const existing = existingChatId === sourceChatId ? sourceRecord : chatStore.getChat(existingChatId);
			if (!existing) {
				throw new TopicAdvanceError(409, `Unit "${targetNode.title}" is temporarily unavailable.`);
			}
			if (!hasCompatibleTopicLink(existing, view.folder.id, unitId)) {
				throw new TopicAdvanceError(
					409,
					`The assigned lesson for unit "${targetNode.title}" has an incompatible topic link.`,
				);
			}
			const untouchedSeed = topicSeedId(existing.messages) !== undefined;
			const openingPrompt =
				request.intent !== "open" && untouchedSeed && canWriteSession(deps, existing.id) &&
					!isTurnRunning(existing.id) && !compactionInFlight(existing.id)
					? unitOpeningPrompt(unitOrder, targetNode.title, existing)
					: undefined;
			return {
				chatId: existing.id,
				folderId: view.folder.id,
				unitId,
				unitTitle: targetNode.title,
				existing: true,
				...(openingPrompt ? { openingPrompt } : {}),
			};
		}

		if (request.intent === "open") {
			throw new TopicAdvanceError(409, "That lesson is no longer available. Choose Start lesson to begin a new attempt.");
		}
		const rawAssignedId = Object.hasOwn(rawFolder.topic.unitSessions, unitId)
			? rawFolder.topic.unitSessions[unitId]
			: undefined;
		if (rawAssignedId) {
			const rawTarget = rawAssignedId === sourceChatId ? sourceRecord : chatStore.getChat(rawAssignedId);
			if (!rawTarget) {
				throw new TopicAdvanceError(409, `Unit "${targetNode.title}" is temporarily unavailable.`);
			}
			if (!hasCompatibleTopicLink(rawTarget, view.folder.id, unitId)) {
				throw new TopicAdvanceError(
					409,
					`The assigned lesson for unit "${targetNode.title}" has an incompatible topic link.`,
				);
			}
		}

		if (typeof chatStore.saveTopicLink !== "function") {
			throw new Error("ChatStore does not support saving topic links.");
		}

		const handoff = topicHandoff(view.folder, unitId, "unit", lessons, undefined, chatStore);
		const expectedSettings = resolveInheritedSettings(settingsStore, sourceRecord);
		const seedMessages = buildTopicSeedMessages({ assessment: handoff.assessment });

		const destTopicLink: ChatTopicLink = {
			folderId: view.folder.id,
			unitId,
			order: unitOrder,
			handoffBrief: handoff.markdownBrief,
			spawnMode: "unit",
			previousChatId: sourceChatId,
		};
		const nextChat = createDestinationChat(chatStore, `${unitOrder}. ${targetNode.title}`, {
			settings: expectedSettings,
			messages: seedMessages,
			topicLink: destTopicLink,
		});

		const nextOrg = structuredClone(org);
		const nextFolder = nextOrg.folders.find((f) => f.id === view.folder.id)!;
		const nextTopic = topicForWrite(rawFolder.topic, view);
		nextTopic.unitSessions = { ...nextTopic.unitSessions, [unitId]: nextChat.id };
		nextTopic.updatedAt = new Date().toISOString();
		nextFolder.topic = nextTopic;
		nextOrg.placements[nextChat.id] = { folderId: view.folder.id };
		sourceOrganizationStore.write(nextOrg);

		ensureTopicNotesHome(notes, nextFolder, nextChat.id, { chatStore, knownRecord: sourceRecord });
		flushTailExtraction(sourceChatId, deps, sourceRecord);

		return {
			chatId: nextChat.id,
			folderId: view.folder.id,
			unitId,
			unitTitle: targetNode.title,
			existing: false,
			openingPrompt: unitOpeningPrompt(unitOrder, targetNode.title),
		};
	}

	if (request.mode === "split") {
		const preview = topicSplitPreview(sourceRecord.tree, sourceRecord.messages);
		if (!preview.split) {
			const reason = preview.reason ?? "There are no remaining upcoming plan nodes to split into a new session.";
			throw new TopicAdvanceError(reason === "Finish this check first." ? 409 : 400, reason);
		}
		const split = preview.split;

		const org = sourceOrganizationStore.read();
		const link = sourceRecord.topicLink;
		if (link?.unitId && !link.folderId) {
			throw new TopicAdvanceError(409, "This session has an incomplete topic link.");
		}

		const isExistingTopic = Boolean(link?.folderId);
		const nowIso = new Date().toISOString();

		if (typeof chatStore.saveTopicLink !== "function") {
			throw new Error("ChatStore does not support saving topic links.");
		}

		const expectedSettings = resolveInheritedSettings(settingsStore, sourceRecord);
		let folderId: string;
		let topicTitle: string;
		let newUnitId: string;
		let newUnitTitle: string;
		let newOrder: number;
		let orderMap: Map<string, number>;
		let updatedTopic: TopicMeta;
		let handoff: ReturnType<typeof topicHandoff>;
		let parentIdForNewFolder: string | null = null;
		let part1IdForStandalone: string | null = null;

		if (isExistingTopic) {
			// Case B2: already inside an existing Topic folder — validate effective assignment first.
			const rawFolder = org.folders.find((f) => f.id === link!.folderId);
			if (!rawFolder?.topic) {
				throw new TopicAdvanceError(409, "Topic folder not found for this session.");
			}
			const context = resolveTopicEvidence(rawFolder, chatStore, sourceRecord);
			if (!context) {
				throw new TopicAdvanceError(409, "Topic folder not found for this session.");
			}
			const { view, lessons } = context;
			const currentUnitId = link?.unitId;
			if (!currentUnitId || !view.folder.topic.tree.nodes.some((n) => n.id === currentUnitId)) {
				throw new TopicAdvanceError(409, "This session is not linked to a valid unit in the topic map.");
			}
			if (view.unavailable.includes(currentUnitId)) {
				throw new TopicAdvanceError(409, "This topic unit is temporarily unavailable.");
			}
			if (view.folder.topic.unitSessions[currentUnitId] !== sourceChatId) {
				throw new TopicAdvanceError(409, "Another session is currently assigned to this topic unit.");
			}

			folderId = view.folder.id;
			topicTitle = view.folder.name;
			const currentUnitNode = view.folder.topic.tree.nodes.find((n) => n.id === currentUnitId)!;
			const inserted = insertSplitContinuationUnit(
				topicForWrite(rawFolder.topic, view),
				currentUnitId,
				currentUnitNode.title,
				"__pending__",
				nowIso,
			);
			orderMap = unitOrderMap(inserted.topic.tree);
			newUnitId = inserted.newUnitId;
			newUnitTitle = inserted.newUnitTitle;
			newOrder = orderMap.get(newUnitId) ?? 2;
			updatedTopic = {
				...inserted.topic,
				unitSessions: {
					...inserted.topic.unitSessions,
					[currentUnitId]: sourceChatId,
				},
			};

			// Pass the ORIGINAL full untrimmed source plan so unresolved predictions reach the teacher brief.
			const handoffFolder: SourceFolder = { ...view.folder, topic: updatedTopic };
			handoff = topicHandoff(handoffFolder, newUnitId, "split", lessons, undefined, chatStore, sourceRecord);
		} else {
			// Case B1: standalone session — ensure no existing folder claims this chat as a live unit.
			const claimedByExisting = org.folders.some(
				(f) => f.topic && f.topic.tree.nodes.some((n) => f.topic!.unitSessions[n.id] === sourceChatId),
			);
			if (claimedByExisting) {
				throw new TopicAdvanceError(409, "This session's topic link is missing or out of date.");
			}

			topicTitle = sourceRecord.title;
			const part1Id = "part-1";
			const part2Id = "part-2";
			const part1Title = `${topicTitle} (Part 1)`;
			const part2Title = `${topicTitle} (Part 2)`;
			folderId = makeFolderId(org.folders);
			const rawParentId = placementOf(org, sourceChatId)?.folderId ?? null;
			parentIdForNewFolder = rawParentId && org.folders.some((f) => f.id === rawParentId) ? rawParentId : null;
			part1IdForStandalone = part1Id;

			const topicTree = createTree(
				[
					{ id: part1Id, title: part1Title },
					{ id: part2Id, title: part2Title },
				],
				[{ from: part1Id, to: part2Id }],
			);
			orderMap = unitOrderMap(topicTree);
			newUnitId = part2Id;
			newUnitTitle = part2Title;
			newOrder = 2;
			updatedTopic = {
				tree: topicTree,
				unitSessions: { [part1Id]: sourceChatId },
				completedUnitIds: [part1Id],
				updatedAt: nowIso,
			};

			// Include incoming folderId/unitId on synthetic source topicLink while keeping ORIGINAL full tree.
			const syntheticFolder: SourceFolder = {
				id: folderId,
				name: topicTitle,
				parentId: parentIdForNewFolder,
				createdAt: nowIso,
				topic: updatedTopic,
			};
			const syntheticSource: ChatRecord = {
				...sourceRecord,
				topicLink: {
					...sourceRecord.topicLink,
					folderId,
					unitId: part1Id,
					order: 1,
				},
			};
			handoff = topicHandoff(
				syntheticFolder, part2Id, "split", new Map([[sourceChatId, buildTopicLearningRecord(syntheticSource)]]),
				undefined, chatStore, syntheticSource,
			);
		}

		// 1. Assemble and verify the complete destination session before mutating the map or source.
		const chatTitle = isExistingTopic ? `${newOrder}. ${newUnitTitle}` : newUnitTitle;
		const seedMessages = buildTopicSeedMessages({
			assessment: handoff.assessment,
			splitPlanTree: split.remainingTree,
		});
		const destTopicLink: ChatTopicLink = {
			folderId,
			unitId: newUnitId,
			order: newOrder,
			handoffBrief: handoff.markdownBrief,
			spawnMode: "split",
			previousChatId: sourceChatId,
		};
		const nextChatId = createDestinationChat(chatStore, chatTitle, {
			settings: expectedSettings,
			messages: seedMessages,
			tree: split.remainingTree,
			topicLink: destTopicLink,
		}).id;

		// 2. Link destination to the topic map.
		const finalTopic: TopicMeta = {
			...updatedTopic,
			unitSessions: { ...updatedTopic.unitSessions, [newUnitId]: nextChatId },
		};
		const nextOrg = structuredClone(org);
		let assignedFolder: SourceFolder;
		if (isExistingTopic) {
			const existingFolder = nextOrg.folders.find((f) => f.id === folderId)!;
			existingFolder.topic = finalTopic;
			assignedFolder = existingFolder;
		} else {
			assignedFolder = {
				id: folderId,
				name: topicTitle,
				parentId: parentIdForNewFolder,
				createdAt: nowIso,
				topic: finalTopic,
			};
			nextOrg.folders.push(assignedFolder);
		}
		nextOrg.placements[sourceChatId] = { ...placementOf(nextOrg, sourceChatId), folderId };
		nextOrg.placements[nextChatId] = { folderId };
		sourceOrganizationStore.write(nextOrg);

		// 3. Stamp source topicLink and refresh local non-held sibling order badges only.
		if (part1IdForStandalone) {
			chatStore.saveTopicLink(sourceChatId, {
				...sourceRecord.topicLink,
				folderId,
				unitId: part1IdForStandalone,
				order: 1,
			});
		} else {
			for (const [uId, cId] of Object.entries(finalTopic.unitSessions)) {
				if (cId === nextChatId) continue;
				if (!canWriteSession(deps, cId)) continue;
				const ord = orderMap.get(uId);
				if (ord === undefined) continue;
				if (cId === sourceChatId) {
					if (sourceRecord.topicLink?.order !== ord) {
						chatStore.saveTopicLink(sourceChatId, {
							...sourceRecord.topicLink,
							folderId,
							unitId: uId,
							order: ord,
						});
					}
					continue;
				}
				const sibling = chatStore.getChat(cId);
				if (
					sibling &&
					hasCompatibleTopicLink(sibling, folderId, uId) &&
					sibling.topicLink &&
					sibling.topicLink.order !== ord
				) {
					chatStore.saveTopicLink(cId, { ...sibling.topicLink, folderId, unitId: uId, order: ord });
				}
			}
		}

		// 4. Shorten the source plan LAST.
		chatStore.saveTree(sourceChatId, split.keptTree);

		ensureTopicNotesHome(notes, assignedFolder, nextChatId, { chatStore });
		flushTailExtraction(sourceChatId, deps, sourceRecord);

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
