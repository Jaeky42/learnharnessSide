/**
 * FORK (voice, Phase 2 of docs/fork/plans/voice-session-plan.md): the
 * interpreter (decision 13). Server mode only, teaching sessions only, the
 * app's header and the bounded body read of the other voice routes
 * (src/server/voice-lesson.ts). A write under /api/chats/<id>, so proxy.ts's
 * held-session rule refuses it on a session another device holds.
 *
 *   POST /api/chats/<id>/voice/interpret {text, mode} → {interpretation}
 *
 * The open question is read from the chat record here, never taken from the
 * client, and given to the model as its words and options only
 * (voiceQuestionOf reads neither the correct answer nor the explanation).
 * ONE model call on the session's own conversation model, at the lowest
 * thinking level it allows, with a timeout (and, when its reply has no text
 * at all, one more call with INTERPRET_RETRY_NOTE added, within the same
 * timeout: a reasoning model answers only in its thinking at times); its
 * reply is read strictly
 * (parseInterpretation) and nothing it can't vouch for leaves as anything
 * but "unclear". Nothing of the call is written to the record but its token
 * usage: each model call that reached the model adds one entry to the
 * session's meter (appendTurnUsage, as a Tutor answer does: one step, a
 * fresh id that names no message), so the session's cost counts it; a
 * session held elsewhere drops the write. A request that doesn't end in a
 * usable reading logs one line (logInterpretOutcome): the model, the mode
 * and what went wrong, never the learner's words, the question or the reply.
 *
 * One call at a time per chat: a newer utterance supersedes (aborts) an
 * older one still waiting for the model, which then answers 409 superseded.
 * It answers only while this server has a live lesson call for the chat
 * (409 no_call), and only for the question the page names when it names one
 * (409 question_changed). A page that goes away aborts the model call.
 *
 * The fast listener (the owner's decision): when the server has an OpenAI
 * API key and the catalog has VOICE_LISTENER_MODEL, that model is asked
 * first, on the API key (never the ChatGPT sign-in), thinking off, the same
 * prompt and the small cap, within VOICE_LISTENER_TIMEOUT_MS. A reading of
 * its that parses and fits (unclear included) is the answer. Only when it
 * fails, passes its time, gives no text or a reply that doesn't fit is the
 * session's own model asked, as above, in what is left of the one limit; one
 * line says so. With no key, or when the session's model is that very model,
 * the session's model alone, as before. Each call that reached a model is
 * its own entry on the meter, under the model that made it.
 */

