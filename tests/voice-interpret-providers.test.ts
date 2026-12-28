/**
 * The interpreter's one model call on every provider kind the app supports
 * for the conversation model (voice, the live fix round), through each
 * provider's REAL stream function with a scripted backend: ChatGPT's
 * subscription stream (a faked desktop IPC and a scripted Responses backend,
 * as tests/empty-reply-flow.test.ts drives it), an OpenAI API key (pi-ai's
 * Responses path), Anthropic (pi-ai's Messages path), an OpenAI-compatible
 * provider (pi-ai's Chat Completions path, OpenRouter's) and the Claude Code
 * CLI (its real stream function over tests/fixtures/claude-code/fake-claude.mjs).
 * Each returns the reply's text; a failure is an InterpretFailure with the
 * provider's message; and through the route, the session's own ChatGPT model
 * answers, with no log line, and a missing key logs one. Synthetic only.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it, type TestContext } from "node:test";
import type { Model } from "@earendil-works/pi-ai";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-voice-providers-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { piModels, piEngineForSpec } = await import("../src/agent/models.ts");
const { refreshChatGPTModels } = await import("../src/agent/chatgpt-bridge.ts");
const { CLAUDE_CODE_MODELS } = await import("../src/agent/claude-code/provider.ts");
const { createClaudeCodeStreamFunction } = await import("../src/agent/claude-code/stream.ts");
type RunClaude = import("../src/agent/claude-code/stream.ts").RunClaude;
const { interpretOnEngine, InterpretFailure, productionListener, voiceLessonInterpretResponse, VOICE_INTERPRET_MAX_TOKENS, VOICE_INTERPRET_REASONING_MAX_TOKENS } = await import("../src/server/voice-interpret.ts");
const { VOICE_LISTENER_MODEL } = await import("../src/core/voice/lesson.ts");
const { sessionCost: serverSessionCost } = await import("../src/server/pricing.ts");
const { pendingQuestionOf } = await import("../src/core/native-messages.ts");
const { voiceQuestionOf } = await import("../src/core/voice/speak.ts");
const { interpreterPrompt, INTERPRET_RETRY_NOTE } = await import("../src/core/voice/interpret.ts");
const { chatStore } = await import("../src/store/chats.ts");

const REPLY = '{"kind":"answer","options":[1],"dontKnow":false,"text":null,"confidence":null,"thinking":null}';
const prompt = interpreterPrompt("answer", { kind: "quiz", prompt: "Why?", multi: false, options: [{ letter: "A", label: "x" }, { letter: "B", label: "y" }] }, "Bee.");
const call = (signal = new AbortController().signal) => ({ chatId: "chat_voice_providers", system: prompt.system, user: prompt.user, signal });

// ─── One scripted backend for every HTTP provider ────────────────────────────
type Shape = "text" | "error" | "empty" | "notfound" | "throw" | "garbled" | "unclear" | "hang";
let script: Shape[] = [];
const bodies: Array<{ url: string; body: Record<string, unknown>; auth: string | null; headers?: string }> = [];
const realFetch = globalThis.fetch;
const sse = (events: unknown[], named = false) => new Response(events.map((e) => `${named ? `event: ${(e as { type: string }).type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("") + (named ? "" : "data: [DONE]\n\n"), { headers: { "content-type": "text/event-stream" } });

function responsesStream(text: string | null) {
	const reasoning = { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "enc" };
	const item = { id: "msg_1", type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text, annotations: [] }] };
	const out = text === null ? [reasoning] : [reasoning, item];
	const events: unknown[] = [{ type: "response.created", response: { id: "resp_1" } }];
	out.forEach((o, i) => {
		events.push({ type: "response.output_item.added", output_index: i, item: o.type === "message" ? { ...o, content: [] } : o });
		events.push({ type: "response.output_item.done", output_index: i, item: o });
	});
	events.push({ type: "response.completed", response: { status: "completed", output: out, usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } });
	return sse(events).text().then((body) => new Response(body.replace("data: [DONE]\n\n", ""), { headers: { "content-type": "text/event-stream" } }));
}
function completionsStream(text: string) {
	return sse([
		{ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
		{ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
	]);
}
function messagesStream(text: string) {
	return sse([
		{ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 4, output_tokens: 1 } } },
		{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
		{ type: "message_stop" },
	], true);
}

// ─── ChatGPT's desktop bridge, faked (as in tests/empty-reply-flow.test.ts) ──
const chatgptModel = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;
let epoch = 1, revision = 1;
const status = () => ({ available: true, pending: false, allowBackgroundUse: false, activeId: "scratch", accounts: [{ id: "scratch", registration: "oaiapp_scratch", email: "dummy@example.invalid", connected: true, planEnabled: true, background: false }], error: null });
const ipc = (m: unknown) => (process.emit as (name: string, m: unknown) => boolean)("message", m);
const leases: boolean[] = [];
/** Every op the server asked the faked desktop for ("models" is a catalog refresh). */
const ops: string[] = [];
const saved = { send: Object.getOwnPropertyDescriptor(process, "send"), connected: Object.getOwnPropertyDescriptor(process, "connected"), desktop: process.env.LH_DESKTOP_SERVER, secret: process.env.LH_DESKTOP_API_SECRET, openai: process.env.OPENAI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY, openrouter: process.env.OPENROUTER_API_KEY, mode: process.env.LH_SERVER_MODE };

