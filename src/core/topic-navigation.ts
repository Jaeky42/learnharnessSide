// FORK (multi-session topics): the same choices drive Continue and the map.
import type { TopicMeta, TopicNextUnit } from "./contracts/topic.ts";
import type { LhMessage } from "./native-messages.ts";
import { isTopicSeedMessage } from "./native-messages.ts";
import type { SourceFolder } from "./source-organization.ts";
import { nextReadyTopicUnits, topologicalUnitOrder } from "./topic.ts";
import type { TopicProgressState } from "./topic-progress.ts";

/** Only the active topic goes to the lesson screen. Learning records stay on the server. */
export interface TopicView {
	folder: SourceFolder & { topic: TopicMeta };
	/** Readable, verified members, including separate attempts at the same unit. */
	linkedChatIds: string[];
	states: Record<string, TopicProgressState>;
	unavailable: string[];
}

export interface TopicChoice extends TopicNextUnit {
	state: TopicProgressState;
	missing: string[];
	unavailable: boolean;
}

/** A split also has a synthetic plan and a plan-block marker. Check the exact
 * seed pairs rather than treating any transcript without learner text as new. */
export function topicSeedId(messages: readonly LhMessage[]): string | undefined {
	if (messages.length !== 2 && messages.length !== 5) return;
	const pair = (index: number, name: string) => {
		const owner = messages[index];
		const result = messages[index + 1];
		if (owner?.role !== "assistant" || !isTopicSeedMessage(owner) || owner.content.length !== 1) return false;
		const call = owner.content[0];
		return call?.type === "toolCall" && call.name === name &&
			result?.role === "toolResult" && !result.isError && (result.details as { ok?: unknown } | undefined)?.ok === true &&
			result.toolName === name && result.toolCallId === call.id;
	};
	if (!pair(0, "probe_done")) return;
	if (messages.length === 5) {
		const block = messages[4];
		const result = messages[3];
		if (!pair(2, "plan_init") || result?.role !== "toolResult" || block?.role !== "custom" || block.customType !== "plan-block" ||
			(block.details as { planCallId?: unknown } | undefined)?.planCallId !== result.toolCallId) return;
	}
	return messages[0]?.id;
}

export function topicNavigation(
	topic: TopicMeta,
	activeUnitId: string | null,
	states: Readonly<Record<string, TopicProgressState>> = {},
	unavailable: readonly string[] = [],
) {
	const completed = new Set(topic.completedUnitIds);
	const titles = new Map(topic.tree.nodes.map(node => [node.id, node.title]));
	const choices: TopicChoice[] = topologicalUnitOrder(topic.tree).map((unitId, index) => {
		const chatId = Object.hasOwn(topic.unitSessions, unitId) ? topic.unitSessions[unitId] : undefined;
		const state = Object.hasOwn(states, unitId) ? states[unitId] : undefined;
		return {
			unitId, title: titles.get(unitId)!, order: index + 1, chatId,
			state: completed.has(unitId) ? "complete" : state ?? (chatId ? "in-progress" : "upcoming"),
			unavailable: unavailable.includes(unitId),
			missing: topic.tree.edges.filter(edge => edge.to === unitId && !completed.has(edge.from))
				.map(edge => titles.get(edge.from) ?? edge.from),
		};
	});
	const byId = new Map(choices.map(choice => [choice.unitId, choice]));
	const active = activeUnitId ? byId.get(activeUnitId) : undefined;
	const ready = nextReadyTopicUnits(topic, activeUnitId)
		.map(unit => byId.get(unit.unitId)!)
		.filter(choice => !choice.unavailable);
	const resume = active?.chatId && !active.unavailable && !completed.has(active.unitId);
	const recommended = resume ? active : ready[0];
	const reason = resume ? "Pick up where you left off"
		: recommended && topic.tree.edges.some(edge => edge.from === activeUnitId && edge.to === recommended.unitId)
			? "Builds on this lesson" : "All prerequisites met";
	return {
		choices, active, recommended, reason,
		alternatives: ready.filter(choice => choice !== recommended),
		complete: choices.length > 0 && choices.every(choice => completed.has(choice.unitId)),
	};
}
