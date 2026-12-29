import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { parsePluginSetupConcurrency, setupPlugins, setupPluginsAsync } from "../scripts/setup-plugins.mjs";

// FORK (CI): exact standard SDK script shared by the four TypeScript core plugins.
const STANDARD_SDK_SCRIPT = "node ../../scripts/build-plugin-types.mjs .sdk";
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function createPluginHelper(root: string) {
	return (id: string, sdk = false, lock = true) => {
		const directory = path.join(root, "plugins", id);
		mkdirSync(directory, { recursive: true });
		writeFileSync(path.join(directory, "package.json"), JSON.stringify({ scripts: sdk ? { sdk: "generate-types" } : {} }));
		if (lock) writeFileSync(path.join(directory, "package-lock.json"), "{}");
	};
}

function fixture(run: (root: string, plugin: (id: string, sdk?: boolean, lock?: boolean) => void) => void) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-plugin-setup-"));
	mkdirSync(path.join(root, "plugins"));
	try {
		run(root, createPluginHelper(root));
	} finally { rmSync(root, { recursive: true, force: true }); }
}

async function asyncFixture(run: (root: string, plugin: (id: string, sdk?: boolean, lock?: boolean) => void) => Promise<void>) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-plugin-setup-"));
	mkdirSync(path.join(root, "plugins"));
	try {
		await run(root, createPluginHelper(root));
	} finally { rmSync(root, { recursive: true, force: true }); }
}

function deferred() {
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

async function flushTurns(count = 4) {
	for (let i = 0; i < count; i++) await new Promise(resolve => setImmediate(resolve));
}

test("plugin setup generates SDKs before locked installs in deterministic source-package order", () => {
	fixture((root, plugin) => {
		plugin("z-types", true); plugin("a-javascript");
		mkdirSync(path.join(root, "plugins", "not-a-package"));
		mkdirSync(path.join(root, "data", "plugins", "learner-installation"), { recursive: true });
		const calls: { args: string[]; cwd: string }[] = [];
		setupPlugins(root, { run: (args: string[], cwd: string) => { calls.push({ args, cwd }); } });
		assert.deepEqual(calls, [
			{ args: ["ci"], cwd: path.join(root, "plugins", "a-javascript") },
			{ args: ["run", "sdk"], cwd: path.join(root, "plugins", "z-types") },
			{ args: ["ci"], cwd: path.join(root, "plugins", "z-types") },
		]);
		assert.ok(calls.every(call => !call.args.some(arg => ["build", "install", "test"].includes(arg))), "Setup never builds, copies, enables or runs plugins");
	});
});

test("plugin setup refuses missing lockfiles before starting any installs", () => {
	fixture((root, plugin) => {
		plugin("a-valid", true); plugin("z-unlocked", false, false);
		const calls: unknown[] = [];
		assert.throws(() => setupPlugins(root, { run: (...args: unknown[]) => { calls.push(args); } }), /z-unlocked.*package-lock\.json/);
		assert.deepEqual(calls, []);
	});
});

test("plugin setup stops at a failed SDK generation rather than installing that or later packages", () => {
	fixture((root, plugin) => {
		plugin("a-types", true); plugin("z-later");
		const calls: string[][] = [];
		assert.throws(() => setupPlugins(root, { run: (args: string[]) => { calls.push(args); throw new Error("SDK failed"); } }), /SDK failed/);
		assert.deepEqual(calls, [["run", "sdk"]]);
	});
});

test("plugin setup stops at a failed locked install", () => {
	fixture((root, plugin) => {
		plugin("a-first"); plugin("z-later");
		const calls: string[][] = [];
		assert.throws(() => setupPlugins(root, { run: (args: string[]) => { calls.push(args); throw new Error("Locked install failed"); } }), /Locked install failed/);
		assert.deepEqual(calls, [["ci"]]);
	});
});

test("contributor and CI entry points prepare plugins before typechecking or building", () => {
	const root = path.resolve(import.meta.dirname, "..");
	const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
	assert.equal(pkg.scripts["plugins:setup"], "node scripts/setup-plugins.mjs");
	// FORK (release): its own two workflows replace upstream's ci.yml and release.yml.
	for (const workflow of ["side-tutor-windows.yml", "server-image.yml"]) {
		const source = readFileSync(path.join(root, ".github", "workflows", workflow), "utf8");
		for (const section of source.split("- run: npm ci").slice(1)) {
			const gate = /- run: npm run (typecheck|build)/.exec(section);
			if (!gate) continue;
			const setup = /^\s*(?:- run:\s*)?npm run plugins:setup\b/m.exec(section);
			assert.ok(setup && setup.index < gate.index, `${workflow}: clean-checkout gates require plugin setup first`);
		}
	}
	assert.match(readFileSync(path.join(root, "docs", "development.md"), "utf8"), /npm run plugins:setup/);
});

// FORK (CI): record the compiler output path inside the declarations. This
// identifies the source of every copy and lets us verify temporary cleanup.
function sdkFixture(root: string, plugin: (id: string) => void, fail = false) {
	const log = path.join(root, "generated.log");
	mkdirSync(path.join(root, "scripts"));
	writeFileSync(path.join(root, "scripts", "build-plugin-types.mjs"), `
		import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
		import { join } from "node:path";
		const out = process.argv[2];
		appendFileSync(${JSON.stringify(log)}, out + "\\n");
		if (${fail}) process.exit(1);
		mkdirSync(join(out, "src"));
		writeFileSync(join(out, "index.d.ts"), out);
		writeFileSync(join(out, "src", "api.d.ts"), out);
	`);
	function add(id: string, scripts: Record<string, string> = {}) {
		plugin(id);
		const dir = path.join(root, "plugins", id);
		writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { sdk: STANDARD_SDK_SCRIPT, ...scripts } }));
		return path.join(dir, ".sdk");
	}
	const generated = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
	return { add, generated };
}

