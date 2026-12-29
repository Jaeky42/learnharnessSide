import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { qualityNames } from "../scripts/wait-for-server-quality.mjs";

const yaml = createRequire(import.meta.url)("js-yaml") as { load(source: string): unknown };
type Step = { id?: string; name?: string; uses?: string; with?: Record<string, string>; if?: string; run?: string; env?: Record<string, string>; "continue-on-error"?: boolean; "timeout-minutes"?: number };
type Job = { name: string; needs?: string | string[]; if?: string; "continue-on-error"?: boolean; steps: Step[] };
type Quality = Job & { strategy: { "fail-fast": boolean; matrix: { include: { lane: string; name: string; shard?: number }[] } } };
const root = resolve(import.meta.dirname, "..");
const workflow = readFileSync(join(root, ".github/workflows/server-image.yml"), "utf8");
const { quality, ready, image, deploy } = (yaml.load(workflow) as { jobs: { quality: Quality; ready: Job; image: Job; deploy: Job } }).jobs;
const tasks = quality.strategy.matrix.include;
const shards = tasks.filter(t => t.lane === "shard").map(t => t.shard);
const script = join(root, "scripts/server-image-shards.mjs");

function select(cwd: string, shard: number | undefined) {
	return spawnSync(process.execPath, [script, String(shard)], { cwd, encoding: "utf8" });
}

function checkCoverage(cwd: string) {
	const expected = readdirSync(join(cwd, "tests")).filter(name => !name.startsWith(".") && /\.test\.tsx?$/.test(name)).map(name => `tests/${name}`);
	const sdk = expected.filter(file => /^tests\/plugin-.*types\.test\.ts$/.test(file));
	const groups = shards.map(n => {
		const result = select(cwd, n);
		assert.equal(result.status, 0, result.stderr);
		const files = result.stdout.trimEnd().split("\n");
		assert.ok(files[0]);
		return files;
	});
	// Array equality catches duplicates as well as omissions.
	assert.deepEqual([...sdk, ...groups.flat()].sort(), expected.sort());
	for (const suffix of ["", ".ts", ".tsx"]) {
		const counts = groups.map(files => files.filter(f => f.endsWith(suffix)).length);
		assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `Uneven ${suffix} counts: ${counts}`);
	}
	return groups;
}

test("all current root tests run exactly once across the SDK step and three groups", () => {
	const groups = checkCoverage(root);
	assert.deepEqual(groups.map(group => group[0]).sort(), [
		"tests/math-delims-cache.test.ts", "tests/obsidian-sync.test.ts", "tests/voice-view-ui.test.tsx",
	]);
	for (const name of ["prober-stop-after-probe-done", "community-plugin-catalog", "account-export"]) {
		assert.ok(groups.some(group => group.slice(0, 3).includes(`tests/${name}.test.ts`)), name);
	}
});

test("the selector handles mixed files, rejects invalid groups and fails on an empty group", t => {
	const cwd = mkdtempSync(join(tmpdir(), "lh-shards-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	mkdirSync(join(cwd, "tests"));
	const add = (name: string) => writeFileSync(join(cwd, "tests", name), "");
	for (const file of ["plugin-types.test.ts", "plugin-view-types.test.ts", "ignored.ts", "a.test.ts", "b.test.tsx"]) add(file);
	for (const n of [0, 1.5, 3, 4, undefined]) assert.notEqual(select(cwd, n).status, 0);
	for (const file of ["with spaces.test.ts", "obsidian-sync.test.ts", "plugin-thing.test.ts", "plugin-types.test.tsx", "ui.test.tsx"]) add(file);
	assert.deepEqual(checkCoverage(cwd), checkCoverage(cwd));
	add("another.test.tsx");
	checkCoverage(cwd);
	if (process.platform !== "win32") {
		add("newline\nname.test.ts");
		for (const shard of shards) assert.notEqual(select(cwd, shard).status, 0);
	}
});

test("a test set containing only priority files still fits each group's available slots", t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-priority-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "tests"));
	for (const file of ["obsidian-sync.test.ts", "math-delims-cache.test.ts", "prober-stop-after-probe-done.test.ts",
		"account-export.test.ts", "voice-view-ui.test.tsx"]) {
		writeFileSync(join(dir, "tests", file), "");
	}
	checkCoverage(dir);
});

