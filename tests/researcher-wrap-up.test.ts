/**
 * Researcher wrap-up: a run whose last message has no text gets ONE more
 * request to write its brief. Since upstream 0.7.0 the researcher has no turn
 * limit (owner's decision), so a run can no longer end on a capped tool call.
 * Scripted, zero network.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { describe, it } from "node:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	fauxToolCall,
	type AssistantMessage,
	type FauxResponseStep,
	type Usage,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { SearchProvider } from "../src/core/search.ts";
import { RESEARCH_WRAP_UP_MESSAGE, runResearcherAgent } from "../src/agent/subagents/researcher.ts";
import { runSubagent } from "../src/agent/subagents/pi-run.ts";
import { modelFromAntigravityOffer, setAntigravityModels } from "../src/agent/antigravity/catalog.ts";
import { rejectAntigravityStream } from "../src/agent/antigravity/provider.ts";
import { ANTIGRAVITY_BACKGROUND_OFF_ERROR, configureAntigravityBackgroundPolicy } from "../src/agent/antigravity/bridge.ts";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";

const BRIEF = "## Summary\nThe brief.\n\n## Gaps\nNone.";
const WRAP_BRIEF = "## Summary\nWrap-up brief.\n\n## Gaps\nSome.";

interface Seen {
	messages: Array<{ role: string; content: unknown }>;
	tools?: unknown[];
}

function engine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

/** A step that records the request context, then answers with `message`. */
function capturing(seen: Seen[], message: AssistantMessage): FauxResponseStep {
	const factory = (context: Seen) => {
		seen.push({ messages: [...context.messages], tools: context.tools });
		return message;
	};
	return factory as unknown as FauxResponseStep;
}

function stubSearch(): SearchProvider & { queries: string[] } {
	const queries: string[] = [];
	return {
		id: "tavily",
		async search(query: string, count: number) {
			queries.push(`${query} (${count})`);
			return [{ title: "sigma.js", url: "https://www.sigmajs.org/", snippet: "v3 released" }];
		},
		queries,
	};
}

function toolTurn(n: number, text?: string): AssistantMessage {
	const blocks = [
		...(text ? [fauxText(text)] : []),
		fauxToolCall("web_search", { query: `q${n}` }, { id: `ws${n}` }),
	];
	return fauxAssistantMessage(blocks, { stopReason: "toolUse" });
}

function toolTurns(count: number): AssistantMessage[] {
	return Array.from({ length: count }, (_, i) => toolTurn(i));
}

async function run(steps: FauxResponseStep[], opts: { abortSignal?: AbortSignal } = {}) {
	const search = stubSearch();
	const calls: Usage[] = [];
	const text = await runResearcherAgent("research it", {
		engine: engine(steps),
		search: () => search,
		onUsage: (u) => calls.push(u),
		abortSignal: opts.abortSignal,
	});
	return { text, calls: calls.length, search };
}

function lastUserText(seen: Seen): string | undefined {
	const last = seen.messages[seen.messages.length - 1];
	if (!last || last.role !== "user") return undefined;
	const c = last.content;
	if (typeof c === "string") return c;
	return (c as Array<{ type: string; text?: string }>).filter((b) => b.type === "text").map((b) => b.text).join("");
}

function wrapUpSent(seen: Seen[]): boolean {
	return seen.some((s) => s.messages.some((m) => m.role === "user" && JSON.stringify(m.content).includes(RESEARCH_WRAP_UP_MESSAGE)));
}

