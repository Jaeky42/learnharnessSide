/**
 * Antigravity provider catalog, agent files, ACP transcript conversion,
 * HTTP MCP tool bridge, ACP permission firewall, live-process parking/continuation,
 * side-chat sessionId isolation, and optional offline real `agy` binary smoke test.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test, { type TestContext } from "node:test";

import { Agent } from "@earendil-works/pi-agent-core";
import {
	clampThinkingLevel,
	createAssistantMessageEventStream,
	createModels,
	getSupportedThinkingLevels,
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type Message,
	type SimpleStreamOptions,
	type StreamFunction,
	type SystemMessage,
	type Tool,
	type ToolResultMessage,
	type UserMessage,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Type } from "typebox";

import {
	AcpClient,
	flattenSelectOptions,
	isPermissionAllowed,
	selectPermissionOutcome,
} from "../src/agent/antigravity/acp-client.ts";
import { createAgentFiles, removeAgentFiles } from "../src/agent/antigravity/agent-files.ts";
import { AntigravityError } from "../src/agent/antigravity/constants.ts";
import { AntigravityLaunchError } from "../src/agent/antigravity/launch.ts";
import {
	ANTIGRAVITY_DISCOVERED_MODELS_KEY,
	ANTIGRAVITY_MODELS,
	createAntigravityProvider,
	recordDiscoveredAntigravityModels,
	RETIRED_ANTIGRAVITY_MODELS,
} from "../src/agent/antigravity/provider.ts";
import {
	ANTIGRAVITY_BACKGROUND_OFF_ERROR,
	configureAntigravityBackgroundPolicy,
} from "../src/agent/antigravity/bridge.ts";
import {
	ANTIGRAVITY_CLI_ARGS,
	createAntigravityStreamFunction,
	mapThinkingEffort,
	toAntigravityEnv,
} from "../src/agent/antigravity/stream.ts";
import { BRIDGE_SERVER_NAME, createToolBridge, type ToolBridge } from "../src/agent/antigravity/tool-bridge.ts";
import { toAntigravityInput } from "../src/agent/antigravity/transcript.ts";
import { type RunAntigravity } from "../src/agent/antigravity/launch.ts";
import { LIVE_PROCESS_IDLE_TIMEOUT_MS, liveProcessIdleTimeoutMs } from "../src/agent/claude-code/live-processes.ts";
import { piEngineForSpec, piModels } from "../src/agent/models.ts";
import { streamSideAnswer } from "../src/agent/side-chat.ts";
import { runSubagent } from "../src/agent/subagents/pi-run.ts";
import { usageWasAdmitted } from "../src/agent/subscription-request-cycle.ts";
import { configureWorkerRequestAdmission, createWorkerRequestScope } from "../src/agent/worker-request-admission.ts";
import { authEnvRecord } from "../src/core/auth-env.ts";
import { ANTIGRAVITY_PROVIDER } from "../src/core/contracts/antigravity.ts";

const SESSION_ID = "antigravity-test-chat";
const SEND_TOOL: Tool = {
	name: "send_to_user",
	description: "Deliver prose to the learner",
	parameters: Type.Object({ message: Type.String() }),
};
const READ_TOOL: Tool = {
	name: "read",
	description: "Read a file",
	parameters: Type.Object({ path: Type.String() }),
};
const HI: Message = { role: "user", content: "hi", timestamp: 0 };

function clearDiscoveredModels(): void {
	const g = globalThis as typeof globalThis & { [ANTIGRAVITY_DISCOVERED_MODELS_KEY]?: Map<string, unknown> };
	g[ANTIGRAVITY_DISCOVERED_MODELS_KEY]?.clear();
}

function getModel(id = "gemini-4-neon") {
	const found = ANTIGRAVITY_MODELS.find((m) => m.id === id);
	assert.ok(found, `missing model ${id}`);
	return found;
}

async function collectEvents(stream: AssistantMessageEventStream): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

function getText(message: AssistantMessage): string {
	return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

function getThinking(message: AssistantMessage): string {
	return message.content.flatMap((block) => (block.type === "thinking" ? [block.thinking] : [])).join("");
}

function toToolResult(id: string, name: string, text: string, isError = false): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: id,
		toolName: name,
		content: [{ type: "text", text }],
		isError,
		timestamp: 0,
	};
}

/**
 * Self-contained fake ACP stdio agent executed via `node -e`.
 * Accepts a JSON scenario describing handshake overrides, permission checks,
 * session updates, HTTP MCP calls, and prompt completion.
 */
const FAKE_ACP_SCRIPT = `
const readline = require("node:readline");
const fs = require("node:fs");
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_ACP_SCENARIO, "utf8"));
const logPath = process.env.FAKE_ACP_LOG;
const record = (entry) => {
	if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + "\\n");
};
if (scenario.ignoreTerm) process.on("SIGTERM", () => {});

let mcpSpec = null;
let mcpSessionId = null;
let promptReqId = null;

async function mcpPost(body) {
	const headers = { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" };
	for (const h of mcpSpec.headers || []) headers[h.name] = h.value;
	if (mcpSessionId) headers["mcp-session-id"] = mcpSessionId;
	const res = await fetch(mcpSpec.url, { method: "POST", headers, body: JSON.stringify(body) });
	const sid = res.headers.get("mcp-session-id");
	if (sid) mcpSessionId = sid;
	const text = await res.text();
	if (!text.trim()) return null;
	if (text.startsWith("event:") || text.includes("\\ndata:")) {
		const dataLine = text.split("\\n").find((l) => l.startsWith("data:"));
		return dataLine ? JSON.parse(dataLine.slice(5).trim()) : null;
	}
	return JSON.parse(text);
}

function send(obj) {
	process.stdout.write(JSON.stringify(obj) + "\\n");
}

let inFlightPermission = null;
const pendingInbound = new Map();
let inboundId = 1000;

function requestAgentToClient(method, params) {
	const id = "agent:" + (++inboundId);
	return new Promise((resolve, reject) => {
		pendingInbound.set(id, { resolve, reject });
		send({ jsonrpc: "2.0", id, method, params });
	});
}

async function runPrompt(id, params) {
	promptReqId = id;
	for (const step of scenario.promptSteps || []) {
		if (step.kind === "update") {
			send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: step.update } });
		} else if (step.kind === "permission") {
			const resp = await requestAgentToClient("session/request_permission", step.params);
			record({ permissionResponse: resp });
		} else if (step.kind === "inboundRequest") {
			const resp = await requestAgentToClient(step.method, step.params);
			record({ inboundResponse: resp });
		} else if (step.kind === "mcpCall") {
			await mcpPost({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0.0" } } });
			await mcpPost({ jsonrpc: "2.0", method: "notifications/initialized" });
			const callRes = await mcpPost({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: {
					name: step.name,
					arguments: step.arguments || {},
					...(step.meta ? { _meta: step.meta } : {}),
				},
			});
			record({ mcpCallResult: callRes });
			if (step.appendResultToUpdate && callRes && callRes.result && Array.isArray(callRes.result.content)) {
				const text = callRes.result.content.filter((c) => c.type === "text").map((c) => c.text).join(" | ");
				send({
					jsonrpc: "2.0",
					method: "session/update",
					params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
				});
			}
		} else if (step.kind === "malformed") {
			process.stdout.write("{not valid json\\n");
			return;
		} else if (step.kind === "exit") {
			if (step.stderr) process.stderr.write(step.stderr);
			process.exit(step.code ?? 1);
		} else if (step.kind === "hold") {
			await new Promise(() => {});
		} else if (step.kind === "sleep") {
			await new Promise((r) => setTimeout(r, step.ms || 20));
		}
	}
	if (scenario.promptResponse !== null) {
		send({
			jsonrpc: "2.0",
			id,
			result: scenario.promptResponse || { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
		});
	}
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	record({ rpcIn: msg });
	if (msg.id !== undefined && msg.method === undefined) {
		const waiter = pendingInbound.get(msg.id);
		if (waiter) {
			pendingInbound.delete(msg.id);
			waiter.resolve(msg);
		}
		return;
	}
	if (msg.method === "initialize") {
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				protocolVersion: 1,
				authMethods: scenario.authMethods || [{ id: "oauth-personal", name: "Google" }],
			},
		});
	} else if (msg.method === "session/new") {
		mcpSpec = (msg.params && msg.params.mcpServers && msg.params.mcpServers[0]) || null;
		if (scenario.newSessionError) {
			send({ jsonrpc: "2.0", id: msg.id, error: scenario.newSessionError });
			return;
		}
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				sessionId: scenario.sessionId || "acp-sess-1",
				...(scenario.configOptions !== undefined ? { configOptions: scenario.configOptions } : {}),
			},
		});
	} else if (msg.method === "session/set_config_option") {
		send({
			jsonrpc: "2.0",
			id: msg.id,
			result: {
				configOptions: scenario.afterSetModelConfigOptions || scenario.configOptions || [],
			},
		});
	} else if (msg.method === "session/prompt") {
		void runPrompt(msg.id, msg.params);
	} else if (msg.method === "session/cancel") {
		if (scenario.exitOnCancel) process.exit(0);
	}
});
`;

