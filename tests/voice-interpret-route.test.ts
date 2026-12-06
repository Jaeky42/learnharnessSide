/**
 * The interpreter (src/server/voice-interpret.ts; voice plan, Phase 2,
 * decision 13): server mode only, teaching sessions only, the app's header,
 * the bounds on what the browser sends, the open question read from the
 * stored record (never from the client), the correct answer and the
 * explanation never in the prompt or the answer, the model's reply read
 * strictly, the timeout, a newer utterance superseding an older one, nothing
 * written to the record, and proxy.ts's held-session rule refusing it. The
 * model is scripted; the chats are real records in a throwaway data folder.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it, type TestContext } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-voice-interpret-"));
process.env.LH_AUTH_FILE = path.join(TMP, "secrets", "auth.json");
process.env.LH_DATA_DIR = path.join(TMP, "data");

const { stores } = await import("../src/server/stores.ts");
const { interpretBudget, recordInterpretUsage, failureClass, interpretLogLine, InterpretFailure, productionListener, voiceLessonInterpretResponse, VOICE_INTERPRET_MAX_TOKENS, VOICE_INTERPRET_REASONING_MAX_TOKENS, VOICE_INTERPRET_RETRY_MIN_MS, VOICE_INTERPRET_TIMEOUT_MS } = await import("../src/server/voice-interpret.ts");
const { VOICE_LISTENER_MODEL, VOICE_LISTENER_TIMEOUT_MS } = await import("../src/core/voice/lesson.ts");
const { INTERPRET_RETRY_NOTE, interpreterPrompt, parseInterpretation, readInterpretation } = await import("../src/core/voice/interpret.ts");
type VoiceQuestion = import("../src/core/voice/handover.ts").VoiceQuestion;
const { writeCloudPairing } = await import("../src/store/sync/pairing.ts");
const { proxy } = await import("../proxy.ts");
const { NextRequest } = await import("next/server");
type Model = import("../src/server/voice-interpret.ts").InterpretModel;

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const APP = { "x-learnharness-voice": "1", "content-type": "application/json" };
const QUIZ_INPUT = {
	type: "check", nodeId: "n1",
	question: "Why does a longer wire have more resistance?",
	options: [{ label: "More collisions", value: "collide" }, { label: "Voltage drops", value: "volt" }],
	explanation: "Electrons SECRET-EXPLANATION collide with more atoms.",
	correctAnswer: "collide",
};
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const withQuestion = [
	{ id: "m_user", role: "user", content: "Teach me resistance", timestamp: 1 },
	{ id: "m_teacher", role: "assistant", stopReason: "toolUse", timestamp: 2, api: "x", provider: "x", model: "x", usage, content: [{ type: "text", text: "Resistance grows with length." }, { type: "toolCall", id: "call_q1", name: "quiz", arguments: QUIZ_INPUT }] },
];
const idleLesson = [withQuestion[0], { ...withQuestion[1], stopReason: "stop", content: [{ type: "text", text: "Resistance grows with length." }] }];

const teach = stores.chatStore.createChat("Circuits");
stores.chatStore.saveMessages(teach.id, withQuestion as never);
const idle = stores.chatStore.createChat("Idle");
stores.chatStore.saveMessages(idle.id, idleLesson as never);
const practice = stores.chatStore.createChat("Drill", "practice");

let before: string | undefined;
beforeEach(() => { before = process.env.LH_SERVER_MODE; process.env.LH_SERVER_MODE = "1"; });
afterEach(() => { if (before === undefined) delete process.env.LH_SERVER_MODE; else process.env.LH_SERVER_MODE = before; });

const req = (chatId: string, body: unknown, headers: Record<string, string> = APP) =>
	new Request(`http://localhost/api/chats/${chatId}/voice/interpret`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });

function scriptedModel(reply: (call: Parameters<Model>[0]) => string | Promise<string>) {
	const calls: Array<Parameters<Model>[0]> = [];
	const model: Model = async (call) => { calls.push(call); return reply(call); };
	return { calls, model };
}

const liveCall = () => true;
// FORK (voice debug): temporary. `diag` (the server's account of its model calls, for the page's hidden readout) is on every answer that got past the checks; the older tests compare the reading and the code, so `read` leaves it out and `readRaw` keeps it.
const readRaw = async (response: Response) => ({ status: response.status, body: (await response.json()) as Record<string, unknown> });
const read = async (response: Response) => { const { status, body } = await readRaw(response); const { diag: _diag, ...rest } = body; return { status, body: rest }; };

describe("the interpreter route", () => {
	it("answers with the model's reading, from the question in the stored record", async () => {
		const { calls, model } = scriptedModel(() => '{"kind":"answer","options":[1],"dontKnow":false,"text":null,"confidence":90,"thinking":"more atoms in the way"}');
		const fileBefore = fs.readFileSync(path.join(TMP, "data", "chats", `${teach.id}.json`), "utf-8");
		const { status, body } = await read(await voiceLessonInterpretResponse(req(teach.id, { text: "the second one, ninety percent, because more atoms are in the way", mode: "answer" }), teach.id, { model, liveCall }));
		assert.equal(status, 200);
		assert.deepEqual(body, { interpretation: { kind: "answer", options: [1], confidence: 90, thinking: "more atoms in the way" } });
		assert.equal(calls.length, 1, "one model call");
		const prompt = calls[0]!.system + "\n" + calls[0]!.user;
		assert.match(prompt, /Why does a longer wire have more resistance\?/);
		assert.match(prompt, /More collisions/);
		assert.match(prompt, /Voltage drops/);
		for (const secret of ["collide", "volt", "SECRET-EXPLANATION", "correct"]) assert.ok(!prompt.includes(secret), `never ${secret} in the prompt`);
		assert.equal(fs.readFileSync(path.join(TMP, "data", "chats", `${teach.id}.json`), "utf-8"), fileBefore, "nothing written to the record");
	});

	it("never takes the question from the client, and never sends back the answer", async () => {
		const { calls, model } = scriptedModel(() => '{"kind":"answer","options":[0],"confidence":null,"correctAnswer":"collide","explanation":"x"}');
		const { body } = await read(await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer", question: { prompt: "INJECTED", options: ["INJECTED"] } }), teach.id, { model, liveCall }));
		assert.ok(!(calls[0]!.user + calls[0]!.system).includes("INJECTED"));
		assert.ok(!JSON.stringify(body).includes("collide"), "fields beyond the shape never leave");
		assert.deepEqual(body, { interpretation: { kind: "answer", options: [0], confidence: null, thinking: null } });
	});

	it("reads the model's reply strictly: anything off is unclear", async () => {
		for (const reply of ["not json", '{"kind":"answer","options":[7]}', '{"kind":"answer","options":[1],"dontKnow":true}', '{"kind":"message","text":"hi"}']) {
			const { model } = scriptedModel(() => reply);
			assert.deepEqual((await read(await voiceLessonInterpretResponse(req(teach.id, { text: "hm", mode: "answer" }), teach.id, { model, liveCall, log: () => {} }))).body, { interpretation: { kind: "unclear" }, outcome: "not_understood" }, reply);
		}
		const { model } = scriptedModel(() => '{"kind":"unclear"}');
		assert.deepEqual((await read(await voiceLessonInterpretResponse(req(teach.id, { text: "hm", mode: "answer" }), teach.id, { model, liveCall, log: () => {} }))).body, { interpretation: { kind: "unclear" }, outcome: "unclear" });
	});

	it("an idle lesson takes a message; the modes must fit what is open", async () => {
		const { model } = scriptedModel(() => '{"kind":"message","text":"Can we do an example?"}');
		assert.deepEqual((await read(await voiceLessonInterpretResponse(req(idle.id, { text: "um can we do an example", mode: "idle" }), idle.id, { model, liveCall }))).body, { interpretation: { kind: "message", text: "Can we do an example?" } });
		assert.equal((await voiceLessonInterpretResponse(req(idle.id, { text: "A", mode: "answer" }), idle.id, { model, liveCall })).status, 409, "no question open");
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "go on", mode: "idle" }), teach.id, { model, liveCall })).status, 409, "a question is open");
	});

	it("is server mode only, teaching only, the app's own header, bounded", async () => {
		const { calls, model } = scriptedModel(() => '{"kind":"unclear"}');
		delete process.env.LH_SERVER_MODE;
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, { model, liveCall })).status, 404, "not outside server mode");
		process.env.LH_SERVER_MODE = "1";
		const notTeaching = await voiceLessonInterpretResponse(req(practice.id, { text: "A", mode: "answer" }), practice.id, { model, liveCall });
		assert.equal(notTeaching.status, 409, "not a practice session");
		assert.equal(((await notTeaching.json()) as { code: string }).code, "not_teaching");
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }, { "content-type": "application/json" }), teach.id, { model, liveCall })).status, 403, "the app's header");
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "x".repeat(2001), mode: "answer" }), teach.id, { model, liveCall })).status, 400, "at most 2,000 characters");
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "  ", mode: "answer" }), teach.id, { model, liveCall })).status, 400);
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "grade" }), teach.id, { model, liveCall })).status, 400, "a known mode");
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, "{ not json"), teach.id, { model, liveCall })).status, 400);
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer", pad: "y".repeat(300_000) }), teach.id, { model, liveCall })).status, 413, "the body is bounded");
		assert.equal(calls.length, 0, "no model call for a refused request");
	});

	it("times out, and a failed call is no answer", async () => {
		// The route's own timer doesn't keep the process up (unref); this one does.
		const keep = setTimeout(() => undefined, 1000);
		const hang: Model = ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
		const timedOut = await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, { model: hang, timeoutMs: 20, liveCall });
		assert.equal(timedOut.status, 504);
		assert.equal(((await timedOut.json()) as { code: string }).code, "timeout");
		assert.equal(VOICE_INTERPRET_TIMEOUT_MS, 20_000);
		const failed = await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, { model: async () => { throw new Error("provider down"); }, liveCall });
		assert.equal(failed.status, 502);
		clearTimeout(keep);
	});

	it("one call at a time per chat: a newer utterance supersedes the older", async () => {
		let release: (value: string) => void = () => {};
		const first = voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, {
			model: ({ signal }) => new Promise((resolve, reject) => { release = resolve; signal.addEventListener("abort", () => reject(new Error("aborted"))); }), liveCall,
		});
		await new Promise((r) => setTimeout(r, 5));
		const second = await voiceLessonInterpretResponse(req(teach.id, { text: "B", mode: "answer" }), teach.id, { model: async () => '{"kind":"answer","options":[1],"confidence":null}', liveCall });
		release('{"kind":"answer","options":[0],"confidence":null}');
		const older = await first;
		assert.equal(older.status, 409);
		assert.equal(((await older.json()) as { code: string }).code, "superseded");
		assert.equal(second.status, 200);
	});
});

describe("the fix round", () => {
	it("answers only while this server has a live lesson call for the chat", async () => {
		const { calls, model } = scriptedModel(() => '{"kind":"unclear"}');
		const response = await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, { model, liveCall: () => false });
		assert.equal(response.status, 409);
		assert.equal(((await response.json()) as { code: string }).code, "no_call");
		assert.equal(calls.length, 0);
		// The registry by default: no call was started in this process.
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, { model })).status, 409);
	});
	it("refuses a reading for a question that is no longer the open one", async () => {
		const { calls, model } = scriptedModel(() => '{"kind":"answer","options":[0],"confidence":null}');
		const stale = await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer", toolCallId: "call_old" }), teach.id, { model, liveCall });
		assert.equal(stale.status, 409);
		assert.equal(((await stale.json()) as { code: string }).code, "question_changed");
		assert.equal(calls.length, 0);
		assert.equal((await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer", toolCallId: "call_q1" }), teach.id, { model, liveCall })).status, 200);
	});
	it("stops the model call when the page goes away", async () => {
		const page = new AbortController();
		let aborted = false;
		const hang: Model = ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }));
		const request = new Request(`http://localhost/api/chats/${teach.id}/voice/interpret`, { method: "POST", headers: APP, body: JSON.stringify({ text: "A", mode: "answer" }), signal: page.signal });
		const pending = voiceLessonInterpretResponse(request, teach.id, { model: hang, liveCall });
		await new Promise((r) => setTimeout(r, 10));
		page.abort();
		const response = await pending;
		assert.equal(aborted, true);
		assert.equal(response.status, 409);
	});
	it("always caps the model's output, thinking or not", () => {
		assert.deepEqual(interpretBudget("off"), { maxTokens: VOICE_INTERPRET_MAX_TOKENS });
		assert.deepEqual(interpretBudget(undefined), { maxTokens: VOICE_INTERPRET_MAX_TOKENS });
		assert.deepEqual(interpretBudget("minimal"), { reasoning: "minimal", maxTokens: VOICE_INTERPRET_REASONING_MAX_TOKENS });
	});
});

describe("the live fix round: one log line for a request with no usable reading", () => {
	const said = "SECRET-SAID the collisions one";
	const run = async (model: Model, extra: Record<string, unknown> = {}) => {
		const lines: string[] = [];
		const response = await voiceLessonInterpretResponse(req(teach.id, { text: said, mode: "answer" }), teach.id, { model, liveCall, log: (line) => lines.push(line), modelLabel: () => "chatgpt:gpt-6.2-astra", ...extra });
		return { response, body: (await read(response)).body, lines };
	};
	it("the formats, word for word", async () => {
		const failed = await run(async () => { throw new InterpretFailure("model_failed", 'OpenAI API error (400): {"message":"Unsupported parameter: max_output_tokens (key sk-proj-ABCDEF)","type":"invalid_request_error"}'); });
		assert.equal(failed.response.status, 502);
		assert.equal(failed.body.code, "model_failed");
		assert.deepEqual(failed.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; model failed: 400 invalid_request_error"]);
		const keep = setTimeout(() => undefined, 1000);
		const timedOut = await run(({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))), { timeoutMs: 30 });
		clearTimeout(keep);
		assert.deepEqual(timedOut.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; timeout after 0 s"]);
		const noModel = await run(async () => { throw new InterpretFailure("no_model"); });
		assert.equal(noModel.response.status, 503);
		assert.equal(noModel.body.code, "no_model");
		assert.deepEqual(noModel.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; no model"]);
		const noKey = await run(async () => { throw new InterpretFailure("no_key"); });
		assert.equal(noKey.body.code, "no_key");
		assert.deepEqual(noKey.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; no key"]);
		const empty = await run(async () => "   ");
		assert.equal(empty.response.status, 502);
		assert.equal(empty.body.code, "empty_reply", "a reply with no text is the model failing");
		assert.deepEqual(empty.lines, [
			"[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; empty reply, asked again",
			"[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; model failed: the reply had no text",
		], "asked once more, then the same failure");
		const garbled = await run(async () => "SECRET-REPLY I think they meant {B");
		assert.equal(garbled.body.outcome, "not_understood");
		assert.deepEqual(garbled.lines, ['[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; reply not understood (length 34, has "{")']);
		const unclear = await run(async () => '{"kind":"unclear","SECRET":"x"}');
		assert.deepEqual(unclear.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; unclear"]);
		const ok = await run(async () => '{"kind":"answer","options":[1]}');
		assert.equal(ok.response.status, 200);
		assert.deepEqual(ok.lines, [], "no line for a reading");
		for (const line of [...failed.lines, ...garbled.lines, ...unclear.lines]) {
			assert.ok(!/SECRET|collisions|Why does|More collisions|Voltage/.test(line), line);
		}
	});
	it("never the provider's words: only a status, a name, a code or a type, and only as short tokens", async () => {
		// A provider error that quotes the request: the utterance, the question and an option.
		const quoting = `400 Bad request: input[1].content "${said}" for "Why does a longer wire have more resistance?" with options "More collisions", "Voltage drops"`;
		const leaked = await run(async () => { throw new InterpretFailure("model_failed", quoting); });
		assert.deepEqual(leaked.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; model failed: 400"]);
		const thrown = await run(async () => { throw Object.assign(new TypeError(`fetch failed for ${said}`), { code: "ECONNRESET" }); });
		assert.deepEqual(thrown.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; model failed: ECONNRESET TypeError"]);
		const nothing = await run(async () => { throw new Error(`${said} More collisions`); });
		assert.deepEqual(nothing.lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; model failed"]);
		for (const line of [...leaked.lines, ...thrown.lines, ...nothing.lines]) assert.ok(!/SECRET|collisions|Why does|Voltage|longer wire/i.test(line), line);
		assert.equal(failureClass(Object.assign(new Error("x"), { status: 429 })), "429");
		assert.equal(failureClass('{"error":{"type":"a learner sentence with spaces","code":"rate_limit_exceeded"}}'), "rate_limit_exceeded", "a type that isn't a token is left out");
		assert.equal(failureClass("ChatGPT plan usage limit reached. Manage usage at https://chatgpt.com/settings/usage. No API-key fallback was used."), "chatgpt_usage_limit");
		assert.equal(interpretLogLine("none", "idle", { kind: "timeout", seconds: 20 }), "[LearnHarness] Voice interpret: none; mode idle; timeout after 20 s");
	});
});

describe("the interpreter's tokens on the session's meter", () => {
	it("one entry per call, priced by the existing sessionCost, nothing else in the record changed", async () => {
		const { sessionCost } = await import("../src/core/prices.ts");
		const chat = stores.chatStore.createChat("Meter");
		stores.chatStore.saveMessages(chat.id, withQuestion as never);
		const before = JSON.stringify(stores.chatStore.getChat(chat.id)!.messages);
		const usage = { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
		recordInterpretUsage(chat.id, "openai:gpt-5", usage);
		const record = stores.chatStore.getChat(chat.id)!;
		assert.equal(record.turns?.length, 1);
		assert.equal(JSON.stringify(record.messages), before);
		const pricing = sessionCost(record, (step, model) => (model === "openai:gpt-5" ? (step.inputTokens ?? 0) * 0.000001 + (step.outputTokens ?? 0) * 0.00001 : null));
		assert.ok(Math.abs(pricing.cost - (1000 * 0.000001 + 200 * 0.00001)) < 1e-12);
		assert.equal(pricing.unpriced, 0);
		recordInterpretUsage(chat.id, "openai:gpt-5", usage);
		assert.equal(stores.chatStore.getChat(chat.id)!.turns?.length, 2, "each call its own entry");
	});
	it("a scripted model (no real call) adds nothing", async () => {
		const chat = stores.chatStore.createChat("Meter none");
		stores.chatStore.saveMessages(chat.id, withQuestion as never);
		await voiceLessonInterpretResponse(req(chat.id, { text: "hm", mode: "answer" }), chat.id, { model: async () => '{"kind":"unclear"}', liveCall, log: () => {} });
		assert.equal(stores.chatStore.getChat(chat.id)!.turns, undefined);
	});
});

describe("a session another device holds (proxy.ts)", () => {
	it("refuses the interpreter before the route", async () => {
		delete process.env.LH_SERVER_MODE;
		const DEVICE = "dev_aaaaaaaaaaaaaaaa";
		const SERVER = "https://learn.example.com";
		writeCloudPairing({ version: 1, deviceId: DEVICE, name: "Office PC", server: SERVER, key: "k".repeat(43), pairedAt: 1 });
		fs.mkdirSync(path.join(TMP, "data", "sync"), { recursive: true });
		fs.writeFileSync(path.join(TMP, "data", "sync", "desktop.json"), JSON.stringify({
			version: 1, server: SERVER, deviceId: DEVICE, startedAt: 1, backup: null, cursor: 5,
			sessions: { [teach.id]: { mine: false, holder: "cloud", holderName: null, serverVersion: 3, stamp: null, digest: null } },
		}));
		const response = proxy(new NextRequest(`http://localhost/api/chats/${teach.id}/voice/interpret`, { method: "POST" }));
		assert.equal(response.status, 409);
		assert.equal(((await response.json()) as { code: string }).code, "session_held_elsewhere");
		assert.notEqual(proxy(new NextRequest(`http://localhost/api/chats/${idle.id}/voice/interpret`, { method: "POST" })).status, 409, "a session held here passes");
		// The meter's write is dropped for a session held elsewhere.
		const turnsBefore = stores.chatStore.getChat(teach.id)!.turns;
		recordInterpretUsage(teach.id, "openai:gpt-5", { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
		assert.deepEqual(stores.chatStore.getChat(teach.id)!.turns, turnsBefore);
	});
});

describe("thinking aloud, asking to submit, and the retry after an empty reply", () => {
	const quiz: VoiceQuestion = { kind: "quiz", prompt: "Why?", multi: false, options: [{ letter: "A", label: "x" }, { letter: "B", label: "y" }] };
	const explain: VoiceQuestion = { kind: "explain", prompt: "Explain it.", multi: false, options: [] };
	const SHAPE = 'Reply with JSON of this shape: {"kind": …, "options": [numbers], "dontKnow": true or false, "text": string or null, "confidence": 0, 30, 50, 70, 90, 100 or null, "thinking": string or null}';
	const QUIZ_LINES = ["Question: Why?", "Options, numbered from 0 in the order on screen:", "0 = A: x", "1 = B: y", "Exactly one option may be chosen.", "The learner may also say they don't know."];
	const TO_VOICE = '- "to-voice": they asked the voice itself to repeat, slow down or wait.';
	const THINKING = '- "thinking": they are thinking aloud or reasoning about the question and have not given an answer.';
	const SUBMIT = '- "submit": they asked for their answer to be sent as it is.';

	it("the prompts, word for word", () => {
		assert.equal(interpreterPrompt("answer", quiz, "hm").system, "You read what a learner said aloud in a spoken lesson and work out what they meant. You never answer the question yourself and never guess. Reply with one JSON object and nothing else.");
		assert.equal(interpreterPrompt("answer", quiz, "hm").user, [
			"A question is open on the learner's screen.", ...QUIZ_LINES, 'The learner said: "hm"', SHAPE,
			'- "answer": they answered. "options": the numbers of the options they chose. "dontKnow": true when they said they don\'t know. "text": their answer in their own words, when the question is answered in words or their answer is none of the options; otherwise null. "confidence": only when they said how sure they are, the nearest of 0, 30, 50, 70, 90, 100 (a value exactly between two goes to the higher); otherwise null. "thinking": only the reason they gave for their answer, in their words; otherwise null.',
			'- "question": they asked the tutor something instead of answering. A question is never an answer.',
			TO_VOICE, THINKING, SUBMIT,
			'- "unclear": they tried to answer, but you can\'t tell which option they meant.',
		].join("\n"));
		assert.equal(interpreterPrompt("confidence", quiz, "hm").user, [
			"The learner chose an answer to this question and was then asked how sure they are.", ...QUIZ_LINES, 'The learner said: "hm"', SHAPE,
			'- "answer": they said how sure they are. "confidence": the nearest of 0, 30, 50, 70, 90, 100 to what they said (a value exactly between two goes to the higher). If they also changed their answer, "options" holds the new choice, otherwise [].',
			'- "question": they asked the tutor something instead.',
			TO_VOICE, THINKING, SUBMIT,
			'- "unclear": you can\'t tell how sure they are.',
		].join("\n"));
		assert.equal(interpreterPrompt("idle", null, "hm").user, [
			"No question is open. The lesson is waiting for the learner.", 'The learner said: "hm"', SHAPE,
			'- "message": something for the teacher (a reply, a remark, a question about the lesson, a request to go on). "text": what they said, cleaned of filler words, in their words.',
			TO_VOICE,
			'- "unclear": you can\'t tell, or it was only a sound or a filler.',
			"The other fields are null or empty.",
		].join("\n"), "idle is unchanged");
		const words = interpreterPrompt("answer", explain, "hm").user;
		assert.match(words, /It is answered in the learner's own words\./);
		assert.ok(words.includes(THINKING) && words.includes(SUBMIT), "the new kinds for a question answered in words too");
		assert.equal(INTERPRET_RETRY_NOTE, "Your previous reply was empty. Reply now with the one JSON object and nothing else.");
	});

	it("reads thinking and submit with a question open, their other fields left out; idle doesn't take them", () => {
		for (const kind of ["thinking", "submit"] as const) {
			for (const mode of ["answer", "confidence"] as const) {
				assert.deepEqual(readInterpretation(JSON.stringify({ kind, options: [1], dontKnow: true, text: "SECRET", confidence: 90, thinking: "SECRET" }), mode, quiz), { interpretation: { kind }, understood: true }, `${kind} in ${mode}`);
				assert.deepEqual(parseInterpretation(`Sure: {"kind":"${kind}"}`, mode, explain), { kind }, `${kind} in ${mode}, a question answered in words`);
			}
			assert.deepEqual(readInterpretation(JSON.stringify({ kind }), "idle", null), { interpretation: { kind: "unclear" }, understood: false }, `${kind} doesn't fit idle`);
		}
		// Still strict: two objects, or none, are unclear.
		assert.deepEqual(parseInterpretation('{"kind":"thinking"} {"kind":"submit"}', "answer", quiz), { kind: "unclear" });
		assert.deepEqual(parseInterpretation("thinking", "answer", quiz), { kind: "unclear" });
	});

	it("through the route: thinking and submit come back; idle reads them as not understood", async () => {
		for (const kind of ["thinking", "submit"]) {
			const { model } = scriptedModel(() => `{"kind":"${kind}","options":[0],"text":"x"}`);
			assert.deepEqual((await read(await voiceLessonInterpretResponse(req(teach.id, { text: "hmm let me think", mode: "answer" }), teach.id, { model, liveCall }))).body, { interpretation: { kind } });
			const lines: string[] = [];
			assert.deepEqual((await read(await voiceLessonInterpretResponse(req(idle.id, { text: "hmm", mode: "idle" }), idle.id, { model, liveCall, log: (line) => lines.push(line), modelLabel: () => "m" }))).body, { interpretation: { kind: "unclear" }, outcome: "not_understood" });
			assert.equal(lines.length, 1);
		}
	});

	const run = async (model: Model, extra: Record<string, unknown> = {}) => {
		const lines: string[] = [];
		const response = await voiceLessonInterpretResponse(req(teach.id, { text: "SECRET-SAID the second", mode: "answer" }), teach.id, { model, liveCall, log: (line) => lines.push(line), modelLabel: () => "chatgpt:gpt-6.2-astra", ...extra });
		return { response, body: (await read(response)).body, lines };
	};
	const ASKED_AGAIN = "[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; empty reply, asked again";

	it("an empty reply is asked once more, with the note after the same prompt, and the retry's reading is used", async () => {
		const replies = ["", '{"kind":"answer","options":[1],"confidence":null}'];
		const { calls, model } = scriptedModel(() => replies.shift()!);
		const { response, body, lines } = await run(model);
		assert.equal(response.status, 200);
		assert.deepEqual(body, { interpretation: { kind: "answer", options: [1], confidence: null, thinking: null } });
		assert.equal(calls.length, 2);
		assert.equal(calls[0]!.retryNote, undefined, "the first call has no note");
		assert.ok(!(calls[0]!.system + calls[0]!.user).includes(INTERPRET_RETRY_NOTE));
		assert.equal(calls[1]!.retryNote, INTERPRET_RETRY_NOTE);
		assert.equal(calls[1]!.system, calls[0]!.system);
		assert.equal(calls[1]!.user, calls[0]!.user);
		assert.equal(calls[1]!.signal, calls[0]!.signal, "the same abort, the same overall limit");
		assert.deepEqual(lines, [ASKED_AGAIN], "one line for the retry, none for the reading");
		for (const line of lines) assert.ok(!/SECRET|second/.test(line), line);
	});

	it("empty twice: empty_reply, as before", async () => {
		const { calls, model } = scriptedModel(() => " ");
		const { response, body, lines } = await run(model);
		assert.equal(response.status, 502);
		assert.equal(body.code, "empty_reply");
		assert.equal(calls.length, 2, "only one retry");
		assert.deepEqual(lines, [ASKED_AGAIN, "[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; model failed: the reply had no text"]);
	});

	it("a retry that is unclear, or doesn't fit, logs as a first reply would", async () => {
		const replies = ["", '{"kind":"unclear"}'];
		const unclear = await run(scriptedModel(() => replies.shift()!).model);
		assert.deepEqual(unclear.body, { interpretation: { kind: "unclear" }, outcome: "unclear" });
		assert.deepEqual(unclear.lines, [ASKED_AGAIN, "[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; unclear"]);
	});

	it("no retry when too little of the timeout is left", async () => {
		assert.equal(VOICE_INTERPRET_RETRY_MIN_MS, 2000);
		const { calls, model } = scriptedModel(() => "");
		const { response, body, lines } = await run(model, { timeoutMs: 1500 });
		assert.equal(response.status, 502);
		assert.equal(body.code, "empty_reply");
		assert.equal(calls.length, 1);
		assert.deepEqual(lines, ["[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; model failed: the reply had no text"]);
	});

	it("a newer utterance during the retry supersedes it", async () => {
		let retrying: () => void = () => {};
		const inRetry = new Promise<void>((resolve) => { retrying = resolve; });
		const first = run(({ retryNote, signal }) => retryNote
			? new Promise((_, reject) => { retrying(); signal.addEventListener("abort", () => reject(new Error("aborted"))); })
			: Promise.resolve(""));
		await inRetry;
		const second = await voiceLessonInterpretResponse(req(teach.id, { text: "B", mode: "answer" }), teach.id, { model: async () => '{"kind":"submit"}', liveCall });
		const older = await first;
		assert.equal(older.response.status, 409);
		assert.equal(older.body.code, "superseded");
		assert.deepEqual(older.lines, [ASKED_AGAIN], "nothing more is logged for a superseded call");
		assert.equal(second.status, 200);
	});

	it("the page going away during the retry stops it", async () => {
		const page = new AbortController();
		let retrying: () => void = () => {};
		const inRetry = new Promise<void>((resolve) => { retrying = resolve; });
		let aborted = false;
		const model: Model = ({ retryNote, signal }) => retryNote
			? new Promise((_, reject) => { retrying(); signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }); })
			: Promise.resolve("");
		const request = new Request(`http://localhost/api/chats/${teach.id}/voice/interpret`, { method: "POST", headers: APP, body: JSON.stringify({ text: "A", mode: "answer" }), signal: page.signal });
		const pending = voiceLessonInterpretResponse(request, teach.id, { model, liveCall, log: () => {} });
		await inRetry;
		page.abort();
		const response = await pending;
		assert.equal(aborted, true);
		assert.equal(response.status, 409);
		assert.equal(((await response.json()) as { code: string }).code, "gone");
	});

	it("the timeout covers both calls", async () => {
		const keep = setTimeout(() => undefined, 3000);
		const model: Model = ({ retryNote, signal }) => retryNote
			? new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))
			: Promise.resolve("");
		const started = Date.now();
		const { response, body, lines } = await run(model, { timeoutMs: 2100 });
		clearTimeout(keep);
		assert.equal(response.status, 504);
		assert.equal(body.code, "timeout");
		assert.ok(Date.now() - started < 2900, "the retry used what was left of the one limit");
		assert.deepEqual(lines, [ASKED_AGAIN, "[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; timeout after 2.1 s"]);
	});
});

describe("the fast listener first, the session's model as the backup (scripted)", () => {
	const LISTENER = "openai:gpt-6-luna";
	const ANSWER = '{"kind":"answer","options":[1],"confidence":null}';
	const BACKUP_ANSWER = '{"kind":"answer","options":[0],"confidence":null}';
	const FAST = "[LearnHarness] Voice interpret: openai:gpt-6-luna; mode answer; ";
	const hang = (onStart?: () => void): Model => ({ signal }) => new Promise((_, reject) => { onStart?.(); signal.addEventListener("abort", () => reject(new Error("aborted"))); });
	const run = async (listener: Model, backup: Model, extra: Record<string, unknown> = {}) => {
		const lines: string[] = [];
		const response = await voiceLessonInterpretResponse(req(teach.id, { text: "SECRET-SAID the second", mode: "answer" }), teach.id, { listener: { label: LISTENER, model: listener }, model: backup, liveCall, log: (line) => lines.push(line), modelLabel: () => "chatgpt:gpt-6.2-astra", ...extra });
		const body = (await read(response)).body;
		for (const line of lines) assert.ok(!/SECRET|second/.test(line), line);
		return { response, body, lines };
	};

	it("the constants are the owner's", () => {
		assert.equal(VOICE_LISTENER_MODEL, "gpt-6-luna");
		assert.equal(VOICE_LISTENER_TIMEOUT_MS, 6000);
	});

	it("answers: one call on the listener, the same prompt, no backup, no log line", async () => {
		const fast = scriptedModel(() => ANSWER);
		const backup = scriptedModel(() => BACKUP_ANSWER);
		const { response, body, lines } = await run(fast.model, backup.model);
		assert.equal(response.status, 200);
		assert.deepEqual(body, { interpretation: { kind: "answer", options: [1], confidence: null, thinking: null } });
		assert.equal(fast.calls.length, 1);
		assert.equal(backup.calls.length, 0);
		assert.equal(fast.calls[0]!.retryNote, undefined);
		const quiz = interpreterPrompt("answer", { kind: "quiz", prompt: "x", multi: false, options: [] }, "x");
		assert.equal(fast.calls[0]!.system, quiz.system, "the approved system text");
		assert.match(fast.calls[0]!.user, /^A question is open on the learner's screen\.\nQuestion: Why does a longer wire have more resistance\?/);
		assert.deepEqual(lines, []);
	});

	it("an error, a thrown error or a refusal: one line, then the backup's reading, on the backup's own signal", async () => {
		for (const [error, what] of [
			[new InterpretFailure("model_failed", '500 {"type":"server_error"}'), "model failed: 500 server_error"],
			[new InterpretFailure("model_failed", '404 {"error":{"type":"invalid_request_error","code":"model_not_found"}}'), "model failed: 404 invalid_request_error model_not_found"],
			[Object.assign(new TypeError("fetch failed SECRET-SAID"), { code: "ECONNRESET" }), "model failed: ECONNRESET TypeError"],
		] as const) {
			const backup = scriptedModel(() => BACKUP_ANSWER);
			const { response, body, lines } = await run(async () => { throw error; }, backup.model);
			assert.equal(response.status, 200, what);
			assert.deepEqual(body, { interpretation: { kind: "answer", options: [0], confidence: null, thinking: null } });
			assert.equal(backup.calls.length, 1);
			assert.equal(backup.calls[0]!.signal.aborted, false);
			assert.deepEqual(lines, [`${FAST}${what}; asking chatgpt:gpt-6.2-astra`]);
		}
	});

	it("its 6 seconds pass (a fake clock): the fast call is aborted, the backup answers", async (t: TestContext) => {
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		let started: () => void = () => {};
		const inFast = new Promise<void>((resolve) => { started = resolve; });
		let fastSignal: AbortSignal | undefined;
		const fast: Model = (call) => { fastSignal = call.signal; return hang(started)(call); };
		const backup = scriptedModel(() => BACKUP_ANSWER);
		const pending = run(fast, backup.model);
		await inFast;
		t.mock.timers.tick(5999);
		await new Promise((r) => setImmediate(r));
		assert.equal(backup.calls.length, 0, "not before 6 seconds");
		t.mock.timers.tick(1);
		const { response, lines } = await pending;
		assert.equal(response.status, 200);
		assert.equal(fastSignal!.aborted, true, "the fast call is aborted");
		assert.equal(backup.calls.length, 1);
		assert.deepEqual(lines, [`${FAST}timeout after 6 s; asking chatgpt:gpt-6.2-astra`]);
	});

	it("a listener that ignores its signal can't hold the route past its time", async () => {
		const keep = setTimeout(() => undefined, 1000);
		const backup = scriptedModel(() => BACKUP_ANSWER);
		const { response, lines } = await run(() => new Promise(() => {}), backup.model, { listenerTimeoutMs: 20 });
		clearTimeout(keep);
		assert.equal(response.status, 200);
		assert.deepEqual(lines, [`${FAST}timeout after 0 s; asking chatgpt:gpt-6.2-astra`]);
	});

	it("empty text: the backup, no retry on the listener; the backup's own retry after an empty reply still works", async () => {
		const fast = scriptedModel(() => "  ");
		const replies = ["", BACKUP_ANSWER];
		const backup = scriptedModel(() => replies.shift()!);
		const { response, lines } = await run(fast.model, backup.model);
		assert.equal(response.status, 200);
		assert.equal(fast.calls.length, 1);
		assert.equal(backup.calls.length, 2);
		assert.equal(backup.calls[1]!.retryNote, INTERPRET_RETRY_NOTE);
		assert.deepEqual(lines, [`${FAST}empty reply; asking chatgpt:gpt-6.2-astra`, "[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; empty reply, asked again"]);
	});

	it("text that doesn't fit: the backup; a parsed unclear is the answer, with no backup", async () => {
		const backup = scriptedModel(() => BACKUP_ANSWER);
		const garbled = await run(async () => "SECRET-REPLY {B", backup.model);
		assert.equal(garbled.response.status, 200);
		assert.equal(backup.calls.length, 1);
		assert.deepEqual(garbled.lines, [`${FAST}reply not understood (length 15, has "{"); asking chatgpt:gpt-6.2-astra`]);
		const wrongShape = await run(async () => '{"kind":"message","text":"hi"}', backup.model);
		assert.equal(backup.calls.length, 2, "a reading of the wrong kind for the mode doesn't fit");
		assert.match(wrongShape.lines[0]!, /reply not understood .*; asking chatgpt:gpt-6\.2-astra$/);
		const unclear = await run(async () => '{"kind":"unclear"}', backup.model);
		assert.deepEqual(unclear.body, { interpretation: { kind: "unclear" }, outcome: "unclear" });
		assert.equal(backup.calls.length, 2, "no backup");
		assert.deepEqual(unclear.lines, [`${FAST}unclear`], "logged as an unclear reading is, under the model that gave it");
	});

	it("no listener: today's behaviour, today's lines", async () => {
		const backup = scriptedModel(() => '{"kind":"unclear"}');
		const lines: string[] = [];
		await voiceLessonInterpretResponse(req(teach.id, { text: "hm", mode: "answer" }), teach.id, { listener: null, model: backup.model, liveCall, log: (line) => lines.push(line), modelLabel: () => "m" });
		assert.equal(backup.calls.length, 1);
		assert.deepEqual(lines, ["[LearnHarness] Voice interpret: m; mode answer; unclear"]);
	});

	it("the listener fails and the backup has no model, or no key: the backup's codes", async () => {
		for (const [kind, code, what] of [["no_model", "no_model", "no model"], ["no_key", "no_key", "no key"]] as const) {
			const { response, body, lines } = await run(async () => { throw new InterpretFailure("model_failed", "503"); }, async () => { throw new InterpretFailure(kind); });
			assert.equal(response.status, 503);
			assert.equal(body.code, code);
			assert.deepEqual(lines, [`${FAST}model failed: 503; asking chatgpt:gpt-6.2-astra`, `[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; ${what}`]);
		}
	});

	it("a newer utterance during the fast call, or during the backup, supersedes it: no further call", async () => {
		for (const phase of ["fast", "backup"] as const) {
			let started: () => void = () => {};
			const inPhase = new Promise<void>((resolve) => { started = resolve; });
			const backupCalls: unknown[] = [];
			const fast: Model = phase === "fast" ? hang(started) : async () => { throw new Error("down"); };
			const backup: Model = (call) => { backupCalls.push(call); return phase === "backup" ? hang(started)(call) : Promise.resolve(BACKUP_ANSWER); };
			const first = run(fast, backup);
			await inPhase;
			const second = await voiceLessonInterpretResponse(req(teach.id, { text: "B", mode: "answer" }), teach.id, { listener: null, model: async () => '{"kind":"submit"}', liveCall });
			const older = await first;
			assert.equal(older.response.status, 409, phase);
			assert.equal(older.body.code, "superseded");
			assert.equal(backupCalls.length, phase === "fast" ? 0 : 1, "no backup call after a supersede");
			assert.equal(second.status, 200);
		}
	});

	it("the page going away during the fast call: gone, no backup", async () => {
		const page = new AbortController();
		let started: () => void = () => {};
		const inFast = new Promise<void>((resolve) => { started = resolve; });
		const backup = scriptedModel(() => BACKUP_ANSWER);
		const request = new Request(`http://localhost/api/chats/${teach.id}/voice/interpret`, { method: "POST", headers: APP, body: JSON.stringify({ text: "A", mode: "answer" }), signal: page.signal });
		const pending = voiceLessonInterpretResponse(request, teach.id, { listener: { label: LISTENER, model: hang(started) }, model: backup.model, liveCall, log: () => {} });
		await inFast;
		page.abort();
		const response = await pending;
		assert.equal(response.status, 409);
		assert.equal(((await response.json()) as { code: string }).code, "gone");
		assert.equal(backup.calls.length, 0);
	});

	it("the whole of it never passes 20 seconds (a fake clock): the backup gets what is left", async (t: TestContext) => {
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		let fastStarted: () => void = () => {};
		const inFast = new Promise<void>((resolve) => { fastStarted = resolve; });
		let backupStarted: () => void = () => {};
		const inBackup = new Promise<void>((resolve) => { backupStarted = resolve; });
		let backupAt = 0;
		const start = Date.now();
		const pending = run(hang(fastStarted), (call) => { backupAt = Date.now() - start; return hang(backupStarted)(call); });
		await inFast;
		t.mock.timers.tick(6000);
		await inBackup;
		assert.equal(backupAt, 6000);
		t.mock.timers.tick(13_999);
		await new Promise((r) => setImmediate(r));
		let settled = false;
		void pending.then(() => { settled = true; });
		await new Promise((r) => setImmediate(r));
		assert.equal(settled, false, "still within the 20 seconds");
		t.mock.timers.tick(1);
		const { response, body, lines } = await pending;
		assert.equal(response.status, 504);
		assert.equal(body.code, "timeout");
		assert.equal(Date.now() - start, VOICE_INTERPRET_TIMEOUT_MS);
		assert.deepEqual(lines, [`${FAST}timeout after 6 s; asking chatgpt:gpt-6.2-astra`, "[LearnHarness] Voice interpret: chatgpt:gpt-6.2-astra; mode answer; timeout after 20 s"]);
	});

	it("the server's listener: none without a key (or with an empty one), none for a session on that very model; the key never in a line or an answer", async () => {
		const saved = process.env.OPENAI_API_KEY;
		const KEY = "sk-MARKER-route-key-abcdef";
		try {
			delete process.env.OPENAI_API_KEY;
			assert.equal(productionListener(teach.id), null);
			process.env.OPENAI_API_KEY = "";
			assert.equal(productionListener(teach.id), null);
			process.env.OPENAI_API_KEY = KEY;
			const listener = productionListener(teach.id);
			assert.equal(listener?.label, LISTENER);
			const own = stores.chatStore.createChat("Luna");
			stores.chatStore.saveSettings(own.id, { model: { provider: "openai", id: VOICE_LISTENER_MODEL } });
			assert.equal(productionListener(own.id), null, "one call, not two");
			// A failing call through the route: no line, no answer, carries the key.
			const lines: string[] = [];
			const response = await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, { listener: { label: LISTENER, model: async () => { throw new InterpretFailure("model_failed", `401 Incorrect API key provided: ${KEY}`); } }, model: async () => { throw new Error(`no ${KEY}`); }, liveCall, log: (line) => lines.push(line), modelLabel: () => "m" });
			const text = await response.text();
			assert.ok(!text.includes(KEY));
			for (const line of lines) assert.ok(!line.includes(KEY) && !line.includes("MARKER"), line);
			assert.equal(lines.length, 2);
		} finally {
			if (saved === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved;
		}
	});
});

// FORK (voice debug): temporary, to be removed once voice works on the owner's server.
describe("`diag`: what each model call came to, for the page's hidden readout", () => {
	const LISTENER = "openai:gpt-6-luna";
	const SESSION = "chatgpt:gpt-6.2-astra";
	const ANSWER = '{"kind":"answer","options":[1],"confidence":null}';
	const SAID = "SECRET-SAID the second one";
	const run = async (listener: Model | null, backup: Model, extra: Record<string, unknown> = {}, chat = teach.id, body: Record<string, unknown> = { text: SAID, mode: "answer" }) => {
		const lines: string[] = [];
		const response = await voiceLessonInterpretResponse(req(chat, body), chat, { listener: listener ? { label: LISTENER, model: listener } : null, model: backup, liveCall, log: (line) => lines.push(line), modelLabel: () => SESSION, ...extra });
		const { status, body: answer } = await readRaw(response);
		return { status, body: answer, lines, diag: answer.diag as Array<{ by: string; what: string; ms: number }> | undefined };
	};
	const shape = (diag: Array<{ by: string; what: string; ms: number }> | undefined) => (diag ?? []).map((d) => `${d.by} ${d.what}`);
	const noTime = (diag: Array<{ ms: unknown }> | undefined) => (diag ?? []).every((d) => typeof d.ms === "number" && d.ms >= 0);

	it("the fast listener answers: one step, ok", async () => {
		const { status, body, diag } = await run(async () => ANSWER, scriptedModel(() => "never").model);
		assert.equal(status, 200);
		assert.deepEqual(shape(diag), [`${LISTENER} ok`]);
		assert.ok(noTime(diag));
		assert.deepEqual(Object.keys(body).sort(), ["diag", "interpretation"]);
	});

	it("the fast listener's own unclear is a step too", async () => {
		const { body, diag } = await run(async () => '{"kind":"unclear"}', scriptedModel(() => "never").model);
		assert.equal(body.outcome, "unclear");
		assert.deepEqual(shape(diag), [`${LISTENER} unclear`]);
	});

	it("the listener fails and the backup answers: both steps, in order, in the log line's words", async () => {
		for (const [error, what] of [
			[new InterpretFailure("model_failed", '404 {"error":{"type":"invalid_request_error","code":"model_not_found"}}'), "model failed: 404 invalid_request_error model_not_found"],
			[Object.assign(new TypeError("fetch failed SECRET-SAID"), { code: "ECONNRESET" }), "model failed: ECONNRESET TypeError"],
		] as const) {
			const { status, diag, lines } = await run(async () => { throw error; }, scriptedModel(() => ANSWER).model);
			assert.equal(status, 200);
			assert.deepEqual(shape(diag), [`${LISTENER} ${what}`, `${SESSION} ok`]);
			assert.ok(lines[0]!.includes(what), "the log line carries the same classification");
		}
		const empty = await run(async () => "  ", scriptedModel(() => ANSWER).model);
		assert.deepEqual(shape(empty.diag), [`${LISTENER} empty reply`, `${SESSION} ok`]);
		const unread = await run(async () => "no braces at all", scriptedModel(() => ANSWER).model);
		assert.deepEqual(shape(unread.diag), [`${LISTENER} reply not understood (length 16, no "{")`, `${SESSION} ok`]);
	});

	it("the listener's 6 seconds pass: a timeout step, then the backup", async (t: TestContext) => {
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		const hang: Model = ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
		const pending = run(hang, scriptedModel(() => ANSWER).model);
		await new Promise((r) => setImmediate(r));
		t.mock.timers.tick(VOICE_LISTENER_TIMEOUT_MS);
		const { status, diag } = await pending;
		assert.equal(status, 200);
		assert.deepEqual(shape(diag), [`${LISTENER} timeout after 6 s`, `${SESSION} ok`]);
		assert.equal(diag![0]!.ms, VOICE_LISTENER_TIMEOUT_MS, "the time that call took");
	});

	it("both fail: the listener's failure and the backup's, with the route's own code", async () => {
		const failing = async () => { throw new InterpretFailure("model_failed", "503"); };
		const both = await run(failing, failing);
		assert.equal(both.status, 502);
		assert.equal(both.body.code, "model_failed");
		assert.deepEqual(shape(both.diag), [`${LISTENER} model failed: 503`, `${SESSION} model failed: 503`]);
		const noKey = await run(failing, async () => { throw new InterpretFailure("no_key"); });
		assert.equal(noKey.status, 503);
		assert.deepEqual(shape(noKey.diag), [`${LISTENER} model failed: 503`, `${SESSION} no key`]);
		const noModel = await run(null, async () => { throw new InterpretFailure("no_model"); });
		assert.deepEqual(shape(noModel.diag), [`${SESSION} no model`]);
	});

	it("an empty reply asked again: three steps at most (the listener, the backup's first reply, its retry)", async () => {
		let n = 0;
		const retried = await run(async () => { throw new InterpretFailure("model_failed", "500"); }, scriptedModel(() => (n++ === 0 ? "" : ANSWER)).model);
		assert.deepEqual(shape(retried.diag), [`${LISTENER} model failed: 500`, `${SESSION} empty reply, asked again`, `${SESSION} ok`]);
		assert.equal(retried.diag!.length, 3);
		const dead = await run(async () => { throw new InterpretFailure("model_failed", "500"); }, scriptedModel(() => "").model);
		assert.equal(dead.status, 502);
		assert.equal(dead.body.code, "empty_reply");
		assert.deepEqual(shape(dead.diag), [`${LISTENER} model failed: 500`, `${SESSION} empty reply, asked again`, `${SESSION} model failed: the reply had no text`]);
		assert.ok(dead.diag!.length <= 3);
	});

	it("the backup alone (no listener): its reading's classification", async () => {
		assert.deepEqual(shape((await run(null, scriptedModel(() => "not json").model)).diag), [`${SESSION} reply not understood (length 8, no "{")`]);
		assert.deepEqual(shape((await run(null, scriptedModel(() => '{"kind":"unclear"}').model)).diag), [`${SESSION} unclear`]);
		assert.deepEqual(shape((await run(null, scriptedModel(() => ANSWER).model)).diag), [`${SESSION} ok`]);
		const keep = setTimeout(() => undefined, 1000); // the route's own timer doesn't keep the process up
		const timeout = await run(null, ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))), { timeoutMs: 200 });
		clearTimeout(keep);
		assert.equal(timeout.status, 504);
		assert.deepEqual(shape(timeout.diag), [`${SESSION} timeout after 0.2 s`]);
	});

	it("an idle lesson's answer carries it too", async () => {
		const { diag } = await run(null, scriptedModel(() => '{"kind":"message","text":"go on"}').model, {}, idle.id, { text: "go on please", mode: "idle" });
		assert.deepEqual(shape(diag), [`${SESSION} ok`]);
	});

	it("the 409 answers carry no diag, and neither do the refusals before the checks", async () => {
		const model = scriptedModel(() => ANSWER).model;
		const noCall = await readRaw(await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer" }), teach.id, { model, liveCall: () => false }));
		assert.equal(noCall.status, 409);
		assert.equal(noCall.body.code, "no_call");
		const noQuestion = await readRaw(await voiceLessonInterpretResponse(req(idle.id, { text: "A", mode: "answer" }), idle.id, { model, liveCall }));
		const questionOpen = await readRaw(await voiceLessonInterpretResponse(req(teach.id, { text: "go on", mode: "idle" }), teach.id, { model, liveCall }));
		const changed = await readRaw(await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "answer", toolCallId: "call_other" }), teach.id, { model, liveCall }));
		const bad = await readRaw(await voiceLessonInterpretResponse(req(teach.id, { text: "A", mode: "grade" }), teach.id, { model, liveCall }));
		for (const [answer, code] of [[noQuestion, "no_question"], [questionOpen, "question_open"], [changed, "question_changed"]] as const) {
			assert.equal(answer.status, 409);
			assert.equal(answer.body.code, code);
			assert.ok(!("diag" in answer.body), code);
		}
		assert.ok(!("diag" in bad.body));
		// superseded and gone: the older request's 409.
		let release: (v: string) => void = () => {};
		const slow: Model = ({ signal }) => new Promise<string>((resolve, reject) => { release = resolve; signal.addEventListener("abort", () => reject(new Error("aborted"))); });
		const first = voiceLessonInterpretResponse(req(teach.id, { text: "one", mode: "answer" }), teach.id, { model: slow, liveCall, log: () => {} });
		await new Promise((r) => setImmediate(r));
		const second = voiceLessonInterpretResponse(req(teach.id, { text: "two", mode: "answer" }), teach.id, { model: async () => ANSWER, liveCall, log: () => {} });
		const older = await readRaw(await first);
		assert.equal(older.status, 409);
		assert.equal(older.body.code, "superseded");
		assert.ok(!("diag" in older.body));
		release(ANSWER);
		await second;
		const aborter = new AbortController();
		const pending = voiceLessonInterpretResponse(new Request(`http://localhost/api/chats/${teach.id}/voice/interpret`, { method: "POST", headers: APP, body: JSON.stringify({ text: "x", mode: "answer" }), signal: aborter.signal }), teach.id, { model: ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))), liveCall, log: () => {} });
		await new Promise((r) => setImmediate(r));
		aborter.abort();
		const gone = await readRaw(await pending);
		assert.equal(gone.body.code, "gone");
		assert.ok(!("diag" in gone.body));
	});

	it("never the learner's words, the question, its options, the model's reply, a provider's text or a key", async () => {
		const KEY = "sk-DIAG-MARKER-key-123456";
		const failing = async () => { throw new InterpretFailure("model_failed", `401 Incorrect API key provided: ${KEY} SECRET-PROVIDER-TEXT "type":"invalid_request_error" the second one`); };
		const runs = [
			await run(failing, scriptedModel(() => `SECRET-REPLY not json ${KEY}`).model),
			await run(async () => `SECRET-REPLY {"kind":"answer","options":[1],"confidence":null,"thinking":"SECRET-REPLY"}`, scriptedModel(() => "x").model),
			await run(failing, async () => { throw Object.assign(new Error(`SECRET-PROVIDER-TEXT ${KEY}`), { code: "ECONNRESET" }); }),
			await run(failing, scriptedModel(() => "").model),
		];
		for (const { diag, body, lines } of runs) {
			const text = JSON.stringify(diag);
			for (const secret of ["SECRET-SAID", "SECRET-REPLY", "SECRET-PROVIDER-TEXT", "DIAG-MARKER", "the second one", "Why does a longer wire", "More collisions", "Voltage drops", "collide", "SECRET-EXPLANATION"]) {
				assert.ok(!text.includes(secret), `${secret} in diag`);
			}
			assert.ok(Array.isArray(diag) && diag.length >= 1 && diag.length <= 3);
			for (const step of diag!) assert.deepEqual(Object.keys(step).sort(), ["by", "ms", "what"]);
			void body; void lines;
		}
	});
});