import { randomUUID } from "node:crypto";
import { normalizeContext, type AssistantMessage, type Message, type Usage } from "@earendil-works/pi-ai";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import { CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import { ANTIGRAVITY_PROVIDER } from "../agent/antigravity/constants.ts"; // FORK (antigravity)
import { antigravityModel } from "../agent/antigravity/catalog.ts"; // FORK (antigravity)
import type { RunAcpBinary } from "../agent/antigravity/acp-agent.ts"; // FORK (antigravity)
import { createAppAgent } from "../agent/app-agent.ts"; // FORK (antigravity)
import { APP_IDENTITY, piEngineForSpec, piModels, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { chatGPTModel } from "../agent/chatgpt-bridge.ts";
import { nativeSubscriptionId, nativeSubscriptionModel } from "../agent/subscription-bridge.ts";
import { pendingQuestionOf } from "../core/native-messages.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { INTERPRET_MODES, INTERPRET_RETRY_NOTE, interpreterPrompt, readInterpretation, VOICE_UTTERANCE_MAX_CHARS, type InterpretMode } from "../core/voice/interpret.ts";
import { VOICE_LISTENER_MODEL, VOICE_LISTENER_TIMEOUT_MS } from "../core/voice/lesson.ts";
import { voiceQuestionOf } from "../core/voice/speak.ts";
import type { VoiceQuestion } from "../core/voice/handover.ts";
import { keyValue, providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { gate, json, readBody, voiceLessonCalls, type VoiceLessonDeps } from "./voice-lesson.ts";

/** The model has this long to answer. */
export const VOICE_INTERPRET_TIMEOUT_MS = 20_000;
/** The model's output budget where its thinking is off. */
export const VOICE_INTERPRET_MAX_TOKENS = 400;
/** The budget for a model whose thinking can't be turned off: room for its lowest level of thinking, and still a cap. */
export const VOICE_INTERPRET_REASONING_MAX_TOKENS = 4000;
/** A reply with no text is asked again only while at least this much of the timeout is left. */
export const VOICE_INTERPRET_RETRY_MIN_MS = 2000;

/** Always a cap on the output: a small one with thinking off, a larger one where the model must think. */
export function interpretBudget(level: string | undefined): { maxTokens: number; reasoning?: never } | { maxTokens: number; reasoning: string } {
	return level === "off" || level === undefined ? { maxTokens: VOICE_INTERPRET_MAX_TOKENS } : { reasoning: level, maxTokens: VOICE_INTERPRET_REASONING_MAX_TOKENS };
}

/**
 * One model call: the prompt in, the model's text out (throws on failure or
 * abort; an InterpretFailure says which). `retryNote`, when set, is sent as
 * one more user message after `user` (the retry after a reply with no text).
 */
export interface InterpretCall { chatId: string; system: string; user: string; retryNote?: string; signal: AbortSignal }
export type InterpretModel = (call: InterpretCall) => Promise<string>;

/**
 * Why the model gave no text: no model is set up, its provider has no key or
 * sign-in, or the call failed. Only a classification of the failure is kept
 * (failureClass), never the provider's own message, which can quote the
 * request and with it the learner's words.
 */
export class InterpretFailure extends Error {
	readonly classification: string;
	constructor(readonly kind: "no_model" | "no_key" | "model_failed", cause?: unknown) {
		super(kind);
		this.classification = cause === undefined ? "" : failureClass(cause);
	}
}

const SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,40}$/;
/** The app's own fixed sentences for a failed ChatGPT plan request (chatGPTStreamError), by their opening words. */
const CHATGPT_CLASSES: Array<[string, string]> = [
	["ChatGPT plan usage limit", "chatgpt_usage_limit"],
	["ChatGPT plan permission", "chatgpt_permission"],
	["Your ChatGPT session expired", "chatgpt_session_expired"],
	["ChatGPT background use is off", "chatgpt_background_off"],
	["This ChatGPT account or workspace", "chatgpt_not_eligible"],
	["ChatGPT request cancelled", "chatgpt_cancelled"],
	["The selected model is unavailable for this ChatGPT account", "chatgpt_model_unavailable"],
	["ChatGPT returned an incomplete response", "chatgpt_incomplete"],
	["ChatGPT request failed", "chatgpt_failed"],
];

/**
 * A failure's classification for the log, built only from fields that can't
 * carry content: an HTTP status (a thrown error's status, or a stream
 * error's leading three digits), the error's name, code and type when each
 * is a short token, the "type"/"code" of an error object in the message,
 * and the app's own ChatGPT sentences by name. Never free text: "" when
 * nothing safe is known.
 */
export function failureClass(source: unknown): string {
	const parts: string[] = [];
	const add = (value: unknown) => {
		const text = typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? String(value) : value;
		if (typeof text === "string" && SAFE_TOKEN.test(text) && text !== "Error" && !parts.includes(text)) parts.push(text);
	};
	const fromMessage = (message: string) => {
		const chatgpt = CHATGPT_CLASSES.find(([start]) => message.startsWith(start));
		if (chatgpt) { add(chatgpt[1]); return; }
		// "400 …", "Error: 429 …", "OpenAI API error (400): …", "status code 503".
		const status = /^\s*(?:[A-Za-z]*Error:\s*)?(\d{3})\b/.exec(message) ?? /\((\d{3})\)/.exec(message) ?? /\bstatus(?: code)?:?\s*(\d{3})\b/i.exec(message);
		if (status) add(Number(status[1]));
		// The "type" and "code" of a JSON error body in the message: tokens only.
		add(/"type"\s*:\s*"([^"]{1,40})"/.exec(message)?.[1]);
		add(/"code"\s*:\s*"([^"]{1,40})"/.exec(message)?.[1]);
	};
	if (typeof source === "string") fromMessage(source);
	else if (source && typeof source === "object") {
		const err = source as { status?: unknown; statusCode?: unknown; name?: unknown; code?: unknown; type?: unknown; message?: unknown };
		add(err.status ?? err.statusCode);
		if (typeof err.message === "string") {
			const status = /^\s*(\d{3})\b/.exec(err.message);
			if (status && parts.length === 0) add(Number(status[1]));
		}
		add(err.code);
		add(err.type);
		add(err.name);
	}
	return parts.join(" ");
}