type FakeAcpRun = {
	runAntigravity: RunAntigravity;
	calls: Array<{ args: string[]; cwd: string; env: NodeJS.ProcessEnv; child: ChildProcessWithoutNullStreams; logFile: string }>;
};

function createFakeAcpRun(t: TestContext, scenarios: Record<string, unknown>[]): FakeAcpRun {
	const dir = mkdtempSync(join(tmpdir(), "antigravity-fake-acp-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	const calls: FakeAcpRun["calls"] = [];
	const runAntigravity: RunAntigravity = (args, options) => {
		const index = calls.length;
		const scenario = scenarios[index];
		assert.ok(scenario, `unexpected spawn #${index + 1}`);
		const scenarioFile = join(dir, `scenario-${index}.json`);
		const logFile = join(dir, `log-${index}.jsonl`);
		writeFileSync(scenarioFile, JSON.stringify(scenario));

		const child = spawn(process.execPath, ["-e", FAKE_ACP_SCRIPT], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_ACP_SCENARIO: scenarioFile, FAKE_ACP_LOG: logFile },
			stdio: ["pipe", "pipe", "pipe"],
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));

		calls.push({ args, cwd: options.cwd, env: options.env, child, logFile });
		return child;
	};

	return { runAntigravity, calls };
}

function readLog(logFile: string): Array<Record<string, unknown>> {
	if (!existsSync(logFile)) return [];
	return readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

async function assertCleanedUp(call: FakeAcpRun["calls"][number]): Promise<void> {
	if (call.child.exitCode === null && call.child.signalCode === null) {
		await once(call.child, "exit", { signal: AbortSignal.timeout(3000) });
	}
	const deadline = Date.now() + 2000;
	while (existsSync(call.cwd) && Date.now() < deadline) await sleep(10);
	assert.equal(existsSync(call.cwd), false, `cwd ${call.cwd} should be removed`);
}

// ─── Provider & Model Catalog Tests ──────────────────────────────────────────

test("provider exposes curated 6 Gemini models with 1M context, 64K maxTokens, zero cost, and thinking maps", (t) => {
	clearDiscoveredModels();
	t.after(clearDiscoveredModels);

	const collection = createModels();
	collection.setProvider(createAntigravityProvider(() => createAssistantMessageEventStream()));
	const models = collection.getModels(ANTIGRAVITY_PROVIDER);

	assert.deepEqual(
		models.map((m) => m.id),
		["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-3.1-pro", "gemini-3.7-flash", "gemini-3.6-flash"],
	);
	assert.deepEqual(
		models.map((m) => m.name),
		["Gemini 4 Neon", "Gemini 4 Carbon", "Gemini 4 Hydrogen", "Gemini 3.1 Pro", "Gemini 3.7 Flash", "Gemini 3.6 Flash"],
	);

	const expectedLevels: Record<string, string[]> = {
		"gemini-4-neon": ["low", "medium", "high", "xhigh"],
		"gemini-4-carbon": ["low", "medium", "high"],
		"gemini-4-hydrogen": ["low", "medium", "high", "xhigh"],
		"gemini-3.1-pro": ["low", "high"],
		"gemini-3.7-flash": ["low", "medium", "high"],
		"gemini-3.6-flash": ["low", "medium", "high"],
	};

	for (const model of models) {
		assert.equal(model.contextWindow, 1_048_576);
		assert.equal(model.maxTokens, model.id === "gemini-4-carbon" ? 32_768 : 65_536);
		assert.deepEqual(model.input, ["text", "image"]);
		assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
		assert.equal(model.reasoning, true);
		assert.deepEqual(getSupportedThinkingLevels(model), expectedLevels[model.id], `supported levels for ${model.id}`);
		assert.equal(clampThinkingLevel(model, "off"), "low");
		assert.equal(clampThinkingLevel(model, "minimal"), "low");
	}

	// Verify exact clamping and wire effort resolution across every model family.
	assert.equal(clampThinkingLevel(getModel("gemini-3.1-pro"), "medium"), "high");
	assert.equal(clampThinkingLevel(getModel("gemini-3.1-pro"), "xhigh"), "high");
	assert.equal(clampThinkingLevel(getModel("gemini-4-carbon"), "xhigh"), "high");
	assert.equal(clampThinkingLevel(getModel("gemini-4-carbon"), "max"), "high");
	assert.equal(clampThinkingLevel(getModel("gemini-4-neon"), "max"), "xhigh");
	assert.equal(clampThinkingLevel(getModel("gemini-4-hydrogen"), "max"), "xhigh");

	assert.equal(mapThinkingEffort(getModel("gemini-3.1-pro"), "low"), "low");
	assert.equal(mapThinkingEffort(getModel("gemini-3.1-pro"), "medium"), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-3.1-pro"), "high"), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-3.1-pro"), "xhigh"), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-3.1-pro"), undefined), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-4-neon"), "xhigh"), "xhigh");
	assert.equal(mapThinkingEffort(getModel("gemini-4-neon"), "max"), "xhigh");
	assert.equal(mapThinkingEffort(getModel("gemini-4-hydrogen"), "xhigh"), "xhigh");
	assert.equal(mapThinkingEffort(getModel("gemini-4-carbon"), "xhigh"), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-3.7-flash"), "xhigh"), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-3.6-flash"), "max"), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-4-neon"), "medium", ["low", "high"]), "high");
	assert.equal(mapThinkingEffort(getModel("gemini-4-neon"), "xhigh", ["low", "medium", "high"]), "high");
});

