/**
 * FORK (multi-session topics): pure browser-safe domain logic for multi-session
 * Topics — schema validation, deterministic topological unit ordering, ready/adjacent
 * unit derivation, mid-lesson plan splitting, continuation unit insertion,
 * pedagogical handoff brief construction, and upstream-compatible seed messages.
 *
 * Pure core law: zero node:fs, network, agent, server, or store imports.
 */

import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { citationsToReadableText } from "./citations.ts";
import { activeCompactionOf, keptIndexFor } from "./compaction.ts";
import { COMPACTED_HISTORY_HEADER, type ChatRecord, type PlanBlockData } from "./contracts/chat.ts";
import { derivePlanStatusesLh, type PlanEdge, type PlanNode, type PlanNodeStatus, type PlanTree } from "./contracts/plan.ts";
import { PROBE_DONE_ACK_TEXT, type ProbeAssessment } from "./contracts/probe.ts";
import type { ChatTopicLink, TopicMeta, TopicNextUnit } from "./contracts/topic.ts";
import {
	failedOutputCallIds,
	newMessageId,
	pluginQuestionCallsOf,
	pluginQuestionResultMatches,
	questionCallsOf,
	userFacingTextOf,
	type LhMarkerMessage,
	type LhMessage,
} from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { createTree, PlanTreeError } from "./plan-tree.ts";
import { readPluginQuestionCancellation, readPluginQuestionMessageAnnotation } from "./plugin-questions.ts";
import type { QuestionAnswerData } from "./question-core.ts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function createVersionedTree(nodes: PlanNode[], edges: PlanEdge[], version: number): PlanTree {
	const validated = createTree(nodes, edges);
	return { ...validated, version };
}

/** Runtime validator for TopicMeta (used by SourceOrganization and Cloud Sync v3). */
export function isTopicMeta(v: unknown): v is TopicMeta {
	if (!isPlainObject(v)) return false;
	if (!isNonEmptyString(v.updatedAt)) return false;

	const tree = v.tree;
	if (!isPlainObject(tree)) return false;
	if (typeof tree.version !== "number" || !Number.isFinite(tree.version) || !Number.isInteger(tree.version) || tree.version < 1) {
		return false;
	}
	if (!Array.isArray(tree.nodes) || tree.nodes.length === 0) return false;
	for (const node of tree.nodes) {
		if (!isPlainObject(node) || !isNonEmptyString(node.id) || !isNonEmptyString(node.title)) return false;
		if (node.summary !== undefined && typeof node.summary !== "string") return false;
	}
	if (!Array.isArray(tree.edges)) return false;
	const seenEdges = new Set<string>();
	for (const edge of tree.edges) {
		if (!isPlainObject(edge) || !isNonEmptyString(edge.from) || !isNonEmptyString(edge.to)) return false;
		const key = `${edge.from}->${edge.to}`;
		if (seenEdges.has(key)) return false;
		seenEdges.add(key);
	}
	try {
		createTree(tree.nodes as PlanNode[], tree.edges as PlanEdge[]);
	} catch {
		return false;
	}

	if (!isPlainObject(v.unitSessions)) return false;
	for (const [unitId, chatId] of Object.entries(v.unitSessions)) {
		if (!isNonEmptyString(unitId) || !isNonEmptyString(chatId)) return false;
	}

	if (!Array.isArray(v.completedUnitIds)) return false;
	for (const unitId of v.completedUnitIds) {
		if (!isNonEmptyString(unitId)) return false;
	}

	return true;
}

/** True for synthetic topic-handoff assistant seed messages so openingPrompt auto-fires on spawned sessions. */
export function isTopicSeedMessage(m: { role?: string; provider?: unknown; model?: unknown }): boolean {
	return m.role === "assistant" && m.provider === "synthetic" && m.model === "topic-handoff";
}

/** Runtime validator for ChatTopicLink. */
export function isChatTopicLink(v: unknown): v is ChatTopicLink {
	if (!isPlainObject(v)) return false;
	if (v.folderId !== undefined && !isNonEmptyString(v.folderId)) return false;
	if (v.unitId !== undefined && !isNonEmptyString(v.unitId)) return false;
	if (v.order !== undefined && (typeof v.order !== "number" || !Number.isFinite(v.order) || !Number.isInteger(v.order) || v.order < 1)) {
		return false;
	}
	if (v.multiSession !== undefined && typeof v.multiSession !== "boolean") return false;
	if (v.handoffBrief !== undefined && typeof v.handoffBrief !== "string") return false;
	if (v.spawnMode !== undefined && v.spawnMode !== "unit" && v.spawnMode !== "split") return false;
	if (v.previousChatId !== undefined && !isNonEmptyString(v.previousChatId)) return false;
	return true;
}

