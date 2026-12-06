/**
 * Cloud sync and upstream 0.8.0's probe hand-over recovery: a session whose
 * record owes the planning hand-over (the prober concluded, then the queue
 * was lost) is recovered only by the device that holds it. Elsewhere the
 * wake would be refused as held, and the pump would retry it for ever; and
 * a queued hand-over must not fire later from a copy that no longer holds
 * the session.
 *
 * This process plays an unpaired copy first, then a paired desktop whose
 * sync state says one session is its own and one is held by the cloud.
 * The turn runner is replaced by a counter: these tests are about what is
 * queued and woken, not about the planning turn itself (upstream's
 * prober-stop-after-probe-done.test.ts runs that end to end).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-probe-handoff-"));
process.env.LH_AUTH_FILE = path.join(TMP, "secrets", "auth.json");
process.env.LH_DATA_DIR = path.join(TMP, "data");

const { stores } = await import("../src/server/stores.ts");
const { listJobs, setTurnRunner, discardChatDeliveries } = await import("../src/server/jobs.ts");
const { probeHandoffOwed } = await import("../src/core/native-messages.ts");
const { buildProbeHandoffSteer } = await import("../src/core/contracts.ts");
const engine = await import("../src/server/sync/engine.ts");
const { writeCloudPairing } = await import("../src/store/sync/pairing.ts");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const DEVICE = "dev_aaaaaaaaaaaaaaaa";
const SERVER = "https://learn.example.com";
const DATA = path.join(TMP, "data");

/** A record whose prober concluded cleanly and whose hand-over was never delivered. */
function concludedProbe(): never[] {
	const call = { ...fauxAssistantMessage([fauxToolCall("probe_done", { assessment: { strands: [], summary: "x" } }, { id: "pd" })], { stopReason: "toolUse" }), id: "pd-call" };
	const result = {
		role: "toolResult", id: "pd-result", toolCallId: "pd", toolName: "probe_done",
		content: [{ type: "text", text: "Concluded." }], isError: false, details: { ok: true }, timestamp: Date.now(),
	};
	return [call, result] as never[];
}

function owingChat(title: string): string {
	const { id } = stores.chatStore.createChat(title);
	stores.chatStore.saveMessages(id, concludedProbe());
	assert.equal(probeHandoffOwed(stores.chatStore.getChat(id)!.messages), true, "the fixture owes a hand-over");
	return id;
}

const queueOf = (chatId: string) => (globalThis as { __lhWakePipeline?: { queues: Map<string, unknown[]> } }).__lhWakePipeline?.queues.get(chatId) ?? [];
const chatBytes = (chatId: string) => fs.readFileSync(path.join(DATA, "chats", `${chatId}.json`), "utf-8");
const jobFiles = () => { try { return fs.readdirSync(path.join(DATA, "jobs")); } catch { return []; } };

/** Wakes the pump asked for, by chat, with the steers each carried. */
const wakes: Array<{ chatId: string; steers: string[] }> = [];
let answer: (chatId: string) => number = () => 200;
setTurnRunner(async (chatId, input) => {
	wakes.push({ chatId, steers: input.type === "steers" ? input.steers.map((steer) => steer.id) : [] });
	return answer(chatId);
});
const wakesOf = (chatId: string) => wakes.filter((wake) => wake.chatId === chatId);
async function until(check: () => boolean, ms = 4000): Promise<void> {
	for (let waited = 0; waited < ms && !check(); waited += 25) await delay(25);
}

let holderName = "";
function pairAndRecord(sessions: Record<string, "mine" | "cloud">): void {
	writeCloudPairing({ version: 1, deviceId: DEVICE, name: "Office PC", server: SERVER, key: "k".repeat(43), pairedAt: 1 });
	fs.mkdirSync(path.join(DATA, "sync"), { recursive: true });
	// The state file is read again when its size changes; a growing name makes sure it does.
	holderName += "x";
	fs.writeFileSync(path.join(DATA, "sync", "desktop.json"), JSON.stringify({
		version: 1, server: SERVER, deviceId: DEVICE, startedAt: 1, backup: null, cursor: 5,
		sessions: Object.fromEntries(Object.entries(sessions).map(([id, who]) => [id, who === "mine"
			? { mine: true, holder: DEVICE, holderName: "Office PC", serverVersion: 1, stamp: null, digest: null }
			: { mine: false, holder: "cloud", holderName, serverVersion: 3, stamp: null, digest: null }])),
	}));
}

describe("an app that isn't paired", () => {
	it("recovers a lost hand-over as upstream does: one wake, with the hand-over", async () => {
		const chatId = owingChat("Unpaired");
		assert.equal(engine.holdsSession(chatId), true);
		try {
			listJobs(chatId);
			listJobs(chatId);
			await until(() => wakesOf(chatId).length > 0);
			assert.deepEqual(wakesOf(chatId), [{ chatId, steers: [buildProbeHandoffSteer(chatId).id] }]);
		} finally {
			discardChatDeliveries(chatId);
		}
	});
});