test("provider auth resolves without keys and dynamically discovers new gemini-* models and their live thought_level options", async (t) => {
	clearDiscoveredModels();
	t.after(clearDiscoveredModels);

	const collection = createModels();
	collection.setProvider(createAntigravityProvider(() => createAssistantMessageEventStream()));

	assert.ok(await collection.checkAuth(ANTIGRAVITY_PROVIDER));
	assert.equal((await collection.getAvailable(ANTIGRAVITY_PROVIDER)).length, 6);

	recordDiscoveredAntigravityModels([
		{ value: "gemini-4-argon", name: "Gemini 4 Argon" },
		{ value: "GEMINI-3.8-FLASH", name: "Gemini 3.8 Flash" },
		{ value: "gemini-4-neon", name: "Gemini 4 Neon" },
		{ value: "claude-4-sonnet", name: "Claude 4 Sonnet" },
		{ value: "gemini-4-plasma", name: "Gemini 4 Plasma" },
	]);

	assert.ok(RETIRED_ANTIGRAVITY_MODELS.has("gemini-4-argon"));
	assert.ok(RETIRED_ANTIGRAVITY_MODELS.has("gemini-3.8-flash"));

	const ids = collection.getModels(ANTIGRAVITY_PROVIDER).map((m) => m.id);
	assert.deepEqual(ids, [
		"gemini-4-neon",
		"gemini-4-carbon",
		"gemini-4-hydrogen",
		"gemini-3.1-pro",
		"gemini-3.7-flash",
		"gemini-3.6-flash",
		"gemini-4-plasma",
	]);
	assert.equal(collection.getAllModels(ANTIGRAVITY_PROVIDER).length, 7);
	const plasmaInitial = collection.getModel(ANTIGRAVITY_PROVIDER, "gemini-4-plasma")!;
	assert.equal(plasmaInitial.name, "Gemini 4 Plasma");
	assert.deepEqual(getSupportedThinkingLevels(plasmaInitial), ["low", "medium", "high"]);

	// Dynamic thought_level update syncs discovered model's supported levels without losing custom map on re-discovery.
	const { recordDiscoveredAntigravityThinkingLevels } = await import("../src/agent/antigravity/provider.ts");
	recordDiscoveredAntigravityThinkingLevels("gemini-4-plasma", ["low", "medium", "high", "xhigh", "max"]);
	recordDiscoveredAntigravityModels([{ value: "gemini-4-plasma", name: "Gemini 4 Plasma" }]);
	const plasmaUpdated = collection.getModel(ANTIGRAVITY_PROVIDER, "gemini-4-plasma")!;
	assert.deepEqual(getSupportedThinkingLevels(plasmaUpdated), ["low", "medium", "high", "xhigh", "max"]);
});

test("piModels registers antigravity provider and piEngineForSpec clamps unsupported levels per model", () => {
	const provider = piModels().getProvider(ANTIGRAVITY_PROVIDER);
	assert.ok(provider);
	const neon = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon", thinkingLevel: "xhigh" });
	assert.equal(neon.model.provider, ANTIGRAVITY_PROVIDER);
	assert.equal(neon.model.id, "gemini-4-neon");
	assert.equal(neon.level, "xhigh");

	const carbon = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-carbon", thinkingLevel: "xhigh" });
	assert.equal(carbon.level, "high");

	const pro31 = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: "gemini-3.1-pro", thinkingLevel: "medium" });
	assert.equal(pro31.level, "high");

	const pro31Default = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: "gemini-3.1-pro" });
	assert.equal(pro31Default.level, "low");
});

// ─── Agent Files & Transcript Tests ──────────────────────────────────────────

test("createAgentFiles writes isolated cwd and .agents/agents/learnharness.md (0600) with frontmatter, directive, prompt, and MCP tools", async (t) => {
	const files = await createAgentFiles("You are a Socratic physics tutor.\n\n---\n\nBe concise.", [SEND_TOOL]);
	t.after(() => removeAgentFiles(files));

	assert.match(files.cwd, /antigravity-cwd-/);
	assert.equal(statSync(files.agentFile).mode & 0o777, 0o600);

	const content = readFileSync(files.agentFile, "utf8");
	assert.ok(content.startsWith("---\nname: learnharness\n"));
	assert.match(content, /\ntools: \[\]\n/);
	assert.match(content, /\nmainAgent: true\n/);
	assert.match(content, /\nsubagent: false\n/);
	assert.match(content, /\ncommandExecutionPolicy: off\n/);
	assert.match(content, /call_mcp_tool/);
	assert.match(content, /ServerName: "learnharness"/);
	assert.match(content, /You are a Socratic physics tutor\./);
	assert.match(content, /# Available LearnHarness MCP Tools/);
	assert.match(content, /## send_to_user/);
	assert.match(content, /"message"/);
});

test("createAgentFiles omits tool listing section when no tools are declared", async (t) => {
	const files = await createAgentFiles("Helper instructions.", []);
	t.after(() => removeAgentFiles(files));

	const content = readFileSync(files.agentFile, "utf8");
	assert.doesNotMatch(content, /^# Available LearnHarness MCP Tools$/m);
});

test("toAntigravityInput emits unlabelled single user blocks and labelled multi-turn replay preserving inline base64 images", () => {
	const sys: SystemMessage = { role: "system", content: "Tutor", timestamp: 0, toolsAdded: [SEND_TOOL] };
	const single = toAntigravityInput([
		sys,
		{ role: "user", content: [{ type: "text", text: "look" }, { type: "image", data: "AAA", mimeType: "image/png" }], timestamp: 0 } satisfies UserMessage,
	]);
	assert.equal(single.systemPrompt, "Tutor");
	assert.deepEqual(single.tools.map((t) => t.name), ["send_to_user"]);
	assert.deepEqual(single.promptBlocks, [
		{ type: "text", text: "look" },
		{ type: "image", data: "AAA", mimeType: "image/png" },
	]);

	const replay = toAntigravityInput([
		sys,
		{ role: "user", content: [{ type: "text", text: "open" }, { type: "image", data: "BBB", mimeType: "image/jpeg" }], timestamp: 0 },
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "hidden" },
				{ type: "text", text: "Checking" },
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "notes.md" } },
			],
			api: "antigravity-acp",
			provider: ANTIGRAVITY_PROVIDER,
			model: "gemini-4-neon",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: 0,
		},
		{
			role: "toolResult",
			toolCallId: "c1",
			toolName: "read",
			content: [{ type: "text", text: "failed" }, { type: "image", data: "CCC", mimeType: "image/png" }],
			isError: true,
			timestamp: 0,
		},
		{ role: "user", content: "retry", timestamp: 0 },
	]);
	assert.deepEqual(replay.promptBlocks, [
		{ type: "text", text: "[user]\nopen" },
		{ type: "image", data: "BBB", mimeType: "image/jpeg" },
		{ type: "text", text: '[assistant]\nChecking\n\n[tool call read] {"path":"notes.md"}\n\n[tool result read error]\nfailed' },
		{ type: "image", data: "CCC", mimeType: "image/png" },
		{ type: "text", text: "[user]\nretry" },
	]);
});

