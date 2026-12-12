import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

import {
	clampThinkingLevel,
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StopReason,
	type StreamFunction,
	type ThinkingLevel,
	type ToolCall,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

import { externalCliEnv } from "../../core/auth-env.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { addLiveProcess, getLiveProcess, removeLiveProcess, type LiveProcess } from "../claude-code/live-processes.ts";
import { configurationForReuse, conversationForReuse } from "../claude-code/reuse-context.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";
import {
	AcpClient,
	extractChunkText,
	flattenSelectOptions,
	isAuthenticationRequiredError,
	isPlainRecord,
	type AcpConfigOption,
	type AcpInitializeResult,
	type AcpNewSessionResult,
	type AcpPromptResult,
	type AcpSetConfigOptionResult,
	type AcpUsage,
} from "./acp-client.ts";
import { createAgentFiles, LEARNHARNESS_AGENT_NAME, removeAgentFiles, type AntigravityTurnFiles } from "./agent-files.ts";
import { AntigravityError } from "./constants.ts";
import { AntigravityLaunchError, createAntigravityLauncher, type RunAntigravity } from "./launch.ts";
import { recordDiscoveredAntigravityModels, recordDiscoveredAntigravityThinkingLevels } from "./provider.ts";
import { createToolBridge, type PendingToolCall, type ToolBridge } from "./tool-bridge.ts";
import { toAntigravityInput, type AcpContentBlock } from "./transcript.ts";

export const ANTIGRAVITY_CLI_ARGS = [
	"acp",
	"--process-per-session",
	"--include-default-customizations=false",
	"--agent",
	LEARNHARNESS_AGENT_NAME,
] as const;

const ABORT_MESSAGE = "Request was aborted";
const START_FAILED_MESSAGE = "agy CLI failed to start";
const NO_STOP_REASON_MESSAGE = "agy CLI ended the message without a stop reason";

const EFFORT_SCALE = ["low", "medium", "high", "xhigh", "max"] as const;
const FALLBACK_EFFORTS: Record<ThinkingLevel, string> = {
	minimal: "low",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

export function mapThinkingEffort(
	model: Model<Api>,
	level: ThinkingLevel | undefined,
	advertisedOptions?: readonly string[],
): string {
	const requested: ThinkingLevel = level ?? "medium";
	const clamped = clampThinkingLevel(model, requested);
	const mappedFromModel = clamped === "off" ? null : model.thinkingLevelMap?.[clamped];
	const mapped = typeof mappedFromModel === "string"
		? mappedFromModel
		: clamped === "off"
			? "low"
			: FALLBACK_EFFORTS[clamped];

	if (!advertisedOptions || advertisedOptions.length === 0) return mapped;
	if (advertisedOptions.includes(mapped)) return mapped;

	const idx = EFFORT_SCALE.indexOf(mapped as (typeof EFFORT_SCALE)[number]);
	const start = idx === -1 ? 1 : idx;
	for (let i = start; i < EFFORT_SCALE.length; i++) {
		if (advertisedOptions.includes(EFFORT_SCALE[i]!)) return EFFORT_SCALE[i]!;
	}
	for (let i = start - 1; i >= 0; i--) {
		if (advertisedOptions.includes(EFFORT_SCALE[i]!)) return EFFORT_SCALE[i]!;
	}
	return advertisedOptions[0]!;
}

function createOutput(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

function findConfigOption(
	options: readonly AcpConfigOption[] | undefined,
	key: string,
): AcpConfigOption | undefined {
	return options?.find((opt) => opt.category === key || opt.id === key);
}

class AntigravityTurn {
	private readonly output: AssistantMessage & Pick<LhMessage, "cliContextWindow">;
	private openBlock: { type: "thinking" | "text"; contentIndex: number } | null = null;
	started = false;
	finished = false;

	constructor(
		private readonly stream: AssistantMessageEventStream,
		model: Model<Api>,
	) {
		this.output = createOutput(model);
	}

	getMessage(): AssistantMessage {
		return this.output;
	}

	setContextWindow(tokens: number | undefined): void {
		if (!this.finished && tokens !== undefined) this.output.cliContextWindow = tokens;
	}

	appendThinking(delta: string): void {
		if (this.finished || delta.length === 0) return;
		this.start();
		if (this.openBlock?.type !== "thinking") {
			this.closeOpenBlock();
			const contentIndex = this.output.content.length;
			this.output.content.push({ type: "thinking", thinking: "" });
			this.openBlock = { type: "thinking", contentIndex };
			this.stream.push({ type: "thinking_start", contentIndex, partial: this.output });
		}
		const block = this.output.content[this.openBlock.contentIndex];
		if (block?.type !== "thinking") return;
		block.thinking += delta;
		this.stream.push({
			type: "thinking_delta",
			contentIndex: this.openBlock.contentIndex,
			delta,
			partial: this.output,
		});
	}

	appendText(delta: string): void {
		if (this.finished || delta.length === 0) return;
		this.start();
		if (this.openBlock?.type !== "text") {
			this.closeOpenBlock();
			const contentIndex = this.output.content.length;
			this.output.content.push({ type: "text", text: "" });
			this.openBlock = { type: "text", contentIndex };
			this.stream.push({ type: "text_start", contentIndex, partial: this.output });
		}
		const block = this.output.content[this.openBlock.contentIndex];
		if (block?.type !== "text") return;
		block.text += delta;
		this.stream.push({
			type: "text_delta",
			contentIndex: this.openBlock.contentIndex,
			delta,
			partial: this.output,
		});
	}

	admit(calls: ToolCall[]): void {
		if (this.finished) return;
		this.start();
		this.closeOpenBlock();
		for (const call of calls) {
			const contentIndex = this.output.content.length;
			this.output.content.push(call);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({
				type: "toolcall_delta",
				contentIndex,
				delta: JSON.stringify(call.arguments),
				partial: this.output,
			});
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		}
		this.output.stopReason = "toolUse";
		this.finished = true;
		this.stream.push({ type: "done", reason: "toolUse", message: this.output });
		this.stream.end();
	}

	complete(reason: Extract<StopReason, "stop" | "length">, usage?: AcpUsage): void {
		if (this.finished) return;
		this.start();
		this.closeOpenBlock();
		this.applyUsage(usage);
		this.output.stopReason = reason;
		this.finished = true;
		this.stream.push({ type: "done", reason, message: this.output });
		this.stream.end();
	}

	fail(message: string, reason: "aborted" | "error", usage?: AcpUsage): void {
		if (this.finished) return;
		this.closeOpenBlock();
		this.applyUsage(usage);
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	endOnClose(message: string): void {
		if (!this.finished) this.fail(message, "error");
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private closeOpenBlock(): void {
		if (!this.openBlock) return;
		const { type, contentIndex } = this.openBlock;
		this.openBlock = null;
		const block = this.output.content[contentIndex];
		if (type === "thinking" && block?.type === "thinking") {
			this.stream.push({ type: "thinking_end", contentIndex, content: block.thinking, partial: this.output });
		} else if (type === "text" && block?.type === "text") {
			this.stream.push({ type: "text_end", contentIndex, content: block.text, partial: this.output });
		}
	}

	private applyUsage(usage: AcpUsage | undefined): void {
		if (!usage) return;
		const input = typeof usage.inputTokens === "number" ? usage.inputTokens : this.output.usage.input;
		const output = typeof usage.outputTokens === "number" ? usage.outputTokens : this.output.usage.output;
		const cacheRead = typeof usage.cachedReadTokens === "number" ? usage.cachedReadTokens : this.output.usage.cacheRead;
		const cacheWrite = typeof usage.cachedWriteTokens === "number" ? usage.cachedWriteTokens : this.output.usage.cacheWrite;
		const totalTokens = typeof usage.totalTokens === "number"
			? usage.totalTokens
			: input + output + cacheRead + cacheWrite;

		this.output.usage.input = input;
		this.output.usage.output = output;
		this.output.usage.cacheRead = cacheRead;
		this.output.usage.cacheWrite = cacheWrite;
		this.output.usage.totalTokens = totalTokens;
		if (typeof usage.thoughtTokens === "number") {
			this.output.usage.reasoning = usage.thoughtTokens;
		}
	}
}

async function removeTurnResources(bridge: ToolBridge | null, files: AntigravityTurnFiles): Promise<void> {
	await Promise.all([
		...(bridge ? [bridge.close()] : []),
		removeAgentFiles(files),
	]);
}

class AntigravityAuthError extends Error {}

class AntigravityProcess implements LiveProcess {
	toolCallIds: string[] = [];
	private stderr = "";
	private closed = false;
	private stopping = false;
	private killTimer: NodeJS.Timeout | undefined;
	private signal: AbortSignal | undefined;
	private workerOwner: AbortSignal | undefined;
	private admitted: PendingToolCall[] = [];
	private pendingError: string | undefined;
	private contextWindow: number | undefined;
	private acpClient: AcpClient | undefined;
	private acpSessionId: string | undefined;
	private latestConfigOptions: readonly AcpConfigOption[] | undefined;
	private promptStarted = false;

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly bridge: ToolBridge | null,
		private readonly files: AntigravityTurnFiles,
		private turn: AntigravityTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
		private readonly harnessToolNames: ReadonlySet<string>,
	) {}

	start(
		promptBlocks: AcpContentBlock[],
		model: Model<Api>,
		requestedReasoning: ThinkingLevel | undefined,
		testAuthMethodId: string | undefined,
		signal: AbortSignal | undefined,
	): void {
		this.child.once("close", (code: number | null) => this.handleClose(`agy CLI exited with code ${code}`));
		this.child.once("error", (error) => {
			console.error("agy CLI process failed:", error);
			this.turn.fail(START_FAILED_MESSAGE, "error");
			this.handleClose(START_FAILED_MESSAGE);
		});
		this.child.stderr.setEncoding("utf8");
		this.child.stderr.on("data", (chunk: string) => {
			this.stderr = (this.stderr + chunk).slice(-65_536);
		});
		this.child.stdin.on("error", (error) => console.error("agy CLI stdin closed early:", error));

		this.acpClient = new AcpClient(this.child, {
			harnessToolNames: this.harnessToolNames,
			onUpdate: (update) => this.handleUpdate(update),
			onMalformedOutput: (error) => this.fail(error.message),
		});

		this.setSignal(signal);
		if (this.stopping) return;

		void this.runSession(promptBlocks, model, requestedReasoning, testAuthMethodId).catch((error: unknown) => {
			if (this.stopping || this.closed || this.turn.finished) return;
			if (error instanceof AntigravityAuthError) {
				this.fail(error.message);
				return;
			}
			this.fail(error instanceof Error ? error.message : START_FAILED_MESSAGE);
		});
	}

	canContinue(
		owner: symbol,
		sessionId: string | undefined,
		configuration: unknown,
		messages: Message[],
		results: ToolResultMessage[],
	): boolean {
		const conversation = conversationForReuse(messages);
		return !this.stopping && owner === this.owner && !!sessionId && sessionId === this.sessionId
			&& isDeepStrictEqual(configuration, this.configuration)
			&& isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation)
			&& conversation.length === this.conversation.length + this.admitted.length
			&& results.length === this.admitted.length
			&& new Set(results.map((result) => result.toolCallId)).size === results.length
			&& this.admitted.every((call) => results.some((result) => result.toolCallId === call.id && result.toolName === call.name));
	}

	continueTurn(turn: AntigravityTurn, messages: Message[], results: ToolResultMessage[], signal: AbortSignal | undefined): void {
		removeLiveProcess(this);
		const admitted = this.admitted;
		this.admitted = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.turn.setContextWindow(this.contextWindow);
		this.workerOwner = undefined;
		this.setSignal(signal);
		if (this.stopping) return;
		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge?.resolveToolCall(call, result);
		}
		this.flushAdmissions();
	}

	kill(): void {
		this.pendingError = undefined;
		this.workerOwner = undefined;
		this.setSignal(undefined);
		this.stopChild();
	}

	fail(message: string): void {
		if (this.stopping || this.closed) return;
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) this.pendingError = message;
		this.turn.fail(message, "error");
		if (this.pendingError) {
			this.stopChild();
			addLiveProcess(this);
		} else {
			this.kill();
		}
	}

	consumeFailure(owner: symbol, turn: AntigravityTurn): boolean {
		if (owner !== this.owner || !this.pendingError) return false;
		const message = this.pendingError;
		this.pendingError = undefined;
		this.kill();
		turn.fail(message, "error");
		return true;
	}

	flushAdmissions(): void {
		if (this.stopping || this.closed || this.turn.finished) return;
		if (!this.bridge) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;
		if (!this.promptStarted) {
			this.fail("agy CLI called a tool before session/prompt started");
			return;
		}
		if (this.admitted.length > 0) return;

		const calls: ToolCall[] = pending.map((call) => ({
			type: "toolCall",
			id: call.id,
			name: call.name,
			arguments: call.arguments,
		}));
		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		this.turn.admit(calls);
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		if (this.sessionId) {
			addLiveProcess(this);
			const parkedTurn = this.turn;
			const request = this.signal;
			offerWorkerContinuation(request, {
				message: parkedTurn.getMessage(),
				handoff: (owner) => {
					if (this.turn !== parkedTurn || this.signal !== request || (!this.pendingError && (this.stopping || this.closed))) return;
					this.workerOwner = owner;
					this.setSignal(owner);
					return () => {
						if (this.turn === parkedTurn && this.workerOwner === owner) this.kill();
					};
				},
			});
		} else {
			this.kill();
		}
	}

	private async runSession(
		promptBlocks: AcpContentBlock[],
		model: Model<Api>,
		requestedReasoning: ThinkingLevel | undefined,
		testAuthMethodId: string | undefined,
	): Promise<void> {
		const client = this.acpClient;
		if (!client) return;

		const initResult = await client.request<AcpInitializeResult>("initialize", {
			protocolVersion: 1,
			clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
			clientInfo: { name: "learnharness", version: "1.0.0" },
		});
		if (this.stopping || this.closed) return;

		const newSessionParams = {
			cwd: this.files.cwd,
			mcpServers: this.bridge ? [this.bridge.mcpServerSpec] : [],
		};

		let newResult: AcpNewSessionResult;
		try {
			newResult = await client.request<AcpNewSessionResult>("session/new", newSessionParams);
		} catch (error) {
			if (!isAuthenticationRequiredError(error)) throw error;
			const supportsTestAuth = !!testAuthMethodId
				&& Array.isArray(initResult?.authMethods)
				&& initResult.authMethods.some((m) => m?.id === testAuthMethodId);
			if (!supportsTestAuth) {
				throw new AntigravityAuthError(AntigravityError.NotSignedIn);
			}
			try {
				await client.request("authenticate", { methodId: testAuthMethodId });
				newResult = await client.request<AcpNewSessionResult>("session/new", newSessionParams);
			} catch (retryError) {
				if (isAuthenticationRequiredError(retryError)) {
					throw new AntigravityAuthError(AntigravityError.NotSignedIn);
				}
				throw retryError;
			}
		}
		if (this.stopping || this.closed) return;

		if (!isPlainRecord(newResult) || typeof newResult.sessionId !== "string" || !newResult.sessionId) {
			throw new Error("agy CLI returned an invalid session/new response");
		}
		this.acpSessionId = newResult.sessionId;
		if (Array.isArray(newResult.configOptions)) {
			this.latestConfigOptions = newResult.configOptions;
			this.discoverModelsFromConfig(newResult.configOptions);
		}

		const modelOption = findConfigOption(this.latestConfigOptions, "model");
		const setModelResult = await client.request<AcpSetConfigOptionResult>("session/set_config_option", {
			sessionId: this.acpSessionId,
			configId: modelOption?.id ?? "model",
			value: model.id,
		});
		if (this.stopping || this.closed) return;

		if (Array.isArray(setModelResult?.configOptions)) {
			this.latestConfigOptions = setModelResult.configOptions;
			this.discoverModelsFromConfig(setModelResult.configOptions);
		}

		const thoughtOption = findConfigOption(this.latestConfigOptions, "thought_level");
		const advertised = thoughtOption?.options
			? flattenSelectOptions(thoughtOption.options).map((opt) => opt.value)
			: undefined;
		if (Array.isArray(this.latestConfigOptions)) {
			recordDiscoveredAntigravityThinkingLevels(model.id, advertised ?? []);
		}
		if (!Array.isArray(this.latestConfigOptions) || (thoughtOption && (!advertised || advertised.length > 0))) {
			const chosenEffort = mapThinkingEffort(model, requestedReasoning, advertised);
			await client.request<AcpSetConfigOptionResult>("session/set_config_option", {
				sessionId: this.acpSessionId,
				configId: thoughtOption?.id ?? "thought_level",
				value: chosenEffort,
			});
			if (this.stopping || this.closed) return;
		}

		this.promptStarted = true;
		const promptResult = await client.request<AcpPromptResult>("session/prompt", {
			sessionId: this.acpSessionId,
			prompt: promptBlocks,
		});
		this.handlePromptResponse(promptResult);
	}

	private discoverModelsFromConfig(configOptions: readonly AcpConfigOption[]): void {
		const modelOption = findConfigOption(configOptions, "model");
		if (modelOption?.options) {
			recordDiscoveredAntigravityModels(flattenSelectOptions(modelOption.options));
		}
	}

	private handleUpdate(update: Record<string, unknown>): void {
		if (this.stopping || this.closed) return;
		const kind = update.sessionUpdate;
		if (kind === "config_option_update" && Array.isArray(update.configOptions)) {
			const options = update.configOptions as AcpConfigOption[];
			this.latestConfigOptions = options;
			this.discoverModelsFromConfig(options);
			return;
		}
		if (kind === "usage_update") {
			if (typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0) {
				this.contextWindow = update.size;
				this.turn.setContextWindow(update.size);
			}
			return;
		}
		if (this.turn.finished) {
			if (kind === "agent_thought_chunk" || kind === "agent_message_chunk") {
				this.fail("agy CLI moved on while harness tool calls were waiting for results");
			}
			return;
		}
		if (kind === "agent_thought_chunk") {
			const text = extractChunkText(update);
			if (text !== null) this.turn.appendThinking(text);
		} else if (kind === "agent_message_chunk") {
			const text = extractChunkText(update);
			if (text !== null) this.turn.appendText(text);
		}
	}

	private handlePromptResponse(result: AcpPromptResult | undefined): void {
		if (this.stopping || this.closed) return;
		if (this.turn.finished) {
			if (this.admitted.length > 0) {
				this.fail("agy CLI moved on while harness tool calls were waiting for results");
			}
			return;
		}

		const stopReason = result?.stopReason;
		const usage = result?.usage;
		if (stopReason === "end_turn") {
			this.turn.complete("stop", usage);
			this.kill();
		} else if (stopReason === "max_tokens") {
			this.turn.complete("length", usage);
			this.kill();
		} else if (stopReason === "cancelled") {
			this.turn.fail(ABORT_MESSAGE, "aborted", usage);
			this.kill();
		} else if (!stopReason) {
			this.fail(NO_STOP_REASON_MESSAGE);
		} else {
			this.fail(`Unhandled stop reason: ${stopReason}`);
		}
	}

	private readonly abort = () => {
		if (this.acpSessionId) {
			this.acpClient?.notify("session/cancel", { sessionId: this.acpSessionId });
		}
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.abort);
		this.signal = signal;
		signal?.addEventListener("abort", this.abort, { once: true });
		if (signal?.aborted) this.abort();
	}

	private stopChild(): void {
		removeLiveProcess(this);
		if (this.stopping || this.closed) return;
		this.stopping = true;
		this.acpClient?.close(new Error("agy CLI stopped"));
		this.child.kill();
		this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), 1000);
		this.killTimer.unref();
	}

	private handleClose(message: string): void {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.killTimer);
		this.acpClient?.close(new Error(message));
		removeLiveProcess(this);
		if (this.pendingError) addLiveProcess(this);
		if (!this.pendingError || !this.workerOwner) this.setSignal(undefined);
		if (this.stderr.trim()) console.error("agy CLI stderr:", this.stderr.trim());
		this.turn.endOnClose(message);
		removeTurnResources(this.bridge, this.files).catch((error: unknown) => {
			console.error("agy CLI cleanup failed:", error);
		});
	}
}

