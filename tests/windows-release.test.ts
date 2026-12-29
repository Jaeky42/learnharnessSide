// FORK (CI): Windows tests and packaging run concurrently. No installer can
// leave its runner before both jobs' checks have passed for this revision.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { jobsFromPages, windowsTestsPassed } from "../scripts/wait-for-windows-tests.mjs";

const root = resolve(import.meta.dirname, "..");
const context = { runId: 42, sha: "a".repeat(40), attempt: 1 };
const tests = { name: "Windows tests", run_id: context.runId, head_sha: context.sha, run_attempt: 1, status: "completed", conclusion: "success" };
const build = { ...tests, name: "Windows build", status: "in_progress", conclusion: null };
const failedBuild = { ...build, status: "completed", conclusion: "failure" };
const retry = { ...context, attempt: 2 };
const rebuilding = { ...build, run_attempt: 2 };

type Step = {
	name?: string; run?: string; uses?: string; if?: string; with?: Record<string, unknown>;
	env?: Record<string, string>; "timeout-minutes"?: number; "continue-on-error"?: boolean;
};
type Job = {
	name: string; needs?: unknown; "runs-on": string; permissions?: Record<string, string>;
	"continue-on-error"?: boolean; steps: Step[];
};
const yaml = createRequire(import.meta.url)("js-yaml") as { load(source: string): unknown };
const source = readFileSync(join(root, ".github/workflows/side-tutor-windows.yml"), "utf8");
const workflow = yaml.load(source) as { permissions: Record<string, string>; jobs: Record<string, Job> };
const jobs = Object.values(workflow.jobs);
const checkJob = jobs.find(job => job.name === tests.name)!;
const buildJob = jobs.find(job => job.name === build.name)!;

test("two independent Windows jobs prepare the same stamped checkout and retain all test groups", () => {
	assert.equal(jobs.length, 2);
	assert.deepEqual(checkJob.permissions ?? workflow.permissions, { contents: "read" });
	assert.deepEqual(buildJob.permissions, { contents: "write", actions: "read" });
	for (const job of [checkJob, buildJob]) {
		assert.equal(job["runs-on"], "windows-2025");
		assert.equal(job.needs, undefined);
		assert.ok(!job["continue-on-error"]);
		assert.ok(job.steps.every(step => !step["continue-on-error"]));
	}
	const setup = checkJob.steps.slice(0, 5);
	assert.deepEqual(buildJob.steps.slice(0, 3), setup.slice(0, 3));
	assert.deepEqual(buildJob.steps[4], setup[4]);
	assert.equal(setup[0]?.with?.["persist-credentials"], false);
	assert.equal(setup[1]?.with?.["node-version"], "26");
	assert.equal(setup[1]?.with?.cache, "npm");
	assert.equal(String(setup[1]?.with?.["cache-dependency-path"]).trim(), "package-lock.json\nplugins/*/package-lock.json");
	assert.equal(setup[2]?.run, "npm ci");
	assert.equal(setup[2]?.env?.npm_config_prefer_offline, "true");
	assert.equal(setup[3]?.run, "npm run plugins:setup");
	assert.equal(setup[3]?.env?.LH_PLUGIN_SETUP_CONCURRENCY, "4");
	assert.deepEqual(buildJob.steps[3]?.env, setup[3]?.env);
	assert.match(buildJob.steps[3]?.run ?? "", /npm run plugins:setup/);
	assert.match(setup[4]?.run ?? "", /GITHUB_RUN_NUMBER/);
	const commands = (job: Job) => job.steps.filter(s => s.run?.includes("--test ")).map(s => s.run!);
	const checks = commands(checkJob);
	assert.equal(checks.length, 4);
	assert.match(checks[0]!, /side-tutor-install.*notes-privacy/);
	assert.match(checks[1]!, /sync-\*.*cloud-\*.*sign-out-storage/);
	assert.match(checks[2]!, /flashcards.*store.test.cjs.*backend.test.cjs/);
	assert.match(checks[3]!, /coding-questions\/tests\/test-environment.test.ts/);
	assert.equal(commands(buildJob).length, 1);
	assert.match(commands(buildJob)[0]!, /electron .*pdf-native-render.*svg-native-render.*browser-service/);
});

