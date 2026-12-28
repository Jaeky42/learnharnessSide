/**
 * Unified Google Antigravity (`agy` CLI) connection, sign-in, and on-demand
 * server installer (side-tutor fork).
 *
 * Works in BOTH Desktop mode (!serverModeEnabled) and Server mode
 * (serverModeEnabled, across both Owner `lh` and invited member `lh-acct-*`
 * containers):
 *
 *   Desktop:
 *     - User installs `agy` locally; Settings runs `connect` which checks
 *       version >= 1.5.28 and `agy login --status` (1-click connect if
 *       already signed in), or drives `agy login --no-browser` over pipes.
 *     - `disconnect` disables Antigravity in settings ONLY and does NOT run
 *       `agy logout`, preserving the user's shared OS keyring session for
 *       their local Antigravity App / IDE.
 *
 *   Server:
 *     - If `agy` is missing when `connect` is clicked (e.g. invited member
 *       container that skipped boot download to save ~338 MB), launches a
 *       single-flight background install from https://antigravity.google/cli/install.sh
 *       into `$HOME/.local/bin` (logged to `$HOME/agy-install.log`), then
 *       automatically checks `agy login --status` or starts `agy login --no-browser`.
 *     - `disconnect` disables Antigravity in settings AND runs `agy logout`
 *       to remove credentials from `/data/home`.
 *
 * State lives on globalThis[Symbol.for("lh.antigravityLogin")] so every route
 * bundle shares one active install/login attempt.
 */