function continueLiveProcess(
	turn: AntigravityTurn,
	owner: symbol,
	sessionId: string | undefined,
	configuration: unknown,
	messages: Message[],
	signal: AbortSignal | undefined,
): boolean {
	const assistantIndex = messages.findLastIndex((message) => message.role === "assistant");
	const assistant = messages[assistantIndex];
	if (assistant?.role !== "assistant") return false;
	const ids = assistant.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
	const process = getLiveProcess(ids, owner, sessionId);
	if (!(process instanceof AntigravityProcess)) return false;
	if (process.consumeFailure(owner, turn)) return true;
	const trailing = messages.slice(assistantIndex + 1);
	const results = trailing.filter((message) => message.role === "toolResult");
	if (trailing.length !== results.length || !process.canContinue(owner, sessionId, configuration, messages, results)) {
		process.kill();
		return false;
	}
	process.continueTurn(turn, messages, results, signal);
	return true;
}

export interface AntigravityStreamTestOptions {
	buildEnv?: () => NodeJS.ProcessEnv;
	authMethodId?: string;
}

/** External agy processes use the user's Antigravity subscription login only:
 * strip both LearnHarness injections and ambient OS Gemini/Google API keys. */
export function toAntigravityEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env = externalCliEnv(baseEnv);
	delete env.GEMINI_API_KEY;
	delete env.GOOGLE_API_KEY;
	delete env.GOOGLE_GEMINI_API_KEY;
	delete env.GOOGLE_GEMINI_BASE_URL;
	return env;
}

