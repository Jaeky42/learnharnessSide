import { IMPORT_EXTENSIONS, UNSUPPORTED_TYPE_MESSAGE } from "../../lib/notes-import-limits.ts";
import { apiGate } from "./api-gate.ts";
import { getSharedDocumentConverter, type DocumentConverter } from "./plugin-documents.ts";
import { isPluginHostError } from "./plugin-host.ts";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: NO_STORE_HEADERS });
}

/** This exact upload path skips Next's body clone. Check every method before
 * reading the upload and share the converter's single slot with plugins. */
export function createAttachmentDocumentRoute(deps: {
	getConverter?: () => Pick<DocumentConverter, "convert">;
} = {}) {
	const getConverter = deps.getConverter ?? getSharedDocumentConverter;
	const unsupported = (request: Request) => apiGate(request) ?? new Response(null, { status: 405 });
	return {
		async POST(request: Request): Promise<Response> {
			const denied = apiGate(request);
			if (denied) return denied;
			try {
				request.signal.throwIfAborted();
				const result = await getConverter().convert(request, request.signal, {
					allowedExtensions: IMPORT_EXTENSIONS,
					unsupportedExtensionMessage: UNSUPPORTED_TYPE_MESSAGE,
				});
				request.signal.throwIfAborted();
				return json(result);
			} catch (error) {
				if (request.signal.aborted) {
					return json({ error: "Document conversion was cancelled." }, 409);
				}
				if (isPluginHostError(error)) {
					return json({ error: error.message }, error.status);
				}
				return json({ error: "Document conversion failed." }, 500);
			}
		},
		OPTIONS: (request: Request) => apiGate(request) ?? new Response(null, { status: 204, headers: { Allow: "OPTIONS, POST" } }),
		GET: unsupported,
		HEAD: unsupported,
		PUT: unsupported,
		PATCH: unsupported,
		DELETE: unsupported,
	};
}
