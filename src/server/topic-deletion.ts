// FORK (multi-session topics): remove only assignments for confirmed deletions.
// Keep curriculum nodes. A new attempt starts with no inherited credit.
import type { SourceFolder, SourceOrganization } from "../core/source-organization.ts";

export function detachTopicSessions(org: SourceOrganization, deleted: ReadonlySet<string>): boolean {
	let changed = false;
	for (const { topic } of org.folders) {
		if (!topic) continue;
		if (detachAssignments(topic, deleted)) {
			topic.updatedAt = new Date().toISOString();
			changed = true;
		}
	}
	return changed;
}

function detachAssignments(topic: NonNullable<SourceFolder["topic"]>, deleted: ReadonlySet<string>) {
	const removed = new Set<string>();
	for (const [unitId, chatId] of Object.entries(topic.unitSessions)) {
		if (!deleted.has(chatId)) continue;
		delete topic.unitSessions[unitId];
		removed.add(unitId);
	}
	if (!removed.size) return false;
	topic.completedUnitIds = topic.completedUnitIds.filter(id => !removed.has(id));
	return true;
}

type MapValues = ReadonlyMap<string, { value: unknown }>;

/** Both inputs contain validated folder items. Keep whichever name and graph
 * won. Never infer a deletion from missing evidence or a failed sync read. */
export function reconcileTopicDeletions(current: MapValues, incoming: MapValues, readDeleted: () => ReadonlySet<string>) {
	const changed = new Map<string, unknown>();
	let deleted: ReadonlySet<string> | undefined;
	for (const items of [incoming, current]) {
		for (const [key, { value }] of items) {
			if (!key.startsWith("f|") || (items === current && incoming.has(key))) continue;
			const folder = value as SourceFolder | null;
			if (!folder?.topic) continue;
			try { deleted ??= readDeleted(); }
			catch { return changed; }
			if (!deleted.size) return changed;
			if (!Object.values(folder.topic.unitSessions).some(id => deleted!.has(id))) continue;
			const next = structuredClone(folder);
			if (detachAssignments(next.topic!, deleted)) changed.set(key, next);
		}
	}
	return changed;
}