test("standard SDKs share a fresh build each run, copied before each locked install", () => {
	fixture((root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		const targets = ["a", "b", "c", "d"].map(id => add(id));
		mkdirSync(targets[0]!);
		writeFileSync(path.join(targets[0]!, "stale.d.ts"), "unrelated");
		for (const attempt of [1, 2]) {
			const installs: string[] = [];
			setupPlugins(root, { run(args: string[], cwd: string) {
				assert.deepEqual(args, ["ci"]);
				const output = generated();
				assert.equal(output.length, attempt);
				const sdk = path.join(cwd, ".sdk");
				installs.push(sdk);
				for (const file of ["index.d.ts", "src/api.d.ts"]) {
					assert.equal(readFileSync(path.join(sdk, file), "utf8"), output.at(-1));
				}
			} });
			assert.deepEqual(installs, targets);
			assert.equal(new Set(generated()).size, attempt);
			for (const dir of generated()) assert.equal(existsSync(dir), false);
			assert.equal(existsSync(path.join(targets[1]!, "stale.d.ts")), false);
		}
	});
});

test("custom SDK commands and npm hooks keep their normal execution order", () => {
	fixture((root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a");
		add("b", { presdk: "echo pre" });
		add("c", { postsdk: "echo post" });
		add("d", { sdk: STANDARD_SDK_SCRIPT + " && echo extra" });
		plugin("e");
		add("f");
		const calls: string[] = [];
		setupPlugins(root, { run(args: string[], cwd: string) { calls.push([path.basename(cwd), ...args].join(" ")); } });
		assert.deepEqual(calls, ["a ci", "b run sdk", "b ci", "c run sdk", "c ci", "d run sdk", "d ci", "e ci", "f ci"]);
		assert.equal(generated().length, 1);
	});
});

test("preflight and earlier errors prevent generation, and failed setup cleans its temporary SDK", () => {
	for (const failure of ["lock", "early", "sdk", "install"]) {
		fixture((root, plugin) => {
			const { add, generated } = sdkFixture(root, plugin, failure === "sdk");
			if (failure === "early") plugin("a");
			const first = add("b");
			const last = add("c");
			if (failure === "lock") plugin("z", false, false);
			const calls: string[] = [];
			const expected = failure === "lock" ? /package-lock/ : failure === "sdk" ? /build-plugin-types: failed/ : /install failed/;
			assert.throws(() => setupPlugins(root, { run(_args: string[], cwd: string) {
				calls.push(path.basename(cwd));
				throw new Error("install failed");
			} }), expected);
			assert.deepEqual(calls, failure === "early" ? ["a"] : failure === "install" ? ["b"] : []);
			assert.equal(existsSync(first), failure === "install");
			assert.equal(existsSync(last), false);
			assert.equal(generated().length, ["sdk", "install"].includes(failure) ? 1 : 0);
			for (const dir of generated()) assert.equal(existsSync(dir), false);
		});
	}
});

