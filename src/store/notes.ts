/**
 * Notes adapter: the learner's notes as Markdown files in their Obsidian
 * vault (`<vault>/LearnHarness/…`), plus the drawer's own bookkeeping under
 * `<data>/notes/`:
 *   settings.json          { version, vaultPath }
 *   sessions/<chatId>.json { homeFolder }  — the session's home folder
 *   pending/<key>.json     edits waiting for an unavailable vault
 *
 * Privacy (src/core/notes.ts): nothing here is read by any agent or written
 * into a chat record. The vault file IS the note — Obsidian and the drawer
 * edit the same file.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import {
	addSession,
	attachmentFolderFor,
	type FolderContents,
	computeBacklinks,
	folderOf,
	INBOX_FOLDER,
	isImageName,
	isValidFolderPath,
	isValidName,
	isValidNotePath,
	isWithinFolder,
	joinPath,
	findLinks,
	mergeBodies,
	nameProblem,
	noteBody,
	noteName,
	NOTES_FOLDER,
	parseSections,
	pastedImageName,
	planSplit,
	readNoteMeta,
	relativeHref,
	resolveLink,
	withBody,
	withNoteMeta,
	wikiLink,
	countWords,
	type NotesStatus,
	type NotesTree,
	type NotesTreeNote,
	type SplitChoice,
} from "../core/notes.ts";
import { validVaultId } from "../core/obsidian-sync.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export class NotesError extends Error {
	constructor(readonly status: number, message: string, readonly detail?: Record<string, unknown>) {
		super(message);
	}
}

const SETTINGS_VERSION = 1;
const MAX_NOTES = 5000;
const MAX_DEPTH = 24;
const UNDO_TTL_MS = 30 * 60 * 1000;
const MAX_UNDO = 30;
const MAX_ASSET_BYTES = 25 * 1024 * 1024;

const dirs = {
	root: () => PATHS.notes,
	settings: () => path.join(/* turbopackIgnore: true */ PATHS.notes, "settings.json"),
	sessions: () => path.join(/* turbopackIgnore: true */ PATHS.notes, "sessions"),
	topics: () => path.join(/* turbopackIgnore: true */ PATHS.notes, "topics"),
	sessionVaults: () => path.join(/* turbopackIgnore: true */ PATHS.notes, "session-vaults.json"),
	pending: () => path.join(/* turbopackIgnore: true */ PATHS.notes, "pending"),
};

export function hashText(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 24);
}

// ─── Settings ────────────────────────────────────────────────────────────────

interface NotesSettings {
	vaultPath: string | null;
	// FORK (multi-session topics): remote Obsidian Sync vault id (server mode,
	// where the local directory path is reused across vaults).
	vaultId?: string | null;
	// Last resolved canonical vault key for desktop offline stability (e.g. symlinked paths).
	vaultKey?: string | null;
	vaultKeyPath?: string | null;
}

function readSettings(): NotesSettings {
	try {
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ dirs.settings(), "utf-8")) as {
			vaultPath?: unknown;
			vaultId?: unknown;
			vaultKey?: unknown;
			vaultKeyPath?: unknown;
		};
		const vaultPath = typeof raw.vaultPath === "string" && path.isAbsolute(raw.vaultPath) ? raw.vaultPath : null;
		const vaultId = typeof raw.vaultId === "string" && validVaultId(raw.vaultId) ? raw.vaultId : null;
		const vaultKey = typeof raw.vaultKey === "string" && raw.vaultKey ? raw.vaultKey : null;
		const vaultKeyPath = typeof raw.vaultKeyPath === "string" && path.isAbsolute(raw.vaultKeyPath) ? raw.vaultKeyPath : null;
		return { vaultPath, vaultId, vaultKey, vaultKeyPath };
	} catch {
		return { vaultPath: null, vaultId: null, vaultKey: null, vaultKeyPath: null };
	}
}

function writeSettings(s: NotesSettings): void {
	fs.mkdirSync(/* turbopackIgnore: true */ dirs.root(), { recursive: true });
	const payload: { version: number; vaultPath: string | null; vaultId?: string; vaultKey?: string; vaultKeyPath?: string } = {
		version: SETTINGS_VERSION,
		vaultPath: s.vaultPath,
	};
	if (s.vaultId && validVaultId(s.vaultId)) {
		payload.vaultId = s.vaultId;
	} else if (s.vaultPath && s.vaultKey && s.vaultKeyPath) {
		payload.vaultKey = s.vaultKey;
		payload.vaultKeyPath = s.vaultKeyPath;
	}
	writeFileAtomicSync(dirs.settings(), JSON.stringify(payload, null, "\t"), { allowInPlaceFallback: true });
}

function expandHome(p: string): string {
	const home = process.env.USERPROFILE || process.env.HOME || "";
	if (p === "~") return home;
	if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(/* turbopackIgnore: true */ home, p.slice(2));
	return p;
}

function isDir(p: string): boolean {
	try { return fs.statSync(/* turbopackIgnore: true */ p).isDirectory(); } catch { return false; }
}

function notesRootOf(vault: string): string {
	return path.join(/* turbopackIgnore: true */ vault, NOTES_FOLDER);
}

/** The vault's notes folder, created on demand, or null when unavailable or identity is unknown. */
function liveRoot(): { vault: string; root: string; vaultKey: string } | null {
	const s = readSettings();
	if (!s.vaultPath) return null;
	const { key: vk } = resolveVaultKeyState(s);
	if (!vk) return null;
	if (!isDir(s.vaultPath)) return null;
	const root = notesRootOf(s.vaultPath);
	try { fs.mkdirSync(/* turbopackIgnore: true */ root, { recursive: true }); } catch { return null; }
	return { vault: s.vaultPath, root, vaultKey: vk };
}

function requireRoot(): { vault: string; root: string; vaultKey: string } {
	const s = readSettings();
	if (!s.vaultPath) throw new NotesError(409, "Choose your Obsidian vault folder first.");
	const { key: vk } = resolveVaultKeyState(s);
	if (!vk) throw new NotesError(503, "Your vault identity isn't known yet.", { offline: true });
	const live = liveRoot();
	if (!live) throw new NotesError(503, "Your vault folder can't be reached right now.", { offline: true });
	return live;
}

function obsidianAttachmentSetting(vault: string): string | null {
	try {
		const app = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ vault, ".obsidian", "app.json"), "utf-8")) as { attachmentFolderPath?: unknown };
		return typeof app.attachmentFolderPath === "string" ? app.attachmentFolderPath : null;
	} catch {
		return null;
	}
}

// ─── Paths ───────────────────────────────────────────────────────────────────

function absNote(root: string, rel: string): string {
	if (!isValidNotePath(rel)) throw new NotesError(400, "Invalid note path.");
	return contained(root, path.join(/* turbopackIgnore: true */ root, ...rel.split("/")));
}

function absFolder(root: string, rel: string): string {
	if (!isValidFolderPath(rel)) throw new NotesError(400, "Invalid folder path.");
	return contained(root, rel ? path.join(/* turbopackIgnore: true */ root, ...rel.split("/")) : root);
}

/** Refuses anything whose nearest existing ancestor resolves (through
 *  symlinks) outside the notes root. */
function contained(root: string, abs: string): string {
	const realRoot = fs.realpathSync.native(/* turbopackIgnore: true */ root);
	let probe = abs;
	while (!fs.existsSync(/* turbopackIgnore: true */ probe)) {
		const up = path.dirname(probe);
		if (up === probe) break;
		probe = up;
	}
	const real = fs.realpathSync.native(/* turbopackIgnore: true */ probe);
	const rel = path.relative(realRoot, real);
	if (rel.startsWith("..") || path.isAbsolute(rel)) throw new NotesError(400, "That path is outside the notes folder.");
	return abs;
}

function relOf(root: string, abs: string): string {
	return path.relative(root, abs).split(path.sep).join("/");
}

// ─── Reading the tree ────────────────────────────────────────────────────────

interface CachedNote {
	mtimeMs: number;
	size: number;
	text: string;
}

interface NotesGlobal {
	__lhNotesCache?: Map<string, CachedNote>;
	__lhNotesUndo?: Map<string, UndoOp>;
}

function cache(): Map<string, CachedNote> {
	const g = globalThis as typeof globalThis & NotesGlobal;
	return (g.__lhNotesCache ??= new Map());
}

function readText(abs: string): string {
	const st = fs.statSync(/* turbopackIgnore: true */ abs);
	const hit = cache().get(abs);
	if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.text;
	const text = fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8");
	cache().set(abs, { mtimeMs: st.mtimeMs, size: st.size, text });
	return text;
}

interface Scan {
	folders: string[];
	notes: Array<{ path: string; text: string; mtimeMs: number }>;
}

function scan(root: string, hiddenFolder: string | null): Scan {
	const out: Scan = { folders: [], notes: [] };
	const walk = (absDir: string, rel: string, depth: number) => {
		if (depth > MAX_DEPTH || out.notes.length >= MAX_NOTES) return;
		let entries: fs.Dirent[];
		try { entries = fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			if (e.name.startsWith(".")) continue;
			const childRel = joinPath(rel, e.name);
			const childAbs = path.join(/* turbopackIgnore: true */ absDir, e.name);
			if (e.isDirectory()) {
				if (!isValidName(e.name) || childRel === hiddenFolder) continue;
				out.folders.push(childRel);
				walk(childAbs, childRel, depth + 1);
			} else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
				const relPath = `${childRel.slice(0, -3)}.md`;
				if (!isValidNotePath(relPath)) continue;
				try {
					const text = readText(childAbs);
					out.notes.push({ path: relPath, text, mtimeMs: fs.statSync(/* turbopackIgnore: true */ childAbs).mtimeMs });
				} catch { /* unreadable: skip */ }
			}
		}
	};
	walk(root, "", 0);
	out.folders.sort((a, b) => a.localeCompare(b));
	out.notes.sort((a, b) => a.path.localeCompare(b.path));
	return out;
}

function attachmentFolder(vault: string): string {
	return attachmentFolderFor(obsidianAttachmentSetting(vault), `${NOTES_FOLDER}/x.md`);
}

