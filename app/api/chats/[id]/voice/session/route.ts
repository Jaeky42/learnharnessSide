/** FORK (voice, Phase 1): the call for a lesson, src/server/voice-lesson.ts. 404 outside server mode. */
import { voiceLessonSessionResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	return voiceLessonSessionResponse(request, id);
}
