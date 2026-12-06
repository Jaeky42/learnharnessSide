/**
 * The voice view's ear (components/voice/voice-ear.ts; voice plan, Phase 2):
 * what the learner says, collected and read for what is open, with a hand-run
 * clock, a scripted interpreter and a stand-in question box. The same flows
 * through the real question box are in tests/voice-view-ui.test.tsx.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendSpokenText, DELEGATION_HOLD_MAX_MS, DELEGATION_UTTERANCE_MS, DELEGATION_WAIT_MS, removeSpokenText, VOICE_SUBMIT_CONFIRM_MS, VOICE_SUBMIT_RETRY_MS, VoiceEar, type EarContext, type EarReading, type HeldDelegationEnd, type ReadingMeta, type VoiceTrace } from "../components/voice/voice-ear.ts";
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
/**
 * The stand-in question box keeps one visible field (Your thinking, or Your
 * answer for a question answered in words) and whether an answer is marked.
 * A submission the box accepts leaves (the question is no longer the open
 * one) unless `stays` is set, as the lesson taking the answer does.
 */
function harness(start: EarContext, replies: Reply[] = [], options: { noInterrupt?: boolean; stays?: boolean; trace?: (event: VoiceTrace) => void; report?: ReadingMeta } = {}) {
	let noInterrupt = options.noInterrupt;
	const stopHolds: boolean[] = [];
	let clock = 0;
	let timers: Array<{ at: number; run: () => void; id: number }> = [];
	let next = 1;
	let context = start;
	let bar = 50;
	let field = "";
	let marked = false;
	const applied: Array<{ draft: QuestionVoiceDraft; submit: boolean }> = [];
	const said: string[] = [];
	const messages: string[] = [];
	const tutor: string[] = [];
	const asked: Array<{ text: string; mode: InterpretMode; toolCallId?: string; signal: AbortSignal }> = [];
	let voice = "";
	let voiceBusy = false;
	let voiceTail = false;
	let dockAble = true;
	const refused: QuestionVoiceDraft[] = [];
	const held: boolean[] = [];
	let teacher = 0;
	const textMode = () => context.kind === "question" && context.question.options.length === 0;
	const ear = new VoiceEar({
		now: () => clock,
		setTimeout: (run, ms) => { const id = next++; timers.push({ at: clock + ms, run, id }); return id; },
		clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
		context: () => context,
		interpret: async (text, mode, request) => {
			asked.push({ text, mode, signal: request.signal, ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}) });
			if (options.report) request.report?.(options.report); // FORK (voice debug): temporary
			const reply = replies.length ? replies.shift()! : UNCLEAR;
			return typeof reply === "function" ? reply(request.signal) : reply;
		},
		dock: () => (context.kind === "question" ? {
			apply: async (draft, submit) => {
				if (draft.confidence !== undefined) bar = draft.confidence;
				if (draft.options || draft.dontKnow || draft.other !== undefined) marked = true;
				if (submit && !dockAble) { refused.push(draft); return false; }
				applied.push({ draft, submit });
				if (submit && !options.stays) context = { kind: "none" };
				return true;
			},
			confidence: () => bar,
			hasAnswer: () => (textMode() ? field.trim().length > 0 : marked),
			appendSpoken: (words) => { const added = appendSpokenText(field, words); if (!added) return null; field = added.value; return added.mark; },
			removeSpoken: (mark) => { const out = removeSpokenText(field, mark); if (out === null) return false; field = out; return true; },
		} : null),
		sendMessage: (text) => messages.push(text),
		say: (content) => said.push(content),
		setHeld: (h) => held.push(h),
		expectTeacher: () => { teacher++; },
		recentVoice: () => voice,
		voiceBusy: () => voiceBusy,
		voiceTail: () => voiceTail,
		askTutor: (text) => tutor.push(text),
		...(options.trace ? { trace: options.trace } : {}), // FORK (voice debug): temporary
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
	/** Each held delegation's end, in order, with how many notes the voice had been given by then. */
	const ends: Array<HeldDelegationEnd & { d: number; saidBefore: number }> = [];
	let delegations = 0;
	/** A delegation arrives (the voice handed something over): held, or (with no question open) false. */
	const delegate = (): boolean => { const d = ++delegations; return ear.holdDelegation((end) => ends.push({ ...end, d, saidBefore: said.length })); };
	return {
		ear, applied, said, messages, asked, held, advance, speak, refused, tutor, ends, delegate,
		setVoice: (text: string) => { voice = text; },
		setVoiceBusy: (busy: boolean) => { voiceBusy = busy; },
		setVoiceTail: (tail: boolean) => { voiceTail = tail; },
		setNoInterrupt: (on: boolean) => { noInterrupt = on; },
		stopHolds,
		setDockAble: (able: boolean) => { dockAble = able; },
		get teacher() { return teacher; },
		get box() { return field; },
		setBox: (text: string) => { field = text; },
		mark: () => { marked = true; },
		tapBar: (stop: number) => { bar = stop; },
		setContext: (c: EarContext) => { context = c; },
		get context() { return context; },
	};
}


const open = (question = quiz, toolCallId = "call_q1"): EarContext => ({ kind: "question", toolCallId, question });
const explain: VoiceQuestion = { kind: "explain", prompt: "Explain resistance.", multi: false, options: [] };
const thinking: EarReading = { kind: "thinking" };
const fail = (failure: EarReading["failure"]): EarReading => ({ kind: "unclear", failure });
const sends = (h: { applied: Array<{ submit: boolean }> }) => h.applied.filter((a) => a.submit).length;

