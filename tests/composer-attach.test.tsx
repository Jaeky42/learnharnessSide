/**
 * The composer's attach button (issue #285): the picker's twin of a file
 * drop. Picked files become quoted path chips at the caret through the
 * desktop bridge. FORK (phone attachments): touch browsers pick images
 * and add document text to the draft. Same linkedom
 * shims as file-path-drop-zone.test.tsx (no native Selection there).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../components/composer.tsx";
import { attachmentPopupPlacement, pathsForFiles } from "../components/attach-files-button.tsx";
import { restorePathSelection } from "../components/path-input-dom.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

async function fixture({
	desktop = true, touch = false, phone = false, fileInsertion = true, busy = false, nextProblem = false,
	finishingDictation = false, sendAllowed = true,
} = {}) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	const selection = {
		anchorNode: null as Node | null, anchorOffset: 0, focusNode: null as Node | null, focusOffset: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	win.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 200, y: 600, left: 200, right: 240, top: 600, bottom: 640, width: 40, height: 40, toJSON() {} });
	const backingPaths = new Map<File, string>();
	let pickerClicks = 0;
	let folderCalls = 0;
	let folderResult: string | null | Error = null;
	let byteReads = 0;
	let sends = 0;
	let stops = 0;
	let advances = 0;
	let sentFiles: readonly File[] = [];
	const readingAttachments = { current: false };
	let value = "readthis";
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		React, window: win, document: doc, Node: win.Node, HTMLElement: win.HTMLElement, Element: win.Element,
		Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, innerWidth: 1000, innerHeight: 800,
		matchMedia: (query: string) => ({
			matches: (phone && query.startsWith("(max-width:")) || (touch && query === "(any-pointer: coarse)"),
			addEventListener() {}, removeEventListener() {},
		}),
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: next });
	}
	Object.defineProperty(win, "lh", {
		configurable: true,
		value: desktop ? {
			getPathForFile: (file: File) => backingPaths.get(file) ?? "",
			chooseAttachmentFolder: async () => { folderCalls++; if (folderResult instanceof Error) throw folderResult; return folderResult; },
		} : undefined,
	});
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	let controller!: InteractionLayersController;
	function Harness() {
		controller = useInteractionLayers();
		return <div data-testid="clipping-dock" data-attachment-composer="" style={{ overflow: "hidden" }}>
			<Composer busy={busy} value={value} onChange={(next) => { value = next; draw(); }}
				onSend={capture => { sends++; sentFiles = capture?.().files ?? []; }} onStop={() => { stops++; }}
				sendAllowed={sendAllowed} finishingDictation={finishingDictation} readingAttachments={readingAttachments}
				canSend={!!value} fileInsertion={fileInsertion} nextProblem={nextProblem} onNext={() => { advances++; }} />
		</div>;
	}
	function draw() { root.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>); }
	await act(async () => { draw(); });
	const picker = doc.querySelector<HTMLInputElement>('[data-testid="attach-files-input"]')!;
	picker.click = () => { pickerClicks++; };
	cleanup = async () => {
		await act(async () => { root.unmount(); });
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	const editor = doc.querySelector<HTMLElement>("[data-file-path-input]")!;
	return {
		button: doc.querySelector<HTMLButtonElement>('[data-testid="attach-files"]')!,
		get value() { return value; },
		doc,
		controller,
		get pickerClicks() { return pickerClicks; },
		get folderCalls() { return folderCalls; },
		get sends() { return sends; },
		get stops() { return stops; },
		get advances() { return advances; },
		get sentFiles() { return sentFiles; },
		readingAttachments,
		picker,
		async edit(text: string) {
			await act(async () => { value = text; draw(); });
		},
		async send() {
			await act(async () => { doc.querySelector("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })); });
		},
		setFolderResult(result: typeof folderResult) { folderResult = result; },
		async choice(label: string) {
			await act(async () => { Array.from(doc.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((button) => button.textContent === label)!.click(); });
		},
		async resize() { await act(async () => { win.dispatchEvent(new win.Event("resize")); }); },
		async key(key: string) {
			const event = Object.assign(new win.Event("keydown", { bubbles: true, cancelable: true }), { key });
			await act(async () => { controller.captureKeyDown(event as KeyboardEvent); doc.activeElement!.dispatchEvent(event); });
			return event;
		},
		get byteReads() { return byteReads; },
		file(name: string, path?: string) {
			const result = new File(["synthetic bytes must never be read"], name, { type: "application/pdf" });
			for (const method of ["text", "arrayBuffer", "stream"] as const) {
				Object.defineProperty(result, method, { value: () => { byteReads++; throw new Error("No file content reads"); } });
			}
			if (path !== undefined) backingPaths.set(result, path);
			return result;
		},
		caret(offset: number) {
			editor.focus();
			restorePathSelection(editor, { anchor: offset, focus: offset });
			doc.dispatchEvent(new win.Event("selectionchange"));
		},
		async pick(files: File[]) {
			Object.defineProperty(picker, "files", { configurable: true, value: files });
			await act(async () => { picker.dispatchEvent(new win.Event("change", { bubbles: true })); });
		},
	};
}

describe("attachment popup placement", () => {
	it("centers content-sized choices over the paperclip and leaves 4px above the entire short/multiline composer", () => {
		for (const top of [540, 420]) {
			const placed = attachmentPopupPlacement({ left: 680, right: 720 }, { top }, 58, { width: 1000, height: 800 });
			assert.equal(placed.left + 58 / 2, 700);
			assert.equal(800 - placed.bottom, top - 4);
		}
	});
	it("contains choices and wider error notices at both viewport edges", () => {
		for (const width of [58, 256]) {
			for (const left of [0, 980]) {
				const placed = attachmentPopupPlacement({ left, right: left + 40 }, { top: 540 }, width, { width: 1000, height: 800 });
				assert.ok(placed.left >= 8 && placed.left + width <= 992);
			}
		}
	});
	it("caps to the room above the composer instead of flipping across it", () => {
		const placed = attachmentPopupPlacement({ left: 120, right: 160 }, { top: 70 }, 58, { width: 300, height: 800 });
		assert.equal(placed.maxHeight, 58);
		assert.equal(placed.bottom, 734);
		assert.equal(placed.maxWidth, 284);
	});
});

describe("composer attach button", () => {
	it("the choice menu owns one Escape; a newer modal covers it without dismissing it or submitting the composer", async () => {
		const f = await fixture();
		await act(async () => f.button.click());
		assert.equal(f.controller.getTopLayer()?.kind, "popup");
		const menu = f.doc.querySelector<HTMLElement>('[role="menu"]')!;
		const modal = f.doc.createElement("div"); f.doc.body.append(modal);
		let closed = 0;
		let retire!: () => void;
		await act(async () => { retire = f.controller.register({ id: "newer-modal", kind: "modal", ownerId: null, rootRef: { current: modal }, onClose: () => { closed++; retire(); return "closed"; } }); });
		assert.equal(f.controller.isElementEligible(menu), false);
		await act(async () => modal.dispatchEvent(new window.Event("pointerdown", { bubbles: true })));
		assert.equal(f.doc.querySelector('[role="menu"]') !== null, true, "outside events belonging to a covering modal leave the lower popup intact");
		await f.key("Escape");
		assert.equal(closed, 1);
		assert.equal(f.doc.querySelector('[role="menu"]') !== null, true, "the same Escape cannot close both owners");
		const escape = await f.key("Escape");
		assert.equal(escape.defaultPrevented, true);
		assert.equal(f.doc.querySelector('[role="menu"]'), null);
		assert.equal(f.doc.activeElement === f.button, true);
		assert.equal(f.sends, 0);
		modal.remove();
	});

	it("pathsForFiles keeps rooted paths and skips files the bridge can't place", () => {
		const a = new File([""], "a.pdf");
		const b = new File([""], "b.png");
		const c = new File([""], "c.txt");
		const paths = new Map<File, string>([[a, "/notes/a.pdf"], [b, "relative/b.png"]]);
		const result = pathsForFiles([a, b, c], (file) => {
			const path = paths.get(file);
			if (!path) throw new Error("no path");
			return path;
		});
		assert.deepEqual(result, { paths: ["/notes/a.pdf"], skipped: 2 });
	});

	it("server render is the browser case: a disabled-looking paperclip between the input and Send", () => {
		const html = renderToStaticMarkup(<Composer busy={false} value="" onChange={() => {}} onSend={() => {}} onStop={() => {}} canSend={false} />);
		assert.match(html, /aria-label="Attach files"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Attach files"/);
		const editor = html.indexOf("data-file-path-input");
		const attach = html.indexOf('data-testid="attach-files"');
		const send = html.indexOf('aria-label="Send"');
		assert.ok(editor >= 0 && editor < attach && attach < send, "the paperclip follows the input and precedes Send");
		assert.ok(html.includes('type="file"') && !html.includes("accept="), "any file type");
	});

	it("desktop: the button offers Files/Folder, and Files keeps multi-file any-type chips at the caret", async () => {
		const f = await fixture({ touch: true });
		assert.equal(f.picker.hasAttribute("accept"), false);
		assert.equal(f.button.getAttribute("aria-disabled"), "false");
		f.caret(4);
		await act(async () => { f.button.click(); });
		assert.equal(f.pickerClicks, 0);
		assert.deepEqual(Array.from(f.doc.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent), ["Files", "Folder"]);
		await f.choice("Files");
		assert.equal(f.pickerClicks, 1);
		const paths = ["/course/week 3.pdf", "/photos/board.jpg"];
		await f.pick([f.file("week 3.pdf", paths[0]), f.file("board.jpg", paths[1]), f.file("virtual.pdf")]);
		assert.equal(f.value, `read ${paths.map(quoteFilePath).join(" ")} this`);
		assert.equal(f.byteReads, 0, "paths only — file contents are never read");
	});

	it("Folder inserts exactly one directory path (including empty folders) at the saved caret, without file selection or submits", async () => {
		const f = await fixture();
		f.caret(4);
		f.setFolderResult("/course/empty folder");
		await act(async () => { f.button.click(); });
		await f.choice("Folder");
		assert.equal(f.value, "read `/course/empty folder/` this");
		assert.ok(f.doc.querySelector(".lucide-folder"));
		assert.equal(f.folderCalls, 1);
		assert.equal(f.pickerClicks, 0);
		assert.equal(f.byteReads, 0);
		assert.equal(f.sends, 0);
		assert.equal(f.doc.querySelector('[role="menu"]'), null);
		assert.equal(f.doc.querySelector("[webkitdirectory]"), null);
	});

	for (const result of [null, "relative/folder", new Error("cancel/failure")]) it(`folder cancellation or error preserves the draft (${String(result)})`, async () => {
		const f = await fixture();
		f.caret(4);
		f.setFolderResult(result);
		await act(async () => { f.button.click(); });
		await f.choice("Folder");
		assert.equal(f.value, "readthis");
		assert.equal(f.sends, 0);
		assert.equal(f.pickerClicks, 0);
		assert.equal(f.doc.querySelector('[role="status"]') !== null, result !== null);
	});

	it("choices and errors portal outside the dock's clipping boundary, without removing dock clipping", async () => {
		const f = await fixture();
		const dock = f.doc.querySelector('[data-testid="clipping-dock"]')!;
		await act(async () => { f.button.click(); });
		const menu = f.doc.querySelector<HTMLElement>('[role="menu"]')!;
		assert.equal(menu.parentElement, f.doc.body);
		assert.equal(dock.contains(menu), false);
		assert.equal(menu.style.position, "fixed");
		assert.equal(menu.style.bottom, "204px");
		assert.notEqual(menu.style.visibility, "hidden");
		f.setFolderResult(new Error("fixture failure"));
		await f.choice("Folder");
		const notice = f.doc.querySelector<HTMLElement>('[role="status"]')!;
		assert.equal(notice.parentElement, f.doc.body);
		assert.equal(dock.contains(notice), false);
		assert.equal(notice.style.position, "fixed");
		assert.equal((dock as HTMLElement).style.overflow, "hidden");
		assert.equal(f.value, "readthis");
	});

	it("reanchors above the marked composer when its multiline boundary moves, not above the button", async () => {
		const f = await fixture();
		await act(async () => { f.button.click(); });
		const dock = f.doc.querySelector<HTMLElement>('[data-testid="clipping-dock"]')!;
		dock.getBoundingClientRect = () => ({ x: 100, y: 450, left: 100, right: 800, top: 450, bottom: 650, width: 700, height: 200, toJSON() {} });
		await f.resize();
		assert.equal(f.doc.querySelector<HTMLElement>('[role="menu"]')!.style.bottom, "354px");
	});

	it("paperclip menu focuses choices, supports arrows/Escape, and never submits a draft", async () => {
		const f = await fixture();
		f.caret(4);
		await act(async () => { f.button.click(); });
		assert.equal(f.doc.activeElement!.textContent, "Files");
		assert.equal((await f.key("ArrowDown")).defaultPrevented, true);
		assert.equal(f.doc.activeElement!.textContent, "Folder");
		await f.key("ArrowDown");
		assert.equal(f.doc.activeElement!.textContent, "Files");
		await f.key("End");
		assert.equal(f.doc.activeElement!.textContent, "Folder");
		await f.key("Home");
		assert.equal(f.doc.activeElement!.textContent, "Files");
		assert.equal((await f.key("Escape")).defaultPrevented, true);
		assert.equal(f.doc.activeElement, f.button);
		assert.equal(f.doc.querySelector('[role="menu"]'), null);
		assert.equal(f.button.getAttribute("aria-expanded"), "false");
		assert.equal(f.value, "readthis");
		assert.equal(f.sends, 0);
	});

	it("cancelled Files selection preserves draft and opens no folder chooser", async () => {
		const f = await fixture();
		await act(async () => { f.button.click(); });
		await f.choice("Files");
		await f.pick([]);
		assert.equal(f.value, "readthis");
		assert.equal(f.folderCalls, 0);
		assert.equal(f.sends, 0);
	});

	it("phone: pick, cancel, remove and reselect images without changing or sending the text", async () => {
		const f = await fixture({ desktop: false, phone: true });
		assert.equal(f.button.getAttribute("aria-disabled"), "false");
		assert.equal(f.button.hasAttribute("aria-haspopup"), false);
		const accepted = f.picker.getAttribute("accept")!.split(",");
		for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf", "text/plain", ".md"]) assert.ok(accepted.includes(type));
		await act(async () => { f.button.click(); });
		assert.equal(f.pickerClicks, 1);
		assert.equal(f.doc.querySelector('[role="menu"]'), null);
		const photo = new File(["photo"], "board.jpg", { type: "image/jpeg" });
		const screenshot = new File(["screenshot"], "figure.png", { type: "image/png" });
		f.picker.value = "board.jpg";
		await f.pick([photo, screenshot]);
		assert.equal(f.picker.value, "");
		await f.pick([]);
		assert.equal(f.doc.querySelectorAll('[data-testid="pending-images"] img').length, 2);
		await act(async () => { f.doc.querySelector<HTMLButtonElement>('[aria-label="Remove board.jpg"]')!.click(); });
		assert.equal(f.doc.querySelectorAll('[data-testid="pending-images"] img').length, 1);
		await f.pick([photo]);
		assert.equal(f.value, "readthis");
		assert.equal(f.sends, 0);
		await f.send();
		assert.equal(f.sends, 1);
		assert.deepEqual(f.sentFiles, [screenshot, photo]);
	});

	it("wide touch browser: unsupported files produce a notice and leave valid images intact", async () => {
		const f = await fixture({ desktop: false, touch: true });
		await act(async () => { f.button.click(); });
		assert.equal(f.pickerClicks, 1);
		const image = new File(["photo"], "board.webp", { type: "image/webp" });
		await f.pick([image, f.file("unsupported.zip"), new File([], "empty.png", { type: "image/png" })]);
		assert.match(f.doc.querySelector('[role="status"]')!.textContent!, /PNG, JPEG, WebP, or GIF/);
		assert.match(f.doc.body.textContent!, /unsupported.zip/);
		assert.equal(f.byteReads, 0);
		assert.equal(f.value, "readthis");
		await f.send();
		assert.deepEqual(f.sentFiles, [image]);
	});

	it("phone: only documents go to the extractor, in order, and their text stays editable until Send", async t => {
		const f = await fixture({ desktop: false, touch: true });
		const image = new File(["img"], "board.jpg", { type: "image/jpeg" });
		const requests: string[] = [];
		const pdf = Promise.withResolvers<Response>();
		t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
			const form = init.body as FormData;
			const file = form.get("file") as File;
			requests.push(`${init.method} ${url} ${file.name} ${[...form.keys()]}`);
			if (file.name === "page.PDF") return pdf.promise;
			return Response.json({ name: file.name, markdown: "Second", notices: [] });
		});
		await f.pick([f.file("page.PDF"), image, new File(["Second"], "note.md")]);
		assert.equal(requests.length, 1);
		assert.equal(f.button.disabled, true);
		await f.send();
		assert.equal(f.sends, 0);
		await f.edit("Typed during extraction");
		await act(async () => { pdf.resolve(Response.json({ name: "page.PDF", markdown: "First", notices: ["Check the text."] })); });
		assert.deepEqual(requests, ["POST /api/attachments/markdown page.PDF file", "POST /api/attachments/markdown note.md file"]);
		assert.equal(f.value, "Typed during extraction\n\npage.PDF\nFirst\n\nnote.md\nSecond");
		assert.match(f.doc.body.textContent!, /Check the text/);
		assert.equal(f.sends, 0);
		await f.edit("Edited draft");
		await f.send();
		assert.equal(f.sends, 1);
		assert.deepEqual(f.sentFiles, [image]);
	});

	it("phone: conversion failures and rejected files leave the draft intact", async t => {
		const f = await fixture({ desktop: false, touch: true });
		const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "No text found." }, { status: 400 }));
		const large = f.file("large.pdf");
		Object.defineProperty(large, "size", { value: 26 * 1024 * 1024 });
		await f.pick([large, f.file("archive.zip"), new File([], "blank.txt"), f.file("scan.pdf")]);
		assert.equal(fetch.mock.callCount(), 1);
		const notice = f.doc.querySelector('[role="status"]')!.textContent!;
		for (const error of ["large.pdf", "archive.zip", "blank.txt", "No text found."]) assert.ok(notice.includes(error));
		assert.equal(f.value, "readthis");
		assert.equal(f.button.disabled, false);
		assert.equal(f.sends, 0);
	});

	it("phone: cancel stops an in-flight upload, blocks Next and ignores a late result", async t => {
		const f = await fixture({ desktop: false, touch: true, nextProblem: true });
		await f.edit("");
		const result = Promise.withResolvers<Response>();
		const fetch = t.mock.method(globalThis, "fetch", () => result.promise);
		await f.pick([f.file("page.pdf"), f.file("next.pdf")]);
		assert.equal(f.readingAttachments.current, true, "window Enter must wait as well");
		await f.send();
		assert.equal(f.advances, 0);
		const cancel = [...f.doc.querySelectorAll("button")].find(b => b.textContent === "Cancel")!;
		await act(async () => { cancel.click(); });
		assert.equal(f.readingAttachments.current, false);
		assert.equal(fetch.mock.calls[0]!.arguments[1]?.signal?.aborted, true);
		await act(async () => { result.resolve(Response.json({ markdown: "Late", notices: [] })); });
		assert.equal(fetch.mock.callCount(), 1);
		assert.equal(f.value, "");
		await f.send();
		assert.equal(f.advances, 1);
	});

	it("phone: Stop remains available and leaving the composer cancels conversion", async t => {
		const f = await fixture({ desktop: false, touch: true, busy: true });
		const result = Promise.withResolvers<Response>();
		const fetch = t.mock.method(globalThis, "fetch", () => result.promise);
		await f.pick([f.file("page.pdf")]);
		await f.send();
		assert.equal(f.stops, 1);
		assert.equal(f.sends, 0);
		await cleanup!();
		cleanup = undefined;
		assert.equal(f.readingAttachments.current, false);
		assert.equal(fetch.mock.calls[0]!.arguments[1]?.signal?.aborted, true);
		result.resolve(Response.json({ markdown: "Late" }));
		await result.promise;
		assert.equal(f.value, "readthis");
	});

	for (const pending of [{ finishingDictation: true }, { sendAllowed: false }]) {
		it(`phone: selections cannot join a pending submission (${Object.keys(pending)[0]})`, async t => {
			const f = await fixture({ desktop: false, phone: true, ...pending });
			const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ markdown: "Late" }));
			assert.equal(f.button.disabled, true);
			// A native picker that was already open could still deliver change.
			await f.pick([new File(["image"], "late.png", { type: "image/png" }), f.file("late.pdf")]);
			assert.equal(fetch.mock.callCount(), 0);
			assert.equal(f.doc.querySelector('[data-testid="pending-images"]'), null);
			assert.equal(f.value, "readthis");
		});
	}

	it("phone: the 2 MiB draft limit counts combined UTF-8 text and preserves the previous draft", async t => {
		const f = await fixture({ desktop: false, phone: true });
		const markdown = "é".repeat(512 * 1024);
		const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ markdown, notices: [] }));
		await f.pick([f.file("a.txt"), f.file("b.txt"), f.file("c.txt")]);
		assert.equal(fetch.mock.callCount(), 2, "stop before uploading further documents");
		assert.equal(f.value, "readthis");
		assert.match(f.doc.body.textContent!, /2 MiB/);
		assert.equal(f.readingAttachments.current, false);
	});

	it("touch browser: a composer that opts out of file insertion cannot pick images", async () => {
		const f = await fixture({ desktop: false, touch: true, fileInsertion: false });
		await act(async () => { f.button.click(); });
		assert.equal(f.pickerClicks, 0);
		assert.equal(f.button.getAttribute("aria-disabled"), "true");
	});

	it("non-touch desktop browser: the button stays inert and the picker never opens", async () => {
		const f = await fixture({ desktop: false });
		assert.equal(f.button.getAttribute("aria-disabled"), "true");
		await act(async () => { f.button.click(); });
		assert.equal(f.pickerClicks, 0);
		await f.pick([f.file("a.pdf", "/a.pdf")]);
		assert.equal(f.value, "readthis");
	});
});