before(() => {
	process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
	process.env.OPENAI_API_KEY = "sk-test-openai-key-presence"; process.env.ANTHROPIC_API_KEY = "test-anthropic-key-presence"; process.env.OPENROUTER_API_KEY = "test-openrouter-key-presence";
	Object.defineProperty(process, "connected", { configurable: true, value: true });
	Object.defineProperty(process, "send", { configurable: true, value: (m: { op: string; id: string; background?: boolean }, callback?: () => void) => {
		ops.push(m.op);
		if (m.op === "lease") leases.push(m.background === true);
		const value = { epoch: 1, authorityRevision: epoch, revision, ...(m.op === "lease" ? { accountId: "scratch", accessToken: "dummy-oauth-native" } : { status: status(), accountId: "scratch", models: [{ id: chatgptModel.id, name: "Scratch" }] }) };
		queueMicrotask(() => ipc({ channel: "lh:chatgpt", id: m.id, op: m.op, ok: true, value })); callback?.(); return true;
	} });
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = request.url;
		const body = JSON.parse(await request.text()) as Record<string, unknown>;
		bodies.push({ url, body, auth: request.headers.get("authorization"), headers: JSON.stringify([...request.headers.entries()]) });
		const shape = script.shift() ?? "text";
		if (shape === "error") return Response.json({ error: { message: "Unsupported parameter: something for this model.", type: "invalid_request_error" } }, { status: 400 });
		if (shape === "notfound") return Response.json({ error: { message: "The model `gpt-6-luna` does not exist or you do not have access to it.", type: "invalid_request_error", code: "model_not_found" } }, { status: 404 });
		if (shape === "throw") throw Object.assign(new TypeError("fetch failed"), { code: "ECONNRESET" });
		if (shape === "hang") return new Promise<Response>((_, reject) => request.signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError"))));
		if (url.includes("/responses")) return responsesStream(shape === "empty" ? null : shape === "garbled" ? "not json" : shape === "unclear" ? '{"kind":"unclear"}' : REPLY);
		if (url.includes("/chat/completions")) return completionsStream(REPLY);
		if (url.includes("/messages")) return messagesStream(REPLY);
		return new Response("no such route", { status: 404 });
	}) as typeof fetch;
});
after(() => {
	globalThis.fetch = realFetch;
	for (const [name, value] of [["LH_DESKTOP_SERVER", saved.desktop], ["LH_DESKTOP_API_SECRET", saved.secret], ["OPENAI_API_KEY", saved.openai], ["ANTHROPIC_API_KEY", saved.anthropic], ["OPENROUTER_API_KEY", saved.openrouter], ["LH_SERVER_MODE", saved.mode]] as const) {
		if (value === undefined) delete process.env[name]; else process.env[name] = value;
	}
	if (saved.send) Object.defineProperty(process, "send", saved.send); else delete (process as { send?: unknown }).send;
	if (saved.connected) Object.defineProperty(process, "connected", saved.connected); else delete (process as { connected?: boolean }).connected;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const engine = (provider: string, id: string) => piEngineForSpec({ provider, id, thinkingLevel: "off" }, false, { captured() {}, beforeDispatch() {}, noDispatch() {} });
const last = () => bodies.at(-1)!;
const flat = (value: unknown) => JSON.stringify(value);

describe("the interpreter's call on each provider kind", () => {
	it("ChatGPT (subscription): its own lease and one foreground dispatch; the reply's text; no output cap on the wire (the plan's backend takes none)", async () => {
		epoch++; revision++;
		await refreshChatGPTModels([chatgptModel]);
		leases.length = 0;
		const text = await interpretOnEngine(engine("chatgpt", chatgptModel.id), call());
		assert.equal(text, REPLY);
		assert.deepEqual(leases, [false], "one lease, foreground (background use is off on this account)");
		const { url, body } = last();
		assert.match(url, /\/responses$/);
		assert.equal(body.max_output_tokens, undefined);
		assert.ok(flat(body).includes("never answer the question yourself"), "the system text is sent");
		assert.equal(body.tools, undefined);
	});
	it("ChatGPT: a reply with no text is an empty string (the route reads it as not understood), a refusal a failure", async () => {
		script = ["empty"];
		assert.equal(await interpretOnEngine(engine("chatgpt", chatgptModel.id), call()), "");
		script = ["error"];
		await assert.rejects(interpretOnEngine(engine("chatgpt", chatgptModel.id), call()), (err: unknown) => err instanceof InterpretFailure && err.kind === "model_failed" && /^chatgpt_/.test(err.classification), "the app's own ChatGPT sentence, by name");
	});
	it("OpenAI (API key): the Responses path with a cap that leaves room for the lowest thinking level", async () => {
		const e = engine("openai", "gpt-5");
		assert.notEqual(e.level, "off", "gpt-5 can't switch thinking off");
		assert.equal(await interpretOnEngine(e, call()), REPLY);
		const { url, body } = last();
		assert.match(url, /api\.openai\.com\/v1\/responses$/);
		assert.equal(body.max_output_tokens, VOICE_INTERPRET_REASONING_MAX_TOKENS);
		assert.equal((body.reasoning as { effort?: string } | undefined)?.effort, e.level);
		script = ["error"];
		await assert.rejects(interpretOnEngine(e, call()), (err: unknown) => err instanceof InterpretFailure && err.classification === "400 invalid_request_error", "a status and a type, never the provider's words");
	});
	it("Anthropic (API key): the Messages path, thinking off, the small cap, the system text as the system prompt", async () => {
		const e = engine("anthropic", "claude-sonnet-4-6");
		assert.equal(e.level, "off");
		assert.equal(await interpretOnEngine(e, call()), REPLY);
		const { url, body } = last();
		assert.match(url, /\/v1\/messages(\?|$)/);
		assert.equal(body.max_tokens, VOICE_INTERPRET_MAX_TOKENS);
		assert.ok(flat(body.system).includes("never answer the question yourself"));
		assert.notEqual((body.thinking as { type?: string } | undefined)?.type, "enabled", "no thinking");
	});
	it("An OpenAI-compatible provider (OpenRouter's Chat Completions path)", async () => {
		const e = engine("openrouter", "z-ai/glm-5.3-flash");
		assert.equal(await interpretOnEngine(e, call()), REPLY);
		const { url, body } = last();
		assert.match(url, /\/chat\/completions$/);
		assert.equal((body.messages as Array<{ role: string }>)[0]!.role, "system");
		assert.ok("max_tokens" in body || "max_completion_tokens" in body, "a cap is sent");
	});
	it("Claude Code (the CLI): the real stream function over the stand-in CLI, no session id, no tools", async (t) => {
		const { runClaude, calls } = fakeClaude(t, REPLY);
		const e = { model: CLAUDE_CODE_MODELS.find((m) => m.id === "sonnet")!, streamFn: createClaudeCodeStreamFunction(runClaude), level: "low" as const };
		assert.equal(await interpretOnEngine(e, call()), REPLY);
		assert.equal(calls.length, 1);
		assert.ok(calls[0]!.systemPrompt.includes("never answer the question yourself"));
		assert.ok(!calls[0]!.args.includes("--resume"), "a fresh process, never a resumed session");
	});
	it("Antigravity (native ACP): managed one-shot works with background use off, zero tools, no resume, retry note, and safe failure", { timeout: 15_000 }, async (t) => {
		const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
		const { rejectAntigravityStream } = await import("../src/agent/antigravity/provider.ts");
		const { configureAntigravityBackgroundPolicy } = await import("../src/agent/antigravity/bridge.ts");
		type RunAcpBinary = import("../src/agent/antigravity/acp-agent.ts").RunAcpBinary;

		const agyModel = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
		setAntigravityModels([agyModel]);
		configureAntigravityBackgroundPolicy({ backgroundAllowed: () => false });
		t.after(() => configureAntigravityBackgroundPolicy({ backgroundAllowed: () => true }));
		const e = { model: agyModel, level: "off" as const, streamFn: rejectAntigravityStream };

		const makeAcp = (mode: "reply" | "empty" | "error") => {
			let log = "";
			const fixtureScript = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
rl.on('line', line => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') reply(req.id, { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.28' }, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
  else if (req.method === 'session/new' || req.method === 'session/resume') {
    process.stderr.write('METHOD:' + req.method + ';MCP:' + (req.params.mcpServers?.length ?? 0) + ';SYS:' + JSON.stringify(req.params?._meta?.antigravity?.systemPrompt?.append ?? '') + '\\n');
    reply(req.id, { sessionId: 'voice-agy-session', configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini Neon' }] }] });
  } else if (req.method === 'session/close') reply(req.id, {});
  else if (req.method === 'session/prompt') {
    process.stderr.write('PROMPT:' + JSON.stringify(req.params.prompt) + '\\n');
    if (${JSON.stringify(mode)} === 'error') {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'SECRET-PROVIDER-TEXT internal failure' } });
      return;
    }
    if (${JSON.stringify(mode)} === 'reply') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'voice-agy-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(REPLY)} } } } });
    }
    reply(req.id, { stopReason: 'end_turn', usage: { inputTokens: 9, outputTokens: 5, totalTokens: 14 } });
  }
});`;
			const runAcp: RunAcpBinary = (_args, options) => {
				const child = spawn(process.execPath, ["-e", fixtureScript], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
				child.stderr.on("data", (chunk: Buffer) => { log += chunk.toString("utf8"); });
				return child;
			};
			return { runAcp, getLog: () => log };
		};

		const usages: number[] = [];
		const ok = makeAcp("reply");
		const text = await interpretOnEngine(e, { ...call(), retryNote: INTERPRET_RETRY_NOTE }, (u) => usages.push(u.totalTokens), undefined, ok.runAcp);
		assert.equal(text, REPLY);
		assert.deepEqual(usages, [14], "usage recorded once");
		assert.match(ok.getLog(), /METHOD:session\/new;MCP:0/);
		assert.doesNotMatch(ok.getLog(), /session\/resume/);
		assert.ok(ok.getLog().includes("never answer the question yourself"));
		assert.ok(ok.getLog().includes(INTERPRET_RETRY_NOTE));

		const empty = makeAcp("empty");
		assert.equal(await interpretOnEngine(e, call(), (u) => usages.push(u.totalTokens), undefined, empty.runAcp), "");
		assert.deepEqual(usages, [14, 14]);

		const failed = makeAcp("error");
		await assert.rejects(
			interpretOnEngine(e, call(), undefined, undefined, failed.runAcp),
			(err: unknown) => err instanceof InterpretFailure && err.kind === "model_failed" && !err.classification.includes("SECRET-PROVIDER-TEXT"),
		);
	});
});

/** The fast listener needs the server's OpenAI API key; these cases are the session's model alone, as before it. */
function withoutOpenAIKey() {
	let kept: string | undefined;
	before(() => { kept = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY; });
	after(() => { process.env.OPENAI_API_KEY = kept; });
}

describe("through the route, on the session's own model", () => {
	withoutOpenAIKey();
	it("a ChatGPT session's reading comes back, with no log line; a provider with no key says so, in one line with no words of the learner's", async () => {
		process.env.LH_SERVER_MODE = "1";
		epoch++; revision++;
		await refreshChatGPTModels([chatgptModel]);
		ops.length = 0;
		const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
		const question = { id: "m_q", role: "assistant", stopReason: "toolUse", timestamp: 2, api: "x", provider: "x", model: "x", usage, content: [{ type: "toolCall", id: "call_q1", name: "quiz", arguments: { type: "check", nodeId: "n", question: "SECRET-Q Why?", options: [{ label: "SECRET-A", value: "a" }, { label: "SECRET-B", value: "b" }], correctAnswer: "b", explanation: "e" } }] };
		const make = (model: { provider: string; id: string }) => {
			const chat = chatStore.createChat("Voice providers");
			chatStore.saveSettings(chat.id, { model });
			chatStore.saveMessages(chat.id, [{ id: "m_u", role: "user", content: "Teach me", timestamp: 1 }, question] as never);
			return chat.id;
		};
		const lines: string[] = [];
		const ask = (chatId: string, text: string) => voiceLessonInterpretResponse(new Request(`http://localhost/api/chats/${chatId}/voice/interpret`, { method: "POST", headers: { "x-learnharness-voice": "1", "content-type": "application/json" }, body: JSON.stringify({ text, mode: "answer" }) }), chatId, { liveCall: () => true, log: (line) => lines.push(line) });
		const chatgpt = make({ provider: "chatgpt", id: chatgptModel.id });
		const ok = await ask(chatgpt, "SECRET-SAID bee");
		assert.equal(ok.status, 200);
		assert.deepEqual(ops, ["lease"], "the model is in the catalog: no catalog refresh before the call");
		// The call's tokens are on the session's meter, as a Tutor answer's are: one entry, one step.
		const turns = chatStore.getChat(chatgpt)!.turns ?? [];
		assert.equal(turns.length, 1);
		assert.equal(turns[0]!.model, "chatgpt:gpt-5");
		assert.equal(turns[0]!.messageId, turns[0]!.id);
		assert.match(turns[0]!.id, /^voice_interpret_/);
		assert.deepEqual(turns[0]!.steps, [{ inputTokens: 4, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, cacheWrite1hTokens: 0, reasoningTokens: 0 }]);
		assert.equal(chatStore.getChat(chatgpt)!.messages.length, 2, "nothing else in the record changed");
		const reading = ((await ok.json()) as { interpretation: { kind: string; options?: number[] } }).interpretation;
		assert.equal(reading.kind, "answer");
		assert.deepEqual(lines, [], "no line for a reading");
		delete process.env.ANTHROPIC_API_KEY;
		const noKeyChat = make({ provider: "anthropic", id: "claude-sonnet-4-6" });
		const noKey = await ask(noKeyChat, "SECRET-SAID bee");
		process.env.ANTHROPIC_API_KEY = "test-anthropic-key-presence";
		assert.equal(noKey.status, 503);
		assert.equal(chatStore.getChat(noKeyChat)!.turns, undefined, "a request refused before the model adds nothing to the meter");
		assert.equal(((await noKey.json()) as { code: string }).code, "no_key");
		assert.deepEqual(lines, ["[LearnHarness] Voice interpret: anthropic:claude-sonnet-4-6; mode answer; no key"]);
		script = ["error"];
		const failed = await ask(chatgpt, "SECRET-SAID bee");
		assert.equal(failed.status, 502);
		assert.match(lines.at(-1)!, /^\[LearnHarness\] Voice interpret: chatgpt:gpt-5; mode answer; model failed: [^\n]{1,200}$/);
		for (const line of lines) assert.ok(!/SECRET|bee|Why\?/.test(line), line);
	});
});

