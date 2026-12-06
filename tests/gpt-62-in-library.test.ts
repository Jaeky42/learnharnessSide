import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { piModels } from "../src/agent/models.ts";
import { refreshConnectionCatalog } from "../src/server/model-catalog.ts";
import { chatGPTModels } from "../src/agent/chatgpt-bridge.ts";

const ASTRA = "gpt-6.2-astra", SOL = "gpt-6.2-sol", BASE = "gpt-6.1-sol";
const DROPPED = (id: string) => `the model library dropped ${id}: the fork's GPT-6.2 extras were removed in the 0.8.0 merge because pi-ai 1.7.0 lists both ids; if a newer library lost one, restore src/agent/extra-models.ts`;

test("the openai provider lists both GPT-6.2 ids exactly once", () => {
	for (const list of [piModels().getModels("openai"), piModels().getAllModels("openai")]) {
		for (const id of [ASTRA, SOL]) {
			assert.equal(list.filter((m) => m.id === id && m.api === "openai-responses").length, 1, DROPPED(id));
		}
	}
});

// --- the real ChatGPT refresh path, with a scripted desktop IPC ---
const send = Object.getOwnPropertyDescriptor(process, "send"), connected = Object.getOwnPropertyDescriptor(process, "connected");
const desktopMarker = process.env.LH_DESKTOP_SERVER, desktopSecret = process.env.LH_DESKTOP_API_SECRET;
const pending: any[] = [];
const ipc = (m: unknown) => (process.emit as (name: string, value: unknown) => boolean)("message", m);
const status = (account: string) => ({ available: true, pending: false, allowBackgroundUse: true, activeId: account, accounts: [{ id: account, connected: true, background: false, planEnabled: true }], error: null });

before(() => {
	process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
	Object.defineProperty(process, "connected", { configurable: true, value: true });
	Object.defineProperty(process, "send", { configurable: true, value: (m: unknown, cb?: () => void) => { pending.push(m); cb?.(); return true; } });
});
after(() => {
	if (desktopMarker === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = desktopMarker;
	if (desktopSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = desktopSecret;
	if (send) Object.defineProperty(process, "send", send); else delete process.send;
	if (connected) Object.defineProperty(process, "connected", connected); else delete (process as { connected?: boolean }).connected;
});

test("refreshConnectionCatalog lists both ids for an account that offers them", async () => {
	const refresh = refreshConnectionCatalog("chatgpt");
	await new Promise((r) => setImmediate(r));
	const request = pending.at(-1);
	const models = [BASE, ASTRA, SOL].map((id) => ({ id, name: id }));
	ipc({ channel: "lh:chatgpt", id: request.id, op: request.op, ok: true, value: { epoch: 500, authorityRevision: 1, revision: 1, status: status("A"), accountId: "A", models } });
	await refresh;
	const ids = chatGPTModels().map((m) => m.id);
	for (const id of [ASTRA, SOL]) assert.equal(ids.filter((x) => x === id).length, 1, DROPPED(id));
});
