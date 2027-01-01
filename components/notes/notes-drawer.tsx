"use client";

/**
 * THE NOTES DRAWER — the learner's own notes beside the lesson, saved as
 * Markdown in their Obsidian vault (`<vault>/LearnHarness/`).
 *
 * PRIVACY LAW: nothing typed here reaches the teacher, the side tutor,
 * compaction or the knowledge graph. The drawer talks only to /api/notes
 * (src/server/notes.ts); the agents' file tools refuse the notes folder.
 *
 * Shape (owner-approved design, 2026-11-09): a full-height panel on the
 * right — header, the vault-offline banner, "This session / All topics",
 * search, the folding folder tree (drag and drop, ⋯ menus), then the open
 * note (CodeMirror Edit view or rendered Read view), the split
 * suggestion, "Linked from", and the save line.
 */

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ChevronsDownUpIcon,
	ExternalLinkIcon,
	FolderPlusIcon,
	MoreHorizontalIcon,
	PlusIcon,
	ScissorsIcon,
	SearchIcon,
	SettingsIcon,
	XIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
	folderOf,
	INBOX_FOLDER,
	isWithinFolder,
	longNoteVerdict,
	nameProblem,
	noteName,
	NOTES_FOLDER,
	OBSIDIAN_TEXT,
	obsidianUrl,
	parseSections,
	resolveLink,
	type FolderContents,
	type NoteLink,
	type NotesStatus,
	type NotesTree,
	kbdEventForAction,
} from "@/src/core";
import {
	chooseVault,
	createFolder,
	createNote,
	deleteItem,
	extractSelection,
	fetchTree,
	folderContents,
	getHomeFolder,
	mergeNote,
	moveItem,
	NotesRequestError,
	readNote,
	saveNote,
	setHomeFolder,
	splitNote,
	undoNotes,
	uploadImage,
} from "./notes-api";
import { NoteEditor, type NoteEditorHandle } from "./note-editor";
import { NoteReadView } from "./note-read-view";
import { DeleteDialog, MoveDialog, NameDialog, SplitDialog } from "./notes-dialogs";
import { buildTree, filterTree, itemName, NotesTreeView, PointMenu, type RowTarget, type TreeMenuItem } from "./notes-tree";
import { isPhoneNow, useIsPhone } from "@/components/phone/use-phone";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { useServerMode } from "@/components/settings/server-mode";

const TREE_POLL_MS = 4000;
const NOTE_POLL_MS = 2500;
const SAVE_DEBOUNCE_MS = 900;
/**
 * How long the message line stays before it goes by itself (it can always be
 * closed with its ✕). The owner's choices; every message used to stay 20
 * seconds, which was "way too long".
 *
 * - A message with Undo (a split, a merge, a selection moved to a new note)
 *   stays 20 seconds: its button is the only way to undo.
 * - Every other message goes after 5 seconds: "Moved …", "Deleted …", and
 *   the ones that say why something didn't happen.
 */
const TOAST_UNDO_MS = 20_000;
const TOAST_MS = 5_000;
export type NotesMessage = { text: string; opId?: string; reopen?: string; vaultKey?: string | null };
export function notesMessageMs(message: NotesMessage): number {
	return message.opId ? TOAST_UNDO_MS : TOAST_MS;
}
const MIN_WIDTH = 300;
const MAX_WIDTH = 720;
const VAULT_CHANGED_SAVE_ERROR = "Your vault changed. Your unsaved draft wasn’t saved here.";

function isVaultChangedError(e: unknown): boolean {
	return e instanceof NotesRequestError && e.status === 409 && e.body.vaultChanged === true;
}

function vaultScope(status: NotesStatus): string {
	if (!status.configured) return "unconfigured";
	if (status.vaultKey === undefined) return `path:${status.vaultPath ?? ""}`;
	if (status.vaultKey === null) return "unknown";
	return `key:${status.vaultKey}`;
}

function load<T>(key: string, fallback: T): T {
	try {
		const raw = window.localStorage.getItem(key);
		return raw === null ? fallback : (JSON.parse(raw) as T);
	} catch {
		return fallback;
	}
}

