import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Type } from "typebox";
import type { JsonObject } from "@earendil-works/pi-ai";
import { createTree } from "../src/core/plan-tree.ts";
import {
	buildTopicSeedMessages,
} from "../src/core/topic.ts";
import {
	TOPIC_SAFE_RECAP_STRAND,
	TEACHER_BRIEF_MAX_CHARS,
	buildPedagogicalHandoffBrief,
	buildTopicLearningRecord,
	isSafeTopicAssessment,
	mergeCarriedTopicEvidence,
	safeTopicMessages,
	type TopicLearningRecord,
} from "../src/core/topic-learning.ts";
import { newCompactionMarker } from "../src/core/compaction.ts";
import {
	newAnswerResult,
	newUserMessage,
	type LhMessage,
} from "../src/core/native-messages.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { PluginQuestionAnswer, PluginQuestionSnapshot } from "../src/core/plugin-questions.ts";
import type { ProbeAssessment } from "../src/core/contracts/probe.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";

const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeUserText(text: string, timestamp: number): LhMessage {
	return { ...newUserMessage(text), timestamp };
}

function makeAssistantText(id: string, text: string, opts?: { stopReason?: "stop" | "error" | "aborted" }): LhMessage {
	return {
		id,
		role: "assistant",
		provider: "test",
		api: "faux",
		model: "test-model",
		stopReason: opts?.stopReason ?? "stop",
		usage: ZERO_USAGE,
		content: [{ type: "text", text }],
		timestamp: 200,
	};
}

function makeAssistantQuiz(
	id: string,
	callId: string,
	nodeId: string,
	question: string,
	opts?: {
		type?: "predict" | "check";
		prose?: string;
		correctAnswer?: string;
		explanation?: string;
		thinking?: string;
		stopReason?: "toolUse" | "error" | "aborted";
	},
): LhMessage {
	return {
		id,
		role: "assistant",
		provider: "test",
		api: "faux",
		model: "test-model",
		stopReason: opts?.stopReason ?? "toolUse",
		usage: ZERO_USAGE,
		content: [
			...(opts?.thinking ? [{ type: "thinking" as const, thinking: opts.thinking }] : []),
			...(opts?.prose ? [{ type: "text" as const, text: opts.prose }] : []),
			{
				type: "toolCall" as const,
				id: callId,
				name: "quiz",
				arguments: {
					nodeId,
					type: opts?.type ?? "check",
					question,
					options: [
						{ label: "Option A", value: "a" },
						{ label: "Option B", value: "b" },
					],
					correctAnswer: opts?.correctAnswer ?? "a",
					explanation: opts?.explanation ?? "HIDDEN_EXPLANATION_KEY",
				},
			},
		],
		timestamp: 100,
	};
}

function makeQuizAnswer(
	callId: string,
	questionText: string,
	opts: {
		correct?: boolean;
		dontKnow?: boolean;
		dismissed?: boolean;
		questionType?: "predict" | "check";
		explanation?: string;
	} = {},
): LhMessage {
	const answer: QuestionAnswerData = {
		kind: "quiz",
		tool: "quiz",
		...(opts.questionType ? { questionType: opts.questionType } : {}),
		questionText,
		options: [
			{ index: 0, label: "Option A" },
			{ index: 1, label: "Option B" },
		],
		dontKnow: opts.dontKnow ?? false,
		answers: opts.dontKnow
			? []
			: [{ index: opts.correct === false ? 1 : 0, value: opts.correct === false ? "B" : "A", label: opts.correct === false ? "Option B" : "Option A" }],
		...(opts.dontKnow ? {} : { correct: opts.correct ?? true, correctIndices: [0] }),
		...(opts.dismissed ? { dismissed: true } : {}),
		...(opts.explanation ? { explanation: opts.explanation } : {}),
		answeredAt: "2026-12-30T00:00:00.000Z",
	};
	return newAnswerResult(callId, "quiz", answer);
}

function makePlanInitPair(idPrefix: string, ok = true): LhMessage[] {
	const callId = `call_plan_${idPrefix}`;
	return [
		{
			id: `asst_plan_${idPrefix}`,
			role: "assistant",
			provider: "test",
			api: "faux",
			model: "test-model",
			stopReason: "toolUse",
			usage: ZERO_USAGE,
			content: [{ type: "toolCall", id: callId, name: "plan_init", arguments: { mermaid: "graph TD\n  a[A]" } }],
			timestamp: 300,
		},
		{
			id: `res_plan_${idPrefix}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "plan_init",
			content: [{ type: "text", text: ok ? '{"ok":true}' : "bad mermaid" }],
			details: { ok },
			isError: !ok,
			timestamp: 301,
		},
	];
}

function makeUnitCompletePair(
	idPrefix: string,
	folderId: string,
	completedUnitId: string,
	summary: string,
	opts?: { ok?: boolean; isError?: boolean; assistantStopReason?: "toolUse" | "error" },
): LhMessage[] {
	const callId = `call_tuc_${idPrefix}`;
	return [
		{
			id: `asst_tuc_${idPrefix}`,
			role: "assistant",
			provider: "test",
			api: "faux",
			model: "test-model",
			stopReason: opts?.assistantStopReason ?? "toolUse",
			usage: ZERO_USAGE,
			content: [{ type: "toolCall", id: callId, name: "topic_unit_complete", arguments: { summary } }],
			timestamp: 400,
		},
		{
			id: `res_tuc_${idPrefix}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "topic_unit_complete",
			content: [{ type: "text", text: opts?.isError ? "refused" : '{"ok":true}' }],
			details: opts?.isError
				? { ok: false, error: "refused" }
				: {
						ok: opts?.ok ?? true,
						folderId,
						topicTitle: "Calculus",
						completedUnitId,
						completedUnitTitle: completedUnitId,
						summary,
						nextUnits: [],
					},
			isError: opts?.isError ?? false,
			timestamp: 401,
		},
	];
}

