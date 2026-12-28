/**
 * FORK (protocol 3): paired copies replay actions rather than exchanging the
 * derived graph and schedules. Preserve the pre-v0.9.1 interpretation until
 * a protocol change can distinguish old history from new actions.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { applyChange, emptyLedgers, memoryGraphStore } from "../src/core/sync/graph-log.ts";
import { replayProposition, type FlashcardsScheduler } from "../src/core/sync/flashcards-replay.ts";
import { SYNC_PROTOCOL_VERSION } from "../src/core/sync/protocol.ts";

test("protocol 3 replays the original simplify-chains operation when a co-premise is missing", () => {
	assert.equal(SYNC_PROTOCOL_VERSION, 3);
	const chain = (id: string, premises: string[], conclusion: string, hour: number) => ({
		id, premises, conclusion, createdAt: new Date(Date.UTC(2026, 0, 1, hour)).toISOString(),
		provenance: [{ chatId: "chat_1", messageId: "" }],
	});
	const store = memoryGraphStore({
		...emptyLedgers(),
		chains: [chain("arg_abx", ["a", "b"], "x", 1), chain("arg_xy", ["x"], "y", 2), chain("arg_ay", ["a"], "y", 3)],
	});
	applyChange(store, { kind: "simplify-chains" });
	assert.deepEqual(store.readChains().map(c => c.id).sort(), ["arg_abx", "arg_xy"]);
});

test("protocol 3 replays Again then Good as graduation on the default learning steps", () => {
	const scheduler: FlashcardsScheduler = createRequire(import.meta.url)("../plugins/flashcards/src/scheduler.cjs");
	const start = new Date(2026, 0, 1, 12).getTime();
	const result = replayProposition(start, [
		{ id: "again", cueId: "cue", rating: 1, at: start, settings: {} },
		{ id: "good", cueId: "cue", rating: 3, at: start + 60_000, settings: {} },
	], scheduler);
	assert.equal(result.schedule.state, 2);
	assert.equal(result.schedule.scheduled_days, 1);
	assert.equal(result.learningCueId, null);
});
