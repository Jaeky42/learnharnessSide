import { getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { configureAntigravityBackgroundPolicy, notifyAntigravityChange } from "../agent/antigravity/bridge.ts";
import { settingsStore } from "../store/settings.ts";

/** Fresh admission state, not a process-wide cache. Existing runs retain
 * their engines; only new chat/job/extraction/compaction admissions consult it. */
export function antigravityEnabled(): boolean {
	return settingsStore.readSettings()?.antigravity?.enabled === true;
}

/** Whether background helpers and automatic follow-ups may use Google Antigravity
 * (defaults to true when unset). */
export function antigravityBackgroundAllowed(): boolean {
	return settingsStore.readSettings()?.antigravity?.allowBackgroundUse !== false;
}

/** Installation/opt-in availability only, never authenticated readiness. */
export function antigravityAvailable(): boolean {
	return antigravityEnabled() && getAntigravityBinary() !== null;
}

configureAntigravityBackgroundPolicy({
	backgroundAllowed: () => antigravityBackgroundAllowed(),
	wakeAllowed: () => antigravityEnabled() && antigravityBackgroundAllowed(),
});

export { notifyAntigravityChange };
