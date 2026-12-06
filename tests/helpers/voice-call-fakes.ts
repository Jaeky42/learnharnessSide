/**
 * Scripted stand-ins for a voice lesson call (components/voice/lesson-call.ts):
 * the microphone, the peer connection and its data channel, the server's
 * routes, the timers and the clock. No browser, no OpenAI.
 */
import { LessonCall, type LessonCallDeps } from "../../components/voice/lesson-call.ts";

type Listener = (event: unknown) => void;

class Emitter {
	private listeners = new Map<string, Listener[]>();
	addEventListener(type: string, listener: Listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
	emit(type: string, event: unknown = {}) { for (const l of this.listeners.get(type) ?? []) l(event); }
}

export class FakeChannel extends Emitter {
	readyState = "connecting";
	sent: Array<Record<string, unknown>> = [];
	closed = false;
	constructor(public label: string) { super(); }
	send(data: string) { this.sent.push(JSON.parse(data)); }
	close() { this.closed = true; this.readyState = "closed"; }
	open() { this.readyState = "open"; this.emit("open"); }
	deliver(event: unknown) { this.emit("message", { data: typeof event === "string" ? event : JSON.stringify(event) }); }
}

class FakeTrack extends Emitter {
	kind = "audio"; readyState = "live"; muted = false; enabled = true; stopped = false;
	stop() { this.stopped = true; this.readyState = "ended"; }
}

class FakePeer extends Emitter {
	connectionState = "new"; iceConnectionState = "new"; signalingState = "stable";
	localDescription: { sdp?: string } | null = null;
	channels: FakeChannel[] = [];
	closed = false;
	createDataChannel(label: string) { const c = new FakeChannel(label); this.channels.push(c); return c; }
	addTrack() { /* the mic */ }
	async createOffer() { return { type: "offer", sdp: "v=0 offer" }; }
	async setLocalDescription(d: { sdp?: string }) { this.localDescription = d; }
	async setRemoteDescription() { /* the answer */ }
	close() { this.closed = true; this.connectionState = "closed"; }
}

export interface Reply { status: number; body: unknown }

export function voiceCallHarness(options: { chatId?: string; reply?: Reply; alive?: Reply; micRefused?: boolean } = {}) {
	let clock = 1000;
	let timers: Array<{ at: number; run: () => void; id: number }> = [];
	let nextId = 1;
	const track = new FakeTrack();
	const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
	let peer: FakePeer | null = null;
	const requests: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
	const outputMuted: boolean[] = [];
	const reply = options.reply ?? { status: 200, body: { sessionId: "live_1", sdp: "v=0 answer" } };
	const deps: LessonCallDeps = {
		createPeerConnection: () => { peer = new FakePeer(); return peer; },
		getUserMedia: async () => {
			if (options.micRefused) throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
			return stream;
		},
		fetch: async (url, init) => {
			requests.push({ url, body: JSON.parse(init.body ?? "null"), headers: init.headers });
			const r = url.endsWith("/hangup") ? { status: 200, body: { ok: true } } : url.endsWith("/alive") ? options.alive ?? { status: 200, body: { ok: true } } : reply;
			return { ok: r.status < 400, status: r.status, json: async () => r.body };
		},
		setTimeout: (run, ms) => { const id = nextId++; timers.push({ at: clock + ms, run, id }); return id; },
		clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
		now: () => clock,
		setOutputMuted: (muted) => { outputMuted.push(muted); },
	};
	const call = new LessonCall(options.chatId ?? "chat_1", deps);
	const advance = (ms: number) => {
		const end = clock + ms;
		for (;;) {
			const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
			if (!due) break;
			timers = timers.filter((t) => t !== due);
			clock = due.at;
			due.run();
		}
		clock = end;
	};
	const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((r) => setTimeout(r, 0)); };
	/** Start, answer, open the channel and say session.started. */
	const goLive = async () => {
		const started = call.start();
		await flush();
		await started;
		peer!.channels[0]!.open();
		peer!.channels[0]!.deliver({ type: "session.started" });
	};
	return {
		call, deps, track, requests, advance, flush, goLive, outputMuted,
		get peer() { return peer!; },
		get channel() { return peer!.channels[0]!; },
		/** What was sent of a kind, in order. */
		sentOf: (type: string) => (peer?.channels[0]?.sent ?? []).filter((e) => e.type === type),
		/** The voice speaks: one output transcript fragment. */
		tutorSays: (delta: string) => peer!.channels[0]!.deliver({ type: "session.output_transcript.delta", delta, start_ms: clock, end_ms: clock + 100 }),
		learnerSays: (delta: string) => peer!.channels[0]!.deliver({ type: "session.input_transcript.delta", delta, start_ms: clock, end_ms: clock + 100 }),
		timers: () => timers.length,
	};
}
