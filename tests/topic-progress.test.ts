import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Type } from "typebox";
import type { JsonObject } from "@earendil-works/pi-ai";
import {
	ANTIGRAVITY_POSE_UNSYNCHRONIZED,
	ANTIGRAVITY_PROVIDER,
	antigravityPoseErrorId,
} from "../src/core/contracts/antigravity.ts";
import {
	INTERRUPTED_TEXT,
	newAnswerResult,
	newUserMessage,
	pendingPluginQuestionOf,
	pendingQuestionOf,
	pluginQuestionCallsOf,
	SEND_TO_USER_TOOL,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { createTree } from "../src/core/plan-tree.ts";
import type {
	PluginQuestionAnswer,
	PluginQuestionCancellation,
	PluginQuestionOccurrence,
	PluginQuestionSnapshot,
} from "../src/core/plugin-questions.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";
import { deriveTopicProgress } from "../src/core/topic-progress.ts";

const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistantQuiz(
	id: string,
	callId: string,
	nodeId: string,
	question: string,
	opts: {
		type?: "predict" | "check" | string;
		stopReason?: "toolUse" | "error" | "aborted" | "pending" | "length" | "stop";
		prose?: string;
		provider?: string;
		invalidArgs?: boolean;
		tool?: "quiz" | "explain" | "ask_user_question";
	} = {},
): LhMessage {
	const tool = opts.tool ?? "quiz";
	const args =
		opts.invalidArgs
			? { nodeId, question }
			: tool === "explain"
				? {
						...(opts.type !== undefined ? { type: opts.type } : {}),
						nodeId,
						question,
						correctAnswer: "Expected explanation.",
					}
				: tool === "ask_user_question"
					? { question }
					: {
							...(opts.type !== undefined ? { type: opts.type } : {}),
							nodeId,
							question,
							options: [{ label: "Yes" }, { label: "No" }],
							correctAnswer: "Yes",
							explanation: "Because of linearity.",
						};
	return {
		id,
		role: "assistant",
		provider: opts.provider ?? "test",
		api: "faux",
		model: "test-model",
		stopReason: opts.stopReason ?? "toolUse",
		usage: ZERO_USAGE,
		content: [
			...(opts.prose ? [{ type: "text" as const, text: opts.prose }] : []),
			{
				type: "toolCall" as const,
				id: callId,
				name: tool,
				arguments: args as JsonObject,
			},
		],
		timestamp: 100,
	};
}

function makeAssistantText(
	id: string,
	text: string,
	opts: {
		stopReason?: "stop" | "toolUse" | "error" | "aborted" | "pending" | "length";
		provider?: string;
		model?: string;
	} = {},
): LhMessage {
	return {
		id,
		role: "assistant",
		provider: opts.provider ?? "test",
		api: "faux",
		model: opts.model ?? "test-model",
		stopReason: opts.stopReason ?? "stop",
		usage: ZERO_USAGE,
		content: [{ type: "text", text }],
		timestamp: 200,
	};
}

function makeQuizAnswer(
	callId: string,
	questionText: string,
	opts: {
		correct?: boolean;
		dontKnow?: boolean;
		dismissed?: boolean;
		tool?: "quiz" | "explain";
		text?: string;
		id?: string;
	} = {},
): LhMessage {
	const tool = opts.tool ?? "quiz";
	const answer: QuestionAnswerData =
		tool === "explain"
			? ({
					kind: "explain",
					tool: "explain",
					questionText,
					dontKnow: opts.dontKnow ?? false,
					answers: [],
					...(opts.text !== undefined ? { text: opts.text } : {}),
					...(opts.correct !== undefined ? { correct: opts.correct } : {}),
					...(opts.dismissed ? { dismissed: true } : {}),
					answeredAt: "2026-12-10T00:00:00.000Z",
				} as QuestionAnswerData)
			: ({
					kind: "quiz",
					tool: "quiz",
					questionText,
					options: [
						{ index: 0, label: "Yes" },
						{ index: 1, label: "No" },
					],
					dontKnow: opts.dontKnow ?? false,
					answers: opts.dontKnow
						? []
						: [{ index: opts.correct === false ? 1 : 0, label: opts.correct === false ? "No" : "Yes" }],
					...(opts.dontKnow ? {} : { correct: opts.correct ?? true, correctIndices: [0] }),
					...(opts.dismissed ? { dismissed: true } : {}),
					answeredAt: "2026-12-10T00:00:00.000Z",
				} as QuestionAnswerData);
	const msg = newAnswerResult(callId, tool, answer);
	return opts.id ? { ...msg, id: opts.id } : msg;
}

function makePluginPose(
	messageId: string,
	callId: string,
	nodeId: string,
	question: string,
	opts: {
		role?: "predict" | "check";
		variant?: "teach" | "probe";
		pluginId?: string;
		typeId?: string;
		questionId?: string;
		protocolVersion?: 1 | 2;
		stopReason?: "toolUse" | "error" | "aborted" | "pending";
		provider?: string;
		toolName?: string;
		contentIndex?: number;
	} = {},
): { message: LhMessage; snapshot: PluginQuestionSnapshot; occurrence: PluginQuestionOccurrence } {
	const variant = opts.variant ?? "teach";
	const role = opts.role ?? "check";
	const toolName = opts.toolName ?? "plugin_check";
	const contentIndex = opts.contentIndex ?? 0;
	const protocolVersion = opts.protocolVersion ?? 2;
	const pluginId = opts.pluginId ?? "coding-questions";
	const typeId = opts.typeId ?? "code";
	const questionId = opts.questionId ?? `pq_${messageId}_${contentIndex}`;
	const occurrence: PluginQuestionOccurrence = {
		messageId,
		contentIndex,
		toolCallId: callId,
		toolName,
	};
	const input =
		variant === "teach"
			? { type: role, nodeId, question, payload: { prompt: question } }
			: { question, payload: { prompt: question } };
	const snapshot: PluginQuestionSnapshot = {
		protocolVersion,
		...(protocolVersion === 2 ? { requiresGrading: true as const } : {}),
		pluginId,
		typeId,
		label: "Code check",
		variant,
		questionId,
		occurrence,
		contractVersion: 1,
		input,
		questionSchema: Type.Object({ prompt: Type.String() }),
		answerSchema: Type.Object({ source: Type.String() }),
		showThinking: false,
		requiresAnswerRefinement: false,
	};
	const content = [
		...Array.from({ length: contentIndex }, (_, i) => ({ type: "text" as const, text: `Intro ${i}` })),
		{ type: "toolCall" as const, id: callId, name: toolName, arguments: input as JsonObject },
	];
	const message: LhMessage = {
		id: messageId,
		role: "assistant",
		provider: opts.provider ?? "test",
		api: "faux",
		model: "test-model",
		stopReason: opts.stopReason ?? "toolUse",
		usage: ZERO_USAGE,
		content,
		timestamp: 100,
		lhQuestions: {
			[String(contentIndex)]: snapshot,
		},
	};
	return { message, snapshot, occurrence };
}

function makePluginAnswer(
	id: string,
	snapshot: PluginQuestionSnapshot,
	occurrence: PluginQuestionOccurrence,
	opts: {
		grading?: PluginQuestionAnswer["grading"];
		lhQuestionOccurrence?: PluginQuestionOccurrence;
		source?: string;
	} = {},
): LhMessage {
	const details: PluginQuestionAnswer = {
		kind: "plugin-question",
		questionId: snapshot.questionId,
		pluginId: snapshot.pluginId,
		typeId: snapshot.typeId,
		contractVersion: snapshot.contractVersion,
		answer: { source: opts.source ?? "return 1" },
		...(opts.grading !== undefined
			? { grading: opts.grading }
			: snapshot.protocolVersion === 2
				? { grading: { result: { status: "passed", exitCode: 0 } } }
				: {}),
		answeredAt: "2026-12-10T00:00:00.000Z",
	};
	return {
		id,
		role: "toolResult",
		toolCallId: occurrence.toolCallId,
		toolName: occurrence.toolName,
		content: [{ type: "text", text: JSON.stringify(details.answer) }],
		details: details as unknown as JsonObject,
		isError: false,
		timestamp: 150,
		lhQuestionOccurrence: opts.lhQuestionOccurrence ?? occurrence,
	};
}

function makePluginCancellation(
	id: string,
	snapshot: PluginQuestionSnapshot,
	occurrence: PluginQuestionOccurrence,
	reason: PluginQuestionCancellation["reason"] = "dismissed",
): LhMessage {
	const details: PluginQuestionCancellation = {
		kind: "plugin-question-cancelled",
		questionId: snapshot.questionId,
		occurrence,
		reason,
	};
	return {
		id,
		role: "toolResult",
		toolCallId: occurrence.toolCallId,
		toolName: occurrence.toolName,
		content: [{ type: "text", text: "Cancelled." }],
		details: details as unknown as JsonObject,
		isError: false,
		timestamp: 150,
	};
}

describe("deriveTopicProgress", () => {
	const twoStepTree = createTree(
		[
			{ id: "n1", title: "Step 1" },
			{ id: "n2", title: "Step 2" },
		],
		[{ from: "n1", to: "n2" }],
	);

	it("returns upcoming/empty progress when tree is missing or no teaching activity exists", () => {
		const noTree = deriveTopicProgress(undefined, []);
		assert.equal(noTree.steps.size, 0);
		assert.equal(noTree.allCovered, false);
		assert.equal(noTree.hasOpenQuestion, false);
		assert.equal(noTree.state, "upcoming");

		const emptyMsgs = deriveTopicProgress(twoStepTree, [newUserMessage("Teach me")]);
		assert.equal(emptyMsgs.allCovered, false);
		assert.equal(emptyMsgs.hasOpenQuestion, false);
		assert.equal(emptyMsgs.state, "upcoming");
		assert.deepEqual(emptyMsgs.steps.get("n1"), {
			state: "upcoming",
			covered: false,
			needsReview: false,
		});
		assert.deepEqual(emptyMsgs.steps.get("n2"), {
			state: "upcoming",
			covered: false,
			needsReview: false,
		});
	});

	it("keeps prediction-only steps open and records prediction context (including accurate guess and debris-quoted type)", () => {
		const messages: LhMessage[] = [
			makeAssistantQuiz("a1", "p1", "n1", "Guess whether zero is in the domain?", {
				type: '"predict"',
			}),
			makeQuizAnswer("p1", "Guess whether zero is in the domain?", { correct: true }),
			makeAssistantText("a2", "Good intuition — let's derive why before checking."),
		];
		const progress = deriveTopicProgress(twoStepTree, messages);
		assert.equal(progress.allCovered, false);
		assert.equal(progress.hasOpenQuestion, false);
		assert.equal(progress.state, "in-progress");
		assert.deepEqual(progress.steps.get("n1"), {
			state: "in-progress",
			covered: false,
			needsReview: false,
			prediction: "Guess whether zero is in the domain?",
		});
		assert.equal(progress.steps.get("n2")?.state, "upcoming");
	});

	it("retires a prediction after checking it, without erasing a subsequent prediction", () => {
		const answered = [
			makeAssistantQuiz("a1", "p1", "n1", "Guess the sign?", { type: "predict" }),
			makeQuizAnswer("p1", "Guess the sign?", { correct: true }),
			makeAssistantQuiz("a2", "c1", "n1", "What is the sign?"),
			makeQuizAnswer("c1", "What is the sign?", { correct: true }),
		];
		const step = (messages: LhMessage[]) => deriveTopicProgress(twoStepTree, messages).steps.get("n1")!;
		assert.equal(step(answered).prediction, "Guess the sign?");
		const reopened = [
			...answered,
			makeAssistantText("fb", "Correct, the product of two negatives is positive."),
			makeAssistantQuiz("a3", "p2", "n1", "What about three negatives?", { type: "predict" }),
		];
		assert.equal(step(reopened).prediction, undefined);
		assert.equal(step(reopened).openPrediction, "What about three negatives?");
		assert.equal(step([...reopened, makeQuizAnswer("p2", "What about three negatives?", { correct: true })]).prediction,
			"What about three negatives?");
	});

	it("requires completed learner-facing feedback after a check before marking a step covered", () => {
		// Answered right, no feedback yet
		const awaitingFeedback: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Is x=0 excluded?"),
			makeQuizAnswer("q1", "Is x=0 excluded?", { correct: true }),
		];
		const p1 = deriveTopicProgress(twoStepTree, awaitingFeedback);
		assert.equal(p1.allCovered, false);
		assert.equal(p1.hasOpenQuestion, false);
		assert.equal(p1.state, "in-progress");
		assert.deepEqual(p1.steps.get("n1"), {
			state: "in-progress",
			covered: false,
			needsReview: false,
			awaitingFeedback: true,
			question: "Is x=0 excluded?",
		});

		// Pending / errored / aborted / truncated / failed send_to_user prose do NOT count as feedback
		for (const badFeedback of [
			makeAssistantText("a2", "Partial...", { stopReason: "pending" }),
			makeAssistantText("a2", "Partial...", { stopReason: "error" }),
			makeAssistantText("a2", "Partial...", { stopReason: "aborted" }),
			makeAssistantText("a2", "Partial...", { stopReason: "length" }),
			{
				id: "a2",
				role: "assistant" as const,
				provider: "test",
				api: "faux",
				model: "test-model",
				stopReason: "toolUse" as const,
				usage: ZERO_USAGE,
				content: [{ type: "thinking" as const, thinking: "Internal reasoning only." }],
				timestamp: 200,
			},
		]) {
			const px = deriveTopicProgress(twoStepTree, [...awaitingFeedback, badFeedback]);
			assert.equal(px.steps.get("n1")?.covered, false);
		}

		const failedSendToUser: LhMessage[] = [
			...awaitingFeedback,
			{
				id: "a2",
				role: "assistant",
				provider: "test",
				api: "faux",
				model: "test-model",
				stopReason: "toolUse",
				usage: ZERO_USAGE,
				content: [
					{
						type: "toolCall",
						id: "stu_1",
						name: SEND_TO_USER_TOOL,
						arguments: { message: "Feedback that failed delivery." },
					},
				],
				timestamp: 200,
			},
			{
				id: "r_stu_1",
				role: "toolResult",
				toolCallId: "stu_1",
				toolName: SEND_TO_USER_TOOL,
				content: [{ type: "text", text: "Failed" }],
				isError: true,
				timestamp: 210,
			},
		];
		assert.equal(deriveTopicProgress(twoStepTree, failedSendToUser).steps.get("n1")?.covered, false);

		// Successful send_to_user DOES count as feedback
		const goodSendToUser: LhMessage[] = [
			...awaitingFeedback,
			{
				id: "a2",
				role: "assistant",
				provider: "test",
				api: "faux",
				model: "test-model",
				stopReason: "toolUse",
				usage: ZERO_USAGE,
				content: [
					{
						type: "toolCall",
						id: "stu_ok",
						name: SEND_TO_USER_TOOL,
						arguments: { message: "Exactly — division by zero is undefined." },
					},
				],
				timestamp: 200,
			},
			{
				id: "r_stu_ok",
				role: "toolResult",
				toolCallId: "stu_ok",
				toolName: SEND_TO_USER_TOOL,
				content: [{ type: "text", text: "Sent" }],
				isError: false,
				timestamp: 210,
			},
		];
		const pGood = deriveTopicProgress(twoStepTree, goodSendToUser);
		assert.equal(pGood.steps.get("n1")?.covered, true);
		assert.equal(pGood.steps.get("n1")?.state, "covered");
		assert.equal(pGood.steps.get("n1")?.needsReview, false);
	});

	it("marks misses and 'I don't know' as needsReview before and after feedback, and clears needsReview only on a later passing check with feedback", () => {
		const missNoFeedback: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Does ln(0) exist?"),
			makeQuizAnswer("q1", "Does ln(0) exist?", { correct: false }),
		];
		const p1 = deriveTopicProgress(twoStepTree, missNoFeedback);
		assert.equal(p1.state, "needs-review");
		assert.deepEqual(p1.steps.get("n1"), {
			state: "needs-review",
			covered: false,
			needsReview: true,
			awaitingFeedback: true,
			question: "Does ln(0) exist?",
			review: { question: "Does ln(0) exist?", reason: "missed" },
			misses: [{ category: "native", question: "Does ln(0) exist?", reason: "missed" }],
		});

		const missWithFeedback: LhMessage[] = [
			...missNoFeedback,
			makeAssistantText("a2", "No — real logarithms require strictly positive inputs."),
		];
		const p2 = deriveTopicProgress(twoStepTree, missWithFeedback);
		assert.deepEqual(p2.steps.get("n1"), {
			state: "covered",
			covered: true,
			needsReview: true,
			question: "Does ln(0) exist?",
			review: { question: "Does ln(0) exist?", reason: "missed" },
			misses: [{ category: "native", question: "Does ln(0) exist?", reason: "missed" }],
		});

		// An ungraded explain check + feedback does not clear an earlier quiz miss
		const explainFollowUp: LhMessage[] = [
			...missWithFeedback,
			makeAssistantQuiz("a3", "q2", "n1", "Explain why ln(0) is undefined.", { tool: "explain" }),
			makeQuizAnswer("q2", "Explain why ln(0) is undefined.", { tool: "explain", text: "e^y is always positive" }),
			makeAssistantText("a4", "Good wording."),
		];
		const p3 = deriveTopicProgress(twoStepTree, explainFollowUp);
		assert.equal(p3.steps.get("n1")?.covered, true);
		assert.equal(p3.steps.get("n1")?.needsReview, true);

		// A passing quiz check without feedback yet keeps needsReview and waits for feedback
		const passNoFeedback: LhMessage[] = [
			...missWithFeedback,
			makeAssistantQuiz("a5", "q3", "n1", "For which x is ln(x) defined?"),
			makeQuizAnswer("q3", "For which x is ln(x) defined?", { correct: true }),
		];
		const p4 = deriveTopicProgress(twoStepTree, passNoFeedback);
		assert.equal(p4.steps.get("n1")?.covered, false);
		assert.equal(p4.steps.get("n1")?.needsReview, true);
		assert.equal(p4.steps.get("n1")?.state, "needs-review");

		// Passing check + feedback clears needsReview
		const passWithFeedback: LhMessage[] = [
			...passNoFeedback,
			makeAssistantText("a6", "Right — x > 0!"),
		];
		const p5 = deriveTopicProgress(twoStepTree, passWithFeedback);
		assert.equal(p5.steps.get("n1")?.covered, true);
		assert.equal(p5.steps.get("n1")?.needsReview, false);
		assert.equal(p5.steps.get("n1")?.state, "covered");

		// Unit-level state is 'covered' (never 'complete') when all steps are covered even with needsReview
		const allCoveredWithMiss: LhMessage[] = [
			...missWithFeedback,
			makeAssistantQuiz("a7", "q4", "n2", "Is chain rule multiplicative?"),
			makeQuizAnswer("q4", "Is chain rule multiplicative?", { dontKnow: true }),
			makeAssistantText("a8", "Yes: d/dx f(g(x)) = f'(g(x)) g'(x)."),
		];
		const pAll = deriveTopicProgress(twoStepTree, allCoveredWithMiss);
		assert.equal(pAll.allCovered, true);
		assert.equal(pAll.hasOpenQuestion, false);
		assert.equal(pAll.state, "covered");
		assert.equal(pAll.steps.get("n1")?.needsReview, true);
		assert.equal(pAll.steps.get("n2")?.needsReview, true);
	});

	it("handles pending, placeholder, dismissed, failed, malformed, pose-blocked, and interrupted questions without erasing prior evidence", () => {
		const coveredN1: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Check n1?"),
			makeQuizAnswer("q1", "Check n1?", { correct: true }),
			makeAssistantText("a2", "Solid!"),
		];

		// Live placeholder does NOT resolve an open question
		const openWithPlaceholder: LhMessage[] = [
			...coveredN1,
			makeAssistantQuiz("a3", "q2", "n2", "Check n2?"),
			{
				id: "c_placeholder_1",
				role: "toolResult",
				toolCallId: "q2",
				toolName: "quiz",
				content: [{ type: "text", text: "Waiting" }],
				details: null,
				isError: false,
				timestamp: 120,
			},
		];
		const pOpen = deriveTopicProgress(twoStepTree, openWithPlaceholder);
		assert.equal(pOpen.hasOpenQuestion, true);
		assert.equal(pOpen.steps.get("n2")?.covered, false);
		assert.equal(pOpen.steps.get("n2")?.state, "in-progress");

		// Open follow-up on already-covered n1 keeps n1 open until resolved
		const reopenN1: LhMessage[] = [
			...coveredN1,
			makeAssistantQuiz("a3", "q1_follow", "n1", "Follow-up on n1?"),
		];
		const pReopen = deriveTopicProgress(twoStepTree, reopenN1);
		assert.equal(pReopen.hasOpenQuestion, true);
		assert.equal(pReopen.steps.get("n1")?.covered, false);
		assert.equal(pReopen.steps.get("n1")?.state, "in-progress");
		assert.equal(pReopen.steps.get("n1")?.question, "Follow-up on n1?");

		// Dismissed follow-up on n1 preserves earlier covered state
		const dismissedFollowUp: LhMessage[] = [
			...reopenN1,
			makeQuizAnswer("q1_follow", "Follow-up on n1?", { dismissed: true }),
		];
		const pDismissed = deriveTopicProgress(twoStepTree, dismissedFollowUp);
		assert.equal(pDismissed.hasOpenQuestion, false);
		assert.equal(pDismissed.steps.get("n1")?.covered, true);
		assert.equal(pDismissed.steps.get("n1")?.question, "Check n1?");

		// Failed generation on n1 preserves earlier covered state and does not set hasOpenQuestion
		const failedFollowUp: LhMessage[] = [
			...coveredN1,
			makeAssistantQuiz("a3", "q1_fail", "n1", "Broken follow-up?", { stopReason: "aborted" }),
		];
		const pFailed = deriveTopicProgress(twoStepTree, failedFollowUp);
		assert.equal(pFailed.hasOpenQuestion, false);
		assert.equal(pFailed.steps.get("n1")?.covered, true);
		assert.equal(pFailed.steps.get("n1")?.question, "Check n1?");

		// AGY pose-blocked assistant grants no credit, no feedback, and is not open
		const agyPose = makeAssistantQuiz("agy_1", "q_agy", "n2", "Blocked pose?", {
			provider: ANTIGRAVITY_PROVIDER,
		});
		const agyErr: LhMessage = {
			id: antigravityPoseErrorId("agy_1"),
			role: "assistant",
			provider: ANTIGRAVITY_PROVIDER,
			api: "faux",
			model: "test-model",
			stopReason: "error",
			errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED,
			usage: ZERO_USAGE,
			content: [],
			timestamp: 300,
		};
		const pBlocked = deriveTopicProgress(twoStepTree, [...coveredN1, agyPose, agyErr]);
		assert.equal(pBlocked.hasOpenQuestion, false);
		assert.equal(pBlocked.steps.get("n1")?.covered, true);
		assert.equal(pBlocked.steps.get("n2")?.covered, false);
		assert.equal(pBlocked.steps.get("n2")?.state, "upcoming");

		// Malformed native call sets hasOpenQuestion without overwriting covered n1
		const pMalformed = deriveTopicProgress(twoStepTree, [
			...coveredN1,
			makeAssistantQuiz("a3", "q_bad", "n1", "Incomplete?", { invalidArgs: true }),
		]);
		assert.equal(pMalformed.hasOpenQuestion, true);
		assert.equal(pMalformed.steps.get("n1")?.covered, true);

		// Interrupted result text (non-QuestionAnswerData) grants no credit
		const pInterrupted = deriveTopicProgress(twoStepTree, [
			...coveredN1,
			makeAssistantQuiz("a3", "q_int", "n2", "Check n2?"),
			{
				id: "r_int",
				role: "toolResult",
				toolCallId: "q_int",
				toolName: "quiz",
				content: [{ type: "text", text: INTERRUPTED_TEXT }],
				isError: false,
				timestamp: 250,
			},
		]);
		assert.equal(pInterrupted.steps.get("n2")?.covered, false);
		assert.equal(pInterrupted.hasOpenQuestion, false);

		// Open untagged ask_user_question still sets hasOpenQuestion
		const pAsk = deriveTopicProgress(twoStepTree, [
			...coveredN1,
			makeAssistantQuiz("a3", "ask_1", "", "Prefer examples first?", { tool: "ask_user_question" }),
		]);
		assert.equal(pAsk.hasOpenQuestion, true);
	});

	it("matches reused native toolCallIds strictly by occurrence window", () => {
		// Reused callId "q_dup": first occurrence on n1 has NO result before second occurrence on n2.
		// n2's result must NOT credit n1!
		const messages: LhMessage[] = [
			makeAssistantQuiz("a1", "q_dup", "n1", "First occurrence on n1"),
			makeAssistantQuiz("a2", "q_dup", "n2", "Second occurrence on n2"),
			makeQuizAnswer("q_dup", "Second occurrence on n2", { correct: true }),
			makeAssistantText("a3", "Nice work on n2."),
		];
		const progress = deriveTopicProgress(twoStepTree, messages);
		assert.equal(progress.steps.get("n1")?.covered, false);
		assert.equal(progress.steps.get("n1")?.state, "in-progress");
		assert.equal(progress.steps.get("n2")?.covered, true);
		assert.equal(progress.steps.get("n2")?.state, "covered");
		assert.equal(progress.allCovered, false);
	});

	it("tracks plugin teach predictions, checks, grading failures, cancellations, and exact occurrence bindings", () => {
		const predict = makePluginPose("pm1", "pc1", "n1", "Predict the output", { role: "predict" });
		const predictAns = makePluginAnswer("pr1", predict.snapshot, predict.occurrence);
		const followUp = makePluginPose("pm0", "pc0", "n1", "Predict another output", { role: "predict" });
		const pending = deriveTopicProgress(twoStepTree, [predict.message, predictAns, followUp.message]);
		assert.equal(pending.steps.get("n1")?.prediction, "Predict the output");
		assert.equal(pending.steps.get("n1")?.openPrediction, "Predict another output");
		assert.equal(pending.hasOpenQuestion, true);
		const check1 = makePluginPose("pm2", "pc2", "n1", "Implement square(x)", { role: "check" });
		const mismatchedAns = makePluginAnswer("pr_bad", check1.snapshot, check1.occurrence, {
			lhQuestionOccurrence: { ...check1.occurrence, contentIndex: 99 },
			grading: { result: { status: "passed", exitCode: 0 } },
		});

		// Mismatched lhQuestionOccurrence must NOT close or credit the plugin check
		const pMismatch = deriveTopicProgress(twoStepTree, [
			predict.message,
			predictAns,
			check1.message,
			mismatchedAns,
		]);
		assert.equal(pMismatch.hasOpenQuestion, true);
		assert.equal(pMismatch.steps.get("n1")?.covered, false);
		assert.equal(pMismatch.steps.get("n1")?.prediction, "Predict the output");
		assert.equal(pMismatch.steps.get("n1")?.question, "Implement square(x)");

		// Failed plugin tests set needsReview until feedback covers it; matching same-plugin pass + feedback clears it
		const failAns = makePluginAnswer("pr2", check1.snapshot, check1.occurrence, {
			grading: { result: { status: "failed", exitCode: 1 } },
		});
		const pFailNoFb = deriveTopicProgress(twoStepTree, [predict.message, predictAns, check1.message, failAns]);
		assert.equal(pFailNoFb.hasOpenQuestion, false);
		assert.equal(pFailNoFb.steps.get("n1")?.covered, false);
		assert.equal(pFailNoFb.steps.get("n1")?.needsReview, true);
		assert.equal(pFailNoFb.steps.get("n1")?.state, "needs-review");
		assert.equal(pFailNoFb.steps.get("n1")?.prediction, "Predict the output");

		const pFailWithFb = deriveTopicProgress(twoStepTree, [
			predict.message,
			predictAns,
			check1.message,
			failAns,
			makeAssistantText("fb1", "Watch the negative sign when squaring."),
		]);
		assert.equal(pFailWithFb.steps.get("n1")?.covered, true);
		assert.equal(pFailWithFb.steps.get("n1")?.needsReview, true);
		assert.equal(pFailWithFb.steps.get("n1")?.state, "covered");
		assert.equal(pFailWithFb.steps.get("n1")?.prediction, undefined);
		const reopened = deriveTopicProgress(twoStepTree, [
			predict.message, predictAns, check1.message, failAns,
			makeAssistantText("fb1", "Watch the negative sign when squaring."), followUp.message,
		]);
		assert.equal(reopened.steps.get("n1")?.prediction, undefined);
		assert.equal(reopened.steps.get("n1")?.openPrediction, "Predict another output");
		assert.equal(reopened.steps.get("n1")?.needsReview, true);

		// Cancelled follow-up plugin check preserves covered + needsReview
		const cancelledCheck = makePluginPose("pm3", "pc3", "n1", "Retry square(x)", { role: "check" });
		const cancelRes = makePluginCancellation("pr3", cancelledCheck.snapshot, cancelledCheck.occurrence, "dismissed");
		const pCancelled = deriveTopicProgress(twoStepTree, [
			predict.message,
			predictAns,
			check1.message,
			failAns,
			makeAssistantText("fb1", "Watch the negative sign when squaring."),
			cancelledCheck.message,
			cancelRes,
		]);
		assert.equal(pCancelled.hasOpenQuestion, false);
		assert.equal(pCancelled.steps.get("n1")?.covered, true);
		assert.equal(pCancelled.steps.get("n1")?.needsReview, true);

		// A passing coding check does NOT clear a prior native conceptual quiz miss
		const nativeMiss: LhMessage[] = [
			makeAssistantQuiz("na1", "nq1", "n2", "Conceptual check?"),
			makeQuizAnswer("nq1", "Conceptual check?", { correct: false }),
			makeAssistantText("na2", "Revisit why."),
		];
		const codeCheck = makePluginPose("pm4", "pc4", "n2", "Code check on n2", { role: "check" });
		const codePass = makePluginAnswer("pr4", codeCheck.snapshot, codeCheck.occurrence, {
			grading: { result: { status: "passed", exitCode: 0 } },
		});
		const pMixed = deriveTopicProgress(twoStepTree, [
			...nativeMiss,
			codeCheck.message,
			codePass,
			makeAssistantText("fb2", "Tests passed."),
		]);
		assert.equal(pMixed.steps.get("n2")?.covered, true);
		assert.equal(pMixed.steps.get("n2")?.needsReview, true);

		// Same-plugin passing check + feedback clears its own earlier test failure
		const retryCheck = makePluginPose("pm5", "pc5", "n1", "Retry square(x) again", { role: "check" });
		const retryPass = makePluginAnswer("pr5", retryCheck.snapshot, retryCheck.occurrence, {
			grading: { result: { status: "passed", exitCode: 0 } },
		});
		const pRecovered = deriveTopicProgress(twoStepTree, [
			check1.message,
			failAns,
			makeAssistantText("fb1", "Fix negative inputs."),
			retryCheck.message,
			retryPass,
			makeAssistantText("fb3", "All tests pass now."),
		]);
		assert.equal(pRecovered.steps.get("n1")?.covered, true);
		assert.equal(pRecovered.steps.get("n1")?.needsReview, false);

		// Plugin grading.error sets needsReview
		const errCheck = makePluginPose("pm6", "pc6", "n2", "Runner test", { role: "check" });
		const errAns = makePluginAnswer("pr6", errCheck.snapshot, errCheck.occurrence, {
			grading: { error: "Runner timed out" },
		});
		const pErr = deriveTopicProgress(twoStepTree, [
			errCheck.message,
			errAns,
			makeAssistantText("fb4", "Let's review manually."),
		]);
		assert.equal(pErr.steps.get("n2")?.covered, true);
		assert.equal(pErr.steps.get("n2")?.needsReview, true);

		// Open plugin question survives later assistant prose!
		const openPlugin = makePluginPose("pm_open", "pc_open", "n2", "Still open plugin check", { role: "check" });
		const pPluginOpen = deriveTopicProgress(twoStepTree, [
			openPlugin.message,
			makeAssistantText("later_prose", "Take your time."),
		]);
		assert.equal(pPluginOpen.hasOpenQuestion, true);
		assert.equal(pPluginOpen.steps.get("n2")?.covered, false);
		assert.equal(pPluginOpen.steps.get("n2")?.state, "in-progress");
	});

	it("preserves evidence across plan revisions and reopens when a new unassessed step is added", () => {
		const initialTree = createTree([{ id: "n1", title: "Step 1" }], []);
		const msgs: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Check n1?"),
			makeQuizAnswer("q1", "Check n1?", { correct: true }),
			makeAssistantText("a2", "Well done."),
		];
		const initial = deriveTopicProgress(initialTree, msgs);
		assert.equal(initial.allCovered, true);
		assert.equal(initial.state, "covered");

		const revisedTree = createTree(
			[
				{ id: "n1", title: "Step 1 (renamed)" },
				{ id: "n2", title: "New required step" },
			],
			[{ from: "n1", to: "n2" }],
		);
		const revised = deriveTopicProgress(revisedTree, msgs);
		assert.equal(revised.steps.get("n1")?.covered, true);
		assert.equal(revised.steps.get("n2")?.covered, false);
		assert.equal(revised.steps.get("n2")?.state, "upcoming");
		assert.equal(revised.allCovered, false);
		assert.equal(revised.state, "in-progress");
	});

	it("treats saved plugin questions on errored/aborted assistants as pending (matching canonical selectors) while granting no credit for failed turns", () => {
		const coveredN1: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Concept check on n1?"),
			makeQuizAnswer("q1", "Concept check on n1?", { correct: false }),
			makeAssistantText("fb1", "Revisit why."),
		];

		for (const stopReason of ["error", "aborted"] as const) {
			const pose = makePluginPose(`pm_${stopReason}`, `pc_${stopReason}`, "n1", "Fix square(x)", {
				stopReason,
			});
			const openMessages = [...coveredN1, pose.message];
			assert.equal(pendingPluginQuestionOf(openMessages)?.questionId, pose.snapshot.questionId);

			const openProgress = deriveTopicProgress(twoStepTree, openMessages);
			assert.equal(openProgress.hasOpenQuestion, true);
			assert.equal(openProgress.allCovered, false);
			assert.equal(openProgress.state, "in-progress");
			assert.equal(openProgress.steps.get("n1")?.covered, false);
			assert.equal(openProgress.steps.get("n1")?.hasOpenQuestion, true);
			assert.equal(openProgress.steps.get("n1")?.awaitingFeedback, undefined);
			assert.equal(openProgress.steps.get("n1")?.needsReview, true);
			assert.deepEqual(openProgress.steps.get("n1")?.review, {
				question: "Concept check on n1?",
				reason: "missed",
			});

			// Answering the posed plugin question closes pending authority, yet grants no credit for the failed turn.
			const ans = makePluginAnswer(`pr_${stopReason}`, pose.snapshot, pose.occurrence, {
				grading: { result: { passed: true } },
			});
			const answeredMessages = [...openMessages, ans, makeAssistantText(`fb_${stopReason}`, "Done.")];
			assert.equal(pendingPluginQuestionOf(answeredMessages), undefined);
			const answeredProgress = deriveTopicProgress(twoStepTree, answeredMessages);
			assert.equal(answeredProgress.hasOpenQuestion, false);
			assert.equal(answeredProgress.steps.get("n1")?.covered, true);
			assert.equal(answeredProgress.steps.get("n1")?.needsReview, true);

			// Cancelling restores earlier valid covered + needsReview evidence.
			const cancelled = makePluginCancellation(`pcancel_${stopReason}`, pose.snapshot, pose.occurrence, "dismissed");
			const cancelledProgress = deriveTopicProgress(twoStepTree, [...openMessages, cancelled]);
			assert.equal(cancelledProgress.hasOpenQuestion, false);
			assert.equal(cancelledProgress.steps.get("n1")?.covered, true);
			assert.equal(cancelledProgress.steps.get("n1")?.needsReview, true);
			assert.equal(cancelledProgress.steps.get("n1")?.hasOpenQuestion, undefined);
		}

		// Pose-blocked AGY plugin question stays "failed" (not pending) per pluginQuestionCallsOf.
		const blockedPose = makePluginPose("agy_pm", "agy_pc", "n2", "Blocked plugin check", {
			provider: ANTIGRAVITY_PROVIDER,
			stopReason: "error",
		});
		const blockedErr: LhMessage = {
			id: antigravityPoseErrorId("agy_pm"),
			role: "assistant",
			provider: ANTIGRAVITY_PROVIDER,
			api: "faux",
			model: "test-model",
			stopReason: "error",
			errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED,
			usage: ZERO_USAGE,
			content: [],
			timestamp: 300,
		};
		const blockedMsgs = [...coveredN1, blockedPose.message, blockedErr];
		assert.equal(pluginQuestionCallsOf(blockedMsgs)[0]?.status, "failed");
		const blockedProgress = deriveTopicProgress(twoStepTree, blockedMsgs);
		assert.equal(blockedProgress.hasOpenQuestion, false);
		assert.equal(blockedProgress.steps.get("n2")?.covered, false);
		assert.equal(blockedProgress.steps.get("n2")?.hasOpenQuestion, undefined);

		// Unanswered native quiz on errored assistant is NOT answerable per pendingQuestionOf.
		const failedNativeMsgs = [
			...coveredN1,
			makeAssistantQuiz("na_err", "nq_err", "n2", "Broken native check?", { stopReason: "error" }),
		];
		assert.equal(pendingQuestionOf(failedNativeMsgs), null);
		assert.equal(deriveTopicProgress(twoStepTree, failedNativeMsgs).hasOpenQuestion, false);
	});

	it("tracks unresolved misses per source so a coding fail then pass never erases a conceptual miss (or vice versa)", () => {
		const nativeMiss: LhMessage[] = [
			makeAssistantQuiz("na1", "nq1", "n1", "Why must ln(x) have x > 0?"),
			makeQuizAnswer("nq1", "Why must ln(x) have x > 0?", { correct: false }),
			makeAssistantText("na2", "Because e^y is strictly positive."),
		];
		const codeFailPose = makePluginPose("cp1", "cc1", "n1", "Implement safeLog(x)");
		const codeFailAns = makePluginAnswer("cr1", codeFailPose.snapshot, codeFailPose.occurrence, {
			grading: { result: { status: "failed", exitCode: 1 } },
		});
		const codePassPose = makePluginPose("cp2", "cc2", "n1", "Retry safeLog(x)");
		const codePassStatus = makePluginAnswer("cr2", codePassPose.snapshot, codePassPose.occurrence, {
			grading: { result: { status: "passed", exitCode: 0 } },
		});

		const afterStatusPass = deriveTopicProgress(twoStepTree, [
			...nativeMiss,
			codeFailPose.message,
			codeFailAns,
			makeAssistantText("fb1", "Guard x <= 0."),
			codePassPose.message,
			codePassStatus,
			makeAssistantText("fb2", "Tests now pass."),
		]);
		assert.equal(afterStatusPass.steps.get("n1")?.covered, true);
		assert.equal(afterStatusPass.steps.get("n1")?.needsReview, true);
		assert.deepEqual(afterStatusPass.steps.get("n1")?.review, {
			question: "Why must ln(x) have x > 0?",
			reason: "missed",
		});

		// Even a plugin result with passed: true or result: true must not clear a native conceptual miss.
		for (const grading of [{ result: { passed: true } }, { result: true }] as PluginQuestionAnswer["grading"][]) {
			const codePassStrict = makePluginAnswer("cr_strict", codePassPose.snapshot, codePassPose.occurrence, {
				grading,
			});
			const p = deriveTopicProgress(twoStepTree, [
				...nativeMiss,
				codeFailPose.message,
				codeFailAns,
				makeAssistantText("fb1", "Guard x <= 0."),
				codePassPose.message,
				codePassStrict,
				makeAssistantText("fb2", "Tests now pass."),
			]);
			assert.equal(p.steps.get("n1")?.needsReview, true);
			assert.deepEqual(p.steps.get("n1")?.review, {
				question: "Why must ln(x) have x > 0?",
				reason: "missed",
			});
		}

		// Reverse: a passing native quiz does not erase an unresolved coding failure.
		const nativePassPose = makeAssistantQuiz("np1", "nq_pass", "n1", "For which x is ln(x) defined?");
		const nativePassAns = makeQuizAnswer("nq_pass", "For which x is ln(x) defined?", { correct: true });
		const afterNativePassOnly = deriveTopicProgress(twoStepTree, [
			...nativeMiss,
			codeFailPose.message,
			codeFailAns,
			makeAssistantText("fb1", "Guard x <= 0."),
			nativePassPose,
			nativePassAns,
			makeAssistantText("fb2", "Right — x > 0."),
		]);
		assert.equal(afterNativePassOnly.steps.get("n1")?.needsReview, true);
		assert.deepEqual(afterNativePassOnly.steps.get("n1")?.review, {
			question: "Implement safeLog(x)",
			reason: "plugin",
		});

		// Once BOTH native and plugin checks pass with feedback, needsReview clears.
		const afterBothPass = deriveTopicProgress(twoStepTree, [
			...nativeMiss,
			codeFailPose.message,
			codeFailAns,
			makeAssistantText("fb1", "Guard x <= 0."),
			nativePassPose,
			nativePassAns,
			makeAssistantText("fb2", "Right — x > 0."),
			codePassPose.message,
			codePassStatus,
			makeAssistantText("fb3", "All tests pass."),
		]);
		assert.equal(afterBothPass.steps.get("n1")?.needsReview, false);
		assert.equal(afterBothPass.steps.get("n1")?.review, undefined);

		// Two distinct plugins: passing plugin B never clears plugin A's miss.
		const pluginB = makePluginPose("pb1", "bc1", "n2", "Plot curve", {
			pluginId: "plot-plugin",
			typeId: "plot",
		});
		const pluginBPass = makePluginAnswer("prb1", pluginB.snapshot, pluginB.occurrence, {
			grading: { result: { passed: true } },
		});
		const pluginA = makePluginPose("pa1", "ac1", "n2", "Implement f(x)", {
			pluginId: "coding-questions",
			typeId: "code",
		});
		const pluginAFail = makePluginAnswer("pra1", pluginA.snapshot, pluginA.occurrence, {
			grading: { result: { passed: false } },
		});
		const twoPluginProgress = deriveTopicProgress(twoStepTree, [
			pluginA.message,
			pluginAFail,
			makeAssistantText("fba", "Fix edge case."),
			pluginB.message,
			pluginBPass,
			makeAssistantText("fbb", "Nice plot."),
		]);
		assert.equal(twoPluginProgress.steps.get("n2")?.needsReview, true);
		assert.deepEqual(twoPluginProgress.steps.get("n2")?.review, {
			question: "Implement f(x)",
			reason: "plugin",
		});

		// Native explain "I don't know" clears when a later native quiz passes with feedback.
		const explainUnsure = deriveTopicProgress(twoStepTree, [
			makeAssistantQuiz("ex1", "qe1", "n2", "Explain linearity", { tool: "explain" }),
			makeQuizAnswer("qe1", "Explain linearity", { tool: "explain", dontKnow: true }),
			makeAssistantText("fbe", "Here is the definition."),
			makeAssistantQuiz("qz1", "qq1", "n2", "Is f(ax+by)=af(x)+bf(y)?"),
			makeQuizAnswer("qq1", "Is f(ax+by)=af(x)+bf(y)?", { correct: true }),
			makeAssistantText("fbq", "Exact."),
		]);
		assert.equal(explainUnsure.steps.get("n2")?.needsReview, false);
	});

	it("distinguishes unanswered open questions/predictions from answered awaiting-feedback and interrupted checks", () => {
		const openCheck = deriveTopicProgress(twoStepTree, [
			makeAssistantQuiz("a1", "q1", "n1", "Open check?"),
		]);
		assert.equal(openCheck.steps.get("n1")?.hasOpenQuestion, true);
		assert.equal(openCheck.steps.get("n1")?.awaitingFeedback, undefined);

		const openPredict = deriveTopicProgress(twoStepTree, [
			makeAssistantQuiz("a1", "p1", "n1", "Predict?", { type: "predict" }),
		]);
		assert.equal(openPredict.steps.get("n1")?.hasOpenQuestion, true);
		assert.equal(openPredict.steps.get("n1")?.awaitingFeedback, undefined);

		const awaitingPass = deriveTopicProgress(twoStepTree, [
			makeAssistantQuiz("a1", "q1", "n1", "Answered check?"),
			makeQuizAnswer("q1", "Answered check?", { correct: true }),
		]);
		assert.equal(awaitingPass.hasOpenQuestion, false);
		assert.equal(awaitingPass.steps.get("n1")?.hasOpenQuestion, undefined);
		assert.equal(awaitingPass.steps.get("n1")?.awaitingFeedback, true);

		const interrupted = deriveTopicProgress(twoStepTree, [
			makeAssistantQuiz("a1", "q1", "n1", "Interrupted check?"),
			makeAssistantText("a2", "Moving on."),
		]);
		assert.equal(interrupted.hasOpenQuestion, false);
		assert.equal(interrupted.steps.get("n1")?.hasOpenQuestion, undefined);
		assert.equal(interrupted.steps.get("n1")?.awaitingFeedback, undefined);
	});

	it("exposes per-category misses and clearedMissCategories accurately across simultaneous failures and feedback gates", () => {
		const nativeMiss: LhMessage[] = [
			makeAssistantQuiz("nm1", "nq1", "n1", "Why must x > 0?"),
			makeQuizAnswer("nq1", "Why must x > 0?", { correct: false }),
		];
		const codeFail = makePluginPose("cf1", "cc1", "n1", "Implement safeLog(x)");
		const codeFailAns = makePluginAnswer("cfa1", codeFail.snapshot, codeFail.occurrence, {
			grading: { result: { status: "failed", exitCode: 1 } },
		});

		const bothPending = deriveTopicProgress(twoStepTree, [
			...nativeMiss,
			codeFail.message,
			codeFailAns,
		]);
		assert.deepEqual(bothPending.steps.get("n1")?.misses, [
			{ category: "native", question: "Why must x > 0?", reason: "missed" },
			{ category: "plugin:coding-questions:code", question: "Implement safeLog(x)", reason: "plugin" },
		]);
		assert.deepEqual(bothPending.steps.get("n1")?.review, {
			question: "Implement safeLog(x)",
			reason: "plugin",
		});
		assert.equal(bothPending.steps.get("n1")?.clearedMissCategories, undefined);

		// Passing plugin check WITHOUT feedback does not record clearedMissCategories or drop either miss.
		const codePass = makePluginPose("cp1", "cc2", "n1", "Retry safeLog(x)");
		const codePassAns = makePluginAnswer("cpa1", codePass.snapshot, codePass.occurrence, {
			grading: { result: { status: "passed", exitCode: 0 } },
		});
		const passNoFb = deriveTopicProgress(twoStepTree, [
			...nativeMiss,
			codeFail.message,
			codeFailAns,
			codePass.message,
			codePassAns,
		]);
		assert.equal(passNoFb.steps.get("n1")?.clearedMissCategories, undefined);
		assert.equal(passNoFb.steps.get("n1")?.misses?.length, 2);

		// Passing plugin check WITH feedback clears only plugin:coding-questions:code and preserves native miss.
		const passWithFb = deriveTopicProgress(twoStepTree, [
			...nativeMiss,
			codeFail.message,
			codeFailAns,
			codePass.message,
			codePassAns,
			makeAssistantText("fb_code", "Tests pass — now revisit the domain reasoning."),
		]);
		assert.deepEqual(passWithFb.steps.get("n1")?.clearedMissCategories, ["plugin:coding-questions:code"]);
		assert.deepEqual(passWithFb.steps.get("n1")?.misses, [
			{ category: "native", question: "Why must x > 0?", reason: "missed" },
		]);

		// Ungraded explain + feedback does NOT add "native" to clearedMissCategories.
		const ungradedExplain = deriveTopicProgress(twoStepTree, [
			makeAssistantQuiz("ex1", "qe1", "n2", "Explain logarithms.", { tool: "explain" }),
			makeQuizAnswer("qe1", "Explain logarithms.", { tool: "explain", text: "Inverse of exp" }),
			makeAssistantText("fb_ex", "Nice phrasing."),
		]);
		assert.equal(ungradedExplain.steps.get("n2")?.clearedMissCategories, undefined);

		// Earlier native pass + feedback followed by a newer native miss records "native" cleared AND retains the newer miss.
		const clearedThenMissed = deriveTopicProgress(twoStepTree, [
			makeAssistantQuiz("np1", "q_np1", "n2", "First native check?"),
			makeQuizAnswer("q_np1", "First native check?", { correct: true }),
			makeAssistantText("fb_np1", "Correct!"),
			makeAssistantQuiz("nm2", "q_nm2", "n2", "Follow-up native check?"),
			makeQuizAnswer("q_nm2", "Follow-up native check?", { correct: false }),
		]);
		assert.deepEqual(clearedThenMissed.steps.get("n2")?.clearedMissCategories, ["native"]);
		assert.deepEqual(clearedThenMissed.steps.get("n2")?.misses, [
			{ category: "native", question: "Follow-up native check?", reason: "missed" },
		]);

		// Distinct plugins keep separate miss categories.
		const pluginB = makePluginPose("pb1", "bc1", "n2", "Plot ln(x)", {
			pluginId: "plot-plugin",
			typeId: "plot",
		});
		const pluginBPass = makePluginAnswer("pba1", pluginB.snapshot, pluginB.occurrence, {
			grading: { result: { passed: true } },
		});
		const distinctPlugins = deriveTopicProgress(twoStepTree, [
			codeFail.message,
			codeFailAns,
			pluginB.message,
			pluginBPass,
			makeAssistantText("fb_b", "Nice plot."),
		]);
		assert.deepEqual(distinctPlugins.steps.get("n1")?.clearedMissCategories, undefined);
		assert.deepEqual(distinctPlugins.steps.get("n2")?.clearedMissCategories, ["plugin:plot-plugin:plot"]);
	});

	it("handles long histories efficiently in linear time", () => {
		const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, title: `Step ${i}` }));
		const edges = Array.from({ length: 39 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` }));
		const tree = createTree(nodes, edges);
		const msgs: LhMessage[] = [];
		for (let i = 0; i < 40; i++) {
			for (let j = 0; j < 20; j++) {
				msgs.push(makeAssistantText(`t_${i}_${j}`, `Exposition ${i}-${j}`));
			}
			msgs.push(makeAssistantQuiz(`a_${i}`, `q_${i}`, `n${i}`, `Check ${i}?`));
			msgs.push(makeQuizAnswer(`q_${i}`, `Check ${i}?`, { correct: true }));
			msgs.push(makeAssistantText(`fb_${i}`, `Good on ${i}.`));
		}
		const start = performance.now();
		const result = deriveTopicProgress(tree, msgs);
		const elapsedMs = performance.now() - start;
		assert.equal(result.allCovered, true);
		assert.equal(result.hasOpenQuestion, false);
		assert.equal(result.state, "covered");
		assert.ok(elapsedMs < 500, `Expected linear derivation to stay fast, took ${elapsedMs.toFixed(1)}ms`);
	});
});