describe("researcher wrap-up", () => {
	it("the wrap-up text is the approved one", () => {
		assert.equal(
			RESEARCH_WRAP_UP_MESSAGE,
			"Your last message contained no brief. Do not call any more tools. Write your final brief now, in the required format, using only what you have already gathered. If something could not be established, say so under Gaps.",
		);
	});

	it("control: tool turns then a brief returns it with no extra call", async () => {
		const seen: Seen[] = [];
		const { text, calls } = await run([...toolTurns(3), capturing(seen, fauxAssistantMessage([fauxText(BRIEF)]))]);
		assert.equal(text, BRIEF);
		assert.equal(calls, 4);
		assert.equal(wrapUpSent(seen), false);
	});

	it("no turn limit: 20 tool turns, then a brief, with no wrap-up", async () => {
		const seen: Seen[] = [];
		const { text, calls, search } = await run([...toolTurns(20), capturing(seen, fauxAssistantMessage([fauxText(BRIEF)]))]);
		assert.equal(text, BRIEF);
		assert.equal(calls, 21);
		assert.equal(search.queries.length, 20);
		assert.equal(wrapUpSent(seen), false);
	});

	it("B: a thinking-only final message gets a wrap-up", async () => {
		const seen: Seen[] = [];
		const { text, calls } = await run([
			...toolTurns(2),
			fauxAssistantMessage([fauxThinking("hmm")]),
			capturing(seen, fauxAssistantMessage([fauxText(WRAP_BRIEF)])),
		]);
		assert.equal(text, WRAP_BRIEF);
		assert.equal(calls, 4);
		assert.equal(seen.length, 1);
		assert.equal(lastUserText(seen[0]!), RESEARCH_WRAP_UP_MESSAGE);
		// Tool declarations travel as system messages in the transcript.
		const sys = seen[0]!.messages as Array<{ role: string; toolsAdded?: Array<{ name: string }>; toolsRemoved?: unknown[] }>;
		const added = sys.filter((m) => m.role === "system").flatMap((m) => m.toolsAdded ?? []);
		assert.ok(added.some((t) => t.name === "web_search"), "tools are still declared");
		assert.ok(!sys.some((m) => m.toolsRemoved?.length), "no tool was removed");
	});

	it("C: brief plus a tool call, then a thinking-only closing message", async () => {
		const seen: Seen[] = [];
		const { text } = await run([
			toolTurn(0, BRIEF),
			fauxAssistantMessage([fauxThinking("done")]),
			capturing(seen, fauxAssistantMessage([fauxText(WRAP_BRIEF)])),
		]);
		assert.equal(text, WRAP_BRIEF);
		assert.equal(lastUserText(seen[0]!), RESEARCH_WRAP_UP_MESSAGE);
	});

	it("D: a final message cut by length with only thinking gets a wrap-up", async () => {
		const seen: Seen[] = [];
		const { text } = await run([
			...toolTurns(1),
			fauxAssistantMessage([fauxThinking("a long thought")], { stopReason: "length" }),
			capturing(seen, fauxAssistantMessage([fauxText(WRAP_BRIEF)])),
		]);
		assert.equal(text, WRAP_BRIEF);
		assert.equal(lastUserText(seen[0]!), RESEARCH_WRAP_UP_MESSAGE);
	});

	it("a tool call in the wrap-up reply is refused and the run ends", async () => {
		const { text, calls, search } = await run([
			...toolTurns(2),
			fauxAssistantMessage([fauxThinking("hmm")]),
			fauxAssistantMessage(
				[fauxText(WRAP_BRIEF), fauxToolCall("web_search", { query: "distinctive-wrap-up-query" }, { id: "late" })],
				{ stopReason: "toolUse" },
			),
		]);
		assert.equal(text, WRAP_BRIEF);
		assert.equal(calls, 4);
		assert.ok(!search.queries.some((q) => q.includes("distinctive-wrap-up-query")));
		assert.equal(search.queries.length, 2);
	});

	it("a wrap-up reply with no text resolves to an empty string, with one wrap-up only", async () => {
		const seen: Seen[] = [];
		const { text, calls } = await run([
			...toolTurns(2),
			fauxAssistantMessage([fauxThinking("hmm")]),
			capturing(seen, fauxAssistantMessage([fauxThinking("nothing to say")])),
		]);
		assert.equal(text, "");
		assert.equal(calls, 4);
		assert.equal(seen.length, 1);
	});

	it("an abort during the wrap-up rejects with an AbortError", async () => {
		const controller = new AbortController();
		const stuck = (_context: unknown, options: { signal?: AbortSignal } | undefined) =>
			new Promise<AssistantMessage>((resolve) => {
				const sig = options?.signal;
				const done = () => resolve(fauxAssistantMessage("late"));
				if (sig?.aborted) return done();
				sig?.addEventListener("abort", done, { once: true });
				setTimeout(() => controller.abort(), 20);
			});
		await assert.rejects(
			run([...toolTurns(2), fauxAssistantMessage([fauxThinking("hmm")]), stuck as unknown as FauxResponseStep], { abortSignal: controller.signal }),
			(err: Error) => err.name === "AbortError",
		);
	});

	it("a provider error in the normal run rejects and sends no wrap-up", async () => {
		const seen: Seen[] = [];
		await assert.rejects(
			run([
				...toolTurns(1),
				fauxAssistantMessage([fauxToolCall("web_search", { query: "x" }, { id: "e" })], {
					stopReason: "error",
					errorMessage: "provider exploded",
				}),
				capturing(seen, fauxAssistantMessage([fauxText(WRAP_BRIEF)])),
			]),
			/provider exploded/,
		);
		assert.equal(seen.length, 0);
	});

	it("runSubagent without wrapUp ends on the capped tool call with empty text and no extra call", async () => {
		const noop: AgentTool<any, any> = {
			name: "noop",
			label: "noop",
			description: "does nothing",
			parameters: { type: "object", properties: {} } as never,
			execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
		};
		const steps: FauxResponseStep[] = [
			...Array.from({ length: 3 }, (_, i) =>
				fauxAssistantMessage([fauxToolCall("noop", {}, { id: `n${i}` })], { stopReason: "toolUse" }),
			),
			fauxAssistantMessage([fauxText("never reached")]),
		];
		let calls = 0;
		const result = await runSubagent([noop], {
			engine: engine(steps),
			systemPrompt: "x",
			prompt: "go",
			maxTurns: 3,
			onUsage: () => {
				calls++;
			},
		});
		assert.equal(result.text, "");
		assert.equal(calls, 3);
	});

	it("native ACP researcher continues via session/resume for wrap-up, refuses wrap-up tools, counts usage once per prompt, and closes session", { timeout: 15_000 }, async () => {
		const agyModel = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
		setAntigravityModels([agyModel]);
		configureAntigravityBackgroundPolicy({ backgroundAllowed: () => true });

		const events: string[] = [];
		const fixtureScript = `
const rl = require('node:readline').createInterface({ input: process.stdin });
let server;
let resumed = false;
const sessionId = 'research-wrapup-session';
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
async function tool(name, args, id) {
  const res = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: server.headers[0].value }, body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) });
  return (await res.json()).result;
}
rl.on('line', async line => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') reply(req.id, { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.28' }, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
  else if (req.method === 'session/new' || req.method === 'session/resume') {
    resumed = req.method === 'session/resume';
    process.stderr.write('EVENT:' + req.method + '\\n');
    server = req.params.mcpServers[0];
    if (server) await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: server.headers[0].value }, body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list', params: {} }) });
    reply(req.id, { sessionId, configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini Neon' }] }] });
  } else if (req.method === 'session/close') {
    process.stderr.write('EVENT:session/close\\n');
    reply(req.id, {});
  } else if (req.method === 'session/prompt') {
    if (!resumed) {
      await tool('web_search', { query: 'initial-query' }, 1);
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Need to synthesize.' } } } });
      reply(req.id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
    } else {
      const promptText = JSON.stringify(req.params.prompt);
      process.stderr.write('WRAPUP_HAS_TEXT:' + promptText.includes(${JSON.stringify(RESEARCH_WRAP_UP_MESSAGE)}) + '\\n');
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(WRAP_BRIEF)} } } } });
      const refused = await tool('web_search', { query: 'forbidden-wrapup-query' }, 2);
      process.stderr.write('WRAPUP_TOOL_REFUSED:' + JSON.stringify(refused) + '\\n');
      reply(req.id, { stopReason: 'cancelled', usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 } });
    }
  }
});`;
		const runAcp: RunAcpBinary = (_args, options) => {
			const child = spawn(process.execPath, ["-e", fixtureScript], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
			child.stderr.on("data", (chunk: Buffer) => { events.push(chunk.toString("utf8")); });
			return child;
		};
		const search = stubSearch();
		const usages: Usage[] = [];
		const text = await runResearcherAgent("research sigma.js", {
			engine: { model: agyModel, level: "off", streamFn: rejectAntigravityStream },
			search: () => search,
			onUsage: (u) => usages.push(u),
			runAcp,
		});
		const log = events.join("");
		assert.equal(text, WRAP_BRIEF);
		assert.equal(search.queries.length, 1, "only initial search ran; wrap-up tool call refused");
		assert.ok(!search.queries.some((q) => q.includes("forbidden-wrapup-query")));
		assert.equal(usages.length, 2, "one usage report per prompt");
		assert.equal(usages[0]!.totalTokens, 15);
		assert.equal(usages[1]!.totalTokens, 20);
		assert.match(log, /EVENT:session\/new/);
		assert.match(log, /WRAPUP_HAS_TEXT:true/);
		assert.match(log, /EVENT:session\/close/);
	});

	it("Antigravity researcher refuses background execution before spawning agy when background use is off", async () => {
		const agyModel = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
		setAntigravityModels([agyModel]);
		configureAntigravityBackgroundPolicy({ backgroundAllowed: () => false });
		let spawns = 0;
		const runAcp: RunAcpBinary = () => {
			spawns++;
			throw new Error("must not spawn agy when background use is off");
		};
		try {
			await assert.rejects(
				runResearcherAgent("research blocked", {
					engine: { model: agyModel, level: "off", streamFn: rejectAntigravityStream },
					search: () => stubSearch(),
					runAcp,
				}),
				(err: unknown) => err instanceof Error && err.message === ANTIGRAVITY_BACKGROUND_OFF_ERROR,
			);
			assert.equal(spawns, 0);
		} finally {
			configureAntigravityBackgroundPolicy({ backgroundAllowed: () => true });
		}
	});
});