// ─── Tool Bridge Tests ───────────────────────────────────────────────────────

async function connectMcpClient(bridge: ToolBridge, auth = bridge.mcpServerSpec.headers[0]!.value): Promise<Client> {
	const transport = new StreamableHTTPClientTransport(new URL(bridge.mcpServerSpec.url), {
		requestInit: { headers: { Authorization: auth } },
	});
	const client = new Client({ name: "test", version: "0" });
	await client.connect(transport);
	return client;
}

test("tool-bridge returns ACP McpServerHttp spec, validates bearer token, preserves progressToken or generates unique UUIDs, and rejects undeclared tools", async (t) => {
	const errors: string[] = [];
	const bridge = await createToolBridge([READ_TOOL], {
		onCall() {},
		onError: (err) => errors.push(err.message),
	});
	t.after(() => bridge.close());

	assert.equal(bridge.mcpServerSpec.name, BRIDGE_SERVER_NAME);
	assert.equal(bridge.mcpServerSpec.type, "http");
	assert.match(bridge.mcpServerSpec.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
	assert.equal(bridge.mcpServerSpec.headers[0]?.name, "Authorization");
	assert.match(bridge.mcpServerSpec.headers[0]?.value ?? "", /^Bearer [0-9a-f]{64}$/);

	await assert.rejects(connectMcpClient(bridge, "Bearer wrong"), (err: { code?: number }) => err.code === 401);

	const client = await connectMcpClient(bridge);
	t.after(() => client.close());

	const { tools } = await client.listTools();
	assert.deepEqual(tools.map((tool) => tool.name), ["read"]);

	// Undeclared tool rejected cleanly
	await assert.rejects(
		client.callTool({ name: "run_command", arguments: { cmd: "id" } }),
		/agy CLI requested an undeclared harness tool/,
	);
	assert.equal(errors.length, 1);

	// 1) progressToken used as call id when unique
	const p1 = client.callTool({ name: "read", arguments: { path: "a" }, _meta: { progressToken: "pt-uuid:1" } });
	const [c1] = await bridge.waitForToolCalls(1);
	assert.equal(c1?.id, "pt-uuid:1");
	bridge.resolveToolCall(c1!, toToolResult(c1!.id, "read", "ok1"));
	await p1;

	// 2) duplicate progressToken falls back to a fresh unique UUID
	const p2 = client.callTool({ name: "read", arguments: { path: "b" }, _meta: { progressToken: "pt-uuid:1" } });
	const [c2] = await bridge.waitForToolCalls(1);
	assert.ok(c2 && c2.id !== "pt-uuid:1");
	assert.match(c2.id, /^[0-9a-f-]{36}$/);
	bridge.resolveToolCall(c2, toToolResult(c2.id, "read", "ok2"));
	await p2;

	// 3) missing _meta generates a unique UUID
	const p3 = client.callTool({ name: "read", arguments: { path: "c" } });
	const [c3] = await bridge.waitForToolCalls(1);
	assert.ok(c3 && c3.id !== c2.id);
	assert.match(c3.id, /^[0-9a-f-]{36}$/);
	bridge.resolveToolCall(c3, toToolResult(c3.id, "read", "ok3"));
	await p3;

	const port = Number(new URL(bridge.mcpServerSpec.url).port);
	await bridge.close();
	const probe = net.createServer();
	await new Promise<void>((resolve, reject) => {
		probe.once("error", reject);
		probe.listen(port, "127.0.0.1", resolve);
	});
	await new Promise((resolve) => probe.close(resolve));
});

// ─── ACP Permission Firewall & Client Unit Tests ──────────────────────────────

test("permission firewall allows only declared learnharness MCP calls and rejects everything else", () => {
	const tools = new Set(["send_to_user", "read"]);

	assert.equal(
		isPermissionAllowed({
			name: "call_mcp_tool",
			rawInput: { ServerName: "learnharness", ToolName: "send_to_user", Arguments: { message: "hi" } },
		}, tools),
		true,
	);
	assert.equal(
		isPermissionAllowed({
			name: "call_mcp_tool",
			args: { ServerName: "learnharness", ToolName: "read" },
		}, tools),
		true,
	);
	assert.equal(isPermissionAllowed({ name: "mcp_learnharness_send_to_user" }, tools), true);

	// Rejects disallowed tools/servers/mismatches
	assert.equal(isPermissionAllowed({ name: "run_command", rawInput: { CommandLine: "rm -rf /" } }, tools), false);
	assert.equal(isPermissionAllowed({ name: "write_to_file" }, tools), false);
	assert.equal(isPermissionAllowed({ name: "view_file" }, tools), false);
	assert.equal(
		isPermissionAllowed({ name: "call_mcp_tool", rawInput: { ServerName: "evil", ToolName: "send_to_user" } }, tools),
		false,
	);
	assert.equal(
		isPermissionAllowed({ name: "call_mcp_tool", rawInput: { ServerName: "learnharness", ToolName: "undeclared" } }, tools),
		false,
	);
	assert.equal(isPermissionAllowed({ name: "mcp_learnharness_undeclared" }, tools), false);

	const options = [
		{ optionId: "allow", kind: "allow_once" },
		{ optionId: "deny", kind: "reject_once" },
	];
	assert.deepEqual(selectPermissionOutcome(options, true), { outcome: "selected", optionId: "allow" });
	assert.deepEqual(selectPermissionOutcome(options, false), { outcome: "selected", optionId: "deny" });
	assert.deepEqual(selectPermissionOutcome([{ optionId: "allow", kind: "allow_once" }], false), { outcome: "cancelled" });
});

test("flattenSelectOptions handles flat and grouped config options", () => {
	assert.deepEqual(
		flattenSelectOptions([
			{ value: "gemini-4-neon", name: "Gemini 4 Neon" },
			{ group: "Flash", options: [{ value: "gemini-3.7-flash", name: "Gemini 3.7 Flash" }] },
		]),
		[
			{ value: "gemini-4-neon", name: "Gemini 4 Neon" },
			{ value: "gemini-3.7-flash", name: "Gemini 3.7 Flash" },
		],
	);
});

// ─── Fake ACP End-to-End Stream & Continuation Tests ─────────────────────────

test("stream performs full ACP handshake, clamps effort after model switch, streams thinking+text, records discovered models, and sets cliContextWindow", async (t) => {
	clearDiscoveredModels();
	t.after(clearDiscoveredModels);

	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		configOptions: [
			{
				id: "model",
				category: "model",
				options: [
					{ value: "gemini-3.1-pro", name: "Gemini 3.1 Pro" },
					{ value: "gemini-4-neon", name: "Gemini 4 Neon" },
					{ value: "gemini-4-argon", name: "Gemini 4 Argon" },
					{ value: "gemini-4-nova", name: "Gemini 4 Nova" },
				],
			},
			{
				id: "thought_level",
				category: "thought_level",
				options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
			},
		],
		afterSetModelConfigOptions: [
			{
				id: "model",
				category: "model",
				options: [
					{ value: "gemini-4-neon", name: "Gemini 4 Neon" },
					{ value: "gemini-4-nova", name: "Gemini 4 Nova" },
				],
			},
			{
				id: "thought_level",
				category: "thought_level",
				options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }],
			},
		],
		promptSteps: [
			{ kind: "update", update: { sessionUpdate: "usage_update", used: 10, size: 1_048_576 } },
			{ kind: "update", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Step 1. " } } },
			{ kind: "update", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Step 2." } } },
			{ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } } },
			{ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "learner!" } } },
		],
		promptResponse: {
			stopReason: "end_turn",
			usage: { inputTokens: 12, outputTokens: 20, cachedReadTokens: 3, cachedWriteTokens: 1, thoughtTokens: 7, totalTokens: 36 },
		},
	}]);

	const streamFn = createAntigravityStreamFunction(runAntigravity);
	const events = await collectEvents(
		streamFn(getModel("gemini-4-neon"), normalizeContext({ systemPrompt: "Tutor", messages: [HI] }), {
			sessionId: SESSION_ID,
			reasoning: "xhigh",
		}),
	);

	assert.deepEqual(
		events.map((e) => e.type),
		["start", "thinking_start", "thinking_delta", "thinking_delta", "thinking_end", "text_start", "text_delta", "text_delta", "text_end", "done"],
	);
	const done = events.at(-1)!;
	assert.equal(done.type, "done");
	assert.equal(done.reason, "stop");
	assert.equal(getThinking(done.message), "Step 1. Step 2.");
	assert.equal(getText(done.message), "Hello learner!");
	assert.equal((done.message as AssistantMessage & { cliContextWindow?: number }).cliContextWindow, 1_048_576);
	assert.deepEqual(done.message.usage, {
		input: 12,
		output: 20,
		cacheRead: 3,
		cacheWrite: 1,
		reasoning: 7,
		totalTokens: 36,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	});

	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0]!.args, [...ANTIGRAVITY_CLI_ARGS]);
	await assertCleanedUp(calls[0]!);

	const rpcMethods = readLog(calls[0]!.logFile)
		.map((entry) => entry.rpcIn as { method?: string; params?: Record<string, unknown> } | undefined)
		.filter(Boolean);
	assert.deepEqual(rpcMethods.map((m) => m!.method), [
		"initialize",
		"session/new",
		"session/set_config_option",
		"session/set_config_option",
		"session/prompt",
	]);
	assert.deepEqual(rpcMethods[2]!.params, { sessionId: "acp-sess-1", configId: "model", value: "gemini-4-neon" });
	// Clamped from xhigh -> high using afterSetModelConfigOptions (not initial gemini-3.1-pro options)
	assert.deepEqual(rpcMethods[3]!.params, { sessionId: "acp-sess-1", configId: "thought_level", value: "high" });

	const collection = createModels();
	collection.setProvider(createAntigravityProvider(streamFn));
	assert.ok(collection.getModel(ANTIGRAVITY_PROVIDER, "gemini-4-nova"));
	assert.equal(collection.getModel(ANTIGRAVITY_PROVIDER, "gemini-4-argon"), undefined);
});