test("SDK copies leave unrelated files and the targets of directory and file links untouched", () => {
	fixture((root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		const outside = path.join(root, "outside");
		mkdirSync(outside);
		const original = path.join(outside, "original");
		writeFileSync(original, "keep");
		const linked = add("linked");
		const broken = add("broken");
		const nested = add("nested");
		symlinkSync(outside, linked, "dir");
		symlinkSync(path.join(root, "missing"), broken, "dir");
		mkdirSync(nested);
		writeFileSync(path.join(nested, "keep.txt"), "keep");
		symlinkSync(original, path.join(nested, "index.d.ts"));
		symlinkSync(outside, path.join(nested, "src"), "dir");
		setupPlugins(root, { run() {} });
		assert.equal(readFileSync(original, "utf8"), "keep");
		assert.equal(readFileSync(path.join(nested, "keep.txt"), "utf8"), "keep");
		assert.equal(existsSync(path.join(outside, "index.d.ts")), false);
		assert.equal(existsSync(path.join(outside, "api.d.ts")), false);
		for (const sdk of [linked, broken, nested]) {
			assert.equal(lstatSync(sdk).isSymbolicLink(), false);
			assert.equal(readFileSync(path.join(sdk, "src/api.d.ts"), "utf8"), generated()[0]);
		}
	});
});

// FORK (CI): opt-in bounded parallel plugin setup tests.
test("parsePluginSetupConcurrency accepts unset, empty and integers 1-5 and rejects invalid values", async () => {
	assert.equal(parsePluginSetupConcurrency(undefined), 1);
	assert.equal(parsePluginSetupConcurrency(""), 1);
	for (const n of [1, 2, 3, 4, 5]) {
		assert.equal(parsePluginSetupConcurrency(n), n);
		assert.equal(parsePluginSetupConcurrency(String(n)), n);
	}
	for (const bad of ["0", "-1", "6", "10", "01", "+2", "1.5", "2 ", " 2", "   ", "abc", 0, -1, 6, 1.5, Number.NaN, Number.POSITIVE_INFINITY, null, true]) {
		assert.throws(() => parsePluginSetupConcurrency(bad), /LH_PLUGIN_SETUP_CONCURRENCY/);
	}

	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a");
		plugin("z-unlocked", false, false);
		const calls: string[] = [];
		for (const bad of [0, "6", "abc"]) {
			await assert.rejects(
				setupPluginsAsync(root, { concurrency: bad, run(_args: string[], cwd: string) { calls.push(cwd); } }),
				/LH_PLUGIN_SETUP_CONCURRENCY/,
			);
		}
		assert.deepEqual(calls, []);
		assert.equal(generated().length, 0);
	});
});

test("setupPlugins keeps its synchronous serial API even when LH_PLUGIN_SETUP_CONCURRENCY is set", () => {
	const previous = process.env.LH_PLUGIN_SETUP_CONCURRENCY;
	process.env.LH_PLUGIN_SETUP_CONCURRENCY = "3";
	try {
		fixture((root, plugin) => {
			const { add, generated } = sdkFixture(root, plugin);
			add("a"); add("b"); plugin("c");
			const calls: string[] = [];
			const result = setupPlugins(root, { run(args: string[], cwd: string) { calls.push([path.basename(cwd), ...args].join(" ")); } });
			assert.equal(result, undefined);
			assert.deepEqual(calls, ["a ci", "b ci", "c ci"]);
			assert.equal(generated().length, 1);
			assert.equal(existsSync(generated()[0]!), false);
		});
	} finally {
		if (previous === undefined) delete process.env.LH_PLUGIN_SETUP_CONCURRENCY;
		else process.env.LH_PLUGIN_SETUP_CONCURRENCY = previous;
	}
});

