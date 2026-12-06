/** FORK (voice, Phase 2): the interpreter, src/server/voice-interpret.ts. 404 outside server mode. */
import { voiceLessonInterpretResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	return voiceLessonInterpretResponse(request, id);
}
