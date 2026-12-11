/** One-use redirect to Google's OAuth sign-in page for Antigravity: src/server/antigravity-http.ts. */
import { antigravityOpenResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
	return antigravityOpenResponse(request);
}
