import path from "node:path";
import { DICTATION_MODELS_DIR } from "../../../config.ts";
import { PARAKEET_DESKTOP_ONLY_MESSAGE } from "../../core/dictation.ts";
import type { LocalSttStatus } from "../../core/local-stt.ts";
// FORK (dictation): enforce apiGate and desktop-only Parakeet availability on local-model routes.
import { apiGate } from "../api-gate.ts";
import { serverModeEnabled } from "../server-auth.ts";
import { createLocalSttModel, PARAKEET_V3, type LocalSttModel } from "./model.ts";
import { createLocalTranscriber, type LocalTranscriber } from "./runtime.ts";

export interface LocalSttDeps {
	model: LocalSttModel;
	transcriber: LocalTranscriber;
	removal?: Promise<void>;
}

// The gate and child must be shared across route bundles and dev reloads.
const GLOBAL_KEY = Symbol.for("learnharness.localStt");
function localSttDeps(): LocalSttDeps {
	const store = globalThis as unknown as Record<symbol, LocalSttDeps | undefined>;
	return (store[GLOBAL_KEY] ??= {
		model: createLocalSttModel({ spec: PARAKEET_V3, dir: path.join(/* turbopackIgnore: true */ DICTATION_MODELS_DIR, PARAKEET_V3.id) }),
		transcriber: createLocalTranscriber(),
	});
}

const headers = { "Cache-Control": "no-store" };
const parakeetUnavailableResponse = () =>
	Response.json({ message: PARAKEET_DESKTOP_ONLY_MESSAGE, error: PARAKEET_DESKTOP_ONLY_MESSAGE }, { status: 404, headers });

export function localSttStatusResponse(deps?: LocalSttDeps, request?: Request): Response {
	const denied = request ? apiGate(request) : undefined;
	if (denied) return denied;
	// FORK (dictation): Parakeet on-device transcription is desktop-only.
	if (serverModeEnabled()) return parakeetUnavailableResponse();
	const resolved = deps ?? localSttDeps();
	const status: LocalSttStatus = { model: { ...resolved.model.status(), id: resolved.model.spec.id, label: resolved.model.spec.label } };
	return Response.json(status, { headers });
}

/** Only the explicit model-download action starts network I/O. */
export function localSttDownloadResponse(deps?: LocalSttDeps, request?: Request): Response {
	const denied = request ? apiGate(request) : undefined;
	if (denied) return denied;
	// FORK (dictation): Parakeet on-device transcription is desktop-only.
	if (serverModeEnabled()) return parakeetUnavailableResponse();
	const resolved = deps ?? localSttDeps();
	if (resolved.removal) return Response.json({ error: "Model removal is in progress" }, { status: 409, headers });
	// Errors and progress are exposed in model status, not this response.
	resolved.model.download().catch(() => {});
	return localSttStatusResponse(resolved);
}

/** Fence admission before waiting for worker exit and pending download cleanup. */
export async function localSttRemoveResponse(deps?: LocalSttDeps, request?: Request): Promise<Response> {
	const denied = request ? apiGate(request) : undefined;
	if (denied) return denied;
	// FORK (dictation): Parakeet on-device transcription is desktop-only.
	if (serverModeEnabled()) return parakeetUnavailableResponse();
	const resolved = deps ?? localSttDeps();
	resolved.removal ??= (async () => {
		await resolved.transcriber.stop();
		await resolved.model.remove();
	})().finally(() => { resolved.removal = undefined; });
	try {
		await resolved.removal;
		return localSttStatusResponse(resolved);
	} catch {
		return Response.json({ error: "Could not remove the on-device speech model" }, { status: 500, headers });
	}
}

export async function transcribeParakeet(pcm: Uint8Array, signal: AbortSignal, deps?: LocalSttDeps): Promise<string> {
	// FORK (dictation): Parakeet on-device transcription is desktop-only.
	if (serverModeEnabled()) throw new Error(PARAKEET_DESKTOP_ONLY_MESSAGE);
	signal.throwIfAborted();
	const resolved = deps ?? localSttDeps();
	if (resolved.removal) throw new Error("Model removal is in progress");
	const dir = resolved.model.directory();
	if (!dir) throw new Error("The on-device speech model is not downloaded");
	return resolved.transcriber.transcribe(dir, pcm, signal);
}
