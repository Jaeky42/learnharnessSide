export const ANTIGRAVITY_BACKGROUND_OFF_ERROR =
	"Google Antigravity background use is off in this app. Enable Allow background use in Providers to run this work. No API-key fallback was used.";

export interface AntigravityBackgroundPolicy {
	backgroundAllowed: () => boolean;
	wakeAllowed?: () => boolean;
}

interface AntigravityBridgeState {
	policy: AntigravityBackgroundPolicy;
	listeners: Set<() => void>;
}

const BRIDGE_KEY = Symbol.for("lh.antigravity.bridge");

function state(): AntigravityBridgeState {
	const g = globalThis as typeof globalThis & { [BRIDGE_KEY]?: AntigravityBridgeState };
	return (g[BRIDGE_KEY] ??= {
		policy: { backgroundAllowed: () => true },
		listeners: new Set(),
	});
}

export function configureAntigravityBackgroundPolicy(policy: AntigravityBackgroundPolicy): void {
	state().policy = policy;
}

export function antigravityBackgroundAllowed(): boolean {
	return state().policy.backgroundAllowed();
}

export function antigravityWakeAllowed(): boolean {
	const { policy } = state();
	return policy.wakeAllowed ? policy.wakeAllowed() : policy.backgroundAllowed();
}

export function onAntigravityChange(listener: () => void): () => void {
	const s = state();
	s.listeners.add(listener);
	return () => {
		s.listeners.delete(listener);
	};
}

export function notifyAntigravityChange(): void {
	for (const listener of state().listeners) listener();
}