describe("a paired desktop", () => {
	const held = owingChat("Held by the cloud");
	const mine = owingChat("This PC's own");

	it("does nothing for a session another device holds: nothing queued, no turn, no file written", async () => {
		pairAndRecord({ [mine]: "mine", [held]: "cloud" });
		assert.equal(engine.holdsSession(held), false);
		const before = chatBytes(held);
		const jobsBefore = jobFiles();
		for (let i = 0; i < 3; i++) {
			assert.deepEqual(listJobs(held), []);
			assert.equal(queueOf(held).length, 0, "nothing queued");
			await delay(400);
		}
		await delay(1200); // past the idle grace and a poll: a pump would have woken by now
		assert.equal(queueOf(held).length, 0);
		assert.deepEqual(wakesOf(held), [], "no wake, so no turn");
		assert.equal(chatBytes(held), before, "the record is untouched");
		assert.deepEqual(jobFiles(), jobsBefore, "no job file written");
	});

	it("recovers it for a session this desktop holds, as upstream does", async () => {
		assert.equal(engine.holdsSession(mine), true);
		try {
			listJobs(mine);
			await until(() => wakesOf(mine).length > 0);
			assert.deepEqual(wakesOf(mine), [{ chatId: mine, steers: [buildProbeHandoffSteer(mine).id] }]);
		} finally {
			discardChatDeliveries(mine);
		}
	});

	it("a queued hand-over whose session moved away while it waited is dropped, not retried", async () => {
		const leaving = owingChat("Moves away while its hand-over waits");
		pairAndRecord({ [leaving]: "mine", [held]: "cloud" });
		const seen = wakesOf(leaving).length;
		// The wake finds the session gone (it was handed over while the pump waited
		// for the idle grace), and is refused as held, as handleChatInput refuses it.
		answer = (chatId) => {
			if (chatId !== leaving) return 200;
			pairAndRecord({ [leaving]: "cloud", [held]: "cloud" });
			return 409;
		};
		try {
			listJobs(leaving);
			await until(() => wakesOf(leaving).length > seen);
			assert.equal(wakesOf(leaving).length, seen + 1);
			await delay(2500); // the pump's retries come after 0.5, 1 and 2 s
			assert.equal(wakesOf(leaving).length, seen + 1, "no retry of a wake that can't land");
			assert.equal(queueOf(leaving).length, 0, "nothing left queued to fire later");
		} finally {
			answer = () => 200;
			discardChatDeliveries(leaving);
		}
	});

	it("a wake refused while the session is still here (a turn running) is still retried, as upstream does", async () => {
		const busy = owingChat("Busy once");
		pairAndRecord({ [busy]: "mine", [held]: "cloud" });
		let refusals = 1;
		answer = (chatId) => (chatId === busy && refusals-- > 0 ? 409 : 200);
		try {
			listJobs(busy);
			await until(() => wakesOf(busy).length >= 2);
			assert.equal(wakesOf(busy).length, 2, "refused once, then retried and delivered");
		} finally {
			answer = () => 200;
			discardChatDeliveries(busy);
		}
	});
});

describe("a session leaving this copy (local-work.ts stop())", () => {
	it("drops a hand-over still queued for it and this copy's extraction error, and nothing fires afterwards", async () => {
		await import("../src/server/sync/local-work.ts");
		const { extractionError } = await import("../src/agent/subagents/extraction.ts");
		const work = (globalThis as { __lhSyncEngine?: { localWork?: { stop(chatId: string): void } } }).__lhSyncEngine?.localWork;
		assert.ok(work, "local work is registered");
		const going = owingChat("Given up");
		pairAndRecord({ [going]: "mine" });
		const errors = ((globalThis as { __lhExtractionErrors?: Map<string, string> }).__lhExtractionErrors ??= new Map());
		errors.set(going, "Extraction failed here.");
		assert.equal(extractionError(going), "Extraction failed here.");
		const seen = wakesOf(going).length;
		try {
			listJobs(going); // queued; the pump waits out the idle grace
			assert.equal(queueOf(going).length, 1);
			work.stop(going);
			pairAndRecord({ [going]: "cloud" }); // and the session is the other device's now
			assert.equal(queueOf(going).length, 0, "the queued hand-over is gone");
			assert.equal(extractionError(going), null, "this copy's old extraction error is gone");
			await delay(1800);
			assert.equal(wakesOf(going).length, seen, "nothing fires after it left");
		} finally {
			discardChatDeliveries(going);
		}
	});
});