/**
 * Deterministic Kahn topological sort using `tree.nodes` declaration index as
 * tie-breaker so parallel branches sort stably in author order.
 */
export function topologicalUnitOrder(tree: PlanTree): string[] {
	const declIndex = new Map<string, number>();
	const inDegree = new Map<string, number>();
	const adj = new Map<string, string[]>();

	tree.nodes.forEach((node, index) => {
		if (!declIndex.has(node.id)) {
			declIndex.set(node.id, index);
			inDegree.set(node.id, 0);
			adj.set(node.id, []);
		}
	});

	for (const edge of tree.edges) {
		if (!inDegree.has(edge.from) || !inDegree.has(edge.to)) continue;
		adj.get(edge.from)!.push(edge.to);
		inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
	}

	const byDecl = (a: string, b: string) => (declIndex.get(a) ?? 0) - (declIndex.get(b) ?? 0);
	const ready: string[] = [];
	for (const [id, deg] of inDegree) {
		if (deg === 0) ready.push(id);
	}

	const ordered: string[] = [];
	while (ready.length > 0) {
		ready.sort(byDecl);
		const current = ready.shift()!;
		ordered.push(current);
		for (const next of adj.get(current) ?? []) {
			const nextDeg = (inDegree.get(next) ?? 0) - 1;
			inDegree.set(next, nextDeg);
			if (nextDeg === 0) ready.push(next);
		}
	}

	if (ordered.length < declIndex.size) {
		const seen = new Set(ordered);
		for (const node of tree.nodes) {
			if (!seen.has(node.id)) {
				seen.add(node.id);
				ordered.push(node.id);
			}
		}
	}

	return ordered;
}

/** 1-based sequence numbers `1..N` from `topologicalUnitOrder(tree)`. */
export function unitOrderMap(tree: PlanTree): Map<string, number> {
	const order = topologicalUnitOrder(tree);
	return new Map(order.map((unitId, idx) => [unitId, idx + 1]));
}

/** Derive active unit id and per-unit PlanNodeStatus from TopicMeta + current chat id. */
export function deriveTopicUnitStatuses(
	topic: TopicMeta,
	currentChatId?: string | null,
): { currentUnitId: string | null; statusOf: (unitId: string) => PlanNodeStatus } {
	let currentUnitId: string | null = null;
	if (currentChatId) {
		const inTree = topic.tree.nodes.find((node) => topic.unitSessions[node.id] === currentChatId);
		if (inTree) {
			currentUnitId = inTree.id;
		} else {
			for (const [unitId, chatId] of Object.entries(topic.unitSessions)) {
				if (chatId === currentChatId) {
					currentUnitId = unitId;
					break;
				}
			}
		}
	}
	const completed = new Set(topic.completedUnitIds);
	return {
		currentUnitId,
		statusOf: (unitId: string): PlanNodeStatus => {
			if (unitId === currentUnitId) return "current";
			if (completed.has(unitId)) return "visited";
			return "upcoming";
		},
	};
}

/**
 * Uncompleted units whose prerequisites in `topic.tree.edges` are all completed.
 * Direct dependents of `fromUnitId` lead, followed by remaining ready units in
 * deterministic `topologicalUnitOrder`.
 */
export function nextReadyTopicUnits(topic: TopicMeta, fromUnitId?: string | null): TopicNextUnit[] {
	const completed = new Set(topic.completedUnitIds);
	const topo = topologicalUnitOrder(topic.tree);
	const orders = unitOrderMap(topic.tree);
	const nodeById = new Map(topic.tree.nodes.map((n) => [n.id, n]));
	const directDependents = new Set<string>(
		fromUnitId ? topic.tree.edges.filter((e) => e.from === fromUnitId).map((e) => e.to) : [],
	);

	const directReady: TopicNextUnit[] = [];
	const otherReady: TopicNextUnit[] = [];

	for (const unitId of topo) {
		if (completed.has(unitId)) continue;
		const node = nodeById.get(unitId);
		if (!node) continue;
		const prereqsDone = topic.tree.edges.every((e) => e.to !== unitId || completed.has(e.from));
		if (!prereqsDone) continue;

		const chatId = topic.unitSessions[unitId];
		const entry: TopicNextUnit = {
			unitId,
			title: node.title,
			order: orders.get(unitId) ?? 1,
			...(chatId ? { chatId } : {}),
		};
		if (directDependents.has(unitId)) directReady.push(entry);
		else otherReady.push(entry);
	}

	return [...directReady, ...otherReady];
}

