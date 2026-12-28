import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PARAKEET_DESKTOP_ONLY_MESSAGE } from "../src/core/dictation.ts";
import { localSttDownloadResponse, localSttRemoveResponse, localSttStatusResponse, transcribeParakeet, type LocalSttDeps } from "../src/server/local-stt/http.ts";
import { PARAKEET_V3 } from "../src/server/local-stt/model.ts";
import { GATE_HEADER, SCOPE_HEADER } from "../src/server/server-auth.ts";

const savedServerMode = process.env.LH_SERVER_MODE;
const savedGateSecret = process.env.LH_GATE_SECRET;
afterEach(() => {
	if (savedServerMode === undefined) delete process.env.LH_SERVER_MODE;
	else process.env.LH_SERVER_MODE = savedServerMode;
	if (savedGateSecret === undefined) delete process.env.LH_GATE_SECRET;
	else process.env.LH_GATE_SECRET = savedGateSecret;
});

function fixture() {
	let ready = true;
	let downloads = 0;
	let transcriptions = 0;
	let removed = false;
	let close!: () => void;
	const stopped = new Promise<void>((resolve) => { close = resolve; });
	const deps: LocalSttDeps = {
		model: {
			spec: PARAKEET_V3,
			status: () => ({ state: ready ? "ready" : "missing", totalBytes: 10 }),
			directory: () => ready ? "model" : null,
			async download() { downloads++; },
			async remove() { removed = true; ready = false; },
		},
		transcriber: {
			async transcribe() { transcriptions++; return "hello"; },
			stop: () => stopped,
		},
	};
	return { deps, close, counts: () => ({ downloads, transcriptions, removed }) };
}

test("managed model API status and transcription are independent of cloud keys; explicit POST is the only download trigger", async () => {
	const { deps, counts } = fixture();
	const status = localSttStatusResponse(deps);
	assert.equal(status.headers.get("cache-control"), "no-store");
	assert.deepEqual(await status.json(), { model: { state: "ready", totalBytes: 10, id: PARAKEET_V3.id, label: PARAKEET_V3.label } });
	assert.equal(await transcribeParakeet(new Uint8Array([0, 1]), new AbortController().signal, deps), "hello");
	assert.deepEqual(counts(), { downloads: 0, transcriptions: 1, removed: false });
	localSttDownloadResponse(deps);
	assert.equal(counts().downloads, 1);
});

test("removal fences inference and download until worker closes, including concurrent deletes", async () => {
	const { deps, counts, close } = fixture();
	const first = localSttRemoveResponse(deps);
	const second = localSttRemoveResponse(deps);
	assert.equal(localSttDownloadResponse(deps).status, 409);
	await assert.rejects(transcribeParakeet(new Uint8Array([0, 1]), new AbortController().signal, deps), /removal/);
	assert.deepEqual(counts(), { downloads: 0, transcriptions: 0, removed: false });
	close();
	assert.equal((await first).status, 200);
	assert.equal((await second).status, 200);
	assert.equal(counts().removed, true);
	await assert.rejects(transcribeParakeet(new Uint8Array([0, 1]), new AbortController().signal, deps), /not downloaded/);
	localSttDownloadResponse(deps);
	assert.equal(counts().downloads, 1);
});

// FORK (dictation): Parakeet is desktop-only on server mode, and routes enforce apiGate.
test("server mode disables Parakeet status, download, removal and inference without touching local deps", async () => {
	process.env.LH_SERVER_MODE = "1";
	const secret = "s".repeat(32);
	process.env.LH_GATE_SECRET = secret;
	const { deps, counts } = fixture();

	const authed = (method: string, path: string, extra: Record<string, string> = {}) =>
		new Request(`https://learn.example.com${path}`, {
			method,
			headers: {
				host: "learn.example.com",
				...(method !== "GET" ? { origin: "https://learn.example.com" } : {}),
				[GATE_HEADER]: secret,
				[SCOPE_HEADER]: "session",
				...extra,
			},
		});

	// Unauthenticated requests are rejected by apiGate (401) before route logic.
	const unauth = localSttStatusResponse(deps, new Request("https://learn.example.com/api/stt/local", { headers: { host: "learn.example.com" } }));
	assert.equal(unauth.status, 401);

	// Cross-site writes are rejected by apiGate (403).
	const crossSite = localSttDownloadResponse(deps, authed("POST", "/api/stt/local/model", { origin: "https://evil.example" }));
	assert.equal(crossSite.status, 403);

	// Authenticated server requests get 404 desktop-only with no model/worker side effects.
	for (const res of [
		localSttStatusResponse(deps, authed("GET", "/api/stt/local")),
		localSttDownloadResponse(deps, authed("POST", "/api/stt/local/model")),
		await localSttRemoveResponse(deps, authed("DELETE", "/api/stt/local/model")),
	]) {
		assert.equal(res.status, 404);
		assert.equal(res.headers.get("cache-control"), "no-store");
		const body = await res.json() as { message?: string; error?: string };
		assert.equal(body.message, PARAKEET_DESKTOP_ONLY_MESSAGE);
		assert.equal(body.error, PARAKEET_DESKTOP_ONLY_MESSAGE);
	}
	await assert.rejects(
		transcribeParakeet(new Uint8Array([0, 1]), new AbortController().signal, deps),
		new RegExp(PARAKEET_DESKTOP_ONLY_MESSAGE),
	);
	assert.deepEqual(counts(), { downloads: 0, transcriptions: 0, removed: false });
});

test("desktop/local mode rejects disallowed hostnames via apiGate on local-model routes", () => {
	delete process.env.LH_SERVER_MODE;
	delete process.env.LH_GATE_SECRET;
	const { deps, counts } = fixture();
	const disallowed = localSttStatusResponse(deps, new Request("http://evil.example/api/stt/local", { headers: { host: "evil.example" } }));
	assert.equal(disallowed.status, 403);
	const allowed = localSttStatusResponse(deps, new Request("http://localhost/api/stt/local", { headers: { host: "localhost" } }));
	assert.equal(allowed.status, 200);
	assert.deepEqual(counts(), { downloads: 0, transcriptions: 0, removed: false });
});