test("parallel setup enforces deterministic concurrency limits and preserves SDK timing and fresh cleanup", async () => {
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		const aSdk = add("a");
		const bSdk = add("b");
		plugin("c");
		// A package may explicitly opt out of the implicit node-gyp hook.
		writeFileSync(path.join(root, "plugins", "c", "binding.gyp"), "{}");
		writeFileSync(path.join(root, "plugins", "c", "package.json"), '{"gypfile":false}');
		const dSdk = add("d");
		const eSdk = add("e");
		const gates = new Map<string, ReturnType<typeof deferred>>();
		const started: string[] = [];
		const allArgs: string[][] = [];
		let active = 0;
		let maxActive = 0;

		const pending = setupPluginsAsync(root, {
			concurrency: 2,
			async run(args: string[], cwd: string) {
				const id = path.basename(cwd);
				allArgs.push(args);
				started.push(id);
				active++;
				maxActive = Math.max(maxActive, active);
				// Standard SDK must be built once and copied before any dependent install starts.
				assert.equal(generated().length, 1);
				if (id !== "c") {
					for (const file of ["index.d.ts", "src/api.d.ts"]) {
						assert.equal(readFileSync(path.join(cwd, ".sdk", file), "utf8"), generated()[0]);
					}
				} else {
					assert.equal(existsSync(path.join(cwd, ".sdk")), false);
				}
				const gate = deferred();
				gates.set(id, gate);
				try { await gate.promise; }
				finally { active--; }
			},
		});

		await flushTurns();
		assert.deepEqual(started, ["a", "b"]);
		assert.equal(active, 2);
		assert.equal(existsSync(aSdk), true);
		assert.equal(existsSync(bSdk), true);
		assert.equal(existsSync(dSdk), false);
		assert.equal(existsSync(eSdk), false);

		gates.get("a")!.resolve();
		await flushTurns();
		assert.deepEqual(started, ["a", "b", "c"]);
		assert.equal(active, 2);
		assert.equal(existsSync(dSdk), false);

		gates.get("b")!.resolve();
		await flushTurns();
		assert.deepEqual(started, ["a", "b", "c", "d"]);
		assert.equal(active, 2);
		assert.equal(existsSync(dSdk), true);
		assert.equal(existsSync(eSdk), false);

		gates.get("c")!.resolve();
		await flushTurns();
		assert.deepEqual(started, ["a", "b", "c", "d", "e"]);
		assert.equal(active, 2);
		assert.equal(existsSync(eSdk), true);

		gates.get("d")!.resolve();
		gates.get("e")!.resolve();
		await pending;

		assert.equal(maxActive, 2);
		assert.equal(active, 0);
		assert.ok(allArgs.every(args => args.length === 1 && args[0] === "ci"));
		assert.equal(generated().length, 1);
		assert.equal(existsSync(generated()[0]!), false);

		// A second parallel run builds a fresh temp SDK, preserves symlink safety, and cleans up.
		const outside = path.join(root, "outside");
		mkdirSync(outside);
		const original = path.join(outside, "original");
		writeFileSync(original, "keep");
		rmSync(aSdk, { recursive: true, force: true });
		symlinkSync(outside, aSdk, "dir");

		await setupPluginsAsync(root, { concurrency: 3, async run() {} });
		assert.equal(generated().length, 2);
		assert.equal(new Set(generated()).size, 2);
		for (const dir of generated()) assert.equal(existsSync(dir), false);
		assert.equal(lstatSync(aSdk).isSymbolicLink(), false);
		assert.equal(readFileSync(original, "utf8"), "keep");
		assert.equal(existsSync(path.join(outside, "index.d.ts")), false);
		assert.equal(readFileSync(path.join(aSdk, "index.d.ts"), "utf8"), generated()[1]);
	});

	// Concurrency 1 stays strictly serial, and no-SDK batches skip SDK generation.
	await asyncFixture(async (root, plugin) => {
		const { generated } = sdkFixture(root, plugin);
		plugin("a"); plugin("b"); plugin("c");
		const gates = new Map<string, ReturnType<typeof deferred>>();
		const started: string[] = [];
		let active = 0;
		let maxActive = 0;

		const serialRun = setupPluginsAsync(root, {
			concurrency: 1,
			async run(_args: string[], cwd: string) {
				const id = path.basename(cwd);
				started.push(id);
				active++;
				maxActive = Math.max(maxActive, active);
				const gate = deferred();
				gates.set(id, gate);
				try { await gate.promise; }
				finally { active--; }
			},
		});

		await flushTurns();
		assert.deepEqual(started, ["a"]);
		gates.get("a")!.resolve();
		await flushTurns();
		assert.deepEqual(started, ["a", "b"]);
		gates.get("b")!.resolve();
		await flushTurns();
		assert.deepEqual(started, ["a", "b", "c"]);
		gates.get("c")!.resolve();
		await serialRun;
		assert.equal(maxActive, 1);
		assert.equal(generated().length, 0);

		const parallelNoSdk: string[] = [];
		await setupPluginsAsync(root, {
			concurrency: 3,
			async run(_args: string[], cwd: string) { parallelNoSdk.push(path.basename(cwd)); },
		});
		assert.deepEqual(parallelNoSdk, ["a", "b", "c"]);
		assert.equal(generated().length, 0);
	});
});