/** Previous and next units in 1..N topological sequence around `currentUnitId`. */
export function adjacentTopicUnits(
	topic: TopicMeta,
	currentUnitId: string,
): { index: number; total: number; prev: TopicNextUnit | null; next: TopicNextUnit | null } {
	const topo = topologicalUnitOrder(topic.tree);
	const total = topo.length;
	const found = topo.indexOf(currentUnitId);
	const index = found >= 0 ? found + 1 : 1;
	const nodeById = new Map(topic.tree.nodes.map((n) => [n.id, n]));

	const toUnit = (zeroBasedIdx: number): TopicNextUnit | null => {
		const unitId = topo[zeroBasedIdx];
		if (!unitId) return null;
		const node = nodeById.get(unitId);
		if (!node) return null;
		const chatId = topic.unitSessions[unitId];
		return {
			unitId,
			title: node.title,
			order: zeroBasedIdx + 1,
			...(chatId ? { chatId } : {}),
		};
	};

	return {
		index,
		total,
		prev: index > 1 ? toUnit(index - 2) : null,
		next: index < total ? toUnit(index) : null,
	};
}

/** Count persisted context compaction markers in a transcript. */
export function compactionCountOf(messages: readonly LhMessage[]): number {
	let count = 0;
	for (const message of messages) {
		if ((message as { role?: string }).role === "custom" && (message as LhMarkerMessage).customType === "compaction") {
			count++;
		}
	}
	return count;
}

/** Serialize a PlanTree into a clean `graph TD` Mermaid block parseable by `parseMermaidPlan`. */
export function planTreeToMermaid(tree: PlanTree): string {
	const lines = ["graph TD"];
	for (const node of tree.nodes) {
		const sanitized =
			node.title
				.replace(/[\r\n]+/g, " ")
				.replace(/\[/g, "(")
				.replace(/\]/g, ")")
				.replace(/-->/g, "→")
				.replace(/==>/g, "⇒")
				.replace(/-\.->/g, "⇢")
				.trim() || node.id;
		lines.push(`  ${node.id}[${sanitized}]`);
	}
	for (const edge of tree.edges) {
		lines.push(`  ${edge.from} --> ${edge.to}`);
	}
	return lines.join("\n");
}

function countAnsweredChecksOnNode(messages: readonly LhMessage[], nodeId: string): number {
	let answered = 0;
	for (let mi = 0; mi < messages.length; mi++) {
		const message = messages[mi]!;
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
		for (const [contentIndex, block] of message.content.entries()) {
			if (block.type !== "toolCall") continue;
			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			if (annotation.status !== "absent") {
				if (annotation.status !== "posed" || annotation.snapshot.variant !== "teach") continue;
				const tagged = (annotation.snapshot.input as { nodeId?: unknown } | undefined)?.nodeId;
				if (tagged !== nodeId) continue;
				const occurrence = { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name };
				const hasAnswer = messages.slice(mi + 1).some(
					(res) =>
						pluginQuestionResultMatches(res, occurrence, annotation) &&
						readPluginQuestionCancellation(res.role === "toolResult" ? res.details : undefined, annotation.snapshot) === null,
				);
				if (hasAnswer) answered++;
				continue;
			}
			if (block.name !== "quiz" && block.name !== "explain") continue;
			const tagged = (block.arguments as { nodeId?: unknown } | undefined)?.nodeId;
			if (tagged !== nodeId) continue;
			const hasAnswer = messages.slice(mi + 1).some(
				(res) =>
					res.role === "toolResult" &&
					!res.isError &&
					res.toolCallId === block.id &&
					res.toolName === block.name &&
					(res.details as { dismissed?: unknown } | null | undefined)?.dismissed !== true,
			);
			if (hasAnswer) answered++;
		}
	}
	return answered;
}

