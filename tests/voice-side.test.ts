/**
 * A delegation's side question (components/voice/voice-side.ts; voice plan,
 * Phase 2, fix round): the side-question route's body, its answer read from
 * the stream, a time limit so one stream that hangs can't hold the ones after
 * it, and nothing sent (so no move of the session here) once the view closed.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askSideQuestion, sideAnswerProse } from "../components/voice/voice-side.ts";

const question = { chatId: "chat_1", segmentId: "m_teacher", text: "what is a volt" };
const stream = (lines: unknown[]) => new Response(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

describe("a delegation's side question", () => {
	it("asks the side-question route about the step and reads the answer from the stream's end", async () => {
		const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
		const answer = await askSideQuestion(question, undefined, async (_chat, url, init) => {
			sent.push({ url, body: JSON.parse(String(init.body)) });
			return stream([{ type: "thread", thread: { messages: [] } }, { type: "done", thread: { messages: [{ role: "user", text: "q" }, { role: "assistant", text: "A volt is…" }] } }]);
		});
		assert.equal(answer, "A volt is…");
		assert.equal(sent[0]!.url, "/api/chats/chat_1/side-chats");
		assert.deepEqual((sent[0]!.body.anchor as { messageId: string }).messageId, "m_teacher");
		assert.equal(sideAnswerProse("Prose.\n\n$$V = IR$$"), "Prose.");
	});

	it("gives up after its time limit on a stream that never ends", async () => {
		const answer = await askSideQuestion(question, undefined, async (_chat, _url, init) => new Response(new ReadableStream({
			start(controller) { controller.enqueue(new TextEncoder().encode('{"type":"thread"}\n')); init.signal?.addEventListener("abort", () => controller.error(new Error("aborted"))); },
		})), 30);
		assert.equal(answer, null);
	});

	it("sends nothing once the view closed", async () => {
		const closed = new AbortController();
		closed.abort();
		let called = 0;
		assert.equal(await askSideQuestion(question, closed.signal, async () => { called++; return stream([]); }), null);
		assert.equal(called, 0, "no request, so no move of the session to this device");
	});
});
