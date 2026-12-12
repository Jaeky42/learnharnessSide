export const ANTIGRAVITY_PROVIDER = "antigravity";
export const ANTIGRAVITY_LABEL = "Google Antigravity";

/** agy v1.5.17+ ships stable `agy acp` and `agy login --no-browser` / `--status`. */
export const ANTIGRAVITY_MINIMUM_VERSION = "1.5.17";

export type AntigravityInstallationState =
	| "not-found"
	| "meets-minimum"
	| "update-required"
	| "version-unchecked";

/** Installation/version check only (never an account or quota verdict). */
export interface AntigravityInstallationStatus {
	state: AntigravityInstallationState;
	version: string | null;
	minimumVersion: string;
}

export type AntigravityLoginPhase =
	| "idle"
	| "installing"
	| "starting"
	| "waiting"
	| "verifying"
	| "done"
	| "failed";

export interface AntigravityLoginView {
	phase: AntigravityLoginPhase;
	attemptId: string | null;
	expiresAt: number | null;
	/** One-use same-origin redirect to Google's OAuth sign-in page while waiting. */
	openPath: string | null;
	error: string | null;
}

export interface AntigravitySettings {
	enabled?: boolean;
	allowBackgroundUse?: boolean;
}

export interface AntigravityStatus {
	/** True when running in server mode (LH_SERVER_MODE=1). */
	isServer: boolean;
	/** Explicit user opt-in in LearnHarness settings (off by default). */
	enabled: boolean;
	/** Whether background helpers and follow-ups may use this connection (on by default). */
	allowBackgroundUse: boolean;
	installation: AntigravityInstallationStatus;
	/** True while on-demand server CLI installation is in progress. */
	installing: boolean;
	/** True if `agy login --status` reports an active session, false if not, null if binary missing. */
	signedIn: boolean | null;
	/** Signed-in account email or identity reported by `agy login --status`, or null when unavailable. */
	account: string | null;
	login: AntigravityLoginView;
}
