/**
 * FORK (multi-session topics): consistent local default Obsidian Notes home
 * across sessions linked to the same Topic folder.
 *
 * Privacy law: this module touches only folder names and local bookkeeping
 * under `<data>/notes/` (never note contents, chat transcripts, AI prompts,
 * or cloud-sync payloads).
 */

import { createHash } from "node:crypto";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { INBOX_FOLDER, isValidFolderPath, isValidName, NOTES_FOLDER } from "../core/notes.ts";
import type { ChatStore } from "../core/ports.ts";
import type { SourceFolder } from "../core/source-organization.ts";
import { topologicalUnitOrder } from "../core/topic.ts";
import { NotesError, type NotesStore } from "../store/notes.ts";
import { stores } from "./stores.ts";
import { holdsSession, releasingSession } from "./sync/engine.ts";
import { resolveTopicEvidence } from "./topic-view.ts";

const SAFE_CHAT_ID = /^[A-Za-z0-9_-]+$/;
const MAX_COLLISION_ATTEMPTS = 32;

export type TopicNotesPort = Pick<NotesStore, "getHome" | "setHome" | "tree" | "createFolder"> & {
	status?: NotesStore["status"];
	listFolders?: NotesStore["listFolders"];
	getHomeState?: NotesStore["getHomeState"];
	setAutoHome?: NotesStore["setAutoHome"];
	getTopicHomeState?: NotesStore["getTopicHomeState"];
	setTopicHome?: NotesStore["setTopicHome"];
	listTopicHomes?: NotesStore["listTopicHomes"];
	isSessionHomeCleared?: NotesStore["isSessionHomeCleared"];
	isSessionHomeFromOtherVault?: NotesStore["isSessionHomeFromOtherVault"];
	ownsSession?: (chatId: string) => boolean;
};

export interface EnsureTopicNotesOptions {
	chatStore?: ChatStore;
	knownRecord?: ChatRecord;
	evidence?: ReturnType<typeof resolveTopicEvidence>;
	/** When true (HTTP GET reads), never write synced session home files if the port lacks `setAutoHome`. */
	readOnly?: boolean;
}

export function sanitizeTopicNotesFolderName(title: string): string {
	const cleaned = title
		.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+/, "")
		.replace(/[. ]+$/, "")
		.slice(0, 120)
		.replace(/[. ]+$/, "")
		.trim();
	return cleaned && isValidName(cleaned) ? cleaned : "Topic Notes";
}

function normKey(folderPath: string): string {
	return folderPath.normalize("NFC").toLowerCase();
}

function isInboxFolder(folderPath: string): boolean {
	const first = folderPath.split("/")[0] ?? "";
	return normKey(first) === normKey(INBOX_FOLDER);
}

function topicFolderSuffix(topicId: string, attempt: number): string {
	const digest = createHash("sha256").update(topicId, "utf8").digest("hex");
	if (attempt <= 4) return digest.slice(0, 6 + (attempt - 1) * 2);
	return `${digest.slice(0, 6)}-${attempt - 3}`;
}

function topicFolderCandidate(baseName: string, topicId: string, attempt: number): string {
	if (attempt === 0) return baseName;
	const tag = ` (${topicFolderSuffix(topicId, attempt)})`;
	const maxBase = Math.max(1, 120 - tag.length);
	const trimmed = baseName.slice(0, maxBase).replace(/[. ]+$/, "").trim() || "Topic";
	const candidate = `${trimmed}${tag}`;
	return isValidName(candidate) ? candidate : `Topic Notes${tag}`;
}