describe("the learner's words in Your thinking", () => {
	it("three utterances of thinking aloud go into the box, in silence; then \"B\" is marked and the voice asks how sure, once", async () => {
		const h = harness(open(), [thinking, thinking, thinking]);
		await h.speak("so a longer wire", VOICE_LONG_SETTLE_MS);
		await h.speak("means the electrons travel further", VOICE_LONG_SETTLE_MS);
		await h.speak("um and they bump into more atoms", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "so a longer wire means the electrons travel further um and they bump into more atoms", "word for word, one space between");
		assert.deepEqual(h.asked.map((a) => a.mode), ["answer", "answer", "answer"]);
		assert.deepEqual(h.said, [], "no ask-back for thinking aloud");
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1] }, submit: false }]);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE]);
		assert.equal(h.box, "so a longer wire means the electrons travel further um and they bump into more atoms", "\"B\" is not put in the box");
	});

	it("the words go in before the model is asked, after what was already typed", async () => {
		let seen = "";
		const h = harness(open(), [() => { seen = h.box; return Promise.resolve(thinking); }]);
		h.setBox("Typed first.");
		await h.speak("then something said", VOICE_LONG_SETTLE_MS);
		assert.equal(seen, "Typed first. then something said");
		assert.equal(h.box, "Typed first. then something said");
	});

	it("an answer the fixed rules take, a confidence and a submit command are not put in the box", async () => {
		const h = harness(open());
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("ninety percent", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.box, "");
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 90 }, submit: true });
		const k = harness(open());
		k.mark();
		await k.speak("submit", VOICE_ANSWER_SETTLE_MS);
		assert.equal(k.box, "");
	});

	it("an answer with a reason stays whole in the box (the model's extracted reason no longer replaces it)", async () => {
		const h = harness(open(), [{ kind: "answer", options: [1], confidence: null, thinking: "they collide more" }]);
		await h.speak("I'd go with B because they collide more", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "I'd go with B because they collide more");
		assert.deepEqual(h.applied, [{ draft: { options: [1] }, submit: false }], "no thinking in the draft");
	});

	it("a bare answer in other words, words to the voice and \"submit\" by the model are taken out of the box again", async () => {
		const h = harness(open(), [thinking, { kind: "answer", options: [1], confidence: null, thinking: null }]);
		await h.speak("hmm let me think", VOICE_LONG_SETTLE_MS);
		await h.speak("the collisions one", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "hmm let me think", "the bare answer came out, the thinking stayed");
		const k = harness(open(), [{ kind: "to-voice" }]);
		await k.speak("can you say that again slowly", VOICE_LONG_SETTLE_MS);
		assert.equal(k.box, "");
		assert.deepEqual(k.said, []);
	});

	it("a question for the tutor comes out of the box; with no delegation within 4 seconds the page asks the Tutor itself, once", async () => {
		const h = harness(open(), [thinking, { kind: "question" }]);
		await h.speak("I think it is about length", VOICE_LONG_SETTLE_MS);
		await h.speak("what does resistance actually mean", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "I think it is about length");
		assert.deepEqual(h.tutor, []);
		await h.advance(DELEGATION_WAIT_MS);
		assert.deepEqual(h.tutor, ["what does resistance actually mean"]);
		assert.equal(h.delegate(), true);
		assert.deepEqual(h.ends.map((e) => [e.kind, "why" in e ? e.why : null]), [["closed", "done"]], "a late delegation can't take them again: closed");
		await h.advance(DELEGATION_WAIT_MS);
		assert.deepEqual(h.tutor, ["what does resistance actually mean"]);
	});

	// Changed for the held delegation (a question open): it no longer claims the words; the reading decided first.
	it("a delegation within the page's 4-second wait takes the question, once; the page doesn't ask", async () => {
		const h = harness(open(), [{ kind: "question" }]);
		await h.speak("what does resistance actually mean", VOICE_LONG_SETTLE_MS);
		await h.advance(1000);
		assert.equal(h.delegate(), true);
		assert.deepEqual(h.ends.map((e) => [e.kind, e.kind === "tutor" ? e.text : null]), [["tutor", "what does resistance actually mean"]]);
		await h.advance(DELEGATION_WAIT_MS);
		assert.deepEqual(h.tutor, []);
	});

	// Changed for the held delegation: the words stay in the box until the reading says they are a question.
	it("a delegation while the model is still reading the words waits for the reading; a question takes them out of the box", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const h = harness(open(), [() => new Promise<VoiceInterpretation>((r) => { release = r; })]);
		await h.speak("why does it get warmer", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "why does it get warmer");
		h.delegate();
		assert.equal(h.ends.length, 0, "held: nothing taken");
		assert.equal(h.box, "why does it get warmer", "the words stay while the reading is pending");
		release({ kind: "question" });
		await h.advance(0);
		assert.deepEqual(h.ends.map((e) => [e.kind, e.kind === "tutor" ? e.text : null]), [["tutor", "why does it get warmer"]]);
		assert.equal(h.box, "");
		await h.advance(DELEGATION_WAIT_MS + 100);
		assert.deepEqual(h.tutor, [], "used once only");
	});

	it("with no question open, a question for the tutor is asked too", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "question" }]);
		await h.speak("what is a volt again", VOICE_LONG_SETTLE_MS);
		await h.advance(DELEGATION_WAIT_MS);
		assert.deepEqual(h.tutor, ["what is a volt again"]);
		assert.deepEqual(h.messages, []);
	});

	it("the box helpers: appended after one space, taken out again only while unchanged", () => {
		const one = appendSpokenText("", "first")!;
		const two = appendSpokenText(one.value, "second")!;
		assert.equal(two.value, "first second");
		assert.equal(removeSpokenText(two.value, one.mark), "second", "an earlier piece, a later one kept");
		assert.equal(removeSpokenText("second", two.mark), "", "found again after the earlier one went");
		assert.equal(removeSpokenText("first secund", two.mark), null, "not taken out once changed");
		assert.equal(removeSpokenText("first second, then typed", two.mark), "first, then typed", "typing after them keeps them findable");
		assert.equal(appendSpokenText("line\n", "said")!.value, "line\nsaid", "no extra space after whitespace");
		assert.equal(appendSpokenText("x", "  ")!, null);
	});
});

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

	it("a confidence not understood: asked again, then told the screen, then silence; still listening, and a percentage then sends it", async () => {
		const h = harness(open(), [UNCLEAR, UNCLEAR, UNCLEAR]);
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("hmm, well", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => a.mode), ["confidence"]);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE, ASK_CONFIDENCE_AGAIN_NOTE]);
		await h.speak("I mean, kind of", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE, ASK_CONFIDENCE_AGAIN_NOTE, CONFIDENCE_ON_SCREEN_NOTE]);
		await h.speak("sort of", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE, ASK_CONFIDENCE_AGAIN_NOTE, CONFIDENCE_ON_SCREEN_NOTE], "silence after that");
		assert.equal(sends(h), 0);
		assert.equal(h.box, "hmm, well I mean, kind of sort of", "the words stay in the box");
		await h.speak("ninety percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 90 }, submit: true }, "the dead end is gone");
	});

	it("\"pretty sure\" while a confidence is awaited: by the model (70, sent), or by the phrase table when the model fails", async () => {
		const h = harness(open(), [{ kind: "answer", options: [], confidence: 70, thinking: null }]);
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("pretty sure", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => a.mode), ["confidence"]);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 70 }, submit: true });
		assert.equal(h.box, "", "a bare confidence comes out of the box");
		const k = harness(open(), [fail("model_failed")]);
		await k.speak("B", VOICE_ANSWER_SETTLE_MS);
		await k.speak("pretty sure", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(k.applied.at(-1), { draft: { confidence: 70 }, submit: true });
		assert.equal(k.box, "", "read by the table, it is a bare confidence too");
	});

	it("the model failing on \"blah\" twice: asked again, the on-screen note, silence, and then \"ninety percent\" still sends", async () => {
		const h = harness(open(), [fail("model_failed"), fail("timeout"), fail("model_failed")]);
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("blah", VOICE_LONG_SETTLE_MS);
		await h.speak("blah", VOICE_LONG_SETTLE_MS);
		await h.speak("blah blah", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE, ASK_CONFIDENCE_AGAIN_NOTE, CONFIDENCE_ON_SCREEN_NOTE]);
		assert.equal(sends(h), 0);
		await h.speak("ninety percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 90 }, submit: true });
	});

	it("\"make it 90 percent\" moves the bar and sends", async () => {
		const h = harness(open());
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("make it 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 90 }, submit: true });
		assert.equal(h.asked.length, 0);
	});

	it("\"submit\" sends the marked answer with the bar where it is; with nothing marked the voice asks which option", async () => {
		const h = harness(open());
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		h.tapBar(70);
		await h.speak("submit", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: {}, submit: true });
		assert.equal(h.asked.length, 0);
		const k = harness(open());
		await k.speak("submit", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(k.said, [ASK_BACK_NOTE]);
		assert.equal(sends(k), 0);
		const m = harness(open(), [{ kind: "submit" }]);
		m.mark(); // tapped by hand
		await m.speak("okay go ahead and send it now", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(m.applied.at(-1), { draft: {}, submit: true }, "the model's reading of submit too");
		assert.equal(m.box, "");
	});

	it("a confidence said for an answer tapped by hand sends it", async () => {
		const h = harness(open());
		h.mark();
		await h.speak("ninety percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 90 }, submit: true });
	});

	it("a changed answer while a confidence is awaited: the marked option changes, no second ask, and the confidence still sends", async () => {
		const h = harness(open(), [{ kind: "answer", options: [0], confidence: null, thinking: null }]);
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		await h.speak("C", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { options: [2] }, submit: false });
		await h.speak("actually the first one I reckon", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => a.mode), ["confidence"]);
		assert.deepEqual(h.applied.at(-1), { draft: { options: [0] }, submit: false });
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE]);
		await h.speak("seventy percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { confidence: 70 }, submit: true });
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

	it("the settle: a clear case ends after 1 second; anything else keeps collecting until 2 seconds of silence", async () => {
		const h = harness(open(), [{ kind: "answer", options: [1], confidence: 90, thinking: "more collisions" }]);
		await h.speak("I think it's", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.asked.length, 0, "not cut after 1 second");
		assert.equal(h.box, "");
		await h.speak(" B because of the collisions, very sure", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.asked.length, 0);
		await h.advance(VOICE_LONG_SETTLE_MS - VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => a.text), ["I think it's B because of the collisions, very sure"], "one utterance");
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
	});

	it("a question for the tutor, or for the voice, is not taken as an answer; the model's unclear asks which option, once", async () => {
		const h = harness(open(), [{ kind: "question" }, { kind: "to-voice" }, UNCLEAR]);
		await h.speak("what does resistance mean", VOICE_LONG_SETTLE_MS);
		await h.speak("can you say that again", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.applied, []);
		assert.deepEqual(h.said, []);
		await h.speak("the blue one maybe", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.said, [ASK_BACK_NOTE]);
		assert.deepEqual(h.applied, []);
		assert.equal(h.box, "the blue one maybe", "unclear words stay in the box");
	});

	it("a newer utterance supersedes an older one still worked out; one answer per question", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const slow = () => new Promise<VoiceInterpretation>((r) => { release = r; });
		const h = harness(open(), [slow]);
		await h.speak("the one where it gets warmer", VOICE_LONG_SETTLE_MS);
		await h.speak("C, 50 percent", VOICE_ANSWER_SETTLE_MS);
		release({ kind: "answer", options: [0], confidence: 90, thinking: null });
		await h.advance(0);
		assert.deepEqual(h.applied, [{ draft: { options: [2], confidence: 50 }, submit: true }], "the older reading is dropped");
		h.setContext(open());
		await h.speak("A, 100 percent", VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.applied.length, 1, "no second answer to the same question");
	});

	it("superseding for a question with options: the model is given the older and the newer words together", async () => {
		let older: AbortSignal | null = null;
		const h = harness(open(), [(signal) => { older = signal; return new Promise(() => {}); }, { kind: "answer", options: [2], confidence: 50, thinking: null }]);
		await h.speak("the one about it getting warmer", VOICE_LONG_SETTLE_MS);
		await h.speak("no wait, the voltage one, half sure", VOICE_LONG_SETTLE_MS);
		assert.equal(older!.aborted, true);
		assert.equal(h.asked[1]!.text, "the one about it getting warmer no wait, the voltage one, half sure", "joined, in order");
		assert.equal(h.asked[1]!.toolCallId, "call_q1", "the request names its question");
		assert.deepEqual(h.applied, [{ draft: { options: [2], confidence: 50 }, submit: true }]);
		assert.equal(h.box, "", "both pieces came out with the bare answer");
	});
});