/** The attachments folder as a notes-relative path when it sits inside
 *  LearnHarness/ (it is hidden from the tree), else null. */
function hiddenAttachmentFolder(vault: string): string | null {
	const f = attachmentFolder(vault);
	if (f.startsWith(`${NOTES_FOLDER}/`)) return f.slice(NOTES_FOLDER.length + 1);
	return null;
}

// FORK (multi-session topics): resolving a folder must not open or migrate
// queued edits. Pending counts are only needed in the Notes drawer.
function status({ includePending = true }: { includePending?: boolean } = {}): NotesStatus {
	const s = readSettings();
	const { key: vk } = resolveVaultKeyState(s, includePending);
	const live = s.vaultPath && vk ? liveRoot() : null;
	const allPending = includePending ? pendingEntries() : [];
	const pending = vk ? allPending.filter((p) => p.entry.vaultKey === vk).length : 0;
	const unknownPending = allPending.filter((p) => !p.entry.vaultKey).length;
	return {
		configured: !!s.vaultPath,
		vaultPath: s.vaultPath,
		vaultName: s.vaultPath ? path.basename(s.vaultPath) : null,
		vaultKey: publicVaultKey(vk),
		available: !!live,
		pending,
		...(unknownPending > 0 ? { unknownPending } : {}),
		attachmentFolder: s.vaultPath && vk ? attachmentFolder(s.vaultPath) : `${NOTES_FOLDER}/attachments`,
	};
}

/** FORK (multi-session topics): metadata-only folder listing. Never flushes
 *  pending edits and never reads note file contents. */
function listFolders(): { status: NotesStatus; folders: string[] } {
	const st = status({ includePending: false });
	const live = st.available ? liveRoot() : null;
	if (!live) return { status: st, folders: [] };
	const hiddenFolder = hiddenAttachmentFolder(live.vault);
	const folders: string[] = [];
	const walk = (absDir: string, rel: string, depth: number) => {
		if (depth > MAX_DEPTH) return;
		let entries: fs.Dirent[];
		try { entries = fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			if (e.name.startsWith(".") || !e.isDirectory()) continue;
			const childRel = joinPath(rel, e.name);
			if (!isValidName(e.name) || childRel === hiddenFolder) continue;
			folders.push(childRel);
			walk(path.join(/* turbopackIgnore: true */ absDir, e.name), childRel, depth + 1);
		}
	};
	walk(live.root, "", 0);
	folders.sort((a, b) => a.localeCompare(b));
	return { status: st, folders };
}

function tree(): NotesTree {
	flushPending();
	const st = status();
	const live = st.available ? liveRoot() : null;
	if (!live) return { status: st, folders: [], notes: [], backlinks: {} };
	const s = scan(live.root, hiddenAttachmentFolder(live.vault));
	const notes: NotesTreeNote[] = s.notes.map((n) => {
		const meta = readNoteMeta(n.text);
		const body = noteBody(n.text);
		return {
			path: n.path,
			name: noteName(n.path),
			sessions: meta.sessions,
			parent: meta.parent,
			words: countWords(body),
			sections: parseSections(body).sections.length,
			mtimeMs: n.mtimeMs,
		};
	});
	const backlinks = computeBacklinks(s.notes.map((n) => ({ path: n.path, body: noteBody(n.text) })));
	return { status: st, folders: s.folders, notes, backlinks };
}

// ─── Pending edits (vault unavailable) ───────────────────────────────────────

interface PendingEntry {
	path: string;
	body: string;
	baseHash: string | null;
	chatId: string | null;
	savedAt: string;
	/** FORK (multi-session topics): originating vault identity; absent on legacy/unknown entries. */
	vaultKey?: string;
}

function pendingFile(rel: string, vaultKey: string): string {
	return path.join(/* turbopackIgnore: true */ dirs.pending(), `${createHash("sha256").update(`${vaultKey}\0${rel}`, "utf8").digest("hex").slice(0, 32)}.json`);
}

function pendingEntries(): Array<{ entry: PendingEntry; file: string }> {
	let names: string[];
	try { names = fs.readdirSync(/* turbopackIgnore: true */ dirs.pending()); } catch { return []; }
	const out: Array<{ entry: PendingEntry; file: string }> = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const file = path.join(/* turbopackIgnore: true */ dirs.pending(), name);
		try {
			const e = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")) as PendingEntry;
			if (typeof e.path === "string" && typeof e.body === "string" && isValidNotePath(e.path)) {
				const vaultKey = typeof e.vaultKey === "string" && e.vaultKey ? e.vaultKey : undefined;
				out.push({ entry: vaultKey ? { ...e, vaultKey } : { path: e.path, body: e.body, baseHash: e.baseHash, chatId: e.chatId, savedAt: e.savedAt }, file });
			}
		} catch { /* corrupt: ignore */ }
	}
	return out;
}

function readPending(rel: string, vaultKey: string | null): PendingEntry | null {
	if (!vaultKey) return null;
	try {
		const e = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ pendingFile(rel, vaultKey), "utf-8")) as PendingEntry;
		return e.path === rel && e.vaultKey === vaultKey ? e : null;
	} catch {
		return null;
	}
}

function writePending(entry: PendingEntry & { vaultKey: string }): void {
	fs.mkdirSync(/* turbopackIgnore: true */ dirs.pending(), { recursive: true });
	writeFileAtomicSync(pendingFile(entry.path, entry.vaultKey), JSON.stringify(entry, null, "\t"), { allowInPlaceFallback: true });
}

function uniqueNotePath(root: string, folder: string, base: string): string {
	let candidate = joinPath(folder, `${base}.md`);
	for (let n = 2; fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ root, ...candidate.split("/"))); n++) candidate = joinPath(folder, `${base} ${n}.md`);
	return candidate;
}

/** Writes every waiting edit belonging to the current vault once it is back.
 *  Entries from other vaults or with unknown/legacy identity are left untouched.
 *  A note that changed meanwhile (in Obsidian on another device, say) is never
 *  overwritten: the offline version lands beside it as "<name> (offline copy).md". */
function flushPending(): number {
	const { key: vk } = resolveVaultKeyState(readSettings(), true);
	if (!vk) return 0;
	const entries = pendingEntries();
	if (!entries.length) return 0;
	const live = liveRoot();
	if (!live || live.vaultKey !== vk) return 0;
	let written = 0;
	for (const { entry: e, file } of entries) {
		if (!e.vaultKey || e.vaultKey !== vk) continue;
		try {
			const abs = absNote(live.root, e.path);
			let target = e.path;
			let current: string | null = null;
			if (fs.existsSync(/* turbopackIgnore: true */ abs)) current = fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8");
			if (current !== null && e.baseHash && hashText(current) !== e.baseHash) {
				target = uniqueNotePath(live.root, folderOf(e.path), `${noteName(e.path)} (offline copy)`);
				current = withNoteMeta("", readNoteMeta(current));
			}
			const base = current ?? "";
			const text = withNoteMeta(withBody(base, e.body), addSession(readNoteMeta(base), e.chatId));
			const out = absNote(live.root, target);
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(out), { recursive: true });
			writeFileAtomicSync(out, text, { allowInPlaceFallback: true });
			fs.rmSync(/* turbopackIgnore: true */ file, { force: true });
			written++;
		} catch { /* keep it for the next attempt */ }
	}
	return written;
}

// ─── Notes ───────────────────────────────────────────────────────────────────

export interface NoteRead {
	path: string;
	body: string;
	hash: string | null;
	pending: boolean;
	sessions: string[];
	parent: string | null;
	/** Opaque hashed vault identity (never a path or remote vault id). */
	vaultKey: string | null;
}

function assertExpectedVaultKey(expectedVaultKey: string | null | undefined, currentVk: string | null, purpose: "saving" | "uploading images"): void {
	if (expectedVaultKey === undefined) return;
	const currentPublic = publicVaultKey(currentVk);
	if (typeof expectedVaultKey !== "string" || !expectedVaultKey || !currentPublic || expectedVaultKey !== currentPublic) {
		throw new NotesError(409, `Your vault changed. Reload this note before ${purpose}.`, { vaultChanged: true, vaultKey: currentPublic });
	}
}

function read(rel: string): NoteRead {
	if (!isValidNotePath(rel)) throw new NotesError(400, "Invalid note path.");
	const s = readSettings();
	if (!s.vaultPath) throw new NotesError(409, "Choose your Obsidian vault folder first.");
	const { key: vk } = resolveVaultKeyState(s);
	if (!vk) throw new NotesError(503, "Your vault identity isn't known yet.", { offline: true });
	const live = liveRoot();
	const pubKey = publicVaultKey(live?.vaultKey ?? vk);
	const pending = readPending(rel, vk);
	if (!live) {
		if (pending) return { path: rel, body: pending.body, hash: pending.baseHash, pending: true, sessions: [], parent: null, vaultKey: pubKey };
		throw new NotesError(503, "Your vault folder can't be reached right now.", { offline: true });
	}
	flushPending();
	const abs = absNote(live.root, rel);
	if (!fs.existsSync(/* turbopackIgnore: true */ abs)) throw new NotesError(404, "That note no longer exists.");
	const text = fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8");
	const meta = readNoteMeta(text);
	return { path: rel, body: noteBody(text), hash: hashText(text), pending: false, sessions: meta.sessions, parent: meta.parent, vaultKey: pubKey };
}

export type SaveResult =
	| { ok: true; hash: string | null; pending: boolean }
	| { ok: false; conflict: { body: string; hash: string } };

/** Saves a BODY (the frontmatter is the store's). `baseHash` is the hash the
 *  editor loaded; a different file on disk is a conflict, never an
 *  overwrite. The session id joins `lh_sessions`. */