async function startProcess(
	runAntigravity: RunAntigravity,
	turn: AntigravityTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	owner: symbol,
	configuration: unknown,
	env: NodeJS.ProcessEnv,
	testAuthMethodId: string | undefined,
): Promise<void> {
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		return;
	}

	const input = toAntigravityInput(context.messages);
	const harnessToolNames = new Set(input.tools.map((tool) => tool.name));
	let cliProcess: AntigravityProcess | undefined;

	const bridge = input.tools.length > 0
		? await createToolBridge(input.tools, {
			onCall: () => cliProcess?.flushAdmissions(),
			onError: (error) => cliProcess?.fail(error.message),
		})
		: null;

	let files: AntigravityTurnFiles;
	try {
		files = await createAgentFiles(input.systemPrompt, input.tools);
	} catch (error) {
		await bridge?.close();
		throw error;
	}

	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		await removeTurnResources(bridge, files);
		return;
	}

	let child: ChildProcessWithoutNullStreams | null;
	try {
		child = await runAntigravity([...ANTIGRAVITY_CLI_ARGS], { cwd: files.cwd, env, signal: options?.signal });
	} catch (error) {
		await removeTurnResources(bridge, files);
		throw error;
	}

	if (!child) {
		turn.fail(AntigravityError.CliNotFound, "error");
		await removeTurnResources(bridge, files);
		return;
	}

	cliProcess = new AntigravityProcess(
		child,
		bridge,
		files,
		turn,
		owner,
		options?.sessionId,
		configuration,
		structuredClone(conversationForReuse(context.messages)),
		harnessToolNames,
	);
	cliProcess.start(input.promptBlocks, model, options?.reasoning, testAuthMethodId, options?.signal);
}

export function createAntigravityStreamFunction(
	runAntigravity: RunAntigravity,
	testOptions?: AntigravityStreamTestOptions,
): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("antigravity stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AntigravityTurn(stream, model);

		const env = testOptions?.buildEnv ? testOptions.buildEnv() : toAntigravityEnv();
		const configuration = {
			request: configurationForReuse(model, context, mapThinkingEffort(model, options?.reasoning)),
			env,
		};
		if (continueLiveProcess(turn, owner, options?.sessionId, configuration, context.messages, options?.signal)) {
			return stream;
		}

		startProcess(runAntigravity, turn, model, context, options, owner, configuration, env, testOptions?.authMethodId).catch((error: unknown) => {
			console.error("agy CLI turn failed:", error);
			turn.fail(
				options?.signal?.aborted
					? ABORT_MESSAGE
					: error instanceof AntigravityLaunchError
						? error.message
						: START_FAILED_MESSAGE,
				options?.signal?.aborted ? "aborted" : "error",
			);
		});

		return stream;
	};
}

export const streamAntigravity = createAntigravityStreamFunction(createAntigravityLauncher());