test("parallel setup preflights lockfiles and cleans up on SDK build failure before starting any installs", async () => {
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a");
		plugin("z-unlocked", false, false);
		const calls: string[] = [];
		await assert.rejects(
			setupPluginsAsync(root, { concurrency: 3, async run(_args: string[], cwd: string) { calls.push(cwd); } }),
			/z-unlocked.*package-lock\.json/,
		);
		assert.deepEqual(calls, []);
		assert.equal(generated().length, 0);
	});

	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin, true);
		plugin("a");
		const bSdk = add("b");
		const calls: string[] = [];
		await assert.rejects(
			setupPluginsAsync(root, { concurrency: 3, async run(_args: string[], cwd: string) { calls.push(cwd); } }),
			/build-plugin-types: failed/,
		);
		assert.deepEqual(calls, []);
		assert.equal(existsSync(bSdk), false);
		assert.equal(generated().length, 1);
		assert.equal(existsSync(generated()[0]!), false);
	});
});

test("parallel setup stops scheduling after failure, settles in-flight jobs and cleans temporary SDK", async () => {
	// Single in-flight failure while a sibling is still running.
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a"); add("b");
		const cSdk = add("c");
		const dSdk = add("d");
		const gates = new Map<string, ReturnType<typeof deferred>>();
		const started: string[] = [];
		let bSettled = false;
		let setupSettled = false;

		const pending = setupPluginsAsync(root, {
			concurrency: 2,
			async run(_args: string[], cwd: string) {
				const id = path.basename(cwd);
				started.push(id);
				const gate = deferred();
				gates.set(id, gate);
				await gate.promise;
				if (id === "b") bSettled = true;
			},
		}).finally(() => { setupSettled = true; });

		await flushTurns();
		assert.deepEqual(started, ["a", "b"]);
		assert.equal(existsSync(generated()[0]!), true);

		gates.get("a")!.reject(new Error("a: npm ci failed (1)"));
		await flushTurns();
		assert.equal(setupSettled, false, "setup must wait for in-flight jobs to settle before rejecting");
		assert.deepEqual(started, ["a", "b"], "no new installs may be scheduled after a failure");
		assert.equal(existsSync(cSdk), false);
		assert.equal(existsSync(dSdk), false);
		assert.equal(existsSync(generated()[0]!), true);

		gates.get("b")!.resolve();
		await assert.rejects(pending, /a: npm ci failed \(1\)/);
		assert.equal(bSettled, true);
		assert.deepEqual(started, ["a", "b"]);
		assert.equal(existsSync(cSdk), false);
		assert.equal(existsSync(dSdk), false);
		assert.equal(existsSync(generated()[0]!), false);
	});

	// Multiple in-flight jobs failing before settling produce an AggregateError with both causes.
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a"); add("b"); add("c"); add("d");
		const gates = new Map<string, ReturnType<typeof deferred>>();
		const started: string[] = [];

		const pending = setupPluginsAsync(root, {
			concurrency: 2,
			async run(_args: string[], cwd: string) {
				const id = path.basename(cwd);
				started.push(id);
				const gate = deferred();
				gates.set(id, gate);
				await gate.promise;
			},
		});

		await flushTurns();
		const errA = new Error("a: npm ci failed (1)");
		const errB = new Error("b: npm ci failed (2)");
		gates.get("a")!.reject(errA);
		gates.get("b")!.reject(errB);

		await assert.rejects(pending, (error: unknown) => {
			assert.ok(error instanceof AggregateError);
			assert.deepEqual(error.errors, [errA, errB]);
			assert.match(error.message, /2 plugin setup jobs failed/);
			assert.match(error.message, /a: npm ci failed \(1\)/);
			assert.match(error.message, /b: npm ci failed \(2\)/);
			return true;
		});
		assert.deepEqual(started, ["a", "b"]);
		assert.equal(existsSync(generated()[0]!), false);
	});
});

