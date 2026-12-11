/**
 * End-to-end Google Antigravity `allowBackgroundUse` consent & CLI isolation tests:
 *  - `automaticFollowUpAllowed` and live foreground `Agent` queue revocation when
 *    `allowBackgroundUse` is off or revoked after handoff, plus immediate wakeup
 *    when `allowBackgroundUse` is re-enabled via `antigravityLogin().consent(true)`.
 *  - `jobRunner.runJob` (Researcher, Demo, Visual) and `formatExtractionError`
 *    refusing background work cleanly without spawning `agy` when background use is off.
 *  - `interpretOnEngine` (Voice View) and `createPluginInference` one-shot calls
 *    omitting `sessionId` for `ANTIGRAVITY_PROVIDER`.
 *  - `contextLimitForModel` (StatsBar) reading `cliContextWindow` for `antigravity:*`.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { contextLimitForModel } from "../components/stats-bar.tsx";
import { ANTIGRAVITY_BACKGROUND_OFF_ERROR } from "../src/agent/antigravity/bridge.ts";
import { piEngineForSpec, piModels } from "../src/agent/models.ts";
import { formatExtractionError } from "../src/agent/subagents/extraction.ts";
import { createJobRunner } from "../src/agent/subagents/runner.ts";
import { buildSubagentSteer, type RolePins, type SteerMessage } from "../src/core/contracts.ts";
import { ANTIGRAVITY_PROVIDER } from "../src/core/contracts/antigravity.ts";
import { toLlmMessages } from "../src/core/native-messages.ts";
import { BACKGROUND_MODEL_ROLES } from "../src/core/settings.ts";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-antigravity-background-"));
const fakeAgy = path.join(directory, process.platform === "win32" ? "agy.exe" : "agy");
fs.writeFileSync(
	fakeAgy,
	"#!/bin/sh\necho 'unexpected agy spawn' >&2\nexit 99\n",
	{ mode: 0o755 },
);
const savedPath = process.env.PATH;
process.env.PATH = savedPath ? `${directory}${path.delimiter}${savedPath}` : directory;
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { stores } = await import("../src/server/stores.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const {
	automaticFollowUpAllowed,
	deliverJobResult,
	discardChatDeliveries,
	registerLiveAgent,
	settleSteers,
	setTurnRunner,
	steerLiveChat,
	unregisterLiveAgent,
} = await import("../src/server/jobs.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { antigravityLogin } = await import("../src/server/antigravity-login.ts");
const { notifyAntigravityChange } = await import("../src/server/antigravity-config.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { interpretOnEngine } = await import("../src/server/voice-interpret.ts");
const { createPluginInference } = await import("../src/server/plugin-inference.ts");

after(() => {
	fs.rmSync(directory, { recursive: true, force: true });
	if (savedPath === undefined) delete process.env.PATH;
	else process.env.PATH = savedPath;
});

function setAntigravityConsent(enabled: boolean, allowBackgroundUse: boolean): void {
	const current = stores.settingsStore.readSettings() ?? { version: 1 };
	stores.settingsStore.writeSettings({
		...current,
		antigravity: { enabled, allowBackgroundUse },
	});
	notifyAntigravityChange();
}

for (const revokeAfterQueue of [false, true]) {
	test(`antigravity mixed learner+automatic queue: foreground runs, automatic result stays deferred (${revokeAfterQueue ? "revoked after handoff" : "initially off"}), and consent wakes it`, { timeout: 5000 }, async () => {
		setAntigravityConsent(true, revokeAfterQueue);
		const model = piModels().getModel(ANTIGRAVITY_PROVIDER, "gemini-4-neon")!;
		const chat = stores.chatStore.createChat("Antigravity mixed queue");
		stores.chatStore.saveSettings(chat.id, { model: { provider: ANTIGRAVITY_PROVIDER, id: model.id } });

		const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "agy-job-call" });
		const result = { brief: "Antigravity research result", sources: [] };
		stores.jobStore.updateJob(job.id, { status: "done", result, delivery: { kind: "result", status: "pending" } });
		const steer = buildSubagentSteer(job, result);

		const contexts: string[] = [];
		const agent = new Agent({
			initialState: {
				model,
				messages: [{ id: "agy-initial", role: "user", content: "Initial learner input", timestamp: 1 } as AgentMessage],
			},
			convertToLlm: toLlmMessages,
			streamFn: () => {
				contexts.push(JSON.stringify(agent.state.messages));
				const stream = new AssistantMessageEventStream();
				const output: AssistantMessage = {
					role: "assistant",
					provider: ANTIGRAVITY_PROVIDER,
					api: model.api,
					model: model.id,
					content: [{ type: "text", text: "Foreground response" }],
					stopReason: "stop",
					timestamp: 2,
					usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				};
				stream.push({ type: "start", partial: output });
				stream.push({ type: "done", reason: "stop", message: output });
				stream.end();
				return stream;
			},
		});

		let wakes = 0;
		setTurnRunner(async (chatId, input) => {
			wakes++;
			if (input.type === "steers") {
				stores.chatStore.saveMessages(chatId, [...stores.chatStore.getChat(chatId)!.messages, ...input.steers]);
			}
			return 200;
		});

		try {
			assert.ok(beginTurn(chat.id));
			registerLiveAgent(chat.id, agent);
			const delivered = deliverJobResult(steer);
			assert.ok(steerLiveChat(chat.id, { id: "agy-live-learner", role: "user", content: "Continue my lesson", timestamp: 3 } as never));

			if (revokeAfterQueue) {
				const res = await antigravityLogin().consent(false);
				assert.equal(res.ok, true);
			}
			assert.equal(automaticFollowUpAllowed(chat.id, agent), false);
			await agent.continue();

			assert.equal(contexts.length, 1);
			assert.ok(contexts[0]!.includes("Continue my lesson"));
			assert.ok(!contexts[0]!.includes(steer.id), "automatic steer must not enter foreground batch while consent is off");

			const persisted = persistTurn(stores.chatStore, chat.id, 0, agent.state.messages, false);
			unregisterLiveAgent(chat.id);
			endTurn(chat.id);
			settleSteers(chat.id, persisted);
			await new Promise((resolve) => setImmediate(resolve));

			assert.equal(wakes, 0, "no background wake spin while consent is off");
			assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "pending");

			const enabledRes = await antigravityLogin().consent(true);
			assert.equal(enabledRes.ok, true);
			await delivered;
			assert.equal(wakes, 1, "re-enabling Allow background use immediately wakes parked steers");
			assert.equal(stores.jobStore.getJob(job.id)!.status, "done");
		} finally {
			unregisterLiveAgent(chat.id);
			endTurn(chat.id);
			discardChatDeliveries(chat.id);
		}
	});
}

test("jobRunner refuses background Demo/Research jobs without spawning agy when allowBackgroundUse is false, and formatExtractionError classifies background-off", async () => {
	setAntigravityConsent(true, false);
	assert.equal(providerKeyPresent(ANTIGRAVITY_PROVIDER), true, "foreground availability stays true");

	const chat = stores.chatStore.createChat("Demo background off");
	const deliveredSteers: SteerMessage[] = [];
	const runner = createJobRunner({
		chatStore: stores.chatStore,
		jobStore: stores.jobStore,
		deliver: async (steer) => { deliveredSteers.push(steer); },
		engineFor: () => piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" }, true),
		providerKeyMissing: () => null,
	});

	const demoJob = stores.jobStore.createJob({
		kind: "demo",
		chatId: chat.id,
		toolCallId: "demo-call-1",
		input: { title: "Pendulum", brief: "Simple pendulum" },
	});
	await runner.runJob(demoJob.id, { title: "Pendulum", brief: "Simple pendulum" });

	const finished = stores.jobStore.getJob(demoJob.id)!;
	assert.equal(finished.status, "error");
	assert.match(finished.error ?? "", /Google Antigravity background use is off/);
	assert.equal(finished.usage, undefined, "unadmitted background refusal records zero usage steps");
	assert.equal(deliveredSteers.length, 1);

	assert.equal(
		formatExtractionError(new Error(ANTIGRAVITY_BACKGROUND_OFF_ERROR)),
		"Extraction requires background use. Enable it for the selected connection in Providers.",
	);
});

test("Voice View interpretOnEngine, plugin one-shot inference, and StatsBar contextLimitForModel handle ANTIGRAVITY_PROVIDER as a CLI provider", async () => {
	setAntigravityConsent(true, true);
	const model = piModels().getModel(ANTIGRAVITY_PROVIDER, "gemini-4-neon")!;

	// 1. Voice View omits sessionId for Antigravity
	const voiceOptions: Array<SimpleStreamOptions | undefined> = [];
	const reply = await interpretOnEngine(
		{
			model,
			level: "low",
			streamFn: (m, _ctx, opts) => {
				voiceOptions.push(opts);
				const s = createAssistantMessageEventStream();
				queueMicrotask(() => {
					const msg: AssistantMessage = {
						role: "assistant",
						api: m.api,
						provider: m.provider,
						model: m.id,
						content: [{ type: "text", text: '{"action":"say","text":"hi"}' }],
						stopReason: "stop",
						timestamp: Date.now(),
						usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					};
					s.push({ type: "start", partial: msg });
					s.push({ type: "done", reason: "stop", message: msg });
					s.end();
				});
				return s;
			},
		},
		{ chatId: "voice-chat-1", system: "Interpret", user: "Hello", signal: new AbortController().signal },
	);
	assert.equal(reply, '{"action":"say","text":"hi"}');
	assert.equal(voiceOptions.length, 1);
	assert.equal(voiceOptions[0]?.sessionId, undefined);

	// 2. Plugin one-shot inference omits sessionId for Antigravity
	const pluginOptions: Array<SimpleStreamOptions | undefined> = [];
	const controller = new AbortController();
	const adapter = createPluginInference(
		{ signal: controller.signal, dataDirectory: path.join(directory, "plugin-usage") },
		{
			catalog: () => ({
				models: [{
					id: model.id,
					name: model.name,
					provider: ANTIGRAVITY_PROVIDER,
					reasoning: true,
					input: ["text", "image"],
					supportedLevels: ["low", "medium", "high", "xhigh", "max"],
					cost: null,
					contextWindow: null,
					maxTokens: null,
				}],
				defaults: null,
				rolePins: Object.fromEntries(BACKGROUND_MODEL_ROLES.map((r) => [r, null])) as RolePins,
				slots: { strong: null, cheap: null, vision: null },
				providers: [{ id: ANTIGRAVITY_PROVIDER, envVar: "", keyPresent: true }],
			}),
			providerKeyPresent: () => true,
			engineForSpec: () => ({
				model,
				level: "medium",
				streamFn: (m, _ctx, opts) => {
					pluginOptions.push(opts);
					const s = createAssistantMessageEventStream();
					queueMicrotask(() => {
						const msg: AssistantMessage = {
							role: "assistant",
							api: m.api,
							provider: m.provider,
							model: m.id,
							content: [{ type: "text", text: "plugin-ok" }],
							stopReason: "stop",
							timestamp: Date.now(),
							usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						};
						s.push({ type: "start", partial: msg });
						s.push({ type: "done", reason: "stop", message: msg });
						s.end();
					});
					return s;
				},
			}),
		},
	);
	const completed = await adapter.inference.complete({
		purpose: "user",
		model: { provider: ANTIGRAVITY_PROVIDER, id: model.id },
		context: { messages: [{ role: "user", content: "ping", timestamp: 0 }] },
	});
	assert.equal(completed.stopReason, "stop");
	assert.equal(pluginOptions.at(-1)?.sessionId, undefined);

	// 3. StatsBar contextLimitForModel uses live cliContextWindow for antigravity:*
	const limits = new Map<string, number>([["openai:gpt-5", 400_000]]);
	assert.equal(contextLimitForModel("antigravity:gemini-4-neon", limits, null), null);
	assert.equal(
		contextLimitForModel("antigravity:gemini-4-neon", limits, { model: "antigravity:gemini-4-neon", tokens: 1_048_576 }),
		1_048_576,
	);
	assert.equal(
		contextLimitForModel("antigravity:gemini-4-neon", limits, { model: "antigravity:gemini-3.7-flash", tokens: 1_048_576 }),
		null,
	);
});
