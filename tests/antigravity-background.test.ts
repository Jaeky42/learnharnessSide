/**
 * End-to-end Google Antigravity `allowBackgroundUse` consent & native ACP isolation tests:
 *  - `automaticFollowUpAllowed` and live foreground `Agent` queue revocation when
 *    `allowBackgroundUse` is off or revoked after handoff, plus immediate wakeup
 *    when `allowBackgroundUse` is re-enabled via `antigravityLogin().consent(true)`.
 *  - `createAppAgent` and `jobRunner.runJob` (Demo) refusing background work
 *    cleanly without spawning `agy` when background use is off, plus `formatExtractionError`.
 *  - `interpretOnEngine` (Voice View) running via managed native ACP with `background: false`
 *    even when `allowBackgroundUse` is false.
 *  - `createPluginInference` rejecting raw `complete()` for `ANTIGRAVITY_PROVIDER` while
 *    gating managed `engineFor(..., "background")` on `allowBackgroundUse`.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { createAppAgent } from "../src/agent/app-agent.ts";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import { ANTIGRAVITY_BACKGROUND_OFF_ERROR } from "../src/agent/antigravity/bridge.ts";
import { modelFromAntigravityOffer, setAntigravityModels } from "../src/agent/antigravity/catalog.ts";
import { rejectAntigravityStream } from "../src/agent/antigravity/provider.ts";
import { piEngineForSpec } from "../src/agent/models.ts";
import { formatExtractionError } from "../src/agent/subagents/extraction.ts";
import { createJobRunner } from "../src/agent/subagents/runner.ts";
import { usageWasAdmitted } from "../src/agent/subscription-request-cycle.ts";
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
const { interpretOnEngine } = await import("../src/server/voice-interpret.ts");
const { createPluginInference } = await import("../src/server/plugin-inference.ts");

const neonModel = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini 4 Neon" });
setAntigravityModels([neonModel]);

after(() => {
	setAntigravityModels([]);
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
		setAntigravityModels([neonModel]);
		const model = neonModel;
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

test("native createAppAgent and jobRunner refuse background runs without spawning agy when allowBackgroundUse is false", async () => {
	setAntigravityConsent(true, false);
	setAntigravityModels([neonModel]);
	let spawns = 0;
	let deniedReason: string | undefined;
	let denied = 0;
	const engine = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: neonModel.id }, true, {
		captured() {},
		beforeDispatch() {},
		noDispatch(reason) { deniedReason = reason; },
	});
	assert.equal(engine.background, true);
	const agent = createAppAgent(
		{
			initialState: { model: engine.model, systemPrompt: "Worker", messages: [], thinkingLevel: "off" },
			streamFn: rejectAntigravityStream,
		},
		{
			background: engine.background,
			lifecycle: engine.lifecycle,
			onBackgroundDenied: () => { denied++; },
			runAcp: () => { spawns++; throw new Error("must not spawn agy"); },
		},
	);
	await agent.prompt("Run background demo");
	const last = agent.state.messages.at(-1);
	assert.equal(spawns, 0);
	assert.equal(deniedReason, "background");
	assert.equal(denied, 1, "the runtime reports the refusal once to the host");
	assert.ok(last?.role === "assistant" && last.stopReason === "error");
	assert.equal(last.errorMessage, ANTIGRAVITY_BACKGROUND_OFF_ERROR);
	assert.equal(usageWasAdmitted(last.usage), false, "unadmitted background refusal records zero usage");

	const chat = stores.chatStore.createChat("Demo background off");
	const deliveredSteers: SteerMessage[] = [];
	const runner = createJobRunner({
		chatStore: stores.chatStore,
		jobStore: stores.jobStore,
		deliver: async (steer) => { deliveredSteers.push(steer); },
		engineFor: () => piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: neonModel.id }, true),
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

test("Voice View interpretOnEngine runs via managed native ACP even when allowBackgroundUse is off, and plugin inference enforces raw refusal + background consent", async () => {
	setAntigravityConsent(true, false);
	setAntigravityModels([neonModel]);

	// 1. Voice View uses managed native ACP with background: false
	const fakeVoiceAcp: RunAcpBinary = (_args, options) => spawn(process.execPath, ["-e", `
		const rl = require("node:readline").createInterface({ input: process.stdin });
		const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
		rl.on("line", (line) => {
			const msg = JSON.parse(line);
			if (msg.method === "initialize") {
				send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" }, agentCapabilities: { sessionCapabilities: { close: {} } } } });
			} else if (msg.method === "session/new") {
				send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "voice-sess", configOptions: [{ id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] }] } });
			} else if (msg.method === "session/prompt") {
				send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "voice-sess", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: '{"action":"say","text":"hi"}' } } } });
				send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } } });
			} else if (msg.method === "session/close") {
				send({ jsonrpc: "2.0", id: msg.id, result: {} });
			}
		});
	`], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });

	const reply = await interpretOnEngine(
		{ model: neonModel, level: "off", streamFn: rejectAntigravityStream },
		{ chatId: "voice-chat-1", system: "Interpret", user: "Hello", signal: new AbortController().signal },
		undefined,
		undefined,
		fakeVoiceAcp,
	);
	assert.equal(reply, '{"action":"say","text":"hi"}');

	// 2. Plugin inference rejects raw complete() and enforces allowBackgroundUse on managed background engineFor
	const controller = new AbortController();
	const adapter = createPluginInference(
		{ signal: controller.signal, dataDirectory: path.join(directory, "plugin-usage") },
		{
			catalog: () => ({
				models: [{
					id: neonModel.id,
					name: neonModel.name,
					provider: ANTIGRAVITY_PROVIDER,
					reasoning: true,
					input: ["text", "image"],
					supportedLevels: ["low", "medium", "high", "xhigh"],
					cost: null,
					contextWindow: 1_048_576,
					maxTokens: 65_536,
				}],
				defaults: null,
				rolePins: Object.fromEntries(BACKGROUND_MODEL_ROLES.map((r) => [r, null])) as RolePins,
				slots: { strong: null, cheap: null, vision: null },
				providers: [{ id: ANTIGRAVITY_PROVIDER, envVar: "", keyPresent: true }],
			}),
			providerKeyPresent: () => true,
			engineForSpec: (_spec, background) => ({
				model: neonModel,
				level: "medium",
				streamFn: rejectAntigravityStream,
				background,
			}),
		},
	);
	await assert.rejects(
		adapter.inference.complete({
			purpose: "user",
			model: { provider: ANTIGRAVITY_PROVIDER, id: neonModel.id },
			context: { messages: [{ role: "user", content: "ping", timestamp: 0 }] },
		}),
		/not available for raw plugin inference/,
	);
	await assert.rejects(
		adapter.engineFor({ provider: ANTIGRAVITY_PROVIDER, id: neonModel.id }, "background"),
		/Google Antigravity background use is off/,
	);
	const userEngine = await adapter.engineFor({ provider: ANTIGRAVITY_PROVIDER, id: neonModel.id }, "user");
	assert.equal(userEngine.streamFn, rejectAntigravityStream);
	assert.equal(userEngine.background, false);
});
