// FORK (CI): the Windows installer stays on its build runner instead of moving
// through an interim artifact. Before uploading or publishing, wait until the
// companion "Windows tests" job succeeds for this exact workflow run and SHA.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const testsJobName = "Windows tests";
const buildJobName = "Windows build";
const knownNames = new Set([testsJobName, buildJobName]);
const validStatuses = new Set(["queued", "in_progress", "completed", "waiting", "requested", "pending"]);
const MAX_WAIT_MS = 31 * 60_000;

export function jobsFromPages(pages) {
	if (!Array.isArray(pages) || !pages.length ||
		pages.some(page => !page || typeof page !== "object" || Array.isArray(page) || !Array.isArray(page.jobs))) {
		throw new Error("Malformed workflow job list");
	}
	const jobs = pages.flatMap(page => page.jobs);
	if (pages.some(page => !Number.isInteger(page.total_count) || page.total_count !== jobs.length)) {
		throw new Error("Incomplete workflow job list");
	}
	return jobs;
}

export function windowsTestsPassed(jobs, { runId, sha, attempt }) {
	// A failed-jobs retry can reuse successful tests from an earlier attempt.
	// Never let an older green tests job approve a newer tests execution.
	const latest = new Map();
	const seen = new Set();
	for (const job of jobs) {
		if (!knownNames.has(job?.name)) {
			throw new Error("Unexpected workflow job name");
		}
		if (job.run_id !== runId || job.head_sha !== sha ||
			!Number.isInteger(job.run_attempt) || job.run_attempt < 1 || job.run_attempt > attempt) {
			throw new Error("Unexpected workflow run, revision or attempt");
		}
		if (!validStatuses.has(job.status) || (job.status !== "completed" && job.conclusion != null)) {
			throw new Error("Unexpected workflow job status");
		}
		const key = `${job.run_attempt}:${job.name}`;
		if (seen.has(key)) throw new Error("Ambiguous workflow job");
		seen.add(key);
		const previous = latest.get(job.name);
		if (!previous || previous.run_attempt < job.run_attempt) latest.set(job.name, job);
	}

	const tests = latest.get(testsJobName);
	if (tests?.run_attempt === attempt && tests.status === "completed" && tests.conclusion !== "success") {
		throw new Error("Windows tests did not pass");
	}

	const build = latest.get(buildJobName);
	if (build?.run_attempt !== attempt || build.status !== "in_progress") return false;

	// Reuse earlier successful tests only to recover a failed or timed-out build.
	// Otherwise a partial response during a fresh retry could look like a build-only retry.
	if (tests && tests.run_attempt < attempt && !jobs.some(job =>
		job.name === buildJobName && job.run_attempt === attempt - 1 &&
		job.status === "completed" && ["failure", "timed_out"].includes(job.conclusion))) {
		return false;
	}

	return tests?.status === "completed" && tests.conclusion === "success";
}

function listJobs(endpoint) {
	const data = execFileSync("gh", ["api", "--paginate", "--slurp", endpoint], {
		encoding: "utf8",
		timeout: 30_000,
		maxBuffer: 8 * 1024 * 1024,
		windowsHide: true,
	});
	return jobsFromPages(JSON.parse(data));
}

// The workflow pins Node 26. Avoid a path comparison at this release boundary
// because Windows can spell the same checkout path several ways.
if (typeof import.meta.main !== "boolean") throw new Error("Cannot identify the workflow entry point");
if (import.meta.main) {
	const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA, GITHUB_RUN_ATTEMPT } = process.env;
	const context = { runId: Number(GITHUB_RUN_ID), sha: GITHUB_SHA, attempt: Number(GITHUB_RUN_ATTEMPT) };
	if (!GITHUB_REPOSITORY || !/^[0-9a-f]{40}$/.test(GITHUB_SHA ?? "") ||
		!Number.isSafeInteger(context.runId) || context.runId < 1 ||
		!Number.isSafeInteger(context.attempt) || context.attempt < 1) {
		throw new Error("Missing or invalid GitHub Actions run environment");
	}
	const run = `repos/${GITHUB_REPOSITORY}/actions/runs/${context.runId}`;
	const start = Date.now();
	const deadline = start + MAX_WAIT_MS;
	// The workflow step also sets a hard timeout. API errors and malformed
	// responses fail the step, so upload and release creation cannot run.
	for (;;) {
		const jobs = listJobs(`${run}/jobs?filter=all&per_page=100`);
		if (!windowsTestsPassed(jobs, context)) {
			if (Date.now() >= deadline) throw new Error("Timed out waiting for Windows tests");
			await delay(Date.now() - start < 120_000 ? 2_000 : 10_000);
			continue;
		}
		// Cross-check retries against the attempt-specific endpoint in case
		// the all-attempts list hasn't caught up with a repeated tests job.
		if (context.attempt > 1) {
			const current = listJobs(`${run}/attempts/${context.attempt}/jobs?per_page=100`);
			if (current.some(job => job.run_attempt !== context.attempt)) {
				throw new Error("Could not confirm Windows tests for this retry");
			}
			const earlier = jobs.filter(job => job.run_attempt < context.attempt);
			const seenCurrent = jobs.filter(job => job.run_attempt === context.attempt);
			const namesOf = list => list.map(job => job.name).sort().join("\0");
			if (!windowsTestsPassed([...earlier, ...current], context) || namesOf(current) !== namesOf(seenCurrent)) {
				throw new Error("Could not confirm Windows tests for this retry");
			}
		}
		console.log(`Windows tests passed for run ${context.runId}, attempt ${context.attempt}, commit ${context.sha}.`);
		break;
	}
}
