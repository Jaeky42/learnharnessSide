/**
 * FORK (multi-session topics): isolated unit and UI tests for consistent local
 * Topic Notes home folders, late vault availability, collision-safe naming,
 * explicit override preservation, vault separation, ownership, privacy, and
 * scope-matching NotesDrawer search.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { parseHTML } from "linkedom";
import type { NotesTree, NotesTreeNote } from "../src/core/notes.ts";
import type { SourceFolder, SourceOrganization } from "../src/core/source-organization.ts";
import type { TopicNotesPort } from "../src/server/topic-notes.ts";
import { createTree } from "../src/core/plan-tree.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";

// Isolate all filesystem state in a dedicated temp directory BEFORE imports.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-notes-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");

// Abort before importing any store if a static import captured a different data root.
const { PATHS } = await import("../config.ts");
assert.equal(PATHS.data, TMP_DATA);

const { notesStore, NotesError } = await import("../src/store/notes.ts");
const { ensureTopicNotesHome, sanitizeTopicNotesFolderName } = await import("../src/server/topic-notes.ts");
const {
	noteHomeResponse,
	noteSetHomeResponse,
	notesActionResponse,
	notesTreeResponse,
	noteReadResponse,
	noteSaveResponse,
} = await import("../src/server/notes.ts");
const { readChatTopic } = await import("../src/server/topic-context.ts");
const { stores } = await import("../src/server/stores.ts");
const { privateNotesRoots, resolveSourcePath } = await import("../src/agent/tools/fs-shared.ts");
const { NotesDrawer } = await import("../components/notes/notes-drawer.tsx");

// Set up synthetic DOM for NotesDrawer tests.
const dom = parseHTML("<html><body></body></html>");
Object.assign(dom.document, { oninput: null }); // React hears typing through this
// Linkedom returns null when an <input> omits type; HTML defaults to "text" (required for React onChange).
Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
	configurable: true,
	get() { return this.getAttribute("type") ?? "text"; },
});
const storage = new Map<string, string>();
Object.assign(dom.window, {
	innerWidth: 1024,
	innerHeight: 800,
	localStorage: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, v),
		removeItem: (k: string) => void storage.delete(k),
	},
});
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	CustomEvent: dom.window.CustomEvent,
	HTMLElement: dom.window.HTMLElement,
	Element: dom.window.Element,
});
const restoreModalDom = installModalDom(dom);
const { createRoot } = await import("react-dom/client");
const modalStyle = globalThis.getComputedStyle;
const withVars = ((el: Element) => Object.assign(modalStyle(el), { getPropertyValue: () => "" })) as typeof getComputedStyle;
Object.assign(globalThis, { getComputedStyle: withVars, ResizeObserver: class { observe() {} disconnect() {} } });
Object.assign(dom.window, { getComputedStyle: withVars });

const originalFetch = globalThis.fetch;
const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	globalThis.fetch = originalFetch;
	storage.clear();
});

after(() => {
	restoreModalDom();
	fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

function makeVault(name: string): string {
	const dir = path.join(TMP_ROOT, name);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

function makeTopicFolder(
	id: string,
	name: string,
	unitSessions: Record<string, string>,
	unitIds: string[] = ["u1", "u2"],
): SourceFolder {
	const nodes = unitIds.map((uid) => ({ id: uid, title: `Unit ${uid}` }));
	const edges = unitIds.slice(1).map((uid, i) => ({ from: unitIds[i]!, to: uid }));
	return {
		id,
		name,
		parentId: null,
		createdAt: "2026-12-01T00:00:00.000Z",
		topic: {
			tree: createTree(nodes, edges),
			unitSessions,
			completedUnitIds: [],
			updatedAt: "2026-12-01T00:00:00.000Z",
		},
	};
}

function makeMinimalMockPort(opts: {
	configured?: boolean;
	available?: boolean;
	folders?: string[];
	homes?: Record<string, string>;
	conflictOn?: string[];
}): { port: TopicNotesPort; created: string[]; homes: Map<string, string> } {
	const folders = new Set(opts.folders ?? []);
	const homes = new Map(Object.entries(opts.homes ?? {}));
	const created: string[] = [];
	const conflictOn = new Set(opts.conflictOn ?? []);
	const port: TopicNotesPort = {
		getHome: (chatId) => homes.get(chatId) ?? null,
		setHome: (chatId, folder) => {
			if (folder === null) homes.delete(chatId);
			else homes.set(chatId, folder);
		},
		tree: () => ({
			status: {
				configured: opts.configured ?? true,
				vaultPath: (opts.configured ?? true) ? "/synthetic/vault" : null,
				vaultName: (opts.configured ?? true) ? "vault" : null,
				available: opts.available ?? true,
				pending: 0,
				attachmentFolder: "LearnHarness/attachments",
			},
			folders: [...folders].sort(),
			notes: [],
			backlinks: {},
		}),
		createFolder: (_parent, name) => {
			if (conflictOn.has(name) || folders.has(name)) {
				throw new NotesError(409, `A folder named "${name}" already exists here.`);
			}
			folders.add(name);
			created.push(name);
			return { path: name };
		},
	};
	return { port, created, homes };
}

function writeOrg(folders: SourceFolder[]): void {
	const org: SourceOrganization = { version: 1, folders, placements: {} };
	stores.sourceOrganizationStore.write(org);
}

function registerTopicChat(
	folderId: string,
	unitId: string,
	title: string,
	order = 1,
): string {
	const chat = stores.chatStore.createChat(title);
	stores.chatStore.saveTopicLink?.(chat.id, { folderId, unitId, order });
	return chat.id;
}

describe("sanitizeTopicNotesFolderName", () => {
	it("strips invalid filename characters, leading/trailing dots/spaces, and caps length", () => {
		assert.equal(sanitizeTopicNotesFolderName("Linear Algebra: Foundations"), "Linear Algebra Foundations");
		assert.equal(sanitizeTopicNotesFolderName("...Same/idea?. "), "Same idea");
		assert.equal(sanitizeTopicNotesFolderName(":::///"), "Topic Notes");
		assert.ok(sanitizeTopicNotesFolderName("a".repeat(200)).length <= 120);
	});
});

describe("ensureTopicNotesHome — minimal port compatibility & collisions", () => {
	it("works with a minimal Pick<NotesStore,'getHome'|'setHome'|'tree'|'createFolder'> port", () => {
		const mock = makeMinimalMockPort({});
		const c1 = registerTopicChat("topic_min_1", "u1", "Min 1", 1);
		const c2 = registerTopicChat("topic_min_1", "u2", "Min 2", 2);
		const f1 = makeTopicFolder("topic_min_1", "Calculus", { u1: c1, u2: c2 });
		const first = ensureTopicNotesHome(mock.port, f1, c1);
		assert.equal(first, "Calculus");
		assert.deepEqual(mock.created, ["Calculus"]);
		assert.equal(mock.homes.get(c1), "Calculus");
		assert.equal(mock.homes.get(c2), "Calculus");

		// Second call reuses the first linked lesson's existing home even after rename.
		const c3 = registerTopicChat("topic_min_1", "u3", "Min 3", 3);
		const f1Renamed = {
			...f1,
			name: "Single-Variable Calculus",
			topic: {
				...f1.topic!,
				tree: createTree(
					[
						{ id: "u1", title: "Unit u1" },
						{ id: "u2", title: "Unit u2" },
						{ id: "u3", title: "Unit u3" },
					],
					[
						{ from: "u1", to: "u2" },
						{ from: "u2", to: "u3" },
					],
				),
				unitSessions: { u1: c1, u2: c2, u3: c3 },
			},
		};
		const next = ensureTopicNotesHome(mock.port, f1Renamed, c3);
		assert.equal(next, "Calculus");
		assert.deepEqual(mock.created, ["Calculus"]);
		assert.equal(mock.homes.get(c3), "Calculus");
	});

	it("retries with a stable short suffix when createFolder hits a 409 race without adopting the conflicting folder", () => {
		const mock = makeMinimalMockPort({ conflictOn: ["Race Topic"] });
		const c1 = registerTopicChat("topic_race_1", "u1", "Race 1", 1);
		const c2 = registerTopicChat("topic_race_1", "u2", "Race 2", 2);
		const folder = makeTopicFolder("topic_race_1", "Race Topic", { u1: c1, u2: c2 });
		const home1 = ensureTopicNotesHome(mock.port, folder, c1);
		assert.ok(home1 && home1 !== "Race Topic");
		assert.match(home1, /^Race Topic \([0-9a-f]{6}\)$/);
		assert.deepEqual(mock.created, [home1]);

		// Deterministic suffix for the same folder id.
		const mock2 = makeMinimalMockPort({ conflictOn: ["Race Topic"] });
		const home2 = ensureTopicNotesHome(mock2.port, folder, c2);
		assert.equal(home2, home1);
	});

	it("skips Inbox as a derived peer home and avoids creating a folder named Inbox", () => {
		const c1 = registerTopicChat("topic_inbox_1", "u1", "Inbox 1", 1);
		const c2 = registerTopicChat("topic_inbox_1", "u2", "Inbox 2", 2);
		const mock = makeMinimalMockPort({ homes: { [c1]: "Inbox" } });
		const folder = makeTopicFolder("topic_inbox_1", "Inbox", { u1: c1, u2: c2 });
		const home = ensureTopicNotesHome(mock.port, folder, c2);
		assert.ok(home && home !== "Inbox");
		assert.match(home, /^Inbox \([0-9a-f]{6}\)$/);
		assert.equal(mock.homes.get(c1), "Inbox", "does not overwrite c1");
		assert.equal(mock.homes.get(c2), home);
	});

	it("returns null non-disruptively when unconfigured or unavailable with no existing topic home", () => {
		const c1 = registerTopicChat("topic_unconf", "u1", "Unconf 1", 1);
		const unconfigured = makeMinimalMockPort({ configured: false, available: false });
		const folder = makeTopicFolder("topic_unconf", "Thermo", { u1: c1 }, ["u1"]);
		assert.equal(ensureTopicNotesHome(unconfigured.port, folder, c1), null);
		assert.deepEqual(unconfigured.created, []);
		assert.equal(unconfigured.homes.size, 0);

		const offline = makeMinimalMockPort({ configured: true, available: false });
		assert.equal(ensureTopicNotesHome(offline.port, folder, c1), null);
		assert.deepEqual(offline.created, []);
		assert.equal(offline.homes.size, 0);
	});
});

describe("notesStore + ensureTopicNotesHome — collisions, overrides, late vault, rename, move, delete & vault separation", () => {
	it("disambiguates identical sanitized titles and preserves existing files untouched", () => {
		const vaultA = makeVault("vault-collisions");
		notesStore.setVault(vaultA);

		// Pre-existing unrelated user folder named "Same idea".
		notesStore.create("Same idea", "Existing", null);
		notesStore.save("Same idea/Existing.md", "keep me intact\n", null, null);

		const c1 = registerTopicChat("topic_col_1", "u1", "Col 1", 1);
		const c2 = registerTopicChat("topic_col_2", "u1", "Col 2", 1);
		const c3 = registerTopicChat("topic_col_3", "u1", "Col 3", 1);
		const t1 = makeTopicFolder("topic_col_1", "Same: idea", { u1: c1 }, ["u1"]);
		const t2 = makeTopicFolder("topic_col_2", "Same idea", { u1: c2 }, ["u1"]);
		const t3 = makeTopicFolder("topic_col_3", "same idea", { u1: c3 }, ["u1"]);

		const h1 = ensureTopicNotesHome(notesStore, t1, c1);
		const h2 = ensureTopicNotesHome(notesStore, t2, c2);
		const h3 = ensureTopicNotesHome(notesStore, t3, c3);

		assert.ok(h1 && h2 && h3);
		assert.notEqual(h1, "Same idea");
		assert.notEqual(h2, "Same idea");
		assert.notEqual(h3, "Same idea");
		assert.equal(new Set([h1, h2, h3].map((s) => s.toLowerCase())).size, 3);
		assert.match(h1, /^Same idea \([0-9a-f]{6}\)$/);
		assert.match(h2, /^Same idea \([0-9a-f]{6}\)$/);
		assert.match(h3, /^same idea \([0-9a-f]{6}\)$/);

		// Existing user file is completely untouched.
		assert.equal(notesStore.read("Same idea/Existing.md").body, "keep me intact\n");
		// Chat records contain no note content.
		assert.equal(fs.existsSync(path.join(TMP_DATA, "notes", "topics", "topic_col_1.json")), true);
		// Bookkeeping stays inside private notes roots.
		assert.ok(privateNotesRoots().some((r) => path.resolve(r) === path.resolve(path.join(TMP_DATA, "notes"))));
		assert.throws(() => resolveSourcePath(path.join(TMP_DATA, "notes", "topics", "topic_col_1.json")), /private notes folder/);
		assert.throws(() => resolveSourcePath(path.join(TMP_DATA, "notes", "session-vaults.json")), /private notes folder/);
	});

	it("preserves explicit per-session overrides (including root '' and explicit null clear) and topic rename stability", async () => {
		const vault = makeVault("vault-overrides");
		notesStore.setVault(vault);

		const c1 = stores.chatStore.createChat("Unit 1");
		const c2 = stores.chatStore.createChat("Unit 2");
		const c3 = stores.chatStore.createChat("Unit 3");
		const c4 = stores.chatStore.createChat("Unit 4");

		// First linked lesson already has a custom home folder.
		notesStore.setHome(c1.id, "Custom First Home");
		const folder = makeTopicFolder("topic_ovr", "Original Title", { u1: c1.id, u2: c2.id, u3: c3.id, u4: c4.id }, ["u1", "u2", "u3", "u4"]);
		stores.chatStore.saveTopicLink?.(c1.id, { folderId: folder.id, unitId: "u1", order: 1 });
		stores.chatStore.saveTopicLink?.(c2.id, { folderId: folder.id, unitId: "u2", order: 2 });
		stores.chatStore.saveTopicLink?.(c3.id, { folderId: folder.id, unitId: "u3", order: 3 });
		stores.chatStore.saveTopicLink?.(c4.id, { folderId: folder.id, unitId: "u4", order: 4 });
		writeOrg([folder]);

		// Override c2 to vault root ("") and explicitly clear c3 via HTTP PUT.
		notesStore.setHome(c2.id, "");
		const clearRes = await noteSetHomeResponse(
			c3.id,
			new Request("http://lh/api/chats/x/notes", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ homeFolder: null }),
			}),
		);
		assert.equal(clearRes.status, 200);

		// Calling ensureTopicNotesHome for c2 preserves c2's root override AND pins topic home to c1 (first linked lesson).
		assert.equal(ensureTopicNotesHome(notesStore, folder, c2.id), "");
		assert.equal(notesStore.getHome(c2.id), "");
		assert.equal(notesStore.getTopicHomeState(folder.id)?.homeFolder, "Custom First Home");

		// Calling ensureTopicNotesHome for c3 respects the explicit null clear.
		assert.equal(ensureTopicNotesHome(notesStore, folder, c3.id), null);
		assert.equal(notesStore.getHome(c3.id), null);

		// Changing c1's home later keeps the topic's recorded default for new session c4 even after topic rename.
		await noteSetHomeResponse(
			c1.id,
			new Request("http://lh/api/chats/x/notes", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ homeFolder: "Personal C1 Override" }),
			}),
		);
		const renamed = { ...folder, name: "Completely Renamed Title" };
		writeOrg([renamed]);

		assert.equal(ensureTopicNotesHome(notesStore, renamed, c4.id), "Custom First Home");
		assert.equal(notesStore.getHome(c1.id), "Personal C1 Override");
		assert.equal(notesStore.getHome(c2.id), "");
		assert.equal(notesStore.getHome(c3.id), null);
		assert.equal(notesStore.getHome(c4.id), "Custom First Home");
		assert.deepEqual(await noteHomeResponse(c3.id).json(), { homeFolder: null });

		// Chat records remain untouched by notes metadata.
		const chatFile = fs.readFileSync(path.join(TMP_DATA, "chats", `${c1.id}.json`), "utf-8");
		assert.doesNotMatch(chatFile, /Custom First Home|Personal C1 Override/);
	});

	it("handles late vault availability across older un-homed sessions and respects deletion without zombie recreation", async () => {
		notesStore.clearVault();
		const c1 = stores.chatStore.createChat("Late 1");
		const c2 = stores.chatStore.createChat("Late 2");
		const folder = makeTopicFolder("topic_late", "Quantum: Intro", { u1: c1.id, u2: c2.id });
		stores.chatStore.saveTopicLink?.(c1.id, { folderId: folder.id, unitId: "u1", order: 1 });
		stores.chatStore.saveTopicLink?.(c2.id, { folderId: folder.id, unitId: "u2", order: 2 });
		writeOrg([folder]);

		// Unconfigured vault: non-disruptive null.
		assert.equal(ensureTopicNotesHome(notesStore, folder, c1.id), null);
		assert.equal(ensureTopicNotesHome(notesStore, folder, c2.id), null);
		assert.deepEqual(await noteHomeResponse(c1.id).json(), { homeFolder: null });

		// Attach vault later: opening GET /api/chats/:id/notes on the older lesson establishes the shared home for both.
		const vault = makeVault("vault-late");
		notesStore.setVault(vault);
		const lateRes = (await noteHomeResponse(c1.id).json()) as { homeFolder: string | null };
		assert.equal(lateRes.homeFolder, "Quantum Intro");
		assert.equal(notesStore.getHome(c1.id), "Quantum Intro");
		assert.equal(notesStore.getHome(c2.id), "Quantum Intro");
		assert.ok(fs.existsSync(path.join(vault, "LearnHarness", "Quantum Intro")));

		// Move the folder -> both topic home and session homes follow.
		notesStore.createFolder("", "Physics");
		const moved = notesStore.move("Quantum Intro", "Physics");
		assert.equal(moved.path, "Physics/Quantum Intro");
		assert.equal(notesStore.getHome(c1.id), "Physics/Quantum Intro");
		assert.equal(notesStore.getHome(c2.id), "Physics/Quantum Intro");
		assert.equal(notesStore.getTopicHomeState(folder.id)?.homeFolder, "Physics/Quantum Intro");

		// Delete the folder -> GET /api/chats/:id/notes does NOT recreate it.
		notesStore.remove("Physics/Quantum Intro");
		assert.equal(notesStore.getHome(c1.id), null);
		assert.equal(notesStore.getHome(c2.id), null);
		assert.equal(notesStore.getTopicHomeState(folder.id)?.deleted, true);
		assert.deepEqual(await noteHomeResponse(c1.id).json(), { homeFolder: null });
		assert.equal(fs.existsSync(path.join(vault, "LearnHarness", "Physics", "Quantum Intro")), false);
	});

	it("separates topic and session homes across different vaults without leaking or clobbering", async () => {
		const vaultA = makeVault("vault-sep-a");
		const vaultB = makeVault("vault-sep-b");

		// Pre-populate Vault B with an unrelated folder of the same name.
		fs.mkdirSync(path.join(vaultB, "LearnHarness", "Topology"), { recursive: true });
		fs.writeFileSync(path.join(vaultB, "LearnHarness", "Topology", "VaultB.md"), "vault b file\n");

		notesStore.setVault(vaultA);
		const c1 = stores.chatStore.createChat("Topo 1");
		const folder = makeTopicFolder("topic_sep", "Topology", { u1: c1.id }, ["u1"]);
		stores.chatStore.saveTopicLink?.(c1.id, { folderId: folder.id, unitId: "u1", order: 1 });
		writeOrg([folder]);

		const homeA = ensureTopicNotesHome(notesStore, folder, c1.id);
		assert.equal(homeA, "Topology");
		assert.equal(notesStore.getHome(c1.id), "Topology");

		// Switch to Vault B: Vault A's home is hidden and Vault B chooses a disambiguated folder.
		notesStore.setVault(vaultB);
		assert.equal(notesStore.getHome(c1.id), null);
		assert.equal(notesStore.isSessionHomeFromOtherVault(c1.id), true);

		const homeB = ensureTopicNotesHome(notesStore, folder, c1.id);
		assert.ok(homeB && homeB !== "Topology");
		assert.match(homeB, /^Topology \([0-9a-f]{6}\)$/);
		assert.equal(notesStore.read("Topology/VaultB.md").body, "vault b file\n");
		assert.deepEqual(await noteHomeResponse(c1.id).json(), { homeFolder: homeB });

		// Switching back to Vault A preserves Vault A's original home untouched.
		notesStore.setVault(vaultA);
		assert.equal(notesStore.getHome(c1.id), "Topology");
		assert.equal(notesStore.getTopicHomeState(folder.id)?.homeFolder, "Topology");
	});

	it("never calls setHome on sessions held elsewhere", () => {
		const mock = makeMinimalMockPort({});
		const ownedCalls: string[] = [];
		const remoteId = registerTopicChat("topic_own", "u1", "Optics remote", 1);
		const localId = registerTopicChat("topic_own", "u2", "Optics local", 2);
		const port: TopicNotesPort = {
			...mock.port,
			setHome: (id, folder) => {
				ownedCalls.push(id);
				mock.port.setHome(id, folder);
			},
			ownsSession: (id) => id === localId,
		};
		const folder = makeTopicFolder("topic_own", "Optics", { u1: remoteId, u2: localId });
		assert.equal(ensureTopicNotesHome(port, folder, remoteId), "Optics");
		assert.deepEqual(ownedCalls, [localId]);
		assert.equal(mock.homes.has(remoteId), false);
		assert.equal(mock.homes.get(localId), "Optics");
	});
});

async function mount(node: React.ReactElement) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => root.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>));
	return host;
}

async function typeInput(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
	await act(async () => {
		setter.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

describe("NotesDrawer — search scope matches label and refreshes home on late vault attach", () => {
	const makeNote = (p: string, sessions: string[]): NotesTreeNote => ({
		path: p,
		name: p.split("/").pop()!.replace(/\.md$/, ""),
		sessions,
		parent: null,
		words: 12,
		sections: 0,
		mtimeMs: 1,
	});


	it("scopes search results to This topic, This session, or All topics to match the active label", async () => {
		storage.set("lh:notes-view", JSON.stringify("session"));
		const payload: NotesTree = {
			status: {
				configured: true,
				vaultPath: "/vault",
				vaultName: "Vault",
				available: true,
				pending: 0,
				attachmentFolder: "LearnHarness/attachments",
			},
			folders: ["Algebra", "History"],
			notes: [
				makeNote("Algebra/Alpha current.md", ["chat_u2"]),
				makeNote("Algebra/Alpha peer.md", ["chat_u1"]),
				makeNote("History/Alpha outside.md", ["chat_other"]),
			],
			backlinks: {},
		};
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) return Response.json({ homeFolder: "Algebra" });
			if (url.startsWith("/api/notes")) return Response.json(payload);
			return new Response("{}", { status: 404 });
		}) as typeof fetch;

		// 1. This topic scope: includes current + peer, excludes outside.
		const topicHost = await mount(
			<NotesDrawer chatId="chat_u2" topicChatIds={["chat_u1", "chat_u2", "bad id!"]} onClose={() => {}} />,
		);
		await act(async () => new Promise((r) => setTimeout(r, 25)));
		await typeInput(topicHost.querySelector("input[placeholder='Search notes']")!, "alpha");
		const topicHead = topicHost.querySelector("[data-phone='notes-tree-toggle']")?.textContent ?? "";
		assert.match(topicHead, /Results in this topic/);
		const topicNames = [...topicHost.querySelectorAll("[data-testid='notes-tree-note']")].map((el) => el.textContent ?? "");
		assert.equal(topicNames.some((t) => t.includes("Alpha current")), true);
		assert.equal(topicNames.some((t) => t.includes("Alpha peer")), true);
		assert.equal(topicNames.some((t) => t.includes("Alpha outside")), false);

		// Switching to All topics expands search results to include outside notes.
		const allBtn = [...topicHost.querySelectorAll("[data-phone='notes-filter'] button")].find((b) => b.textContent === "All topics") as HTMLButtonElement;
		await act(async () => allBtn.click());
		assert.match(topicHost.querySelector("[data-phone='notes-tree-toggle']")?.textContent ?? "", /Results in all topics/);
		const allNames = [...topicHost.querySelectorAll("[data-testid='notes-tree-note']")].map((el) => el.textContent ?? "");
		assert.equal(allNames.some((t) => t.includes("Alpha outside")), true);

		// 2. This session scope (no topicChatIds): includes only current session.
		storage.set("lh:notes-view", JSON.stringify("session"));
		const sessionHost = await mount(<NotesDrawer chatId="chat_u2" onClose={() => {}} />);
		await act(async () => new Promise((r) => setTimeout(r, 25)));
		await typeInput(sessionHost.querySelector("input[placeholder='Search notes']")!, "alpha");
		assert.match(sessionHost.querySelector("[data-phone='notes-tree-toggle']")?.textContent ?? "", /Results in this session/);
		const sessionNames = [...sessionHost.querySelectorAll("[data-testid='notes-tree-note']")].map((el) => el.textContent ?? "");
		assert.equal(sessionNames.some((t) => t.includes("Alpha current")), true);
		assert.equal(sessionNames.some((t) => t.includes("Alpha peer")), false);
		assert.equal(sessionNames.some((t) => t.includes("Alpha outside")), false);

		// Empty result text reflects active scope.
		await typeInput(sessionHost.querySelector("input[placeholder='Search notes']")!, "outside");
		assert.match(sessionHost.textContent ?? "", /No notes match in this session\./);
	});

	it("re-fetches the effective home folder when a vault is chosen after initial unconfigured load", async () => {
		let configured = false;
		let homeCalls = 0;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) {
				homeCalls++;
				return Response.json({ homeFolder: configured ? "Quantum Intro" : null });
			}
			if (url.startsWith("/api/notes") && init?.method === "POST") {
				configured = true;
				return Response.json({
					status: {
						configured: true,
						vaultPath: "/new-vault",
						vaultName: "new-vault",
						available: true,
						pending: 0,
						attachmentFolder: "LearnHarness/attachments",
					},
				});
			}
			if (url.startsWith("/api/notes")) {
				return Response.json({
					status: {
						configured,
						vaultPath: configured ? "/new-vault" : null,
						vaultName: configured ? "new-vault" : null,
						available: configured,
						pending: 0,
						attachmentFolder: "LearnHarness/attachments",
					},
					folders: configured ? ["Quantum Intro"] : [],
					notes: [],
					backlinks: {},
				});
			}
			return new Response("{}", { status: 404 });
		}) as typeof fetch;

		const host = await mount(<NotesDrawer chatId="chat_late_ui" topicChatIds={["chat_late_ui"]} onClose={() => {}} />);
		await act(async () => new Promise((r) => setTimeout(r, 25)));
		assert.equal(homeCalls, 1);

		const input = host.querySelector("input[placeholder*='My Vault']") as HTMLInputElement;
		assert.ok(input);
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
		await act(async () => {
			setter.call(input, "/new-vault");
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		const useBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Use this folder") as HTMLButtonElement;
		await act(async () => useBtn.click());
		await act(async () => new Promise((r) => setTimeout(r, 30)));
		assert.equal(homeCalls, 2, "re-fetches home folder once vault transitions from unconfigured to available");

		// New note box defaults directly to the resolved topic home folder.
		const newNoteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("New note")) as HTMLButtonElement;
		await act(async () => newNoteBtn.click());
		assert.match(host.textContent ?? "", /Quantum Intro\/ \(session home\)/);
	});

	it("distinguishes explicit vault root '' from unset null when creating notes", async () => {
		const createCalls: Array<Record<string, unknown>> = [];
		const putCalls: Array<{ chat: string; homeFolder: unknown }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/chats/") && init?.method === "PUT") {
				const body = JSON.parse(String(init.body)) as { homeFolder: unknown };
				putCalls.push({ chat: url, homeFolder: body.homeFolder });
				return Response.json({ homeFolder: body.homeFolder });
			}
			if (url.startsWith("/api/chats/")) {
				return Response.json({ homeFolder: url.includes("root_chat") ? "" : null });
			}
			if (url.startsWith("/api/notes/file")) {
				// Return 404 so linkedom does not mount CodeMirror (which needs document.getSelection).
				return Response.json({ error: "Not found" }, { status: 404 });
			}
			if (url.startsWith("/api/notes") && init?.method === "POST") {
				createCalls.push(JSON.parse(String(init.body)) as Record<string, unknown>);
				return Response.json({ path: "Physics/Note.md" });
			}
			if (url.startsWith("/api/notes")) {
				return Response.json({
					status: {
						configured: true,
						vaultPath: "/vault",
						vaultName: "Vault",
						available: true,
						pending: 0,
						attachmentFolder: "LearnHarness/attachments",
					},
					folders: ["Physics"],
					notes: [],
					backlinks: {},
				});
			}
			return new Response("{}", { status: 404 });
		}) as typeof fetch;

		const rootHost = await mount(<NotesDrawer chatId="root_chat" onClose={() => {}} />);
		await act(async () => new Promise((r) => setTimeout(r, 25)));
		const newBtnRoot = [...rootHost.querySelectorAll("button")].find((b) => b.textContent?.includes("New note")) as HTMLButtonElement;
		await act(async () => newBtnRoot.click());
		assert.match(rootHost.textContent ?? "", /LearnHarness\/ \(session home\)/);
		assert.doesNotMatch(rootHost.textContent ?? "", /Skip: put it in the Inbox/);

		// Create a note inside Physics/: must NOT overwrite explicit root "" home folder.
		const changeBtn = [...rootHost.querySelectorAll("button")].find((b) => b.textContent === "Change") as HTMLButtonElement;
		await act(async () => changeBtn.click());
		const select = rootHost.querySelector("select[aria-label='Folder for the new note']") as HTMLSelectElement;
		const physicsOpt = [...select.querySelectorAll("option")].find((o) => o.getAttribute("value") === "Physics");
		assert.ok(physicsOpt);
		await act(async () => {
			for (const o of select.querySelectorAll("option")) o.removeAttribute("selected");
			physicsOpt.setAttribute("selected", "");
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		const titleInput = rootHost.querySelector("input[placeholder='Note name']") as HTMLInputElement;
		const inputSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
		await act(async () => {
			inputSetter.call(titleInput, "Note");
			titleInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		const createBtn = [...rootHost.querySelectorAll("button")].find((b) => b.textContent === "Create") as HTMLButtonElement;
		await act(async () => createBtn.click());
		await act(async () => new Promise((r) => setTimeout(r, 25)));
		assert.equal(createCalls.length, 1);
		assert.deepEqual(createCalls[0], { action: "create", folder: "Physics", title: "Note", chatId: "root_chat" });
		assert.equal(putCalls.length, 0, "explicit root '' home must not be overwritten by creating a note in a subfolder");

		// Contrast: when homeFolder is null, Inbox shortcut IS shown and creating a note in Physics DOES set the home.
		const nullHost = await mount(<NotesDrawer chatId="unset_chat" onClose={() => {}} />);
		await act(async () => new Promise((r) => setTimeout(r, 25)));
		const newBtnNull = [...nullHost.querySelectorAll("button")].find((b) => b.textContent?.includes("New note")) as HTMLButtonElement;
		await act(async () => newBtnNull.click());
		assert.match(nullHost.textContent ?? "", /Skip: put it in the Inbox/);
		const nullSelect = nullHost.querySelector("select[aria-label='Folder for the new note']") as HTMLSelectElement;
		const nullPhysicsOpt = [...nullSelect.querySelectorAll("option")].find((o) => o.getAttribute("value") === "Physics");
		assert.ok(nullPhysicsOpt);
		await act(async () => {
			for (const o of nullSelect.querySelectorAll("option")) o.removeAttribute("selected");
			nullPhysicsOpt.setAttribute("selected", "");
			nullSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		const nullTitleInput = nullHost.querySelector("input[placeholder='Note name']") as HTMLInputElement;
		await act(async () => {
			inputSetter.call(nullTitleInput, "Note2");
			nullTitleInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		const nullCreateBtn = [...nullHost.querySelectorAll("button")].find((b) => b.textContent === "Create") as HTMLButtonElement;
		await act(async () => nullCreateBtn.click());
		await act(async () => new Promise((r) => setTimeout(r, 25)));
		assert.equal(putCalls.length, 1);
		assert.equal(putCalls[0]!.homeFolder, "Physics");
	});

	it("shows unknown-pending warning banner and keeps UI synced across opaque vaultKey changes", async () => {
		const { saveNote, uploadImage } = await import("../components/notes/notes-api.ts");
		const sentBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (init?.body) sentBodies.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
			if (url.startsWith("/api/notes/file")) return Response.json({ hash: "h2", pending: false, vaultKey: "a".repeat(24) });
			if (url.startsWith("/api/notes/attachment")) return Response.json({ name: "img.png", embed: "![[img.png]]" });
			return Response.json({});
		}) as typeof fetch;

		await saveNote("A.md", "hi\n", "h1", "c1", "a".repeat(24));
		await saveNote("A.md", "hi\n", "h1", "c1");
		const fakeFile = new File([new Uint8Array([1, 2, 3])], "x.png", { type: "image/png" });
		await uploadImage("A.md", fakeFile, "a".repeat(24));
		assert.equal(sentBodies[0]!.body.vaultKey, "a".repeat(24));
		assert.equal(Object.hasOwn(sentBodies[1]!.body, "vaultKey"), false);
		assert.equal(sentBodies[2]!.body.vaultKey, "a".repeat(24));

		// Drawer renders unknown-pending warning and clears stale tree when vaultKey becomes null/unavailable.
		let phase: "a" | "b" | "unknown" = "a";
		let homeCalls = 0;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) {
				homeCalls++;
				return Response.json({ homeFolder: phase === "a" ? "Alpha" : phase === "b" ? "Beta" : null });
			}
			if (url.startsWith("/api/notes/file")) {
				return Response.json({
					path: "Alpha/Note.md",
					body: phase === "a" ? "Vault A text\n" : "Vault B text\n",
					hash: "same-hash",
					pending: false,
					sessions: [],
					parent: null,
					vaultKey: phase === "a" ? "a".repeat(24) : "b".repeat(24),
				});
			}
			if (url.startsWith("/api/notes")) {
				return Response.json({
					status: {
						configured: true,
						vaultPath: "/shared/vault",
						vaultName: "shared",
						vaultKey: phase === "a" ? "a".repeat(24) : phase === "b" ? "b".repeat(24) : null,
						available: phase !== "unknown",
						pending: 0,
						unknownPending: phase === "a" ? 1 : phase === "unknown" ? 2 : 0,
						attachmentFolder: "LearnHarness/attachments",
					},
					folders: phase === "a" ? ["Alpha"] : phase === "b" ? ["Beta"] : [],
					notes:
						phase === "a"
							? [makeNote("Alpha/Note.md", [])]
							: phase === "b"
								? [makeNote("Beta/NoteB.md", [])]
								: [],
					backlinks: {},
				});
			}
			return new Response("{}", { status: 404 });
		}) as typeof fetch;

		storage.set("lh:notes-mode", JSON.stringify("read"));
		storage.set("lh:notes-expanded", JSON.stringify(["Alpha", "Beta"]));
		storage.set("lh:notes-open-note:c_unk", JSON.stringify("Alpha/Note.md"));
		const host = await mount(<NotesDrawer chatId="c_unk" onClose={() => {}} />);
		await act(async () => new Promise((r) => setTimeout(r, 30)));
		assert.match(host.querySelector("[data-testid='notes-unknown-pending']")?.textContent ?? "", /1 saved offline edit/);
		assert.equal(homeCalls, 1);

		// Verify drawer polls refresh tree, reload clean open note (even with identical hash!),
		// re-fetch home on A -> B same-path switch, and clear stale tree when vaultKey becomes null.
		const prevVisibility = document.visibilityState;
		Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
		const origSetInterval = globalThis.setInterval;
		const callbacks: Array<() => void> = [];
		globalThis.setInterval = (((fn: () => void) => {
			callbacks.push(fn);
			return 0 as unknown as ReturnType<typeof setInterval>;
		}) as unknown) as typeof setInterval;
		try {
			phase = "a";
			storage.set("lh:notes-open-note:c_poll", JSON.stringify("Alpha/Note.md"));
			const pollHost = await mount(<NotesDrawer chatId="c_poll" onClose={() => {}} />);
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.equal(pollHost.querySelectorAll("[data-testid='notes-tree-note']").length, 1);
			assert.match(pollHost.querySelector("[data-testid='notes-tree-note']")?.textContent ?? "", /Note/);
			assert.match(pollHost.textContent ?? "", /Vault A text/);
			const homesBeforeSwitch = homeCalls;

			phase = "b";
			await act(async () => {
				for (const cb of callbacks) cb();
				await new Promise((r) => setTimeout(r, 30));
			});
			assert.equal(homeCalls > homesBeforeSwitch, true, "must re-fetch home when opaque vaultKey changes on same path");
			assert.match(pollHost.querySelector("[data-testid='notes-tree-note']")?.textContent ?? "", /NoteB/);
			assert.match(pollHost.textContent ?? "", /Vault B text/, "clean open note must reload from vault B even with identical hash");

			phase = "unknown";
			await act(async () => {
				for (const cb of callbacks) cb();
				await new Promise((r) => setTimeout(r, 30));
			});
			assert.equal(pollHost.querySelectorAll("[data-testid='notes-tree-note']").length, 0, "must clear old vault tree when vaultKey changes to null");
			assert.match(pollHost.querySelector("[data-testid='notes-unknown-pending']")?.textContent ?? "", /2 saved offline edits/);
		} finally {
			globalThis.setInterval = origSetInterval;
			Object.defineProperty(document, "visibilityState", { configurable: true, value: prevVisibility });
		}
	});

	it("forwards optional opaque vaultKey (string, null, or omitted) on all notes API mutations", async () => {
		const api = await import("../components/notes/notes-api.ts");
		const keyA = "a".repeat(24);
		const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			calls.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
			if (url.startsWith("/api/notes/file")) return Response.json({ hash: "h2", pending: false, vaultKey: keyA });
			if (url.startsWith("/api/notes/attachment")) return Response.json({ name: "img.png", embed: "![[img.png]]" });
			if (url.startsWith("/api/chats/")) return Response.json({ homeFolder: "Alpha" });
			return Response.json({ ok: true, path: "Alpha/X.md", opId: "op1", children: [], status: { configured: true } });
		}) as typeof fetch;

		const fakeFile = new File([new Uint8Array([1, 2, 3])], "x.png", { type: "image/png" });
		const checkVariants = async (label: string, invoke: (k?: string | null) => Promise<unknown>) => {
			calls.length = 0;
			await invoke(keyA);
			await invoke(null);
			await invoke(undefined);
			assert.equal(calls.length, 3, label);
			assert.equal(calls[0]!.body.vaultKey, keyA, `${label} string`);
			assert.equal(Object.hasOwn(calls[1]!.body, "vaultKey"), true, `${label} null present`);
			assert.equal(calls[1]!.body.vaultKey, null, `${label} null value`);
			assert.equal(Object.hasOwn(calls[2]!.body, "vaultKey"), false, `${label} undefined omitted`);
		};

		await checkVariants("saveNote", (k) => api.saveNote("A.md", "body", "h1", "c1", k));
		await checkVariants("uploadImage", (k) => api.uploadImage("A.md", fakeFile, k));
		await checkVariants("folderContents", (k) => api.folderContents("Alpha", k));
		await checkVariants("deleteItem", (k) => api.deleteItem("Alpha/A.md", k));
		await checkVariants("createNote", (k) => api.createNote("Alpha", "Title", "c1", k));
		await checkVariants("createFolder", (k) => api.createFolder("", "Beta", k));
		await checkVariants("moveItem", (k) => api.moveItem("Alpha/A.md", "Beta", k));
		await checkVariants("splitNote", (k) => api.splitNote("Alpha/A.md", [{ index: 0, title: "Part" }], "c1", k));
		await checkVariants("mergeNote", (k) => api.mergeNote("Alpha/Child.md", k));
		await checkVariants("extractSelection", (k) => api.extractSelection("Alpha/A.md", 0, 5, "Bit", "c1", k));
		await checkVariants("undoNotes", (k) => api.undoNotes("op_1", k));
		await checkVariants("setHomeFolder", (k) => api.setHomeFolder("c1", "Alpha", k));

		calls.length = 0;
		await api.chooseVault("/vault");
		assert.equal(calls.length, 1);
		assert.equal(Object.hasOwn(calls[0]!.body, "vaultKey"), false);
	});

	it("invalidates stale new-note form, dialogs, selection, home, and late responses across vault and chat switches", async () => {
		const keyA = "a".repeat(24);
		const keyB = "b".repeat(24);
		const deferred = <T,>() => {
			let resolve!: (v: T) => void;
			const promise = new Promise<T>((r) => { resolve = r; });
			return { promise, resolve };
		};

		let phase: "a" | "b" = "a";
		let homeADeferred: ReturnType<typeof deferred<Response>> | null = null;
		let homeBDeferred: ReturnType<typeof deferred<Response>> | null = null;
		let contentsDeferred: ReturnType<typeof deferred<Response>> | null = null;
		const postCalls: Array<Record<string, unknown>> = [];
		const putHomeCalls: Array<Record<string, unknown>> = [];
		let rejectCreateAsVaultChanged = false;
		let rejectDeleteAsVaultChanged = false;
		let lateCreateDeferred: ReturnType<typeof deferred<Response>> | null = null;

		const treeFor = (p: "a" | "b"): NotesTree => ({
			status: {
				configured: true,
				vaultPath: "/shared/vault",
				vaultName: "shared",
				vaultKey: p === "a" ? keyA : keyB,
				available: true,
				pending: 0,
				attachmentFolder: "LearnHarness/attachments",
			},
			folders: p === "a" ? ["PrivateA"] : ["Beta"],
			notes: p === "a" ? [makeNote("PrivateA/Doc.md", [])] : [makeNote("Beta/NoteB.md", [])],
			backlinks: {},
		});

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/chats/") && init?.method === "PUT") {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				putHomeCalls.push(body);
				return Response.json({ homeFolder: body.homeFolder });
			}
			if (url.startsWith("/api/chats/")) {
				if (url.includes("chat_late_a") && homeADeferred) return homeADeferred.promise;
				if (url.includes("chat_b")) return Response.json({ homeFolder: "Beta" });
				if (phase === "b" && homeBDeferred) return homeBDeferred.promise;
				return Response.json({ homeFolder: phase === "a" ? "PrivateA" : "Beta" });
			}
			if (url.startsWith("/api/notes/file")) {
				if (url.includes("Doc.md") && phase === "a") {
					return Response.json({
						path: "PrivateA/Doc.md",
						body: "Vault A doc text\n",
						hash: "h1",
						pending: false,
						sessions: [],
						parent: null,
						vaultKey: keyA,
					});
				}
				return Response.json({ error: "Not found" }, { status: 404 });
			}
			if (url.startsWith("/api/notes") && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				postCalls.push(body);
				if (body.action === "contents" && contentsDeferred) return contentsDeferred.promise;
				if (body.action === "create") {
					if (rejectCreateAsVaultChanged) {
						rejectCreateAsVaultChanged = false;
						return Response.json({ error: "Your vault changed.", vaultChanged: true }, { status: 409 });
					}
					if (lateCreateDeferred) return lateCreateDeferred.promise;
					return Response.json({ path: `${String(body.folder)}/${String(body.title)}.md` });
				}
				if (body.action === "folder") return Response.json({ path: String(body.name) });
				if (body.action === "move") return Response.json({ path: `${String(body.to)}/Doc.md` });
				if (body.action === "delete") {
					if (rejectDeleteAsVaultChanged) {
						rejectDeleteAsVaultChanged = false;
						return Response.json({ error: "Your vault changed.", vaultChanged: true }, { status: 409 });
					}
					return Response.json({ path: String(body.path) });
				}
				return Response.json({ ok: true });
			}
			if (url.startsWith("/api/notes")) return Response.json(treeFor(phase));
			return new Response("{}", { status: 404 });
		}) as typeof fetch;

		const prevVisibility = document.visibilityState;
		Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
		const origSetInterval = globalThis.setInterval;
		const callbacks: Array<() => void> = [];
		globalThis.setInterval = (((fn: () => void) => {
			callbacks.push(fn);
			return 0 as unknown as ReturnType<typeof setInterval>;
		}) as unknown) as typeof setInterval;

		try {
			// 1. Vault switch A -> B closes stale New note form & New folder dialog, clears A's home/title, and updates untouched B form when B's home resolves.
			storage.set("lh:notes-mode", JSON.stringify("read"));
			storage.set("lh:notes-expanded", JSON.stringify(["PrivateA", "Beta"]));
			storage.set("lh:notes-open-note:c_switch", JSON.stringify("PrivateA/Doc.md"));
			const host = await mount(<NotesDrawer chatId="c_switch" onClose={() => {}} />);
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.match(host.textContent ?? "", /Vault A doc text/);

			// Open New note in Vault A and type a private title.
			const clickButton = async (container: Element, match: (b: HTMLButtonElement) => boolean) => {
				const btn = [...container.querySelectorAll("button")].find(match);
				assert.ok(btn, "expected button to exist");
				// Linkedom's bare click omits the coordinates used by the row menu.
				const event = new dom.window.Event("click", { bubbles: true, cancelable: true });
				await act(async () => { btn.dispatchEvent(Object.assign(event, { clientX: 40, clientY: 120 })); });
			};
			await clickButton(host, (b) => (b.textContent ?? "").includes("New note"));
			assert.match(host.textContent ?? "", /PrivateA\/ \(session home\)/);
			await typeInput(host.querySelector("input[placeholder='Note name']")!, "Secret A Title");

			// Trigger tree poll switching to Vault B while B's home folder fetch is still pending.
			phase = "b";
			homeBDeferred = deferred<Response>();
			await act(async () => {
				for (const cb of callbacks) cb();
				await new Promise((r) => setTimeout(r, 30));
			});
			assert.equal(host.querySelector("input[placeholder='Note name']"), null, "stale New note box must close on vault switch");
			assert.doesNotMatch(host.textContent ?? "", /Secret A Title/);
			assert.doesNotMatch(host.textContent ?? "", /PrivateA\/ \(session home\)/);

			// Open New note in B before B's home resolves: shows Choose a folder…, then updates once B's home resolves.
			await clickButton(host, (b) => (b.textContent ?? "").includes("New note"));
			assert.match(host.textContent ?? "", /Choose a folder/);
			await act(async () => {
				homeBDeferred!.resolve(Response.json({ homeFolder: "Beta" }));
				await new Promise((r) => setTimeout(r, 30));
			});
			homeBDeferred = null;
			assert.match(host.textContent ?? "", /Beta\/ \(session home\)/);
			await typeInput(host.querySelector("input[placeholder='Note name']")!, "Beta Note");
			await clickButton(host, (b) => b.textContent === "Create");
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			const createB = postCalls.find((c) => c.action === "create");
			assert.deepEqual(createB, { action: "create", folder: "Beta", title: "Beta Note", chatId: "c_switch", vaultKey: keyB });

			// 2. Late folderContents response from A must not open Delete dialog in B; structural calls forward vaultKey; failed open-note delete preserves note.
			phase = "a";
			postCalls.length = 0;
			storage.set("lh:notes-mode", JSON.stringify("read"));
			storage.set("lh:notes-open-note:c_struct", JSON.stringify("PrivateA/Doc.md"));
			const structHost = await mount(<NotesDrawer chatId="c_struct" onClose={() => {}} />);
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.match(structHost.textContent ?? "", /Vault A doc text/);

			// Create folder dialog sends vaultKey A.
			await clickButton(structHost, (b) => b.getAttribute("aria-label") === "New folder");
			await typeInput(document.body.querySelector("input.lh-input")!, "SubA");
			await clickButton(document.body, (b) => b.textContent === "Create folder");
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.deepEqual(postCalls.find((c) => c.action === "folder"), { action: "folder", parent: "", name: "SubA", vaultKey: keyA });

			// Move dialog sends vaultKey A.
			await clickButton(structHost, (b) => b.getAttribute("aria-label") === "More actions for Doc");
			await clickButton(document.body, (b) => b.getAttribute("role") === "menuitem" && b.textContent === "Move to…");
			await clickButton(document.body, (b) => b.getAttribute("role") === "option" && (b.textContent ?? "").includes("top level"));
			await clickButton(document.body, (b) => b.textContent === "Move");
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.deepEqual(postCalls.find((c) => c.action === "move"), { action: "move", from: "PrivateA/Doc.md", to: "", vaultKey: keyA });

			// Open Delete on open note PrivateA/Doc.md; server rejects with 409 vaultChanged -> note must stay intact!
			rejectDeleteAsVaultChanged = true;
			await clickButton(structHost, (b) => b.getAttribute("aria-label") === "More actions for Doc");
			await clickButton(document.body, (b) => b.getAttribute("role") === "menuitem" && b.textContent === "Delete");
			await clickButton(document.body, (b) => b.textContent === "Delete" && b.getAttribute("role") !== "menuitem");
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.deepEqual(postCalls.find((c) => c.action === "delete"), { action: "delete", path: "PrivateA/Doc.md", vaultKey: keyA });
			assert.match(structHost.textContent ?? "", /Vault A doc text/, "open note must not be wiped when deleteItem fails with 409 vaultChanged");

			// Start folderContents for PrivateA, switch vault to B before it resolves -> Delete dialog must NOT appear.
			contentsDeferred = deferred<Response>();
			await clickButton(structHost, (b) => b.getAttribute("aria-label") === "More actions for PrivateA");
			await clickButton(document.body, (b) => b.getAttribute("role") === "menuitem" && b.textContent === "Delete");
			phase = "b";
			await act(async () => {
				for (const cb of callbacks) cb();
				await new Promise((r) => setTimeout(r, 30));
			});
			await act(async () => {
				contentsDeferred!.resolve(Response.json({ notes: 1, folders: 0, files: 0 }));
				await new Promise((r) => setTimeout(r, 30));
			});
			contentsDeferred = null;
			assert.equal(document.querySelector("[data-testid='notes-delete-title']"), null, "late folderContents response must not open Delete dialog in vault B");

			// 3. New note returning 409 vaultChanged closes the stale form and refreshes the tree.
			phase = "a";
			postCalls.length = 0;
			const create409Host = await mount(<NotesDrawer chatId="c_409" onClose={() => {}} />);
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			await clickButton(create409Host, (b) => (b.textContent ?? "").includes("New note"));
			await typeInput(create409Host.querySelector("input[placeholder='Note name']")!, "ShouldFail");
			rejectCreateAsVaultChanged = true;
			phase = "b";
			await clickButton(create409Host, (b) => b.textContent === "Create");
			await act(async () => new Promise((r) => setTimeout(r, 40)));
			assert.equal(create409Host.querySelector("input[placeholder='Note name']"), null, "409 vaultChanged must close stale New note form");
			assert.deepEqual(postCalls.find((c) => c.action === "create"), {
				action: "create",
				folder: "PrivateA",
				title: "ShouldFail",
				chatId: "c_409",
				vaultKey: keyA,
			});

			// 4. New note with unset home forwards vaultKey on createNote + setHomeFolder; late createNote after vault switch must not call setHomeFolder.
			phase = "a";
			postCalls.length = 0;
			putHomeCalls.length = 0;
			const lateHomeHost = document.createElement("div");
			document.body.appendChild(lateHomeHost);
			const lateRoot = createRoot(lateHomeHost);
			roots.push({ root: lateRoot, host: lateHomeHost });
			homeADeferred = deferred<Response>();
			await act(async () => lateRoot.render(<InteractionLayersProvider><NotesDrawer chatId="chat_late_a" onClose={() => {}} /></InteractionLayersProvider>));
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			await act(async () => {
				homeADeferred!.resolve(Response.json({ homeFolder: null }));
				await new Promise((r) => setTimeout(r, 25));
			});
			homeADeferred = null;
			const pickFolder = async (container: Element, value: string) => {
				const sel = container.querySelector("select[aria-label='Folder for the new note']") as HTMLSelectElement;
				const opt = [...sel.querySelectorAll("option")].find((o) => o.getAttribute("value") === value);
				assert.ok(opt);
				await act(async () => {
					for (const o of sel.querySelectorAll("option")) o.removeAttribute("selected");
					opt.setAttribute("selected", "");
					sel.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
				});
			};
			// 4a. Unset home forwards vaultKey on both createNote and setHomeFolder.
			await clickButton(lateHomeHost, (b) => (b.textContent ?? "").includes("New note"));
			await pickFolder(lateHomeHost, "PrivateA");
			await typeInput(lateHomeHost.querySelector("input[placeholder='Note name']")!, "HomeKeyNote");
			await clickButton(lateHomeHost, (b) => b.textContent === "Create");
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.deepEqual(putHomeCalls, [{ homeFolder: "PrivateA", vaultKey: keyA }]);

			// 4b. Late createNote response after vault switch must not call setHomeFolder on the new vault.
			postCalls.length = 0;
			putHomeCalls.length = 0;
			storage.set("lh:notes-mode", JSON.stringify("read"));
			homeADeferred = deferred<Response>();
			const lateSwitchHost = await mount(<NotesDrawer chatId="chat_late_a" onClose={() => {}} />);
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			await act(async () => {
				homeADeferred!.resolve(Response.json({ homeFolder: null }));
				await new Promise((r) => setTimeout(r, 25));
			});
			homeADeferred = null;
			await clickButton(lateSwitchHost, (b) => (b.textContent ?? "").includes("New note"));
			await pickFolder(lateSwitchHost, "PrivateA");
			await typeInput(lateSwitchHost.querySelector("input[placeholder='Note name']")!, "LateNote");
			lateCreateDeferred = deferred<Response>();
			await clickButton(lateSwitchHost, (b) => b.textContent === "Create");
			await act(async () => new Promise((r) => setTimeout(r, 20)));
			phase = "b";
			await act(async () => {
				for (const cb of callbacks) cb();
				await new Promise((r) => setTimeout(r, 30));
			});
			await act(async () => {
				lateCreateDeferred!.resolve(Response.json({ path: "PrivateA/LateNote.md" }));
				await new Promise((r) => setTimeout(r, 30));
			});
			lateCreateDeferred = null;
			assert.equal(putHomeCalls.length, 0, "late createNote response from A must not call setHomeFolder after switching to B");

			// 5. chatId prop change without remount closes stale New note form and ignores late home response from chat A.
			phase = "a";
			homeADeferred = deferred<Response>();
			await act(async () => lateRoot.render(<InteractionLayersProvider><NotesDrawer chatId="chat_late_a" onClose={() => {}} /></InteractionLayersProvider>));
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			await clickButton(lateHomeHost, (b) => (b.textContent ?? "").includes("New note"));
			await typeInput(lateHomeHost.querySelector("input[placeholder='Note name']")!, "Chat A Draft");
			await act(async () => lateRoot.render(<InteractionLayersProvider><NotesDrawer chatId="chat_b" onClose={() => {}} /></InteractionLayersProvider>));
			await act(async () => new Promise((r) => setTimeout(r, 30)));
			assert.equal(lateHomeHost.querySelector("input[placeholder='Note name']"), null, "chatId change must close stale New note box");
			assert.doesNotMatch(lateHomeHost.textContent ?? "", /Chat A Draft/);
			await act(async () => {
				homeADeferred!.resolve(Response.json({ homeFolder: "PrivateA" }));
				await new Promise((r) => setTimeout(r, 25));
			});
			homeADeferred = null;
			await clickButton(lateHomeHost, (b) => (b.textContent ?? "").includes("New note"));
			assert.match(lateHomeHost.textContent ?? "", /Beta\/ \(session home\)/);
			assert.doesNotMatch(lateHomeHost.textContent ?? "", /PrivateA\/ \(session home\)/);
		} finally {
			globalThis.setInterval = origSetInterval;
			Object.defineProperty(document, "visibilityState", { configurable: true, value: prevVisibility });
		}
	});
});

describe("NotesDrawer — staged responses, drag isolation, and live relink", () => {
	const savedProps: Array<[object, PropertyKey, PropertyDescriptor | undefined]> = [];
	const stubProp = (target: object, key: PropertyKey, value: unknown) => {
		savedProps.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
		Object.defineProperty(target, key, { configurable: true, writable: true, value });
	};
	before(() => {
		stubProp(document, "getSelection", () => null);
		stubProp(document, "hasFocus", () => false);
		stubProp(document, "visibilityState", "visible");
		stubProp(dom.window, "requestAnimationFrame", () => 1);
		stubProp(dom.window, "cancelAnimationFrame", () => {});
		stubProp(globalThis, "requestAnimationFrame", () => 1);
		stubProp(globalThis, "cancelAnimationFrame", () => {});
	});
	after(() => {
		for (const [target, key, desc] of savedProps.reverse()) {
			if (desc) Object.defineProperty(target, key, desc);
			else delete (target as Record<PropertyKey, unknown>)[key];
		}
		savedProps.length = 0;
	});

	const req = (url: string, init?: RequestInit) => new Request(`http://test.invalid${url}`, init);

	async function flushAsync() {
		for (let i = 0; i < 6; i++) {
			await act(async () => {
				await new Promise<void>((r) => setImmediate(r));
			});
		}
	}

	async function waitFor(predicate: () => boolean, label: string, timeoutMs = 2000) {
		const deadline = Date.now() + timeoutMs;
		while (!predicate()) {
			if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${label}`);
			await act(async () => {
				await new Promise<void>((r) => setImmediate(r));
			});
		}
	}

	async function clickButton(container: Element, label: string) {
		const btn = [...container.querySelectorAll("button")].find(
			(b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
		);
		assert.ok(btn, `button missing: ${label}`);
		await act(async () => btn.click());
	}

	function replaceEditorText(host: Element, text: string) {
		const content = host.querySelector(".cm-content");
		assert.ok(content, "expected CodeMirror editor content");
		const view = EditorView.findFromDOM(content as HTMLElement);
		assert.ok(view, "expected CodeMirror EditorView");
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
	}

	async function withSaveTimers(fn: (runSaveTimers: () => Promise<void>) => Promise<void>) {
		const realSetTimeout = globalThis.setTimeout;
		const realClearTimeout = globalThis.clearTimeout;
		const pending: Array<{ cb: () => void }> = [];
		globalThis.setTimeout = (((cb: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
			if (typeof delay === "number" && delay >= 500 && delay < 5000) {
				const entry = { cb: () => cb(...args) };
				pending.push(entry);
				return entry as unknown as ReturnType<typeof setTimeout>;
			}
			return realSetTimeout(cb, delay, ...args);
		}) as unknown) as typeof setTimeout;
		globalThis.clearTimeout = (((id: unknown) => {
			const i = pending.indexOf(id as { cb: () => void });
			if (i >= 0) pending.splice(i, 1);
			else realClearTimeout(id as ReturnType<typeof setTimeout>);
		}) as unknown) as typeof clearTimeout;
		try {
			await fn(async () => {
				for (const entry of pending.splice(0)) {
					await act(async () => {
						entry.cb();
					});
				}
			});
		} finally {
			globalThis.setTimeout = realSetTimeout;
			globalThis.clearTimeout = realClearTimeout;
		}
	}

	function dragStart(host: Element): () => void {
		const tree = host.querySelector('[role="tree"]');
		assert.ok(tree && tree.parentElement, "expected notes tree");
		const rows = [...tree.querySelectorAll("[data-drag-path]")];
		const row = tree.querySelector('[data-drag-path="Shared/Note.md"]');
		assert.ok(row, "expected Shared/Note.md row");
		const rect = (top: number, height: number): DOMRect =>
			({ top, bottom: top + height, left: 0, right: 350, width: 350, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
		tree.getBoundingClientRect = () => rect(0, 260);
		tree.parentElement.getBoundingClientRect = () => rect(0, 260);
		rows.forEach((r, i) => {
			r.getBoundingClientRect = () => rect(30 * i, 30);
		});
		const ptr = (el: Element | Document, kind: string, y: number) =>
			el.dispatchEvent(
				Object.assign(new dom.window.Event(kind, { bubbles: true }), {
					button: 0,
					pointerType: "mouse",
					clientX: 10,
					clientY: y,
					pointerId: 5,
				}),
			);
		ptr(row, "pointerdown", 30 * rows.indexOf(row) + 15);
		ptr(document, "pointermove", 2);
		return () => {
			ptr(document, "pointerup", 2);
		};
	}

	async function setupDoc(suffix: string) {
		const a = makeVault(`edit_A_${suffix}`);
		const b = makeVault(`edit_B_${suffix}`);
		const id = `topic_edit_${suffix}`;
		const chat = registerTopicChat(id, "u1", "Synthetic");
		writeOrg([makeTopicFolder(id, `Edit ${suffix}`, { u1: chat }, ["u1"])]);
		for (const [vault, body] of [
			[b, "Original B"],
			[a, "Original A"],
		] as const) {
			notesStore.setVault(vault);
			notesStore.create("Shared", "Note", chat);
			notesStore.save("Shared/Note.md", body, null, chat);
			noteHomeResponse(chat);
		}
		const p = "Shared/Note.md";
		storage.set("lh:notes-mode", JSON.stringify("edit"));
		storage.set(`lh:notes-open-note:${chat}`, JSON.stringify(p));
		storage.set("lh:notes-expanded", JSON.stringify(["Shared"]));

		const treePolls: Array<() => void> = [];
		const realSetInterval = globalThis.setInterval;
		globalThis.setInterval = (((fn: () => void, ms: number) => {
			if (ms === 4000) treePolls.push(fn);
			return 0 as unknown as ReturnType<typeof setInterval>;
		}) as unknown) as typeof setInterval;

		const control = {
			get: null as null | Promise<Response>,
			put: null as null | Promise<Response>,
			move: null as null | Promise<Response>,
		};
		const calls: string[] = [];
		let closeCalls = 0;

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) return noteHomeResponse(chat);
			if (url.startsWith("/api/notes/file")) {
				calls.push(init?.method ?? "GET");
				if (init?.method === "PUT") return control.put ?? noteSaveResponse(req(url, init));
				return control.get ?? noteReadResponse(req(url, init));
			}
			if (url === "/api/notes" && init?.method === "POST") {
				const response = await notesActionResponse(req(url, init));
				if (control.move && String(init.body ?? "").includes('"move"')) await control.move;
				return response;
			}
			if (url === "/api/notes") return notesTreeResponse();
			throw new Error(url);
		}) as typeof fetch;

		function Parent() {
			const [shown, setShown] = React.useState(true);
			return shown ? (
				<NotesDrawer
					chatId={chat}
					topicChatIds={[chat]}
					onClose={() => {
						closeCalls++;
						setShown(false);
					}}
				/>
			) : (
				<button type="button" onClick={() => setShown(true)}>
					Show notes
				</button>
			);
		}

		let host!: HTMLElement;
		try {
			host = await mount(<Parent />);
		} finally {
			globalThis.setInterval = realSetInterval;
		}
		await waitFor(() => /Original A/.test(host.textContent ?? ""), "initial note body");
		return {
			host,
			chat,
			control,
			p,
			a,
			b,
			calls,
			getCloseCalls: () => closeCalls,
			poll: async () => {
				await act(async () => {
					for (const fn of treePolls) fn();
				});
				await flushAsync();
			},
		};
	}

	it("ignores a home response from vault A when parallel first load resolves tree from vault B", async () => {
		const a = makeVault("home_A");
		const b = makeVault("home_B");
		const id = "topic_cross";
		const chat = registerTopicChat(id, "u1", "Synthetic");
		writeOrg([makeTopicFolder(id, "Cross", { u1: chat }, ["u1"])]);
		notesStore.setVault(a);
		const keyA = notesStore.vaultKey();
		assert.ok(keyA);
		notesStore.setHome(chat, "FolderFromA");

		const treeGate = Promise.withResolvers<Response>();
		let firstTree = true;
		let firstHome = true;
		let firstHomeHeader: string | null = null;
		let treeCalls = 0;
		let homeCalls = 0;
		const sends: Array<[unknown, boolean]> = [];
		storage.set("lh:notes-mode", JSON.stringify("read"));
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) {
				homeCalls++;
				const home = noteHomeResponse(chat);
				if (firstHome) {
					firstHome = false;
					firstHomeHeader = home.headers.get("X-LH-Vault-Key");
					notesStore.setVault(b);
					notesStore.setHome(chat, "FolderFromB");
					treeGate.resolve(notesTreeResponse());
				}
				return home;
			}
			if (url.startsWith("/api/notes/file")) return new Promise<Response>(() => {});
			if (url === "/api/notes" && init?.method === "POST") {
				const payload = JSON.parse(String(init.body)) as { folder?: unknown; vaultKey?: unknown };
				sends.push([payload.folder, payload.vaultKey === notesStore.vaultKey()]);
				return notesActionResponse(req(url, init));
			}
			if (url === "/api/notes") {
				treeCalls++;
				if (firstTree) {
					firstTree = false;
					return treeGate.promise;
				}
				return notesTreeResponse();
			}
			throw new Error(url);
		}) as typeof fetch;

		const host = await mount(<NotesDrawer chatId={chat} topicChatIds={[chat]} onClose={() => {}} />);
		await waitFor(() => {
			const btn = [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === "New note");
			return !!btn && !btn.disabled;
		}, "New note enabled after first load");
		await flushAsync();
		assert.ok(treeCalls >= 1 && homeCalls >= 1, "expected concurrent tree and home GETs on first load");
		assert.equal(firstHomeHeader, keyA);

		await clickButton(host, "New note");
		assert.doesNotMatch(host.textContent ?? "", /FolderFromA/);
		await typeInput(host.querySelector("input[placeholder='Note name']")!, "SyntheticTitle");
		await clickButton(host, "Create");
		await flushAsync();
		assert.equal(sends.some(([folder]) => folder === "FolderFromA"), false);
		assert.equal(sends.every(([, validKey]) => validKey), true);
		assert.equal(fs.existsSync(path.join(b, "LearnHarness", "FolderFromA", "SyntheticTitle.md")), false);
	});

	it("preserves edits typed while an automatic reload of a clean note is in flight", async () => {
		await withSaveTimers(async (runSaveTimers) => {
			const { host, control, p, b, calls, poll } = await setupDoc("reload");
			const gate = Promise.withResolvers<Response>();
			control.get = gate.promise;
			const getsBefore = calls.filter((c) => c === "GET").length;
			notesStore.setVault(b);
			await poll();
			await waitFor(() => calls.filter((c) => c === "GET").length > getsBefore, "automatic reload GET");
			assert.match(host.textContent ?? "", /Original A/);

			await act(async () => replaceEditorText(host, "new synthetic edit during B GET"));
			assert.match(host.textContent ?? "", /new synthetic edit during B GET/);
			await act(async () => gate.resolve(Response.json(notesStore.read(p))));
			await flushAsync();
			await runSaveTimers();
			await flushAsync();
			assert.match(host.textContent ?? "", /new synthetic edit during B GET/);
			assert.equal(notesStore.read(p).body, "Original B");
		});
	});

	it("prevents a drag started in vault A from moving a matching path in vault B", async () => {
		const { host, p, b, poll } = await setupDoc("drag");
		let end!: () => void;
		await act(async () => {
			end = dragStart(host);
		});
		assert.ok(host.querySelector("[data-dragging]"));
		notesStore.setVault(b);
		await poll();
		await act(async () => {
			end();
		});
		await flushAsync();
		assert.equal(fs.existsSync(path.join(b, "LearnHarness", p)), true);
		assert.equal(fs.existsSync(path.join(b, "LearnHarness", "Note.md")), false);
	});

	it("retains edits typed while moving the open note before the move response arrives", async () => {
		await withSaveTimers(async (runSaveTimers) => {
			const { host, control, a, p, calls } = await setupDoc("move");
			const gate = Promise.withResolvers<Response>();
			control.move = gate.promise;
			await act(async () => {
				dragStart(host)();
			});
			await waitFor(() => fs.existsSync(path.join(a, "LearnHarness", "Note.md")), "moved file on disk");
			await act(async () => replaceEditorText(host, "new synthetic edit after dropping"));
			assert.match(host.textContent ?? "", /new synthetic edit after dropping/);
			await runSaveTimers();
			assert.ok(!calls.includes("PUT"));
			await act(async () => gate.resolve(Response.json({})));
			await flushAsync();
			assert.match(host.textContent ?? "", /new synthetic edit after dropping/);
			assert.equal(notesStore.read("Note.md").body, "new synthetic edit after dropping");
			assert.ok(!fs.existsSync(path.join(a, "LearnHarness", p)));
		});
	});

	for (const movingInA of [true, false]) {
		it(`only moves a retained draft with its own note (move in vault ${movingInA ? "A" : "B"})`, async () => {
			await withSaveTimers(async () => {
				const { host, chat, control, a, b, p, poll } = await setupDoc(movingInA ? "same" : "other");
				const move = Promise.withResolvers<Response>();
				const load = Promise.withResolvers<Response>();
				control.move = move.promise;
				if (!movingInA) {
					// Even the same name and hash in A cannot identify the note moved in B.
					notesStore.create("", "Note", chat);
					notesStore.save("Note.md", "Original A", null, chat);
					assert.equal(notesStore.read("Note.md").hash, notesStore.read(p).hash);
					control.get = load.promise;
					notesStore.setVault(b);
					await poll();
				}
				await act(async () => { dragStart(host)(); });
				await waitFor(() => fs.existsSync(path.join(movingInA ? a : b, "LearnHarness", "Note.md")), "move");
				await act(async () => replaceEditorText(host, "edit from A"));
				if (movingInA) {
					notesStore.setVault(b);
					await poll();
				}
				await act(async () => move.resolve(Response.json({})));
				if (!movingInA) await act(async () => load.resolve(Response.json(notesStore.read("Note.md"))));
				assert.ok(host.querySelector('[data-testid="notes-vault-changed"]'));
				assert.equal(notesStore.read(movingInA ? p : "Note.md").body, "Original B");
				control.get = null;
				notesStore.setVault(a);
				await poll();
				await clickButton(host, "Close notes");
				assert.equal(notesStore.read(movingInA ? "Note.md" : p).body, "edit from A");
				if (movingInA) assert.ok(!fs.existsSync(path.join(a, "LearnHarness", p)));
				else assert.equal(notesStore.read("Note.md").body, "Original A");
			});
		});
	}

	it("keeps the unsaved body and a way to exit visible after disconnect", async () => {
		const { host, poll, getCloseCalls } = await setupDoc("disconnect");
		await act(async () => replaceEditorText(host, "uncommitted draft"));
		notesStore.clearVault();
		await poll();
		await clickButton(host, "Close notes");
		assert.equal(getCloseCalls(), 0);
		assert.match(host.querySelector('[data-testid="notes-disconnected-draft"]')!.textContent!, /uncommitted draft/);
		await clickButton(host, "Discard draft and close");
		assert.equal(getCloseCalls(), 1);
	});

	it("keeps the drawer open when closing with a mismatched unsaved draft", async () => {
		await withSaveTimers(async (runSaveTimers) => {
			const { host, control, p, b, calls, getCloseCalls, poll } = await setupDoc("close");
			const gate = Promise.withResolvers<Response>();
			control.put = gate.promise;
			await act(async () => replaceEditorText(host, "synthetic draft that is still dirty"));
			await runSaveTimers();
			await waitFor(() => calls.includes("PUT"), "delayed PUT request");
			notesStore.setVault(b);
			await poll();
			await act(async () => gate.resolve(Response.json({ vaultChanged: true, error: "Vault changed" }, { status: 409 })));
			await waitFor(() => !!host.querySelector('[data-testid="notes-vault-changed"]'), "vault-changed banner");

			await clickButton(host, "Close notes");
			assert.equal(getCloseCalls(), 0);
			assert.ok(host.querySelector('[data-testid="notes-drawer"]'));
			assert.ok(host.querySelector('[data-testid="notes-vault-changed"]'));
			assert.match(host.textContent ?? "", /synthetic draft that is still dirty/);
			assert.equal(notesStore.read(p).body, "Original B");
		});
	});

	it("preserves an explicit home when creating a note during a membership refresh", async () => {
		notesStore.setVault(makeVault("membership"));
		const chat = registerTopicChat("topic_unset", "first", "First");
		notesStore.createFolder("", "Other");
		notesStore.createFolder("", "Explicit");
		notesStore.setHome(chat, "Explicit");
		const delayed = Promise.withResolvers<Response>();
		let refresh = false;
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) {
				if (init?.method === "PUT") return noteSetHomeResponse(chat, req(url, init));
				return refresh ? delayed.promise : noteHomeResponse(chat);
			}
			if (url.startsWith("/api/notes/file")) return noteReadResponse(req(url, init));
			return init?.method === "POST" ? notesActionResponse(req(url, init)) : notesTreeResponse();
		};
		const drawer = (ids: string[]) => <NotesDrawer chatId={chat} topicChatIds={ids} onClose={() => {}} />;
		const host = await mount(drawer([chat]));
		await act(async () => host.querySelector<HTMLElement>('[data-drag-path="Other"]')!.click());
		await clickButton(host, "New note");
		await typeInput(host.querySelector("input[placeholder='Note name']")!, "Once");
		refresh = true;
		const previous = noteHomeResponse(chat);
		await act(async () => roots.at(-1)!.root.render(
			<InteractionLayersProvider>{drawer([chat, "second"])}</InteractionLayersProvider>,
		));
		await clickButton(host, "Create");
		await act(async () => delayed.resolve(previous));
		assert.ok(notesStore.tree().notes.some(note => note.path === "Other/Once.md"));
		assert.equal(notesStore.getHome(chat), "Explicit");
	});

	it("refreshes the home folder when live topicChatIds change while the drawer stays open", async () => {
		const vault = makeVault("lesson_switch");
		notesStore.setVault(vault);
		const chat = registerTopicChat("topic_previous", "u1", "Lesson");
		const peer = registerTopicChat("topic_new", "u2", "New Peer");
		const oldFolder = makeTopicFolder("topic_previous", "OldTopic", { u1: chat }, ["u1"]);
		const nextFolder = makeTopicFolder("topic_new", "NewTopic", { u1: chat, u2: peer }, ["u1", "u2"]);
		writeOrg([oldFolder]);

		let homeCalls = 0;
		const requests: unknown[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/chats/")) {
				homeCalls++;
				return noteHomeResponse(chat);
			}
			if (url.startsWith("/api/notes/file")) return new Promise<Response>(() => {});
			if (url === "/api/notes" && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as { folder?: unknown };
				requests.push(body.folder);
				return notesActionResponse(req(url, init));
			}
			if (url === "/api/notes") return notesTreeResponse();
			throw new Error(url);
		}) as typeof fetch;

		const treePolls: Array<() => void> = [];
		const realSetInterval = globalThis.setInterval;
		globalThis.setInterval = (((fn: () => void, ms: number) => {
			if (ms === 4000) treePolls.push(fn);
			return 0 as unknown as ReturnType<typeof setInterval>;
		}) as unknown) as typeof setInterval;
		let host!: HTMLElement;
		let root!: Root;
		try {
			host = await mount(<NotesDrawer chatId={chat} topicChatIds={readChatTopic(chat)?.linkedChatIds} onClose={() => {}} />);
			root = roots.at(-1)!.root;
		} finally {
			globalThis.setInterval = realSetInterval;
		}
		await flushAsync();
		assert.equal(notesStore.getHome(chat), "OldTopic");
		const initialIds = readChatTopic(chat)?.linkedChatIds;

		stores.chatStore.saveTopicLink?.(chat, { folderId: nextFolder.id, unitId: "u1", order: 1 });
		writeOrg([nextFolder]);
		assert.equal(ensureTopicNotesHome(notesStore, nextFolder, chat), "NewTopic");
		assert.notDeepEqual(readChatTopic(chat)?.linkedChatIds, initialIds);

		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<NotesDrawer chatId={chat} topicChatIds={readChatTopic(chat)?.linkedChatIds} onClose={() => {}} />
				</InteractionLayersProvider>,
			);
		});
		await act(async () => {
			for (const poll of treePolls) poll();
		});
		await flushAsync();
		await clickButton(host, "New note");
		await typeInput(host.querySelector("input[placeholder='Note name']")!, "AfterRelink");
		await clickButton(host, "Create");
		await flushAsync();
		assert.ok(homeCalls >= 2, "expected home folder re-fetch after topicChatIds changed");
		assert.deepEqual(requests, ["NewTopic"]);
	});
});