/**
 * Partition an in-progress session's PlanTree into covered (`keptTree`) and
 * not-yet-completed (`remainingTree`) induced sub-DAGs for a mid-lesson split.
 */
export function splitRemainingPlanTree(
	tree: PlanTree | undefined,
	messages: readonly LhMessage[],
): { keptTree: PlanTree; remainingTree: PlanTree } | null {
	if (!tree || tree.nodes.length < 2) return null;
	const statuses = derivePlanStatusesLh(tree, messages);
	if (statuses.current === null) return null;

	const currentId = statuses.current;
	const keptIds = new Set<string>(statuses.visited);

	const hasUnresolvedNative = questionCallsOf(messages).some(
		(call) =>
			(call.status === "answerable" || call.status === "streaming" || call.status === "malformed") &&
			(call.input as { nodeId?: unknown } | undefined)?.nodeId === currentId,
	);
	const hasUnresolvedPlugin = pluginQuestionCallsOf(messages).some(
		(call) =>
			(call.status === "answerable" || call.status === "streaming" || call.status === "unreadable") &&
			(call.snapshot?.input as { nodeId?: unknown } | undefined)?.nodeId === currentId,
	);
	const answeredOnCurrent = countAnsweredChecksOnNode(messages, currentId);

	if (answeredOnCurrent > 0 && !hasUnresolvedNative && !hasUnresolvedPlugin) {
		keptIds.add(currentId);
	}
	if (keptIds.size === 0) {
		keptIds.add(currentId);
	}

	const keptNodes = tree.nodes.filter((n) => keptIds.has(n.id));
	const remainingNodes = tree.nodes.filter((n) => !keptIds.has(n.id));
	if (keptNodes.length === 0 || remainingNodes.length === 0) return null;

	const keptEdges = tree.edges.filter((e) => keptIds.has(e.from) && keptIds.has(e.to));
	const remainingSet = new Set(remainingNodes.map((n) => n.id));
	const remainingEdges = tree.edges.filter((e) => remainingSet.has(e.from) && remainingSet.has(e.to));

	return {
		keptTree: createVersionedTree(keptNodes, keptEdges, tree.version + 1),
		remainingTree: createVersionedTree(remainingNodes, remainingEdges, 1),
	};
}

/**
 * Insert a `<baseSlug>-part-<k>` continuation unit immediately after
 * `currentUnitId`, rewiring outgoing prerequisites from `currentUnitId` to
 * depend on the new part and marking `currentUnitId` completed.
 */
export function insertSplitContinuationUnit(
	topic: TopicMeta,
	currentUnitId: string,
	currentUnitTitle: string,
	nextChatId: string,
	nowIso = new Date().toISOString(),
): { topic: TopicMeta; newUnitId: string; newUnitTitle: string } {
	const rawBaseSlug = currentUnitId.replace(/-part-\d+$/i, "");
	const baseSlug =
		rawBaseSlug
			.toLowerCase()
			.replace(/[^a-z0-9_-]+/g, "-")
			.replace(/^[-_]+|[-_]+$/g, "")
			.slice(0, 80) || "unit";
	const baseTitle = currentUnitTitle.replace(/\s*\(Part \d+\)$/, "").trim() || currentUnitTitle.trim() || baseSlug;

	const existingIds = new Set(topic.tree.nodes.map((n) => n.id));
	let k = 2;
	while (existingIds.has(`${baseSlug}-part-${k}`)) {
		k++;
	}
	const newUnitId = `${baseSlug}-part-${k}`;
	const newUnitTitle = `${baseTitle} (Part ${k})`;

	const nodes: PlanNode[] = [];
	let inserted = false;
	for (const node of topic.tree.nodes) {
		nodes.push({ ...node });
		if (node.id === currentUnitId) {
			nodes.push({ id: newUnitId, title: newUnitTitle });
			inserted = true;
		}
	}
	if (!inserted) {
		throw new PlanTreeError(`Cannot split unknown topic unit "${currentUnitId}".`);
	}

	const edges: PlanEdge[] = [];
	let linkAdded = false;
	for (const edge of topic.tree.edges) {
		if (edge.from === currentUnitId) {
			if (!linkAdded) {
				edges.push({ from: currentUnitId, to: newUnitId });
				linkAdded = true;
			}
			edges.push({ from: newUnitId, to: edge.to });
		} else {
			edges.push({ from: edge.from, to: edge.to });
		}
	}
	if (!linkAdded) {
		edges.push({ from: currentUnitId, to: newUnitId });
	}

	const nextTree = createVersionedTree(nodes, edges, topic.tree.version + 1);
	const completedUnitIds = topic.completedUnitIds.includes(currentUnitId)
		? [...topic.completedUnitIds]
		: [...topic.completedUnitIds, currentUnitId];
	const unitSessions = { ...topic.unitSessions, [newUnitId]: nextChatId };

	return {
		topic: {
			tree: nextTree,
			unitSessions,
			completedUnitIds,
			updatedAt: nowIso,
		},
		newUnitId,
		newUnitTitle,
	};
}

