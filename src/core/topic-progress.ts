/**
 * FORK (multi-session topics): pure, browser-safe, occurrence-matched lesson
 * progress derivation for multi-session Topics.
 *
 * Reads the current session PlanTree and native/plugin teaching questions,
 * learner answers, cancellations/dismissals, failures, and completed teacher
 * feedback turns in linear time (zero O(M^2) tail slices).
 *
 * Keep `derivePlanStatusesLh` (src/core/contracts/plan.ts) for diagram node
 * highlighting; use `deriveTopicProgress` for coverage, completion guards,
 * split eligibility, review flags, and handoff/UI status.
 *
 * `'complete'` is a unit-level state applied by view logic only after a valid
 * teacher `topic_unit_complete` conclusion; this module never emits it.
 */

import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { citationsToReadableText } from "./citations.ts";
import {
	ANTIGRAVITY_POSE_METADATA_UNAVAILABLE,
	ANTIGRAVITY_POSE_UNSYNCHRONIZED,
	ANTIGRAVITY_PROVIDER,
	antigravityPoseErrorId,
} from "./contracts/antigravity.ts";
import type { PlanTree } from "./contracts/plan.ts";
import {
	failedOutputCallIds,
	isTopicSeedMessage,
	pluginQuestionResultMatches,
	userFacingTextOf,
	type LhMessage,
} from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import {
	readPluginQuestionAnswer,
	readPluginQuestionCancellation,
	readPluginQuestionMessageAnnotation,
	type PluginQuestionAnnotationRead,
	type PluginQuestionOccurrence,
	type PluginQuestionSnapshot,
} from "./plugin-questions.ts";
import { normalizeQuizType, type QuestionAnswerData } from "./question-core.ts";
import { parseQuestionInput } from "./tool-parts.ts";

export type TopicProgressState =
	| "upcoming"
	| "in-progress"
	| "needs-review"
	| "covered"
	| "complete";

export interface TopicStepMiss {
	/** Origin clearing category: `"native"` or `"plugin:<pluginId>:<typeId>"`. */
	category: string;
	question?: string;
	reason: "missed" | "unsure" | "plugin";
}

export interface TopicStepProgress {
	state: TopicProgressState;
	covered: boolean;
	needsReview: boolean;
	/** True only while an unanswered answerable or streaming question/prediction is open on this step. */
	hasOpenQuestion?: boolean;
	/** True when the learner answered a check on this step and completed feedback has not arrived yet. */
	awaitingFeedback?: boolean;
	question?: string;
	/** An answered prediction still awaiting a teaching check and feedback. */
	prediction?: string;
	openPrediction?: string;
	/** Last unresolved miss. A later ungraded question must not change its wording. */
	review?: { question: string; reason: "missed" | "unsure" | "plugin" };
	/** Unresolved misses grouped by clearing category, in recency order. */
	misses?: TopicStepMiss[];
	/** Clearing categories resolved by a passing check with completed feedback in this session. */
	clearedMissCategories?: string[];
}

export interface TopicProgress {
	steps: Map<string, TopicStepProgress>;
	allCovered: boolean;
	hasOpenQuestion: boolean;
	state: TopicProgressState;
}

interface ToolResultEntry {
	index: number;
	message: LhMessage & ToolResultMessage;
}

type CheckOutcome = "pass" | "plugin-pass" | "miss" | "neutral";

interface StepAccumulator {
	covered: boolean;
	needsReview: boolean;
	hasAnsweredCheck: boolean;
	hasInterruptedCheck: boolean;
	hasOpenCheck: boolean;
	hasOpenPrediction: boolean;
	openPrediction?: string;
	hasPrediction: boolean;
	question?: string;
	prediction?: string;
	review?: TopicStepProgress["review"];
	/** Unresolved misses keyed by source (`native:quiz`, `native:explain`, `plugin:<id>:<type>`), in recency order. */
	unresolvedMisses: Map<string, TopicStepProgress["review"] | undefined>;
	/** Clearing categories (`native` or `plugin:<id>:<type>`) cleared by a passing check with completed feedback. */
	clearedMissCategories: Set<string>;
}

function missCategoryOf(sourceKey: string): string {
	return sourceKey.startsWith("plugin:") ? sourceKey : "native";
}

