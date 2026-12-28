/**
 * Antigravity binary discovery, installation version check (>= 1.5.28),
 * runtime identity verification, injected/ambient API-key stripping,
 * and sensitive-path protection for `~/.config/antigravity` and `~/.gemini`.
 */
import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";

import { resolveAntigravityBinary } from "../src/agent/antigravity/binary.ts";
import { toAntigravityEnv } from "../src/agent/antigravity/env.ts";
import { assertAntigravityRuntime, inspectAntigravityInstallation } from "../src/agent/antigravity/installation.ts";
import { isSensitivePath } from "../src/agent/tools/fs-shared.ts";
import { authEnvRecord } from "../src/core/auth-env.ts";
import { ANTIGRAVITY_MINIMUM_VERSION } from "../src/core/contracts/antigravity.ts";

const HOME = "/home/u";
const BINARY = "/fake/agy";

function resolveWith(
	executables: string[],
	env: Record<string, string> = {},
	platform: NodeJS.Platform = "linux",
	homeDir = HOME,
) {
	const found = new Set(executables);
	return resolveAntigravityBinary({ env, platform, homeDir, isExecutable: (p) => found.has(p) });
}

test("prefers PATH hit over known install locations", () => {
	const binary = resolveWith(["/usr/bin/agy", `${HOME}/.local/bin/agy`], { PATH: "/opt/x:/usr/bin" });
	assert.equal(binary, "/usr/bin/agy");
});

test("falls back to ~/.local/bin, ~/.agy/bin, npm bin, /opt/homebrew/bin, /usr/local/bin, and Nix profile dirs in order", () => {
	const all = [
		`${HOME}/.local/bin/agy`,
		`${HOME}/.agy/bin/agy`,
		`${HOME}/.npm-global/bin/agy`,
		"/opt/homebrew/bin/agy",
		"/usr/local/bin/agy",
		"/etc/profiles/per-user/u/bin/agy",
		`${HOME}/.nix-profile/bin/agy`,
		"/run/current-system/sw/bin/agy",
	];
	for (let i = 0; i < all.length; i++) {
		assert.equal(resolveWith(all.slice(i), { PATH: "", USER: "u" }), all[i]);
	}
});

test("skips per-user Nix profile when USER is unset", () => {
	assert.equal(resolveWith(["/etc/profiles/per-user/u/bin/agy"], { PATH: "" }), null);
});

test("windows locates agy.exe on PATH or known dirs and ignores .cmd shims", () => {
	const winHome = "C:\\Users\\u";
	const localAppData = "D:\\LocalAppData";
	const env = { PATH: "C:\\tools;C:\\bin", LOCALAPPDATA: localAppData };
	assert.equal(resolveWith(["C:\\bin\\agy.cmd"], env, "win32", winHome), null);
	assert.equal(resolveWith(["C:\\bin\\agy"], env, "win32", winHome), null);
	assert.equal(resolveWith(["C:\\bin\\agy.exe"], env, "win32", winHome), "C:\\bin\\agy.exe");
	assert.equal(
		resolveWith([`${localAppData}\\agy\\bin\\agy.exe`, `${winHome}\\.local\\bin\\agy.exe`], { PATH: "", LOCALAPPDATA: localAppData }, "win32", winHome),
		`${localAppData}\\agy\\bin\\agy.exe`,
	);
	assert.equal(
		resolveWith([`${winHome}\\.local\\bin\\agy.exe`], { PATH: "" }, "win32", winHome),
		`${winHome}\\.local\\bin\\agy.exe`,
	);
});

test("windows anchors relative PATH entries against cwd", () => {
	assert.equal(
		resolveAntigravityBinary({
			env: { PATH: ".\\bin" },
			platform: "win32",
			homeDir: "C:\\Users\\u",
			cwd: "C:\\server",
			isExecutable: (candidate) => candidate === "C:\\server\\bin\\agy.exe",
		}),
		"C:\\server\\bin\\agy.exe",
	);
});

test("returns null when every location misses", () => {
	assert.equal(resolveWith([], { PATH: "/usr/bin:/bin" }), null);
});

test("missing installation does not execute a version probe", async () => {
	assert.deepEqual(
		await inspectAntigravityInstallation(() => null, async () => {
			throw new Error("must not run");
		}),
		{ state: "not-found", version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION },
	);
});

