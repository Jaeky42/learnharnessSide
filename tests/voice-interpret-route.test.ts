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
import { after, afterEach, beforeEach, describe, it } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-voice-interpret-"));
process.env.LH_AUTH_FILE = path.join(TMP, "secrets", "auth.json");
process.env.LH_DATA_DIR = path.join(TMP, "data");

const { stores } = await import("../src/server/stores.ts");
const { interpretBudget, recordInterpretUsage, failureClass, interpretLogLine, InterpretFailure, voiceLessonInterpretResponse, VOICE_INTERPRET_MAX_TOKENS, VOICE_INTERPRET_REASONING_MAX_TOKENS, VOICE_INTERPRET_RETRY_MIN_MS, VOICE_INTERPRET_TIMEOUT_MS } = await import("../src/server/voice-interpret.ts");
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
const read = async (response: Response) => ({ status: response.status, body: (await response.json()) as Record<string, unknown> });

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
		return { response, body: (await response.json()) as Record<string, unknown>, lines };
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
		return { response, body: (await response.json()) as Record<string, unknown>, lines };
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
