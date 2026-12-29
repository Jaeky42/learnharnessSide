import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";

// The Coding questions plugin runs the teacher's test program with whatever
// program it names (plugins/coding-questions/src/runner.ts). On the server
// image Python and SQL questions need python3 (python answering too) and the
// sqlite3 command; JavaScript uses the image's own Node.
const root = path.join(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

describe("the server image runs the Coding questions languages", () => {
	it("installs python3, python-is-python3 and sqlite3 in the stage that runs", () => {
		const dockerfile = read("Dockerfile");
		const runStage = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
		const install = /apt-get install[^\n]*/.exec(runStage)?.[0] ?? "";
		for (const name of ["python3", "python-is-python3", "sqlite3"]) {
			assert.match(install, new RegExp(`(?:^|\\s)${name}(?:\\s|\\\\|$)`), `the run stage installs Debian's ${name} package`);
		}
		// The browser stays on the same line (tests/server-image-browser.test.ts reads the first one).
		assert.match(install, /(?:^|\s)chromium(?:\s|$)/);
		assert.match(install, /--no-install-recommends/);
	});

	it("the image workflow runs each language from stdin in the built image", () => {
		const workflow = read(".github/workflows/server-image.yml");
		for (const check of ["docker exec lh python3 --version", "docker exec lh python --version", "docker exec lh sqlite3 --version"]) {
			assert.ok(workflow.includes(check), check);
		}
		assert.match(workflow, /docker exec -i lh env -i [^\n]* python3 -\)" = "42"/);
		assert.match(workflow, /docker exec -i lh env -i [^\n]* node -\)" = "42"/);
		assert.match(workflow, /sqlite3 :memory: [^\n]*docker exec -i lh env -i [^\n]* sh -s\)" = "42"/);
	});

	// The test program's allow-listed environment (plugins/coding-questions/src/test-environment.ts)
	// is observed with real programs on Linux and on Windows: plugins/*/tests aren't in the
	// tests/ globs, so each workflow names the file itself.
	it("both workflows run the test-environment test; the image workflow the runner's too", () => {
		const testEnvironment = "plugins/coding-questions/tests/test-environment.test.ts";
		const runner = "plugins/coding-questions/tests/runner.test.ts";
		const yaml = createRequire(import.meta.url)("js-yaml");
		const runLines = (file: string) => {
			const jobs = yaml.load(read(file)).jobs as Record<string, { steps: { run?: string }[] }>;
			return Object.values(jobs).flatMap(job => job.steps.flatMap(step => step.run?.split("\n") ?? []))
				.filter(line => /^\s*(?:NODE_ENV="test" )?npx tsx --test /.test(line));
		};
		const linux = runLines(".github/workflows/server-image.yml");
		assert.ok(linux.some((line) => /npx tsx --test /.test(line) && line.includes(testEnvironment) && line.includes(runner)), "server-image.yml runs both plugin test files");
		const windows = runLines(".github/workflows/side-tutor-windows.yml");
		assert.ok(windows.some((line) => /npx tsx --test /.test(line) && line.includes(testEnvironment)), "side-tutor-windows.yml runs the test-environment test");
		for (const file of [testEnvironment, runner]) assert.ok(fs.existsSync(path.join(root, file)), file);
	});
});