const QUESTION_LABEL_MAX_CHARS = 200;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function cleanLabel(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const cleaned = citationsToReadableText(raw).replace(/\s+/g, " ").trim();
	if (!cleaned) return undefined;
	if (cleaned.length <= QUESTION_LABEL_MAX_CHARS) return cleaned;
	return `${cleaned.slice(0, QUESTION_LABEL_MAX_CHARS - 1)}…`;
}

function isLiveQuestionPlaceholder(message: LhMessage): boolean {
	return (
		message.role === "toolResult" &&
		message.id.startsWith("c_") &&
		!message.isError &&
		message.details === null &&
		(QUESTION_TOOLS as readonly string[]).includes(message.toolName)
	);
}

function isNativePoseErrorSnapshot(message: LhMessage): boolean {
	return (
		message.role === "assistant" &&
		message.provider === ANTIGRAVITY_PROVIDER &&
		message.stopReason === "error" &&
		(message.errorMessage === ANTIGRAVITY_POSE_UNSYNCHRONIZED ||
			message.errorMessage === ANTIGRAVITY_POSE_METADATA_UNAVAILABLE)
	);
}

function isSyntheticConcludeMessage(message: LhMessage & AssistantMessage): boolean {
	return (
		message.provider === "synthetic" &&
		message.api === "faux" &&
		message.model === "synthetic-conclude"
	);
}

function isValidNativeAnswerDetails(
	toolName: "quiz" | "explain",
	details: unknown,
): { kind: "dismissed" } | { kind: "answered"; data: Partial<QuestionAnswerData> } | { kind: "invalid" } {
	if (!isPlainObject(details)) return { kind: "invalid" };
	if (details.dismissed === true) return { kind: "dismissed" };
	const data = details as Partial<QuestionAnswerData>;
	if (data.kind !== toolName || (data.tool && data.tool !== toolName)) return { kind: "invalid" };
	if (
		typeof data.questionText !== "string" ||
		typeof data.dontKnow !== "boolean" ||
		!Array.isArray(data.answers) ||
		typeof data.answeredAt !== "string"
	) {
		return { kind: "invalid" };
	}
	return { kind: "answered", data };
}

function classifyNativeOutcome(toolName: "quiz" | "explain", data: Partial<QuestionAnswerData>): CheckOutcome {
	if (data.dontKnow === true || data.correct === false) return "miss";
	if (toolName === "quiz" && data.correct === true) return "pass";
	return "neutral";
}

function classifyPluginOutcome(grading: unknown): CheckOutcome {
	if (grading === undefined) return "neutral";
	if (!isPlainObject(grading)) return "neutral";
	if (Object.prototype.hasOwnProperty.call(grading, "error")) return "miss";
	if (!Object.prototype.hasOwnProperty.call(grading, "result")) return "neutral";
	const result = grading.result;
	if (result === false) return "miss";
	if (result === true) return "pass";
	if (isPlainObject(result)) {
		if (result.correct === false || result.passed === false) return "miss";
		if (result.status === "failed" || result.status === "error") return "miss";
		if (result.correct === true || result.passed === true) return "pass";
		if (result.status === "passed") return "plugin-pass";
	}
	return "neutral";
}

function findNextIndex(indices: readonly number[] | undefined, afterIndex: number): number {
	if (!indices || indices.length === 0) return Number.POSITIVE_INFINITY;
	let lo = 0;
	let hi = indices.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (indices[mid]! > afterIndex) hi = mid;
		else lo = mid + 1;
	}
	return lo < indices.length ? indices[lo]! : Number.POSITIVE_INFINITY;
}

function applyPrediction(
	acc: StepAccumulator,
	label: string | undefined,
	isOpen: boolean,
): void {
	if (isOpen) {
		acc.hasOpenPrediction = true;
		acc.openPrediction = label;
		return;
	}
	acc.hasPrediction = true;
	if (label) acc.prediction = label;
}

function syncUnresolvedReview(acc: StepAccumulator): void {
	acc.needsReview = acc.unresolvedMisses.size > 0;
	let latestReview: TopicStepProgress["review"] | undefined;
	for (const review of acc.unresolvedMisses.values()) {
		if (review !== undefined) latestReview = review;
	}
	acc.review = latestReview;
}

