import { readBoundedFormData, FormBodyLimitError } from "../../lib/bounded-form-data.ts";
import { MAX_DOCUMENT_MARKDOWN_BYTES } from "../../lib/notes-import-limits.ts";
import { convertPdf } from "../agent/subagents/pdf-ops.ts";
import { joinPages } from "../agent/subagents/pdf-markdown.ts";
import { PluginHostError } from "./plugin-host.ts";

export const MAX_DOCUMENT_BODY_BYTES = 26 * 1024 * 1024;
export const MAX_DOCUMENT_FILE_BYTES = 25 * 1024 * 1024;
export { MAX_DOCUMENT_MARKDOWN_BYTES };
export const MAX_DOCUMENT_PDF_PAGES = 1000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;

// FORK (phone attachments): optional per-caller filename extension allow-list
// so chat attachments can restrict extensions without narrowing the plugin API.
export interface DocumentConvertOptions {
	allowedExtensions?: RegExp;
	unsupportedExtensionMessage?: string;
}

/** Pure upload conversion only: no learning, provider, or storage services.
 * Compose ONE instance process-wide. The fail-fast slot covers body reading,
 * conversion, and converter teardown, even after the caller has aborted. */
export function createPluginDocumentConverter(deps: { convertPdf?: typeof convertPdf } = {}) {
	const pdfConverter = deps.convertPdf ?? convertPdf;
	let busy = false;
	return {
		async convert(request: Request, signal: AbortSignal, options?: DocumentConvertOptions): Promise<{ name: string; markdown: string; notices: string[] }> {
			if (busy) throw new PluginHostError(409, "Document conversion is busy. Please retry.");
			busy = true;
			try {
				signal.throwIfAborted();
				let form: FormData;
				try {
					form = await readBoundedFormData(request, MAX_DOCUMENT_BODY_BYTES, signal);
				} catch (error) {
					signal.throwIfAborted();
					if (error instanceof FormBodyLimitError) throw new PluginHostError(413, "Document upload is too large. Max 26 MiB including multipart metadata.");
					throw new PluginHostError(400, "Could not read the upload. It may be incomplete; please select the file again.");
				}
				signal.throwIfAborted();
				const entries = [...form.entries()];
				const entry = entries[0];
				if (entries.length !== 1 || !entry || entry[0] !== "file" || !(entry[1] instanceof File)) {
					throw new PluginHostError(400, "Upload exactly one file in the file field.");
				}
				const file = entry[1];
				if (file.size > MAX_DOCUMENT_FILE_BYTES) throw new PluginHostError(413, "Too big. Max 25 MiB.");
				// FORK (phone attachments): enforce caller extension allow-list before reading bytes or invoking PDF conversion.
				if (options?.allowedExtensions && !options.allowedExtensions.test(file.name)) {
					throw new PluginHostError(400, options.unsupportedExtensionMessage ?? "This file type isn't supported.");
				}
				const bytes = new Uint8Array(await file.arrayBuffer());
				signal.throwIfAborted();
				let markdown: string;
				const notices: string[] = [];
				if (PDF_MAGIC.every((byte, i) => bytes[i] === byte) || /\.pdf$/i.test(file.name)) {
					// Await the actual converter, never an abort race: its promise includes
					// loading-task destruction, which must settle before releasing busy.
					let pdf;
					try { pdf = await pdfConverter(bytes, MAX_DOCUMENT_PDF_PAGES, { signal }); }
					catch {
						signal.throwIfAborted();
						throw new PluginHostError(400, "Could not open this PDF.");
					}
					signal.throwIfAborted();
					if (pdf.kind === "unreadable") throw new PluginHostError(400, "Could not open this PDF.");
					if (pdf.kind === "too-long") throw new PluginHostError(400, "Too long. Max 1,000 pages.");
					const skipped = pdf.pages.filter((page) => page.kind === "image-only").length;
					if (!pdf.pages.some((page) => page.kind === "text" && page.markdown.trim())) {
						throw new PluginHostError(400, skipped ? "OCR is not supported. This PDF has no extractable text." : "This PDF is blank or contains no extractable text.");
					}
					markdown = joinPages(pdf.pages);
					notices.push("PDF text extraction may contain errors; check the result against the original.");
					if (skipped) notices.push(`Skipped ${skipped} image-only ${skipped === 1 ? "page" : "pages"}; OCR is not supported.`);
				} else {
					try { markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
					catch { throw new PluginHostError(400, "This document is not valid UTF-8 text."); }
					if (CONTROL.test(markdown)) throw new PluginHostError(400, "This document contains binary or control characters, not supported text.");
					if (!markdown.trim()) throw new PluginHostError(400, "This document contains no text.");
				}
				signal.throwIfAborted();
				if (new TextEncoder().encode(markdown).byteLength > MAX_DOCUMENT_MARKDOWN_BYTES) {
					throw new PluginHostError(413, "Converted Markdown is too large. Max 2 MiB.");
				}
				return { name: file.name, markdown, notices };
			} finally { busy = false; }
		},
	};
}

// FORK (phone attachments): one process-wide document converter shared across
// separately compiled Next route bundles (plugins + POST /api/attachments/markdown)
// without booting the plugin host when converting chat attachments.
const SHARED_DOCUMENT_CONVERTER_KEY = Symbol.for("learnharness.document-converter");
export type DocumentConverter = ReturnType<typeof createPluginDocumentConverter>;

export function getSharedDocumentConverter(): DocumentConverter {
	const global = globalThis as typeof globalThis & { [SHARED_DOCUMENT_CONVERTER_KEY]?: DocumentConverter };
	return (global[SHARED_DOCUMENT_CONVERTER_KEY] ??= createPluginDocumentConverter());
}
