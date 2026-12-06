/**
 * FORK (voice debug): temporary, to be removed once voice works on the owner's server.
 * The voice view's hidden readout (components/voice/voice-debug.ts): one line
 * for each kind of event, the three-taps rule, the kept events, and the
 * server's diag read defensively. The view's own behaviour is in
 * tests/voice-view-ui.test.tsx; the ear's events in tests/voice-ear.test.ts.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	formatVoiceDebugHeader,
	formatVoiceTrace,
	noteDebugTap,
	readDiag,
	VOICE_DEBUG_TAP_WINDOW_MS,
	VOICE_TRACE_KEEP,
	VoiceTraceLog,
} from "../components/voice/voice-debug.ts";
import type { VoiceTrace } from "../components/voice/voice-ear.ts";

describe("formatVoiceTrace: one compact line for each kind of event", () => {
	const cases: Array<[VoiceTrace, string]> = [
		[{ t: "heard", n: 4, words: 9, chars: 52, settle: "2s", mode: "answer" }, "#4 heard 9w 2s answer"],
		[{ t: "heard", n: 5, words: 1, chars: 1, settle: "1s", mode: "confidence" }, "#5 heard 1w 1s confidence"],
		[{ t: "heard", n: 6, words: 3, chars: 14, settle: "claim", mode: "idle" }, "#6 heard 3w claim idle"],
		[{ t: "dropped", n: 3, why: "echo" }, "#3 dropped echo"],
		[{ t: "dropped", n: 3, why: "no-interrupt" }, "#3 dropped no-interrupt"],
		[{ t: "rule", n: 5, rule: "answer", letters: ["B"] }, "#5 rule answer B"],
		[{ t: "rule", n: 5, rule: "answer", letters: ["B", "D"], confidence: 90 }, "#5 rule answer BD 90"],
		[{ t: "rule", n: 5, rule: "confidence", confidence: 70 }, "#5 rule confidence 70"],
		[{ t: "rule", n: 5, rule: "submit" }, "#5 rule submit"],
		[{ t: "rule", n: 5, rule: "dont-know", letters: [] }, "#5 rule dont-know"],
		[{ t: "box", n: 4, op: "+" }, "#4 box +"],
		[{ t: "box", n: 4, op: "-" }, "#4 box -"],
		[{ t: "box", n: 4, op: "none" }, "#4 box none"],
		[{ t: "asked", n: 4, mode: "answer" }, "#4 asked answer"],
		[{ t: "asked", n: 4, mode: "confidence" }, "#4 asked confidence"],
		[
			{ t: "reading", n: 4, kind: "unclear", ms: 6031, reason: false, status: 503, code: "no_key", failure: "no_key", diag: [{ by: "openai:gpt-6-luna", what: "timeout after 6 s", ms: 6002 }, { by: "chatgpt:gpt-6.2-astra", what: "no key", ms: 2 }] },
			"#4 reading 503 no_key 6031ms | openai:gpt-6-luna timeout after 6 s 6002ms > chatgpt:gpt-6.2-astra no key 2ms",
		],
		[{ t: "reading", n: 5, kind: "answer", ms: 1203, reason: true, status: 200, letters: ["B"], confidence: 90, diag: [{ by: "openai:gpt-6-luna", what: "ok", ms: 1100 }] }, "#5 reading 200 answer B 90 +reason 1203ms | openai:gpt-6-luna ok 1100ms"],
		[{ t: "reading", n: 6, kind: "unclear", ms: 25000, reason: false, how: "page timeout", failure: "timeout" }, "#6 reading page timeout unclear timeout 25000ms"],
		[{ t: "reading", n: 7, kind: "none", ms: 12, reason: false, status: 409, code: "question_changed" }, "#7 reading 409 question_changed 12ms"],
		[{ t: "reading", n: 8, kind: "unclear", ms: 900, reason: false, status: 200, unread: true }, "#8 reading 200 unclear unread 900ms"],
		[{ t: "reading", n: 9, kind: "none", ms: 3, reason: false, how: "aborted" }, "#9 reading aborted none 3ms"],
		[{ t: "net", n: 5, net: "choice", result: "B" }, "#5 net choice B"],
		[{ t: "net", n: 5, net: "confidence", result: null }, "#5 net confidence -"],
		[{ t: "net", n: 5, net: "confidence", result: 50 }, "#5 net confidence 50"],
		[{ t: "did", n: 4, did: "silent" }, "#4 did silent"],
		[{ t: "did", n: 5, did: "marked", detail: "B", note: "ASK_CONFIDENCE_NOTE" }, "#5 did marked B, ASK_CONFIDENCE_NOTE"],
		[{ t: "did", n: 5, did: "said", note: "ASK_BACK_NOTE" }, "#5 did said ASK_BACK_NOTE"],
		[{ t: "did", n: 5, did: "sent", detail: "B 90" }, "#5 did sent B 90"],
		[{ t: "did", n: 5, did: "bar", detail: "tapped" }, "#5 did bar tapped"],
		[{ t: "did", n: 5, did: "tutor" }, "#5 did tutor"],
		[{ t: "did", n: 5, did: "message" }, "#5 did message"],
		[{ t: "send", n: 5, step: "try" }, "#5 send try"],
		[{ t: "send", n: 5, step: "refused" }, "#5 send refused"],
		[{ t: "send", n: 5, step: "gave-up" }, "#5 send gave-up"],
		// A delegation's life: its own number first, then the utterance it is bound to.
		[{ t: "dlg", n: 0, d: 2, step: "claim" }, "dlg #2 claim"],
		[{ t: "dlg", n: 8, d: 3, step: "held", to: "last" }, "dlg #3 held ->#8"],
		[{ t: "dlg", n: 0, d: 3, step: "held", to: "now" }, "dlg #3 held ->now"],
		[{ t: "dlg", n: 0, d: 3, step: "held", to: "next" }, "dlg #3 held ->next"],
		[{ t: "dlg", n: 8, d: 3, step: "bound" }, "dlg #3 ->#8"],
		[{ t: "dlg", n: 8, d: 3, step: "tutor" }, "dlg #3 tutor"],
		[{ t: "dlg", n: 8, d: 3, step: "closed", why: "answer" }, "dlg #3 closed (answer)"],
		[{ t: "dlg", n: 0, d: 4, step: "closed", why: "none" }, "dlg #4 closed (none)"],
	];
	for (const [event, line] of cases) it(`${event.t}: ${line}`, () => assert.equal(formatVoiceTrace(event), line));

	it("every kind of event has a case above", () => {
		const kinds = new Set(cases.map(([e]) => e.t));
		for (const kind of ["heard", "dropped", "rule", "box", "asked", "reading", "net", "did", "send"]) assert.ok(kinds.has(kind as VoiceTrace["t"]), kind);
	});

	it("the header: the call's state in one line, no words", () => {
		assert.equal(formatVoiceDebugHeader({ phase: "live", model: "gpt-live-1.1", voice: "marin", noInterrupt: true, question: "quiz" }), "live gpt-live-1.1 marin ni:on q:quiz");
		assert.equal(formatVoiceDebugHeader({ phase: "connecting", model: "gpt-live-1", voice: "cedar", noInterrupt: false, question: "none" }), "connecting gpt-live-1 cedar ni:off q:none");
	});
});

describe("three taps within 1.5 seconds", () => {
	it("three quick taps fire, and the count starts again", () => {
		let state = noteDebugTap([], 0);
		assert.equal(state.fire, false);
		state = noteDebugTap(state.taps, 400);
		assert.equal(state.fire, false);
		state = noteDebugTap(state.taps, 900);
		assert.equal(state.fire, true);
		assert.deepEqual(state.taps, []);
		state = noteDebugTap(state.taps, 1000);
		assert.equal(state.fire, false, "the fourth tap is the first of the next three");
	});
	it("two taps, or three spread over more than the window, do nothing", () => {
		let state = noteDebugTap([], 0);
		state = noteDebugTap(state.taps, 100);
		assert.equal(state.fire, false);
		let slow = noteDebugTap([], 0);
		slow = noteDebugTap(slow.taps, 800);
		slow = noteDebugTap(slow.taps, 1600);
		assert.equal(slow.fire, false);
		assert.equal(VOICE_DEBUG_TAP_WINDOW_MS, 1500);
	});
	it("three taps exactly at the window fire; a tap long after the others starts afresh", () => {
		assert.equal(noteDebugTap([0, 700], 1500).fire, true);
		assert.equal(noteDebugTap([0, 700], 1501).fire, false);
		assert.deepEqual(noteDebugTap([0, 100], 10_000).taps, [10_000]);
	});
});

describe("the kept events", () => {
	it("the last 60, in memory; a listener hears each; the snapshot changes at each push", () => {
		const log = new VoiceTraceLog();
		let heard = 0;
		const off = log.subscribe(() => { heard++; });
		const first = log.snapshot();
		for (let n = 1; n <= VOICE_TRACE_KEEP + 15; n++) log.push({ t: "box", n, op: "+" });
		assert.equal(heard, VOICE_TRACE_KEEP + 15);
		const kept = log.snapshot();
		assert.equal(kept.length, VOICE_TRACE_KEEP);
		assert.equal(kept[0]!.n, 16);
		assert.equal(kept.at(-1)!.n, VOICE_TRACE_KEEP + 15);
		assert.notEqual(kept, first);
		assert.equal(log.snapshot(), kept, "stable between pushes");
		off();
		log.push({ t: "box", n: 999, op: "-" });
		assert.equal(heard, VOICE_TRACE_KEEP + 15, "unsubscribed");
	});
});

describe("the server's diag, read defensively", () => {
	it("passes a well-formed diag through, at most 3 steps", () => {
		const steps = [{ by: "a:b", what: "ok", ms: 5 }, { by: "c:d", what: "unclear", ms: 6 }, { by: "e:f", what: "no key", ms: 7 }, { by: "g:h", what: "extra", ms: 8 }];
		assert.deepEqual(readDiag(steps), steps.slice(0, 3));
	});
	it("anything else is nothing", () => {
		for (const bad of [undefined, null, "diag", 7, {}, [], [{}], [{ by: 1, what: "x", ms: 1 }], [{ by: "a", what: "x" }]]) assert.equal(readDiag(bad), undefined);
		assert.deepEqual(readDiag([{ by: "a", what: "x", ms: 1.6 }, { nope: true }]), [{ by: "a", what: "x", ms: 2 }]);
	});
});