function save(rel: string, body: string, baseHash: string | null, chatId: string | null, options?: { expectedVaultKey?: string | null }): SaveResult {
	if (!isValidNotePath(rel)) throw new NotesError(400, "Invalid note path.");
	const s = readSettings();
	if (!s.vaultPath) throw new NotesError(409, "Choose your Obsidian vault folder first.");
	const { key: vk } = resolveVaultKeyState(s);
	assertExpectedVaultKey(options?.expectedVaultKey, vk, "saving");
	if (!vk) throw new NotesError(503, "Your vault identity isn't known yet.", { offline: true });
	const live = liveRoot();
	if (!live) {
		const prior = readPending(rel, vk);
		writePending({ path: rel, body, baseHash: prior ? prior.baseHash : baseHash, chatId: chatId ?? prior?.chatId ?? null, savedAt: new Date().toISOString(), vaultKey: vk });
		return { ok: true, hash: baseHash, pending: true };
	}
	assertExpectedVaultKey(options?.expectedVaultKey, live.vaultKey, "saving");
	flushPending();
	const abs = absNote(live.root, rel);
	const current = fs.existsSync(/* turbopackIgnore: true */ abs) ? fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8") : null;
	if (current !== null && baseHash && hashText(current) !== baseHash) {
		return { ok: false, conflict: { body: noteBody(current), hash: hashText(current) } };
	}
	const base = current ?? "";
	const text = withNoteMeta(withBody(base, body), addSession(readNoteMeta(base), chatId));
	if (text !== current) {
		fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(abs), { recursive: true });
		writeFileAtomicSync(abs, text, { allowInPlaceFallback: true });
	}
	return { ok: true, hash: hashText(text), pending: false };
}

function assertName(name: string): void {
	const problem = nameProblem(name);
	if (problem) throw new NotesError(400, problem);
}

function create(folder: string, title: string, chatId: string | null): { path: string } {
	assertName(title);
	const { root } = requireRoot();
	const dir = absFolder(root, folder);
	const rel = joinPath(folder, `${title}.md`);
	const abs = absNote(root, rel);
	if (fs.existsSync(/* turbopackIgnore: true */ abs)) throw new NotesError(409, `A note named "${title}" already exists in this folder.`);
	fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
	writeFileAtomicSync(abs, withNoteMeta("", addSession({ sessions: [], parent: null }, chatId)), { allowInPlaceFallback: true });
	return { path: rel };
}

function createFolder(parent: string, name: string): { path: string } {
	assertName(name);
	const { root } = requireRoot();
	const rel = joinPath(parent, name);
	const abs = absFolder(root, rel);
	if (fs.existsSync(/* turbopackIgnore: true */ abs)) throw new NotesError(409, `A folder named "${name}" already exists here.`);
	fs.mkdirSync(/* turbopackIgnore: true */ abs, { recursive: true });
	return { path: rel };
}

// ─── Undo ────────────────────────────────────────────────────────────────────

interface UndoOp {
	at: number;
	/** FORK (multi-session topics): snapshots belong to the original vault. */
	vaultKey: string | null;
	/** Files in the order they were changed: content before (null = absent). */
	changes: Array<{ rel: string; before: string | null }>;
	/** Folders the op created (removed on undo when left empty). */
	createdFolders: string[];
}

function undoOps(): Map<string, UndoOp> {
	const g = globalThis as typeof globalThis & NotesGlobal;
	return (g.__lhNotesUndo ??= new Map());
}

