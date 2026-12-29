// FORK (CI): require the freshly built standalone payload to carry the same
// public release metadata as next.config.ts, including on a cache hit.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const payload = process.argv[2];
if (!payload) throw new Error("Usage: node scripts/check-build-stamp.mjs <standalone>");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const { config } = JSON.parse(readFileSync(join(payload, ".next", "required-server-files.json"), "utf8"));
const version = process.env.LH_BUILD_VERSION || pkg.version;
const homepage = process.env.LH_BUILD_HOMEPAGE || pkg.homepage;
if (!version || !homepage || config?.env?.LH_VERSION !== version || config?.env?.LH_HOMEPAGE !== homepage) {
	throw new Error("Standalone version or homepage differs from this build");
}

// Next can regenerate the manifest while reusing client chunks. Check the
// release-notes component too, independently of chunk names and module IDs.
const chunks = join(payload, ".next", "static", "chunks");
let found = false;
for (const file of globSync("**/*.js", { cwd: chunks })) {
	const code = readFileSync(join(chunks, file));
	if (!code.includes("release-notes") || !code.includes("/releases/tag/v")) continue;
	found = true;
	if (!code.includes(JSON.stringify(version)) || !code.includes(JSON.stringify(homepage))) {
		throw new Error("Compiled Settings version or homepage differs from this build");
	}
}
if (!found) throw new Error("Missing compiled Settings release notes");
console.log("Verified standalone and Settings version and homepage");
