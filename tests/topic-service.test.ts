/**
 * FORK (multi-session topics): isolated tests for topic-service invariants:
 * - Gated completion via `deriveTopicProgress` (real plan, checks + feedback,
 *   no open question, active assigned identity, effective progress, re-open on
 *   plan revision, held session refusal)
 * - Protected topic revisions (started/completed/unavailable unit IDs kept,
 *   no fallback to order[0], stale/missing link rejection, held siblings untouched,
 *   promotion preserved)
 * - Safe splits (idle, no open native/plugin question, `topicSplitPreview`,
 *   original full plan prediction carried into teacher brief only, learner-safe
 *   persisted handoff, standalone & repeated splits, exact write ordering with
 *   source `saveTree` LAST, partial failure phases, settings inheritance)
 * - Unit advancement (effective view resolution, unavailable/incompatible link
 *   refusal, `openingPrompt` on untouched seeds when idle only, no repeated
 *   source read for `flushTailExtraction`, Notes home wired after assignment)
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { fauxAssistantMessage, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import type {
	ChatRecord,
	ChatStore,
	ChatSummary,
	LhMessage,
	PlanTree,
	QuestionAnswerData,
	SourceOrganizationStore,
	TopicPlanToolDetails,
	TopicUnitCompleteDetails,
} from "../src/core/index.ts";
import { Type } from "typebox";
import { newCompactionMarker } from "../src/core/compaction.ts";
import { isSafeTopicAssessment } from "../src/core/topic-learning.ts";
import { isCurrentTopicAttempt, publicTopicRecord } from "../src/server/topic-context.ts";
import type { PluginQuestionAnswer, PluginQuestionSnapshot } from "../src/core/plugin-questions.ts";
import type { TopicNotesPort } from "../src/server/topic-notes.ts";

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-service-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");

const { stores } = await import("../src/server/stores.ts");
const {
	advanceTopicSession,
	buildTopicRuntimeInstruction,
	createTopicToolCoordinator,
	flushTailExtraction,
	TopicAdvanceError,
} = await import("../src/server/topic-service.ts");
const { createTree, phaseAt3Lh, topicSeedId } = await import("../src/core/index.ts");

after(() => {
	fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

let seq = 0;
function makeMemoryChatStore(): ChatStore {
	const records = new Map<string, ChatRecord>();
	const requireRec = (id: string): ChatRecord => {
		const rec = records.get(id);
		if (!rec) throw new Error(`Chat not found: ${id}`);
		return rec;
	};
	return {
		createChat: (title, kind) => {
			const now = new Date().toISOString();
			const rec: ChatRecord = {
				id: `chat_mem_${++seq}`,
				title,
				createdAt: now,
				updatedAt: now,
				messages: [],
				...(kind === "practice" ? { kind: "practice" } : {}),
			};
			records.set(rec.id, rec);
			return structuredClone(rec);
		},
		getChat: (id) => {
			const rec = records.get(id);
			return rec ? structuredClone(rec) : null;
		},
		saveAntigravityResume: () => {},
		listChats: () => {
			const out: ChatSummary[] = [];
			for (const rec of records.values()) {
				out.push({
					id: rec.id,
					title: rec.title,
					createdAt: rec.createdAt,
					updatedAt: rec.updatedAt,
					kind: rec.kind ?? "teach",
					messageCount: rec.messages.length,
					phase: phaseAt3Lh(rec.messages),
					pendingQuestion: false,
					pendingProblem: false,
					...(rec.topicLink?.folderId ? { topicFolderId: rec.topicLink.folderId } : {}),
					...(rec.topicLink?.unitId ? { topicUnitId: rec.topicLink.unitId } : {}),
					...(typeof rec.topicLink?.order === "number" ? { topicOrder: rec.topicLink.order } : {}),
					compactionCount: 0,
				});
			}
			return out;
		},
		saveMessages: (id, messages) => {
			const rec = requireRec(id);
			rec.messages = structuredClone(messages);
			rec.updatedAt = new Date().toISOString();
		},
		saveImageSnapshot: () => {},
		saveTree: (id, tree) => {
			requireRec(id).tree = structuredClone(tree);
		},
		appendTurnUsage: () => {},
		appendExtractionUsage: () => {},
		saveSettings: (id, settings) => {
			requireRec(id).settings = structuredClone(settings);
		},
		renameChat: (id, title) => {
			const rec = requireRec(id);
			rec.title = title;
			return structuredClone(rec);
		},
		deleteChat: (id) => records.delete(id),
		updateSideChats: (id, update) => {
			const rec = records.get(id);
			if (!rec) return null;
			rec.sideChats = update(structuredClone(rec.sideChats ?? []));
			return structuredClone(rec.sideChats);
		},
		getSideAntigravityResume: () => undefined,
		saveSideAntigravityResume: () => {},
		saveTopicLink: (id, topicLink) => {
			const rec = requireRec(id);
			if (topicLink !== undefined) rec.topicLink = structuredClone(topicLink);
			else delete rec.topicLink;
		},
	};
}

function makeDataRoot(name: string) {
	const dir = path.join(TMP_ROOT, `${name}-${++seq}`);
	fs.mkdirSync(dir, { recursive: true });
	const chats = makeMemoryChatStore();
	let org = { version: 1 as const, folders: [] as ReturnType<SourceOrganizationStore["read"]>["folders"], placements: {} as ReturnType<SourceOrganizationStore["read"]>["placements"] };
	const orgStore: SourceOrganizationStore = {
		read: () => structuredClone(org),
		write: (next) => { org = structuredClone(next); },
	};
	const homes = new Map<string, string | null>();
	const createdFolders: string[] = [];
	const notesCalls: Array<{ chatId: string; home: string | null }> = [];
	const notes: TopicNotesPort = {
		getHome: (chatId) => homes.get(chatId) ?? null,
		setHome: (chatId, folder) => { homes.set(chatId, folder); notesCalls.push({ chatId, home: folder }); },
		tree: () => ({
			status: { configured: true, available: true, vaultPath: dir, vaultName: "TestVault", pending: 0, attachmentFolder: "LearnHarness" },
			folders: [...createdFolders],
			notes: [],
			backlinks: {},
		}),
		createFolder: (_parent, folderName) => {
			if (!createdFolders.includes(folderName)) createdFolders.push(folderName);
			return { path: folderName };
		},
	};
	return { dir, chats, orgStore, notes, homes, createdFolders, notesCalls };
}

function assistantMsg(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): LhMessage {
	const base = fauxAssistantMessage("ok");
	return { ...base, content, stopReason, id: `msg_ts_${++seq}` } as LhMessage;
}

function feedbackMsg(text = "Good — that step is solid."): LhMessage {
	return assistantMsg([{ type: "text", text }], "stop");
}

function quizCall(
	id: string,
	nodeId: string,
	type: "check" | "predict" = "check",
	question = `Question for ${nodeId}?`,
): ToolCall {
	return {
		type: "toolCall",
		id,
		name: "quiz",
		arguments: {
			type,
			nodeId,
			question,
			options: [
				{ label: "A", value: "a" },
				{ label: "B", value: "b" },
			],
			explanation: `Explanation for ${nodeId}.`,
			correctAnswer: "a",
		} as ToolCall["arguments"],
	};
}

function answeredQuiz(toolCallId: string, questionText: string, correct = true): LhMessage {
	const details: QuestionAnswerData = {
		kind: "quiz",
		tool: "quiz",
		questionText,
		options: [
			{ index: 1, label: "A" },
			{ index: 2, label: "B" },
		],
		dontKnow: false,
		answers: [{ index: correct ? 1 : 2, label: correct ? "A" : "B", value: correct ? "a" : "b" }],
		correct,
		correctIndices: [1],
		explanation: "Checked.",
		answeredAt: new Date().toISOString(),
	};
	return {
		id: `msg_r_${++seq}`,
		role: "toolResult",
		toolCallId,
		toolName: "quiz",
		content: [{ type: "text", text: JSON.stringify(details) }],
		details,
		isError: false,
		timestamp: Date.now(),
	} as unknown as LhMessage;
}

function completionPair(folderId: string, unitId: string, summary = "Completed earlier."): LhMessage[] {
	const callId = `call_tuc_${++seq}`;
	return [
		assistantMsg([{ type: "toolCall", id: callId, name: "topic_unit_complete", arguments: { summary } as ToolCall["arguments"] }], "toolUse"),
		{
			id: `msg_tuc_${++seq}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "topic_unit_complete",
			content: [{ type: "text", text: JSON.stringify({ ok: true, completedUnitId: unitId, nextUnitIds: [] }) }],
			details: { ok: true, folderId, topicTitle: "Topic", completedUnitId: unitId, completedUnitTitle: unitId, summary, nextUnits: [] },
			isError: false,
			timestamp: Date.now(),
		} as unknown as LhMessage,
	];
}

function coveredStepMessages(nodeId: string, question = `Check ${nodeId}?`): LhMessage[] {
	const callId = `q_${nodeId}_${++seq}`;
	return [
		assistantMsg([quizCall(callId, nodeId, "check", question)], "toolUse"),
		answeredQuiz(callId, question, true),
		feedbackMsg(`Feedback for ${nodeId}.`),
	];
}

function spyChatStore(base: ChatStore, hooks: {
	events?: string[];
	onGetChat?: (id: string) => void;
	onSaveSettings?: (id: string) => void;
	onSaveMessages?: (id: string) => void;
	onSaveTree?: (id: string, tree: PlanTree) => void;
	onSaveTopicLink?: (id: string) => void;
	transformGetChat?: (id: string, rec: ChatRecord | null) => ChatRecord | null;
}): ChatStore {
	return {
		...base,
		createChat: (title, kind) => {
			const c = base.createChat(title, kind);
			hooks.events?.push(`createChat:${c.id}`);
			return c;
		},
		getChat: (id) => {
			hooks.onGetChat?.(id);
			const rec = base.getChat(id);
			return hooks.transformGetChat ? hooks.transformGetChat(id, rec) : rec;
		},
		saveSettings: (id, settings) => {
			hooks.events?.push(`saveSettings:${id}`);
			hooks.onSaveSettings?.(id);
			base.saveSettings(id, settings);
		},
		saveMessages: (id, messages, opts) => {
			hooks.events?.push(`saveMessages:${id}`);
			hooks.onSaveMessages?.(id);
			base.saveMessages(id, messages, opts);
		},
		saveTree: (id, tree) => {
			hooks.events?.push(`saveTree:${id}`);
			hooks.onSaveTree?.(id, tree);
			base.saveTree(id, tree);
		},
		saveTopicLink: (id, link) => {
			hooks.events?.push(`saveTopicLink:${id}`);
			hooks.onSaveTopicLink?.(id);
			base.saveTopicLink?.(id, link);
		},
	};
}

function expectAdvanceError(fn: () => unknown, status: 400 | 404 | 409, pattern?: RegExp): void {
	let caught: unknown;
	try {
		fn();
	} catch (err) {
		caught = err;
	}
	assert.ok(caught instanceof TopicAdvanceError, `Expected TopicAdvanceError(${status}), got ${String(caught)}`);
	assert.equal(caught.status, status);
	if (pattern) assert.match(caught.message, pattern);
}

describe("topic-service gated completion", () => {
	it("requires real plan, checks (not predictions), feedback, no open question, active assigned identity, and local ownership", () => {
		const env = makeDataRoot("gated-complete");
		const c1 = env.chats.createChat("1. Foundations");
		const coordinator = createTopicToolCoordinator({
			chatStore: env.chats,
			sourceOrganizationStore: env.orgStore,
			notes: env.notes,
		});
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: c1.id,
			title: "Calculus",
			tree: createTree(
				[
					{ id: "limits", title: "Limits" },
					{ id: "derivatives", title: "Derivatives" },
				],
				[{ from: "limits", to: "derivatives" }],
			),
		}) as TopicPlanToolDetails;
		assert.equal(init.ok, true);

		// Empty summary rejected
		assert.equal(coordinator.completeCurrentUnit({ chatId: c1.id, summary: "   " }).ok, false);

		// No real plan rejected
		const noPlan = coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Done." });
		assert.equal(noPlan.ok, false);
		assert.match((noPlan as { error: string }).error, /plan_init/);

		// Real plan with prediction + feedback only is NOT covered
		env.chats.saveTree(c1.id, createTree([{ id: "eps", title: "Epsilon-Delta" }], []));
		env.chats.saveMessages(c1.id, [
			assistantMsg([quizCall("p_eps", "eps", "predict", "Guess what delta depends on?")], "toolUse"),
			answeredQuiz("p_eps", "Guess what delta depends on?", true),
			feedbackMsg("Good prediction — let's prove it next."),
		]);
		const predOnly = coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Done." });
		assert.equal(predOnly.ok, false);
		assert.match((predOnly as { error: string }).error, /eps/);

		// Check answered without feedback rejected (even when correct!)
		env.chats.saveMessages(c1.id, [
			assistantMsg([quizCall("q_eps", "eps", "check", "Prove continuity.")], "toolUse"),
			answeredQuiz("q_eps", "Prove continuity.", true),
		]);
		const noFeedback = coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Done." });
		assert.equal(noFeedback.ok, false);
		assert.match((noFeedback as { error: string }).error, /feedback/i);
		const output = assistantMsg([{ type: "toolCall", id: "delivery", name: "send_to_user", arguments: { message: "Here is why." } }], "toolUse");
		const failed = {
			id: "delivery_failed", role: "toolResult" as const, toolName: "send_to_user", toolCallId: "delivery",
			isError: true, content: [{ type: "text" as const, text: "Delivery failed" }], details: {}, timestamp: Date.now(),
		};
		for (const turnMessages of [[output], [output, failed], [assistantMsg([quizCall("new", "eps")], "toolUse")]]) {
			assert.equal(coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Done.", turnMessages }).ok, false);
		}
		assert.equal(coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Done.",
			turnMessages: [output, { ...failed, isError: false }] }).ok, true);

		// Missed check with no feedback rejected
		env.chats.saveMessages(c1.id, [
			assistantMsg([quizCall("q_eps_m", "eps", "check", "Pick delta.")], "toolUse"),
			answeredQuiz("q_eps_m", "Pick delta.", false),
		]);
		const missNoFeedback = coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Done." });
		assert.equal(missNoFeedback.ok, false);
		assert.match((missNoFeedback as { error: string }).error, /needs-review/);

		// Held session rejected
		const heldCoordinator = createTopicToolCoordinator({
			chatStore: env.chats,
			sourceOrganizationStore: env.orgStore,
			notes: env.notes,
			holdsSession: () => false,
		});
		const heldRes = heldCoordinator.completeCurrentUnit({ chatId: c1.id, summary: "Done." });
		assert.equal(heldRes.ok, false);
		assert.match((heldRes as { error: string }).error, /held on another device/i);

		// Stale competing session rejected
		const stale = env.chats.createChat("Stale Limits");
		env.chats.saveTree(stale.id, createTree([{ id: "eps", title: "Epsilon-Delta" }], []));
		env.chats.saveMessages(stale.id, coveredStepMessages("eps"));
		env.chats.saveTopicLink?.(stale.id, { folderId: init.folderId, unitId: "limits", order: 1 });
		env.chats.saveMessages(c1.id, coveredStepMessages("eps"));
		const staleComplete = coordinator.completeCurrentUnit({ chatId: stale.id, summary: "From stale copy." });
		assert.equal(staleComplete.ok, false);
		assert.match((staleComplete as { error: string }).error, /not the active assigned lesson/i);

		// Adding a new unassessed step via plan revision re-opens completion gate
		env.chats.saveTree(
			c1.id,
			createTree(
				[
					{ id: "eps", title: "Epsilon-Delta" },
					{ id: "squeeze", title: "Squeeze Theorem" },
				],
				[{ from: "eps", to: "squeeze" }],
			),
		);
		const afterRevise = coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Still done?" });
		assert.equal(afterRevise.ok, false);
		assert.match((afterRevise as { error: string }).error, /squeeze/);

		// Checking + feedback on new step succeeds
		env.chats.saveMessages(c1.id, [...env.chats.getChat(c1.id)!.messages, ...coveredStepMessages("squeeze")]);
		const ok = coordinator.completeCurrentUnit({ chatId: c1.id, summary: "Limits and squeeze theorem covered." });
		assert.equal(ok.ok, true);
		assert.equal((ok as TopicUnitCompleteDetails).completedUnitId, "limits");
	});

	it("uses effective progress when a rename overwrite dropped sibling completion", () => {
		const env = makeDataRoot("effective-progress");
		const b = env.chats.createChat("1. Chain Rule");
		const c = env.chats.createChat("2. Logs");
		const coordinator = createTopicToolCoordinator({
			chatStore: env.chats,
			sourceOrganizationStore: env.orgStore,
			notes: env.notes,
		});
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: b.id,
			title: "Diff Calc",
			tree: createTree(
				[
					{ id: "chain", title: "Chain Rule" },
					{ id: "logs", title: "Logs" },
					{ id: "combine", title: "Combining Both" },
				],
				[
					{ from: "chain", to: "combine" },
					{ from: "logs", to: "combine" },
				],
			),
		}) as TopicPlanToolDetails;
		env.chats.saveTree(b.id, createTree([{ id: "cr", title: "Chain Rule" }], []));
		env.chats.saveMessages(b.id, [...coveredStepMessages("cr"), ...completionPair(init.folderId, "chain", "Chain rule done.")]);

		env.chats.saveTopicLink?.(c.id, { folderId: init.folderId, unitId: "logs", order: 2 });
		env.chats.saveTree(c.id, createTree([{ id: "lg", title: "Logarithms" }], []));
		env.chats.saveMessages(c.id, coveredStepMessages("lg"));

		// Simulate folder rename overwrite dropping both chain's completion and logs' assignment from raw org.
		const org = env.orgStore.read();
		const folder = org.folders.find((f) => f.id === init.folderId)!;
		folder.name = "Differential Calculus";
		folder.topic!.completedUnitIds = [];
		folder.topic!.unitSessions = { chain: b.id };
		env.orgStore.write(org);

		// Completing C sees B's effective completion and unlocks join unit "combine"!
		const res = coordinator.completeCurrentUnit({ chatId: c.id, summary: "Logarithms done." }) as TopicUnitCompleteDetails;
		assert.equal(res.ok, true);
		assert.deepEqual(res.nextUnits.map((u) => u.unitId), ["combine"]);
		assert.deepEqual(env.orgStore.read(), org, "the completion tool never races the folder's name or graph");
	});
});

describe("topic-service protected revisions and held siblings", () => {
	it("rejects dropping started/completed/unavailable units and stale/missing links without writing siblings", () => {
		const env = makeDataRoot("protected-revisions");
		const c1 = env.chats.createChat("1. Start");
		const heldIds = new Set<string>();
		const writtenLinks: string[] = [];
		const chats = spyChatStore(env.chats, {
			onSaveTopicLink: (id) => writtenLinks.push(id),
		});
		const coordinator = createTopicToolCoordinator({
			chatStore: chats,
			sourceOrganizationStore: env.orgStore,
			notes: env.notes,
			holdsSession: (id) => !heldIds.has(id),
		});

		const init = coordinator.initOrUpdateTopicPlan({
			chatId: c1.id,
			title: "Analysis",
			tree: createTree(
				[
					{ id: "u1", title: "Sequences" },
					{ id: "u2", title: "Series" },
					{ id: "u3", title: "Continuity" },
					{ id: "u4", title: "Future" },
				],
				[
					{ from: "u1", to: "u2" },
					{ from: "u2", to: "u3" },
					{ from: "u3", to: "u4" },
				],
			),
		}) as TopicPlanToolDetails;

		// Launch u2 locally and u3 as a remotely held sibling; mark u3 completed-in-org with missing file (unavailable).
		const u2 = advanceTopicSession(c1.id, { mode: "unit", unitId: "u2" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		heldIds.add(u2.chatId);
		const org = env.orgStore.read();
		const folder = org.folders.find((f) => f.id === init.folderId)!;
		folder.topic!.unitSessions.u3 = "chat_missing_unavailable";
		folder.topic!.completedUnitIds.push("u3");
		env.orgStore.write(org);

		writtenLinks.length = 0;

		const swapped = coordinator.initOrUpdateTopicPlan({
			chatId: c1.id, title: "Analysis",
			tree: createTree([{ id: "u1", title: "Series" }, { id: "u2", title: "Sequences" }, { id: "u3", title: "Continuity" }], []),
		});
		assert.equal(swapped.ok, false, "keeping IDs cannot transfer the meaning of started units");
		assert.deepEqual(writtenLinks, []);
		const releasing = { chatStore: chats, sourceOrganizationStore: env.orgStore, notes: env.notes, releasingSession: () => true };
		assert.throws(() => advanceTopicSession(c1.id, { mode: "unit", unitId: "u4" }, releasing), /held on another device/);
		assert.throws(() => advanceTopicSession(c1.id, { mode: "split" }, releasing), /held on another device/);
		assert.equal(createTopicToolCoordinator(releasing).initOrUpdateTopicPlan({ chatId: c1.id, title: "Changed", tree: init.tree }).ok, false);

		// Dropping u2 (started) and u3 (unavailable) is rejected with exact IDs and zero writes.
		const dropped = coordinator.initOrUpdateTopicPlan({
			chatId: c1.id,
			title: "Analysis",
			tree: createTree([{ id: "u1", title: "Sequences" }, { id: "u5", title: "New Future" }], [{ from: "u1", to: "u5" }]),
		});
		assert.equal(dropped.ok, false);
		assert.match((dropped as { error: string }).error, /u2/);
		assert.match((dropped as { error: string }).error, /u3/);
		assert.deepEqual(writtenLinks, []);

		// Missing unitId on linked session is rejected (no fallback to order[0]).
		env.chats.saveTopicLink?.(c1.id, { folderId: init.folderId });
		writtenLinks.length = 0;
		const missingUnit = coordinator.initOrUpdateTopicPlan({
			chatId: c1.id,
			title: "Analysis",
			tree: createTree([{ id: "u1", title: "Sequences" }, { id: "u2", title: "Series" }, { id: "u3", title: "Continuity" }], []),
		});
		assert.equal(missingUnit.ok, false);
		assert.match((missingUnit as { error: string }).error, /missing its topic unit ID/i);
		assert.deepEqual(writtenLinks, []);

		// Restore link, then test revising with renamed started units and reordered future units:
		// held sibling u2 MUST NOT be written even though its topological order shifts from 2 -> 3!
		env.chats.saveTopicLink?.(c1.id, { folderId: init.folderId, unitId: "u1", order: 1 });
		writtenLinks.length = 0;
		const u2OrderBefore = env.chats.getChat(u2.chatId)!.topicLink!.order;
		assert.equal(u2OrderBefore, 2);

		const revised = coordinator.initOrUpdateTopicPlan({
			chatId: c1.id,
			title: "Real Analysis",
			tree: createTree(
				[
					{ id: "u1", title: "Sequences (renamed)" },
					{ id: "prep", title: "Proof Prep" },
					{ id: "u2", title: "Infinite Series" },
					{ id: "u3", title: "Continuity" },
				],
				[
					{ from: "u1", to: "prep" },
					{ from: "prep", to: "u2" },
					{ from: "u2", to: "u3" },
				],
			),
		}) as TopicPlanToolDetails;
		assert.equal(revised.ok, true);
		assert.equal(revised.activeUnitId, "u1");
		assert.ok(revised.tree.version > init.tree.version);
		assert.deepEqual(writtenLinks, [c1.id], "only active local session updated; held sibling untouched");
		assert.ok(env.orgStore.read().folders.find(f => f.id === init.folderId)?.topic?.completedUnitIds.includes("u3"),
			"an unrelated map edit preserves unavailable legacy evidence");
		assert.equal(env.chats.getChat(u2.chatId)!.topicLink!.order, u2OrderBefore);
	});
});

describe("topic-service safe split, partial failures, and prediction carry-over", () => {
	it("keeps a native miss across repeated splits when only a coding check passed, clears on matching check, and tracks intervening checks", () => {
		const { chats: chatStore, orgStore: sourceOrganizationStore, notes } = makeDataRoot("split-chain-miss-origin");
		const makeCodingPair = (nodeId: string, question: string, status: "passed" | "failed", withFeedback = true): LhMessage[] => {
			const msgId = `pm_sc_${++seq}`;
			const callId = `pc_sc_${++seq}`;
			const occurrence = { messageId: msgId, contentIndex: 0, toolCallId: callId, toolName: "plugin_code" };
			const snapshot: PluginQuestionSnapshot = {
				protocolVersion: 2,
				requiresGrading: true,
				pluginId: "coding-questions",
				typeId: "code",
				label: "Code check",
				variant: "teach",
				questionId: `pq_sc_${++seq}`,
				occurrence,
				contractVersion: 1,
				input: { type: "check", nodeId, question, payload: { prompt: question } },
				questionSchema: Type.Any(),
				answerSchema: Type.Any(),
				showThinking: false,
				requiresAnswerRefinement: false,
			};
			const details: PluginQuestionAnswer = {
				kind: "plugin-question",
				questionId: snapshot.questionId,
				pluginId: snapshot.pluginId,
				typeId: snapshot.typeId,
				contractVersion: 1,
				answer: { source: "return true;" },
				grading: { result: { status, exitCode: status === "passed" ? 0 : 1 } },
				answeredAt: new Date().toISOString(),
			};
			const pose: LhMessage = {
				...assistantMsg([{ type: "toolCall", id: callId, name: "plugin_code", arguments: snapshot.input as ToolCall["arguments"] }], "toolUse"),
				id: msgId,
				lhQuestions: { "0": snapshot },
			} as LhMessage;
			const result: LhMessage = {
				id: `pr_sc_${++seq}`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "plugin_code",
				content: [{ type: "text", text: "ok" }],
				details: details as unknown as ToolCall["arguments"],
				lhQuestionOccurrence: occurrence,
				isError: false,
				timestamp: Date.now(),
			} as unknown as LhMessage;
			return withFeedback ? [pose, result, feedbackMsg(`Coding feedback for ${nodeId}.`)] : [pose, result];
		};

		// Part 1: [a, b, c, d], cover a, native miss on c (awaiting feedback), split after a -> Part 2.
		const part1 = chatStore.createChat("Functions");
		const fullTree = createTree(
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
		const nativeMissQ = "Why must the logarithm input be positive?";
		chatStore.saveTree(part1.id, fullTree);
		chatStore.saveMessages(part1.id, [
			...coveredStepMessages("a", "Check alpha?"),
			assistantMsg([quizCall("q_c_miss", "c", "check", nativeMissQ)], "toolUse"),
			answeredQuiz("q_c_miss", nativeMissQ, false),
			assistantMsg([], "aborted"),
		]);
		const split2 = advanceTopicSession(part1.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const part2 = chatStore.getChat(split2.chatId)!;

		// Part 2: cover b cleanly, split after b -> Part 3.
		chatStore.saveMessages(part2.id, [...part2.messages, ...coveredStepMessages("b", "Check beta?")]);
		const split3 = advanceTopicSession(part2.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const part3 = chatStore.getChat(split3.chatId)!;

		// Part 3: pass coding check on c WITH feedback. Native miss from Part 1 must STILL survive!
		chatStore.saveMessages(part3.id, [...part3.messages, ...makeCodingPair("c", "Implement checkGamma()", "passed", true)]);
		const part3Refreshed = chatStore.getChat(part3.id)!;
		const part3Brief = buildTopicRuntimeInstruction(part3Refreshed, sourceOrganizationStore.read(), "teacher", chatStore)!;
		assert.match(part3Brief, /Why must the logarithm input be positive/);
		assert.doesNotMatch(part3Brief, /Awaiting feedback on Gamma/);

		// Split Part 3 -> Part 4 ([d]): neither persisted recap nor runtime/refreshed instructions show Gamma as cleanly checked!
		const split4 = advanceTopicSession(part3.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const part4 = chatStore.getChat(split4.chatId)!;
		assert.match(part4.topicLink?.handoffBrief ?? "", /We'll revisit Gamma\./);
		assert.doesNotMatch(part4.topicLink?.handoffBrief ?? "", /You checked.*Gamma/);

		const part4Brief = buildTopicRuntimeInstruction(part4, sourceOrganizationStore.read(), "teacher", chatStore)!;
		assert.match(part4Brief, /Why must the logarithm input be positive/);
		assert.doesNotMatch(part4Brief, /\[.*#c\] Gamma/);

		// Public projection refreshes unopened Part 4 seed using the same split-chain rules.
		const origGetChat = stores.chatStore.getChat;
		const origOrgRead = stores.sourceOrganizationStore.read;
		stores.sourceOrganizationStore.read = () => sourceOrganizationStore.read();
		try {
			const part4Public = publicTopicRecord(part4, chatStore);
			assert.match(part4Public.topicLink?.handoffBrief ?? "", /We'll revisit Gamma\./);
			assert.doesNotMatch(part4Public.topicLink?.handoffBrief ?? "", /You checked.*Gamma/);
		} finally {
			stores.sourceOrganizationStore.read = origOrgRead;
			stores.chatStore.getChat = origGetChat;
		}

		// Contrast: passing a matching native quiz WITH feedback in Part 3 clears Part 1's native miss.
		const p1b = chatStore.createChat("Functions Clear");
		chatStore.saveTree(p1b.id, fullTree);
		chatStore.saveMessages(p1b.id, [
			...coveredStepMessages("a", "Check alpha?"),
			assistantMsg([quizCall("q_c_miss2", "c", "check", nativeMissQ)], "toolUse"),
			answeredQuiz("q_c_miss2", nativeMissQ, false),
			assistantMsg([], "aborted"),
		]);
		const s2b = advanceTopicSession(p1b.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const p2b = chatStore.getChat(s2b.chatId)!;
		// Intervening native pass + feedback on c in p2b followed by a coding fail awaiting feedback on c.
		chatStore.saveMessages(p2b.id, [
			...p2b.messages,
			...coveredStepMessages("b", "Check beta?"),
			...coveredStepMessages("c", "Re-check gamma conceptually?"),
			...makeCodingPair("c", "Implement gamma?", "failed", false),
		]);
		const s3b = advanceTopicSession(p2b.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const p3b = chatStore.getChat(s3b.chatId)!;
		const p3bBeforeCode = buildTopicRuntimeInstruction(p3b, sourceOrganizationStore.read(), "teacher", chatStore)!;
		assert.doesNotMatch(p3bBeforeCode, /Why must the logarithm input be positive/);
		assert.match(p3bBeforeCode, /Implement gamma\?/);

		// Passing the matching coding check + feedback in p3b clears p2b's coding miss; zero misses remain!
		chatStore.saveMessages(p3b.id, [...p3b.messages, ...makeCodingPair("c", "Retry gamma?", "passed", true)]);
		const p3bAfterCode = buildTopicRuntimeInstruction(chatStore.getChat(p3b.id)!, sourceOrganizationStore.read(), "teacher", chatStore)!;
		assert.doesNotMatch(p3bAfterCode, /Why must the logarithm input be positive/);
		assert.doesNotMatch(p3bAfterCode, /Implement gamma\?/);

		// Native miss on b in p1c, coding pass on b in p2c, cover c in p3c -> p4c must NOT show b as cleanly checked.
		const p1c = chatStore.createChat("Functions Beta Miss");
		chatStore.saveTree(p1c.id, fullTree);
		chatStore.saveMessages(p1c.id, [
			...coveredStepMessages("a", "Check alpha?"),
			assistantMsg([quizCall("q_b_miss", "b", "check", "Why is beta true?")], "toolUse"),
			answeredQuiz("q_b_miss", "Why is beta true?", false),
			assistantMsg([], "aborted"),
		]);
		const s2c = advanceTopicSession(p1c.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const p2c = chatStore.getChat(s2c.chatId)!;
		chatStore.saveMessages(p2c.id, [...p2c.messages, ...makeCodingPair("b", "Code beta", "passed", true)]);
		const s3c = advanceTopicSession(p2c.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const p3c = chatStore.getChat(s3c.chatId)!;
		chatStore.saveMessages(p3c.id, [...p3c.messages, ...coveredStepMessages("c", "Check gamma?")]);
		const s4c = advanceTopicSession(p3c.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		const p4cBrief = buildTopicRuntimeInstruction(chatStore.getChat(s4c.chatId)!, sourceOrganizationStore.read(), "teacher", chatStore)!;
		assert.match(p4cBrief, /Why is beta true\?/);
		assert.doesNotMatch(p4cBrief, /\[.*#b\] Beta/);
	});

	it("gives an active explicit goal precedence after the first turn and compaction in a joined destination without changing stored recaps or inflating briefs", () => {
		const env = makeDataRoot("joined-active-goal");
		const unitA = env.chats.createChat("1. Linear Algebra");
		const coordinator = createTopicToolCoordinator({
			chatStore: env.chats,
			sourceOrganizationStore: env.orgStore,
			notes: env.notes,
		});
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: unitA.id,
			title: "Transformers",
			tree: createTree(
				[
					{ id: "la", title: "Linear Algebra" },
					{ id: "prob", title: "Probability" },
					{ id: "attn", title: "Attention" },
				],
				[
					{ from: "la", to: "attn" },
					{ from: "prob", to: "attn" },
				],
			),
		}) as TopicPlanToolDetails;

		// Unit A has an explicit parent goal AND a parent miss that must remain preserved.
		env.chats.saveTree(unitA.id, createTree([{ id: "dot", title: "Dot Product" }], []));
		env.chats.saveMessages(unitA.id, [
			{ id: "u_la_goal", role: "user", content: [{ type: "text", text: "My goal is to understand basic matrices." }], timestamp: 1_000 } as LhMessage,
			assistantMsg([quizCall("q_dot_miss", "dot", "check", "What does a negative dot product mean?")], "toolUse"),
			answeredQuiz("q_dot_miss", "What does a negative dot product mean?", false),
			feedbackMsg("Opposite direction."),
			...completionPair(init.folderId, "la", "Linear algebra covered."),
		]);

		// Unit B completes so the joined unit "attn" is ready.
		const unitBAdv = advanceTopicSession(unitA.id, { mode: "unit", unitId: "prob" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		env.chats.saveTree(unitBAdv.chatId, createTree([{ id: "sm", title: "Softmax" }], []));
		env.chats.saveMessages(unitBAdv.chatId, [
			...env.chats.getChat(unitBAdv.chatId)!.messages,
			...coveredStepMessages("sm", "Does softmax sum to 1?"),
			...completionPair(init.folderId, "prob", "Probability covered."),
		]);

		const joinAdv = advanceTopicSession(unitBAdv.chatId, { mode: "unit", unitId: "attn" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		const initialJoined = env.chats.getChat(joinAdv.chatId)!;
		const initialRecap = initialJoined.topicLink?.handoffBrief ?? "";
		assert.match(initialRecap, /basic matrices/);

		// After turn 1 with no new explicit goal + compaction, parent goal still appears.
		const afterTurn1Msgs: LhMessage[] = [
			...initialJoined.messages,
			{ id: "u_join_1", role: "user", content: [{ type: "text", text: "Let's start attention." }], timestamp: 2_000 } as LhMessage,
			feedbackMsg("Sure — let's begin with queries and keys."),
			newCompactionMarker("compacted turn 1", { firstKeptMessageId: "u_join_1", tokensBefore: 50_000, at: "2026-12-30T00:10:00.000Z" }),
		];
		env.chats.saveMessages(joinAdv.chatId, afterTurn1Msgs);
		const briefBeforeNewGoal = buildTopicRuntimeInstruction(env.chats.getChat(joinAdv.chatId)!, env.orgStore.read(), "teacher", env.chats)!;
		assert.match(briefBeforeNewGoal, /basic matrices/);
		assert.match(briefBeforeNewGoal, /What does a negative dot product mean\?/);

		// Turn 2: learner states a new explicit goal + unrelated active quiz miss/notation, then compaction occurs.
		const activeMissQ = "ACTIVE_ONLY_UNRELATED_MISS_MARKER?";
		env.chats.saveTree(joinAdv.chatId, createTree([{ id: "qk", title: "Query-Key Scaling" }], []));
		env.chats.saveMessages(joinAdv.chatId, [
			...afterTurn1Msgs,
			{ id: "u_join_goal", role: "user", content: [{ type: "text", text: "Actually my new goal is to derive transformer attention from scratch." }], timestamp: 5_000 } as LhMessage,
			assistantMsg([{ type: "text", text: "Define active_term(x) = ACTIVE_ONLY_TERM_MARKER." }, quizCall("q_active_miss", "qk", "check", activeMissQ)], "toolUse"),
			answeredQuiz("q_active_miss", activeMissQ, false),
			feedbackMsg("We'll revisit that scaling factor."),
			newCompactionMarker("compacted turn 2", { firstKeptMessageId: "u_join_goal", tokensBefore: 80_000, at: "2026-12-30T00:20:00.000Z" }),
		]);

		const updatedJoined = env.chats.getChat(joinAdv.chatId)!;
		const briefAfterNewGoal = buildTopicRuntimeInstruction(updatedJoined, env.orgStore.read(), "teacher", env.chats)!;
		assert.match(briefAfterNewGoal, /derive transformer attention from scratch/);
		assert.doesNotMatch(briefAfterNewGoal, /basic matrices/);
		assert.match(briefAfterNewGoal, /What does a negative dot product mean\?/);
		assert.doesNotMatch(briefAfterNewGoal, /ACTIVE_ONLY_UNRELATED_MISS_MARKER/);
		assert.doesNotMatch(briefAfterNewGoal, /ACTIVE_ONLY_TERM_MARKER/);
		assert.ok(briefAfterNewGoal.length <= briefBeforeNewGoal.length + 60, `ongoing brief inflated unexpectedly: ${briefBeforeNewGoal.length} -> ${briefAfterNewGoal.length}`);

		// Stored recap and publicTopicRecord projection keep the original parent goal unchanged.
		assert.equal(updatedJoined.topicLink?.handoffBrief, initialRecap);
		const origOrgRead = stores.sourceOrganizationStore.read;
		const origChatGet = stores.chatStore.getChat;
		stores.sourceOrganizationStore.read = () => env.orgStore.read();
		stores.chatStore.getChat = (id) => env.chats.getChat(id);
		try {
			const pub = publicTopicRecord(updatedJoined, env.chats);
			assert.match(pub.topicLink?.handoffBrief ?? "", /basic matrices/);
			assert.doesNotMatch(pub.topicLink?.handoffBrief ?? "", /derive transformer attention from scratch/);
			assert.equal(isCurrentTopicAttempt(updatedJoined), true);

			const stale = env.chats.createChat("Stale Attention");
			env.chats.saveTopicLink?.(stale.id, { folderId: init.folderId, unitId: "attn", order: 3 });
			assert.equal(isCurrentTopicAttempt(env.chats.getChat(stale.id)!), false);
		} finally {
			stores.sourceOrganizationStore.read = origOrgRead;
			stores.chatStore.getChat = origChatGet;
		}
	});

	it("keeps a miss awaiting feedback and starts with the ready prerequisite", () => {
		const { chats: chatStore, orgStore: sourceOrganizationStore, notes } = makeDataRoot("miss-before-feedback");
		const lesson = chatStore.createChat("Functions");
		chatStore.saveTree(lesson.id, createTree([
			{ id: "a", title: "Composition" }, { id: "c", title: "Logarithm domain" }, { id: "b", title: "Inequalities" },
		], [{ from: "a", to: "b" }, { from: "b", to: "c" }]));
		const question = "Which inputs work for the logarithm?";
		chatStore.saveMessages(lesson.id, [
			...coveredStepMessages("a"),
			assistantMsg([quizCall("q_c", "c", "check", question)], "toolUse"), answeredQuiz("q_c", question, false),
			assistantMsg([], "aborted"),
		]);
		const split = advanceTopicSession(lesson.id, { mode: "split" }, { chatStore, sourceOrganizationStore, notes });
		assert.match(split.openingPrompt!, /Inequalities/);
		const follow = chatStore.getChat(split.chatId)!;
		const brief = buildTopicRuntimeInstruction(follow, sourceOrganizationStore.read(), "teacher", chatStore)!;
		assert.match(brief, /Resume directly at "Inequalities"/);
		assert.match(brief, /Awaiting feedback on Logarithm domain/);
		assert.match(brief, /Which inputs work for the logarithm/);
		assert.doesNotMatch(brief, /Open check/);
		const continueBrief = () => buildTopicRuntimeInstruction(chatStore.getChat(follow.id)!, sourceOrganizationStore.read(), "teacher", chatStore)!;
		chatStore.saveMessages(follow.id, [...follow.messages, ...coveredStepMessages("b")]);
		assert.match(continueBrief(), /Which inputs work for the logarithm/);
		chatStore.saveMessages(follow.id, [...chatStore.getChat(follow.id)!.messages, ...coveredStepMessages("c")]);
		assert.doesNotMatch(continueBrief(), /Which inputs work for the logarithm/);
	});

	it("carries unresolved predictions from the original full plan into teacherBrief only and keeps learner handoff safe", () => {
		const env = makeDataRoot("split-prediction");
		const heavy = env.chats.createChat("Calculus Split");
		env.chats.saveSettings(heavy.id, { model: { provider: "openai", id: "gpt-5" }, thinkingLevel: "high" });
		env.chats.saveTree(
			heavy.id,
			createTree(
				[
					{ id: "chain", title: "Chain Rule" },
					{ id: "logs", title: "Logarithm Domain" },
					{ id: "implicit", title: "Implicit Diff" },
				],
				[
					{ from: "chain", to: "logs" },
					{ from: "logs", to: "implicit" },
				],
			),
		);
		env.chats.saveMessages(heavy.id, [
			...coveredStepMessages("chain", "Differentiate sin(x^2)."),
			assistantMsg([quizCall("p_logs", "logs", "predict", "When is ln(x^2 - 1) defined?")], "toolUse"),
			answeredQuiz("p_logs", "When is ln(x^2 - 1) defined?", true),
			assistantMsg([quizCall("p_implicit", "implicit", "predict", "How do we find the implicit derivative?")], "toolUse"),
			answeredQuiz("p_implicit", "How do we find the implicit derivative?", true),
			feedbackMsg("Interesting guess — we will test and teach the real domain next."),
		]);

		const splitRes = advanceTopicSession(heavy.id, { mode: "split" }, {
			chatStore: env.chats,
			sourceOrganizationStore: env.orgStore,
			settingsStore: stores.settingsStore,
			notes: env.notes,
			isTurnRunning: () => false,
		});
		assert.equal(splitRes.unitId, "part-2");
		assert.equal(splitRes.unitTitle, "Calculus Split (Part 2)");
		const part2 = env.chats.getChat(splitRes.chatId)!;
		assert.ok(topicSeedId(part2.messages));

		// Persisted learner handoff stays strictly safe and omits teacher-only labels.
		assert.doesNotMatch(part2.topicLink?.handoffBrief ?? "", /Audience: teacher-only/);
		const seedCall = (part2.messages[0] as AssistantMessage).content[0];
		assert.equal(seedCall?.type, "toolCall");
		if (seedCall?.type === "toolCall") {
			assert.equal(isSafeTopicAssessment((seedCall.arguments as { assessment: unknown }).assessment), true);
		}

		// Runtime teacher context receives the unresolved prediction from part-1's ORIGINAL full plan.
		const teacherCtx = buildTopicRuntimeInstruction(part2, env.orgStore.read(), "teacher", env.chats) ?? "";
		assert.match(teacherCtx, /When is ln\(x\^2 - 1\) defined\?/);
		assert.match(teacherCtx, /Prediction/);

		// Repeated split (Part 2 -> Part 3) after covering "logs" works cleanly.
		env.chats.saveMessages(part2.id, [
			...part2.messages,
			...coveredStepMessages("logs", "Solve x^2 - 1 > 0."),
		]);
		const split3 = advanceTopicSession(part2.id, { mode: "split" }, {
			chatStore: env.chats,
			sourceOrganizationStore: env.orgStore,
			settingsStore: stores.settingsStore,
			notes: env.notes,
			isTurnRunning: () => false,
		});
		assert.equal(split3.unitId, "part-3");
		assert.equal(split3.unitTitle, "Calculus Split (Part 3)");
		assert.deepEqual(env.chats.getChat(split3.chatId)!.tree?.nodes.map((n) => n.id), ["implicit"]);
		const thirdBrief = buildTopicRuntimeInstruction(env.chats.getChat(split3.chatId)!, env.orgStore.read(), "teacher", env.chats)!;
		assert.match(thirdBrief, /How do we find the implicit derivative/);
		assert.doesNotMatch(thirdBrief, /When is ln\(x\^2 - 1\) defined/);
	});

	it("orders writes safely (destination verified -> map -> source link -> source saveTree LAST) and handles partial failures", () => {
		const setupSplitChat = (label: string) => {
			const env = makeDataRoot(label);
			const source = env.chats.createChat("Physics");
			env.chats.saveSettings(source.id, { model: { provider: "anthropic", id: "claude-sonnet-4-5" }, thinkingLevel: "low" });
			const originalTree = createTree(
				[
					{ id: "s1", title: "Kinematics" },
					{ id: "s2", title: "Forces" },
					{ id: "s3", title: "Energy" },
				],
				[
					{ from: "s1", to: "s2" },
					{ from: "s2", to: "s3" },
				],
			);
			env.chats.saveTree(source.id, originalTree);
			env.chats.saveMessages(source.id, coveredStepMessages("s1"));
			return { env, source, originalTree };
		};

		// Healthy write ordering check
		{
			const { env, source } = setupSplitChat("order-ok");
			const events: string[] = [];
			const chats = spyChatStore(env.chats, { events });
			const orgStore: SourceOrganizationStore = {
				read: () => env.orgStore.read(),
				write: (next) => { events.push("org.write"); env.orgStore.write(next); },
			};
			const res = advanceTopicSession(source.id, { mode: "split" }, {
				chatStore: chats, sourceOrganizationStore: orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			const orgWriteIdx = events.indexOf("org.write");
			const destTreeIdx = events.indexOf(`saveTree:${res.chatId}`);
			const destLinkIdx = events.indexOf(`saveTopicLink:${res.chatId}`);
			const sourceLinkIdx = events.indexOf(`saveTopicLink:${source.id}`);
			const sourceTreeIdx = events.indexOf(`saveTree:${source.id}`);
			assert.ok(destTreeIdx >= 0 && destTreeIdx < orgWriteIdx);
			assert.ok(destLinkIdx >= 0 && destLinkIdx < orgWriteIdx);
			assert.ok(orgWriteIdx < sourceLinkIdx);
			assert.ok(sourceLinkIdx < sourceTreeIdx);
			assert.equal(sourceTreeIdx, events.length - 1, "shortening source plan must be the LAST persistence write");
		}

		// Failure Phase 1a: destination saveTree fails -> map and source untouched
		{
			const { env, source, originalTree } = setupSplitChat("fail-dest-tree");
			const chats = spyChatStore(env.chats, {
				onSaveTree: (id) => { if (id !== source.id) throw new Error("disk full on destination tree"); },
			});
			assert.throws(
				() => advanceTopicSession(source.id, { mode: "split" }, {
					chatStore: chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
				}),
				/disk full on destination tree/,
			);
			assert.equal(env.orgStore.read().folders.length, 0);
			assert.equal(env.chats.getChat(source.id)!.topicLink, undefined);
			assert.deepEqual(env.chats.getChat(source.id)!.tree!.nodes.map((n) => n.id), originalTree.nodes.map((n) => n.id));
		}

		// Failure Phase 1b: destination verification mismatch -> map and source untouched
		{
			const { env, source, originalTree } = setupSplitChat("fail-verify");
			const chats = spyChatStore(env.chats, {
				transformGetChat: (id, rec) => (id !== source.id && rec ? { ...rec, settings: undefined } : rec),
			});
			assert.throws(
				() => advanceTopicSession(source.id, { mode: "split" }, {
					chatStore: chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
				}),
				/settings did not match/,
			);
			assert.equal(env.orgStore.read().folders.length, 0);
			assert.equal(env.chats.getChat(source.id)!.topicLink, undefined);
			assert.deepEqual(env.chats.getChat(source.id)!.tree!.nodes.map((n) => n.id), originalTree.nodes.map((n) => n.id));
		}

		// Failure Phase 2: map write fails -> source link and source tree untouched
		{
			const { env, source, originalTree } = setupSplitChat("fail-map-write");
			const orgStore: SourceOrganizationStore = {
				read: () => env.orgStore.read(),
				write: () => { throw new Error("map write failed"); },
			};
			assert.throws(
				() => advanceTopicSession(source.id, { mode: "split" }, {
					chatStore: env.chats, sourceOrganizationStore: orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
				}),
				/map write failed/,
			);
			assert.equal(env.orgStore.read().folders.length, 0);
			assert.equal(env.chats.getChat(source.id)!.topicLink, undefined);
			assert.deepEqual(env.chats.getChat(source.id)!.tree!.nodes.map((n) => n.id), originalTree.nodes.map((n) => n.id));
		}

		// Failure Phase 3: source saveTree fails last -> destination linked in map, source keeps full original plan (no recovery)
		{
			const { env, source, originalTree } = setupSplitChat("fail-source-tree");
			const chats = spyChatStore(env.chats, {
				onSaveTree: (id) => { if (id === source.id) throw new Error("source shorten failed"); },
			});
			assert.throws(
				() => advanceTopicSession(source.id, { mode: "split" }, {
					chatStore: chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
				}),
				/source shorten failed/,
			);
			const folders = env.orgStore.read().folders;
			assert.equal(folders.length, 1);
			assert.equal(env.chats.getChat(source.id)!.topicLink?.unitId, "part-1");
			assert.deepEqual(env.chats.getChat(source.id)!.tree!.nodes.map((n) => n.id), originalTree.nodes.map((n) => n.id));
		}
	});

	it("rejects open check, stale/held links, and skips held siblings on Case B2 split", () => {
		const env = makeDataRoot("split-guards");
		const u1 = env.chats.createChat("1. Mechanics");
		const coordinator = createTopicToolCoordinator({
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, notes: env.notes,
		});
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: u1.id,
			title: "Physics",
			tree: createTree(
				[
					{ id: "mech", title: "Mechanics" },
					{ id: "waves", title: "Waves" },
				],
				[{ from: "mech", to: "waves" }],
			),
		}) as TopicPlanToolDetails;

		const u2 = advanceTopicSession(u1.id, { mode: "unit", unitId: "waves" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});

		env.chats.saveTree(
			u1.id,
			createTree([{ id: "a", title: "Step A" }, { id: "b", title: "Step B" }], [{ from: "a", to: "b" }]),
		);

		// Open question -> 409
		env.chats.saveMessages(u1.id, [
			...coveredStepMessages("a"),
			assistantMsg([quizCall("q_open", "b", "check", "Open check?")], "toolUse"),
		]);
		expectAdvanceError(
			() => advanceTopicSession(u1.id, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			}),
			409,
			/Finish this check first/,
		);

		// Resolve back to Step A covered only
		env.chats.saveMessages(u1.id, coveredStepMessages("a"));

		// Held source -> 409
		expectAdvanceError(
			() => advanceTopicSession(u1.id, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false, holdsSession: () => false,
			}),
			409,
			/held on another device/i,
		);

		// Stale competing copy cannot split unit "mech"
		const stale = env.chats.createChat("Stale Mech");
		env.chats.saveTree(
			stale.id,
			createTree([{ id: "a", title: "Step A" }, { id: "b", title: "Step B" }], [{ from: "a", to: "b" }]),
		);
		env.chats.saveMessages(stale.id, coveredStepMessages("a"));
		env.chats.saveTopicLink?.(stale.id, { folderId: init.folderId, unitId: "mech", order: 1 });
		expectAdvanceError(
			() => advanceTopicSession(stale.id, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			}),
			409,
			/Another session is currently assigned/i,
		);

		// Held sibling u2 is NOT written when u1 splits
		const writtenLinks: string[] = [];
		const chats = spyChatStore(env.chats, { onSaveTopicLink: (id) => writtenLinks.push(id) });
		const splitRes = advanceTopicSession(u1.id, { mode: "split" }, {
			chatStore: chats,
			sourceOrganizationStore: env.orgStore,
			settingsStore: stores.settingsStore,
			notes: env.notes,
			isTurnRunning: () => false,
			holdsSession: (id) => id !== u2.chatId,
		});
		assert.equal(splitRes.unitId, "mech-part-2");
		assert.ok(!writtenLinks.includes(u2.chatId), "remotely held sibling must never be written");
		assert.equal(env.chats.getChat(u2.chatId)!.topicLink!.order, 2);
	});
});

describe("topic-service unit action: effective view, guards, opening retry, and tail extraction reuse", () => {
	it("refuses unavailable/incompatible assignments, returns openingPrompt for untouched idle seeds only, and avoids re-reading source", () => {
		const env = makeDataRoot("unit-guards");
		const u1 = env.chats.createChat("1. Start");
		const coordinator = createTopicToolCoordinator({
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, notes: env.notes,
		});
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: u1.id,
			title: "Number Theory",
			tree: createTree(
				[
					{ id: "primes", title: "Primes" },
					{ id: "modular", title: "Modular Arithmetic" },
					{ id: "crypto", title: "RSA" },
				],
				[
					{ from: "primes", to: "modular" },
					{ from: "modular", to: "crypto" },
				],
			),
		}) as TopicPlanToolDetails;

		// Unavailable target (file missing) -> 409
		{
			const org = env.orgStore.read();
			org.folders.find((f) => f.id === init.folderId)!.topic!.unitSessions.modular = "chat_missing_mod";
			env.orgStore.write(org);
			expectAdvanceError(
				() => advanceTopicSession(u1.id, { mode: "unit", unitId: "modular" }, {
					chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
				}),
				409,
				/temporarily unavailable/i,
			);
		}

		// Incompatible link on assigned chat -> 409
		{
			const wrong = env.chats.createChat("Wrong Link");
			env.chats.saveTopicLink?.(wrong.id, { folderId: "folder_other", unitId: "other", order: 1 });
			const org = env.orgStore.read();
			org.folders.find((f) => f.id === init.folderId)!.topic!.unitSessions.modular = wrong.id;
			env.orgStore.write(org);
			expectAdvanceError(
				() => advanceTopicSession(u1.id, { mode: "unit", unitId: "modular" }, {
					chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
				}),
				409,
				/incompatible topic link/i,
			);
			// Clear broken pointer so next check creates cleanly.
			delete org.folders.find((f) => f.id === init.folderId)!.topic!.unitSessions.modular;
			env.orgStore.write(org);
		}

		// Verify source is read once (reused for resolveTopicView, topicHandoff, and flushTailExtraction)
		let sourceReads = 0;
		const spyChats = spyChatStore(env.chats, { onGetChat: (id) => { if (id === u1.id) sourceReads++; } });
		env.chats.saveMessages(u1.id, [assistantMsg([{ type: "text", text: "Primes have only 1 and p as divisors." }])]);
		const flushed: string[] = [];
		const created = advanceTopicSession(u1.id, { mode: "unit", unitId: "modular" }, {
			chatStore: spyChats,
			sourceOrganizationStore: env.orgStore,
			settingsStore: stores.settingsStore,
			notes: env.notes,
			isTurnRunning: () => false,
			allowTailExtractionInTest: true,
			extraction: { runExtraction: async (id: string) => { flushed.push(id); return { extracted: 0, merged: 0, skipped: false }; } } as never,
		});
		assert.equal(created.existing, false);
		assert.equal(created.openingPrompt, "Let's plan and begin Unit 2: Modular Arithmetic.");
		assert.equal(sourceReads, 1, "source chat should only be read once during unit advance + tail flush");
		assert.deepEqual(flushed, [u1.id]);
		const open = advanceTopicSession(u1.id, { mode: "unit", unitId: "modular", intent: "open" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, notes: env.notes,
		});
		assert.equal(open.chatId, created.chatId);
		assert.equal(open.openingPrompt, undefined, "Open lesson never submits the initial turn");

		// Untouched seed retry while idle returns openingPrompt
		const retryIdle = advanceTopicSession(u1.id, { mode: "unit", unitId: "modular" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		assert.equal(retryIdle.existing, true);
		assert.equal(retryIdle.openingPrompt, "Let's plan and begin Unit 2: Modular Arithmetic.");

		// While destination turn is running, openingPrompt is omitted
		const retryBusy = advanceTopicSession(u1.id, { mode: "unit", unitId: "modular" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes,
			isTurnRunning: (id) => id === created.chatId,
		});
		assert.equal(retryBusy.existing, true);
		assert.equal(retryBusy.openingPrompt, undefined);

		// Once destination has real messages, openingPrompt is omitted
		env.chats.saveMessages(created.chatId, [
			...env.chats.getChat(created.chatId)!.messages,
			feedbackMsg("Let's begin modular arithmetic!"),
		]);
		const retryStarted = advanceTopicSession(u1.id, { mode: "unit", unitId: "modular" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		assert.equal(retryStarted.existing, true);
		assert.equal(retryStarted.openingPrompt, undefined);

		// Verify flushTailExtraction skips getChat when knownRecord is supplied
		let flushReads = 0;
		const rec = env.chats.getChat(u1.id)!;
		flushTailExtraction(
			u1.id,
			{
				chatStore: spyChatStore(env.chats, { onGetChat: () => { flushReads++; } }),
				allowTailExtractionInTest: true,
				extraction: { runExtraction: async () => ({ extracted: 0, merged: 0, skipped: false }) } as never,
			},
			rec,
		);
		assert.equal(flushReads, 0);
	});
});

describe("topic-service prerequisite split-chain handoffs", () => {
	function makeCodingPair(nodeId: string, question: string, status: "passed" | "failed", withFeedback = true): LhMessage[] {
		const msgId = `pm_pr_${++seq}`;
		const callId = `pc_pr_${++seq}`;
		const occurrence = { messageId: msgId, contentIndex: 0, toolCallId: callId, toolName: "plugin_code" };
		const snapshot: PluginQuestionSnapshot = {
			protocolVersion: 2,
			requiresGrading: true,
			pluginId: "coding-questions",
			typeId: "code",
			label: "Code check",
			variant: "teach",
			questionId: `pq_pr_${++seq}`,
			occurrence,
			contractVersion: 1,
			input: { type: "check", nodeId, question, payload: { prompt: question } },
			questionSchema: Type.Any(),
			answerSchema: Type.Any(),
			showThinking: false,
			requiresAnswerRefinement: false,
		};
		const details: PluginQuestionAnswer = {
			kind: "plugin-question",
			questionId: snapshot.questionId,
			pluginId: snapshot.pluginId,
			typeId: snapshot.typeId,
			contractVersion: 1,
			answer: { source: "return true;" },
			grading: { result: { status, exitCode: status === "passed" ? 0 : 1 } },
			answeredAt: new Date().toISOString(),
		};
		const pose: LhMessage = {
			...assistantMsg([{ type: "toolCall", id: callId, name: "plugin_code", arguments: snapshot.input as ToolCall["arguments"] }], "toolUse"),
			id: msgId,
			lhQuestions: { "0": snapshot },
		} as LhMessage;
		const result: LhMessage = {
			id: `pr_pr_${++seq}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "plugin_code",
			content: [{ type: "text", text: "ok" }],
			details: details as unknown as ToolCall["arguments"],
			lhQuestionOccurrence: occurrence,
			isError: false,
			timestamp: Date.now(),
		} as unknown as LhMessage;
		return withFeedback ? [pose, result, feedbackMsg(`Coding feedback for ${nodeId}.`)] : [pose, result];
	}

	function withPublicStoreOverrides(env: ReturnType<typeof makeDataRoot>, fn: () => void) {
		const origOrgRead = stores.sourceOrganizationStore.read;
		const origChatGet = stores.chatStore.getChat;
		stores.sourceOrganizationStore.read = () => env.orgStore.read();
		stores.chatStore.getChat = (id) => env.chats.getChat(id);
		try {
			fn();
		} finally {
			stores.sourceOrganizationStore.read = origOrgRead;
			stores.chatStore.getChat = origChatGet;
		}
	}

	it("continues the actual split predecessor even if another prerequisite comes first and has an open question", () => {
		const env = makeDataRoot("split-reordered");
		const deps = {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore,
			notes: env.notes, isTurnRunning: () => false,
		};
		const coordinator = createTopicToolCoordinator(deps);
		const a = env.chats.createChat("1. Exponents");
		const nodes = [{ id: "a", title: "Exponents" }, { id: "b", title: "Functions" }];
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: a.id, title: "Calculus", tree: createTree(nodes, [{ from: "a", to: "b" }]),
		});
		assert.equal(init.ok, true);
		env.chats.saveTree(a.id, createTree([{ id: "inv", title: "Inverting exponentials" }], []));
		env.chats.saveMessages(a.id, [assistantMsg([quizCall("open-a", "inv", "check", "Invert this?")], "toolUse")]);
		const b = advanceTopicSession(a.id, { mode: "unit", unitId: "b" }, deps);
		env.chats.saveTree(b.chatId, createTree([
			{ id: "intro", title: "Domain basics" }, { id: "log", title: "Logarithm inputs" },
		], [{ from: "intro", to: "log" }]));
		env.chats.saveMessages(b.chatId, [
			...env.chats.getChat(b.chatId)!.messages, ...coveredStepMessages("intro"),
			assistantMsg([quizCall("miss-b", "log", "check", "Which inputs?")], "toolUse"),
			answeredQuiz("miss-b", "Which inputs?", false), assistantMsg([], "aborted"),
		]);
		const split = advanceTopicSession(b.chatId, { mode: "split" }, deps);
		const dest = env.chats.getChat(split.chatId)!;
		const expectContinuation = (recap = "") => {
			assert.match(recap, /We'll revisit Logarithm inputs/);
			assert.match(recap, /Next up: Logarithm inputs/);
			assert.doesNotMatch(recap, /Inverting exponentials/);
		};
		expectContinuation(dest.topicLink?.handoffBrief);
		const map = env.orgStore.read().folders.find(f => f.id === split.folderId)!.topic!.tree;
		const revised = coordinator.initOrUpdateTopicPlan({
			chatId: b.chatId, title: "Calculus",
			tree: createTree(map.nodes, [{ from: "a", to: split.unitId }, ...map.edges]),
		});
		assert.equal(revised.ok, true);
		withPublicStoreOverrides(env, () => expectContinuation(publicTopicRecord(dest, env.chats).topicLink?.handoffBrief));
		const runtime = buildTopicRuntimeInstruction(dest, env.orgStore.read(), "teacher", env.chats)!;
		assert.match(runtime, /Resume directly at "Logarithm inputs"/);
		assert.doesNotMatch(runtime, /Inverting exponentials/);
	});

	for (const { kind, predicted, missed } of [
		{ kind: "check", predicted: false, missed: true },
		{ kind: "predict", predicted: false, missed: true },
		{ kind: "predict", predicted: true, missed: true },
		{ kind: "predict", predicted: true, missed: false },
	] as const) {
		it(`keeps a reopened ${kind} in its own lesson after a split (prior prediction: ${predicted}, miss: ${missed})`, () => {
			const env = makeDataRoot(`reopened-ancestor-${kind}-${predicted}-${missed}`);
			const priorPrediction = (step: string) => predicted ? [
				assistantMsg([quizCall("guess-" + step, step, "predict", "Old resolved prediction?")], "toolUse"),
				answeredQuiz("guess-" + step, "Old resolved prediction?"),
			] : [];
			const deps = {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore,
				notes: env.notes, isTurnRunning: () => false,
			};
			const one = env.chats.createChat("Functions");
			env.chats.saveTree(one.id, createTree(
				[{ id: "a", title: "First exercise" }, { id: "b", title: "Domain" }, { id: "c", title: "Range" }],
				[{ from: "a", to: "b" }, { from: "b", to: "c" }],
			));
			env.chats.saveMessages(one.id, [...priorPrediction("a"), ...coveredStepMessages("a")]);
			const two = advanceTopicSession(one.id, { mode: "split" }, deps);
			env.chats.saveMessages(two.chatId, [
				...env.chats.getChat(two.chatId)!.messages,
				...priorPrediction("b"),
				assistantMsg([quizCall("miss-b", "b", "check", "Which inputs?")], "toolUse"),
				answeredQuiz("miss-b", "Which inputs?", !missed), feedbackMsg("Zero is excluded."),
			]);
			const reopen = (id: string, step: string) => env.chats.saveMessages(id, [
				...env.chats.getChat(id)!.messages,
				assistantMsg([quizCall("reopen-" + step, step, kind, "Question in an earlier part?")], "toolUse"),
			]);
			reopen(one.id, "a");
			const three = advanceTopicSession(two.chatId, { mode: "split" }, deps);
			const dest = env.chats.getChat(three.chatId)!;
			const check = (brief = "") => {
				assert.equal(brief.includes("We'll revisit Domain"), missed);
				assert.match(brief, /Next up: Range/);
				assert.doesNotMatch(brief, /We'll pick up|We'll check your prediction/);
			};
			check(dest.topicLink?.handoffBrief);
			const verify = () => {
				withPublicStoreOverrides(env, () => check(publicTopicRecord(dest, env.chats).topicLink?.handoffBrief));
				const runtime = buildTopicRuntimeInstruction(dest, env.orgStore.read(), "teacher", env.chats)!;
				assert.match(runtime, /Resume directly at "Range"/);
				assert.doesNotMatch(runtime, /Open check on|Question in an earlier part|Old resolved prediction/);
			};
			verify();
			reopen(two.chatId, "b");
			verify();
		});
	}

	function runThreePartLogChain(label: string, part2ResolvesWith: "coding" | "native") {
		const env = makeDataRoot(label);
		const coordinator = createTopicToolCoordinator({
			chatStore: env.chats,
			sourceOrganizationStore: env.orgStore,
			notes: env.notes,
		});
		const part1 = env.chats.createChat("1. Functions");
		const init = coordinator.initOrUpdateTopicPlan({
			chatId: part1.id,
			title: "Calculus",
			tree: createTree(
				[
					{ id: "funcs", title: "Functions" },
					{ id: "derivs", title: "Derivatives" },
				],
				[{ from: "funcs", to: "derivs" }],
			),
		}) as TopicPlanToolDetails;
		assert.equal(init.ok, true);

		const missQuestion = "Why must the input of a real logarithm be positive?";
		env.chats.saveTree(
			part1.id,
			createTree(
				[
					{ id: "alpha", title: "Domain basics" },
					{ id: "log", title: "Logarithm inputs" },
					{ id: "gamma", title: "Composition" },
				],
				[
					{ from: "alpha", to: "log" },
					{ from: "log", to: "gamma" },
				],
			),
		);
		env.chats.saveMessages(part1.id, [
			...coveredStepMessages("alpha", "Check domain basics?"),
			assistantMsg([quizCall("q_log_miss", "log", "check", missQuestion)], "toolUse"),
			answeredQuiz("q_log_miss", missQuestion, false),
			assistantMsg([], "aborted"),
		]);

		const split2 = advanceTopicSession(part1.id, { mode: "split" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		const part2 = env.chats.getChat(split2.chatId)!;
		env.chats.saveMessages(part2.id, [
			...part2.messages,
			...(part2ResolvesWith === "coding"
				? makeCodingPair("log", "Implement isValidLogInput(x)", "passed", true)
				: coveredStepMessages("log", "When is ln(x) defined over the reals?")),
		]);

		const split3 = advanceTopicSession(part2.id, { mode: "split" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		const part3 = env.chats.getChat(split3.chatId)!;
		env.chats.saveMessages(part3.id, [
			...part3.messages,
			...coveredStepMessages("gamma", "Check composition?"),
		]);
		const done3 = coordinator.completeCurrentUnit({ chatId: part3.id, summary: "Functions sequence completed." });
		assert.equal(done3.ok, true);

		const part3Brief = buildTopicRuntimeInstruction(env.chats.getChat(part3.id)!, env.orgStore.read(), "teacher", env.chats)!;
		if (part2ResolvesWith === "coding") {
			assert.match(part3Brief, /Why must the input of a real logarithm be positive\?/);
		} else {
			assert.doesNotMatch(part3Brief, /Why must the input of a real logarithm be positive\?/);
		}

		const nextAdv = advanceTopicSession(part3.id, { mode: "unit", unitId: "derivs" }, {
			chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
		});
		return { env, init, part1, part2, part3, nextAdv, missQuestion };
	}

	it("preserves a prerequisite split-chain native miss in planned unit and its later split (creation, refreshed recap, runtime, ongoing goal), while native-pass control clears", () => {
		// Unresolved native miss (Part 2 only passed coding check)
		{
			const { env, part1, part2, nextAdv, missQuestion } = runThreePartLogChain("prereq-split-miss", "coding");
			const nextUnit = env.chats.getChat(nextAdv.chatId)!;

			// Stored learner recap uses the injected chatStore at creation and retains the miss.
			assert.match(nextUnit.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
			assert.doesNotMatch(nextUnit.topicLink?.handoffBrief ?? "", /You checked[^\n]*Logarithm inputs/);

			// Teacher runtime brief at creation retains Part 1's native miss and excludes Part 2's #log from checked.
			const nextBrief = buildTopicRuntimeInstruction(nextUnit, env.orgStore.read(), "teacher", env.chats)!;
			assert.match(nextBrief, new RegExp(missQuestion.replace(/[?()]/g, "\\$&")));
			assert.match(nextBrief, new RegExp(`\\[${part1.id} \\| [^#]+#log\\]`));
			assert.doesNotMatch(nextBrief, new RegExp(`\\[${part2.id} \\| [^#]+#log\\]`));

			// Refreshed learner recap (publicTopicRecord on unopened seed) agrees.
			withPublicStoreOverrides(env, () => {
				const pub = publicTopicRecord(nextUnit, env.chats);
				assert.match(pub.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
				assert.doesNotMatch(pub.topicLink?.handoffBrief ?? "", /You checked[^\n]*Logarithm inputs/);
			});

			// Ongoing planned unit with an explicit active goal preserves both active goal precedence and prerequisite miss.
			env.chats.saveTree(
				nextUnit.id,
				createTree(
					[
						{ id: "rule", title: "Log derivative" },
						{ id: "chain", title: "Chain rule practice" },
					],
					[{ from: "rule", to: "chain" }],
				),
			);
			env.chats.saveMessages(nextUnit.id, [
				...nextUnit.messages,
				{ id: "u_deriv_goal", role: "user", content: [{ type: "text", text: "My goal is to master derivatives of logs." }], timestamp: 5_000 } as LhMessage,
				...coveredStepMessages("rule", "Differentiate ln(x)."),
			]);
			const nextOngoing = env.chats.getChat(nextUnit.id)!;
			const ongoingBrief = buildTopicRuntimeInstruction(nextOngoing, env.orgStore.read(), "teacher", env.chats)!;
			assert.match(ongoingBrief, /master derivatives of logs/);
			assert.match(ongoingBrief, new RegExp(missQuestion.replace(/[?()]/g, "\\$&")));
			assert.doesNotMatch(ongoingBrief, new RegExp(`\\[${part2.id} \\| [^#]+#log\\]`));

			// Splitting the next planned unit itself (destination is mode: "split" of a different planned lesson)
			// still reconstructs the earlier prerequisite split chain.
			const derivSplit = advanceTopicSession(nextUnit.id, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			const derivPart2 = env.chats.getChat(derivSplit.chatId)!;
			assert.match(derivPart2.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
			assert.doesNotMatch(derivPart2.topicLink?.handoffBrief ?? "", /You checked[^\n]*Logarithm inputs/);
			const derivPart2Brief = buildTopicRuntimeInstruction(derivPart2, env.orgStore.read(), "teacher", env.chats)!;
			assert.match(derivPart2Brief, new RegExp(missQuestion.replace(/[?()]/g, "\\$&")));
			assert.doesNotMatch(derivPart2Brief, new RegExp(`\\[${part2.id} \\| [^#]+#log\\]`));
			withPublicStoreOverrides(env, () => {
				const pub2 = publicTopicRecord(derivPart2, env.chats);
				assert.match(pub2.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
				assert.doesNotMatch(pub2.topicLink?.handoffBrief ?? "", /You checked[^\n]*Logarithm inputs/);
			});
			// Ongoing destination split with its own explicit goal keeps both active goal and prerequisite miss.
			env.chats.saveMessages(derivPart2.id, [
				...derivPart2.messages,
				{ id: "u_deriv2_goal", role: "user", content: [{ type: "text", text: "My new goal is to drill chain rule speed." }], timestamp: 9_000 } as LhMessage,
				feedbackMsg("Let's dive into chain rule practice."),
			]);
			const derivPart2OngoingBrief = buildTopicRuntimeInstruction(env.chats.getChat(derivPart2.id)!, env.orgStore.read(), "teacher", env.chats)!;
			assert.match(derivPart2OngoingBrief, /drill chain rule speed/);
			assert.match(derivPart2OngoingBrief, new RegExp(missQuestion.replace(/[?()]/g, "\\$&")));
			assert.doesNotMatch(derivPart2OngoingBrief, new RegExp(`\\[${part2.id} \\| [^#]+#log\\]`));
		}

		// Matching native-pass control clears Part 1's native miss across planned unit and its later split.
		{
			const { env, part2, nextAdv, missQuestion } = runThreePartLogChain("prereq-split-native-pass", "native");
			const nextUnit = env.chats.getChat(nextAdv.chatId)!;
			assert.doesNotMatch(nextUnit.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
			assert.match(nextUnit.topicLink?.handoffBrief ?? "", /You checked[^\n]*Logarithm inputs/);

			const nextBrief = buildTopicRuntimeInstruction(nextUnit, env.orgStore.read(), "teacher", env.chats)!;
			assert.doesNotMatch(nextBrief, new RegExp(missQuestion.replace(/[?()]/g, "\\$&")));
			assert.match(nextBrief, new RegExp(`\\[${part2.id} \\| [^#]+#log\\] Logarithm inputs`));

			withPublicStoreOverrides(env, () => {
				const pub = publicTopicRecord(nextUnit, env.chats);
				assert.doesNotMatch(pub.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
				assert.match(pub.topicLink?.handoffBrief ?? "", /You checked[^\n]*Logarithm inputs/);
			});

			env.chats.saveTree(
				nextUnit.id,
				createTree(
					[
						{ id: "rule", title: "Log derivative" },
						{ id: "chain", title: "Chain rule practice" },
					],
					[{ from: "rule", to: "chain" }],
				),
			);
			env.chats.saveMessages(nextUnit.id, [...nextUnit.messages, ...coveredStepMessages("rule", "Differentiate ln(x).")]);
			const derivSplit = advanceTopicSession(nextUnit.id, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			const derivPart2 = env.chats.getChat(derivSplit.chatId)!;
			assert.doesNotMatch(derivPart2.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
			const derivPart2Brief = buildTopicRuntimeInstruction(derivPart2, env.orgStore.read(), "teacher", env.chats)!;
			assert.doesNotMatch(derivPart2Brief, new RegExp(missQuestion.replace(/[?()]/g, "\\$&")));
			assert.match(derivPart2Brief, new RegExp(`\\[${part2.id} \\| [^#]+#log\\] Logarithm inputs`));
		}
	});

	it("isolates step-id collisions across sibling split chains and prevents older cleared misses or unselected parents from reappearing", () => {
		// 1. Sibling split branch reusing step id "log" keeps its clean checkedKnowledge entry.
		{
			const env = makeDataRoot("prereq-split-sibling-collision");
			const coordinator = createTopicToolCoordinator({
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, notes: env.notes,
			});
			const a1 = env.chats.createChat("1. Branch A");
			const init = coordinator.initOrUpdateTopicPlan({
				chatId: a1.id,
				title: "Joined Calculus",
				tree: createTree(
					[
						{ id: "branch-a", title: "Branch A" },
						{ id: "branch-b", title: "Branch B" },
						{ id: "join", title: "Combined" },
					],
					[
						{ from: "branch-a", to: "join" },
						{ from: "branch-b", to: "join" },
					],
				),
			}) as TopicPlanToolDetails;

			// Branch A: a1 misses native on "log", a2 passes coding on "log", a3 completes.
			const missA = "Why must real log inputs be positive?";
			env.chats.saveTree(
				a1.id,
				createTree(
					[
						{ id: "a0", title: "Branch A intro" },
						{ id: "log", title: "Logarithm inputs" },
						{ id: "a2step", title: "Branch A wrap" },
					],
					[
						{ from: "a0", to: "log" },
						{ from: "log", to: "a2step" },
					],
				),
			);
			env.chats.saveMessages(a1.id, [
				...coveredStepMessages("a0"),
				assistantMsg([quizCall("q_a_log_miss", "log", "check", missA)], "toolUse"),
				answeredQuiz("q_a_log_miss", missA, false),
				assistantMsg([], "aborted"),
			]);
			const a2Adv = advanceTopicSession(a1.id, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			env.chats.saveMessages(a2Adv.chatId, [
				...env.chats.getChat(a2Adv.chatId)!.messages,
				...makeCodingPair("log", "Code checkLog()", "passed", true),
			]);
			const a3Adv = advanceTopicSession(a2Adv.chatId, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			env.chats.saveMessages(a3Adv.chatId, [
				...env.chats.getChat(a3Adv.chatId)!.messages,
				...coveredStepMessages("a2step"),
			]);
			assert.equal(coordinator.completeCurrentUnit({ chatId: a3Adv.chatId, summary: "Branch A done." }).ok, true);

			// Branch B: b1 splits to b2, and b2 cleanly passes native on reused step id "log" ("Sibling log properties").
			const b1Adv = advanceTopicSession(a3Adv.chatId, { mode: "unit", unitId: "branch-b" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			env.chats.saveTree(
				b1Adv.chatId,
				createTree(
					[
						{ id: "b0", title: "Branch B intro" },
						{ id: "log", title: "Sibling log properties" },
					],
					[{ from: "b0", to: "log" }],
				),
			);
			env.chats.saveMessages(b1Adv.chatId, [
				...env.chats.getChat(b1Adv.chatId)!.messages,
				...coveredStepMessages("b0"),
			]);
			const b2Adv = advanceTopicSession(b1Adv.chatId, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			env.chats.saveMessages(b2Adv.chatId, [
				...env.chats.getChat(b2Adv.chatId)!.messages,
				...coveredStepMessages("log", "State the log product rule."),
			]);
			assert.equal(coordinator.completeCurrentUnit({ chatId: b2Adv.chatId, summary: "Branch B done." }).ok, true);

			// Joined planned unit keeps Branch A's miss, excludes Branch A's a2#log from checked,
			// AND preserves Branch B's b2#log in checked.
			const joinAdv = advanceTopicSession(b2Adv.chatId, { mode: "unit", unitId: "join" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			const joinChat = env.chats.getChat(joinAdv.chatId)!;
			assert.match(joinChat.topicLink?.handoffBrief ?? "", /We'll revisit Logarithm inputs\./);
			assert.match(joinChat.topicLink?.handoffBrief ?? "", /Sibling log properties/);
			const joinBrief = buildTopicRuntimeInstruction(joinChat, env.orgStore.read(), "teacher", env.chats)!;
			assert.match(joinBrief, new RegExp(`\\[${a1.id} \\| [^#]+#log\\]`));
			assert.doesNotMatch(joinBrief, new RegExp(`\\[${a2Adv.chatId} \\| [^#]+#log\\]`));
			assert.match(joinBrief, new RegExp(`\\[${b2Adv.chatId} \\| [^#]+#log\\] Sibling log properties`));
			assert.equal(init.ok, true);
		}

		// 2. Older cleared miss in an intermediate part does not reappear when a later part clears it.
		{
			const env = makeDataRoot("prereq-split-no-cleared-reappear");
			const coordinator = createTopicToolCoordinator({
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, notes: env.notes,
			});
			const p1 = env.chats.createChat("1. Multi-clear");
			coordinator.initOrUpdateTopicPlan({
				chatId: p1.id,
				title: "Clears",
				tree: createTree(
					[
						{ id: "u1", title: "Unit 1" },
						{ id: "u2", title: "Unit 2" },
					],
					[{ from: "u1", to: "u2" }],
				),
			});
			const nativeMissQ = "OLD_CLEARED_NATIVE_MISS?";
			const codingMissQ = "OLD_CLEARED_CODING_MISS?";
			env.chats.saveTree(
				p1.id,
				createTree(
					[
						{ id: "a", title: "Step A" },
						{ id: "log", title: "Logarithm inputs" },
						{ id: "c", title: "Step C" },
					],
					[
						{ from: "a", to: "log" },
						{ from: "log", to: "c" },
					],
				),
			);
			env.chats.saveMessages(p1.id, [
				...coveredStepMessages("a"),
				assistantMsg([quizCall("q_old_nat", "log", "check", nativeMissQ)], "toolUse"),
				answeredQuiz("q_old_nat", nativeMissQ, false),
				assistantMsg([], "aborted"),
			]);
			const p2Adv = advanceTopicSession(p1.id, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			// p2 clears native miss AND records a coding miss WITH feedback (so "log" stays in p2.tree).
			env.chats.saveMessages(p2Adv.chatId, [
				...env.chats.getChat(p2Adv.chatId)!.messages,
				...coveredStepMessages("log", "Clear native log check?"),
				...makeCodingPair("log", codingMissQ, "failed", true),
			]);
			const p3Adv = advanceTopicSession(p2Adv.chatId, { mode: "split" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			// p3 revises its plan to include "log" and passes the matching coding check with feedback.
			env.chats.saveTree(
				p3Adv.chatId,
				createTree(
					[
						{ id: "log", title: "Logarithm inputs" },
						{ id: "c", title: "Step C" },
					],
					[{ from: "log", to: "c" }],
				),
			);
			env.chats.saveMessages(p3Adv.chatId, [
				...env.chats.getChat(p3Adv.chatId)!.messages,
				...makeCodingPair("log", "Pass coding log check", "passed", true),
				...coveredStepMessages("c"),
			]);
			assert.equal(coordinator.completeCurrentUnit({ chatId: p3Adv.chatId, summary: "All misses cleared." }).ok, true);

			const u2Adv = advanceTopicSession(p3Adv.chatId, { mode: "unit", unitId: "u2" }, {
				chatStore: env.chats, sourceOrganizationStore: env.orgStore, settingsStore: stores.settingsStore, notes: env.notes, isTurnRunning: () => false,
			});
			const u2Chat = env.chats.getChat(u2Adv.chatId)!;
			assert.doesNotMatch(u2Chat.topicLink?.handoffBrief ?? "", /We'll revisit/);
			const u2Brief = buildTopicRuntimeInstruction(u2Chat, env.orgStore.read(), "teacher", env.chats)!;
			assert.doesNotMatch(u2Brief, /OLD_CLEARED_NATIVE_MISS/);
			assert.doesNotMatch(u2Brief, /OLD_CLEARED_CODING_MISS/);
		}

		// 3. Broken/unselected parent assignment stops the prerequisite split-chain walk.
		{
			const { env, init, part2, nextAdv, missQuestion } = runThreePartLogChain("prereq-split-unselected", "coding");
			const competing = env.chats.createChat("Competing Part 2");
			env.chats.saveTopicLink?.(competing.id, { folderId: init.folderId, unitId: part2.topicLink!.unitId!, order: 2 });
			env.chats.saveTree(competing.id, createTree([{ id: "log", title: "Logarithm inputs" }], []));
			env.chats.saveMessages(competing.id, coveredStepMessages("log", "Clean competing check?"));
			const org = env.orgStore.read();
			const folder = org.folders.find((f) => f.id === init.folderId)!;
			folder.topic!.unitSessions[part2.topicLink!.unitId!] = competing.id;
			env.orgStore.write(org);

			const nextBrief = buildTopicRuntimeInstruction(env.chats.getChat(nextAdv.chatId)!, env.orgStore.read(), "teacher", env.chats)!;
			assert.doesNotMatch(nextBrief, new RegExp(missQuestion.replace(/[?()]/g, "\\$&")));
		}
	});
});
