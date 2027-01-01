/**
 * FORK (multi-session topics): regression tests proving a valid active plugin
 * question and `topic_unit_complete` in the SAME assistant response cannot
 * complete the unit in either tool execution order, and that dismissing the
 * posed question later does not leave the unit completed without a new success.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { Type } from "typebox";
import { createFauxCore, fauxAssistantMessage, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { LhMessage } from "../src/core/index.ts";
import type { NativePluginQuestionContribution } from "../src/agent/plugin-question-tools.ts";

// Isolate all filesystem state in a dedicated temp dir BEFORE config-dependent imports.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-plugin-turn-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
process.env.OPENROUTER_API_KEY = "fixture-presence-only";

const { stores } = await import("../src/server/stores.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { advanceTopicSession, createTopicToolCoordinator } = await import("../src/server/topic-service.ts");
const { readChatTopic } = await import("../src/server/topic-context.ts");
const { preparePluginQuestionAnswer, preparePluginQuestionDismissal } = await import("../src/server/plugin-questions.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { buildAnswer, normalizeOptions, resolveCorrect } = await import("../src/core/question-core.ts");
const {
	createTree,
	newUserMessage,
	pendingPluginQuestionOf,
	readPluginQuestionMessageAnnotation,
} = await import("../src/core/index.ts");

writeSettings({ graph: { enabled: false } });

after(() => {
	fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

const SYNTHETIC_PLUGIN_ID = "synthetic-check";
const SYNTHETIC_TYPE_ID = "card-item";
const SYNTHETIC_TOOL_NAME = "pose_opaque_card";
const SYNTHETIC_HELPER_TOOL_NAME = "record_opaque_helper";
const PRIVATE_QUESTION_TEXT = "PRIVATE_PLUGIN_PROMPT_SENTINEL";
const PRIVATE_PAYLOAD_TEXT = "PRIVATE_PLUGIN_PAYLOAD_SENTINEL";

const syntheticDefinition = preparePluginQuestionType({
	id: SYNTHETIC_TYPE_ID,
	label: "Synthetic Card",
	contractVersion: 1,
	showThinking: false,
	questionSchema: Type.Object({ promptHint: Type.String({ minLength: 1 }) }),
	answerSchema: Type.Object({ response: Type.String({ minLength: 1 }) }),
	teach: {
		toolName: SYNTHETIC_TOOL_NAME,
		description: "Pose a synthetic plugin card question.",
	},
});

const syntheticQuestionController = new AbortController();

function makePluginContribution(): NativePluginQuestionContribution {
	return {
		pluginId: SYNTHETIC_PLUGIN_ID,
		definition: syntheticDefinition,
		variant: "teach",
		signal: syntheticQuestionController.signal,
		requireActive() {},
	};
}

const helperTool: AgentTool<any> = {
	name: SYNTHETIC_HELPER_TOOL_NAME,
	label: SYNTHETIC_HELPER_TOOL_NAME,
	description: "Non-question synthetic plugin tool.",
	parameters: Type.Object({ note: Type.String() }),
	execute: async () => ({
		content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
		details: { ok: true },
	}),
};

function resolveSyntheticType(pluginId: string, typeId: string, contractVersion: number) {
	if (pluginId === SYNTHETIC_PLUGIN_ID && typeId === SYNTHETIC_TYPE_ID && contractVersion === 1) {
		return {
			status: "available" as const,
			definition: syntheticDefinition,
			signal: syntheticQuestionController.signal,
			requireActive() {},
		};
	}
	return { status: "unavailable" as const };
}

let seq = 0;
function assistantMsg(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): LhMessage {
	const base = fauxAssistantMessage("ok");
	return { ...base, content, stopReason, id: `msg_pt_${++seq}` } as LhMessage;
}

function toolCallBlock(id: string, name: string, args: Record<string, unknown>): ToolCall {
	return { type: "toolCall", id, name, arguments: args as ToolCall["arguments"] };
}

function pluginCall(
	id: string,
	nodeId: string,
	type: "check" | "predict" = "check",
	question = PRIVATE_QUESTION_TEXT,
	promptHint = PRIVATE_PAYLOAD_TEXT,
): ToolCall {
	return toolCallBlock(id, SYNTHETIC_TOOL_NAME, {
		type,
		nodeId,
		question,
		payload: { promptHint },
	});
}

function completeCall(id: string, summary = "Finished the unit cleanly."): ToolCall {
	return toolCallBlock(id, "topic_unit_complete", { summary });
}

function sendToUserCall(id: string, message: string): ToolCall {
	return toolCallBlock(id, "send_to_user", { message });
}

function quizCall(id: string, nodeId: string, question = "Which option matches?"): ToolCall {
	return toolCallBlock(id, "quiz", {
		type: "check",
		nodeId,
		question,
		options: [
			{ label: "Alpha", value: "a" },
			{ label: "Beta", value: "b" },
		],
		explanation: `Because ${nodeId} holds.`,
		correctAnswer: "a",
	});
}

function createUnitChat(modelId = "z-ai/glm-5.3-flash") {
	const coordinator = createTopicToolCoordinator();
	const root = stores.chatStore.createChat("Synthetic Topic Root");
	const init = coordinator.initOrUpdateTopicPlan({
		chatId: root.id,
		title: "Synthetic Topic",
		tree: createTree(
			[
				{ id: "intro", title: "Intro" },
				{ id: "next-unit", title: "Next Unit" },
			],
			[{ from: "intro", to: "next-unit" }],
		),
	});
	assert.equal(init.ok, true);
	stores.chatStore.saveMessages(root.id, [newUserMessage("Start.")]);
	const { chatId } = advanceTopicSession(root.id, { mode: "unit", unitId: "next-unit" });
	stores.chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: modelId } });
	stores.chatStore.saveTree(chatId, createTree([{ id: "step-1", title: "Core Concept" }], []));
	return { chatId, coordinator };
}

function seedPendingNativeCheck(chatId: string) {
	const call = quizCall(`seed_quiz_${++seq}`, "step-1", "Which rule applies?");
	stores.chatStore.saveMessages(chatId, [
		...stores.chatStore.getChat(chatId)!.messages,
		newUserMessage("Begin."),
		assistantMsg([call], "toolUse"),
	]);
	const options = normalizeOptions([{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }]);
	const answer = buildAnswer(
		{
			id: call.id,
			kind: "quiz",
			question: "Which rule applies?",
			mode: "single-select",
			options,
			correctIndices: resolveCorrect("a", options).indices,
			explanation: "Because step-1 holds.",
			createdAt: new Date().toISOString(),
		},
		{ values: ["a"], confidence: 80 },
	);
	return { type: "answer" as const, toolCallId: call.id, answer };
}

async function runHandlerTurn(
	chatId: string,
	coordinator: ReturnType<typeof createTopicToolCoordinator>,
	input: unknown,
	responses: AssistantMessage[],
	options?: { modelId?: string; includeHelper?: boolean },
) {
	const faux = createFauxCore({});
	let modelCalls = 0;
	faux.setResponses(
		responses.map((response) => () => {
			modelCalls++;
			return response;
		}),
	);
	const baseModel = faux.getModel();
	const model = options?.modelId ? { ...baseModel, id: options.modelId } : baseModel;
	const res = await handleChatRequest(
		new Request("http://test/api/chat", {
			method: "POST",
			body: JSON.stringify({ chatId, input }),
		}),
		(opts) =>
			createTeacherAgent(
				{
					chatId,
					chatStore: stores.chatStore,
					jobStore: stores.jobStore,
					spawn: () => {},
					searchAvailable: () => false,
					topic: coordinator,
				},
				{
					...opts,
					engine: { model, streamFn: faux.streamSimple },
					pluginContributions: () => ({
						instructions: [],
						tools: options?.includeHelper ? [helperTool] : [],
						questionTypes: [makePluginContribution()],
					}),
				},
			),
	);
	assert.equal(res.status, 200);
	const run = runningTurn(chatId);
	if (run) await new Response(run.subscribe()).text();
	return { modelCalls };
}

function completionResults(chatId: string) {
	return stores.chatStore.getChat(chatId)!.messages.flatMap((m) =>
		m.role === "toolResult" && m.toolName === "topic_unit_complete"
			? [{ isError: m.isError, details: m.details as { ok: boolean; error?: string } }]
			: [],
	);
}

function assertNoPluginLeak(text: string) {
	assert.doesNotMatch(text, new RegExp(PRIVATE_QUESTION_TEXT));
	assert.doesNotMatch(text, new RegExp(PRIVATE_PAYLOAD_TEXT));
	assert.doesNotMatch(text, new RegExp(SYNTHETIC_TOOL_NAME));
	assert.doesNotMatch(text, new RegExp(SYNTHETIC_PLUGIN_ID));
	assert.doesNotMatch(text, new RegExp(SYNTHETIC_TYPE_ID));
}

describe("topic_unit_complete with active synthetic plugin questions in the same turn", () => {
	for (const order of ["question-first", "complete-first"] as const) {
		it(`blocks premature completion (${order}) and keeps the unit incomplete after dismissal`, async () => {
			const { chatId, coordinator } = createUnitChat();
			const input = seedPendingNativeCheck(chatId);
			const q = pluginCall(`pq_${order}`, "step-1", "check");
			const c = completeCall(`tc_${order}`, "Unit summary.");
			const content =
				order === "question-first"
					? [{ type: "text" as const, text: "Nice work — here is one final check." }, q, c]
					: [{ type: "text" as const, text: "Nice work — here is one final check." }, c, q];

			const { modelCalls } = await runHandlerTurn(chatId, coordinator, input, [
				fauxAssistantMessage(content, { stopReason: "toolUse" }),
			]);
			assert.equal(modelCalls, 1, "posing a valid plugin question ends the turn cleanly");

			const results = completionResults(chatId);
			assert.equal(results.length, 1);
			assert.equal(results[0]!.details.ok, false);
			assert.equal(results[0]!.details.error, "Resolve the open question before completing this unit.");
			assertNoPluginLeak(JSON.stringify(results[0]!));

			const afterPose = stores.chatStore.getChat(chatId)!;
			const pending = pendingPluginQuestionOf(afterPose.messages);
			assert.ok(pending, "the synthetic plugin question must be posed and answerable");
			assert.equal(pending.occurrence.toolCallId, q.id);
			assert.equal(pending.pluginId, SYNTHETIC_PLUGIN_ID);
			assert.equal(
				afterPose.messages.some((m) => m.role === "toolResult" && m.toolName === SYNTHETIC_TOOL_NAME),
				false,
				"private ledger ACK must not persist",
			);
			assert.notEqual(readChatTopic(chatId)?.states["next-unit"], "complete");

			// Dismiss the posed plugin question later: must NOT grant completion without a new success.
			const dismissal = preparePluginQuestionDismissal(afterPose, {
				type: "dismiss-plugin-question",
				questionId: pending.questionId,
				occurrence: pending.occurrence,
			});
			stores.chatStore.saveMessages(chatId, [...afterPose.messages, ...dismissal]);
			assert.equal(pendingPluginQuestionOf(stores.chatStore.getChat(chatId)!.messages), undefined);
			assert.notEqual(readChatTopic(chatId)?.states["next-unit"], "complete");

			// A later explicit turn with feedback + topic_unit_complete (no new plugin question) succeeds.
			await runHandlerTurn(chatId, coordinator, { type: "text", text: "Please wrap up this unit." }, [
				fauxAssistantMessage(
					[{ type: "text", text: "All core ideas are reviewed." }, completeCall(`tc_after_${order}`)],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Ready when you are."),
			]);
			assert.deepEqual(
				completionResults(chatId).map((r) => r.details.ok),
				[false, true],
			);
			assert.equal(readChatTopic(chatId)?.states["next-unit"], "complete");
		});
	}

	it("blocks same-turn completion for predict-role plugin questions in both orders", async () => {
		for (const order of ["question-first", "complete-first"] as const) {
			const { chatId, coordinator } = createUnitChat();
			const input = seedPendingNativeCheck(chatId);
			const q = pluginCall(`pq_pred_${order}`, "step-1", "predict");
			const c = completeCall(`tc_pred_${order}`);
			const content =
				order === "question-first"
					? [{ type: "text" as const, text: "Good work — now predict what comes next." }, q, c]
					: [{ type: "text" as const, text: "Good work — now predict what comes next." }, c, q];

			await runHandlerTurn(chatId, coordinator, input, [
				fauxAssistantMessage(content, { stopReason: "toolUse" }),
			]);
			assert.deepEqual(
				completionResults(chatId).map((r) => r.details.ok),
				[false],
			);
			assert.equal(pendingPluginQuestionOf(stores.chatStore.getChat(chatId)!.messages)?.occurrence.toolCallId, q.id);
			assert.notEqual(readChatTopic(chatId)?.states["next-unit"], "complete");
		}
	});

	it("preserves ordinary same-turn feedback + finish, non-question plugin tools, and valid earlier settled plugin answers", async () => {
		// 1. Ordinary text feedback + helper plugin tool + topic_unit_complete in same turn.
		const plain = createUnitChat();
		const plainInput = seedPendingNativeCheck(plain.chatId);
		await runHandlerTurn(
			plain.chatId,
			plain.coordinator,
			plainInput,
			[
				fauxAssistantMessage(
					[
						{ type: "text", text: "Exactly right on step-1." },
						toolCallBlock("helper_1", SYNTHETIC_HELPER_TOOL_NAME, { note: "logged" }),
						completeCall("tc_plain"),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Unit complete."),
			],
			{ includeHelper: true },
		);
		assert.deepEqual(
			completionResults(plain.chatId).map((r) => r.details.ok),
			[true],
		);
		assert.equal(readChatTopic(plain.chatId)?.states["next-unit"], "complete");

		// 2. Earlier settled valid plugin question answer + new feedback + topic_unit_complete succeeds.
		const settled = createUnitChat();
		const settledInput = seedPendingNativeCheck(settled.chatId);
		await runHandlerTurn(settled.chatId, settled.coordinator, settledInput, [
			fauxAssistantMessage(
				[
					{ type: "text", text: "Try this card check." },
					pluginCall("pq_earlier", "step-1", "check", "Public synthetic check?"),
				],
				{ stopReason: "toolUse" },
			),
		]);
		const beforeAnswer = stores.chatStore.getChat(settled.chatId)!;
		const pending = pendingPluginQuestionOf(beforeAnswer.messages);
		assert.ok(pending);
		const answerResult = preparePluginQuestionAnswer(
			beforeAnswer,
			{
				type: "plugin-question-answer",
				questionId: pending.questionId,
				occurrence: pending.occurrence,
				answer: { response: "A concise valid answer." },
			},
			resolveSyntheticType,
		);
		stores.chatStore.saveMessages(settled.chatId, [...beforeAnswer.messages, ...answerResult]);
		await runHandlerTurn(settled.chatId, settled.coordinator, { type: "continue" }, [
			fauxAssistantMessage(
				[{ type: "text", text: "Spot-on explanation." }, completeCall("tc_settled")],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Done."),
		]);
		assert.deepEqual(
			completionResults(settled.chatId).map((r) => r.details.ok),
			[true],
		);
		assert.equal(readChatTopic(settled.chatId)?.states["next-unit"], "complete");
	});

	it("preserves send_to_user delivery gating and lhQuestions contentIndex alignment when send_to_user fails", async () => {
		const claudeModelId = "anthropic/claude-sonnet-4.5";

		// 1. Delivered send_to_user + valid plugin question + topic_unit_complete blocks completion in both orders.
		for (const order of ["question-first", "complete-first"] as const) {
			const { chatId, coordinator } = createUnitChat(claudeModelId);
			const input = seedPendingNativeCheck(chatId);
			const out = sendToUserCall(`out_${order}`, "Clear feedback delivered to learner.");
			const q = pluginCall(`pq_out_${order}`, "step-1", "check");
			const c = completeCall(`tc_out_${order}`);
			const content = order === "question-first" ? [out, q, c] : [out, c, q];
			await runHandlerTurn(
				chatId,
				coordinator,
				input,
				[fauxAssistantMessage(content, { stopReason: "toolUse" })],
				{ modelId: claudeModelId },
			);
			assert.deepEqual(
				completionResults(chatId).map((r) => r.details.ok),
				[false],
			);
			assert.equal(pendingPluginQuestionOf(stores.chatStore.getChat(chatId)!.messages)?.occurrence.toolCallId, q.id);
			assert.notEqual(readChatTopic(chatId)?.states["next-unit"], "complete");
		}

		// 2. Delivered send_to_user + topic_unit_complete (no plugin question) succeeds.
		const okChat = createUnitChat(claudeModelId);
		const okInput = seedPendingNativeCheck(okChat.chatId);
		await runHandlerTurn(
			okChat.chatId,
			okChat.coordinator,
			okInput,
			[
				fauxAssistantMessage(
					[sendToUserCall("out_ok", "Great explanation."), completeCall("tc_out_ok")],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([sendToUserCall("out_final", "All done.")], { stopReason: "toolUse" }),
				fauxAssistantMessage([]),
			],
			{ modelId: claudeModelId },
		);
		assert.deepEqual(
			completionResults(okChat.chatId).map((r) => r.details.ok),
			[true],
		);
		assert.equal(readChatTopic(okChat.chatId)?.states["next-unit"], "complete");

		// 3. Failed send_to_user (empty message fails validation) is NOT feedback, AND invalid plugin call stays aligned.
		const failChat = createUnitChat(claudeModelId);
		const failInput = seedPendingNativeCheck(failChat.chatId);
		const badSend = sendToUserCall("out_bad", "   ");
		const badPlugin = toolCallBlock("pq_invalid", SYNTHETIC_TOOL_NAME, {
			type: "check",
			nodeId: "step-1",
			question: "   ",
			payload: { promptHint: "x" },
		});
		await runHandlerTurn(
			failChat.chatId,
			failChat.coordinator,
			failInput,
			[
				fauxAssistantMessage([badSend, badPlugin, completeCall("tc_after_bad_send")], { stopReason: "toolUse" }),
				fauxAssistantMessage([sendToUserCall("out_retry", "Good job on step-1.")], { stopReason: "toolUse" }),
				fauxAssistantMessage([completeCall("tc_after_good_send")], { stopReason: "toolUse" }),
				fauxAssistantMessage([]),
			],
			{ modelId: claudeModelId },
		);
		// First completion fails because badSend failed (no feedback yet); retry after good send succeeds.
		assert.deepEqual(
			completionResults(failChat.chatId).map((r) => r.details.ok),
			[false, true],
		);
		const failMsgs = stores.chatStore.getChat(failChat.chatId)!.messages;
		const badAssistant = failMsgs.find(
			(m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.id === "pq_invalid"),
		)!;
		assert.equal(readPluginQuestionMessageAnnotation(badAssistant, 1).status, "attempt");

		// 4. With prior feedback already delivered, failed send_to_user at index 0 + invalid plugin call at index 1
		//    must NOT shift content indices or turn the attempt annotation into "unreadable" (blocking completion).
		const alignChat = createUnitChat(claudeModelId);
		const alignInput = seedPendingNativeCheck(alignChat.chatId);
		const badSendAlign = sendToUserCall("out_bad_align", "   ");
		const badPluginAlign = toolCallBlock("pq_invalid_align", SYNTHETIC_TOOL_NAME, {
			type: "check",
			nodeId: "step-1",
			question: "   ",
			payload: { promptHint: "x" },
		});
		await runHandlerTurn(
			alignChat.chatId,
			alignChat.coordinator,
			alignInput,
			[
				fauxAssistantMessage([sendToUserCall("out_prior_ok", "Step-1 confirmed.")], { stopReason: "toolUse" }),
				fauxAssistantMessage([badSendAlign, badPluginAlign, completeCall("tc_align_ok")], { stopReason: "toolUse" }),
				fauxAssistantMessage([]),
			],
			{ modelId: claudeModelId },
		);
		assert.deepEqual(
			completionResults(alignChat.chatId).map((r) => r.details.ok),
			[true],
		);
		assert.equal(readChatTopic(alignChat.chatId)?.states["next-unit"], "complete");
	});
});
