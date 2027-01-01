/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore, ChatWriteOptions, TopicChatSeed } from "../core/ports.ts";
import type { ChatRecord, ChatSettings, ChatSummary, ChatTopicLink, ExtractionRunUsage, ImageSnapshot, PlanTree, SideChatThread, TurnUsage } from "../core/contracts.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import { sameAntigravityResume, validAntigravityResume, type AntigravityResumeReference, type StoredChatRecord, type StoredSideChatThread } from "../core/antigravity-resume.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
// FORK (multi-session topics)
import { compactionCountOf } from "../core/topic.ts";
import { buildTopicLearningCacheEntry, type TopicLearningCacheEntry } from "../core/topic-view.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
// FORK (multi-session topics): a new lesson is complete before observers see it.
function createChat(title: string, kind?: "practice", seed?: TopicChatSeed): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: seed?.messages ?? [],
		...(seed?.settings ? { settings: seed.settings } : {}),
		...(seed?.tree ? { tree: seed.tree } : {}),
		...(seed ? { topicLink: seed.topicLink } : {}),
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind: "practice" as const } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
interface StoredChatWithSideResume extends StoredChatRecord { sideChats?: StoredSideChatThread[] }
const publicSide = ({ antigravityResume: _native, ...thread }: StoredSideChatThread): SideChatThread => thread;
function publicChat(record: StoredChatWithSideResume): StoredChatRecord {
	return { ...record, ...(record.sideChats ? { sideChats: record.sideChats.map(publicSide) } : {}) };
}
// Ordinary saves keep the Windows in-place fallback even if they carry a
// resume reference forward. Native input, settlement and reference barriers do not.
function writeChat(record: StoredChatWithSideResume, requireAtomic = false): void {
	const file = chatFile(record.id);
	writeFileAtomicSync(file, JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t"), { allowInPlaceFallback: !requireAtomic });
	invalidateTopicLearning(file);
}

function isJsonObject(value: unknown): value is object {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getStoredChat(id: string): StoredChatWithSideResume | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ chatFile(id), "utf-8"));
	} catch {
		return null;
	}
	if (!isJsonObject(parsed)) {
		console.error(`[chat ${id}] expected a JSON object — refusing to read it`);
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = "version" in parsed ? parsed.version : undefined;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	const record = parsed as StoredChatWithSideResume;
	// Refuse malformed side threads before reading resume refs or letting a
	// read-modify-write silently persist a damaged record.
	const { sideChats } = record;
	if (sideChats !== undefined && (!Array.isArray(sideChats) || !sideChats.every(thread =>
		isJsonObject(thread) && Array.isArray(thread.messages) && thread.messages.every(isJsonObject)
	))) {
		console.error(`[chat ${id}] malformed sideChats: expected thread objects with arrays of message objects — refusing to read it`);
		return null;
	}
	if (!validAntigravityResume(record.antigravityResume, record.messages?.length ?? 0)) delete record.antigravityResume;
	for (const thread of record.sideChats ?? []) if (!validAntigravityResume(thread.antigravityResume, thread.messages?.length ?? 0)) delete thread.antigravityResume;
	return record;
}

function getChat(id: string): StoredChatRecord | null {
	const record = getStoredChat(id);
	return record && publicChat(record);
}

// FORK (perf round): cheap identity for a file as it is on disk: changes whenever
// the file is replaced or rewritten, by this store (atomic rename: new inode), by
// cloud sync or by the official app (neither goes through this store). Only a stat
// sees every writer, so nothing else is trusted. Null when it can't be read.
function fileStamp(file: string): string | null {
	try {
		const st = fs.statSync(/* turbopackIgnore: true */ file);
		return `${st.ino}-${st.size}-${st.mtimeMs}-${st.ctimeMs}`;
	} catch {
		return null;
	}
}

/** One session's stamp, computed without reading or parsing its file (the
 *  browser's "did it change?" check). Null when the file is missing.
 *  Take it BEFORE reading the record: a write landing in between then gives an
 *  older stamp with newer content, the safe direction (one extra re-read). */
export function chatStamp(id: string): string | null {
	try {
		return fileStamp(chatFile(id));
	} catch {
		return null; // an id that can never name a chat file, like getChat's null
	}
}

/** Read canonical saved records for session evidence, without the list view's
 * mkdir, UI folds, or second read. Null is a coverage gap, not an empty chat.
 * Do not follow links to other files or read anything named in a record. */
