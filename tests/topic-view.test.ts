/**
 * Isolated tests for derived read-only topic views (protocol 3), conflict/split/
 * revision/legacy-flag/unavailable/prototype-key semantics, clone safety, and the
 * bounded file-stamp TopicLearningCacheEntry cache in ChatStore + guardChatStore.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-view-"));
const DATA = path.join(TMP, "data");
const AUTH = path.join(TMP, "secrets", "auth.json");
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = AUTH;
fs.mkdirSync(path.dirname(AUTH), { recursive: true });
fs.writeFileSync(AUTH, "{}", { mode: 0o600 });

const {
	buildTopicSeedMessages,
	createTree,
	newAnswerResult,
	newUserMessage,
	topicNavigation,
} = await import("../src/core/index.ts");
const { buildTopicLearningRecord } = await import("../src/core/topic-learning.ts");
const { deriveTopicView } = await import("../src/core/topic-view.ts");
const { resolveTopicView, topicLearningRecord } = await import("../src/server/topic-view.ts");
const { guardChatStore } = await import("../src/server/sync/guarded-stores.ts");
const { chatStore } = await import("../src/store/chats.ts");

import type {
	ChatRecord,
	ChatSummary,
	LhMessage,
	PlanTree,
	QuestionAnswerData,
	SourceFolder,
	TopicMeta,
} from "../src/core/index.ts";
import type { ChatStore } from "../src/core/ports.ts";

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const CHATS_DIR = path.join(DATA, "chats");
const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const SAFE_ASSESSMENT = {
	strands: [{ strand: "From the previous lessons", assessment: "- Ready to continue." }],
	summary: "Continuing topic.",
};

function makeAssistantText(id: string, text: string, timestamp = 200): LhMessage {
	return {
		id,
		role: "assistant",
		provider: "test",
		api: "faux",
		model: "test-model",
		stopReason: "stop",
		usage: ZERO_USAGE,
		content: [{ type: "text", text }],
		timestamp,
	};
}

function makePlanInitPair(suffix: string, ok = true): LhMessage[] {
	const callId = `call_plan_${suffix}`;
	return [
		{
			id: `a_plan_${suffix}`,
			role: "assistant",
			provider: "test",
			api: "faux",
			model: "test-model",
			stopReason: "toolUse",
			usage: ZERO_USAGE,
			content: [{ type: "toolCall", id: callId, name: "plan_init", arguments: { mermaid: "graph TD\n s1[Step 1]" } }],
			timestamp: 100,
		},
		{
			id: `r_plan_${suffix}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "plan_init",
			content: [{ type: "text", text: ok ? "ok" : "error" }],
			details: { ok },
			isError: !ok,
			timestamp: 101,
		},
	];
}

function makeAssistantQuiz(id: string, callId: string, nodeId: string, question: string): LhMessage {
	return {
		id,
		role: "assistant",
		provider: "test",
		api: "faux",
		model: "test-model",
		stopReason: "toolUse",
		usage: ZERO_USAGE,
		content: [
			{
				type: "toolCall",
				id: callId,
				name: "quiz",
				arguments: {
					type: "check",
					nodeId,
					question,
					options: [{ label: "Yes" }, { label: "No" }],
					correctAnswer: "Yes",
					explanation: "Explained.",
				},
			},
		],
		timestamp: 120,
	};
}

function makeQuizAnswer(callId: string, questionText: string, correct = true): LhMessage {
	const answer: QuestionAnswerData = {
		kind: "quiz",
		tool: "quiz",
		questionText,
		options: [
			{ index: 0, label: "Yes" },
			{ index: 1, label: "No" },
		],
		dontKnow: false,
		answers: [{ index: correct ? 0 : 1, label: correct ? "Yes" : "No" }],
		correct,
		correctIndices: [0],
		answeredAt: "2026-12-10T00:00:00.000Z",
	} as QuestionAnswerData;
	return newAnswerResult(callId, "quiz", answer);
}

function makeUnitCompletePair(
	suffix: string,
	folderId: string,
	unitId: string,
	summary = "Wrapped up cleanly.",
): LhMessage[] {
	const callId = `call_done_${suffix}`;
	return [
		{
			id: `a_done_${suffix}`,
			role: "assistant",
			provider: "test",
			api: "faux",
			model: "test-model",
			stopReason: "toolUse",
			usage: ZERO_USAGE,
			content: [{ type: "toolCall", id: callId, name: "topic_unit_complete", arguments: { summary } }],
			timestamp: 250,
		},
		{
			id: `r_done_${suffix}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "topic_unit_complete",
			content: [{ type: "text", text: "Done" }],
			details: {
				ok: true,
				folderId,
				topicTitle: "Calculus",
				completedUnitId: unitId,
				completedUnitTitle: unitId.toUpperCase(),
				summary,
				nextUnits: [],
			},
			isError: false,
			timestamp: 251,
		},
	];
}

const SINGLE_STEP_TREE: PlanTree = createTree([{ id: "s1", title: "Step 1" }], []);
const TWO_STEP_TREE: PlanTree = createTree(
	[
		{ id: "s1", title: "Step 1" },
		{ id: "s2", title: "Step 2" },
	],
	[{ from: "s1", to: "s2" }],
);

function coveredMessages(tag: string): LhMessage[] {
	return [
		...makePlanInitPair(tag),
		newUserMessage(`Let's study ${tag}`),
		makeAssistantQuiz(`aq_${tag}`, `q_${tag}`, "s1", `Check ${tag}`),
		makeQuizAnswer(`q_${tag}`, `Check ${tag}`, true),
		makeAssistantText(`fb_${tag}`, `Good job on ${tag}.`),
	];
}

function completedMessages(folderId: string, unitId: string, tag: string): LhMessage[] {
	return [...coveredMessages(tag), ...makeUnitCompletePair(tag, folderId, unitId, `Learned ${unitId}`)];
}

function makeFolder(id: string, name: string, topic: TopicMeta): SourceFolder & { topic: TopicMeta } {
	return {
		id,
		name,
		parentId: null,
		createdAt: "2026-12-01T00:00:00.000Z",
		topic,
	};
}

function writeChatJson(record: ChatRecord): string {
	fs.mkdirSync(CHATS_DIR, { recursive: true });
	const file = path.join(CHATS_DIR, `${record.id}.json`);
	const tmp = `${file}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify({ ...record, version: 2 }, null, "\t"));
	fs.renameSync(tmp, file);
	return file;
}

function makeRecord(overrides: Partial<ChatRecord> & { id: string }): ChatRecord {
	return {
		title: overrides.id,
		createdAt: "2026-12-10T10:00:00.000Z",
		updatedAt: "2026-12-10T10:00:00.000Z",
		messages: [],
		version: 2,
		...overrides,
	};
}

async function trackReads<T>(match: string, fn: () => T | Promise<T>): Promise<{ result: T; files: string[] }> {
	const real = fs.readFileSync;
	const files: string[] = [];
	(fs as { readFileSync: unknown }).readFileSync = function (p: unknown, ...rest: unknown[]) {
		if (String(p).includes(match)) files.push(String(p));
		return (real as (...a: unknown[]) => unknown)(p, ...rest);
	};
	syncBuiltinESMExports();
	try {
		return { result: await fn(), files };
	} finally {
		(fs as { readFileSync: unknown }).readFileSync = real;
		syncBuiltinESMExports();
	}
}

async function failFirstRead<T>(match: string, fn: () => T | Promise<T>): Promise<T> {
	const real = fs.readFileSync;
	let failed = false;
	(fs as { readFileSync: unknown }).readFileSync = function (p: unknown, ...rest: unknown[]) {
		if (!failed && String(p).includes(match)) {
			failed = true;
			throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
		}
		return (real as (...a: unknown[]) => unknown)(p, ...rest);
	};
	syncBuiltinESMExports();
	try {
		return await fn();
	} finally {
		(fs as { readFileSync: unknown }).readFileSync = real;
		syncBuiltinESMExports();
	}
}

function fakeStore(records: Record<string, ChatRecord | null>, extraSummaries: ChatSummary[] = []): ChatStore {
	const list = (): ChatSummary[] => {
		const out: ChatSummary[] = [];
		for (const rec of Object.values(records)) {
			if (!rec) continue;
			out.push({
				id: rec.id,
				title: rec.title,
				createdAt: rec.createdAt,
				updatedAt: rec.updatedAt,
				kind: rec.kind ?? "teach",
				messageCount: rec.messages.length,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				...(rec.topicLink?.folderId ? { topicFolderId: rec.topicLink.folderId } : {}),
				...(rec.topicLink?.unitId ? { topicUnitId: rec.topicLink.unitId } : {}),
				...(rec.topicLink?.order !== undefined ? { topicOrder: rec.topicLink.order } : {}),
			});
		}
		return [...out, ...extraSummaries];
	};
	return {
		createChat: () => { throw new Error("unused"); },
		getChat: (id) => (Object.hasOwn(records, id) ? records[id]! : null),
		saveAntigravityResume: () => {},
		listChats: list,
		saveMessages: () => {},
		saveImageSnapshot: () => {},
		saveTree: () => {},
		appendTurnUsage: () => {},
		appendExtractionUsage: () => {},
		saveSettings: () => {},
		renameChat: () => { throw new Error("unused"); },
		deleteChat: () => false,
		updateSideChats: () => null,
		getSideAntigravityResume: () => undefined,
		saveSideAntigravityResume: () => {},
	};
}

describe("resolveTopicView — protocol 3 derivation", () => {
	it("blocks a second launch when only a linked summary can be read", () => {
		const now = new Date().toISOString();
		const folder = {
			id: "folder", name: "Lesson", createdAt: now, parentId: null,
			topic: { tree: createTree([{ id: "a", title: "A" }], []), completedUnitIds: [], unitSessions: {}, updatedAt: now },
		};
		const store = fakeStore({}, [{
			id: "chat_1", kind: "teach", phase: "teach", createdAt: now, updatedAt: now, title: "First",
			pendingQuestion: false, pendingProblem: false, messageCount: 5, topicFolderId: folder.id, topicUnitId: "a",
		}]);
		const view = resolveTopicView(folder, store)!;
		assert.deepEqual(view.unavailable, ["a"]);
		assert.deepEqual(view.linkedChatIds, []);
		assert.equal(topicNavigation(view.folder.topic, null, view.states, view.unavailable).recommended, undefined);
	});

	const master = createTree(
		[
			{ id: "a", title: "A" },
			{ id: "b", title: "B" },
			{ id: "c", title: "C" },
			{ id: "d", title: "D" },
			{ id: "e", title: "E" },
		],
		[
			{ from: "a", to: "b" },
			{ from: "a", to: "c" },
			{ from: "b", to: "d" },
			{ from: "c", to: "e" },
		],
	);

	it("returns null when folder has no topic", () => {
		const plain: SourceFolder = { id: "plain", name: "Notes", parentId: null, createdAt: "2026-12-01T00:00:00.000Z" };
		assert.equal(resolveTopicView(plain, fakeStore({})), null);
	});

	it("preserves simultaneous completions and folder renames without double-counting", () => {
		const records: Record<string, ChatRecord> = {
			chat_a: makeRecord({ id: "chat_a", tree: SINGLE_STEP_TREE, messages: completedMessages("f_sim", "a", "a"), topicLink: { folderId: "f_sim", unitId: "a", order: 1 } }),
			chat_b: makeRecord({ id: "chat_b", tree: SINGLE_STEP_TREE, messages: completedMessages("f_sim", "b", "b"), topicLink: { folderId: "f_sim", unitId: "b", order: 2 } }),
			chat_c: makeRecord({ id: "chat_c", tree: SINGLE_STEP_TREE, messages: completedMessages("f_sim", "c", "c"), topicLink: { folderId: "f_sim", unitId: "c", order: 3 } }),
		};
		// Folder rename overwrote B's completion flag; only A and C remained on the folder.
		const folder = makeFolder("f_sim", "Renamed Topic", {
			tree: master,
			unitSessions: { a: "chat_a", b: "chat_b", c: "chat_c" },
			completedUnitIds: ["a", "c"],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const view = resolveTopicView(folder, fakeStore(records))!;
		assert.equal(view.folder.name, "Renamed Topic");
		assert.deepEqual(view.folder.topic.completedUnitIds, ["a", "b", "c"]);
		assert.deepEqual(view.states, { a: "complete", b: "complete", c: "complete", d: "upcoming", e: "upcoming" });
		assert.deepEqual(view.unavailable, []);

		const nav = topicNavigation(view.folder.topic, "b", view.states, view.unavailable);
		assert.equal(nav.recommended?.unitId, "d");
		assert.deepEqual(nav.alternatives.map((x) => x.unitId), ["e"]);
	});

	it("discovers concurrent distinct branch launches (D and E) missing from folder unitSessions", () => {
		const records: Record<string, ChatRecord> = {
			chat_a: makeRecord({ id: "chat_a", tree: SINGLE_STEP_TREE, messages: completedMessages("f_branch", "a", "a"), topicLink: { folderId: "f_branch", unitId: "a" } }),
			chat_b: makeRecord({ id: "chat_b", tree: SINGLE_STEP_TREE, messages: completedMessages("f_branch", "b", "b"), topicLink: { folderId: "f_branch", unitId: "b" } }),
			chat_c: makeRecord({ id: "chat_c", tree: SINGLE_STEP_TREE, messages: completedMessages("f_branch", "c", "c"), topicLink: { folderId: "f_branch", unitId: "c" } }),
			chat_d: makeRecord({ id: "chat_d", messages: buildTopicSeedMessages({ assessment: SAFE_ASSESSMENT }), topicLink: { folderId: "f_branch", unitId: "d" } }),
			chat_e: makeRecord({ id: "chat_e", messages: buildTopicSeedMessages({ assessment: SAFE_ASSESSMENT }), topicLink: { folderId: "f_branch", unitId: "e" } }),
		};
		// Map only kept D after concurrent write; E was dropped from unitSessions.
		const folder = makeFolder("f_branch", "Branches", {
			tree: master,
			unitSessions: { a: "chat_a", b: "chat_b", c: "chat_c", d: "chat_d" },
			completedUnitIds: ["a", "b", "c"],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const view = resolveTopicView(folder, fakeStore(records))!;
		assert.deepEqual(view.folder.topic.unitSessions, {
			a: "chat_a",
			b: "chat_b",
			c: "chat_c",
			d: "chat_d",
			e: "chat_e",
		});
		assert.equal(view.states.d, "upcoming");
		assert.equal(view.states.e, "upcoming");
		assert.equal(Object.keys(records).length, 5);
	});

	it("resolves competing chats for the same unit: work over seed, then valid map assignment, then createdAt/id tie-break, without merging transcripts", () => {
		// 1. Work beats untouched seed even when the untouched seed is currently mapped.
		const seedD = makeRecord({
			id: "chat_d_seed",
			createdAt: "2026-12-10T09:00:00.000Z",
			messages: buildTopicSeedMessages({ assessment: SAFE_ASSESSMENT }),
			topicLink: { folderId: "f_comp", unitId: "d" },
		});
		const workD = makeRecord({
			id: "chat_d_work",
			createdAt: "2026-12-10T10:00:00.000Z",
			tree: SINGLE_STEP_TREE,
			messages: coveredMessages("d_work"),
			topicLink: { folderId: "f_comp", unitId: "d" },
		});
		const folder1 = makeFolder("f_comp", "Comp", {
			tree: master,
			unitSessions: { d: "chat_d_seed" },
			completedUnitIds: [],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const view1 = resolveTopicView(folder1, fakeStore({ chat_d_seed: seedD, chat_d_work: workD }))!;
		assert.equal(view1.folder.topic.unitSessions.d, "chat_d_work");
		assert.equal(view1.states.d, "covered");
		assert.deepEqual(view1.folder.topic.completedUnitIds, []);

		// 2. Both have work: valid current map assignment wins, and the losing chat's completion is NOT merged onto it.
		const completeD = makeRecord({
			id: "chat_d_complete",
			createdAt: "2026-12-10T08:00:00.000Z",
			tree: SINGLE_STEP_TREE,
			messages: completedMessages("f_comp", "d", "d_comp"),
			topicLink: { folderId: "f_comp", unitId: "d" },
		});
		const folder2 = makeFolder("f_comp", "Comp", {
			tree: master,
			unitSessions: { d: "chat_d_work" },
			completedUnitIds: [],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const store2 = fakeStore({ chat_d_work: workD, chat_d_complete: completeD });
		const view2 = resolveTopicView(folder2, store2)!;
		assert.equal(view2.folder.topic.unitSessions.d, "chat_d_work");
		assert.equal(view2.states.d, "covered");
		assert.deepEqual(view2.folder.topic.completedUnitIds, []);
		assert.ok(store2.getChat("chat_d_complete"));
		assert.ok(store2.getChat("chat_d_work"));

		// 3. Neither is mapped: earlier createdAt wins; equal createdAt breaks by code-unit chatId.
		const earlier = makeRecord({
			id: "chat_d_z",
			createdAt: "2026-12-10T07:00:00.000Z",
			tree: SINGLE_STEP_TREE,
			messages: coveredMessages("d_z"),
			topicLink: { folderId: "f_comp", unitId: "d" },
		});
		const later = makeRecord({
			id: "chat_d_a",
			createdAt: "2026-12-10T09:00:00.000Z",
			tree: SINGLE_STEP_TREE,
			messages: coveredMessages("d_a"),
			topicLink: { folderId: "f_comp", unitId: "d" },
		});
		const folder3 = makeFolder("f_comp", "Comp", {
			tree: master,
			unitSessions: {},
			completedUnitIds: [],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		assert.equal(
			resolveTopicView(folder3, fakeStore({ chat_d_a: later, chat_d_z: earlier }))!.folder.topic.unitSessions.d,
			"chat_d_z",
		);
		const tiedZ = { ...earlier, createdAt: "2026-12-10T08:00:00.000Z" };
		const tiedA = { ...later, createdAt: "2026-12-10T08:00:00.000Z" };
		assert.equal(
			resolveTopicView(folder3, fakeStore({ chat_d_z: tiedZ, chat_d_a: tiedA }))!.folder.topic.unitSessions.d,
			"chat_d_a",
		);
	});

	it("recognizes valid split predecessors and rejects invalid or reopened predecessors", () => {
		const splitTree = createTree(
			[
				{ id: "u1", title: "Part 1" },
				{ id: "u1-part-2", title: "Part 2" },
				{ id: "u2", title: "Next" },
			],
			[
				{ from: "u1", to: "u1-part-2" },
				{ from: "u1-part-2", to: "u2" },
			],
		);
		const part1Clean = makeRecord({
			id: "chat_p1",
			tree: SINGLE_STEP_TREE,
			messages: coveredMessages("p1"),
			topicLink: { folderId: "f_split", unitId: "u1" },
		});
		const part2Valid = makeRecord({
			id: "chat_p2",
			messages: buildTopicSeedMessages({ assessment: SAFE_ASSESSMENT, splitPlanTree: SINGLE_STEP_TREE }),
			topicLink: {
				folderId: "f_split",
				unitId: "u1-part-2",
				spawnMode: "split",
				previousChatId: "chat_p1",
			},
		});
		const folderLostFlag = makeFolder("f_split", "Split", {
			tree: splitTree,
			unitSessions: { u1: "chat_p1" }, // even if u1-part-2 was dropped from unitSessions and u1 from completedUnitIds
			completedUnitIds: [],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const view = resolveTopicView(folderLostFlag, fakeStore({ chat_p1: part1Clean, chat_p2: part2Valid }))!;
		assert.deepEqual(view.folder.topic.completedUnitIds, ["u1"]);
		assert.equal(view.states.u1, "complete");
		assert.equal(view.folder.topic.unitSessions["u1-part-2"], "chat_p2");

		// Contrary evidence: open check in predecessor reopens u1 even with valid split child.
		const part1OpenQ = makeRecord({
			id: "chat_p1",
			tree: SINGLE_STEP_TREE,
			messages: [...coveredMessages("p1"), makeAssistantQuiz("aq_open", "q_open", "s1", "Wait?")],
			topicLink: { folderId: "f_split", unitId: "u1" },
		});
		const viewOpenQ = resolveTopicView(folderLostFlag, fakeStore({ chat_p1: part1OpenQ, chat_p2: part2Valid }))!;
		assert.deepEqual(viewOpenQ.folder.topic.completedUnitIds, []);
		assert.equal(viewOpenQ.states.u1, "in-progress");

		// Contrary evidence: uncovered new step in predecessor reopens u1.
		const part1Expanded = makeRecord({ ...part1Clean, tree: TWO_STEP_TREE });
		const viewExpanded = resolveTopicView(folderLostFlag, fakeStore({ chat_p1: part1Expanded, chat_p2: part2Valid }))!;
		assert.deepEqual(viewExpanded.folder.topic.completedUnitIds, []);
		assert.equal(viewExpanded.states.u1, "in-progress");

		// Non-split spawnMode, wrong previousChatId, wrong folder, or missing edge do NOT complete u1.
		const badChildren: ChatRecord[] = [
			{ ...part2Valid, topicLink: { ...part2Valid.topicLink, spawnMode: "unit" } },
			{ ...part2Valid, topicLink: { ...part2Valid.topicLink, previousChatId: "chat_other" } },
			{ ...part2Valid, topicLink: { ...part2Valid.topicLink, folderId: "other_folder" } },
			{ ...part2Valid, topicLink: { ...part2Valid.topicLink, unitId: "u2" } }, // no direct edge u1 -> u2
		];
		for (const bad of badChildren) {
			const v = resolveTopicView(folderLostFlag, fakeStore({ chat_p1: part1Clean, chat_p2: bad }))!;
			assert.deepEqual(v.folder.topic.completedUnitIds, [], JSON.stringify(bad.topicLink));
			assert.equal(v.states.u1, "covered");
		}
	});

	it("applies conservative compatibility for legacy completion flags and catches plan revisions", () => {
		const tree = createTree([{ id: "a", title: "A" }], []);
		const folder = makeFolder("f_leg", "Legacy", {
			tree,
			unitSessions: { a: "chat_a" },
			completedUnitIds: ["a"],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});

		// Compatible legacy flag: real plan, all covered, no open Q, no topic_unit_complete tool result -> preserved.
		const legacyOk = makeRecord({
			id: "chat_a",
			tree: SINGLE_STEP_TREE,
			messages: coveredMessages("leg"),
			topicLink: { folderId: "f_leg", unitId: "a" },
		});
		const viewOk = resolveTopicView(folder, fakeStore({ chat_a: legacyOk }))!;
		assert.deepEqual(viewOk.folder.topic.completedUnitIds, ["a"]);
		assert.equal(viewOk.states.a, "complete");

		// Without legacy flag and without tool result, stays "covered" (not "complete").
		const folderUnflagged = makeFolder("f_leg", "Legacy", {
			tree,
			unitSessions: { a: "chat_a" },
			completedUnitIds: [],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const viewUnflagged = resolveTopicView(folderUnflagged, fakeStore({ chat_a: legacyOk }))!;
		assert.deepEqual(viewUnflagged.folder.topic.completedUnitIds, []);
		assert.equal(viewUnflagged.states.a, "covered");

		// Legacy flag with NO assigned chat and NO linked chat -> preserved conservatively.
		const folderNoChat = makeFolder("f_leg", "Legacy", {
			tree,
			unitSessions: {},
			completedUnitIds: ["a"],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const viewNoChat = resolveTopicView(folderNoChat, fakeStore({}))!;
		assert.deepEqual(viewNoChat.folder.topic.completedUnitIds, ["a"]);
		assert.equal(viewNoChat.states.a, "complete");

		// Contrary evidence: planless chat, untouched seed, new unassessed step, open question.
		const contraryCases: Array<[string, ChatRecord]> = [
			["planless", makeRecord({ id: "chat_a", messages: [newUserMessage("hi"), makeAssistantText("a1", "hello")], topicLink: { folderId: "f_leg", unitId: "a" } })],
			["seed-only", makeRecord({ id: "chat_a", tree: SINGLE_STEP_TREE, messages: buildTopicSeedMessages({ assessment: SAFE_ASSESSMENT }), topicLink: { folderId: "f_leg", unitId: "a" } })],
			["new-step", makeRecord({ id: "chat_a", tree: TWO_STEP_TREE, messages: coveredMessages("leg"), topicLink: { folderId: "f_leg", unitId: "a" } })],
			["open-check", makeRecord({ id: "chat_a", tree: SINGLE_STEP_TREE, messages: [...coveredMessages("leg"), makeAssistantQuiz("aq2", "q2", "s1", "One more?")], topicLink: { folderId: "f_leg", unitId: "a" } })],
		];
		for (const [label, rec] of contraryCases) {
			const v = resolveTopicView(folder, fakeStore({ chat_a: rec }))!;
			assert.deepEqual(v.folder.topic.completedUnitIds, [], label);
			assert.notEqual(v.states.a, "complete", label);
		}

		// Subsequent successful plan_init after topic_unit_complete supersedes legacy flag even if all steps stay covered.
		const replanned = makeRecord({
			id: "chat_a",
			tree: SINGLE_STEP_TREE,
			messages: [...completedMessages("f_leg", "a", "rep"), ...makePlanInitPair("after_done", true)],
			topicLink: { folderId: "f_leg", unitId: "a" },
		});
		const viewReplanned = resolveTopicView(folder, fakeStore({ chat_a: replanned }))!;
		assert.deepEqual(viewReplanned.folder.topic.completedUnitIds, []);
		assert.equal(viewReplanned.states.a, "covered");

		// Failed plan_init after topic_unit_complete does NOT invalidate completion.
		const failedReplan = makeRecord({
			id: "chat_a",
			tree: SINGLE_STEP_TREE,
			messages: [...completedMessages("f_leg", "a", "frep"), ...makePlanInitPair("bad_after", false)],
			topicLink: { folderId: "f_leg", unitId: "a" },
		});
		const viewFailedReplan = resolveTopicView(folder, fakeStore({ chat_a: failedReplan }))!;
		assert.deepEqual(viewFailedReplan.folder.topic.completedUnitIds, ["a"]);
		assert.equal(viewFailedReplan.states.a, "complete");
	});

	it("keeps an unavailable assigned file unknown and blocked without inferring deletion", () => {
		const folder = makeFolder("f_unavail", "Unavail", {
			tree: master,
			unitSessions: { a: "chat_a", b: "chat_b_missing" },
			completedUnitIds: ["a", "b"],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const chatA = makeRecord({
			id: "chat_a",
			tree: SINGLE_STEP_TREE,
			messages: completedMessages("f_unavail", "a", "ua"),
			topicLink: { folderId: "f_unavail", unitId: "a" },
		});
		// Even if a competing chat claims B, keep B unavailable until the assigned file is readable again.
		const competingB = makeRecord({
			id: "chat_b_other",
			tree: SINGLE_STEP_TREE,
			messages: completedMessages("f_unavail", "b", "ub"),
			topicLink: { folderId: "f_unavail", unitId: "b" },
		});
		const view = resolveTopicView(folder, fakeStore({ chat_a: chatA, chat_b_other: competingB }))!;
		assert.equal(view.folder.topic.unitSessions.b, "chat_b_missing");
		assert.deepEqual(view.unavailable, ["b"]);
		assert.deepEqual(view.folder.topic.completedUnitIds, ["a"]);
		assert.equal(Object.hasOwn(view.states, "b"), false);

		const nav = topicNavigation(view.folder.topic, "a", view.states, view.unavailable);
		const choiceB = nav.choices.find((c) => c.unitId === "b")!;
		const choiceD = nav.choices.find((c) => c.unitId === "d")!;
		assert.equal(choiceB.unavailable, true);
		assert.notEqual(choiceB.state, "complete");
		assert.deepEqual(choiceD.missing, ["B"]);
		assert.equal(nav.recommended?.unitId, "c");
		assert.deepEqual(nav.alternatives, []);
	});

	it("ignores removed units, mismatches, practice chats, and protects inherited object keys", () => {
		const protoTree = createTree(
			[
				{ id: "__proto__", title: "Proto Unit" },
				{ id: "constructor", title: "Constructor Unit" },
				{ id: "toString", title: "ToString Unit" },
			],
			[{ from: "__proto__", to: "constructor" }],
		);
		const unitSessions = Object.fromEntries([
			["__proto__", "chat_proto"],
			["removed_unit", "chat_removed"],
			["constructor", "chat_wrong_unit"],
		]);
		const folder = makeFolder("f_safe", "Safe", {
			tree: protoTree,
			unitSessions,
			completedUnitIds: ["removed_unit", "constructor"],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});

		const chatProto = makeRecord({
			id: "chat_proto",
			tree: SINGLE_STEP_TREE,
			messages: completedMessages("f_safe", "__proto__", "proto"),
			topicLink: { folderId: "f_safe", unitId: "__proto__" },
		});
		const chatWrongUnit = makeRecord({
			id: "chat_wrong_unit",
			tree: SINGLE_STEP_TREE,
			messages: completedMessages("f_safe", "toString", "wrong"),
			topicLink: { folderId: "f_safe", unitId: "toString" },
		});
		const chatPractice = makeRecord({
			id: "chat_practice",
			kind: "practice",
			messages: [newUserMessage("practice")],
			topicLink: { folderId: "f_safe", unitId: "constructor" },
		});
		const store = fakeStore({
			chat_proto: chatProto,
			chat_wrong_unit: chatWrongUnit,
			chat_practice: chatPractice,
			// removed_unit must never even be read
			chat_removed: null,
		});
		const view = resolveTopicView(folder, store)!;
		assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
		assert.equal(Object.getPrototypeOf(view.folder.topic.unitSessions), Object.prototype);
		assert.equal(Object.getPrototypeOf(view.states), Object.prototype);
		assert.equal(Object.hasOwn(view.folder.topic.unitSessions, "__proto__"), true);
		assert.equal(view.folder.topic.unitSessions["__proto__"], "chat_proto");
		assert.equal(Object.hasOwn(view.folder.topic.unitSessions, "removed_unit"), false);
		assert.equal(Object.hasOwn(view.folder.topic.unitSessions, "constructor"), false);
		assert.equal(view.folder.topic.unitSessions.toString, "chat_wrong_unit");
		assert.deepEqual(view.folder.topic.completedUnitIds, ["__proto__", "toString"]);
		assert.equal(view.states["__proto__"], "complete");
		assert.equal(view.states.constructor, "upcoming");
		assert.equal(view.states.toString, "complete");
		assert.deepEqual(view.unavailable, []);
	});

	it("returns a safe cloned folder with zero derived fields and supports known overriding stale summaries", () => {
		const tree = createTree(
			[
				{ id: "a", title: "A" },
				{ id: "b", title: "B" },
			],
			[{ from: "a", to: "b" }],
		);
		const folder: SourceFolder = {
			...makeFolder("f_clone", "Clone", {
				tree,
				unitSessions: { a: "chat_a" },
				completedUnitIds: [],
				updatedAt: "2026-12-10T12:00:00.000Z",
			}),
			extraDerived: "should-strip",
		} as SourceFolder;

		let readCount = 0;
		const store = fakeStore({});
		store.getChat = () => { readCount++; return null; };

		const knownA = makeRecord({
			id: "chat_a",
			tree: SINGLE_STEP_TREE,
			messages: completedMessages("f_clone", "a", "ca"),
			topicLink: { folderId: "f_clone", unitId: "a" },
		});
		const staleSummaries: ChatSummary[] = [
			{
				id: "chat_a",
				title: "A",
				createdAt: "2026-12-10T10:00:00.000Z",
				updatedAt: "2026-12-10T10:00:00.000Z",
				kind: "teach",
				messageCount: 1,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				topicFolderId: "f_clone",
				topicUnitId: "b", // stale unit in summary; known says "a"
			},
		];

		const view = resolveTopicView(folder, store, knownA, staleSummaries)!;
		assert.equal(readCount, 0, "known record avoids disk read");
		assert.deepEqual(view.folder.topic.unitSessions, { a: "chat_a" });
		assert.deepEqual(view.folder.topic.completedUnitIds, ["a"]);
		assert.deepEqual(Object.keys(view.folder).sort(), ["createdAt", "id", "name", "parentId", "topic"]);
		assert.deepEqual(Object.keys(view.folder.topic).sort(), ["completedUnitIds", "tree", "unitSessions", "updatedAt"]);

		// Mutating returned view does not mutate input folder or known record.
		view.folder.name = "Mutated";
		const mutatedSessions: Record<string, string> = view.folder.topic.unitSessions;
		mutatedSessions.b = "chat_x";
		view.folder.topic.completedUnitIds.push("b");
		view.states.b = "complete";
		view.unavailable.push("b");
		assert.equal(folder.name, "Clone");
		assert.deepEqual(folder.topic!.unitSessions, { a: "chat_a" });
		assert.deepEqual(folder.topic!.completedUnitIds, []);
	});

	it("deriveTopicView handles invalid ids and deduplicates duplicate candidate chatIds", () => {
		const folder = makeFolder("f_dedup", "Dedup", {
			tree: createTree([{ id: "u1", title: "U1" }], []),
			unitSessions: { u1: "chat_1" },
			completedUnitIds: [],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const rec = buildTopicLearningRecord(
			makeRecord({
				id: "chat_1",
				tree: SINGLE_STEP_TREE,
				messages: completedMessages("f_dedup", "u1", "d1"),
				topicLink: { folderId: "f_dedup", unitId: "u1" },
			}),
		);
		const view = deriveTopicView({
			folder,
			candidates: [{ record: rec }, { record: rec }],
			unavailableUnitIds: new Set(),
		});
		assert.deepEqual(view.folder.topic.unitSessions, { u1: "chat_1" });
		assert.deepEqual(view.folder.topic.completedUnitIds, ["u1"]);
		assert.equal(topicLearningRecord(chatStore, "../escape"), null);
	});
});

describe("bounded file-stamp learning cache in ChatStore + guardChatStore", () => {
	const wait = () => new Promise((resolve) => setTimeout(resolve, 5));

	it("warms cache during listChats() only for topic chats, avoids reads on warm resolveTopicView, and keeps public list payload unchanged", async () => {
		const nonTopic = chatStore.createChat("Ordinary lesson");
		chatStore.saveMessages(nonTopic.id, coveredMessages("nt"));
		const topicA = chatStore.createChat("1. Unit A");
		chatStore.saveTree(topicA.id, SINGLE_STEP_TREE);
		chatStore.saveMessages(topicA.id, completedMessages("f_cache", "a", "ta"));
		chatStore.saveTopicLink!(topicA.id, { folderId: "f_cache", unitId: "a", order: 1, handoffBrief: "SECRET_BRIEF" });
		const topicB = chatStore.createChat("2. Unit B");
		chatStore.saveTree(topicB.id, SINGLE_STEP_TREE);
		chatStore.saveMessages(topicB.id, coveredMessages("tb"));
		chatStore.saveTopicLink!(topicB.id, { folderId: "f_cache", unitId: "b", order: 2 });
		const otherTopic = chatStore.createChat("1. Other topic");
		chatStore.saveTree(otherTopic.id, SINGLE_STEP_TREE);
		chatStore.saveMessages(otherTopic.id, coveredMessages("ot"));
		chatStore.saveTopicLink!(otherTopic.id, { folderId: "f_other", unitId: "x", order: 1 });

		// Single listChats() call summarizes changed files and populates learning cache for topic chats.
		const summaries = chatStore.listChats();
		const rowA = summaries.find((s) => s.id === topicA.id)! as unknown as Record<string, unknown>;
		assert.equal("topicLink" in rowA, false);
		assert.equal("topicLearning" in rowA, false);
		assert.equal(JSON.stringify(summaries).includes("SECRET_BRIEF"), false);

		const folder = makeFolder("f_cache", "Cache Topic", {
			tree: createTree(
				[
					{ id: "a", title: "A" },
					{ id: "b", title: "B" },
				],
				[{ from: "a", to: "b" }],
			),
			unitSessions: { a: topicA.id, b: topicB.id },
			completedUnitIds: [],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});

		const warm = await trackReads(`${path.sep}chats${path.sep}`, () =>
			resolveTopicView(folder, chatStore, undefined, summaries),
		);
		assert.deepEqual(warm.files, [], "warm resolveTopicView performs zero chat file reads");
		assert.deepEqual(warm.result!.folder.topic.completedUnitIds, ["a"]);
		assert.equal(warm.result!.states.b, "covered");

		// Mutating the returned learning record never corrupts the cached copy.
		const rec1 = topicLearningRecord(chatStore, topicA.id)!;
		rec1.title = "TAMPERED";
		rec1.checkedKnowledge.push({ chatId: "x", text: "fake", kind: "checked" });
		const rec2 = topicLearningRecord(chatStore, topicA.id)!;
		assert.notEqual(rec2.title, "TAMPERED");
		assert.equal(rec2.checkedKnowledge.some((k) => k.text === "fake"), false);

		// Warm listChats() with projectMessages must NOT poison the cache with dynamic projections.
		const uncachedBefore = topicLearningRecord(chatStore, topicB.id)!;
		chatStore.listChats(() => []);
		const afterProjected = await trackReads(`${path.sep}chats${path.sep}`, () =>
			topicLearningRecord(chatStore, topicB.id),
		);
		assert.deepEqual(afterProjected.files, []);
		assert.deepEqual(afterProjected.result, uncachedBefore);

		// Non-topic chat stays uncached by listChats(); explicit query reads only that file.
		const nonTopicRead = await trackReads(`${path.sep}chats${path.sep}`, () =>
			topicLearningRecord(chatStore, nonTopic.id),
		);
		assert.deepEqual(nonTopicRead.files, [path.join(CHATS_DIR, `${nonTopic.id}.json`)]);
	});

	it("invalidates cache on saveMessages, saveTree, renameChat, saveTopicLink, deleteChat, external sync replacement, and failed reads", async () => {
		const chat = chatStore.createChat("1. Mutable");
		chatStore.saveTree(chat.id, SINGLE_STEP_TREE);
		chatStore.saveMessages(chat.id, completedMessages("f_inv", "a", "inv1"));
		chatStore.saveTopicLink!(chat.id, { folderId: "f_inv", unitId: "a", order: 1 });
		assert.equal(topicLearningRecord(chatStore, chat.id)!.completed, true);

		// saveTree (plan revision adds unassessed step)
		await wait();
		chatStore.saveTree(chat.id, TWO_STEP_TREE);
		assert.equal(topicLearningRecord(chatStore, chat.id)!.completed, false);
		assert.equal(topicLearningRecord(chatStore, chat.id)!.allCovered, false);

		// saveMessages (open check)
		await wait();
		chatStore.saveTree(chat.id, SINGLE_STEP_TREE);
		chatStore.saveMessages(chat.id, [...completedMessages("f_inv", "a", "inv2"), makeAssistantQuiz("aq_inv", "q_inv", "s1", "Open?")]);
		assert.equal(topicLearningRecord(chatStore, chat.id)!.hasOpenQuestion, true);

		// renameChat
		await wait();
		chatStore.renameChat(chat.id, "1. Renamed");
		assert.equal(topicLearningRecord(chatStore, chat.id)!.title, "1. Renamed");

		// saveTopicLink
		await wait();
		chatStore.saveTopicLink!(chat.id, { folderId: "f_inv", unitId: "b", order: 2 });
		assert.equal(topicLearningRecord(chatStore, chat.id)!.unitId, "b");

		// External atomic replacement (Cloud Sync arrival)
		await wait();
		const external = chatStore.getChat(chat.id)!;
		external.title = "1. Synced From Server";
		external.messages = completedMessages("f_inv", "b", "inv3");
		writeChatJson(external);
		const syncedRec = topicLearningRecord(chatStore, chat.id)!;
		assert.equal(syncedRec.title, "1. Synced From Server");
		assert.equal(syncedRec.completed, true);

		// Transient EBUSY failure is never cached; next call succeeds with unchanged stat.
		await wait();
		chatStore.renameChat(chat.id, "1. After EBUSY");
		const file = path.join(CHATS_DIR, `${chat.id}.json`);
		const stBefore = fs.statSync(file);
		const during = await failFirstRead(`${chat.id}.json`, () => topicLearningRecord(chatStore, chat.id));
		assert.equal(during, null);
		const stAfter = fs.statSync(file);
		assert.equal(stAfter.ino, stBefore.ino);
		assert.equal(stAfter.mtimeMs, stBefore.mtimeMs);
		assert.equal(topicLearningRecord(chatStore, chat.id)!.title, "1. After EBUSY");

		// Corrupt JSON and future schema version read as null (unavailable) without caching failures.
		const badFolder = makeFolder("f_inv", "Inv", {
			tree: createTree([{ id: "b", title: "B" }], []),
			unitSessions: { b: chat.id },
			completedUnitIds: ["b"],
			updatedAt: "2026-12-10T12:00:00.000Z",
		});
		const savedGood = fs.readFileSync(file, "utf-8");
		fs.writeFileSync(`${file}.tmp`, "{ not valid json");
		fs.renameSync(`${file}.tmp`, file);
		const corruptView = resolveTopicView(badFolder, chatStore, undefined, [])!;
		assert.deepEqual(corruptView.unavailable, ["b"]);
		assert.deepEqual(corruptView.folder.topic.completedUnitIds, []);

		fs.writeFileSync(`${file}.tmp`, JSON.stringify({ id: chat.id, title: "Future", createdAt: "x", updatedAt: "x", messages: [], version: 99 }));
		fs.renameSync(`${file}.tmp`, file);
		const futureView = resolveTopicView(badFolder, chatStore, undefined, [])!;
		assert.deepEqual(futureView.unavailable, ["b"]);

		fs.writeFileSync(`${file}.tmp`, savedGood);
		fs.renameSync(`${file}.tmp`, file);
		assert.equal(resolveTopicView(badFolder, chatStore, undefined, [])!.states.b, "complete");

		// deleteChat immediately invalidates cache.
		assert.equal(chatStore.deleteChat(chat.id), true);
		assert.equal(topicLearningRecord(chatStore, chat.id), null);
	});

	it("bounds the cache via LRU eviction while keeping most-recently-used entries warm", async () => {
		const ids: string[] = [];
		for (let i = 0; i < 270; i++) {
			const id = `chat_lru_${i}`;
			ids.push(id);
			writeChatJson(
				makeRecord({
					id,
					title: `Unit ${i}`,
					tree: SINGLE_STEP_TREE,
					messages: coveredMessages(`lru_${i}`),
					topicLink: { folderId: "f_lru", unitId: `u_${i}` },
				}),
			);
		}
		// Touch oldest through newest sequentially via topicLearningRecord to establish deterministic LRU order.
		for (const id of ids) {
			assert.ok(topicLearningRecord(chatStore, id));
		}
		const oldestRead = await trackReads(`${path.sep}chats${path.sep}`, () =>
			topicLearningRecord(chatStore, ids[0]!),
		);
		assert.equal(oldestRead.files.length, 1, "LRU entry was evicted and re-read from disk");

		const newestRead = await trackReads(`${path.sep}chats${path.sep}`, () =>
			topicLearningRecord(chatStore, ids[ids.length - 1]!),
		);
		assert.deepEqual(newestRead.files, [], "MRU entry stayed warm in cache");
	});

	it("guardChatStore passes getTopicLearningEntry through for held-elsewhere sessions and falls back when inner omits it", () => {
		const rec = chatStore.createChat("Guarded topic");
		chatStore.saveTree(rec.id, SINGLE_STEP_TREE);
		chatStore.saveMessages(rec.id, completedMessages("f_guard", "a", "g1"));
		chatStore.saveTopicLink!(rec.id, { folderId: "f_guard", unitId: "a", order: 1 });

		const guarded = guardChatStore(chatStore, () => false);
		const entry = guarded.getTopicLearningEntry!(rec.id)!;
		assert.equal(entry.record.completed, true);
		assert.equal(entry.record.unitId, "a");

		const minimalInner = fakeStore({ [rec.id]: chatStore.getChat(rec.id) });
		const guardedFallback = guardChatStore(minimalInner, () => false);
		const fallbackEntry = guardedFallback.getTopicLearningEntry!(rec.id)!;
		assert.equal(fallbackEntry.record.completed, true);
		assert.equal(guardedFallback.getTopicLearningEntry!("missing_id"), null);
	});
});
