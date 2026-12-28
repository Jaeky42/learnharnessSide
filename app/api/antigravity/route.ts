/** FORK (antigravity) Google Antigravity CLI connection, sign-in, and native metadata discovery routes:
 *  - GET  /api/antigravity                      → fork login/connection status (AntigravityConnectionStatus)
 *  - GET  /api/antigravity?refresh=force|cached → upstream CLI/model discovery (AntigravityStatus)
 *  - POST /api/antigravity                      → fork login/connection control (connect|code|cancel|consent|disconnect)
 */
import { antigravityControlResponse, antigravityInstallationResponse, antigravityStatusResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
	const refresh = new URL(request.url).searchParams.get("refresh");
	if (refresh === "force" || refresh === "cached") {
		return antigravityInstallationResponse(request);
	}
	if (refresh !== null) {
		return Response.json(
			{ error: "Unsupported refresh mode." },
			{ status: 400, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
		);
	}
	return antigravityStatusResponse(request);
}

export function POST(request: Request) {
	return antigravityControlResponse(request);
}