function clipText(text: string, maxChars: number): string {
	if (maxChars <= 0) return "";
	if (text.length <= maxChars) return text;
	return maxChars === 1 ? "…" : `${text.slice(0, maxChars - 1)}…`;
}

function collectCoveredNodeTitles(records: readonly ChatRecord[]): string[] {
	const seen = new Set<string>();
	const titles: string[] = [];
	records.forEach((record, index) => {
		if (!record.tree || record.tree.nodes.length === 0) return;
		const statuses = derivePlanStatusesLh(record.tree, record.messages);
		const isEarlierSession = index < records.length - 1;
		for (const node of record.tree.nodes) {
			const includeCurrent =
				statuses.current === node.id && (isEarlierSession || countAnsweredChecksOnNode(record.messages, node.id) > 0);
			if (statuses.visited.has(node.id) || includeCurrent) {
				const label = `${node.title} (${node.id})`;
				if (!seen.has(label)) {
					seen.add(label);
					titles.push(label);
				}
			}
		}
	});
	return titles;
}

function summarizeLatestChecksAndExplanations(latest: ChatRecord | undefined): string {
	if (!latest || latest.messages.length === 0) {
		return "No prior check outcomes or teacher explanations recorded yet.";
	}

	const callMap = new Map<string, { name: string; args?: Record<string, unknown> }>();
	for (const m of latest.messages) {
		if (m.role !== "assistant") continue;
		for (const block of (m as AssistantMessage).content) {
			if (block.type === "toolCall") {
				callMap.set(block.id, {
					name: block.name,
					args: block.arguments && typeof block.arguments === "object" ? (block.arguments as Record<string, unknown>) : undefined,
				});
			}
		}
	}

	const right: string[] = [];
	const missedOrDontKnow: string[] = [];
	const openEnded: string[] = [];

	for (const m of latest.messages) {
		if (m.role !== "toolResult" || m.isError || !(QUESTION_TOOLS as readonly string[]).includes(m.toolName)) continue;
		const res = m as ToolResultMessage;
		const ans = res.details as Partial<QuestionAnswerData> | undefined;
		if (!ans || typeof ans !== "object" || ans.dismissed === true) continue;
		const call = callMap.get(res.toolCallId);
		const nodeId = typeof call?.args?.nodeId === "string" ? `[${call.args.nodeId}] ` : "";
		const rawQ =
			typeof ans.questionText === "string" && ans.questionText.trim()
				? ans.questionText
				: typeof call?.args?.question === "string"
					? call.args.question
					: res.toolName;
		const qLabel = clipText(citationsToReadableText(rawQ).replace(/\s+/g, " ").trim(), 140);

		if (ans.dontKnow === true) {
			missedOrDontKnow.push(`${nodeId}${qLabel} ("I don't know")`);
		} else if (ans.correct === true) {
			right.push(`${nodeId}${qLabel}`);
		} else if (ans.correct === false) {
			missedOrDontKnow.push(`${nodeId}${qLabel} (missed)`);
		} else if (typeof ans.text === "string" && ans.text.trim()) {
			openEnded.push(`${nodeId}${qLabel} — response: "${clipText(citationsToReadableText(ans.text).replace(/\s+/g, " ").trim(), 120)}"`);
		}
	}

	const dangling = questionCallsOf(latest.messages)
		.filter((c) => c.status === "answerable")
		.map((c) => {
			const args = c.input && typeof c.input === "object" ? (c.input as Record<string, unknown>) : undefined;
			const nodeId = typeof args?.nodeId === "string" ? `[${args.nodeId}] ` : "";
			const q = typeof args?.question === "string" ? clipText(args.question.replace(/\s+/g, " ").trim(), 120) : c.tool;
			return `${nodeId}${q}`;
		});

	const parts: string[] = [];
	if (right.length > 0) parts.push(`Answered right (${right.length}):\n${right.slice(-8).map((item) => `- ${item}`).join("\n")}`);
	if (missedOrDontKnow.length > 0) {
		parts.push(`Missed or "I don't know" (${missedOrDontKnow.length}):\n${missedOrDontKnow.slice(-8).map((item) => `- ${item}`).join("\n")}`);
	}
	if (openEnded.length > 0) {
		parts.push(`Open-ended responses (${openEnded.length}):\n${openEnded.slice(-5).map((item) => `- ${item}`).join("\n")}`);
	}
	if (dangling.length > 0) {
		parts.push(`Unanswered open check at transition:\n${dangling.map((item) => `- ${item}`).join("\n")}`);
	}

	const compaction = activeCompactionOf(latest.messages);
	const kept = compaction ? keptIndexFor(latest.messages, compaction) : -1;
	const start = kept >= 0 ? kept : 0;
	const failedOutputs = failedOutputCallIds(latest.messages);
	const teacherChunks: string[] = [];
	for (const m of latest.messages.slice(start)) {
		if (m.role !== "assistant") continue;
		for (const prose of userFacingTextOf((m as AssistantMessage).content, failedOutputs)) {
			const cleaned = citationsToReadableText(prose).trim();
			if (cleaned) teacherChunks.push(cleaned);
		}
	}

	if (teacherChunks.length > 0) {
		const selected: string[] = [];
		let budget = 3_000;
		for (let i = teacherChunks.length - 1; i >= 0 && budget > 80; i--) {
			const chunk = teacherChunks[i]!;
			const piece = chunk.length > budget ? `…${chunk.slice(chunk.length - (budget - 1))}` : chunk;
			selected.unshift(piece);
			budget -= piece.length + 2;
		}
		parts.push(`Recent teacher explanations & notation:\n${clipText(selected.join("\n\n"), 3_000)}`);
	}

	return parts.length > 0 ? parts.join("\n\n") : "No graded checks or teacher explanations recorded yet in the preceding session.";
}

