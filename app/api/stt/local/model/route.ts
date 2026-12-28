/** FORK (desktop dictation) POST starts the explicit model download; DELETE cancels or removes it. */
import { localSttDownloadResponse, localSttRemoveResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
	return localSttDownloadResponse(undefined, request);
}

export function DELETE(request: Request) {
	return localSttRemoveResponse(undefined, request);
}