class Recorder {
	readonly op: UndoOp = { at: Date.now(), vaultKey: currentVaultKey(), changes: [], createdFolders: [] };
	private seen = new Set<string>();
	constructor(private root: string) {}
	private remember(rel: string) {
		if (this.seen.has(rel)) return;
		this.seen.add(rel);
		const abs = absNote(this.root, rel);
		this.op.changes.push({ rel, before: fs.existsSync(/* turbopackIgnore: true */ abs) ? fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8") : null });
	}
	write(rel: string, text: string) {
		this.remember(rel);
		const abs = absNote(this.root, rel);
		const dir = path.dirname(abs);
		if (!fs.existsSync(/* turbopackIgnore: true */ dir)) {
			fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
			this.op.createdFolders.push(relOf(this.root, dir));
		}
		writeFileAtomicSync(abs, text, { allowInPlaceFallback: true });
	}
	remove(rel: string) {
		this.remember(rel);
		fs.rmSync(/* turbopackIgnore: true */ absNote(this.root, rel), { force: true });
	}
	commit(): string {
		const id = randomUUID();
		const ops = undoOps();
		const now = Date.now();
		for (const [k, v] of ops) if (now - v.at > UNDO_TTL_MS) ops.delete(k);
		while (ops.size >= MAX_UNDO) ops.delete(ops.keys().next().value!);
		ops.set(id, this.op);
		return id;
	}
}

function undo(opId: string): { ok: true } {
	const op = undoOps().get(opId);
	if (!op || Date.now() - op.at > UNDO_TTL_MS) throw new NotesError(410, "That change can no longer be undone.");
	const { root, vaultKey } = requireRoot();
	if (op.vaultKey !== vaultKey) throw new NotesError(409, "That change belongs to another vault.", { vaultChanged: true });
	for (const c of [...op.changes].reverse()) {
		const abs = absNote(root, c.rel);
		if (c.before === null) fs.rmSync(/* turbopackIgnore: true */ abs, { force: true });
		else {
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(abs), { recursive: true });
			writeFileAtomicSync(abs, c.before, { allowInPlaceFallback: true });
		}
	}
	for (const f of [...op.createdFolders].sort((a, b) => b.length - a.length)) {
		try { fs.rmdirSync(/* turbopackIgnore: true */ absFolder(root, f)); } catch { /* not empty: keep */ }
	}
	undoOps().delete(opId);
	return { ok: true };
}

// ─── Link maintenance ────────────────────────────────────────────────────────

/** Where an old link target now lives (heading null = the whole note). */
type Relocate = (oldTarget: string, heading: string | null) => { path: string; heading: string | null } | null;

/**
 * Rewrites links after notes moved or were split/merged, so every link the
 * learner wrote still points where it did. `oldPaths` is the world before;
 * `sourceOld` maps a CURRENT note path to the path its body was written at
 * (moved notes, split children). Name-style `[[Name]]` links stay as they
 * are unless the target's name changed — Obsidian resolves them by name.
 * Never adds a link.
 */
function fixLinks(root: string, rec: Recorder, oldPaths: readonly string[], sourceOld: (current: string) => string, relocate: Relocate): void {
	const current = scan(root, null).notes;
	for (const n of current) {
		const from = sourceOld(n.path);
		const body = noteBody(n.text);
		let changed = false;
		const next = (() => {
			let out = body;
			for (const link of findLinks(body).reverse()) {
				if (link.embed) continue;
				const r = resolveLink(link, from, oldPaths);
				if (r.kind !== "note") continue;
				const moved = relocate(r.path, link.heading);
				const dest = moved ?? { path: r.path, heading: link.heading };
				let text: string;
				if (link.kind === "markdown") {
					if (!moved && from === n.path) continue;
					const href = relativeHref(n.path, dest.path) + (dest.heading ? `#${encodeURIComponent(dest.heading)}` : "");
					text = `${link.embed ? "!" : ""}[${link.alias ?? ""}](${href})`;
				} else if (link.target.includes("/")) {
					if (!moved) continue;
					const vaultStyle = link.target.replace(/^\//, "").startsWith(`${NOTES_FOLDER}/`);
					const target = (vaultStyle ? `${NOTES_FOLDER}/` : "") + dest.path.slice(0, -3);
					text = wikiLink(target, dest.heading, link.alias);
				} else {
					if (!moved) continue;
					text = wikiLink(noteName(dest.path), dest.heading, link.alias);
				}
				if (text !== body.slice(link.start, link.end)) {
					out = out.slice(0, link.start) + text + out.slice(link.end);
					changed = true;
				}
			}
			return out;
		})();
		if (changed) rec.write(n.path, withBody(n.text, next));
	}
}

function allNotePaths(root: string): string[] {
	return scan(root, null).notes.map((n) => n.path);
}

// ─── Move ────────────────────────────────────────────────────────────────────

export type SessionOwnershipCheck = (chatId: string) => boolean;

function move(from: string, toFolder: string, options?: { ownsSession?: SessionOwnershipCheck }): { path: string } {
	const { root } = requireRoot();
	const isNote = from.endsWith(".md");
	const srcAbs = isNote ? absNote(root, from) : absFolder(root, from);
	if (!from || !fs.existsSync(/* turbopackIgnore: true */ srcAbs)) throw new NotesError(404, "That item no longer exists.");
	const destDir = absFolder(root, toFolder);
	if (!isDir(destDir)) throw new NotesError(404, "That folder no longer exists.");
	if (!isNote && isWithinFolder(toFolder, from)) throw new NotesError(400, "A folder can't be moved into itself.");
	const base = from.split("/").pop()!;
	const to = joinPath(toFolder, base);
	if (to === from) return { path: from };
	const destAbs = isNote ? absNote(root, to) : absFolder(root, to);
	if (fs.existsSync(/* turbopackIgnore: true */ destAbs)) throw new NotesError(409, `"${isNote ? noteName(from) : base}" already exists in that folder.`);

	const oldPaths = allNotePaths(root);
	const map = new Map<string, string>();
	for (const p of oldPaths) {
		if (isNote ? p === from : isWithinFolder(p, from)) map.set(p, to + p.slice(from.length));
	}
	fs.renameSync(/* turbopackIgnore: true */ srcAbs, destAbs);
	// Sessions' home folders follow a moved folder (synced files only when owned).
	if (!isNote) retargetHomes(from, to, options?.ownsSession);
	const reverse = new Map([...map].map(([a, b]) => [b, a]));
	const rec = new Recorder(root);
	fixLinks(root, rec, oldPaths, (cur) => reverse.get(cur) ?? cur, (t, h) => (map.has(t) ? { path: map.get(t)!, heading: h } : null));
	return { path: to };
}

// ─── Delete ──────────────────────────────────────────────────────────────────

/** What a folder holds, however deep: what deleting it would remove. Hidden
 *  (dot) entries aren't counted; they go with the folder all the same. */
function contents(rel: string): FolderContents {
	const { root } = requireRoot();
	if (!rel) throw new NotesError(400, "Invalid folder path.");
	const abs = absFolder(root, rel);
	if (!isDir(abs)) throw new NotesError(404, "That folder no longer exists.");
	const out: FolderContents = { notes: 0, folders: 0, files: 0 };
	const walk = (dir: string, depth: number) => {
		if (depth > MAX_DEPTH) return;
		let entries: fs.Dirent[];
		try { entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			if (e.name.startsWith(".")) continue;
			if (e.isDirectory()) {
				out.folders += 1;
				walk(path.join(/* turbopackIgnore: true */ dir, e.name), depth + 1);
			} else if (e.name.toLowerCase().endsWith(".md")) out.notes += 1;
			else out.files += 1;
		}
	};
	walk(abs, 0);
	return out;
}

/** Deletes a note, or a folder with everything in it, for good (owner's
 *  choice: no Undo, no trash; with Obsidian Sync the vault's own "Deleted
 *  files" list is the way back). Adds and changes no links: links to a
 *  deleted note are left as the learner wrote them. */
function remove(rel: string, options?: { ownsSession?: SessionOwnershipCheck }): { path: string } {
	const { root } = requireRoot();
	const isNote = rel.endsWith(".md");
	if (!rel) throw new NotesError(400, "The notes folder itself can't be deleted.");
	const abs = isNote ? absNote(root, rel) : absFolder(root, rel);
	let stat: fs.Stats;
	// lstat: a link is removed as a link, never followed.
	try { stat = fs.lstatSync(/* turbopackIgnore: true */ abs); } catch { throw new NotesError(404, "That item no longer exists."); }
	if (isNote ? !stat.isFile() : !stat.isDirectory()) throw new NotesError(404, "That item no longer exists.");
	const gone = allNotePaths(root).filter((p) => (isNote ? p === rel : isWithinFolder(p, rel)));
	fs.rmSync(/* turbopackIgnore: true */ abs, { recursive: !isNote, force: false });
	// Edits that were waiting for this vault must not bring a deleted note back.
	const vk = currentVaultKey();
	if (vk) {
		for (const p of gone) fs.rmSync(/* turbopackIgnore: true */ pendingFile(p, vk), { force: true });
	}
	// A session whose home folder is gone has no home folder again (synced files only when owned).
	if (!isNote) forgetHomes(rel, options?.ownsSession);
	cache().clear();
	return { path: rel };
}

// ─── Split / merge / extract ─────────────────────────────────────────────────

export interface SplitResult {
	opId: string;
	/** Where the original note (now the folder's summary) lives. */
	path: string;
	children: string[];
}

/**
 * Splits a note at its `## ` sections. "Voltage.md" becomes the folder
 * "Voltage/" holding "Voltage.md" (intro + sections left behind) and one
 * note per chosen section. Already a folder summary ("Voltage/Voltage.md")?
 * The children join that folder. Adds no links; rewrites the learner's
 * existing `[[Voltage#Section]]` links to the new notes.
 */
function split(rel: string, choices: readonly SplitChoice[], chatId: string | null): SplitResult {
	const { root } = requireRoot();
	const abs = absNote(root, rel);
	if (!fs.existsSync(/* turbopackIgnore: true */ abs)) throw new NotesError(404, "That note no longer exists.");
	if (!choices.length) throw new NotesError(400, "Pick at least one section.");
	const text = fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8");
	const body = noteBody(text);
	const { sections } = parseSections(body);
	const titles = new Set<string>();
	for (const c of choices) {
		if (!Number.isInteger(c.index) || c.index < 0 || c.index >= sections.length) throw new NotesError(400, "That section no longer exists. Reload the note.");
		assertName(c.title);
		const key = c.title.toLowerCase();
		if (titles.has(key)) throw new NotesError(400, `Two new notes are both named "${c.title}".`);
		titles.add(key);
	}
	const name = noteName(rel);
	const alreadySummary = folderOf(rel).split("/").pop() === name && folderOf(rel) !== "";
	const folder = alreadySummary ? folderOf(rel) : joinPath(folderOf(rel), name);
	const summaryPath = alreadySummary ? rel : joinPath(folder, `${name}.md`);
	if (!alreadySummary && fs.existsSync(/* turbopackIgnore: true */ absFolder(root, folder))) {
		throw new NotesError(409, `A folder named "${name}" already exists next to this note.`);
	}
	for (const c of choices) {
		const childPath = joinPath(folder, `${c.title}.md`);
		if (childPath.toLowerCase() === summaryPath.toLowerCase() || fs.existsSync(/* turbopackIgnore: true */ absNote(root, childPath))) {
			throw new NotesError(409, `"${c.title}" already exists in ${folder}/.`);
		}
	}

	const oldPaths = allNotePaths(root);
	const plan = planSplit(body, choices);
	const meta = readNoteMeta(text);
	const rec = new Recorder(root);
	const childMeta = addSession({ sessions: meta.sessions, parent: name }, chatId);
	const children: string[] = [];
	for (const child of plan.children) {
		const childPath = joinPath(folder, `${child.title}.md`);
		rec.write(childPath, withNoteMeta(child.body, childMeta));
		children.push(childPath);
	}
	const summaryText = withNoteMeta(withBody(text, plan.summaryBody), addSession(meta, chatId));
	if (summaryPath !== rel) rec.remove(rel);
	rec.write(summaryPath, summaryText);

	const headingTo = new Map(plan.children.map((c, i) => [c.heading.toLowerCase(), children[i]!]));
	fixLinks(
		root,
		rec,
		oldPaths,
		(cur) => (cur === summaryPath || children.includes(cur) ? rel : cur),
		(t, h) => {
			if (t !== rel) return null;
			if (h !== null && headingTo.has(h.toLowerCase())) return { path: headingTo.get(h.toLowerCase())!, heading: null };
			return summaryPath === rel ? null : { path: summaryPath, heading: h };
		},
	);
	return { opId: rec.commit(), path: summaryPath, children };
}

/**
 * Merges a split child back into its parent: the child's body becomes a
 * `## <child>` section of the folder's summary note, and the child file is
 * removed. When only the summary is left, it moves back out of the folder
 * (the exact reverse of a split). Links to the child become links to the
 * section.
 */
function merge(rel: string): { opId: string; path: string } {
	const { root } = requireRoot();
	const abs = absNote(root, rel);
	if (!fs.existsSync(/* turbopackIgnore: true */ abs)) throw new NotesError(404, "That note no longer exists.");
	const text = fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8");
	const meta = readNoteMeta(text);
	const folder = folderOf(rel);
	const folderName = folder.split("/").pop() ?? "";
	if (!meta.parent || !folder || meta.parent !== folderName) throw new NotesError(400, "This note wasn't split from a parent note in this folder.");
	const parentPath = joinPath(folder, `${folderName}.md`);
	const parentAbs = absNote(root, parentPath);
	const parentText = fs.existsSync(/* turbopackIgnore: true */ parentAbs) ? fs.readFileSync(/* turbopackIgnore: true */ parentAbs, "utf-8") : "";
	const childName = noteName(rel);

	const oldPaths = allNotePaths(root);
	const rec = new Recorder(root);
	const merged = mergeBodies(noteBody(parentText), childName, noteBody(text));
	const parentMeta = readNoteMeta(parentText);
	const sessions = [...new Set([...parentMeta.sessions, ...meta.sessions])];
	rec.write(parentPath, withNoteMeta(withBody(parentText, merged), { sessions, parent: parentMeta.parent }));
	rec.remove(rel);

	let finalParent = parentPath;
	const rest = fs.readdirSync(/* turbopackIgnore: true */ absFolder(root, folder)).filter((n) => !n.startsWith("."));
	const outer = folderOf(folder);
	const outPath = joinPath(outer, `${folderName}.md`);
	if (rest.length === 1 && rest[0] === `${folderName}.md` && !fs.existsSync(/* turbopackIgnore: true */ absNote(root, outPath))) {
		rec.write(outPath, fs.readFileSync(/* turbopackIgnore: true */ parentAbs, "utf-8"));
		rec.remove(parentPath);
		try { fs.rmdirSync(/* turbopackIgnore: true */ absFolder(root, folder)); } catch { /* keep */ }
		finalParent = outPath;
	}
	fixLinks(
		root,
		rec,
		oldPaths,
		(cur) => (cur === finalParent ? parentPath : cur),
		(t, h) => {
			if (t === rel) return { path: finalParent, heading: h ?? childName };
			if (t === parentPath && finalParent !== parentPath) return { path: finalParent, heading: h };
			return null;
		},
	);
	return { opId: rec.commit(), path: finalParent };
}

/** Moves the selected text [start, end) of a note's BODY into a new note in
 *  the same folder. The selection is removed; no link is left behind. */
function extract(rel: string, start: number, end: number, title: string, chatId: string | null): { opId: string; path: string } {
	assertName(title);
	const { root } = requireRoot();
	const abs = absNote(root, rel);
	if (!fs.existsSync(/* turbopackIgnore: true */ abs)) throw new NotesError(404, "That note no longer exists.");
	const text = fs.readFileSync(/* turbopackIgnore: true */ abs, "utf-8");
	const body = noteBody(text);
	if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > body.length || end <= start) {
		throw new NotesError(400, "Select some text first.");
	}
	const childPath = joinPath(folderOf(rel), `${title}.md`);
	if (fs.existsSync(/* turbopackIgnore: true */ absNote(root, childPath))) throw new NotesError(409, `A note named "${title}" already exists in this folder.`);
	const rec = new Recorder(root);
	const selected = body.slice(start, end).replace(/^\s+|\s+$/g, "");
	rec.write(childPath, withNoteMeta(`${selected}\n`, addSession({ sessions: readNoteMeta(text).sessions, parent: null }, chatId)));
	const before = body.slice(0, start).replace(/[ \t]+$/, "");
	const afterSel = body.slice(end).replace(/^[ \t]+/, "");
	const joiner = before && afterSel && !before.endsWith("\n") && !afterSel.startsWith("\n") ? " " : "";
	const rest = (before + joiner + afterSel).replace(/\n{3,}/g, "\n\n");
	rec.write(rel, withNoteMeta(withBody(text, rest), addSession(readNoteMeta(text), chatId)));
	return { opId: rec.commit(), path: childPath };
}

// ─── Attachments ─────────────────────────────────────────────────────────────

const MIME: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	avif: "image/avif",
};

