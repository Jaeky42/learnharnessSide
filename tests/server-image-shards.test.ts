import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const yaml = createRequire(import.meta.url)("js-yaml") as { load(source: string): unknown };
type Step = { id?: string; name?: string; uses?: string; with?: Record<string, string>; if?: string; run?: string; env?: Record<string, string> };
type Job = { needs?: string; if?: string; "continue-on-error"?: boolean; steps: Step[] };
type Quality = Job & { strategy: { "fail-fast": boolean; matrix: { include: { lane: string; shard?: number }[] } } };
const root = resolve(import.meta.dirname, "..");
const workflow = readFileSync(join(root, ".github/workflows/server-image.yml"), "utf8");
const { quality, image, deploy } = (yaml.load(workflow) as { jobs: { quality: Quality; image: Job; deploy: Job } }).jobs;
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
}

test("all current root tests run exactly once across the SDK step and three groups", () => {
	checkCoverage(root);
});

test("the selector handles mixed files, rejects invalid groups and fails on an empty group", t => {
	const cwd = mkdtempSync(join(tmpdir(), "lh-shards-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	mkdirSync(join(cwd, "tests"));
	const add = (name: string) => writeFileSync(join(cwd, "tests", name), "");
	for (const file of ["plugin-types.test.ts", "plugin-view-types.test.ts", "ignored.ts", "a.test.ts", "b.test.tsx"]) add(file);
	for (const n of [0, 1.5, 3, 4, undefined]) assert.notEqual(select(cwd, n).status, 0);
	for (const file of ["with spaces.test.ts", "obsidian-sync.test.ts", "plugin-thing.test.ts", "plugin-types.test.tsx", "ui.test.tsx"]) add(file);
	checkCoverage(cwd);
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

test("image publication requires the entire Linux matrix and the existing server deployment gate", () => {
	assert.equal(quality.strategy["fail-fast"], false);
	assert.equal(quality["continue-on-error"], undefined);
	assert.deepEqual(tasks.map(t => t.lane).sort(), ["quality", "shard", "shard", "shard"]);
	assert.deepEqual(shards, [1, 2, 3]);
	assert.equal(image.needs, "quality");
	assert.equal(image.if, undefined);
	assert.equal(deploy.needs, "image");
	assert.equal(deploy.if, "github.event_name == 'push' && github.ref == 'refs/heads/claude/pensive-goldberg-7dty2m'");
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
	assert.ok(run.run?.includes('npx tsx --test "${files[@]}"'));
	assert.equal(run.env?.NODE_ENV, "test");
});