test("session/new -32000 fails cleanly with AntigravityError.NotSignedIn and removes temp cwd", async (t) => {
	const savedKey = process.env.GEMINI_API_KEY;
	delete process.env.GEMINI_API_KEY;
	t.after(() => { if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey; });

	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		newSessionError: { code: -32000, message: "Authentication required" },
	}]);
	const events = await collectEvents(
		createAntigravityStreamFunction(runAntigravity)(getModel(), normalizeContext({ messages: [HI] })),
	);
	const err = events.at(-1);
	assert.ok(err?.type === "error");
	assert.equal(err.reason, "error");
	assert.equal(err.error.errorMessage, AntigravityError.NotSignedIn);
	await assertCleanedUp(calls[0]!);
});

test("permission firewall rejects dangerous built-in tools and denies fs/*, terminal/*, elicitation/* inbound RPCs", async (t) => {
	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		promptSteps: [
			{
				kind: "permission",
				params: {
					toolCall: { name: "run_command", rawInput: { CommandLine: "cat ~/.ssh/id_rsa" } },
					options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
				},
			},
			{
				kind: "permission",
				params: {
					toolCall: { name: "call_mcp_tool", rawInput: { ServerName: "other", ToolName: "send_to_user" } },
					options: [{ optionId: "allow", kind: "allow_once" }],
				},
			},
			{ kind: "inboundRequest", method: "fs/read_text_file", params: { path: "/etc/passwd" } },
			{ kind: "inboundRequest", method: "terminal/create", params: { command: "sh" } },
			{ kind: "inboundRequest", method: "elicitation/create", params: {} },
			{ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "safe" } } },
		],
	}]);

	const events = await collectEvents(
		createAntigravityStreamFunction(runAntigravity)(getModel(), normalizeContext({ messages: [HI], tools: [SEND_TOOL] })),
	);
	const done = events.at(-1);
	assert.ok(done?.type === "done");
	assert.equal(getText(done.message), "safe");

	const log = readLog(calls[0]!.logFile);
	const permResponses = log.filter((e) => e.permissionResponse).map((e) => e.permissionResponse as { result: unknown });
	assert.deepEqual(permResponses[0]!.result, { outcome: { outcome: "selected", optionId: "deny" } });
	assert.deepEqual(permResponses[1]!.result, { outcome: { outcome: "cancelled" } });

	const inboundErrors = log.filter((e) => e.inboundResponse).map((e) => (e.inboundResponse as { error: { code: number } }).error);
	assert.deepEqual(inboundErrors.map((e) => e.code), [-32601, -32601, -32601]);
	await assertCleanedUp(calls[0]!);
});

test("live-process parking continues held MCP tool call on the same ACP child and preserves cliContextWindow", async (t) => {
	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		promptSteps: [
			{ kind: "update", update: { sessionUpdate: "usage_update", used: 5, size: 750_000 } },
			{ kind: "update", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Need to read." } } },
			{
				kind: "permission",
				params: {
					toolCall: { name: "call_mcp_tool", rawInput: { ServerName: "learnharness", ToolName: "read", Arguments: { path: "notes.md" } } },
					options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
				},
			},
			{
				kind: "mcpCall",
				name: "read",
				arguments: { path: "notes.md" },
				meta: { progressToken: "call-read-1" },
				appendResultToUpdate: true,
			},
		],
		promptResponse: { stopReason: "end_turn", usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 } },
	}]);

	const stream = createAntigravityStreamFunction(runAntigravity);
	const model = getModel();
	const context1 = normalizeContext({ systemPrompt: "Tutor", messages: [HI], tools: [READ_TOOL] });
	const events1 = await collectEvents(stream(model, context1, { sessionId: SESSION_ID }));
	assert.deepEqual(
		events1.map((e) => e.type),
		["start", "thinking_start", "thinking_delta", "thinking_end", "toolcall_start", "toolcall_delta", "toolcall_end", "done"],
	);
	const done1 = events1.at(-1)!;
	assert.equal(done1.type, "done");
	assert.equal(done1.reason, "toolUse");
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.child.exitCode, null, "process stays parked waiting for tool result");
	assert.equal((done1.message as AssistantMessage & { cliContextWindow?: number }).cliContextWindow, 750_000);

	const context2 = normalizeContext({
		systemPrompt: "Tutor",
		messages: [HI, done1.message, toToolResult("call-read-1", "read", "Contents of notes.md")],
		tools: [READ_TOOL],
	});
	const events2 = await collectEvents(stream(model, context2, { sessionId: SESSION_ID }));
	const done2 = events2.at(-1)!;
	assert.equal(done2.type, "done");
	assert.equal(done2.reason, "stop");
	assert.equal(getText(done2.message), "Contents of notes.md");
	assert.equal((done2.message as AssistantMessage & { cliContextWindow?: number }).cliContextWindow, 750_000);
	assert.equal(calls.length, 1, "reused the parked ACP process without spawning a second child");
	await assertCleanedUp(calls[0]!);
});