test("Windows builds restore only compiler state and create a freshly stamped differential installer", () => {
	const caches = jobs.flatMap(job => job.steps.filter(s => s.uses?.startsWith("actions/cache")));
	assert.equal(caches.length, 1);
	const cache = caches[0]!;
	assert.equal(String(cache.with?.path).trim(), ".next/cache/.tsbuildinfo\n.next/cache/turbopack");
	assert.match(String(cache.with?.key), /next-win-.*package-lock\.json.*plugins\/\*\/package-lock\.json.*next\.config\.ts.*tsconfig\.json/);
	const steps = buildJob.steps;
	assert.ok(steps.indexOf(cache) > steps.findIndex(step => step.run?.includes("GITHUB_RUN_NUMBER")));
	assert.ok(steps.indexOf(cache) < steps.findIndex(step => step.run === "npm run build"));
	const pack = steps.find(step => step.run?.includes("npx electron-builder"));
	assert.equal(pack?.env?.ELECTRON_BUILDER_COMPRESSION_LEVEL, "3");
	assert.match(pack?.run ?? "", /--win --x64 --publish never --config electron-builder\.side-tutor\.yml/);
	assert.doesNotMatch(pack?.run ?? "", /--dir|differentialPackage|--prepackaged/);
});

test("plugin setup and Electron preload must both finish successfully", { skip: process.platform !== "linux" }, () => {
	const command = buildJob.steps[3]!.run!;
	const mocks = `
node() { echo "node $*"; return "$RUNTIME"; }
npm() { echo "npm $*"; return "$PLUGINS"; }
`;
	for (const [runtime, plugins] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
		const result = spawnSync("bash", ["-c", mocks + command], {
			encoding: "utf8", timeout: 5000, env: { NODE_ENV: "test", RUNTIME: String(runtime), PLUGINS: String(plugins) },
		});
		assert.equal(result.status, runtime || plugins, result.stderr);
		assert.match(result.stdout, /node -e .*accessSync\(require\("electron"\)\)/);
		assert.match(result.stdout, /npm run plugins:setup/);
	}
});

test("installer retries stop immediately on success or after the third failure", { skip: process.platform !== "linux" }, () => {
	const command = buildJob.steps.find(step => step.run?.includes("npx electron-builder"))!.run!;
	const mocks = `
attempts=0
npx() { echo "package"; attempts=$((attempts + 1)); test "$attempts" -eq "$SUCCESS"; }
rm() { test "$*" = "-rf dist"; }
sleep() { echo "sleep $1"; }
`;
	for (const success of [1, 2, 3, 4]) {
		const result = spawnSync("bash", ["-eo", "pipefail", "-c", mocks + command], {
			encoding: "utf8", timeout: 5000, env: { NODE_ENV: "test", SUCCESS: String(success) },
		});
		assert.equal(result.status, success > 3 ? 1 : 0, result.stderr);
		assert.equal(result.stdout.match(/^package$/gm)?.length, Math.min(success, 3));
		assert.equal(result.stdout.match(/^sleep 30$/gm)?.length ?? 0, Math.min(success - 1, 2));
	}
});

test("all checks precede the first upload, including on manual runs", () => {
	const steps = buildJob.steps;
	const uploads = jobs.flatMap(j => j.steps).filter(s => s.uses?.startsWith("actions/upload-artifact@"));
	assert.equal(uploads.length, 1);
	const upload = uploads[0]!;
	const gate = steps.find(s => s.run === "node scripts/wait-for-windows-tests.mjs")!;
	const publish = steps.find(s => s.run?.includes("gh release create"))!;
	assert.ok(gate && publish);
	assert.ok(gate["timeout-minutes"]);
	assert.equal(steps.indexOf(gate) + 1, steps.indexOf(upload));
	assert.equal(steps.indexOf(upload) + 1, steps.indexOf(publish));
	assert.equal(steps.filter(s => s.if).length, 1);
	assert.ok(checkJob.steps.every(s => !s.if));
	assert.equal(publish.if, "github.event_name == 'push'");
	assert.equal(upload.with?.["retention-days"], 30);
	assert.equal(upload.with?.["compression-level"], 0);
	assert.equal(upload.with?.["if-no-files-found"], "error");
	assert.deepEqual(String(upload.with?.path).trim().split("\n"), ["dist/*.exe", "dist/*.exe.blockmap", "dist/latest.yml"]);
	const before = steps.slice(0, steps.indexOf(gate)).map(s => s.run).join("\n");
	assert.match(before, /npm run build.*smoke-provider-runtime.*build-server.*smoke-server.mjs --electron.*--publish never.*smoke-demo-runtime.*app-update.yml.*latest.yml/s);
	assert.ok(!before.includes("gh release"));
});