/**
 * One model call on an engine, the way the Tutor's side question makes it
 * (src/agent/side-chat.ts): a system text and one user message, no tools,
 * outside any agent loop, the stream read to its end. Every provider kind
 * goes through its engine's own stream function: ChatGPT's (which takes its
 * own lease and dispatch for the one request), the Claude Code CLI's, and
 * pi-ai's for API-key and custom providers. Claude Code gets no session id
 * (it would try to resume a live process). Throws an InterpretFailure with
 * the provider's own message when the call fails. `apiKey`, when given, is
 * the request's key (pi-ai takes it over its own lookup): the fast listener
 * passes the server's OpenAI API key, read as the voice routes read it. That
 * call carries no session id either: the lesson's id is not sent to OpenAI
 * with the learner's words (nothing that names the lesson goes there).
 */
export async function interpretOnEngine(engine: PiEngine, call: InterpretCall, onUsage?: (usage: Usage) => void, apiKey?: string, runAcp?: RunAcpBinary): Promise<string> {
	const messages: Message[] = [{ role: "user", content: call.user, timestamp: Date.now() }];
	if (call.retryNote) messages.push({ role: "user", content: call.retryNote, timestamp: Date.now() });
	if (engine.model.provider === ANTIGRAVITY_PROVIDER) {
		// FORK (voice, antigravity): Antigravity runs through managed native ACP tasks rather than raw
		// streamFn. Keep it one-shot, tool-less, foreground (Allow background use does not block Voice
		// View), and without chatId so it never touches a parked main-lesson ACP process.
		if (call.signal.aborted) throw new InterpretFailure("model_failed", new DOMException("Aborted", "AbortError"));
		let text = "";
		let final: AssistantMessage | undefined;
		let reportedUsage: Usage | undefined;
		const agent = createAppAgent({
			identity: APP_IDENTITY,
			initialState: {
				systemPrompt: call.system,
				model: engine.model,
				thinkingLevel: engine.level,
				messages,
				tools: [],
			},
			streamFn: engine.streamFn,
			prepareRequest: () => { call.signal.throwIfAborted(); },
			finishTurn: () => ({ action: "end" }),
		}, {
			runAcp,
			background: false,
			onUsage: (usage) => { reportedUsage = usage; },
		});
		agent.subscribe((event) => {
			if ((event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") {
				const next = textOf(event.message.content);
				if (next) text = next;
				if (event.type === "message_end") final = event.message;
			}
		});
		const onAbort = () => agent.abort();
		call.signal.addEventListener("abort", onAbort, { once: true });
		try {
			await agent.continue();
		} catch (err) {
			throw new InterpretFailure("model_failed", err);
		} finally {
			call.signal.removeEventListener("abort", onAbort);
		}
		if (call.signal.aborted || final?.stopReason === "aborted") {
			throw new InterpretFailure("model_failed", new DOMException("Aborted", "AbortError"));
		}
		if (reportedUsage && usageWasAdmitted(reportedUsage)) {
			onUsage?.(reportedUsage);
		} else if (final?.usage && usageWasAdmitted(final.usage) && (final.usage.input > 0 || final.usage.output > 0)) {
			onUsage?.(final.usage);
		}
		if (!final || final.stopReason === "error") {
			throw new InterpretFailure("model_failed", final?.errorMessage ?? "");
		}
		return textOf(final.content) || text;
	}
	// FORK (antigravity): omit sessionId for CLI providers so utterance interpretation never resumes a parked turn process.
	const sessionId = !apiKey && engine.model.provider !== CLAUDE_CODE_PROVIDER ? call.chatId : undefined;
	let text = "";
	try {
		const stream = engine.streamFn(engine.model, normalizeContext({ systemPrompt: call.system, messages, tools: [] }), {
			signal: call.signal,
			...interpretBudget(engine.level),
			...(sessionId ? { sessionId } : {}),
			...(apiKey ? { apiKey } : {}),
		} as never);
		for await (const event of stream) {
			if (event.type === "done") {
				if (usageWasAdmitted(event.message.usage)) onUsage?.(event.message.usage);
				return textOf(event.message.content) || text;
			}
			if (event.type === "error") {
				// A call the provider answered with an error still used what it reports.
				const used = event.error.usage;
				if (used && usageWasAdmitted(used) && (used.input > 0 || used.output > 0)) onUsage?.(used);
				throw new InterpretFailure("model_failed", event.error.errorMessage ?? "");
			}
			if ("partial" in event && event.partial) text = textOf(event.partial.content);
		}
	} catch (err) {
		if (err instanceof InterpretFailure) throw err;
		throw new InterpretFailure("model_failed", err);
	}
	throw new InterpretFailure("model_failed", "");
}

function textOf(content: ReadonlyArray<{ type: string; text?: string }>): string {
	return content.map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : "")).join("");
}