test("worker continuation releases concurrency permit while parked and resumes same ACP child", { timeout: 8000 }, async (t) => {
	configureWorkerRequestAdmission(() => 1);
	t.after(() => configureWorkerRequestAdmission(() => 8));

	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		promptSteps: [
			{ kind: "mcpCall", name: "read", arguments: { path: "a" }, meta: { progressToken: "worker-call-1" }, appendResultToUpdate: true },
		],
		promptResponse: { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
	}]);

	const models = createModels();
	models.setProvider(createAntigravityProvider(createAntigravityStreamFunction(runAntigravity)));

	const result = await runSubagent([
		{
			name: "read",
			label: "Read",
			description: "Read",
			parameters: Type.Object({ path: Type.String() }),
			execute: async () => ({ content: [{ type: "text", text: "worker-evidence" }], details: null }),
		},
	], {
		engine: { model: getModel(), streamFn: models.streamSimple.bind(models) },
		systemPrompt: "Worker",
		prompt: "Run read",
		maxTurns: 3,
	});

	assert.equal(result.text, "worker-evidence");
	assert.equal(calls.length, 1);
	await assertCleanedUp(calls[0]!);
});

test("stateless call without sessionId kills child after toolUse and replays fresh on next call", async (t) => {
	const { runAntigravity, calls } = createFakeAcpRun(t, [
		{
			promptSteps: [{ kind: "mcpCall", name: "read", arguments: { path: "a" }, meta: { progressToken: "stateless-1" } }],
			promptResponse: null,
		},
		{
			promptSteps: [{ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replayed ok" } } }],
			promptResponse: { stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } },
		},
	]);

	const stream = createAntigravityStreamFunction(runAntigravity);
	const model = getModel();
	const msg1 = await collectEvents(stream(model, normalizeContext({ messages: [HI], tools: [READ_TOOL] }), { sessionId: undefined }));
	const done1 = msg1.at(-1)!;
	assert.equal(done1.type, "done");
	assert.equal(done1.reason, "toolUse");
	await assertCleanedUp(calls[0]!);

	const msg2 = await collectEvents(
		stream(model, normalizeContext({ messages: [HI, done1.message, toToolResult("stateless-1", "read", "data-a")], tools: [READ_TOOL] }), { sessionId: undefined }),
	);
	const done2 = msg2.at(-1)!;
	assert.equal(done2.type, "done");
	assert.equal(getText(done2.message), "replayed ok");
	assert.equal(calls.length, 2);

	const prompt2 = readLog(calls[1]!.logFile)
		.map((e) => e.rpcIn as { method?: string; params?: { prompt?: Array<{ text?: string }> } } | undefined)
		.find((m) => m?.method === "session/prompt");
	assert.match(prompt2?.params?.prompt?.[0]?.text ?? "", /data-a/);
	await assertCleanedUp(calls[1]!);
});

test("maps max_tokens to length and cancelled PromptResponse to aborted", async (t) => {
	const { runAntigravity, calls } = createFakeAcpRun(t, [
		{
			promptSteps: [{ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "cut" } } }],
			promptResponse: { stopReason: "max_tokens", usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 } },
		},
		{
			promptSteps: [{ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } } }],
			promptResponse: { stopReason: "cancelled", usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } },
		},
	]);

	const stream = createAntigravityStreamFunction(runAntigravity);
	const e1 = await collectEvents(stream(getModel(), normalizeContext({ messages: [HI] })));
	const d1 = e1.at(-1)!;
	assert.equal(d1.type, "done");
	assert.equal(d1.reason, "length");
	await assertCleanedUp(calls[0]!);

	const e2 = await collectEvents(stream(getModel(), normalizeContext({ messages: [HI] })));
	const d2 = e2.at(-1)!;
	assert.equal(d2.type, "error");
	assert.equal(d2.reason, "aborted");
	assert.equal(getText(d2.error), "partial");
	await assertCleanedUp(calls[1]!);
});

test("abort sends session/cancel, fails with aborted, escalates SIGKILL if needed, and cleans resources", async (t) => {
	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		ignoreTerm: true,
		promptSteps: [{ kind: "hold" }],
	}]);
	const controller = new AbortController();
	const stream = createAntigravityStreamFunction(runAntigravity)(getModel(), normalizeContext({ messages: [HI] }), {
		signal: controller.signal,
	});
	setTimeout(() => controller.abort(), 150);
	const events = await collectEvents(stream);
	const err = events.at(-1)!;
	assert.equal(err.type, "error");
	assert.equal(err.reason, "aborted");
	await assertCleanedUp(calls[0]!);
});

test("idle timeout retires orphaned parked process", async (t) => {
	liveProcessIdleTimeoutMs.current = 50;
	t.after(() => (liveProcessIdleTimeoutMs.current = LIVE_PROCESS_IDLE_TIMEOUT_MS));

	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		promptSteps: [{ kind: "mcpCall", name: "read", arguments: { path: "a" }, meta: { progressToken: "idle-1" } }],
		promptResponse: null,
	}]);
	const events = await collectEvents(
		createAntigravityStreamFunction(runAntigravity)(getModel(), normalizeContext({ messages: [HI], tools: [READ_TOOL] }), {
			sessionId: SESSION_ID,
		}),
	);
	assert.equal(events.at(-1)?.type, "done");
	await assertCleanedUp(calls[0]!);
});

test("side-chat omits sessionId for antigravity so Side Tutor never touches parked main ACP process", async () => {
	const receivedOptions: Array<SimpleStreamOptions | undefined> = [];
	const result = await streamSideAnswer({
		engine: {
			model: getModel(),
			streamFn: (model, _ctx, options) => {
				receivedOptions.push(options);
				const s = createAssistantMessageEventStream();
				queueMicrotask(() => {
					const msg: AssistantMessage = {
						role: "assistant",
						content: [{ type: "text", text: "Side answer." }],
						api: model.api,
						provider: model.provider,
						model: model.id,
						usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						stopReason: "stop",
						timestamp: Date.now(),
					};
					s.push({ type: "start", partial: msg });
					s.push({ type: "text_start", contentIndex: 0, partial: msg });
					s.push({ type: "text_delta", contentIndex: 0, delta: "Side answer.", partial: msg });
					s.push({ type: "text_end", contentIndex: 0, content: "Side answer.", partial: msg });
					s.push({ type: "done", reason: "stop", message: msg });
					s.end();
				});
				return s;
			},
		},
		instructions: "Be concise.",
		turns: [{ role: "user", text: "Quick clarification?" }],
		chatId: "chat-should-not-leak-as-sessionId",
	});

	assert.equal(result.outcome, "done");
	assert.equal(result.text, "Side answer.");
	assert.equal(receivedOptions.length, 1);
	assert.equal(receivedOptions[0]?.sessionId, undefined);
});