import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import {
	ANTIGRAVITY_MINIMUM_VERSION,
	type AntigravityConnectionStatus,
	type AntigravityInstallationStatus,
	type AntigravityLoginPhase,
	type AntigravityLoginView,
	type AntigravitySettings,
} from "../core/contracts/antigravity.ts";
import { CURRENT_SETTINGS_VERSION, type UserSettings } from "../core/settings.ts";
import { getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { toAntigravityEnv } from "../agent/antigravity/env.ts";
import { inspectAntigravityInstallation, readAntigravityVersion } from "../agent/antigravity/installation.ts";
import { settingsStore } from "../store/settings.ts";
import { clearAntigravityCatalogCache, notifyAntigravityChange } from "./antigravity-config.ts";
import { initAuthEnv } from "./keys.ts";
import { serverModeEnabled } from "./server-auth.ts";

export const ANTIGRAVITY_LOGIN_LIMIT_MS = 10 * 60 * 1000;
const LINK_WAIT_MS = 60 * 1000;
const VERIFY_WAIT_MS = 60 * 1000;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_OUTPUT = 64 * 1024;
const LINK = /https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?[^\s"'<>\x00-\x1f\x7f]+/;
const INVALID = /invalid(?:\s+authorization)?\s+code|invalid_grant|verification failed|failed to (?:exchange|verify|authenticate)/i;

export const ANTIGRAVITY_INSTALL_URL = "https://antigravity.google/cli/install.sh";

interface Attempt {
	id: string;
	child: ChildProcessWithoutNullStreams;
	phase: AntigravityLoginPhase;
	link: string | null;
	linkToken: string | null;
	expiresAt: number;
	output: string;
	error: string | null;
	timers: ReturnType<typeof setTimeout>[];
	settled: boolean;
}

export interface AntigravityLoginDeps {
	isServer: () => boolean;
	binary: () => string | null;
	inspectInstallation: () => Promise<AntigravityInstallationStatus>;
	spawn: (binary: string, args: string[]) => ChildProcessWithoutNullStreams;
	run: (binary: string, args: string[]) => Promise<{ code: number | null; stdout: string }>;
	install: () => Promise<boolean>;
	readSettings: () => UserSettings | null;
	writeSettings: (settings: UserSettings) => UserSettings | void;
	now: () => number;
}

function defaultSpawn(binary: string, args: string[]): ChildProcessWithoutNullStreams {
	initAuthEnv();
	return spawn(binary, args, {
		cwd: tmpdir(),
		env: { ...toAntigravityEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true", BROWSER: "/bin/false" },
		stdio: "pipe",
		windowsHide: true,
	});
}

function defaultRun(binary: string, args: string[]): Promise<{ code: number | null; stdout: string }> {
	initAuthEnv();
	return new Promise((resolve) => {
		execFile(
			binary,
			args,
			{
				cwd: tmpdir(),
				env: { ...toAntigravityEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
				timeout: 10_000,
				maxBuffer: 64 * 1024,
				windowsHide: true,
			},
			(error, stdout, stderr) => {
				const out = String(stdout);
				const err = String(stderr);
				resolve({
					code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
					stdout: err ? (out ? `${out}\n${err}` : err) : out,
				});
			},
		);
	});
}

/** Extract the signed-in email or account identity printed by `agy login --status` without reading credential files. */
export function parseAntigravityAccount(output: string): string | null {
	const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
	if (!clean) return null;
	const emailMatch = /\b([^\s()<>,"':;]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/.exec(clean);
	if (emailMatch?.[1]) return emailMatch[1].replace(/\.+$/, "");
	const identityMatch = /(?:Signed|Logged)\s+in\s+as\s+([^\r\n]+?)\.?\s*$/im.exec(clean);
	if (identityMatch?.[1]?.trim()) return identityMatch[1].trim();
	return null;
}

async function installAntigravityOnServer(): Promise<boolean> {
	initAuthEnv();
	const home = os.homedir();
	const binDir = path.join(/* turbopackIgnore: true */ home, ".local", "bin");
	const logFile = path.join(/* turbopackIgnore: true */ home, "agy-install.log");
	await fs.promises.mkdir(/* turbopackIgnore: true */ binDir, { recursive: true });
	const tempDir = await fs.promises.mkdtemp(path.join(/* turbopackIgnore: true */ tmpdir(), "lh-agy-install-"));
	const scriptPath = path.join(/* turbopackIgnore: true */ tempDir, "install.sh");
	let logChain = fs.promises.writeFile(logFile, "[LearnHarness] Installing Antigravity CLI...\n").catch(() => undefined);
	const appendLog = (chunk: string | Buffer) => {
		logChain = logChain.then(() => fs.promises.appendFile(logFile, chunk).catch(() => undefined));
	};
	try {
		const res = await fetch(ANTIGRAVITY_INSTALL_URL, { signal: AbortSignal.timeout(60_000) });
		if (!res.ok) {
			appendLog(`Download failed with HTTP ${res.status}\n`);
			await logChain;
			return false;
		}
		const script = await res.text();
		if (!script.trim()) {
			appendLog("Downloaded installer script was empty.\n");
			await logChain;
			return false;
		}
		await fs.promises.writeFile(scriptPath, script, { mode: 0o700 });
		const code = await new Promise<number | null>((resolve) => {
			let settled = false;
			const done = (exitCode: number | null) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(exitCode);
			};
			let proc: ReturnType<typeof spawn>;
			try {
				proc = spawn("bash", [scriptPath, "--dir", binDir], {
					cwd: tmpdir(),
					env: toAntigravityEnv(),
					stdio: ["ignore", "pipe", "pipe"],
					windowsHide: true,
				});
			} catch (err) {
				appendLog(`Installer spawn failed: ${err instanceof Error ? err.message : String(err)}\n`);
				done(null);
				return;
			}
			const timer = setTimeout(() => {
				appendLog("Installer timed out.\n");
				try { proc.kill("SIGKILL"); } catch { /* gone */ }
				done(null);
			}, INSTALL_TIMEOUT_MS);
			proc.stdout?.on("data", (chunk: Buffer) => appendLog(chunk));
			proc.stderr?.on("data", (chunk: Buffer) => appendLog(chunk));
			proc.on("error", (err) => {
				appendLog(`Installer error: ${err.message}\n`);
				done(null);
			});
			proc.on("close", (exitCode) => done(exitCode));
		});
		await logChain;
		return code === 0 && getAntigravityBinary() !== null;
	} catch (err) {
		appendLog(`Install failed: ${err instanceof Error ? err.message : String(err)}\n`);
		await logChain;
		return false;
	} finally {
		await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

export function createAntigravityLogin(overrides: Partial<AntigravityLoginDeps> = {}) {
	const deps: AntigravityLoginDeps = {
		isServer: overrides.isServer ?? (() => serverModeEnabled()),
		binary: overrides.binary ?? getAntigravityBinary,
		run: overrides.run ?? defaultRun,
		spawn: overrides.spawn ?? defaultSpawn,
		inspectInstallation: overrides.inspectInstallation ?? (() => inspectAntigravityInstallation(
			deps.binary,
			overrides.run
				? async (bin) => {
					const result = await deps.run(bin, ["--version"]);
					if (result.code !== 0) throw new Error("version failed");
					return result.stdout;
				}
				: readAntigravityVersion,
		)),
		install: overrides.install ?? installAntigravityOnServer,
		readSettings: overrides.readSettings ?? (() => settingsStore.readSettings()),
		writeSettings: overrides.writeSettings ?? ((settings) => settingsStore.writeSettings(settings)),
		now: overrides.now ?? Date.now,
	};

	let attempt: Attempt | null = null;
	let last: { phase: AntigravityLoginPhase; error: string | null } = { phase: "idle", error: null };
	let installPromise: Promise<void> | null = null;
	let installAutoConnect = false;

	function updateSettings(patch: Partial<AntigravitySettings>): void {
		const current = deps.readSettings() ?? { version: CURRENT_SETTINGS_VERSION };
		const nextAgy: AntigravitySettings = { ...(current.antigravity ?? {}), ...patch };
		deps.writeSettings({ ...current, antigravity: nextAgy });
		notifyAntigravityChange();
	}

	function end(a: Attempt, phase: "done" | "failed" | "idle", error: string | null = null): void {
		if (attempt !== a) return;
		a.settled = true;
		a.timers.forEach(clearTimeout);
		a.phase = phase;
		a.error = error;
		last = { phase, error };
		attempt = null;
		if (a.child.exitCode === null && !a.child.killed) {
			try { a.child.kill(); } catch { /* gone */ }
		}
	}

	function view(): AntigravityLoginView {
		const a = attempt;
		if (!a) return { phase: last.phase, attemptId: null, expiresAt: null, openPath: null, error: last.error };
		return {
			phase: a.phase,
			attemptId: a.id,
			expiresAt: a.expiresAt,
			openPath: a.phase === "waiting" && a.linkToken ? `/api/antigravity/open?id=${a.linkToken}` : null,
			error: a.error,
		};
	}

	async function checkAuthStatus(binary: string | null = deps.binary()): Promise<{ signedIn: boolean | null; account: string | null }> {
		if (!binary) return { signedIn: null, account: null };
		const { code, stdout } = await deps.run(binary, ["login", "--status"]);
		if (code !== 0) return { signedIn: false, account: null };
		return { signedIn: true, account: parseAntigravityAccount(stdout) };
	}

	async function checkSignedIn(binary: string | null = deps.binary()): Promise<boolean | null> {
		return (await checkAuthStatus(binary)).signedIn;
	}

	function buildStatus(installation: AntigravityInstallationStatus, isSignedIn: boolean | null, account: string | null = null): AntigravityConnectionStatus {
		const settings = deps.readSettings()?.antigravity;
		return {
			isServer: deps.isServer(),
			enabled: settings?.enabled === true,
			allowBackgroundUse: settings?.allowBackgroundUse !== false,
			installation,
			installing: installPromise !== null,
			signedIn: isSignedIn,
			account: isSignedIn === true ? account : null,
			login: view(),
		};
	}

	async function status(): Promise<AntigravityConnectionStatus> {
		const installing = installPromise !== null;
		const installation = await deps.inspectInstallation();
		const binary = installation.state === "not-found" || installing ? null : deps.binary();
		const auth = binary ? await checkAuthStatus(binary) : { signedIn: null, account: null };
		return buildStatus(installation, auth.signedIn, auth.account);
	}

	function startLoginProcess(binary: string): void {
		if (attempt) end(attempt, "idle");
		let child: ChildProcessWithoutNullStreams;
		try {
			child = deps.spawn(binary, ["login", "--no-browser"]);
		} catch {
			last = { phase: "failed", error: "Antigravity CLI couldn't be started." };
			return;
		}
		const a: Attempt = {
			id: randomUUID(),
			child,
			phase: "starting",
			link: null,
			linkToken: null,
			expiresAt: deps.now() + ANTIGRAVITY_LOGIN_LIMIT_MS,
			output: "",
			error: null,
			timers: [],
			settled: false,
		};
		attempt = a;
		child.stdin?.on("error", () => { /* child may exit before/during stdin write */ });
		const onData = (chunk: Buffer) => {
			if (attempt !== a || a.settled) return;
			const text = chunk.toString("utf8").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
			a.output = (a.output + text).slice(-MAX_OUTPUT);
			if (a.phase === "starting") {
				const match = LINK.exec(a.output);
				if (match) {
					a.link = match[0];
					a.linkToken = randomUUID();
					a.phase = "waiting";
				}
			}
			if (a.phase === "verifying") {
				if (INVALID.test(a.output)) {
					end(a, "failed", "Google Antigravity didn't accept that code. Press Connect and try again, copying the full code.");
				}
			}
		};
		const finishChild = async (code: number | null) => {
			if (attempt !== a || a.settled) return;
			a.settled = true;
			a.timers.forEach(clearTimeout);
			if (code === 0 && (a.phase === "verifying" || a.phase === "waiting")) {
				const ok = await checkSignedIn(binary);
				if (attempt !== a) return;
				if (ok === true) {
					clearAntigravityCatalogCache();
					updateSettings({ enabled: true });
					end(a, "done");
				} else {
					end(a, "failed", "Google Antigravity didn't confirm the sign-in. Press Connect and try again.");
				}
				return;
			}
			end(
				a,
				"failed",
				a.phase === "starting"
					? "Antigravity CLI stopped before showing a sign-in link. Try again."
					: a.phase === "verifying"
						? "Google Antigravity didn't accept that code. Press Connect and try again, copying the full code."
						: "The sign-in didn't finish. Press Connect to try again.",
			);
		};
		child.stdout.on("data", onData);
		child.stderr.on("data", onData);
		child.on("error", () => {
			if (attempt !== a || a.settled) return;
			end(a, "failed", "Antigravity CLI couldn't be started.");
		});
		let closeTimer: ReturnType<typeof setTimeout> | undefined;
		child.on("close", (code) => {
			if (closeTimer) clearTimeout(closeTimer);
			void finishChild(code);
		});
		child.on("exit", (code) => {
			if (attempt !== a || a.settled) return;
			closeTimer = setTimeout(() => void finishChild(code), 50);
			a.timers.push(closeTimer);
		});
		a.timers.push(setTimeout(() => {
			if (a.phase === "starting") end(a, "failed", "Antigravity CLI didn't show a sign-in link. Try again.");
		}, LINK_WAIT_MS));
		a.timers.push(setTimeout(() => {
			end(a, "failed", "The sign-in timed out after 10 minutes. Press Connect to start again.");
		}, ANTIGRAVITY_LOGIN_LIMIT_MS));
	}

	async function runServerInstall(): Promise<void> {
		try {
			// Yield one microtask so the initiating connect() response observes phase: "installing".
			await Promise.resolve();
			const ok = await deps.install().catch(() => false);
			const installedBinary = ok ? deps.binary() : null;
			if (!installAutoConnect) return;
			if (!installedBinary) {
				last = { phase: "failed", error: "Antigravity CLI couldn't be installed on this server. Check agy-install.log or try again." };
				return;
			}
			const inst = await deps.inspectInstallation();
			if (!installAutoConnect) return;
			if (inst.state === "update-required") {
				last = { phase: "failed", error: `Antigravity CLI v${ANTIGRAVITY_MINIMUM_VERSION}+ is required (found v${inst.version}). Run agy update first.` };
				return;
			}
			const isSignedIn = await checkSignedIn(installedBinary);
			if (!installAutoConnect) return;
			if (isSignedIn === true) {
				clearAntigravityCatalogCache();
				updateSettings({ enabled: true });
				last = { phase: "done", error: null };
				return;
			}
			startLoginProcess(installedBinary);
		} finally {
			installPromise = null;
		}
	}

	async function connect(allowBackgroundUse?: unknown): Promise<{ ok: true; status: AntigravityConnectionStatus } | { ok: false; error: string }> {
		if (allowBackgroundUse !== undefined && typeof allowBackgroundUse !== "boolean") {
			return { ok: false, error: "allowBackgroundUse must be a boolean." };
		}
		if (typeof allowBackgroundUse === "boolean") {
			updateSettings({ allowBackgroundUse });
		}
		if (installPromise) {
			installAutoConnect = true;
			last = { phase: "installing", error: null };
			return {
				ok: true,
				status: buildStatus(
					{ state: "not-found", version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION },
					null,
				),
			};
		}
		const binary = deps.binary();
		if (!binary) {
			if (!deps.isServer()) {
				return {
					ok: false,
					error: "Antigravity CLI (agy) isn't installed yet. Install it in PowerShell, then click Check again.",
				};
			}
			if (attempt) end(attempt, "idle");
			installAutoConnect = true;
			last = { phase: "installing", error: null };
			installPromise = runServerInstall();
			return {
				ok: true,
				status: buildStatus(
					{ state: "not-found", version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION },
					null,
				),
			};
		}
		const inst = await deps.inspectInstallation();
		if (inst.state === "update-required") {
			return {
				ok: false,
				error: `Antigravity CLI v${ANTIGRAVITY_MINIMUM_VERSION}+ is required (found v${inst.version}). Run agy update first.`,
			};
		}
		const auth = await checkAuthStatus(binary);
		if (auth.signedIn === true) {
			if (attempt) end(attempt, "idle");
			clearAntigravityCatalogCache();
			updateSettings({ enabled: true });
			last = { phase: "done", error: null };
			return { ok: true, status: buildStatus(inst, true, auth.account) };
		}
		startLoginProcess(binary);
		return { ok: true, status: buildStatus(inst, false, null) };
	}

	function takeLink(token: string): string | null {
		const a = attempt;
		if (!a || a.phase !== "waiting" || !a.linkToken || a.linkToken !== token || !a.link) return null;
		a.linkToken = null;
		return a.link;
	}

	async function submitCode(attemptId: unknown, code: unknown): Promise<{ ok: true; status: AntigravityConnectionStatus } | { ok: false; error: string }> {
		const a = attempt;
		if (!a || typeof attemptId !== "string" || a.id !== attemptId) {
			return { ok: false, error: "This sign-in attempt has ended. Press Connect to start again." };
		}
		if (a.phase !== "waiting") {
			return { ok: false, error: "Open the Google sign-in link first." };
		}
		const value = typeof code === "string" ? code.trim() : "";
		if (!value || value.length > 4096 || /[\r\n\0]/.test(value)) {
			return { ok: false, error: "Paste the authorization code Google showed you." };
		}
		a.phase = "verifying";
		a.output = "";
		a.child.stdin.write(`${value}\n`);
		a.timers.push(setTimeout(() => {
			if (a.phase === "verifying") {
				end(a, "failed", "Antigravity CLI didn't confirm the sign-in. Press Connect and try again.");
			}
		}, VERIFY_WAIT_MS));
		return { ok: true, status: await status() };
	}

	async function cancel(): Promise<AntigravityConnectionStatus> {
		installAutoConnect = false;
		if (attempt) end(attempt, "idle");
		last = { phase: "idle", error: null };
		return status();
	}

	async function consent(allowBackgroundUse: unknown): Promise<{ ok: true; status: AntigravityConnectionStatus } | { ok: false; error: string }> {
		if (typeof allowBackgroundUse !== "boolean") {
			return { ok: false, error: "allowBackgroundUse must be a boolean." };
		}
		updateSettings({ allowBackgroundUse });
		return { ok: true, status: await status() };
	}

	async function disconnect(): Promise<AntigravityConnectionStatus> {
		installAutoConnect = false;
		if (attempt) end(attempt, "idle");
		last = { phase: "idle", error: null };
		clearAntigravityCatalogCache();
		updateSettings({ enabled: false });
		// CRITICAL OWNER DECISION: Only log out the CLI on Server (removes container credentials);
		// on Desktop keep the user's shared OS keyring login for their local Antigravity App / IDE.
		if (deps.isServer()) {
			const binary = deps.binary();
			if (binary) {
				const logoutResult = await deps.run(binary, ["logout"]);
				if (logoutResult.code !== 0) {
					last = {
						phase: "failed",
						error: "Google Antigravity was turned off in LearnHarness, but signing out Antigravity CLI on this server failed. Try again or run agy logout in the container.",
					};
				}
			}
		}
		return status();
	}

	return {
		status,
		connect,
		submitCode,
		cancel,
		consent,
		disconnect,
		takeLink,
		view,
		signedIn: () => checkSignedIn(),
		waitForInstall: () => installPromise,
	};
}

export type AntigravityLoginManager = ReturnType<typeof createAntigravityLogin>;

const KEY = Symbol.for("lh.antigravityLogin");
export function antigravityLogin(): AntigravityLoginManager {
	const g = globalThis as typeof globalThis & { [KEY]?: AntigravityLoginManager };
	return g[KEY] ??= createAntigravityLogin();
}
