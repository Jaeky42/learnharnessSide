/**
 * The voice view's ear (components/voice/voice-ear.ts; voice plan, Phase 2):
 * what the learner says, collected and read for what is open, with a hand-run
 * clock, a scripted interpreter and a stand-in question box. The same flows
 * through the real question box are in tests/voice-view-ui.test.tsx.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { VoiceEar, type EarContext } from "../components/voice/voice-ear.ts";
import type { QuestionVoiceDraft } from "../components/question-dock.tsx";
import {
	ASK_BACK_NOTE,
	ASK_CONFIDENCE_AGAIN_NOTE,
	ASK_CONFIDENCE_NOTE,
	CONFIDENCE_ON_SCREEN_NOTE,
	UNCLEAR,
	VOICE_ANSWER_SETTLE_MS,
	VOICE_LONG_SETTLE_MS,
	type InterpretMode,
	type VoiceInterpretation,
	type VoiceQuestion,
} from "../src/core/index.ts";

const quiz: VoiceQuestion = {
	kind: "quiz", prompt: "Why does a longer wire have more resistance?", multi: false,
	options: [{ letter: "A", label: "The current speeds up" }, { letter: "B", label: "More collisions" }, { letter: "C", label: "The voltage drops" }],
};

function harness(start: EarContext, replies: Array<VoiceInterpretation | (() => Promise<VoiceInterpretation>)> = []) {
	let clock = 0;
	let timers: Array<{ at: number; run: () => void; id: number }> = [];
	let next = 1;
	let context = start;
	let bar = 50;
	const applied: Array<{ draft: QuestionVoiceDraft; submit: boolean }> = [];
	const said: string[] = [];
	const messages: string[] = [];
	const asked: Array<{ text: string; mode: InterpretMode }> = [];
	const held: boolean[] = [];
	let teacher = 0;
	const ear = new VoiceEar({
		now: () => clock,
		setTimeout: (run, ms) => { const id = next++; timers.push({ at: clock + ms, run, id }); return id; },
		clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
		context: () => context,
		interpret: async (text, mode) => {
			asked.push({ text, mode });
			const reply = replies.shift() ?? UNCLEAR;
			return typeof reply === "function" ? reply() : reply;
		},
		dock: () => (context.kind === "question" ? {
			apply: (draft, submit) => { applied.push({ draft, submit }); if (draft.confidence !== undefined) bar = draft.confidence; },
			confidence: () => bar,
		} : null),
		sendMessage: (text) => messages.push(text),
		say: (content) => said.push(content),
		setHeld: (h) => held.push(h),
		expectTeacher: () => { teacher++; },
	});
	const advance = async (ms: number) => {
		const until = clock + ms;
		for (;;) {
			const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
			if (!due) break;
			timers = timers.filter((t) => t !== due);
			clock = due.at;
			due.run();
			await new Promise((r) => setImmediate(r));
		}
		clock = until;
		await new Promise((r) => setImmediate(r));
	};
	const speak = async (text: string, settle: number) => { ear.hear(text, clock); await advance(settle); };
	return {
		ear, applied, said, messages, asked, held, advance, speak,
		get teacher() { return teacher; },
		tapBar: (stop: number) => { bar = stop; },
		setContext: (c: EarContext) => { context = c; },
	};
}

const open = (question = quiz, toolCallId = "call_q1"): EarContext => ({ kind: "question", toolCallId, question });

describe("an answer by voice", () => {
	it("a letter with a confidence is sent at once, after the short settle, with no model call", async () => {
		const h = harness(open());
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS - 1);
		assert.equal(h.applied.length, 0, "not before the settle");
		await h.advance(1);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		assert.equal(h.asked.length, 0);
		assert.equal(h.teacher, 1, "the wait for the teacher may be covered");
	});

	it("a bare letter is marked, the voice asks how sure, and the next words send it", async () => {
		const h = harness(open());
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1] }, submit: false }]);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE]);
		await h.speak("about ninety", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 90 }, submit: true });
		assert.equal(h.asked.length, 0, "a number needs no model");
	});

	it("unclear twice: asked again, then told the bar is on screen, and left for a tap", async () => {
		const h = harness(open(), [UNCLEAR, UNCLEAR]);
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("hmm, well", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => a.mode), ["confidence"]);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE, ASK_CONFIDENCE_AGAIN_NOTE]);
		await h.speak("I mean, kind of", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE, ASK_CONFIDENCE_AGAIN_NOTE, CONFIDENCE_ON_SCREEN_NOTE]);
		assert.equal(h.applied.filter((a) => a.submit).length, 0, "nothing sent: the learner taps Submit");
	});

	it("the model's confidence reading sends the marked answer, with the reason in Your thinking", async () => {
		const h = harness(open(), [{ kind: "answer", options: [], confidence: 70, thinking: "longer path" }]);
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("fairly sure, because the path is longer", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 70, thinking: "longer path" }, submit: true });
	});

	it("a tap on the bar while the voice asked wins over the number said after it", async () => {
		const h = harness(open());
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		h.tapBar(30);
		await h.speak("ninety percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: {}, submit: true }, "sent with the bar as tapped");
	});

	it("'I don't know' is sent at once", async () => {
		const h = harness(open());
		await h.speak("I don't know", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { dontKnow: true }, submit: true }]);
		assert.deepEqual(h.said, []);
	});

	it("multi-select waits the long settle, and sends what was said", async () => {
		const h = harness(open({ ...quiz, kind: "ask", multi: true }));
		await h.speak("A and C", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.applied.length, 0);
		await h.advance(VOICE_LONG_SETTLE_MS - VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [0, 2] }, submit: true }]);
	});

	it("a written answer goes to the model after the long settle and is sent as the text", async () => {
		const explain: VoiceQuestion = { kind: "explain", prompt: "Explain resistance.", multi: false, options: [] };
		const h = harness(open(explain), [{ kind: "answer", options: [], text: "Electrons bump into atoms", confidence: null, thinking: null }]);
		await h.speak("um so electrons bump into atoms", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked, [{ text: "um so electrons bump into atoms", mode: "answer" }]);
		assert.deepEqual(h.applied, [{ draft: { text: "Electrons bump into atoms" }, submit: true }]);
		assert.deepEqual(h.held, [true, false], "hand-overs held while it was worked out");
	});

	it("a question for the tutor, or for the voice, is not taken as an answer; unclear asks back", async () => {
		const h = harness(open(), [{ kind: "question" }, { kind: "to-voice" }, UNCLEAR]);
		await h.speak("what does resistance mean", VOICE_ANSWER_SETTLE_MS);
		await h.speak("can you say that again", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, []);
		assert.deepEqual(h.said, []);
		await h.speak("blue", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_BACK_NOTE]);
		assert.deepEqual(h.applied, []);
	});

	it("one answer per question; a newer utterance supersedes an older one still worked out", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const slow = () => new Promise<VoiceInterpretation>((r) => { release = r; });
		const h = harness(open(), [slow]);
		await h.speak("the one where it gets warmer", VOICE_ANSWER_SETTLE_MS);
		await h.speak("C, 50 percent", VOICE_ANSWER_SETTLE_MS);
		release({ kind: "answer", options: [0], confidence: 90, thinking: null });
		await h.advance(0);
		assert.deepEqual(h.applied, [{ draft: { options: [2], confidence: 50 }, submit: true }], "the older reading is dropped");
		await h.speak("A, 100 percent", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.applied.length, 1, "no second answer to the same question");
	});
});

describe("no question open", () => {
	it("the learner's words become their message to the teacher", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "Can we do an example?" }]);
		await h.speak("um can we do an example", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked, [{ text: "um can we do an example", mode: "idle" }]);
		assert.deepEqual(h.messages, ["Can we do an example?"]);
		assert.equal(h.teacher, 1);
	});
	it("nothing while the teacher writes, and nothing the delegation took", async () => {
		const h = harness({ kind: "none" }, [{ kind: "message", text: "x" }]);
		await h.speak("hello", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked, []);
		h.setContext({ kind: "idle" });
		h.ear.hear("why is that", 0);
		assert.equal(h.ear.claimForDelegation(), "why is that", "a delegation takes the words at once");
		await h.advance(VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.messages, []);
		assert.equal(h.ear.claimForDelegation(), null, "taken once");
	});
	it("a delegation that comes after the words were read takes the last utterance, once", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const h = harness({ kind: "idle" }, [() => new Promise<VoiceInterpretation>((r) => { release = r; })]);
		await h.speak("what is a volt", VOICE_LONG_SETTLE_MS);
		assert.equal(h.ear.claimForDelegation(), "what is a volt");
		release({ kind: "message", text: "What is a volt?" });
		await h.advance(0);
		assert.deepEqual(h.messages, [], "not sent as a message too");
	});
});