test("nonstandard SDK scripts and install lifecycle hooks fall back to serial across the batch", async () => {
	const fallbackCases: { name: string; scripts: Record<string, string>; expectCustomSdk: boolean }[] = [
		{ name: "custom sdk", scripts: { sdk: STANDARD_SDK_SCRIPT + " && echo extra" }, expectCustomSdk: true },
		{ name: "presdk", scripts: { sdk: STANDARD_SDK_SCRIPT, presdk: "echo pre" }, expectCustomSdk: true },
		{ name: "postsdk", scripts: { sdk: STANDARD_SDK_SCRIPT, postsdk: "echo post" }, expectCustomSdk: true },
		...["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare",
			"predependencies", "dependencies", "postdependencies"].map(name => ({
			name, scripts: { [name]: "echo hook" }, expectCustomSdk: false,
		})),
		{ name: "binding.gyp", scripts: {}, expectCustomSdk: false },
	];

	for (const fallback of fallbackCases) {
		await asyncFixture(async (root, plugin) => {
			const { add, generated } = sdkFixture(root, plugin);
			add("a");
			plugin("b");
			plugin("c");
			writeFileSync(path.join(root, "plugins", "c", "package.json"), JSON.stringify({ scripts: fallback.scripts }));
			if (fallback.name === "binding.gyp") writeFileSync(path.join(root, "plugins", "c", "binding.gyp"), "{}");

			const calls: string[] = [];
			let active = 0;
			let maxActive = 0;
			let currentGate: ReturnType<typeof deferred> | null = null;

			const pending = setupPluginsAsync(root, {
				concurrency: 3,
				async run(args: string[], cwd: string) {
					calls.push([path.basename(cwd), ...args].join(" "));
					active++;
					maxActive = Math.max(maxActive, active);
					currentGate = deferred();
					try { await currentGate.promise; }
					finally { active--; }
				},
			});

			const expected = fallback.expectCustomSdk
				? ["a ci", "b ci", "c run sdk", "c ci"]
				: ["a ci", "b ci", "c ci"];

			for (let i = 0; i < expected.length; i++) {
				await flushTurns();
				assert.equal(calls.length, i + 1, `${fallback.name}: must stay strictly serial`);
				assert.equal(active, 1, `${fallback.name}: only one step active at a time`);
				currentGate!.resolve();
			}
			await pending;
			assert.equal(maxActive, 1, fallback.name);
			assert.deepEqual(calls, expected, fallback.name);
			assert.equal(generated().length, 1);
			assert.equal(existsSync(generated()[0]!), false);
		});
	}

	// Serial fallback preserves early-failure sequencing (no SDK build or later installs).
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		plugin("a");
		const bSdk = add("b");
		add("c", { postinstall: "echo hook" });
		const calls: string[] = [];
		await assert.rejects(
			setupPluginsAsync(root, {
				concurrency: 3,
				async run(_args: string[], cwd: string) {
					calls.push(path.basename(cwd));
					throw new Error("early install failure");
				},
			}),
			/early install failure/,
		);
		assert.deepEqual(calls, ["a"]);
		assert.equal(existsSync(bSdk), false);
		assert.equal(generated().length, 0);
	});
});

