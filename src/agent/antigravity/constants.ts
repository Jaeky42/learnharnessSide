export {
	ANTIGRAVITY_LABEL,
	ANTIGRAVITY_MINIMUM_VERSION,
	ANTIGRAVITY_PROVIDER,
} from "../../core/contracts/antigravity.ts";

export const ANTIGRAVITY_API = "antigravity-acp";

export const AntigravityError = {
	CliNotFound: "Antigravity CLI (`agy`) was not found. Install it and reconnect in Settings → Providers.",
	NotSignedIn: "Antigravity CLI is not signed in. Reconnect Google Antigravity in Settings → Providers.",
	UpdateRequired: "Antigravity CLI is out of date. Run `agy update` and check again in Settings → Providers.",
} as const;
