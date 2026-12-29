import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { qualityNames, qualityPassed } from "../scripts/wait-for-server-quality.mjs";

const root = resolve(import.meta.dirname, "..");
const context = { runId: 42, sha: "a".repeat(40), attempt: 1 };
function job(name: string, attempt = 1) {
	return { name, run_id: context.runId, head_sha: context.sha, run_attempt: attempt, status: "completed", conclusion: "success" };
}
const checks = qualityNames.map(name => job(name));
const gate = job("Quality gate");
const image = { ...job("Build, smoke-test and publish"), status: "in_progress", conclusion: null };
const green = [...checks, gate, image];

test("the running image job requires every check and the native quality gate on this SHA", () => {
	assert.equal(qualityPassed(green, context), true);
	for (const part of green) {
		const remaining = green.filter(item => item !== part);
		assert.equal(qualityPassed(remaining, context), false);
		assert.throws(() => qualityPassed([...green, part], context), /Ambiguous/);
	}
	for (const other of [{ head_sha: "b".repeat(40) }, { run_id: 10 }, { run_attempt: 2 }]) {
		assert.throws(() => qualityPassed([...green, { ...gate, ...other }], context), /Unexpected/);
	}
	for (const part of [...checks, gate]) {
		const remaining = green.filter(item => item !== part);
		assert.equal(qualityPassed([...remaining, { ...part, status: "queued", conclusion: null }], context), false);
		for (const conclusion of ["failure", "skipped", "timed_out", "cancelled", "neutral", null]) {
			assert.throws(() => qualityPassed([...remaining, { ...part, conclusion }], context), /did not pass/);
		}
	}
});

test("failed-jobs reruns can reuse green jobs but stale successes cannot authorize new checks", () => {
	const retry = { ...context, attempt: 2 };
	const running = { ...image, run_attempt: 2 };
	const imageFailure = { ...image, status: "completed", conclusion: "failure" };
	assert.equal(qualityPassed(green, retry), false);
	assert.equal(qualityPassed([...green, running], retry), false);
	const imageOnly = [...checks, gate, imageFailure, running];
	assert.equal(qualityPassed(imageOnly, retry), true);
	for (const conclusion of ["cancelled", "skipped", "timed_out", "success", null]) {
		assert.equal(qualityPassed([...checks, gate, { ...imageFailure, conclusion }, running], retry), false);
	}
	for (const name of [undefined, "", "unknown check"]) {
		assert.throws(() => qualityPassed([...imageOnly, { ...job("check", 2), name, conclusion: "failure" }], retry), /job name/);
	}
	const duplicate = [...imageOnly, { ...imageFailure, conclusion: "success" }];
	for (const order of [duplicate, duplicate.toReversed()]) {
		assert.throws(() => qualityPassed(order, retry), /Ambiguous/);
	}
	const repeated = { ...checks[0]!, run_attempt: 2 };
	assert.equal(qualityPassed([running, repeated, ...checks, gate, imageFailure], retry), false);
	assert.throws(() => qualityPassed([...green, running, { ...repeated, conclusion: "failure" }], retry), /did not pass/);
	const failed = [{ ...checks[0]!, conclusion: "failure" }, ...checks.slice(1), { ...gate, conclusion: "skipped" }];
	assert.equal(qualityPassed([running, repeated, ...failed], retry), false);
	assert.equal(qualityPassed([running, repeated, job(gate.name, 2), ...failed], retry), true);
});

test("the gate command requires usable GitHub job data before returning success", { skip: process.platform !== "linux" }, t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-gate-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "gh"), `#!/bin/sh
set -eu
test "$1" = api
test "$2" = --paginate
test "$3" = --slurp
case "$4" in
  'repos/org/project/actions/runs/42/jobs?filter=all&per_page=100') printf '%s\\n' "$DATA" ;;
  'repos/org/project/actions/runs/42/attempts/2/jobs?per_page=100') printf '%s\\n' "$CURRENT" ;;
  *) exit 2 ;;
esac
exit "$RESULT"
`, { mode: 0o700 });
	const execute = (data: string, status = 0, current = "") => spawnSync(process.execPath, ["scripts/wait-for-server-quality.mjs"], {
		cwd: root, encoding: "utf8", timeout: 5000, env: {
			PATH: dir, NODE_ENV: "test", GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: current ? "2" : "1", CURRENT: current,
			GITHUB_REPOSITORY: "org/project", GITHUB_SHA: context.sha, DATA: data, RESULT: String(status),
		},
	});
	const pages = [checks, [gate, image]].map(jobs => ({ total_count: green.length, jobs }));
	const ok = execute(JSON.stringify(pages));
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(execute(JSON.stringify(pages), 1).status, 1);
	assert.equal(execute(JSON.stringify([{ jobs: green, total_count: green.length + 1 }])).status, 1);
	assert.equal(execute("bad response").status, 1);

	const response = (jobs: unknown[]) => JSON.stringify([{ jobs, total_count: jobs.length }]);
	const running = { ...image, run_attempt: 2 };
	const all = response([...checks, gate, { ...image, status: "completed", conclusion: "failure" }, running]);
	assert.equal(execute(all, 0, response([running])).status, 0);
	for (const current of [[], [image], [running, running], [running, { ...checks[0], run_attempt: 2 }]]) {
		assert.equal(execute(all, 0, response(current)).status, 1);
	}
	const repeated = { ...checks[0], run_attempt: 2 };
	const retried = [repeated, job(gate.name, 2), running];
	assert.equal(execute(response([...green, ...retried]), 0, response(retried)).status, 0);
});

test("only the two tested tags at the current branch tip can reach Docker login", { skip: process.platform !== "linux" }, () => {
	const yaml = createRequire(import.meta.url)("js-yaml");
	const data = yaml.load(readFileSync(join(root, ".github/workflows/server-image.yml"), "utf8"));
	const publish = data.jobs.image.steps.find((s: { name: string }) => s.name === "Publish").run;
	const shell = `docker() {
  if [[ "$1 $2" == 'image inspect' ]]; then
    if [[ "$5" == "$MISMATCH" ]]; then echo changed; else echo tested; fi
    [[ "$FAIL" != inspect ]]
  else
    if [[ "$1" == login ]]; then read -r _; fi
    echo "$1 $2"
  fi
}
gh() { echo "$TIP"; [[ "$FAIL" != tip ]]; }
`;
	for (const channel of ["dev", "latest"]) {
		const tag = "ghcr.io/org/project:" + channel;
		const pinned = tag + "-aaaaaaa";
		function execute(tip: string, mismatch = "", fail = "") {
			return spawnSync("bash", ["-c", shell + publish], {
				encoding: "utf8", env: {
					NODE_ENV: "test", CHANNEL: channel, IMAGE: "ghcr.io/org/project", TESTED_IMAGE_ID: "tested",
					GITHUB_REPOSITORY: "org/project", GITHUB_ACTOR: "test", GITHUB_SHA: context.sha, GITHUB_REF_NAME: "branch",
					GH_TOKEN: "fixture", TIP: tip, MISMATCH: mismatch, FAIL: fail,
				},
			});
		}
		const result = execute(context.sha);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(result.stdout.trim().split("\n"), ["login ghcr.io", "push " + tag, "push " + pinned]);
		for (const failure of [
			execute("other"), execute(context.sha, tag), execute(context.sha, pinned),
			// Correct stdout must not mask a failed verification command.
			execute(context.sha, "", "inspect"), execute(context.sha, "", "tip"),
		]) {
			assert.notEqual(failure.status, 0);
			assert.equal(failure.stdout, "");
		}
	}
});