export async function* readSavedChatsForEvidence(
	maxFileBytes: number,
	signal: AbortSignal,
	options?: { sessionId?: string; ordered?: boolean },
): AsyncGenerator<ChatRecord | null> {
	signal.throwIfAborted();
	let directory: fs.Dir;
	try {
		const info = await fs.promises.lstat(/* turbopackIgnore: true */ PATHS.chats);
		if (!info.isDirectory()) throw new Error("Saved sessions path is not a directory");
		directory = await fs.promises.opendir(/* turbopackIgnore: true */ PATHS.chats);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	async function* candidates() {
		for await (const entry of directory) {
			signal.throwIfAborted();
			if (!entry.name.endsWith(".json")) continue;
			const id = entry.name.slice(0, -5);
			if (options?.sessionId === undefined || id === options.sessionId) yield { id, isFile: entry.isFile() };
		}
	}
	// Grep exposes source order and can stop at its hit cap. Sort IDs before
	// reading bodies, so first matches don't depend on directory enumeration.
	const entries = options?.ordered
		? (await Array.fromAsync(candidates())).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
		: candidates();
	for await (const { id, isFile } of entries) {
		signal.throwIfAborted();
		yield isFile && /^[A-Za-z0-9_-]+$/.test(id) ? await readEvidenceFile(id, maxFileBytes, signal) : null;
	}
}

async function readEvidenceFile(id: string, maxFileBytes: number, signal: AbortSignal): Promise<ChatRecord | null> {
	try {
		const file = await fs.promises.open(/* turbopackIgnore: true */ chatFile(id), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.size > maxFileBytes) return null;
			const bytes = Buffer.allocUnsafe(stat.size + 1);
			let length = 0;
			while (length < bytes.length) {
				signal.throwIfAborted();
				const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
				if (!bytesRead) break;
				length += bytesRead;
			}
			// Store writes normally rename. An in-place change in length is not
			// a complete observation and must not grow an unbounded allocation.
			if (length !== stat.size) return null;
			signal.throwIfAborted();
			const record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))) as ChatRecord | null;
			if (!record || record.id !== id || typeof record.title !== "string" || typeof record.createdAt !== "string" ||
				typeof record.updatedAt !== "string" || !Array.isArray(record.messages) ||
				(record.version !== undefined && (!Number.isInteger(record.version) || record.version < 1 || record.version > CURRENT_CHAT_VERSION))) return null;
			return record;
		} finally {
			await file.close();
		}
	} catch {
		signal.throwIfAborted();
		return null;
	}
}

/** The session list's row for one record (null when malformed or its projection fails). */
function summarize(id: string, record: StoredChatRecord, projectMessages?: (record: StoredChatRecord) => readonly LhMessage[]): ChatSummary | null {
	if (typeof record.updatedAt !== "string") {
		console.error(`[chat ${id}] expected updatedAt to be a string — skipping summary`);
		return null;
	}
	// FORK (multi-session topics): destructure topicLink out so handoffBrief never leaks into GET /api/chats.
	const {
		messages,
		tree,
		turns,
		extractions,
		imageSnapshots: _imageSnapshots,
		sideChats: _sideChats,
		antigravityResume: _antigravityResume,
		topicLink: _topicLink,
		...summary
	} = record;
	// Per-record isolation (Wave B): a record whose messages fail the
	// projection (e.g. pre-Wave-B UIMessage-format scratch — the
	// zero-back-compat wipe makes these "corrupt") must not blank the
	// whole sidebar — same isolation getChat's per-file catch gives.
	try {
		const projected = projectMessages?.(record) ?? messages;
		return {
			// turns and extractions stay out of the list payload (list =
			// summaries; usage aggregates ride the full record, the picker
			// never needs them).
			...summary,
			// Normalized kind: absent record field reads as teach.
			kind: summary.kind ?? "teach",
			messageCount: messages.length,
			// Record-derived status for the session picker: phase from the
			// transcript's explicit events (probe_done concluded / verdict
			// accepted — docs/archive/probe-teach-split.md §4), pending question
			// from the native dangling-call scan. Wave D: both folds read
			// the NATIVE record (core/phases.ts phaseAt3Lh +
			// native-messages.ts danglingQuestionOf). Liveness (busy) is
			// NOT record-derived — the API route merges it (ChatListItem).
			phase: phaseAt3Lh(messages),
			pendingQuestion: danglingQuestionOf(projected) !== null,
			// Practice: a posed problem with no conclude (the sidebar's
			// "Problem waiting"); false on teaching sessions, which
			// have no problem tool.
			pendingProblem: activeProblemOf(projected) !== null,
			// FORK (multi-session topics)
			...(record.topicLink?.folderId ? { topicFolderId: record.topicLink.folderId } : {}),
			...(record.topicLink?.unitId ? { topicUnitId: record.topicLink.unitId } : {}),
			...(typeof record.topicLink?.order === "number" ? { topicOrder: record.topicLink.order } : {}),
			compactionCount: compactionCountOf(messages),
		};
	} catch (err) {
		console.error(`[chat ${id}] summary read or projection failed:`, err);
		return null;
	}
}