function store(key: string, value: unknown): void {
	try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

function message(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

interface OpenDoc {
	id: number;
	path: string;
	body: string;
	hash: string | null;
	pending: boolean;
	parent: string | null;
	vaultKey?: string | null;
}

interface NewBoxState {
	id: number;
	title: string;
	folder: string | null;
	touchedFolder: boolean;
	error: string | null;
	vaultKey: string | null | undefined;
	chatId: string;
}

type SaveState = "saved" | "saving" | "dirty" | "pending" | "error";

type Dialog =
	| { kind: "move"; item: string; vaultKey?: string | null }
	| { kind: "split"; checked: number[]; vaultKey?: string | null }
	| { kind: "folder"; parent: string; vaultKey?: string | null }
	| { kind: "delete"; item: string; contents: FolderContents | null; vaultKey?: string | null }
	| { kind: "extract"; start: number; end: number; vaultKey?: string | null };

/** The open/closed state lives with the chat (Notes chip + Ctrl+Shift+N);
 *  this hook persists it across sessions and app restarts. */
export function useNotesDrawerOpen(): [boolean, (next: boolean | ((v: boolean) => boolean)) => void] {
	const [open, setOpenState] = useState(false);
	// PHONE (Phase 3): the drawer fills the screen there, so it always starts
	// closed and its state isn't remembered.
	useEffect(() => {
		if (!isPhoneNow()) setOpenState(load("lh:notes-open", false));
	}, []);
	const setOpen = useCallback((next: boolean | ((v: boolean) => boolean)) => {
		setOpenState((prev) => {
			const v = typeof next === "function" ? next(prev) : next;
			if (!isPhoneNow()) store("lh:notes-open", v);
			return v;
		});
	}, []);
	return [open, setOpen];
}

export function NotesDrawer({ chatId, topicId, topicChatIds, onClose, closeRef, landInEditor = false }: {
	chatId: string;
	// FORK (multi-session topics): when set, scopes the session filter across all sessions in the Topic.
	topicId?: string;
	topicChatIds?: readonly string[];
	onClose: () => void;
	/** The chip and keyboard shortcut must use the drawer's save-before-close path too. */
	closeRef?: Ref<() => void>;
	/** Opened with the keyboard (Ctrl+Shift+N, owner's ask at the 0.6.0 merge,
	 *  in place of a second shortcut): the cursor lands in the note's editor,
	 *  or in the search box when no note is open. */
	landInEditor?: boolean;
}) {
	const [tree, setTree] = useState<NotesTree | null>(null);
	const [treeError, setTreeError] = useState<string | null>(null);
	const [setupOpen, setSetupOpen] = useState(false);
	const [view, setView] = useState<"session" | "all">(() => load("lh:notes-view", "all"));
	const [query, setQuery] = useState("");
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set(load<string[]>("lh:notes-expanded", [])));
	const [treeOpen, setTreeOpen] = useState<boolean>(() => load("lh:notes-tree-open", true));
	const [treeHeight, setTreeHeight] = useState<number>(() => load("lh:notes-tree-height", 240));
	const [width, setWidth] = useState<number>(() => load("lh:notes-width", 380));
	const [mode, setMode] = useState<"edit" | "read">(() => load("lh:notes-mode", "edit"));
	const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
	const [homeFolder, setHomeState] = useState<string | null>(null);
	const [openPath, setOpenPath] = useState<string | null>(() => load<string | null>(`lh:notes-open-note:${chatId}`, null));
	const [doc, setDoc] = useState<OpenDoc | null>(null);
	const [docError, setDocError] = useState<string | null>(null);
	const [saveState, setSaveState] = useState<SaveState>("saved");
	const [saveError, setSaveError] = useState<string | null>(null);
	const [vaultMismatch, setVaultMismatch] = useState(false);
	const [conflict, setConflict] = useState<{ body: string; hash: string } | null>(null);
	const [dialog, setDialog] = useState<Dialog | null>(null);
	const [toast, setToast] = useState<NotesMessage | null>(null);
	const [dismissed, setDismissed] = useState<string[]>(() => load("lh:notes-split-dismissed", []));
	const [selection, setSelection] = useState({ start: 0, end: 0 });
	const [newBox, setNewBox] = useState<NewBoxState | null>(null);
	const [noteMenu, setNoteMenu] = useState<{ x: number; y: number; docId: number; path: string; vaultKey?: string | null } | null>(null);

	// ─── Phone layout (cloud sync Phase 3, owner's choice) ──────────────────
	// The drawer fills the screen and shows one half at a time: the list,
	// then the note with "‹ Notes" to go back. It opens on the note last
	// open in this session, if any.
	const phone = useIsPhone();
	// CLOUD SERVER (cloud sync Phase 4): the vault is connected in Settings →
	// Obsidian, never by typing a folder path. undefined until mounted, so the
	// desktop's first frame is unchanged.
	const onServer = useServerMode() === true;
	const { open: openSettings } = useSettingsDialog();
	const [phoneScreen, setPhoneScreen] = useState<"list" | "note">(() => (openPath ? "note" : "list"));
	useEffect(() => {
		setPhoneScreen(openPath ? "note" : "list");
	}, [openPath]);
	const showNoteOnPhone = () => setPhoneScreen("note");

	const editorRef = useRef<NoteEditorHandle | null>(null);
	const docRef = useRef<OpenDoc | null>(null);
	docRef.current = doc;
	const chatIdRef = useRef(chatId);
	chatIdRef.current = chatId;
	const prevChatIdRef = useRef(chatId);
	const homeFolderRef = useRef(homeFolder);
	homeFolderRef.current = homeFolder;
	const selectedFolderRef = useRef(selectedFolder);
	selectedFolderRef.current = selectedFolder;
	const openPathRef = useRef(openPath);
	openPathRef.current = openPath;
	const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const inFlight = useRef<Promise<boolean> | null>(null);
	const moving = useRef<Promise<{ path: string }> | null>(null);
	const dirtyRef = useRef(false);
	/** Monotonic doc instance and edit counters keep late saves/loads from
	 *  overwriting a newer note instance or edits typed after send. */
	const docSeq = useRef(0);
	const newBoxSeq = useRef(0);
	const editGen = useRef(0);
	const loadGen = useRef(0);
	const navGen = useRef(0);
	const treeGen = useRef(0);
	const vaultGen = useRef(0);
	/** Bumped whenever a save starts or ends: a background read that began
	 *  before a save is stale and must not be treated as an Obsidian edit. */
	const saveGen = useRef(0);
	const homeGen = useRef(0);
	const resolvedHomeGen = useRef(-1);
	const vaultIdentityRef = useRef<string | null>(null);
	const vaultScopeRef = useRef<string | null>(null);
	const currentVaultKeyRef = useRef<string | null | undefined>(undefined);
	const refreshTreeRef = useRef<() => Promise<void>>(async () => {});
	const vaultMismatchRef = useRef(vaultMismatch);
	vaultMismatchRef.current = vaultMismatch;
	const conflictRef = useRef(conflict);
	conflictRef.current = conflict;

	const vaultKeyMatches = useCallback((expected: string | null | undefined): boolean => {
		if (expected === undefined || currentVaultKeyRef.current === undefined) return true;
		return expected === currentVaultKeyRef.current;
	}, []);

	const markVaultMismatch = useCallback(() => {
		vaultMismatchRef.current = true;
		setVaultMismatch(true);
		setSaveError(VAULT_CHANGED_SAVE_ERROR);
		setSaveState("error");
	}, []);

	const clearTransientUi = useCallback(() => {
		homeFolderRef.current = null;
		selectedFolderRef.current = null;
		setHomeState(null);
		setSelectedFolder(null);
		setNewBox(null);
		setDialog(null);
		setNoteMenu(null);
		setSelection({ start: 0, end: 0 });
		setToast(null);
	}, []);

	// ─── Persistence of view preferences ────────────────────────────────────
	useEffect(() => store("lh:notes-view", view), [view]);
	useEffect(() => store("lh:notes-expanded", [...expanded]), [expanded]);
	useEffect(() => store("lh:notes-tree-open", treeOpen), [treeOpen]);
	useEffect(() => store("lh:notes-tree-height", treeHeight), [treeHeight]);
	useEffect(() => store("lh:notes-width", width), [width]);
	useEffect(() => store("lh:notes-mode", mode), [mode]);
	useEffect(() => store(`lh:notes-open-note:${chatId}`, openPath), [chatId, openPath]);
	useEffect(() => store("lh:notes-split-dismissed", dismissed.slice(-300)), [dismissed]);

	// ─── The open note ──────────────────────────────────────────────────────
	const landRef = useRef(landInEditor);
	const searchRef = useRef<HTMLInputElement>(null);
	const loadNote = useCallback(async (p: string, allowRetry = true) => {
		const gen = ++loadGen.current;
		if (saveTimer.current) {
			clearTimeout(saveTimer.current);
			saveTimer.current = null;
		}
		try {
			const n = await readNote(p);
			if (loadGen.current !== gen) return;
			const liveKey = currentVaultKeyRef.current;
			if (n.vaultKey !== undefined && liveKey !== undefined && n.vaultKey !== liveKey) {
				void refreshTreeRef.current();
				if (allowRetry) {
					await loadNote(p, false);
					return;
				}
				if (!dirtyRef.current) {
					docRef.current = null;
					setDoc(null);
					vaultMismatchRef.current = false;
					setVaultMismatch(false);
					setDocError("Your vault changed. Try reloading this note.");
				}
				return;
			}
			dirtyRef.current = false;
			conflictRef.current = null;
			vaultMismatchRef.current = false;
			setConflict(null);
			setVaultMismatch(false);
			const loaded: OpenDoc = {
				id: ++docSeq.current,
				path: n.path,
				body: n.body,
				hash: n.hash,
				pending: n.pending,
				parent: n.parent,
				vaultKey: n.vaultKey,
			};
			docRef.current = loaded;
			setDoc(loaded);
			setSaveState(n.pending ? "pending" : "saved");
			setSaveError(null);
			setDocError(null);
		} catch (e) {
			if (loadGen.current !== gen) return;
			if (e instanceof NotesRequestError && e.status === 404) {
				dirtyRef.current = false;
				conflictRef.current = null;
				vaultMismatchRef.current = false;
				docRef.current = null;
				setDoc(null);
				setConflict(null);
				setVaultMismatch(false);
				setSaveError(null);
				setSaveState("saved");
				setOpenPath(null);
				setDocError(null);
			} else if (dirtyRef.current && docRef.current) {
				setSaveError(message(e));
				setSaveState("error");
			} else {
				dirtyRef.current = false;
				conflictRef.current = null;
				vaultMismatchRef.current = false;
				docRef.current = null;
				setDoc(null);
				setConflict(null);
				setVaultMismatch(false);
				setDocError(message(e));
			}
		}
	}, []);

	// ─── Tree ───────────────────────────────────────────────────────────────
	const refreshTree = useCallback(async () => {
		const gen = ++treeGen.current;
		try {
			const t = await fetchTree();
			if (treeGen.current !== gen) return;
			const nextKey = t.status.vaultKey;
			const prevKey = currentVaultKeyRef.current;
			const nextScope = vaultScope(t.status);
			const prevScope = vaultScopeRef.current;
			const scopeChanged = prevScope !== null && prevScope !== nextScope;
			vaultScopeRef.current = nextScope;
			if (nextKey !== undefined) currentVaultKeyRef.current = nextKey;
			if (scopeChanged) {
				vaultGen.current++;
				homeGen.current++;
				clearTransientUi();
			}
			// While the same vault is unreachable keep showing the last tree.
			// If the vault identity changed (or became unknown), never display the old vault's tree.
			setTree((prev) => {
				if (t.status.available || !prev) return t;
				return vaultScope(prev.status) === nextScope ? { ...prev, status: t.status } : t;
			});
			setTreeError(null);
			const d = docRef.current;
			if (d && d.vaultKey !== undefined && nextKey !== undefined) {
				if (d.vaultKey !== nextKey) {
					if (dirtyRef.current) {
						markVaultMismatch();
					} else if (prevKey !== nextKey) {
						void loadNote(d.path);
					}
				} else if (vaultMismatchRef.current) {
					vaultMismatchRef.current = false;
					setVaultMismatch(false);
					setSaveError(null);
					setSaveState(dirtyRef.current ? "dirty" : d.pending ? "pending" : "saved");
				}
			}
		} catch (e) {
			if (treeGen.current !== gen) return;
			setTreeError(message(e));
		}
	}, [clearTransientUi, loadNote, markVaultMismatch]);
	refreshTreeRef.current = refreshTree;

	useEffect(() => {
		const id = setInterval(() => {
			if (document.visibilityState === "visible") void refreshTree();
		}, TREE_POLL_MS);
		return () => clearInterval(id);
	}, [refreshTree]);

	const refreshHome = useCallback((syncTreeIfSet = false, treeReady?: Promise<void>) => {
		const gen = ++homeGen.current;
		const reqChatId = chatId;
		const reqVaultGen = vaultGen.current;
		const current = () => homeGen.current === gen && vaultGen.current === reqVaultGen && chatIdRef.current === reqChatId;
		void Promise.all([getHomeFolder(reqChatId), treeReady]).then(async ([home]) => {
			if (!home || !current()) return;
			// A vault switch can occur even during the first two parallel reads.
			// Retry once against the visible tree. Leave the choice unset if the
			// vault is still changing, and let the next tree refresh reconcile it.
			if (home.vaultKey !== undefined && currentVaultKeyRef.current === undefined) {
				await refreshTree();
				if (!current() || currentVaultKeyRef.current === undefined) return;
			}
			if (!vaultKeyMatches(home.vaultKey)) {
				home = await getHomeFolder(reqChatId);
				if (!home || !current()) return;
				if (!vaultKeyMatches(home.vaultKey)) {
					void refreshTree();
					return;
				}
			}
			const h = home.homeFolder;
			resolvedHomeGen.current = gen;
			homeFolderRef.current = h;
			setHomeState(h);
			setNewBox((cur) =>
				cur && !cur.touchedFolder && cur.chatId === reqChatId && selectedFolderRef.current === null && vaultKeyMatches(cur.vaultKey)
					? { ...cur, folder: h }
					: cur,
			);
			if (syncTreeIfSet && h !== null) void refreshTree();
		});
	}, [chatId, refreshTree, vaultKeyMatches]);

	const topicMembership = JSON.stringify([topicId, ...(topicChatIds ?? [])]);
	useEffect(() => {
		if (prevChatIdRef.current !== chatId) {
			prevChatIdRef.current = chatId;
			clearTransientUi();
			setOpenPath(load<string | null>(`lh:notes-open-note:${chatId}`, null));
		} else {
			homeFolderRef.current = null;
			setHomeState(null);
			setNewBox(cur => cur && !cur.touchedFolder && selectedFolderRef.current === null ? { ...cur, folder: null } : cur);
		}
		refreshHome(false, refreshTree());
		return () => {
			homeGen.current++;
		};
	}, [chatId, topicMembership, clearTransientUi, refreshHome, refreshTree]);

	// Re-fetch the effective home folder when the vault is attached, becomes
	// available again, or switches identity/paths (no extra fetch on initial
	// load or steady-state polling).
	const vaultIdentity = tree ? `${tree.status.configured}:${tree.status.available}:${tree.status.vaultKey ?? ""}:${tree.status.vaultPath ?? ""}` : null;
	useEffect(() => {
		if (!vaultIdentity) return;
		const prev = vaultIdentityRef.current;
		vaultIdentityRef.current = vaultIdentity;
		if (prev !== null && prev !== vaultIdentity) refreshHome(tree?.status.available === true);
	}, [vaultIdentity, tree?.status.available, refreshHome]);

	const status = tree?.status ?? null;
	const notes = useMemo(() => tree?.notes ?? [], [tree]);
	const paths = useMemo(() => notes.map((n) => n.path), [notes]);
	const folders = useMemo(() => {
		const set = new Set(tree?.folders ?? []);
		for (const p of paths) for (let f = folderOf(p); f; f = folderOf(f)) set.add(f);
		return [...set].sort((a, b) => a.localeCompare(b));
	}, [tree, paths]);

	// ─── Saving ─────────────────────────────────────────────────────────────
	const runSave = useCallback(async (): Promise<boolean> => {
		// A move can finish on disk before its response reaches this drawer.
		// Resolve the destination before saving any newer typing.
		if (moving.current) await moving.current.catch(() => {});
		const d = docRef.current;
		if (!d || !dirtyRef.current || conflictRef.current) return false;
		if (!vaultKeyMatches(d.vaultKey)) {
			markVaultMismatch();
			return false;
		}
		const sentEditGen = editGen.current;
		setSaveState("saving");
		saveGen.current++;
		try {
			const r = await saveNote(d.path, d.body, d.hash, chatId, d.vaultKey);
			saveGen.current++;
			if (docRef.current?.id !== d.id) return false;
			if (r.kind === "conflict") {
				dirtyRef.current = true;
				conflictRef.current = { body: r.body, hash: r.hash };
				setConflict({ body: r.body, hash: r.hash });
				setSaveState("dirty");
				return false;
			}
			const cur = docRef.current;
			docRef.current = { ...cur, hash: r.hash, pending: r.pending };
			setDoc((prev) => (prev && prev.id === d.id ? { ...prev, hash: r.hash, pending: r.pending } : prev));
			const typedMore = editGen.current !== sentEditGen;
			const vaultChangedSinceSend = !vaultKeyMatches(d.vaultKey);
			if (typedMore) {
				dirtyRef.current = true;
				if (vaultChangedSinceSend) {
					markVaultMismatch();
				} else {
					vaultMismatchRef.current = false;
					setVaultMismatch(false);
					setSaveError(null);
					setSaveState("dirty");
				}
				return true;
			}
			dirtyRef.current = false;
			if (vaultChangedSinceSend) {
				void loadNote(d.path);
				return true;
			}
			vaultMismatchRef.current = false;
			setVaultMismatch(false);
			setSaveError(null);
			setSaveState(r.pending ? "pending" : "saved");
			return true;
		} catch (e) {
			saveGen.current++;
			if (isVaultChangedError(e)) {
				if (docRef.current?.id === d.id) {
					dirtyRef.current = true;
					markVaultMismatch();
				}
				void refreshTree();
				return false;
			}
			if (docRef.current?.id === d.id) {
				dirtyRef.current = true;
				setSaveError(message(e));
				setSaveState("error");
			}
			return false;
		}
	}, [chatId, loadNote, markVaultMismatch, refreshTree, vaultKeyMatches]);

	/** Saves now and waits — before switching notes or a structural change. */
	const flush = useCallback(async () => {
		if (saveTimer.current) {
			clearTimeout(saveTimer.current);
			saveTimer.current = null;
		}
		while (true) {
			if (inFlight.current) {
				const ok = await inFlight.current;
				if (!ok) break;
				continue;
			}
			if (!dirtyRef.current || conflictRef.current || vaultMismatchRef.current) break;
			if (saveTimer.current) {
				clearTimeout(saveTimer.current);
				saveTimer.current = null;
			}
			const p = runSave();
			inFlight.current = p;
			let progressed = false;
			try {
				progressed = await p;
			} finally {
				if (inFlight.current === p) inFlight.current = null;
			}
			if (!progressed) break;
		}
	}, [runSave]);

	const schedule = useCallback(() => {
		if (saveTimer.current) clearTimeout(saveTimer.current);
		saveTimer.current = setTimeout(() => {
			saveTimer.current = null;
			const p = (inFlight.current ?? Promise.resolve(true)).then(() => runSave());
			inFlight.current = p;
			void p.finally(() => {
				if (inFlight.current === p) inFlight.current = null;
			});
		}, SAVE_DEBOUNCE_MS);
	}, [runSave]);

	useEffect(() => () => void flush(), [flush]);

	const onChange = useCallback(
		(body: string) => {
			const cur = docRef.current;
			if (!cur) return;
			loadGen.current++;
			editGen.current++;
			dirtyRef.current = true;
			docRef.current = { ...cur, body };
			setDoc((prev) => (prev && prev.id === cur.id ? { ...prev, body } : prev));
			if (!vaultKeyMatches(cur.vaultKey)) {
				markVaultMismatch();
			} else if (!vaultMismatchRef.current) {
				setSaveState("dirty");
				schedule();
			}
		},
		[markVaultMismatch, schedule, vaultKeyMatches],
	);

	useEffect(() => {
		if (!openPath) {
			docRef.current = null;
			setDoc(null);
			return;
		}
		if (docRef.current?.path !== openPath) void loadNote(openPath);
	}, [openPath, loadNote]);

	// Edits made in Obsidian show up here; unsaved drawer typing is never lost.
	useEffect(() => {
		if (!openPath) return;
		const id = setInterval(async () => {
			if (document.visibilityState !== "visible" || inFlight.current || moving.current || saveTimer.current) return;
			const d = docRef.current;
			if (!d || d.path !== openPath || d.pending) return;
			const gen = saveGen.current;
			const polledDocId = d.id;
			try {
				const n = await readNote(openPath);
				const cur = docRef.current;
				if (saveGen.current !== gen || !cur || cur.id !== polledDocId || cur.path !== openPath || inFlight.current) return;
				if (n.vaultKey !== undefined && cur.vaultKey !== undefined && n.vaultKey !== cur.vaultKey) {
					if (dirtyRef.current) {
						markVaultMismatch();
					} else {
						conflictRef.current = null;
						vaultMismatchRef.current = false;
						setConflict(null);
						setVaultMismatch(false);
						setSaveError(null);
						const loaded: OpenDoc = {
							id: ++docSeq.current,
							path: n.path,
							body: n.body,
							hash: n.hash,
							pending: n.pending,
							parent: n.parent,
							vaultKey: n.vaultKey,
						};
						docRef.current = loaded;
						setDoc(loaded);
						setSaveState(n.pending ? "pending" : "saved");
					}
					void refreshTree();
					return;
				}
				if (n.hash === cur.hash) return;
				if (dirtyRef.current) {
					if (n.hash) {
						conflictRef.current = { body: n.body, hash: n.hash };
						setConflict({ body: n.body, hash: n.hash });
					}
				} else {
					const loaded: OpenDoc = {
						id: ++docSeq.current,
						path: n.path,
						body: n.body,
						hash: n.hash,
						pending: n.pending,
						parent: n.parent,
						vaultKey: n.vaultKey,
					};
					docRef.current = loaded;
					setDoc(loaded);
				}
			} catch (e) {
				if (e instanceof NotesRequestError && e.status === 404) {
					if (saveGen.current === gen && docRef.current?.id === polledDocId && !dirtyRef.current) setOpenPath(null);
					void refreshTree();
				}
			}
		}, NOTE_POLL_MS);
		return () => clearInterval(id);
	}, [markVaultMismatch, openPath, refreshTree]);

	const openNote = useCallback(
		async (p: string): Promise<boolean> => {
			const gen = ++navGen.current;
			if (vaultMismatchRef.current && dirtyRef.current) {
				showToast("Discard the unsaved draft from the previous vault first.");
				return false;
			}
			await flush();
			if (navGen.current !== gen) return false;
			if (vaultMismatchRef.current && dirtyRef.current) {
				showToast("Discard the unsaved draft from the previous vault first.");
				return false;
			}
			const cur = docRef.current;
			if (cur && p === cur.path) {
				if (!vaultKeyMatches(cur.vaultKey)) void loadNote(p);
				return true;
			}
			if (conflictRef.current && dirtyRef.current) {
				showToast("Resolve the “changed in Obsidian” notice first.");
				return false;
			}
			if (dirtyRef.current) {
				showToast("Couldn’t save your changes. Fix the error before switching notes.");
				return false;
			}
			setDialog(null);
			setNoteMenu(null);
			loadGen.current++;
			docRef.current = null;
			setDoc(null);
			setOpenPath(p);
			const f = folderOf(p);
			if (f) {
				setExpanded((prev) => {
					const next = new Set(prev);
					for (let x = f; x; x = folderOf(x)) next.add(x);
					return next;
				});
			}
			return true;
		},
		[flush, loadNote, vaultKeyMatches],
	);

	// ─── Opened with the keyboard: land in the editor ───────────────────────
	useEffect(() => {
		if (!landRef.current) return;
		if (openPath) {
			if (doc?.path !== openPath) return; // the note is still loading
			landRef.current = false;
			setMode("edit");
			setTimeout(() => editorRef.current?.focus(), 50);
		} else {
			if (!tree) return; // the list, and its search box, isn't on screen yet
			landRef.current = false;
			setTimeout(() => searchRef.current?.focus(), 0);
		}
	}, [doc, openPath, tree]);

	// ─── Actions ────────────────────────────────────────────────────────────
	const showToast = (text: string, opId?: string, reopen?: string, vaultKey?: string | null) =>
		setToast({ text, opId, reopen, vaultKey });
	useEffect(() => {
		if (!toast) return;
		const id = setTimeout(() => setToast(null), notesMessageMs(toast));
		return () => clearTimeout(id);
	}, [toast]);

	// FORK (multi-session topics): bind a form to its original lesson and
	// vault, including an A → B → A switch while a request is in flight.
	// Require a saved draft before operations that can replace the editor.
	const noteAction = (key = currentVaultKeyRef.current, lesson = chatIdRef.current) => {
		const generation = vaultGen.current;
		const current = () => generation === vaultGen.current && lesson === chatIdRef.current && vaultKeyMatches(key);
		const check = () => {
			if (current()) return;
			void refreshTree();
			throw new Error("Your vault or lesson changed. Reopen the action.");
		};
		const request = async <T,>(send: () => Promise<T>) => {
			check();
			try {
				return await send();
			} catch (e) {
				if (isVaultChangedError(e)) void refreshTree();
				throw e;
			}
		};
		const saveFirst = async (doc?: OpenDoc) => {
			check();
			await flush();
			check();
			if (vaultMismatchRef.current) throw new Error("Your vault changed. Resolve the unsaved draft first.");
			if (conflictRef.current) throw new Error("Resolve the “changed in Obsidian” notice first.");
			if (dirtyRef.current) throw new Error("Couldn’t save your changes. Resolve the error first.");
			if (doc && (docRef.current?.id !== doc.id || !vaultKeyMatches(doc.vaultKey))) {
				throw new Error("This note changed. Reopen the action.");
			}
		};
		return { key, lesson, current, request, saveFirst };
	};

	const doMove = async (from: string, to: string, expectedVaultKey?: string | null) => {
		const action = noteAction(expectedVaultKey);
		await action.saveFirst();
		if (moving.current) throw new Error("Finish moving the previous item first.");
		saveGen.current++;
		moving.current = action.request(() => moveItem(from, to, action.key));
		let path: string;
		try {
			({ path } = await moving.current);
		} finally {
			moving.current = null;
		}
		// The visible draft can belong to a different vault during a reload.
		// A move follows its own draft even if the tree has since switched.
		const current = docRef.current;
		const sameVault = !current || current.vaultKey === action.key;
		const followDraft = current && dirtyRef.current && sameVault && action.lesson === chatIdRef.current;
		const open = openPathRef.current;
		if (sameVault && (action.current() || followDraft) && open && from !== path &&
			(from.endsWith(".md") ? open === from : isWithinFolder(open, from))) {
			loadGen.current++;
			const nextOpen = path + open.slice(from.length);
			// Keep the edit and its base hash together. If the move rewrote
			// links, the usual conflict check will protect both versions.
			const draft = current?.path === open && dirtyRef.current ? { ...current, path: nextOpen } : null;
			docRef.current = draft;
			setDoc(draft);
			openPathRef.current = nextOpen;
			setOpenPath(nextOpen);
		}
		if (!action.current()) return;
		setSelectedFolder((s) => (s && !from.endsWith(".md") && isWithinFolder(s, from) ? path + s.slice(from.length) : s));
		refreshHome();
		await refreshTree();
		if (!action.current()) return;
		// After the refreshed list, in the same render: the folder it went
		// into opens together with the list's new order, so the rows slide
		// once from where they were to where they belong (notes-tree.tsx).
		setExpanded((prev) => {
			const next = new Set<string>();
			for (const e of prev) next.add(!from.endsWith(".md") && isWithinFolder(e, from) ? path + e.slice(from.length) : e);
			for (let x = to; x; x = folderOf(x)) next.add(x);
			return next;
		});
		showToast(`Moved “${itemName(from)}” to ${to ? `${to}/` : "the top level"}.`);
	};

	/** Delete for good (owner's choice: a confirm, no Undo). The open note goes
	 *  with it when it is the note or sits inside the folder; its unsaved
	 *  typing is dropped only once the vault confirms the delete. */
	const doDelete = async (item: string, expectedVaultKey?: string | null) => {
		const action = noteAction(expectedVaultKey);
		const isNote = item.endsWith(".md");
		const gone = (p: string | null | undefined) => !!p && (isNote ? p === item : isWithinFolder(p, item));
		const curDoc = docRef.current;
		const sameDocVault = !curDoc || curDoc.vaultKey === undefined || action.key === undefined || curDoc.vaultKey === action.key;
		const dropsOpenDoc = sameDocVault && (gone(curDoc?.path) || gone(openPathRef.current));
		const preDeleteDocId = curDoc?.id;
		if (dropsOpenDoc) {
			if (saveTimer.current) {
				clearTimeout(saveTimer.current);
				saveTimer.current = null;
			}
			if (inFlight.current) await inFlight.current.catch(() => undefined);
			if (vaultMismatchRef.current) throw new Error("Your vault changed. Try deleting it again.");
		}
		await action.request(() => deleteItem(item, action.key));
		if (!action.current()) return;
		if (dropsOpenDoc && docRef.current?.id === preDeleteDocId) {
			loadGen.current++;
			dirtyRef.current = false;
			conflictRef.current = null;
			vaultMismatchRef.current = false;
			docRef.current = null;
			setConflict(null);
			setVaultMismatch(false);
			setSaveError(null);
			setSaveState("saved");
			setDoc(null);
			setOpenPath(null);
		}
		if (!isNote) {
			setSelectedFolder((s) => (s && isWithinFolder(s, item) ? null : s));
			setExpanded((prev) => new Set([...prev].filter((e) => !isWithinFolder(e, item))));
			refreshHome();
		}
		await refreshTree();
		if (action.current()) showToast(`Deleted “${itemName(item)}”.`);
	};
	const askDelete = async (item: string, action: ReturnType<typeof noteAction>) => {
		try {
			const contents = item.endsWith(".md") ? null : await action.request(() => folderContents(item, action.key));
			if (action.current()) setDialog({ kind: "delete", item, contents, vaultKey: action.key });
		} catch (e) {
			if (action.current()) showToast(message(e));
		}
	};

	/** A drag in the list ended on another folder. True once the list shows
	 *  the move; false (with the reason shown) when it was refused. */
	const onDragMove = (from: string, to: string): Promise<boolean> =>
		doMove(from, to, currentVaultKeyRef.current).then(
			() => true,
			(e) => {
				showToast(message(e));
				return false;
			},
		);

	// Split, merge and undo can replace the open document. A late response
	// must leave a newer selection or newly typed text alone.
	const reloadAfterChange = async (path: string, current: () => boolean, before: OpenDoc | null) => {
		await refreshTree();
		if (!current() || docRef.current?.id !== before?.id || dirtyRef.current) return;
		setOpenPath(path);
		await loadNote(path);
	};

	const doSplit = async (choices: Array<{ index: number; title: string }>, expectedVaultKey?: string | null) => {
		const d = docRef.current;
		if (!d) return;
		const action = noteAction(expectedVaultKey === undefined ? d.vaultKey : expectedVaultKey);
		await action.saveFirst(d);
		const res = await action.request(() => splitNote(d.path, choices, action.lesson, action.key));
		if (!action.current()) return;
		setExpanded(prev => new Set([...prev, folderOf(res.path)]));
		await reloadAfterChange(res.path, action.current, d);
		if (action.current()) {
			showToast(`Split into ${res.children.length} new note${res.children.length === 1 ? "" : "s"}.`, res.opId, d.path, action.key);
		}
	};

	const doMerge = async (path?: string, expectedVaultKey?: string | null) => {
		const d = docRef.current;
		const target = path ?? d?.path;
		if (!target) return;
		const action = noteAction(expectedVaultKey === undefined && target === d?.path ? d.vaultKey : expectedVaultKey);
		try {
			await action.saveFirst();
			const res = await action.request(() => mergeNote(target, action.key));
			await reloadAfterChange(res.path, action.current, d);
			if (action.current()) {
				showToast(`Merged “${noteName(target)}” into “${noteName(res.path)}”.`, res.opId, target, action.key);
			}
		} catch (e) {
			if (action.current()) showToast(message(e));
		}
	};

	const doExtract = async (title: string, start: number, end: number, expectedVaultKey?: string | null) => {
		const d = docRef.current;
		if (!d) return;
		const action = noteAction(expectedVaultKey === undefined ? d.vaultKey : expectedVaultKey);
		await action.saveFirst(d);
		const res = await action.request(() => extractSelection(d.path, start, end, title, action.lesson, action.key));
		await reloadAfterChange(d.path, action.current, d);
		if (action.current()) showToast(`Moved the selection to “${title}”.`, res.opId, d.path, action.key);
	};

	const undo = async () => {
		if (!toast?.opId) return;
		const { opId, reopen } = toast;
		const action = noteAction(toast.vaultKey);
		const before = docRef.current;
		setToast(null);
		try {
			await action.saveFirst();
			await action.request(() => undoNotes(opId, action.key));
			if (reopen) await reloadAfterChange(reopen, action.current, before);
			else await refreshTree();
		} catch (e) {
			if (action.current()) showToast(message(e));
		}
	};

	const openInObsidian = (vaultRel: string) => {
		if (!status?.vaultName) return;
		window.open(obsidianUrl(status.vaultName, vaultRel), "_blank");
	};

	const onOpenLink = (link: Pick<NoteLink, "kind" | "target" | "heading">) => {
		const from = docRef.current?.path ?? "";
		const r = resolveLink(link, from, paths);
		if (r.kind === "note") void openNote(r.path);
		else openInObsidian(r.target);
	};

	const onPasteImage = async (file: File): Promise<string | null> => {
		const d = docRef.current;
		if (!d) return null;
		const sentDocId = d.id;
		const sentVaultKey = d.vaultKey;
		if (!vaultKeyMatches(sentVaultKey)) {
			markVaultMismatch();
			showToast("Your vault changed. Reload this note before adding images.");
			return null;
		}
		try {
			const r = await uploadImage(d.path, file, sentVaultKey);
			return r.embed;
		} catch (e) {
			if (isVaultChangedError(e)) {
				if (docRef.current?.id === sentDocId) markVaultMismatch();
				void refreshTree();
			}
			showToast(message(e));
			return null;
		}
	};

	// ─── New note ───────────────────────────────────────────────────────────
	const defaultFolder = selectedFolder ?? homeFolder;
	const startNewNote = () => {
		setNewBox({
			id: ++newBoxSeq.current,
			title: "",
			folder: defaultFolder,
			touchedFolder: false,
			error: null,
			vaultKey: currentVaultKeyRef.current,
			chatId: chatIdRef.current,
		});
	};

	const submitNewNote = async (folderOverride?: string) => {
		if (!newBox) return;
		const box = newBox;
		const action = noteAction(box.vaultKey, box.chatId);
		const closeForm = () => setNewBox(cur => cur?.id === box.id ? null : cur);
		const opHomeGen = homeGen.current;
		const title = box.title.trim();
		const problem = nameProblem(title);
		if (problem) return setNewBox({ ...box, error: problem });
		const folder = folderOverride ?? box.folder;
		if (folder === null) return setNewBox({ ...box, error: "Pick a folder, or put it in the Inbox." });
		const shouldSetHome = resolvedHomeGen.current === opHomeGen && homeFolderRef.current === null && folder !== INBOX_FOLDER;
		try {
			await action.saveFirst();
			if (homeGen.current !== opHomeGen) return closeForm();
			const res = await action.request(() => createNote(folder, title, action.lesson, action.key));
			if (!action.current()) return;
			if (shouldSetHome && homeFolderRef.current === null && homeGen.current === opHomeGen) {
				await action.request(() => setHomeFolder(action.lesson, folder, action.key));
				if (action.current() && homeGen.current === opHomeGen) {
					homeFolderRef.current = folder;
					setHomeState(folder);
				}
			}
			closeForm();
			await refreshTree();
			if (!action.current() || !await openNote(res.path) || !action.current()) return;
			setMode("edit");
			setTimeout(() => editorRef.current?.focus(), 50);
		} catch (e) {
			if (!action.current() || isVaultChangedError(e)) {
				closeForm();
				showToast("Your vault changed. Open New note again.");
				return;
			}
			setNewBox(cur => cur?.id === box.id ? { ...cur, error: message(e) } : cur);
		}
	};

	// ─── Menus ──────────────────────────────────────────────────────────────
	const menuFor = (t: RowTarget): TreeMenuItem[] => {
		const menu = noteAction();
		const vaultKey = menu.key;
		// Row menus can outlive their tree. Ignore a click from a prior vault.
		const choose = (run: () => void) => () => { if (menu.current()) run(); };
		if (t.kind === "note") {
			const n = t.note;
			const items: TreeMenuItem[] = [
				{ label: "Open", onSelect: choose(() => void openNote(n.path)) },
				{ label: "Move to…", onSelect: choose(() => setDialog({ kind: "move", item: n.path, vaultKey })) },
			];
			if (n.sections > 0) items.push({
				label: "Split note…",
				onSelect: choose(() => void openNote(n.path).then(opened => {
					if (opened && menu.current()) setDialog({ kind: "split", checked: [], vaultKey });
				})),
			});
			if (n.parent) items.push({ label: "Merge into parent", onSelect: choose(() => void doMerge(n.path, vaultKey)) });
			items.push({ label: "Open in Obsidian", onSelect: choose(() => openInObsidian(`${NOTES_FOLDER}/${n.path}`)) });
			items.push({ label: "Delete", danger: true, onSelect: choose(() => void askDelete(n.path, menu)) });
			return items;
		}
		const f = t.folder;
		return [
			{ label: "New note", onSelect: choose(() => setNewBox({
				id: ++newBoxSeq.current, title: "", folder: f.path, touchedFolder: true, error: null, vaultKey, chatId: menu.lesson,
			})) },
			{ label: "New folder", onSelect: choose(() => setDialog({ kind: "folder", parent: f.path, vaultKey })) },
			{ label: "Move to…", onSelect: choose(() => setDialog({ kind: "move", item: f.path, vaultKey })) },
			{
				label: homeFolder === f.path ? "This session's home folder" : "Make this the session's home folder",
				onSelect: choose(() => {
					const gen = ++homeGen.current;
					void menu.request(() => setHomeFolder(menu.lesson, f.path, vaultKey))
						.then(() => {
							if (!menu.current() || homeGen.current !== gen) return;
							homeFolderRef.current = f.path;
							setHomeState(f.path);
						})
						.catch(e => { if (menu.current()) showToast(message(e)); });
				}),
			},
			{ label: "Delete", danger: true, onSelect: choose(() => void askDelete(f.path, menu)) },
		];
	};

	// ─── The message line ───────────────────────────────────────────────────
	const toastBar = toast && (
		<div role="status" data-testid="notes-toast" data-stays-ms={notesMessageMs(toast)} className="mx-3 mb-2 flex shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs">
			<span className="flex-1 text-muted-foreground">{toast.text}</span>
			{toast.opId && (
				<button type="button" className="text-foreground underline" onClick={() => void undo()}>
					Undo
				</button>
			)}
			<button type="button" aria-label="Dismiss" className="text-muted-foreground hover:text-foreground" onClick={() => setToast(null)}>
				<XIcon className="size-3" />
			</button>
		</div>
	);

	// ─── Derived view ───────────────────────────────────────────────────────
	const fullTree = useMemo(() => buildTree(folders, notes), [folders, notes]);
	// FORK (multi-session topics): include notes edited across any valid session in the active Topic.
	const validTopicPeerIds = useMemo(
		() => (topicChatIds ?? []).filter((id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id)),
		[topicChatIds],
	);
	const isTopicScope = validTopicPeerIds.length > 0;
	const scopeIds = useMemo(
		() => new Set(isTopicScope ? [chatId, ...validTopicPeerIds] : [chatId]),
		[isTopicScope, validTopicPeerIds, chatId],
	);
	const scopedNotes = useMemo(
		() => notes.filter((n) => n.sessions.some((id) => scopeIds.has(id))),
		[notes, scopeIds],
	);
	const sessionTree = useMemo(
		() => filterTree(fullTree, (n) => n.sessions.some((id) => scopeIds.has(id))),
		[fullTree, scopeIds],
	);
	const q = query.trim().toLowerCase();
	const searchableNotes = view === "session" ? scopedNotes : notes;
	const results = useMemo(
		() => (q ? searchableNotes.filter((n) => n.name.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)) : undefined),
		[searchableNotes, q],
	);
	const searchLabel = view === "session" ? (isTopicScope ? "Search notes in this topic" : "Search notes in this session") : "Search notes in all topics";
	const resultsHeading = view === "session" ? (isTopicScope ? "Results in this topic" : "Results in this session") : "Results in all topics";
	const emptySearchText = view === "session" ? (isTopicScope ? "No notes match in this topic." : "No notes match in this session.") : "No notes match.";
	const shownTree = view === "session" ? sessionTree : fullTree;
	const verdict = useMemo(() => (doc ? longNoteVerdict(doc.body) : null), [doc]);
	const sections = useMemo(() => (doc ? parseSections(doc.body).sections.length : 0), [doc]);
	const backlinks = doc && tree ? (tree.backlinks[doc.path] ?? []) : [];
	const showSplitBanner = !!doc && !!verdict?.long && sections > 0 && !dismissed.includes(doc.path);

	// ─── Resizing ───────────────────────────────────────────────────────────
	const startWidthDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
		e.preventDefault();
		const startX = e.clientX;
		const startW = width;
		const move = (ev: PointerEvent) => setWidth(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startW + (startX - ev.clientX))));
		const up = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};
	const startTreeDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
		e.preventDefault();
		const startY = e.clientY;
		const startH = treeHeight;
		const move = (ev: PointerEvent) => setTreeHeight(Math.max(80, Math.min(640, startH + (ev.clientY - startY))));
		const up = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};

	const close = async () => {
		await flush();
		if (dirtyRef.current) {
			showNoteOnPhone();
			showToast("Your draft is still open. Resolve the save notice before closing Notes.");
			return;
		}
		onClose();
	};
	useImperativeHandle(closeRef, () => close);

	const discardAndClose = () => {
		if (saveTimer.current) clearTimeout(saveTimer.current);
		loadGen.current++;
		docRef.current = null;
		dirtyRef.current = false;
		onClose();
	};

	// On a phone the list has its own screen, so it never folds there; the
	// desktop's fold preference is untouched.
	const treeShown = phone || treeOpen;
	const needsSetup = setupOpen || (tree !== null && !tree.status.configured);
	const crumb = doc ? [NOTES_FOLDER, ...folderOf(doc.path).split("/").filter(Boolean)].join(" › ") : "";

	return (
		<aside
			aria-label="Notes"
			data-testid="notes-drawer"
			// PHONE hooks: app/phone.css makes this a full-screen drawer.
			data-phone="notes"
			data-phone-screen={phone ? phoneScreen : undefined}
			className="relative flex h-dvh shrink-0 flex-col border-l border-border bg-background"
			style={{ width }}
		>
			<div
				role="separator"
				aria-orientation="vertical"
				aria-label="Resize notes"
				data-phone="hide"
				onPointerDown={startWidthDrag}
				className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize"
			/>
			<header data-phone="notes-header" className="lh-drag lh-wco-gutter flex h-15 shrink-0 select-none items-center gap-2 border-b border-border pl-3">
				{phone && phoneScreen === "note" && (
					<button
						type="button"
						data-phone="notes-back"
						aria-label="Back to the note list"
						onClick={() => {
							void flush();
							setPhoneScreen("list");
						}}
						className="flex shrink-0 items-center gap-1 rounded-md py-1.5 pr-2 text-xs uppercase tracking-widest text-muted-foreground"
					>
						<ChevronLeftIcon className="size-4" aria-hidden />
						Notes
					</button>
				)}
				<span data-phone="notes-title" className="text-xs uppercase tracking-widest text-muted-foreground">Notes</span>
				{status?.vaultName && <span data-phone="notes-title" className="min-w-0 truncate text-xs text-muted-foreground">· {status.vaultName}</span>}
				<div className="min-w-2 flex-1" />
				<button
					type="button"
					onClick={startNewNote}
					data-phone="notes-list-action"
					disabled={!status?.configured}
					className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
				>
					<PlusIcon className="size-3" aria-hidden />
					New note
				</button>
				<button
					type="button"
					aria-label="New folder"
					data-phone="notes-list-action"
					title="New folder"
					disabled={!status?.configured}
					onClick={() => setDialog({ kind: "folder", parent: selectedFolder ?? "", vaultKey: currentVaultKeyRef.current })}
					className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
				>
					<FolderPlusIcon className="size-3.5" />
				</button>
				<button
					type="button"
					aria-label="Notes settings"
					data-phone="notes-list-action"
					title={onServer ? "Obsidian settings" : "Vault folder"}
					onClick={() => (onServer ? openSettings("obsidian") : setSetupOpen((v) => !v))}
					className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<SettingsIcon className="size-3.5" />
				</button>
				<button
					type="button"
					aria-label="Close notes"
					onClick={close}
					className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-3.5" />
				</button>
			</header>

			{needsSetup && doc && (vaultMismatch || conflict || saveState === "error" || saveState === "dirty") && (
				<div role="alert" data-testid="notes-disconnected-draft" className="mx-3 mt-3 shrink-0 rounded-lg border border-border bg-card p-3 text-xs">
					Reconnect the original vault to save this draft, or copy the text before discarding it.
					<pre className="my-2 max-h-32 select-text overflow-auto whitespace-pre-wrap break-words font-prose">{doc.body}</pre>
					<button type="button" className="underline underline-offset-2" onClick={discardAndClose}>
						Discard draft and close
					</button>
				</div>
			)}
			{needsSetup && onServer ? (
				<div className="flex flex-col items-start gap-3 p-4 text-sm" data-testid="notes-connect-obsidian">
					<div>
						<h2 className="text-sm font-semibold">Connect your Obsidian vault</h2>
						<p className="mt-1 text-xs leading-relaxed text-muted-foreground">Your notes live in your Obsidian vault. Connect it in Settings and they’ll appear here.</p>
					</div>
					<button
						type="button"
						onClick={() => openSettings("obsidian")}
						className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground transition-colors hover:bg-primary/90"
					>
						Open Settings
					</button>
				</div>
			) : needsSetup ? (
				<VaultSetup
					current={status?.vaultPath ?? null}
					onCancel={status?.configured ? () => setSetupOpen(false) : undefined}
					onChosen={async (p) => {
						await chooseVault(p);
						setSetupOpen(false);
						await refreshTree();
					}}
				/>
			) : tree === null ? (
				<div className="p-4 text-xs text-muted-foreground">{treeError ?? "Loading notes…"}</div>
			) : (
				<>
					{onServer && status?.sync === "stopped" && (
						<div role="status" data-testid="notes-not-syncing" className="mx-3 mt-3 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
							{OBSIDIAN_TEXT.notSyncing}{" "}
							<button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => openSettings("obsidian")}>Settings</button>
						</div>
					)}
					{status && !status.available && (
						<div role="status" className="mx-3 mt-3 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
							Your vault folder can’t be reached right now. Edits are kept here and written to the vault when it’s back
							{status.pending ? ` (${status.pending} note${status.pending === 1 ? "" : "s"} waiting)` : ""}.
						</div>
					)}
					{status && (status.unknownPending ?? 0) > 0 && (
						<div role="status" data-testid="notes-unknown-pending" className="mx-3 mt-3 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
							{status.unknownPending === 1
								? "1 saved offline edit couldn’t be matched to a vault and was kept on disk without changing your notes."
								: `${status.unknownPending} saved offline edits couldn’t be matched to a vault and were kept on disk without changing your notes.`}
						</div>
					)}

					{/* PHONE: the list half and the note half are grouped so a phone can
					    show one at a time. display:contents keeps the desktop layout
					    exactly as it was. */}
					<div data-phone="notes-list" className="contents">
					{newBox && (
						<NewNoteBox
							box={newBox}
							folders={folders}
							homeFolder={homeFolder}
							onChange={setNewBox}
							onCancel={() => setNewBox(null)}
							onSubmit={(f) => void submitNewNote(f)}
						/>
					)}

					<div data-phone="notes-filter" className="mx-3 mt-3 flex shrink-0 items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5">
							{(["session", "all"] as const).map((v) => (
							<button
								key={v}
								type="button"
								aria-pressed={view === v}
								onClick={() => setView(v)}
								className={cn(
									"flex-1 rounded-sm px-2 py-1 text-[11px] uppercase tracking-wider transition-colors",
									view === v ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
								)}
							>
								{v === "session" ? (isTopicScope ? "This topic" : "This session") : "All topics"}
							</button>
						))}
					</div>

					<label data-phone="notes-filter" className="relative mx-3 mt-2 block shrink-0">
							<span className="sr-only">{searchLabel}</span>
						<SearchIcon className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground/70" aria-hidden />
						<input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									e.stopPropagation();
									if (query) setQuery("");
									else (e.target as HTMLInputElement).blur();
								}
							}}
							ref={searchRef}
							placeholder="Search notes"
							className="h-6 w-full rounded-sm border border-border bg-background pl-6 pr-2 text-xs outline-none placeholder:text-muted-foreground/60 focus:border-ring"
						/>
					</label>

					<div data-phone="notes-tree-head" className="mx-3 mt-2 flex shrink-0 items-center gap-1">
							<button
								type="button"
								aria-expanded={treeShown}
								data-phone="notes-tree-toggle"
								onClick={() => setTreeOpen((v) => !v)}
							className="flex items-center gap-1 text-[11px] uppercase tracking-widest text-muted-foreground transition-colors hover:text-foreground"
						>
							<ChevronRightIcon className={cn("size-3 transition-transform", treeShown && "rotate-90")} aria-hidden />
							{q ? resultsHeading : view === "session" ? (isTopicScope ? "Notes from this topic" : "Notes from this session") : "Topics"}
						</button>
						<div className="flex-1" />
						{treeShown && !q && view === "all" && (
							<button
								type="button"
								onClick={() => setExpanded(new Set())}
								className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<ChevronsDownUpIcon className="size-3" aria-hidden />
								Collapse all
							</button>
						)}
					</div>

					{treeShown && (
						<>
							<div data-phone="notes-tree" className="mx-2 mt-1 shrink-0 overflow-y-auto" style={{ height: treeHeight }}>
								<NotesTreeView
									key={JSON.stringify([chatId, status && vaultScope(status)])}
									root={shownTree}
									flat={results}
									openPath={openPath}
									selectedFolder={selectedFolder}
									expanded={expanded}
									forceOpen={view === "session"}
									chatId={chatId}
									onToggleFolder={(p) =>
										setExpanded((prev) => {
											const next = new Set(prev);
											if (next.has(p)) next.delete(p);
											else next.add(p);
											return next;
										})
									}
									onSelectFolder={setSelectedFolder}
									onOpenNote={(p) => {
										showNoteOnPhone();
										void openNote(p);
									}}
									onMove={onDragMove}
									menuFor={menuFor}
									emptySearchText={emptySearchText}
								/>
							</div>
							<div
								role="separator"
								aria-orientation="horizontal"
								aria-label="Resize the notes tree"
								data-phone="hide"
								onPointerDown={startTreeDrag}
								className="mx-3 h-2 shrink-0 cursor-row-resize border-b border-border"
							/>
						</>
					)}
					{/* PHONE: the list has its own screen there, so the message line
					    shows on it too (its usual place is in the note half, which
					    the list screen hides). */}
					{phone && toastBar}
					</div>

					<div data-phone="notes-note" className="contents">
					<NoteArea
						doc={doc}
						docError={docError}
						crumb={crumb}
						mode={mode}
						onMode={setMode}
						paths={paths}
						editorRef={editorRef}
						onChange={onChange}
						onOpenLink={onOpenLink}
						onPasteImage={onPasteImage}
						onSelection={setSelection}
						onMoveSection={(i) => setDialog({ kind: "split", checked: [i], vaultKey: docRef.current?.vaultKey })}
						onMenu={(x, y) => {
							const cur = docRef.current;
							if (cur) setNoteMenu({ x, y, docId: cur.id, path: cur.path, vaultKey: cur.vaultKey });
						}}
					/>

					{doc && vaultMismatch && (
						<div role="alert" data-testid="notes-vault-changed" className="mx-3 mb-2 shrink-0 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
							Your vault changed while you had unsaved edits. Your draft was kept here and wasn’t saved to the new vault.
							<div className="mt-1.5 flex gap-3">
								<button
									type="button"
									className="text-foreground underline"
									onClick={() => void loadNote(doc.path)}
								>
									Discard draft and reload
								</button>
							</div>
						</div>
					)}

					{doc && !vaultMismatch && conflict && (
						<div role="alert" className="mx-3 mb-2 shrink-0 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
							This note changed in Obsidian while you were typing here.
							<div className="mt-1.5 flex gap-3">
								<button
									type="button"
									className="text-foreground underline"
									onClick={() => {
										if (saveTimer.current) {
											clearTimeout(saveTimer.current);
											saveTimer.current = null;
										}
										dirtyRef.current = false;
										editGen.current++;
										const next: OpenDoc = { ...doc, id: ++docSeq.current, body: conflict.body, hash: conflict.hash };
										docRef.current = next;
										setDoc(next);
										conflictRef.current = null;
										setConflict(null);
										setSaveState("saved");
									}}
								>
									Load Obsidian’s version
								</button>
								<button
									type="button"
									className="text-foreground underline"
									onClick={() => {
										const next: OpenDoc = { ...doc, id: ++docSeq.current, hash: conflict.hash };
										docRef.current = next;
										setDoc(next);
										setConflict(null);
										conflictRef.current = null;
										dirtyRef.current = true;
										void flush();
									}}
								>
									Keep mine
								</button>
							</div>
						</div>
					)}

					{showSplitBanner && doc && (
						<div className="mx-3 mb-2 flex shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
							<ScissorsIcon className="size-3.5 shrink-0" aria-hidden />
							<span className="flex-1">This note is getting long. Split it?</span>
							<button type="button" className="text-foreground underline" onClick={() => setDialog({ kind: "split", checked: [], vaultKey: doc.vaultKey })}>
								Split…
							</button>
							<button type="button" className="hover:text-foreground" onClick={() => setDismissed((d) => [...d, doc.path])}>
								Not now
							</button>
						</div>
					)}

					{doc && (
						<div className="mx-3 mb-2 shrink-0 text-xs">
							<div className="mb-1 text-[11px] uppercase tracking-widest text-muted-foreground">Linked from</div>
							{backlinks.length ? (
								<div className="flex flex-wrap gap-x-3 gap-y-1">
									{backlinks.map((b) => (
										<button key={b} type="button" onClick={() => void openNote(b)} className="truncate font-prose text-sm underline underline-offset-[3px]" title={b}>
											{noteName(b)}
										</button>
									))}
								</div>
							) : (
								<div className="text-muted-foreground">No notes link here yet.</div>
							)}
						</div>
					)}

					{toastBar}

					{doc && <SaveLine state={saveState} error={saveError} path={doc.path} />}
					</div>
				</>
			)}

			{noteMenu && doc && noteMenu.docId === doc.id && (
				<NoteMenu
					x={noteMenu.x}
					y={noteMenu.y}
					onClose={() => setNoteMenu(null)}
					items={[
						{
							label: "Move to…",
							onSelect: () => {
								if (vaultKeyMatches(noteMenu.vaultKey)) setDialog({ kind: "move", item: noteMenu.path, vaultKey: noteMenu.vaultKey });
							},
						},
						...(sections > 0
							? [
									{
										label: "Split note…",
										onSelect: () => {
											if (vaultKeyMatches(noteMenu.vaultKey)) setDialog({ kind: "split", checked: [], vaultKey: noteMenu.vaultKey });
										},
									},
								]
							: []),
						...(mode === "edit" && selection.end > selection.start
							? [
									{
										label: "Extract selection to new note…",
										onSelect: () => {
											if (vaultKeyMatches(noteMenu.vaultKey)) {
												setDialog({ kind: "extract", start: selection.start, end: selection.end, vaultKey: noteMenu.vaultKey });
											}
										},
									},
								]
							: []),
						...(doc.parent ? [{ label: "Merge into parent", onSelect: () => void doMerge(noteMenu.path, noteMenu.vaultKey) }] : []),
						{ label: "Open in Obsidian", onSelect: () => openInObsidian(`${NOTES_FOLDER}/${noteMenu.path}`) },
					]}
				/>
			)}

			{dialog?.kind === "move" && (
				<MoveDialog
					item={dialog.item}
					folders={folders}
					onClose={() => setDialog(null)}
					onMove={(to) => doMove(dialog.item, to, dialog.vaultKey)}
				/>
			)}
			{dialog?.kind === "split" && doc && (
				<SplitDialog
					path={doc.path}
					body={doc.body}
					allNotePaths={paths}
					initialChecked={dialog.checked.length ? dialog.checked : parseSections(doc.body).sections.map((_, i) => i)}
					onClose={() => setDialog(null)}
					onSplit={(choices) => doSplit(choices, dialog.vaultKey)}
				/>
			)}
			{dialog?.kind === "delete" && (
				<DeleteDialog
					name={itemName(dialog.item)}
					contents={dialog.contents}
					onClose={() => setDialog(null)}
					onDelete={() => doDelete(dialog.item, dialog.vaultKey)}
				/>
			)}
			{dialog?.kind === "folder" && (
				<NameDialog
					title="New folder"
					description={`Inside ${dialog.parent ? `${dialog.parent}/` : "LearnHarness/"}`}
					confirmLabel="Create folder"
					onClose={() => setDialog(null)}
					onConfirm={async (name) => {
						const action = noteAction(dialog.vaultKey);
						const res = await action.request(() => createFolder(dialog.parent, name, action.key));
						if (!action.current()) return;
						setExpanded(prev => new Set([...prev, dialog.parent, res.path].filter(Boolean)));
						setSelectedFolder(res.path);
						await refreshTree();
					}}
				/>
			)}
			{dialog?.kind === "extract" && doc && (
				<NameDialog
					title="Extract selection to a new note"
					description={`The selected text moves into a new note in ${folderOf(doc.path) || "LearnHarness"}/. No link is left behind.`}
					confirmLabel="Extract"
					onClose={() => setDialog(null)}
					onConfirm={(name) => doExtract(name, dialog.start, dialog.end, dialog.vaultKey)}
				/>
			)}
		</aside>
	);
}

