import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { describe, it } from "node:test";

const yaml = createRequire(import.meta.url)("js-yaml") as { load(source: string): unknown };
type Workflow = {
	on: { push: { branches: string[]; "paths-ignore": string[] }; workflow_dispatch?: unknown };
	jobs: Record<string, { steps: { run?: string; if?: string }[] }>;
};

const instructions = [
	"AGENTS.md", "CLAUDE.md", "GEMINI.md", "docs/fork/review-policy.md",
	".agents/rules/cloud-sync.md", ".agents/agents/test-verifier.md",
	".agents/skills/verify-and-ship/SKILL.md", ".claude/agents/test-verifier.md",
	".claude/settings.json", ".codex/agents/test-verifier.toml",
];

for (const { file, branches, publish } of [
	{ file: "server-image.yml", branches: ["side-tutor", "claude/pensive-goldberg-7dty2m"], publish: "docker push" },
	{ file: "side-tutor-windows.yml", branches: ["side-tutor"], publish: "gh release create" },
]) {
	describe(file, () => {
		const source = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
		const workflow = yaml.load(source) as Workflow;
		const ignored = workflow.on.push["paths-ignore"];
		// A push is skipped only when every changed path matches an ignore pattern.
		const skips = (files: string[]) => files.every((path) => ignored.some((glob) => posix.matchesGlob(path, glob)));

		it("keeps release branches and manual dry runs separate", () => {
			assert.deepEqual(workflow.on.push.branches.toSorted(), branches.toSorted());
			assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
			const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
			const publishers = steps.filter((step) => step.run?.includes(publish));
			assert.ok(publishers.length);
			for (const step of publishers) assert.equal(step.if, "github.event_name == 'push'");
		});

		it("skips changes confined to docs and coding agents", () => {
			for (const path of instructions) assert.ok(skips([path]), path);
			assert.ok(skips(instructions));
		});

		it("runs for app, authoring skill, test or workflow changes even alongside instructions", () => {
			for (const path of [
				"src/agent/teacher-agent.ts", "app/page.tsx", "skills/learnharness-plugins/SKILL.md",
				"tests/agent-workflow.test.ts", `.github/workflows/${file}`,
				".codex/config.toml", ".claude/other.json",
			]) {
				assert.equal(skips([path]), false, path);
				assert.equal(skips([...instructions, path]), false, `mixed push with ${path}`);
			}
		});
	});
}