/**
 * Deterministically build a bounded Markdown pedagogical handoff brief and
 * matching `ProbeAssessment` from prior topic sessions.
 */
export function buildPedagogicalHandoffBrief(opts: {
	topicTitle: string;
	targetUnitTitle: string;
	targetMode: "unit" | "split";
	completedUnitTitles: readonly string[];
	upcomingUnitTitles: readonly string[];
	sourceRecords: readonly ChatRecord[];
	maxChars?: number;
}): { markdownBrief: string; assessment: ProbeAssessment } {
	const maxChars = opts.maxChars ?? 10_000;
	const latest = opts.sourceRecords.at(-1);
	const coveredNodes = collectCoveredNodeTitles(opts.sourceRecords);

	const strand1Parts: string[] = [
		`Completed topic units: ${opts.completedUnitTitles.length > 0 ? opts.completedUnitTitles.join(", ") : "None yet"}.`,
		`Upcoming topic units: ${opts.upcomingUnitTitles.length > 0 ? opts.upcomingUnitTitles.join(", ") : "None remaining after this unit"}.`,
		`Covered lesson plan nodes: ${coveredNodes.length > 0 ? coveredNodes.join(" → ") : "None recorded yet"}.`,
	];

	if (latest) {
		const compaction = activeCompactionOf(latest.messages);
		if (compaction) {
			const rawSummary = compaction.content.startsWith(COMPACTED_HISTORY_HEADER)
				? compaction.content.slice(COMPACTED_HISTORY_HEADER.length).trim()
				: compaction.content.trim();
			if (rawSummary) {
				strand1Parts.push(`Latest compacted session summary excerpt:\n${clipText(rawSummary, 3_500)}`);
			}
		}
	}

	const strand1Text = strand1Parts.join("\n\n");
	const strand2Text = summarizeLatestChecksAndExplanations(latest);

	const summary =
		opts.targetMode === "unit"
			? `Topic "${opts.topicTitle}" — target unit "${opts.targetUnitTitle}" (mode: unit). Propose this unit's teaching plan via plan_init building on the established landmarks without re-probing covered ground, and confirm the plan with the learner before starting teaching checks.`
			: `Topic "${opts.topicTitle}" — continuation "${opts.targetUnitTitle}" (mode: split). The remaining lesson plan is already carried over and approved; do not re-plan — resume teaching directly at the first remaining node.`;

	const assessment: ProbeAssessment = {
		strands: [
			{
				strand: "Topic progression & established landmarks",
				assessment: strand1Text,
			},
			{
				strand: "Recent definitions, notation & learner check outcomes",
				assessment: strand2Text,
			},
		],
		summary,
	};

	const fullMarkdown = [
		`## Topic: ${opts.topicTitle} — ${opts.targetUnitTitle}`,
		summary,
		`### Topic progression & established landmarks\n\n${strand1Text}`,
		`### Recent definitions, notation & learner check outcomes\n\n${strand2Text}`,
	].join("\n\n");

	return {
		markdownBrief: clipText(fullMarkdown, maxChars),
		assessment,
	};
}

