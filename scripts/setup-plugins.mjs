/** Prepare source-plugin dependencies for checkout validation, never distribution.
 * Invoke through npm so npm_execpath works identically on Windows and Unix. */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// FORK (CI): standard plugin SDK scripts emit identical declarations from the
// repo root; generate them once per setup run into a fresh temp directory.
const STANDARD_SDK_SCRIPT = "node ../../scripts/build-plugin-types.mjs .sdk";

function runNpm(args, cwd) {
	const npm = process.env.npm_execpath;
	if (!npm) throw new Error("Run this helper through npm run plugins:setup");
	const result = spawnSync(process.execPath, [npm, ...args], { cwd, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${path.basename(cwd)}: npm ${args.join(" ")} failed (${result.signal ?? result.status})`);
}

// FORK (CI): shared standard SDK generation and symlink-safe copy helpers.
function runBuildPluginTypes(root, outputDirectory) {
	const script = path.resolve(root, "scripts", "build-plugin-types.mjs");
	const result = spawnSync(process.execPath, [script, outputDirectory], { cwd: root, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`build-plugin-types: failed (${result.signal ?? result.status})`);
}

function isStandardSdk(manifest) {
	const scripts = manifest.scripts;
	if (!scripts || scripts.sdk !== STANDARD_SDK_SCRIPT) return false;
	return scripts.presdk === undefined && scripts.postsdk === undefined;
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

export function setupPlugins(root, { run = runNpm } = {}) {
	const source = path.join(root, "plugins");
	const packages = readdirSync(source, { withFileTypes: true })
		.filter(entry => entry.isDirectory())
		.map(entry => path.join(source, entry.name))
		.filter(directory => existsSync(path.join(directory, "package.json")))
		.sort()
		.map(directory => {
			if (!existsSync(path.join(directory, "package-lock.json"))) throw new Error(`${path.basename(directory)}: package-lock.json is required for reproducible setup`);
			return { directory, manifest: JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) };
		});
	// FORK (CI): generate standard SDK types once into a fresh temp directory
	// and copy them before each matching plugin's serial npm ci.
	let sharedSdkDir = null;
	try {
		for (const { directory, manifest } of packages) {
			console.log(`[plugin-setup] ${path.basename(directory)}`);
			if (isStandardSdk(manifest)) {
				if (!sharedSdkDir) {
					sharedSdkDir = mkdtempSync(path.join(tmpdir(), "lh-plugin-sdk-"));
					runBuildPluginTypes(root, sharedSdkDir);
				}
				copySdk(sharedSdkDir, path.join(directory, ".sdk"));
			} else if (typeof manifest.scripts?.sdk === "string") {
				run(["run", "sdk"], directory);
			}
			run(["ci"], directory);
		}
	} finally {
		if (sharedSdkDir) rmSync(sharedSdkDir, { recursive: true, force: true });
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try { setupPlugins(path.resolve(import.meta.dirname, "..")); }
	catch (error) { console.error("[plugin-setup]", error); process.exitCode = 1; }
}
