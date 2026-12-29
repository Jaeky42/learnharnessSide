/** Prepare source-plugin dependencies for checkout validation, never distribution.
 * Invoke through npm so npm_execpath works identically on Windows and Unix. */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// FORK (CI): standard plugin SDK scripts emit identical declarations from the
// repo root; generate them once per setup run into a fresh temp directory.
const STANDARD_SDK_SCRIPT = "node ../../scripts/build-plugin-types.mjs .sdk";
const MAX_CONCURRENCY = 5;
// Lifecycle scripts executed by `npm ci` on a package root. Any plugin defining
// one triggers serial fallback across the batch so existing ordering holds.
const INSTALL_LIFECYCLE_SCRIPTS = [
	"preinstall",
	"install",
	"postinstall",
	"prepublish",
	"preprepare",
	"prepare",
	"postprepare",
	"predependencies",
	"dependencies",
	"postdependencies",
];

function requireNpmExecPath() {
	const npm = process.env.npm_execpath;
	if (!npm) throw new Error("Run this helper through npm run plugins:setup");
	return npm;
}

function npmFailure(args, cwd, status, signal) {
	return new Error(`${path.basename(cwd)}: npm ${args.join(" ")} failed (${signal ?? status})`);
}

function spawnFailure(args, cwd, error) {
	const detail = error instanceof Error ? error.message : String(error);
	return Object.assign(
		new Error(`${path.basename(cwd)}: npm ${args.join(" ")} failed to start (${detail})`, { cause: error }),
		error && typeof error === "object" && "code" in error && error.code ? { code: error.code } : null,
	);
}

function runNpm(args, cwd) {
	const npm = requireNpmExecPath();
	const result = spawnSync(process.execPath, [npm, ...args], { cwd, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw npmFailure(args, cwd, result.status, result.signal);
}

// FORK (CI): async npm invocation and opt-in concurrency parsing for parallel CI setup.
function runNpmAsync(args, cwd) {
	const npm = requireNpmExecPath();
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = error => {
			if (settled) return;
			settled = true;
			if (error) reject(error);
			else resolve();
		};
		let child;
		try {
			child = spawn(process.execPath, [npm, ...args], { cwd, stdio: "inherit" });
		} catch (error) {
			finish(spawnFailure(args, cwd, error));
			return;
		}
		child.once("error", error => finish(spawnFailure(args, cwd, error)));
		child.once("close", (code, signal) => {
			if (code === 0 && !signal) finish(null);
			else finish(npmFailure(args, cwd, code, signal));
		});
	});
}

/** @param {unknown} [value] */
export function parsePluginSetupConcurrency(value) {
	if (value === undefined || value === "") return 1;
	const parsed = typeof value === "number"
		? value
		: (typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : NaN);
	if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_CONCURRENCY) {
		const shown = typeof value === "string" ? JSON.stringify(value) : String(value);
		throw new Error(`Invalid LH_PLUGIN_SETUP_CONCURRENCY (${shown}): expected an integer from 1 to ${MAX_CONCURRENCY}`);
	}
	return parsed;
}

// FORK (CI): shared standard SDK generation, eligibility and symlink-safe copy helpers.
function runBuildPluginTypes(root, outputDirectory) {
	const script = path.resolve(root, "scripts", "build-plugin-types.mjs");
	const result = spawnSync(process.execPath, [script, outputDirectory], { cwd: root, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`build-plugin-types: failed (${result.signal ?? result.status})`);
}

function isScriptMap(scripts) {
	return Boolean(scripts) && typeof scripts === "object" && !Array.isArray(scripts);
}

function isStandardSdk(manifest) {
	const scripts = manifest?.scripts;
	if (!isScriptMap(scripts) || scripts.sdk !== STANDARD_SDK_SCRIPT) return false;
	return scripts.presdk === undefined && scripts.postsdk === undefined;
}

function canRunInParallel(packages) {
	return packages.every(({ directory, manifest }) => {
		// npm can supply an implicit node-gyp install even without scripts.
		if (manifest.gypfile !== false && existsSync(path.join(directory, "binding.gyp"))) return false;
		const { scripts } = manifest;
		if (scripts === undefined) return true;
		if (!isScriptMap(scripts)) return false;
		if (Object.hasOwn(scripts, "sdk") && !isStandardSdk(manifest)) return false;
		return !INSTALL_LIFECYCLE_SCRIPTS.some(name => Object.hasOwn(scripts, name));
	});
}

function copySdk(source, target) {
	cpSync(source, target, {
		recursive: true,
		// Replace links in the destination before descending into directories.
		// Never clear a plugin's existing directory or follow a link outside it.
		filter(_from, to) {
			if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(to);
			return true;
		},
	});
}

function loadPackages(root) {
	const source = path.join(root, "plugins");
	return readdirSync(source, { withFileTypes: true })
		.filter(entry => entry.isDirectory())
		.map(entry => path.join(source, entry.name))
		.filter(directory => existsSync(path.join(directory, "package.json")))
		.sort()
		.map(directory => {
			if (!existsSync(path.join(directory, "package-lock.json"))) throw new Error(`${path.basename(directory)}: package-lock.json is required for reproducible setup`);
			return { directory, manifest: JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) };
		});
}

