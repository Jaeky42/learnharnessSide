/**
 * The voice view's call engine (components/voice/lesson-call.ts; voice plan,
 * Phase 1), with scripted stand-ins for the microphone, the peer connection,
 * its data channel, the server's routes, the timers and the clock.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DELEGATION_NOT_A_QUESTION_NOTE,
	DELEGATION_NOT_YET,
	callFigure,
	EMPTY_CALL_METER,
	formatCallFigure,
	LIVE_PRICE_PER_MINUTE,
	VOICE_ALIVE_EVERY_MS,
	VOICE_ECHO_WINDOW_MS,
	VOICE_QUIET_MS,
	VOICE_FAILURE,
	VOICE_HANDOVER_QUIET_MS,
	VOICE_PAUSED_END_MS,
	VOICE_SERVER_MAX_MS,
	WAKE_NOTE,
	type VoiceOutgoing,
} from "../src/core/index.ts";
import { voiceCallHarness } from "./helpers/voice-call-fakes.ts";
import { VOICE_TAIL_GAP_MS } from "../components/voice/lesson-call.ts";

const say = (content: string, step = 0): VoiceOutgoing => ({ event: "commentary", content, step, what: "say" });

describe("a lesson call", () => {
	it("posts the offer to the lesson's route and waits for session.started before handing anything over", async () => {
		const h = voiceCallHarness({ chatId: "chat_7" });
		h.call.handOver([{ event: "thinking", content: "ctx", what: "context" }, say("one")]);
		const started = h.call.start();
		await h.flush();
		await started;
		assert.equal(h.requests[0]!.url, "/api/chats/chat_7/voice/session");
		assert.deepEqual(h.requests[0]!.body, { sdp: "v=0 offer" });
		assert.equal(h.requests[0]!.headers["x-learnharness-voice"], "1");
		h.channel.open();
		assert.equal(h.channel.sent.length, 0);
		h.channel.deliver({ type: "session.started" });
		assert.deepEqual(h.channel.sent.map((e) => [e.type, e.content]), [["session.thinking.append", "ctx"], ["session.commentary.append", "one"]]);
		assert.equal(h.channel.sent[1]!.delegation_id, null);
	});

	it("sends the learner's voice and model with the offer when it is given them, and only the offer otherwise", async () => {
		const h = voiceCallHarness();
		const started = h.call.start({ choice: { voice: "cedar", model: "gpt-live-1" } });
		await h.flush();
		await started;
		assert.deepEqual(h.requests[0]!.body, { sdp: "v=0 offer", voice: "cedar", model: "gpt-live-1" });
		const plain = voiceCallHarness();
		void plain.call.start();
		await plain.flush();
		assert.deepEqual(plain.requests[0]!.body, { sdp: "v=0 offer" });
	});

	it("starts again after it ended, with a new choice, nothing of the old call left in it", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.call.setHeld(true);
		h.tutorSays("Old words.");
		const first = h.channel;
		await h.call.end();
		assert.equal(h.call.getState().phase, "ended");
		const again = h.call.start({ choice: { voice: "ash", model: "gpt-live-1.1" }, muted: true });
		await h.flush();
		await again;
		assert.deepEqual(h.requests.filter((r) => r.url.endsWith("/session")).map((r) => r.body), [{ sdp: "v=0 offer" }, { sdp: "v=0 offer", voice: "ash", model: "gpt-live-1.1" }]);
		assert.notEqual(h.channel, first, "a new connection");
		assert.equal(h.call.getState().muted, true);
		assert.equal(h.track.enabled, false, "the microphone stays off");
		assert.deepEqual(h.call.getState().captions, []);
		h.channel.open();
		h.channel.deliver({ type: "session.started" });
		assert.equal(h.sentOf("session.input_audio.mute").length, 1, "the voice is told");
		// Held was reset: what is handed over now goes out.
		h.call.handOver([say("fresh")]);
		h.advance(VOICE_HANDOVER_QUIET_MS + 300);
		assert.deepEqual(h.sentOf("session.commentary.append").map((e) => e.content), ["fresh"]);
		assert.equal(h.call.recentVoice(), "", "the old call's words aren't taken for this one's echo");
	});

	it("paces commentaries on the voice's own words, and the board follows what was sent", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.call.handOver([say("one", 2), say("two", 3)]);
		assert.equal(h.sentOf("session.commentary.append").length, 1);
		assert.equal(h.call.getState().boardStep, 2);
		h.tutorSays("One, said.");
		h.advance(VOICE_HANDOVER_QUIET_MS + 300);
		assert.deepEqual(h.sentOf("session.commentary.append").map((e) => e.content), ["one", "two"]);
		assert.equal(h.call.getState().boardStep, 3);
		assert.deepEqual(h.call.getState().captions.map((c) => [c.speaker, c.text]), [["tutor", "One, said."]]);
	});

	it("answers a delegation at once, bound to its id, with Phase 1's sentence", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.channel.deliver({ type: "session.delegation.created", delegation: { id: "del_1", target: "client", type: "delegation" } });
		assert.deepEqual(h.sentOf("session.commentary.append").at(-1), { type: "session.commentary.append", content: DELEGATION_NOT_YET, delegation_id: "del_1" });
	});

	it("Phase 2: the learner's words go to the ear; a delegation goes to the page; held hand-overs wait; the ear's notes and a delegation's answer go at once", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		const heard: string[] = [];
		const delegated: string[] = [];
		h.call.onLearnerDelta = (delta) => heard.push(delta);
		h.call.onDelegation = (id) => delegated.push(id);
		h.channel.deliver({ type: "session.input_transcript.delta", delta: "B,", start_ms: 0, end_ms: 100 });
		h.channel.deliver({ type: "session.output_transcript.delta", delta: "Not mine.", start_ms: 100, end_ms: 200 });
		assert.deepEqual(heard, ["B,"], "the input transcript only");
		h.channel.deliver({ type: "session.delegation.created", delegation: { id: "del_2" } });
		assert.deepEqual(delegated, ["del_2"]);
		assert.ok(!h.sentOf("session.commentary.append").some((e) => e.content === DELEGATION_NOT_YET), "Phase 1's sentence isn't sent");
		h.call.answerDelegation("del_2", ["first part", "second part"]);
		assert.deepEqual(h.sentOf("session.commentary.append").slice(-2).map((e) => [e.content, e.delegation_id]), [["first part", "del_2"], ["second part", "del_2"]]);
		h.call.setHeld(true);
		h.advance(VOICE_HANDOVER_QUIET_MS + 300);
		const before = h.sentOf("session.commentary.append").length;
		h.call.handOver([say("next step")]);
		h.advance(VOICE_HANDOVER_QUIET_MS + 300);
		assert.equal(h.sentOf("session.commentary.append").length, before, "held while the words are worked out");
		h.call.say("Ask how sure.");
		assert.deepEqual(h.sentOf("session.commentary.append").at(-1), { type: "session.commentary.append", content: "Ask how sure.", delegation_id: null });
		h.call.setHeld(false);
		h.tutorSays("How sure are you?");
		h.advance(VOICE_HANDOVER_QUIET_MS + 300);
		assert.equal(h.sentOf("session.commentary.append").at(-1)!.content, "next step");
	});

	it("a mistaken hand-over is closed with silent context bound to its id, and doesn't hold the next commentary", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.call.onDelegation = () => undefined;
		h.channel.deliver({ type: "session.delegation.created", delegation: { id: "del_9" } });
		h.call.closeDelegation("del_9");
		assert.deepEqual(h.channel.sent.at(-1), { type: "session.thinking.append", content: DELEGATION_NOT_A_QUESTION_NOTE, delegation_id: "del_9" });
		assert.equal(h.sentOf("session.commentary.append").length, 0, "nothing is said for it");
		h.advance(VOICE_HANDOVER_QUIET_MS + 300);
		h.call.handOver([say("next step")]);
		assert.equal(h.sentOf("session.commentary.append").at(-1)?.content, "next step", "the pacer isn't waiting on it");
		await h.call.end();
		const before = h.channel.sent.length;
		h.call.closeDelegation("del_10");
		assert.equal(h.channel.sent.length, before, "nothing once the call is over");
	});

	it("fix round: keeps the voice's own words of the last 15 seconds, and says when it is speaking or has pieces to say", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		assert.equal(h.call.voiceBusy(), false);
		h.tutorSays("A: The current speeds up.");
		h.tutorSays(" B: More collisions.");
		assert.equal(h.call.recentVoice(), "A: The current speeds up. B: More collisions.");
		assert.equal(h.call.voiceBusy(), true, "speaking");
		h.advance(VOICE_QUIET_MS);
		assert.equal(h.call.voiceBusy(), false, "quiet for a second");
		h.call.setHeld(true);
		h.call.handOver([say("queued")]);
		assert.equal(h.call.voiceBusy(), true, "a piece still to say");
		h.call.setHeld(false);
		h.advance(VOICE_ECHO_WINDOW_MS + 1);
		assert.equal(h.call.recentVoice().includes("More collisions"), false, "older words are forgotten");
	});

	it("the voice's tail: stopped producing words, nothing queued, but spoke within a second", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		assert.equal(h.call.voiceTail(), false, "never spoke");
		h.tutorSays("That is right.");
		assert.equal(h.call.voiceTail(), false, "still producing words");
		h.advance(VOICE_TAIL_GAP_MS - 1);
		assert.equal(h.call.voiceTail(), false);
		h.advance(1);
		assert.equal(h.call.voiceTail(), true, "its tail");
		assert.equal(h.call.voiceBusy(), true, "still busy for the quiet rule");
		h.call.setHeld(true);
		h.call.handOver([say("queued")]);
		assert.equal(h.call.voiceTail(), false, "a piece still to say is not a tail");
		h.call.setHeld(false);
		h.advance(VOICE_QUIET_MS);
		assert.equal(h.call.voiceTail(), false, "quiet: no longer its tail");
	});

	it("leaving the page silences the voice and holds commentary; coming back restores it", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.call.setVisible(false);
		assert.deepEqual(h.outputMuted, [true]);
		h.call.handOver([{ event: "thinking", content: "away", what: "away" }, say("held")]);
		assert.deepEqual(h.channel.sent.map((e) => e.content), ["away"]);
		h.call.handOver([{ event: "commentary", content: "back", what: "back" }]);
		h.call.setVisible(true);
		assert.deepEqual(h.outputMuted, [true, false]);
		assert.deepEqual(h.sentOf("session.commentary.append").map((e) => e.content), ["back"]);
	});

	it("mute toggles the track and tells the session", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.call.toggleMute();
		assert.equal(h.track.enabled, false);
		assert.equal(h.call.getState().muted, true);
		h.call.toggleMute();
		assert.deepEqual(h.channel.sent.map((e) => e.type), ["session.input_audio.mute", "session.input_audio.unmute"]);
	});

	it("a paused call: Carry on wakes it; 10 minutes paused ends it", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.channel.deliver({ type: "session.paused" });
		assert.equal(h.call.getState().paused, true);
		h.call.wake();
		assert.equal(h.sentOf("session.commentary.append").at(-1)!.content, WAKE_NOTE);
		h.channel.deliver({ type: "session.resumed" });
		h.channel.deliver({ type: "session.paused" });
		h.advance(VOICE_PAUSED_END_MS - 1);
		assert.equal(h.call.getState().phase, "live");
		h.advance(1);
		await h.flush();
		assert.equal(h.call.getState().phase, "ended");
		assert.equal(h.call.getState().endedText, VOICE_FAILURE.pausedLimit);
		assert.equal(h.requests.at(-1)!.url, "/api/chats/chat_1/voice/hangup");
		assert.deepEqual(h.requests.at(-1)!.body, { sessionId: "live_1" });
	});

	it("keeps the server's lease, and stops when the server no longer knows the call", async () => {
		const h = voiceCallHarness({ alive: { status: 404, body: { code: "unknown_call" } } });
		await h.goLive();
		h.advance(VOICE_ALIVE_EVERY_MS);
		await h.flush();
		assert.equal(h.requests.filter((r) => r.url.endsWith("/alive")).length, 1);
		assert.deepEqual(h.requests.find((r) => r.url.endsWith("/alive"))!.body, { sessionId: "live_1" });
		assert.equal(h.call.getState().phase, "ended");
		assert.equal(h.call.getState().endedText, VOICE_FAILURE.callDropped);
	});

	it("the page's own 2-hour limit", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.advance(VOICE_SERVER_MAX_MS);
		await h.flush();
		assert.equal(h.call.getState().endedText, VOICE_FAILURE.timeLimit);
	});

	it("End sends session.close, lets the microphone go and hangs up; nothing more is sent", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		await h.call.end();
		assert.equal(h.channel.sent.at(-1)!.type, "session.close");
		assert.equal(h.track.stopped, true);
		assert.equal(h.peer.closed, true);
		assert.equal(h.requests.at(-1)!.url, "/api/chats/chat_1/voice/hangup");
		h.call.handOver([say("late")]);
		assert.equal(h.sentOf("session.commentary.append").length, 0);
		assert.equal(h.timers(), 0, "no timer left");
	});

	it("says why a call couldn't start", async () => {
		const noKey = voiceCallHarness({ reply: { status: 503, body: { code: "no_key" } } });
		await noKey.call.start();
		assert.equal(noKey.call.getState().endedText, VOICE_FAILURE.noKey);
		const mic = voiceCallHarness({ micRefused: true });
		await mic.call.start();
		assert.equal(mic.call.getState().endedText, VOICE_FAILURE.microphone);
		const moved = voiceCallHarness({ reply: { status: 409, body: { code: "session_held_elsewhere", error: "This session couldn't be continued here. Try again." } } });
		await moved.call.start();
		assert.equal(moved.call.getState().endedText, "This session couldn't be continued here. Try again.");
	});

	it("a call that fails once live still closes the session on the channel and hangs up", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.peer.connectionState = "failed";
		h.peer.emit("connectionstatechange");
		await h.flush();
		assert.equal(h.call.getState().phase, "failed");
		assert.equal(h.sentOf("session.close").length, 1);
		assert.equal(h.requests.at(-1)!.url, "/api/chats/chat_1/voice/hangup");
	});

	it("a page that is gone: session.close and a hangup that outlives the page", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		const seen: Array<{ url: string; keepalive?: boolean }> = [];
		const fetch = h.deps.fetch;
		h.deps.fetch = (url, init) => { seen.push({ url, keepalive: init.keepalive }); return fetch(url, init); };
		h.call.pageGone();
		assert.equal(h.sentOf("session.close").length, 1);
		assert.deepEqual(seen, [{ url: "/api/chats/chat_1/voice/hangup", keepalive: true }]);
		assert.equal(h.call.getState().phase, "ended");
		assert.equal(h.timers(), 0);
	});

	it("each utterance of the voice starts its own caption line", async () => {
		const h = voiceCallHarness();
		await h.goLive();
		h.call.handOver([say("one"), say("two")]);
		h.tutorSays("First part");
		h.tutorSays(" goes on.");
		h.advance(VOICE_HANDOVER_QUIET_MS + 300);
		h.tutorSays("Second.");
		assert.deepEqual(h.call.getState().captions.map((c) => c.text), ["First part goes on.", "Second."]);
	});
});

describe("Phase 3: the current call's time and cost", () => {
	it("the figure's format", () => {
		assert.equal(formatCallFigure({ seconds: 0, cost: 0 }), "0:00 · $0.00");
		assert.equal(formatCallFigure({ seconds: 59, cost: 0.049 }), "0:59 · $0.05");
		assert.equal(formatCallFigure({ seconds: 192, cost: 0.16 }), "3:12 · $0.16");
		assert.equal(formatCallFigure({ seconds: 3600, cost: 3 }), "1:00:00 · $3.00");
		assert.equal(formatCallFigure({ seconds: 3723, cost: 3.1 }), "1:02:03 · $3.10");
		assert.equal(formatCallFigure({ seconds: 5, cost: 0.004 }), "0:05 · <$0.01");
	});
	it("the page's clock before the service reports: active time at the active price, paused time left out", () => {
		assert.equal(callFigure(EMPTY_CALL_METER, 1000), null, "nothing before the call went live");
		const meter = { ...EMPTY_CALL_METER, liveAt: 0, pausedMs: 60_000 };
		assert.deepEqual(callFigure(meter, 180_000), { seconds: 180, cost: 2 * LIVE_PRICE_PER_MINUTE.active });
		assert.deepEqual(callFigure({ ...meter, pausedAt: 120_000 }, 180_000), { seconds: 180, cost: 1 * LIVE_PRICE_PER_MINUTE.active }, "a pause under way counts too");
		assert.deepEqual(callFigure({ ...meter, endedAt: 120_000 }, 999_999), { seconds: 120, cost: 1 * LIVE_PRICE_PER_MINUTE.active }, "the clock stops when the call ends");
	});
	it("the service's usage once it reports, with its active and paused breakdown", () => {
		const meter = { ...EMPTY_CALL_METER, liveAt: 0, usage: { seconds: 180, active_seconds: 120, paused_seconds: 60 } };
		assert.deepEqual(callFigure(meter, 999_999), { seconds: 180, cost: 2 * LIVE_PRICE_PER_MINUTE.active + 1 * LIVE_PRICE_PER_MINUTE.paused });
	});
	it("the call keeps it from session.started, takes the service's usage, counts pauses, and starts again at zero", async () => {
		const h = voiceCallHarness();
		assert.equal(h.call.getState().meter.liveAt, null);
		await h.goLive();
		const liveAt = h.call.getState().meter.liveAt!;
		h.advance(30_000);
		assert.equal(callFigure(h.call.getState().meter, liveAt + 30_000)!.seconds, 30);
		h.channel.deliver({ type: "session.paused" });
		h.advance(60_000);
		h.channel.deliver({ type: "session.resumed" });
		assert.equal(h.call.getState().meter.pausedMs, 60_000);
		h.channel.deliver({ type: "session.usage.updated", usage: { seconds: 95, active_seconds: 35, paused_seconds: 60 } });
		assert.deepEqual(h.call.getState().meter.usage, { seconds: 95, active_seconds: 35, paused_seconds: 60 });
		assert.equal(formatCallFigure(callFigure(h.call.getState().meter, 0)!), "1:35 · $0.05");
		await h.call.end();
		await h.flush();
		assert.notEqual(callFigure(h.call.getState().meter, 0), null, "the last figure stays after the call");
		const again = h.call.start();
		assert.equal(h.call.getState().meter.liveAt, null, "a call started again starts at zero");
		assert.equal(h.call.getState().meter.usage, null);
		await h.flush();
		await again;
	});
});
