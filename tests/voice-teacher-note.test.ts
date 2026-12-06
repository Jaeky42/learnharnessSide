/**
 * The note to the teacher while the voice view is open (voice plan, decision
 * 9; src/agent/voice-note.ts and its wiring in src/server/chat-handler.ts and
 * src/agent/teacher-agent.ts). The real handleChatRequest with scripted
 * (faux) engines: the approved words, word for word; in exactly the flagged
 * turn's first request; never in the stored record, the wire or the next
 * request; with the empty-reply nudge; the teacher only; ignored outside
 * server mode and in practice sessions. Synthetic fixtures only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-voice-note-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { VOICE_TEACHER_NOTE, withVoiceNote } = await import("../src/agent/voice-note.ts");
const { EMPTY_REPLY_NUDGE_TEXT } = await import("../src/agent/empty-reply-guard.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");

const realWarn = console.warn;
let before: string | undefined;
beforeEach(() => { before = process.env.LH_SERVER_MODE; process.env.LH_SERVER_MODE = "1"; console.warn = () => {}; });
afterEach(() => { console.warn = realWarn; if (before === undefined) delete process.env.LH_SERVER_MODE; else process.env.LH_SERVER_MODE = before; });
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

type Build = NonNullable<Parameters<typeof handleChatRequest>[1]>;
type Reply = ReturnType<typeof fauxAssistantMessage>;
const againTool = { again: { name: "again", label: "again", description: "scratch", parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text" as const, text: "Done" }], details: {} }) } };

/** A scripted engine: each request's messages (as JSON) are recorded. */
function engineOf(provider: string, id: string, replies: Reply[]) {
	const faux = createFauxCore({ provider, models: [{ id, reasoning: true }] });
	const seen: string[][] = [];
	faux.setResponses(replies.map((reply) => (context: { messages: unknown[] }) => { seen.push(context.messages.map((m) => JSON.stringify(m))); return reply; }) as never);
	return { engine: { model: faux.getModel(), streamFn: faux.streamSimple, level: "off" as const }, seen };
}

function newChat(name: string, kind?: "practice") {
	const chat = chatStore.createChat(name, kind);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.saveMessages(chat.id, [newUserMessage("Teach me resistance")]);
	return chat.id;
}

