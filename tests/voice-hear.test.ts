/**
 * Hearing the learner (src/core/voice/hear.ts) and the interpreter's prompt
 * and parser (src/core/voice/interpret.ts; voice plan, Phase 2).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	interpreterPrompt,
	parseInterpretation,
	recogniseAnswer,
	recogniseConfidence,
	snapConfidence,
	UtteranceCollector,
	VOICE_ANSWER_SETTLE_MS,
	VOICE_LONG_SETTLE_MS,
	type VoiceQuestion,
} from "../src/core/index.ts";

const quiz: VoiceQuestion = {
	kind: "quiz", prompt: "Why does a longer wire have more resistance?", multi: false,
	options: [{ letter: "A", label: "The current speeds up" }, { letter: "B", label: "More collisions" }, { letter: "C", label: "The voltage drops" }],
};
const multi: VoiceQuestion = { ...quiz, multi: true, options: quiz.options.map((o, i) => ({ ...o, letter: "ABC"[i]! })) };
const ask: VoiceQuestion = { kind: "ask", prompt: "Which topic next?", multi: false, options: [{ letter: "A", label: "Circuits" }, { letter: "B", label: "Magnets" }] };
const explain: VoiceQuestion = { kind: "explain", prompt: "Explain resistance.", multi: false, options: [] };

describe("utterances", () => {
	it("end after a stretch with no new words, by the settle time asked for", () => {
		const c = new UtteranceCollector();
		assert.equal(c.dueAt(VOICE_ANSWER_SETTLE_MS), null);
		c.hear("B,", 0);
		c.hear(" because", 400);
		assert.equal(c.take(900, VOICE_ANSWER_SETTLE_MS), null, "not yet: words 500 ms ago");
		c.hear(" it's longer", 1300);
		assert.equal(c.take(2299, VOICE_ANSWER_SETTLE_MS), null);
		assert.deepEqual(c.take(2300, VOICE_ANSWER_SETTLE_MS), { id: 1, text: "B, because it's longer" });
		c.hear("Can we go on", 5000);
		assert.equal(c.take(5000 + VOICE_LONG_SETTLE_MS - 1, VOICE_LONG_SETTLE_MS), null);
		assert.deepEqual(c.take(5000 + VOICE_LONG_SETTLE_MS, VOICE_LONG_SETTLE_MS), { id: 2, text: "Can we go on" });
		c.hear("why", 9000);
		assert.deepEqual(c.takeNow(), { id: 3, text: "why" }, "a delegation takes the words at once");
		assert.equal(c.takeNow(), null);
	});
});

describe("the fixed rules", () => {
	it("take every clear form, whole", () => {
		const one = (text: string, q = quiz) => recogniseAnswer(text, q);
		for (const text of ["B", "b.", "Option B", "it's B", "the answer is B", "um, B", "the second one", "the second", "number two", "option 2", "More collisions", "it's more collisions"]) {
			assert.deepEqual(one(text), { options: [1], dontKnow: false, confidence: null }, text);
		}
		assert.deepEqual(one("the last one"), { options: [2], dontKnow: false, confidence: null });
		assert.deepEqual(one("A"), { options: [0], dontKnow: false, confidence: null }, "a bare A is option A");
		assert.deepEqual(one("I don't know"), { options: [], dontKnow: true, confidence: null });
		assert.deepEqual(one("no idea"), { options: [], dontKnow: true, confidence: null });
	});
	it("take a confidence said as a number, snapped to the bar's stops", () => {
		assert.deepEqual(recogniseAnswer("B, 90 percent", quiz), { options: [1], dontKnow: false, confidence: 90 });
		assert.deepEqual(recogniseAnswer("B 90%", quiz), { options: [1], dontKnow: false, confidence: 90 });
		assert.deepEqual(recogniseAnswer("C, about eighty percent sure", quiz), { options: [2], dontKnow: false, confidence: 70 }, "halfway: the lower stop");
		assert.deepEqual(recogniseAnswer("B, seventy five percent", quiz), { options: [1], dontKnow: false, confidence: 70 });
		assert.deepEqual(recogniseAnswer("A, a hundred percent", quiz), { options: [0], dontKnow: false, confidence: 100 });
		assert.equal(recogniseConfidence("ninety percent"), 90);
		assert.equal(recogniseConfidence("ninety"), 90);
		assert.equal(recogniseConfidence("um, I'm about 60 percent sure"), 50);
		assert.equal(recogniseConfidence("20%"), 30);
		assert.deepEqual([0, 14, 15, 16, 40, 60, 95, 100].map(snapConfidence), [0, 0, 0, 30, 30, 50, 90, 100]);
	});
	it("guess nothing: anything not accounted for goes to the model", () => {
		for (const text of [
			"B I think, because the wire is longer", "B because it's longer", "maybe B", "B or C", "B, $90", "B, 90", "what is a wire?",
			"is it B?", "B and C", "A, very sure", "the wire", "I don't know, maybe B", "repeat that please", "",
		]) {
			assert.equal(recogniseAnswer(text, quiz), null, text);
		}
		assert.equal(recogniseConfidence("pretty sure"), null);
		assert.equal(recogniseConfidence("90 percent, but B"), null);
		assert.equal(recogniseConfidence("$90"), null, "money is not a percentage");
		assert.equal(recogniseConfidence("a hundred and ten"), null);
	});
	it("multi-select takes several; other kinds take no confidence and no 'I don't know'", () => {
		assert.deepEqual(recogniseAnswer("A and C", multi), { options: [0, 2], dontKnow: false, confidence: null });
		assert.deepEqual(recogniseAnswer("A, C, 90 percent", multi), { options: [0, 2], dontKnow: false, confidence: 90 });
		assert.deepEqual(recogniseAnswer("B", ask), { options: [1], dontKnow: false, confidence: null });
		assert.equal(recogniseAnswer("B, 90 percent", ask), null);
		assert.equal(recogniseAnswer("I don't know", ask), null);
		assert.equal(recogniseAnswer("It's friction", explain), null, "a written answer always goes to the model");
	});
});

describe("the interpreter's prompt and its reply", () => {
	it("gives the model the question's words and options, never more", () => {
		const { system, user } = interpreterPrompt("answer", quiz, "the one with collisions, pretty sure");
		assert.match(system, /never guess/);
		assert.match(user, /0 = A: The current speeds up\n1 = B: More collisions\n2 = C: The voltage drops/);
		assert.match(user, /The learner said: "the one with collisions, pretty sure"/);
		assert.match(interpreterPrompt("idle", null, "go on").user, /No question is open/);
		assert.match(interpreterPrompt("confidence", quiz, "pretty sure").user, /asked how sure they are/);
	});
	it("reads the reply strictly: anything off is unclear", () => {
		const read = (raw: unknown, mode: "answer" | "confidence" | "idle" = "answer", q: VoiceQuestion | null = quiz) => parseInterpretation(typeof raw === "string" ? raw : JSON.stringify(raw), mode, q);
		assert.deepEqual(read({ kind: "answer", options: [1], confidence: 90, thinking: "more atoms in the way" }), { kind: "answer", options: [1], confidence: 90, thinking: "more atoms in the way" });
		assert.deepEqual(read('Sure! ```json\n{"kind":"answer","options":[1],"confidence":null,"thinking":null}\n```'), { kind: "answer", options: [1], confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "answer", dontKnow: true }), { kind: "answer", options: [], dontKnow: true, confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "question" }), { kind: "question" });
		assert.deepEqual(read({ kind: "to-voice" }), { kind: "to-voice" });
		for (const bad of [
			{ kind: "answer", options: [3] }, { kind: "answer", options: [0, 1] }, { kind: "answer", options: [1.5] }, { kind: "answer", options: [1], confidence: 80 },
			{ kind: "answer", options: [] }, { kind: "answer", options: [1], dontKnow: true }, { kind: "message", text: "hi" }, { kind: "answer", options: [1], thinking: "x".repeat(2001) },
			{ kind: "maybe" }, "not json", null, [],
		]) assert.deepEqual(read(bad), { kind: "unclear" }, JSON.stringify(bad));
		assert.deepEqual(read({ kind: "answer", options: [0, 2] }, "answer", multi), { kind: "answer", options: [0, 2], confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "answer", text: "Friction for electrons" }, "answer", explain), { kind: "answer", options: [], text: "Friction for electrons", confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "answer", text: "Optics" }, "answer", ask), { kind: "answer", options: [], text: "Optics", confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "answer", options: [], confidence: 70 }, "confidence"), { kind: "answer", options: [], confidence: 70, thinking: null });
		assert.deepEqual(read({ kind: "answer", options: [] }, "confidence"), { kind: "unclear" });
		assert.deepEqual(read({ kind: "message", text: "  go on please " }, "idle", null), { kind: "message", text: "go on please" });
		assert.deepEqual(read({ kind: "answer", options: [1] }, "idle", null), { kind: "unclear" });
	});
});