function saveAttachment(noteRel: string, bytes: Buffer, ext: string, options?: { expectedVaultKey?: string | null }): { name: string; embed: string } {
	const e = ext.toLowerCase().replace(/^\./, "");
	if (!MIME[e] || e === "svg") throw new NotesError(400, "Only pasted images can be saved.");
	if (bytes.length === 0 || bytes.length > MAX_ASSET_BYTES) throw new NotesError(413, "That image is too large.");
	if (!isValidNotePath(noteRel)) throw new NotesError(400, "Invalid note path.");
	const s = readSettings();
	if (!s.vaultPath) throw new NotesError(409, "Choose your Obsidian vault folder first.");
	const { key: vk } = resolveVaultKeyState(s);
	assertExpectedVaultKey(options?.expectedVaultKey, vk, "uploading images");
	const { vault, vaultKey } = requireRoot();
	assertExpectedVaultKey(options?.expectedVaultKey, vaultKey, "uploading images");
	const folder = attachmentFolderFor(obsidianAttachmentSetting(vault), `${NOTES_FOLDER}/${noteRel}`);
	const dirAbs = folder ? path.join(/* turbopackIgnore: true */ vault, ...folder.split("/")) : vault;
	const realVault = fs.realpathSync.native(/* turbopackIgnore: true */ vault);
	fs.mkdirSync(/* turbopackIgnore: true */ dirAbs, { recursive: true });
	const relCheck = path.relative(realVault, fs.realpathSync.native(/* turbopackIgnore: true */ dirAbs));
	if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) throw new NotesError(400, "The attachments folder is outside the vault.");
	let name = pastedImageName(new Date(), e);
	for (let n = 1; fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dirAbs, name)); n++) name = pastedImageName(new Date(), e).replace(`.${e}`, ` ${n}.${e}`);
	fs.writeFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dirAbs, name), bytes);
	return { name, embed: `![[${name}]]` };
}

/** Finds an embedded image the way Obsidian does (vault-relative path, then
 *  by name: attachments folder, the note's folder, anywhere in the vault).
 *  Images only, inside the vault only. */
function asset(target: string, fromNoteRel: string): { bytes: Buffer; mime: string } | null {
	if (!isImageName(target) || target.includes("\0")) return null;
	const live = liveRoot();
	if (!live) return null;
	const realVault = fs.realpathSync.native(/* turbopackIgnore: true */ live.vault);
	const inVault = (abs: string) => {
		try {
			const r = path.relative(realVault, fs.realpathSync.native(/* turbopackIgnore: true */ abs));
			return !r.startsWith("..") && !path.isAbsolute(r);
		} catch { return false; }
	};
	const clean = target.replace(/\\/g, "/").replace(/^\/+/, "");
	const candidates: string[] = [];
	if (clean.includes("/")) {
		candidates.push(path.join(/* turbopackIgnore: true */ live.vault, ...clean.split("/")));
		candidates.push(path.join(/* turbopackIgnore: true */ live.root, ...folderOf(fromNoteRel).split("/").filter(Boolean), ...clean.split("/")));
	} else {
		const attach = attachmentFolderFor(obsidianAttachmentSetting(live.vault), `${NOTES_FOLDER}/${fromNoteRel}`);
		candidates.push(path.join(/* turbopackIgnore: true */ live.vault, ...attach.split("/").filter(Boolean), clean));
		candidates.push(path.join(/* turbopackIgnore: true */ live.root, ...folderOf(fromNoteRel).split("/").filter(Boolean), clean));
		candidates.push(path.join(/* turbopackIgnore: true */ live.vault, clean));
	}
	let found = candidates.find((c) => fs.existsSync(/* turbopackIgnore: true */ c) && fs.statSync(/* turbopackIgnore: true */ c).isFile() && inVault(c)) ?? null;
	if (!found && !clean.includes("/")) {
		let budget = 4000;
		const walk = (dir: string, depth: number): string | null => {
			if (depth > 8 || budget-- <= 0) return null;
			let entries: fs.Dirent[];
			try { entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true }); } catch { return null; }
			for (const e of entries) if (e.isFile() && e.name.toLowerCase() === clean.toLowerCase()) return path.join(/* turbopackIgnore: true */ dir, e.name);
			for (const e of entries) {
				if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
				const hit = walk(path.join(/* turbopackIgnore: true */ dir, e.name), depth + 1);
				if (hit) return hit;
			}
			return null;
		};
		const hit = walk(live.vault, 0);
		if (hit && inVault(hit)) found = hit;
	}
	if (!found) return null;
	const st = fs.statSync(/* turbopackIgnore: true */ found);
	if (st.size > MAX_ASSET_BYTES) return null;
	const ext = found.split(".").pop()!.toLowerCase();
	return { bytes: fs.readFileSync(/* turbopackIgnore: true */ found), mime: MIME[ext] ?? "application/octet-stream" };
}

// ─── Session home folders & local topic home defaults ────────────────────────

const SAFE_RECORD_ID = /^[A-Za-z0-9_-]+$/;
const TOPIC_HOME_VERSION = 1;
const SESSION_VAULTS_VERSION = 1;

interface SessionVaultOverride {
	homeFolder: string | null;
	cleared?: boolean;
	auto?: boolean;
	/** FORK (multi-session topics): topic folder id that owns an automatic default home. */
	topicId?: string;
}

interface SessionVaultEntry {
	/** Last vault that wrote the synced `sessions/<chatId>.json` file (legacy compat & attribution). */
	vaultKey?: string;
	/** Legacy compat: true when cleared in `vaultKey`. */
	cleared?: boolean;
	/** Last observed raw synced `sessions/<chatId>.json` homeFolder (null = absent). */
	lastSyncedHome?: string | null;
	/** Per-vault state keyed by vaultKey (remote vault id on server, canonical path on desktop). */
	byVault?: Record<string, SessionVaultOverride>;
}

interface SessionVaultsFile {
	version: number;
	sessions: Record<string, SessionVaultEntry>;
}

export interface TopicHomeState {
	homeFolder: string | null;
	deleted?: boolean;
}

interface TopicHomeFile {
	version: number;
	topicId: string;
	homes: Record<string, TopicHomeState>;
}

function remoteVaultKey(vaultId: string): string {
	return `r_${createHash("sha256").update(vaultId, "utf8").digest("hex").slice(0, 16)}`;
}

function vaultKeyOfPath(vaultPath: string) {
	const selected = path.resolve(/* turbopackIgnore: true */ vaultPath);
	let canonical = selected;
	let resolvedReal = false;
	try {
		canonical = fs.realpathSync.native(/* turbopackIgnore: true */ canonical);
		resolvedReal = true;
	} catch { /* offline: fall back to resolved path */ }
	if (process.platform === "win32") canonical = canonical.toLowerCase();
	return {
		key: `v_${createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 16)}`,
		resolvedReal,
		// A link (including any parent directory) may have changed targets
		// since a pre-upgrade edit was queued without a vault identity.
		direct: resolvedReal && path.relative(/* turbopackIgnore: true */ selected, canonical) === "",
	};
}

function publicVaultKey(vk: string | null): string | null {
	if (!vk) return null;
	return createHash("sha256").update(`lh-notes-vault\0${vk}`, "utf8").digest("hex").slice(0, 24);
}

function hasOtherVaultKey(targetKey: string): boolean {
	for (const { entry } of pendingEntries()) {
		if (entry.vaultKey && entry.vaultKey !== targetKey) return true;
	}
	const vaults = readSessionVaults();
	for (const entry of Object.values(vaults.sessions)) {
		if (entry.vaultKey && entry.vaultKey !== targetKey) return true;
		if (entry.byVault && Object.keys(entry.byVault).some((k) => k !== targetKey)) return true;
	}
	let topicNames: string[];
	try { topicNames = fs.readdirSync(/* turbopackIgnore: true */ dirs.topics()); } catch { topicNames = []; }
	for (const n of topicNames) {
		if (!n.endsWith(".json")) continue;
		const record = readTopicHomeFile(path.join(/* turbopackIgnore: true */ dirs.topics(), n));
		if (record && Object.keys(record.homes).some((k) => k !== targetKey)) return true;
	}
	return false;
}

/** FORK (multi-session topics): safely binds pre-change unkeyed pending edits
 *  to a prior desktop vault before its first switch, only when no other vault
 *  keys exist anywhere in local notes bookkeeping. Uncertain entries stay on disk. */
function tryBindLegacyPending(targetKey: string): void {
	const unkeyed = pendingEntries().filter((p) => !p.entry.vaultKey);
	if (!unkeyed.length) return;
	if (hasOtherVaultKey(targetKey)) return;
	for (const { entry, file } of unkeyed) {
		const dest = pendingFile(entry.path, targetKey);
		if (file === dest || fs.existsSync(/* turbopackIgnore: true */ dest)) continue;
		try {
			writePending({ ...entry, vaultKey: targetKey });
			fs.rmSync(/* turbopackIgnore: true */ file, { force: true });
		} catch { /* preserve unkeyed entry on disk */ }
	}
}

