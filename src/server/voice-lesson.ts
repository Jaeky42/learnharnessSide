/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): the call
 * for a real lesson. Server mode only (404 otherwise). The login gate
 * (proxy.ts) requires a signed-in session and a same-site Origin; these are
 * writes under /api/chats/<id>, so proxy.ts's held-session rule already
 * refuses them on a session another device holds (409
 * session_held_elsewhere). They also require the app's own header.
 *
 *   POST /api/chats/<id>/voice/session {sdp, voice?, model?}  → {sessionId, sdp}
 *   POST /api/chats/<id>/voice/alive   {sessionId}  → {ok: true}
 *   POST /api/chats/<id>/voice/hangup  {sessionId}  → {ok: true, sent}
 *
 * The chat must exist and be a teaching session. The session's config is
 * fixed here (src/core/voice/lesson.ts: the approved instructions, the
 * speech wake policy and the idle timeout); the browser chooses only the
 * voice and the GPT-Live version, each one of the trial's lists (absent: the
 * trial's defaults marin and the default model; anything else: 400, and
 * nothing is sent to OpenAI). As in the trial
 * (src/server/voice-trial.ts, whose OpenAI helpers this reuses) the key
 * never appears in an answer, an error or a log line, and nothing that
 * identifies the learner or the lesson is sent to OpenAI.
 *
 * What this process remembers, in memory only (a restart forgets it; the
 * timers never keep the process alive):
 *   - each call it opened, with its chat; a hangup or keep-alive names a
 *     call and is refused unless this server opened it for that chat;
 *   - one live call per chat: a new call for a chat hangs the old one up;
 *   - at most VOICE_MAX_CALLS calls (and starts under way) at once;
 *   - each call is hung up after VOICE_SERVER_MAX_MS (2 hours) whatever
 *     happens, and after VOICE_SERVER_LEASE_MS with no keep-alive from its
 *     page (a closed tab, a page that vanished, a session that moved to
 *     another device and so has its keep-alives refused).
 */

import { isLiveModel, isLiveVoice, type LiveModel, type LiveVoice } from "../core/voice/live.ts";
import { lessonSessionConfig, VOICE_MAX_CALLS, VOICE_SERVER_LEASE_MS, VOICE_SERVER_MAX_MS } from "../core/voice/lesson.ts";
import { VOICE_FAILURE } from "../core/voice/screens.ts";
import { HELD_ELSEWHERE_CODE, HELD_ELSEWHERE_MESSAGE } from "../core/sync/sessions.ts";
import { keyValue } from "./keys.ts";
import { serverModeEnabled } from "./server-auth.ts";
import { stores } from "./stores.ts";
import { heldElsewhereResponse, holdsSession } from "./sync/engine.ts";
import {
	hangupAtOpenAI,
	OPENAI_LIVE_SESSIONS_URL,
	realTimers,
	upstreamMessage,
	VOICE_TRIAL_NO_KEY_MESSAGE,
	type VoiceTrialTimers,
	within,
	withTimeout,
} from "./voice-trial.ts";

const SESSION_TIMEOUT_MS = 20_000;
const HANGUP_TIMEOUT_MS = 10_000;
/** How long the client has to send its whole body. */
export const VOICE_BODY_TIMEOUT_MS = 5_000;
const MAX_BODY_CHARS = 256_000;
const MAX_SDP_CHARS = 200_000;
const SESSION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const CHAT_ID = /^[A-Za-z0-9_-]{1,200}$/;
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } as const;

export interface VoiceLessonDeps {
	fetch?: typeof fetch;
	/** The OpenAI key; the server's key store by default. */
	key?: () => string | undefined;
	/** The chat record's kind ("teach" when the record has none), or null when there is no such chat. */
	chatKind?: (chatId: string) => string | null;
	timeoutMs?: number;
	bodyTimeoutMs?: number;
	timers?: VoiceTrialTimers;
	/** Whether this copy holds the session (cloud sync); the sync engine's own answer by default. */
	holds?: (chatId: string) => boolean;
	/** The refusal for a session held elsewhere; the sync engine's own by default. */
	heldRefusal?: (chatId: string) => Response | null;
}

export function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

const defaultChatKind = (chatId: string): string | null => {
	const record = stores.chatStore.getChat(chatId);
	return record ? record.kind ?? "teach" : null;
};

function appRequest(request: Request): boolean {
	return request.headers.get("x-learnharness-voice") === "1" && request.headers.get("sec-fetch-site") !== "cross-site";
}

/** The gates every route shares; null when the request may go on. */
export function gate(request: Request, chatId: string, deps: Pick<VoiceLessonDeps, "chatKind">): Response | null {
	if (!serverModeEnabled()) return json({ error: "Not found." }, 404);
	if (!appRequest(request)) return json({ error: "This needs a LearnHarness request." }, 403);
	if (!CHAT_ID.test(chatId)) return json({ error: "No such session." }, 404);
	const kind = (deps.chatKind ?? defaultChatKind)(chatId);
	if (kind === null) return json({ error: "No such session." }, 404);
	if (kind !== "teach") return json({ code: "not_teaching", error: "Voice is for teaching sessions." }, 409);
	return null;
}