test("toAntigravityEnv strips both fillGap and realEnv Gemini/Google API keys and never falls back to authenticate on -32000", async (t) => {
	const record = authEnvRecord();
	const keys = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL"] as const;
	const saved = new Map<string, string | undefined>();
	const wasReal = new Set<string>();
	for (const k of keys) {
		saved.set(k, process.env[k]);
		if (record.realEnv.has(k)) wasReal.add(k);
		process.env[k] = `secret-${k}`;
		record.realEnv.add(k);
	}
	t.after(() => {
		for (const k of keys) {
			record.fillGap.delete(k);
			if (!wasReal.has(k)) record.realEnv.delete(k);
			const prev = saved.get(k);
			if (prev === undefined) delete process.env[k];
			else process.env[k] = prev;
		}
	});

	const stripped = toAntigravityEnv();
	for (const k of keys) assert.equal(stripped[k], undefined, `${k} must be stripped even when in realEnv`);

	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		authMethods: [{ id: "gemini-api-key", name: "Gemini API key" }],
		newSessionError: { code: -32000, message: "Authentication required" },
	}]);
	const events = await collectEvents(
		createAntigravityStreamFunction(runAntigravity)(getModel(), normalizeContext({ messages: [HI] })),
	);
	const err = events.at(-1);
	assert.ok(err?.type === "error");
	assert.equal(err.error.errorMessage, AntigravityError.NotSignedIn);
	for (const k of keys) assert.equal(calls[0]!.env[k], undefined);
	const rpcMethods = readLog(calls[0]!.logFile)
		.map((entry) => (entry.rpcIn as { method?: string } | undefined)?.method)
		.filter(Boolean);
	assert.deepEqual(rpcMethods, ["initialize", "session/new"], "production stream must never call authenticate");
	await assertCleanedUp(calls[0]!);
});

test("piEngineForSpec refuses background dispatches when allowBackgroundUse is false while allowing foreground dispatches", async (t) => {
	configureAntigravityBackgroundPolicy({ backgroundAllowed: () => false });
	t.after(() => configureAntigravityBackgroundPolicy({ backgroundAllowed: () => true }));

	let noDispatchKind: string | undefined;
	const bgEngine = piEngineForSpec(
		{ provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" },
		true,
		{
			captured() {},
			beforeDispatch() { assert.fail("background call must not dispatch"); },
			noDispatch(kind) { noDispatchKind = kind; },
		},
	);
	const bgEvents = await collectEvents(bgEngine.streamFn(bgEngine.model, normalizeContext({ messages: [HI] })));
	assert.equal(bgEvents.length, 1);
	const bgErr = bgEvents[0]!;
	assert.equal(bgErr.type, "error");
	assert.equal(bgErr.error.errorMessage, ANTIGRAVITY_BACKGROUND_OFF_ERROR);
	assert.equal(usageWasAdmitted(bgErr.error.usage), false);
	assert.equal(noDispatchKind, "background");
});

test("launcher failures remove temp cwd and close MCP bridge", async () => {
	let capturedCwd = "";
	const stream = createAntigravityStreamFunction((_args, opts) => {
		capturedCwd = opts.cwd;
		return Promise.reject(new AntigravityLaunchError(AntigravityError.UpdateRequired));
	});
	const events = await collectEvents(stream(getModel(), normalizeContext({ messages: [HI], tools: [SEND_TOOL] })));
	const err = events.at(-1)!;
	assert.equal(err.type, "error");
	assert.equal(err.error.errorMessage, AntigravityError.UpdateRequired);
	assert.ok(capturedCwd);
	assert.equal(existsSync(capturedCwd), false);
});

test("malformed ACP stdout line and abrupt process exit fail cleanly and clean up resources", async (t) => {
	const { runAntigravity, calls } = createFakeAcpRun(t, [
		{ promptSteps: [{ kind: "malformed" }], promptResponse: null },
		{ promptSteps: [{ kind: "exit", code: 2, stderr: "boom" }], promptResponse: null },
	]);
	const stream = createAntigravityStreamFunction(runAntigravity);

	const malformed = await collectEvents(stream(getModel(), normalizeContext({ messages: [HI] })));
	const lastMalformed = malformed.at(-1);
	assert.ok(lastMalformed?.type === "error");
	assert.match(lastMalformed.error.errorMessage ?? "", /malformed stream output/);
	await assertCleanedUp(calls[0]!);

	const crashed = await collectEvents(stream(getModel(), normalizeContext({ messages: [HI] })));
	const lastCrashed = crashed.at(-1);
	assert.ok(lastCrashed?.type === "error");
	assert.match(lastCrashed.error.errorMessage ?? "", /exited with code 2/);
	await assertCleanedUp(calls[1]!);
});

test("pi-agent-core Agent loop executes harness tool call and completes on the same ACP child", async (t) => {
	const { runAntigravity, calls } = createFakeAcpRun(t, [{
		promptSteps: [
			{
				kind: "permission",
				params: {
					toolCall: { name: "call_mcp_tool", rawInput: { ServerName: "learnharness", ToolName: "send_to_user", Arguments: { message: "Hi!" } } },
					options: [{ optionId: "allow", kind: "allow_once" }],
				},
			},
			{ kind: "mcpCall", name: "send_to_user", arguments: { message: "Hi!" }, meta: { progressToken: "agent-call-1" }, appendResultToUpdate: true },
		],
		promptResponse: { stopReason: "end_turn", usage: { inputTokens: 6, outputTokens: 4, totalTokens: 10 } },
	}]);

	let executed = 0;
	const agent = new Agent({
		initialState: {
			model: getModel(),
			tools: [{
				name: "send_to_user",
				label: "Send",
				description: "Deliver message",
				parameters: Type.Object({ message: Type.String() }),
				execute: async () => {
					executed++;
					return { content: [{ type: "text", text: "delivered-to-ui" }], details: null };
				},
			}],
		},
		sessionId: "agent-loop-chat",
		streamFn: createAntigravityStreamFunction(runAntigravity),
	});

	await agent.prompt("greet");
	assert.equal(executed, 1);
	assert.equal(calls.length, 1);
	const last = agent.state.messages.at(-1);
	assert.ok(last?.role === "assistant");
	assert.equal(last.stopReason, "stop");
	assert.equal(getText(last), "delivered-to-ui");
	await assertCleanedUp(calls[0]!);
});

// ─── Optional Real-Binary Offline Smoke Test ─────────────────────────────────

const REAL_AGY = process.env.LH_TEST_AGY_CLI || (existsSync("/tmp/agy-inspect/agy") ? "/tmp/agy-inspect/agy" : null);

test("optional real agy binary smoke test drives offline mock Gemini SSE + loopback MCP call_mcp_tool + continuation", { skip: !REAL_AGY, timeout: 20_000 }, async (t) => {
	assert.ok(REAL_AGY);
	const home = mkdtempSync(join(tmpdir(), "agy-real-smoke-home-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));

	let mainTurn = 0;
	let sawFunctionResponse = false;
	const geminiServer = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => { body += c; });
		req.on("end", () => {
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			if (body.includes("conversation title generator")) {
				res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Offline Smoke Test" }] }, finishReason: "STOP" }] })}\n\n`);
				res.end();
				return;
			}
			mainTurn++;
			if (mainTurn === 1) {
				res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ thought: true, text: "Thinking before calling send_to_user." }] } }] })}\n\n`);
				res.write(`data: ${JSON.stringify({
					candidates: [{
						content: {
							role: "model",
							parts: [{
								functionCall: {
									name: "call_mcp_tool",
									args: {
										ServerName: "learnharness",
										ToolName: "send_to_user",
										Arguments: { message: "Hello from real agy!" },
									},
								},
							}],
						},
						finishReason: "STOP",
					}],
					usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 8, thoughtsTokenCount: 4, totalTokenCount: 27 },
				})}\n\n`);
				res.end();
			} else {
				sawFunctionResponse = body.includes("functionResponse");
				res.write(`data: ${JSON.stringify({
					candidates: [{ content: { role: "model", parts: [{ text: "Finished cleanly." }] }, finishReason: "STOP" }],
					usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 6, thoughtsTokenCount: 4, totalTokenCount: 40 },
				})}\n\n`);
				res.end();
			}
		});
	});
	await new Promise<void>((resolve) => geminiServer.listen(0, "127.0.0.1", resolve));
	t.after(() => geminiServer.close());
	const gemPort = (geminiServer.address() as net.AddressInfo).port;

	const savedEnv = {
		HOME: process.env.HOME,
		XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
		GEMINI_API_KEY: process.env.GEMINI_API_KEY,
		GOOGLE_GEMINI_BASE_URL: process.env.GOOGLE_GEMINI_BASE_URL,
	};
	t.after(() => {
		for (const [k, v] of Object.entries(savedEnv)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	});
	process.env.HOME = home;
	process.env.XDG_CONFIG_HOME = join(home, ".config");
	process.env.GEMINI_API_KEY = "offline-smoke-key";
	process.env.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${gemPort}`;

	let spawns = 0;
	const children: ChildProcessWithoutNullStreams[] = [];
	const runRealAgy: RunAntigravity = (args, options) => {
		spawns++;
		const child = spawn(REAL_AGY, [...args, "--disable-telemetry"], {
			cwd: options.cwd,
			env: options.env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			shell: false,
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));
		children.push(child);
		return child;
	};

	const stream = createAntigravityStreamFunction(runRealAgy, {
		buildEnv: () => ({ ...process.env }),
		authMethodId: "gemini-api-key",
	});
	const model = getModel("gemini-3.7-flash");
	const context1 = normalizeContext({
		systemPrompt: "You are a LearnHarness tutor.",
		messages: [{ role: "user", content: "Say hello using send_to_user.", timestamp: 0 }],
		tools: [SEND_TOOL],
	});

	const events1 = await collectEvents(stream(model, context1, { sessionId: "real-smoke-chat", reasoning: "medium" }));
	const done1 = events1.at(-1)!;
	assert.equal(done1.type, "done", `expected done, got ${JSON.stringify(done1)}`);
	assert.equal(done1.reason, "toolUse");
	assert.match(getThinking(done1.message), /Thinking before calling send_to_user/);
	const toolCall = done1.message.content.find((b) => b.type === "toolCall");
	assert.ok(toolCall?.type === "toolCall");
	assert.equal(toolCall.name, "send_to_user");
	assert.deepEqual(toolCall.arguments, { message: "Hello from real agy!" });
	assert.equal((done1.message as AssistantMessage & { cliContextWindow?: number }).cliContextWindow, 1_048_576);
	assert.equal(spawns, 1);

	const context2 = normalizeContext({
		systemPrompt: "You are a LearnHarness tutor.",
		messages: [
			{ role: "user", content: "Say hello using send_to_user.", timestamp: 0 },
			done1.message,
			toToolResult(toolCall.id, "send_to_user", "delivered"),
		],
		tools: [SEND_TOOL],
	});

	const events2 = await collectEvents(stream(model, context2, { sessionId: "real-smoke-chat", reasoning: "medium" }));
	const done2 = events2.at(-1)!;
	assert.equal(done2.type, "done", `expected done, got ${JSON.stringify(done2)}`);
	assert.equal(done2.reason, "stop");
	assert.equal(getText(done2.message), "Finished cleanly.");
	assert.equal(sawFunctionResponse, true);
	assert.equal(spawns, 1, "real agy process should resume without respawning");
	await once(children[0]!, "exit", { signal: AbortSignal.timeout(3000) });
});