function resolveVaultKeyState(s: NotesSettings, inspectPending = false): { key: string | null; resolvedReal: boolean } {
	if (!s.vaultPath) return { key: null, resolvedReal: false };
	if (s.vaultId) return { key: remoteVaultKey(s.vaultId), resolvedReal: true };
	// In server mode the directory path is reused across remote vaults; without
	// a remote vault id the vault identity is unknown, so fail safe.
	if (process.env.LH_SERVER_MODE === "1") return { key: null, resolvedReal: false };
	const { key, resolvedReal, direct } = vaultKeyOfPath(s.vaultPath);
	if (resolvedReal) {
		if (!s.vaultKey && !s.vaultKeyPath && direct) {
			// Leave a legacy direct path eligible for migration when Notes
			// itself opens, even if a topic lookup happens first.
			if (!inspectPending) return { key, resolvedReal };
			tryBindLegacyPending(key);
		}
		if (s.vaultKey !== key || s.vaultKeyPath !== s.vaultPath) {
			try {
				writeSettings({ vaultPath: s.vaultPath, vaultKey: key, vaultKeyPath: s.vaultPath });
				cache().clear();
			} catch {
				// Fail closed if the verified identity could not be persisted.
				return { key: null, resolvedReal: false };
			}
		}
		return { key, resolvedReal: true };
	}
	if (s.vaultKey && s.vaultKeyPath === s.vaultPath) return { key: s.vaultKey, resolvedReal: false };
	return { key, resolvedReal: false };
}

function currentVaultKey(): string | null {
	return resolveVaultKeyState(readSettings()).key;
}

function vaultKey(): string | null {
	return publicVaultKey(currentVaultKey());
}

function readSessionVaults(): SessionVaultsFile {
	try {
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ dirs.sessionVaults(), "utf-8")) as { version?: unknown; sessions?: unknown };
		if (!raw || typeof raw !== "object" || !raw.sessions || typeof raw.sessions !== "object" || Array.isArray(raw.sessions)) {
			return { version: SESSION_VAULTS_VERSION, sessions: {} };
		}
		const sessions: Record<string, SessionVaultEntry> = {};
		for (const [id, value] of Object.entries(raw.sessions as Record<string, unknown>)) {
			if (!SAFE_RECORD_ID.test(id) || !value || typeof value !== "object" || Array.isArray(value)) continue;
			const v = value as { vaultKey?: unknown; cleared?: unknown; lastSyncedHome?: unknown; byVault?: unknown };
			const entry: SessionVaultEntry = {};
			if (typeof v.vaultKey === "string" && v.vaultKey) entry.vaultKey = v.vaultKey;
			if (v.cleared === true) entry.cleared = true;
			if (v.lastSyncedHome === null) entry.lastSyncedHome = null;
			else if (typeof v.lastSyncedHome === "string" && isValidFolderPath(v.lastSyncedHome)) entry.lastSyncedHome = v.lastSyncedHome;
			if (v.byVault && typeof v.byVault === "object" && !Array.isArray(v.byVault)) {
				const byVault: Record<string, SessionVaultOverride> = {};
				for (const [vk, ov] of Object.entries(v.byVault as Record<string, unknown>)) {
					if (!vk || !ov || typeof ov !== "object" || Array.isArray(ov)) continue;
					const o = ov as { homeFolder?: unknown; cleared?: unknown; auto?: unknown; topicId?: unknown };
					if (o.homeFolder === null) {
						byVault[vk] = o.cleared === true ? { homeFolder: null, cleared: true } : { homeFolder: null };
					} else if (typeof o.homeFolder === "string" && isValidFolderPath(o.homeFolder)) {
						if (o.auto === true) {
							const topicId = typeof o.topicId === "string" && o.topicId ? o.topicId : undefined;
							byVault[vk] = topicId ? { homeFolder: o.homeFolder, auto: true, topicId } : { homeFolder: o.homeFolder, auto: true };
						} else {
							byVault[vk] = { homeFolder: o.homeFolder };
						}
					}
				}
				if (Object.keys(byVault).length > 0) entry.byVault = byVault;
			}
			if (entry.vaultKey || entry.byVault || Object.hasOwn(entry, "lastSyncedHome")) {
				sessions[id] = entry;
			}
		}
		return { version: SESSION_VAULTS_VERSION, sessions };
	} catch {
		return { version: SESSION_VAULTS_VERSION, sessions: {} };
	}
}

function writeSessionVaults(file: SessionVaultsFile): void {
	fs.mkdirSync(/* turbopackIgnore: true */ dirs.root(), { recursive: true });
	writeFileAtomicSync(dirs.sessionVaults(), JSON.stringify(file, null, "\t"), { allowInPlaceFallback: true });
}

function deleteSessionVault(chatId: string): void {
	const file = readSessionVaults();
	if (!(chatId in file.sessions)) return;
	delete file.sessions[chatId];
	writeSessionVaults(file);
}

function hasOtherVaultHome(entry: SessionVaultEntry, vk: string): boolean {
	if (!entry.byVault) return false;
	return Object.entries(entry.byVault).some(([k, ov]) => k !== vk && ov.homeFolder !== null);
}

function isSyncedHomeInCurrentVault(entry: SessionVaultEntry | undefined, raw: string | null, vk: string): boolean {
	if (raw === null) return false;
	if (!entry) return true;
	const hasSnapshot = Object.hasOwn(entry, "lastSyncedHome");
	if (hasSnapshot && raw !== entry.lastSyncedHome) return true;
	if (!entry.vaultKey) return true;
	return entry.vaultKey === vk;
}

type SessionHomeSource = "local-explicit" | "local-auto" | "local-cleared" | "synced" | "other-vault" | "none";

export interface ResolvedSessionHome {
	homeFolder: string | null;
	source: SessionHomeSource;
	topicId?: string;
}

function resolveSessionHomeState(
	entry: SessionVaultEntry | undefined,
	raw: string | null,
	vk: string | null,
): { homeFolder: string | null; source: SessionHomeSource; topicId?: string; syncedReplaced: boolean } {
	if (!vk) {
		// Server mode without vault id or unconfigured with prior per-vault records: fail safe.
		if (process.env.LH_SERVER_MODE === "1" || entry) {
			return { homeFolder: null, source: "none", syncedReplaced: false };
		}
		if (raw !== null) return { homeFolder: raw, source: "synced", syncedReplaced: false };
		return { homeFolder: null, source: "none", syncedReplaced: false };
	}
	if (!entry) {
		// Protocol 3 sends only the relative path. Remember the first vault
		// where we observed it before any switch can reuse the same path.
		if (raw !== null) return { homeFolder: raw, source: "synced", syncedReplaced: true };
		return { homeFolder: null, source: "none", syncedReplaced: false };
	}
	const hasSnapshot = Object.hasOwn(entry, "lastSyncedHome");
	const syncedReplaced = hasSnapshot && raw !== entry.lastSyncedHome;
	if (syncedReplaced) {
		if (raw !== null) return { homeFolder: raw, source: "synced", syncedReplaced: true };
		return { homeFolder: null, source: "local-cleared", syncedReplaced: true };
	}
	const vaultOverride = entry.byVault && Object.hasOwn(entry.byVault, vk) ? entry.byVault[vk] : undefined;
	if (vaultOverride) {
		if (vaultOverride.homeFolder !== null) {
			return {
				homeFolder: vaultOverride.homeFolder,
				source: vaultOverride.auto ? "local-auto" : "local-explicit",
				...(vaultOverride.auto && vaultOverride.topicId ? { topicId: vaultOverride.topicId } : {}),
				syncedReplaced: false,
			};
		}
		if (vaultOverride.cleared === true) {
			return { homeFolder: null, source: "local-cleared", syncedReplaced: false };
		}
		return { homeFolder: null, source: "none", syncedReplaced: false };
	}
	if (entry.vaultKey === vk) {
		if (entry.cleared === true && raw === null) return { homeFolder: null, source: "local-cleared", syncedReplaced: false };
		if (raw !== null) return { homeFolder: raw, source: "local-explicit", syncedReplaced: false };
		return { homeFolder: null, source: "none", syncedReplaced: false };
	}
	if (entry.vaultKey && entry.vaultKey !== vk) {
		if ((raw !== null && !entry.cleared) || hasOtherVaultHome(entry, vk)) {
			return { homeFolder: null, source: "other-vault", syncedReplaced: false };
		}
		return { homeFolder: null, source: "none", syncedReplaced: false };
	}
	if (raw !== null) return { homeFolder: raw, source: "synced", syncedReplaced: true };
	if (hasOtherVaultHome(entry, vk)) return { homeFolder: null, source: "other-vault", syncedReplaced: false };
	return { homeFolder: null, source: "none", syncedReplaced: false };
}

/** FORK (multi-session topics): records a changed synced `sessions/<chatId>.json`
 *  once onto the active vault while retaining every other vault's local entry. */
function reconcileSyncedReplacement(
	file: SessionVaultsFile,
	chatId: string,
	entry: SessionVaultEntry | undefined,
	raw: string | null,
	vk: string,
): SessionVaultEntry {
	const byVault: Record<string, SessionVaultOverride> = { ...(entry?.byVault ?? {}) };
	const next: SessionVaultEntry =
		raw !== null
			? { vaultKey: vk, lastSyncedHome: raw, byVault: { ...byVault, [vk]: { homeFolder: raw } } }
			: { vaultKey: vk, cleared: true, lastSyncedHome: null, byVault: { ...byVault, [vk]: { homeFolder: null, cleared: true } } };
	file.sessions[chatId] = next;
	return next;
}

function getHomeState(chatId: string): ResolvedSessionHome {
	const raw = readRawHome(chatId);
	const vk = currentVaultKey();
	const file = readSessionVaults();
	const entry = file.sessions[chatId];
	const resolved = resolveSessionHomeState(entry, raw, vk);
	if (resolved.syncedReplaced && vk) {
		reconcileSyncedReplacement(file, chatId, entry, raw, vk);
		try { writeSessionVaults(file); } catch { /* retry reconciliation on next read */ }
	}
	return {
		homeFolder: resolved.homeFolder,
		source: resolved.source,
		...(resolved.topicId ? { topicId: resolved.topicId } : {}),
	};
}

function canWriteSyncedSession(chatId: string, ownsSession?: SessionOwnershipCheck): boolean {
	if (!ownsSession) return true;
	try { return ownsSession(chatId) === true; } catch { return false; }
}

function readRawHome(chatId: string): string | null {
	try {
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ homeFile(chatId), "utf-8")) as { homeFolder?: unknown };
		return typeof raw.homeFolder === "string" && isValidFolderPath(raw.homeFolder) ? raw.homeFolder : null;
	} catch {
		return null;
	}
}