// ─── Pieces ──────────────────────────────────────────────────────────────────

function NoteArea({
	doc,
	docError,
	crumb,
	mode,
	onMode,
	paths,
	editorRef,
	onChange,
	onOpenLink,
	onPasteImage,
	onSelection,
	onMoveSection,
	onMenu,
}: {
	doc: OpenDoc | null;
	docError: string | null;
	crumb: string;
	mode: "edit" | "read";
	onMode: (m: "edit" | "read") => void;
	paths: readonly string[];
	editorRef: React.MutableRefObject<NoteEditorHandle | null>;
	onChange: (body: string) => void;
	onOpenLink: (link: Pick<NoteLink, "kind" | "target" | "heading">) => void;
	onPasteImage: (file: File) => Promise<string | null>;
	onSelection: (r: { start: number; end: number }) => void;
	onMoveSection: (index: number) => void;
	onMenu: (x: number, y: number) => void;
}) {
	if (!doc) {
		return (
			<div className="flex min-h-0 flex-1 items-start p-4 text-xs text-muted-foreground">
				{docError ?? "Pick a note in the tree, or make a new one with New note."}
			</div>
		);
	}
	return (
		<div className="flex min-h-0 flex-1 flex-col px-4 pt-3">
			<div className="truncate text-xs text-muted-foreground">{crumb}</div>
			<div className="mb-1 flex items-center gap-2">
				<h2 className="min-w-0 flex-1 truncate font-prose text-xl [font-weight:900]">{noteName(doc.path)}</h2>
				<div className="flex shrink-0 items-center gap-0.5 rounded-md border border-border/60 p-0.5">
					{(["edit", "read"] as const).map((m) => (
						<button
							key={m}
							type="button"
							aria-pressed={mode === m}
							onClick={() => onMode(m)}
							className={cn(
								"rounded-sm px-2 py-0.5 text-[11px] uppercase tracking-wider transition-colors",
								mode === m ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
							)}
						>
							{m === "edit" ? "Edit" : "Read"}
						</button>
					))}
				</div>
				<button
					type="button"
					aria-label="Note actions"
					onClick={(e) => {
						const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
						onMenu(r.right - 200, r.bottom + 4);
					}}
					className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<MoreHorizontalIcon className="size-4" />
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{mode === "edit" ? (
					<NoteEditor
						docKey={doc.vaultKey ? `${doc.vaultKey}\0${doc.path}` : doc.path}
						value={doc.body}
						notePaths={paths}
						selfPath={doc.path}
						onChange={onChange}
						onOpenLink={onOpenLink}
						onPasteImage={onPasteImage}
						onSelection={onSelection}
						handleRef={editorRef}
					/>
				) : (
					<NoteReadView
						key={doc.vaultKey ? `${doc.vaultKey}\0${doc.path}` : doc.path}
						path={doc.path}
						body={doc.body}
						onOpenLink={onOpenLink}
						onMoveSection={onMoveSection}
					/>
				)}
			</div>
		</div>
	);
}