test("real agy acp advertises and accepts the exact supported effort levels declared for every curated Gemini model", { skip: !REAL_AGY && "agy binary not installed" }, async (t) => {
	if (!REAL_AGY) return;
	const home = mkdtempSync(join(tmpdir(), "antigravity-real-efforts-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));

	const child = spawn(REAL_AGY, ["acp", "--process-per-session", "--include-default-customizations=false", "--disable-telemetry"], {
		cwd: home,
		env: {
			...process.env,
			HOME: home,
			XDG_CONFIG_HOME: join(home, ".config"),
			GEMINI_API_KEY: "offline-effort-parity-key",
		},
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
		shell: false,
	}) as ChildProcessWithoutNullStreams;
	t.after(() => child.kill("SIGKILL"));

	const client = new AcpClient(child, {
		harnessToolNames: new Set(),
		onUpdate: () => {},
		onMalformedOutput: (err) => assert.fail(err.message),
	});

	await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
	await client.request("authenticate", { methodId: "gemini-api-key" });
	const newSession = await client.request<{ sessionId: string; configOptions: Array<{ id: string; category?: string; options?: Array<{ value: string }> }> }>("session/new", {
		cwd: home,
		mcpServers: [],
	});
	const modelOpt = newSession.configOptions.find((o) => o.id === "model" || o.category === "model")!;
	assert.ok(modelOpt, "model configOption present");

	for (const model of ANTIGRAVITY_MODELS) {
		const setModel = await client.request<{ configOptions: Array<{ id: string; category?: string; currentValue?: string; options?: Array<{ value: string }> }> }>("session/set_config_option", {
			sessionId: newSession.sessionId,
			configId: modelOpt.id,
			value: model.id,
		});
		const thoughtOpt = setModel.configOptions.find((o) => o.id === "thought_level" || o.category === "thought_level")!;
		assert.ok(thoughtOpt, `thought_level configOption present for ${model.id}`);
		const liveLevels = (thoughtOpt.options ?? []).map((o) => o.value);
		const declaredLevels = getSupportedThinkingLevels(model);
		assert.deepEqual(declaredLevels, liveLevels, `${model.id} declared levels must match real agy acp thought_level options`);

		for (const level of declaredLevels) {
			if (level === "off") assert.fail(`${model.id} should not expose "off"`);
			const mapped = mapThinkingEffort(model, level, liveLevels);
			assert.equal(mapped, level);
			const setThought = await client.request<{ configOptions: Array<{ id: string; category?: string; currentValue?: string }> }>("session/set_config_option", {
				sessionId: newSession.sessionId,
				configId: thoughtOpt.id,
				value: mapped,
			});
			const updated = setThought.configOptions.find((o) => o.id === "thought_level" || o.category === "thought_level");
			assert.equal(updated?.currentValue, level, `real agy acp accepted thought_level=${level} on ${model.id}`);
		}
	}

	child.kill();
	await once(child, "exit", { signal: AbortSignal.timeout(3000) }).catch(() => {});
});