describe("the retry after an empty reply, and the catalog, on the real ChatGPT path", () => {
	withoutOpenAIKey();
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const question = { id: "m_q", role: "assistant", stopReason: "toolUse", timestamp: 2, api: "x", provider: "x", model: "x", usage, content: [{ type: "toolCall", id: "call_q1", name: "quiz", arguments: { type: "check", nodeId: "n", question: "SECRET-Q Why?", options: [{ label: "SECRET-A", value: "a" }, { label: "SECRET-B", value: "b" }], correctAnswer: "b", explanation: "e" } }] };
	const make = () => {
		const chat = chatStore.createChat("Voice retry");
		chatStore.saveSettings(chat.id, { model: { provider: "chatgpt", id: chatgptModel.id } });
		chatStore.saveMessages(chat.id, [{ id: "m_u", role: "user", content: "Teach me", timestamp: 1 }, question] as never);
		return chat.id;
	};
	const ask = (chatId: string, lines: string[]) => voiceLessonInterpretResponse(new Request(`http://localhost/api/chats/${chatId}/voice/interpret`, { method: "POST", headers: { "x-learnharness-voice": "1", "content-type": "application/json" }, body: JSON.stringify({ text: "SECRET-SAID bee", mode: "answer" }) }), chatId, { liveCall: () => true, log: (line) => lines.push(line) });
	/** The user messages of a Responses request, as text. */
	const userTexts = (body: Record<string, unknown>) => (body.input as Array<{ role?: string; content?: unknown }>).filter((item) => item.role === "user").map((item) => flat(item.content));

	it("an empty reply, then a good one: the reading, two entries on the meter, the line, the note last in the second request only", async () => {
		process.env.LH_SERVER_MODE = "1";
		await refreshChatGPTModels([chatgptModel]);
		const chatId = make();
		const lines: string[] = [];
		script = ["empty", "text"];
		const from = bodies.length;
		ops.length = 0;
		const response = await ask(chatId, lines);
		assert.equal(response.status, 200);
		assert.equal(((await response.json()) as { interpretation: { kind: string } }).interpretation.kind, "answer");
		const sent = bodies.slice(from);
		assert.equal(sent.length, 2, "two requests");
		assert.deepEqual(ops, ["lease", "lease"], "each request its own lease, no catalog refresh");
		const [first, second] = sent.map((s) => userTexts(s.body));
		assert.equal(first!.length, 1);
		assert.ok(!flat(sent[0]!.body).includes(INTERPRET_RETRY_NOTE), "the note is nowhere in the first request");
		assert.equal(second!.length, 2);
		assert.equal(second![0], first![0], "the same user message first");
		assert.ok(second![1]!.includes(INTERPRET_RETRY_NOTE), "the note is the last user message");
		assert.equal(flat(sent[1]!.body.instructions), flat(sent[0]!.body.instructions), "the same system text");
		const turns = chatStore.getChat(chatId)!.turns ?? [];
		assert.equal(turns.length, 2, "one entry per model call");
		for (const turn of turns) assert.deepEqual(turn.steps, [{ inputTokens: 4, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, cacheWrite1hTokens: 0, reasoningTokens: 0 }]);
		assert.notEqual(turns[0]!.id, turns[1]!.id);
		assert.deepEqual(lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-5; mode answer; empty reply, asked again"]);
	});

	it("empty twice: empty_reply, and both calls on the meter", async () => {
		const chatId = make();
		const lines: string[] = [];
		script = ["empty", "empty"];
		const response = await ask(chatId, lines);
		assert.equal(response.status, 502);
		assert.equal(((await response.json()) as { code: string }).code, "empty_reply");
		assert.equal((chatStore.getChat(chatId)!.turns ?? []).length, 2);
		assert.deepEqual(lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-5; mode answer; empty reply, asked again", "[LearnHarness] Voice interpret: chatgpt:gpt-5; mode answer; model failed: the reply had no text"]);
		for (const line of lines) assert.ok(!/SECRET|bee/.test(line), line);
	});

	it("the catalog is refreshed only when the model isn't in it", async () => {
		const chatId = make();
		// The desktop says its catalog authority changed: the bridge drops its catalog.
		epoch++; revision++;
		ipc({ channel: "lh:chatgpt", kind: "state", stamp: { epoch: 1, authorityRevision: epoch, revision }, status: status() });
		ops.length = 0;
		const response = await ask(chatId, []);
		assert.equal(response.status, 200);
		assert.deepEqual(ops, ["models", "lease"], "one refresh, then the call");
		ops.length = 0;
		assert.equal((await ask(chatId, [])).status, 200);
		assert.deepEqual(ops, ["lease"], "the next utterance doesn't refresh");
	});

	it("an API-key engine sends the note as a second user message after the first", async () => {
		const e = engine("anthropic", "claude-sonnet-4-6");
		assert.equal(await interpretOnEngine(e, { ...call(), retryNote: INTERPRET_RETRY_NOTE }), REPLY);
		const messages = last().body.messages as Array<{ role: string; content: unknown }>;
		const users = messages.filter((m) => m.role === "user").map((m) => flat(m.content));
		assert.ok(users.at(-1)!.includes(INTERPRET_RETRY_NOTE), "the note last");
		assert.ok(users.some((text) => text.includes("The learner said") && !text.includes(INTERPRET_RETRY_NOTE)), "the prompt before it, on its own");
	});
});

// ─── The stand-in CLI (as tests/claude-code-stream.test.ts runs it) ──────────
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
function fakeClaude(t: TestContext, reply: string): { runClaude: RunClaude; calls: Array<{ args: string[]; systemPrompt: string }> } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-voice-claude-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const lines = fs.readFileSync(fileURLToPath(new URL("./fixtures/claude-code/text.jsonl", import.meta.url)), "utf8").split("\n").filter(Boolean)
		.map((line) => line.replaceAll("hello there", JSON.stringify(reply).slice(1, -1)));
	const scenario = path.join(dir, "scenario.jsonl");
	fs.writeFileSync(scenario, `${lines.join("\n")}\n`);
	const calls: Array<{ args: string[]; systemPrompt: string }> = [];
	const runClaude: RunClaude = (args, options) => {
		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], { cwd: options.cwd, env: { ...options.env, FAKE_CLAUDE_SCENARIO: scenario }, stdio: ["pipe", "pipe", "pipe", "ipc"] }) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));
		calls.push({ args, systemPrompt: fs.readFileSync(args[args.indexOf("--system-prompt-file") + 1]!, "utf8") });
		return child;
	};
	return { runClaude, calls };
}


