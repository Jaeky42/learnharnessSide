/**
 * The voice view's speak driver and pacer (src/core/voice/speak.ts; voice plan,
 * Phase 1): what the voice is handed of a lesson, in order and exactly once,
 * the board, the open question without its answer, the result, opening
 * mid-lesson, a hidden page, and the commentary limit.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	AWAY_NOTE,
	BACK_NOTE,
	askQuestion,
	DELEGATION_NOT_A_QUESTION_NOTE,
	boardNote,
	estimateVoiceTokens,
	HandoverPacer,
	lessonContext,
	openingNote,
	PREPARING_NOTE,
	sayPiece,
	SpeakDriver,
	splitToBudget,
	textViewOnly,
	VOICE_COMMENTARY_MAX_TOKENS,
	VOICE_HANDOVER_QUIET_MS,
	VOICE_HANDOVER_SILENT_MS,
	VOICE_PREPARING_AFTER_MS,
	type LhViewMessage,
	type LhViewPart,
	type QuestionAnswerData,
	type VoiceLessonSnapshot,
	type VoiceOutgoing,
} from "../src/core/index.ts";

const text = (id: string, t: string): LhViewPart => ({ type: "text", id, text: t, state: "done" });
const assistant = (id: string, parts: LhViewPart[]): LhViewMessage => ({ id, role: "assistant", parts: [{ type: "step-start", sourceMessageId: id }, ...parts] });
const user = (id: string, t: string): LhViewMessage => ({ id, role: "user", parts: [text(`${id}-t`, t)] });
const snap = (messages: LhViewMessage[], extra: Partial<VoiceLessonSnapshot> = {}): VoiceLessonSnapshot => ({ messages, streaming: false, pendingQuestionId: null, visible: true, ...extra });

const QUIZ_INPUT = {
	type: "check", nodeId: "n1",
	question: "Why does a longer wire have more resistance?",
	options: [{ label: "More collisions", value: "collide" }, { label: "Voltage drops", value: "volt" }, { label: "Current speeds up", value: "speed" }],
	explanation: "SECRET-EXPLANATION electrons collide with more atoms.",
	correctAnswer: "collide",
};
const quizPart = (id: string, state: string, output?: unknown): LhViewPart => ({ type: "tool-quiz", toolCallId: id, state, input: QUIZ_INPUT, ...(output ? { output } : {}) });

const commentaries = (out: VoiceOutgoing[]) => out.filter((o) => o.event === "commentary").map((o) => o.content);
const joined = (out: VoiceOutgoing[]) => out.map((o) => o.content).join("\n");

function opened(messages: LhViewMessage[], extra: Partial<VoiceLessonSnapshot> = {}) {
	const driver = new SpeakDriver();
	const opening = driver.open(snap(messages, extra));
	return { driver, opening };
}

describe("the speak driver", () => {
	it("hands over a step as it streams, a block at a time, each once and in order", () => {
		const { driver } = opened([user("u1", "Teach me resistance")]);
		const stream = (t: string, id = "local_1") => driver.advance(snap([user("u1", "Teach me resistance"), assistant(id, [text(`${id}-t0`, t)])], { streaming: true }));
		assert.deepEqual(stream("Resistance is how much a material"), [], "a paragraph still being written waits");
		const first = stream("Resistance is how much a material resists current.\n\nA longer wire");
		assert.deepEqual(commentaries(first), [sayPiece("Resistance is how much a material resists current.")]);
		assert.deepEqual(stream("Resistance is how much a material resists current.\n\nA longer wire has more."), []);
		// The turn settles and the record is read again: the message now has its stored id.
		const settled = driver.advance(snap([user("u1", "Teach me resistance"), assistant("msg_stored", [text("msg_stored-t0", "Resistance is how much a material resists current.\n\nA longer wire has more.")])]));
		assert.deepEqual(commentaries(settled), [sayPiece("A longer wire has more.")]);
		assert.deepEqual(driver.advance(snap([user("u1", "Teach me resistance"), assistant("msg_stored", [text("msg_stored-t0", "Resistance is how much a material resists current.\n\nA longer wire has more.")])])), [], "nothing twice");
	});

	it("cuts a long block at sentence ends to fit one commentary", () => {
		const sentence = "This sentence is about electrical resistance in long copper wires and why it grows. ";
		const long = sentence.repeat(30).trim();
		const { driver } = opened([]);
		const out = driver.advance(snap([assistant("a1", [text("a1-t0", long)])]));
		assert.ok(out.length >= 2, `${out.length} parts`);
		for (const o of out) assert.ok(estimateVoiceTokens(o.content) <= VOICE_COMMENTARY_MAX_TOKENS, `${estimateVoiceTokens(o.content)} tokens`);
		assert.ok(out[0]!.content.startsWith("Say this next"));
		assert.ok(out[1]!.content.startsWith("Carry on with this"));
		const spoken = out.map((o) => o.content.replace(/^.*?: /, "")).join(" ");
		assert.equal(spoken.replace(/\s+/g, " "), long.replace(/\s+/g, " "), "nothing lost or repeated");
	});

	it("puts formulas, diagrams and tables on the board and tells the voice, never their source", () => {
		const md = "Ohm's law links them.\n\n$$V = IR$$\n\nSo double the current, double the voltage.\n\n| a | b |\n|---|---|\n| 1 | 2 |";
		const { driver } = opened([]);
		const out = driver.advance(snap([assistant("a1", [text("a1-t0", md)])]));
		const said = joined(out);
		assert.ok(!said.includes("V = IR") && !said.includes("| a |"), said);
		assert.deepEqual(commentaries(out), [
			sayPiece("Ohm's law links them."),
			`${boardNote(["math"])} ${sayPiece("So double the current, double the voltage.")}`,
			boardNote(["table"]),
		]);
		const step = out.at(-1)!.step!;
		assert.deepEqual(driver.board(step).map((v) => v.visual), ["math", "table"]);
		assert.match(driver.board(step)[0]!.source, /V = IR/);
	});

	it("a new step has its own board", () => {
		const first = assistant("a1", [text("a1-t0", "Look:\n\n$$a^2+b^2=c^2$$")]);
		const { driver } = opened([]);
		const one = driver.advance(snap([first]));
		const stepOne = one.at(-1)!.step!;
		const two = driver.advance(snap([first, user("u1", "ok"), assistant("a2", [text("a2-t0", "Now this:\n\n```mermaid\ngraph TD; A-->B\n```")])]));
		const stepTwo = two.at(-1)!.step!;
		assert.notEqual(stepOne, stepTwo);
		assert.deepEqual(driver.board(stepTwo).map((v) => v.visual), ["diagram"]);
		assert.deepEqual(driver.board(stepOne).map((v) => v.visual), ["math"]);
	});

	it("holds everything while the page is hidden and picks up when it is back", () => {
		const base = [assistant("a1", [text("a1-t0", "First.")])];
		const { driver } = opened(base);
		const away = driver.advance(snap(base, { visible: false }));
		assert.deepEqual(away, [{ event: "thinking", content: AWAY_NOTE, what: "away" }]);
		const more = [assistant("a1", [text("a1-t0", "First.\n\nSecond, while away.")])];
		assert.deepEqual(driver.advance(snap(more, { visible: false })), [], "nothing while hidden");
		const back = driver.advance(snap(more));
		assert.deepEqual(back.map((o) => o.what), ["back", "say"]);
		assert.equal(back[0]!.content, BACK_NOTE);
		assert.equal(back[1]!.content, sayPiece("Second, while away."));
	});

	it("opening mid-lesson: the latest step as silent context, one sentence, nothing earlier said again", () => {
		const lesson = [assistant("a1", [text("a1-t0", "Old step.")]), user("u1", "next"), assistant("a2", [text("a2-t0", "Latest step about current.")])];
		const { driver, opening } = opened(lesson);
		assert.deepEqual(opening.outgoing.map((o) => [o.event, o.what]), [["thinking", "context"], ["commentary", "opening"]]);
		assert.equal(opening.outgoing[0]!.content, lessonContext("Latest step about current."));
		assert.equal(opening.outgoing[1]!.content, openingNote(true));
		assert.ok(!joined(opening.outgoing).includes("Old step"));
		assert.deepEqual(driver.advance(snap(lesson)), []);
	});

	it("opening at the start of a lesson", () => {
		const { opening } = opened([]);
		assert.deepEqual(opening.outgoing.map((o) => o.content), [openingNote(false)]);
	});

	it("opening with a question open: it is read, with its letters and never its answer", () => {
		const lesson = [assistant("a1", [text("a1-t0", "A wire."), quizPart("q1", "input-available")])];
		const { opening } = opened(lesson, { pendingQuestionId: "q1" });
		assert.deepEqual(opening.outgoing.map((o) => o.what), ["context", "opening", "question"]);
		const ask = opening.outgoing[2]!.content;
		assert.match(ask, /Why does a longer wire have more resistance\?/);
		for (const label of ["More collisions", "Voltage drops", "Current speeds up"]) assert.match(ask, new RegExp(`[ABC]: ${label}\\.`));
		assert.match(ask, /I don't know/);
		assert.ok(!ask.includes("SECRET-EXPLANATION") && !ask.includes("collide"), ask);
	});

	it("a question posed while the view is open is handed after its step, then the result as the page graded it", () => {
		const { driver } = opened([]);
		const asking = [assistant("a1", [text("a1-t0", "Think about it."), quizPart("q1", "input-streaming")])];
		assert.deepEqual(commentaries(driver.advance(snap(asking, { streaming: true }))), [sayPiece("Think about it.")], "a question still being written waits");
		const posed = [assistant("a1", [text("a1-t0", "Think about it."), quizPart("q1", "input-available")])];
		const ask = driver.advance(snap(posed, { pendingQuestionId: "q1" }));
		assert.deepEqual(ask.map((o) => o.what), ["question"]);
		assert.ok(!joined(ask).includes("SECRET-EXPLANATION"));
		const answer: QuestionAnswerData = {
			kind: "quiz", questionText: QUIZ_INPUT.question, dontKnow: false,
			options: [{ index: 1, label: "Voltage drops" }, { index: 2, label: "More collisions" }, { index: 3, label: "Current speeds up" }],
			optionOrder: { A: 2, B: 1, C: 3 },
			answers: [{ label: "Voltage drops", value: "volt", index: 1 }], correct: false, correctIndices: [2],
			explanation: QUIZ_INPUT.explanation, answeredAt: "2026-11-28T00:00:00.000Z",
		};
		const answered = [assistant("a1", [text("a1-t0", "Think about it."), quizPart("q1", "output-available", answer)])];
		const result = driver.advance(snap(answered, { streaming: true }));
		assert.deepEqual(result.map((o) => o.what), ["result"]);
		assert.match(result[0]!.content, /answered "A: Voltage drops"\. That is not right; the answer is "B: More collisions"/);
		assert.match(result[0]!.content, /SECRET-EXPLANATION/);
		const reaction = driver.advance(snap([...answered, assistant("a2", [text("a2-t0", "Right: collisions.")])]));
		assert.deepEqual(commentaries(reaction), [sayPiece("Right: collisions.")]);
	});

	it("a written answer: only that it was sent", () => {
		const explain = { type: "check", nodeId: "n1", question: "Explain resistance.", correctAnswer: "COMMITTED-ANSWER" };
		const posed = [assistant("a1", [{ type: "tool-explain", toolCallId: "e1", state: "input-available", input: explain }])];
		const { driver, opening } = opened(posed, { pendingQuestionId: "e1" });
		assert.ok(!joined(opening.outgoing).includes("COMMITTED-ANSWER"));
		assert.match(opening.outgoing.at(-1)!.content, /answer in their own words/);
		const answer: QuestionAnswerData = { kind: "explain", questionText: "Explain resistance.", dontKnow: false, answers: [], text: "It is friction", committed: "COMMITTED-ANSWER", answeredAt: "x" };
		const out = driver.advance(snap([assistant("a1", [{ type: "tool-explain", toolCallId: "e1", state: "output-available", input: explain, output: answer }])]));
		assert.equal(out.length, 1);
		assert.ok(!out[0]!.content.includes("COMMITTED-ANSWER") && !out[0]!.content.includes("friction"));
		assert.match(out[0]!.content, /sent their answer/);
	});

	it("a question answered before the view opened says nothing", () => {
		const answer = { kind: "quiz", questionText: "q", dontKnow: true, answers: [], correct: false, correctIndices: [1], answeredAt: "x" };
		const lesson = [assistant("a1", [quizPart("q1", "output-available", answer)])];
		const { driver } = opened(lesson);
		assert.deepEqual(driver.advance(snap(lesson)), []);
	});

	it("a plugin's question, a demo and a figure need the text view", () => {
		const { driver } = opened([]);
		const out = driver.advance(snap([assistant("a1", [
			text("a1-t0", "Try this."),
			{ type: "tool-demo", toolCallId: "d1", state: "output-available", input: {} },
			{ type: "tool-visual", toolCallId: "v1", state: "output-available", input: {} },
			{ type: "tool-coding_question", toolCallId: "p1", state: "input-available", pluginQuestion: { status: "posed" } as never },
		])]));
		assert.deepEqual(commentaries(out), [sayPiece("Try this."), textViewOnly("demo"), textViewOnly("figure"), textViewOnly("question")]);
	});
});

describe("fitting a commentary", () => {
	it("counts conservatively and cuts without losing text", () => {
		assert.equal(estimateVoiceTokens("abc"), 1);
		assert.equal(estimateVoiceTokens("日本語"), 3);
		assert.deepEqual(splitToBudget("One. Two. Three.", 3), ["One.", "Two.", "Three."]);
		assert.deepEqual(splitToBudget("Pi is 3.14 here. Next.", 6), ["Pi is 3.14 here.", "Next."]);
		const cjk = "電気抵抗は長さに比例する。".repeat(50);
		const parts = splitToBudget(cjk, 100);
		assert.ok(parts.every((p) => estimateVoiceTokens(p) <= 100));
		assert.equal(parts.join(""), cjk);
	});
});

describe("the pacer", () => {
	const say = (content: string): VoiceOutgoing => ({ event: "commentary", content, what: "say" });
	it("lets one commentary out at a time, once the voice has spoken and gone quiet", () => {
		const pacer = new HandoverPacer();
		pacer.push([say("one"), say("two"), { event: "thinking", content: "ctx", what: "context" }]);
		assert.equal(pacer.next(0, { busy: false })?.content, "one");
		assert.equal(pacer.next(100, { busy: false }), null, "waits for the voice");
		pacer.noteTutorWords(500);
		assert.equal(pacer.next(500 + VOICE_HANDOVER_QUIET_MS - 1, { busy: false }), null);
		pacer.noteLearnerWords(1000);
		assert.equal(pacer.next(500 + VOICE_HANDOVER_QUIET_MS, { busy: false }), null, "the learner is talking");
		assert.equal(pacer.next(1000 + VOICE_HANDOVER_QUIET_MS, { busy: false })?.content, "two");
		assert.equal(pacer.next(1000 + VOICE_HANDOVER_QUIET_MS, { busy: false })?.content, "ctx", "silent context never waits");
	});
	it("a voice that says nothing gets the next one after a while; hidden lets only silent context out", () => {
		const pacer = new HandoverPacer();
		pacer.push([say("one"), say("two")]);
		pacer.next(0, { busy: false });
		assert.equal(pacer.next(VOICE_HANDOVER_SILENT_MS - 1, { busy: false }), null);
		assert.equal(pacer.next(VOICE_HANDOVER_SILENT_MS, { busy: false, hold: true }), null);
		assert.equal(pacer.next(VOICE_HANDOVER_SILENT_MS, { busy: false })?.content, "two");
	});
	it("coming back goes first, and a moot away note goes", () => {
		const pacer = new HandoverPacer();
		pacer.push([say("one")]);
		pacer.push([{ event: "thinking", content: AWAY_NOTE, what: "away" }]);
		pacer.push([{ event: "commentary", content: BACK_NOTE, what: "back" }, say("two")]);
		assert.equal(pacer.next(0, { busy: false })?.content, BACK_NOTE);
	});
	it("says once that the next part is being prepared, after a result, while the teacher writes", () => {
		const pacer = new HandoverPacer();
		pacer.push([{ event: "commentary", content: "result", what: "result" }]);
		pacer.next(0, { busy: true });
		pacer.noteTutorWords(1000);
		assert.equal(pacer.next(1000 + VOICE_PREPARING_AFTER_MS - 1, { busy: true }), null);
		assert.equal(pacer.next(1000 + VOICE_PREPARING_AFTER_MS, { busy: false }), null, "not when nothing is being written");
		assert.equal(pacer.next(1000 + VOICE_PREPARING_AFTER_MS, { busy: true })?.content, PREPARING_NOTE);
		assert.equal(pacer.next(100_000, { busy: true }), null, "once");
	});
	it("Phase 2: says it too after a spoken answer or message, until the teacher's next step goes", () => {
		const pacer = new HandoverPacer();
		pacer.noteTutorWords(1000);
		assert.equal(pacer.next(1000 + VOICE_PREPARING_AFTER_MS, { busy: true }), null, "not without anything owed");
		pacer.expectTeacher();
		assert.equal(pacer.next(1000 + VOICE_PREPARING_AFTER_MS, { busy: true })?.content, PREPARING_NOTE);
		pacer.noteTutorWords(50_000);
		pacer.expectTeacher();
		pacer.push([say("The next step.")]);
		assert.equal(pacer.next(60_000, { busy: true })?.content, "The next step.");
		pacer.noteTutorWords(70_000);
		assert.equal(pacer.next(70_000 + VOICE_PREPARING_AFTER_MS, { busy: true }), null, "the step went: nothing is owed any more");
	});
});

describe("the question note (the owner's wording)", () => {
	it("tells the voice the learner answers aloud or on the screen, and not to react", () => {
		const note = askQuestion({ kind: "quiz", prompt: "Why?", multi: false, options: [{ letter: "A", label: "x" }, { letter: "B", label: "y" }] });
		assert.ok(note.startsWith("Ask the learner this question, then wait. Don't hint at the answer. The learner answers aloud or on the screen. They may think aloud first: while they do, stay silent. Don't reply, comment, repeat the question or prompt them. Speak only when you are handed something to say, or when they ask you something directly. Anything they say about this question, in any wording, including that they don't know or aren't sure, is their answer or their thinking: never hand it over, and never tell them what you can or can't do with it. Don't react to their answer; you will be told the result. Question: Why?"), note);
		assert.ok(!note.includes("The learner answers on the screen."));
		const words = askQuestion({ kind: "explain", prompt: "Explain it.", multi: false, options: [] });
		assert.ok(words.includes("never hand it over, and never tell them what you can or can't do with it. Don't react"), "the same opening for a question answered in words");
	});

	it("the silent note that closes a mistaken hand-over, word for word", () => {
		assert.equal(DELEGATION_NOT_A_QUESTION_NOTE, "That was not a question to look up. It was the learner's answer, or their thinking about the open question, and the app has taken it. Say nothing about it and wait.");
	});
});