/** FORK (perf round): Summaries by file and stat stamp: the list used to parse every
 *  chat file in full, multi-MB each, for a few KB of summaries. A file is parsed
 *  again only when its stamp changed; entries of deleted files are dropped.
 *  Failures are never cached (an unreadable, corrupt or newer-format file is
 *  read again at each call, as before). Each call hands out fresh copies, so no caller can alias
 *  the cache. Callers passing custom `projectMessages` bypass the cache so dynamic
 *  in-memory message projections are always evaluated fresh. */
const summaryCache = new Map<string, { stamp: string; summary: ChatSummary }>();

// FORK (multi-session topics): bounded LRU cache of compact TopicLearningCacheEntry
// values keyed by full file path and validated by fileStamp. Populated when listChats
// already parses a changed topic chat, never retaining full transcripts or failures.
const MAX_TOPIC_LEARNING_CACHE_ENTRIES = 256;
const MAX_TOPIC_LEARNING_CACHE_BYTES = 2 * 1024 * 1024;
const MAX_TOPIC_LEARNING_ENTRY_BYTES = 32 * 1024;
const topicLearningCache = new Map<string, { stamp: string; entry: TopicLearningCacheEntry; bytes: number }>();
let topicLearningCacheBytes = 0;

function isTopicLinkedRecord(record: StoredChatRecord): boolean {
	return record.kind !== "practice" && Boolean(record.topicLink?.folderId) && Boolean(record.topicLink?.unitId);
}

function deleteTopicLearningCache(file: string): void {
	const existing = topicLearningCache.get(file);
	if (!existing) return;
	topicLearningCache.delete(file);
	topicLearningCacheBytes -= existing.bytes;
}

function invalidateTopicLearning(file: string): void {
	deleteTopicLearningCache(file);
	deleteTopicLearningCache(file + "\0carried");
}

function setTopicLearningCache(file: string, stamp: string, entry: TopicLearningCacheEntry): void {
	deleteTopicLearningCache(file);
	let bytes: number;
	try {
		bytes = Buffer.byteLength(JSON.stringify(entry), "utf8");
	} catch {
		return;
	}
	if (bytes > MAX_TOPIC_LEARNING_ENTRY_BYTES) return;
	while (
		topicLearningCache.size > 0 &&
		(topicLearningCache.size >= MAX_TOPIC_LEARNING_CACHE_ENTRIES ||
			topicLearningCacheBytes + bytes > MAX_TOPIC_LEARNING_CACHE_BYTES)
	) {
		const oldestKey = topicLearningCache.keys().next().value;
		if (oldestKey === undefined) break;
		deleteTopicLearningCache(oldestKey);
	}
	topicLearningCache.set(file, { stamp, entry, bytes });
	topicLearningCacheBytes += bytes;
}

function touchTopicLearningCache(file: string, cached: { stamp: string; entry: TopicLearningCacheEntry; bytes: number }): void {
	topicLearningCache.delete(file);
	topicLearningCache.set(file, cached);
}

