// FORK (CI): the tested Docker image stays on its runner. GitHub's "Quality
// gate" job has needs: quality, so GitHub decides when the whole matrix passed.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const gateName = "Quality gate";
const imageName = "Build, smoke-test and publish";
// tests/server-image-shards.test.ts checks these names against the workflow.
export const qualityNames = [
	"Typecheck, plugin tests, lint",
	"Plugin SDK type tests",
	...Array.from({ length: 6 }, (_, i) => `Tests (shard ${i + 1}/6)`),
];
const knownNames = new Set([...qualityNames, gateName, imageName, "Update the server"]);

export function qualityPassed(jobs, { runId, sha, attempt }) {
	// A failed-jobs retry can reuse successful jobs from an earlier attempt.
	// Never let an older green gate approve a newer matrix execution.
	const latest = new Map();
	const seen = new Set();
	for (const job of jobs) {
		if (!knownNames.has(job.name)) throw new Error("Unexpected workflow job name");
		if (job.run_id !== runId || job.head_sha !== sha ||
			!Number.isInteger(job.run_attempt) || job.run_attempt < 1 || job.run_attempt > attempt) {
			throw new Error("Unexpected workflow run, revision or attempt");
		}
		const key = `${job.run_attempt}:${job.name}`;
		if (seen.has(key)) throw new Error("Ambiguous workflow job");
		seen.add(key);
		const previous = latest.get(job.name);
		if (!previous || previous.run_attempt < job.run_attempt) latest.set(job.name, job);
	}
	const image = latest.get(imageName);
	if (image?.run_attempt !== attempt || image.status !== "in_progress") return false;

	const gate = latest.get(gateName);
	const checks = qualityNames.map(name => latest.get(name));
	for (const job of [...checks, gate]) {
		if (job?.run_attempt === attempt && job.status === "completed" && job.conclusion !== "success") {
			throw new Error("Quality checks did not pass");
		}
	}
	// Reuse a previous gate only to recover a failed image job. Otherwise a
	// partial response during a fresh run could look like an image-only retry.
	if (gate && gate.run_attempt < attempt && !jobs.some(job =>
		job.name === imageName && job.run_attempt === attempt - 1 &&
		job.status === "completed" && job.conclusion === "failure")) return false;
	return gate?.status === "completed" && gate.conclusion === "success" &&
		checks.every(job => job && job.run_attempt <= gate.run_attempt &&
			job.status === "completed" && job.conclusion === "success");
}

function listJobs(endpoint) {
	const data = execFileSync("gh", ["api", "--paginate", "--slurp", endpoint], {
		encoding: "utf8", timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
	});
	const pages = JSON.parse(data);
	const jobs = pages.flatMap(page => page.jobs);
	if (!pages.length || pages.some(page => !Array.isArray(page.jobs) || page.total_count !== jobs.length)) {
		throw new Error("Incomplete workflow job list");
	}
	return jobs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA, GITHUB_RUN_ATTEMPT } = process.env;
	const context = { runId: Number(GITHUB_RUN_ID), sha: GITHUB_SHA, attempt: Number(GITHUB_RUN_ATTEMPT) };
	const run = `repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
	// The workflow step sets a hard timeout. API errors and malformed responses
	// fail the step, so the subsequent login and pushes cannot run.
	const start = Date.now();
	for (;;) {
		const jobs = listJobs(`${run}/jobs?filter=all&per_page=100`);
		if (!qualityPassed(jobs, context)) {
			// Check frequently near the finish, then back off on slow runs.
			await delay(Date.now() - start < 120_000 ? 2_000 : 10_000);
			continue;
		}
		// Cross-check retries against the attempt-specific endpoint in case
		// the all-attempts list hasn't caught up with a repeated check.
		if (context.attempt > 1) {
			const current = listJobs(`${run}/attempts/${context.attempt}/jobs?per_page=100`);
			const earlier = jobs.filter(job => job.run_attempt < context.attempt);
			if (current.some(job => job.run_attempt !== context.attempt) || !qualityPassed([...earlier, ...current], context)) {
				throw new Error("Could not confirm quality checks for this retry");
			}
		}
		break;
	}
}
