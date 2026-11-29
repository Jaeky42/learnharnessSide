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
 * but "unclear". Nothing is written to the record and nothing is logged:
 * the call's token usage is counted nowhere (the meter is Phase 3).
 *
 * One call at a time per chat: a newer utterance supersedes (aborts) an
 * older one still waiting for the model, which then answers 409 superseded.
 * It answers only while this server has a live lesson call for the chat
 * (409 no_call), and only for the question the page names when it names one
 * (409 question_changed). A page that goes away aborts the model call.
 */

import { normalizeContext, type Message } from "@earendil-works/pi-ai";
import { CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { pendingQuestionOf } from "../core/native-messages.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { INTERPRET_MODES, interpreterPrompt, parseInterpretation, VOICE_UTTERANCE_MAX_CHARS, type InterpretMode } from "../core/voice/interpret.ts";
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

/** One model call: the prompt in, the model's text out (throws on failure or abort). */
export type InterpretModel = (call: { chatId: string; system: string; user: string; signal: AbortSignal }) => Promise<string>;

export interface VoiceInterpretDeps extends Pick<VoiceLessonDeps, "chatKind" | "bodyTimeoutMs"> {
	model?: InterpretModel;
	/** The chat record's messages (the store's by default). */
	messages?: (chatId: string) => unknown[] | null;
	timeoutMs?: number;
	/** Whether this server has a live lesson call for the chat (the call registry by default). */
	liveCall?: (chatId: string) => boolean;
}

interface Running { controller: AbortController }
const RUNNING_KEY = Symbol.for("lh.voiceLesson.interpret");
function running(): Map<string, Running> {
	const global = globalThis as typeof globalThis & { [RUNNING_KEY]?: Map<string, Running> };
	return (global[RUNNING_KEY] ??= new Map());
}

/** The session's own conversation model, at the lowest thinking level it allows. */
const productionModel: InterpretModel = async ({ chatId, system, user, signal }) => {
	const record = stores.chatStore.getChat(chatId);
	const spec = resolveConversationSpec(record?.settings, effectiveSettings().models.strong);
	if (!spec) throw new Error("no model");
	if (isSubscriptionProvider(spec.provider)) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) throw new Error("no key");
	const engine = piEngineForSpec({ ...spec, thinkingLevel: "off" }, false, { captured() {}, beforeDispatch() {}, noDispatch() {} });
	const messages: Message[] = [{ role: "user", content: user, timestamp: Date.now() }];
	const sessionId = engine.model.provider !== CLAUDE_CODE_PROVIDER ? chatId : undefined;
	const stream = engine.streamFn(engine.model, normalizeContext({ systemPrompt: system, messages, tools: [] }), {
		signal,
		...interpretBudget(engine.level),
		...(sessionId ? { sessionId } : {}),
	});
	const result = await stream.result();
	if (result.stopReason === "error" || result.stopReason === "aborted") throw new Error("model failed");
	return result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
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
	try {
		const raw = await (deps.model ?? productionModel)({ chatId, system, user, signal: controller.signal });
		if (controller.signal.aborted) throw new Error("aborted");
		return json({ interpretation: parseInterpretation(raw, mode as InterpretMode, question) });
	} catch {
		if (calls.get(chatId) !== entry) return json({ code: "superseded", error: "A newer utterance came." }, 409);
		if (gone) return json({ code: "gone", error: "The page went away." }, 409);
		return json({ code: controller.signal.aborted ? "timeout" : "model_failed", error: "The words couldn't be worked out." }, controller.signal.aborted ? 504 : 502);
	} finally {
		clearTimeout(timer);
		request.signal.removeEventListener("abort", leave);
		if (calls.get(chatId) === entry) calls.delete(chatId);
	}
}
