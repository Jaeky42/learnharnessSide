import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Tool } from "@earendil-works/pi-ai";

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;

export const LEARNHARNESS_AGENT_NAME = "learnharness";

export type AntigravityTurnFiles = { cwd: string; agentFile: string };

const AGENT_FRONTMATTER = `---
name: learnharness
description: LearnHarness interactive learning and helper agent
tools: []
mainAgent: true
subagent: false
commandExecutionPolicy: off
---`;

const ENVIRONMENT_DIRECTIVE = [
	"You are running inside LearnHarness (not a code-editing IDE).",
	"Communicate with plain Markdown and LaTeX prose — do not wrap concepts in fake `file://` links unless citing an actual source file path.",
	"All built-in filesystem and terminal tools are disabled.",
	'When tools are listed below under `# Available LearnHarness MCP Tools`, invoke them directly via `call_mcp_tool` with `ServerName: "learnharness"`, `ToolName: "<tool name>"`, and `Arguments: <JSON arguments matching parameters>` (do NOT attempt to read tool schema files from disk).',
].join(" ");

export function buildLearnHarnessAgentMarkdown(systemPrompt: string, tools: readonly Tool[]): string {
	const sections: string[] = [AGENT_FRONTMATTER, ENVIRONMENT_DIRECTIVE];
	const trimmedPrompt = systemPrompt.trim();
	if (trimmedPrompt) sections.push(trimmedPrompt);
	if (tools.length > 0) {
		const toolLines = tools.map((tool) => [
			`## ${tool.name}`,
			tool.description,
			`Parameters JSON Schema: \`${JSON.stringify(tool.parameters)}\``,
		].join("\n"));
		sections.push(`# Available LearnHarness MCP Tools\n\n${toolLines.join("\n\n")}`);
	}
	return `${sections.join("\n\n")}\n`;
}

export async function createAgentFiles(systemPrompt: string, tools: readonly Tool[]): Promise<AntigravityTurnFiles> {
	const cwd = await mkdtemp(join(tmpdir(), "antigravity-cwd-"));
	try {
		const agentsDir = join(cwd, ".agents", "agents");
		await mkdir(agentsDir, { recursive: true, mode: PRIVATE_DIR_MODE });
		const agentFile = join(agentsDir, `${LEARNHARNESS_AGENT_NAME}.md`);
		await writeFile(agentFile, buildLearnHarnessAgentMarkdown(systemPrompt, tools), { mode: PRIVATE_FILE_MODE });
		return { cwd, agentFile };
	} catch (error) {
		await rm(cwd, { recursive: true, force: true });
		throw error;
	}
}

export async function removeAgentFiles(files: AntigravityTurnFiles): Promise<void> {
	await rm(files.cwd, { recursive: true, force: true });
}
