/** Google Antigravity CLI connection & sign-in routes (Desktop + Server): src/server/antigravity-http.ts. */
import { antigravityControlResponse, antigravityStatusResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
	return antigravityStatusResponse(request);
}

export function POST(request: Request) {
	return antigravityControlResponse(request);
}
