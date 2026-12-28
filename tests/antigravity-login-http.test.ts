import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fauxAssistantMessage, type Api, type Model } from "@earendil-works/pi-ai";
import type { AntigravityLoginDeps } from "../src/server/antigravity-login.ts";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-antigravity-test-"));
const DATA = path.join(TMP, "data");
process.env.LH_DATA_DIR = DATA;
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const { SETTINGS_FILE } = await import("../config.ts");
const { ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } = await import("../src/core/contracts/antigravity.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { ANTIGRAVITY_API } = await import("../src/agent/antigravity/constants.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { antigravityAvailable, antigravityBackgroundAllowed, antigravityEnabled, clearAntigravityCatalogCache, refreshAntigravityCatalog } = await import("../src/server/antigravity-config.ts");
const { createAntigravityLogin, parseAntigravityAccount } = await import("../src/server/antigravity-login.ts");
const { antigravityControlResponse, antigravityOpenResponse, antigravityStatusResponse } = await import("../src/server/antigravity-http.ts");
const { GET: routeGet, POST: routePost } = await import("../app/api/antigravity/route.ts");
const { GET: routeOpenGet } = await import("../app/api/antigravity/open/route.ts");
const { parseAntigravitySettingsBody, SETTINGS_SECTIONS } = await import("../src/server/settings-body.ts");
const { PUT: putSettingsSection } = await import("../app/api/settings/[section]/route.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { catalogContextLimits, catalogProviders, toModelDto } = await import("../src/server/model-catalog.ts");
const { callCost, jobCost, sessionCost, turnCost } = await import("../src/server/pricing.ts");
const { SIDE_CONTEXT_BUDGET_ERROR, sideContextWindow } = await import("../src/server/side-context-budget.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { stores } = await import("../src/server/stores.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { GATE_HEADER, SCOPE_HEADER } = await import("../src/server/server-auth.ts");
const { piModels } = await import("../src/agent/models.ts");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 5000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("timed out waiting");
		await sleep(15);
	}
}

function deferred<T = void>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const FAKE_AGY = path.join(TMP, "fake-agy.mjs");
fs.writeFileSync(
	FAKE_AGY,
	`
import fs from "node:fs";
import readline from "node:readline";
const args = process.argv.slice(2).join(" ");
if (args === "--version") {
	console.log(process.env.FAKE_AGY_VERSION || "${ANTIGRAVITY_MINIMUM_VERSION}");
	process.exit(0);
}
if (process.argv[2] === "acp") {
	const rl = readline.createInterface({ input: process.stdin });
	rl.on("line", (line) => {
		const { id, method } = JSON.parse(line);
		if (method === "initialize") {
			console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: process.env.FAKE_AGY_VERSION || "${ANTIGRAVITY_MINIMUM_VERSION}" }, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} } } } }));
		} else if (method === "session/new") {
			console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { sessionId: "fake-cat", configOptions: [{ id: "model", type: "select", currentValue: "gemini-3.1-pro", options: [{ value: "gemini-3.1-pro", name: "Gemini 3.1 Pro" }] }] } }));
		} else if (method === "session/close") {
			console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
		}
	});
} else if (args === "login --status") {
	if (process.env.FAKE_SIGNED_IN === "1") {
		if (process.env.FAKE_ACCOUNT) console.log("Signed in as " + process.env.FAKE_ACCOUNT + ".");
		process.exit(0);
	}
	process.exit(1);
} else if (args === "logout") {
	console.log("Logged out");
	process.exit(0);
} else if (args === "login --no-browser") {
	if (process.env.FAKE_MODE === "early-exit") process.exit(1);
	process.stdout.write("Open this URL in your browser:\\nhttps://accounts.google.com/o/oauth2/v2/auth?client_id=test&scope=openid&state=s1\\nEnter authorization code: ");
	process.stdin.setEncoding("utf8");
	let buffer = "";
	process.stdin.on("data", (chunk) => {
		buffer += chunk;
		if (!buffer.includes("\\n")) return;
		const code = buffer.trim();
		if (code === "good-auth-code") {
			if (process.env.FAKE_MARK_FILE) {
				fs.writeFileSync(process.env.FAKE_MARK_FILE, "1");
			}
			setTimeout(() => process.exit(0), Number(process.env.FAKE_EXIT_DELAY || 10));
		} else if (code === "exit-unconfirmed") {
			setTimeout(() => process.exit(0), 10);
		} else {
			process.stderr.write("Invalid authorization code\\n");
			setTimeout(() => process.exit(1), 10);
		}
	});
} else {
	process.exit(2);
}
`,
);

function makeDeps(opts: {
	isServer?: boolean;
	installed?: boolean;
	env?: Record<string, string>;
	markFile?: string;
	install?: () => Promise<boolean>;
	now?: () => number;
} = {}) {
	let installed = opts.installed ?? true;
	let memSettings = readSettings();
	const runs: string[][] = [];
	const deps: AntigravityLoginDeps = {
		isServer: () => opts.isServer ?? false,
		binary: () => (installed ? FAKE_AGY : null),
		inspectInstallation: async () => {
			if (!installed) return { state: "not-found", version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION };
			const r = await deps.run(FAKE_AGY, ["--version"]);
			const v = r.stdout.trim().replace(/^agy\s+/, "");
			const parts = v.split(".").map(Number);
			const min = ANTIGRAVITY_MINIMUM_VERSION.split(".").map(Number);
			const diff = parts.findIndex((p, i) => p !== min[i]);
			const meets = diff === -1 || parts[diff]! > min[diff]!;
			return { state: meets ? "meets-minimum" : "update-required", version: v, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION };
		},
		spawn: (binary, args) =>
			spawn(process.execPath, [binary, ...args], {
				env: { ...process.env, ...opts.env, ...(opts.markFile ? { FAKE_MARK_FILE: opts.markFile } : {}) },
				stdio: "pipe",
			}),
		run: (binary, args) =>
			new Promise((resolve) => {
				runs.push(args);
				const signedInFromMark = opts.markFile && fs.existsSync(opts.markFile) ? "1" : undefined;
				const child = spawn(process.execPath, [binary, ...args], {
					env: {
						...process.env,
						...opts.env,
						...(signedInFromMark ? { FAKE_SIGNED_IN: signedInFromMark } : {}),
					},
				});
				let stdout = "";
				child.stdout.on("data", (c) => {
					stdout += c;
				});
				child.on("close", (code) => resolve({ code, stdout }));
			}),
		install: opts.install ?? (async () => false),
		readSettings: () => memSettings,
		writeSettings: (raw) => {
			memSettings = writeSettings(raw);
			return memSettings;
		},
		now: opts.now ?? Date.now,
	};
	return {
		deps,
		runs,
		setInstalled(next: boolean) {
			installed = next;
		},
		getSettings() {
			return memSettings;
		},
	};
}

function withTempBin(hasAgy: boolean, fn: () => void | Promise<void>) {
	const savedPath = process.env.PATH;
	const savedHome = process.env.HOME;
	const savedLocalAppData = process.env.LOCALAPPDATA;
	const dir = fs.mkdtempSync(path.join(TMP, "bin-"));
	process.env.PATH = dir;
	process.env.HOME = dir;
	process.env.LOCALAPPDATA = dir;
	if (hasAgy) {
		const binName = process.platform === "win32" ? "agy.exe" : "agy";
		fs.writeFileSync(
			path.join(dir, binName),
			`#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_AGY)} "$@"\n`,
			{ mode: 0o755 },
		);
	}
	return Promise.resolve()
		.then(fn)
		.finally(() => {
			if (savedPath === undefined) delete process.env.PATH;
			else process.env.PATH = savedPath;
			if (savedHome === undefined) delete process.env.HOME;
			else process.env.HOME = savedHome;
			if (savedLocalAppData === undefined) delete process.env.LOCALAPPDATA;
			else process.env.LOCALAPPDATA = savedLocalAppData;
			fs.rmSync(dir, { recursive: true, force: true });
		});
}

describe("antigravity config & settings section parser", () => {
	it("parses antigravity settings strictly and preserves unrelated sections on PUT /api/settings/antigravity", async () => {
		assert.ok("antigravity" in SETTINGS_SECTIONS);
		assert.deepEqual(parseAntigravitySettingsBody({}), { ok: true, settings: {} });
		assert.deepEqual(parseAntigravitySettingsBody({ enabled: true, allowBackgroundUse: false }), {
			ok: true,
			settings: { enabled: true, allowBackgroundUse: false },
		});
		for (const bad of [true, null, [], "on", { enabled: "true" }, { allowBackgroundUse: 1 }, { enabled: true, extra: 1 }]) {
			assert.equal(parseAntigravitySettingsBody(bad).ok, false);
		}

		await withTempBin(true, async () => {
			clearAntigravityCatalogCache();
			writeSettings({ version: 1, graph: { enabled: false }, models: { strong: { model: { provider: "openai", id: "gpt-5" } } } });
			assert.equal(antigravityEnabled(), false);
			assert.equal(antigravityBackgroundAllowed(), true);
			assert.equal(antigravityAvailable(), false);

			const badRes = await putSettingsSection(
				new Request("http://127.0.0.1:3000/api/settings/antigravity", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ enabled: true, bogus: 1 }),
				}),
				{ params: Promise.resolve({ section: "antigravity" }) },
			);
			assert.equal(badRes.status, 400);

			const okRes = await putSettingsSection(
				new Request("http://127.0.0.1:3000/api/settings/antigravity", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ enabled: true, allowBackgroundUse: false }),
				}),
				{ params: Promise.resolve({ section: "antigravity" }) },
			);
			assert.equal(okRes.status, 200);
			assert.equal(antigravityEnabled(), true);
			assert.equal(antigravityBackgroundAllowed(), false);
			assert.equal((await refreshAntigravityCatalog({ force: true })).state, "meets-minimum");
			assert.equal(antigravityAvailable(), true);
			assert.deepEqual(readSettings()?.graph, { enabled: false });

			// FORK (antigravity): omitting allowBackgroundUse in PUT /api/settings/antigravity
			// MUST preserve an explicit allowBackgroundUse: false refusal.
			const toggleRes = await putSettingsSection(
				new Request("http://127.0.0.1:3000/api/settings/antigravity", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ enabled: true }),
				}),
				{ params: Promise.resolve({ section: "antigravity" }) },
			);
			assert.equal(toggleRes.status, 200);
			assert.equal(antigravityBackgroundAllowed(), false);
			assert.equal(readSettings()?.antigravity?.allowBackgroundUse, false);

			const resetRes = await putSettingsSection(
				new Request("http://127.0.0.1:3000/api/settings/antigravity", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({}),
				}),
				{ params: Promise.resolve({ section: "antigravity" }) },
			);
			assert.equal(resetRes.status, 200);
			assert.equal(antigravityEnabled(), false);
			assert.equal(antigravityBackgroundAllowed(), false, "empty PUT must not clear an explicit false refusal");
			assert.equal(antigravityAvailable(), false);

			const optInRes = await putSettingsSection(
				new Request("http://127.0.0.1:3000/api/settings/antigravity", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ enabled: false, allowBackgroundUse: true }),
				}),
				{ params: Promise.resolve({ section: "antigravity" }) },
			);
			assert.equal(optInRes.status, 200);
			assert.equal(antigravityBackgroundAllowed(), true);
		});
	});
});

