// FORK (multi-session topics): keep browsing, starting and resuming distinct.
import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTopicSeedMessages, createTree, newUserMessage, projectView, topicNavigation, topicSeedId, type TopicMeta } from "../src/core/index.ts";
import { takeTopicOpening, topicDestination } from "../components/topic-opening.ts";
import { ProbeDoneCard } from "../components/artifacts/probe-done-card.tsx";
import { SessionModel } from "../components/session-core.ts";

const tree = createTree(
	["base", "side", "left", "right", "join"].map(id => ({ id, title: id.toUpperCase() })),
	[{ from: "base", to: "left" }, { from: "base", to: "right" }, { from: "left", to: "join" }, { from: "right", to: "join" }],
);
function topic(...completedUnitIds: string[]): TopicMeta {
	return { tree, unitSessions: { base: "first", left: "second" }, completedUnitIds, updatedAt: "now" };
}
const assessment = { strands: [{ strand: "Earlier", assessment: "We checked functions." }] };

test("Continue resumes the current lesson, then prioritizes successors and offers other ready branches", () => {
	const early = topicNavigation(topic(), "left", { left: "needs-review" });
	assert.equal(early.recommended?.chatId, "second");
	assert.equal(early.recommended?.state, "needs-review");
	assert.deepEqual(early.recommended?.missing, ["BASE"]);
	const nav = topicNavigation(topic("base"), "base");
	assert.equal(nav.recommended?.unitId, "left");
	assert.equal(nav.reason, "Builds on this lesson");
	assert.deepEqual(nav.alternatives.map(c => c.unitId), ["right", "side"]);
	assert.deepEqual(nav.choices.find(c => c.unitId === "join")?.missing, ["LEFT", "RIGHT"]);
	const onlySide = topicNavigation(topic("base"), "base", {}, ["left", "right"]);
	assert.equal(onlySide.recommended?.unitId, "side");
	const waiting = topicNavigation(topic("base", "side", "left"), "base", {}, ["right"]);
	assert.equal(waiting.recommended, undefined);
	assert.equal(waiting.complete, false);
	const done = topicNavigation(topic(...tree.nodes.map(n => n.id)), "join");
	assert.equal(done.complete, true);
	assert.equal(done.recommended, undefined);
});

test("automatic opening accepts only the original, successful synthetic tool pairs", () => {
	const unit = buildTopicSeedMessages({ assessment });
	const split = buildTopicSeedMessages({ assessment, splitPlanTree: tree });
	for (const messages of [unit, split]) {
		assert.equal(topicSeedId(messages), messages[0]!.id);
		assert.equal(topicSeedId([...messages, newUserMessage("Begin")]), undefined);
		assert.equal(topicSeedId(messages.map(m => m.role === "toolResult" ? { ...m, details: { ok: false } } : m)), undefined);
		assert.equal(topicSeedId(messages.map(m => m.role === "toolResult" ? { ...m, toolCallId: "unrelated" } : m)), undefined);
	}
	assert.equal(topicSeedId(split.map(m => m.role === "custom" ? { ...m, details: {} } : m)), undefined);
});

test("the one-click prompt is local, single-use, and bound to the chosen lesson", () => {
	const dest = new URL(topicDestination("chat_b", "begin lesson"), "http://localhost");
	assert.doesNotMatch(dest.href, /begin|lesson/);
	assert.equal(takeTopicOpening("chat_b", "?topicStart=stale"), undefined);
	assert.equal(takeTopicOpening("chat_c", dest.search), undefined);
	assert.equal(takeTopicOpening("chat_b", dest.search), "begin lesson");
	assert.equal(takeTopicOpening("chat_b", dest.search), undefined);
	const superseded = new URL(topicDestination("chat_b", "begin"), dest);
	assert.equal(topicDestination("chat_c"), "/chat/chat_c");
	assert.equal(takeTopicOpening("chat_b", superseded.search), undefined);
});

test("only the synthetic probe projects as a previous-lessons recap", () => {
	Object.assign(globalThis, { React });
	const seed = buildTopicSeedMessages({ assessment });
	for (const synthetic of [true, false]) {
		const history = synthetic ? seed : seed.map(m => m.role === "assistant" ? { ...m, model: "ordinary" } : m);
		const part = projectView(history).flatMap(m => m.parts).find(p => p.type === "tool-probe_done");
		assert.ok(part);
		const html = renderToStaticMarkup(<ProbeDoneCard part={part} />);
		assert.equal(html.includes("From the previous lessons"), synthetic);
		assert.equal(html.includes("Probe assessment"), !synthetic);
		assert.equal(Boolean(topicSeedId(history)), synthetic);
	}
});

test("a stale Start is never retried by the running-turn polling loop", async () => {
	const calls: string[] = [];
	const model = new SessionModel({
		chatId: "chat_b", initialMessages: [], waitMaxMs: 5, pollMs: 1,
		fetch: async url => {
			calls.push(String(url));
			return String(url) === "/api/chat" ? Response.json({ error: "Changed lesson" }, { status: 409 }) :
				Response.json({ turnInFlight: false });
		},
	});
	const start = { type: "text" as const, text: "Begin", topicSeed: "old" };
	assert.equal((await model.postInputEvent(start)).status, 409);
	assert.deepEqual(calls, ["/api/chat"]);
});
