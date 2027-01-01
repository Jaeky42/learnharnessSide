/**
 * FORK (multi-session topics): POST /api/chats/[id]/topic-advance
 * Launches or re-opens the next unit session (`mode: "unit"`) or splits the
 * remaining upcoming plan nodes of a long session into a continuation session
 * (`mode: "split"`).
 */

import type { TopicAdvanceRequest } from "@/src/core";
import { advanceTopicSession, heldElsewhereResponse, TopicAdvanceError } from "@/src/server";

function parseTopicAdvanceRequest(raw: unknown): TopicAdvanceRequest | { error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { error: "Request body must be a JSON object." };
	}
	const body = raw as { mode?: unknown; unitId?: unknown; intent?: unknown };
	if (body.mode === "split") {
		return { mode: "split" };
	}
	if (body.mode === "unit") {
		if (typeof body.unitId !== "string" || !body.unitId.trim()) {
			return { error: 'unitId must be a non-empty string when mode is "unit".' };
		}
		if (body.intent !== undefined && body.intent !== "open") return { error: "Unknown lesson action." };
		return { mode: "unit", unitId: body.unitId.trim(), ...(body.intent === "open" ? { intent: "open" } : {}) };
	}
	return { error: 'mode must be "unit" or "split".' };
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	const held = heldElsewhereResponse(id);
	if (held) return held;

	let raw: unknown;
	try {
		raw = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const parsed = parseTopicAdvanceRequest(raw);
	if ("error" in parsed) {
		return Response.json({ error: parsed.error }, { status: 400 });
	}

	try {
		const result = advanceTopicSession(id, parsed);
		return Response.json(result);
	} catch (err) {
		if (err instanceof TopicAdvanceError) {
			return Response.json({ error: err.message }, { status: err.status });
		}
		throw err;
	}
}
