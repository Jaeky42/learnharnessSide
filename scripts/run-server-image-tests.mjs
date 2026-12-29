// FORK (CI): Node 26 re-sorts CLI file arguments. The test API accepts an
// ordered list while retaining parallel execution and one process per file.
import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { pathToFileURL } from "node:url";

export function runServerImageTests(paths, concurrency = true) {
	if (!paths.length || paths.some(file => !file || /[\r\n]/.test(file))) {
		throw new Error("Usage: node scripts/run-server-image-tests.mjs <test-file> [...]");
	}
	const files = paths.map(file => resolve(file));
	return run({ files, execArgv: ["--import", "tsx"], concurrency });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const tests = runServerImageTests(process.argv.slice(2));
	// Each child reports a summary too. Only a successful, nonempty final
	// summary can pass the shard, including when a nested run was suppressed.
	let passed = false;
	tests.on("test:summary", data => {
		if (data.file === undefined) passed = data.success && data.counts.tests > 0;
	});
	await pipeline(tests, new spec(), process.stdout, { end: false });
	if (!passed) process.exitCode = 1;
}