test("only the runner with Obsidian requests the CLI and a lookup error fails the job", { skip: process.platform !== "linux" }, t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-select-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const output = join(dir, "outputs");
	const command = quality.steps.find(s => s.id === "select")?.run;
	assert.ok(command);
	function execute(shard: number, prefix = "") {
		writeFileSync(output, "");
		return spawnSync("bash", ["-c", prefix + command], {
			cwd: root, encoding: "utf8",
			env: { PATH: process.env.PATH, NODE_ENV: "test", SHARD: String(shard), RUNNER_TEMP: dir, GITHUB_OUTPUT: output },
		});
	}
	for (const n of [1, 2, 3]) {
		const result = execute(n);
		assert.equal(result.status, 0, result.stderr);
		const files = readFileSync(join(dir, "app-tests"), "utf8").split("\n");
		assert.equal(readFileSync(output, "utf8").trim(), files.includes("tests/obsidian-sync.test.ts") ? "needs_obsidian=true" : "");
	}
	assert.notEqual(execute(1, "grep() { return 2; }\n").status, 0);
});

test("the workflow provides npm to test processes and prepares Electron only for the helper shard", { skip: process.platform !== "linux" }, t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-shard-env-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const command = quality.steps.find(s => s.name === "Run selected app tests")?.run;
	assert.ok(command);
	mkdirSync(join(dir, "tests"));
	mkdirSync(join(dir, "node_modules/electron"), { recursive: true });
	writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}');
	for (const name of ["tsx", ".bin"]) symlinkSync(join(root, "node_modules", name), join(dir, "node_modules", name));
	mkdirSync(join(dir, "scripts"));
	copyFileSync(join(root, "scripts/run-server-image-tests.mjs"), join(dir, "scripts/run-server-image-tests.mjs"));
	writeFileSync(join(dir, "node_modules/electron/index.js"), `
		require("node:fs").writeFileSync("electron-ready", "");
		module.exports = process.execPath;
	`);
	const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", RUNNER_TEMP: dir, npm_config_offline: "true" };
	// A parent test launched from npm would otherwise hide a missing npx.
	for (const key of Object.keys(env)) {
		if (key.startsWith("NODE_TEST_") || key === "npm_execpath") delete env[key];
	}
	for (const helper of [false, true]) {
		const file = helper ? "tests/headless-helper-lifecycle.test.ts" : "tests/ordinary.test.ts";
		writeFileSync(join(dir, "app-tests"), file + "\n");
		writeFileSync(join(dir, file), `
			import assert from "node:assert/strict";
			import { existsSync } from "node:fs";
			import test from "node:test";
			test("environment", () => {
				assert.ok(process.env.npm_execpath && existsSync(process.env.npm_execpath));
				assert.equal(existsSync("electron-ready"), ${helper});
			});
		`);
		const result: SpawnSyncReturns<string> = spawnSync("bash", ["-c", command], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
		assert.equal(result.status, 0, result.stderr + result.stdout);
		assert.match(result.stdout, /pass 1\b/);
	}
});

test("the image stays local while the matrix runs and only a push can publish after all checks", () => {
	assert.equal(quality.name, "${{ matrix.name }}");
	assert.deepEqual(tasks.map(task => task.name), qualityNames);
	assert.equal(ready.name, "Quality gate");
	assert.equal(ready.needs, "quality");
	assert.equal(ready.if, "github.event_name == 'push'");
	assert.equal(image.name, "Build, smoke-test and publish");
	assert.equal(image.needs, undefined);
	assert.equal(image.if, undefined);
	assert.equal(deploy.name, "Update the server");
	assert.deepEqual(deploy.needs, ["ready", "image"]);
	assert.equal(deploy.if, "github.event_name == 'push' && github.ref == 'refs/heads/claude/pensive-goldberg-7dty2m'");
	for (const job of [quality, ready, image]) {
		assert.ok(!job["continue-on-error"]);
		assert.ok(job.steps.every(step => !step["continue-on-error"]));
	}
	const required = image.steps.filter(step => step.name).slice(-5);
	assert.deepEqual(required.map(s => s.name), ["Build", "Smoke-test the image", "Multi-account stack and crossing tests", "Wait for the quality gate", "Publish"]);
	assert.ok(required.slice(0, 3).every(s => !s.if));
	const wait = required[3]!;
	assert.equal(wait.if, "github.event_name == 'push'");
	assert.equal(wait.run, "node scripts/wait-for-server-quality.mjs");
	assert.ok(wait["timeout-minutes"]);
	const publish = required[4]!;
	assert.equal(publish.if, wait.if);
	assert.deepEqual(image.steps.filter(step => /docker (login|push)\b/.test(step.run ?? "")), [publish]);
});