function homeFile(chatId: string): string {
	if (!SAFE_RECORD_ID.test(chatId)) throw new NotesError(400, "Invalid chat id.");
	return path.join(/* turbopackIgnore: true */ dirs.sessions(), `${chatId}.json`);
}

function isSessionHomeFromOtherVault(chatId: string): boolean {
	if (!SAFE_RECORD_ID.test(chatId)) return false;
	const vk = currentVaultKey();
	if (!vk) return false;
	return getHomeState(chatId).source === "other-vault";
}

function isSessionHomeCleared(chatId: string): boolean {
	if (!SAFE_RECORD_ID.test(chatId)) return false;
	const vk = currentVaultKey();
	if (!vk) return false;
	return getHomeState(chatId).source === "local-cleared";
}

function getHome(chatId: string): string | null {
	return getHomeState(chatId).homeFolder;
}

function setHome(chatId: string, folder: string | null, options?: { explicit?: boolean }): void {
	if (folder !== null && !isValidFolderPath(folder)) throw new NotesError(400, "Invalid folder path.");
	const s = readSettings();
	const vk = currentVaultKey();
	if (s.vaultPath && !vk) {
		throw new NotesError(503, "Your vault identity isn't known yet.", { offline: true });
	}
	fs.mkdirSync(/* turbopackIgnore: true */ dirs.sessions(), { recursive: true });
	if (folder === null) {
		fs.rmSync(/* turbopackIgnore: true */ homeFile(chatId), { force: true });
		if (!vk) {
			deleteSessionVault(chatId);
			return;
		}
		const file = readSessionVaults();
		const prev = file.sessions[chatId];
		const byVault: Record<string, SessionVaultOverride> = { ...(prev?.byVault ?? {}) };
		if (options?.explicit) {
			byVault[vk] = { homeFolder: null, cleared: true };
			file.sessions[chatId] = { vaultKey: vk, cleared: true, lastSyncedHome: null, byVault };
		} else {
			delete byVault[vk];
			const next: SessionVaultEntry = { lastSyncedHome: null };
			if (prev?.vaultKey && prev.vaultKey !== vk) next.vaultKey = prev.vaultKey;
			if (prev?.vaultKey && prev.vaultKey !== vk && prev.cleared) next.cleared = true;
			if (Object.keys(byVault).length > 0) next.byVault = byVault;
			if (!next.vaultKey && !next.byVault) delete file.sessions[chatId];
			else file.sessions[chatId] = next;
		}
		writeSessionVaults(file);
		return;
	}
	writeFileAtomicSync(homeFile(chatId), JSON.stringify({ homeFolder: folder }, null, "\t"), { allowInPlaceFallback: true });
	if (vk) {
		const file = readSessionVaults();
		const prev = file.sessions[chatId];
		const byVault: Record<string, SessionVaultOverride> = { ...(prev?.byVault ?? {}) };
		byVault[vk] = { homeFolder: folder };
		file.sessions[chatId] = { vaultKey: vk, lastSyncedHome: folder, byVault };
		writeSessionVaults(file);
	}
}

/** FORK (multi-session topics): records an automatic topic home purely in
 *  local per-vault metadata bound to `topicId`. Never writes the synced
 *  `sessions/<chatId>.json` file and never overwrites an explicit override,
 *  clear, or synced home. */
function setAutoHome(chatId: string, folder: string, topicId?: string): void {
	if (!SAFE_RECORD_ID.test(chatId) || !isValidFolderPath(folder)) return;
	const vk = currentVaultKey();
	if (!vk) return;
	const file = readSessionVaults();
	const prev = file.sessions[chatId];
	const raw = readRawHome(chatId);
	const resolved = resolveSessionHomeState(prev, raw, vk);
	if (resolved.syncedReplaced) {
		reconcileSyncedReplacement(file, chatId, prev, raw, vk);
		try { writeSessionVaults(file); } catch { /* retry reconciliation on next read */ }
		return;
	}
	if (resolved.source === "local-explicit" || resolved.source === "local-cleared" || resolved.source === "synced") return;
	const boundTopic = typeof topicId === "string" && topicId.length > 0 ? topicId : undefined;
	if (resolved.source === "local-auto" && resolved.homeFolder === folder && resolved.topicId === boundTopic) return;
	const byVault: Record<string, SessionVaultOverride> = { ...(prev?.byVault ?? {}) };
	byVault[vk] = boundTopic ? { homeFolder: folder, auto: true, topicId: boundTopic } : { homeFolder: folder, auto: true };
	const next: SessionVaultEntry = {
		...(prev?.vaultKey ? { vaultKey: prev.vaultKey } : {}),
		...(prev?.cleared ? { cleared: true } : {}),
		lastSyncedHome: prev && Object.hasOwn(prev, "lastSyncedHome") ? prev.lastSyncedHome : raw,
		byVault,
	};
	file.sessions[chatId] = next;
	writeSessionVaults(file);
}

function topicFile(topicId: string): string {
	const stem = /^[A-Za-z0-9_-]{1,120}$/.test(topicId)
		? topicId
		: `h_${createHash("sha256").update(topicId, "utf8").digest("hex").slice(0, 32)}`;
	return path.join(/* turbopackIgnore: true */ dirs.topics(), `${stem}.json`);
}

function readTopicHomeFile(file: string): TopicHomeFile | null {
	try {
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")) as {
			version?: unknown;
			topicId?: unknown;
			homes?: unknown;
		};
		if (!raw || typeof raw !== "object" || typeof raw.topicId !== "string" || !raw.topicId) return null;
		if (!raw.homes || typeof raw.homes !== "object" || Array.isArray(raw.homes)) return null;
		const homes: Record<string, TopicHomeState> = {};
		for (const [k, value] of Object.entries(raw.homes as Record<string, unknown>)) {
			if (!value || typeof value !== "object" || Array.isArray(value)) continue;
			const v = value as { homeFolder?: unknown; deleted?: unknown };
			if (v.homeFolder === null) {
				homes[k] = v.deleted === true ? { homeFolder: null, deleted: true } : { homeFolder: null };
			} else if (typeof v.homeFolder === "string" && isValidFolderPath(v.homeFolder)) {
				homes[k] = { homeFolder: v.homeFolder };
			}
		}
		return { version: TOPIC_HOME_VERSION, topicId: raw.topicId, homes };
	} catch {
		return null;
	}
}

function writeTopicHomeFile(file: string, data: TopicHomeFile): void {
	fs.mkdirSync(/* turbopackIgnore: true */ dirs.topics(), { recursive: true });
	writeFileAtomicSync(file, JSON.stringify(data, null, "\t"), { allowInPlaceFallback: true });
}

function getTopicHomeState(topicId: string): TopicHomeState | null {
	if (!topicId) return null;
	const vk = currentVaultKey();
	if (!vk) return null;
	const record = readTopicHomeFile(topicFile(topicId));
	if (!record || record.topicId !== topicId) return null;
	return record.homes[vk] ?? null;
}

function setTopicHome(topicId: string, folder: string | null, options?: { deleted?: boolean }): void {
	if (!topicId) return;
	if (folder !== null && !isValidFolderPath(folder)) throw new NotesError(400, "Invalid folder path.");
	const vk = currentVaultKey();
	if (!vk) return;
	const file = topicFile(topicId);
	const current = readTopicHomeFile(file);
	const homes = current && current.topicId === topicId ? { ...current.homes } : {};
	if (folder === null) {
		if (options?.deleted) homes[vk] = { homeFolder: null, deleted: true };
		else delete homes[vk];
	} else {
		homes[vk] = { homeFolder: folder };
	}
	if (Object.keys(homes).length === 0) {
		fs.rmSync(/* turbopackIgnore: true */ file, { force: true });
		return;
	}
	writeTopicHomeFile(file, { version: TOPIC_HOME_VERSION, topicId, homes });
}

function listTopicHomes(): Array<{ topicId: string; homeFolder: string | null; deleted?: boolean }> {
	const vk = currentVaultKey();
	if (!vk) return [];
	let names: string[];
	try { names = fs.readdirSync(/* turbopackIgnore: true */ dirs.topics()); } catch { return []; }
	const out: Array<{ topicId: string; homeFolder: string | null; deleted?: boolean }> = [];
	for (const n of names) {
		if (!n.endsWith(".json")) continue;
		const record = readTopicHomeFile(path.join(/* turbopackIgnore: true */ dirs.topics(), n));
		if (!record) continue;
		const state = record.homes[vk];
		if (!state) continue;
		out.push({ topicId: record.topicId, ...state });
	}
	return out;
}

function sessionIdsForBookkeeping(vaults: SessionVaultsFile): string[] {
	const ids = new Set<string>();
	for (const id of Object.keys(vaults.sessions)) {
		if (SAFE_RECORD_ID.test(id)) ids.add(id);
	}
	let names: string[];
	try { names = fs.readdirSync(/* turbopackIgnore: true */ dirs.sessions()); } catch { names = []; }
	for (const n of names) {
		if (!n.endsWith(".json")) continue;
		const chatId = n.slice(0, -5);
		if (SAFE_RECORD_ID.test(chatId)) ids.add(chatId);
	}
	return [...ids];
}

