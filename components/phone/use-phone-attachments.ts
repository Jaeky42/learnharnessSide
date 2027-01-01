"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { IMPORT_ACCEPT, IMPORT_EXTENSIONS, MAX_DOCUMENT_MARKDOWN_BYTES, MAX_IMPORT_BYTES } from "@/lib/notes-import-limits";

// Include MIME types for phone pickers that ignore extension-only filters.
export const PHONE_ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain,text/markdown," + IMPORT_ACCEPT;
const draftTooLarge = "The extracted text and draft exceed 2 MiB. Try a shorter document.";

/** The converter has one slot. Process a selection in order and apply its
 * successful documents as one undoable edit, even if other files fail. */
async function readDocuments(files: File[], signal: AbortSignal, progress: (message: string) => void) {
	const documents: string[] = [];
	const notes: string[] = [];
	let bytes = 0;
	for (const file of files) {
		signal.throwIfAborted();
		if (!IMPORT_EXTENSIONS.test(file.name)) {
			notes.push(`${file.name} is unsupported. Choose an image, PDF or text file.`);
			continue;
		}
		if (!file.size || file.size > MAX_IMPORT_BYTES) {
			notes.push(`${file.name} ${file.size ? "exceeds the 25 MiB limit." : "is empty."}`);
			continue;
		}
		progress(`Extracting text from ${file.name}…`);
		const form = new FormData();
		form.append("file", file);
		try {
			const response = await fetch("/api/attachments/markdown", { method: "POST", body: form, signal, redirect: "error" });
			const result = await response.json();
			signal.throwIfAborted();
			if (!response.ok || typeof result?.markdown !== "string" || !result.markdown.trim()) {
				const error = typeof result?.error === "string" ? result.error : "No text could be extracted.";
				notes.push(`${file.name}: ${error}`);
				continue;
			}
			const text = `${file.name}\n${result.markdown}`;
			bytes += new Blob([text]).size + (documents.length ? 2 : 0);
			if (bytes > MAX_DOCUMENT_MARKDOWN_BYTES) return { text: "", notice: draftTooLarge };
			documents.push(text);
			if (Array.isArray(result.notices)) {
				for (const notice of result.notices) notes.push(`${file.name}: ${notice}`);
			}
		} catch {
			signal.throwIfAborted();
			notes.push(`Could not read ${file.name}. Please try again.`);
		}
	}
	return { text: documents.join("\n\n"), notice: notes.join(" ") };
}

export function usePhoneAttachments(value: string, onChange: (value: string) => void, addImages?: (images: readonly File[]) => void) {
	const draft = useRef({ value, onChange });
	useLayoutEffect(() => { draft.current = { value, onChange }; }, [value, onChange]);
	const active = useRef<AbortController | null>(null);
	const [reading, setReading] = useState(false);
	const [notice, setNotice] = useState("");
	useLayoutEffect(() => () => active.current?.abort(), []);

	function clear() {
		active.current?.abort();
		active.current = null;
		setReading(false);
		setNotice("");
	}

	async function pick(files: readonly File[]) {
		if (!addImages || active.current || !files.length) return;
		setNotice("");
		const images = files.filter(file => file.type.startsWith("image/"));
		if (images.length) addImages(images);
		const documents = files.filter(file => !file.type.startsWith("image/"));
		if (!documents.length) return;

		const job = new AbortController();
		active.current = job;
		setReading(true);
		try {
			const result = await readDocuments(documents, job.signal, setNotice);
			if (job.signal.aborted) return;
			// Append to the latest draft so typing, dictation and IME edits survive.
			const current = draft.current;
			if (result.text) {
				const next = current.value ? current.value + "\n\n" + result.text : result.text;
				if (new Blob([next]).size > MAX_DOCUMENT_MARKDOWN_BYTES) {
					setNotice(draftTooLarge);
					return;
				}
				current.onChange(next);
			}
			setNotice(result.notice);
		} catch {
			if (!job.signal.aborted) setNotice("Could not read the selected files. Please try again.");
		} finally {
			if (!job.signal.aborted) {
				active.current = null;
				setReading(false);
			}
		}
	}
	return { pick: addImages ? pick : undefined, reading, notice, clear };
}