/** The session's conversation model, as provider:id, for the log line (no key, no account). */
export function interpretModelLabel(chatId: string): string {
	const spec = resolveConversationSpec(stores.chatStore.getChat(chatId)?.settings, effectiveSettings().models.strong);
	return spec ? `${spec.provider}:${spec.id}` : "none";
}

export type InterpretOutcome =
	| { kind: "ok" } // FORK (voice debug): temporary; only for `diag`, never logged
	| { kind: "model failed"; detail: string }
	| { kind: "timeout"; seconds: number }
	| { kind: "no model" }
	| { kind: "no key" }
	| { kind: "reply not understood"; length: number; brace: boolean }
	| { kind: "empty reply, asked again" }
	| { kind: "empty reply" }
	| { kind: "unclear" };

/**
 * The one log line for a request that didn't end in a usable reading. It
 * names the model, the mode and what went wrong; never the learner's words,
 * the question, its options or the model's reply (for a reply it couldn't
 * read: its length and whether it held a "{"). `asking`, when the fast
 * listener failed and the session's model is asked next, names that model.
 */
export function interpretLogLine(model: string, mode: InterpretMode, outcome: InterpretOutcome, asking?: string): string {
	return `[LearnHarness] Voice interpret: ${model}; mode ${mode}; ${interpretWhat(outcome)}${asking === undefined ? "" : `; asking ${asking}`}`;
}

/** What an outcome says, as the log line words it: the one classifier, also for `diag`. Never the learner's words or a provider's text. */
export function interpretWhat(outcome: InterpretOutcome): string {
	return outcome.kind === "model failed" ? (outcome.detail ? `model failed: ${outcome.detail}` : "model failed")
		: outcome.kind === "timeout" ? `timeout after ${outcome.seconds} s`
		: outcome.kind === "reply not understood" ? `reply not understood (length ${outcome.length}, ${outcome.brace ? "has" : "no"} "{")`
		: outcome.kind;
}

/**
 * FORK (voice debug): temporary, to be removed once voice works on the
 * owner's server. One model call of a request, for the page's hidden
 * readout: whose, what it came to (the log line's own words) and how long it
 * took. At most 3 to an answer (the fast listener, the session's model, its
 * retry).
 */
export interface InterpretDiagStep { by: string; what: string; ms: number }
export const INTERPRET_DIAG_MAX = 3;

/** The fast listener: its name for the log and the meter (provider:id), and its one call. */
export interface InterpretListener { label: string; model: InterpretModel }

