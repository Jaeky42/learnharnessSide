import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { Value } from "typebox/value";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-sync-compat-"));
process.env.LH_DATA_DIR = path.join(TMP, "data");
process.env.LH_AUTH_FILE = path.join(TMP, "secrets", "auth.json");
fs.mkdirSync(path.dirname(process.env.LH_AUTH_FILE), { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}", { mode: 0o600 });

const {
	buildTopicSeedMessages,
	createTree,
	CURRENT_CHAT_VERSION,
	hasProbeDone,
	INTERRUPTED_TEXT,
	nativeInputCause,
	needsContinuation,
	probeHandoffOwed,
	newCompactionMarker,
	newUserMessage,
	parseSourceOrganization,
	phaseAt3,
	phaseAt3Lh,
	probeDoneInputSchema,
	projectView,
	reconstructRequestCause,
	subscribe,
	toLlmMessages,
} = await import("../src/core/index.ts");
const maps = await import("../src/core/sync/maps.ts");
const { SYNC_PROTOCOL_VERSION } = await import("../src/core/sync/protocol.ts");
const { checkBundle } = await import("../src/core/sync/sessions.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { guardChatStore } = await import("../src/server/sync/guarded-stores.ts");

import type {
	ChatTopicLink,
	PlanTree,
	ProbeAssessment,
	SourceFolder,
	SourceOrganization,
	TopicMeta,
} from "../src/core/index.ts";

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

describe("Cloud Sync v3 & ChatStore compatibility for multi-session Topics", () => {
	const sampleTree: PlanTree = createTree(
		[
			{ id: "foundations", title: "Foundations" },
			{ id: "dynamics", title: "Dynamics" },
		],
		[{ from: "foundations", to: "dynamics" }],
	);

	const sampleTopic: TopicMeta = {
		tree: sampleTree,
		unitSessions: { foundations: "chat_u1" },
		completedUnitIds: ["foundations"],
		updatedAt: "2026-12-10T12:00:00.000Z",
	};

	it("keeps SYNC_PROTOCOL_VERSION === 3 and CURRENT_CHAT_VERSION === 2", () => {
		assert.equal(SYNC_PROTOCOL_VERSION, 3);
		assert.equal(CURRENT_CHAT_VERSION, 2);
	});

	it("round-trips SourceFolder.topic through organizationItems -> checkMapChange -> withOrganizationItems and rejects malformed topic", () => {
		const topicFolder: SourceFolder = {
			id: "fold_topic_1",
			name: "Classical Mechanics",
			parentId: null,
			createdAt: "2026-12-10T10:00:00.000Z",
			topic: sampleTopic,
		};
		const org: SourceOrganization = {
			version: 1,
			folders: [topicFolder],
			placements: { chat_u1: { folderId: "fold_topic_1" } },
		};

		assert.deepEqual(parseSourceOrganization(structuredClone(org)), org);

		const items = maps.organizationItems(org);
		const checkedChanges = new Map<string, unknown>();
		for (const [key, value] of items) {
			const checked = maps.checkMapChange({ key, value: structuredClone(value), t: 1_700_000_000_000 });
			assert.notEqual(checked, null, `expected valid map change for ${key}`);
			checkedChanges.set(checked!.key, checked!.value);
		}

		const rebuilt = maps.withOrganizationItems({ version: 1, folders: [], placements: {} }, checkedChanges);
		assert.deepEqual(rebuilt, org);

		// Malformed topic payloads are rejected by both checkMapChange and parseSourceOrganization
		const badFolders = [
			{ ...topicFolder, topic: { ...sampleTopic, tree: { nodes: [], edges: [], version: 1 } } },
			{
				...topicFolder,
				topic: {
					...sampleTopic,
					tree: {
						nodes: [
							{ id: "a", title: "A" },
							{ id: "b", title: "B" },
						],
						edges: [
							{ from: "a", to: "b" },
							{ from: "b", to: "a" },
						],
						version: 1,
					},
				},
			},
			{ ...topicFolder, topic: { ...sampleTopic, unitSessions: { foundations: "" } } },
			{ ...topicFolder, topic: "not-an-object" },
		];
		for (const bad of badFolders) {
			assert.equal(maps.checkMapChange({ key: "f|fold_topic_1", value: bad, t: 100 }), null);
			assert.throws(() => parseSourceOrganization({ version: 1, folders: [bad], placements: {} }));
		}
	});

	it("persists ChatRecord.topicLink via saveTopicLink without leaking handoffBrief into listChats(), and preserves topicLink in checkBundle", () => {
		const chat = chatStore.createChat("1. Foundations");
		const m1 = newUserMessage("Let's begin");
		const comp = newCompactionMarker("Earlier summary", {
			firstKeptMessageId: m1.id,
			tokensBefore: 110_000,
			at: "2026-12-10T12:00:00.000Z",
		});
		chatStore.saveMessages(chat.id, [m1, comp]);
		const beforeUpdatedAt = chatStore.getChat(chat.id)!.updatedAt;

		const events: string[] = [];
		const unsub = subscribe((ev) => {
			if (ev.type === "chats-changed") events.push("chats-changed");
			if (ev.type === "record-changed" && ev.chatId === chat.id) events.push(`record-changed:${ev.chatId}`);
		});
		const link: ChatTopicLink = {
			folderId: "fold_topic_1",
			unitId: "foundations",
			order: 1,
			multiSession: true,
			handoffBrief: "SECRET_LARGE_HANDOFF_BRIEF_FOR_MODEL_ONLY",
			spawnMode: "unit",
			previousChatId: "chat_prev",
		};
		try {
			chatStore.saveTopicLink!(chat.id, link);
		} finally {
			unsub();
		}

		assert.deepEqual(events, ["chats-changed", `record-changed:${chat.id}`]);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(saved.version, CURRENT_CHAT_VERSION);
		assert.equal(saved.updatedAt, beforeUpdatedAt, "saveTopicLink must not bump updatedAt");
		assert.deepEqual(saved.topicLink, link);

		// Summary projection includes lightweight fields + compactionCount, and omits topicLink/handoffBrief
		const summary = chatStore.listChats().find((c) => c.id === chat.id)!;
		assert.equal(summary.topicFolderId, "fold_topic_1");
		assert.equal(summary.topicUnitId, "foundations");
		assert.equal(summary.topicOrder, 1);
		assert.equal(summary.compactionCount, 1);
		assert.equal("topicLink" in (summary as unknown as Record<string, unknown>), false);
		assert.equal(JSON.stringify(summary).includes("SECRET_LARGE_HANDOFF_BRIEF_FOR_MODEL_ONLY"), false);

		// Cloud Sync v3 checkBundle preserves full ChatRecord.topicLink at version 2
		const rawChatText = fs.readFileSync(path.join(process.env.LH_DATA_DIR!, "chats", `${chat.id}.json`), "utf-8");
		const bundle = checkBundle(chat.id, { chat: rawChatText, home: null, jobs: {} });
		assert.notEqual(bundle, null);
		const parsedBundleChat = JSON.parse(bundle!.chat) as { version: number; topicLink?: ChatTopicLink };
		assert.equal(parsedBundleChat.version, 2);
		assert.deepEqual(parsedBundleChat.topicLink, link);

		// Clearing topicLink deletes the key cleanly
		chatStore.saveTopicLink!(chat.id, undefined);
		const cleared = chatStore.getChat(chat.id)!;
		assert.equal("topicLink" in cleared, false);
		const clearedSummary = chatStore.listChats().find((c) => c.id === chat.id)!;
		assert.equal(clearedSummary.topicFolderId, undefined);
		assert.equal(clearedSummary.topicUnitId, undefined);
		assert.equal(clearedSummary.topicOrder, undefined);
	});

	it("guardChatStore drops saveTopicLink when lease is held elsewhere and forwards when held locally", () => {
		const calls: Array<{ id: string; link: ChatTopicLink | undefined }> = [];
		const baseRecord = chatStore.createChat("Guarded");
		const inner = {
			...chatStore,
			saveTopicLink(id: string, topicLink: ChatTopicLink | undefined) {
				calls.push({ id, link: topicLink });
			},
		};
		const guarded = guardChatStore(inner, (id) => id !== "chat_held_elsewhere");
		const warn = console.warn;
		console.warn = () => {};
		try {
			guarded.saveTopicLink!("chat_held_elsewhere", { folderId: "f1", unitId: "u1", order: 1 });
			assert.equal(calls.length, 0);
			guarded.saveTopicLink!(baseRecord.id, { folderId: "f1", unitId: "u2", order: 2 });
			assert.deepEqual(calls, [{ id: baseRecord.id, link: { folderId: "f1", unitId: "u2", order: 2 } }]);
		} finally {
			console.warn = warn;
		}
	});
});

describe("Official main-branch compatibility of buildTopicSeedMessages", () => {
	const assessment: ProbeAssessment = {
		strands: [
			{
				strand: "Topic progression & established landmarks",
				assessment: "Completed Unit 1 (Limits). Covered Squeeze Theorem.",
			},
			{
				strand: "Recent definitions, notation & learner check outcomes",
				assessment: "Learner answered epsilon-delta checks accurately.",
			},
		],
		summary: "Advancing to Unit 2 (Derivatives).",
	};

	const splitTree = createTree(
		[
			{ id: "chain-rule", title: "Chain Rule" },
			{ id: "implicit-diff", title: "Implicit Differentiation" },
		],
		[{ from: "chain-rule", to: "implicit-diff" }],
	);

	it("passes all native folds, request-cause checks, wire flattening, and projectView invariants for unit and split seeds", () => {
		const seedA = buildTopicSeedMessages({ assessment, nowMs: 1_700_000_000_000 });
		const seedB = buildTopicSeedMessages({ assessment, splitPlanTree: splitTree, nowMs: 1_700_000_001_000 });

		for (const [label, seed] of [
			["unit (seedA)", seedA],
			["split (seedB)", seedB],
		] as const) {
			// 1. Standard upstream roles and marker customTypes only
			for (const msg of seed) {
				assert.ok(["assistant", "toolResult", "custom"].includes(msg.role), `${label}: role ${msg.role}`);
				if (msg.role === "custom") {
					assert.equal(msg.customType, "plan-block", `${label}: customType`);
				}
			}

			// 2. probe_done arguments satisfy upstream TypeBox probeDoneInputSchema
			const firstAssistant = seed[0]!;
			assert.equal(firstAssistant.role, "assistant");
			const probeCall = firstAssistant.content.find((b) => b.type === "toolCall" && b.name === "probe_done");
			assert.ok(probeCall && probeCall.type === "toolCall");
			assert.equal(Value.Check(probeDoneInputSchema, probeCall.arguments), true, `${label}: probeDoneInputSchema`);

			// 3. Probe completion & no spurious auto-continuation on mount
			assert.equal(hasProbeDone(seed), true, `${label}: hasProbeDone`);
			assert.equal(needsContinuation(seed), false, `${label}: needsContinuation`);
			assert.equal(probeHandoffOwed(seed), false, `${label}: no automatic probe handoff`);

			// 4. Every seed message has a recognizable neutral nativeInputCause, and learner send reconstructs as foreground
			seed.forEach((m, idx) => {
				const cause = nativeInputCause(m, seed.slice(0, idx));
				assert.notEqual(cause, "unrecognizable", `${label}[${idx}] cause`);
				assert.equal(cause, "neutral", `${label}[${idx}] neutral cause`);
			});
			const userMsg = newUserMessage("Ready to start this unit!");
			assert.equal(reconstructRequestCause([...seed, userMsg]), "foreground", `${label}: reconstructRequestCause`);

			// 5. Phase is "plan" both natively and on the projected view
			assert.equal(phaseAt3Lh(seed), "plan", `${label}: phaseAt3Lh`);
			const view = projectView(seed);
			assert.ok(view.length >= 1, `${label}: projectView non-empty`);
			assert.equal(phaseAt3(view), "plan", `${label}: phaseAt3(projectView)`);

			// 6. Wire projection has zero synthesized INTERRUPTED_TEXT results
			const wire = toLlmMessages(seed);
			assert.equal(
				wire.some((m) => JSON.stringify(m).includes(INTERRUPTED_TEXT)),
				false,
				`${label}: no interrupted tool calls on wire`,
			);
		}

		// Split seed specifically splices the data-plan-block into the projected assistant group
		const splitView = projectView(seedB);
		assert.equal(splitView.length, 1);
		const planBlockPart = splitView[0]!.parts.find((p) => p.type === "data-plan-block");
		assert.ok(planBlockPart, "split seed splices data-plan-block into projected view");
	});

	it("rejects malformed chat.topicLink in checkBundle and duplicate edges in parseSourceOrganization", () => {
		const badChat = JSON.stringify({
			id: "chat_bad_link",
			title: "Bad link",
			createdAt: "2026-12-10T00:00:00.000Z",
			updatedAt: "2026-12-10T00:00:00.000Z",
			messages: [],
			version: CURRENT_CHAT_VERSION,
			topicLink: { order: -3, spawnMode: "invalid" },
		});
		assert.equal(checkBundle("chat_bad_link", { chat: badChat, home: null, jobs: {} }), null);

		assert.throws(() =>
			parseSourceOrganization({
				version: 1,
				folders: [
					{
						id: "f_dup",
						name: "Dup",
						parentId: null,
						createdAt: "2026-12-10T00:00:00.000Z",
						topic: {
							tree: {
								nodes: [
									{ id: "u1", title: "U1" },
									{ id: "u2", title: "U2" },
								],
								edges: [
									{ from: "u1", to: "u2" },
									{ from: "u1", to: "u2" },
								],
								version: 1,
							},
							unitSessions: {},
							completedUnitIds: [],
							updatedAt: "2026-12-10T00:00:00.000Z",
						},
					},
				],
				placements: {},
			}),
		);
	});
});