/** The open note's ⋯ menu, under its button (onMenu's point, kept 8 px
 *  from the window's left edge as before), on the host's menu layer. */
function NoteMenu({ x, y, items, onClose }: { x: number; y: number; items: TreeMenuItem[]; onClose: () => void }) {
	return (
		<PointMenu left={Math.max(8, x)} top={y} testid="notes-note-menu" menuClass="w-52 rounded-lg border border-border bg-popover p-1 shadow-lg" onClose={onClose}>
			{items.map((it) => (
				<button
					key={it.label}
					type="button"
					role="menuitem"
					onClick={() => {
						onClose();
						it.onSelect();
					}}
					className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent"
				>
					{it.label}
					{it.label === "Open in Obsidian" && <ExternalLinkIcon className="ml-auto size-3 text-muted-foreground" aria-hidden />}
				</button>
			))}
		</PointMenu>
	);
}

function SaveLine({ state, error, path }: { state: SaveState; error: string | null; path: string }) {
	const text =
		state === "saving"
			? "Saving…"
			: state === "dirty"
				? "Unsaved changes"
				: state === "pending"
					? "Kept here until your vault is back"
					: state === "error"
						? (error ?? "Couldn’t save. Retrying when you type again.")
						: `Saved · ${NOTES_FOLDER}/${path}`;
	return (
		<div
			role="status"
			className={cn("flex shrink-0 items-center gap-1.5 border-t border-border px-3 py-2 text-xs", state === "error" ? "text-destructive" : "text-muted-foreground")}
		>
			<span className="truncate" title={`${NOTES_FOLDER}/${path}`}>{text}</span>
		</div>
	);
}

