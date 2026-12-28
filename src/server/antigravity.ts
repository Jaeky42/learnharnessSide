import { apiGate } from "./api-gate.ts"; // FORK (server mode)
import { antigravityEnabled, refreshAntigravityCatalog } from "./antigravity-config.ts";
import { serverModeEnabled } from "./server-auth.ts"; // FORK (server mode)
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";

/** Explicit Settings check: bypass cached installation and model metadata. */
export async function antigravityInstallationStatus(force = true) {
	return refreshAntigravityCatalog({ force });
}

/** Same-origin browser intent, not user authentication. No CORS grants. */
export async function antigravityInstallationResponse(
	request: Request,
	inspect = antigravityInstallationStatus,
	enabled = antigravityEnabled,
): Promise<Response> {
	// FORK (server mode): enforce serverGate in server mode and apiRequestRefusal on desktop/local.
	const denied = apiGate(request);
	if (denied) return denied;
	const serverMode = serverModeEnabled();
	const origin = serverMode ? null : subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
	if (request.method !== "GET"
		|| request.headers.get("x-learnharness-antigravity") !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (!serverMode && (!origin || (supplied !== null && supplied !== origin)))) {
		return Response.json({ error: "Antigravity checks require a same-origin LearnHarness request." }, { status: 403, headers });
	}
	if (!enabled()) return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers });
	return Response.json(await inspect(new URL(request.url).searchParams.get("refresh") !== "cached"), { headers });
}
