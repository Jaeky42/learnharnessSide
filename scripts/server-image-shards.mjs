// FORK (CI): distribute root tests across the three Linux test runners.
// The quality runner runs tests/plugin-*types.test.ts separately, in series.
import { readdirSync } from "node:fs";

const shard = Number(process.argv[2]);
if (process.argv.length !== 3 || ![1, 2, 3].includes(shard)) {
	throw new Error("Usage: node scripts/server-image-shards.mjs <1|2|3>");
}

const tests = readdirSync("tests", { withFileTypes: true })
	.filter(entry => !entry.isDirectory() && !entry.name.startsWith("."))
	.map(entry => entry.name)
	.filter(name => /\.test\.tsx?$/.test(name) && !/^plugin-.*types\.test\.ts$/.test(name))
	.sort();

// Round-robin across the two sorted lists in sequence so both file types
// and the overall file count differ by at most one between runners.
const ordered = [...tests.filter(name => name.endsWith(".ts")), ...tests.filter(name => name.endsWith(".tsx"))];
const files = ordered.filter((_, index) => index % 3 === shard - 1);
if (!files.length) throw new Error("Empty test shard");
for (const file of files) {
	if (/[\r\n]/.test(file)) throw new Error("Unexpected newline in test filename");
	console.log(`tests/${file}`);
}
