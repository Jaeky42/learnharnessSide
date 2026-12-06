/**
 * The "Don't interrupt" mode (voice plan, decision 21): the stop phrases
 * (src/core/voice/no-interrupt.ts), the two notes to the voice word for word
 * and when the call sends them (components/voice/lesson-call.ts), and the
 * pacer holding for a stop phrase and resuming once.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findStopPhrase, NO_INTERRUPT_OFF_NOTE, NO_INTERRUPT_ON_NOTE, VOICE_NO_INTERRUPT_LABEL, VOICE_STOP_PHRASES, type VoiceOutgoing } from "../src/core/index.ts";
import { voiceCallHarness } from "./helpers/voice-call-fakes.ts";

describe("the stop phrases", () => {
	it("the approved list", () => {
		assert.deepEqual([...VOICE_STOP_PHRASES], ["stop", "wait", "hold on", "pause", "one moment", "excuse me"]);
		assert.equal(VOICE_NO_INTERRUPT_LABEL, "Don't interrupt");
	});
	it("whole words, any case, anywhere, with punctuation; the rest of the words kept", () => {
		const rows: Array<[string, boolean, string]> = [
			["stop", true, ""], ["Stop.", true, ""], ["STOP!", true, ""], ["wait", true, ""], ["oh wait", true, "oh"], ["Hold on a second", true, "a second"],
			["hold  on", true, ""], ["stop, why is that", true, "why is that"], ["Pause.", true, ""], ["one moment please", true, "please"], ["Excuse me, what is a volt?", true, "what is a volt?"],
			["hold on, why does it double?", true, "why does it double?"], ["B, wait, C", true, "B, C"],
			["stopped", false, "stopped"], ["waiting", false, "waiting"], ["paused", false, "paused"], ["waiter", false, "waiter"], ["pausing", false, "pausing"],
			["hold", false, "hold"], ["one", false, "one"], ["excuse", false, "excuse"], ["nonstop", false, "nonstop"], ["", false, ""], ["B, 90 percent", false, "B, 90 percent"],
		];
		for (const [text, found, rest] of rows) assert.deepEqual(findStopPhrase(text), { found, rest }, text);
	});
});

describe("what the voice is told", () => {
	it("the two notes, word for word", () => {
		assert.equal(NO_INTERRUPT_ON_NOTE, "From now on, keep speaking through background noise and other people's voices. Do not stop or react when you hear speech while you are talking, unless the learner says one of these: \"stop\", \"wait\", \"hold on\", \"pause\", \"one moment\", \"excuse me\". When you hear one of them, stop at once and listen.");
		assert.equal(NO_INTERRUPT_OFF_NOTE, "From now on, stop and listen whenever the learner speaks, as before.");
	});
	const instructions = (h: ReturnType<typeof voiceCallHarness>) => h.sentOf("session.instructions.append").map((e) => [e.content, e.delegation_id]);
	it("on at the start: right after the session starts, before the first hand-over", async () => {
		const h = voiceCallHarness();
		h.call.handOver([{ event: "commentary", content: "first piece", what: "say", step: 0 } as VoiceOutgoing]);
		h.call.setNoInterrupt(true);
		await h.goLive();
		const sent = h.channel.sent.filter((e) => e.type === "session.instructions.append" || e.type === "session.commentary.append").map((e) => e.type);
		assert.deepEqual(sent, ["session.instructions.append", "session.commentary.append"]);
		assert.deepEqual(instructions(h), [[NO_INTERRUPT_ON_NOTE, null]]);
	});
	it("on and off during a call, never a restart; never anything when the mode was never used", async () => {
		const quiet = voiceCallHarness();
		await quiet.goLive();
		quiet.call.setNoInterrupt(false);
		assert.deepEqual(instructions(quiet), [], "never used: nothing");
		const h = voiceCallHarness();
		await h.goLive();
		const offers = h.requests.filter((r) => r.url.endsWith("/session")).length;
		h.call.setNoInterrupt(true);
		h.call.setNoInterrupt(true);
		h.call.setNoInterrupt(false);
		assert.deepEqual(instructions(h), [[NO_INTERRUPT_ON_NOTE, null], [NO_INTERRUPT_OFF_NOTE, null]]);
		assert.equal(h.requests.filter((r) => r.url.endsWith("/session")).length, offers, "the call isn't restarted");
		assert.equal(h.call.getState().phase, "live");
	});
	it("the pacer holds for a stop phrase and resumes", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.call.setStopHeld(true);
		h.call.handOver([{ event: "commentary", content: "held piece", what: "say", step: 0 } as VoiceOutgoing]);
		h.advance(20_000);
		assert.ok(!h.sentOf("session.commentary.append").some((e) => e.content === "held piece"));
		h.call.setStopHeld(false);
		h.advance(300);
		assert.ok(h.sentOf("session.commentary.append").some((e) => e.content === "held piece"));
	});
});