function makeNativeProbePair(idPrefix: string, assessment: ProbeAssessment): LhMessage[] {
	const callId = `call_probe_native_${idPrefix}`;
	return [
		{
			id: `asst_probe_${idPrefix}`,
			role: "assistant",
			provider: "anthropic",
			api: "messages",
			model: "claude-test",
			stopReason: "toolUse",
			usage: ZERO_USAGE,
			content: [{ type: "toolCall", id: callId, name: "probe_done", arguments: { assessment: { ...assessment, strands: assessment.strands.map(s => ({ ...s })) } } }],
			timestamp: 50,
		},
		{
			id: `res_probe_${idPrefix}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: 51,
		},
	];
}

function makeBaseRecord(overrides: Partial<ChatRecord> = {}): ChatRecord {
	return {
		id: "chat_1",
		title: "Lesson 1",
		createdAt: "2026-12-30T00:00:00.000Z",
		updatedAt: "2026-12-30T01:00:00.000Z",
		messages: [],
		...overrides,
	};
}

describe("buildTopicLearningRecord", () => {
	it("treats untouched synthetic topic seeds as hasWork: false with no untrusted brief leakage", () => {
		const tree = createTree(
			[
				{ id: "application", title: "Application" },
				{ id: "foundation", title: "Foundation" },
			],
			[{ from: "foundation", to: "application" }],
		);
		const seedAssessment: ProbeAssessment = {
			strands: [{ strand: "Topic progression & established landmarks", assessment: "UNTRUSTED_PRIOR_BRIEF_MARKER" }],
			summary: "UNTRUSTED_PRIOR_SUMMARY_MARKER",
		};
		const record = makeBaseRecord({
			id: "chat_seed",
			tree,
			topicLink: {
				folderId: "f_calc",
				unitId: "u_part2",
				spawnMode: "split",
				previousChatId: "chat_prev",
				handoffBrief: "UNTRUSTED_LINK_BRIEF_MARKER",
			},
			messages: buildTopicSeedMessages({ assessment: seedAssessment, splitPlanTree: tree, nowMs: 1000 }),
		});

		const learning = buildTopicLearningRecord(record);
		assert.equal(learning.chatId, "chat_seed");
		assert.equal(learning.folderId, "f_calc");
		assert.equal(learning.unitId, "u_part2");
		assert.equal(learning.spawnMode, "split");
		assert.equal(learning.previousChatId, "chat_prev");
		assert.equal(learning.hasWork, false);
		assert.equal(learning.allCovered, false);
		assert.equal(learning.hasOpenQuestion, false);
		assert.equal(learning.state, "upcoming");
		assert.equal(learning.completed, false);
		// First ready remaining step must respect prerequisites, NOT declaration order.
		assert.equal(learning.nextStepId, "foundation");
		assert.equal(learning.nextStepTitle, "Foundation");
		const serialized = JSON.stringify(learning);
		assert.ok(!serialized.includes("UNTRUSTED_PRIOR_BRIEF_MARKER"));
		assert.ok(!serialized.includes("UNTRUSTED_PRIOR_SUMMARY_MARKER"));
		assert.ok(!serialized.includes("UNTRUSTED_LINK_BRIEF_MARKER"));
	});

	it("preserves declaration order among equally ready remaining steps on a split", () => {
		const tree = createTree(
			[
				{ id: "a", title: "Alpha" },
				{ id: "b", title: "Beta" },
				{ id: "c", title: "Gamma" },
			],
			[
				{ from: "a", to: "b" },
				{ from: "a", to: "c" },
			],
		);
		const record = makeBaseRecord({
			tree,
			messages: [
				makeAssistantQuiz("a1", "q1", "a", "Check A"),
				makeQuizAnswer("q1", "Check A", { correct: true, questionType: "check" }),
				makeAssistantText("t1", "Nice work on Alpha."),
			],
		});
		const learning = buildTopicLearningRecord(record);
		assert.equal(learning.nextStepId, "b");
		assert.equal(learning.nextStepTitle, "Beta");
	});

	it("keeps predictions as context only and never marks them as checked knowledge", () => {
		const tree = createTree(
			[
				{ id: "s1", title: "Logarithm domain" },
				{ id: "s2", title: "Derivative of ln" },
			],
			[{ from: "s1", to: "s2" }],
		);
		const record = makeBaseRecord({
			tree,
			messages: [
				makeAssistantQuiz("a1", "p1", "s1", "Predict: can x be negative in ln(x)?", { type: "predict" }),
				makeQuizAnswer("p1", "Predict: can x be negative in ln(x)?", {
					correct: true,
					questionType: "predict",
				}),
				makeAssistantText("t1", "Interesting prediction — let's check it together."),
			],
		});

		const learning = buildTopicLearningRecord(record);
		assert.equal(learning.allCovered, false);
		assert.equal(learning.completed, false);
		assert.equal(learning.checkedKnowledge.length, 0);
		assert.equal(learning.predictions.length, 1);
		assert.equal(learning.predictions[0]!.stepId, "s1");
		assert.equal(learning.nextStepId, "s1");

		const brief = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Logarithms (Part 2)",
			targetMode: "split",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [learning],
		});
		assert.ok(!/You checked.*Logarithm domain/i.test(brief.markdownBrief));
		assert.match(brief.markdownBrief, /prediction/i);
		assert.match(brief.teacherBrief, /NOT taught or checked yet/);
	});

	it("strictly excludes compaction markers, hidden answers, thinking blocks, tool payloads, and private-looking notes", () => {
		const tree = createTree([{ id: "s1", title: "Chain rule" }], []);
		const pluginSnap: PluginQuestionSnapshot = {
			protocolVersion: 2,
			requiresGrading: true,
			pluginId: "demo-plugin",
			typeId: "freeform",
			label: "Freeform",
			variant: "teach",
			questionId: "pq_1",
			occurrence: { messageId: "asst_pq", contentIndex: 0, toolCallId: "call_pq", toolName: "plugin_q" },
			contractVersion: 1,
			input: {
				type: "check",
				nodeId: "s1",
				question: "State the derivative of f(g(x)).",
				payload: { secretHint: "HIDDEN_PLUGIN_PAYLOAD_MARKER" },
			},
			questionSchema: Type.Any(),
			answerSchema: Type.Any(),
			showThinking: false,
			requiresAnswerRefinement: false,
		};
		const pluginAnswer: PluginQuestionAnswer = {
			kind: "plugin-question",
			questionId: "pq_1",
			pluginId: "demo-plugin",
			typeId: "freeform",
			contractVersion: 1,
			answer: { learnerSecret: "HIDDEN_PLUGIN_ANSWER_MARKER" },
			grading: { result: { correct: false, solution: "HIDDEN_PLUGIN_GRADING_MARKER" } },
			answeredAt: "2026-12-30T00:10:00.000Z",
		};
		const messages: LhMessage[] = [
			newUserMessage("I want to learn calculus to understand backpropagation."),
			makeAssistantQuiz("a1", "q1", "s1", "What is d/dx sin(x^2)?", {
				prose: "Define the composition $h(x) = f(g(x))$ where $h'(x) = f'(g(x)) g'(x)$.",
				correctAnswer: "HIDDEN_CORRECT_ANSWER_MARKER",
				explanation: "HIDDEN_EXPLANATION_MARKER",
				thinking: "HIDDEN_THINKING_MARKER",
			}),
			makeQuizAnswer("q1", "What is d/dx sin(x^2)?", {
				correct: false,
				explanation: "HIDDEN_RESULT_EXPLANATION_MARKER",
			}),
			{
				id: "asst_pq",
				role: "assistant",
				provider: "test",
				api: "faux",
				model: "test-model",
				stopReason: "toolUse",
				usage: ZERO_USAGE,
				content: [{ type: "toolCall", id: "call_pq", name: "plugin_q", arguments: { payload: "HIDDEN_RAW_ARGS_MARKER" } }],
				lhQuestions: { "0": pluginSnap },
				timestamp: 250,
			},
			{
				id: "res_pq",
				role: "toolResult",
				toolCallId: "call_pq",
				toolName: "plugin_q",
				content: [{ type: "text", text: "HIDDEN_TOOL_RESULT_TEXT_MARKER" }],
				details: pluginAnswer as unknown as JsonObject,
				lhQuestionOccurrence: pluginSnap.occurrence,
				isError: false,
				timestamp: 260,
			},
			{
				id: "asst_tool",
				role: "assistant",
				provider: "test",
				api: "faux",
				model: "test-model",
				stopReason: "toolUse",
				usage: ZERO_USAGE,
				content: [{ type: "toolCall", id: "call_fs", name: "read", arguments: { path: "/vault/LearnHarness/PRIVATE_NOTE_MARKER.md" } }],
				timestamp: 270,
			},
			{
				id: "res_tool",
				role: "toolResult",
				toolCallId: "call_fs",
				toolName: "read",
				content: [{ type: "text", text: "PRIVATE_NOTE_CONTENT_MARKER" }],
				details: { note: "PRIVATE_NOTE_DETAILS_MARKER" },
				isError: false,
				timestamp: 271,
			},
			makeAssistantText("t_fb", "Notice the inner derivative g'(x) factor must multiply f'(g(x))."),
			newCompactionMarker("HIDDEN_COMPACTION_MARKER", {
				firstKeptMessageId: "a1",
				tokensBefore: 100_000,
				at: "2026-12-30T00:20:00.000Z",
			}),
		];

		const record = makeBaseRecord({
			id: "chat_sec",
			tree,
			topicLink: { folderId: "f1", unitId: "u1" },
			messages,
		});
		const learning = buildTopicLearningRecord(record);
		const brief = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Log Chain Rule",
			targetMode: "unit",
			completedUnitTitles: ["Chain rule"],
			upcomingUnitTitles: [],
			sourceRecords: [record],
		});

		const combined = JSON.stringify({ learning, brief });
		for (const marker of [
			"HIDDEN_PLUGIN_PAYLOAD_MARKER",
			"HIDDEN_PLUGIN_ANSWER_MARKER",
			"HIDDEN_PLUGIN_GRADING_MARKER",
			"HIDDEN_CORRECT_ANSWER_MARKER",
			"HIDDEN_EXPLANATION_MARKER",
			"HIDDEN_THINKING_MARKER",
			"HIDDEN_RESULT_EXPLANATION_MARKER",
			"HIDDEN_RAW_ARGS_MARKER",
			"HIDDEN_TOOL_RESULT_TEXT_MARKER",
			"PRIVATE_NOTE_MARKER",
			"PRIVATE_NOTE_CONTENT_MARKER",
			"PRIVATE_NOTE_DETAILS_MARKER",
			"HIDDEN_COMPACTION_MARKER",
		]) {
			assert.ok(!combined.includes(marker), `Leaked marker: ${marker}`);
		}
		assert.equal(learning.goal, "I want to learn calculus to understand backpropagation.");
		assert.equal(learning.misses.length, 2);
		assert.match(learning.misses[0]!.text, /State the derivative of f\(g\(x\)\)\. \(needs review\)/);
		assert.equal(learning.misses[0]!.missCategory, "plugin:demo-plugin:freeform");
		assert.match(learning.misses[1]!.text, /What is d\/dx sin\(x\^2\)\? \(missed\)/);
		assert.equal(learning.misses[1]!.missCategory, "native");
		assert.ok(learning.terminology.some((t) => t.text.includes("h'(x) = f'(g(x)) g'(x)")));
	});

	it("validates completed strictly against matching folderId, unitId, real plan, allCovered, !hasOpenQuestion, and no later plan_init", () => {
		const tree = createTree([{ id: "s1", title: "Step 1" }], []);
		const baseMsgs: LhMessage[] = [
			...makePlanInitPair("1"),
			makeAssistantQuiz("a1", "q1", "s1", "Check 1"),
			makeQuizAnswer("q1", "Check 1", { correct: true, questionType: "check" }),
			makeAssistantText("t1", "Well explained."),
		];

		// Valid matching completion
		const valid = buildTopicLearningRecord(
			makeBaseRecord({
				tree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [...baseMsgs, ...makeUnitCompletePair("ok", "f1", "u1", "Established step 1 cleanly.")],
			}),
		);
		assert.equal(valid.allCovered, true);
		assert.equal(valid.completed, true);
		assert.equal(valid.state, "complete");
		assert.equal(valid.wrapUp, "Established step 1 cleanly.");

		// Mismatched folderId / unitId
		const wrongUnit = buildTopicLearningRecord(
			makeBaseRecord({
				tree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [...baseMsgs, ...makeUnitCompletePair("bad_u", "f1", "u2", "Wrong unit.")],
			}),
		);
		assert.equal(wrongUnit.completed, false);
		assert.equal(wrongUnit.state, "covered");
		assert.equal(wrongUnit.wrapUp, undefined);

		const wrongFolder = buildTopicLearningRecord(
			makeBaseRecord({
				tree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [...baseMsgs, ...makeUnitCompletePair("bad_f", "f2", "u1", "Wrong folder.")],
			}),
		);
		assert.equal(wrongFolder.completed, false);

		// Errored completion tool result
		const errored = buildTopicLearningRecord(
			makeBaseRecord({
				tree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [...baseMsgs, ...makeUnitCompletePair("err", "f1", "u1", "Nope", { isError: true })],
			}),
		);
		assert.equal(errored.completed, false);

		// Subsequent successful plan_init invalidates earlier completion
		const replanned = buildTopicLearningRecord(
			makeBaseRecord({
				tree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [
					...baseMsgs,
					...makeUnitCompletePair("old", "f1", "u1", "Old wrap-up"),
					...makePlanInitPair("2", true),
				],
			}),
		);
		assert.equal(replanned.completed, false);
		assert.equal(replanned.wrapUp, undefined);

		// Subsequent FAILED plan_init does NOT invalidate earlier completion
		const failedReplan = buildTopicLearningRecord(
			makeBaseRecord({
				tree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [
					...baseMsgs,
					...makeUnitCompletePair("ok2", "f1", "u1", "Still valid wrap-up"),
					...makePlanInitPair("bad", false),
				],
			}),
		);
		assert.equal(failedReplan.completed, true);
		assert.equal(failedReplan.wrapUp, "Still valid wrap-up");

		// New unassessed step added to tree reopens completion
		const expandedTree = createTree(
			[
				{ id: "s1", title: "Step 1" },
				{ id: "s2", title: "New Step 2" },
			],
			[{ from: "s1", to: "s2" }],
		);
		const reopened = buildTopicLearningRecord(
			makeBaseRecord({
				tree: expandedTree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [...baseMsgs, ...makeUnitCompletePair("ok3", "f1", "u1", "Old summary")],
			}),
		);
		assert.equal(reopened.allCovered, false);
		assert.equal(reopened.completed, false);

		// Open question prevents completion
		const openQ = buildTopicLearningRecord(
			makeBaseRecord({
				tree,
				topicLink: { folderId: "f1", unitId: "u1" },
				messages: [
					...baseMsgs,
					...makeUnitCompletePair("ok4", "f1", "u1", "Premature summary"),
					makeAssistantQuiz("a_open", "q_open", "s1", "One more check?"),
				],
			}),
		);
		assert.equal(openQ.hasOpenQuestion, true);
		assert.equal(openQ.completed, false);
	});

	it("tracks revised learner goal and ignores launch boilerplate and trivial confirmations", () => {
		const record = makeBaseRecord({
			messages: [
				newUserMessage("Let's plan and begin Unit 2: Logarithms."),
				newUserMessage("yes"),
				newUserMessage("I want to understand logarithms for probability theory."),
				newUserMessage("looks good"),
				newUserMessage("Actually my goal is to master entropy in information theory."),
				newUserMessage("Maybe x > 0?"),
			],
		});
		const learning = buildTopicLearningRecord(record);
		assert.equal(learning.goal, "Actually my goal is to master entropy in information theory.");
	});

	it("bounds memory usage on very long lessons with many steps and large prose", () => {
		const nodes = Array.from({ length: 80 }, (_, i) => ({ id: `step_${i}`, title: `Concept ${i}: ${"X".repeat(200)}` }));
		const tree = createTree(nodes, []);
		const bigProse = Array.from({ length: 100 }, (_, i) => `Define notation_${i} = ${"y".repeat(300)}.`).join("\n");
		const messages: LhMessage[] = [
			newUserMessage(`My goal is ${"G".repeat(1000)}`),
			makeAssistantText("t_big", bigProse),
		];
		for (let i = 0; i < 40; i++) {
			messages.push(makeAssistantQuiz(`a_${i}`, `q_${i}`, `step_${i}`, `Question ${i} ${"Q".repeat(400)}?`));
			messages.push(makeQuizAnswer(`q_${i}`, `Question ${i} ${"Q".repeat(400)}?`, { correct: i % 2 === 0, questionType: "check" }));
		}
		messages.push(makeAssistantText("t_end", "Feedback on all answers."));

		const learning = buildTopicLearningRecord(makeBaseRecord({ tree, messages }));
		assert.ok(learning.steps.length <= 40);
		assert.ok(learning.checkedKnowledge.length <= 12);
		assert.ok(learning.misses.length <= 10);
		assert.ok(learning.terminology.length <= 6);
		assert.ok((learning.goal?.length ?? 0) <= 240);
		assert.ok(JSON.stringify(learning).length < 18_000);
	});

	it("keeps a covered-with-feedback missed step in misses only, ignores dismissed quizzes, and flags open checks", () => {
		const tree = createTree(
			[
				{ id: "s1", title: "Logarithm domain" },
				{ id: "s2", title: "Chain rule check" },
			],
			[{ from: "s1", to: "s2" }],
		);
		const record = makeBaseRecord({
			tree,
			topicLink: { folderId: "f1", unitId: "u1" },
			messages: [
				makeAssistantQuiz("a1", "q1", "s1", "Why must ln(x) have x > 0?"),
				makeQuizAnswer("q1", "Why must ln(x) have x > 0?", { correct: false, questionType: "check" }),
				makeAssistantText("fb1", "Because exp(y) > 0 for every real y."),
				makeAssistantQuiz("a2", "q2", "s2", "Dismissed question?"),
				makeQuizAnswer("q2", "Dismissed question?", { dismissed: true, questionType: "check" }),
				makeAssistantQuiz("a3", "q3", "s2", "Open question on chain rule?"),
			],
		});
		const learning = buildTopicLearningRecord(record);
		assert.equal(learning.hasOpenQuestion, true);
		assert.equal(learning.allCovered, false);
		assert.equal(learning.checkedKnowledge.length, 0);
		assert.equal(learning.misses.length, 1);
		assert.equal(learning.misses[0]!.stepId, "s1");
		assert.match(learning.misses[0]!.text, /missed/);
		assert.equal(learning.nextStepId, "s2");
		assert.match(learning.suggestedAction ?? "", /open check/i);

		const splitBrief = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Logarithms (Part 2)",
			targetMode: "split",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [learning],
		});
		assert.match(splitBrief.markdownBrief, /We'll pick up Chain rule check first/);
		assert.ok(!/You checked.*Logarithm domain/i.test(splitBrief.markdownBrief));
		assert.match(splitBrief.teacherBrief, /Open check on Chain rule check/);
	});
});

describe("buildPedagogicalHandoffBrief", () => {
	it("balances misses across all direct parents in a diamond join and preserves caller priority order", () => {
		const parentB: TopicLearningRecord = {
			chatId: "chat_b",
			title: "Chain rule",
			folderId: "f_calc",
			unitId: "chain",
			createdAt: "2026-12-30T00:00:00.000Z",
			updatedAt: "2026-12-30T01:00:00.000Z",
			hasWork: true,
			allCovered: true,
			hasOpenQuestion: false,
			state: "complete",
			completed: true,
			goal: "Master optimization for ML",
			wrapUp: "Chain rule wrapped up.",
			steps: [],
			checkedKnowledge: [{ chatId: "chat_b", unitId: "chain", stepId: "b1", stepTitle: "Chain rule", text: "Chain rule", kind: "checked" }],
			terminology: [{ chatId: "chat_b", unitId: "chain", text: "(f o g)'(x) = f'(g(x)) g'(x)", kind: "terminology" }],
			misses: Array.from({ length: 10 }, (_, i) => ({
				chatId: "chat_b",
				unitId: "chain",
				stepId: `bm_${i}`,
				stepTitle: `Chain nuance ${i}`,
				text: `Chain miss detail ${i} ${"M".repeat(180)}`,
				kind: "miss" as const,
			})),
			predictions: [],
			outstanding: [],
		};
		const parentC: TopicLearningRecord = {
			chatId: "chat_c",
			title: "Logarithms",
			folderId: "f_calc",
			unitId: "logs",
			createdAt: "2026-12-30T00:00:00.000Z",
			updatedAt: "2026-12-30T01:05:00.000Z",
			hasWork: true,
			allCovered: true,
			hasOpenQuestion: false,
			state: "complete",
			completed: true,
			wrapUp: "Logarithms wrapped up.",
			steps: [],
			checkedKnowledge: [{ chatId: "chat_c", unitId: "logs", stepId: "c1", stepTitle: "Log rules", text: "Log rules", kind: "checked" }],
			terminology: [{ chatId: "chat_c", unitId: "logs", text: "ln(x) requires x > 0", kind: "terminology" }],
			misses: [
				{
					chatId: "chat_c",
					unitId: "logs",
					stepId: "c_dom",
					stepTitle: "Logarithm domain",
					text: 'Why must the input of ln(x) be positive? ("I don\'t know")',
					kind: "miss",
				},
			],
			predictions: [],
			outstanding: [],
		};

		const brief = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Differentiating ln(x^2 - 1)",
			targetMode: "unit",
			completedUnitTitles: ["Chain rule", "Logarithms"],
			upcomingUnitTitles: ["Applications"],
			learningRecords: [parentB, parentC],
		});

		assert.equal(isSafeTopicAssessment(brief.assessment), true);
		assert.equal(brief.assessment.strands[0]!.strand, TOPIC_SAFE_RECAP_STRAND);
		// Learner-safe outputs must omit internal IDs and teacher instructions.
		for (const learnerText of [brief.markdownBrief, JSON.stringify(brief.assessment)]) {
			assert.ok(!learnerText.includes("chat_b"));
			assert.ok(!learnerText.includes("chat_c"));
			assert.ok(!learnerText.includes("plan_init"));
			assert.ok(!learnerText.includes("topic_unit_complete"));
			assert.ok(!learnerText.includes("do NOT re-plan"));
		}
		// Both branches' misses appear in learner recap AND teacher brief.
		assert.match(brief.markdownBrief, /Chain nuance 0/);
		assert.match(brief.markdownBrief, /Logarithm domain/);
		assert.match(brief.teacherBrief, /\[chat_b \| chain#bm_0\]/);
		assert.match(brief.teacherBrief, /\[chat_c \| logs#c_dom\]/);
		assert.match(brief.teacherBrief, /Master optimization for ML/);
		assert.ok(brief.teacherBrief.length <= TEACHER_BRIEF_MAX_CHARS);
		// Respect caller priority order for goal when parentB comes first.
		const parentCWithGoal = { ...parentC, goal: "Secondary goal" };
		const prioritized = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Next",
			targetMode: "unit",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [parentCWithGoal, parentB],
		});
		assert.match(prioritized.teacherBrief, /Secondary goal/);
	});

	it("respects maxChars on learner recap and enforces <= 6000 chars on teacherBrief while reserving misses", () => {
		const bigRecords: TopicLearningRecord[] = Array.from({ length: 6 }, (_, r) => ({
			chatId: `chat_${r}`,
			title: `Unit ${r}`,
			unitId: `u_${r}`,
			createdAt: "2026-12-30T00:00:00.000Z",
			updatedAt: "2026-12-30T00:00:00.000Z",
			hasWork: true,
			allCovered: true,
			hasOpenQuestion: false,
			state: "complete",
			completed: true,
			goal: "G".repeat(240),
			wrapUp: "W".repeat(480),
			steps: [],
			checkedKnowledge: Array.from({ length: 10 }, (_, i) => ({
				chatId: `chat_${r}`,
				unitId: `u_${r}`,
				stepId: `ok_${i}`,
				stepTitle: `Checked ${r}-${i}`,
				text: `Checked ${r}-${i} ${"K".repeat(120)}`,
				kind: "checked" as const,
			})),
			terminology: Array.from({ length: 6 }, (_, i) => ({
				chatId: `chat_${r}`,
				unitId: `u_${r}`,
				text: `Term ${r}-${i}: ${"T".repeat(130)}`,
				kind: "terminology" as const,
			})),
			misses: [
				{
					chatId: `chat_${r}`,
					unitId: `u_${r}`,
					stepId: `miss_${r}`,
					stepTitle: `Key miss ${r}`,
					text: `UNIQUE_MISS_BRANCH_${r}`,
					kind: "miss" as const,
				},
			],
			predictions: [],
			outstanding: [],
		}));

		const brief = buildPedagogicalHandoffBrief({
			topicTitle: "Big Topic",
			targetUnitTitle: "Join Unit",
			targetMode: "unit",
			completedUnitTitles: bigRecords.map((r) => r.title),
			upcomingUnitTitles: [],
			learningRecords: bigRecords,
			maxChars: 220,
		});

		assert.ok(brief.markdownBrief.length <= 220);
		assert.ok(brief.assessment.strands[0]!.assessment.length <= 220);
		assert.ok(brief.teacherBrief.length <= TEACHER_BRIEF_MAX_CHARS);
		for (let r = 0; r < 6; r++) {
			assert.ok(brief.teacherBrief.includes(`UNIQUE_MISS_BRANCH_${r}`), `Missing branch ${r} miss`);
		}
	});

	it("distinguishes answered checks awaiting feedback from open checks, preserves the miss, and chooses the ready prerequisite on split", () => {
		const tree = createTree(
			[
				{ id: "prereq", title: "Ready prerequisite" },
				{ id: "dep", title: "Dependent step" },
			],
			[{ from: "prereq", to: "dep" }],
		);
		const record = makeBaseRecord({
			id: "chat_await",
			tree,
			topicLink: { folderId: "f1", unitId: "part-1" },
			messages: [
				makeAssistantQuiz("a1", "q1", "dep", "Why must the base be positive?"),
				makeQuizAnswer("q1", "Why must the base be positive?", { correct: false, questionType: "check" }),
			],
		});
		const learning = buildTopicLearningRecord(record);
		assert.equal(learning.hasOpenQuestion, false);
		assert.equal(learning.nextStepId, "prereq");
		assert.equal(learning.nextStepTitle, "Ready prerequisite");

		const depStep = learning.steps.find((s) => s.stepId === "dep");
		assert.equal(depStep?.awaitingFeedback, true);
		assert.equal(depStep?.openQuestion, undefined);
		assert.equal(depStep?.needsReview, true);

		assert.equal(learning.misses.length, 1);
		assert.equal(learning.misses[0]?.stepId, "dep");
		assert.ok(learning.outstanding.some((item) => item.text === "Awaiting feedback on Dependent step (needs review)"));
		assert.ok(!learning.outstanding.some((item) => item.text.startsWith("Open check on ")));
		assert.match(learning.suggestedAction ?? "", /Continue with "Ready prerequisite"/);

		const splitBrief = buildPedagogicalHandoffBrief({
			topicTitle: "Algebra",
			targetUnitTitle: "Logs (Part 2)",
			targetMode: "split",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [learning],
		});
		assert.match(splitBrief.markdownBrief, /We'll revisit Dependent step\./);
		assert.ok(!splitBrief.markdownBrief.includes("We'll pick up Dependent step first."));
		assert.match(splitBrief.markdownBrief, /Next up: Ready prerequisite\./);
		assert.match(splitBrief.teacherBrief, /Resume directly at "Ready prerequisite" \(prereq\)/);
		assert.match(splitBrief.teacherBrief, /Awaiting feedback on Dependent step \(needs review\)/);
		assert.match(splitBrief.teacherBrief, /Why must the base be positive\? \(missed\)/);

		// Contrast: an actual unanswered open prediction is marked open and chosen first.
		const openPredictRecord = makeBaseRecord({
			id: "chat_open_pred",
			tree,
			messages: [makeAssistantQuiz("a_p", "p_open", "dep", "Predict the domain?", { type: "predict" })],
		});
		const openPredLearning = buildTopicLearningRecord(openPredictRecord);
		assert.equal(openPredLearning.hasOpenQuestion, true);
		assert.deepEqual(openPredLearning.predictions, []);
		assert.equal(openPredLearning.nextStepId, "dep");
		assert.ok(openPredLearning.outstanding.some((item) => item.text.startsWith("Open prediction on Dependent step:")));
		const superseded = buildTopicLearningRecord({
			...openPredictRecord,
			messages: [...openPredictRecord.messages, makeAssistantText("newer", "Let's return to the prerequisite.")],
		});
		assert.deepEqual(superseded.predictions, []);
	});

	it("preserves original goal provenance on the original lesson only and prefers newest explicit goal across parents", () => {
		const origMsgs = [
			makeUserText("Teach me calculus for robotics.", 1_000),
			makeUserText("Why does the sign change here?", 2_000),
		];
		const unit2RandomMsgs = [
			makeUserText("Let's plan and begin Unit 2: Derivatives.", 3_000),
			makeUserText("Can you show another example of product rule?", 4_000),
		];
		const origRec = buildTopicLearningRecord(
			makeBaseRecord({
				id: "chat_orig",
				topicLink: { folderId: "f_calc", unitId: "u1", order: 1 },
				messages: origMsgs,
			}),
		);
		const unit2NoExplicit = buildTopicLearningRecord(
			makeBaseRecord({
				id: "chat_u2",
				topicLink: { folderId: "f_calc", unitId: "u2", order: 2, spawnMode: "unit", previousChatId: "chat_orig" },
				messages: unit2RandomMsgs,
			}),
		);
		const splitNoExplicit = buildTopicLearningRecord(
			makeBaseRecord({
				id: "chat_split",
				topicLink: { folderId: "f_calc", unitId: "u2-part-2", order: 3, spawnMode: "split", previousChatId: "chat_u2" },
				messages: [makeUserText("Wait, what is h'(x) again?", 5_000)],
			}),
		);

		assert.equal(origRec.goal, "Teach me calculus for robotics.");
		assert.deepEqual(origRec.goalProvenance, {
			chatId: "chat_orig",
			unitId: "u1",
			source: "implicit",
			at: new Date(1_000).toISOString(),
		});
		assert.equal(unit2NoExplicit.goal, undefined);
		assert.equal(unit2NoExplicit.goalProvenance, undefined);
		assert.equal(splitNoExplicit.goal, undefined);

		// Even with unit2/split first, brief falls back to original lesson's implicit opener, not follow-up chatter.
		const fallbackBrief = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Integration",
			targetMode: "unit",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [splitNoExplicit, unit2NoExplicit, origRec],
		});
		assert.match(fallbackBrief.markdownBrief, /Goal: Teach me calculus for robotics\.$/m);
		assert.match(fallbackBrief.teacherBrief, /\[chat_orig \| u1\] \(implicit 1970-01-01T00:00:01\.000Z\) Teach me calculus for robotics\./);
		assert.ok(!fallbackBrief.teacherBrief.includes("Can you show another example"));
		assert.ok(!fallbackBrief.markdownBrief.includes("chat_orig"));

		// Older explicit goal in lower-priority parent beats newer implicit opener in higher-priority parent,
		// and newest explicit goal across all parents wins in both recap and teacher brief.
		const explicitOld = buildTopicLearningRecord(
			makeBaseRecord({
				id: "chat_exp_old",
				topicLink: { folderId: "f_calc", unitId: "u_b", order: 2, spawnMode: "unit", previousChatId: "chat_orig" },
				messages: [
					makeUserText("My goal is to understand backpropagation.", 1_500),
					makeUserText("Actually my goal is to pass ML interviews.", 2_500),
					makeUserText("What about bias terms?", 9_000),
				],
			}),
		);
		const explicitNew = buildTopicLearningRecord(
			makeBaseRecord({
				id: "chat_exp_new",
				topicLink: { folderId: "f_calc", unitId: "u_c", order: 3, spawnMode: "unit", previousChatId: "chat_orig" },
				messages: [
					makeUserText("My updated goal is to master entropy and KL divergence.", 6_000),
					makeUserText("Wait, why base e?", 10_000),
				],
			}),
		);
		const implicitLater = buildTopicLearningRecord(
			makeBaseRecord({
				id: "chat_imp_later",
				topicLink: { folderId: "f_calc", unitId: "u_imp" },
				messages: [makeUserText("Help me explore general math.", 8_000)],
			}),
		);

		const joinedBrief = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Join",
			targetMode: "unit",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [implicitLater, explicitOld, explicitNew],
		});
		assert.match(joinedBrief.markdownBrief, /Goal: My updated goal is to master entropy and KL divergence\./);
		assert.match(
			joinedBrief.teacherBrief,
			/\[chat_exp_new \| u_c\] \(explicit 1970-01-01T00:00:06\.000Z\) My updated goal is to master entropy and KL divergence\./,
		);
		assert.ok(!joinedBrief.markdownBrief.includes("chat_exp_new"));
		assert.ok(!joinedBrief.teacherBrief.includes("Help me explore general math."));

		// Out-of-order timestamps inside one lesson still select the newest explicit timestamp.
		const outOfOrder = buildTopicLearningRecord(
			makeBaseRecord({
				id: "chat_ooo",
				topicLink: { folderId: "f_calc", unitId: "u_ooo" },
				messages: [
					makeUserText("My goal is newer goal.", 5_000),
					makeUserText("My goal is older goal.", 2_000),
				],
			}),
		);
		assert.equal(outOfOrder.goal, "My goal is newer goal.");
	});

	it("merges carried split evidence across single and repeated splits while preserving provenance, urgency, and bounds", () => {
		const part1FullTree = createTree(
			[
				{ id: "a", title: "Alpha" },
				{ id: "b", title: "Beta" },
				{ id: "c", title: "Gamma" },
				{ id: "d", title: "Delta" },
			],
			[
				{ from: "a", to: "b" },
				{ from: "b", to: "c" },
				{ from: "c", to: "d" },
			],
		);
		const part1ShortTree = createTree([{ id: "a", title: "Alpha" }], []);
		const part2RemainingTree = createTree(
			[
				{ id: "b", title: "Beta" },
				{ id: "c", title: "Gamma" },
				{ id: "d", title: "Delta" },
			],
			[
				{ from: "b", to: "c" },
				{ from: "c", to: "d" },
			],
		);
		const part3RemainingTree = createTree(
			[
				{ id: "c", title: "Gamma" },
				{ id: "d", title: "Delta" },
			],
			[{ from: "c", to: "d" }],
		);

		const part1Messages: LhMessage[] = [
			makeUserText("My goal is to derive the chain rule.", 1_000),
			makeAssistantQuiz("a1", "q_a", "a", "Alpha check?"),
			makeQuizAnswer("q_a", "Alpha check?", { correct: false, questionType: "check" }),
			makeAssistantText("fb_a", "Review Alpha."),
			makeAssistantQuiz("a2", "p_b", "b", "Predict Beta?", { type: "predict" }),
			makeQuizAnswer("p_b", "Predict Beta?", { correct: true, questionType: "predict" }),
			makeAssistantText("fb_pb", "We'll test Beta next."),
			makeAssistantQuiz("a3", "p_d", "d", "Predict Delta?", { type: "predict" }),
			makeQuizAnswer("p_d", "Predict Delta?", { correct: true, questionType: "predict" }),
			makeAssistantText("fb_pd", "Good guess on Delta."),
			makeAssistantQuiz("a4", "q_c", "c", "Gamma check?"),
			makeQuizAnswer("q_c", "Gamma check?", { correct: false, questionType: "check" }),
		];
		const part1Base = makeBaseRecord({
			id: "chat_p1",
			tree: part1ShortTree,
			topicLink: { folderId: "f1", unitId: "part-1", order: 1 },
			messages: part1Messages,
		});
		const part1Current = buildTopicLearningRecord(part1Base);
		const part1CarriedForP2 = buildTopicLearningRecord({ ...part1Base, tree: part2RemainingTree });
		const snapCurrent = JSON.stringify(part1Current);
		const snapCarried = JSON.stringify(part1CarriedForP2);

		// Single split merge (same chatId, preferCarriedNextStep: true)
		const mergedP1 = mergeCarriedTopicEvidence(part1Current, part1CarriedForP2, { preferCarriedNextStep: true });
		assert.equal(JSON.stringify(part1Current), snapCurrent, "current must not be mutated");
		assert.equal(JSON.stringify(part1CarriedForP2), snapCarried, "carried must not be mutated");
		assert.equal(mergedP1.nextStepId, "b");
		assert.equal(mergedP1.nextStepTitle, "Beta");
		assert.ok(mergedP1.misses.some((m) => m.chatId === "chat_p1" && m.unitId === "part-1" && m.stepId === "a"));
		assert.ok(mergedP1.misses.some((m) => m.chatId === "chat_p1" && m.unitId === "part-1" && m.stepId === "c"));
		assert.ok(mergedP1.predictions.some((p) => p.stepId === "b" && p.chatId === "chat_p1"));
		assert.ok(mergedP1.outstanding.some((o) => o.stepId === "c" && o.text.startsWith("Awaiting feedback on Gamma")));
		assert.ok(mergedP1.outstanding.some((o) => o.stepId === "b" && o.text.startsWith("Teach & check predicted step: Beta")));
		assert.equal(part1FullTree.nodes.length, 4);

		// Repeated split: Part 2 cleanly passes Beta, never touches Gamma/Delta, splits into Part 3.
		const part2ShortTree = createTree([{ id: "b", title: "Beta" }], []);
		const part2Record = makeBaseRecord({
			id: "chat_p2",
			tree: part2ShortTree,
			topicLink: { folderId: "f1", unitId: "part-2", order: 2, spawnMode: "split", previousChatId: "chat_p1" },
			messages: [
				makeAssistantQuiz("b1", "q_b", "b", "Beta check?"),
				makeQuizAnswer("q_b", "Beta check?", { correct: true, questionType: "check" }),
				makeAssistantText("fb_b", "Beta looks solid!"),
			],
		});
		const part2Current = buildTopicLearningRecord(part2Record);
		const part2Carried = buildTopicLearningRecord({ ...part2Record, tree: part3RemainingTree });
		const part1CarriedForP3 = buildTopicLearningRecord({ ...part1Base, tree: part3RemainingTree });

		const step1 = mergeCarriedTopicEvidence(part2Current, part2Carried, { preferCarriedNextStep: true });
		const step2 = mergeCarriedTopicEvidence(step1, part1CarriedForP3);

		assert.equal(step2.nextStepId, "c");
		assert.equal(step2.nextStepTitle, "Gamma");
		// Beta was cleanly covered in Part 2 so Part 1's prediction/outstanding on Beta stay dropped.
		assert.ok(!step2.predictions.some((p) => p.stepId === "b"));
		assert.ok(!step2.outstanding.some((o) => o.stepId === "b"));
		// Gamma's miss & awaiting-feedback and Delta's prediction carry forward with original chat_p1 provenance.
		assert.ok(step2.misses.some((m) => m.chatId === "chat_p1" && m.unitId === "part-1" && m.stepId === "c"));
		assert.ok(step2.predictions.some((p) => p.chatId === "chat_p1" && p.unitId === "part-1" && p.stepId === "d"));
		assert.ok(
			step2.outstanding.some(
				(o) =>
					o.chatId === "chat_p1" &&
					o.unitId === "part-1" &&
					o.stepId === "c" &&
					o.text === "Awaiting feedback on Gamma (needs review)",
			),
		);
		assert.ok(
			step2.outstanding.some(
				(o) =>
					o.chatId === "chat_p1" &&
					o.unitId === "part-1" &&
					o.stepId === "d" &&
					o.text === "Teach & check predicted step: Delta",
			),
		);
		// Goal provenance stays anchored to chat_p1 | part-1 even on Part 2's merged record.
		assert.equal(step2.goal, "My goal is to derive the chain rule.");
		assert.deepEqual(step2.goalProvenance, {
			chatId: "chat_p1",
			unitId: "part-1",
			source: "explicit",
			at: new Date(1_000).toISOString(),
		});

		const p3Brief = buildPedagogicalHandoffBrief({
			topicTitle: "Calculus",
			targetUnitTitle: "Calculus (Part 3)",
			targetMode: "split",
			completedUnitTitles: ["Part 1", "Part 2"],
			upcomingUnitTitles: [],
			learningRecords: [step2, part1Current],
		});
		assert.match(p3Brief.markdownBrief, /We'll revisit Gamma and Alpha\./);
		assert.match(p3Brief.markdownBrief, /Next up: Gamma\./);
		assert.match(p3Brief.teacherBrief, /\[chat_p1 \| part-1\] \(explicit 1970-01-01T00:00:01\.000Z\) My goal is to derive the chain rule\./);
		assert.match(p3Brief.teacherBrief, /\[chat_p1 \| part-1#c\] Awaiting feedback on Gamma \(needs review\)/);
		assert.match(p3Brief.teacherBrief, /\[chat_p1 \| part-1#d\] Prediction \(NOT taught or checked yet\)/);

		// Default preferCarriedNextStep: false keeps current.nextStepId when present.
		const keepCurrentNext = mergeCarriedTopicEvidence(
			{ ...step2, nextStepId: "c", nextStepTitle: "Gamma" },
			{ ...part1CarriedForP3, nextStepId: "d", nextStepTitle: "Delta" },
		);
		assert.equal(keepCurrentNext.nextStepId, "c");

		// Covered-with-miss in current drops carried prediction/outstanding on that step while preserving carried miss.
		const currentMissOnD: TopicLearningRecord = {
			...part2Current,
			steps: [{ stepId: "d", title: "Delta", state: "covered", covered: true, needsReview: true }],
			misses: [],
			predictions: [],
			outstanding: [],
		};
		const mergedMissOnD = mergeCarriedTopicEvidence(currentMissOnD, {
			...part1CarriedForP3,
			misses: [
				{
					chatId: "chat_p1",
					unitId: "part-1",
					stepId: "d",
					stepTitle: "Delta",
					text: "Delta concept miss (missed)",
					kind: "miss",
				},
			],
		});
		assert.ok(!mergedMissOnD.predictions.some((p) => p.stepId === "d"));
		assert.ok(!mergedMissOnD.outstanding.some((o) => o.stepId === "d"));
		assert.ok(mergedMissOnD.misses.some((m) => m.stepId === "d" && m.chatId === "chat_p1"));

		// checkedKnowledge alone (without a matching clearing category) must NOT clear a categorized carried miss,
		// and must drop that step from checkedKnowledge. With matching clearedMissCategories, it clears even when steps was truncated.
		const truncatedUnmatched: TopicLearningRecord = {
			...part2Current,
			steps: [],
			checkedKnowledge: [{ chatId: "chat_p2", unitId: "part-2", stepId: "c", stepTitle: "Gamma", text: "Gamma", kind: "checked" }],
		};
		const keptUnmatched = mergeCarriedTopicEvidence(truncatedUnmatched, part1CarriedForP3);
		assert.ok(keptUnmatched.misses.some((m) => m.stepId === "c" && m.missCategory === "native"));
		assert.ok(!keptUnmatched.checkedKnowledge.some((item) => item.stepId === "c"));
		assert.ok(!keptUnmatched.outstanding.some((o) => o.stepId === "c"));

		const truncatedMatched: TopicLearningRecord = {
			...truncatedUnmatched,
			clearedMissCategories: { c: ["native"] },
		};
		const clearedTruncated = mergeCarriedTopicEvidence(truncatedMatched, part1CarriedForP3);
		assert.ok(!clearedTruncated.misses.some((m) => m.stepId === "c"));
		assert.ok(clearedTruncated.checkedKnowledge.some((item) => item.stepId === "c"));
		assert.ok(!clearedTruncated.outstanding.some((o) => o.stepId === "c"));

		// Prototype-like step IDs in clearedMissCategories are handled safely.
		const protoSafe = mergeCarriedTopicEvidence(
			{
				...part2Current,
				steps: [{ stepId: "constructor", title: "Ctor", state: "covered", covered: true, needsReview: false }],
				checkedKnowledge: [{ chatId: "chat_p2", unitId: "part-2", stepId: "constructor", stepTitle: "Ctor", text: "Ctor", kind: "checked" }],
				clearedMissCategories: Object.fromEntries([["constructor", ["plugin:code:run"]]]),
			},
			{
				...part1CarriedForP3,
				misses: [{ chatId: "chat_p1", unitId: "part-1", stepId: "constructor", stepTitle: "Ctor", text: "Ctor concept (missed)", kind: "miss", missCategory: "native" }],
			},
		);
		assert.ok(protoSafe.misses.some((m) => m.stepId === "constructor" && m.missCategory === "native"));
		assert.ok(!protoSafe.checkedKnowledge.some((item) => item.stepId === "constructor"));
		assert.equal(protoSafe.steps.find((s) => s.stepId === "constructor")?.needsReview, true);

		// Bounds remain enforced when merging saturated records.
		const manyMisses = (chatId: string) =>
			Array.from({ length: 10 }, (_, i) => ({
				chatId,
				unitId: chatId,
				stepId: `m_${chatId}_${i}`,
				stepTitle: `Step ${i}`,
				text: `Miss ${chatId} ${i}`,
				kind: "miss" as const,
			}));
		const saturated = mergeCarriedTopicEvidence(
			{ ...part2Current, misses: manyMisses("c2") },
			{ ...part1CarriedForP3, misses: manyMisses("c1") },
		);
		assert.equal(saturated.misses.length, 10);
	});

	it("tracks miss categories across simultaneous failures, feedback gates, and intervening matching checks in mergeCarriedTopicEvidence", () => {
		const treeC = createTree([{ id: "c", title: "Gamma" }, { id: "d", title: "Delta" }], [{ from: "c", to: "d" }]);
		const makePluginCheckMsgs = (prefix: string, pluginId: string, typeId: string, question: string, grading: PluginQuestionAnswer["grading"], withFeedback: boolean): LhMessage[] => {
			const snap: PluginQuestionSnapshot = {
				protocolVersion: 2,
				requiresGrading: true,
				pluginId,
				typeId,
				label: "Code",
				variant: "teach",
				questionId: `pq_${prefix}`,
				occurrence: { messageId: `asst_${prefix}`, contentIndex: 0, toolCallId: `call_${prefix}`, toolName: "plugin_q" },
				contractVersion: 1,
				input: { type: "check", nodeId: "c", question, payload: {} },
				questionSchema: Type.Any(),
				answerSchema: Type.Any(),
				showThinking: false,
				requiresAnswerRefinement: false,
			};
			const ans: PluginQuestionAnswer = {
				kind: "plugin-question",
				questionId: snap.questionId,
				pluginId,
				typeId,
				contractVersion: 1,
				answer: { code: "return 1;" },
				grading,
				answeredAt: "2026-12-30T00:00:00.000Z",
			};
			return [
				{
					id: `asst_${prefix}`,
					role: "assistant",
					provider: "test",
					api: "faux",
					model: "test-model",
					stopReason: "toolUse",
					usage: ZERO_USAGE,
					content: [{ type: "toolCall", id: `call_${prefix}`, name: "plugin_q", arguments: {} }],
					lhQuestions: { "0": snap },
					timestamp: 250,
				},
				{
					id: `res_${prefix}`,
					role: "toolResult",
					toolCallId: `call_${prefix}`,
					toolName: "plugin_q",
					content: [{ type: "text", text: "ok" }],
					details: ans as unknown as JsonObject,
					lhQuestionOccurrence: snap.occurrence,
					isError: false,
					timestamp: 260,
				},
				...(withFeedback ? [makeAssistantText(`fb_${prefix}`, "Reviewed.")] : []),
			];
		};

		// Part 1 has simultaneous native quiz miss + coding plugin fail with identical question text.
		const p1 = buildTopicLearningRecord(makeBaseRecord({
			id: "p1",
			tree: treeC,
			topicLink: { folderId: "f1", unitId: "part-1" },
			messages: [
				makeAssistantQuiz("p1_n", "q_p1_n", "c", "Check gamma"),
				makeQuizAnswer("q_p1_n", "Check gamma", { correct: false, questionType: "check" }),
				...makePluginCheckMsgs("p1_c", "coding", "code", "Check gamma", { result: { status: "failed" } }, false),
			],
		}));
		assert.equal(p1.misses.length, 2);
		assert.deepEqual(new Set(p1.misses.map((m) => m.missCategory)), new Set(["native", "plugin:coding:code"]));

		// Passing coding WITHOUT feedback clears neither miss.
		const p2NoFb = buildTopicLearningRecord(makeBaseRecord({
			id: "p2_nofb",
			tree: treeC,
			topicLink: { folderId: "f1", unitId: "part-2" },
			messages: makePluginCheckMsgs("p2_nofb", "coding", "code", "Retry gamma", { result: { status: "passed" } }, false),
		}));
		const mergedNoFb = mergeCarriedTopicEvidence(p2NoFb, p1);
		assert.deepEqual(new Set(mergedNoFb.misses.map((m) => m.missCategory)), new Set(["native", "plugin:coding:code"]));

		// Passing coding WITH feedback clears only plugin:coding:code; native miss survives and c is not cleanly checked.
		const p2CodePass = buildTopicLearningRecord(makeBaseRecord({
			id: "p2_code",
			tree: treeC,
			topicLink: { folderId: "f1", unitId: "part-2" },
			messages: makePluginCheckMsgs("p2_code", "coding", "code", "Retry gamma", { result: { status: "passed" } }, true),
		}));
		const mergedCodePass = mergeCarriedTopicEvidence(p2CodePass, p1);
		assert.deepEqual(mergedCodePass.misses.map((m) => m.missCategory), ["native"]);
		assert.ok(!mergedCodePass.checkedKnowledge.some((item) => item.stepId === "c"));
		assert.equal(mergedCodePass.steps.find((s) => s.stepId === "c")?.needsReview, true);

		// Passing a different plugin with feedback clears neither miss.
		const p2OtherPlugin = buildTopicLearningRecord(makeBaseRecord({
			id: "p2_other",
			tree: treeC,
			topicLink: { folderId: "f1", unitId: "part-2" },
			messages: makePluginCheckMsgs("p2_other", "other", "widget", "Other widget", { result: { passed: true } }, true),
		}));
		assert.deepEqual(
			new Set(mergeCarriedTopicEvidence(p2OtherPlugin, p1).misses.map((m) => m.missCategory)),
			new Set(["native", "plugin:coding:code"]),
		);

		// Passing native quiz WITH feedback in p3 after p2's coding pass clears BOTH misses and keeps c cleanly checked.
		const p3NativePass = buildTopicLearningRecord(makeBaseRecord({
			id: "p3_native",
			tree: treeC,
			topicLink: { folderId: "f1", unitId: "part-3" },
			messages: [
				makeAssistantQuiz("p3_n", "q_p3_n", "c", "Concept gamma?"),
				makeQuizAnswer("q_p3_n", "Concept gamma?", { correct: true, questionType: "check" }),
				makeAssistantText("fb_p3", "Spot on!"),
			],
		}));
		const mergedBoth = mergeCarriedTopicEvidence(mergeCarriedTopicEvidence(p3NativePass, p2CodePass), p1);
		assert.equal(mergedBoth.misses.length, 0);
		assert.ok(mergedBoth.checkedKnowledge.some((item) => item.stepId === "c"));
		assert.equal(mergedBoth.steps.find((s) => s.stepId === "c")?.needsReview, false);

		// Intervening native pass + feedback followed by newer native miss clears p1's older native miss only.
		const p2PassThenMiss = buildTopicLearningRecord(makeBaseRecord({
			id: "p2_ptm",
			tree: treeC,
			topicLink: { folderId: "f1", unitId: "part-2" },
			messages: [
				makeAssistantQuiz("p2_ok", "q_p2_ok", "c", "Native ok?"),
				makeQuizAnswer("q_p2_ok", "Native ok?", { correct: true, questionType: "check" }),
				makeAssistantText("fb_p2_ok", "Cleared!"),
				makeAssistantQuiz("p2_bad", "q_p2_bad", "c", "Newer native question?"),
				makeQuizAnswer("q_p2_bad", "Newer native question?", { correct: false, questionType: "check" }),
			],
		}));
		const p1NativeOnly = buildTopicLearningRecord(makeBaseRecord({
			id: "p1_n",
			tree: treeC,
			topicLink: { folderId: "f1", unitId: "part-1" },
			messages: [
				makeAssistantQuiz("p1_no", "q_p1_no", "c", "Older native question?"),
				makeQuizAnswer("q_p1_no", "Older native question?", { correct: false, questionType: "check" }),
			],
		}));
		const mergedNewer = mergeCarriedTopicEvidence(p2PassThenMiss, p1NativeOnly);
		assert.equal(mergedNewer.misses.length, 1);
		assert.equal(mergedNewer.misses[0]?.chatId, "p2_ptm");
		assert.match(mergedNewer.misses[0]?.text ?? "", /Newer native question/);
	});

	it("applies activeGoal override only to ongoing teacherBrief without changing learner recap", () => {
		const parent = buildTopicLearningRecord(makeBaseRecord({
			id: "chat_parent",
			topicLink: { folderId: "f1", unitId: "u1" },
			messages: [makeUserText("My goal is to learn basic algebra.", 5_000)],
		}));
		const activeGoal = {
			goal: "My new goal is to derive attention from scratch.",
			goalProvenance: { chatId: "chat_dest", unitId: "u_join", source: "explicit" as const },
		};
		const ongoingBrief = buildPedagogicalHandoffBrief({
			topicTitle: "ML",
			targetUnitTitle: "Attention",
			targetMode: "unit",
			completedUnitTitles: ["Linear Algebra"],
			upcomingUnitTitles: [],
			learningRecords: [parent],
			ongoing: true,
			activeGoal,
		});
		assert.match(ongoingBrief.teacherBrief, /\[chat_dest \| u_join\] \(explicit\) My new goal is to derive attention from scratch\./);
		assert.ok(!ongoingBrief.teacherBrief.includes("basic algebra"));
		assert.match(ongoingBrief.markdownBrief, /Goal: My goal is to learn basic algebra\./);
		assert.match(ongoingBrief.assessment.strands[0]!.assessment, /Goal: My goal is to learn basic algebra\./);

		// Ignored when ongoing is false or provenance is implicit.
		const notOngoing = buildPedagogicalHandoffBrief({
			topicTitle: "ML",
			targetUnitTitle: "Attention",
			targetMode: "unit",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [parent],
			ongoing: false,
			activeGoal,
		});
		assert.match(notOngoing.teacherBrief, /basic algebra/);
		assert.ok(!notOngoing.teacherBrief.includes("attention from scratch"));

		const implicitOverride = buildPedagogicalHandoffBrief({
			topicTitle: "ML",
			targetUnitTitle: "Attention",
			targetMode: "unit",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			learningRecords: [parent],
			ongoing: true,
			activeGoal: {
				goal: "Casual follow-up",
				goalProvenance: { chatId: "chat_dest", unitId: "u_join", source: "implicit" },
			},
		});
		assert.match(implicitOverride.teacherBrief, /basic algebra/);
		assert.ok(!implicitOverride.teacherBrief.includes("Casual follow-up"));
	});

	it("handles omitted/empty records and maxChars: 0 cleanly", () => {
		const empty = buildPedagogicalHandoffBrief({
			topicTitle: "Algebra",
			targetUnitTitle: "Linear Equations",
			targetMode: "unit",
			completedUnitTitles: [],
			upcomingUnitTitles: ["Quadratics"],
		});
		assert.equal(isSafeTopicAssessment(empty.assessment), true);
		assert.ok(empty.markdownBrief.length > 0);
		assert.ok(empty.teacherBrief.length > 0 && empty.teacherBrief.length <= TEACHER_BRIEF_MAX_CHARS);

		const zero = buildPedagogicalHandoffBrief({
			topicTitle: "Algebra",
			targetUnitTitle: "Linear Equations",
			targetMode: "unit",
			completedUnitTitles: [],
			upcomingUnitTitles: [],
			maxChars: 0,
		});
		assert.equal(zero.markdownBrief, "");
		assert.equal(isSafeTopicAssessment(zero.assessment), true);
	});
});

describe("safeTopicMessages", () => {
	it("replaces legacy raw synthetic probe briefs with minimal fallback, preserves new safe shape, preserves native assessments, and does not mutate inputs", () => {
		const legacyBrief: ProbeAssessment = {
			strands: [
				{
					strand: "Topic progression & established landmarks",
					assessment: "Latest compacted session summary excerpt:\nLEGACY_COMPACTION_MARKER",
				},
				{
					strand: "Recent definitions, notation & learner check outcomes",
					assessment: "LEGACY_RAW_OUTCOMES",
				},
			],
			summary: "Topic mode: unit. Propose via plan_init.",
		};
		const safeAssessment: ProbeAssessment = {
			strands: [{ strand: TOPIC_SAFE_RECAP_STRAND, assessment: "- You checked Chain rule." }],
			summary: "Continuing Logarithms in Calculus.",
		};
		const nativeAssessment: ProbeAssessment = {
			strands: [{ strand: "Limits", assessment: "GENUINE_NATIVE_PROBE_CONTENT" }],
			summary: "Ready to plan.",
		};
		const splitTree = createTree([{ id: "n1", title: "Remaining step" }], []);

		const legacySeed = buildTopicSeedMessages({ assessment: legacyBrief, splitPlanTree: splitTree, nowMs: 1000 });
		const safeSeed = buildTopicSeedMessages({ assessment: safeAssessment, nowMs: 2000 });
		const nativeProbe = makeNativeProbePair("1", nativeAssessment);

		const input = [...legacySeed, ...safeSeed, ...nativeProbe];
		const snapshot = JSON.stringify(input);

		const projected = safeTopicMessages(input);
		assert.equal(JSON.stringify(input), snapshot, "input messages must remain unmutated");

		const legacyProbeCall = (projected[0] as Extract<LhMessage, { role: "assistant" }>).content[0]!;
		assert.equal(legacyProbeCall.type, "toolCall");
		const legacyProjected = legacyProbeCall.arguments.assessment;
		assert.equal(isSafeTopicAssessment(legacyProjected), true);
		assert.ok(!JSON.stringify(legacyProjected).includes("LEGACY_COMPACTION_MARKER"));
		assert.ok(!JSON.stringify(legacyProjected).includes("LEGACY_RAW_OUTCOMES"));
		assert.ok(!JSON.stringify(legacyProjected).includes("plan_init"));

		// Synthetic plan_init seed message is preserved untouched.
		assert.equal(projected[2], input[2]);

		// New safe synthetic seed is preserved untouched.
		assert.equal(projected[5], input[5]);

		// Native probe_done assessment is preserved untouched.
		assert.equal(projected[7], input[7]);
		assert.ok(JSON.stringify(projected[7]).includes("GENUINE_NATIVE_PROBE_CONTENT"));

		// Passing an explicit replacement updates only synthetic probe_done calls, never native ones.
		const replacement: ProbeAssessment = {
			strands: [{ strand: TOPIC_SAFE_RECAP_STRAND, assessment: "- Refreshed recap bullet." }],
			summary: "Refreshed.",
		};
		const replaced = safeTopicMessages(input, replacement);
		assert.equal(JSON.stringify(input), snapshot, "input messages must remain unmutated with replacement");
		assert.ok(JSON.stringify(replaced[0]).includes("Refreshed recap bullet."));
		assert.ok(JSON.stringify(replaced[5]).includes("Refreshed recap bullet."));
		assert.equal(replaced[7], input[7]);
	});

	it("rejects tampered synthetic assessments with extra keys or extra strands", () => {
		const multiStrand = buildTopicSeedMessages({
			assessment: {
				strands: [
					{ strand: TOPIC_SAFE_RECAP_STRAND, assessment: "Safe-looking strand" },
					{ strand: "Extra strand", assessment: "TAMPERED_EXTRA_STRAND" },
				],
			},
			nowMs: 3000,
		});
		const extraKey = buildTopicSeedMessages({
			assessment: {
				strands: [{ strand: TOPIC_SAFE_RECAP_STRAND, assessment: "Safe-looking strand" }],
			},
			nowMs: 4000,
		});
		const extraMsg = extraKey[0] as Extract<LhMessage, { role: "assistant" }>;
		const extraToolCall = extraMsg.content[0] as { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };
		extraToolCall.arguments.extra = "TAMPERED_EXTRA_ARG";

		const sanitized = safeTopicMessages([...multiStrand, ...extraKey]);
		assert.ok(!JSON.stringify(sanitized[0]).includes("TAMPERED_EXTRA_STRAND"));
		assert.ok(!JSON.stringify(sanitized[2]).includes("TAMPERED_EXTRA_ARG"));
		const call = (sanitized[0] as Extract<LhMessage, { role: "assistant" }>).content[0]!;
		assert.equal(call.type, "toolCall");
		assert.ok(isSafeTopicAssessment(call.arguments.assessment));
	});
});