test("CLI and async npm runner preserve npm_execpath, process env, concurrency, diagnostics, spawn errors and cleanup", async () => {
	const setupScriptSource = path.join(REPO_ROOT, "scripts", "setup-plugins.mjs");

	function writeFakeNpm(root: string, stateDir: string) {
		const fakeNpm = path.join(root, "fake-npm.mjs");
		writeFileSync(fakeNpm, `
			import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
			import * as path from "node:path";
			const stateDir = ${JSON.stringify(stateDir)};
			mkdirSync(stateDir, { recursive: true });
			const id = path.basename(process.cwd());
			const args = process.argv.slice(2);
			const mode = process.env.FAKE_NPM_MODE ?? "plain";
			const record = {
				id,
				args,
				cwd: process.cwd(),
				canary: process.env.LH_TEST_CANARY ?? null,
				hasSdk: existsSync(path.join(process.cwd(), ".sdk", "index.d.ts")),
			};
			appendFileSync(path.join(stateDir, "runs.jsonl"), JSON.stringify(record) + "\\n");
			writeFileSync(path.join(stateDir, id + ".started"), "1");

			async function waitForFile(file, timeoutMs = 5000) {
				const deadline = Date.now() + timeoutMs;
				while (!existsSync(file)) {
					if (Date.now() >= deadline) throw new Error("Timed out waiting for " + file);
					await new Promise(resolve => setTimeout(resolve, 10));
				}
			}

			async function waitForExit(pid, timeoutMs = 5000) {
				const deadline = Date.now() + timeoutMs;
				for (;;) {
					try { process.kill(pid, 0); }
					catch (error) { if (error && error.code === "ESRCH") return; throw error; }
					if (Date.now() >= deadline) throw new Error("Timed out waiting for pid " + pid);
					await new Promise(resolve => setTimeout(resolve, 10));
				}
			}

			if (mode === "barrier") {
				if (id === "a") await waitForFile(path.join(stateDir, "b.started"));
				else if (id === "b") await waitForFile(path.join(stateDir, "a.started"));
				else if (id === "c") {
					if (!existsSync(path.join(stateDir, "a.done")) && !existsSync(path.join(stateDir, "b.done"))) {
						console.error("concurrency limit exceeded: c started before a or b finished");
						process.exit(9);
					}
				}
			} else if (mode === "fail-a") {
				if (id === "a") {
					writeFileSync(path.join(stateDir, "a.pid"), String(process.pid));
					await waitForFile(path.join(stateDir, "b.started"));
					process.exit(17);
				} else if (id === "b") {
					await waitForFile(path.join(stateDir, "a.pid"));
					await waitForExit(Number(readFileSync(path.join(stateDir, "a.pid"), "utf8")));
					await new Promise(resolve => setTimeout(resolve, 100));
				}
			} else if (mode === "signal-a" && id === "a") {
				process.kill(process.pid, "SIGTERM");
				await new Promise(() => {});
			}
			writeFileSync(path.join(stateDir, id + ".done"), "1");
		`);
		return fakeNpm;
	}

	// 1. CLI invalid concurrency fails fast before SDK generation or installs.
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a"); add("b");
		const copiedScript = path.join(root, "scripts", "setup-plugins.mjs");
		copyFileSync(setupScriptSource, copiedScript);
		const stateDir = path.join(root, "state");
		const fakeNpm = writeFakeNpm(root, stateDir);

		for (const bad of ["0", "6", "abc"]) {
			const res = spawnSync(process.execPath, [copiedScript], {
				cwd: root,
				encoding: "utf8",
				env: { ...process.env, npm_execpath: fakeNpm, LH_PLUGIN_SETUP_CONCURRENCY: bad },
			});
			assert.equal(res.status, 1, `bad value ${bad} must exit 1`);
			assert.match(res.stderr, /\[plugin-setup\].*LH_PLUGIN_SETUP_CONCURRENCY/);
		}
		assert.equal(generated().length, 0);
		assert.equal(existsSync(path.join(stateDir, "runs.jsonl")), false);
	});

	// 2. CLI unset, "1", and "2" (with real concurrent child barrier & env preservation).
	for (const setting of [undefined, "1", "2"] as const) {
		await asyncFixture(async (root, plugin) => {
			const { add, generated } = sdkFixture(root, plugin);
			add("a"); add("b"); add("c");
			const copiedScript = path.join(root, "scripts", "setup-plugins.mjs");
			copyFileSync(setupScriptSource, copiedScript);
			const stateDir = path.join(root, "state");
			const fakeNpm = writeFakeNpm(root, stateDir);
			const env: NodeJS.ProcessEnv = {
				...process.env,
				npm_execpath: fakeNpm,
				LH_TEST_CANARY: "preserve-me",
				FAKE_NPM_MODE: setting === "2" ? "barrier" : "plain",
			};
			if (setting === undefined) delete env.LH_PLUGIN_SETUP_CONCURRENCY;
			else env.LH_PLUGIN_SETUP_CONCURRENCY = setting;

			const res = spawnSync(process.execPath, [copiedScript], { cwd: root, encoding: "utf8", env });
			assert.equal(res.status, 0, res.stderr);
			assert.doesNotMatch(res.stdout, /falling back/);
			const records = readFileSync(path.join(stateDir, "runs.jsonl"), "utf8")
				.trim().split("\n").map(line => JSON.parse(line));
			assert.equal(records.length, 3);
			if (setting === "2") assert.deepEqual(records.map(r => r.id).sort(), ["a", "b", "c"]);
			else assert.deepEqual(records.map(r => r.id), ["a", "b", "c"]);
			for (const r of records) {
				assert.deepEqual(r.args, ["ci"]);
				assert.equal(r.cwd, path.join(root, "plugins", r.id));
				assert.equal(r.canary, "preserve-me");
				assert.equal(r.hasSdk, true);
			}
			assert.equal(generated().length, 1);
			assert.equal(existsSync(generated()[0]!), false);
		});
	}

	// 2b. CLI serial fallback diagnostic when LH_PLUGIN_SETUP_CONCURRENCY > 1 encounters an install hook.
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a"); add("b", { postinstall: "echo hook" });
		const copiedScript = path.join(root, "scripts", "setup-plugins.mjs");
		copyFileSync(setupScriptSource, copiedScript);
		const stateDir = path.join(root, "state");
		const fakeNpm = writeFakeNpm(root, stateDir);
		const res = spawnSync(process.execPath, [copiedScript], {
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, npm_execpath: fakeNpm, LH_PLUGIN_SETUP_CONCURRENCY: "2", FAKE_NPM_MODE: "plain" },
		});
		assert.equal(res.status, 0, res.stderr);
		assert.match(res.stdout, /falling back to serial setup/);
		const records = readFileSync(path.join(stateDir, "runs.jsonl"), "utf8")
			.trim().split("\n").map(line => JSON.parse(line));
		assert.deepEqual(records.map(r => r.id), ["a", "b"]);
		assert.equal(generated().length, 1);
		assert.equal(existsSync(generated()[0]!), false);
	});

	// 3. Real runNpmAsync: missing npm_execpath fails before SDK build; nonzero exit & signal settle & clean up.
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		add("a"); add("b"); add("c");
		const stateDir = path.join(root, "state");
		const fakeNpm = writeFakeNpm(root, stateDir);
		const prevNpm = process.env.npm_execpath;
		const prevMode = process.env.FAKE_NPM_MODE;
		try {
			delete process.env.npm_execpath;
			await assert.rejects(setupPluginsAsync(root, { concurrency: 2 }), /Run this helper through npm run plugins:setup/);
			assert.equal(generated().length, 0);

			process.env.npm_execpath = fakeNpm;
			process.env.FAKE_NPM_MODE = "fail-a";
			await assert.rejects(setupPluginsAsync(root, { concurrency: 2 }), /a: npm ci failed \(17\)/);
			assert.equal(existsSync(path.join(stateDir, "b.done")), true, "in-flight sibling b must settle before rejection");
			assert.equal(existsSync(path.join(stateDir, "c.started")), false, "c must not be scheduled after failure");
			assert.equal(generated().length, 1);
			assert.equal(existsSync(generated()[0]!), false);

			if (process.platform !== "win32") {
				process.env.FAKE_NPM_MODE = "signal-a";
				await assert.rejects(setupPluginsAsync(root, { concurrency: 2 }), /a: npm ci failed \(SIGTERM\)/);
				assert.equal(generated().length, 2);
				for (const dir of generated()) assert.equal(existsSync(dir), false);
			}
		} finally {
			if (prevNpm === undefined) delete process.env.npm_execpath;
			else process.env.npm_execpath = prevNpm;
			if (prevMode === undefined) delete process.env.FAKE_NPM_MODE;
			else process.env.FAKE_NPM_MODE = prevMode;
		}
	});

	// 4. Real runNpmAsync spawn error (ENOENT on cwd removed after preflight) settles sibling & cleans up.
	await asyncFixture(async (root, plugin) => {
		const { add, generated } = sdkFixture(root, plugin);
		plugin("a");
		add("b");
		add("c");
		const stateDir = path.join(root, "state");
		const fakeNpm = writeFakeNpm(root, stateDir);
		// Remove plugins/a during SDK build (after lockfile preflight) so spawn fails with real ENOENT.
		const sdkScript = path.join(root, "scripts", "build-plugin-types.mjs");
		writeFileSync(sdkScript, readFileSync(sdkScript, "utf8") + `\nimport { rmSync as rmDir } from "node:fs"; rmDir(${JSON.stringify(path.join(root, "plugins", "a"))}, { recursive: true, force: true });\n`);

		const prevNpm = process.env.npm_execpath;
		const prevMode = process.env.FAKE_NPM_MODE;
		try {
			process.env.npm_execpath = fakeNpm;
			process.env.FAKE_NPM_MODE = "plain";
			await assert.rejects(
				setupPluginsAsync(root, { concurrency: 2 }),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.match(error.message, /a: npm ci failed to start/);
					assert.match(error.message, /ENOENT/);
					assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
					assert.ok(error.cause instanceof Error);
					return true;
				},
			);
			assert.equal(existsSync(path.join(stateDir, "b.done")), true, "in-flight sibling b must settle before rejection");
			assert.equal(existsSync(path.join(stateDir, "c.started")), false, "c must not start after a spawn error");
			assert.equal(generated().length, 1);
			assert.equal(existsSync(generated()[0]!), false);
		} finally {
			if (prevNpm === undefined) delete process.env.npm_execpath;
			else process.env.npm_execpath = prevNpm;
			if (prevMode === undefined) delete process.env.FAKE_NPM_MODE;
			else process.env.FAKE_NPM_MODE = prevMode;
		}
	});
});