export interface VoiceInterpretDeps extends Pick<VoiceLessonDeps, "chatKind" | "bodyTimeoutMs"> {
	model?: InterpretModel;
	/** The chat record's messages (the store's by default). */
	messages?: (chatId: string) => unknown[] | null;
	timeoutMs?: number;
	/** Whether this server has a live lesson call for the chat (the call registry by default). */
	liveCall?: (chatId: string) => boolean;
	/** The log line's writer (console.warn) and the model's name in it (the session's conversation model). */
	log?: (line: string) => void;
	modelLabel?: (chatId: string) => string;
	/**
	 * The fast listener, asked before `model`; null for none. Left out: the
	 * server's own (productionListener) when `model` is left out too, none when
	 * a `model` is given (a scripted model never meets a real one).
	 */
	listener?: InterpretListener | null;
	/** The fast listener's time (VOICE_LISTENER_TIMEOUT_MS by default). */
	listenerTimeoutMs?: number;
	/** Offline native ACP fixture for Antigravity conversation-model fallback tests. */
	runAcp?: RunAcpBinary;
}

interface Running { controller: AbortController }
const RUNNING_KEY = Symbol.for("lh.voiceLesson.interpret");
function running(): Map<string, Running> {
	const global = globalThis as typeof globalThis & { [RUNNING_KEY]?: Map<string, Running> };
	return (global[RUNNING_KEY] ??= new Map());
}

/**
 * Whether a subscription's model is in its catalog as it stands, with its
 * sign-in connected: then the interpreter uses it without asking the
 * provider for its catalog again.
 */
function subscriptionModelReady(provider: string, id: string): boolean {
	if (!providerKeyPresent(provider)) return false;
	if (provider === "chatgpt") return !!chatGPTModel(id);
	if (provider === ANTIGRAVITY_PROVIDER) return !!antigravityModel(id);
	return !!nativeSubscriptionId(provider) && !!nativeSubscriptionModel(provider, id);
}

/**
 * The session's own conversation model, at the lowest thinking level it
 * allows, resolved as the side question's engine is (productionEngineFor in
 * src/server/side-chat.ts), its sign-in or the provider's key required. A
 * subscription's catalog is refreshed only when the model isn't in it as it
 * stands (or its sign-in reads as not connected): a refresh is a network
 * request that would cost every utterance time against the timeout, and a
 * failed one empties the catalog. A foreground request: ChatGPT's
 * "background use" switch doesn't apply to it, as to the Tutor's answers.
 */
const productionModel = (runAcp?: RunAcpBinary): InterpretModel => async (call) => {
	const record = stores.chatStore.getChat(call.chatId);
	const spec = resolveConversationSpec(record?.settings, effectiveSettings().models.strong);
	if (!spec) throw new InterpretFailure("no_model");
	if ((isSubscriptionProvider(spec.provider) || spec.provider === ANTIGRAVITY_PROVIDER) && !subscriptionModelReady(spec.provider, spec.id)) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) throw new InterpretFailure("no_key");
	let engine: PiEngine;
	try { engine = piEngineForSpec({ ...spec, thinkingLevel: "off" }, false, { captured() {}, beforeDispatch() {}, noDispatch() {} }); }
	catch (err) { throw new InterpretFailure("model_failed", err); }
	const model = `${engine.model.provider}:${engine.model.id}`;
	return interpretOnEngine(engine, call, (usage) => recordInterpretUsage(call.chatId, model, usage), undefined, runAcp);
};

/**
 * The server's fast listener, or null when there is none: no OpenAI API key
 * (read as the voice call reads it, keyValue("OPENAI_API_KEY"); an empty one
 * counts as none), VOICE_LISTENER_MODEL not in the catalog, or the session's
 * own model is that very model on the API key (then one call: the session's
 * model, as before). The API-key provider "openai" only: pi-ai's own stream,
 * never the ChatGPT bridge (no lease, no dispatch, no catalog refresh). The
 * key goes only into the request's options; never into a log line, an error
 * or an answer.
 */