/**
 * The body, read within the time limit and the size limit, as a JSON object.
 * The stream is read piece by piece: at the cap it is cancelled and refused,
 * never buffered on; at the time limit it is cancelled too.
 */
export async function readBody(request: Request, deps: Pick<VoiceLessonDeps, "bodyTimeoutMs">): Promise<Record<string, unknown> | Response> {
	const declared = Number(request.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > MAX_BODY_CHARS) return json({ error: "Request too large." }, 413);
	const timer = withTimeout(deps.bodyTimeoutMs ?? VOICE_BODY_TIMEOUT_MS);
	const reader = request.body?.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let bytes = 0;
	try {
		while (reader) {
			const { done, value } = await within(reader.read(), timer.signal);
			if (done) break;
			bytes += value.byteLength;
			if (bytes > MAX_BODY_CHARS) {
				void reader.cancel().catch(() => undefined);
				return json({ error: "Request too large." }, 413);
			}
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
	} catch {
		void reader?.cancel().catch(() => undefined);
		return json({ error: timer.signal.aborted ? "The request took too long." : "The request couldn't be read." }, 408);
	} finally {
		timer.done();
	}
	try {
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
		return parsed as Record<string, unknown>;
	} catch {
		return json({ error: "Expected JSON." }, 400);
	}
}

// ─── The calls this process opened ───────────────────────────────────────────

interface Call {
	chatId: string;
	startedAt: number;
	hard: unknown;
	lease: unknown;
	timers: VoiceTrialTimers;
	deps: VoiceLessonDeps;
}
interface Calls { open: Map<string, Call>; starting: Set<string> }
const CALLS_KEY = Symbol.for("lh.voiceLesson.calls");

function calls(): Calls {
	const global = globalThis as typeof globalThis & { [CALLS_KEY]?: Calls };
	return (global[CALLS_KEY] ??= { open: new Map(), starting: new Set() });
}

const keyOf = (deps: VoiceLessonDeps) => (deps.key ?? (() => keyValue("OPENAI_API_KEY")))();

function forget(sessionId: string): Call | null {
	const call = calls().open.get(sessionId);
	if (!call) return null;
	call.timers.clear(call.hard);
	call.timers.clear(call.lease);
	calls().open.delete(sessionId);
	return call;
}

/** Forget the call and hang it up at OpenAI (no wait for the answer unless asked). */
async function endCall(sessionId: string, deps: VoiceLessonDeps): Promise<boolean> {
	const call = forget(sessionId);
	const key = keyOf(call?.deps ?? deps);
	if (!key) return false;
	return hangupAtOpenAI(sessionId, key, (call?.deps ?? deps).fetch ?? fetch, deps.timeoutMs ?? HANGUP_TIMEOUT_MS);
}

function leaseTimer(sessionId: string, call: Pick<Call, "timers" | "deps">): unknown {
	return call.timers.set(() => { void endCall(sessionId, call.deps); }, VOICE_SERVER_LEASE_MS);
}

function track(sessionId: string, chatId: string, deps: VoiceLessonDeps): void {
	const timers = deps.timers ?? realTimers;
	forget(sessionId);
	const call: Call = { chatId, startedAt: Date.now(), hard: null, lease: null, timers, deps };
	call.hard = timers.set(() => { void endCall(sessionId, deps); }, VOICE_SERVER_MAX_MS);
	call.lease = leaseTimer(sessionId, call);
	calls().open.set(sessionId, call);
}

/** The calls this process is watching, with their chats (tests). */
export function voiceLessonCalls(): Array<{ sessionId: string; chatId: string }> {
	return [...calls().open].map(([sessionId, call]) => ({ sessionId, chatId: call.chatId }));
}

/** Forget every call and its timers (tests). */
export function resetVoiceLessonCalls(): void {
	for (const id of [...calls().open.keys()]) forget(id);
	calls().starting.clear();
}

/** The call a request names, when this server opened it for this chat. */
function ownCall(body: Record<string, unknown>, chatId: string): string | Response {
	const { sessionId } = body;
	if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return json({ error: "Unknown call." }, 400);
	const call = calls().open.get(sessionId);
	if (!call || call.chatId !== chatId) return json({ code: "unknown_call", error: "Unknown call." }, 404);
	return sessionId;
}

// ─── The routes ──────────────────────────────────────────────────────────────

export async function voiceLessonSessionResponse(request: Request, chatId: string, deps: VoiceLessonDeps = {}): Promise<Response> {
	const refused = gate(request, chatId, deps);
	if (refused) return refused;
	const body = await readBody(request, deps);
	if (body instanceof Response) return body;
	const { sdp } = body;
	if (typeof sdp !== "string" || sdp.length === 0 || sdp.length > MAX_SDP_CHARS) return json({ error: "The offer is missing or too long." }, 400);
	// The learner's two choices (Phase 3): each strictly one of the trial's lists, or absent.
	const choice: { voice?: LiveVoice; model?: LiveModel } = {};
	if ("voice" in body) {
		if (!isLiveVoice(body.voice)) return json({ error: "Unknown voice." }, 400);
		choice.voice = body.voice;
	}
	if ("model" in body) {
		if (!isLiveModel(body.model)) return json({ error: "Unknown model." }, 400);
		choice.model = body.model;
	}
	const key = keyOf(deps);
	if (!key) return json({ code: "no_key", message: VOICE_TRIAL_NO_KEY_MESSAGE }, 503);
	const state = calls();
	if (state.starting.has(chatId)) return json({ code: "starting", message: "A call for this session is already starting." }, 409);
	// One live call per chat: the old one goes first (a reload, a second tab).
	const previous = [...state.open].filter(([, call]) => call.chatId === chatId).map(([id]) => id);
	if (state.open.size - previous.length + state.starting.size >= VOICE_MAX_CALLS) {
		return json({ code: "too_many", message: VOICE_FAILURE.tooMany }, 429);
	}
	for (const id of previous) void endCall(id, deps);

	state.starting.add(chatId);
	const doFetch = deps.fetch ?? fetch;
	const timer = withTimeout(deps.timeoutMs ?? SESSION_TIMEOUT_MS);
	let status = 0;
	let answer: { session?: { id?: unknown }; transport?: { sdp?: unknown } } | null;
	try {
		const response = await doFetch(OPENAI_LIVE_SESSIONS_URL, {
			method: "POST",
			headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
			body: JSON.stringify({ session: lessonSessionConfig(choice), transport: { type: "webrtc", sdp } }),
			signal: timer.signal,
		});
		status = response.status;
		if (!response.ok) {
			const message = await upstreamMessage(response, key, timer.signal);
			if (timer.signal.aborted) throw new Error("timeout");
			return json({ code: "upstream", status, message }, 502);
		}
		const text = await within(response.text(), timer.signal);
		try { answer = JSON.parse(text) as typeof answer; } catch { answer = null; }
	} catch {
		const timedOut = timer.signal.aborted;
		return json({ code: "unreachable", message: timedOut ? "OpenAI didn't answer in time." : "OpenAI couldn't be reached." }, 502);
	} finally {
		timer.done();
		state.starting.delete(chatId);
	}
	const sessionId = typeof answer?.session?.id === "string" && SESSION_ID.test(answer.session.id) ? answer.session.id : null;
	const answerSdp = answer?.transport?.sdp;
	if (!sessionId) return json({ code: "upstream", status, message: "OpenAI's answer had no session id." }, 502);
	if (typeof answerSdp !== "string" || answerSdp.length === 0) {
		// A session was opened that the browser can never join: close it at once.
		await hangupAtOpenAI(sessionId, key, doFetch, HANGUP_TIMEOUT_MS);
		return json({ code: "upstream", status, message: "OpenAI's answer had no SDP." }, 502);
	}
	// The session may have moved to another device while OpenAI answered.
	if (!(deps.holds ?? holdsSession)(chatId)) {
		await hangupAtOpenAI(sessionId, key, doFetch, HANGUP_TIMEOUT_MS);
		return (deps.heldRefusal ?? heldElsewhereResponse)(chatId) ?? json({ code: HELD_ELSEWHERE_CODE, error: HELD_ELSEWHERE_MESSAGE }, 409);
	}
	track(sessionId, chatId, deps);
	return json({ sessionId, sdp: answerSdp });
}

export async function voiceLessonAliveResponse(request: Request, chatId: string, deps: VoiceLessonDeps = {}): Promise<Response> {
	const refused = gate(request, chatId, deps);
	if (refused) return refused;
	const body = await readBody(request, deps);
	if (body instanceof Response) return body;
	const sessionId = ownCall(body, chatId);
	if (sessionId instanceof Response) return sessionId;
	const call = calls().open.get(sessionId)!;
	call.timers.clear(call.lease);
	call.lease = leaseTimer(sessionId, call);
	return json({ ok: true });
}

export async function voiceLessonHangupResponse(request: Request, chatId: string, deps: VoiceLessonDeps = {}): Promise<Response> {
	const refused = gate(request, chatId, deps);
	if (refused) return refused;
	const body = await readBody(request, deps);
	if (body instanceof Response) return body;
	const sessionId = ownCall(body, chatId);
	if (sessionId instanceof Response) return sessionId;
	// OpenAI's answer changes nothing here: the browser has already closed its side.
	const sent = await endCall(sessionId, deps);
	return json({ ok: true, sent });
}