test("the CI stack uses Docker's loopback port for both HTTPS checks", { skip: process.platform !== "linux" }, t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-ci-ports-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "deploy"));
	writeFileSync(join(dir, "deploy/make-secrets.sh"), "#!/bin/sh\ntouch .env\n", { mode: 0o700 });
	const step = image.steps.find(s => s.name === "Multi-account stack and crossing tests")?.run;
	assert.ok(step);
	const stubs = `
docker() {
  case "$*" in
    "compose port caddy 443") echo "$BINDING"; return "$PORT_STATUS" ;;
    "compose logs --no-log-prefix gateway") echo "Setup code: TEST-0000" ;;
  esac
}
curl() { echo "curl $*" >&2; echo 303; }
node() { echo "node $*" >&2; }
sleep() { exit 2; }
`;
	function execute(binding: string, portStatus = 0) {
		const temp = mkdtempSync(join(dir, "runner-"));
		const result = spawnSync("bash", ["-c", stubs + step], {
			cwd: dir, encoding: "utf8", timeout: 5000,
			env: { NODE_ENV: "test", RUNNER_TEMP: temp, CHANNEL: "dev", IMAGE: "test", BINDING: binding, PORT_STATUS: String(portStatus) },
		});
		const override = readFileSync(join(temp, "stack/compose.override.yaml"), "utf8");
		assert.match(override, /ports: !override/);
		assert.deepEqual(yaml.load(override.replace("!override", "")), {
			services: { caddy: { ports: ["127.0.0.1::80", "127.0.0.1::443", "127.0.0.1::443/udp"] } },
		});
		return result;
	}
	const ok = execute("127.0.0.1:38761");
	assert.equal(ok.status, 0, ok.stderr);
	assert.match(ok.stderr, /curl .*--cacert .*caddy-root\.crt .*https:\/\/localhost:38761\//);
	assert.match(ok.stderr, /node test\/crossing\.mjs --base https:\/\/localhost:38761 --ca .*caddy-root\.crt/);
	for (const invalid of [execute(""), execute("0.0.0.0:443"), execute("127.0.0.1:88888"), execute("127.0.0.1:38761", 1)]) {
		assert.equal(invalid.status, 1);
		assert.doesNotMatch(invalid.stderr, /curl |node test/);
	}
});

test("Linux keeps the serial SDK checks, full plugin setup and all three app groups", () => {
	assert.equal(quality.strategy["fail-fast"], false);
	assert.equal(quality["continue-on-error"], undefined);
	assert.deepEqual(tasks.map(t => t.lane).sort(), ["quality", "shard", "shard", "shard"]);
	assert.deepEqual(shards, [1, 2, 3]);
	const setup = quality.steps.filter(s => !s.if);
	assert.deepEqual(setup.map(s => s.uses ?? s.run), ["actions/checkout@v7", "actions/setup-node@v7", "npm ci", "npm run plugins:setup"]);
	assert.equal(setup[1]?.with?.["node-version"], "26");
	const checks = quality.steps.filter(s => s.if === "matrix.lane == 'quality'");
	for (const cmd of ["npm run typecheck", "python3 -B -m unittest discover -s tests/skills -v", "npm run lint"]) {
		assert.ok(checks.some(s => s.run === cmd), cmd);
	}
	assert.equal(checks.filter(s => s.run === "npx tsx --test --test-concurrency=1 tests/plugin-*types.test.ts" && s.env?.NODE_ENV === "test").length, 1);
	assert.ok(checks.some(s => s.run?.includes("plugins/coding-questions/tests/runner.test.ts")));
	const [selectStep, ob, run] = quality.steps.filter(s => s.if?.startsWith("matrix.lane == 'shard'"));
	assert.ok(selectStep && ob && run);
	assert.equal(selectStep.env?.SHARD, "${{ matrix.shard }}");
	assert.ok(selectStep.run?.includes('node scripts/server-image-shards.mjs "$SHARD"'));
	assert.ok(selectStep.run?.includes("tests/obsidian-sync.test.ts"));
	assert.equal(ob.if, `matrix.lane == 'shard' && steps.${selectStep.id}.outputs.needs_obsidian == 'true'`);
	assert.ok(ob.run?.includes("obsidian-headless@$version") && ob.run.includes("LH_TEST_OB_CLI="));
	assert.ok(run.run?.includes('npx tsx scripts/run-server-image-tests.mjs "${files[@]}"'));
	assert.equal(run.env?.NODE_ENV, "test");
});
