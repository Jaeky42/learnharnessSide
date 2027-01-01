/**
 * FORK (multi-session topics): teacher-side server tools for Multi-Session Topics.
 *
 * Pure hexagonal agent boundary: receives storage/organization coordination
 * through `TopicToolCoordinator` — zero imports from `src/server` or `src/store`.
 */

import { Type } from "typebox";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { PlanTree, TopicPlanToolDetails, TopicUnitCompleteDetails } from "../../core/contracts.ts";
import { createTree, PlanTreeError } from "../../core/plan-tree.ts";
import { parseMermaidPlan } from "./mermaid-plan.ts";

export interface TopicToolCoordinator {
	initOrUpdateTopicPlan(input: {
		chatId: string;
		title: string;
		tree: PlanTree;
	}): TopicPlanToolDetails | { ok: false; error: string };
	completeCurrentUnit(input: {
		chatId: string;
		summary: string;
		/** Supplied by the running teacher only, never by tool arguments. */
		turnMessages?: readonly AgentMessage[];
		/** Active registered plugin question tool names for this turn; supplied by the running teacher only. */
		activePluginQuestionTools?: readonly string[];
	}): TopicUnitCompleteDetails | { ok: false; error: string };
}

export interface TopicToolContext {
	chatId: string;
	coordinator: TopicToolCoordinator;
}

const topicPlanInitInput = Type.Object({
	title: Type.String({
		minLength: 1,
		description: "Short clear title for the overall Multi-Session Topic folder (e.g. 'Linear Algebra').",
	}),
	mermaid: Type.String({
		minLength: 1,
		description:
			"Mermaid graph TD dependency map of session-sized units (3–15 units), e.g.:\ngraph TD\n  vector-spaces[Vector Spaces & Subspaces] --> linear-maps[Linear Maps & Matrices]\nIds are permanent lowercase slugs (a-z, 0-9, hyphens/underscores); `-->` means prerequisite. On revisions, keep existing IDs for every started or completed unit (you may rename titles and edit future unstarted units; dropping started unit IDs is rejected).",
	}),
});

const topicUnitCompleteInput = Type.Object({
	summary: Type.String({
		minLength: 1,
		description:
			"1–3 concise, learner-safe sentences summarizing what was checked and established in this unit, any point still to revisit, and how it sets up the next session. Omit hidden answer keys, internal tool names, and private notes.",
	}),
});

export function topicTools(ctx: TopicToolContext): Record<string, AgentTool<any>> {
	return {
		topic_plan_init: {
			name: "topic_plan_init",
			label: "topic_plan_init",
			description:
				"Create or revise the Master Topic Map for a Multi-Session Topic — a dependency graph of session-sized units (3–15 units) stored on a shared Topic folder. " +
				"Call when a session opts into multi-session mode (or when initial planning reveals a broad subject spanning multiple focused sittings), then also call `plan_init` for the current session's active unit. " +
				"When revising an existing map, keep the unit IDs for every unit with an assigned session or completion evidence; renaming titles and changing future unstarted units are allowed.",
			parameters: topicPlanInitInput,
			execute: serverExecute("topic_plan_init", topicPlanInitInput, async ({ title, mermaid }) => {
				const trimmedTitle = title.trim();
				if (!trimmedTitle) return { ok: false, error: "Topic title must be non-empty." };

				const parsed = parseMermaidPlan(mermaid);
				if (!parsed.ok || !parsed.plan) {
					return { ok: false, error: parsed.problems.join("\n") };
				}
				try {
					const tree = createTree(parsed.plan.nodes, parsed.plan.edges);
					const res = ctx.coordinator.initOrUpdateTopicPlan({
						chatId: ctx.chatId,
						title: trimmedTitle,
						tree,
					});
					if (!res.ok) return res;
					return {
						text: JSON.stringify({
							ok: true,
							folderId: res.folderId,
							unitIds: res.tree.nodes.map((n) => n.id),
							activeUnitId: res.activeUnitId,
							note:
								"Topic map saved. Now call plan_init for this session's active unit (" +
								res.activeUnitId +
								") and ask the learner to confirm before teaching.",
						}),
						details: res,
					};
				} catch (err) {
					if (err instanceof PlanTreeError) return { ok: false, error: err.message };
					throw err;
				}
			}),
		},
		topic_unit_complete: {
			name: "topic_unit_complete",
			label: "topic_unit_complete",
			description:
				"Mark the current unit of a Multi-Session Topic complete only when this session is the active assigned lesson for its unit, has a real `plan_init` map with every required step taught, checked (predictions alone do not count), and followed by learner-facing feedback with no open question remaining. Explain any missed or uncertain step before calling; unresolved misconceptions carry to the next relevant lesson. Surfaces an inline button for the learner to continue to the next ready unit.",
			parameters: topicUnitCompleteInput,
			execute: serverExecute("topic_unit_complete", topicUnitCompleteInput, async ({ summary }) => {
				const trimmedSummary = summary.trim();
				if (!trimmedSummary) return { ok: false, error: "Unit summary must be non-empty." };

				const res = ctx.coordinator.completeCurrentUnit({
					chatId: ctx.chatId,
					summary: trimmedSummary,
				});
				if (!res.ok) return res;
				return {
					text: JSON.stringify({
						ok: true,
						completedUnitId: res.completedUnitId,
						nextUnitIds: res.nextUnits.map((u) => u.unitId),
					}),
					details: res,
				};
			}),
		},
	};
}