function applyCheckAnswer(
	acc: StepAccumulator,
	outcome: CheckOutcome,
	hasFeedback: boolean,
	label: string | undefined,
	sourceKey: string,
	unsure = false,
): void {
	acc.hasAnsweredCheck = true;
	if (label) acc.question = label;

	if (outcome === "miss") {
		const prev = acc.unresolvedMisses.get(sourceKey);
		const review: TopicStepProgress["review"] | undefined = label
			? { question: label, reason: unsure ? "unsure" : sourceKey.startsWith("plugin:") ? "plugin" : "missed" }
			: prev;
		acc.unresolvedMisses.delete(sourceKey);
		acc.unresolvedMisses.set(sourceKey, review);
		syncUnresolvedReview(acc);
	} else if (hasFeedback && (outcome === "pass" || outcome === "plugin-pass")) {
		const category = missCategoryOf(sourceKey);
		acc.clearedMissCategories.add(category);
		if (category === "native") {
			// A passing native check clears native conceptual misses without
			// erasing unresolved plugin/coding failures.
			for (const key of [...acc.unresolvedMisses.keys()]) {
				if (key.startsWith("native:")) acc.unresolvedMisses.delete(key);
			}
		} else {
			// A plugin pass (including status: "passed" or passed/correct: true)
			// clears only that plugin source's miss — never a conceptual native
			// miss or a different plugin's miss.
			acc.unresolvedMisses.delete(sourceKey);
		}
		syncUnresolvedReview(acc);
	}
	acc.covered = hasFeedback;
	if (hasFeedback) {
		// A later prompt can reopen the step without reviving an earlier guess.
		acc.hasPrediction = false;
		acc.prediction = undefined;
	}
}

function finalizeStep(acc: StepAccumulator): TopicStepProgress {
	const hasOpen = acc.hasOpenCheck || acc.hasOpenPrediction;
	const awaitingFeedback = !hasOpen && !acc.covered && acc.hasAnsweredCheck;
	let covered = false;
	let state: TopicProgressState = "upcoming";

	if (hasOpen) {
		covered = false;
		state = "in-progress";
	} else if (acc.covered) {
		covered = true;
		state = "covered";
	} else if (acc.needsReview && acc.hasAnsweredCheck) {
		covered = false;
		state = "needs-review";
	} else if (acc.hasAnsweredCheck || acc.hasPrediction || acc.hasInterruptedCheck) {
		covered = false;
		state = "in-progress";
	}

	const byCategory = new Map<string, TopicStepMiss>();
	for (const [sourceKey, review] of acc.unresolvedMisses) {
		const category = missCategoryOf(sourceKey);
		const prev = byCategory.get(category);
		if (review !== undefined) {
			byCategory.delete(category);
			byCategory.set(category, { category, question: review.question, reason: review.reason });
		} else if (!prev) {
			byCategory.set(category, {
				category,
				reason: category.startsWith("plugin:") ? "plugin" : "missed",
			});
		}
	}
	const misses = byCategory.size > 0 ? [...byCategory.values()] : undefined;
	const clearedMissCategories = acc.clearedMissCategories.size > 0 ? [...acc.clearedMissCategories] : undefined;

	return {
		state,
		covered,
		needsReview: acc.needsReview,
		...(hasOpen ? { hasOpenQuestion: true } : {}),
		...(awaitingFeedback ? { awaitingFeedback: true } : {}),
		...(acc.review && { review: acc.review }),
		...(misses ? { misses } : {}),
		...(clearedMissCategories ? { clearedMissCategories } : {}),
		...(acc.question !== undefined ? { question: acc.question } : {}),
		...(acc.prediction !== undefined ? { prediction: acc.prediction } : {}),
		...(acc.hasOpenPrediction && !acc.hasOpenCheck ? { openPrediction: acc.openPrediction ?? "" } : {}),
	};
}

/**
 * Derive occurrence-matched progress for every node in `tree` and the overall
 * lesson unit state from persisted `messages`.
 *
 * Complexity: linear in message count + plan node count (binary search only
 * when toolCallIds collide across assistant messages).
 */
