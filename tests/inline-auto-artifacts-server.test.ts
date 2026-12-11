/**
 * Inline auto-loading demos & figures (server half):
 *   - POST /api/chats/:id/artifact-ui persists `ui.inverted` onto `JobRecord.ui`
 *     and any queued `SteerMessage` before `steer_<jobId>` lands in `chat.messages`.
 *   - Queued steers receive `JobRecord.ui` even if `buildSubagentSteer` ran before
 *     the toggle (`deliverJobResult` / `queueSteer` race guard) and reflect live
 *     updates across idle-wake and live-agent (`registerLiveAgent`) delivery.
 *   - Unknown `steer_<jobId>`, cross-chat jobs, and `research`/`pdf` jobs 400.
 *   - Post-delivery toggles still update `chat.messages` via `setSteerUiInverted`
 *     and keep `JobRecord.ui.inverted` aligned.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";

// Set LH_DATA_DIR before any config-loading import so no stray files land in app data.
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-inline-auto-artifacts-"));
process.env.LH_DATA_DIR = TMP_DATA;

type PostRoute = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

let POST: PostRoute;
let stores: typeof import("../src/server/stores.ts").stores;
let jobsServer: typeof import("../src/server/jobs.ts");
let turnLiveness: typeof import("../src/server/turn-liveness.ts");
let contracts: typeof import("../src/core/contracts.ts");

const trackedChats: string[] = [];

before(async () => {
	const route = await import("../app/api/chats/[id]/artifact-ui/route.ts");
	POST = route.POST;
	({ stores } = await import("../src/server/stores.ts"));
	jobsServer = await import("../src/server/jobs.ts");
	turnLiveness = await import("../src/server/turn-liveness.ts");
	contracts = await import("../src/core/contracts.ts");
});

afterEach(() => {
	for (const chatId of trackedChats) {
		jobsServer.discardChatDeliveries(chatId);
		jobsServer.unregisterLiveAgent(chatId);
		turnLiveness.endTurn(chatId);
	}
	jobsServer.setTurnRunner(async () => 200);
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function postArtifactUi(chatId: string, messageId: string, inverted: boolean): Promise<Response> {
	return POST(
		new Request(`http://test/api/chats/${chatId}/artifact-ui`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ input: { messageId, inverted } }),
		}),
		{ params: Promise.resolve({ id: chatId }) },
	);
}

function pendingQuestionMessages(toolCallId = "quiz-1") {
	return [
		{ id: "u1", role: "user", content: "teach me", timestamp: 1 } as never,
		{
			id: "a1",
			role: "assistant",
			content: [{ type: "toolCall", id: toolCallId, name: "quiz", arguments: { question: "q?", choices: ["a", "b"] } as never }],
			api: "openai-completions",
			provider: "openrouter",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			stopReason: "toolUse",
			timestamp: 1,
		} as never,
	];
}

function answeredQuestionMessage(toolCallId = "quiz-1") {
	return {
		id: `res_${toolCallId}`,
		role: "toolResult",
		toolCallId,
		toolName: "quiz",
		content: [{ type: "text", text: "answered" }],
		details: { answer: "a", correct: true, explanation: "" },
		isError: false,
		timestamp: 2,
	} as never;
}

function wirePersistingTurnRunner(seenSteers: import("../src/core/contracts.ts").SteerMessage[] = []): void {
	jobsServer.setTurnRunner(async (chatId, input) => {
		if (input.type === "steers") {
			const steers = input.steers as import("../src/core/contracts.ts").SteerMessage[];
			seenSteers.push(...steers);
			const record = stores.chatStore.getChat(chatId);
			if (record) {
				stores.chatStore.saveMessages(chatId, [
					...record.messages,
					...steers.filter((s) => !contracts.steerDelivered(record.messages, s.id)),
				]);
			}
		}
		return 200;
	});
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("inline auto-loading demos & figures backend", () => {
	it("persists ui.inverted onto JobRecord and queued demo SteerMessage before idle-wake delivery", async () => {
		const chat = stores.chatStore.createChat("Pre-delivery demo invert");
		trackedChats.push(chat.id);
		stores.chatStore.saveMessages(chat.id, pendingQuestionMessages("quiz-demo"));

		const job = stores.jobStore.createJob({ kind: "demo", chatId: chat.id, toolCallId: "call-demo-1" });
		const result = { title: "Spring", html: "<p>spring</p>", tested: true as const };
		stores.jobStore.updateJob(job.id, {
			result,
			status: "done",
			activity: "finished",
			delivery: { kind: "result", status: "pending" },
		});

		const fired: import("../src/core/contracts.ts").SteerMessage[] = [];
		wirePersistingTurnRunner(fired);

		const steer = contracts.buildSubagentSteer(job, result);
		const delivery = jobsServer.deliverJobResult(steer);
		await delay(150);

		// Toggle off while steer_<jobId> is still queued behind the open quiz.
		const offRes = await postArtifactUi(chat.id, steer.id, false);
		assert.equal(offRes.status, 200);
		assert.deepEqual(await offRes.json(), { ok: true });
		assert.deepEqual(stores.jobStore.getJob(job.id)?.ui, { inverted: false });

		// Toggle back on, then back off to verify repeated updates before delivery.
		assert.equal((await postArtifactUi(chat.id, steer.id, true)).status, 200);
		assert.deepEqual(stores.jobStore.getJob(job.id)?.ui, { inverted: true });
		assert.equal((await postArtifactUi(chat.id, steer.id, false)).status, 200);
		assert.deepEqual(stores.jobStore.getJob(job.id)?.ui, { inverted: false });
		assert.equal(
			stores.chatStore.getChat(chat.id)!.messages.some((m) => m.id === steer.id),
			false,
			"steer is not yet in chat.messages",
		);

		// Resolve the open question so the wake delivers the queued steer.
		const current = stores.chatStore.getChat(chat.id)!;
		stores.chatStore.saveMessages(chat.id, [...current.messages, answeredQuestionMessage("quiz-demo")]);
		await delivery;

		assert.equal(fired.length, 1);
		assert.equal((fired[0]!.details as { ui?: { inverted?: boolean } }).ui?.inverted, false);
		const persisted = stores.chatStore.getChat(chat.id)!.messages.find((m) => m.id === steer.id) as
			| { details?: { ui?: { inverted?: boolean } } }
			| undefined;
		assert.equal(persisted?.details?.ui?.inverted, false, "delivered steer in chat.messages preserves ui.inverted");
		assert.equal(stores.jobStore.getJob(job.id)?.delivery?.status, "delivered");
	});

	it("preserves ui.inverted when handed to a live answer run and updates in-place before persist", async () => {
		const chat = stores.chatStore.createChat("Pre-delivery visual live handoff");
		trackedChats.push(chat.id);
		stores.chatStore.saveMessages(chat.id, pendingQuestionMessages("quiz-visual"));

		const job = stores.jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "call-vis-1" });
		const result = { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>' };
		stores.jobStore.updateJob(job.id, {
			result,
			status: "done",
			activity: "finished",
			delivery: { kind: "result", status: "pending" },
		});

		const delivery = jobsServer.deliverJobResult(contracts.buildSubagentSteer(job, result));
		await delay(150);

		assert.equal((await postArtifactUi(chat.id, `steer_${job.id}`, false)).status, 200);
		assert.deepEqual(stores.jobStore.getJob(job.id)?.ui, { inverted: false });

		const handed: import("../src/core/contracts.ts").SteerMessage[] = [];
		assert.equal(turnLiveness.beginTurn(chat.id), true);
		jobsServer.registerLiveAgent(chat.id, { steer: (m: unknown) => handed.push(m as never) } as never);
		assert.equal(handed.length, 1);
		assert.equal((handed[0]!.details as { ui?: { inverted?: boolean } }).ui?.inverted, false);

		// Even after agent.steer received the object, a toggle before persist updates details.ui in place.
		assert.equal((await postArtifactUi(chat.id, `steer_${job.id}`, true)).status, 200);
		assert.equal((handed[0]!.details as { ui?: { inverted?: boolean } }).ui?.inverted, true);

		const savedSteer = handed[0]!;
		stores.chatStore.saveMessages(chat.id, [...stores.chatStore.getChat(chat.id)!.messages, savedSteer as never]);
		jobsServer.unregisterLiveAgent(chat.id);
		jobsServer.settleSteers(chat.id, [savedSteer]);
		turnLiveness.endTurn(chat.id);
		await delivery;

		const persisted = stores.chatStore.getChat(chat.id)!.messages.find((m) => m.id === `steer_${job.id}`) as
			| { details?: { ui?: { inverted?: boolean } } }
			| undefined;
		assert.equal(persisted?.details?.ui?.inverted, true);
	});

	it("merges JobRecord.ui when deliverJobResult receives a steer built before an artifact-ui toggle", async () => {
		const chat = stores.chatStore.createChat("Race between buildSubagentSteer and deliverJobResult");
		trackedChats.push(chat.id);
		stores.chatStore.saveMessages(chat.id, [{ id: "u1", role: "user", content: "hi", timestamp: 1 } as never]);

		const job = stores.jobStore.createJob({ kind: "demo", chatId: chat.id, toolCallId: "call-race-1" });
		const result = { title: "Race", html: "<p>race</p>", tested: true as const };
		stores.jobStore.updateJob(job.id, {
			result,
			status: "done",
			activity: "finished",
			delivery: { kind: "result", status: "pending" },
		});

		// Built before toggle (no ui on details).
		const staleSteer = contracts.buildSubagentSteer(job, result);
		assert.equal((staleSteer.details as { ui?: unknown }).ui, undefined);

		assert.equal((await postArtifactUi(chat.id, staleSteer.id, false)).status, 200);
		assert.deepEqual(stores.jobStore.getJob(job.id)?.ui, { inverted: false });

		wirePersistingTurnRunner();
		await jobsServer.deliverJobResult(staleSteer);

		const persisted = stores.chatStore.getChat(chat.id)!.messages.find((m) => m.id === staleSteer.id) as
			| { details?: { ui?: { inverted?: boolean } } }
			| undefined;
		assert.equal(persisted?.details?.ui?.inverted, false);
		// Also verify buildSubagentSteer recovery path carries job.ui directly.
		const rebuilt = contracts.buildSubagentSteer(stores.jobStore.getJob(job.id)!, result);
		assert.deepEqual((rebuilt.details as { ui?: { inverted?: boolean } }).ui, { inverted: false });
	});

	it("rejects (400) unknown steer_<jobId>, cross-chat jobs, and research/pdf jobs", async () => {
		const chatA = stores.chatStore.createChat("Chat A");
		const chatB = stores.chatStore.createChat("Chat B");
		trackedChats.push(chatA.id, chatB.id);

		const foreignDemo = stores.jobStore.createJob({ kind: "demo", chatId: chatB.id, toolCallId: "c-foreign" });
		const researchJob = stores.jobStore.createJob({ kind: "research", chatId: chatA.id, toolCallId: "c-res" });
		const pdfJob = stores.jobStore.createJob({ kind: "pdf", chatId: chatA.id, toolCallId: "c-pdf" });

		for (const badId of [
			"steer_",
			"steer_job_does_not_exist",
			"steer_../escape",
			`steer_${foreignDemo.id}`,
			`steer_${researchJob.id}`,
			`steer_${pdfJob.id}`,
		]) {
			const res = await postArtifactUi(chatA.id, badId, false);
			assert.equal(res.status, 400, `expected 400 for ${badId}`);
		}

		assert.equal(stores.jobStore.getJob(foreignDemo.id)?.ui, undefined);
		assert.equal(stores.jobStore.getJob(researchJob.id)?.ui, undefined);
		assert.equal(stores.jobStore.getJob(pdfJob.id)?.ui, undefined);
	});

	it("still updates chat.messages when steer_<jobId> is already delivered and keeps JobRecord.ui aligned", async () => {
		const chat = stores.chatStore.createChat("Post-delivery sync");
		trackedChats.push(chat.id);

		const job = stores.jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "call-post-1" });
		const result = { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"></svg>' };
		stores.jobStore.updateJob(job.id, {
			result,
			status: "done",
			activity: "finished",
			delivery: { kind: "result", status: "delivered" },
			ui: { inverted: false },
		});
		const deliveredSteer = contracts.buildSubagentSteer(stores.jobStore.getJob(job.id)!, result);
		stores.chatStore.saveMessages(chat.id, [deliveredSteer as never]);

		const res = await postArtifactUi(chat.id, deliveredSteer.id, true);
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { ok: true });

		const savedMsg = stores.chatStore.getChat(chat.id)!.messages.find((m) => m.id === deliveredSteer.id) as
			| { details?: { ui?: { inverted?: boolean } } }
			| undefined;
		assert.equal(savedMsg?.details?.ui?.inverted, true);
		assert.equal(stores.jobStore.getJob(job.id)?.ui?.inverted, true);

		assert.equal((await postArtifactUi(chat.id, deliveredSteer.id, false)).status, 200);
		const savedMsg2 = stores.chatStore.getChat(chat.id)!.messages.find((m) => m.id === deliveredSteer.id) as
			| { details?: { ui?: { inverted?: boolean } } }
			| undefined;
		assert.equal(savedMsg2?.details?.ui?.inverted, false);
		assert.equal(stores.jobStore.getJob(job.id)?.ui?.inverted, false);
	});
});
