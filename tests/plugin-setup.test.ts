import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { setupPlugins } from "../scripts/setup-plugins.mjs";

// FORK (CI): exact standard SDK script shared by the four TypeScript core plugins.
const STANDARD_SDK_SCRIPT = "node ../../scripts/build-plugin-types.mjs .sdk";

function fixture(run: (root: string, plugin: (id: string, sdk?: boolean, lock?: boolean) => void) => void) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-plugin-setup-"));
	mkdirSync(path.join(root, "plugins"));
	try {
		run(root, (id, sdk = false, lock = true) => {
			const directory = path.join(root, "plugins", id);
			mkdirSync(directory, { recursive: true });
			writeFileSync(path.join(directory, "package.json"), JSON.stringify({ scripts: sdk ? { sdk: "generate-types" } : {} }));
			if (lock) writeFileSync(path.join(directory, "package-lock.json"), "{}");
		});
	} finally { rmSync(root, { recursive: true, force: true }); }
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
			const setup = section.indexOf("- run: npm run plugins:setup");
			assert.ok(setup >= 0 && setup < gate.index, `${workflow}: clean-checkout gates require plugin setup first`);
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
