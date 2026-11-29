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
 * thinking level it allows, with a timeout; its reply is read strictly
 * (parseInterpretation) and nothing it can't vouch for leaves as anything
 * but "unclear". Nothing is written to the record; the call's token usage is
 * counted nowhere (the meter is Phase 3). A request that doesn't end in a
 * usable reading logs one line (logInterpretOutcome): the model, the mode
 * and what went wrong, never the learner's words, the question or the reply.
 *
 * One call at a time per chat: a newer utterance supersedes (aborts) an
 * older one still waiting for the model, which then answers 409 superseded.
 * It answers only while this server has a live lesson call for the chat
 * (409 no_call), and only for the question the page names when it names one
 * (409 question_changed). A page that goes away aborts the model call.
 */

import { normalizeContext, type Message } from "@earendil-works/pi-ai";
import { CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { pendingQuestionOf } from "../core/native-messages.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { INTERPRET_MODES, interpreterPrompt, readInterpretation, VOICE_UTTERANCE_MAX_CHARS, type InterpretMode } from "../core/voice/interpret.ts";
import { voiceQuestionOf } from "../core/voice/speak.ts";
import type { VoiceQuestion } from "../core/voice/handover.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { gate, json, readBody, voiceLessonCalls, type VoiceLessonDeps } from "./voice-lesson.ts";

/** The model has this long to answer. */
export const VOICE_INTERPRET_TIMEOUT_MS = 20_000;
/** The model's output budget where its thinking is off. */
export const VOICE_INTERPRET_MAX_TOKENS = 400;
/** The budget for a model whose thinking can't be turned off: room for its lowest level of thinking, and still a cap. */
export const VOICE_INTERPRET_REASONING_MAX_TOKENS = 4000;

/** Always a cap on the output: a small one with thinking off, a larger one where the model must think. */
export function interpretBudget(level: string | undefined): { maxTokens: number; reasoning?: never } | { maxTokens: number; reasoning: string } {
	return level === "off" || level === undefined ? { maxTokens: VOICE_INTERPRET_MAX_TOKENS } : { reasoning: level, maxTokens: VOICE_INTERPRET_REASONING_MAX_TOKENS };
}

/** One model call: the prompt in, the model's text out (throws on failure or abort; an InterpretFailure says which). */
export type InterpretModel = (call: { chatId: string; system: string; user: string; signal: AbortSignal }) => Promise<string>;

/** Why the model gave no text: no model is set up, its provider has no key or sign-in, or the call failed. */
export class InterpretFailure extends Error {
	constructor(readonly kind: "no_model" | "no_key" | "model_failed", message: string) { super(message); }
}

/**
 * One model call on an engine, the way the Tutor's side question makes it
 * (src/agent/side-chat.ts): a system text and one user message, no tools,
 * outside any agent loop, the stream read to its end. Every provider kind
 * goes through its engine's own stream function: ChatGPT's (which takes its
 * own lease and dispatch for the one request), the Claude Code CLI's, and
 * pi-ai's for API-key and custom providers. Claude Code gets no session id
 * (it would try to resume a live process). Throws an InterpretFailure with
 * the provider's own message when the call fails.
 */
export async function interpretOnEngine(engine: PiEngine, call: { chatId: string; system: string; user: string; signal: AbortSignal }): Promise<string> {
	const messages: Message[] = [{ role: "user", content: call.user, timestamp: Date.now() }];
	const sessionId = engine.model.provider !== CLAUDE_CODE_PROVIDER ? call.chatId : undefined;
	let text = "";
	try {
		const stream = engine.streamFn(engine.model, normalizeContext({ systemPrompt: call.system, messages, tools: [] }), {
			signal: call.signal,
			...interpretBudget(engine.level),
			...(sessionId ? { sessionId } : {}),
		} as never);
		for await (const event of stream) {
			if (event.type === "done") return textOf(event.message.content) || text;
			if (event.type === "error") throw new InterpretFailure("model_failed", event.error.errorMessage ?? event.reason ?? "The model call failed.");
			if ("partial" in event && event.partial) text = textOf(event.partial.content);
		}
	} catch (err) {
		if (err instanceof InterpretFailure) throw err;
		throw new InterpretFailure("model_failed", err instanceof Error ? err.message : String(err));
	}
	throw new InterpretFailure("model_failed", "The model stream ended without a result.");
}

function textOf(content: ReadonlyArray<{ type: string; text?: string }>): string {
	return content.map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : "")).join("");
}

/** The session's conversation model, as provider:id, for the log line (no key, no account). */
export function interpretModelLabel(chatId: string): string {
	const spec = resolveConversationSpec(stores.chatStore.getChat(chatId)?.settings, effectiveSettings().models.strong);
	return spec ? `${spec.provider}:${spec.id}` : "none";
}

/** A provider's error message for the log: no key, token or long secret-looking string, at most 200 characters. */
export function scrubProviderMessage(message: string): string {
	return message
		.replace(/\b(sk|rk|pk|sess|ghp|gho|xox[a-z])[-_][A-Za-z0-9_-]{6,}/g, "[redacted]")
		.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
		.replace(/[A-Za-z0-9_\-.+/=]{32,}/g, "[redacted]")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200);
}

