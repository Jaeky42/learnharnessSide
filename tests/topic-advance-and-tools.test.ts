/**
 * FORK (multi-session topics): integration and boundary tests for Wave 2A:
 * - POST /api/chats `multiSession: true` opt-in stamping (teaching vs practice)
 * - `topic_plan_init` & `topic_unit_complete` agent tools + hexagonal coordinator
 * - Shared private Obsidian Notes `homeFolder` initialization & propagation
 * - `advanceTopicSession` & `POST /api/chats/[id]/topic-advance` (`mode: "unit"` & `mode: "split"`)
 * - `buildTopicRuntimeInstruction`, `extraInstructions` on `teacher-agent.ts`, & `flushTailExtraction`
 * - `SideChatService` passing `record.topicLink.handoffBrief` into `sideChatLessonDocument`
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import type { LhMessage, QuestionAnswerData, TopicAdvanceResponse, TopicPlanToolDetails, TopicUnitCompleteDetails } from "../src/core/index.ts";
import type { PiEngine } from "../src/agent/models.ts";

// Isolate all filesystem state in a dedicated temp dir BEFORE config-dependent imports.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-advance-tools-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");

const { stores } = await import("../src/server/stores.ts");
const { notesStore } = await import("../src/store/notes.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { composeSideChatInstructions } = await import("../src/agent/side-chat.ts");
const {
	advanceTopicSession,
	buildTopicRuntimeInstruction,
	createTopicToolCoordinator,
	flushTailExtraction,
	TopicAdvanceError,
} = await import("../src/server/topic-service.ts");
const { createTeacherTools } = await import("../src/agent/tools.ts");
const { topicTools } = await import("../src/agent/tools/topic.ts");
const { planTools } = await import("../src/agent/tools/plan.ts");
const {
	composeInstructions,
	CONVERSATION_TOOL_NAMES,
	createProberAgent,
	createTeacherAgent,
} = await import("../src/agent/teacher-agent.ts");
const { POST: postCreateChat } = await import("../app/api/chats/route.ts");
const { POST: postTopicAdvance } = await import("../app/api/chats/[id]/topic-advance/route.ts");
const {
	createTree,
	hasProbeDone,
	phaseAt3Lh,
	placementOf,
	unitOrderMap,
} = await import("../src/core/index.ts");

after(() => {
	fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

function fauxEngine(): PiEngine {
	const faux = createFauxCore({});
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

let msgSeq = 0;
function assistantMsg(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): LhMessage {
	const base = fauxAssistantMessage("ok");
	return { ...base, content, stopReason, id: `msg_t_${++msgSeq}` } as LhMessage;
}

function toolCallBlock(id: string, name: string, args: Record<string, unknown>): ToolCall {
	return { type: "toolCall", id, name, arguments: args as ToolCall["arguments"] };
}

function quizCall(id: string, nodeId: string, question = `Question for ${nodeId}?`): ToolCall {
	return toolCallBlock(id, "quiz", {
		type: "check",
		nodeId,
		question,
		options: [
			{ label: "Option A", value: "a" },
			{ label: "Option B", value: "b" },
		],
		explanation: `Because ${nodeId} holds.`,
		correctAnswer: "a",
	});
}

function answeredQuizResult(toolCallId: string, questionText: string, correct = true): LhMessage {
	const details: QuestionAnswerData = {
		kind: "quiz",
		tool: "quiz",
		questionText,
		options: [
			{ index: 1, label: "Option A" },
			{ index: 2, label: "Option B" },
		],
		dontKnow: false,
		answers: [{ index: correct ? 1 : 2, label: correct ? "Option A" : "Option B", value: correct ? "a" : "b" }],
		correct,
		correctIndices: [1],
		explanation: "Verified.",
		answeredAt: new Date().toISOString(),
	};
	return {
		id: `msg_r_${++msgSeq}`,
		role: "toolResult",
		toolCallId,
		toolName: "quiz",
		content: [{ type: "text", text: JSON.stringify(details) }],
		details,
		isError: false,
		timestamp: Date.now(),
	} as unknown as LhMessage;
}

describe("POST /api/chats multiSession flag", () => {
	it("stamps record.topicLink.multiSession === true on teaching sessions and ignores it on practice sessions", async () => {
		const teachRes = await postCreateChat(
			new Request("http://test/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "Linear Algebra", multiSession: true }),
			}),
		);
		assert.equal(teachRes.status, 200);
		const teachBody = (await teachRes.json()) as { id: string; title: string };
		const teachRecord = stores.chatStore.getChat(teachBody.id)!;
		assert.deepEqual(teachRecord.topicLink, { multiSession: true });

		const practiceRes = await postCreateChat(
			new Request("http://test/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "Practice Drills", kind: "practice", multiSession: true }),
			}),
		);
		assert.equal(practiceRes.status, 200);
		const practiceBody = (await practiceRes.json()) as { id: string };
		const practiceRecord = stores.chatStore.getChat(practiceBody.id)!;
		assert.equal(practiceRecord.kind, "practice");
		assert.equal(practiceRecord.topicLink, undefined);

		const plainRes = await postCreateChat(
			new Request("http://test/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "Single Session" }),
			}),
		);
		const plainBody = (await plainRes.json()) as { id: string };
		assert.equal(stores.chatStore.getChat(plainBody.id)!.topicLink, undefined);
	});
});

describe("teacher tool registry & extraInstructions composition", () => {
	it("keeps exact tool keys when ctx.topic is omitted and adds topic tools when ctx.topic is supplied", () => {
		const chat = stores.chatStore.createChat("Tool registry check");
		const baseCtx = {
			chatId: chat.id,
			chatStore: stores.chatStore,
			jobStore: stores.jobStore,
			spawn: () => {},
		};
		const withoutTopic = Object.keys(createTeacherTools(baseCtx));
		assert.ok(!withoutTopic.includes("topic_plan_init"));
		assert.ok(!withoutTopic.includes("topic_unit_complete"));

		const withTopic = Object.keys(createTeacherTools({ ...baseCtx, topic: createTopicToolCoordinator() }));
		assert.ok(withTopic.includes("topic_plan_init"));
		assert.ok(withTopic.includes("topic_unit_complete"));
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("topic_plan_init"));
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("topic_unit_complete"));
	});

	it("preserves byte-identical builtinPrompt when extraInstructions is absent and appends when provided", () => {
		const engine = fauxEngine();
		const teacherPrompt = composeInstructions("teacher");
		assert.ok(teacherPrompt.includes("## Multi-session topics"));
		assert.ok(teacherPrompt.length < 60_000, `teacher prompt length ${teacherPrompt.length} exceeds 60k guard`);
		const plain = createTeacherAgent(undefined, { engine, chatId: "chat_plain" });
		assert.equal(plain.state.systemPrompt, teacherPrompt);

		const withExtra = createTeacherAgent(undefined, {
			engine,
			chatId: "chat_extra",
			extraInstructions: ["## Multi-Session Topic context\n- Topic: Calculus"],
			pluginContributions: () => ({ instructions: ["Plugin appendix"], tools: [] }),
		});
		assert.ok(withExtra.state.systemPrompt.startsWith(composeInstructions("teacher")));
		assert.equal(
			withExtra.state.systemPrompt,
			`${composeInstructions("teacher")}\n\n---\n\n## Multi-Session Topic context\n- Topic: Calculus\n\n---\n\nPlugin appendix`,
		);

		const proberWithNote = createProberAgent(
			{ chatId: "chat_prober", chatStore: stores.chatStore, jobStore: stores.jobStore, spawn: () => {}, deliver: () => {} },
			{ engine, extraInstructions: ["Prober multi-session note"] },
		);
		assert.equal(proberWithNote.state.systemPrompt, `${composeInstructions("prober")}\n\n---\n\nProber multi-session note`);
	});
});

describe("topic_plan_init and topic_unit_complete tools + Obsidian Notes sharing", () => {
	it("creates Topic SourceFolder, places Session 1, shares Notes homeFolder, revises map on re-call, and enforces completion guards", async () => {
		const vaultDir = path.join(TMP_ROOT, "ObsidianVault");
		fs.mkdirSync(vaultDir, { recursive: true });
		notesStore.setVault(vaultDir);

		const session1 = stores.chatStore.createChat("Linear Algebra Intro");
		stores.chatStore.saveTopicLink?.(session1.id, { multiSession: true });

		const coordinator = createTopicToolCoordinator();
		const tools = {
			...planTools({ chatId: session1.id, chatStore: stores.chatStore }),
			...topicTools({ chatId: session1.id, coordinator }),
		};

		// 1. Call topic_plan_init
		const initRes = await tools.topic_plan_init!.execute("call_tpi_1", {
			title: "Linear Algebra: Foundations",
			mermaid: [
				"graph TD",
				"  vectors[Vectors & Spaces] --> maps[Linear Maps]",
				"  vectors --> subspaces[Subspaces & Basis]",
				"  maps --> eigen[Eigenvalues]",
				"  subspaces --> eigen",
			].join("\n"),
		});
		const initText = JSON.parse((initRes.content[0] as { type: "text"; text: string }).text) as {
			ok: boolean;
			folderId: string;
			unitIds: string[];
			activeUnitId: string;
			note: string;
		};
		const initDetails = initRes.details as TopicPlanToolDetails;
		assert.equal(initText.ok, true);
		assert.equal(initText.activeUnitId, "vectors");
		assert.deepEqual(initText.unitIds, ["vectors", "maps", "subspaces", "eigen"]);
		assert.match(initText.note, /Now call plan_init for this session's active unit \(vectors\)/);
		assert.equal(initDetails.ok, true);
		assert.equal(initDetails.topicTitle, "Linear Algebra: Foundations");

		// Folder + placement + topicLink + shared Notes homeFolder
		const org1 = stores.sourceOrganizationStore.read();
		const folder1 = org1.folders.find((f) => f.id === initText.folderId)!;
		assert.ok(folder1);
		assert.equal(folder1.name, "Linear Algebra: Foundations");
		assert.equal(folder1.topic?.unitSessions.vectors, session1.id);
		assert.equal(placementOf(org1, session1.id)?.folderId, folder1.id);

		const recAfterInit = stores.chatStore.getChat(session1.id)!;
		assert.deepEqual(recAfterInit.topicLink, {
			multiSession: true,
			folderId: folder1.id,
			unitId: "vectors",
			order: 1,
		});

		// Sanitized ":" out of vault folder name and set as homeFolder!
		assert.equal(notesStore.getHome(session1.id), "Linear Algebra Foundations");
		assert.ok(fs.existsSync(path.join(vaultDir, "LearnHarness", "Linear Algebra Foundations")));

		// 2. Re-call topic_plan_init to revise the Topic map in-place
		const reviseRes = await tools.topic_plan_init!.execute("call_tpi_2", {
			title: "Linear Algebra",
			mermaid: [
				"graph TD",
				"  vectors[Vector Spaces] --> maps[Linear Maps & Matrices]",
				"  vectors --> determinants[Determinants]",
			].join("\n"),
		});
		const reviseDetails = reviseRes.details as TopicPlanToolDetails;
		assert.equal(reviseDetails.ok, true);
		assert.equal(reviseDetails.folderId, folder1.id, "re-call updates existing Topic folder in-place");
		assert.equal(stores.sourceOrganizationStore.read().folders.find((f) => f.id === folder1.id)!.name, "Linear Algebra");
		// Existing homeFolder is preserved on re-call
		assert.equal(notesStore.getHome(session1.id), "Linear Algebra Foundations");

		// 3. Author Unit 1's session plan via plan_init
		await tools.plan_init!.execute("call_pi_1", {
			mermaid: "graph TD\n  axioms[Vector Space Axioms] --> span[Linear Combinations & Span]",
		});

		// 4. topic_unit_complete refuses while upcoming nodes remain
		const earlyComplete = await tools.topic_unit_complete!.execute("call_tuc_early", {
			summary: "Premature wrap-up.",
		});
		const earlyBody = earlyComplete.details as { ok: boolean; error: string };
		assert.equal(earlyBody.ok, false);
		assert.match(earlyBody.error, /Upcoming nodes remain/);

		// 5. Pose checks on axioms (answered) and span (dangling/unanswered) -> refuses due to open question
		stores.chatStore.saveMessages(session1.id, [
			assistantMsg([ { type: "text", text: "Let's check vector axioms." }, quizCall("q_axioms", "axioms") ], "toolUse"),
			answeredQuizResult("q_axioms", "Question for axioms?"),
			assistantMsg([ { type: "text", text: "Now let's check span." }, quizCall("q_span", "span") ], "toolUse"),
		]);

		const openQuestionComplete = await tools.topic_unit_complete!.execute("call_tuc_open", {
			summary: "Tried while question open.",
		});
		const openBody = openQuestionComplete.details as { ok: boolean; error: string };
		assert.equal(openBody.ok, false);
		assert.match(openBody.error, /Resolve the open question/);

		// 6. Resolve the open question -> all nodes visited/current & no open question -> topic_unit_complete succeeds!
		const currentMsgs = stores.chatStore.getChat(session1.id)!.messages;
		stores.chatStore.saveMessages(session1.id, [
			...currentMsgs,
			answeredQuizResult("q_span", "Question for span?"),
		]);

		const okComplete = await tools.topic_unit_complete!.execute("call_tuc_ok", {
			summary: "Mastered vector space axioms and linear span.",
		});
		const okDetails = okComplete.details as TopicUnitCompleteDetails;
		assert.equal(okDetails.ok, true);
		assert.equal(okDetails.completedUnitId, "vectors");
		assert.equal(okDetails.completedUnitTitle, "Vector Spaces");
		assert.deepEqual(
			okDetails.nextUnits.map((u) => ({ unitId: u.unitId, order: u.order })),
			[
				{ unitId: "maps", order: 2 },
				{ unitId: "determinants", order: 3 },
			],
		);
		assert.deepEqual(
			stores.sourceOrganizationStore.read().folders.find((f) => f.id === folder1.id)!.topic!.completedUnitIds,
			["vectors"],
		);
	});
});

describe("POST /api/chats/[id]/topic-advance — mode: unit & mode: split", () => {
	it("advances to Unit 2 (mode: unit) with inherited settings, Notes homeFolder, seeded probe_done, and idempotency", async () => {
		const session1 = stores.chatStore.createChat("1. Foundations");
		stores.chatStore.saveSettings(session1.id, {
			model: { provider: "anthropic", id: "claude-sonnet-4-5" },
			thinkingLevel: "medium",
		});
		notesStore.setHome(session1.id, "Linear Algebra Foundations");

		const coordinator = createTopicToolCoordinator();
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: session1.id,
			title: "Linear Algebra",
			tree: createTree(
				[
					{ id: "foundations", title: "Foundations" },
					{ id: "linear-maps", title: "Linear Maps" },
					{ id: "spectral", title: "Spectral Theorem" },
				],
				[
					{ from: "foundations", to: "linear-maps" },
					{ from: "linear-maps", to: "spectral" },
				],
			),
		});
		assert.equal(init.ok, true);

		stores.chatStore.saveTree(
			session1.id,
			createTree([{ id: "basis", title: "Basis & Dimension" }], []),
		);
		stores.chatStore.saveMessages(session1.id, [
			assistantMsg([ { type: "text", text: "A basis is linearly independent and spans V." }, quizCall("q_b", "basis") ], "toolUse"),
			answeredQuizResult("q_b", "Question for basis?", true),
		]);
		assert.equal(coordinator.completeCurrentUnit({ chatId: session1.id, summary: "Basis covered." }).ok, true);

		// Refuse 409 while a turn is running on source session
		assert.equal(beginTurn(session1.id), true);
		const busyRes = await postTopicAdvance(
			new Request(`http://test/api/chats/${session1.id}/topic-advance`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "unit", unitId: "linear-maps" }),
			}),
			{ params: Promise.resolve({ id: session1.id }) },
		);
		assert.equal(busyRes.status, 409);
		endTurn(session1.id);

		// Advance to Unit 2 via route handler
		const res1 = await postTopicAdvance(
			new Request(`http://test/api/chats/${session1.id}/topic-advance`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "unit", unitId: "linear-maps" }),
			}),
			{ params: Promise.resolve({ id: session1.id }) },
		);
		assert.equal(res1.status, 200);
		const body1 = (await res1.json()) as TopicAdvanceResponse;
		assert.equal(body1.existing, false);
		assert.equal(body1.unitId, "linear-maps");
		assert.equal(body1.unitTitle, "Linear Maps");
		assert.equal(body1.openingPrompt, "Let's plan and begin Unit 2: Linear Maps.");

		const session2 = stores.chatStore.getChat(body1.chatId)!;
		assert.ok(session2);
		assert.equal(session2.title, "2. Linear Maps");
		assert.deepEqual(session2.settings, {
			model: { provider: "anthropic", id: "claude-sonnet-4-5" },
			thinkingLevel: "medium",
		});
		assert.equal(notesStore.getHome(session2.id), "Linear Algebra Foundations");
		assert.equal(hasProbeDone(session2.messages), true);
		assert.equal(phaseAt3Lh(session2.messages), "plan");
		assert.equal(session2.topicLink?.folderId, body1.folderId);
		assert.equal(session2.topicLink?.unitId, "linear-maps");
		assert.equal(session2.topicLink?.order, 2);
		assert.equal(session2.topicLink?.spawnMode, "unit");
		assert.equal(session2.topicLink?.previousChatId, session1.id);
		assert.match(session2.topicLink?.handoffBrief ?? "", /Basis & Dimension/);

		// Idempotency on second call
		const res2 = await postTopicAdvance(
			new Request(`http://test/api/chats/${session1.id}/topic-advance`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "unit", unitId: "linear-maps" }),
			}),
			{ params: Promise.resolve({ id: session1.id }) },
		);
		assert.equal(res2.status, 200);
		const body2 = (await res2.json()) as TopicAdvanceResponse;
		assert.equal(body2.existing, true);
		assert.equal(body2.chatId, session2.id);
	});

	it("splits a standalone heavy session into a 2-part Topic folder (Case B1)", async () => {
		const heavy = stores.chatStore.createChat("Operating Systems");
		stores.chatStore.saveSettings(heavy.id, {
			model: { provider: "openai", id: "gpt-5" },
			thinkingLevel: "high",
		});
		notesStore.setHome(heavy.id, "Linear Algebra Foundations");

		stores.chatStore.saveTree(
			heavy.id,
			createTree(
				[
					{ id: "processes", title: "Processes & Threads" },
					{ id: "scheduling", title: "CPU Scheduling" },
					{ id: "virtual-mem", title: "Virtual Memory" },
					{ id: "filesystems", title: "File Systems" },
				],
				[
					{ from: "processes", to: "scheduling" },
					{ from: "scheduling", to: "virtual-mem" },
					{ from: "virtual-mem", to: "filesystems" },
				],
			),
		);
		stores.chatStore.saveMessages(heavy.id, [
			assistantMsg([ { type: "text", text: "Processes isolate address spaces." }, quizCall("q_proc", "processes") ], "toolUse"),
			answeredQuizResult("q_proc", "Question for processes?"),
			assistantMsg([ { type: "text", text: "Schedulers multiplex CPU time." }, quizCall("q_sched", "scheduling") ], "toolUse"),
			answeredQuizResult("q_sched", "Question for scheduling?"),
		]);

		const res = await postTopicAdvance(
			new Request(`http://test/api/chats/${heavy.id}/topic-advance`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "split" }),
			}),
			{ params: Promise.resolve({ id: heavy.id }) },
		);
		assert.equal(res.status, 200);
		const body = (await res.json()) as TopicAdvanceResponse;
		assert.equal(body.existing, false);
		assert.equal(body.unitId, "part-2");
		assert.equal(body.unitTitle, "Operating Systems (Part 2)");
		assert.equal(
			body.openingPrompt,
			'Continue teaching directly from the carried-over plan, starting with "Virtual Memory".',
		);

		// Session 1 tree trimmed to covered nodes & linked as part-1
		const updated1 = stores.chatStore.getChat(heavy.id)!;
		assert.deepEqual(
			updated1.tree?.nodes.map((n) => n.id),
			["processes", "scheduling"],
		);
		assert.equal(updated1.topicLink?.folderId, body.folderId);
		assert.equal(updated1.topicLink?.unitId, "part-1");
		assert.equal(updated1.topicLink?.order, 1);

		// Session 2 seeded with probe_done + remainingTree + plan-block
		const part2 = stores.chatStore.getChat(body.chatId)!;
		assert.equal(part2.title, "Operating Systems (Part 2)");
		assert.deepEqual(part2.settings, updated1.settings);
		assert.equal(notesStore.getHome(part2.id), "Linear Algebra Foundations");
		assert.deepEqual(
			part2.tree?.nodes.map((n) => n.id),
			["virtual-mem", "filesystems"],
		);
		assert.equal(hasProbeDone(part2.messages), true);
		assert.equal(phaseAt3Lh(part2.messages), "plan");
		assert.ok(part2.messages.some((m) => (m as { role?: string; customType?: string }).customType === "plan-block"));
		assert.equal(part2.topicLink?.spawnMode, "split");

		// Folder in SourceOrganization holds 2-part DAG with part-1 completed
		const org = stores.sourceOrganizationStore.read();
		const folder = org.folders.find((f) => f.id === body.folderId)!;
		assert.ok(folder.topic);
		assert.deepEqual(folder.topic.completedUnitIds, ["part-1"]);
		assert.equal(folder.topic.unitSessions["part-1"], heavy.id);
		assert.equal(folder.topic.unitSessions["part-2"], part2.id);

		// Runtime instruction tells teacher NOT to re-present the carried-over plan before first teach check
		const splitInstruction = buildTopicRuntimeInstruction(part2, org, "teacher");
		assert.match(splitInstruction ?? "", /ALREADY confirmed by the learner/);

		// Once teaching starts in part2, the one-shot split greeting directive disappears
		stores.chatStore.saveMessages(part2.id, [
			...part2.messages,
			assistantMsg([ { type: "text", text: "Resuming at virtual memory." }, quizCall("q_vm", "virtual-mem") ], "toolUse"),
		]);
		const afterTeachStarts = buildTopicRuntimeInstruction(stores.chatStore.getChat(part2.id)!, org, "teacher");
		assert.doesNotMatch(afterTeachStarts ?? "", /ALREADY confirmed by the learner/);
	});

	it("splits a unit already inside a 3-unit Topic (Case B2) and shifts downstream topological unit orders", () => {
		const u1Chat = stores.chatStore.createChat("1. Mechanics");
		const coordinator = createTopicToolCoordinator();
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: u1Chat.id,
			title: "Classical Physics",
			tree: createTree(
				[
					{ id: "mechanics", title: "Mechanics" },
					{ id: "waves", title: "Waves" },
					{ id: "thermo", title: "Thermodynamics" },
				],
				[
					{ from: "mechanics", to: "waves" },
					{ from: "waves", to: "thermo" },
				],
			),
		});
		assert.equal(init.ok, true);
		const folderId = (init as TopicPlanToolDetails).folderId;

		// Pre-create Unit 2 session to verify its topicLink.order shifts from 2 -> 3 when Unit 1 splits!
		const u2Advance = advanceTopicSession(u1Chat.id, { mode: "unit", unitId: "waves" });
		assert.equal(stores.chatStore.getChat(u2Advance.chatId)!.topicLink?.order, 2);

		// Give Unit 1 a 3-node plan with node 1 answered and nodes 2-3 upcoming
		stores.chatStore.saveTree(
			u1Chat.id,
			createTree(
				[
					{ id: "kinematics", title: "Kinematics" },
					{ id: "newton", title: "Newton's Laws" },
					{ id: "energy", title: "Conservation of Energy" },
				],
				[
					{ from: "kinematics", to: "newton" },
					{ from: "newton", to: "energy" },
				],
			),
		);
		stores.chatStore.saveMessages(u1Chat.id, [
			assistantMsg([ { type: "text", text: "Velocity is dx/dt." }, quizCall("q_kin", "kinematics") ], "toolUse"),
			answeredQuizResult("q_kin", "Question for kinematics?"),
		]);

		const splitRes = advanceTopicSession(u1Chat.id, { mode: "split" });
		assert.equal(splitRes.folderId, folderId);
		assert.equal(splitRes.unitId, "mechanics-part-2");
		assert.equal(splitRes.unitTitle, "Mechanics (Part 2)");

		const contChat = stores.chatStore.getChat(splitRes.chatId)!;
		assert.equal(contChat.title, "2. Mechanics (Part 2)");
		assert.equal(contChat.topicLink?.order, 2);
		assert.deepEqual(
			contChat.tree?.nodes.map((n) => n.id),
			["newton", "energy"],
		);

		// Downstream Unit 2 ("waves") shifted to order 3!
		const folder = stores.sourceOrganizationStore.read().folders.find((f) => f.id === folderId)!;
		const orders = unitOrderMap(folder.topic!.tree);
		assert.equal(orders.get("mechanics"), 1);
		assert.equal(orders.get("mechanics-part-2"), 2);
		assert.equal(orders.get("waves"), 3);
		assert.equal(orders.get("thermo"), 4);
		assert.equal(stores.chatStore.getChat(u2Advance.chatId)!.topicLink?.order, 3);
	});

	it("validates malformed requests and triggers non-blocking flushTailExtraction when uncovered tokens exist", async () => {
		const chat = stores.chatStore.createChat("Validation & extraction flush");
		stores.chatStore.saveMessages(chat.id, [
			assistantMsg([ { type: "text", text: "Short tail prose under the 4096-token batch threshold." } ]),
		]);

		const badMode = await postTopicAdvance(
			new Request(`http://test/api/chats/${chat.id}/topic-advance`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "bogus" }),
			}),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(badMode.status, 400);

		const missingChat = await postTopicAdvance(
			new Request("http://test/api/chats/chat_nonexistent/topic-advance", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "split" }),
			}),
			{ params: Promise.resolve({ id: "chat_nonexistent" }) },
		);
		assert.equal(missingChat.status, 404);

		const flushedIds: string[] = [];
		flushTailExtraction(chat.id, {
			allowTailExtractionInTest: true,
			extraction: {
				runExtraction: async (id: string) => {
					flushedIds.push(id);
					return { extracted: 0, merged: 0, skipped: false };
				},
			} as never,
		});
		assert.deepEqual(flushedIds, [chat.id]);
	});
});

describe("SideChatService cross-session topicHandoffBrief wiring", () => {
	it("injects record.topicLink.handoffBrief into the Side Tutor's lesson document", async () => {
		const chat = stores.chatStore.createChat("2. Eigenvalues");
		const segMsg = assistantMsg([ { type: "text", text: "Let Av = lambda v for nonzero v." } ]);
		stores.chatStore.saveMessages(chat.id, [segMsg]);
		stores.chatStore.saveTopicLink?.(chat.id, {
			folderId: "folder_la",
			unitId: "eigen",
			order: 2,
			handoffBrief: "Unit 1 established vector spaces, basis, and matrix representations of linear maps.",
		});

		let seenUserTurnText = "";
		const faux = createFauxCore({});
		faux.setResponses([
			(context) => {
				const firstUser = context.messages.find((m) => m.role === "user");
				seenUserTurnText =
					typeof firstUser?.content === "string"
						? firstUser.content
						: Array.isArray(firstUser?.content)
							? firstUser.content
									.filter((c): c is { type: "text"; text: string } => c.type === "text")
									.map((c) => c.text)
									.join("\n")
							: "";
				return fauxAssistantMessage("Because v is nonzero, A - lambda I has a nontrivial kernel.");
			},
		]);

		const service = createSideChatService({
			chatStore: stores.chatStore,
			engineFor: async () => ({ model: faux.getModel(), streamFn: faux.streamSimple }),
			instructions: () => composeSideChatInstructions(),
		});

		const askRes = await service.ask(chat.id, {
			anchor: {
				messageId: segMsg.id,
				partId: `${segMsg.id}-t0`,
				blockIndex: 0,
				blockText: "Let Av = lambda v for nonzero v.",
			},
			text: "Why must v be nonzero?",
			quotes: [],
		});
		assert.equal(askRes.status, 200);
		await askRes.text();

		assert.match(seenUserTurnText, /### Earlier sessions in this topic/);
		assert.match(
			seenUserTurnText,
			/Unit 1 established vector spaces, basis, and matrix representations of linear maps\./,
		);
	});

	it("injects record.topicLink.handoffBrief into native ACP Side Tutor handoff even when background use is off", async () => {
		const { spawn } = await import("node:child_process");
		const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
		const { rejectAntigravityStream } = await import("../src/agent/antigravity/provider.ts");
		const { configureAntigravityBackgroundPolicy } = await import("../src/agent/antigravity/bridge.ts");
		const { nativeSideLessonHandoff } = await import("../src/agent/side-chat.ts");

		const chat = stores.chatStore.createChat("2. Native Eigenvalues");
		const segMsg = assistantMsg([{ type: "text", text: "Let Av = lambda v for nonzero v." }]);
		stores.chatStore.saveMessages(chat.id, [segMsg]);
		const handoffBrief = "Unit 1 established linear independence and basis transformations.";
		stores.chatStore.saveTopicLink?.(chat.id, {
			folderId: "folder_la_native",
			unitId: "eigen",
			order: 2,
			handoffBrief,
		});
		const anchor = {
			messageId: segMsg.id,
			partId: `${segMsg.id}-t0`,
			blockIndex: 0,
			blockText: "Let Av = lambda v for nonzero v.",
		};

		const record = stores.chatStore.getChat(chat.id)!;
		const handoff = nativeSideLessonHandoff(
			record.messages,
			{ id: "side_native_topic", anchor, open: true, createdAt: new Date().toISOString(), messages: [] },
			true,
			{ topicHandoffBrief: handoffBrief },
		);
		assert.ok(handoff.lessonContext);
		assert.match(handoff.lessonContext, /### Earlier sessions in this topic/);
		assert.ok(handoff.lessonContext.includes(handoffBrief));

		const agyModel = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
		setAntigravityModels([agyModel]);
		configureAntigravityBackgroundPolicy({ backgroundAllowed: () => false });

		let capturedPrompt = "";
		const fixtureScript = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const reply = (id,result) => send({ jsonrpc:'2.0', id, result });
rl.on('line', line => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') reply(req.id, { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.28' }, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
  else if (req.method === 'session/new' || req.method === 'session/resume') reply(req.id, { sessionId: 'side-topic-session', configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini Neon' }] }] });
  else if (req.method === 'session/close') reply(req.id, {});
  else if (req.method === 'session/prompt') {
    process.stderr.write('PROMPT:' + JSON.stringify(req.params.prompt) + '\\n');
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'side-topic-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Because v = 0 trivially satisfies Av = lambda v for every lambda.' } } } });
    reply(req.id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 12, totalTokens: 22 } });
  }
});`;
		const runAcp = (_args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
			const child = spawn(process.execPath, ["-e", fixtureScript], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
			child.stderr.on("data", (chunk: Buffer) => { capturedPrompt += chunk.toString("utf8"); });
			return child;
		};

		try {
			const service = createSideChatService({
				chatStore: stores.chatStore,
				engineFor: async () => ({ model: agyModel, level: "off", streamFn: rejectAntigravityStream }),
				instructions: () => composeSideChatInstructions(),
				runAcp,
			});
			const askRes = await service.ask(chat.id, { anchor, text: "Why nonzero?", quotes: [] });
			assert.equal(askRes.status, 200);
			const body = await askRes.text();
			assert.match(body, /trivially satisfies Av = lambda v/);
			assert.match(capturedPrompt, /### Earlier sessions in this topic/);
			assert.ok(capturedPrompt.includes(handoffBrief));
		} finally {
			configureAntigravityBackgroundPolicy({ backgroundAllowed: () => true });
		}
	});
});
