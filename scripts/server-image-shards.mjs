// FORK (CI): distribute root tests across the Linux app runners.
// The SDK runner runs tests/plugin-*types.test.ts separately, in series.
import { readdirSync } from "node:fs";

const shardCount = 6;
const shard = Number(process.argv[2]);
if (process.argv.length !== 3 || !Number.isInteger(shard) || shard < 1 || shard > shardCount) {
	throw new Error(`Usage: node scripts/server-image-shards.mjs <1..${shardCount}>`);
}

const tests = readdirSync("tests", { withFileTypes: true })
	.filter(entry => !entry.isDirectory() && !entry.name.startsWith("."))
	.map(entry => entry.name)
	.filter(name => /\.test\.tsx?$/.test(name) && !/^plugin-.*types\.test\.ts$/.test(name))
	.sort();
if (tests.some(file => /[\r\n]/.test(file))) throw new Error("Unexpected newline in test filename");

// Reserve the same number of slots as round-robin distribution, so the total
// and the counts for each extension still differ by at most one per group.
const groups = Array.from({ length: shardCount }, () => ({ files: [], weight: 0, ts: 0, tsx: 0 }));
const extension = file => file.endsWith(".tsx") ? "tsx" : "ts";
const ordered = [...tests.filter(name => name.endsWith(".ts")), ...tests.filter(name => name.endsWith(".tsx"))];
ordered.forEach((file, index) => groups[index % groups.length][extension(file)]++);

// Approximate relative costs for long suites. Give the heaviest files first
// choice of the lightest group with room for that extension.
const priorities = new Map([
	["obsidian-sync.test.ts", 110],
	["voice-view-ui.test.tsx", 70],
	["math-delims-cache.test.ts", 40],
	["prober-stop-after-probe-done.test.ts", 30],
	["community-plugin-catalog.test.ts", 25],
	["account-export.test.ts", 20],
]);
for (const [file, weight] of priorities) {
	if (!tests.includes(file)) continue;
	const kind = extension(file);
	const [group] = groups.filter(group => group[kind] > 0).sort((a, b) => a.weight - b.weight);
	group.files.push(file);
	group.weight += weight;
	group[kind]--;
}

let cursor = 0;
for (const file of ordered) {
	if (priorities.has(file)) continue;
	const kind = extension(file);
	while (!groups[cursor % groups.length][kind]) cursor++;
	const group = groups[cursor++ % groups.length];
	group.files.push(file);
	group[kind]--;
}

const { files } = groups[shard - 1];
if (!files.length) throw new Error("Empty test shard");
for (const file of files) console.log(`tests/${file}`);