function getTopicLearningEntry(id: string, carriedPlan?: PlanTree): TopicLearningCacheEntry | null {
	let file: string;
	try {
		file = chatFile(id);
	} catch {
		return null;
	}
	let stamp = fileStamp(file); // before the read: a write in between re-parses next time
	if (stamp === null) {
		invalidateTopicLearning(file);
		return null;
	}
	// A shortened predecessor can still hold predictions on the remaining
	// steps. Keep at most one such projection per file in the same bounded LRU.
	if (carriedPlan) {
		file += "\0carried";
		stamp += ":" + createHash("sha256").update(JSON.stringify(carriedPlan)).digest("hex");
	}
	const cached = topicLearningCache.get(file);
	if (cached && cached.stamp === stamp) {
		touchTopicLearningCache(file, cached);
		return structuredClone(cached.entry);
	}
	if (cached) deleteTopicLearningCache(file);
	const record = getChat(id);
	if (!record) {
		deleteTopicLearningCache(file);
		return null;
	}
	let entry: TopicLearningCacheEntry;
	try {
		entry = buildTopicLearningCacheEntry(carriedPlan ? { ...record, tree: carriedPlan } : record);
	} catch (err) {
		console.error(`[chat ${id}] topic learning derivation failed:`, err);
		deleteTopicLearningCache(file);
		return null;
	}
	setTopicLearningCache(file, stamp, entry);
	return structuredClone(entry);
}

function listChats(projectMessages?: (record: StoredChatRecord) => readonly LhMessage[], excludeId?: string): ChatSummary[] {
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		const seen = new Set<string>();
		const summaries: ChatSummary[] = [];
		for (const f of fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats)) {
			if (!f.endsWith(".json")) continue;
			const id = f.slice(0, -5);
			const file = path.join(/* turbopackIgnore: true */ PATHS.chats, f);
			seen.add(file);
			if (id === excludeId) continue; // FORK (multi-session topics)
			if (projectMessages) {
				// Neither reading one record nor projecting its messages may blank the whole sidebar.
				try {
					const record = getChat(id);
					const summary = record ? summarize(id, record, projectMessages) : null;
					if (summary !== null) summaries.push(summary);
				} catch (err) {
					console.error(`[chat ${id}] summary read or projection failed:`, err);
				}
				continue;
			}
			const stamp = fileStamp(file); // before the read: a write in between re-parses next time
			if (stamp === null) {
				summaryCache.delete(file);
				invalidateTopicLearning(file);
				continue;
			}
			let entry = summaryCache.get(file);
			if (!entry || entry.stamp !== stamp) {
				let summary: ChatSummary | null = null;
				let parsedRecord: StoredChatRecord | null = null;
				try {
					parsedRecord = getChat(id);
					summary = parsedRecord ? summarize(id, parsedRecord) : null;
				} catch (err) {
					console.error(`[chat ${id}] summary read or projection failed:`, err);
				}
				// Never cache a failure: getChat swallows every error, and a read that
				// fails once (a file held by antivirus, mid-swap, EMFILE) must be tried
				// again at the next call without the file changing.
				if (summary === null) {
					summaryCache.delete(file);
					deleteTopicLearningCache(file);
					continue;
				}
				entry = { stamp, summary };
				summaryCache.set(file, entry);
				// FORK (multi-session topics): warm the compact learning cache only for
				// already-parsed topic chats; non-topic chats pay zero extra work.
				if (parsedRecord && isTopicLinkedRecord(parsedRecord)) {
					try {
						setTopicLearningCache(file, stamp, buildTopicLearningCacheEntry(parsedRecord));
					} catch (err) {
						console.error(`[chat ${id}] topic learning derivation failed:`, err);
						deleteTopicLearningCache(file);
					}
				} else {
					deleteTopicLearningCache(file);
				}
			}
			summaries.push(structuredClone(entry.summary));
		}
		for (const file of summaryCache.keys()) if (!seen.has(file)) summaryCache.delete(file);
		for (const key of topicLearningCache.keys()) if (!seen.has(key.split("\0", 1)[0]!)) deleteTopicLearningCache(key);
		return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[], options?: ChatWriteOptions): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Invalidate a synchronized prefix on rewrite/truncation or compaction.
	// Ordinary write-ahead append keeps it eligible until runtime verifies
	// the actual projection and invalidates before mutating the native session.
	const count = record.antigravityResume?.messageCount;
	if (count !== undefined && (messages.length < count ||
		JSON.stringify(messages.slice(0, count)) !== JSON.stringify(record.messages.slice(0, count)) ||
		messages.slice(count).some(m => m.role === "custom" && m.customType === "compaction"))) {
		delete record.antigravityResume;
	}
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	const hasSideResume = record.sideChats?.some(thread => thread.antigravityResume) ?? false;
	if (hasSideResume && (messages.length < record.messages.length || JSON.stringify(messages.slice(0, record.messages.length)) !== JSON.stringify(record.messages) || messages.slice(record.messages.length).some(m => m.role === "custom" && m.customType === "compaction"))) {
		for (const thread of record.sideChats ?? []) delete thread.antigravityResume;
	}
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record, options?.nativeSettlement === true);
}