function retargetHomes(from: string, to: string, ownsSession?: SessionOwnershipCheck): void {
	const vk = currentVaultKey();
	if (!vk) return;
	const vaults = readSessionVaults();
	let vaultsDirty = false;
	for (const chatId of sessionIdsForBookkeeping(vaults)) {
		const rawEntry = vaults.sessions[chatId];
		const raw = readRawHome(chatId);
		const resolved = resolveSessionHomeState(rawEntry, raw, vk);
		let entry = rawEntry;
		if (resolved.syncedReplaced) {
			entry = reconcileSyncedReplacement(vaults, chatId, rawEntry, raw, vk);
			vaultsDirty = true;
		}
		if (resolved.homeFolder === null || !isWithinFolder(resolved.homeFolder, from)) continue;
		const nextHome = to + resolved.homeFolder.slice(from.length);
		const syncedBelongsHere = raw !== null && isWithinFolder(raw, from) && isSyncedHomeInCurrentVault(entry, raw, vk);
		if (syncedBelongsHere && canWriteSyncedSession(chatId, ownsSession)) {
			fs.mkdirSync(/* turbopackIgnore: true */ dirs.sessions(), { recursive: true });
			writeFileAtomicSync(homeFile(chatId), JSON.stringify({ homeFolder: nextHome }, null, "\t"), { allowInPlaceFallback: true });
			const byVault: Record<string, SessionVaultOverride> = { ...(entry?.byVault ?? {}) };
			byVault[vk] = { homeFolder: nextHome };
			vaults.sessions[chatId] = { vaultKey: vk, lastSyncedHome: nextHome, byVault };
			vaultsDirty = true;
			continue;
		}
		// Local-only bookkeeping: never mutate synced session files owned elsewhere
		// or belonging to another vault.
		const prevOverride = entry?.byVault && Object.hasOwn(entry.byVault, vk) ? entry.byVault[vk] : undefined;
		const byVault: Record<string, SessionVaultOverride> = { ...(entry?.byVault ?? {}) };
		byVault[vk] = prevOverride?.auto
			? { homeFolder: nextHome, auto: true, ...(prevOverride.topicId ? { topicId: prevOverride.topicId } : {}) }
			: { homeFolder: nextHome };
		const next: SessionVaultEntry = {
			...(entry?.vaultKey ? { vaultKey: entry.vaultKey } : syncedBelongsHere ? { vaultKey: vk } : {}),
			...(entry?.cleared ? { cleared: true } : {}),
			lastSyncedHome:
				entry && Object.hasOwn(entry, "lastSyncedHome") && !resolved.syncedReplaced
					? entry.lastSyncedHome
					: raw,
			byVault,
		};
		vaults.sessions[chatId] = next;
		vaultsDirty = true;
	}
	if (vaultsDirty) writeSessionVaults(vaults);
	let topicNames: string[];
	try { topicNames = fs.readdirSync(/* turbopackIgnore: true */ dirs.topics()); } catch { return; }
	for (const n of topicNames) {
		if (!n.endsWith(".json")) continue;
		const record = readTopicHomeFile(path.join(/* turbopackIgnore: true */ dirs.topics(), n));
		const state = record?.homes[vk];
		if (record && state?.homeFolder !== null && state?.homeFolder !== undefined && isWithinFolder(state.homeFolder, from)) {
			setTopicHome(record.topicId, to + state.homeFolder.slice(from.length));
		}
	}
}

function forgetHomes(folder: string, ownsSession?: SessionOwnershipCheck): void {
	const vk = currentVaultKey();
	if (!vk) return;
	const vaults = readSessionVaults();
	let vaultsDirty = false;
	for (const chatId of sessionIdsForBookkeeping(vaults)) {
		const rawEntry = vaults.sessions[chatId];
		const raw = readRawHome(chatId);
		const resolved = resolveSessionHomeState(rawEntry, raw, vk);
		let entry = rawEntry;
		if (resolved.syncedReplaced) {
			entry = reconcileSyncedReplacement(vaults, chatId, rawEntry, raw, vk);
			vaultsDirty = true;
		}
		if (resolved.homeFolder === null || !isWithinFolder(resolved.homeFolder, folder)) continue;
		const syncedAttributedHere = raw !== null && isSyncedHomeInCurrentVault(entry, raw, vk);
		if (syncedAttributedHere && canWriteSyncedSession(chatId, ownsSession)) {
			fs.rmSync(/* turbopackIgnore: true */ homeFile(chatId), { force: true });
			const byVault: Record<string, SessionVaultOverride> = { ...(entry?.byVault ?? {}) };
			delete byVault[vk];
			const next: SessionVaultEntry = { lastSyncedHome: null };
			if (entry?.vaultKey && entry.vaultKey !== vk) next.vaultKey = entry.vaultKey;
			if (entry?.vaultKey && entry.vaultKey !== vk && entry.cleared) next.cleared = true;
			if (Object.keys(byVault).length > 0) next.byVault = byVault;
			if (!next.vaultKey && !next.byVault) delete vaults.sessions[chatId];
			else vaults.sessions[chatId] = next;
			vaultsDirty = true;
			continue;
		}
		if (syncedAttributedHere) {
			// Non-owned synced session file stays untouched; keep local-only null for this vault.
			const byVault: Record<string, SessionVaultOverride> = { ...(entry?.byVault ?? {}) };
			byVault[vk] = { homeFolder: null };
			vaults.sessions[chatId] = {
				vaultKey: entry?.vaultKey ?? vk,
				...(entry?.cleared ? { cleared: true } : {}),
				lastSyncedHome:
					entry && Object.hasOwn(entry, "lastSyncedHome") && !resolved.syncedReplaced
						? entry.lastSyncedHome
						: raw,
				byVault,
			};
			vaultsDirty = true;
			continue;
		}
		const byVault: Record<string, SessionVaultOverride> = { ...(entry?.byVault ?? {}) };
		delete byVault[vk];
		if (!entry?.vaultKey && Object.keys(byVault).length === 0 && !Object.hasOwn(entry ?? {}, "lastSyncedHome")) {
			delete vaults.sessions[chatId];
		} else {
			const next: SessionVaultEntry = {
				...(entry?.vaultKey ? { vaultKey: entry.vaultKey } : {}),
				...(entry?.cleared ? { cleared: true } : {}),
				...(entry && Object.hasOwn(entry, "lastSyncedHome") ? { lastSyncedHome: entry.lastSyncedHome } : {}),
			};
			if (Object.keys(byVault).length > 0) next.byVault = byVault;
			if (!next.vaultKey && !next.byVault && !Object.hasOwn(next, "lastSyncedHome")) delete vaults.sessions[chatId];
			else vaults.sessions[chatId] = next;
		}
		vaultsDirty = true;
	}
	if (vaultsDirty) writeSessionVaults(vaults);
	let topicNames: string[];
	try { topicNames = fs.readdirSync(/* turbopackIgnore: true */ dirs.topics()); } catch { return; }
	for (const n of topicNames) {
		if (!n.endsWith(".json")) continue;
		const record = readTopicHomeFile(path.join(/* turbopackIgnore: true */ dirs.topics(), n));
		const state = record?.homes[vk];
		if (record && state?.homeFolder !== null && state?.homeFolder !== undefined && isWithinFolder(state.homeFolder, folder)) {
			setTopicHome(record.topicId, null, { deleted: true });
		}
	}
}

/** Session deletion: the notes stay (they belong to topics, not sessions);
 *  only the session's home-folder bookkeeping goes. */
function discardSession(chatId: string): void {
	try { fs.rmSync(/* turbopackIgnore: true */ homeFile(chatId), { force: true }); } catch { /* invalid id: nothing stored */ }
	if (SAFE_RECORD_ID.test(chatId)) {
		try { deleteSessionVault(chatId); } catch { /* best-effort bookkeeping cleanup */ }
	}
}

// ─── Vault choice ────────────────────────────────────────────────────────────

function setVault(input: string, options?: { vaultId?: string }): NotesStatus {
	const raw = expandHome(input.trim());
	if (!raw || raw.includes("\0") || !path.isAbsolute(raw)) throw new NotesError(400, "Enter the full path to your vault folder.");
	if (options?.vaultId !== undefined && !validVaultId(options.vaultId)) throw new NotesError(400, "Invalid vault id.");
	if (process.env.LH_SERVER_MODE === "1" && !options?.vaultId) {
		throw new NotesError(503, "Your vault identity isn't known yet.", { offline: true });
	}
	const vault = path.resolve(/* turbopackIgnore: true */ raw);
	if (!isDir(vault)) throw new NotesError(404, "That folder doesn't exist.");
	if (path.resolve(/* turbopackIgnore: true */ vault) === path.resolve(/* turbopackIgnore: true */ PATHS.data) || vault.startsWith(path.resolve(/* turbopackIgnore: true */ PATHS.data) + path.sep)) {
		throw new NotesError(400, "Pick your Obsidian vault, not LearnHarness's data folder.");
	}
	const prev = readSettings();
	if (process.env.LH_SERVER_MODE !== "1" && prev.vaultPath && !prev.vaultId && !prev.vaultKey && !prev.vaultKeyPath) {
		const prior = vaultKeyOfPath(prev.vaultPath);
		if (prior.direct) tryBindLegacyPending(prior.key);
	}
	fs.mkdirSync(/* turbopackIgnore: true */ notesRootOf(vault), { recursive: true });
	if (options?.vaultId) {
		writeSettings({ vaultPath: vault, vaultId: options.vaultId });
	} else {
		const { key } = vaultKeyOfPath(vault);
		writeSettings({ vaultPath: vault, vaultKey: key, vaultKeyPath: vault });
	}
	cache().clear();
	return status();
}

/** The cloud server's vault was disconnected (src/server/obsidian-sync.ts):
 *  the drawer goes back to its connect prompt. */
function clearVault(): void {
	const s = readSettings();
	if (!s.vaultPath && !s.vaultId && !s.vaultKey && !s.vaultKeyPath) return;
	if (process.env.LH_SERVER_MODE !== "1" && s.vaultPath && !s.vaultId && !s.vaultKey && !s.vaultKeyPath) {
		const prior = vaultKeyOfPath(s.vaultPath);
		if (prior.direct) tryBindLegacyPending(prior.key);
	}
	writeSettings({ vaultPath: null });
	cache().clear();
}

export const notesStore = {
	status,
	vaultKey,
	listFolders,
	tree,
	read,
	save,
	create,
	createFolder,
	move,
	contents,
	remove,
	split,
	merge,
	extract,
	undo,
	saveAttachment,
	asset,
	getHome,
	getHomeState,
	setHome,
	setAutoHome,
	isSessionHomeCleared,
	isSessionHomeFromOtherVault,
	getTopicHomeState,
	setTopicHome,
	listTopicHomes,
	discardSession,
	setVault,
	clearVault,
	flushPending,
	inboxFolder: INBOX_FOLDER,
};

export type NotesStore = typeof notesStore;