describe("a question answered in words", () => {
	it("every utterance is collected in Your answer; nothing is sent on silence; \"…, submit\" adds the rest and sends", async () => {
		const h = harness(open(explain), [thinking, { kind: "answer", options: [], text: "x", confidence: null, thinking: null }, UNCLEAR]);
		await h.speak("resistance is how much", VOICE_LONG_SETTLE_MS);
		await h.speak("a material opposes the current", VOICE_LONG_SETTLE_MS);
		await h.speak("um because electrons collide", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "resistance is how much a material opposes the current um because electrons collide");
		assert.deepEqual(h.asked.map((a) => a.mode), ["answer", "answer", "answer"]);
		await h.advance(30_000);
		assert.equal(sends(h), 0, "nothing sent on silence");
		assert.deepEqual(h.said, []);
		await h.speak("with the atoms, submit", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "resistance is how much a material opposes the current um because electrons collide with the atoms");
		assert.deepEqual(h.applied, [{ draft: {}, submit: true }]);
		assert.equal(h.asked.length, 3, "the command needs no model");
	});

	it("\"submit\" with an empty box does nothing", async () => {
		const h = harness(open(explain));
		await h.speak("submit", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual([h.applied, h.said, h.asked], [[], [], []]);
	});

	it("the model catches a question for the tutor (asked by the page), words to the voice and submit; each comes out of the box", async () => {
		const h = harness(open(explain), [thinking, { kind: "question" }, { kind: "to-voice" }, { kind: "submit" }]);
		await h.speak("it is the opposition to current", VOICE_LONG_SETTLE_MS);
		await h.speak("what is current exactly", VOICE_LONG_SETTLE_MS);
		await h.speak("say that again", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "it is the opposition to current");
		await h.advance(DELEGATION_WAIT_MS);
		assert.deepEqual(h.tutor, ["what is current exactly"]);
		await h.speak("okay that's all of it go ahead", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "it is the opposition to current");
		assert.deepEqual(h.applied, [{ draft: {}, submit: true }]);
		assert.deepEqual(h.said, []);
	});

	it("a failure leaves the words in the box, in silence", async () => {
		const h = harness(open(explain), [fail("model_failed")]);
		await h.speak("electrons bump into atoms", VOICE_LONG_SETTLE_MS);
		assert.equal(h.box, "electrons bump into atoms");
		assert.deepEqual([h.said, h.applied], [[], []]);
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

	it("the voice reading the options, heard back, is not an answer (nothing reaches the rules, the model or the box)", async () => {
		const h = harness(open());
		h.setVoice(OPTIONS_READ);
		await h.speak("B more collisions C the voltage drops", VOICE_LONG_SETTLE_MS);
		await h.speak("A: the current speeds up. B: More collisions.", VOICE_LONG_SETTLE_MS);
		await h.speak("Why does a longer wire have more resistance?", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.applied, []);
		assert.deepEqual(h.asked, []);
		assert.deepEqual(h.said, []);
		assert.equal(h.box, "");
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

	it("a learner using words of the question in a sentence of their own is still taken, the sentence kept in the box", async () => {
		const h = harness(open(), [{ kind: "answer", options: [1], confidence: null, thinking: "the wire is longer" }]);
		h.setVoice(OPTIONS_READ);
		await h.speak("B because the wire is longer and so has more resistance", VOICE_LONG_SETTLE_MS);
		assert.equal(h.asked.length, 1, "read by the model, not dropped as an echo");
		assert.deepEqual(h.applied.at(-1), { draft: { options: [1] }, submit: false });
		assert.equal(h.box, "B because the wire is longer and so has more resistance");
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
		q.delegate();
		await q.advance(DELEGATION_WAIT_MS);
		assert.deepEqual(q.ends.map((e) => e.kind), ["closed"], "the answer's words aren't asked again (the verifier's defect 3)");
		assert.deepEqual(q.tutor, []);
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

	it("a newer utterance joins the words still being read for a message, and aborts that request", async () => {
		let first: AbortSignal | null = null;
		const h = harness({ kind: "idle" }, [(signal) => { first = signal; return new Promise(() => {}); }, { kind: "message", text: "Can we do an example with numbers?" }]);
		await h.speak("can we do an example", VOICE_LONG_SETTLE_MS);
		await h.speak("with numbers", VOICE_LONG_SETTLE_MS);
		assert.equal(first!.aborted, true, "the older request is aborted");
		assert.deepEqual(h.asked.map((a) => a.text), ["can we do an example", "can we do an example with numbers"]);
		assert.deepEqual(h.messages, ["Can we do an example with numbers?"]);
	});

	it("after the call ended nothing in flight or scheduled acts", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const h = harness(open(), [() => new Promise((r) => { release = r; })]);
		await h.speak("the one about collisions", VOICE_LONG_SETTLE_MS);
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
		await h.speak("the one about collisions", VOICE_LONG_SETTLE_MS);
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
		assert.equal(sends(h), 1, "still one answer");
	});

	it("an answer the box never can send is left marked for a tap, and the voice says so", async () => {
		const h = harness(open());
		h.setDockAble(false);
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		await h.advance(VOICE_SUBMIT_RETRY_MS + 1000);
		assert.deepEqual(h.said, [CONFIDENCE_ON_SCREEN_NOTE]);
		assert.equal(sends(h), 0);
		assert.equal(h.teacher, 0);
	});

	it("an answer the box said it sent but that didn't leave is sent again; after the window, the on-screen note", async () => {
		const h = harness(open(), [], { stays: true });
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.equal(sends(h), 1);
		assert.equal(h.teacher, 0, "not counted until it leaves");
		await h.advance(VOICE_SUBMIT_CONFIRM_MS + 500);
		assert.equal(sends(h), 2, "sent again");
		assert.deepEqual(h.applied.at(-1), { draft: {}, submit: true });
		await h.advance(VOICE_SUBMIT_RETRY_MS);
		assert.deepEqual(h.said, [CONFIDENCE_ON_SCREEN_NOTE]);
		const n = sends(h);
		await h.advance(VOICE_SUBMIT_RETRY_MS);
		assert.equal(sends(h), n, "no more tries");
		// Still listening: "submit" tries again.
		await h.speak("submit", VOICE_ANSWER_SETTLE_MS);
		assert.equal(sends(h), n + 1);
	});

	it("a send that leaves on the second try counts once", async () => {
		const h = harness(open(), [], { stays: true });
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		await h.advance(VOICE_SUBMIT_CONFIRM_MS + 500);
		assert.equal(sends(h), 2);
		h.setContext({ kind: "none" });
		await h.advance(VOICE_SUBMIT_RETRY_MS);
		assert.equal(sends(h), 2);
		assert.equal(h.teacher, 1);
		assert.deepEqual(h.said, []);
	});
});

describe("the live fix round: the interpreter failing", () => {
	it("a failure in answer mode is silent: the words stay in the box, nothing sent, and a clear answer still goes", async () => {
		const h = harness(open(), [fail("model_failed"), fail("model_failed"), fail("timeout"), fail("empty_reply")]);
		for (const words of ["the one about collisions", "the collisions one", "the second thing", "the collision thing"]) await h.speak(words, VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.said, []);
		assert.equal(h.box, "the one about collisions the collisions one the second thing the collision thing");
		assert.equal(sends(h), 0, "nothing sent; the box stays usable by tap");
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied.at(-1), { draft: { options: [1], confidence: 90 }, submit: true }, "a clear answer the fixed rules take still goes");
	});
	it("the model saying unclear asks which option each time", async () => {
		const h = harness(open(), [UNCLEAR, UNCLEAR, UNCLEAR]);
		for (const words of ["mm the one", "the one about it", "that one"]) await h.speak(words, VOICE_LONG_SETTLE_MS);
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
		await k.speak("twice as", VOICE_LONG_SETTLE_MS);
		assert.equal(k.asked.length, 1, "part of one option's words reaches the model, not dropped as an echo");
	});
	it("a letter with the option's words, right after the voice read them, is the answer; a letter with another option's words goes to the model", async () => {
		const h = harness(open(halves));
		h.setVoice(READ);
		await h.speak("B, half as large, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		const k = harness(open(halves), [{ kind: "answer", options: [1], confidence: null, thinking: null }]);
		k.setVoice(READ);
		await k.speak("B, twice as large", VOICE_LONG_SETTLE_MS);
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
		await h.speak("I'll go with B because it halves", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1] }, submit: false }], "marked, and the voice asks how sure");
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE]);
		assert.equal(h.box, "I'll go with B because it halves", "the model couldn't say whether a reason came: the words stay");
		const k = harness(open(halves), [{ kind: "unclear", unread: true }]);
		await k.speak("B is the answer", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(k.applied, [{ draft: { options: [1] }, submit: false }]);
		const m = harness(open(halves), [UNCLEAR]);
		await m.speak("B is the answer", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(m.applied, [], "the model saying it is unclear is believed");
		assert.deepEqual(m.said, [ASK_BACK_NOTE]);
	});
	it("while the model fails, a question about an option is not taken as an answer (round 4): silence, the words in the box", async () => {
		for (const words of ["can you repeat option B", "what does B mean", "the voice said B", "tell me about B", "hold on B"]) {
			const h = harness(open(halves), [{ kind: "unclear", failure: "model_failed" }]);
			await h.speak(words, VOICE_LONG_SETTLE_MS);
			assert.deepEqual(h.applied, [], words);
			assert.deepEqual(h.said, [], words);
			assert.equal(h.box, words);
		}
	});
	it("no call on the server counts as a failure of the service: silent", async () => {
		const h = harness(open(halves), [{ kind: "unclear", failure: "no_call" }, { kind: "unclear", failure: "no_call" }]);
		await h.speak("the one that halves", VOICE_LONG_SETTLE_MS);
		await h.speak("the halving one", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.said, []);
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
			assert.equal(h.box, "", "nothing let go reaches the box");
		}
		const c = harness(open(halves), [], { noInterrupt: true });
		await c.speak("B", VOICE_ANSWER_SETTLE_MS); // asked how sure, the voice quiet
		c.setVoiceBusy(true);
		await c.speak("ninety", VOICE_ANSWER_SETTLE_MS);
		assert.equal(sends(c), 0, "a confidence begun while the voice still speaks is let go");
	});
	it("mode on: an awaited confidence or \"submit\" begun in the voice's tail is taken; an answer begun there is still let go", async () => {
		const c = harness(open(halves), [], { noInterrupt: true });
		await c.speak("B", VOICE_ANSWER_SETTLE_MS);
		c.setVoiceBusy(true);
		c.setVoiceTail(true);
		await c.speak("ninety percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(c.applied.at(-1), { draft: { confidence: 90 }, submit: true });
		const s = harness(open(halves), [], { noInterrupt: true });
		await s.speak("B", VOICE_ANSWER_SETTLE_MS);
		s.setVoiceBusy(true);
		s.setVoiceTail(true);
		await s.speak("submit", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(s.applied.at(-1), { draft: {}, submit: true });
		const a = harness(open(halves), [], { noInterrupt: true });
		a.setVoiceBusy(true);
		a.setVoiceTail(true);
		await a.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(a.applied, [], "only a confidence or submit");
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
		await h.speak("wait", VOICE_LONG_SETTLE_MS);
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
		await h.speak("wait", VOICE_LONG_SETTLE_MS);
		assert.deepEqual([h.said, h.asked, h.stopHolds], [[], [], []]);
		await h.speak("wait, B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
	});
	it("a stop then an answer: marked and sent, then the lesson goes on", async () => {
		const h = harness(open(halves), [], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("stop", VOICE_LONG_SETTLE_MS);
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		assert.deepEqual(h.stopHolds, [true, false]);
	});
	it("a question the voice hands over: the hold waits for the delegation's answer", async () => {
		const h = harness(open(halves), [{ kind: "question" }], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("excuse me, what does resistance mean", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.stopHolds, [true]);
		h.ear.noteDelegationAnswered();
		assert.deepEqual(h.stopHolds, [true, false]);
	});
});

describe("a delegation with a question open: held, never taking the learner's words (the owner's decision)", () => {
	const dontKnow: EarReading = { kind: "answer", options: [], dontKnow: true, confidence: null, thinking: null };
	const closedWhy = (h: { ends: Array<HeldDelegationEnd> }) => h.ends.map((e) => (e.kind === "closed" ? `closed:${e.why}` : `tutor:${e.text}`));
	/** Speaks the first half of an utterance, lets a delegation arrive mid-utterance, then the rest, and lets it settle. */
	const midUtterance = async (h: ReturnType<typeof harness>, first: string, rest: string, settle = VOICE_LONG_SETTLE_MS) => {
		h.ear.hear(first, 0);
		await h.advance(500);
		assert.equal(h.delegate(), true, "held");
		await h.advance(300);
		h.ear.hear(rest, 0);
		await h.advance(settle);
	};

	it("mid-utterance: the words aren't cut; they finish by their settle, the interpreter reads them, \"I don't know\" is sent; closed, no Tutor", async () => {
		const h = harness(open(), [dontKnow]);
		h.ear.hear("I really have no idea", 0);
		await h.advance(500);
		h.delegate();
		assert.equal(h.asked.length, 0, "not cut: nothing read yet");
		await h.advance(300);
		h.ear.hear(" about this one", 0);
		await h.advance(VOICE_ANSWER_SETTLE_MS);
		assert.equal(h.asked.length, 0, "still collecting until the long settle");
		await h.advance(VOICE_LONG_SETTLE_MS - VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(h.asked.map((a) => [a.text, a.mode]), [["I really have no idea about this one", "answer"]], "one utterance, whole");
		assert.deepEqual(h.applied, [{ draft: { dontKnow: true }, submit: true }]);
		assert.deepEqual(closedWhy(h), ["closed:dont-know"]);
		await h.advance(DELEGATION_WAIT_MS + 1000);
		assert.deepEqual(h.tutor, [], "no side question");
		// The words handled exactly as with no delegation.
		const k = harness(open(), [dontKnow]);
		k.ear.hear("I really have no idea", 0);
		await k.advance(800);
		k.ear.hear(" about this one", 0);
		await k.advance(VOICE_LONG_SETTLE_MS);
		assert.deepEqual([k.asked.map((a) => a.text), k.applied, k.said, k.box], [h.asked.map((a) => a.text), h.applied, h.said, h.box]);
	});

	it("thinking: the words stay in the box, silent, closed; the model failing: the same; unclear: the ask-back is said, and the close went first", async () => {
		const t = harness(open(), [thinking]);
		await midUtterance(t, "so a longer wire", " means more atoms");
		assert.equal(t.box, "so a longer wire means more atoms");
		assert.deepEqual([t.said, t.applied, t.tutor], [[], [], []]);
		assert.deepEqual(closedWhy(t), ["closed:thinking"]);
		const f = harness(open(), [fail("model_failed")]);
		await midUtterance(f, "hmm let me think about", " the wire");
		assert.equal(f.box, "hmm let me think about the wire");
		assert.deepEqual([f.said, f.applied, f.tutor], [[], [], []]);
		assert.deepEqual(closedWhy(f), ["closed:failed"]);
		const u = harness(open(), [UNCLEAR]);
		await midUtterance(u, "the one", " about it maybe");
		assert.deepEqual(u.said, [ASK_BACK_NOTE], "the ask-back as today");
		assert.deepEqual(closedWhy(u), ["closed:unclear"]);
		assert.equal(u.ends[0]!.saidBefore, 0, "the delegation was closed before the ask-back was said");
		await u.advance(DELEGATION_WAIT_MS + 1000);
		assert.deepEqual(u.tutor, []);
	});

	it("a fixed-rule answer with a delegation 300 ms later: sent, the delegation closed, no side question", async () => {
		const h = harness(open());
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		await h.advance(300);
		h.delegate();
		assert.deepEqual(h.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		assert.deepEqual(closedWhy(h), ["closed:done"]);
		await h.advance(DELEGATION_WAIT_MS + 1000);
		assert.deepEqual(h.tutor, []);
		// Mid-utterance, the rule takes it at its 1-second settle and the delegation closes by the rule's name.
		const k = harness(open());
		await midUtterance(k, "B,", " 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(k.applied, [{ draft: { options: [1], confidence: 90 }, submit: true }]);
		assert.deepEqual(closedWhy(k), ["closed:answer"]);
	});

	it("a question for the tutor with a delegation held: exactly one Tutor question with the words, out of the box; also when the delegation comes 2 s after the reading", async () => {
		const h = harness(open(), [{ kind: "question" }]);
		await midUtterance(h, "what does resistance", " actually mean");
		assert.deepEqual(closedWhy(h), ["tutor:what does resistance actually mean"]);
		assert.equal(h.box, "");
		await h.advance(DELEGATION_WAIT_MS + 1000);
		assert.deepEqual(h.tutor, [], "the page doesn't ask it again");
		const k = harness(open(), [{ kind: "question" }]);
		await k.speak("what does resistance actually mean", VOICE_LONG_SETTLE_MS);
		await k.advance(2000);
		k.delegate();
		assert.deepEqual(closedWhy(k), ["tutor:what does resistance actually mean"]);
		await k.advance(DELEGATION_WAIT_MS);
		assert.deepEqual(k.tutor, []);
		assert.equal(k.box, "");
	});

	it("words to the voice that the voice handed over are asked of the Tutor, bound to the delegation", async () => {
		const h = harness(open(), [{ kind: "to-voice" }]);
		await midUtterance(h, "can you say", " that again");
		assert.deepEqual(closedWhy(h), ["tutor:can you say that again"]);
		assert.equal(h.box, "");
	});

	it("no utterance in the last 15 s or the next 4 s: closed silently; one beginning within 4 s is the one it waits for", async () => {
		const h = harness(open(), [thinking]);
		await h.speak("so a longer wire", VOICE_LONG_SETTLE_MS);
		await h.advance(DELEGATION_UTTERANCE_MS + 1);
		h.delegate();
		await h.advance(DELEGATION_WAIT_MS - 1);
		assert.equal(h.ends.length, 0);
		await h.advance(1);
		assert.deepEqual(closedWhy(h), ["closed:none"]);
		const k = harness(open(), [{ kind: "question" }]);
		k.delegate();
		await k.advance(DELEGATION_WAIT_MS - 500);
		await k.speak("what is a volt", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(closedWhy(k), ["tutor:what is a volt"]);
	});

	it("two delegations for one utterance: one is answered, the other closed", async () => {
		const h = harness(open(), [{ kind: "question" }]);
		h.ear.hear("what does resistance", 0);
		await h.advance(500);
		h.delegate();
		h.delegate();
		await h.advance(300);
		h.ear.hear(" actually mean", 0);
		await h.advance(VOICE_LONG_SETTLE_MS);
		assert.deepEqual(h.ends.map((e) => [e.d, e.kind === "closed" ? e.why : "tutor"]), [[2, "duplicate"], [1, "tutor"]]);
		await h.advance(DELEGATION_WAIT_MS + 1000);
		assert.deepEqual(h.tutor, [], "one Tutor question");
	});

	it("a held delegation whose utterance never resolves is closed after 30 seconds", async () => {
		const h = harness(open(), [() => new Promise<VoiceInterpretation>(() => {})]);
		await h.speak("hmm the wire", VOICE_LONG_SETTLE_MS);
		h.delegate();
		await h.advance(DELEGATION_HOLD_MAX_MS - 1);
		assert.equal(h.ends.length, 0);
		await h.advance(1);
		assert.deepEqual(closedWhy(h), ["closed:timeout"]);
	});

	it("superseded: joined onto a newer utterance, the delegation follows it; replaced by a rule-taken answer, it closes", async () => {
		const h = harness(open(), [() => new Promise<VoiceInterpretation>(() => {}), { kind: "question" }]);
		await h.speak("why does", VOICE_LONG_SETTLE_MS);
		h.delegate();
		await h.speak("it get warmer", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(closedWhy(h), ["tutor:why does it get warmer"], "the joined words");
		const k = harness(open(), [() => new Promise<VoiceInterpretation>(() => {})]);
		await k.speak("the one where it", VOICE_LONG_SETTLE_MS);
		k.delegate();
		await k.speak("C, 50 percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(closedWhy(k), ["closed:superseded"]);
		assert.deepEqual(k.applied, [{ draft: { options: [2], confidence: 50 }, submit: true }]);
	});

	it("dropped words close it: the voice's own echo, and \"Don't interrupt\" letting them go", async () => {
		const h = harness(open());
		h.setVoice("Why does a longer wire have more resistance? A: The current speeds up. B: More collisions.");
		await midUtterance(h, "Why does a longer wire", " have more resistance?");
		assert.deepEqual(closedWhy(h), ["closed:echo"]);
		const k = harness(open(), [], { noInterrupt: true });
		k.setVoiceBusy(true);
		await midUtterance(k, "someone talking", " in the room");
		assert.deepEqual(closedWhy(k), ["closed:no-interrupt"]);
		assert.deepEqual([k.asked, k.applied, k.said], [[], [], []]);
	});

	it("a question answered in words: not cut, the words stay in Your answer, closed silently; a question reading goes to the Tutor", async () => {
		const h = harness(open(explain), [thinking]);
		await midUtterance(h, "resistance is how much", " a material opposes current");
		assert.equal(h.box, "resistance is how much a material opposes current");
		assert.deepEqual([h.said, h.applied], [[], []]);
		assert.deepEqual(closedWhy(h), ["closed:thinking"]);
		const k = harness(open(explain), [{ kind: "question" }]);
		await midUtterance(k, "what is", " current exactly");
		assert.deepEqual(closedWhy(k), ["tutor:what is current exactly"]);
		assert.equal(k.box, "");
	});

	it("no question open: nothing is held, and the claim takes the words under way as before", async () => {
		const h = harness({ kind: "idle" }, [{ kind: "message", text: "x" }]);
		h.ear.hear("why is that", 0);
		assert.equal(h.delegate(), false, "not held");
		assert.equal(await h.ear.claimForDelegation(), "why is that");
		await h.advance(VOICE_LONG_SETTLE_MS);
		assert.deepEqual([h.asked, h.messages, h.ends], [[], [], []]);
	});
});

// FORK (voice debug): temporary, to be removed once voice works on the owner's server.
describe("the ear's trace (the hidden readout's events): what it did, never what was said", () => {
	const MARK = "zebramarker";
	const traced = (start: EarContext, replies: Reply[] = [], options: { noInterrupt?: boolean; stays?: boolean } = {}) => {
		const events: VoiceTrace[] = [];
		const h = harness(start, replies, { ...options, trace: (e) => events.push(e) });
		return { h, events, kinds: (n?: number) => events.filter((e) => n === undefined || e.n === n).map((e) => e.t) };
	};
	/** The events as `t:what` for a short, readable comparison. */
	const brief = (events: VoiceTrace[]) => events.map((e) => {
		switch (e.t) {
			case "heard": return `heard:${e.settle}:${e.mode}`;
			case "dropped": return `dropped:${e.why}`;
			case "rule": return `rule:${e.rule}:${(e.letters ?? []).join("")}:${e.confidence ?? ""}`;
			case "box": return `box:${e.op}`;
			case "asked": return `asked:${e.mode}`;
			case "reading": return `reading:${e.kind}`;
			case "net": return `net:${e.net}:${e.result}`;
			case "did": return `did:${e.did}${e.detail ? `:${e.detail}` : ""}${e.note ? `:${e.note}` : ""}`;
			case "send": return `send:${e.step}`;
			case "dlg": return `dlg:${e.d}:${e.step}${e.to ? `:${e.to}` : ""}${e.why ? `:${e.why}` : ""}`;
		}
	});

	it("a rule-taken answer: heard (1 s), the rule, what it did, then the send's steps; no model asked", async () => {
		const { h, events } = traced(open());
		await h.speak("B, ninety percent", VOICE_ANSWER_SETTLE_MS);
		assert.deepEqual(brief(events), ["heard:1s:answer", "rule:answer:B:90", "did:sent:B 90", "send:try", "send:sent", "send:left"]);
		const heard = events[0]! as Extract<VoiceTrace, { t: "heard" }>;
		assert.equal(heard.words, 3);
		assert.equal(heard.chars, "B, ninety percent".length);
		assert.ok(events.every((e) => e.n === heard.n), "one utterance number");
	});

	it("a sentence the model reads as an answer with a confidence: box +, asked, reading, box -, did sent", async () => {
		const { h, events } = traced(open(), [{ kind: "answer", options: [1], confidence: 90, thinking: null }]);
		await h.speak(`it is more collisions I think around ninety ${MARK}`, VOICE_LONG_SETTLE_MS);
		assert.deepEqual(brief(events), ["heard:2s:answer", "box:+", "asked:answer", "reading:answer", "box:-", "did:sent:B 90", "send:try", "send:sent", "send:left"]);
		const reading = events.find((e) => e.t === "reading")! as Extract<VoiceTrace, { t: "reading" }>;
		assert.deepEqual(reading.letters, ["B"]);
		assert.equal(reading.confidence, 90);
		assert.equal(reading.reason, false);
	});

	it("a model failure in answer mode: the words stay in the box, the nets find nothing, the ear is silent", async () => {
		const { h, events } = traced(open(), [fail("model_failed")]);
		await h.speak(`hmm let me think about the wire ${MARK}`, VOICE_LONG_SETTLE_MS);
		assert.deepEqual(brief(events), ["heard:2s:answer", "box:+", "asked:answer", "reading:unclear", "net:choice:null", "did:silent"]);
		const reading = events.find((e) => e.t === "reading")! as Extract<VoiceTrace, { t: "reading" }>;
		assert.equal(reading.failure, "model_failed");
	});

	it("a request the page dropped (a 409): the reading says none, and the drop says refused", async () => {
		const { h, events } = traced(open(), [null]);
		await h.speak(`the second thing ${MARK} maybe`, VOICE_LONG_SETTLE_MS);
		assert.deepEqual(brief(events), ["heard:2s:answer", "box:+", "asked:answer", "reading:none", "dropped:refused"]);
	});

	it("the page's own report (status, code, how long, the server's diag) is passed through untouched", async () => {
		const diag = [{ by: "openai:gpt-6-luna", what: "timeout after 6 s", ms: 6002 }, { by: "chatgpt:gpt-6.2-astra", what: "no key", ms: 2 }];
		const events: VoiceTrace[] = [];
		const h = harness(open(), [fail("no_key")], { trace: (e) => events.push(e), report: { status: 503, code: "no_key", ms: 6031, diag } });
		await h.speak(`some words ${MARK} here`, VOICE_LONG_SETTLE_MS);
		const event = events.find((e) => e.t === "reading")! as Extract<VoiceTrace, { t: "reading" }>;
		assert.equal(event.status, 503);
		assert.equal(event.code, "no_key");
		assert.equal(event.ms, 6031);
		assert.deepEqual(event.diag, diag);
		assert.equal(event.failure, "no_key");
		// What a page-side failure with no answer reports.
		const other: VoiceTrace[] = [];
		const g = harness(open(), [fail("timeout")], { trace: (e) => other.push(e), report: { how: "page timeout", ms: 25_000 } });
		await g.speak("some other words here", VOICE_LONG_SETTLE_MS);
		const late = other.find((e) => e.t === "reading")! as Extract<VoiceTrace, { t: "reading" }>;
		assert.equal(late.how, "page timeout");
		assert.equal(late.status, undefined);
	});

	it("a superseded utterance: the older reading is dropped as superseded", async () => {
		let release: (v: VoiceInterpretation) => void = () => {};
		const slow = () => new Promise<VoiceInterpretation>((r) => { release = r; });
		const { h, events } = traced(open(), [slow]);
		await h.speak("the one where it gets warmer", VOICE_LONG_SETTLE_MS);
		await h.speak("C, 50 percent", VOICE_ANSWER_SETTLE_MS);
		release({ kind: "answer", options: [0], confidence: 90, thinking: null });
		await h.advance(0);
		const first = brief(events.filter((e) => e.n === 1));
		assert.ok(first.includes("asked:answer") && first.includes("dropped:superseded"), first.join(","));
		const second = brief(events.filter((e) => e.n === 2));
		assert.deepEqual(second.slice(0, 2), ["heard:1s:answer", "rule:answer:C:50"]);
	});

	it("a don't-interrupt discard, and a stop phrase alone", async () => {
		const { h, events } = traced(open(), [], { noInterrupt: true });
		h.setVoiceBusy(true);
		await h.speak("blah blah blah something loud", VOICE_LONG_SETTLE_MS);
		await h.speak("wait", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(brief(events.filter((e) => e.t === "dropped")), ["dropped:no-interrupt", "dropped:stop-phrase"]);
	});

	it("the voice's own echo is dropped as echo", async () => {
		const { h, events } = traced({ kind: "idle" });
		h.setVoice("Exactly: more length means more collisions. The same holds for the area.");
		await h.speak("more length means more collisions the same holds", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(brief(events), ["heard:2s:idle", "dropped:echo"]);
	});

	it("a send the box refuses, then sends: try, refused, again, sent, left", async () => {
		const { h, events } = traced(open());
		h.setDockAble(false);
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		await h.advance(1200);
		h.setDockAble(true);
		await h.advance(600);
		const steps = events.filter((e) => e.t === "send").map((e) => (e as Extract<VoiceTrace, { t: "send" }>).step);
		assert.deepEqual(steps.slice(0, 2), ["try", "refused"]);
		assert.deepEqual(steps.slice(-3), ["again", "sent", "left"]);
	});

	it("a note for the voice is named by its constant, with a marked answer", async () => {
		const { h, events } = traced(open());
		await h.speak("B", VOICE_ANSWER_SETTLE_MS);
		assert.ok(brief(events).includes("did:marked:B:ASK_CONFIDENCE_NOTE"), brief(events).join(","));
		assert.deepEqual(h.said, [ASK_CONFIDENCE_NOTE]);
	});

	it("a thinking-aloud reading ends in silence; a reading with no answer asks back, by name", async () => {
		const a = traced(open(), [thinking]);
		await a.h.speak(`so the wire ${MARK}`, VOICE_LONG_SETTLE_MS);
		assert.equal(brief(a.events).at(-1), "did:silent");
		const b = traced(open(), [{ kind: "unclear" }]);
		await b.h.speak(`the one the one ${MARK}`, VOICE_LONG_SETTLE_MS);
		assert.equal(brief(b.events).at(-1), "did:said:ASK_BACK_NOTE");
		assert.deepEqual(b.h.said, [ASK_BACK_NOTE]);
	});

	it("no event ever holds the words that were spoken", async () => {
		const all: VoiceTrace[] = [];
		const run = async (start: EarContext, replies: Reply[], speak: string[], options: { noInterrupt?: boolean } = {}) => {
			const h = harness(start, replies, { ...options, trace: (e) => all.push(e) });
			for (const text of speak) await h.speak(`${text} ${MARK}`, VOICE_LONG_SETTLE_MS);
			await h.advance(DELEGATION_WAIT_MS + 1000);
		};
		await run(open(), [{ kind: "answer", options: [1], confidence: null, thinking: `${MARK} because` }, fail("timeout"), { kind: "question" }, thinking], ["I would go with B", "something else entirely", "why is that so", "hm"]);
		await run(open(explain), [{ kind: "submit" }], ["a long explanation of the wire", "and now submit it"]);
		await run({ kind: "idle" }, [{ kind: "message", text: `${MARK} go on` }], ["go on please"]);
		assert.ok(all.length > 10, "a good many events were scanned");
		assert.ok(!JSON.stringify(all).toLowerCase().includes(MARK), "no marker in any event");
		for (const word of ["wire", "explanation", "entirely"]) assert.ok(!JSON.stringify(all).includes(word), word);
	});

	it("without a trace the ear behaves as before (the same asks and sends)", async () => {
		const a = harness(open(), [{ kind: "answer", options: [1], confidence: 90, thinking: null }]);
		const b = traced(open(), [{ kind: "answer", options: [1], confidence: 90, thinking: null }]);
		await a.speak("it is more collisions I think", VOICE_LONG_SETTLE_MS);
		await b.h.speak("it is more collisions I think", VOICE_LONG_SETTLE_MS);
		assert.deepEqual(a.applied, b.h.applied);
		assert.deepEqual(a.said, b.h.said);
		assert.equal(a.box, b.h.box);
	});

	it("a held delegation's life: held on the utterance under way, bound to its number, closed with why; a question goes to the Tutor", async () => {
		const { h, events } = traced(open(), [thinking]);
		h.ear.hear(`so the wire ${MARK}`, 0);
		await h.advance(300);
		h.delegate();
		await h.advance(VOICE_LONG_SETTLE_MS);
		assert.deepEqual(brief(events), ["dlg:1:held:now", "heard:2s:answer", "dlg:1:bound", "box:+", "asked:answer", "reading:thinking", "dlg:1:closed:thinking", "did:silent"]);
		assert.ok(!brief(events).some((e) => e.startsWith("heard:claim")), "with a question open nothing is cut by a claim");
		const q = traced(open(), [{ kind: "question" }]);
		await q.h.speak(`what is ${MARK}`, VOICE_LONG_SETTLE_MS);
		q.h.delegate();
		assert.deepEqual(brief(q.events).slice(-2), ["dlg:1:held:last", "dlg:1:tutor"]);
		assert.ok(!JSON.stringify([...events, ...q.events]).includes(MARK), "no words");
		const idle = traced({ kind: "idle" });
		idle.h.delegate();
		assert.deepEqual(brief(idle.events), ["dlg:1:claim"]);
	});

	it("a trace that throws never disturbs the ear", async () => {
		const h = harness(open(), [], { trace: () => { throw new Error("boom"); } });
		await h.speak("B, 90 percent", VOICE_ANSWER_SETTLE_MS);
		assert.equal(sends(h), 1);
	});
});