function NewNoteBox({
	box,
	folders,
	homeFolder,
	onChange,
	onCancel,
	onSubmit,
}: {
	box: NewBoxState;
	folders: readonly string[];
	homeFolder: string | null;
	onChange: (b: NewBoxState) => void;
	onCancel: () => void;
	onSubmit: (folderOverride?: string) => void;
}) {
	const [manualPicking, setManualPicking] = useState(false);
	const picking = manualPicking || box.folder === null;
	const options = useMemo(() => ["", ...folders.filter((f) => f !== INBOX_FOLDER)], [folders]);
	return (
		<div className="mx-3 mt-3 shrink-0 rounded-lg border border-border bg-card p-2.5 text-xs">
			<label className="block">
				<span className="mb-1 block text-[11px] uppercase tracking-wider text-muted-foreground">New note</span>
				<input
					autoFocus
					value={box.title}
					placeholder="Note name"
					onChange={(e) => onChange({ ...box, title: e.target.value, error: null })}
					onKeyDown={(e) => {
						if (e.key === "Enter") onSubmit();
						if (e.key === "Escape") {
							e.stopPropagation();
							onCancel();
						}
					}}
					className="lh-input h-7 w-full rounded-md border border-input bg-background px-2 font-prose text-sm outline-none focus:border-ring"
				/>
			</label>
			<div className="mt-2 flex items-center gap-2 text-muted-foreground">
				<span className="shrink-0">Folder:</span>
				{picking ? (
					<select
						aria-label="Folder for the new note"
						value={box.folder ?? ""}
						onChange={(e) => onChange({ ...box, folder: e.target.value, touchedFolder: true, error: null })}
						className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-1 text-xs text-foreground outline-none"
					>
						{box.folder === null && <option value="">Choose a folder…</option>}
						{options.map((f) => (
							<option key={f || "(root)"} value={f}>
								{f ? `${f}/` : "LearnHarness/ (top level)"}
							</option>
						))}
					</select>
				) : (
					<>
						<span className="min-w-0 truncate text-foreground">
							{box.folder ? `${box.folder}/` : "LearnHarness/"}
							{box.folder !== null && box.folder === homeFolder ? " (session home)" : ""}
						</span>
						<button type="button" className="shrink-0 underline" onClick={() => setManualPicking(true)}>
							Change
						</button>
					</>
				)}
			</div>
			{box.error && <p role="alert" className="mt-1.5 text-destructive">{box.error}</p>}
			<div className="mt-2 flex items-center justify-end gap-1.5">
				{homeFolder === null && (
					<button type="button" onClick={() => onSubmit(INBOX_FOLDER)} className="mr-auto rounded-md px-2 py-1 text-muted-foreground underline hover:text-foreground">
						Skip: put it in the Inbox
					</button>
				)}
				<button type="button" onClick={onCancel} className="rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
					Cancel
				</button>
				<button
					type="button"
					onClick={() => onSubmit()}
					className="rounded-md bg-primary px-2.5 py-1 text-primary-foreground transition-colors hover:bg-primary/90"
				>
					Create
				</button>
			</div>
		</div>
	);
}

