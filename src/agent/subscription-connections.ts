import { chatGPTBackgroundAllowed, chatGPTConnected, chatGPTScopeCurrent, onChatGPTChange } from "./chatgpt-bridge.ts";
import { nativeSubscriptionId, nativeSubscriptionConnected, nativeSubscriptionBackgroundAllowed, nativeAdmissionCurrent, onNativeSubscriptionChange } from "./subscription-bridge.ts";
import type { AdmissionScope } from "./subscription-request-cycle.ts";
// FORK (antigravity): Google Antigravity CLI background consent & wakeup bridge.
import { antigravityWakeAllowed, onAntigravityChange } from "./antigravity/bridge.ts";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";

export function isSubscriptionProvider(provider: string | undefined): boolean { return provider === "chatgpt" || !!(provider && nativeSubscriptionId(provider)); }
// FORK (antigravity): providers carrying a revocable allowBackgroundUse consent gate.
export function hasBackgroundConsentGate(provider: string | undefined): boolean { return isSubscriptionProvider(provider) || provider === ANTIGRAVITY_PROVIDER; }
export function subscriptionConnected(provider: string): boolean {
	if (provider === "chatgpt") return chatGPTConnected();
	const native = nativeSubscriptionId(provider); return !!native && nativeSubscriptionConnected(native);
}
/** Ordinary API connections have no subscription background-consent gate. */
export function connectionBackgroundAllowed(provider: string | undefined): boolean {
	if (provider === "chatgpt") return chatGPTBackgroundAllowed();
	// FORK (antigravity): honor Antigravity allowBackgroundUse and enabled state for automatic follow-ups.
	if (provider === ANTIGRAVITY_PROVIDER) return antigravityWakeAllowed();
	const native = provider ? nativeSubscriptionId(provider) : undefined;
	return native ? nativeSubscriptionBackgroundAllowed(native) : true;
}
export function connectionScopeCurrent(provider: string, scope: AdmissionScope): boolean {
	if (provider === "chatgpt") return chatGPTScopeCurrent(scope);
	const native = nativeSubscriptionId(provider); return !!native && nativeAdmissionCurrent(native, scope);
}
export function onSubscriptionChange(listener: () => void): () => void {
	// FORK (antigravity): wake consent-deferred steers when Antigravity consent changes.
	const stopChatGPT = onChatGPTChange(listener), stopNative = onNativeSubscriptionChange(listener), stopAntigravity = onAntigravityChange(listener);
	return () => { stopChatGPT(); stopNative(); stopAntigravity(); };
}
