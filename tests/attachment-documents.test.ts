import assert from "node:assert/strict";
import { it } from "node:test";
import { UNSUPPORTED_TYPE_MESSAGE } from "../lib/notes-import-limits.ts";
import { createAttachmentDocumentRoute } from "../src/server/attachment-documents.ts";
import {
	createPluginDocumentConverter,
	getSharedDocumentConverter,
	MAX_DOCUMENT_BODY_BYTES,
	MAX_DOCUMENT_FILE_BYTES,
	MAX_DOCUMENT_MARKDOWN_BYTES,
} from "../src/server/plugin-documents.ts";
import type { convertPdf, PdfConversion } from "../src/agent/subagents/pdf-ops.ts";
import { joinPages, type PdfPage } from "../src/agent/subagents/pdf-markdown.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const ROUTE_URL = "http://localhost/api/attachments/markdown";
const METHODS = ["POST", "OPTIONS", "GET", "HEAD", "PUT", "PATCH", "DELETE"] as const;
const ENV_KEYS = ["LH_DESKTOP_SERVER", "LH_DESKTOP_API_SECRET", "LH_ALLOWED_HOSTS", "LH_SERVER_MODE", "LH_GATE_SECRET"] as const;
const DESKTOP_HEADER = "x-learnharness-desktop";
const DESKTOP_SECRET = "a".repeat(64);
const GATE_SECRET = "g".repeat(32);

const converted = (pages: PdfPage[] = [{ kind: "text", number: 1, markdown: "PDF text" }]): PdfConversion => ({
	kind: "converted",
	pages,
});
const stubPdf = (result: PdfConversion = converted()): typeof convertPdf => async () => result;

function uploadRequest(
	content: string | Uint8Array<ArrayBuffer> = "plain text",
	name = "notes.md",
	options: { type?: string; headers?: Record<string, string>; signal?: AbortSignal; url?: string } = {},
) {
	const form = new FormData();
	form.append("file", new File([content], name, { type: options.type ?? "application/octet-stream" }));
	return new Request(options.url ?? ROUTE_URL, {
		method: "POST",
		headers: options.headers,
		body: form,
		signal: options.signal,
	});
}

function formRequest(form: FormData, options: { headers?: Record<string, string>; signal?: AbortSignal } = {}) {
	return new Request(ROUTE_URL, {
		method: "POST",
		headers: options.headers,
		body: form,
		signal: options.signal,
	});
}

function streamedRequest(
	body: ReadableStream<Uint8Array>,
	options: { headers?: Record<string, string>; signal?: AbortSignal } = {},
) {
	return new Request(ROUTE_URL, {
		method: "POST",
		body,
		duplex: "half",
		headers: options.headers,
		signal: options.signal,
	} as RequestInit);
}

