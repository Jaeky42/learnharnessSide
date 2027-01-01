/**
 * FORK (multi-session topics): regression tests for Topic Notes:
 *   1) metadata-only folder listing and vault-bound pending edits (desktop, server,
 *      reconnection, legacy/unknown vault identity, symlink retarget, obsidian-sync vaultId),
 *   2) ownership-gated retargetHomes/forgetHomes on move/delete (holdsSession && !releasingSession),
 *   3) per-vault retention of explicit overrides (incl. root ""), explicit clears,
 *      auto defaults without writing synced session home files on reads, and synced replacements,
 *   4) live membership verification via resolveTopicEvidence (excluding stale, missing,
 *      practice, removed-unit, and conflicting records even via GET).
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { after, afterEach, describe, it } from "node:test";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { SourceFolder, SourceOrganization } from "../src/core/source-organization.ts";
import { createTree } from "../src/core/plan-tree.ts";
import { OB_VERSION } from "../src/core/obsidian-sync.ts";

const linkType = process.platform === "win32" ? "junction" : "dir";
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-notes-vaults-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
delete process.env.LH_SERVER_MODE;

// Abort before importing any store if a future static import captured a
// different data root before the scratch directory was selected.
const { PATHS } = await import("../config.ts");
assert.equal(PATHS.data, TMP_DATA);

const { EMPTY_OBSIDIAN_RECORD, obsidianSyncFiles } = await import("../src/store/obsidian-sync.ts");
const { notesStore, NotesError } = await import("../src/store/notes.ts");
const { notesActionResponse, noteHomeResponse, noteSetHomeResponse } = await import("../src/server/notes.ts");
const { ensureTopicNotesHome } = await import("../src/server/topic-notes.ts");
const { createObsidianSync } = await import("../src/server/obsidian-sync.ts");
const { stores } = await import("../src/server/stores.ts");

function makeDir(name: string): string {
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
	return {
		id,
		name,
		parentId: null,
		createdAt: "2026-12-01T00:00:00.000Z",
		topic: {
			tree: createTree(
				unitIds.map((uid) => ({ id: uid, title: `Unit ${uid}` })),
				unitIds.slice(1).map((uid, i) => ({ from: unitIds[i]!, to: uid })),
			),
			unitSessions,
			completedUnitIds: [],
			updatedAt: "2026-12-01T00:00:00.000Z",
		},
	};
}

function writeOrg(folders: SourceFolder[]): void {
	const org: SourceOrganization = { version: 1, folders, placements: {} };
	stores.sourceOrganizationStore.write(org);
}

function registerChat(folderId?: string, unitId?: string, title = "Lesson", kind?: "practice"): string {
	const chat = stores.chatStore.createChat(title, kind);
	if (folderId && unitId) {
		stores.chatStore.saveTopicLink?.(chat.id, { folderId, unitId, order: 1 });
	}
	return chat.id;
}

function syncedHomeFile(chatId: string): string {
	return path.join(TMP_DATA, "notes", "sessions", `${chatId}.json`);
}

function readSyncedHome(chatId: string): string | null | undefined {
	const file = syncedHomeFile(chatId);
	if (!fs.existsSync(file)) return undefined;
	const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as { homeFolder?: unknown };
	return typeof raw.homeFolder === "string" ? raw.homeFolder : null;
}

function withServerMode<T>(fn: () => T): T {
	const prev = process.env.LH_SERVER_MODE;
	process.env.LH_SERVER_MODE = "1";
	try {
		return fn();
	} finally {
		if (prev === undefined) delete process.env.LH_SERVER_MODE;
		else process.env.LH_SERVER_MODE = prev;
	}
}

async function withServerModeAsync<T>(fn: () => Promise<T>): Promise<T> {
	const prev = process.env.LH_SERVER_MODE;
	process.env.LH_SERVER_MODE = "1";
	try {
		return await fn();
	} finally {
		if (prev === undefined) delete process.env.LH_SERVER_MODE;
		else process.env.LH_SERVER_MODE = prev;
	}
}

const syncGlobals = globalThis as typeof globalThis & { __lhSyncEngine?: Record<string, unknown> };

afterEach(() => {
	delete syncGlobals.__lhSyncEngine;
	delete process.env.LH_SERVER_MODE;
});

after(() => {
	fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe("1) metadata-only folder listing & vault-bound pending edits", () => {
	it("does not flush Vault A pending edit into Vault B via listFolders or ensureTopicNotesHome, and flushes on return to Vault A", () => {
		const vaultA = makeDir("p1-vault-a");
		const vaultB = makeDir("p1-vault-b");
		const vaultAAway = path.join(TMP_ROOT, "p1-vault-a-away");

		// Seed Vault A and queue an offline pending edit.
		notesStore.setVault(vaultA);
		const createdA = notesStore.create("", "Shared", null);
		const baseA = notesStore.read(createdA.path);
		fs.renameSync(vaultA, vaultAAway);
		const savedOffline = notesStore.save("Shared.md", "pending from vault A\n", baseA.hash, null);
		assert.deepEqual(savedOffline, { ok: true, hash: baseA.hash, pending: true });
		assert.equal(notesStore.status().pending, 1);

		// Seed Vault B with an existing folder and a file at the same relative path.
		fs.mkdirSync(path.join(vaultB, "LearnHarness", "ExistingB"), { recursive: true });
		fs.writeFileSync(path.join(vaultB, "LearnHarness", "Shared.md"), "vault B original\n");
		notesStore.setVault(vaultB);

		assert.equal(notesStore.status().pending, 0);
		const listed = notesStore.listFolders();
		assert.deepEqual(listed.folders, ["ExistingB"]);
		assert.equal(listed.status.pending, 0);
		assert.equal(fs.readFileSync(path.join(vaultB, "LearnHarness", "Shared.md"), "utf-8"), "vault B original\n");

		// Resolving an automatic topic home uses listFolders() and never flushes pending edits.
		const chatId = registerChat("topic_p1", "u1", "P1 Chat");
		const folder = makeTopicFolder("topic_p1", "Topic P1", { u1: chatId }, ["u1"]);
		writeOrg([folder]);
		const read = fs.readFileSync;
		const pendingReads: string[] = [];
		try {
			fs.readFileSync = new Proxy(read, {
				apply(fn, receiver, args) {
					if (String(args[0]).startsWith(path.join(TMP_DATA, "notes", "pending") + path.sep)) pendingReads.push(String(args[0]));
					return Reflect.apply(fn, receiver, args);
				},
			});
			syncBuiltinESMExports();
			assert.equal(ensureTopicNotesHome(notesStore, folder, chatId), "Topic P1");
			assert.equal(noteHomeResponse(chatId).status, 200);
			assert.deepEqual(pendingReads, []);
		} finally {
			fs.readFileSync = read;
			syncBuiltinESMExports();
		}
		assert.equal(fs.readFileSync(path.join(vaultB, "LearnHarness", "Shared.md"), "utf-8"), "vault B original\n");

		// Even explicit tree(), read(), flushPending(), and remove() in Vault B keep Vault A's edit intact.
		assert.equal(notesStore.tree().status.pending, 0);
		assert.equal(notesStore.read("Shared.md").body, "vault B original\n");
		assert.equal(notesStore.flushPending(), 0);
		notesStore.remove("Shared.md");
		assert.equal(fs.existsSync(path.join(vaultB, "LearnHarness", "Shared.md")), false);

		// Returning to Vault A sees the pending edit and flushes it into Vault A only.
		fs.renameSync(vaultAAway, vaultA);
		notesStore.setVault(vaultA);
		assert.equal(notesStore.status().pending, 1);
		assert.equal(notesStore.flushPending(), 1);
		assert.equal(notesStore.status().pending, 0);
		assert.equal(fs.readFileSync(path.join(vaultA, "LearnHarness", "Shared.md"), "utf-8"), "pending from vault A\n");
	});

	it("fails safe for legacy pending edits without vaultKey and for server mode with unknown vault identity", () => {
		const vault = makeDir("p1-legacy-vault");
		notesStore.setVault(vault);
		fs.writeFileSync(path.join(vault, "LearnHarness", "Legacy.md"), "keep me\n");

		const pendingDir = path.join(TMP_DATA, "notes", "pending");
		fs.mkdirSync(pendingDir, { recursive: true });
		const legacyFile = path.join(pendingDir, "legacy-no-vault-key.json");
		fs.writeFileSync(
			legacyFile,
			JSON.stringify({ path: "Legacy.md", body: "MUST NOT FLUSH\n", baseHash: null, chatId: null, savedAt: "2026-12-01T00:00:00.000Z" }),
		);

		assert.equal(notesStore.status().pending, 0);
		assert.equal(notesStore.status().unknownPending, 1);
		assert.equal(notesStore.flushPending(), 0);
		assert.equal(notesStore.tree().notes.length, 1);
		assert.equal(fs.readFileSync(path.join(vault, "LearnHarness", "Legacy.md"), "utf-8"), "keep me\n");
		assert.equal(fs.existsSync(legacyFile), true);
		fs.rmSync(legacyFile, { force: true });

		// Server mode with vaultPath set and NO vaultId: identity is unknown -> fail safe.
		const unknownDir = makeDir("p1-server-unknown");
		const unknownAway = path.join(TMP_ROOT, "p1-server-unknown-away");
		withServerMode(() => {
			fs.writeFileSync(
				path.join(TMP_DATA, "notes", "settings.json"),
				JSON.stringify({ version: 1, vaultPath: unknownDir }),
			);
			assert.equal(notesStore.flushPending(), 0);
			assert.equal(notesStore.getHome("any_chat"), null);
			assert.throws(() => notesStore.setHome("any_chat", "Folder"), (e: unknown) => e instanceof NotesError && e.status === 503);
			fs.renameSync(unknownDir, unknownAway);
			assert.throws(() => notesStore.save("Note.md", "offline\n", null, null), (e: unknown) => e instanceof NotesError && e.status === 503);
			fs.renameSync(unknownAway, unknownDir);
		});
	});

	it("binds server-mode pending edits to remote vaultId even when the local path is reused", () => {
		const sharedDir = makeDir("p1-shared-server");
		const sharedAway = path.join(TMP_ROOT, "p1-shared-server-away");

		withServerMode(() => {
			notesStore.setVault(sharedDir, { vaultId: "srv-vault-a" });
			const created = notesStore.create("", "SrvNote", null);
			const loaded = notesStore.read(created.path);
			fs.renameSync(sharedDir, sharedAway);
			const queued = notesStore.save("SrvNote.md", "server A offline edit\n", loaded.hash, null);
			assert.equal(queued.ok && queued.pending, true);
			assert.equal(notesStore.status().pending, 1);

			// Restore the SAME directory path, now connected to remote vault B.
			fs.renameSync(sharedAway, sharedDir);
			fs.writeFileSync(path.join(sharedDir, "LearnHarness", "SrvNote.md"), "server B content\n");
			notesStore.setVault(sharedDir, { vaultId: "srv-vault-b" });
			assert.equal(notesStore.status().pending, 0);
			assert.equal(notesStore.flushPending(), 0);
			notesStore.tree();
			assert.equal(fs.readFileSync(path.join(sharedDir, "LearnHarness", "SrvNote.md"), "utf-8"), "server B content\n");

			// Reconnect remote vault A at the SAME directory path -> flushes safely as an offline copy without clobbering B's content.
			notesStore.setVault(sharedDir, { vaultId: "srv-vault-a" });
			assert.equal(notesStore.status().pending, 1);
			assert.equal(notesStore.flushPending(), 1);
			assert.equal(notesStore.status().pending, 0);
			assert.equal(fs.readFileSync(path.join(sharedDir, "LearnHarness", "SrvNote.md"), "utf-8"), "server B content\n");
			assert.equal(fs.readFileSync(path.join(sharedDir, "LearnHarness", "SrvNote (offline copy).md"), "utf-8"), "server A offline edit\n");
		});
	});

	it("prevents flushing pending edits across a retargeted desktop symlink and preserves stability while offline", () => {
		const realA = makeDir("p1-sym-a");
		const realB = makeDir("p1-sym-b");
		const link = path.join(TMP_ROOT, "p1-sym-link");
		fs.symlinkSync(realA, link, linkType);

		notesStore.setVault(link);
		const created = notesStore.create("", "Sym", null);
		const loaded = notesStore.read(created.path);
		fs.unlinkSync(link);
		const offline = notesStore.save("Sym.md", "from real A\n", loaded.hash, null);
		assert.equal(offline.ok && offline.pending, true);
		assert.equal(notesStore.status().pending, 1);

		// Retarget symlink to real B (online): must NOT flush real A's edit into real B.
		fs.writeFileSync(path.join(makeDir("p1-sym-b/LearnHarness"), "Sym.md"), "real B intact\n");
		fs.symlinkSync(realB, link, linkType);
		assert.equal(notesStore.status().pending, 0);
		assert.equal(notesStore.flushPending(), 0);
		assert.equal(fs.readFileSync(path.join(realB, "LearnHarness", "Sym.md"), "utf-8"), "real B intact\n");

		// Retarget back to real A: flushes cleanly.
		fs.unlinkSync(link);
		fs.symlinkSync(realA, link, linkType);
		assert.equal(notesStore.status().pending, 1);
		assert.equal(notesStore.flushPending(), 1);
		assert.equal(fs.readFileSync(path.join(realA, "LearnHarness", "Sym.md"), "utf-8"), "from real A\n");
	});

	it("updates verified identity on read B after symlink retarget so offline save after disconnect never flushes into A", () => {
		const realA = makeDir("p1-retarget-a");
		const realB = makeDir("p1-retarget-b");
		const link = path.join(TMP_ROOT, "p1-retarget-link");
		fs.symlinkSync(realA, link, linkType);

		notesStore.setVault(link);
		fs.writeFileSync(path.join(realA, "LearnHarness", "Shared.md"), "vault A original\n");
		const keyA = notesStore.status().vaultKey;
		assert.ok(keyA);

		// Retarget symlink -> B, read B (with identical file size/mtime edge case covered by cache clear).
		fs.mkdirSync(path.join(realB, "LearnHarness"), { recursive: true });
		fs.writeFileSync(path.join(realB, "LearnHarness", "Shared.md"), "vault B original\n");
		fs.unlinkSync(link);
		fs.symlinkSync(realB, link, linkType);
		const readB = notesStore.read("Shared.md");
		assert.equal(readB.body, "vault B original\n");
		assert.ok(readB.vaultKey && readB.vaultKey !== keyA);

		// Disconnect symlink, save B's edit offline, then restore symlink -> A.
		fs.unlinkSync(link);
		const savedOffline = notesStore.save("Shared.md", "edited while on B\n", readB.hash, null);
		assert.deepEqual(savedOffline, { ok: true, hash: readB.hash, pending: true });

		fs.symlinkSync(realA, link, linkType);
		assert.equal(notesStore.status().pending, 0);
		assert.equal(notesStore.flushPending(), 0);
		assert.equal(fs.readFileSync(path.join(realA, "LearnHarness", "Shared.md"), "utf-8"), "vault A original\n");

		// Retarget back to B: B's offline edit is waiting and flushes into B only.
		fs.unlinkSync(link);
		fs.symlinkSync(realB, link, linkType);
		assert.equal(notesStore.status().pending, 1);
		assert.equal(notesStore.flushPending(), 1);
		assert.equal(fs.readFileSync(path.join(realB, "LearnHarness", "Shared.md"), "utf-8"), "edited while on B\n");
		assert.equal(fs.readFileSync(path.join(realA, "LearnHarness", "Shared.md"), "utf-8"), "vault A original\n");
	});

	it("returns opaque vaultKey on status/read and rejects stale saves and attachments when remote vault changes", async () => {
		const { noteReadResponse, noteSaveResponse, noteAttachmentResponse } = await import("../src/server/notes.ts");
		const sharedDir = makeDir("p2-opaque-shared");
		const sharedAway = path.join(TMP_ROOT, "p2-opaque-shared-away");
		const pngBase64 = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");

		await withServerModeAsync(async () => {
			notesStore.setVault(sharedDir, { vaultId: "secret-remote-id-alpha" });
			const stA = notesStore.status();
			assert.match(stA.vaultKey ?? "", /^[0-9a-f]{24}$/);
			assert.doesNotMatch(stA.vaultKey ?? "", /secret-remote-id-alpha|p2-opaque-shared/);

			notesStore.create("", "SharedDoc", null);
			const readResA = noteReadResponse(new Request("http://lh/api/notes/file?path=SharedDoc.md"));
			assert.equal(readResA.status, 200);
			const docA = (await readResA.json()) as { body: string; hash: string; vaultKey: string };
			assert.equal(docA.vaultKey, stA.vaultKey);

			// Remote vault switches from A -> B reusing the exact same directory path.
			notesStore.setVault(sharedDir, { vaultId: "secret-remote-id-beta" });
			const stB = notesStore.status();
			assert.match(stB.vaultKey ?? "", /^[0-9a-f]{24}$/);
			assert.notEqual(stB.vaultKey, stA.vaultKey);
			assert.doesNotMatch(stB.vaultKey ?? "", /secret-remote-id-beta|p2-opaque-shared/);
			fs.writeFileSync(path.join(sharedDir, "LearnHarness", "SharedDoc.md"), "vault B untouched\n");

			// Stale save carrying A's vaultKey is rejected before writing B (existing note and new note).
			const staleSave = await noteSaveResponse(
				new Request("http://lh/api/notes/file", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ path: "SharedDoc.md", body: "stale A edit\n", baseHash: docA.hash, chatId: null, vaultKey: docA.vaultKey }),
				}),
			);
			assert.equal(staleSave.status, 409);
			const staleBody = (await staleSave.json()) as { vaultChanged?: boolean; vaultKey?: string };
			assert.equal(staleBody.vaultChanged, true);
			assert.equal(staleBody.vaultKey, stB.vaultKey);
			assert.equal(fs.readFileSync(path.join(sharedDir, "LearnHarness", "SharedDoc.md"), "utf-8"), "vault B untouched\n");

			const staleNew = await noteSaveResponse(
				new Request("http://lh/api/notes/file", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ path: "OnlyInA.md", body: "must not create in B\n", baseHash: null, chatId: null, vaultKey: docA.vaultKey }),
				}),
			);
			assert.equal(staleNew.status, 409);
			assert.equal(fs.existsSync(path.join(sharedDir, "LearnHarness", "OnlyInA.md")), false);

			// Stale save while directory is offline MUST NOT queue into B's pending edits.
			fs.renameSync(sharedDir, sharedAway);
			const staleOffline = await noteSaveResponse(
				new Request("http://lh/api/notes/file", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ path: "SharedDoc.md", body: "must not queue\n", baseHash: docA.hash, chatId: null, vaultKey: docA.vaultKey }),
				}),
			);
			assert.equal(staleOffline.status, 409);
			assert.equal(notesStore.status().pending, 0);
			fs.renameSync(sharedAway, sharedDir);

			// Stale attachment upload carrying A's vaultKey is rejected before writing into B.
			const staleAttach = await noteAttachmentResponse(
				new Request("http://lh/api/notes/attachment", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ notePath: "SharedDoc.md", ext: "png", data: pngBase64, vaultKey: docA.vaultKey }),
				}),
			);
			assert.equal(staleAttach.status, 409);
			assert.equal(fs.existsSync(path.join(sharedDir, "LearnHarness", "attachments")), false);

			// Invalid vaultKey type returns 400; legacy caller omitting vaultKey still succeeds.
			const badKey = await noteSaveResponse(
				new Request("http://lh/api/notes/file", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ path: "SharedDoc.md", body: "x\n", baseHash: null, chatId: null, vaultKey: 123 }),
				}),
			);
			assert.equal(badKey.status, 400);

			const legacyOk = await noteSaveResponse(
				new Request("http://lh/api/notes/file", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ path: "SharedDoc.md", body: "legacy caller ok\n", baseHash: null, chatId: null }),
				}),
			);
			assert.equal(legacyOk.status, 200);
			assert.equal(fs.readFileSync(path.join(sharedDir, "LearnHarness", "SharedDoc.md"), "utf-8"), "legacy caller ok\n");
		});
	});

	it("safely binds pre-change desktop pending edits only before first switch, preserving uncertain entries", () => {
		const pendingDir = path.join(TMP_DATA, "notes", "pending");
		const settingsFile = path.join(TMP_DATA, "notes", "settings.json");

		// Clean pending dir and topic/session bookkeeping for deterministic upgrade assertions.
		fs.rmSync(pendingDir, { recursive: true, force: true });
		fs.rmSync(path.join(TMP_DATA, "notes", "session-vaults.json"), { force: true });
		fs.rmSync(path.join(TMP_DATA, "notes", "topics"), { recursive: true, force: true });

		// Case A: pre-change desktop config + online vault -> binds safely and flushes into vaultA.
		const preA = makeDir("p5-pre-a");
		fs.mkdirSync(path.join(preA, "LearnHarness"), { recursive: true });
		fs.writeFileSync(path.join(preA, "LearnHarness", "PreA.md"), "old A\n");
		fs.mkdirSync(pendingDir, { recursive: true });
		fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, vaultPath: preA }));
		const unkeyedA = path.join(pendingDir, "legacy-a.json");
		fs.writeFileSync(
			unkeyedA,
			JSON.stringify({ path: "PreA.md", body: "pre-change edit A\n", baseHash: null, chatId: null, savedAt: "2026-12-01T00:00:00.000Z" }),
		);
		assert.equal(notesStore.status().pending, 1);
		assert.equal(notesStore.status().unknownPending, undefined);
		assert.equal(notesStore.flushPending(), 1);
		assert.equal(fs.readFileSync(path.join(preA, "LearnHarness", "PreA.md"), "utf-8"), "pre-change edit A\n");
		assert.equal(fs.existsSync(unkeyedA), false);

		// Case B: pre-change desktop config, first call is setVault(vaultB) -> binds to vaultA, NEVER moves into vaultB.
		const preB = makeDir("p5-pre-b");
		fs.mkdirSync(path.join(preB, "LearnHarness"), { recursive: true });
		fs.writeFileSync(path.join(preB, "LearnHarness", "Switch.md"), "vault B intact\n");
		fs.rmSync(path.join(TMP_DATA, "notes", "session-vaults.json"), { force: true });
		fs.rmSync(path.join(TMP_DATA, "notes", "topics"), { recursive: true, force: true });
		fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, vaultPath: preA }));
		fs.writeFileSync(
			path.join(pendingDir, "legacy-switch.json"),
			JSON.stringify({ path: "Switch.md", body: "belongs to preA\n", baseHash: null, chatId: null, savedAt: "2026-12-01T00:00:00.000Z" }),
		);
		notesStore.setVault(preB);
		assert.equal(notesStore.status().pending, 0);
		assert.equal(notesStore.status().unknownPending, undefined);
		assert.equal(notesStore.flushPending(), 0);
		assert.equal(fs.readFileSync(path.join(preB, "LearnHarness", "Switch.md"), "utf-8"), "vault B intact\n");
		notesStore.setVault(preA);
		assert.equal(notesStore.status().pending, 1);
		assert.equal(notesStore.flushPending(), 1);
		assert.equal(fs.readFileSync(path.join(preA, "LearnHarness", "Switch.md"), "utf-8"), "belongs to preA\n");

		// Case C: pre-change desktop config with prior vault OFFLINE on first switch -> preserve unkeyed on disk and warn.
		const preOffline = path.join(TMP_ROOT, "p5-pre-offline-missing");
		fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, vaultPath: preOffline }));
		const uncertainOffline = path.join(pendingDir, "legacy-offline-uncertain.json");
		fs.writeFileSync(
			uncertainOffline,
			JSON.stringify({ path: "Uncertain.md", body: "must stay preserved\n", baseHash: null, chatId: null, savedAt: "2026-12-01T00:00:00.000Z" }),
		);
		notesStore.setVault(preB);
		assert.equal(notesStore.status().pending, 0);
		assert.equal(notesStore.status().unknownPending, 1);
		assert.equal(notesStore.flushPending(), 0);
		assert.equal(fs.existsSync(uncertainOffline), true);
		assert.equal(fs.existsSync(path.join(preB, "LearnHarness", "Uncertain.md")), false);
		fs.rmSync(uncertainOffline, { force: true });

		// Case D: pre-change desktop config with conflicting vault key already in session-vaults.json -> preserve unkeyed on disk.
		fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, vaultPath: preA }));
		fs.writeFileSync(
			path.join(TMP_DATA, "notes", "session-vaults.json"),
			JSON.stringify({ version: 1, sessions: { chat_other: { vaultKey: "v_0000000000000000", lastSyncedHome: "X" } } }),
		);
		const uncertainConflict = path.join(pendingDir, "legacy-conflict-uncertain.json");
		fs.writeFileSync(
			uncertainConflict,
			JSON.stringify({ path: "Conflict.md", body: "must stay uncertain\n", baseHash: null, chatId: null, savedAt: "2026-12-01T00:00:00.000Z" }),
		);
		assert.equal(notesStore.status().pending, 0);
		assert.equal(notesStore.status().unknownPending, 1);
		assert.equal(notesStore.flushPending(), 0);
		assert.equal(fs.existsSync(uncertainConflict), true);
		assert.equal(fs.existsSync(path.join(preA, "LearnHarness", "Conflict.md")), false);
		fs.rmSync(uncertainConflict, { force: true });
		fs.rmSync(path.join(TMP_DATA, "notes", "session-vaults.json"), { force: true });
	});

	it("never infers the origin of an unkeyed edit through a retargeted parent symlink", () => {
		const dir = makeDir("legacy-link");
		const a = makeDir("legacy-link/a/vault");
		const b = makeDir("legacy-link/b/vault");
		const link = path.join(dir, "current");
		fs.symlinkSync(path.dirname(a), link, linkType);
		const notes = path.join(TMP_DATA, "notes");
		fs.mkdirSync(path.join(notes, "pending"), { recursive: true });
		const draft = path.join(notes, "pending", "private-legacy.json");
		fs.writeFileSync(path.join(notes, "settings.json"), JSON.stringify({ version: 1, vaultPath: path.join(link, "vault") }));
		fs.writeFileSync(draft, JSON.stringify({ path: "Old.md", body: "draft from A", baseHash: null }));
		fs.unlinkSync(link);
		fs.symlinkSync(path.dirname(b), link, linkType);
		const chat = registerChat("topic_legacy", "u1");
		writeOrg([makeTopicFolder("topic_legacy", "Start", { u1: chat }, ["u1"])]);
		assert.equal(noteHomeResponse(chat).status, 200);
		assert.equal(notesStore.flushPending(), 0);
		assert.ok(notesStore.status().unknownPending);
		assert.ok(fs.existsSync(draft));
		assert.equal(fs.existsSync(path.join(b, "LearnHarness", "Old.md")), false);
		fs.rmSync(draft);
	});

	it("rejects a stale new-note form, folder, home and undo after a vault switch", async () => {
		const a = makeDir("stale-actions-a");
		const b = makeDir("stale-actions-b");
		const chatId = registerChat();
		const { vaultKey } = notesStore.setVault(a);
		notesStore.create("", "One", null);
		notesStore.save("One.md", "Save this. Other text.", null, null);
		const { opId } = notesStore.extract("One.md", 0, 9, "Two", null);
		notesStore.setVault(b);
		const request = (body: object) => new Request("http://test/api/notes", { method: "POST", body: JSON.stringify({ ...body, vaultKey }) });
		for (const res of [
			await notesActionResponse(request({ action: "create", folder: "Private", title: "Title", chatId })),
			await notesActionResponse(request({ action: "folder", name: "Private" })),
			await noteSetHomeResponse(chatId, request({ homeFolder: "Private" })),
		]) {
			assert.equal(res.status, 409);
			assert.equal((await res.json()).vaultChanged, true);
		}
		assert.throws(() => notesStore.undo(opId), /another vault/);
		assert.equal(notesStore.getHome(chatId), null);
		assert.deepEqual(fs.readdirSync(path.join(b, "LearnHarness")), []);
		notesStore.setVault(a);
		assert.equal(notesStore.undo(opId).ok, true);
	});

	it("creates zero folders, metadata, or flushes when server mode has no vaultId across three GETs", async () => {
		const emptyVaultDir = makeDir("p6-server-no-id");
		const pendingDir = path.join(TMP_DATA, "notes", "pending");
		const topicsDir = path.join(TMP_DATA, "notes", "topics");
		const sessionsDir = path.join(TMP_DATA, "notes", "sessions");
		const sessionVaultsFile = path.join(TMP_DATA, "notes", "session-vaults.json");
		fs.rmSync(topicsDir, { recursive: true, force: true });
		fs.rmSync(sessionsDir, { recursive: true, force: true });
		fs.rmSync(sessionVaultsFile, { force: true });
		fs.rmSync(pendingDir, { recursive: true, force: true });
		fs.mkdirSync(pendingDir, { recursive: true });
		const pendingPath = path.join(pendingDir, "srv-no-id-pending.json");
		fs.writeFileSync(
			pendingPath,
			JSON.stringify({ path: "NoFlush.md", body: "must not flush\n", baseHash: null, chatId: null, savedAt: "2026-12-01T00:00:00.000Z" }),
		);

		const c1 = registerChat("topic_p6_1", "u1", "P6 1");
		const c2 = registerChat("topic_p6_2", "u1", "P6 2");
		const c3 = registerChat("topic_p6_3", "u1", "P6 3");
		writeOrg([
			makeTopicFolder("topic_p6_1", "Topic One", { u1: c1 }, ["u1"]),
			makeTopicFolder("topic_p6_2", "Topic Two", { u1: c2 }, ["u1"]),
			makeTopicFolder("topic_p6_3", "Topic Three", { u1: c3 }, ["u1"]),
		]);

		await withServerModeAsync(async () => {
			fs.writeFileSync(path.join(TMP_DATA, "notes", "settings.json"), JSON.stringify({ version: 1, vaultPath: emptyVaultDir }));

			assert.deepEqual(await noteHomeResponse(c1).json(), { homeFolder: null });
			assert.deepEqual(await noteHomeResponse(c2).json(), { homeFolder: null });
			assert.deepEqual(await noteHomeResponse(c3).json(), { homeFolder: null });

			const st = notesStore.status();
			assert.equal(st.configured, true);
			assert.equal(st.available, false);
			assert.equal(st.vaultKey, null);
			assert.equal(st.pending, 0);
			assert.equal(st.unknownPending, 1);

			assert.deepEqual(notesStore.tree().folders, []);
			assert.deepEqual(notesStore.listFolders().folders, []);
			assert.equal(notesStore.flushPending(), 0);
			assert.throws(() => notesStore.setVault(emptyVaultDir), (e: unknown) => e instanceof NotesError && e.status === 503);

			// Zero folders created (not even LearnHarness/), zero metadata written, pending untouched.
			assert.deepEqual(fs.readdirSync(emptyVaultDir), []);
			assert.equal(fs.existsSync(topicsDir), false);
			assert.equal(fs.existsSync(sessionsDir), false);
			assert.equal(fs.existsSync(sessionVaultsFile), false);
			assert.equal(fs.existsSync(pendingPath), true);
		});
		fs.rmSync(pendingPath, { force: true });
	});

	it("obsidian-sync passes the remote vaultId to notes.setVault on boot", async () => {
		const vaultDir = makeDir("p1-ob-vault");
		const cfgDir = makeDir("p1-ob-cfg");
		const calls: Array<{ dir: string; vaultId?: string }> = [];

		function fakeSpawn(_binary: string, args: string[]): ChildProcessWithoutNullStreams {
			const proc = new EventEmitter() as ChildProcessWithoutNullStreams;
			const stdout = new PassThrough();
			const stderr = new PassThrough();
			const stdin = new PassThrough();
			Object.assign(proc, { stdout, stderr, stdin, kill: () => { proc.emit("close", 0); return true; } });
			queueMicrotask(() => {
				if (args[0] === "--version") stdout.end(`${OB_VERSION}\n`);
				else if (args[0] === "sync-list-local") stdout.end(JSON.stringify({ vaults: [{ path: vaultDir }] }));
				else if (args[0] === "sync-status") stdout.end(JSON.stringify({ vaultId: "remote-id-123", vaultName: "My Remote", excludedFolders: [] }));
				else if (args[0] === "sync") return;
				else stdout.end("");
				if (args[0] !== "sync") proc.emit("close", 0);
			});
			return proc;
		}

		const manager = createObsidianSync({
			binary: () => "/fake/ob",
			spawn: fakeSpawn,
			vaultDir,
			configDir: cfgDir,
			files: {
				...obsidianSyncFiles,
				hasToken: () => false,
				readRecord: () => ({ ...EMPTY_OBSIDIAN_RECORD }),
				writeRecord: () => {},
			},
			notes: {
				setVault: (dir, vaultId) => { calls.push({ dir, vaultId }); },
				clearVault: () => { calls.push({ dir: "<clear>" }); },
			},
			now: () => 1_700_000_000_000,
			log: () => {},
			timing: { restartBaseMs: 50, restartMaxMs: 100, scanMs: 60_000, commandMs: 5000, stopMs: 500, installPollMs: 60_000, lockMs: 50, offlineGraceMs: 500 },
		});
		try {
			await manager.boot();
			assert.deepEqual(calls, [{ dir: vaultDir, vaultId: "remote-id-123" }]);
		} finally {
			await manager.shutdown();
		}
	});
});

describe("2) ownership-gated retargetHomes & forgetHomes on move/delete", () => {
	it("never writes/removes synced session files for non-owned or releasing sessions, while updating local bookkeeping independently", async () => {
		const vault = makeDir("p2-vault");
		const ownedId = registerChat(undefined, undefined, "Owned");
		const remoteId = registerChat(undefined, undefined, "Remote");
		const releasingId = registerChat(undefined, undefined, "Releasing");
		const topicChatId = registerChat("topic_p2_move", "u1", "Topic Move");
		writeOrg([makeTopicFolder("topic_p2_move", "Physics", { u1: topicChatId }, ["u1"])]);

		// Seed a desktop-held lease for remoteId using authority.json matching isAuthorityState.
		fs.mkdirSync(path.join(TMP_DATA, "sync"), { recursive: true });
		fs.writeFileSync(
			path.join(TMP_DATA, "sync", "authority.json"),
			JSON.stringify({
				version: 1,
				seq: 1,
				sessions: { [remoteId]: { holder: "dev_other", version: 1, seq: 1, stamp: null, digest: null } },
				seen: {},
			}),
		);
		syncGlobals.__lhSyncEngine = { releasing: new Set([releasingId]) };

		await withServerModeAsync(async () => {
			const { holdsSession, releasingSession } = await import("../src/server/sync/engine.ts");
			assert.equal(holdsSession(ownedId), true);
			assert.equal(holdsSession(remoteId), false);
			assert.equal(holdsSession(releasingId), true);
			assert.equal(releasingSession(releasingId), true);
			notesStore.setVault(vault, { vaultId: "srv-p2" });
			notesStore.createFolder("", "Physics");
			notesStore.createFolder("", "Archive");
			notesStore.create("Physics", "Waves", null);

			notesStore.setHome(ownedId, "Physics");
			notesStore.setHome(remoteId, "Physics");
			notesStore.setHome(releasingId, "Physics");
			notesStore.setTopicHome("topic_p2_move", "Physics");

			// PUT /api/chats/:id/notes refuses releasing session without touching synced file.
			const putRel = await noteSetHomeResponse(
				releasingId,
				new Request("http://lh/api/chats/x/notes", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ homeFolder: "Archive" }),
				}),
			);
			assert.equal(putRel.status, 200);
			assert.equal(readSyncedHome(releasingId), "Physics");

			// Move Physics -> Archive/Physics via server action route.
			const moveRes = await notesActionResponse(
				new Request("http://lh/api/notes", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action: "move", from: "Physics", to: "Archive" }),
				}),
			);
			assert.equal(moveRes.status, 200);

			// Owned synced file followed the move; non-owned and releasing synced files stayed untouched!
			assert.equal(readSyncedHome(ownedId), "Archive/Physics");
			assert.equal(readSyncedHome(remoteId), "Physics");
			assert.equal(readSyncedHome(releasingId), "Physics");

			// Local-only bookkeeping updated independently for all three and the topic home!
			assert.equal(notesStore.getHome(ownedId), "Archive/Physics");
			assert.equal(notesStore.getHome(remoteId), "Archive/Physics");
			assert.equal(notesStore.getHome(releasingId), "Archive/Physics");
			assert.equal(notesStore.getTopicHomeState("topic_p2_move")?.homeFolder, "Archive/Physics");

			// Delete Archive/Physics via server action route.
			const delRes = await notesActionResponse(
				new Request("http://lh/api/notes", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action: "delete", path: "Archive/Physics" }),
				}),
			);
			assert.equal(delRes.status, 200);

			// Owned synced file removed; non-owned and releasing synced files left untouched!
			assert.equal(readSyncedHome(ownedId), undefined);
			assert.equal(readSyncedHome(remoteId), "Physics");
			assert.equal(readSyncedHome(releasingId), "Physics");

			// Local view reflects deletion for all three and marks topic deleted.
			assert.equal(notesStore.getHome(ownedId), null);
			assert.equal(notesStore.getHome(remoteId), null);
			assert.equal(notesStore.getHome(releasingId), null);
			assert.equal(notesStore.getTopicHomeState("topic_p2_move")?.deleted, true);
		});

		// Store module must have zero imports from src/server/.
		const storeSource = fs.readFileSync(path.join(process.cwd(), "src", "store", "notes.ts"), "utf-8");
		assert.doesNotMatch(storeSource, /from\s+["'][^"']*\/server\//);
	});
});

describe("3) per-vault overrides (incl. root ''), clears, synced replacements, and no synced writes on reads", () => {
	it("remembers the first observed path-only home locally across switches", async () => {
		const a = makeDir("observed-a");
		const b = makeDir("observed-b");
		const id = "topic_observed";
		const first = registerChat(id, "u1");
		const second = registerChat(id, "u2");
		writeOrg([makeTopicFolder(id, "First topic", { u1: first, u2: second })]);
		notesStore.setVault(a);
		fs.mkdirSync(path.dirname(syncedHomeFile(first)), { recursive: true });
		fs.writeFileSync(syncedHomeFile(first), JSON.stringify({ homeFolder: "Private A" }));
		assert.equal((await noteHomeResponse(first).json()).homeFolder, "Private A");
		notesStore.setVault(b);
		assert.equal((await noteHomeResponse(second).json()).homeFolder, "First topic");
		assert.equal(readSyncedHome(first), "Private A");
		notesStore.setHome(first, "Other B");
		notesStore.setVault(a);
		assert.equal((await noteHomeResponse(first).json()).homeFolder, "Private A");
		notesStore.setVault(b);
		assert.equal(notesStore.getHome(first), "Other B");
	});

	it("retains explicit overrides, root '', explicit clears, and auto defaults across desktop vaults A -> B -> A without writing synced files on reads", async () => {
		const vaultA = makeDir("p3-desk-a");
		const vaultB = makeDir("p3-desk-b");

		const cFolder = registerChat(undefined, undefined, "Folder");
		const cRoot = registerChat(undefined, undefined, "Root");
		const cClear = registerChat(undefined, undefined, "Clear");
		const cAuto = registerChat("topic_p3_desk", "u1", "Auto");
		const folder = makeTopicFolder("topic_p3_desk", "Desk Topic", { u1: cAuto }, ["u1"]);
		writeOrg([folder]);

		// Vault A: set explicit folder, explicit root "", explicit clear null, and resolve auto home via GET.
		notesStore.setVault(vaultA);
		notesStore.setHome(cFolder, "Folder A");
		notesStore.setHome(cRoot, "");
		notesStore.setHome(cClear, null, { explicit: true });
		const autoResA = (await noteHomeResponse(cAuto).json()) as { homeFolder: string | null };
		assert.equal(autoResA.homeFolder, "Desk Topic");
		assert.equal(readSyncedHome(cAuto), undefined, "GET read must not write automatic home to synced sessions/<id>.json");

		// Switch to Vault B: none of Vault A's overrides/clears bleed in; set different values in B.
		notesStore.setVault(vaultB);
		assert.equal(notesStore.getHome(cFolder), null);
		assert.equal(notesStore.getHome(cRoot), null);
		assert.equal(notesStore.getHome(cClear), null);
		assert.equal(notesStore.isSessionHomeCleared(cClear), false);
		assert.equal(notesStore.getHome(cAuto), null);
		assert.equal(notesStore.isSessionHomeFromOtherVault(cAuto), true);

		notesStore.setHome(cFolder, "Folder B");
		notesStore.setHome(cRoot, "Root B");
		notesStore.setHome(cClear, "Clear B");
		const autoResB = (await noteHomeResponse(cAuto).json()) as { homeFolder: string | null };
		assert.match(autoResB.homeFolder ?? "", /^Desk Topic$/);
		assert.equal(readSyncedHome(cAuto), undefined, "GET read in Vault B must not write synced sessions/<id>.json");

		// Return to Vault A: every Vault A override, root "", clear, and auto default is retained!
		notesStore.setVault(vaultA);
		assert.equal(notesStore.getHome(cFolder), "Folder A");
		assert.equal(notesStore.getHome(cRoot), "");
		assert.equal(notesStore.getHome(cClear), null);
		assert.equal(notesStore.isSessionHomeCleared(cClear), true);
		assert.equal(ensureTopicNotesHome(notesStore, folder, cAuto), "Desk Topic");
		assert.equal(notesStore.getHome(cAuto), "Desk Topic");

		// Synced replacement wins over local state in the ACTIVE vault only (reconciled once);
		// other vaults retain every local override untouched!
		fs.writeFileSync(syncedHomeFile(cClear), JSON.stringify({ homeFolder: "Synced From Phone" }));
		assert.equal(notesStore.getHome(cClear), "Synced From Phone");
		assert.equal(notesStore.isSessionHomeCleared(cClear), false);

		fs.writeFileSync(syncedHomeFile(cAuto), JSON.stringify({ homeFolder: "Synced Auto Override" }));
		assert.equal(notesStore.getHome(cAuto), "Synced Auto Override");

		// Switch to Vault B: synced replacements from Vault A must NOT clobber Vault B's overrides!
		notesStore.setVault(vaultB);
		assert.equal(notesStore.getHome(cClear), "Clear B");
		assert.equal(notesStore.getHome(cFolder), "Folder B");
		assert.equal(notesStore.getHome(cRoot), "Root B");

		// Switch back to Vault A: Vault A keeps its reconciled replacements!
		notesStore.setVault(vaultA);
		assert.equal(notesStore.getHome(cClear), "Synced From Phone");
		assert.equal(notesStore.getHome(cAuto), "Synced Auto Override");
		assert.equal(notesStore.getHome(cFolder), "Folder A");
		assert.equal(notesStore.getHome(cRoot), "");

		// Synced removal of a previously synced file is reconciled once on the active vault,
		// retaining overrides in every other vault.
		const cRem = registerChat(undefined, undefined, "Removed Sync");
		notesStore.setHome(cRem, "Will Be Removed Remotely");
		notesStore.setVault(vaultB);
		notesStore.setHome(cRem, "Vault B Kept");
		notesStore.setVault(vaultA);
		fs.rmSync(syncedHomeFile(cRem), { force: true });
		assert.equal(notesStore.getHome(cRem), null);
		assert.equal(notesStore.isSessionHomeCleared(cRem), true);
		notesStore.setVault(vaultB);
		assert.equal(notesStore.getHome(cRem), "Vault B Kept");
	});

	it("binds automatic homes to topicId and never returns stale cached auto home after relink or unlink", async () => {
		const vault = makeDir("p3-relink");
		notesStore.setVault(vault);

		const cChat = registerChat("topic_rel_a", "u1", "Relinked");
		const cExplicit = registerChat("topic_rel_a", "u1", "Explicit");
		const cRoot = registerChat("topic_rel_a", "u1", "Root");
		const cClear = registerChat("topic_rel_a", "u1", "Clear");
		notesStore.setHome(cExplicit, "My Explicit Folder");
		notesStore.setHome(cRoot, "");
		notesStore.setHome(cClear, null, { explicit: true });

		const topicA = makeTopicFolder("topic_rel_a", "Topic Alpha", { u1: cChat }, ["u1"]);
		const topicB = makeTopicFolder("topic_rel_b", "Topic Beta", {}, ["u1"]);
		writeOrg([topicA, topicB]);

		// Initially linked to Topic Alpha -> auto home is "Topic Alpha" bound to topic_rel_a.
		assert.deepEqual(await noteHomeResponse(cChat).json(), { homeFolder: "Topic Alpha" });
		assert.equal(notesStore.getHomeState(cChat).source, "local-auto");
		assert.equal(notesStore.getHomeState(cChat).topicId, "topic_rel_a");

		// Relink all chats to Topic Beta.
		stores.chatStore.saveTopicLink?.(cChat, { folderId: "topic_rel_b", unitId: "u1", order: 1 });
		stores.chatStore.saveTopicLink?.(cExplicit, { folderId: "topic_rel_b", unitId: "u1", order: 1 });
		stores.chatStore.saveTopicLink?.(cRoot, { folderId: "topic_rel_b", unitId: "u1", order: 1 });
		stores.chatStore.saveTopicLink?.(cClear, { folderId: "topic_rel_b", unitId: "u1", order: 1 });
		const topicAEmpty = makeTopicFolder("topic_rel_a", "Topic Alpha", {}, ["u1"]);
		const topicBWithChat = makeTopicFolder("topic_rel_b", "Topic Beta", { u1: cChat }, ["u1"]);
		writeOrg([topicAEmpty, topicBWithChat]);

		// GET on relinked chat MUST NOT return cached "Topic Alpha"; it resolves and rebinds to "Topic Beta".
		assert.deepEqual(await noteHomeResponse(cChat).json(), { homeFolder: "Topic Beta" });
		assert.equal(notesStore.getHomeState(cChat).source, "local-auto");
		assert.equal(notesStore.getHomeState(cChat).topicId, "topic_rel_b");

		// Explicit folder, root "", and explicit clear are NEVER replaced after relink.
		assert.deepEqual(await noteHomeResponse(cExplicit).json(), { homeFolder: "My Explicit Folder" });
		assert.deepEqual(await noteHomeResponse(cRoot).json(), { homeFolder: "" });
		assert.deepEqual(await noteHomeResponse(cClear).json(), { homeFolder: null });

		// Unlink cChat from all topics -> GET MUST return null, never stale cached auto home.
		stores.chatStore.saveTopicLink?.(cChat, undefined);
		writeOrg([topicAEmpty, makeTopicFolder("topic_rel_b", "Topic Beta", {}, ["u1"])]);
		assert.deepEqual(await noteHomeResponse(cChat).json(), { homeFolder: null });

		// Legacy unbound auto home (no topicId) is ignored when unlinked or relinked to another topic.
		const cLegacyAuto = registerChat("topic_rel_b", "u1", "Legacy Auto");
		notesStore.setAutoHome(cLegacyAuto, "Topic Alpha");
		writeOrg([topicAEmpty, makeTopicFolder("topic_rel_b", "Topic Beta", { u1: cLegacyAuto }, ["u1"])]);
		assert.deepEqual(await noteHomeResponse(cLegacyAuto).json(), { homeFolder: "Topic Beta" });
	});

	it("retains per-vault overrides, root '', and clears keyed by remote vaultId on server mode even when reusing the same path", async () => {
		const sharedDir = makeDir("p3-srv-shared");
		const cFolder = registerChat(undefined, undefined, "Srv Folder");
		const cRoot = registerChat(undefined, undefined, "Srv Root");
		const cClear = registerChat(undefined, undefined, "Srv Clear");
		const cAuto = registerChat("topic_p3_srv", "u1", "Srv Auto");
		const folder = makeTopicFolder("topic_p3_srv", "Srv Topic", { u1: cAuto }, ["u1"]);
		writeOrg([folder]);

		await withServerModeAsync(async () => {
			notesStore.setVault(sharedDir, { vaultId: "srv-a" });
			notesStore.setHome(cFolder, "Srv A Folder");
			notesStore.setHome(cRoot, "");
			notesStore.setHome(cClear, null, { explicit: true });
			assert.deepEqual(await noteHomeResponse(cAuto).json(), { homeFolder: "Srv Topic" });
			assert.equal(readSyncedHome(cAuto), undefined);

			// Reconnect SAME directory path with remote vault B.
			notesStore.setVault(sharedDir, { vaultId: "srv-b" });
			assert.equal(notesStore.getHome(cFolder), null);
			assert.equal(notesStore.getHome(cRoot), null);
			assert.equal(notesStore.getHome(cClear), null);
			assert.equal(notesStore.isSessionHomeCleared(cClear), false);
			notesStore.setHome(cFolder, "Srv B Folder");
			notesStore.setHome(cRoot, "Srv B Root");
			notesStore.setHome(cClear, "Srv B Clear");

			// Reconnect SAME directory path back to remote vault A.
			notesStore.setVault(sharedDir, { vaultId: "srv-a" });
			assert.equal(notesStore.getHome(cFolder), "Srv A Folder");
			assert.equal(notesStore.getHome(cRoot), "");
			assert.equal(notesStore.getHome(cClear), null);
			assert.equal(notesStore.isSessionHomeCleared(cClear), true);
			assert.equal(notesStore.getHome(cAuto), "Srv Topic");
		});
	});
});

describe("4) live membership verification via resolveTopicEvidence (even via GET)", () => {
	it("excludes stale, missing, practice, removed-unit, and conflicting records without propagating wrong private folders", async () => {
		const vault = makeDir("p4-vault");
		notesStore.setVault(vault);

		const cOtherTopic = registerChat("topic_other_priv", "u1", "Other Topic");
		notesStore.setHome(cOtherTopic, "Private Other Topic");

		const cPractice = registerChat("topic_p4", "u3", "Practice Chat", "practice");
		notesStore.setHome(cPractice, "Private Practice");
		const cPracticeUnHomed = registerChat("topic_p4", "u3", "Practice Unhomed", "practice");

		const cRemoved = registerChat("topic_p4", "u_removed", "Removed Unit");
		notesStore.setHome(cRemoved, "Private Removed");

		// Conflicting pair on u1: winner has real work, loser is an untouched seed.
		const cWinner = registerChat("topic_p4", "u1", "Winner u1");
		const cLoser = registerChat("topic_p4", "u1", "Loser u1");
		notesStore.setHome(cLoser, "Private Loser Folder");
		stores.chatStore.saveMessages(cWinner, [
			{ role: "user", content: [{ type: "text", text: "Started real work" }], timestamp: 1 },
		] as never);

		const cLive = registerChat("topic_p4", "u4", "Live u4");
		const cMissing = "chat_missing_does_not_exist";

		const folder = makeTopicFolder(
			"topic_p4",
			"Live Topic",
			{
				u1: cLoser, // raw map points to loser, while cWinner has real work
				u2: cMissing, // missing peer
				u3: cPractice, // practice chat
				u4: cLive, // live chat with no home yet
				u_stale: cOtherTopic, // stale assignment belonging to another topic
				u_removed: cRemoved, // removed unit not in tree
			},
			["u1", "u2", "u3", "u4", "u_stale"],
		);
		const otherFolder = makeTopicFolder("topic_other_priv", "Other Private", { u1: cOtherTopic }, ["u1"]);
		writeOrg([folder, otherFolder]);

		// GET on live chat resolves a clean folder for Live Topic, never inheriting Private Other Topic / Practice / Loser / Removed.
		const liveRes = (await noteHomeResponse(cLive).json()) as { homeFolder: string | null };
		assert.equal(liveRes.homeFolder, "Live Topic");
		assert.equal(notesStore.getHome(cLive), "Live Topic");
		assert.equal(notesStore.getHome(cWinner), "Live Topic");
		assert.equal(notesStore.getTopicHomeState("topic_p4")?.homeFolder, "Live Topic");

		// Missing peer never gets a home.
		assert.equal(notesStore.getHome(cMissing), null);
		assert.equal(readSyncedHome(cMissing), undefined);

		// Conflicting loser, stale chat, practice chat, and removed-unit chat are excluded from ensureTopicNotesHome.
		assert.equal(ensureTopicNotesHome(notesStore, folder, cLoser), null);
		assert.equal(ensureTopicNotesHome(notesStore, folder, cOtherTopic), null);
		assert.equal(ensureTopicNotesHome(notesStore, folder, cPractice), null);
		assert.equal(ensureTopicNotesHome(notesStore, folder, cRemoved), null);
		assert.equal(ensureTopicNotesHome(notesStore, folder, cMissing), null);

		// GET on practice chat with topicLink and no explicit home returns null and never touches topic home.
		assert.deepEqual(await noteHomeResponse(cPracticeUnHomed).json(), { homeFolder: null });
		assert.equal(notesStore.getHome(cPracticeUnHomed), null);
		// Explicit home on practice chat is preserved for itself without propagating to the topic.
		assert.deepEqual(await noteHomeResponse(cPractice).json(), { homeFolder: "Private Practice" });

		// Un-homed stale/removed chats via GET also return null.
		const cUnHomedStale = registerChat("topic_other_priv", "u99", "Unhomed Stale");
		assert.deepEqual(await noteHomeResponse(cUnHomedStale).json(), { homeFolder: null });
		assert.equal(notesStore.getHome(cUnHomedStale), null);
	});
});
