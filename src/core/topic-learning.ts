/**
 * FORK (multi-session topics): pure browser-safe compact learning records and
 * deterministic audience-specific handoff builders.
 *
 * Consumes `deriveTopicProgress` from `./topic-progress.ts` as the single
 * authority for step coverage, open questions, predictions, and review flags.
 * Zero node builtins, network, model calls, agent/server/store imports, or
 * runtime imports from `./topic.ts` (avoiding circular dependencies).
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { citationsToReadableText } from "./citations.ts";
import type { ChatRecord } from "./contracts/chat.ts";
import type { PlanTree } from "./contracts/plan.ts";
import type { ProbeAssessment, ProbeStrand } from "./contracts/probe.ts";
import {
	failedOutputCallIds,
	isTopicSeedMessage,
	userFacingTextOf,
	type LhMessage,
} from "./native-messages.ts";
import { deriveTopicProgress, type TopicProgressState } from "./topic-progress.ts";

/**
 * Explicit marker strand identifying the safe synthetic topic handoff shape.
 * Passes `probeDoneInputSchema` untouched and stays strictly distinguishable
 * from legacy raw handoff briefs (and from native `probe_done` calls, which
 * fail `isTopicSeedMessage`).
 */
export const TOPIC_SAFE_RECAP_STRAND = "From the previous lessons";

/** Default character limit for the concise learner-safe Markdown recap. */
export const DEFAULT_LEARNER_BRIEF_MAX_CHARS = 1_200;

/** Hard character limit for the separate teacher-only handoff brief. */
export const TEACHER_BRIEF_MAX_CHARS = 6_000;

const LEGACY_TOPIC_FALLBACK_TEXT =
	"Earlier lesson summary omitted. Open the previous lesson to review what you covered.";
const LEGACY_TOPIC_FALLBACK_SUMMARY = "Continuing from your earlier topic lessons.";

// Strict per-record memory bounds so cached TopicLearningRecord entries never
// become a second library of long transcripts.
const MAX_TITLE_CHARS = 100;
const MAX_STEP_LABEL_CHARS = 80;
const MAX_GOAL_CHARS = 240;
const MAX_WRAPUP_CHARS = 480;
const MAX_SUGGESTED_ACTION_CHARS = 240;
const MAX_STEPS = 40;
const MAX_STEP_QUESTION_CHARS = 120;
const MAX_STEP_PREDICTION_CHARS = 120;
const MAX_CHECKED_ITEMS = 12;
const MAX_TERMINOLOGY_ITEMS = 6;
const MAX_TERMINOLOGY_CHARS = 140;
const MAX_MISS_ITEMS = 10;
const MAX_MISS_CHARS = 180;
const MAX_CLEARED_CATEGORIES_PER_STEP = 12;
const MAX_PREDICTION_ITEMS = 6;
const MAX_OUTSTANDING_ITEMS = 10;
const MAX_OUTSTANDING_CHARS = 140;
const MAX_LEARNER_ITEM_LABELS = 3;
const MAX_LEARNER_BULLETS = 3;

