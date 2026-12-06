/**
 * Hearing the learner (src/core/voice/hear.ts) and the interpreter's prompt
 * and parser (src/core/voice/interpret.ts; voice plan, Phase 2).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	findSubmitCommand,
	interpreterPrompt,
	isLetterWithOptionWords,
	isOptionWords,
	looseChoice,
	looseConfidence,
	parseInterpretation,
	readInterpretation,
	recogniseAnswer,
	recogniseConfidence,
	snapConfidence,
	UtteranceCollector,
	VOICE_ANSWER_SETTLE_MS,
	VOICE_BARE_CONFIDENCE_FLOOR,
	VOICE_CONFIDENCE_PHRASES,
	VOICE_SUBMIT_PHRASES,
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
		assert.deepEqual(recogniseAnswer("B, 90%", quiz), { options: [1], dontKnow: false, confidence: 90 });
		assert.deepEqual(recogniseAnswer("C, about eighty percent sure", quiz), { options: [2], dontKnow: false, confidence: 90 }, "halfway: the higher stop (the owner's choice)");
		assert.deepEqual(recogniseAnswer("B, seventy five percent", quiz), { options: [1], dontKnow: false, confidence: 70 });
		assert.deepEqual(recogniseAnswer("A, a hundred percent", quiz), { options: [0], dontKnow: false, confidence: 100 });
		assert.equal(recogniseConfidence("ninety percent"), 90);
		assert.equal(recogniseConfidence("ninety"), 90);
		assert.equal(recogniseConfidence("um, I'm about 60 percent sure"), 70);
		assert.equal(recogniseConfidence("20%"), 30);
		assert.deepEqual([0, 14, 15, 16, 40, 60, 80, 95, 100].map(snapConfidence), [0, 0, 30, 30, 50, 70, 90, 100, 100], "exactly between two stops: the higher");
		for (const [said, stop] of [["80 percent", 90], ["40 percent", 50], ["15 percent", 30], ["60", 70], ["95", 100]] as const) assert.equal(recogniseConfidence(said), stop, said);
	});
	it("guess nothing: anything not accounted for goes to the model", () => {
		for (const text of [
			"B I think, because the wire is longer", "B because it's longer", "B so", "yes B", "B or C", "B, $90", "B, 90", "what is a wire?",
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
		assert.deepEqual(recogniseAnswer("B and C", multi), { options: [1, 2], dontKnow: false, confidence: null });
		assert.deepEqual(recogniseAnswer("B, C, 90 percent", multi), { options: [1, 2], dontKnow: false, confidence: 90 });
		assert.equal(recogniseAnswer("A and C", multi), null, "the letter A is taken only alone or after option/answer/letter");
		assert.deepEqual(recogniseAnswer("B", ask), { options: [1], dontKnow: false, confidence: null });
		assert.equal(recogniseAnswer("B, 90 percent", ask), null);
		assert.equal(recogniseAnswer("I don't know", ask), null);
		assert.equal(recogniseAnswer("It's friction", explain), null, "a written answer always goes to the model");
	});
});

describe("the interpreter's prompt and its reply", () => {
	it("tells a reply that didn't fit from the model saying it was unclear", () => {
		assert.deepEqual(readInterpretation('{"kind":"unclear"}', "answer", quiz), { interpretation: { kind: "unclear" }, understood: true });
		for (const raw of ["", "not json", '{"kind":"answer","options":[9]}', "B"]) assert.deepEqual(readInterpretation(raw, "answer", quiz), { interpretation: { kind: "unclear" }, understood: false }, raw);
	});
	it("tells the model that a value exactly between two stops goes to the higher", () => {
		assert.match(interpreterPrompt("answer", quiz, "x").user, /a value exactly between two goes to the higher/);
		assert.match(interpreterPrompt("confidence", quiz, "x").user, /a value exactly between two goes to the higher/);
	});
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
			{ kind: "answer", options: [3] }, { kind: "answer", options: [0, 1] }, { kind: "answer", options: [1.5] },
			{ kind: "answer", options: [] }, { kind: "answer", options: [1], dontKnow: true }, { kind: "message", text: "hi" }, { kind: "answer", options: [1], thinking: "x".repeat(2001) },
			{ kind: "maybe" }, "not json", null, [],
		]) assert.deepEqual(read(bad), { kind: "unclear" }, JSON.stringify(bad));
		assert.deepEqual(read({ kind: "answer", options: [0, 2] }, "answer", multi), { kind: "answer", options: [0, 2], confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "answer", text: "Friction for electrons" }, "answer", explain), { kind: "answer", options: [], text: "Friction for electrons", confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "answer", text: "Optics" }, "answer", ask), { kind: "answer", options: [], text: "Optics", confidence: null, thinking: null });
		assert.deepEqual(read({ kind: "answer", options: [], confidence: 70 }, "confidence"), { kind: "answer", options: [], confidence: 70, thinking: null });
		// A number the model gives that isn't a stop is snapped (between two: the higher); a confidence that isn't a number in 0–100 is none.
		for (const [given, stop] of [[80, 90], [40, 50], [15, 30], [60, 70], [95, 100], [72, 70]] as const) assert.deepEqual(read({ kind: "answer", options: [1], confidence: given }), { kind: "answer", options: [1], confidence: stop, thinking: null }, String(given));
		for (const given of [120, -5, "ninety", "90 percent", true]) assert.deepEqual(read({ kind: "answer", options: [1], confidence: given }), { kind: "answer", options: [1], confidence: null, thinking: null }, String(given));
		// What real models write instead, read safely (the live fix round).
		for (const given of ["90", "90%", " 75 "]) assert.deepEqual(read({ kind: "answer", options: [1], confidence: given }), { kind: "answer", options: [1], confidence: given.includes("75") ? 70 : 90, thinking: null }, given);
		assert.deepEqual(read('Here you go:\n```json\n{"kind":"answer","options":["B"],"confidence":"70"}\n```\nHope that helps {ok}'), { kind: "answer", options: [1], confidence: 70, thinking: null }, "a fence, a letter, a string number");
		assert.deepEqual(read('The learner chose {B}. {"kind":"answer","options":[1],"confidence":null} Done.'), { kind: "answer", options: [1], confidence: null, thinking: null }, "prose around it, a stray brace before it");
		assert.deepEqual(read({ kind: "answer", options: ["option c"] }), { kind: "answer", options: [2], confidence: null, thinking: null });
		for (const given of ["1", "2", "0"]) assert.deepEqual(read({ kind: "answer", options: [given] }), { kind: "unclear" }, `a number in a string ("${given}") could count from 0 or 1: not read`);
		assert.deepEqual(read({ kind: "answer", options: [2] }), { kind: "answer", options: [2], confidence: null, thinking: null }, "a real number counts from 0, as the prompt says");
		assert.deepEqual(read('{"kind":"answer","options":[1]} {"kind":"answer","options":[2]}'), { kind: "unclear" }, "two objects: which one was meant can't be told");
		assert.deepEqual(read('```json\n{"kind":"answer","options":[1]}\n```\nOr maybe: {"kind":"unclear"}'), { kind: "unclear" }, "two objects, one fenced");
		assert.deepEqual(read('{"kind":"answer","options":[1],"detail":{"note":"x"}}'), { kind: "answer", options: [1], confidence: null, thinking: null }, "a nested object is one object");
		for (const bad of [{ kind: "answer", options: ["D"] }, { kind: "answer", options: ["Bee"] }, { kind: "answer", options: ["B", 1] }, { kind: "answer", options: [3] }]) {
			assert.deepEqual(read(bad), { kind: "unclear" }, JSON.stringify(bad));
		}
		assert.deepEqual(read('{"kind":"answer","text":"a } in it","options":[1]}'), { kind: "answer", options: [1], confidence: null, thinking: null }, "a brace inside a string");
		assert.deepEqual(read({ kind: "answer", options: [], confidence: 150 }, "confidence"), { kind: "unclear" });
		assert.deepEqual(read({ kind: "answer", options: [] }, "confidence"), { kind: "unclear" });
		assert.deepEqual(read({ kind: "message", text: "  go on please " }, "idle", null), { kind: "message", text: "go on please" });
		assert.deepEqual(read({ kind: "answer", options: [1] }, "idle", null), { kind: "unclear" });
	});
});

describe("the fixed rules, as a table (the verifier's and the review's cases)", () => {
	const v: VoiceQuestion = { kind: "quiz", prompt: "If the length doubles, the resistance is…", multi: false, options: ["Twice as large", "Half as large", "Unchanged", "Zero"].map((label, i) => ({ letter: "ABCD"[i]!, label })) };
	const odd: VoiceQuestion = { kind: "quiz", prompt: "Which word?", multi: false, options: ["Be", "See", "a", "Bee"].map((label, i) => ({ letter: "ABCD"[i]!, label })) };
	const A = (confidence: number | null = null) => ({ options: [0], dontKnow: false, confidence });
	const B = (confidence: number | null = null) => ({ options: [1], dontKnow: false, confidence });
	const dontKnow = { options: [], dontKnow: true, confidence: null };
	// [utterance, question, expected (null: not by rule, the model reads it)]
	const table: Array<[string, VoiceQuestion, unknown]> = [
		["a hundred percent", quiz, null],
		["a 100 percent", quiz, null],
		["a hundred percent sure", quiz, null],
		["a hundred", quiz, null],
		["A, a hundred percent", quiz, A(100)],
		["a, a hundred percent", quiz, A(100)],
		["a", quiz, A()],
		["a.", quiz, A()],
		["A.", quiz, A()],
		["A", quiz, A()],
		["eh", quiz, null],
		["I", quiz, null],
		["I don't know", quiz, dontKnow],
		["I do know", quiz, null],
		["be", quiz, null],
		["see", quiz, null],
		["d'you mean B?", quiz, null],
		["is it B?", quiz, null],
		["not B", quiz, null],
		["B or C", quiz, null],
		["B and C", quiz, null],
		["B and C", multi, { options: [1, 2], dontKnow: false, confidence: null }],
		["A, C", multi, null],
		["B, C", multi, { options: [1, 2], dontKnow: false, confidence: null }],
		["a 90 percent", quiz, null],
		["A 90 percent", quiz, null],
		["B 90 percent", quiz, B(90)],
		["B, 90 percent", quiz, B(90)],
		["B with 90 percent", quiz, B(90)],
		["B and 90 percent", quiz, B(90)],
		["B. Ninety percent", quiz, B(90)],
		["b, a hundred percent", quiz, B(100)],
		["B, ninety", quiz, null],
		["a bit unsure", quiz, null],
		["a lot", quiz, null],
		["I think so", quiz, null],
		["I'd say a", quiz, null],
		["I'd say a hundred", quiz, null],
		["option A", quiz, A()],
		["answer A", quiz, A()],
		["letter A", quiz, A()],
		["it's A", quiz, null],
		["option I", quiz, null],
		["the second one, 70 percent", quiz, B(70)],
		["more collisions, 90%", quiz, B(90)],
		["a longer wire has more resistance", v, null],
		["zero", v, { options: [3], dontKnow: false, confidence: null }],
		["Zero percent", v, null],
		["the zero", v, null],
		["half", v, null],
		["half as large", v, B()],
		["half as large 90 percent", v, B(90)],
		["half as large, 90 percent", v, B(90)],
		["be", odd, { options: [0], dontKnow: false, confidence: null }],
		["a", odd, A()],
		["A", odd, A()],
	];
	for (const [text, question, expected] of table) {
		it(JSON.stringify(text), () => assert.deepEqual(recogniseAnswer(text, question), expected));
	}
	// The third round (the second verifier's attack table).
	const D = (confidence: number | null = null) => ({ options: [3], dontKnow: false, confidence });
	const vm: VoiceQuestion = { ...v, multi: true };
	const round3: Array<[string, VoiceQuestion, unknown]> = [
		// 1. "or" is an alternative: to the model, on single- and multi-select.
		["b or c", v, null], ["b or c", vm, null], ["c or d", vm, null], ["either a or b", vm, null],
		// 2. "a" and "i" only alone or after option / answer / letter.
		["its a", v, null], ["it's a", v, null], ["it is a", v, null], ["i say a", v, null], ["go with a", v, null], ["i pick a", v, null],
		["the answer is a", v, null], ["number a", v, null], ["A", v, A()], ["a.", v, A()], ["option a", v, A()], ["answer a", v, A()],
		["letter a", v, A()], ["the answer is option a", v, A()], ["a, a hundred percent", v, A(100)], ["option a, 90 percent", v, A(90)],
		["a hundred percent", v, null], ["a 90 percent", v, null], ["option a 90 percent", v, null], ["option a hundred percent", v, null], ["a and b", vm, null],
		["it's b", v, B()], ["i'd say c", v, { options: [2], dontKnow: false, confidence: null }], ["go with d", v, D()],
		// 3. Leftover words go to the model; only the listed fillers and hedges go with a choice.
		["b so", v, null], ["b right", v, null], ["b yes", v, null], ["yes b", v, null], ["well b", v, null], ["right b", v, null], ["b no", v, null],
		["um b", v, B()], ["uh, b", v, B()], ["okay b", v, B()], ["b okay", v, B()], ["so b", v, B()], ["b please", v, B()],
		["maybe b", v, B()], ["b maybe", v, B()], ["b probably", v, B()], ["i think b", v, B()], ["b i think", v, B()], ["i guess b", v, B()],
		["b 😀", v, null],
		// Homophones of letters stay out of the fixed rules: the model reads them.
		["Bee.", v, null], ["be", v, null], ["See.", v, null], ["sea", v, null], ["Dee.", v, null], ["ay", v, null], ["Eh.", v, null],
		// 4. A sign before a number.
		["b, -90 percent", v, null], ["b, +90 percent", v, null],
		// 5. Added forms.
		["b 90 percent", v, B(90)], ["d 100%", v, D(100)], ["b ninety percent", v, B(90)], ["b with ninety percent confidence", v, B(90)],
		["2", v, B()], ["number 2", v, B()], ["option two", v, B()], ["option 2", v, B()], ["the last one", v, D()],
		["b 90", v, null], ["2, 90 percent", v, null], ["two", v, null], ["5", v, null], ["option five", v, null],
	];
	for (const [text, question, expected] of round3) {
		it(`round 3: ${JSON.stringify(text)}${question.multi ? " (multi)" : ""}`, () => assert.deepEqual(recogniseAnswer(text, question), expected));
	}
	it("a sign before a number is no confidence after 'how sure' either", () => assert.equal(recogniseConfidence("-90 percent"), null));
	it("has at least 40 rows", () => assert.ok(table.length >= 40));
	it("a bare number after 'how sure' only from the floor up, or with percent", () => {
		assert.equal(VOICE_BARE_CONFIDENCE_FLOOR, 20);
		for (const text of ["one", "two", "three", "ten", "ten out of ten", "a nine", "nineteen", "1", "ninety?"]) assert.equal(recogniseConfidence(text), null, text);
		assert.equal(recogniseConfidence("ten percent"), 0);
		assert.equal(recogniseConfidence("twenty"), 30);
		assert.equal(recogniseConfidence("a hundred"), 100);
		assert.equal(recogniseConfidence("about seventy five"), 70);
	});
});

describe("the live fix round: the trial's reading as the fallback, and an option's words never an echo", () => {
	const v: VoiceQuestion = { kind: "quiz", prompt: "If the length doubles…", multi: false, options: ["Twice as large", "Half as large", "Unchanged", "Zero"].map((label, i) => ({ letter: "ABCD"[i]!, label })) };
	it("takes the answer shapes the trial took, as an allow-list; A and I stay strict", () => {
		for (const text of ["B.", "b", "B!", "It's B.", "B is the answer.", "the answer is B", "Answer is B.", "I'll go with B.", "I will go with B", "I'd go with B", "I would go with B",
			"I would say B.", "I'd say B", "Let's say B.", "I say B", "I think B", "I guess B", "I think it's B because it doubles.", "I guess it is B",
			"B for sure.", "B definitely", "B, I think", "B please", "definitely B", "probably B", "maybe B", "Uh, B.", "Hmm. B.", "So B.", "option B", "answer B", "letter B",
			"B because the wire is longer", "half as large", "It's half as large.", "I think it's half as large because it halves"]) {
			assert.equal(looseChoice(text, v), 1, text);
		}
		assert.equal(looseChoice("D", v), 3);
		assert.equal(looseChoice("c", v), 2);
		assert.equal(looseChoice("unchanged", v), 2);
		// The verifier's list (round 4): none of these is an answer by the fallback.
		for (const text of ["not B", "definitely not B", "B or C", "is it B?", "a hundred percent", "a", "I", "I think so", "maybe", "can you repeat option B", "what does B mean", "B? no, C",
			"B no wait C", "between B and C", "it isn't C", "I was going to say B but actually D", "the voice said B", "is it half as large?", "half as large or twice as large",
			"half as large and twice as large", "unchanged and four times as large", "B C", "bee or see", "um", "okay", "yes", "the second one", "second", "I don't know", "B is wrong",
			"B is not the answer", "what is B", "tell me about B", "explain B", "hold on B", "wait", "next", "E", "half", "as large", "twice", "larger", "the current halves", "it halves",
			"see", "B and D", "A.", "It's A.", "I.", "Bee.", "Be.", "Number two.", "D, a hundred percent"]) {
			assert.equal(looseChoice(text, v), null, text);
		}
		assert.equal(looseChoice("B", { ...v, multi: true }), null, "never for a multi-select question");
		const vitamin: VoiceQuestion = { ...v, options: [{ letter: "A", label: "Vitamin C" }, { letter: "B", label: "Iron" }, { letter: "C", label: "Zinc" }] };
		assert.equal(looseChoice("C", vitamin), null, "a letter that is a word of an option isn't a letter");
		assert.equal(looseChoice("vitamin C", vitamin), 0, "the option's own words");
	});
	it("an option's own words: the whole label, or two or more of its words in order, of one option only", () => {
		assert.equal(isOptionWords("Half as large.", v), true);
		assert.equal(isOptionWords("half as", v), true);
		assert.equal(isOptionWords("as large", v), false, "two options have it");
		assert.equal(isOptionWords("Unchanged", v), true);
		assert.equal(isOptionWords("large", v), false);
		assert.equal(isOptionWords("half as large B twice as large", v), false);
	});
});

describe("a letter said with the option's own words (the owner: \"it's supposed to be like a conversation\")", () => {
	const v: VoiceQuestion = { kind: "quiz", prompt: "If the length doubles…", multi: false, options: ["Twice as large", "Half as large", "Unchanged", "Zero"].map((label, i) => ({ letter: "ABCD"[i]!, label })) };
	const pick = (index: number, confidence: number | null = null) => ({ options: [index], dontKnow: false, confidence });
	const rows: Array<[string, unknown]> = [
		["B, half as large", pick(1)], ["B half as large", pick(1)], ["B: half as large", pick(1)], ["B. Half as large.", pick(1)],
		["half as large, B", pick(1)], ["half as large B", pick(1)], ["option B, half as large", pick(1)], ["it's B, half as large", pick(1)],
		["I'll go with B, half as large", pick(1)], ["the answer is B half as large", pick(1)], ["B, as large", pick(1)], ["B, half as", pick(1)],
		["B, half as large, 90 percent", pick(1, 90)], ["B half as large and I'm about 70 percent sure", pick(1, 70)], ["half as large, B, 50 percent", pick(1, 50)],
		["option B, half as large, 90 percent", pick(1, 90)], ["it's B, half as large with 100 percent confidence", pick(1, 100)],
		["A, twice as large", pick(0)], ["A twice as large", pick(0)], ["twice as large, A", pick(0)], ["C, unchanged", pick(2)], ["Unchanged, C, 50 percent", pick(2, 50)],
		// Disagreeing, or not an answer: not taken by rule (the model reads it).
		["B, twice as large", null], ["twice as large, B", null], ["A, half as large", null], ["B, half", null], ["a hundred percent", null], ["go with a", null],
		["B half as large because it halves", null], ["B, half as large or twice as large", null], ["is it B, half as large?", null],
	];
	for (const [text, expected] of rows) it(JSON.stringify(text), () => assert.deepEqual(recogniseAnswer(text, v), expected));
	it("is never an echo, agreeing or not; two options read together are", () => {
		for (const text of ["B, half as large", "half as large, B", "B, twice as large", "it's B, half as large, 90 percent", "B half as large and I'm about 70 percent sure"]) assert.equal(isLetterWithOptionWords(text, v), true, text);
		for (const text of ["A: twice as large. B: half as large.", "B", "half as large", "B, the voltage drops", "If the length doubles"]) assert.equal(isLetterWithOptionWords(text, v), false, text);
	});
	it("the fallback takes the same combinations inside its answer shapes", () => {
		for (const text of ["B, half as large", "half as large B", "it's B, half as large", "I think it's B half as large because it halves", "A unchanged"]) {
			assert.equal(looseChoice(text, v), text === "A unchanged" ? null : 1, text);
		}
		assert.equal(looseChoice("C unchanged", v), 2);
		assert.equal(looseChoice("B, twice as large", v), null);
	});
});

describe("submit by voice, spoken confidence commands and the phrase table", () => {
	it("every submit phrase, whole and at the end of a sentence", () => {
		for (const phrase of VOICE_SUBMIT_PHRASES) {
			assert.deepEqual(findSubmitCommand(phrase), { rest: "" }, phrase);
			assert.deepEqual(findSubmitCommand(`${phrase.toUpperCase()}.`), { rest: "" }, phrase);
			assert.deepEqual(findSubmitCommand(`which is why the wire heats up, ${phrase}`), { rest: "which is why the wire heats up" }, phrase);
			assert.deepEqual(findSubmitCommand(`More collisions ${phrase}, please`), { rest: "More collisions" }, phrase);
		}
		assert.deepEqual(findSubmitCommand("which is why the wire heats up, submit"), { rest: "which is why the wire heats up" });
		assert.deepEqual(findSubmitCommand("okay, um, submit it"), { rest: "" });
		assert.deepEqual(findSubmitCommand("so I'm done"), { rest: "" });
		assert.deepEqual(findSubmitCommand("that’s my answer"), { rest: "" }, "curly apostrophe");
		assert.deepEqual(findSubmitCommand("thats my answer"), { rest: "" }, "no apostrophe");
		assert.deepEqual(findSubmitCommand("it halves   submit   my   answer"), { rest: "it halves" }, "longest phrase wins");
	});
	it("refused: a phrase in the middle, a question, a longer word", () => {
		for (const text of ["I'm done with option A", "submit is the wrong word here", "is that my answer?", "should I submit?", "submitted", "I am sending", "sending it now", "resubmit", "hello there", ""]) {
			assert.equal(findSubmitCommand(text), null, text);
		}
	});
	it("the new confidence lead-ins", () => {
		for (const [said, stop] of [
			["make it 90 percent", 90], ["make that 70 percent", 70], ["set it to 50 percent", 50], ["set it at 30 percent", 30], ["set confidence to 80 percent", 90],
			["set my confidence to 100 percent", 100], ["set the confidence to ninety", 90], ["change it to 70 percent", 70], ["change my confidence to 50 percent", 50],
			["put it at ninety percent", 90], ["call it 70 percent", 70], ["let's say seventy", 70], ["I'd say 90 percent", 90], ["I would say 50 percent", 50], ["say 90 percent", 90],
			["um, make it ninety percent sure", 90],
		] as const) assert.equal(recogniseConfidence(said), stop, said);
		for (const text of ["make it", "make it 90 percent but B", "set confidence to", "make it ten", "say hello", "let's say B", "make it -90 percent", "make it 90 percent?"]) assert.equal(recogniseConfidence(text), null, text);
	});
	it("the phrase table: every phrase at its level", () => {
		for (const { stop, phrases } of VOICE_CONFIDENCE_PHRASES) for (const phrase of phrases) {
			assert.equal(looseConfidence(phrase), stop, phrase);
			assert.equal(looseConfidence(`${phrase.toUpperCase()}.`), stop, phrase);
		}
		assert.deepEqual(VOICE_CONFIDENCE_PHRASES.map((e) => e.stop), [100, 90, 70, 50, 30, 0]);
	});
	it("longest match, lead-ins, endings and spellings", () => {
		assert.equal(looseConfidence("not sure at all"), 0);
		assert.equal(looseConfidence("not very sure"), 30);
		assert.equal(looseConfidence("not sure"), 50);
		assert.equal(looseConfidence("almost certain"), 90);
		assert.equal(looseConfidence("certain"), 100);
		assert.equal(looseConfidence("fifty-fifty"), 50);
		assert.equal(looseConfidence("50/50"), 50);
		assert.equal(looseConfidence("I'm pretty sure"), 70);
		assert.equal(looseConfidence("I am very sure"), 90);
		assert.equal(looseConfidence("I'd say fairly confident"), 70);
		assert.equal(looseConfidence("I would say not sure"), 50);
		assert.equal(looseConfidence("I feel doubtful"), 30);
		assert.equal(looseConfidence("it's a guess"), 30);
		assert.equal(looseConfidence("that's a guess"), 30);
		assert.equal(looseConfidence("honestly, no idea"), 0);
		assert.equal(looseConfidence("pretty sure about it"), 70);
		assert.equal(looseConfidence("very confident about that"), 90);
		assert.equal(looseConfidence("um, positive I think"), 100);
		assert.equal(looseConfidence("I'm unsure, I guess"), 50);
		assert.equal(looseConfidence("so maybe, please"), 50);
	});
	it("the phrase table refuses everything else", () => {
		for (const text of ["I'm pretty sure it's B", "not sure why", "probably B", "pretty sure and certain", "certain?", "is it certain?", "ninety percent", "B", "very very sure", "sure", "I think", "", "maybe not sure", "about it"]) {
			assert.equal(looseConfidence(text), null, text);
		}
	});
});