export function productionListener(chatId: string): InterpretListener | null {
	const key = keyValue("OPENAI_API_KEY");
	if (!key || !key.trim()) return null;
	const spec = resolveConversationSpec(stores.chatStore.getChat(chatId)?.settings, effectiveSettings().models.strong);
	if (spec?.provider === "openai" && spec.id === VOICE_LISTENER_MODEL) return null;
	if (!piModels().getModel("openai", VOICE_LISTENER_MODEL)) return null;
	let engine: PiEngine;
	try { engine = piEngineForSpec({ provider: "openai", id: VOICE_LISTENER_MODEL, thinkingLevel: "off" }, false, { captured() {}, beforeDispatch() {}, noDispatch() {} }); }
	catch { return null; }
	const label = `${engine.model.provider}:${engine.model.id}`;
	return { label, model: (call) => interpretOnEngine(engine, call, (usage) => recordInterpretUsage(call.chatId, label, usage), key) };
}

/** The promise, or a rejection the moment the signal aborts (a call that ignores its signal can't hold the route). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	promise.catch(() => undefined);
	if (signal.aborted) return Promise.reject(new Error("aborted"));
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new Error("aborted"));
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
			(err: unknown) => { signal.removeEventListener("abort", onAbort); reject(err); },
		);
	});
}

/**
 * One entry on the session's meter for one interpreter model call, in the
 * shape a Tutor answer's has (src/server/side-chat.ts): a fresh id, which is
 * also its messageId (no message of its own), the provider-qualified model,
 * one step with the call's tokens. The meter (sessionCost) prices it like any
 * other step; the open lesson reads it on record-changed. A session another
 * device holds drops the write (the guarded store); a deleted one has none.
 */
export function recordInterpretUsage(chatId: string, model: string, usage: Usage, store: Pick<ChatStore, "appendTurnUsage"> = stores.chatStore): void {
	const id = `voice_interpret_${randomUUID()}`;
	try {
		store.appendTurnUsage(chatId, { id, messageId: id, at: new Date().toISOString(), model, steps: [{
			inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cacheRead,
			cacheWriteTokens: usage.cacheWrite, cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
			reasoningTokens: usage.reasoning ?? 0,
		}] });
	} catch { return; }
	emit("record-changed", { chatId });
}

const defaultMessages = (chatId: string): unknown[] | null => stores.chatStore.getChat(chatId)?.messages ?? null;
const defaultLiveCall = (chatId: string): boolean => voiceLessonCalls().some((call) => call.chatId === chatId);

/** The open question, from the record: its words and options, never its answer. */
function openQuestion(messages: unknown[]): { toolCallId: string; question: VoiceQuestion } | null {
	const pending = pendingQuestionOf(messages as never);
	const question = pending ? voiceQuestionOf(pending.tool, pending.toolCallId, pending.input) : null;
	return pending && question ? { toolCallId: pending.toolCallId, question } : null;
}