describe("catalog, pricing, keys, side context budget & background consent wiring", () => {
	it("wires providerKeyPresent, catalogProviders, toModelDto, catalogContextLimits, and pricing for antigravity", async () => {
		await withTempBin(true, async () => {
			clearAntigravityCatalogCache();
			writeSettings({ version: 1, antigravity: { enabled: true } });
			assert.equal(providerKeyPresent(ANTIGRAVITY_PROVIDER), false, "cold catalog is not available until discovered");
			await refreshAntigravityCatalog({ force: true });
			assert.equal(providerKeyPresent(ANTIGRAVITY_PROVIDER), true);
			assert.deepEqual(catalogProviders().find((p) => p.id === ANTIGRAVITY_PROVIDER), {
				id: ANTIGRAVITY_PROVIDER,
				envVar: "",
				keyPresent: true,
			});
			assert.equal(catalogContextLimits().get(`${ANTIGRAVITY_PROVIDER}:gemini-3.1-pro`), 1_048_576);
			assert.equal(piModels().getProvider(ANTIGRAVITY_PROVIDER), undefined, "single native registration only");

			writeSettings({ version: 1, antigravity: { enabled: false } });
			assert.equal(providerKeyPresent(ANTIGRAVITY_PROVIDER), false);
			assert.equal(catalogProviders().find((p) => p.id === ANTIGRAVITY_PROVIDER)?.keyPresent, false);
		});

		await withTempBin(false, () => {
			writeSettings({ version: 1, antigravity: { enabled: true } });
			assert.equal(providerKeyPresent(ANTIGRAVITY_PROVIDER), false);
			assert.equal(catalogProviders().find((p) => p.id === ANTIGRAVITY_PROVIDER)?.keyPresent, false);
		});

		const placeholder: Model<Api> = {
			...modelFromAntigravityOffer({ id: "gemini-3-pro", name: "Gemini 3 Pro" }),
			cost: { input: 99, output: 99, cacheRead: 99, cacheWrite: 99 },
			contextWindow: 1_000_000,
			maxTokens: 64_000,
		};
		const dto = toModelDto(placeholder);
		assert.equal(dto.cost, null);
		assert.equal(dto.contextWindow, 1_000_000);
		assert.equal(dto.maxTokens, 64_000);
		setAntigravityModels([]);

		assert.equal(callCost({ inputTokens: 1000, outputTokens: 200 }, `${ANTIGRAVITY_PROVIDER}:gemini-3-pro`), null);
		const turn = {
			id: "t1",
			messageId: "m1",
			at: "2026-12-11T00:00:00Z",
			model: `${ANTIGRAVITY_PROVIDER}:gemini-3-pro`,
			steps: [{ inputTokens: 1000, outputTokens: 200, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined }],
		};
		assert.equal(turnCost(turn), null);
		const sessionPricing = sessionCost({ turns: [turn] });
		assert.equal(sessionPricing.unpriced, 0);
		assert.equal(sessionPricing.subscription, 1);
		assert.deepEqual(sessionPricing.subscriptionProviders, ["Google Antigravity"]);
		assert.equal(jobCost({ usage: { model: `${ANTIGRAVITY_PROVIDER}:gemini-3-pro`, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, steps: 1 } }), null);
	});

	it("uses cliContextWindowOf and local refusal recovery for antigravity in sideContextWindow", () => {
		const selected = { provider: ANTIGRAVITY_PROVIDER, id: "gemini-3-pro" };
		const stamp = { provider: ANTIGRAVITY_PROVIDER, api: ANTIGRAVITY_API, model: "gemini-3-pro" };
		const report = { ...fauxAssistantMessage("Explanation"), ...stamp, id: "r1", cliContextWindow: 500_000 };
		const local = {
			...fauxAssistantMessage("", { stopReason: "error", errorMessage: SIDE_CONTEXT_BUDGET_ERROR }),
			...stamp,
			id: "l1",
		};
		const marker = newCompactionMarker("Summary", { firstKeptMessageId: report.id, tokensBefore: 40_000, at: "2026-12-11T00:00:00Z" });

		assert.equal(sideContextWindow([report], selected, 128_000, false), 500_000);
		assert.equal(sideContextWindow([], selected, 500_000, false), undefined);
		assert.equal(sideContextWindow([report, local], selected, undefined, true), 500_000);
		assert.equal(sideContextWindow([report, local], selected, undefined, false), undefined);
		assert.equal(sideContextWindow([report, marker, local], selected, undefined, true), undefined);
	});

	it("gates automatic steers on antigravityBackgroundAllowed and availability in chat-handler", async () => {
		const chat = stores.chatStore.createChat("Antigravity background gate test");
		try {
			await withTempBin(true, async () => {
				clearAntigravityCatalogCache();
				writeSettings({
					version: 1,
					antigravity: { enabled: true, allowBackgroundUse: false },
					models: { strong: { model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-3.1-pro" } } },
				});
				await refreshAntigravityCatalog({ force: true });
				const res = await handleChatInput(chat.id, {
					type: "steers",
					steers: [{ id: "steer_1", role: "custom", customType: "subagent-steer", content: "follow up", display: true, details: {}, timestamp: Date.now() }],
				});
				assert.equal(res.status, 403);
				assert.match((await res.json() as { error: string }).error, /Background use is off/);

				writeSettings({
					version: 1,
					antigravity: { enabled: false, allowBackgroundUse: false },
					models: { strong: { model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-3-pro" } } },
				});
				const missingRes = await handleChatInput(chat.id, {
					type: "steers",
					steers: [{ id: "steer_1", role: "custom", customType: "subagent-steer", content: "follow up", display: true, details: {}, timestamp: Date.now() }],
				});
				assert.equal(missingRes.status, 503);
				const envelope = await missingRes.json() as { code: string; provider: string };
				assert.equal(envelope.code, "provider_key_missing");
				assert.equal(envelope.provider, ANTIGRAVITY_PROVIDER);
			});
		} finally {
			stores.chatStore.deleteChat(chat.id);
			fs.rmSync(SETTINGS_FILE, { force: true });
		}
	});
});

describe("unified Desktop + VPS Antigravity login manager", () => {
	it("Desktop: rejects missing or outdated CLI, supports 1-click connect when signed in, and preserves CLI login on disconnect", async () => {
		fs.rmSync(SETTINGS_FILE, { force: true });
		const missing = createAntigravityLogin(makeDeps({ isServer: false, installed: false }).deps);
		assert.equal((await missing.status()).signedIn, null);
		const missingRes = await missing.connect();
		assert.equal(missingRes.ok, false);
		if (!missingRes.ok) assert.match(missingRes.error, /isn't installed yet/);

		const outdated = createAntigravityLogin(makeDeps({ isServer: false, env: { FAKE_AGY_VERSION: "1.5.27" } }).deps);
		const outRes = await outdated.connect();
		assert.equal(outRes.ok, false);
		if (!outRes.ok) assert.match(outRes.error, /v1\.5\.28\+ is required/);

		assert.equal(parseAntigravityAccount("Signed in as learner@gmail.com."), "learner@gmail.com");
		assert.equal(parseAntigravityAccount("Signed in as Jane Learner (jane@example.org)."), "jane@example.org");
		assert.equal(parseAntigravityAccount("Logged in as dev@school.edu."), "dev@school.edu");
		assert.equal(parseAntigravityAccount("Signed in as Service Profile."), "Service Profile");
		assert.equal(parseAntigravityAccount("Logged in."), null);

		const signedIn = makeDeps({ isServer: false, env: { FAKE_SIGNED_IN: "1", FAKE_ACCOUNT: "Jane Learner (learner@gmail.com)" } });
		const manager = createAntigravityLogin(signedIn.deps);
		const connected = await manager.connect(false);
		assert.equal(connected.ok, true);
		if (connected.ok) {
			assert.equal(connected.status.isServer, false);
			assert.equal(connected.status.enabled, true);
			assert.equal(connected.status.allowBackgroundUse, false);
			assert.equal(connected.status.signedIn, true);
			assert.equal(connected.status.account, "learner@gmail.com");
			assert.equal(connected.status.login.phase, "done");
		}
		const disconnected = await manager.disconnect();
		assert.equal(disconnected.enabled, false);
		assert.equal(disconnected.allowBackgroundUse, false);
		assert.equal(disconnected.account, "learner@gmail.com");
		assert.ok(!signedIn.runs.some((args) => args[0] === "logout"), "Desktop disconnect must NOT call agy logout");
	});

	it("drives agy login --no-browser over pipes with one-use link, code verification, invalid code rejection, and cancel", async () => {
		fs.rmSync(SETTINGS_FILE, { force: true });
		const markFile = path.join(TMP, "signed-in-mark");
		const f = makeDeps({ isServer: false, env: { FAKE_SIGNED_IN: "0", FAKE_EXIT_DELAY: "25" }, markFile });
		const login = createAntigravityLogin(f.deps);
		const res = await login.connect();
		assert.equal(res.ok, true);
		await until(() => login.view().phase === "waiting");

		const waiting = login.view();
		assert.ok(waiting.expiresAt && waiting.expiresAt - Date.now() > 9 * 60 * 1000);
		assert.match(waiting.openPath ?? "", /^\/api\/antigravity\/open\?id=[0-9a-f-]{36}$/);
		const token = new URL(waiting.openPath!, "http://127.0.0.1").searchParams.get("id")!;
		assert.equal(login.takeLink(token), "https://accounts.google.com/o/oauth2/v2/auth?client_id=test&scope=openid&state=s1");
		assert.equal(login.takeLink(token), null);
		assert.equal(login.view().openPath, null);

		assert.equal((await login.submitCode("wrong-id", "good-auth-code")).ok, false);
		assert.equal((await login.submitCode(waiting.attemptId, "two\nlines")).ok, false);
		const verifying = await login.submitCode(waiting.attemptId, "  good-auth-code  ");
		assert.equal(verifying.ok, true);
		if (verifying.ok) assert.ok(["verifying", "done"].includes(verifying.status.login.phase));

		await until(() => login.view().phase === "done");
		const doneStatus = await login.status();
		assert.equal(doneStatus.enabled, true);
		assert.equal(doneStatus.signedIn, true);
		assert.equal(doneStatus.login.error, null);

		// Cancel stops an active attempt and resets phase to idle.
		if (fs.existsSync(markFile)) fs.unlinkSync(markFile);
		fs.rmSync(SETTINGS_FILE, { force: true });
		const bad = makeDeps({ isServer: false, env: { FAKE_SIGNED_IN: "0" } });
		const login2 = createAntigravityLogin(bad.deps);
		await login2.connect();
		await until(() => login2.view().phase === "waiting");
		const cancelled = await login2.cancel();
		assert.equal(cancelled.login.phase, "idle");

		// Invalid code fails cleanly and leaves enabled false.
		await login2.connect();
		await until(() => login2.view().phase === "waiting");
		await login2.submitCode(login2.view().attemptId, "bad-code");
		await until(() => login2.view().phase === "failed");
		assert.match(login2.view().error ?? "", /didn't accept that code/);
		assert.equal((await login2.status()).enabled, false);
	});

	it("Server: runs single-flight on-demand install -> auto-login, handles install failures, and runs agy logout on disconnect", async () => {
		fs.rmSync(SETTINGS_FILE, { force: true });
		const gate = deferred<boolean>();
		let installCalls = 0;
		const f = makeDeps({
			isServer: true,
			installed: false,
			env: { FAKE_SIGNED_IN: "0" },
			install: async () => {
				installCalls += 1;
				const ok = await gate.promise;
				if (ok) f.setInstalled(true);
				return ok;
			},
		});
		const login = createAntigravityLogin(f.deps);

		// Trigger twice while installing: only one install runs (single-flight).
		const first = await login.connect();
		const second = await login.connect();
		assert.equal(first.ok, true);
		assert.equal(second.ok, true);
		if (first.ok) {
			assert.equal(first.status.installing, true);
			assert.equal(first.status.login.phase, "installing");
			assert.equal(first.status.signedIn, null);
		}
		gate.resolve(true);
		await login.waitForInstall();
		await until(() => login.view().phase === "waiting");
		assert.equal(installCalls, 1);

		// Cancel & disconnect on server runs `agy logout`.
		await login.cancel();
		const signedInServer = makeDeps({ isServer: true, installed: true, env: { FAKE_SIGNED_IN: "1" } });
		const srv = createAntigravityLogin(signedInServer.deps);
		await srv.connect();
		assert.equal((await srv.status()).enabled, true);
		await srv.disconnect();
		assert.equal((await srv.status()).enabled, false);
		assert.ok(signedInServer.runs.some((args) => args[0] === "logout"), "Server disconnect must run agy logout");

		// Server disconnect when `agy logout` fails turns off LearnHarness AND surfaces failure message.
		const failingLogoutDeps = makeDeps({ isServer: true, installed: true, env: { FAKE_SIGNED_IN: "1" } });
		const baseRun = failingLogoutDeps.deps.run;
		failingLogoutDeps.deps.run = async (bin, args) => {
			if (args[0] === "logout") return { code: 1, stdout: "", stderr: "keyring locked" };
			return baseRun(bin, args);
		};
		const failingLogoutSrv = createAntigravityLogin(failingLogoutDeps.deps);
		await failingLogoutSrv.connect();
		const logoutFailedStatus = await failingLogoutSrv.disconnect();
		assert.equal(logoutFailedStatus.enabled, false);
		assert.equal(logoutFailedStatus.login.phase, "failed");
		assert.match(logoutFailedStatus.login.error ?? "", /signing out Antigravity CLI on this server failed/);

		// Failed install sets installing: false and clear failure message.
		const failGate = deferred<boolean>();
		const failing = createAntigravityLogin(
			makeDeps({
				isServer: true,
				installed: false,
				install: () => failGate.promise,
			}).deps,
		);
		const started = await failing.connect();
		assert.equal(started.ok, true);
		failGate.resolve(false);
		await failing.waitForInstall();
		const failedStatus = await failing.status();
		assert.equal(failedStatus.installing, false);
		assert.equal(failedStatus.login.phase, "failed");
		assert.match(failedStatus.login.error ?? "", /agy-install\.log/);
	});

	it("Server: cancel during install keeps install running once but prevents auto-login or auto-enable", async () => {
		fs.rmSync(SETTINGS_FILE, { force: true });
		const gate = deferred<boolean>();
		const f = makeDeps({
			isServer: true,
			installed: false,
			env: { FAKE_SIGNED_IN: "1" },
			install: async () => {
				const ok = await gate.promise;
				if (ok) f.setInstalled(true);
				return ok;
			},
		});
		const login = createAntigravityLogin(f.deps);
		await login.connect();
		const cancelled = await login.cancel();
		assert.equal(cancelled.installing, true);
		assert.equal(cancelled.login.phase, "idle");
		gate.resolve(true);
		await login.waitForInstall();
		const afterInstall = await login.status();
		assert.equal(afterInstall.installing, false);
		assert.equal(afterInstall.enabled, false);
		assert.equal(afterInstall.login.phase, "idle");
	});
});

describe("HTTP routes & gates (/api/antigravity and /api/antigravity/open)", () => {
	it("enforces apiGate + x-learnharness-antigravity + cross-site checks in Desktop and Server modes and handles ops", async () => {
		fs.rmSync(SETTINGS_FILE, { force: true });
		const f = makeDeps({ isServer: false, env: { FAKE_SIGNED_IN: "0" } });
		const login = createAntigravityLogin(f.deps);
		const appHeaders = { "x-learnharness-antigravity": "1" };

		// Desktop / localhost mode without app header or cross-site is refused (403).
		delete process.env.LH_SERVER_MODE;
		assert.equal((await antigravityStatusResponse(new Request("http://127.0.0.1:3000/api/antigravity"), login)).status, 403);
		assert.equal(
			(
				await antigravityStatusResponse(
					new Request("http://127.0.0.1:3000/api/antigravity", {
						headers: { ...appHeaders, "sec-fetch-site": "cross-site" },
					}),
					login,
				)
			).status,
			403,
		);
		// Disallowed host fails apiGate (403).
		assert.equal(
			(
				await antigravityStatusResponse(
					new Request("http://evil.example/api/antigravity", { headers: appHeaders }),
					login,
				)
			).status,
			403,
		);

		// Desktop GET works with valid header & localhost host:
		// plain GET serves login status (AntigravityConnectionStatus);
		// ?refresh=force|cached serves discovery status (AntigravityStatus); unknown refresh is 400.
		const okGet = await antigravityStatusResponse(
			new Request("http://127.0.0.1:3000/api/antigravity", { headers: appHeaders }),
			login,
		);
		assert.equal(okGet.status, 200);
		assert.equal((await okGet.json() as { isServer: boolean }).isServer, false);
		assert.equal(
			(
				await routeGet(
					new Request("http://127.0.0.1:3000/api/antigravity?refresh=bogus", { headers: appHeaders }),
				)
			).status,
			400,
		);
		await withTempBin(true, async () => {
			writeSettings({ version: 1, antigravity: { enabled: true } });
			const discoveryRes = await routeGet(
				new Request("http://127.0.0.1:3000/api/antigravity?refresh=force", { headers: appHeaders }),
			);
			assert.equal(discoveryRes.status, 200);
			const discovery = await discoveryRes.json() as { state: string; version: string; modelCount?: number };
			assert.equal(discovery.state, "meets-minimum");
			assert.equal(discovery.version, ANTIGRAVITY_MINIMUM_VERSION);
			assert.equal(discovery.modelCount, 1);
			const cachedRes = await routeGet(
				new Request("http://127.0.0.1:3000/api/antigravity?refresh=cached", { headers: appHeaders }),
			);
			assert.equal(cachedRes.status, 200);
		});
		writeSettings({ version: 1 });

		// Content-type, payload size, invalid JSON, unsupported op, invalid consent.
		assert.equal(
			(
				await antigravityControlResponse(
					new Request("http://127.0.0.1:3000/api/antigravity", {
						method: "POST",
						headers: appHeaders,
						body: "{}",
					}),
					login,
				)
			).status,
			415,
		);
		assert.equal(
			(
				await antigravityControlResponse(
					new Request("http://127.0.0.1:3000/api/antigravity", {
						method: "POST",
						headers: { ...appHeaders, "content-type": "application/json" },
						body: "x".repeat(9000),
					}),
					login,
				)
			).status,
			413,
		);
		assert.equal(
			(
				await antigravityControlResponse(
					new Request("http://127.0.0.1:3000/api/antigravity", {
						method: "POST",
						headers: { ...appHeaders, "content-type": "application/json" },
						body: JSON.stringify({ op: "nope" }),
					}),
					login,
				)
			).status,
			400,
		);
		assert.equal(
			(
				await antigravityControlResponse(
					new Request("http://127.0.0.1:3000/api/antigravity", {
						method: "POST",
						headers: { ...appHeaders, "content-type": "application/json" },
						body: JSON.stringify({ op: "consent", allowBackgroundUse: "no" }),
					}),
					login,
				)
			).status,
			400,
		);

		// Connect -> open redirect (303, one-use, cross-site 403, reused/missing 410).
		const postConnect = await antigravityControlResponse(
			new Request("http://127.0.0.1:3000/api/antigravity", {
				method: "POST",
				headers: { ...appHeaders, "content-type": "application/json" },
				body: JSON.stringify({ op: "connect" }),
			}),
			login,
		);
		assert.equal(postConnect.status, 200);
		await until(() => login.view().phase === "waiting");
		const openPath = login.view().openPath!;

		assert.equal(
			antigravityOpenResponse(
				new Request(`http://127.0.0.1:3000${openPath}`, { headers: { "sec-fetch-site": "cross-site" } }),
				login,
			).status,
			403,
		);
		const redirect = antigravityOpenResponse(new Request(`http://127.0.0.1:3000${openPath}`), login);
		assert.equal(redirect.status, 303);
		assert.equal(redirect.headers.get("cache-control"), "no-store");
		assert.equal(redirect.headers.get("referrer-policy"), "no-referrer");
		assert.match(redirect.headers.get("location") ?? "", /^https:\/\/accounts\.google\.com\/o\/oauth2\//);

		assert.equal(antigravityOpenResponse(new Request(`http://127.0.0.1:3000${openPath}`), login).status, 410);
		assert.equal(antigravityOpenResponse(new Request("http://127.0.0.1:3000/api/antigravity/open?id=../../etc"), login).status, 410);
		await login.cancel();

		// Server mode: unauthenticated rejected (401); gateway session scope allowed; Next route exports wired.
		const savedServer = process.env.LH_SERVER_MODE;
		const savedGate = process.env.LH_GATE_SECRET;
		process.env.LH_SERVER_MODE = "1";
		process.env.LH_GATE_SECRET = "s".repeat(32);
		try {
			assert.equal(
				(
					await routeGet(
						new Request("https://learn.example.test/api/antigravity", { headers: appHeaders }),
					)
				).status,
				401,
			);
			const gatedHeaders = {
				...appHeaders,
				host: "learn.example.test",
				origin: "https://learn.example.test",
				[GATE_HEADER]: process.env.LH_GATE_SECRET,
				[SCOPE_HEADER]: "session",
			};
			assert.equal(
				(
					await antigravityStatusResponse(
						new Request("https://learn.example.test/api/antigravity", { headers: gatedHeaders }),
						login,
					)
				).status,
				200,
			);
			assert.equal(
				(
					await routePost(
						new Request("https://learn.example.test/api/antigravity", {
							method: "POST",
							headers: { ...gatedHeaders, "content-type": "application/json" },
							body: JSON.stringify({ op: "consent", allowBackgroundUse: false }),
						}),
					)
				).status,
				200,
			);
			assert.equal(
				routeOpenGet(
					new Request("https://learn.example.test/api/antigravity/open?id=00000000-0000-4000-8000-000000000000", {
						headers: gatedHeaders,
					}),
				).status,
				410,
			);
		} finally {
			if (savedServer === undefined) delete process.env.LH_SERVER_MODE;
			else process.env.LH_SERVER_MODE = savedServer;
			if (savedGate === undefined) delete process.env.LH_GATE_SECRET;
			else process.env.LH_GATE_SECRET = savedGate;
		}
	});
});

describe("deploy scripts include Antigravity CLI boot & update behavior", () => {
	it("docker-entrypoint.sh updates installed agy and skips boot install for invited LH_ACCOUNT_TAG containers", () => {
		const entrypoint = fs.readFileSync(path.join(import.meta.dirname, "..", "deploy", "docker-entrypoint.sh"), "utf8");
		assert.match(entrypoint, /if \[ -x "\$HOME\/\.local\/bin\/agy" \]; then/);
		assert.match(entrypoint, /elif \[ -z "\$\{LH_ACCOUNT_TAG:-\}" \]; then/);
		assert.match(entrypoint, /https:\/\/antigravity\.google\/cli\/install\.sh/);
		assert.match(entrypoint, /--dir "\$HOME\/\.local\/bin"/);
	});

	it("update.sh runs agy update non-fatally after claude update", () => {
		const update = fs.readFileSync(path.join(import.meta.dirname, "..", "deploy", "update.sh"), "utf8");
		assert.match(update, /docker compose exec -T lh agy update >\/dev\/null 2>&1 \|\| true/);
		assert.ok(update.indexOf("agy update") > update.indexOf("claude update"));
	});
});