function VaultSetup({
	current,
	onCancel,
	onChosen,
}: {
	current: string | null;
	onCancel?: () => void;
	onChosen: (path: string) => Promise<void>;
}) {
	const [value, setValue] = useState(current ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const canPick = typeof window !== "undefined" && !!window.lh?.chooseAttachmentFolder;
	const submit = async (p: string) => {
		if (!p.trim()) return setError("Enter the full path to your vault folder.");
		setBusy(true);
		setError(null);
		try {
			await onChosen(p.trim());
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex flex-col gap-3 p-4 text-sm">
			<div>
				<h2 className="text-sm font-semibold">Your Obsidian vault</h2>
				<p className="mt-1 text-xs leading-relaxed text-muted-foreground">
					Notes are saved as Markdown in a <span className="text-foreground">LearnHarness</span> folder inside your vault, so Obsidian and this drawer edit the same files. The tutors can’t read them.
				</p>
			</div>
			{canPick && (
				<button
					type="button"
					disabled={busy}
					onClick={async () => {
						const p = await window.lh?.chooseAttachmentFolder?.();
						if (p) {
							setValue(p);
							await submit(p);
						}
					}}
					className="self-start rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
				>
					Choose folder…
				</button>
			)}
			<label className="block">
				<span className="mb-1 block text-xs text-muted-foreground">{canPick ? "Or paste the folder's path" : "The folder's full path"}</span>
				<input
					value={value}
					onChange={(e) => {
						setValue(e.target.value);
						setError(null);
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter") void submit(value);
					}}
					placeholder="C:\Users\you\Documents\My Vault"
					className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs outline-none placeholder:text-muted-foreground/60 focus:border-ring"
				/>
			</label>
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<div className="flex gap-2">
				<button
					type="button"
					disabled={busy}
					onClick={() => void submit(value)}
					className="rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-40"
				>
					{busy ? "Saving…" : "Use this folder"}
				</button>
				{onCancel && (
					<button type="button" onClick={onCancel} className="rounded-md px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						Cancel
					</button>
				)}
			</div>
		</div>
	);
}