const LAUNCH_BOILERPLATE_RE =
	/^(?:let['’]s plan and begin unit \d+\b|continue teaching directly from the carried-over plan\b)/i;
const TRIVIAL_ACK_RE =
	/^(?:yes|yeah|yep|yup|no|nope|ok|okay|sure|great|good|nice|cool|fine|alright|got it|makes sense|sounds good|looks good|go ahead|continue|next|start|begin|ready|thanks|thank you|please|proceed|do it)[.!?\s]*$/i;
const EXPLICIT_GOAL_RE =
	/\b(?:my (?:new |updated )?goal|goal is|i want to (?:learn|understand|focus|master|use|build|study|prepare)|i['’]d like to (?:learn|understand|focus|master|use|study|prepare)|i would like to (?:learn|understand|focus|master|use|study|prepare)|i['’]m aiming to|i am aiming to|i['’]m trying to (?:learn|understand|build|study|prepare)|i am trying to (?:learn|understand|build|study|prepare)|focus instead on)\b/i;
const DEFINITION_CUE_RE =
	/\b(?:defined as|definition:|we define|let us define|denoted by|notation:|we write|written as|is called|we call|means that|refers to|let\s+[A-Za-z][A-Za-z0-9_()\s]{0,24}=)/i;
const MATH_NOTATION_RE =
	/(?:\$[^$]{1,120}(?:=|:=|\\to|\\in|\\forall|\\exists|\\frac|\\ln|\\log|\\lim|\\sum|\\int|→|≠|≤|≥|∈|⇒|⇔)[^$]{0,120}\$|\b[A-Za-z]\([A-Za-z0-9,\s]+\)\s*=\s*[^.;\n]{1,60}|:=|[≠≤≥∈⇒⇔])/;
const BOLD_DEFINITION_RE = /^\s*(?:[-*]\s+)?\*\*[^*]{2,50}\*\*\s*(?:[:—–-]|\bis\b|\bmeans\b)/;
const INTERNAL_TOOL_NAME_RE = /\b(?:plan_init|topic_plan_init|topic_unit_complete|probe_done|send_to_user)\b/;

export interface TopicStepSummary {
	stepId: string;
	title: string;
	state: TopicProgressState;
	covered: boolean;
	needsReview: boolean;
	awaitingFeedback?: boolean;
	prediction?: string;
	openQuestion?: string;
}

export interface TopicGoalProvenance {
	chatId: string;
	unitId?: string;
	source: "explicit" | "implicit";
	at?: string;
}

export interface TopicEvidenceItem {
	chatId: string;
	unitId?: string;
	stepId?: string;
	stepTitle?: string;
	text: string;
	kind: "checked" | "miss" | "prediction" | "terminology" | "pending" | "wrap-up";
	/** Origin clearing category for `kind: "miss"` (`"native"` or `"plugin:<pluginId>:<typeId>"`). */
	missCategory?: string;
}

export interface TopicLearningRecord {
	chatId: string;
	title: string;
	folderId?: string;
	unitId?: string;
	previousChatId?: string;
	spawnMode?: "unit" | "split";
	createdAt: string;
	updatedAt: string;
	planVersion?: number;
	hasWork: boolean;
	allCovered: boolean;
	hasOpenQuestion: boolean;
	state: TopicProgressState;
	completed: boolean;
	completionSuperseded?: boolean;
	goal?: string;
	goalProvenance?: TopicGoalProvenance;
	wrapUp?: string;
	steps: TopicStepSummary[];
	checkedKnowledge: TopicEvidenceItem[];
	terminology: TopicEvidenceItem[];
	misses: TopicEvidenceItem[];
	/** Per-step clearing categories satisfied by a passing check with completed feedback. */
	clearedMissCategories?: Record<string, string[]>;
	predictions: TopicEvidenceItem[];
	outstanding: TopicEvidenceItem[];
	suggestedAction?: string;
	nextStepId?: string;
	nextStepTitle?: string;
}

export interface MergeCarriedTopicEvidenceOptions {
	/** When true, prefer `carried.nextStepId`/`nextStepTitle` over `current`
	 *  (use when `carried` was derived on the destination split's remaining tree). */
	preferCarriedNextStep?: boolean;
}

export interface BuildPedagogicalHandoffBriefOptions {
	topicTitle: string;
	targetUnitTitle: string;
	targetMode: "unit" | "split";
	/** The verified direct predecessor. Null if unavailable. Ordered callers may omit it. */
	splitSourceChatId?: string | null;
	completedUnitTitles: readonly string[];
	upcomingUnitTitles: readonly string[];
	sourceRecords?: readonly ChatRecord[];
	learningRecords?: readonly TopicLearningRecord[];
	/** Active lesson explicit goal override for ongoing teacher instructions only; never alters learner recaps. */
	activeGoal?: { goal: string; goalProvenance: TopicGoalProvenance };
	ongoing?: boolean;
	maxChars?: number;
}

export interface PedagogicalHandoffBrief {
	markdownBrief: string;
	assessment: ProbeAssessment;
	teacherBrief: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function clipText(text: string, maxChars: number): string {
	if (maxChars <= 0) return "";
	if (text.length <= maxChars) return text;
	return maxChars === 1 ? "…" : `${text.slice(0, maxChars - 1)}…`;
}

function normalizeInline(raw: string): string {
	return raw
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function sanitizeText(raw: string, maxChars: number): string {
	return clipText(normalizeInline(citationsToReadableText(raw)), maxChars);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
	return Object.keys(obj).every((key) => allowed.includes(key));
}

function cloneAssessment(assessment: ProbeAssessment) {
	return {
		strands: assessment.strands.map((s) => ({ strand: s.strand, assessment: s.assessment })),
		...(assessment.summary !== undefined ? { summary: assessment.summary } : {}),
	};
}

function legacyFallbackAssessment(): ProbeAssessment {
	return {
		strands: [{ strand: TOPIC_SAFE_RECAP_STRAND, assessment: LEGACY_TOPIC_FALLBACK_TEXT }],
		summary: LEGACY_TOPIC_FALLBACK_SUMMARY,
	};
}

function sanitizeProbeAssessment(value: unknown): ProbeAssessment | null {
	if (!isPlainObject(value) || !hasOnlyKeys(value, ["strands", "summary"])) return null;
	if (!Array.isArray(value.strands) || value.strands.length === 0) return null;
	if (value.summary !== undefined && typeof value.summary !== "string") return null;
	const strands: ProbeStrand[] = [];
	for (const entry of value.strands) {
		if (!isPlainObject(entry) || !hasOnlyKeys(entry, ["strand", "assessment"])) return null;
		if (typeof entry.strand !== "string" || !entry.strand.trim()) return null;
		if (typeof entry.assessment !== "string" || !entry.assessment.trim()) return null;
		strands.push({ strand: entry.strand, assessment: entry.assessment });
	}
	return {
		strands,
		...(value.summary !== undefined ? { summary: value.summary } : {}),
	};
}

/**
 * Recognizes the new learner-safe synthetic topic assessment shape by its
 * explicit marker strand (`TOPIC_SAFE_RECAP_STRAND`) and strict key allowlist.
 * Legacy raw briefs, extra keys, or multi-strand raw dumps return false.
 */
export function isSafeTopicAssessment(value: unknown): value is ProbeAssessment {
	const parsed = sanitizeProbeAssessment(value);
	if (!parsed) return false;
	return parsed.strands.length === 1 && parsed.strands[0]!.strand === TOPIC_SAFE_RECAP_STRAND;
}

/**
 * Project ONLY synthetic topic `probe_done` assistant seed arguments to a safe
 * learner-facing `ProbeAssessment`.
 *
 * - If `replacement` is provided, projects it (sanitized; invalid replacements
 *   fall back to the minimal safe fallback).
 * - Otherwise preserves assessments matching `isSafeTopicAssessment` and
 *   replaces legacy raw briefs or malformed synthetic payloads with the minimal
 *   safe fallback.
 * - Genuine native `probe_done` assessments and non-`probe_done` synthetic
 *   messages (e.g. `plan_init` on splits) pass through untouched.
 * - Original array and message objects are never mutated.
 */
export function safeTopicMessages(
	messages: readonly LhMessage[],
	replacement?: ProbeAssessment,
): LhMessage[] {
	const replacementSafe = replacement !== undefined
		? (sanitizeProbeAssessment(replacement) ?? legacyFallbackAssessment())
		: undefined;

	return messages.map((message) => {
		if (!isTopicSeedMessage(message) || message.role !== "assistant" || !Array.isArray(message.content)) {
			return message;
		}
		let changed = false;
		const nextContent = message.content.map((block) => {
			if (!block || typeof block !== "object" || block.type !== "toolCall" || block.name !== "probe_done") {
				return block;
			}
			const rawArgs = isPlainObject(block.arguments) ? block.arguments : null;
			const hasStrictArgsShape = rawArgs !== null && hasOnlyKeys(rawArgs, ["assessment"]);
			const existing = rawArgs?.assessment;

			if (replacementSafe === undefined && hasStrictArgsShape && isSafeTopicAssessment(existing)) {
				return block;
			}

			const nextAssessment = cloneAssessment(replacementSafe ?? legacyFallbackAssessment());

			changed = true;
			return {
				...block,
				arguments: { assessment: nextAssessment },
			};
		});

		if (!changed) return message;
		return { ...message, content: nextContent };
	});
}

function parseTimestampMs(iso: string | undefined): number | undefined {
	if (!iso) return undefined;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : undefined;
}

function messageTimestampIso(message: LhMessage): { ms?: number; at?: string } {
	const raw = (message as { timestamp?: unknown }).timestamp;
	if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return {};
	const date = new Date(raw);
	const ms = date.getTime();
	if (!Number.isFinite(ms)) return {};
	return { ms, at: date.toISOString() };
}

function extractGoal(
	messages: readonly LhMessage[],
	chatId: string,
	unitId: string | undefined,
	isOriginalLesson: boolean,
): { goal: string; goalProvenance: TopicGoalProvenance } | undefined {
	let implicitGoal: { text: string; at?: string } | undefined;
	let bestExplicit: { text: string; ms?: number; at?: string } | undefined;
	for (const message of messages) {
		if (message.role !== "user") continue;
		const texts = userFacingTextOf(message.content);
		const joined = normalizeInline(citationsToReadableText(texts.join(" ")));
		if (!joined || joined.length < 4) continue;
		const isExplicit = EXPLICIT_GOAL_RE.test(joined);
		if ((LAUNCH_BOILERPLATE_RE.test(joined) && !isExplicit) || TRIVIAL_ACK_RE.test(joined)) continue;
		if (isExplicit) {
			const { ms, at } = messageTimestampIso(message);
			const shouldReplace =
				bestExplicit === undefined ||
				(ms !== undefined && (bestExplicit.ms === undefined || ms >= bestExplicit.ms)) ||
				(ms === undefined && bestExplicit.ms === undefined);
			if (shouldReplace) {
				bestExplicit = { text: clipText(joined, MAX_GOAL_CHARS), ms, at };
			}
		} else if (isOriginalLesson && !implicitGoal) {
			implicitGoal = { text: clipText(joined, MAX_GOAL_CHARS), at: messageTimestampIso(message).at };
		}
	}
	if (bestExplicit) {
		return {
			goal: bestExplicit.text,
			goalProvenance: {
				chatId,
				...(unitId ? { unitId } : {}),
				source: "explicit",
				...(bestExplicit.at ? { at: bestExplicit.at } : {}),
			},
		};
	}
	if (implicitGoal) {
		return {
			goal: implicitGoal.text,
			goalProvenance: {
				chatId,
				...(unitId ? { unitId } : {}),
				source: "implicit",
				...(implicitGoal.at ? { at: implicitGoal.at } : {}),
			},
		};
	}
	return undefined;
}

function goalSourceRank(source: TopicGoalProvenance["source"] | undefined): number {
	if (source === "explicit") return 2;
	if (source === "implicit") return 0;
	return 1; // legacy/synthetic records with no explicit source tag
}

function pickBestGoalRecord(records: readonly TopicLearningRecord[]): TopicLearningRecord | undefined {
	let best: TopicLearningRecord | undefined;
	let bestRank = -1;
	let bestMs: number | undefined;
	for (const rec of records) {
		if (!rec.goal || !rec.goal.trim()) continue;
		const rank = goalSourceRank(rec.goalProvenance?.source);
		const ms = parseTimestampMs(rec.goalProvenance?.at);
		if (!best) {
			best = rec;
			bestRank = rank;
			bestMs = ms;
			continue;
		}
		if (rank > bestRank) {
			best = rec;
			bestRank = rank;
			bestMs = ms;
			continue;
		}
		if (rank === bestRank && ms !== undefined && (bestMs === undefined || ms > bestMs)) {
			best = rec;
			bestMs = ms;
		}
	}
	return best;
}

function uniqueSingleNodeId(content: AssistantMessage["content"], validStepIds: ReadonlySet<string>): string | undefined {
	let found: string | undefined;
	for (const block of content) {
		if (block.type !== "toolCall") continue;
		const args = isPlainObject(block.arguments) ? block.arguments : undefined;
		const nodeId = typeof args?.nodeId === "string" ? args.nodeId : undefined;
		if (!nodeId || !validStepIds.has(nodeId)) continue;
		if (found === undefined) found = nodeId;
		else if (found !== nodeId) return undefined;
	}
	return found;
}

function extractTerminology(
	messages: readonly LhMessage[],
	chatId: string,
	unitId: string | undefined,
	stepTitles: ReadonlyMap<string, string>,
	validStepIds: ReadonlySet<string>,
): TopicEvidenceItem[] {
	const failedOutputs = failedOutputCallIds(messages);
	// Only the most recent notation can fit in the handoff. Bound prose
	// scanning independently of the full-history check and completion scans.
	let remaining = 32_768;
	const seen = new Set<string>();
	const selected: TopicEvidenceItem[] = [];
	for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
		const message = messages[i]!;
		if (message.role !== "assistant" || isTopicSeedMessage(message)) continue;
		if (message.stopReason !== "stop" && message.stopReason !== "toolUse") continue;
		const prose = userFacingTextOf(message.content, failedOutputs);
		if (!prose.length) continue;
		const stepId = uniqueSingleNodeId(message.content, validStepIds);
		const stepTitle = stepId ? stepTitles.get(stepId) : undefined;
		for (const block of prose.reverse()) {
			if (remaining <= 0) break;
			const text = citationsToReadableText(block.slice(-remaining));
			remaining -= block.length;
			for (const part of text.split(/\r?\n+|(?<=[.!])\s+(?=[A-Z*(])/).reverse()) {
				if (!DEFINITION_CUE_RE.test(part) && !MATH_NOTATION_RE.test(part) && !BOLD_DEFINITION_RE.test(part)) continue;
				const cleaned = normalizeInline(part.replace(/^[-*]\s+/, ""));
				if (cleaned.length < 8 || cleaned.endsWith("?") || INTERNAL_TOOL_NAME_RE.test(cleaned)) continue;
				const text = clipText(cleaned, MAX_TERMINOLOGY_CHARS);
				const key = text.toLowerCase();
				if (seen.has(key)) continue;
				seen.add(key);
				selected.unshift({ chatId, unitId, stepId, stepTitle, text, kind: "terminology" });
				if (selected.length === MAX_TERMINOLOGY_ITEMS) return selected;
			}
		}
	}
	return selected;
}

function findMatchingUnitCompletion(
	messages: readonly LhMessage[],
	folderId: string | undefined,
	unitId: string | undefined,
): { summary?: string; superseded?: boolean } {
	if (!folderId || !unitId) return {};

	const planInitCalls = new Set<string>();
	const completeCalls = new Set<string>();
	let latestPlanInitResultIdx = -1;
	let latestCompletion: { index: number; summary: string } | null = null;

	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === "assistant") {
			if (message.stopReason === "error" || message.stopReason === "aborted") continue;
			for (const block of message.content) {
				if (block.type !== "toolCall") continue;
				if (block.name === "plan_init") planInitCalls.add(block.id);
				if (block.name === "topic_unit_complete" && !isTopicSeedMessage(message)) {
					completeCalls.add(block.id);
				}
			}
			continue;
		}
		if (message.role !== "toolResult" || message.isError) continue;
		const details = isPlainObject(message.details) ? message.details : undefined;
		if (message.toolName === "plan_init" && planInitCalls.has(message.toolCallId)) {
			if (details?.ok !== false) latestPlanInitResultIdx = i;
			continue;
		}
		if (message.toolName === "topic_unit_complete" && completeCalls.has(message.toolCallId)) {
			if (
				details?.ok === true &&
				details.folderId === folderId &&
				details.completedUnitId === unitId &&
				typeof details.summary === "string" &&
				details.summary.trim().length > 0
			) {
				latestCompletion = { index: i, summary: details.summary };
			}
		}
	}

	if (!latestCompletion) return {};
	if (latestCompletion.index <= latestPlanInitResultIdx) return { superseded: true };
	return { summary: sanitizeText(latestCompletion.summary, MAX_WRAPUP_CHARS) };
}

function chooseNextStep(
	tree: PlanTree | undefined,
	stepMap: ReadonlyMap<
		string,
		{
			state: TopicProgressState;
			covered: boolean;
			needsReview: boolean;
			hasOpenQuestion?: boolean;
			awaitingFeedback?: boolean;
			question?: string;
			prediction?: string;
		}
	>,
): { nextStepId: string; nextStepTitle: string } | undefined {
	if (!tree || tree.nodes.length === 0) return undefined;
	const validIds = new Set(tree.nodes.map((n) => n.id));
	const uncovered = tree.nodes.filter((n) => !stepMap.get(n.id)?.covered);
	if (uncovered.length === 0) return undefined;

	// Prefer a step with an actual unanswered open question/prediction first so it is never orphaned.
	// Answered checks awaiting feedback do NOT jump ahead of an uncovered prerequisite.
	const withOpenQuestion = uncovered.find((n) => stepMap.get(n.id)?.hasOpenQuestion === true);
	if (withOpenQuestion) {
		return { nextStepId: withOpenQuestion.id, nextStepTitle: sanitizeText(withOpenQuestion.title, MAX_TITLE_CHARS) };
	}

	// Next prefer the first uncovered step whose prerequisites are all covered,
	// preserving declaration order among equally ready steps (identical to Kahn
	// topological order on a DAG).
	const ready = uncovered.find((node) =>
		tree.edges.every((edge) => {
			if (edge.to !== node.id || !validIds.has(edge.from)) return true;
			return stepMap.get(edge.from)?.covered === true;
		}),
	);
	const chosen = ready ?? uncovered[0]!;
	return { nextStepId: chosen.id, nextStepTitle: sanitizeText(chosen.title, MAX_TITLE_CHARS) };
}

function boundSteps(steps: readonly TopicStepSummary[]): TopicStepSummary[] {
	if (steps.length <= MAX_STEPS) return [...steps];
	const priority = (s: TopicStepSummary) =>
		s.openQuestion
			? 0
			: s.awaitingFeedback
				? 1
				: s.needsReview
					? 2
					: s.state === "in-progress"
						? 3
						: s.prediction
							? 4
							: !s.covered
								? 5
								: 6;
	const ranked = steps
		.map((step, index) => ({ step, index, rank: priority(step) }))
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.slice(0, MAX_STEPS)
		.sort((a, b) => a.index - b.index);
	return ranked.map((r) => r.step);
}

/**
 * Derive a compact, bounded, browser-safe learning record from a single chat.
 *
 * Reads ONLY safe public evidence: `deriveTopicProgress`, learner goals,
 * teacher prose (`userFacingTextOf`), non-dismissed check prompts/outcomes,
 * and valid matching current-plan `topic_unit_complete` summaries.
 * Compaction markers, hidden answers, tool payloads, private notes, and prior
 * synthetic topic briefs are never read.
 */
export function buildTopicLearningRecord(record: ChatRecord): TopicLearningRecord {
	const hasRealPlan = Boolean(record.tree && record.tree.nodes.length > 0);
	const tree = hasRealPlan ? record.tree! : undefined;
	const progress = deriveTopicProgress(tree, record.messages);

	const folderId = record.topicLink?.folderId;
	const unitId = record.topicLink?.unitId;
	const previousChatId = record.topicLink?.previousChatId;
	const spawnMode = record.topicLink?.spawnMode;

	const validStepIds = new Set(tree?.nodes.map((n) => n.id) ?? []);
	const stepTitles = new Map(tree?.nodes.map((n) => [n.id, sanitizeText(n.title, MAX_TITLE_CHARS)]) ?? []);

	const allSteps: TopicStepSummary[] = [];
	const checkedKnowledge: TopicEvidenceItem[] = [];
	const misses: TopicEvidenceItem[] = [];
	const clearedMissEntries: Array<[string, string[]]> = [];
	const predictions: TopicEvidenceItem[] = [];
	const urgentOutstanding: TopicEvidenceItem[] = [];
	const upcomingOutstanding: TopicEvidenceItem[] = [];

	if (tree) {
		for (const node of tree.nodes) {
			const title = stepTitles.get(node.id) ?? node.id;
			const info = progress.steps.get(node.id);
			const state: TopicProgressState = info?.state ?? "upcoming";
			const covered = info?.covered ?? false;
			const needsReview = info?.needsReview ?? false;
			const stepHasOpen = !covered && info?.hasOpenQuestion === true;
			const awaitingFeedback = !covered && !stepHasOpen && info?.awaitingFeedback === true;
			const rawOpen = stepHasOpen ? (info?.openPrediction ?? info?.question) : undefined;
			const openQuestion = typeof rawOpen === "string" && rawOpen.trim()
				? sanitizeText(rawOpen, MAX_STEP_QUESTION_CHARS)
				: undefined;
			const prediction = !covered && typeof info?.prediction === "string" && info.prediction.trim()
				? sanitizeText(info.prediction, MAX_STEP_PREDICTION_CHARS)
				: undefined;

			allSteps.push({
				stepId: node.id,
				title,
				state,
				covered,
				needsReview,
				...(awaitingFeedback ? { awaitingFeedback: true } : {}),
				...(prediction ? { prediction } : {}),
				...(openQuestion ? { openQuestion } : {}),
			});

			const baseRef = {
				chatId: record.id,
				...(unitId ? { unitId } : {}),
				stepId: node.id,
			};
			const shortLabel = clipText(title, MAX_STEP_LABEL_CHARS);

			if (covered && !needsReview) {
				checkedKnowledge.push({ ...baseRef, text: shortLabel, kind: "checked" });
			}
			if (info?.clearedMissCategories && info.clearedMissCategories.length > 0 && clearedMissEntries.length < MAX_STEPS) {
				const uniqueCleared = [...new Set(info.clearedMissCategories.filter((c) => typeof c === "string" && c.length > 0))]
					.slice(0, MAX_CLEARED_CATEGORIES_PER_STEP);
				if (uniqueCleared.length > 0) {
					clearedMissEntries.push([node.id, uniqueCleared]);
				}
			}
			if (needsReview) {
				const stepMisses = info?.misses && info.misses.length > 0
					? [...info.misses].reverse()
					: [{
							category: undefined,
							question: info?.review?.question,
							reason: info?.review?.reason ?? "missed",
						}];
				for (const miss of stepMisses) {
					const reason = miss.reason === "missed" ? "missed" : miss.reason === "unsure" ? `"I don't know"` : "needs review";
					const detail = miss.question ? `${sanitizeText(miss.question, MAX_MISS_CHARS - 20)} (${reason})` : `${shortLabel} (needs review)`;
					misses.push({
						...baseRef,
						stepTitle: shortLabel,
						text: clipText(detail, MAX_MISS_CHARS),
						kind: "miss",
						...(miss.category ? { missCategory: miss.category } : {}),
					});
				}
			}
			if (prediction && !covered) {
				predictions.push({
					...baseRef,
					stepTitle: shortLabel,
					text: clipText(`${shortLabel} — prediction: ${prediction}`, MAX_STEP_PREDICTION_CHARS),
					kind: "prediction",
				});
			}
			if (!covered) {
				if (stepHasOpen) {
					const isOpenCheck = info?.openPrediction === undefined;
					const prefix = isOpenCheck ? "Open check on" : "Open prediction on";
					const text = openQuestion ? `${prefix} ${shortLabel}: ${openQuestion}` : `${prefix} ${shortLabel}`;
					urgentOutstanding.push({
						...baseRef,
						stepTitle: shortLabel,
						text: clipText(text, MAX_OUTSTANDING_CHARS),
						kind: "pending",
					});
				} else if (awaitingFeedback) {
					const text = needsReview
						? `Awaiting feedback on ${shortLabel} (needs review)`
						: `Awaiting feedback on ${shortLabel}`;
					urgentOutstanding.push({
						...baseRef,
						stepTitle: shortLabel,
						text: clipText(text, MAX_OUTSTANDING_CHARS),
						kind: "pending",
					});
				} else if (needsReview) {
					urgentOutstanding.push({
						...baseRef,
						stepTitle: shortLabel,
						text: clipText(`Follow-up needed on ${shortLabel}`, MAX_OUTSTANDING_CHARS),
						kind: "pending",
					});
				} else if (prediction) {
					urgentOutstanding.push({
						...baseRef,
						stepTitle: shortLabel,
						text: clipText(`Teach & check predicted step: ${shortLabel}`, MAX_OUTSTANDING_CHARS),
						kind: "pending",
					});
				} else if (state === "in-progress") {
					urgentOutstanding.push({
						...baseRef,
						stepTitle: shortLabel,
						text: clipText(`In progress: ${shortLabel}`, MAX_OUTSTANDING_CHARS),
						kind: "pending",
					});
				} else {
					upcomingOutstanding.push({
						...baseRef,
						stepTitle: shortLabel,
						text: clipText(`Upcoming: ${shortLabel}`, MAX_OUTSTANDING_CHARS),
						kind: "pending",
					});
				}
			}
		}
	}

	const allCovered = hasRealPlan && progress.allCovered;
	const hasOpenQuestion = progress.hasOpenQuestion;
	const hasWork =
		record.messages.some((m) => (m.role === "user" || m.role === "assistant") && !isTopicSeedMessage(m)) ||
		hasOpenQuestion ||
		allSteps.some((s) => s.state !== "upcoming");

	const completion = findMatchingUnitCompletion(record.messages, folderId, unitId);
	const wrapUp = allCovered && !hasOpenQuestion ? completion.summary : undefined;
	const completed = Boolean(wrapUp);
	const state: TopicProgressState = completed ? "complete" : progress.state;

	const isOriginalLesson = !spawnMode && !previousChatId;
	const extractedGoal = extractGoal(record.messages, record.id, unitId, isOriginalLesson);
	const terminology = extractTerminology(record.messages, record.id, unitId, stepTitles, validStepIds);
	const next = chooseNextStep(tree, progress.steps);
	const nextStepInfo = next ? progress.steps.get(next.nextStepId) : undefined;

	let suggestedAction: string | undefined;
	if (hasOpenQuestion) {
		suggestedAction = next && nextStepInfo?.hasOpenQuestion
			? `Finish the open check on "${next.nextStepTitle}" before advancing.`
			: "Finish the open check before advancing.";
	} else if (completed) {
		suggestedAction = misses.length > 0
			? `Unit complete — revisit ${misses.length} flagged concept${misses.length === 1 ? "" : "s"} in the next relevant unit.`
			: "Unit complete — advance to the next ready unit.";
	} else if (allCovered) {
		suggestedAction = "All steps covered — wrap up and complete this unit.";
	} else if (next && nextStepInfo?.awaitingFeedback) {
		suggestedAction = nextStepInfo.needsReview
			? `Give feedback on "${next.nextStepTitle}" and revisit the missed concept.`
			: `Give feedback on "${next.nextStepTitle}" to finish this step.`;
	} else if (next && nextStepInfo?.prediction && !nextStepInfo.covered) {
		suggestedAction = `Resolve the prediction on "${next.nextStepTitle}", teach it, and check understanding.`;
	} else if (next && nextStepInfo?.needsReview) {
		suggestedAction = `Give feedback and re-check "${next.nextStepTitle}".`;
	} else if (next) {
		suggestedAction = `Continue with "${next.nextStepTitle}".`;
	} else if (!hasRealPlan) {
		suggestedAction = "Propose this unit's lesson plan and confirm with the learner.";
	}

	const outstanding = [...urgentOutstanding, ...upcomingOutstanding].slice(0, MAX_OUTSTANDING_ITEMS);

	return {
		chatId: record.id,
		title: sanitizeText(record.title || record.id, MAX_TITLE_CHARS),
		...(folderId ? { folderId } : {}),
		...(unitId ? { unitId } : {}),
		...(previousChatId ? { previousChatId } : {}),
		...(spawnMode ? { spawnMode } : {}),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		...(tree ? { planVersion: tree.version } : {}),
		hasWork,
		allCovered,
		hasOpenQuestion,
		state,
		completed,
		...(completion.superseded && { completionSuperseded: true }),
		...(extractedGoal ? { goal: extractedGoal.goal, goalProvenance: extractedGoal.goalProvenance } : {}),
		...(wrapUp ? { wrapUp } : {}),
		steps: boundSteps(allSteps),
		checkedKnowledge: checkedKnowledge.slice(-MAX_CHECKED_ITEMS),
		terminology,
		misses: misses.slice(0, MAX_MISS_ITEMS),
		...(clearedMissEntries.length > 0 ? { clearedMissCategories: Object.fromEntries(clearedMissEntries) } : {}),
		predictions: predictions.slice(0, MAX_PREDICTION_ITEMS),
		outstanding,
		...(suggestedAction ? { suggestedAction: clipText(suggestedAction, MAX_SUGGESTED_ACTION_CHARS) } : {}),
		...(next ? { nextStepId: next.nextStepId, nextStepTitle: next.nextStepTitle } : {}),
	};
}

function interleaveBySource<T>(lists: readonly (readonly T[])[]): T[] {
	const out: T[] = [];
	const maxLen = lists.reduce((max, list) => Math.max(max, list.length), 0);
	for (let round = 0; round < maxLen; round++) {
		for (const list of lists) {
			if (round < list.length) out.push(list[round]!);
		}
	}
	return out;
}

function dedupeEvidence(items: readonly TopicEvidenceItem[]): TopicEvidenceItem[] {
	const seen = new Set<string>();
	const out: TopicEvidenceItem[] = [];
	for (const item of items) {
		const key = `${item.chatId}|${item.stepId ?? ""}|${item.missCategory ?? ""}|${item.text.toLowerCase()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(item);
	}
	return out;
}

function dedupeLabels(labels: readonly string[], limit: number): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of labels) {
		const clean = normalizeInline(raw);
		if (!clean) continue;
		const key = clean.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(clipText(clean, 64));
		if (out.length >= limit) break;
	}
	return out;
}

function joinNatural(items: readonly string[]): string {
	if (items.length === 0) return "";
	if (items.length === 1) return items[0]!;
	if (items.length === 2) return `${items[0]} and ${items[1]}`;
	return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

function formatSourceRef(item: TopicEvidenceItem): string {
	const unitPart = item.unitId ? ` | ${item.unitId}` : "";
	const stepPart = item.stepId ? `#${item.stepId}` : "";
	return `[${item.chatId}${unitPart}${stepPart}]`;
}

function packSectionLines(
	heading: string,
	lines: readonly string[],
	budget: number,
): string | null {
	if (lines.length === 0 || budget <= heading.length + 4) return null;
	const out: string[] = [heading];
	let used = heading.length;
	for (const line of lines) {
		const nextCost = 1 + line.length;
		if (used + nextCost > budget) {
			if (out.length === 1) {
				const room = budget - used - 1;
				if (room >= 16) out.push(clipText(line, room));
			}
			break;
		}
		out.push(line);
		used += nextCost;
	}
	return out.length > 1 ? out.join("\n") : null;
}

function resolvePriorityLearningRecords(opts: BuildPedagogicalHandoffBriefOptions): TopicLearningRecord[] {
	const raw = opts.learningRecords !== undefined
		? opts.learningRecords
		: [...(opts.sourceRecords ?? [])].reverse().map(buildTopicLearningRecord);
	const seen = new Set<string>();
	const ordered: TopicLearningRecord[] = [];
	for (const rec of raw) {
		if (seen.has(rec.chatId)) continue;
		seen.add(rec.chatId);
		ordered.push(rec);
	}
	return ordered;
}

function isOpenPendingItem(item: TopicEvidenceItem): boolean {
	return item.text.startsWith("Open check on ") || item.text.startsWith("Open prediction on ");
}

function outstandingRank(item: TopicEvidenceItem): number {
	if (isOpenPendingItem(item)) return 0;
	if (item.text.startsWith("Awaiting feedback on ")) return 1;
	if (item.text.startsWith("Follow-up needed on ")) return 2;
	if (item.text.startsWith("Teach & check predicted step: ")) return 3;
	if (item.text.startsWith("In progress: ")) return 4;
	return 5;
}

function readClearedCategories(record: TopicLearningRecord): Map<string, Set<string>> {
	const map = new Map<string, Set<string>>();
	if (!record.clearedMissCategories || !isPlainObject(record.clearedMissCategories)) return map;
	for (const [stepId, categories] of Object.entries(record.clearedMissCategories)) {
		if (!Array.isArray(categories)) continue;
		const set = new Set<string>();
		for (const category of categories) {
			if (typeof category === "string" && category.length > 0) {
				set.add(category);
				if (set.size >= MAX_CLEARED_CATEGORIES_PER_STEP) break;
			}
		}
		if (set.size > 0) map.set(stepId, set);
	}
	return map;
}

function mergeClearedCategories(
	current: ReadonlyMap<string, ReadonlySet<string>>,
	carried: ReadonlyMap<string, ReadonlySet<string>>,
): Record<string, string[]> | undefined {
	const merged = new Map<string, Set<string>>();
	const addFrom = (source: ReadonlyMap<string, ReadonlySet<string>>) => {
		for (const [stepId, categories] of source) {
			let target = merged.get(stepId);
			if (!target) {
				if (merged.size >= MAX_STEPS) continue;
				target = new Set<string>();
				merged.set(stepId, target);
			}
			for (const category of categories) {
				if (target.size >= MAX_CLEARED_CATEGORIES_PER_STEP) break;
				target.add(category);
			}
		}
	};
	addFrom(current);
	addFrom(carried);
	if (merged.size === 0) return undefined;
	return Object.fromEntries([...merged.entries()].map(([stepId, categories]) => [stepId, [...categories]]));
}

/**
 * Pure helper for merging carried step evidence (e.g., an earlier split part
 * evaluated against the destination's remaining `PlanTree`) into `current`
 * evidence without mutating either input or erasing provenance.
 *
 * - Preserves `carried` misses unless cleared by a matching category in
 *   `current.clearedMissCategories` (for categorized misses) or cleanly covered
 *   in `current` (for legacy uncategorized misses). Drops any step with an
 *   unresolved miss from `checkedKnowledge` and marks it `needsReview: true`
 *   in `steps`.
 * - Preserves `carried` predictions unless `current` covered that step, recorded a newer prediction,
 *   or already has an open/awaiting-feedback check on it.
 * - Merges `outstanding` items by step urgency so actionable carried items (`Open check`,
 *   `Open prediction`, `Awaiting feedback`, `Follow-up needed`, `Teach & check predicted step`)
 *   beat weaker `Upcoming:` / `In progress:` entries while dropping covered steps.
 * - Selects the best goal across both records with original `goalProvenance`.
 * - Honors `opts.preferCarriedNextStep` for choosing the continuation step.
 */
export function mergeCarriedTopicEvidence(
	current: TopicLearningRecord,
	carried: TopicLearningRecord,
	opts?: MergeCarriedTopicEvidenceOptions,
): TopicLearningRecord {
	const currentCoveredClean = new Set<string>();
	const currentCovered = new Set<string>();
	const currentHasCheckOrOpen = new Set<string>();

	for (const step of current.steps) {
		if (step.covered) {
			currentCovered.add(step.stepId);
			if (!step.needsReview) currentCoveredClean.add(step.stepId);
		} else if (step.openQuestion !== undefined || step.awaitingFeedback === true) {
			currentHasCheckOrOpen.add(step.stepId);
		}
	}
	for (const item of current.checkedKnowledge) {
		if (item.stepId) {
			currentCovered.add(item.stepId);
			currentCoveredClean.add(item.stepId);
		}
	}

	const currentCleared = readClearedCategories(current);
	const carriedCleared = readClearedCategories(carried);

	const currentPredictionSteps = new Set<string>();
	for (const item of current.predictions) {
		if (item.stepId) currentPredictionSteps.add(item.stepId);
	}

	const sameChat = current.chatId === carried.chatId;

	const filteredCarriedMisses = carried.misses.filter((item) => {
		if (!item.stepId) return true;
		if (item.missCategory !== undefined) {
			return !currentCleared.get(item.stepId)?.has(item.missCategory);
		}
		return !currentCoveredClean.has(item.stepId);
	});
	const misses = dedupeEvidence(
		interleaveBySource(sameChat ? [filteredCarriedMisses, current.misses] : [current.misses, filteredCarriedMisses]),
	).slice(0, MAX_MISS_ITEMS);
	const unresolvedMissSteps = new Set<string>();
	for (const item of misses) {
		if (item.stepId) unresolvedMissSteps.add(item.stepId);
	}
	const checkedKnowledge = unresolvedMissSteps.size > 0
		? current.checkedKnowledge.filter((item) => !item.stepId || !unresolvedMissSteps.has(item.stepId))
		: current.checkedKnowledge;
	const steps = unresolvedMissSteps.size > 0
		? current.steps.map((step) => {
				if (!unresolvedMissSteps.has(step.stepId) || step.needsReview) return step;
				return {
					...step,
					needsReview: true,
					...(!step.covered && step.openQuestion === undefined ? { state: "needs-review" as const } : {}),
				};
			})
		: current.steps;
	const clearedMissCategories = mergeClearedCategories(currentCleared, carriedCleared);

	const filteredCarriedPredictions = carried.predictions.filter(
		(item) =>
			!item.stepId ||
			(!currentCovered.has(item.stepId) &&
				!currentPredictionSteps.has(item.stepId) &&
				!currentHasCheckOrOpen.has(item.stepId)),
	);
	const predictions = dedupeEvidence(
		interleaveBySource(
			sameChat
				? [filteredCarriedPredictions, current.predictions]
				: [current.predictions, filteredCarriedPredictions],
		),
	).slice(0, MAX_PREDICTION_ITEMS);

	const outstandingSeed: Array<{ item: TopicEvidenceItem; rank: number; order: number }> = [];
	let seq = 0;

	const orderedOutstandingSources = sameChat
		? [
				{ items: carried.outstanding, fromCarried: true },
				{ items: current.outstanding, fromCarried: false },
			]
		: [
				{ items: current.outstanding, fromCarried: false },
				{ items: carried.outstanding, fromCarried: true },
			];

	const bestByStep = new Map<string, { item: TopicEvidenceItem; rank: number; fromCarried: boolean; order: number }>();
	const unstepped: Array<{ item: TopicEvidenceItem; rank: number; order: number }> = [];

	for (const source of orderedOutstandingSources) {
		for (const item of source.items) {
			if (source.fromCarried && item.stepId && currentCovered.has(item.stepId)) continue;
			const rank = outstandingRank(item);
			if (!item.stepId) {
				unstepped.push({ item, rank, order: seq++ });
				continue;
			}
			const existing = bestByStep.get(item.stepId);
			if (!existing) {
				bestByStep.set(item.stepId, { item, rank, fromCarried: source.fromCarried, order: seq++ });
				continue;
			}
			if (rank < existing.rank || (rank === existing.rank && existing.fromCarried && !source.fromCarried)) {
				bestByStep.set(item.stepId, { item, rank, fromCarried: source.fromCarried, order: seq++ });
			}
		}
	}

	for (const entry of bestByStep.values()) {
		outstandingSeed.push({ item: entry.item, rank: entry.rank, order: entry.order });
	}
	for (const entry of unstepped) {
		outstandingSeed.push(entry);
	}
	outstandingSeed.sort((a, b) => a.rank - b.rank || a.order - b.order);
	const outstanding = dedupeEvidence(outstandingSeed.map((entry) => entry.item)).slice(0, MAX_OUTSTANDING_ITEMS);

	const bestGoal = pickBestGoalRecord([current, carried]);
	const chosenNext = opts?.preferCarriedNextStep
		? carried.nextStepId !== undefined
			? { nextStepId: carried.nextStepId, nextStepTitle: carried.nextStepTitle }
			: current.nextStepId !== undefined
				? { nextStepId: current.nextStepId, nextStepTitle: current.nextStepTitle }
				: undefined
		: current.nextStepId !== undefined
			? { nextStepId: current.nextStepId, nextStepTitle: current.nextStepTitle }
			: carried.nextStepId !== undefined
				? { nextStepId: carried.nextStepId, nextStepTitle: carried.nextStepTitle }
				: undefined;

	const {
		goal: _prevGoal,
		goalProvenance: _prevGoalProv,
		clearedMissCategories: _prevCleared,
		nextStepId: _prevNextId,
		nextStepTitle: _prevNextTitle,
		...base
	} = current;

	return {
		...base,
		steps,
		checkedKnowledge,
		...(bestGoal?.goal
			? {
					goal: bestGoal.goal,
					...(bestGoal.goalProvenance ? { goalProvenance: { ...bestGoal.goalProvenance } } : {}),
				}
			: {}),
		misses,
		...(clearedMissCategories ? { clearedMissCategories } : {}),
		predictions,
		outstanding,
		...(chosenNext
			? {
					nextStepId: chosenNext.nextStepId,
					...(chosenNext.nextStepTitle !== undefined ? { nextStepTitle: chosenNext.nextStepTitle } : {}),
				}
			: {}),
	};
}

function buildLearnerBullets(
	opts: BuildPedagogicalHandoffBriefOptions,
	records: readonly TopicLearningRecord[],
	primary: TopicLearningRecord | undefined,
	balancedMisses: readonly TopicEvidenceItem[],
	balancedChecked: readonly TopicEvidenceItem[],
	balancedPredictions: readonly TopicEvidenceItem[],
	openPending: readonly TopicEvidenceItem[],
): string[] {
	const bullets: string[] = [];
	const target = normalizeInline(opts.targetUnitTitle);
	// Only a split's own pending work can tell the learner what to do first.
	let pendingBullet: string | undefined;
	if (opts.targetMode === "split" && openPending.length > 0) {
		const labels = dedupeLabels(openPending.map((item) => item.stepTitle ?? item.text), MAX_LEARNER_ITEM_LABELS);
		pendingBullet = `We'll pick up ${joinNatural(labels)} first.`;
	} else if (balancedMisses.length > 0) {
		const labels = dedupeLabels(balancedMisses.map((item) => item.stepTitle ?? item.text), Math.max(MAX_LEARNER_ITEM_LABELS, records.length));
		pendingBullet = `We'll revisit ${joinNatural(labels)}.`;
	} else if (balancedPredictions.length > 0 && opts.targetMode === "split") {
		const labels = dedupeLabels(balancedPredictions.map((item) => item.stepTitle ?? item.text), MAX_LEARNER_ITEM_LABELS);
		pendingBullet = `We'll check your prediction on ${joinNatural(labels)}.`;
	}

	// Priority 2: checked knowledge only (never predictions or unanswered steps).
	let checkedBullet: string | undefined;
	const checkedLabels = dedupeLabels(
		balancedChecked.map((item) => item.stepTitle ?? item.text),
		MAX_LEARNER_ITEM_LABELS,
	);
	if (checkedLabels.length > 0) {
		checkedBullet = `You checked ${joinNatural(checkedLabels)}.`;
	} else if (opts.completedUnitTitles.length > 0) {
		const unitLabels = dedupeLabels(opts.completedUnitTitles, MAX_LEARNER_ITEM_LABELS);
		if (unitLabels.length > 0) checkedBullet = `Completed so far: ${joinNatural(unitLabels)}.`;
	}

	// Priority 3: continuation point (split) or goal / upcoming unit context.
	let nextBullet: string | undefined;
	const goal = pickBestGoalRecord(records)?.goal;
	if (opts.targetMode === "split" && primary?.nextStepTitle) {
		nextBullet = `Next up: ${clipText(primary.nextStepTitle, 100)}.`;
	} else if (goal) {
		nextBullet = `Goal: ${clipText(goal, 120)}.`;
	} else if (opts.targetMode === "unit" && balancedPredictions.length > 0 && !pendingBullet?.includes("prediction")) {
		const labels = dedupeLabels(balancedPredictions.map((item) => item.stepTitle ?? item.text), 2);
		if (labels.length > 0) nextBullet = `Still to explore: ${joinNatural(labels)}.`;
	}

	// Emit up to 3 bullets, keeping pending/revisit first if room is tight.
	if (checkedBullet && bullets.length < MAX_LEARNER_BULLETS) bullets.push(checkedBullet);
	if (pendingBullet && bullets.length < MAX_LEARNER_BULLETS) bullets.push(pendingBullet);
	if (nextBullet && bullets.length < MAX_LEARNER_BULLETS) bullets.push(nextBullet);
	if (bullets.length === 0) {
		bullets.push(`Starting ${clipText(target, 100)} with no completed checks recorded yet.`);
	}
	// Goals and step titles often already end with sentence punctuation.
	return bullets.slice(0, MAX_LEARNER_BULLETS).map(line => line.replace(/([.!?…。！？])\.$/u, "$1"));
}

function renderLearnerBrief(
	topicTitle: string,
	targetUnitTitle: string,
	targetMode: "unit" | "split",
	bullets: readonly string[],
	maxChars: number,
): { markdownBrief: string; assessment: ProbeAssessment } {
	const summary = targetMode === "unit"
		? clipText(`Continuing ${normalizeInline(targetUnitTitle)} in ${normalizeInline(topicTitle)}.`, 180)
		: clipText(`Continuing ${normalizeInline(targetUnitTitle)} from where you left off.`, 180);

	if (maxChars <= 0) {
		return {
			markdownBrief: "",
			assessment: {
				strands: [{ strand: TOPIC_SAFE_RECAP_STRAND, assessment: LEGACY_TOPIC_FALLBACK_TEXT }],
				summary,
			},
		};
	}

	const header = `${TOPIC_SAFE_RECAP_STRAND} — ${normalizeInline(targetUnitTitle)}`;
	const buildBulletLines = (list: readonly string[]) => list.map((b) => `- ${b}`).join("\n");
	const assemble = (list: readonly string[]) => `${header}\n\n${buildBulletLines(list)}`;

	let chosen = [...bullets];
	let markdownBrief = assemble(chosen);
	if (markdownBrief.length > maxChars) {
		// Trim lowest-priority bullets first: next/goal (last), then checked, preserving revisit/pending.
		const revisit = chosen.find((b) => b.startsWith("We'll "));
		const checked = chosen.find((b) => b.startsWith("You checked ") || b.startsWith("Completed so far: "));
		const rest = chosen.filter((b) => b !== revisit && b !== checked);
		const candidates: string[][] = [];
		if (revisit && checked) candidates.push([checked, revisit]);
		if (revisit) candidates.push([revisit]);
		if (checked) candidates.push([checked]);
		if (rest.length > 0) candidates.push([rest[0]!]);

		for (const candidate of candidates) {
			const text = assemble(candidate);
			if (text.length <= maxChars) {
				chosen = candidate;
				markdownBrief = text;
				break;
			}
		}
		if (markdownBrief.length > maxChars) {
			const fallbackBody = buildBulletLines(revisit ? [revisit] : chosen);
			markdownBrief = clipText(`${header}\n\n${fallbackBody}`, maxChars);
			chosen = [clipText(revisit ?? chosen[0] ?? "", Math.max(0, maxChars))];
		}
	}

	const assessmentText = clipText(
		chosen.filter(Boolean).map((b) => `- ${b}`).join("\n") || LEGACY_TOPIC_FALLBACK_TEXT,
		maxChars,
	);
	const assessmentSummary = summary.length <= maxChars ? summary : undefined;

	return {
		markdownBrief,
		assessment: {
			strands: [{ strand: TOPIC_SAFE_RECAP_STRAND, assessment: assessmentText }],
			...(assessmentSummary ? { summary: assessmentSummary } : {}),
		},
	};
}

function renderTeacherBrief(
	opts: BuildPedagogicalHandoffBriefOptions,
	records: readonly TopicLearningRecord[],
	primary: TopicLearningRecord | undefined,
	balancedMisses: readonly TopicEvidenceItem[],
	balancedChecked: readonly TopicEvidenceItem[],
	balancedPredictions: readonly TopicEvidenceItem[],
	balancedTerminology: readonly TopicEvidenceItem[],
	balancedPending: readonly TopicEvidenceItem[],
): string {
	const topic = normalizeInline(opts.topicTitle);
	const target = normalizeInline(opts.targetUnitTitle);
	const nextStepText = primary?.nextStepTitle
		? `"${primary.nextStepTitle}"${primary.nextStepId ? ` (${primary.nextStepId})` : ""}`
		: undefined;

	const expectedAction = opts.ongoing
		? "Continue the current lesson. Use earlier evidence when relevant and honor any later corrections."
		: opts.targetMode === "split"
		? nextStepText
			? `The remaining plan_init tree is already approved. Do NOT re-plan. Resume directly at ${nextStepText}.`
			: "The remaining plan_init tree is already approved. Do NOT re-plan. Resume directly at the first ready remaining step."
		: balancedMisses.length > 0
			? "Propose this unit's plan_init building on covered prerequisites without re-probing settled ground, weave the flagged misses below into teaching, and confirm the plan before teaching checks."
			: "Propose this unit's plan_init building on covered prerequisites without re-probing settled ground, and confirm the plan before teaching checks.";

	const header = [
		`Topic: ${topic} — Target: ${target} (mode: ${opts.targetMode})`,
		`Next action: ${expectedAction}`,
		"Audience: teacher-only internal context; do not quote as learner speech.",
	].join("\n");

	const sections: string[] = [header];
	let remaining = TEACHER_BRIEF_MAX_CHARS - header.length;

	const appendSection = (heading: string, lines: readonly string[], cap: number) => {
		const budget = Math.min(remaining - 2, cap);
		if (budget <= heading.length + 4 || lines.length === 0) return;
		const section = packSectionLines(heading, lines, budget);
		if (!section) return;
		sections.push(section);
		remaining -= section.length + 2;
	};

	// 1. Continuation point & pending work (reserved first so it is never crowded out).
	const pendingLines: string[] = [];
	if (opts.targetMode === "split" && primary?.nextStepTitle) {
		pendingLines.push(`- [${primary.chatId}${primary.unitId ? ` | ${primary.unitId}` : ""}${primary.nextStepId ? `#${primary.nextStepId}` : ""}] Continuation point: ${primary.nextStepTitle}`);
	}
	for (const item of balancedPending) {
		pendingLines.push(`- ${formatSourceRef(item)} ${item.text}`);
	}
	for (const item of balancedPredictions) {
		pendingLines.push(`- ${formatSourceRef(item)} Prediction (NOT taught or checked yet): ${item.text}`);
	}
	appendSection("Pending work & continuation:", pendingLines, 1_500);

	// 2. Misses / misconceptions balanced round-robin across ALL direct parents.
	const missLines = balancedMisses.map((item) => `- ${formatSourceRef(item)} ${item.text}`);
	appendSection("Misses & misconceptions to revisit:", missLines, 2_200);

	// 3. Learner goal (active explicit goal during ongoing runtime instructions;
	// otherwise newest explicit across all parents; implicit opener only as fallback).
	const activeExplicitGoal =
		opts.ongoing &&
		opts.activeGoal &&
		opts.activeGoal.goal.trim().length > 0 &&
		opts.activeGoal.goalProvenance.source === "explicit"
			? {
					goal: clipText(normalizeInline(opts.activeGoal.goal), MAX_GOAL_CHARS),
					goalProvenance: opts.activeGoal.goalProvenance,
				}
			: undefined;
	const goalRecord = activeExplicitGoal ?? pickBestGoalRecord(records);
	if (goalRecord?.goal) {
		const prov = goalRecord.goalProvenance;
		const goalChatId = prov?.chatId ?? ("chatId" in goalRecord ? goalRecord.chatId : "");
		const goalUnitId = prov ? prov.unitId : ("unitId" in goalRecord ? goalRecord.unitId : undefined);
		const meta = [prov?.source, prov?.at].filter(Boolean).join(" ");
		appendSection(
			"Learner goal:",
			[`- [${goalChatId}${goalUnitId ? ` | ${goalUnitId}` : ""}]${meta ? ` (${meta})` : ""} ${goalRecord.goal}`],
			360,
		);
	}

	// 4. Checked knowledge & topic progression (strictly covered && !needsReview).
	const checkedLines: string[] = [
		`- Completed units: ${opts.completedUnitTitles.length > 0 ? opts.completedUnitTitles.join(", ") : "None yet"}`,
		`- Upcoming units: ${opts.upcomingUnitTitles.length > 0 ? opts.upcomingUnitTitles.join(", ") : "None remaining after this unit"}`,
	];
	for (const item of balancedChecked) {
		checkedLines.push(`- ${formatSourceRef(item)} ${item.text}`);
	}
	appendSection("Checked knowledge & progression:", checkedLines, 1_100);

	// 5. Public wrap-ups from valid matching topic_unit_complete results.
	const wrapUpLines = records
		.filter((r): r is TopicLearningRecord & { wrapUp: string } => Boolean(r.wrapUp))
		.map((r) => `- [${r.chatId}${r.unitId ? ` | ${r.unitId}` : ""}] ${r.wrapUp}`);
	appendSection("Previous unit wrap-ups:", wrapUpLines, 800);

	// 6. Key terminology & notation (trimmed first under tight budgets).
	const termLines = balancedTerminology.map((item) => `- ${formatSourceRef(item)} ${item.text}`);
	appendSection("Definitions & notation:", termLines, remaining);

	return clipText(sections.join("\n\n"), TEACHER_BRIEF_MAX_CHARS);
}

/**
 * Deterministically build separate audience-specific handoff outputs from
 * compact `TopicLearningRecord`s (priority-ordered by caller) or fallback
 * `sourceRecords`.
 *
 * - `markdownBrief` and `assessment` share a concise learner-safe recap
 *   (3 short bullets, `TOPIC_SAFE_RECAP_STRAND`, no raw compaction, no hidden
 *   answers, no teacher instructions, bounded by `maxChars`).
 * - `teacherBrief` is a separate <= 6,000-char context string with provenance
 *   (`[chatId | unitId#stepId]`), pending work and balanced misses across all
 *   direct parents reserved first, terminology trimmed first.
 */
export function buildPedagogicalHandoffBrief(
	opts: BuildPedagogicalHandoffBriefOptions,
): PedagogicalHandoffBrief {
	const maxChars =
		opts.maxChars !== undefined && Number.isFinite(opts.maxChars)
			? Math.max(0, Math.floor(opts.maxChars))
			: DEFAULT_LEARNER_BRIEF_MAX_CHARS;

	const records = resolvePriorityLearningRecords(opts);
	const primary = opts.splitSourceChatId === undefined
		? records[0]
		: records.find(record => record.chatId === opts.splitSourceChatId);
	// Other prerequisites may have their own open questions. They remain
	// answerable there and must not displace this continuation's review list.
	const pendingSources = opts.targetMode === "split" ? (primary ? [primary] : []) : records;

	const balancedMisses = dedupeEvidence(interleaveBySource(records.map((r) => r.misses)));
	const balancedChecked = dedupeEvidence(interleaveBySource(records.map((r) => r.checkedKnowledge)));
	const balancedPredictions = dedupeEvidence(interleaveBySource(pendingSources.map((r) => r.predictions)));
	const balancedTerminology = dedupeEvidence(interleaveBySource(records.map((r) => r.terminology)));
	// A real split is only accepted with no open questions. A question
	// found later (even on the direct predecessor) was reopened in that
	// part and cannot be answered in the destination. An uncommitted preview
	// can still explain what needs answering before the split.
	const committedSplit = opts.targetMode === "split" && opts.splitSourceChatId !== undefined;
	const balancedPending = dedupeEvidence(
		interleaveBySource(pendingSources.map((r) => r.outstanding.filter((item) =>
			!item.text.startsWith("Upcoming:") && !(committedSplit && isOpenPendingItem(item)),
		))),
	);
	const openPending = balancedPending.filter(isOpenPendingItem);

	const learnerBullets = buildLearnerBullets(
		opts,
		records,
		primary,
		balancedMisses,
		balancedChecked,
		balancedPredictions,
		openPending,
	);
	const { markdownBrief, assessment } = renderLearnerBrief(
		opts.topicTitle,
		opts.targetUnitTitle,
		opts.targetMode,
		learnerBullets,
		maxChars,
	);
	const teacherBrief = renderTeacherBrief(
		opts,
		records,
		primary,
		balancedMisses,
		balancedChecked,
		balancedPredictions,
		balancedTerminology,
		balancedPending,
	);

	return { markdownBrief, assessment, teacherBrief };
}