describe("the fast listener, on the real openai stream (the server's API key) before the session's model", () => {
	const KEY = "sk-MARKER-fast-listener-key-0123456789";
	let kept: string | undefined;
	before(() => { kept = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = KEY; process.env.LH_SERVER_MODE = "1"; });
	after(() => { process.env.OPENAI_API_KEY = kept; });
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const question = { id: "m_q", role: "assistant", stopReason: "toolUse", timestamp: 2, api: "x", provider: "x", model: "x", usage, content: [{ type: "toolCall", id: "call_q1", name: "quiz", arguments: { type: "check", nodeId: "n", question: "SECRET-Q Why?", options: [{ label: "SECRET-A", value: "a" }, { label: "SECRET-B", value: "b" }], correctAnswer: "b", explanation: "e" } }] };
	const make = (model: { provider: string; id: string } = { provider: "chatgpt", id: chatgptModel.id }) => {
		const chat = chatStore.createChat("Voice listener");
		chatStore.saveSettings(chat.id, { model });
		chatStore.saveMessages(chat.id, [{ id: "m_u", role: "user", content: "Teach me", timestamp: 1 }, question] as never);
		return chat.id;
	};
	const ask = async (chatId: string, extra: Record<string, unknown> = {}) => {
		const lines: string[] = [];
		const from = bodies.length;
		ops.length = 0;
		const response = await voiceLessonInterpretResponse(new Request(`http://localhost/api/chats/${chatId}/voice/interpret`, { method: "POST", headers: { "x-learnharness-voice": "1", "content-type": "application/json" }, body: JSON.stringify({ text: "SECRET-SAID bee", mode: "answer" }) }), chatId, { liveCall: () => true, log: (line) => lines.push(line), ...extra });
		const text = await response.text();
		for (const line of lines) assert.ok(!line.includes(KEY) && !/SECRET|bee/.test(line), line);
		assert.ok(!text.includes(KEY) && !text.includes("MARKER"), "the key never in an answer");
		return { status: response.status, body: JSON.parse(text) as Record<string, unknown>, lines, sent: bodies.slice(from), ops: [...ops] };
	};
	const isFast = (sent: { url: string; body: Record<string, unknown>; auth: string | null }) => sent.url === "https://api.openai.com/v1/responses" && sent.body.model === VOICE_LISTENER_MODEL && sent.auth === `Bearer ${KEY}`;
	/** The faked ChatGPT bridge's request: the session's model on the sign-in's token. */
	const isChatGPT = (sent: { body: Record<string, unknown>; auth: string | null }) => sent.body.model === chatgptModel.id && sent.auth === "Bearer dummy-oauth-native";
	const FAST = "[LearnHarness] Voice interpret: openai:gpt-6-luna; mode answer; ";
	const steps = (chatId: string) => (chatStore.getChat(chatId)!.turns ?? []).map((turn) => turn.model);
	before(async () => { epoch++; revision++; await refreshChatGPTModels([chatgptModel]); });

	it("answers first: one call on openai:gpt-6-luna, thinking off, the small cap, the server's key, the prompt word for word; no ChatGPT, no log line, its own priced entry", async () => {
		const chatId = make();
		script = ["text"];
		const { status, body, lines, sent, ops: asked } = await ask(chatId);
		assert.equal(status, 200);
		assert.equal((body.interpretation as { kind: string }).kind, "answer");
		assert.equal(sent.length, 1, "one call, no backup");
		const [request] = sent;
		const record = chatStore.getChat(chatId)!;
		assert.ok(isFast(request!));
		assert.equal(request!.auth, `Bearer ${KEY}`, "the server's OpenAI API key");
		assert.deepEqual(request!.body.reasoning, { effort: "none" }, "thinking off, as pi-ai sends it for this model");
		assert.equal(request!.body.max_output_tokens, VOICE_INTERPRET_MAX_TOKENS);
		assert.equal(request!.body.tools, undefined);
		// Nothing that names the lesson goes to OpenAI with the learner's words: no session id, no cache key.
		assert.ok(!JSON.stringify(request!.body).includes(chatId), "the lesson's id is not in the request's body");
		assert.ok(!(request as { headers?: string }).headers!.includes(chatId), "nor in its headers");
		const pending = pendingQuestionOf(record.messages as never)!;
		const expected = interpreterPrompt("answer", voiceQuestionOf(pending.tool, pending.toolCallId, pending.input), "SECRET-SAID bee");
		assert.deepEqual(request!.body.input, [
			{ role: "developer", content: expected.system },
			{ role: "user", content: [{ type: "input_text", text: expected.user }] },
		], "the approved system text and user message, word for word");
		assert.deepEqual(asked, [], "the ChatGPT bridge is never asked: no lease, no dispatch, no catalog refresh");
		assert.deepEqual(lines, []);
		assert.deepEqual(steps(chatId), ["openai:gpt-6-luna"]);
		const priced = serverSessionCost(record);
		assert.ok(Math.abs(priced.cost - (4 * 0.1 + 2 * 0.5) / 1e6) < 1e-15, `priced as gpt-6-luna: ${priced.cost}`);
		assert.equal(priced.unpriced, 0);
	});

	it("an error (400, 404 model_not_found, a thrown network error) falls to the session's model at once, with one line", async () => {
		for (const [shape, what] of [["error", "model failed: 400 invalid_request_error"], ["notfound", "model failed: 404 invalid_request_error model_not_found"], ["throw", "model failed"]] as const) {
			const chatId = make();
			script = [shape, "text"];
			const { status, body, lines, sent, ops: asked } = await ask(chatId);
			assert.equal(status, 200, shape);
			assert.equal((body.interpretation as { kind: string }).kind, "answer");
			assert.equal(sent.length, 2);
			assert.ok(isFast(sent[0]!));
			assert.ok(isChatGPT(sent[1]!), "then the session's ChatGPT model");
			assert.deepEqual(asked, ["lease"]);
			assert.deepEqual(lines, [`${FAST}${what}; asking chatgpt:gpt-5`]);
			assert.deepEqual(steps(chatId), ["chatgpt:gpt-5"], "the failed call reported no tokens; the backup's entry under its own model");
		}
	});

	it("its 6 seconds pass: the fast call is aborted and the session's model answers", async () => {
		const chatId = make();
		script = ["hang", "text"];
		const { status, lines, sent } = await ask(chatId, { listenerTimeoutMs: 40 });
		assert.equal(status, 200);
		assert.equal(sent.length, 2);
		assert.deepEqual(lines, [`${FAST}timeout after 0 s; asking chatgpt:gpt-5`]);
	});

	it("empty text: the session's model, no retry on the fast listener; the session's own retry still works after it", async () => {
		const chatId = make();
		script = ["empty", "empty", "text"];
		const { status, lines, sent } = await ask(chatId);
		assert.equal(status, 200);
		assert.equal(sent.filter(isFast).length, 1, "the fast listener asked once");
		assert.equal(sent.length, 3);
		assert.deepEqual(lines, [`${FAST}empty reply; asking chatgpt:gpt-5`, "[LearnHarness] Voice interpret: chatgpt:gpt-5; mode answer; empty reply, asked again"]);
		assert.deepEqual(steps(chatId), ["openai:gpt-6-luna", "chatgpt:gpt-5", "chatgpt:gpt-5"], "every call that reached a model, under its own name");
	});

	it("unreadable text: the session's model; a parsed unclear: the answer, no backup", async () => {
		const garbled = make();
		script = ["garbled", "text"];
		const first = await ask(garbled);
		assert.equal(first.sent.length, 2);
		assert.deepEqual(first.lines, [`${FAST}reply not understood (length 8, no "{"); asking chatgpt:gpt-5`]);
		const unclear = make();
		script = ["unclear"];
		const second = await ask(unclear);
		// FORK (voice debug): the answer also carries the temporary `diag` steps; the reading itself is what is pinned here.
		const { diag: _diag, ...reading } = second.body as Record<string, unknown>;
		assert.deepEqual(reading, { interpretation: { kind: "unclear" }, outcome: "unclear" });
		assert.equal(second.sent.length, 1, "no backup for a reading that fits");
		assert.deepEqual(second.lines, [`${FAST}unclear`]);
	});

	it("a session whose model is openai:gpt-6-luna: one call, not two", async () => {
		const chatId = make({ provider: "openai", id: VOICE_LISTENER_MODEL });
		assert.equal(productionListener(chatId), null);
		script = ["error"];
		const { status, sent, lines } = await ask(chatId);
		assert.equal(status, 502);
		assert.equal(sent.length, 1);
		assert.deepEqual(lines, ["[LearnHarness] Voice interpret: openai:gpt-6-luna; mode answer; model failed: 400 invalid_request_error"], "today's line, no asking");
	});

	it("the fast listener fails and the session's model has no key: no_key, as today", async () => {
		delete process.env.ANTHROPIC_API_KEY;
		const chatId = make({ provider: "anthropic", id: "claude-sonnet-4-6" });
		script = ["error"];
		const { status, body, lines, sent } = await ask(chatId);
		process.env.ANTHROPIC_API_KEY = "test-anthropic-key-presence";
		assert.equal(status, 503);
		assert.equal(body.code, "no_key");
		assert.equal(sent.length, 1);
		assert.deepEqual(lines, [`${FAST}model failed: 400 invalid_request_error; asking anthropic:claude-sonnet-4-6`, "[LearnHarness] Voice interpret: anthropic:claude-sonnet-4-6; mode answer; no key"]);
	});

	it("no key, or an empty one: no fast listener, the session's model alone", async () => {
		for (const value of [undefined, "", "   "]) {
			if (value === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = value;
			const chatId = make();
			assert.equal(productionListener(chatId), null);
			script = ["text"];
			const { status, sent, lines, ops: asked } = await ask(chatId);
			assert.equal(status, 200);
			assert.equal(sent.length, 1);
			assert.ok(isChatGPT(sent[0]!));
			assert.deepEqual(asked, ["lease"]);
			assert.deepEqual(lines, []);
		}
		process.env.OPENAI_API_KEY = KEY;
		assert.equal(productionListener(make())?.label, "openai:gpt-6-luna");
	});
});
