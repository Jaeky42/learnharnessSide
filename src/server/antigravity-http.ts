/**
 * HTTP routes for Google Antigravity (`agy` CLI) connection, sign-in, and
 * on-demand server installation (src/server/antigravity-login.ts).
 *
 * Works in BOTH Desktop mode and Server mode. Every request passes `apiGate`
 * (which mirrors proxy.ts: serverGate in server mode, apiRequestRefusal in
 * desktop/browser mode), and status/control routes additionally require the
 * app's `x-learnharness-antigravity: 1` header and non-cross-site Sec-Fetch-Site.
 *
 *   GET  /api/antigravity                 → AntigravityConnectionStatus
 *   POST /api/antigravity { op, ... }     → connect | code | cancel | consent | disconnect
 *   GET  /api/antigravity/open?id=<token> → one-use 303 redirect to Google OAuth
 */

import { apiGate } from "./api-gate.ts";
import { antigravityLogin, type AntigravityLoginManager } from "./antigravity-login.ts";

const HEADERS = {
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
} as const;

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function appRequest(request: Request): boolean {
	return request.headers.get("x-learnharness-antigravity") === "1"
		&& request.headers.get("sec-fetch-site") !== "cross-site";
}

export async function antigravityStatusResponse(
	request: Request,
	login: AntigravityLoginManager = antigravityLogin(),
): Promise<Response> {
	const denied = apiGate(request);
	if (denied) return denied;
	if (!appRequest(request)) return json({ error: "Google Antigravity requests require a LearnHarness request." }, 403);
	return json(await login.status());
}

export async function antigravityControlResponse(
	request: Request,
	login: AntigravityLoginManager = antigravityLogin(),
): Promise<Response> {
	const denied = apiGate(request);
	if (denied) return denied;
	if (!appRequest(request)) return json({ error: "Google Antigravity requests require a LearnHarness request." }, 403);
	if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
		return json({ error: "Expected JSON." }, 415);
	}
	const text = await request.text();
	if (text.length > 8192) return json({ error: "Request too large." }, 413);
	let body: Record<string, unknown>;
	try {
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
		body = parsed as Record<string, unknown>;
	} catch {
		return json({ error: "Expected JSON." }, 400);
	}
	switch (body.op) {
		case "connect": {
			const result = await login.connect(body.allowBackgroundUse);
			return result.ok ? json(result.status) : json({ error: result.error }, 400);
		}
		case "code": {
			const result = await login.submitCode(body.attemptId, body.code);
			return result.ok ? json(result.status) : json({ error: result.error }, 400);
		}
		case "cancel":
			return json(await login.cancel());
		case "consent": {
			const result = await login.consent(body.allowBackgroundUse);
			return result.ok ? json(result.status) : json({ error: result.error }, 400);
		}
		case "disconnect":
			return json(await login.disconnect());
		default:
			return json({ error: "Unsupported action." }, 400);
	}
}

export function antigravityOpenResponse(
	request: Request,
	login: AntigravityLoginManager = antigravityLogin(),
): Response {
	const denied = apiGate(request);
	if (denied) return denied;
	if (request.headers.get("sec-fetch-site") === "cross-site") {
		return json({ error: "Open sign-in from LearnHarness." }, 403);
	}
	const id = new URL(request.url).searchParams.get("id");
	const target = id && /^[0-9a-f-]{36}$/.test(id) ? login.takeLink(id) : null;
	if (!target) {
		return new Response(
			"This sign-in link has already been used or has expired. Go back to LearnHarness and try connecting again.",
			{ status: 410, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } },
		);
	}
	return new Response(null, { status: 303, headers: { ...HEADERS, Location: target } });
}
