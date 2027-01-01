// FORK (multi-session topics): no transcript, teacher memory or unrelated sources.
import { readChatTopic } from "@/src/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return Response.json(readChatTopic(id), { headers: { "Cache-Control": "no-store" } });
}
