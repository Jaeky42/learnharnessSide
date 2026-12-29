import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const runnerScript = join(root, "scripts/run-server-image-tests.mjs");

function cleanTestEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", ...extra };
	for (const key of Object.keys(env)) {
		if (key.startsWith("NODE_TEST_") && !(key in extra)) delete env[key];
	}
	return env;
}

function runShardRunner(args: string[], extraEnv: Record<string, string> = {}) {
	return spawnSync(process.execPath, [runnerScript, ...args], {
		cwd: root,
		encoding: "utf8",
		env: cleanTestEnv(extraEnv),
		timeout: 30_000,
	});
}

test("runner CLI validates nonempty input and does not silently pass under inherited NODE_TEST_CONTEXT", t => {
	const empty = runShardRunner([]);
	assert.notEqual(empty.status, 0);
	assert.match(empty.stderr, /Usage:/);

	const blankArg = runShardRunner([""]);
	assert.notEqual(blankArg.status, 0);

	const newlineArg = runShardRunner(["a\nb.test.ts"]);
	assert.notEqual(newlineArg.status, 0);

	const dir = mkdtempSync(join(tmpdir(), "lh-runner-ctx-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const passFile = join(dir, "pass.test.ts");
	writeFileSync(passFile, `import test from "node:test"; test("ok", () => {});\n`);
	const inherited = runShardRunner([passFile], { NODE_TEST_CONTEXT: "child-v8" });
	assert.notEqual(inherited.status, 0, "Zero-test recursive skip must never exit 0");
});

test("runner CLI executes .ts and .tsx fixtures with process isolation, spec output and parallelism", t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-runner-iso-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const pidLog = join(dir, "pids.log");
	const checkParallel = availableParallelism() >= 3;
	const readyA = join(dir, "a.ready");
	const readyB = join(dir, "b.ready");

	const handshake = (own: string, peer: string) => checkParallel ? `
	writeFileSync(${JSON.stringify(own)}, String(process.pid));
	const deadline = Date.now() + 15_000;
	while (!existsSync(${JSON.stringify(peer)})) {
		if (Date.now() > deadline) throw new Error("Expected concurrent execution of test files");
		await new Promise(resolve => setTimeout(resolve, 10));
	}
` : "";

	const fileA = join(dir, "alpha.test.ts");
	writeFileSync(fileA, `
import assert from "node:assert/strict";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import test from "node:test";

test("alpha isolated ts", async () => {
	assert.equal(process.env.NODE_ENV, "test");
	assert.equal(process.env.LH_SCHED_ENV_PROP, "yes");
	const marker: string | undefined = (globalThis as Record<string, string | undefined>).__lhIsoProbe;
	assert.equal(marker, undefined);
	(globalThis as Record<string, string | undefined>).__lhIsoProbe = "alpha";
	appendFileSync(${JSON.stringify(pidLog)}, \`alpha:\${process.pid}\\n\`);
	${handshake(readyA, readyB)}
});
`);

	const fileB = join(dir, "beta.test.tsx");
	writeFileSync(fileB, `/** @jsx h */
import assert from "node:assert/strict";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import test from "node:test";

function h(tag: string) { return { tag }; }

test("beta isolated tsx", async () => {
	const element = <section />;
	assert.equal(element.tag, "section");
	assert.equal((globalThis as Record<string, string | undefined>).__lhIsoProbe, undefined);
	(globalThis as Record<string, string | undefined>).__lhIsoProbe = "beta";
	appendFileSync(${JSON.stringify(pidLog)}, \`beta:\${process.pid}\\n\`);
	${handshake(readyB, readyA)}
});
`);

	const result = runShardRunner([fileA, fileB], { LH_SCHED_ENV_PROP: "yes" });
	assert.equal(result.status, 0, result.stderr + result.stdout);
	assert.match(result.stdout, /pass 2/);
	assert.match(result.stdout, /fail 0/);

	const lines = readFileSync(pidLog, "utf8").trim().split("\n");
	assert.equal(lines.length, 2);
	const pids = new Set(lines.map(line => line.split(":")[1]));
	assert.equal(pids.size, 2, "Each test file must run in its own isolated child process");
	assert.ok(!pids.has(String(process.pid)));
});

test("runner CLI propagates cancellations, assertions, top-level exceptions and missing files", t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-runner-fail-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const passFile = join(dir, "pass.test.ts");
	const failAssert = join(dir, "fail-assert.test.ts");
	const failThrow = join(dir, "fail-throw.test.ts");
	const cancelled = join(dir, "cancelled.test.ts");
	writeFileSync(passFile, `import test from "node:test"; test("ok", () => {});\n`);
	writeFileSync(failAssert, `import assert from "node:assert/strict"; import test from "node:test"; test("boom", () => { assert.equal(1, 2); });\n`);
	writeFileSync(failThrow, `throw new Error("top-level crash");\n`);

	writeFileSync(cancelled, `import test from "node:test";
test("unfinished", { timeout: 10 }, () => new Promise(resolve => setTimeout(resolve, 100)));\n`);
	const incomplete = runShardRunner([cancelled]);
	assert.equal(incomplete.status, 1);
	assert.match(incomplete.stdout, /cancelled 1/);

	const assertResult = runShardRunner([passFile, failAssert]);
	assert.equal(assertResult.status, 1);
	assert.match(assertResult.stdout, /fail 1/);

	const throwResult = runShardRunner([failThrow]);
	assert.equal(throwResult.status, 1);

	const missingResult = runShardRunner([join(dir, "does-not-exist.test.ts")]);
	assert.equal(missingResult.status, 1);
});

test("runner preserves caller scheduling order instead of re-sorting paths alphabetically", t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-runner-order-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const execLog = join(dir, "exec.log");
	const names = ["z-first.test.ts", "m-second.test.ts", "a-third.test.ts"];
	const fixtureFiles = names.map(name => {
		const file = join(dir, name);
		writeFileSync(file, `
import { appendFileSync } from "node:fs";
import test from "node:test";
test(${JSON.stringify(name)}, () => {
	appendFileSync(${JSON.stringify(execLog)}, ${JSON.stringify(name)} + "\\n");
});
`);
		return file;
	});

	// Run inside an isolated child Node process without NODE_TEST_CONTEXT so
	// this test works cleanly inside the normal local suite without recursing.
	const probe = join(dir, "probe.mjs");
	writeFileSync(probe, `
import { basename } from "node:path";
import { writeFileSync } from "node:fs";
import { runServerImageTests } from ${JSON.stringify(pathToFileURL(runnerScript).href)};

const files = process.argv.slice(2);
const dequeued = [];
for await (const { type, data } of runServerImageTests(files)) {
	if (type === "test:dequeue" && data.nesting === 0 && files.includes(data.name)) {
		dequeued.push(basename(data.name));
	}
}

writeFileSync(${JSON.stringify(execLog)}, "");
for await (const { type } of runServerImageTests(files, 1)) {
	if (type === "test:fail") process.exitCode = 1;
}
console.log(JSON.stringify(dequeued));
`);

	const result = spawnSync(process.execPath, [probe, ...fixtureFiles], {
		cwd: root,
		encoding: "utf8",
		env: cleanTestEnv(),
		timeout: 30_000,
	});
	assert.equal(result.status, 0, result.stderr + result.stdout);
	assert.deepEqual(JSON.parse(result.stdout), names);
	assert.deepEqual(readFileSync(execLog, "utf8").trim().split("\n").map(line => basename(line)), names);
});