export async function voiceLessonInterpretResponse(request: Request, chatId: string, deps: VoiceInterpretDeps = {}): Promise<Response> {
	const refused = gate(request, chatId, deps);
	if (refused) return refused;
	const body = await readBody(request, deps);
	if (body instanceof Response) return body;
	const { text, mode, toolCallId } = body;
	if (typeof text !== "string" || !text.trim() || text.length > VOICE_UTTERANCE_MAX_CHARS) return json({ error: "The words are missing or too long." }, 400);
	if (typeof mode !== "string" || !(INTERPRET_MODES as readonly string[]).includes(mode)) return json({ error: "Unknown mode." }, 400);
	if (toolCallId !== undefined && (typeof toolCallId !== "string" || toolCallId.length > 200)) return json({ error: "Unknown question." }, 400);
	if (!(deps.liveCall ?? defaultLiveCall)(chatId)) return json({ code: "no_call", error: "No voice call is live for this session." }, 409);
	const messages = (deps.messages ?? defaultMessages)(chatId);
	if (!messages) return json({ error: "No such session." }, 404);
	const open = openQuestion(messages);
	const question = open?.question ?? null;
	if (mode !== "idle" && !question) return json({ code: "no_question", error: "No question is open." }, 409);
	if (mode === "idle" && question) return json({ code: "question_open", error: "A question is open." }, 409);
	if (mode !== "idle" && toolCallId !== undefined && toolCallId !== open?.toolCallId) return json({ code: "question_changed", error: "Another question is open." }, 409);

	const calls = running();
	calls.get(chatId)?.controller.abort();
	const controller = new AbortController();
	const entry = { controller };
	calls.set(chatId, entry);
	const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? VOICE_INTERPRET_TIMEOUT_MS);
	(timer as { unref?: () => void }).unref?.();
	// The page went away (it aborted, or its connection closed): the model call stops too.
	let gone = false;
	const leave = () => { gone = true; controller.abort(); };
	if (request.signal.aborted) leave();
	else request.signal.addEventListener("abort", leave, { once: true });
	const { system, user } = interpreterPrompt(mode as InterpretMode, question, text.trim());
	const timeoutMs = deps.timeoutMs ?? VOICE_INTERPRET_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	const sessionLabel = () => {
		try { return (deps.modelLabel ?? (deps.model ? () => "scripted" : interpretModelLabel))(chatId); } catch { return "unknown"; /* the label is best effort */ }
	};
	const writeLine = deps.log ?? ((line: string) => console.warn(line));
	// A listener that can't be worked out (a throw while reading the key or the catalog) is no listener: the old behaviour.
	const ownListener = () => { try { return productionListener(chatId); } catch { return null; } };
	const listener = deps.listener !== undefined ? deps.listener : deps.model ? null : ownListener();
	// Whose call is under way: a timeout of the one limit is logged under its name.
	let current: string | null = null;
	const log = (outcome: InterpretOutcome) => writeLine(interpretLogLine(current ?? sessionLabel(), mode as InterpretMode, outcome));
	// FORK (voice debug): temporary. What each model call came to, for `diag` on every answer past the checks above.
	const diag: InterpretDiagStep[] = [];
	let callStart: number | null = null;
	const note = (by: string, outcome: InterpretOutcome, startedAt: number | null) => {
		if (diag.length < INTERPRET_DIAG_MAX) diag.push({ by, what: interpretWhat(outcome), ms: Math.max(0, Date.now() - (startedAt ?? Date.now())) });
	};
	const answer = (payload: Record<string, unknown>, status?: number) => json(diag.length ? { ...payload, diag: diag.map((d) => ({ ...d })) } : payload, status);
	try {
		if (listener) {
			current = listener.label;
			callStart = Date.now();
			const fastMs = deps.listenerTimeoutMs ?? VOICE_LISTENER_TIMEOUT_MS;
			const fast = new AbortController();
			const stopFast = () => fast.abort();
			// A page already gone, or a newer utterance already here: a listener added to an aborted signal never fires.
			if (controller.signal.aborted) stopFast();
			else controller.signal.addEventListener("abort", stopFast, { once: true });
			const fastTimer = setTimeout(stopFast, fastMs);
			(fastTimer as { unref?: () => void }).unref?.();
			let failed: InterpretOutcome;
			try {
				const raw = await untilAborted(listener.model({ chatId, system, user, signal: fast.signal }), fast.signal);
				if (controller.signal.aborted) throw new Error("aborted");
				if (!raw.trim()) failed = { kind: "empty reply" };
				else {
					const { interpretation, understood } = readInterpretation(raw, mode as InterpretMode, question);
					if (understood) {
						// The fast listener's reading that fits is the answer, unclear included.
						if (interpretation.kind === "unclear") {
							log({ kind: "unclear" });
							note(listener.label, { kind: "unclear" }, callStart);
							return answer({ interpretation, outcome: "unclear" });
						}
						note(listener.label, { kind: "ok" }, callStart);
						return answer({ interpretation });
					}
					failed = { kind: "reply not understood", length: raw.length, brace: raw.includes("{") };
				}
			} catch (err) {
				// A newer utterance, the page going away or the one limit: no backup call.
				if (controller.signal.aborted) throw err;
				failed = fast.signal.aborted ? { kind: "timeout", seconds: Math.round(fastMs / 100) / 10 }
					: { kind: "model failed", detail: err instanceof InterpretFailure ? err.classification : failureClass(err) };
			} finally {
				clearTimeout(fastTimer);
				controller.signal.removeEventListener("abort", stopFast);
			}
			current = null;
			writeLine(interpretLogLine(listener.label, mode as InterpretMode, failed, sessionLabel()));
			note(listener.label, failed, callStart);
		}
		const model = deps.model ?? productionModel(deps.runAcp);
		callStart = Date.now();
		let raw = await model({ chatId, system, user, signal: controller.signal });
		if (controller.signal.aborted) throw new Error("aborted");
		// A reply with no text at all (a reasoning model that answered only in its
		// thinking, as GPT-6.x does at times): asked once more, with the note, while
		// enough of the timeout is left. The same controller, so a newer utterance,
		// the page going away and the timeout stop it as they stop the first call.
		if (!raw.trim() && deadline - Date.now() >= VOICE_INTERPRET_RETRY_MIN_MS) {
			log({ kind: "empty reply, asked again" });
			note(sessionLabel(), { kind: "empty reply, asked again" }, callStart);
			callStart = Date.now();
			raw = await model({ chatId, system, user, retryNote: INTERPRET_RETRY_NOTE, signal: controller.signal });
			if (controller.signal.aborted) throw new Error("aborted");
		}
		// Still no text: the model failing, not the learner.
		if (!raw.trim()) {
			log({ kind: "model failed", detail: "the reply had no text" });
			note(sessionLabel(), { kind: "model failed", detail: "the reply had no text" }, callStart);
			return answer({ code: "empty_reply", error: "The words couldn't be worked out." }, 502);
		}
		const { interpretation, understood } = readInterpretation(raw, mode as InterpretMode, question);
		if (!understood) {
			const outcome: InterpretOutcome = { kind: "reply not understood", length: raw.length, brace: raw.includes("{") };
			log(outcome);
			note(sessionLabel(), outcome, callStart);
			return answer({ interpretation, outcome: "not_understood" });
		}
		if (interpretation.kind === "unclear") {
			log({ kind: "unclear" });
			note(sessionLabel(), { kind: "unclear" }, callStart);
			return answer({ interpretation, outcome: "unclear" });
		}
		note(sessionLabel(), { kind: "ok" }, callStart);
		return answer({ interpretation });
	} catch (err) {
		if (calls.get(chatId) !== entry) return json({ code: "superseded", error: "A newer utterance came." }, 409);
		if (gone) return json({ code: "gone", error: "The page went away." }, 409);
		// FORK (voice debug): the call that was under way, under the name the log line uses.
		const failedBy = current ?? sessionLabel();
		if (controller.signal.aborted) {
			const outcome: InterpretOutcome = { kind: "timeout", seconds: Math.round(timeoutMs / 100) / 10 };
			log(outcome);
			note(failedBy, outcome, callStart);
			return answer({ code: "timeout", error: "The words couldn't be worked out." }, 504);
		}
		const failure = err instanceof InterpretFailure ? err : new InterpretFailure("model_failed", err);
		if (failure.kind === "no_model") { log({ kind: "no model" }); note(failedBy, { kind: "no model" }, callStart); return answer({ code: "no_model", error: "No model is set up for this session." }, 503); }
		if (failure.kind === "no_key") { log({ kind: "no key" }); note(failedBy, { kind: "no key" }, callStart); return answer({ code: "no_key", error: "The session's model has no key or sign-in." }, 503); }
		log({ kind: "model failed", detail: failure.classification });
		note(failedBy, { kind: "model failed", detail: failure.classification }, callStart);
		return answer({ code: "model_failed", error: "The words couldn't be worked out." }, 502);
	} finally {
		clearTimeout(timer);
		request.signal.removeEventListener("abort", leave);
		if (calls.get(chatId) === entry) calls.delete(chatId);
	}
}