function verifiedTopicChatIds(
	folder: SourceFolder,
	evidence: NonNullable<ReturnType<typeof resolveTopicEvidence>>,
	currentChatId: string,
): string[] | null {
	const unavailable = new Set(evidence.view.unavailable);
	const currentLesson = evidence.lessons.get(currentChatId);
	if (!currentLesson || currentLesson.folderId !== folder.id || !currentLesson.unitId) return null;
	if (unavailable.has(currentLesson.unitId)) return null;
	const unitSessions = evidence.view.folder.topic.unitSessions;
	const currentWinner = Object.hasOwn(unitSessions, currentLesson.unitId) ? unitSessions[currentLesson.unitId] : undefined;
	if (currentWinner !== currentChatId) return null;

	const seen = new Set<string>();
	const out: string[] = [];
	for (const unitId of topologicalUnitOrder(evidence.view.folder.topic.tree)) {
		if (unavailable.has(unitId)) continue;
		const peerId = Object.hasOwn(unitSessions, unitId) ? unitSessions[unitId] : undefined;
		if (typeof peerId !== "string" || !SAFE_CHAT_ID.test(peerId) || seen.has(peerId)) continue;
		const lesson = evidence.lessons.get(peerId);
		if (!lesson || lesson.folderId !== folder.id || lesson.unitId !== unitId) continue;
		seen.add(peerId);
		out.push(peerId);
	}
	return out;
}

function claimedByOtherTopics(notes: TopicNotesPort, topicId: string): Set<string> {
	const claimed = new Set<string>();
	const entries = notes.listTopicHomes?.() ?? [];
	for (const entry of entries) {
		if (entry.topicId !== topicId && entry.homeFolder) {
			claimed.add(normKey(entry.homeFolder));
		}
	}
	return claimed;
}

/**
 * Ensures a Topic folder has one consistent local default Notes home across its
 * verified live linked sessions without overwriting explicit per-session overrides,
 * touching sessions held/releasing elsewhere, flushing pending edits across vaults,
 * or colliding with existing/other-topic folders.
 *
 * Non-disruptive: returns null when live membership cannot be verified (missing,
 * mismatched, practice, or conflicting records), when the vault is unconfigured
 * or unavailable, or when the topic's Notes folder was intentionally deleted.
 */