/**
 * Construct upstream-compatible synthetic seed messages (`probe_done` pair, plus
 * optional `plan_init` pair + `plan-block` marker for mid-lesson splits) using
 * only standard upstream roles and custom marker types.
 */
export function buildTopicSeedMessages(opts: {
	assessment: ProbeAssessment;
	splitPlanTree?: PlanTree;
	nowMs?: number;
}): LhMessage[] {
	const now = opts.nowMs ?? Date.now();
	const suffix = crypto.randomUUID().slice(0, 8);
	const probeCallId = `call_probe_seed_${now.toString(36)}_${suffix}`;
	const makeZeroUsage = () => ({
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	});

	const messages: LhMessage[] = [
		{
			id: newMessageId(),
			role: "assistant",
			provider: "synthetic",
			api: "faux",
			model: "topic-handoff",
			stopReason: "toolUse",
			usage: makeZeroUsage(),
			content: [
				{
					type: "toolCall",
					id: probeCallId,
					name: "probe_done",
					arguments: {
						assessment: {
							strands: opts.assessment.strands.map((s) => ({ strand: s.strand, assessment: s.assessment })),
							...(opts.assessment.summary !== undefined ? { summary: opts.assessment.summary } : {}),
						},
					},
				},
			],
			timestamp: now,
		},
		{
			id: newMessageId(),
			role: "toolResult",
			toolCallId: probeCallId,
			toolName: "probe_done",
			content: [{ type: "text", text: PROBE_DONE_ACK_TEXT }],
			details: { ok: true },
			isError: false,
			timestamp: now,
		},
	];

	if (opts.splitPlanTree) {
		const planCallId = `call_plan_seed_${now.toString(36)}_${suffix}`;
		const block: PlanBlockData = {
			kind: "full",
			at: new Date(now).toISOString(),
			current: null,
			nodes: opts.splitPlanTree.nodes.map((n) => ({ ...n, status: "upcoming" as const })),
			edges: opts.splitPlanTree.edges.map((e) => ({ from: e.from, to: e.to })),
		};
		messages.push(
			{
				id: newMessageId(),
				role: "assistant",
				provider: "synthetic",
				api: "faux",
				model: "topic-handoff",
				stopReason: "toolUse",
				usage: makeZeroUsage(),
				content: [
					{
						type: "toolCall",
						id: planCallId,
						name: "plan_init",
						arguments: { mermaid: planTreeToMermaid(opts.splitPlanTree) },
					},
				],
				timestamp: now,
			},
			{
				id: newMessageId(),
				role: "toolResult",
				toolCallId: planCallId,
				toolName: "plan_init",
				content: [
					{
						type: "text",
						text: JSON.stringify({ ok: true, nodeIds: opts.splitPlanTree.nodes.map((n) => n.id) }),
					},
				],
				details: { ok: true, tree: opts.splitPlanTree } as unknown as ToolResultMessage["details"],
				isError: false,
				timestamp: now,
			},
			{
				id: newMessageId(),
				role: "custom",
				customType: "plan-block",
				content: "",
				display: false,
				details: { planCallId, block },
				timestamp: now,
			},
		);
	}

	return messages;
}