test("publication requires a successful lookup of the current branch tip", { skip: process.platform !== "linux" }, () => {
	const publish = buildJob.steps.find(s => s.run?.includes("gh release create"))!.run!;
	const stubs = `
git() { echo fixture; }
gh() {
  case "$1" in
    api) echo "$TIP"; return "$LOOKUP_STATUS" ;;
    release) echo "$2 $3" ;;
    *) return 1 ;;
  esac
}
`;
	function execute(tip: string, status = "0", ref = "refs/heads/side-tutor") {
		return spawnSync("bash", ["-eo", "pipefail", "-c", stubs + publish], {
			encoding: "utf8", env: {
				NODE_ENV: "test", GITHUB_REPOSITORY: "owner/project", GITHUB_SHA: context.sha, GITHUB_REF: ref,
				SIDE_VERSION: "0.9.123", TIP: tip, LOOKUP_STATUS: status,
			},
		});
	}
	const result = execute(context.sha);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "create v0.9.123");
	for (const blocked of [execute("other"), execute(context.sha, "1"), execute(context.sha, "0", "refs/heads/main")]) {
		assert.notEqual(blocked.status, 0);
		assert.ok(!blocked.stdout.includes("create v"));
	}
});

test("the running Windows build requires successful tests from this run and commit", () => {
	assert.ok(windowsTestsPassed([build, tests], context));
	for (const jobs of [[], [tests], [build], [build, { ...tests, status: "queued", conclusion: null }]]) {
		assert.equal(windowsTestsPassed(jobs, context), false);
	}
	for (const conclusion of ["failure", "skipped", "timed_out", "cancelled", "neutral", null]) {
		assert.throws(() => windowsTestsPassed([build, { ...tests, conclusion }], context));
	}
	for (const change of [{ run_id: 41 }, { head_sha: "b".repeat(40) }, { run_attempt: 2 }, { run_attempt: 0 }, { name: "Unknown" }]) {
		assert.throws(() => windowsTestsPassed([build, { ...tests, ...change }], context));
	}
	for (const duplicate of [tests, build]) assert.throws(() => windowsTestsPassed([build, tests, duplicate], context));
});

test("a failed build can reuse green tests until a newer result supersedes them", () => {
	const history = [tests, failedBuild, rebuilding];
	assert.ok(windowsTestsPassed(history, retry));
	assert.ok(windowsTestsPassed([tests, { ...failedBuild, conclusion: "timed_out" }, rebuilding], retry));
	for (const conclusion of ["cancelled", "skipped", "success"]) {
		assert.equal(windowsTestsPassed([tests, { ...failedBuild, conclusion }, rebuilding], retry), false);
	}
	assert.equal(windowsTestsPassed([tests, rebuilding], retry), false);
	assert.equal(windowsTestsPassed([tests, build], retry), false);
	const rerun = { ...tests, run_attempt: 2 };
	assert.equal(windowsTestsPassed([{ ...rerun, status: "in_progress", conclusion: null }, ...history], retry), false);
	assert.throws(() => windowsTestsPassed([{ ...rerun, conclusion: "failure" }, ...history], retry));
	assert.ok(windowsTestsPassed([rerun, { ...tests, conclusion: "failure" }, failedBuild, rebuilding], retry));
});

test("the job list must account for every page of results", () => {
	const first = { total_count: 2, jobs: [build] };
	const second = { total_count: 2, jobs: [tests] };
	assert.deepEqual(jobsFromPages([first, second]), [build, tests]);
	for (const pages of [[], [first], [first, { ...second, total_count: 3 }], [{ total_count: 1 }]]) {
		assert.throws(() => jobsFromPages(pages));
	}
});

test("the retry command checks the current attempt too and fails on API errors", { skip: process.platform !== "linux" }, t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-windows-gate-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "gh"), `#!/bin/sh
case "$*" in
  *runs/42/attempts/2/jobs*) echo "$CURRENT" ;;
  *runs/42/jobs*filter=all*) echo "$ALL" ;;
  *) exit 1 ;;
esac
exit "$STATUS"
`, { mode: 0o700 });
	const pages = (jobs: unknown[]) => JSON.stringify([{ total_count: jobs.length, jobs }]);
	function execute(current: string, status = "0") {
		return spawnSync(process.execPath, ["scripts/wait-for-windows-tests.mjs"], {
			cwd: root, timeout: 5000, encoding: "utf8", env: {
				NODE_ENV: "test", PATH: dir, GITHUB_REPOSITORY: "owner/project", GITHUB_RUN_ID: "42",
				GITHUB_SHA: context.sha, GITHUB_RUN_ATTEMPT: "2",
				ALL: pages([tests, failedBuild, rebuilding]), CURRENT: current, STATUS: status,
			},
		});
	}
	const green = execute(pages([rebuilding]));
	assert.equal(green.status, 0, green.stderr);
	assert.match(green.stdout, /Windows tests passed for run 42, attempt 2/);
	for (const result of [
		execute(pages([rebuilding]), "1"), execute("invalid"), execute(pages([build])),
		execute(pages([rebuilding, { ...tests, run_attempt: 2, conclusion: "failure" }])),
	]) assert.equal(result.status, 1, result.stderr);
});