export type InterpretOutcome =
	| { kind: "model failed"; message: string }
	| { kind: "timeout"; seconds: number }
	| { kind: "no model" }
	| { kind: "no key" }
	| { kind: "reply not understood"; length: number; brace: boolean }
	| { kind: "unclear" };

/**
 * The one log line for a request that didn't end in a usable reading. It
 * names the model, the mode and what went wrong; never the learner's words,
 * the question, its options or the model's reply (for a reply it couldn't
 * read: its length and whether it held a "{").
 */
export function interpretLogLine(model: string, mode: InterpretMode, outcome: InterpretOutcome): string {
	const what = outcome.kind === "model failed" ? `model failed: ${scrubProviderMessage(outcome.message)}`
		: outcome.kind === "timeout" ? `timeout after ${outcome.seconds} s`
		: outcome.kind === "reply not understood" ? `reply not understood (length ${outcome.length}, ${outcome.brace ? "has" : "no"} "{")`
		: outcome.kind;
	return `[LearnHarness] Voice interpret: ${model}; mode ${mode}; ${what}`;
}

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
}

interface Running { controller: AbortController }
const RUNNING_KEY = Symbol.for("lh.voiceLesson.interpret");
function running(): Map<string, Running> {
	const global = globalThis as typeof globalThis & { [RUNNING_KEY]?: Map<string, Running> };
	return (global[RUNNING_KEY] ??= new Map());
}

/**
 * The session's own conversation model, at the lowest thinking level it
 * allows, resolved as the side question's engine is (productionEngineFor in
 * src/server/side-chat.ts): a subscription's catalog refreshed first, its
 * sign-in or the provider's key required. A foreground request: ChatGPT's
 * "background use" switch doesn't apply to it, as to the Tutor's answers.
 */
const productionModel: InterpretModel = async (call) => {
	const record = stores.chatStore.getChat(call.chatId);
	const spec = resolveConversationSpec(record?.settings, effectiveSettings().models.strong);
	if (!spec) throw new InterpretFailure("no_model", "no model");
	if (isSubscriptionProvider(spec.provider)) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) throw new InterpretFailure("no_key", "no key");
	let engine: PiEngine;
	try { engine = piEngineForSpec({ ...spec, thinkingLevel: "off" }, false, { captured() {}, beforeDispatch() {}, noDispatch() {} }); }
	catch (err) { throw new InterpretFailure("model_failed", err instanceof Error ? err.message : String(err)); }
	return interpretOnEngine(engine, call);
};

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
	const log = (outcome: InterpretOutcome) => {
		let model = "unknown";
		try { model = (deps.modelLabel ?? (deps.model ? () => "scripted" : interpretModelLabel))(chatId); } catch { /* the label is best effort */ }
		(deps.log ?? ((line: string) => console.warn(line)))(interpretLogLine(model, mode as InterpretMode, outcome));
	};
	try {
		const raw = await (deps.model ?? productionModel)({ chatId, system, user, signal: controller.signal });
		if (controller.signal.aborted) throw new Error("aborted");
		// A reply with no text at all (a reasoning model that answered only in its
		// thinking, as GPT-6.x does at times) is the model failing, not the learner.
		if (!raw.trim()) {
			log({ kind: "model failed", message: "the reply had no text" });
			return json({ code: "empty_reply", error: "The words couldn't be worked out." }, 502);
		}
		const { interpretation, understood } = readInterpretation(raw, mode as InterpretMode, question);
		if (!understood) {
			log({ kind: "reply not understood", length: raw.length, brace: raw.includes("{") });
			return json({ interpretation, outcome: "not_understood" });
		}
		if (interpretation.kind === "unclear") {
			log({ kind: "unclear" });
			return json({ interpretation, outcome: "unclear" });
		}
		return json({ interpretation });
	} catch (err) {
		if (calls.get(chatId) !== entry) return json({ code: "superseded", error: "A newer utterance came." }, 409);
		if (gone) return json({ code: "gone", error: "The page went away." }, 409);
		if (controller.signal.aborted) {
			log({ kind: "timeout", seconds: Math.round(timeoutMs / 100) / 10 });
			return json({ code: "timeout", error: "The words couldn't be worked out." }, 504);
		}
		const failure = err instanceof InterpretFailure ? err : new InterpretFailure("model_failed", err instanceof Error ? err.message : String(err));
		if (failure.kind === "no_model") { log({ kind: "no model" }); return json({ code: "no_model", error: "No model is set up for this session." }, 503); }
		if (failure.kind === "no_key") { log({ kind: "no key" }); return json({ code: "no_key", error: "The session's model has no key or sign-in." }, 503); }
		log({ kind: "model failed", message: failure.message });
		return json({ code: "model_failed", error: "The words couldn't be worked out." }, 502);
	} finally {
		clearTimeout(timer);
		request.signal.removeEventListener("abort", leave);
		if (calls.get(chatId) === entry) calls.delete(chatId);
	}
}