export function ensureTopicNotesHome(
	notes: TopicNotesPort,
	folder: SourceFolder,
	chatId: string,
	options?: EnsureTopicNotesOptions,
): string | null {
	try {
		if (!folder?.topic || !folder.id || !SAFE_CHAT_ID.test(chatId)) return null;
		const status = notes.status?.({ includePending: false });
		if (status && (!status.configured || status.vaultKey === null)) return null;

		const evidence = options?.evidence !== undefined
			? options.evidence
			: resolveTopicEvidence(folder, options?.chatStore ?? stores.chatStore, options?.knownRecord);
		if (!evidence) return null;

		const peers = verifiedTopicChatIds(folder, evidence, chatId);
		if (!peers) return null;

		const owns = (id: string): boolean => (notes.ownsSession ? notes.ownsSession(id) : holdsSession(id) && !releasingSession(id));
		const canWriteHome = (id: string): boolean =>
			owns(id) && !notes.isSessionHomeCleared?.(id) && !notes.isSessionHomeFromOtherVault?.(id);
		const safeGetHomeState = (id: string): { homeFolder: string | null; source: "local-explicit" | "local-auto" | "local-cleared" | "synced" | "other-vault" | "none"; topicId?: string } => {
			if (!SAFE_CHAT_ID.test(id)) return { homeFolder: null, source: "none" };
			if (notes.getHomeState) {
				const state = notes.getHomeState(id);
				if (state.homeFolder !== null && !isValidFolderPath(state.homeFolder)) return { homeFolder: null, source: "none" };
				return state;
			}
			const h = notes.getHome(id);
			if (typeof h === "string" && isValidFolderPath(h)) return { homeFolder: h, source: "local-explicit" };
			return { homeFolder: null, source: "none" };
		};
		const homeForThisTopic = (id: string): string | null => {
			const state = safeGetHomeState(id);
			if (state.homeFolder === null) return null;
			if (state.source === "local-explicit" || state.source === "synced") return state.homeFolder;
			if (state.source === "local-auto" && state.topicId === folder.id) return state.homeFolder;
			return null;
		};
		const trySetHome = (id: string, target: string): void => {
			const cur = safeGetHomeState(id);
			if (cur.source === "local-explicit" || cur.source === "synced" || cur.source === "local-cleared") return;
			if (cur.source === "local-auto" && cur.topicId === folder.id && cur.homeFolder === target) return;
			if (notes.isSessionHomeCleared?.(id)) return;
			if (notes.setAutoHome) {
				try {
					notes.setAutoHome(id, target, folder.id);
				} catch {
					// Best-effort local metadata only.
				}
				return;
			}
			if (options?.readOnly || !canWriteHome(id)) return;
			try {
				notes.setHome(id, target);
			} catch {
				// Best-effort: never fail topic initialization/advancement.
			}
		};
		const readStatus = () => status ?? (notes.listFolders ? notes.listFolders().status : notes.tree().status);

		const existingState = safeGetHomeState(chatId);
		const topicState = notes.getTopicHomeState?.(folder.id) ?? null;

		if (existingState.source === "local-explicit" || existingState.source === "synced") {
			if (!topicState && notes.setTopicHome) {
				const st = readStatus();
				if (st.configured && st.vaultKey !== null) {
					const claimed = claimedByOtherTopics(notes, folder.id);
					const firstPeerHome = peers
						.map((id) => (id === chatId ? existingState.homeFolder : homeForThisTopic(id)))
						.find((h): h is string => h !== null && !isInboxFolder(h) && !claimed.has(normKey(h)));
					if (firstPeerHome !== undefined) {
						notes.setTopicHome(folder.id, firstPeerHome);
					}
				}
			}
			return existingState.homeFolder;
		}

		if (existingState.source === "local-cleared" || notes.isSessionHomeCleared?.(chatId)) return null;
		if (topicState?.deleted === true) return null;

		if (existingState.source === "local-auto" && existingState.topicId === folder.id && existingState.homeFolder !== null) {
			const st = readStatus();
			if (!st.configured || st.vaultKey === null) return null;
			return existingState.homeFolder;
		}

		let resolved: string | null = topicState?.homeFolder ?? null;

		if (resolved !== null) {
			const st = readStatus();
			if (!st.configured || st.vaultKey === null) return null;
		} else {
			const st = readStatus();
			if (!st.configured || !st.available || st.vaultKey === null) return null;

			const claimed = claimedByOtherTopics(notes, folder.id);
			for (const peerId of peers) {
				if (peerId === chatId) continue;
				const peerHome = homeForThisTopic(peerId);
				if (peerHome === null || isInboxFolder(peerHome)) continue;
				if (claimed.has(normKey(peerHome))) continue;
				resolved = peerHome;
				notes.setTopicHome?.(folder.id, resolved);
				break;
			}

			if (resolved === null) {
				const snapshot = notes.listFolders
					? { ...notes.listFolders(), notes: [] as Array<{ path: string }> }
					: notes.tree();
				if (!snapshot.status.configured || !snapshot.status.available || snapshot.status.vaultKey === null) return null;

				const taken = new Set<string>(claimed);
				taken.add(normKey(INBOX_FOLDER));
				if (snapshot.status.attachmentFolder.startsWith(`${NOTES_FOLDER}/`)) {
					const relAttach = snapshot.status.attachmentFolder.slice(NOTES_FOLDER.length + 1);
					const topAttach = relAttach.split("/")[0];
					if (topAttach) taken.add(normKey(topAttach));
				}
				for (const f of snapshot.folders) {
					taken.add(normKey(f));
					const top = f.split("/")[0];
					if (top) taken.add(normKey(top));
				}
				for (const n of snapshot.notes) {
					if (n.path.includes("/")) {
						const top = n.path.split("/")[0];
						if (top) taken.add(normKey(top));
					}
				}

				const baseName = sanitizeTopicNotesFolderName(folder.name);
				for (let attempt = 0; attempt < MAX_COLLISION_ATTEMPTS; attempt++) {
					const candidate = topicFolderCandidate(baseName, folder.id, attempt);
					if (taken.has(normKey(candidate))) continue;
					try {
						notes.createFolder("", candidate);
						resolved = candidate;
						notes.setTopicHome?.(folder.id, resolved);
						break;
					} catch (err) {
						if (err instanceof NotesError && err.status === 409) {
							taken.add(normKey(candidate));
							continue;
						}
						return null;
					}
				}
			}
		}

		if (resolved === null) return null;

		trySetHome(chatId, resolved);
		for (const peerId of peers) {
			if (peerId === chatId) continue;
			trySetHome(peerId, resolved);
		}
		return resolved;
	} catch {
		return null;
	}
}