function unreadableRequest(method: typeof METHODS[number], url = ROUTE_URL, headers?: HeadersInit) {
	let reads = 0;
	let bodyAccesses = 0;
	const body = new ReadableStream<Uint8Array>({
		pull() { reads++; throw new Error("Denied or unsupported method must never read the upload"); },
	}, { highWaterMark: 0 });
	const request = new Request(url, {
		method,
		headers,
		...(method === "GET" || method === "HEAD" ? {} : { body, duplex: "half" }),
	} as RequestInit);
	Object.defineProperty(request, "body", {
		get() { bodyAccesses++; throw new Error("Denied or unsupported method must never access the body"); },
	});
	return {
		request,
		assertUntouched() {
			assert.equal(bodyAccesses, 0, `${method}: body accessor`);
			assert.equal(reads, 0, `${method}: stream reads`);
			assert.equal(request.bodyUsed, false, `${method}: bodyUsed`);
		},
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

async function withEnv(overrides: Partial<Record<typeof ENV_KEYS[number], string | undefined>>, run: () => Promise<void>) {
	const saved = new Map<string, string | undefined>();
	for (const key of ENV_KEYS) {
		saved.set(key, process.env[key]);
		if (key in overrides) {
			const value = overrides[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		} else {
			delete process.env[key];
		}
	}
	try {
		await run();
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

it("converts all allowed UTF-8 text extensions with no-store and exact response shape", async () => {
	await withEnv({}, async () => {
		let pdfCalls = 0;
		const converter = createPluginDocumentConverter({ convertPdf: async () => { pdfCalls++; return converted(); } });
		const route = createAttachmentDocumentRoute({ getConverter: () => converter });
		for (const name of ["a.txt", "b.md", "c.markdown", "d.rst", "e.org", "f.adoc", "g.tex", "UPPER.MD", "Mixed.TxT"]) {
			const text = "  # Heading 字 é 😀\r\n\tline\n ";
			const response = await route.POST(uploadRequest(text, name, { type: "text/plain" }));
			assert.equal(response.status, 200, name);
			assert.equal(response.headers.get("cache-control"), "no-store", name);
			assert.deepEqual(await response.json(), { name, markdown: text, notices: [] }, name);
		}
		assert.equal(pdfCalls, 0);
	});
});

it("converts real PDFs and renamed .txt PDFs, returning extraction notices and refusing bad PDFs", async () => {
	await withEnv({}, async () => {
		const realConverter = createPluginDocumentConverter();
		const realRoute = createAttachmentDocumentRoute({ getConverter: () => realConverter });
		const pdfBytes = new Uint8Array(tinyPdf([{ runs: [{ text: "Energy is conserved.", x: 72, y: 700 }] }]));
		for (const name of ["chapter.pdf", "renamed.txt"]) {
			const response = await realRoute.POST(uploadRequest(pdfBytes, name, { type: "application/pdf" }));
			assert.equal(response.status, 200, name);
			assert.equal(response.headers.get("cache-control"), "no-store");
			const body = await response.json() as { name: string; markdown: string; notices: string[] };
			assert.equal(body.name, name);
			assert.match(body.markdown, /^--- Page 1 ---/);
			assert.match(body.markdown, /Energy is conserved\./);
			assert.ok(body.notices.some((notice) => /PDF text extraction may contain errors/.test(notice)));
		}

		const pages: PdfPage[] = [
			{ kind: "image-only", number: 1 },
			{ kind: "text", number: 2, markdown: "Extracted" },
		];
		const stubRoute = createAttachmentDocumentRoute({
			getConverter: () => createPluginDocumentConverter({ convertPdf: stubPdf(converted(pages)) }),
		});
		const mixed = await stubRoute.POST(uploadRequest("%PDF-stub", "slides.PDF"));
		assert.equal(mixed.status, 200);
		assert.deepEqual(await mixed.json(), {
			name: "slides.PDF",
			markdown: joinPages(pages),
			notices: [
				"PDF text extraction may contain errors; check the result against the original.",
				"Skipped 1 image-only page; OCR is not supported.",
			],
		});

		for (const [result, pattern] of [
			[{ kind: "unreadable" }, /Could not open/],
			[{ kind: "too-long", pageCount: 1001 }, /1,000/],
			[converted([{ kind: "image-only", number: 1 }]), /OCR is not supported/],
			[converted([{ kind: "empty", number: 1 }]), /blank/],
		] as [PdfConversion, RegExp][]) {
			const failing = createAttachmentDocumentRoute({
				getConverter: () => createPluginDocumentConverter({ convertPdf: stubPdf(result) }),
			});
			const response = await failing.POST(uploadRequest("%PDF-stub", "doc.pdf"));
			assert.equal(response.status, 400);
			assert.equal(response.headers.get("cache-control"), "no-store");
			assert.match(((await response.json()) as { error: string }).error, pattern);
		}
	});
});

it("limits attachment route to IMPORT_EXTENSIONS without narrowing the plugin converter contract", async () => {
	await withEnv({}, async () => {
		let pdfCalls = 0;
		const shared = createPluginDocumentConverter({
			convertPdf: async () => { pdfCalls++; return converted(); },
		});
		const route = createAttachmentDocumentRoute({ getConverter: () => shared });

		for (const [name, content] of [
			["page.html", "<h1>hi</h1>"],
			["data.json", "{\"a\":1}"],
			["archive.zip", "plain"],
			["paper.docx", "plain"],
			["photo.png", "plain"],
			["no-extension", "plain"],
			["notes.md.exe", "plain"],
			["disguised.bin", "%PDF-1.7\nfake"],
		]) {
			const response = await route.POST(uploadRequest(content, name));
			assert.equal(response.status, 400, name);
			assert.equal(response.headers.get("cache-control"), "no-store", name);
			assert.deepEqual(await response.json(), { error: UNSUPPORTED_TYPE_MESSAGE }, name);
		}
		assert.equal(pdfCalls, 0, "disallowed extension with PDF magic never invokes pdfConverter");

		// The exact same converter still serves arbitrary suffixes for plugins.
		const pluginText = await shared.convert(uploadRequest("plugin text", "notes.xyz"), new AbortController().signal);
		assert.deepEqual(pluginText, { name: "notes.xyz", markdown: "plugin text", notices: [] });
		const pluginPdf = await shared.convert(uploadRequest("%PDF-1.7", "disguised.bin"), new AbortController().signal);
		assert.equal(pluginPdf.name, "disguised.bin");
		assert.equal(pdfCalls, 1);
	});
});

it("rejects bad multipart payloads, invalid text, and size limits with safe errors and no-store", async () => {
	await withEnv({}, async () => {
		const converter = createPluginDocumentConverter();
		const route = createAttachmentDocumentRoute({ getConverter: () => converter });

		// Multipart field contract: exactly one File in field "file".
		const badForms: [string, string | File][][] = [
			[],
			[["files", new File(["text"], "a.txt")]],
			[["file", "not a file"]],
			[["file", new File(["a"], "a.txt")], ["file", new File(["b"], "b.txt")]],
			[["file", new File(["a"], "a.txt")], ["extra", "1"]],
		];
		for (const entries of badForms) {
			const form = new FormData();
			for (const [k, v] of entries) form.append(k, v);
			const res = await route.POST(formRequest(form));
			assert.equal(res.status, 400);
			assert.equal(res.headers.get("cache-control"), "no-store");
			assert.match(((await res.json()) as { error: string }).error, /exactly one file/);
		}

		// Non-multipart / missing body.
		for (const bad of [
			new Request(ROUTE_URL, { method: "POST", headers: { "content-type": "application/json" }, body: "{\"file\":1}" }),
			new Request(ROUTE_URL, { method: "POST" }),
		]) {
			const res = await route.POST(bad);
			assert.equal(res.status, 400);
			assert.equal(res.headers.get("cache-control"), "no-store");
			assert.match(((await res.json()) as { error: string }).error, /Could not read/);
		}

		// Invalid UTF-8, control chars, empty text.
		for (const [content, pattern] of [
			[new Uint8Array([0xff, 0xfe]), /UTF-8/],
			["hello\u0000world", /control/],
			[" \t\r\n ", /no text/],
		] as [string | Uint8Array<ArrayBuffer>, RegExp][]) {
			const res = await route.POST(uploadRequest(content, "notes.txt"));
			assert.equal(res.status, 400);
			assert.equal(res.headers.get("cache-control"), "no-store");
			assert.match(((await res.json()) as { error: string }).error, pattern);
		}

		// Declared oversize body -> 413 without reading.
		let reads = 0;
		const declaredTooBig = streamedRequest(
			new ReadableStream({ pull() { reads++; } }, { highWaterMark: 0 }),
			{ headers: { "content-length": String(MAX_DOCUMENT_BODY_BYTES + 1) } },
		);
		const bodyRes = await route.POST(declaredTooBig);
		assert.equal(bodyRes.status, 413);
		assert.equal(bodyRes.headers.get("cache-control"), "no-store");
		assert.equal(reads, 0);

		// Oversize file (> 25 MiB) -> 413.
		const fileRes = await route.POST(uploadRequest(new Uint8Array(MAX_DOCUMENT_FILE_BYTES + 1), "huge.pdf"));
		assert.equal(fileRes.status, 413);
		assert.equal(fileRes.headers.get("cache-control"), "no-store");
		assert.match(((await fileRes.json()) as { error: string }).error, /25 MiB/);

		// Oversize converted Markdown (> 2 MiB) -> 413.
		const mdRes = await route.POST(uploadRequest("a".repeat(MAX_DOCUMENT_MARKDOWN_BYTES + 1), "long.md"));
		assert.equal(mdRes.status, 413);
		assert.equal(mdRes.headers.get("cache-control"), "no-store");
		assert.match(((await mdRes.json()) as { error: string }).error, /2 MiB/);

		// Recovery after all errors.
		const ok = await route.POST(uploadRequest("recovered", "ok.md"));
		assert.equal(ok.status, 200);
		assert.deepEqual(await ok.json(), { name: "ok.md", markdown: "recovered", notices: [] });
	});
});

it("shares one busy slot between attachments and plugins, and honors request.signal cancellation", async () => {
	await withEnv({}, async () => {
		const entered = deferred<void>();
		const finish = deferred<PdfConversion>();
		const shared = createPluginDocumentConverter({
			convertPdf: async () => { entered.resolve(); return finish.promise; },
		});
		const route = createAttachmentDocumentRoute({ getConverter: () => shared });

		// Pre-aborted request does not touch body or converter.
		const preAborted = new AbortController();
		preAborted.abort(new Error("/private/secret/abort-reason"));
		const preReq = unreadableRequest("POST");
		const preAbortedReq = new Request(ROUTE_URL, { method: "POST", signal: preAborted.signal });
		Object.defineProperty(preAbortedReq, "body", { get() { throw new Error("body accessed after abort"); } });
		const preRes = await route.POST(preAbortedReq);
		assert.equal(preRes.status, 409);
		assert.equal(preRes.headers.get("cache-control"), "no-store");
		assert.deepEqual(await preRes.json(), { error: "Document conversion was cancelled." });
		preReq.assertUntouched();

		// Attachment in flight blocks plugin converter without reading plugin body.
		const controller = new AbortController();
		const first = route.POST(uploadRequest("%PDF-work", "lesson.pdf", { signal: controller.signal }));
		await entered.promise;

		let pluginReads = 0;
		const pluginStream = streamedRequest(new ReadableStream({ pull() { pluginReads++; } }, { highWaterMark: 0 }));
		await assert.rejects(
			shared.convert(pluginStream, new AbortController().signal),
			(err: unknown) => err instanceof Error && /busy/i.test(err.message),
		);
		assert.equal(pluginReads, 0);
		assert.equal(pluginStream.bodyUsed, false);

		// Aborting the attachment keeps the shared slot busy until converter teardown finishes.
		controller.abort(new Error("leaked /secret/path"));
		await Promise.resolve();
		const busyAttach = unreadableRequest("POST");
		const busyRes = await route.POST(busyAttach.request);
		assert.equal(busyRes.status, 409);
		assert.equal(busyRes.headers.get("cache-control"), "no-store");
		assert.deepEqual(await busyRes.json(), { error: "Document conversion is busy. Please retry." });
		busyAttach.assertUntouched();

		finish.resolve(converted());
		const cancelledRes = await first;
		assert.equal(cancelledRes.status, 409);
		assert.equal(cancelledRes.headers.get("cache-control"), "no-store");
		const cancelledJson = await cancelledRes.json() as { error: string };
		assert.deepEqual(cancelledJson, { error: "Document conversion was cancelled." });
		assert.doesNotMatch(cancelledJson.error, /secret|path/i);

		// Plugin conversion in flight blocks attachment route without reading attachment body.
		const entered2 = deferred<void>();
		const finish2 = deferred<PdfConversion>();
		const shared2 = createPluginDocumentConverter({
			convertPdf: async () => { entered2.resolve(); return finish2.promise; },
		});
		const route2 = createAttachmentDocumentRoute({ getConverter: () => shared2 });
		const pluginRun = shared2.convert(uploadRequest("%PDF-plugin", "plugin.pdf"), new AbortController().signal);
		await entered2.promise;
		const attachBlocked = unreadableRequest("POST");
		const attachRes = await route2.POST(attachBlocked.request);
		assert.equal(attachRes.status, 409);
		assert.equal(attachRes.headers.get("cache-control"), "no-store");
		assert.deepEqual(await attachRes.json(), { error: "Document conversion is busy. Please retry." });
		attachBlocked.assertUntouched();
		finish2.resolve(converted());
		await pluginRun;

		// Process-wide shared converter singleton does not boot plugins.
		const globalObj = globalThis as typeof globalThis & { __lhPlugins?: unknown };
		const pluginsBefore = globalObj.__lhPlugins;
		assert.equal(getSharedDocumentConverter(), getSharedDocumentConverter());
		const defaultRoute = createAttachmentDocumentRoute();
		const ok = await defaultRoute.POST(uploadRequest("hello", "hello.txt"));
		assert.equal(ok.status, 200);
		assert.equal(globalObj.__lhPlugins, pluginsBefore);
	});
});

it("masks unexpected errors, never echoes uploaded secrets, and emits no logs", async t => {
	await withEnv({}, async () => {
		const spies = [
			t.mock.method(console, "log", () => {}),
			t.mock.method(console, "info", () => {}),
			t.mock.method(console, "warn", () => {}),
			t.mock.method(console, "error", () => {}),
			t.mock.method(console, "debug", () => {}),
		];

		const throwingRoute = createAttachmentDocumentRoute({
			getConverter: () => ({
				async convert() {
					throw new Error("ENOENT: /home/private/learner-secret.txt");
				},
			}),
		});
		const errRes = await throwingRoute.POST(uploadRequest("PRIVATE_LEARNER_TEXT", "private-diary.md"));
		assert.equal(errRes.status, 500);
		assert.equal(errRes.headers.get("cache-control"), "no-store");
		const errBody = await errRes.json() as { error: string };
		assert.deepEqual(errBody, { error: "Document conversion failed." });
		assert.doesNotMatch(errBody.error, /private|secret|ENOENT/i);

		const realRoute = createAttachmentDocumentRoute({ getConverter: () => createPluginDocumentConverter() });
		const badType = await realRoute.POST(uploadRequest("SUPER_SECRET_BODY", "my-secret-file.html"));
		assert.equal(badType.status, 400);
		const badBody = JSON.stringify(await badType.json());
		assert.doesNotMatch(badBody, /SUPER_SECRET_BODY|my-secret-file/);

		const ok = await realRoute.POST(uploadRequest("hello world", "ok.txt"));
		assert.equal(ok.status, 200);

		for (const spy of spies) {
			assert.equal(spy.mock.callCount(), 0, "attachment conversion must not log");
		}
	});
});

it("enforces apiGate across all methods before reading uploads in desktop, browser, and server modes", async t => {
	const convert = t.mock.fn(async () => ({ name: "ok.txt", markdown: "ok", notices: [] as string[] }));
	const route = createAttachmentDocumentRoute({ getConverter: () => ({ convert }) });

	// Desktop mode: missing/wrong capability header denied on every method before body access.
	await withEnv({ LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: DESKTOP_SECRET }, async () => {
		for (const supplied of [undefined, "", "wrong"]) {
			const headers: Record<string, string> = supplied === undefined ? {} : { [DESKTOP_HEADER]: supplied };
			for (const method of METHODS) {
				const probe = unreadableRequest(method, ROUTE_URL, headers);
				const res = await route[method](probe.request);
				assert.equal(res.status, 403, `desktop ${method}`);
				assert.equal(res.headers.get("cache-control"), "no-store", `desktop ${method}`);
				assert.ok(typeof ((await res.json()) as { error?: unknown }).error === "string");
				probe.assertUntouched();
			}
		}

		// Authorized desktop mode: OPTIONS 204 + Allow, non-POST 405, POST 200.
		const authHeaders = { [DESKTOP_HEADER]: DESKTOP_SECRET };
		for (const method of METHODS) {
			if (method === "POST") continue;
			const probe = unreadableRequest(method, ROUTE_URL, authHeaders);
			const res = await route[method](probe.request);
			assert.equal(res.status, method === "OPTIONS" ? 204 : 405, `desktop auth ${method}`);
			if (method === "OPTIONS") assert.equal(res.headers.get("allow"), "OPTIONS, POST");
			assert.equal(await res.text(), "");
			probe.assertUntouched();
		}
		assert.equal(convert.mock.callCount(), 0);
		const postRes = await route.POST(uploadRequest("ok", "ok.txt", { headers: authHeaders }));
		assert.equal(postRes.status, 200);
		assert.equal(convert.mock.callCount(), 1);
	});

	// Browser mode: bad Host on all methods and cross-site Origin on mutating methods denied.
	await withEnv({}, async () => {
		for (const method of METHODS) {
			const cases: { host: string; origin?: string; site?: string }[] = [{ host: "rebind.invalid" }];
			if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
				cases.push({ host: "localhost", origin: "https://evil.invalid", site: "cross-site" });
			}
			for (const { host, origin, site } of cases) {
				const headers: Record<string, string> = { host };
				if (origin) headers.origin = origin;
				if (site) headers["sec-fetch-site"] = site;
				const probe = unreadableRequest(method, `http://${host}/api/attachments/markdown`, headers);
				const res = await route[method](probe.request);
				assert.equal(res.status, 403, `browser ${method} ${host} ${origin ?? ""}`);
				assert.equal(res.headers.get("cache-control"), "no-store");
				probe.assertUntouched();
			}
		}
	});

	// Server mode behind gateway: missing/wrong secret or wrong scope denied (401) on all methods;
	// cross-site Origin denied (403); valid same-origin session passes.
	await withEnv({ LH_SERVER_MODE: "1", LH_GATE_SECRET: GATE_SECRET }, async () => {
		const deniedHeaders: Record<string, string>[] = [
			{},
			{ "x-lh-gate": "wrong", "x-lh-scope": "session" },
			{ "x-lh-gate": GATE_SECRET, "x-lh-scope": "public" },
			{ "x-lh-gate": GATE_SECRET, "x-lh-scope": "sync" },
			{ "x-lh-gate": GATE_SECRET, "x-lh-scope": "internal" },
		];
		for (const headers of deniedHeaders) {
			for (const method of METHODS) {
				const probe = unreadableRequest(method, ROUTE_URL, headers);
				const res = await route[method](probe.request);
				assert.equal(res.status, 401, `server ${method}`);
				assert.equal(res.headers.get("cache-control"), "no-store");
				probe.assertUntouched();
			}
		}
		const crossSiteProbe = unreadableRequest("POST", ROUTE_URL, {
			host: "localhost",
			origin: "https://evil.invalid",
			"x-lh-gate": GATE_SECRET,
			"x-lh-scope": "session",
		});
		const crossSiteRes = await route.POST(crossSiteProbe.request);
		assert.equal(crossSiteRes.status, 403);
		assert.equal(crossSiteRes.headers.get("cache-control"), "no-store");
		crossSiteProbe.assertUntouched();
		const sessionHeaders = {
			host: "localhost",
			origin: "http://localhost",
			"x-lh-gate": GATE_SECRET,
			"x-lh-scope": "session",
		};
		const opts = unreadableRequest("OPTIONS", ROUTE_URL, sessionHeaders);
		const optsRes = await route.OPTIONS(opts.request);
		assert.equal(optsRes.status, 204);
		assert.equal(optsRes.headers.get("allow"), "OPTIONS, POST");
		opts.assertUntouched();

		const getProbe = unreadableRequest("GET", ROUTE_URL, sessionHeaders);
		assert.equal((await route.GET(getProbe.request)).status, 405);
		getProbe.assertUntouched();

		const ok = await route.POST(uploadRequest("ok", "ok.txt", { headers: sessionHeaders }));
		assert.equal(ok.status, 200);
	});
});

it("route module exports nodejs dynamic handlers for all HTTP methods", async () => {
	const mod = await import("../app/api/attachments/markdown/route.ts");
	assert.equal(mod.runtime, "nodejs");
	assert.equal(mod.dynamic, "force-dynamic");
	for (const method of METHODS) {
		assert.equal(typeof mod[method], "function", `missing ${method} export`);
	}
});