export function deriveTopicProgress(
	tree: PlanTree | undefined,
	messages: readonly LhMessage[],
): TopicProgress {
	const steps = new Map<string, TopicStepProgress>();
	const accumulators = new Map<string, StepAccumulator>();

	if (tree) {
		for (const node of tree.nodes) {
			if (!accumulators.has(node.id)) {
				accumulators.set(node.id, {
					covered: false,
					needsReview: false,
					hasAnsweredCheck: false,
					hasInterruptedCheck: false,
					hasOpenCheck: false,
					hasOpenPrediction: false,
					hasPrediction: false,
					unresolvedMisses: new Map(),
					clearedMissCategories: new Set(),
				});
			}
		}
	}

	if (messages.length === 0) {
		for (const [id, acc] of accumulators) steps.set(id, finalizeStep(acc));
		return {
			steps,
			allCovered: false,
			hasOpenQuestion: false,
			state: "upcoming",
		};
	}

	// Single forward pass to build O(1) indexes (no tail slicing).
	const failedOutputs = failedOutputCallIds(messages);
	const toolResultsByCallId = new Map<string, ToolResultEntry[]>();
	const nativeCallOwners = new Map<string, number[]>();
	const poseErrorLastIndex = new Map<string, number>();
	const poseErrorIds = new Set<string>();

	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === "toolResult") {
			if (isLiveQuestionPlaceholder(message)) continue;
			const list = toolResultsByCallId.get(message.toolCallId);
			if (list) list.push({ index: i, message });
			else toolResultsByCallId.set(message.toolCallId, [{ index: i, message }]);
			continue;
		}
		if (message.role !== "assistant") continue;
		if (isNativePoseErrorSnapshot(message) && poseErrorIds.has(message.id)) {
			poseErrorLastIndex.set(message.id, i);
			continue;
		}
		if (message.provider === ANTIGRAVITY_PROVIDER) poseErrorIds.add(antigravityPoseErrorId(message.id));
		if (!Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block.type !== "toolCall") continue;
			const owners = nativeCallOwners.get(block.id);
			if (owners) owners.push(i);
			else nativeCallOwners.set(block.id, [i]);
		}
	}

	const isPoseBlockedAt = (message: LhMessage & AssistantMessage, index: number): boolean => {
		if (message.provider !== ANTIGRAVITY_PROVIDER) return false;
		const errIndex = poseErrorLastIndex.get(antigravityPoseErrorId(message.id));
		return errIndex !== undefined && errIndex > index;
	};

	// Determine the newest completed teacher message delivering learner-facing
	// prose so feedback checks are O(1) per answered occurrence.
	let lastFeedbackIndex = -1;
	// Also locate the newest non-pose-error assistant message (matches questionCallsOf).
	let newestNativeAssistantIndex = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role !== "assistant") continue;
		if (poseErrorLastIndex.has(message.id)) continue;
		if (newestNativeAssistantIndex < 0) newestNativeAssistantIndex = i;
		if (
			lastFeedbackIndex < 0 &&
			!isTopicSeedMessage(message) &&
			!isSyntheticConcludeMessage(message) &&
			message.stopReason !== "error" &&
			message.stopReason !== "aborted" &&
			message.stopReason !== "pending" &&
			message.stopReason !== "length" &&
			!isPoseBlockedAt(message, i) &&
			userFacingTextOf(message.content, failedOutputs).length > 0
		) {
			lastFeedbackIndex = i;
		}
		if (newestNativeAssistantIndex >= 0 && lastFeedbackIndex >= 0) break;
	}

	let hasOpenQuestion = false;

	// Track which native toolResult entries have already been consumed by an
	// earlier occurrence (handles rare intra-message duplicate toolCallIds).
	const consumedNativeResults = new Set<number>();

	const findMatchingPluginResult = (
		messageIndex: number,
		occurrence: PluginQuestionOccurrence,
		annotation: PluginQuestionAnnotationRead,
	): ToolResultEntry | undefined => {
		const entries = toolResultsByCallId.get(occurrence.toolCallId);
		if (!entries) return undefined;
		for (const entry of entries) {
			if (entry.index <= messageIndex) continue;
			if (pluginQuestionResultMatches(entry.message, occurrence, annotation)) {
				return entry;
			}
		}
		return undefined;
	};

	const findMatchingNativeResult = (
		messageIndex: number,
		toolCallId: string,
		toolName: string,
	): ToolResultEntry | undefined => {
		const entries = toolResultsByCallId.get(toolCallId);
		if (!entries) return undefined;
		const nextOwner = findNextIndex(nativeCallOwners.get(toolCallId), messageIndex);
		for (const entry of entries) {
			if (entry.index <= messageIndex || entry.index >= nextOwner) continue;
			if (consumedNativeResults.has(entry.index)) continue;
			if (entry.message.toolName !== toolName) continue;
			consumedNativeResults.add(entry.index);
			return entry;
		}
		return undefined;
	};

	const hasAnyNativeResultAfter = (messageIndex: number, toolCallId: string): boolean => {
		const entries = toolResultsByCallId.get(toolCallId);
		if (!entries) return false;
		const nextOwner = findNextIndex(nativeCallOwners.get(toolCallId), messageIndex);
		for (const entry of entries) {
			if (entry.index > messageIndex && entry.index < nextOwner) return true;
		}
		return false;
	};

	// Forward pass over assistant messages to apply teaching evidence in
	// chronological order while detecting any open plugin questions.
	for (let mi = 0; mi < messages.length; mi++) {
		const message = messages[mi]!;
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		if (isNativePoseErrorSnapshot(message)) continue;
		if (isTopicSeedMessage(message) || isSyntheticConcludeMessage(message)) continue;

		const poseBlocked = isPoseBlockedAt(message, mi);
		const generationFailed =
			poseBlocked || message.stopReason === "error" || message.stopReason === "aborted";
		const generationStreaming = !generationFailed && message.stopReason === "pending";

		for (let contentIndex = 0; contentIndex < message.content.length; contentIndex++) {
			const block = message.content[contentIndex]!;
			if (block.type !== "toolCall") continue;

			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			if (annotation.status !== "absent") {
				// Plugin question path (saved authority survives later assistants).
				if (annotation.status === "attempt") {
					// Visibility-only attempt — never grants credit or pending authority.
					continue;
				}
				const occurrence: PluginQuestionOccurrence = {
					messageId: message.id,
					contentIndex,
					toolCallId: block.id,
					toolName: block.name,
				};
				const matchedResult = findMatchingPluginResult(mi, occurrence, annotation);

				if (annotation.status === "unreadable") {
					if (!matchedResult && !poseBlocked) {
						hasOpenQuestion = true;
					}
					continue;
				}

				const snapshot: PluginQuestionSnapshot = annotation.snapshot;
				const isTeach = snapshot.variant === "teach";
				const input = snapshot.input as { type?: unknown; nodeId?: unknown; question?: unknown };
				const nodeId = typeof input.nodeId === "string" ? input.nodeId : undefined;
				const acc = isTeach && nodeId ? accumulators.get(nodeId) : undefined;
				const role = input.type === "predict" ? "predict" : "check";
				const label = cleanLabel(input.question);

				if (!matchedResult) {
					if (poseBlocked) {
						// Pose-blocked plugin question is "failed" per pluginQuestionCallsOf:
						// no credit, not open, preserve earlier valid evidence.
						continue;
					}
					// Saved posed plugin authority remains "answerable" per
					// pluginQuestionCallsOf even when stopReason is "error" or "aborted".
					hasOpenQuestion = true;
					if (acc) {
						if (role === "predict") applyPrediction(acc, label, true);
						else {
							acc.hasOpenCheck = true;
							if (label) acc.question = label;
						}
					}
					continue;
				}

				// Cancelled/dismissed plugin question: no credit, preserve earlier evidence.
				if (readPluginQuestionCancellation(matchedResult.message.details, snapshot) !== null) {
					continue;
				}

				const pluginAnswer = readPluginQuestionAnswer(matchedResult.message.details, snapshot);
				if (!pluginAnswer || !acc || generationFailed) continue;

				if (role === "predict") {
					applyPrediction(acc, label, false);
				} else {
					const hasFeedback = lastFeedbackIndex > matchedResult.index;
					const outcome = classifyPluginOutcome(pluginAnswer.grading);
					applyCheckAnswer(
						acc,
						outcome,
						hasFeedback,
						label,
						`plugin:${snapshot.pluginId}:${snapshot.typeId}`,
					);
				}
				continue;
			}

			// Native question path.
			if (!(QUESTION_TOOLS as readonly string[]).includes(block.name)) continue;

			const isTeachCheckTool = block.name === "quiz" || block.name === "explain";
			const isNewestNative = mi === newestNativeAssistantIndex;
			const args = isPlainObject(block.arguments) ? block.arguments : undefined;
			const role = normalizeQuizType(args?.type) === "predict" ? "predict" : "check";
			const nodeId = typeof args?.nodeId === "string" ? args.nodeId : undefined;
			const acc = isTeachCheckTool && nodeId ? accumulators.get(nodeId) : undefined;
			const callLabel = cleanLabel(args?.question);

			// Check open/malformed/streaming state on the newest non-pose-error assistant
			// (mirrors native questionCallsOf semantics).
			if (isNewestNative && !hasAnyNativeResultAfter(mi, block.id)) {
				if (generationFailed) {
					// Failed generation: no credit, not open, preserve earlier evidence.
					continue;
				}
				const isMalformed =
					!generationStreaming &&
					(message.stopReason === "length" ||
						Boolean(block.argumentsError) ||
						!parseQuestionInput(block.name, block.arguments));
				hasOpenQuestion = true;
				if (acc && !isMalformed) {
					if (role === "predict") applyPrediction(acc, callLabel, true);
					else {
						acc.hasOpenCheck = true;
						if (callLabel) acc.question = callLabel;
					}
				}
				continue;
			}

			if (!isTeachCheckTool) continue;

			const resultEntry = findMatchingNativeResult(mi, block.id, block.name);
			if (generationFailed) {
				// Failed/aborted/pose-blocked generation grants no credit even if a stray result exists.
				continue;
			}

			if (!resultEntry) {
				// Older unanswered/interrupted native check (superseded by a later assistant):
				// no credit; preserve earlier valid evidence on this step.
				if (acc && role === "check" && !acc.covered && !acc.hasAnsweredCheck) {
					acc.hasInterruptedCheck = true;
					if (callLabel && !acc.question) acc.question = callLabel;
				} else if (acc && role === "predict") {
					// It was posed, but the learner never made a prediction.
					acc.hasPrediction = true;
				}
				continue;
			}

			if (resultEntry.message.isError) {
				// Tool error / recovery result: no credit, preserve earlier valid evidence.
				continue;
			}

			const parsed = isValidNativeAnswerDetails(block.name as "quiz" | "explain", resultEntry.message.details);
			if (parsed.kind !== "answered") {
				// Dismissed or invalid/non-answer result: no credit, preserve earlier evidence.
				continue;
			}

			if (!acc) continue;

			const label = cleanLabel(parsed.data.questionText) ?? callLabel;
			if (role === "predict" || normalizeQuizType(parsed.data.questionType) === "predict") {
				applyPrediction(acc, label, false);
			} else {
				const hasFeedback = lastFeedbackIndex > resultEntry.index;
				const outcome = classifyNativeOutcome(block.name as "quiz" | "explain", parsed.data);
				applyCheckAnswer(acc, outcome, hasFeedback, label, `native:${block.name}`, parsed.data.dontKnow);
			}
		}
	}

	let allCovered = accumulators.size > 0;
	let anyNeedsReviewPending = false;
	let anyStarted = false;

	for (const [id, acc] of accumulators) {
		const step = finalizeStep(acc);
		steps.set(id, step);
		if (!step.covered) allCovered = false;
		if (step.state === "needs-review") anyNeedsReviewPending = true;
		if (step.state !== "upcoming") anyStarted = true;
	}

	let state: TopicProgressState;
	if (allCovered && !hasOpenQuestion) {
		state = "covered";
	} else if (hasOpenQuestion) {
		state = "in-progress";
	} else if (anyNeedsReviewPending) {
		state = "needs-review";
	} else if (anyStarted) {
		state = "in-progress";
	} else {
		state = "upcoming";
	}

	return {
		steps,
		allCovered,
		hasOpenQuestion,
		state,
	};
}