describe("coming back after the 409 guard dropped what it owed", () => {
	it("the hand-over and a pending job result are queued again from the record and the job file", async () => {
		const back = owingChat("Leaves, then comes back");
		const result = { brief: "A brief.", sources: [] };
		const job = stores.jobStore.createJob({ kind: "research", chatId: back, toolCallId: "tc_back" });
		stores.jobStore.updateJob(job.id, { status: "done", result, delivery: { kind: "result", status: "pending" } });
		const { buildSubagentSteer } = await import("../src/core/contracts.ts");
		const owed = [buildProbeHandoffSteer(back).id, buildSubagentSteer(stores.jobStore.getJob(job.id)!, result as never).id];
		pairAndRecord({ [back]: "mine" });
		answer = (chatId) => {
			if (chatId !== back) return 200;
			pairAndRecord({ [back]: "cloud" });
			return 409;
		};
		try {
			listJobs(back);
			await until(() => wakesOf(back).length > 0);
			assert.deepEqual(wakesOf(back).map((wake) => wake.steers), [owed], "the first wake carried both, and was refused as held");
			await delay(600);
			assert.equal(queueOf(back).length, 0, "dropped from memory");
			answer = () => 200;
			pairAndRecord({ [back]: "mine" }); // it comes back to this device
			listJobs(back); // the lesson's next read of its jobs
			await until(() => wakesOf(back).length > 1);
			assert.deepEqual(wakesOf(back).map((wake) => wake.steers), [owed, owed], "both owed again, from the files, nothing in memory suppressing them");
			assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "pending", "the job file kept its pending delivery throughout");
		} finally {
			answer = () => 200;
			discardChatDeliveries(back);
		}
	});
});

describe("a desktop handing a session over (desktop-sync.ts step 4, through the real engine)", () => {
	/** A stand-in server: one hand-over asked for; the release PUT waits for the test. */
	function fakeServer(target: string) {
		let releaseSeen = false;
		let settle!: (response: Response) => void;
		const released = new Promise<Response>((resolve) => { settle = resolve; });
		const original = globalThis.fetch;
		globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const body = typeof init?.body === "string" ? JSON.parse(init.body) as { release?: boolean } : {};
			if (url.pathname === "/api/sync/sessions" && init?.method === "POST") return Response.json({ seq: 6, changes: [], handovers: [target] });
			if (init?.method === "PUT" && body.release) { releaseSeen = true; return released; }
			if (init?.method === "PUT") return Response.json({ holder: DEVICE, holderName: "Office PC", version: 2 });
			return Response.json({});
		}) as typeof fetch;
		return {
			releaseSeen: () => releaseSeen,
			settle,
			restore: () => { globalThis.fetch = original; },
		};
	}

	it("starts no turn for it while the release is under way, though it still reads as held here", async () => {
		await import("../src/server/sync/local-work.ts");
		const going = owingChat("Handed over");
		pairAndRecord({ [going]: "mine" });
		const server = fakeServer(going);
		try {
			const tick = engine.desktopSync().tick();
			await until(() => server.releaseSeen());
			assert.ok(server.releaseSeen(), "the release PUT is under way");
			assert.equal(engine.holdsSession(going), true, "still held here while the PUT is out");
			assert.equal(engine.releasingSession(going), true);
			// stop() wrote to the job store, the open lesson reads its jobs again:
			listJobs(going);
			assert.equal(queueOf(going).length, 0, "nothing queued");
			await delay(1800); // past the wake's idle grace: a slow release (a picture upload)
			assert.deepEqual(wakesOf(going), [], "no turn started for a session on its way out");
			server.settle(Response.json({ holder: "cloud", holderName: null, version: 4 }));
			const outcome = await tick;
			assert.ok(outcome.ok && outcome.handed.includes(going), JSON.stringify(outcome));
			assert.equal(engine.holdsSession(going), false);
			assert.equal(engine.releasingSession(going), false, "the mark is gone once the state says where it went");
		} finally {
			server.restore();
			discardChatDeliveries(going);
		}
	});

	it("a release that fails leaves the session here, and recovery works again", async () => {
		const staying = owingChat("Release fails");
		pairAndRecord({ [staying]: "mine" });
		const server = fakeServer(staying);
		try {
			const tick = engine.desktopSync().tick();
			await until(() => server.releaseSeen());
			assert.equal(engine.releasingSession(staying), true);
			server.settle(new Response("Bad gateway", { status: 502 }));
			await tick;
			assert.equal(engine.releasingSession(staying), false, "cleared after a failed release");
			assert.equal(engine.holdsSession(staying), true, "and the session is still this desktop's");
			listJobs(staying);
			await until(() => wakesOf(staying).length > 0);
			assert.deepEqual(wakesOf(staying), [{ chatId: staying, steers: [buildProbeHandoffSteer(staying).id] }]);
		} finally {
			server.restore();
			discardChatDeliveries(staying);
		}
	});
});