/** Persist only a verified native reference, never a transcript or prompt.
 * Silent and not conversation activity. Invalidating is a synchronous write
 * barrier before the native runtime can mutate its session. */
function saveAntigravityResume(id: string, reference?: AntigravityResumeReference): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (reference) {
		if (!validAntigravityResume(reference, record.messages.length)) throw new Error("Invalid Antigravity resume reference");
		record.antigravityResume = { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint };
	} else {
		if (!record.antigravityResume) return;
		delete record.antigravityResume;
	}
	// In particular, a Windows sharing violation must refuse native
	// mutation rather than proceed after a non-atomic in-place cache clear.
	writeChat(record, true);
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage, options?: ChatWriteOptions): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record, options?.nativeSettlement === true);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	// A picker change does not mutate any native session or canonical prefix.
	// The next native use must still prove the reference against its selection.
	record.settings = settings;
	writeChat(record);
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.title = title.trim() || "Untitled session";
	writeChat(record);
	emit("chats-changed", {});
	return publicChat(record);
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		const file = chatFile(id);
		fs.unlinkSync(file);
		removeLeftoverTemps(file);
		invalidateTopicLearning(file);
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[], options?: ChatWriteOptions): SideChatThread[] | null {
	const record = getStoredChat(id);
	if (!record) return null;
	const previous = record.sideChats ?? [];
	const next = update(previous.map(thread => structuredClone(publicSide(thread)))).map(publicSide);
	const stored = next.map(thread => {
		const old = previous.find(entry => entry.id === thread.id);
		const ref = old?.antigravityResume;
		return ref && JSON.stringify(thread.anchor) === JSON.stringify(old!.anchor) && thread.createdAt === old!.createdAt && JSON.stringify(thread.messages.slice(0, ref.messageCount)) === JSON.stringify(old!.messages.slice(0, ref.messageCount))
			? { ...thread, antigravityResume: ref } : thread;
	});
	if (stored.length > 0) record.sideChats = stored;
	else delete record.sideChats;
	writeChat(record, options?.nativeSettlement === true);
	return next;
}

function getSideAntigravityResume(id: string, threadId: string): AntigravityResumeReference | undefined {
	return getStoredChat(id)?.sideChats?.find(thread => thread.id === threadId)?.antigravityResume;
}

function saveSideAntigravityResume(id: string, thread: SideChatThread, expected: AntigravityResumeReference | undefined, reference?: AntigravityResumeReference, messages?: SideChatThread["messages"]): void {
	const record = getStoredChat(id);
	const stored = record?.sideChats?.find(entry => entry.id === thread.id);
	if (!record || !stored || stored.createdAt !== thread.createdAt || JSON.stringify(stored.anchor) !== JSON.stringify(thread.anchor) || JSON.stringify(stored.messages) !== JSON.stringify(thread.messages) || !sameAntigravityResume(stored.antigravityResume, expected)) throw new Error("Native side thread or reference changed or was removed");
	// Optional settlement replacement shares this exact compare-and-save
	// barrier with the private ref, without overwriting the live open flag.
	if (messages) stored.messages = messages;
	if (reference) {
		if (!validAntigravityResume(reference, stored.messages.length)) throw new Error("Invalid Antigravity resume reference");
		stored.antigravityResume = { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint };
	} else delete stored.antigravityResume;
	writeChat(record, true);
}

// FORK (multi-session topics): persist or clear per-chat topic linkage without bumping updatedAt.
// Reads via getStoredChat so private side-thread resume refs are preserved unless handoffBrief changed.
function saveTopicLink(id: string, topicLink: ChatTopicLink | undefined): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if ((record.topicLink?.handoffBrief ?? undefined) !== (topicLink?.handoffBrief ?? undefined)) {
		for (const thread of record.sideChats ?? []) delete thread.antigravityResume;
	}
	if (topicLink !== undefined) record.topicLink = topicLink;
	else delete record.topicLink;
	writeChat(record);
	emit("chats-changed", {});
	emit("record-changed", { chatId: id });
}

export const chatStore: ChatStore = {
	createChat,
	createTopicChat: (title, seed) => createChat(title, undefined, seed),
	getChat,
	listChats,
	saveAntigravityResume,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	renameChat,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
	getSideAntigravityResume,
	saveSideAntigravityResume,
	saveTopicLink,
	getTopicLearningEntry,
};
