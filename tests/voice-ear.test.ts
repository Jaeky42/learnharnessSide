/**
 * The voice view's ear (components/voice/voice-ear.ts; voice plan, Phase 2):
 * what the learner says, collected and read for what is open, with a hand-run
 * clock, a scripted interpreter and a stand-in question box. The same flows
 * through the real question box are in tests/voice-view-ui.test.tsx.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DELEGATION_WAIT_MS, VOICE_SUBMIT_RETRY_MS, VoiceEar, type EarContext, type EarReading } from "../components/voice/voice-ear.ts";
import type { QuestionVoiceDraft } from "../components/question-dock.tsx";
import {
	ASK_BACK_NOTE,
	ASK_CONFIDENCE_AGAIN_NOTE,
	ASK_CONFIDENCE_NOTE,
	CONFIDENCE_ON_SCREEN_NOTE,
	UNCLEAR,
	VOICE_ANSWER_SETTLE_MS,
	VOICE_LONG_SETTLE_MS,
	VOICE_STOP_HOLD_MS,
	type InterpretMode,
	type VoiceInterpretation,
	type VoiceQuestion,
} from "../src/core/index.ts";

const quiz: VoiceQuestion = {
	kind: "quiz", prompt: "Why does a longer wire have more resistance?", multi: false,
	options: [{ letter: "A", label: "The current speeds up" }, { letter: "B", label: "More collisions" }, { letter: "C", label: "The voltage drops" }],
};

type Reply = EarReading | null | ((signal: AbortSignal) => Promise<VoiceInterpretation | null>);
function harness(start: EarContext, replies: Reply[] = [], options: { noInterrupt?: boolean } = {}) {
	let noInterrupt = options.noInterrupt;
	const stopHolds: boolean[] = [];
	let clock = 0;
	let timers: Array<{ at: number; run: () => void; id: number }> = [];
	let next = 1;
	let context = start;
	let bar = 50;
	const applied: Array<{ draft: QuestionVoiceDraft; submit: boolean }> = [];
	const said: string[] = [];
	const messages: string[] = [];
	const asked: Array<{ text: string; mode: InterpretMode; toolCallId?: string; signal: AbortSignal }> = [];
	let voice = "";
	let voiceBusy = false;
	let dockAble = true;
	const refused: QuestionVoiceDraft[] = [];
	const held: boolean[] = [];
	let teacher = 0;
	const ear = new VoiceEar({
		now: () => clock,
		setTimeout: (run, ms) => { const id = next++; timers.push({ at: clock + ms, run, id }); return id; },
		clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
		context: () => context,
		interpret: async (text, mode, request) => {
			asked.push({ text, mode, signal: request.signal, ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}) });
			const reply = replies.length ? replies.shift()! : UNCLEAR;
			return typeof reply === "function" ? reply(request.signal) : reply;
		},
		dock: () => (context.kind === "question" ? {
			apply: async (draft, submit) => {
				if (draft.confidence !== undefined) bar = draft.confidence;
				if (submit && !dockAble) { refused.push(draft); return false; }
				applied.push({ draft, submit });
				return true;
			},
			confidence: () => bar,
		} : null),
		sendMessage: (text) => messages.push(text),
		say: (content) => said.push(content),
		setHeld: (h) => held.push(h),
		expectTeacher: () => { teacher++; },
		recentVoice: () => voice,
		voiceBusy: () => voiceBusy,
		...(noInterrupt === undefined ? {} : { noInterrupt: () => noInterrupt === true, holdForStop: (h: boolean) => stopHolds.push(h) }),
	});
	const advance = async (ms: number) => {
		const until = clock + ms;
		for (;;) {
			const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
			if (!due) break;
			timers = timers.filter((t) => t !== due);
			clock = due.at;
			due.run();
			for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r));
		}
		clock = until;
		for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r));
	};
	const speak = async (text: string, settle: number) => { ear.hear(text, clock); await advance(settle); };
	return {
		ear, applied, said, messages, asked, held, advance, speak, refused,
		setVoice: (text: string) => { voice = text; },
		setVoiceBusy: (busy: boolean) => { voiceBusy = busy; },
		setNoInterrupt: (on: boolean) => { noInterrupt = on; },
		stopHolds,
		setDockAble: (able: boolean) => { dockAble = able; },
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
		await h.speak("B and C", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.applied.length, 0);
		await h.advance(VOICE_LONG_SETTLE_MS - VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1, 2] }, submit: true }]);
	});

	it("a written answer goes to the model after the long settle and is sent as the text", async () => {
		const explain: VoiceQuestion = { kind: "explain", prompt: "Explain resistance.", multi: false, options: [] };
		const h = harness(open(explain), [{ kind: "answer", options: [], text: "Electrons bump into atoms", confidence: null, thinking: null }]);
		await h.speak("um so electrons bump into atoms", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked.map(({ text, mode }) => ({ text, mode })), [{ text: "um so electrons bump into atoms", mode: "answer" }]);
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
		assert.deepEqual(h.asked.map(({ text, mode }) => ({ text, mode })), [{ text: "um can we do an example", mode: "idle" }]);
		assert.deepEqual(h.messages, ["Can we do an example?"]);
		assert.equal(h.teacher, 1);
	});
	it("nothing while the teacher writes, and nothing the delegation took", async () => {
		const h = harness({ kind: "none" }, [{ kind: "message", text: "x" }]);
		await h.speak("hello", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked.map(({ text, mode }) => ({ text, mode })), []);
		h.setContext({ kind: "idle" });
		h.ear.hear("why is that", 0);
		assert.equal(await h.ear.claimForDelegation(), "why is that", "a delegation takes the words at once");
		await h.advance(VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.messages, []);
		const again = h.ear.claimForDelegation();
		await h.advance(DELEGATION_WAIT_MS);
		assert.equal(await again, null, "taken once; nothing came after it");
	});
	it("a delegation that comes after the words were read takes the last utterance, once", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const h = harness({ kind: "idle" }, [() => new Promise<VoiceInterpretation>((r) => { release = r; })]);
		await h.speak("what is a volt", VOICE_LONG_SETTLE_MS);
		assert.equal(await h.ear.claimForDelegation(), "what is a volt");
		release({ kind: "message", text: "What is a volt?" });
		await h.advance(0);
		assert.deepEqual(h.messages, [], "not sent as a message too");
	});
});

describe("the fix round", () => {
	const OPTIONS_READ = "Why does a longer wire have more resistance? A: The current speeds up. B: More collisions. C: The voltage drops.";

	it("the voice reading the options, heard back, is not an answer (nothing reaches the rules or the model)", async () => {
		const h = harness(open());
		h.setVoice(OPTIONS_READ);
		await h.speak("B more collisions C the voltage drops", VOICE_LONG_SETTLE_MS);
		await h.speak("A: the current speeds up. B: More collisions.", VOICE_LONG_SETTLE_MS);
		await h.speak("Why does a longer wire have more resistance?", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.applied, []);
		assert.deepEqual(h.asked, []);
		assert.deepEqual(h.said, []);
		// One option heard back alone, letter and words, reads like the learner choosing it: it is
		// taken (the owner's decision: a letter with the option's words is an answer; on the trial
		// page, with no echo guard at all, the voice reading the options never triggered one).
		await h.speak("A: the current speeds up.", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [0] }, submit: false }]);
	});

	it("a lone letter said right after the voice read the options is still taken", async () => {
		const h = harness(open());
		h.setVoice(OPTIONS_READ);
		await h.speak("B.", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1] }, submit: false }], "marked; the voice asks how sure");
	});

	it("a learner using words of the question in a sentence of their own is still taken", async () => {
		const h = harness(open(), [{ kind: "answer", options: [1], confidence: null, thinking: "the wire is longer" }]);
		h.setVoice(OPTIONS_READ);
		await h.speak("B because the wire is longer and so has more resistance", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.asked.length, 1, "read by the model, not dropped as an echo");
		assert.deepEqual(h.applied.at(-1), { draft: { options: [1], thinking: "the wire is longer" }, submit: false });
	});

	it("an echoed step is not a message; a message waits while the voice speaks, and goes when it is quiet", async () => {
		const step = "Exactly: more length means more collisions. The same holds for the area.";
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "Can we do an example?" }]);
		h.setVoice(step);
		await h.speak("more length means more collisions the same holds", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked, [], "an echo never reaches the model");
		h.setVoiceBusy(true);
		await h.speak("can we do an example", VOICE_LONG_SETTLE_MS);
		await h.advance(2000);
		assert.deepEqual(h.messages, [], "held while the voice speaks");
		h.setVoiceBusy(false);
		await h.advance(300);
		assert.deepEqual(h.messages, ["Can we do an example?"]);
	});

	it("a message held past the limit is dropped", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "Go on" }]);
		h.setVoiceBusy(true);
		await h.speak("go on", VOICE_LONG_SETTLE_MS);
		await h.advance(10_500);
		h.setVoiceBusy(false);
		await h.advance(1000);
		assert.deepEqual(h.messages, []);
	});

	it("an utterance sent as a message or an answer can't become a delegation's question", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "Why is the sky blue?" }]);
		await h.speak("why is the sky blue", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.messages, ["Why is the sky blue?"]);
		const claim = h.ear.claimForDelegation();
		await h.advance(DELEGATION_WAIT_MS);
		assert.equal(await claim, null);
		const q = harness(open());
		await q.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		const claim2 = q.ear.claimForDelegation();
		await q.advance(DELEGATION_WAIT_MS);
		assert.equal(await claim2, null, "the answer's words aren't asked again (the verifier's defect 3)");
	});

	it("a delegation before its words waits for the next utterance, and that one isn't sent to the teacher", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "What is resistivity?" }]);
		const claim = h.ear.claimForDelegation();
		await h.advance(500);
		h.ear.hear("what is resistivity", 0);
		await h.advance(VOICE_LONG_SETTLE_MS);
		assert.equal(await claim, "what is resistivity");
		await h.advance(3000);
		assert.deepEqual(h.asked, [], "not read as a message");
		assert.deepEqual(h.messages, []);
	});

	it("a newer utterance joins the words still being read for a message, and aborts that request; a choice supersedes", async () => {
		let first: AbortSignal | null = null;
		const h = harness({ kind: "idle" }, [(signal) => { first = signal; return new Promise(() => {}); }, { kind: "message", text: "Can we do an example with numbers?" }]);
		await h.speak("can we do an example", VOICE_LONG_SETTLE_MS);
		await h.speak("with numbers", VOICE_LONG_SETTLE_MS);
		assert.equal(first!.aborted, true, "the older request is aborted");
		assert.deepEqual(h.asked.map((a) => a.text), ["can we do an example", "can we do an example with numbers"]);
		assert.deepEqual(h.messages, ["Can we do an example with numbers?"]);
		let older: AbortSignal | null = null;
		const q = harness(open(), [(signal) => { older = signal; return new Promise(() => {}); }, { kind: "answer", options: [2], confidence: 50, thinking: null }]);
		await q.speak("the one about it getting warmer", VOICE_ANSWER_SETTLE_MS);
		await q.speak("no wait, the voltage one, half sure", VOICE_ANSWER_SETTLE_MS);
		assert.equal(older!.aborted, true);
		assert.equal(q.asked[1]!.text, "no wait, the voltage one, half sure", "a choice is not joined");
		assert.equal(q.asked[1]!.toolCallId, "call_q1", "the request names its question");
	});

	it("after the call ended nothing in flight or scheduled acts", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const h = harness(open(), [() => new Promise((r) => { release = r; })]);
		await h.speak("the one about collisions", VOICE_ANSWER_SETTLE_MS);
		h.ear.hear("B, 90 percent", 0);
		const signal = h.asked[0]!.signal;
		h.ear.dispose();
		assert.equal(signal.aborted, true, "the request is aborted");
		release({ kind: "answer", options: [1], confidence: 90, thinking: null });
		await h.advance(VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.applied, []);
		assert.deepEqual(h.said, []);
	});

	it("a reading for a question that changed (the route's 409) is dropped silently", async () => {
		const h = harness(open(), [null]);
		await h.speak("the one about collisions", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.asked.length, 1);
		assert.deepEqual(h.said, []);
		assert.deepEqual(h.applied, []);
	});

	it("an answer the box can't send now is tried again, and sent once it can", async () => {
		const h = harness(open());
		h.setDockAble(false);
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.refused.length, 1);
		assert.equal(h.teacher, 0, "not counted as sent");
		await h.advance(1200);
		h.setDockAble(true);
		await h.advance(600);
		assert.deepEqual(h.applied.at(-1), { draft: {}, submit: true });
		assert.equal(h.teacher, 1);
		await h.speak("C, 50 percent", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.applied.filter((a) => a.submit).length, 1, "still one answer");
	});

	it("an answer the box never can send is left marked for a tap, and the voice says so", async () => {
		const h = harness(open());
		h.setDockAble(false);
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		await h.advance(VOICE_SUBMIT_RETRY_MS + 1000);
		assert.deepEqual(h.said, [CONFIDENCE_ON_SCREEN_NOTE]);
		assert.equal(h.applied.filter((a) => a.submit).length, 0);
		assert.equal(h.teacher, 0);
	});
});

describe("the live fix round: the interpreter failing", () => {
	const fail = (failure: EarReading["failure"]): EarReading => ({ kind: "unclear", failure });
	it("every failure asks back, with no limit (the owner's decision 17: keep asking)", async () => {
		const h = harness(open(), [fail("model_failed"), fail("model_failed"), fail("model_failed"), fail("timeout"), fail("empty_reply")]);
		for (const words of ["the one about collisions", "the collisions one", "collisions, I said", "the second thing", "the collision thing"]) await h.speak(words, VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_BACK_NOTE, ASK_BACK_NOTE, ASK_BACK_NOTE, ASK_BACK_NOTE, ASK_BACK_NOTE]);
		assert.deepEqual(h.applied.filter((a) => a.submit), [], "nothing sent; the box stays usable by tap");
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { options: [1], confidence: 90 }, submit: true }, "a clear answer the fixed rules take still goes");
	});
	it("the model saying unclear asks back too", async () => {
		const h = harness(open(), [UNCLEAR, UNCLEAR, UNCLEAR]);
		for (const words of ["mm the one", "the one about it", "that one"]) await h.speak(words, VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_BACK_NOTE, ASK_BACK_NOTE, ASK_BACK_NOTE]);
	});
});

describe("the live fix round: what the owner met", () => {
	const halves: VoiceQuestion = { kind: "quiz", prompt: "If the length doubles, the resistance is…", multi: false, options: ["Twice as large", "Half as large", "Unchanged"].map((label, i) => ({ letter: "ABC"[i]!, label })) };
	const READ = "If the length doubles, the resistance is… A: Twice as large. B: Half as large. C: Unchanged.";
	it("an option's own words said right after the voice read them are an answer, not an echo", async () => {
		const h = harness(open(halves));
		h.setVoice(READ);
		await h.speak("Half as large.", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1] }, submit: false }]);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE]);
		const k = harness(open(halves), [{ kind: "answer", options: [0], confidence: null, thinking: null }]);
		k.setVoice(READ);
		await k.speak("twice as", VOICE_ANSWER_SETTLE_MS);
		assert.equal(k.asked.length, 1, "part of one option's words reaches the model, not dropped as an echo");
	});
	it("a letter with the option's words, right after the voice read them, is the answer; a letter with another option's words goes to the model", async () => {
		const h = harness(open(halves));
		h.setVoice(READ);
		await h.speak("B, half as large, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		const k = harness(open(halves), [{ kind: "answer", options: [1], confidence: null, thinking: null }]);
		k.setVoice(READ);
		await k.speak("B, twice as large", VOICE_ANSWER_SETTLE_MS);
		assert.equal(k.asked.length, 1, "not dropped as an echo: the model reads it");
	});
	it("the voice reading the options heard back is still an echo", async () => {
		const h = harness(open(halves));
		h.setVoice(READ);
		await h.speak("B: Half as large. C: Unchanged.", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.applied, []);
		assert.deepEqual(h.asked, []);
	});
	it("when the model can't read the words, a letter or an option's words the trial took are taken", async () => {
		const h = harness(open(halves), [{ kind: "unclear", failure: "model_failed" }]);
		await h.speak("I'll go with B because it halves", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1] }, submit: false }], "marked, and the voice asks how sure");
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE]);
		const k = harness(open(halves), [{ kind: "unclear", unread: true }]);
		await k.speak("B is the answer", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(k.applied, [{ draft: { options: [1] }, submit: false }]);
		const m = harness(open(halves), [UNCLEAR]);
		await m.speak("B is the answer", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(m.applied, [], "the model saying it is unclear is believed");
		assert.deepEqual(m.said, [ASK_BACK_NOTE]);
	});
	it("while the model fails, a question about an option is not taken as an answer (round 4): the voice asks back", async () => {
		for (const words of ["can you repeat option B", "what does B mean", "the voice said B", "tell me about B", "hold on B"]) {
			const h = harness(open(halves), [{ kind: "unclear", failure: "model_failed" }]);
			await h.speak(words, VOICE_ANSWER_SETTLE_MS);
			assert.deepEqual(h.applied, [], words);
			assert.deepEqual(h.said, [ASK_BACK_NOTE], words);
		}
	});
	it("no call on the server counts as a failure of the service", async () => {
		const h = harness(open(halves), [{ kind: "unclear", failure: "no_call" }, { kind: "unclear", failure: "no_call" }]);
		await h.speak("the one that halves", VOICE_ANSWER_SETTLE_MS);
		await h.speak("the halving one", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_BACK_NOTE, ASK_BACK_NOTE]);
	});
});

describe("Phase 3: the \"Don't interrupt\" mode (decision 21)", () => {
	const halves: VoiceQuestion = { kind: "quiz", prompt: "If the length doubles, the resistance is…", multi: false, options: ["Twice as large", "Half as large", "Unchanged"].map((label, i) => ({ letter: "ABC"[i]!, label })) };
	it("mode off (absent or off): what is said while the voice talks is read as before", async () => {
		for (const mode of [undefined, false]) {
			const h = harness(open(halves), [], { noInterrupt: mode });
			h.setVoiceBusy(true);
			await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
			assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }], String(mode));
			const k = harness({ kind: "idle" }, [{ kind: "message", text: "Wait for me" }], { noInterrupt: mode });
			await k.speak("wait for me", VOICE_LONG_SETTLE_MS);
			assert.deepEqual(k.messages, ["Wait for me"], "no phrase matching with the mode off");
			assert.deepEqual(k.stopHolds, []);
		}
	});
	it("mode on: noise while the voice has more to say is let go, in every mode, with no model call", async () => {
		for (const context of [open(halves), { kind: "idle" } as EarContext]) {
			const h = harness(context, [{ kind: "message", text: "x" }], { noInterrupt: true });
			h.setVoiceBusy(true);
			await h.speak("B, 90 percent", VOICE_LONG_SETTLE_MS);
			await h.speak("someone talking in the room", VOICE_LONG_SETTLE_MS);
			assert.deepEqual(h.applied, []);
			assert.deepEqual(h.asked, []);
			assert.deepEqual(h.said, []);
			assert.deepEqual(h.messages, []);
		}
		const c = harness(open(halves), [], { noInterrupt: true });
		await c.speak("B", VOICE_ANSWER_SETTLE_MS); // asked how sure, the voice quiet
		c.setVoiceBusy(true);
		await c.speak("ninety", VOICE_ANSWER_SETTLE_MS);
		assert.equal(c.applied.filter((a) => a.submit).length, 0, "confidence mode too");
	});
	it("mode on: an answer said after the voice finished is taken", async () => {
		const h = harness(open(halves), [], { noInterrupt: true });
		h.setVoiceBusy(false);
		await h.speak("B, half as large, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		assert.deepEqual(h.stopHolds, []);
	});
	it("\"hold on\", then a question: the hand-overs wait, the question is read as with the voice quiet, then they resume, once", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "Why does it double?" }], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("hold on", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.stopHolds, [true]);
		assert.equal(h.asked.length, 0, "the phrase alone is nothing to read");
		await h.speak("why does it double", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => a.text), ["why does it double"]);
		assert.deepEqual(h.messages, ["Why does it double?"], "sent although the voice still has pieces held");
		assert.deepEqual(h.stopHolds, [true, false]);
	});
	it("\"hold on, why does it double?\" in one utterance: the phrase taken out, the rest read", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "Why does it double?" }], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("Hold on, why does it double", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => a.text), ["why does it double"]);
		assert.deepEqual(h.messages, ["Why does it double?"]);
		assert.deepEqual(h.stopHolds, [true, false]);
	});
	it("\"wait\" then silence: the hand-overs resume after 10 seconds, once", async () => {
		const h = harness(open(halves), [], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("wait", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.stopHolds, [true]);
		await h.advance(VOICE_STOP_HOLD_MS - 1);
		assert.deepEqual(h.stopHolds, [true]);
		await h.advance(2);
		assert.deepEqual(h.stopHolds, [true, false]);
		await h.advance(20_000);
		assert.deepEqual(h.stopHolds, [true, false]);
	});
	it("a stop phrase to a quiet voice is just speech: taken out of the words; \"wait\" alone is nothing", async () => {
		const h = harness(open(halves), [], { noInterrupt: true });
		await h.speak("wait", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual([h.said, h.asked, h.stopHolds], [[], [], []]);
		await h.speak("wait, B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
	});
	it("a stop then an answer: marked and sent, then the lesson goes on", async () => {
		const h = harness(open(halves), [], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("stop", VOICE_ANSWER_SETTLE_MS);
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		assert.deepEqual(h.stopHolds, [true, false]);
	});
	it("a question the voice hands over: the hold waits for the delegation's answer", async () => {
		const h = harness(open(halves), [{ kind: "question" }], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("excuse me, what does resistance mean", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.stopHolds, [true]);
		h.ear.noteDelegationAnswered();
		assert.deepEqual(h.stopHolds, [true, false]);
	});
});
