/**
 * FORK (multi-session topics): contracts for multi-session Topics, folder-level
 * unit dependency DAGs, per-session topic links, tool result details, and
 * unit/split advancement payloads.
 *
 * Pure types only — safe in server, agent, store, and browser bundles.
 */

import type { PlanTree } from "./plan.ts";

export interface TopicMeta {
	/** Master dependency DAG of session-sized units (reuses PlanTree: nodes + edges + version). */
	tree: PlanTree;
	/** Maps unit slug (PlanNode.id) -> assigned chatId once a unit's session is created. */
	unitSessions: Record<string, string>;
	/** Unit slugs explicitly completed (via topic_unit_complete or mid-lesson split). */
	completedUnitIds: string[];
	updatedAt: string;
}

export interface ChatTopicLink {
	folderId?: string;
	unitId?: string;
	order?: number;
	multiSession?: boolean;
	handoffBrief?: string;
	spawnMode?: "unit" | "split";
	previousChatId?: string;
}

export interface TopicNextUnit {
	unitId: string;
	title: string;
	order: number;
	chatId?: string;
}

export interface TopicPlanToolDetails {
	ok: true;
	topicTitle: string;
	folderId: string;
	tree: PlanTree;
	activeUnitId: string;
}

export interface TopicUnitCompleteDetails {
	ok: true;
	folderId: string;
	topicTitle: string;
	completedUnitId: string;
	completedUnitTitle: string;
	summary: string;
	nextUnits: TopicNextUnit[];
}

export type TopicAdvanceRequest =
	| { mode: "unit"; unitId: string; intent?: "open" }
	| { mode: "split" };

export interface TopicAdvanceResponse {
	chatId: string;
	folderId: string;
	unitId: string;
	unitTitle: string;
	existing: boolean;
	openingPrompt?: string;
}
