import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";

import { BRIDGE_SERVER_NAME, type AcpMcpServerHttp } from "./tool-bridge.ts";

export type AcpSelectOption = { value: string; name: string };

export type AcpConfigOption = {
	id: string;
	name?: string;
	category?: string;
	type?: string;
	currentValue?: string;
	options?: unknown[];
};

export type AcpAuthMethod = {
	id: string;
	name?: string;
	description?: string;
};

export type AcpInitializeResult = {
	protocolVersion?: number;
	authMethods?: AcpAuthMethod[];
};

export type AcpNewSessionResult = {
	sessionId: string;
	configOptions?: AcpConfigOption[];
};

export type AcpSetConfigOptionResult = {
	configOptions?: AcpConfigOption[];
};

export type AcpUsage = {
	inputTokens?: number;
	outputTokens?: number;
	cachedReadTokens?: number;
	cachedWriteTokens?: number;
	thoughtTokens?: number;
	totalTokens?: number;
};

export type AcpPromptResult = {
	stopReason?: string;
	usage?: AcpUsage;
};

export type AcpPermissionOption = {
	optionId: string;
	name?: string;
	kind?: string;
};

export type AcpPermissionToolCall = {
	name?: string;
	rawInput?: Record<string, unknown>;
	args?: Record<string, unknown>;
	[key: string]: unknown;
};

export type AcpPermissionOutcome =
	| { outcome: "selected"; optionId: string }
	| { outcome: "cancelled" };

export class JsonRpcError extends Error {
	constructor(
		readonly code: number,
		message: string,
		readonly data?: unknown,
	) {
		super(message);
		this.name = "JsonRpcError";
	}
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isAuthenticationRequiredError(error: unknown): boolean {
	return error instanceof JsonRpcError
		&& (error.code === -32000 || /authentication required|not signed in/i.test(error.message));
}

export function flattenSelectOptions(raw: unknown): AcpSelectOption[] {
	if (!Array.isArray(raw)) return [];
	const out: AcpSelectOption[] = [];
	for (const entry of raw) {
		if (!isPlainRecord(entry)) continue;
		if (typeof entry.value === "string") {
			out.push({
				value: entry.value,
				name: typeof entry.name === "string" ? entry.name : entry.value,
			});
		} else if (Array.isArray(entry.options)) {
			out.push(...flattenSelectOptions(entry.options));
		}
	}
	return out;
}

export function extractChunkText(update: Record<string, unknown>): string | null {
	const content = update.content;
	if (isPlainRecord(content) && content.type === "text" && typeof content.text === "string") {
		return content.text;
	}
	return null;
}

const MCP_PREFIX = `mcp_${BRIDGE_SERVER_NAME}_`;

export function isPermissionAllowed(
	toolCall: AcpPermissionToolCall | undefined,
	harnessToolNames: ReadonlySet<string>,
): boolean {
	if (!isPlainRecord(toolCall) || typeof toolCall.name !== "string") return false;
	const rawInput = isPlainRecord(toolCall.rawInput) ? toolCall.rawInput : undefined;
	const args = isPlainRecord(toolCall.args) ? toolCall.args : undefined;

	if (toolCall.name === "call_mcp_tool") {
		const rawServer = rawInput?.ServerName;
		const argServer = args?.ServerName;
		if (rawServer !== undefined && rawServer !== BRIDGE_SERVER_NAME) return false;
		if (argServer !== undefined && argServer !== BRIDGE_SERVER_NAME) return false;
		if (rawServer !== BRIDGE_SERVER_NAME && argServer !== BRIDGE_SERVER_NAME) return false;

		const rawTool = rawInput?.ToolName;
		const argTool = args?.ToolName;
		if (rawTool !== undefined && argTool !== undefined && rawTool !== argTool) return false;
		const toolName = rawTool ?? argTool;
		return typeof toolName === "string" && harnessToolNames.has(toolName);
	}

	if (toolCall.name.startsWith(MCP_PREFIX)) {
		const target = toolCall.name.slice(MCP_PREFIX.length);
		if (!target || !harnessToolNames.has(target)) return false;
		if (rawInput?.ServerName !== undefined && rawInput.ServerName !== BRIDGE_SERVER_NAME) return false;
		if (args?.ServerName !== undefined && args.ServerName !== BRIDGE_SERVER_NAME) return false;
		if (rawInput?.ToolName !== undefined && rawInput.ToolName !== target) return false;
		if (args?.ToolName !== undefined && args.ToolName !== target) return false;
		return true;
	}

	return false;
}

export function selectPermissionOutcome(
	options: readonly AcpPermissionOption[] | undefined,
	allowed: boolean,
): AcpPermissionOutcome {
	const list = Array.isArray(options) ? options : [];
	if (allowed) {
		const allowOnce = list.find((opt) => isPlainRecord(opt) && opt.kind === "allow_once" && typeof opt.optionId === "string");
		if (allowOnce) return { outcome: "selected", optionId: allowOnce.optionId };
		// Fail closed if no explicit allow_once option was provided.
	}
	const rejectOnce = list.find((opt) => isPlainRecord(opt) && opt.kind === "reject_once" && typeof opt.optionId === "string");
	if (rejectOnce) return { outcome: "selected", optionId: rejectOnce.optionId };
	return { outcome: "cancelled" };
}

type PendingRequest = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

type AcpClientCallbacks = {
	harnessToolNames: ReadonlySet<string>;
	onUpdate(update: Record<string, unknown>): void;
	onMalformedOutput(error: Error): void;
};

export type AcpSessionNewParams = {
	cwd: string;
	mcpServers: AcpMcpServerHttp[];
};

export class AcpClient {
	private nextId = 1;
	private closed = false;
	private readonly pending = new Map<string | number, PendingRequest>();
	private readonly rl: Interface;

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly callbacks: AcpClientCallbacks,
	) {
		this.rl = createInterface({ input: this.child.stdout });
		this.rl.on("line", (line) => this.handleLine(line));
	}

