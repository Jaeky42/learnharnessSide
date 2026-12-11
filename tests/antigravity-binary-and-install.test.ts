/**
 * Antigravity binary discovery, installation version check, launcher gate,
 * and sensitive-path protection for `~/.config/antigravity`.
 */
import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, type spawn } from "node:child_process";
import * as path from "node:path";
import test from "node:test";

import { resolveAntigravityBinary } from "../src/agent/antigravity/binary.ts";
import { AntigravityError } from "../src/agent/antigravity/constants.ts";
import { inspectAntigravityInstallation } from "../src/agent/antigravity/installation.ts";
import { AntigravityLaunchError, createAntigravityLauncher } from "../src/agent/antigravity/launch.ts";
import { isSensitivePath } from "../src/agent/tools/fs-shared.ts";

const HOME = "/home/u";
const BINARY = "/fake/agy";
const OPTIONS = { cwd: "/fake/work", env: { NODE_ENV: "test" as const } };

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

test("falls back to ~/.local/bin, /opt/homebrew/bin, /usr/local/bin, and Nix profile dirs in order", () => {
	const all = [
		`${HOME}/.local/bin/agy`,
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
		{ state: "not-found", version: null, minimumVersion: "1.5.17" },
	);
});

for (const [output, state, version] of [
	["1.5.16\n", "update-required", "1.5.16"],
	["agy 1.5.16", "update-required", "1.5.16"],
	["1.4.999", "update-required", "1.4.999"],
	["1.5.17", "meets-minimum", "1.5.17"],
	["1.5.29\n", "meets-minimum", "1.5.29"],
	["agy 1.5.29", "meets-minimum", "1.5.29"],
	["Antigravity CLI v1.5.29", "meets-minimum", "1.5.29"],
	["v1.5.29.42 (build 123)", "meets-minimum", "1.5.29"],
	["2.0.0", "meets-minimum", "2.0.0"],
	["unexpected output with secrets", "version-unchecked", null],
	["1.5.29-preview", "version-unchecked", null],
	["99999999999999999999999999.1.1", "version-unchecked", null],
] as const) {
	test(`installation version output ${JSON.stringify(output)} gives ${state}`, async () => {
		const status = await inspectAntigravityInstallation(() => BINARY, async (target) => {
			assert.equal(target, BINARY);
			return output;
		});
		assert.deepEqual(status, { state, version, minimumVersion: "1.5.17" });
	});
}

test("probe failures expose neither raw errors nor binary paths", async () => {
	const status = await inspectAntigravityInstallation(() => BINARY, async () => {
		throw new Error("timeout /secret/path token");
	});
	assert.deepEqual(status, { state: "version-unchecked", version: null, minimumVersion: "1.5.17" });
});

test("launcher rejects update-required with AntigravityError.UpdateRequired before spawning", async () => {
	const launch = createAntigravityLauncher({
		findBinary: () => BINARY,
		readVersion: async () => "1.5.16",
		spawnProcess: (() => assert.fail("must not spawn outdated binary")) as typeof spawn,
	});
	await assert.rejects(
		launch(["acp"], OPTIONS) as Promise<unknown>,
		(error: unknown) => error instanceof AntigravityLaunchError && error.message === AntigravityError.UpdateRequired,
	);
});

for (const output of ["garbage", null]) {
	test(`launcher rejects ${output ?? "failed"} version check before spawning`, async () => {
		const launch = createAntigravityLauncher({
			findBinary: () => BINARY,
			readVersion: async () => {
				if (output === null) throw new Error("failed probe");
				return output;
			},
			spawnProcess: (() => assert.fail("must not spawn unchecked binary")) as typeof spawn,
		});
		await assert.rejects(launch(["acp"], OPTIONS) as Promise<unknown>, AntigravityLaunchError);
	});
}

test("launcher returns null when binary is missing without running version probe", async () => {
	const launch = createAntigravityLauncher({
		findBinary: () => null,
		readVersion: async () => assert.fail("must not probe"),
	});
	assert.equal(await launch(["acp"], OPTIONS), null);
});

test("launcher aborts during version probe without spawning", async () => {
	const controller = new AbortController();
	const launch = createAntigravityLauncher({
		findBinary: () => BINARY,
		readVersion: async () => {
			controller.abort();
			return "1.5.29";
		},
		spawnProcess: (() => assert.fail("must not spawn after abort")) as typeof spawn,
	});
	await assert.rejects(launch(["acp"], { ...OPTIONS, signal: controller.signal }) as Promise<unknown>, /aborted/);
});

test("launcher spawns verified binary directly with pipe stdio, windowsHide, and shell: false", async () => {
	const child = {} as ChildProcessWithoutNullStreams;
	let calls = 0;
	const launch = createAntigravityLauncher({
		findBinary: () => BINARY,
		readVersion: async () => "1.5.29",
		spawnProcess: ((binary: string, args: string[], opts: unknown) => {
			calls++;
			assert.equal(binary, BINARY);
			assert.deepEqual(args, ["acp", "--agent", "learnharness"]);
			assert.deepEqual(opts, {
				cwd: OPTIONS.cwd,
				env: OPTIONS.env,
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
				shell: false,
			});
			return child;
		}) as typeof spawn,
	});
	assert.equal(await launch(["acp", "--agent", "learnharness"], OPTIONS), child);
	assert.equal(calls, 1);
});

test("isSensitivePath protects ~/.config/antigravity and ~/.gemini credentials", () => {
	assert.equal(isSensitivePath(path.join(HOME, ".config", "antigravity", "plugin-secrets.json"), HOME), true);
	assert.equal(isSensitivePath(path.join(HOME, ".CONFIG", "ANTIGRAVITY", "plugin-secrets.json"), HOME), true);
	assert.equal(isSensitivePath(path.join(HOME, ".gemini", "antigravity-cli", "cache", "acp-auth-state.json"), HOME), true);
	assert.equal(isSensitivePath(path.join(HOME, ".config", "antigravity-notes", "ok.md"), HOME), false);
});