for (const [output, state, version] of [
	["1.5.27\n", "update-required", "1.5.27"],
	["1.5.17\n", "update-required", "1.5.17"],
	["1.5.28-rc.1\n", "update-required", "1.5.28-rc.1"],
	["1.4.999", "update-required", "1.4.999"],
	["1.5.28", "meets-minimum", "1.5.28"],
	["1.5.28+build.01\r\n", "meets-minimum", "1.5.28+build.01"],
	["1.5.29\n", "meets-minimum", "1.5.29"],
	["1.5.29-rc.1\n", "meets-minimum", "1.5.29-rc.1"],
	["2.0.0", "meets-minimum", "2.0.0"],
	["agy 1.5.29", "version-unchecked", null],
	["unexpected output with secrets", "version-unchecked", null],
	["1.5.29.42", "version-unchecked", null],
	["99999999999999999999999999.1.1", "version-unchecked", null],
] as const) {
	test(`installation version output ${JSON.stringify(output)} gives ${state}`, async () => {
		const status = await inspectAntigravityInstallation(() => BINARY, async (target) => {
			assert.equal(target, BINARY);
			return output;
		});
		assert.deepEqual(status, { state, version, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION });
	});
}

test("probe failures expose neither raw errors nor binary paths", async () => {
	const status = await inspectAntigravityInstallation(() => BINARY, async () => {
		throw new Error("timeout /secret/path token");
	});
	assert.deepEqual(status, { state: "version-unchecked", version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION });
});

test("assertAntigravityRuntime enforces protocolVersion 1, Antigravity ACP Server identity, and version >= 1.5.28", () => {
	assert.doesNotThrow(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" } }));
	assert.doesNotThrow(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.29" } }));
	assert.throws(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.27" } }), /requires agy v1\.5\.28/);
	assert.throws(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28-rc.1" } }), /requires agy v1\.5\.28/);
	assert.throws(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "other-agent", version: "1.5.29" } }), /native Antigravity ACP server/);
});

test("toAntigravityEnv strips both LearnHarness fillGap keys and ambient Gemini/Google API keys", () => {
	const boot = authEnvRecord();
	const hadFillGap = boot.fillGap.has("OPENAI_API_KEY");
	const hadReal = boot.realEnv.has("OPENAI_API_KEY");
	boot.fillGap.add("OPENAI_API_KEY");
	boot.realEnv.delete("OPENAI_API_KEY");
	try {
		const env = toAntigravityEnv({
			NODE_ENV: "test",
			PATH: "/usr/bin",
			OPENAI_API_KEY: "lh-injected-secret",
			GEMINI_API_KEY: "ambient-gemini-key",
			GOOGLE_API_KEY: "ambient-google-key",
			GOOGLE_GEMINI_API_KEY: "ambient-google-gemini-key",
			GOOGLE_GEMINI_BASE_URL: "https://custom.invalid",
			LH_DESKTOP_API_SECRET: "desktop-secret",
			LH_DESKTOP_SERVER: "1",
			KEEP_ME: "ok",
		});
		assert.equal(env.OPENAI_API_KEY, undefined);
		assert.equal(env.GEMINI_API_KEY, undefined);
		assert.equal(env.GOOGLE_API_KEY, undefined);
		assert.equal(env.GOOGLE_GEMINI_API_KEY, undefined);
		assert.equal(env.GOOGLE_GEMINI_BASE_URL, undefined);
		assert.equal(env.LH_DESKTOP_API_SECRET, undefined);
		assert.equal(env.LH_DESKTOP_SERVER, undefined);
		assert.equal(env.KEEP_ME, "ok");
		assert.equal(env.PATH, "/usr/bin");
	} finally {
		if (!hadFillGap) boot.fillGap.delete("OPENAI_API_KEY");
		if (hadReal) boot.realEnv.add("OPENAI_API_KEY");
	}
});

test("isSensitivePath protects ~/.config/antigravity and ~/.gemini credentials", () => {
	assert.equal(isSensitivePath(path.join(HOME, ".config", "antigravity", "plugin-secrets.json"), HOME), true);
	assert.equal(isSensitivePath(path.join(HOME, ".CONFIG", "ANTIGRAVITY", "plugin-secrets.json"), HOME), true);
	assert.equal(isSensitivePath(path.join(HOME, ".gemini", "antigravity-cli", "cache", "acp-auth-state.json"), HOME), true);
	assert.equal(isSensitivePath(path.join(HOME, ".config", "antigravity-notes", "ok.md"), HOME), false);
});