	request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
		if (this.closed) return Promise.reject(new Error("ACP client is closed"));
		if (!this.child.stdin.writable || this.child.stdin.destroyed) {
			return Promise.reject(new Error("agy CLI stdin is not writable"));
		}

		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, {
				resolve: (value) => resolve(value as T),
				reject,
			});
			this.write({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
		});
	}

	notify(method: string, params?: Record<string, unknown>): void {
		if (this.closed || !this.child.stdin.writable || this.child.stdin.destroyed) return;
		this.write({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
	}

	close(reason: Error = new Error("ACP connection closed")): void {
		if (this.closed) return;
		this.closed = true;
		this.rl.close();
		for (const entry of this.pending.values()) entry.reject(reason);
		this.pending.clear();
	}

	private write(payload: object): void {
		if (this.closed || !this.child.stdin.writable || this.child.stdin.destroyed) return;
		this.child.stdin.write(`${JSON.stringify(payload)}\n`);
	}

	private handleLine(line: string): void {
		if (this.closed || !line.trim()) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			this.callbacks.onMalformedOutput(new Error("agy CLI emitted malformed stream output"));
			return;
		}
		if (!isPlainRecord(parsed)) {
			this.callbacks.onMalformedOutput(new Error("agy CLI emitted malformed stream output"));
			return;
		}

		const id = typeof parsed.id === "string" || typeof parsed.id === "number" ? parsed.id : undefined;
		const method = typeof parsed.method === "string" ? parsed.method : undefined;

		// Response to one of our outgoing JSON-RPC requests.
		if (id !== undefined && method === undefined) {
			const entry = this.pending.get(id);
			if (!entry) return;
			this.pending.delete(id);
			if (isPlainRecord(parsed.error)) {
				const code = typeof parsed.error.code === "number" ? parsed.error.code : -32000;
				const message = typeof parsed.error.message === "string" ? parsed.error.message : "ACP request failed";
				entry.reject(new JsonRpcError(code, message, parsed.error.data));
			} else {
				entry.resolve(parsed.result);
			}
			return;
		}

		// Inbound JSON-RPC request from the agent requiring a response.
		if (id !== undefined && method !== undefined) {
			const params = isPlainRecord(parsed.params) ? parsed.params : undefined;
			if (method === "session/request_permission") {
				const toolCall = params && isPlainRecord(params.toolCall) ? (params.toolCall as AcpPermissionToolCall) : undefined;
				const options = params && Array.isArray(params.options) ? (params.options as AcpPermissionOption[]) : undefined;
				const allowed = isPermissionAllowed(toolCall, this.callbacks.harnessToolNames);
				const outcome = selectPermissionOutcome(options, allowed);
				this.write({ jsonrpc: "2.0", id, result: { outcome } });
				return;
			}
			this.write({
				jsonrpc: "2.0",
				id,
				error: { code: -32601, message: "Method not allowed" },
			});
			return;
		}

		// Inbound JSON-RPC notification.
		if (method === "session/update") {
			const params = isPlainRecord(parsed.params) ? parsed.params : undefined;
			const update = params && isPlainRecord(params.update) ? params.update : undefined;
			if (update) this.callbacks.onUpdate(update);
		}
	}
}