function createSdkHelper(root) {
	let dir = null;
	return {
		ensure() {
			if (!dir) {
				dir = mkdtempSync(path.join(tmpdir(), "lh-plugin-sdk-"));
				runBuildPluginTypes(root, dir);
			}
			return dir;
		},
		copyTo(directory) {
			copySdk(this.ensure(), path.join(directory, ".sdk"));
		},
		cleanup() {
			if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
		},
	};
}

function preparePlugin(sdk, directory, manifest) {
	console.log(`[plugin-setup] ${path.basename(directory)}`);
	if (isStandardSdk(manifest)) {
		sdk.copyTo(directory);
		return false;
	}
	return typeof manifest?.scripts?.sdk === "string";
}

export function setupPlugins(root, { run = runNpm } = {}) {
	const packages = loadPackages(root);
	// FORK (CI): generate standard SDK types once into a fresh temp directory
	// and copy them before each matching plugin's serial npm ci.
	const sdk = createSdkHelper(root);
	try {
		for (const { directory, manifest } of packages) {
			if (preparePlugin(sdk, directory, manifest)) run(["run", "sdk"], directory);
			run(["ci"], directory);
		}
	} finally {
		sdk.cleanup();
	}
}

// FORK (CI): opt-in bounded parallel plugin setup. Falls back to serial across
// the batch when any plugin uses a nonstandard SDK script or install hook.
/**
 * @param {string} root
 * @param {{ run?: (args: string[], cwd: string) => void | Promise<void>, concurrency?: number | string }} [options]
 */
export async function setupPluginsAsync(root, { run = runNpmAsync, concurrency = process.env.LH_PLUGIN_SETUP_CONCURRENCY } = {}) {
	const limit = parsePluginSetupConcurrency(concurrency);
	const packages = loadPackages(root);
	if (packages.length === 0) return;
	if (run === runNpmAsync) requireNpmExecPath();
	const parallel = limit > 1 && canRunInParallel(packages);
	if (limit > 1 && !parallel) {
		console.log("[plugin-setup] falling back to serial setup (nonstandard SDK or install lifecycle hook)");
	}
	const sdk = createSdkHelper(root);
	try {
		if (!parallel) {
			for (const { directory, manifest } of packages) {
				if (preparePlugin(sdk, directory, manifest)) await run(["run", "sdk"], directory);
				await run(["ci"], directory);
			}
			return;
		}
		if (packages.some(({ manifest }) => isStandardSdk(manifest))) sdk.ensure();
		let nextIndex = 0;
		const errors = [];
		async function worker() {
			while (errors.length === 0 && nextIndex < packages.length) {
				const { directory, manifest } = packages[nextIndex++];
				try {
					preparePlugin(sdk, directory, manifest);
					await run(["ci"], directory);
				} catch (error) {
					errors.push(error);
					return;
				}
			}
		}
		const workerCount = Math.min(limit, packages.length);
		await Promise.all(Array.from({ length: workerCount }, () => worker()));
		if (errors.length === 1) throw errors[0];
		if (errors.length > 1) {
			const details = errors.map(error => error instanceof Error ? error.message : String(error)).join("; ");
			throw new AggregateError(errors, `${errors.length} plugin setup jobs failed: ${details}`);
		}
	} finally {
		sdk.cleanup();
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const root = path.resolve(import.meta.dirname, "..");
		const concurrency = parsePluginSetupConcurrency(process.env.LH_PLUGIN_SETUP_CONCURRENCY);
		if (concurrency === 1) setupPlugins(root);
		else await setupPluginsAsync(root, { concurrency });
	}
	catch (error) { console.error("[plugin-setup]", error); process.exitCode = 1; }
}