async function turn(chatId: string, input: Record<string, unknown>, build: Build) {
	const response = await handleChatRequest(new Request("http://localhost/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId, input }) }), build);
	assert.equal(response.status, 200, await response.clone().text());
	const running = runningTurn(chatId);
	const wire = running ? await new Response(running.subscribe()).text() : "";
	await new Promise((r) => setTimeout(r, 50));
	return wire;
}

const noted = (messages: string[]) => messages.filter((m) => m.includes(VOICE_TEACHER_NOTE)).length;
const text = (t: string) => fauxAssistantMessage([{ type: "text", text: t }]);

test("the approved words, word for word", () => {
	assert.equal(VOICE_TEACHER_NOTE, "The learner is taking this part of the lesson by voice. A voice will speak your message aloud, and the learner sees a board that shows only your formulas, diagrams and tables. Keep this step short: one idea, three to five sentences of prose. Put anything that has to be seen in a block of its own (a formula, a diagram, a table) and refer to it in the prose. End with a question, as usual. Do not mention this note.");
});

test("withVoiceNote adds the note once, at the end, and only when on", () => {
	const convert = () => [{ role: "user" as const, content: "hi", timestamp: 1 }];
	const off = withVoiceNote(false, convert as never);
	assert.equal(off, convert);
	const on = withVoiceNote(true, convert as never);
	const first = on([]);
	assert.equal(first.length, 2);
	assert.deepEqual((first[1] as { role: string; content: Array<{ text: string }> }).content[0]!.text, VOICE_TEACHER_NOTE);
	assert.equal(on([]).length, 1, "used up by the first request");
});

test("a flagged turn: the note rides the first request only, and is never stored or on the wire", async () => {
	const chatId = newChat("noted");
	const { engine, seen } = engineOf("openrouter", "z-ai/glm-5.3-flash", [fauxAssistantMessage([fauxToolCall("again", {})]), text("Resistance grows with length. What do you think?")]);
	const wire = await turn(chatId, { type: "text", text: "Go on", voice: true }, (opts) => createTeacherAgent(undefined, { ...opts, engine, requestCycle: undefined, tools: againTool }));
	assert.equal(seen.length, 2, "a tool call, then the reply");
	assert.equal(noted(seen[0]!), 1, "the first request carries it");
	assert.ok(seen[0]!.at(-1)!.includes(VOICE_TEACHER_NOTE), "as its last message");
	assert.equal(noted(seen[1]!), 0, "the next request of the run doesn't");
	const stored = JSON.stringify(chatStore.getChat(chatId));
	assert.ok(!stored.includes("taking this part of the lesson by voice"), "not in the record");
	assert.ok(!stored.includes('"voice":true'), "the flag isn't stored");
	assert.ok(!wire.includes("taking this part of the lesson by voice"), "not on the wire");
	// The next turn, sent with the view closed, has no note.
	const next = engineOf("openrouter", "z-ai/glm-5.3-flash", [text("Next.")]);
	await turn(chatId, { type: "text", text: "And then?" }, (opts) => createTeacherAgent(undefined, { ...opts, engine: next.engine, requestCycle: undefined }));
	assert.equal(noted(next.seen[0]!), 0);
});

test("with the empty-reply nudge: the note goes with the first request, the nudge with the second", async () => {
	const chatId = newChat("nudged");
	const { engine, seen } = engineOf("openai", "gpt-5", [fauxAssistantMessage([fauxThinking("Only thinking.")]), text("Spoken.")]);
	await turn(chatId, { type: "text", text: "Go on", voice: true }, (opts) => createTeacherAgent(undefined, { ...opts, engine, requestCycle: undefined }));
	assert.equal(seen.length, 2);
	assert.ok(seen[0]!.at(-1)!.includes(VOICE_TEACHER_NOTE));
	assert.equal(seen[0]!.filter((m) => m.includes(EMPTY_REPLY_NUDGE_TEXT)).length, 0);
	assert.ok(seen[1]!.at(-1)!.includes(EMPTY_REPLY_NUDGE_TEXT), "the nudge is the second request's last message");
	assert.equal(noted(seen[1]!), 0);
	assert.ok(!JSON.stringify(chatStore.getChat(chatId)).includes(VOICE_TEACHER_NOTE));
});

test("ignored outside server mode, in a practice session, and for the prober", async () => {
	delete process.env.LH_SERVER_MODE;
	const desktop = engineOf("openrouter", "z-ai/glm-5.3-flash", [text("Hi.")]);
	await turn(newChat("desktop"), { type: "text", text: "Go on", voice: true }, (opts) => createTeacherAgent(undefined, { ...opts, engine: desktop.engine, requestCycle: undefined }));
	assert.equal(noted(desktop.seen[0]!), 0, "not outside server mode");
	process.env.LH_SERVER_MODE = "1";
	let practiceFlag: boolean | undefined;
	const practice = engineOf("openrouter", "z-ai/glm-5.3-flash", [text("Hi.")]);
	await turn(newChat("drill", "practice"), { type: "text", text: "Go on", voice: true }, (opts) => { practiceFlag = opts.voiceNote; return createTeacherAgent(undefined, { ...opts, engine: practice.engine, requestCycle: undefined }); });
	assert.equal(practiceFlag, undefined, "a practice session's turn isn't flagged");
	assert.equal(noted(practice.seen[0]!), 0);
	const prober = engineOf("openrouter", "z-ai/glm-5.3-flash", [text("What do you know?")]);
	await turn(newChat("probe"), { type: "text", text: "Go on", voice: true }, (opts) => createProberAgent({ chatId: opts.chatId } as never, { ...opts, engine: prober.engine, requestCycle: undefined }));
	assert.equal(noted(prober.seen[0]!), 0, "the teacher only");
});
