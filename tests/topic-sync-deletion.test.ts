/**
 * FORK (multi-session topics): regression tests for confirmed session deletion
 * vs concurrent folder rename under Cloud Sync protocol 3.
 *
 * Exercises the real server mapFiles view, sourceOrganizationStore,
 * authority.json tombstones, createAuthority, createDesktopSync,
 * createMapsAuthority, createMapsDesktop, resolveTopicView, and
 * advanceTopicSession against isolated temp directories.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-sync-deletion-"));
const SERVER_DIR = path.join(TMP, "server", "data");
process.env.LH_DATA_DIR = SERVER_DIR;
process.env.LH_AUTH_FILE = path.join(TMP, "server", "secrets", "auth.json");
process.env.LH_SERVER_MODE = "1";
fs.mkdirSync(path.dirname(process.env.LH_AUTH_FILE), { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}", { mode: 0o600 });

const { createTree } = await import("../src/core/plan-tree.ts");
const { emptySourceOrganization, parseSourceOrganization } = await import("../src/core/source-organization.ts");
const { organizationItems, withOrganizationItems } = await import("../src/core/sync/maps.ts");
const { writeFileAtomicSync } = await import("../src/store/atomic-write.ts");
const { sourceOrganizationStore } = await import("../src/store/source-organization.ts");
const { sessionDirsUnder, sessionFiles } = await import("../src/store/sync/session-files.ts");
const { stateFile } = await import("../src/store/sync/state-file.ts");
const { createAuthority, deletedSessionIds, isAuthorityState } = await import("../src/server/sync/authority.ts");
const { createDesktopSync, isDesktopState } = await import("../src/server/sync/desktop-sync.ts");
const { mapFiles } = await import("../src/server/sync/map-views.ts");
const { createMapsAuthority, createMapsDesktop, isAuthorityMapsState, isDesktopMapsState } = await import("../src/server/sync/maps-sync.ts");
const { detachTopicSessions, reconcileTopicDeletions } = await import("../src/server/topic-deletion.ts");
const { advanceTopicSession } = await import("../src/server/topic-service.ts");
const { resolveTopicView } = await import("../src/server/topic-view.ts");
const { guardChatStore } = await import("../src/server/sync/guarded-stores.ts");

import type { ChatRecord, ChatStore, ChatSummary, ChatTopicLink, PlanTree } from "../src/core/index.ts";
import type { SourceFolder, SourceOrganization } from "../src/core/source-organization.ts";
import type { AuthorityReply, AuthorityState } from "../src/server/sync/authority.ts";
import type { SyncReply } from "../src/server/sync/client.ts";
import type { TopicNotesPort } from "../src/server/topic-notes.ts";
import type { MapFiles, MapItem } from "../src/server/sync/map-views.ts";
import type { MapKind } from "../src/core/sync/maps.ts";

after(() => {
	delete process.env.LH_SERVER_MODE;
	fs.rmSync(TMP, { recursive: true, force: true });
});

const DEVICE_ID = "dev_aaaaaaaaaaaaaaaa";
const BASE_TIME = Date.UTC(2026, 10, 2, 18, 0, 0);
const BASE_ISO = new Date(BASE_TIME).toISOString();
const FOLDER_ID = "folder_abc";
const NO_NOTES: TopicNotesPort = {
	getHome: () => null,
	setHome: () => null,
	tree: () => ({ status: { configured: false, vaultPath: null, vaultName: null, available: false, pending: 0, attachmentFolder: "" }, folders: [], notes: [], backlinks: {} }),
	createFolder: () => ({ path: "", name: "" }),
};
const NO_SETTINGS = { readSettings: () => ({ version: 1, graph: { enabled: false } }), writeSettings: () => {} };

const MASTER_TREE: PlanTree = createTree(
	["a", "b", "c", "d", "e"].map((id) => ({ id, title: id.toUpperCase() })),
	([["a", "b"], ["a", "c"], ["b", "d"], ["c", "e"]] as const).map(([from, to]) => ({ from, to })),
);
const UNIT_PLAN: PlanTree = createTree([{ id: "example", title: "Example" }], []);

function setMtime(file: string, ms: number): void {
	const seconds = ms / 1000;
	fs.utimesSync(file, seconds, seconds);
}

function readJson<T>(file: string): T {
	return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
}

function writeJsonAt(file: string, value: unknown, mtimeMs?: number): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, JSON.stringify(value, null, "\t") + "\n");
	if (mtimeMs !== undefined) setMtime(file, mtimeMs);
}

function makeChatRecord(id: string, title: string, topicLink: ChatTopicLink, completed: boolean, createdAt = BASE_ISO): ChatRecord {
	const messages: ChatRecord["messages"] = completed
		? [
			{
				...fauxAssistantMessage("ok"),
				id: `question-${id}`,
				stopReason: "toolUse",
				content: [{
					type: "toolCall",
					name: "quiz",
					id: `q-${id}`,
					arguments: {
						nodeId: "example",
						question: "Is it positive?",
						options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }],
						correctAnswer: "yes",
						explanation: "Confirmed.",
						type: "check",
					},
				}],
			} as ChatRecord["messages"][number],
			{
				id: `answered-${id}`,
				role: "toolResult",
				toolName: "quiz",
				toolCallId: `q-${id}`,
				isError: false,
				content: [{ type: "text", text: "Yes" }],
				details: { kind: "quiz", tool: "quiz", questionText: "Is it positive?", dontKnow: false, answers: ["yes"], correct: true, answeredAt: createdAt },
				timestamp: BASE_TIME,
			} as ChatRecord["messages"][number],
			{ ...fauxAssistantMessage("Feedback."), id: `teacher-${id}` } as ChatRecord["messages"][number],
		]
		: [];
	return {
		id,
		title,
		createdAt,
		updatedAt: createdAt,
		version: 2,
		tree: structuredClone(UNIT_PLAN),
		messages,
		topicLink,
	};
}

function createDiskChatStore(dataDir: string): ChatStore {
	const chatsDir = path.join(dataDir, "chats");
	const chatFile = (id: string) => path.join(chatsDir, `${id}.json`);
	const read = (id: string): ChatRecord | null => {
		try { return readJson<ChatRecord>(chatFile(id)); } catch { return null; }
	};
	const write = (record: ChatRecord): void => writeJsonAt(chatFile(record.id), record);
	const base = {
		getChat: read,
		createChat(title: string): ChatRecord {
			const id = `chat_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
			const record: ChatRecord = { id, title, createdAt: BASE_ISO, updatedAt: BASE_ISO, version: 2, messages: [] };
			write(record);
			return record;
		},
		listChats(): ChatSummary[] {
			if (!fs.existsSync(chatsDir)) return [];
			return fs.readdirSync(chatsDir)
				.filter((name) => name.endsWith(".json"))
				.map((name) => read(name.slice(0, -5)))
				.filter((r): r is ChatRecord => r !== null)
				.map((r) => ({
					id: r.id,
					title: r.title,
					createdAt: r.createdAt,
					updatedAt: r.updatedAt,
					messageCount: r.messages.length,
					kind: r.kind ?? "teach",
					phase: "plan" as const,
					pendingQuestion: false,
					pendingProblem: false,
					...(r.topicLink?.folderId ? { topicFolderId: r.topicLink.folderId } : {}),
					...(r.topicLink?.unitId ? { topicUnitId: r.topicLink.unitId } : {}),
					...(r.topicLink?.order !== undefined ? { topicOrder: r.topicLink.order } : {}),
				}));
		},
		saveMessages(id: string, messages: ChatRecord["messages"]) {
			const record = read(id);
			assert.ok(record);
			write({ ...record, messages });
		},
		saveTree(id: string, tree: PlanTree) {
			const record = read(id);
			assert.ok(record);
			write({ ...record, tree });
		},
		saveSettings(id: string, settings: ChatRecord["settings"]) {
			const record = read(id);
			assert.ok(record);
			write({ ...record, settings });
		},
		saveTopicLink(id: string, topicLink: ChatTopicLink | undefined) {
			const record = read(id);
			assert.ok(record);
			if (topicLink === undefined) {
				const next = { ...record };
				delete next.topicLink;
				write(next);
			} else {
				write({ ...record, topicLink });
			}
		},
		deleteChat(id: string): boolean {
			const file = chatFile(id);
			if (!fs.existsSync(file)) return false;
			fs.unlinkSync(file);
			return true;
		},
	};
	return base as unknown as ChatStore;
}

function createDiskOrgStore(dataDir: string, clock: () => number) {
	const orgFile = path.join(dataDir, "graph", "source-organization.json");
	const read = (): SourceOrganization => {
		if (!fs.existsSync(orgFile)) return emptySourceOrganization();
		return parseSourceOrganization(readJson<unknown>(orgFile));
	};
	const write = (next: SourceOrganization, mtimeMs = clock()): void => {
		writeJsonAt(orgFile, parseSourceOrganization(next), mtimeMs);
	};
	return { file: orgFile, read, write };
}

function createDiskMapFiles(orgStore: ReturnType<typeof createDiskOrgStore>): MapFiles {
	return {
		read() {
			const items = new Map<string, MapItem>();
			const fileTimes = new Map<MapKind, number | null>();
			const mtime = fs.existsSync(orgStore.file) ? fs.statSync(orgStore.file).mtimeMs : null;
			fileTimes.set("f", mtime);
			fileTimes.set("o", mtime);
			for (const [key, value] of organizationItems(orgStore.read())) {
				items.set(key, { value, mtime });
			}
			return { items, unreadable: new Set<MapKind>(), fileTimes };
		},
		apply(changes) {
			const orgChanges = new Map([...changes].filter(([key]) => key.startsWith("f|") || key.startsWith("o|")));
			if (orgChanges.size === 0) return;
			orgStore.write(withOrganizationItems(orgStore.read(), orgChanges));
		},
	};
}

function initialOrg(): SourceOrganization {
	return {
		version: 1,
		folders: [{
			id: FOLDER_ID,
			name: "Shared",
			parentId: null,
			createdAt: BASE_ISO,
			topic: {
				tree: structuredClone(MASTER_TREE),
				unitSessions: { a: "chat_a", b: "chat_b", c: "chat_c" },
				completedUnitIds: ["a", "b", "c"],
				updatedAt: BASE_ISO,
			},
		}],
		placements: {
			chat_a: { folderId: FOLDER_ID },
			chat_b: { folderId: FOLDER_ID },
			chat_c: { folderId: FOLDER_ID },
		},
	};
}

let caseIndex = 0;

function createWorld() {
	caseIndex += 1;
	const desktopDir = path.join(TMP, `desktop-${caseIndex}`, "data");
	fs.mkdirSync(desktopDir, { recursive: true });
	const serverOrgFile = path.join(SERVER_DIR, "graph", "source-organization.json");
	const serverAuthorityFile = path.join(SERVER_DIR, "sync", "authority.json");
	const serverMapsFile = path.join(SERVER_DIR, "sync", "maps.json");

	let clock = BASE_TIME;
	const serverOrg = {
		file: serverOrgFile,
		read: () => sourceOrganizationStore.read(),
		write: (next: SourceOrganization, mtimeMs = clock) => {
			sourceOrganizationStore.write(next);
			setMtime(serverOrgFile, mtimeMs);
		},
	};
	const desktopOrg = createDiskOrgStore(desktopDir, () => clock);

	const serverChats = createDiskChatStore(SERVER_DIR);
	const desktopChats = createDiskChatStore(desktopDir);

	const authorityState = stateFile(serverAuthorityFile, isAuthorityState);
	const serverMapsState = stateFile(serverMapsFile, isAuthorityMapsState);
	const authority = createAuthority({
		files: sessionFiles(sessionDirsUnder(SERVER_DIR)),
		state: authorityState,
		now: () => clock,
		deviceName: (id) => (id === DEVICE_ID ? "Laptop" : null),
		makeBackup: () => null,
	});
	const mapsAuthority = createMapsAuthority({
		files: mapFiles,
		reconcile: (current, incoming) => reconcileTopicDeletions(current, incoming, () => authority.deletedSessionIds()),
		state: serverMapsState,
		now: () => clock,
	});

	const toReply = <T>(result: AuthorityReply): SyncReply<T> =>
		result.status === 200
			? { ok: true, body: result.body as T }
			: {
				ok: false,
				reason: "refused",
				status: result.status,
				code: typeof result.body.code === "string" ? result.body.code : null,
				error: String(result.body.error),
				body: result.body,
			};

	const desktopSync = createDesktopSync({
		files: sessionFiles(sessionDirsUnder(desktopDir)),
		state: stateFile(path.join(desktopDir, "sync", "desktop.json"), isDesktopState),
		identity: () => ({ server: "https://learn.example.com", deviceId: DEVICE_ID }),
		request: async <T>(pathname: string, init: { method?: string; body?: unknown } = {}) => {
			const body = init.body === undefined ? undefined : JSON.parse(JSON.stringify(init.body)) as unknown;
			const id = /^\/api\/sync\/sessions\/(.+)$/.exec(pathname)?.[1];
			const method = init.method ?? (body === undefined ? "GET" : "POST");
			const result = !id
				? authority.exchange(DEVICE_ID, body)
				: method === "GET" ? authority.fetch(DEVICE_ID, decodeURIComponent(id))
				: method === "PUT" ? authority.store(DEVICE_ID, decodeURIComponent(id), body)
				: authority.remove(DEVICE_ID, decodeURIComponent(id));
			return toReply<T>(JSON.parse(JSON.stringify(result)) as AuthorityReply);
		},
		now: () => clock,
		makeBackup: () => null,
	});

	const mapsDesktop = createMapsDesktop({
		files: createDiskMapFiles(desktopOrg),
		state: stateFile(path.join(desktopDir, "sync", "maps-desktop.json"), isDesktopMapsState),
		identity: () => ({ server: "https://learn.example.com", deviceId: DEVICE_ID }),
		request: async <T>(_pathname: string, init: { method?: string; body?: unknown } = {}) => {
			const body = JSON.parse(JSON.stringify(init.body)) as unknown;
			const result = mapsAuthority.exchange(DEVICE_ID, body);
			return toReply<T>(JSON.parse(JSON.stringify(result)) as AuthorityReply);
		},
		now: () => clock,
		clockOffset: () => 0,
	});

	const desktopDeps = {
		chatStore: guardChatStore(desktopChats, (id) => desktopSync.holds(id)),
		sourceOrganizationStore: { read: desktopOrg.read, write: (next: SourceOrganization) => desktopOrg.write(next) },
		notes: NO_NOTES,
		settingsStore: NO_SETTINGS,
		holdsSession: (id: string) => desktopSync.holds(id),
	};
	const serverDeps = {
		chatStore: guardChatStore(serverChats, (id) => authority.holds(id)),
		sourceOrganizationStore: { read: serverOrg.read, write: (next: SourceOrganization) => serverOrg.write(next) },
		notes: NO_NOTES,
		settingsStore: NO_SETTINGS,
		holdsSession: (id: string) => authority.holds(id),
	};

	const seed = (owners: Record<"a" | "b" | "c", "desktop" | "server">) => {
		desktopOrg.write(initialOrg(), clock);
		for (const [i, unitId] of (["a", "b", "c"] as const).entries()) {
			const chatId = `chat_${unitId}`;
			const record = makeChatRecord(chatId, unitId.toUpperCase(), { folderId: FOLDER_ID, unitId, order: i + 1 }, true);
			const targetDir = owners[unitId] === "desktop" ? desktopDir : SERVER_DIR;
			writeJsonAt(path.join(targetDir, "chats", `${chatId}.json`), record, clock);
		}
	};

	const syncRound = async () => {
		const sessions = await desktopSync.tick();
		assert.equal(sessions.ok, true);
		const maps = await mapsDesktop.round();
		assert.equal(maps.ok, true);
		return { sessions, maps };
	};

	const report = (side: typeof desktopDeps) => {
		const raw = side.sourceOrganizationStore.read().folders[0]!;
		const view = resolveTopicView(raw, side.chatStore)!;
		return {
			name: raw.name,
			rawSessions: raw.topic!.unitSessions,
			rawCompleted: raw.topic!.completedUnitIds,
			viewSessions: view.folder.topic.unitSessions,
			viewCompleted: view.folder.topic.completedUnitIds,
			states: view.states,
			unavailable: view.unavailable,
			updatedAt: raw.topic!.updatedAt,
		};
	};

	return {
		desktopDir,
		serverDir: SERVER_DIR,
		serverOrg,
		desktopOrg,
		serverChats,
		desktopChats,
		authority,
		authorityState,
		serverMapsState,
		desktopSync,
		mapsDesktop,
		desktopDeps,
		serverDeps,
		seed,
		syncRound,
		report,
		pass: (ms: number) => { clock += ms; },
		now: () => clock,
	};
}

function resetServerDir(): void {
	fs.rmSync(SERVER_DIR, { recursive: true, force: true });
	fs.mkdirSync(SERVER_DIR, { recursive: true });
	process.env.LH_SERVER_MODE = "1";
}

describe("topic deletion vs concurrent folder rename on Cloud Sync protocol 3", () => {
	beforeEach(() => resetServerDir());

	it("Order 1: desktop deletes unit B while server renames folder later; both converge with rename and restart succeeds", async () => {
		const w = createWorld();
		w.seed({ a: "desktop", b: "desktop", c: "server" });
		await w.syncRound();
		await w.syncRound();

		// Desktop intentionally deletes unit B at T1.
		w.pass(5_000);
		w.desktopChats.deleteChat("chat_b");
		const detached = w.desktopOrg.read();
		assert.equal(detachTopicSessions(detached, new Set(["chat_b"])), true);
		w.desktopOrg.write(detached, w.now());

		// Server concurrently renames the folder at T2 > T1 (rename wins LWW).
		w.pass(10_000);
		const renamed = w.serverOrg.read();
		renamed.folders[0]!.name = "New name";
		w.serverOrg.write(renamed, w.now());

		w.pass(5_000);
		await w.syncRound();

		assert.equal(w.desktopChats.getChat("chat_b"), null);
		assert.equal(w.serverChats.getChat("chat_b"), null);
		assert.equal(deletedSessionIds(w.authorityState.read()).has("chat_b"), true);

		const left = w.report(w.desktopDeps);
		const right = w.report(w.serverDeps);
		for (const side of [left, right]) {
			assert.equal(side.name, "New name");
			assert.deepEqual(side.rawSessions, { a: "chat_a", c: "chat_c" });
			assert.deepEqual(side.rawCompleted, ["a", "c"]);
			assert.deepEqual(side.viewCompleted, ["a", "c"]);
			assert.deepEqual(side.unavailable, []);
			assert.equal(side.states.b, "upcoming");
		}
		assert.equal(left.updatedAt, BASE_ISO, "reconciliation preserves topic.updatedAt");
		assert.equal(right.updatedAt, BASE_ISO, "reconciliation preserves topic.updatedAt");

		// Follow-up sync round must be completely quiescent (no endless rewrites).
		const seqAfterConverge = w.serverMapsState.read()!.seq;
		const serverStatBefore = fs.statSync(w.serverOrg.file);
		const desktopStatBefore = fs.statSync(w.desktopOrg.file);
		const steady = await w.syncRound();
		assert.equal(steady.maps.ok, true);
		if (steady.maps.ok) {
			assert.equal(steady.maps.sent, 0);
			assert.equal(steady.maps.applied, 0);
		}
		assert.equal(w.serverMapsState.read()!.seq, seqAfterConverge);
		assert.equal(fs.statSync(w.serverOrg.file).ino, serverStatBefore.ino);
		assert.equal(fs.statSync(w.desktopOrg.file).ino, desktopStatBefore.ino);

		// Restarting unit B succeeds cleanly instead of throwing 409 unavailable.
		const restarted = advanceTopicSession("chat_a", { mode: "unit", unitId: "b" }, w.desktopDeps);
		assert.equal(restarted.existing, false);
		assert.equal(restarted.unitId, "b");
		assert.notEqual(restarted.chatId, "chat_b");
		assert.equal(w.report(w.desktopDeps).viewCompleted.includes("b"), false);
	});

	it("Order 2: server deletes unit B while desktop renames folder later; both converge with rename and no endless rewrites", async () => {
		const w = createWorld();
		w.seed({ a: "desktop", b: "server", c: "server" });
		await w.syncRound();
		await w.syncRound();

		// Server (phone) intentionally deletes unit B at T1.
		w.pass(5_000);
		w.serverChats.deleteChat("chat_b");
		const detached = w.serverOrg.read();
		assert.equal(detachTopicSessions(detached, new Set(["chat_b"])), true);
		w.serverOrg.write(detached, w.now());

		// Desktop concurrently renames the folder at T2 > T1 (rename wins LWW, carrying stale unit B).
		w.pass(10_000);
		const renamed = w.desktopOrg.read();
		renamed.folders[0]!.name = "Desktop renamed";
		w.desktopOrg.write(renamed, w.now());

		w.pass(5_000);
		await w.syncRound();

		assert.equal(w.desktopChats.getChat("chat_b"), null);
		assert.equal(w.serverChats.getChat("chat_b"), null);
		assert.equal(deletedSessionIds(w.authorityState.read()).has("chat_b"), true);

		const left = w.report(w.desktopDeps);
		const right = w.report(w.serverDeps);
		for (const side of [left, right]) {
			assert.equal(side.name, "Desktop renamed");
			assert.deepEqual(side.rawSessions, { a: "chat_a", c: "chat_c" });
			assert.deepEqual(side.rawCompleted, ["a", "c"]);
			assert.deepEqual(side.viewCompleted, ["a", "c"]);
			assert.deepEqual(side.unavailable, []);
			assert.equal(side.states.b, "upcoming");
		}

		// Follow-up sync round is quiescent.
		const seqAfterConverge = w.serverMapsState.read()!.seq;
		const serverStatBefore = fs.statSync(w.serverOrg.file);
		const desktopStatBefore = fs.statSync(w.desktopOrg.file);
		const steady = await w.syncRound();
		assert.equal(steady.maps.ok, true);
		if (steady.maps.ok) {
			assert.equal(steady.maps.sent, 0);
			assert.equal(steady.maps.applied, 0);
		}
		assert.equal(w.serverMapsState.read()!.seq, seqAfterConverge);
		assert.equal(fs.statSync(w.serverOrg.file).ino, serverStatBefore.ino);
		assert.equal(fs.statSync(w.desktopOrg.file).ino, desktopStatBefore.ino);

		// Restarting unit B succeeds cleanly (using server-held chat_c).
		const restarted = advanceTopicSession("chat_c", { mode: "unit", unitId: "b" }, w.serverDeps);
		assert.equal(restarted.existing, false);
		assert.equal(restarted.unitId, "b");
		assert.notEqual(restarted.chatId, "chat_b");
	});

	it("honors the winning desktop rename and deletion before reconciling a stale assignment", async () => {
		const w = createWorld();
		w.seed({ a: "desktop", b: "desktop", c: "server" });
		await w.syncRound();
		await w.syncRound();
		// Align server file mtime with the simulated initial sync clock T0 (in real
		// execution mapFiles.apply writes at T0, not the host wall clock).
		setMtime(w.serverOrg.file, w.now());

		// Desktop deletes unit B and renames at T1; server stays untouched at T0.
		w.pass(5_000);
		w.desktopChats.deleteChat("chat_b");
		const updated = w.desktopOrg.read();
		updated.folders[0]!.name = "Desktop rename";
		assert.equal(detachTopicSessions(updated, new Set(["chat_b"])), true);
		w.desktopOrg.write(updated, w.now());

		// Sync runs much later (simulating offline deletion + rename).
		w.pass(60_000);
		await w.syncRound();

		assert.equal(w.report(w.serverDeps).name, "Desktop rename");
		assert.equal(w.report(w.desktopDeps).name, "Desktop rename");
		assert.deepEqual(w.report(w.serverDeps).rawSessions, { a: "chat_a", c: "chat_c" });
		assert.deepEqual(w.report(w.desktopDeps).rawSessions, { a: "chat_a", c: "chat_c" });

		const steady = await w.syncRound();
		assert.equal(steady.maps.ok, true);
		if (steady.maps.ok) {
			assert.equal(steady.maps.sent, 0);
			assert.equal(steady.maps.applied, 0);
		}
	});

	it("leaves map reads pure and corrects a tombstoned assignment only during exchange", async () => {
		const w = createWorld();
		w.seed({ a: "desktop", b: "desktop", c: "server" });
		assert.equal((await w.desktopSync.tick()).ok, true);
		const targetMtime = w.now() + 5_000;
		w.serverOrg.write(initialOrg(), targetMtime);
		w.pass(10_000);
		assert.equal(w.authority.remove(DEVICE_ID, "chat_b").status, 200);

		const snap = mapFiles.read();
		const item = snap.items.get(`f|${FOLDER_ID}`)!;
		assert.equal(Math.round(item.mtime!), targetMtime);
		assert.equal(Math.round(fs.statSync(w.serverOrg.file).mtimeMs), targetMtime);
		const changes = reconcileTopicDeletions(snap.items, new Map(), () => w.authority.deletedSessionIds());
		const corrected = changes.get(`f|${FOLDER_ID}`) as SourceFolder;
		assert.deepEqual(corrected.topic!.unitSessions, { a: "chat_a", c: "chat_c" });
		assert.deepEqual(corrected.topic!.completedUnitIds, ["a", "c"]);
		assert.equal((item.value as SourceFolder).topic!.unitSessions.b, "chat_b");
		assert.equal(w.serverOrg.read().folders[0]!.topic!.unitSessions.b, "chat_b");
		assert.equal(fs.statSync(w.serverOrg.file).mtimeMs, targetMtime);
		assert.equal(reconcileTopicDeletions(snap.items, new Map(), () => { throw Error("unavailable"); }).size, 0);
		assert.equal(reconcileTopicDeletions(snap.items, new Map([[`f|${FOLDER_ID}`, { value: null }]]),
			() => w.authority.deletedSessionIds()).size, 0);
	});

	it("recovers a pre-existing stuck state using an existing authority tombstone without requiring local changes", async () => {
		const w = createWorld();
		w.seed({ a: "desktop", b: "desktop", c: "server" });
		await w.syncRound();
		await w.syncRound();

		// Simulate the previously settled broken state: chat_b tombstoned in authority.json
		// while both devices agree on a folder that still assigns and completes unit B.
		w.pass(5_000);
		assert.equal(w.authority.remove(DEVICE_ID, "chat_b").status, 200);
		w.desktopChats.deleteChat("chat_b");
		w.pass(5_000);
		const stuck = w.serverOrg.read();
		stuck.folders[0]!.name = "Settled rename";
		w.serverOrg.write(stuck, w.now());
		w.desktopOrg.write(structuredClone(stuck), w.now());
		const round = await w.mapsDesktop.round();
		assert.equal(round.ok, true);
		assert.equal(w.report(w.serverDeps).name, "Settled rename");
		assert.equal(w.report(w.desktopDeps).name, "Settled rename");
		assert.deepEqual(w.report(w.serverDeps).rawSessions, { a: "chat_a", c: "chat_c" });
		assert.deepEqual(w.report(w.desktopDeps).rawSessions, { a: "chat_a", c: "chat_c" });
		assert.deepEqual(w.report(w.serverDeps).rawCompleted, ["a", "c"]);
		assert.deepEqual(w.report(w.desktopDeps).rawCompleted, ["a", "c"]);

		const steady = await w.mapsDesktop.round();
		assert.equal(steady.ok, true);
		if (steady.ok) {
			assert.equal(steady.sent, 0);
			assert.equal(steady.applied, 0);
		}
		assert.equal(advanceTopicSession("chat_a", { mode: "unit", unitId: "b" }, w.desktopDeps).existing, false);
	});

	it("retains a new attempt on unit B across concurrent folder rename in both LWW orders", async () => {
		// 5a: server rename wins LWW; new attempt chat_b2 still resolves via session link.
		{
			const w = createWorld();
			w.seed({ a: "desktop", b: "desktop", c: "server" });
			await w.syncRound();
			await w.syncRound();

			w.pass(5_000);
			w.desktopChats.deleteChat("chat_b");
			const detached = w.desktopOrg.read();
			detachTopicSessions(detached, new Set(["chat_b"]));
			w.desktopOrg.write(detached, w.now());

			w.pass(2_000);
			const nextAttempt = advanceTopicSession("chat_a", { mode: "unit", unitId: "b" }, w.desktopDeps);
			assert.equal(nextAttempt.existing, false);
			assert.notEqual(nextAttempt.chatId, "chat_b");

			// Server renames after desktop created the new attempt.
			w.pass(10_000);
			const renamed = w.serverOrg.read();
			renamed.folders[0]!.name = "Renamed after restart";
			w.serverOrg.write(renamed, w.now());

			w.pass(5_000);
			await w.syncRound();

			for (const side of [w.report(w.desktopDeps), w.report(w.serverDeps)]) {
				assert.equal(side.name, "Renamed after restart");
				assert.equal(side.rawSessions.b, undefined, "deleted chat_b is retired from stored assignment");
				assert.equal(side.rawCompleted.includes("b"), false, "old completion credit is retired");
				assert.equal(side.viewSessions.b, nextAttempt.chatId, "new attempt is retained");
				assert.equal(side.viewCompleted.includes("b"), false, "new attempt begins unassessed");
				assert.equal(side.unavailable.includes("b"), false);
			}
			assert.equal(w.serverChats.getChat(nextAttempt.chatId)?.id, nextAttempt.chatId);
			assert.equal(w.serverChats.getChat("chat_b"), null);
		}

		// 5b: desktop new attempt map write wins LWW; mapFiles.apply preserves non-tombstoned chat_b2.
		{
			resetServerDir();
			const w = createWorld();
			w.seed({ a: "desktop", b: "desktop", c: "server" });
			await w.syncRound();
			await w.syncRound();

			w.pass(5_000);
			const renamed = w.serverOrg.read();
			renamed.folders[0]!.name = "Earlier server rename";
			w.serverOrg.write(renamed, w.now());

			w.pass(5_000);
			w.desktopChats.deleteChat("chat_b");
			const detached = w.desktopOrg.read();
			detachTopicSessions(detached, new Set(["chat_b"]));
			w.desktopOrg.write(detached, w.now());
			const nextAttempt = advanceTopicSession("chat_a", { mode: "unit", unitId: "b" }, w.desktopDeps);
			setMtime(w.desktopOrg.file, w.now());

			w.pass(5_000);
			await w.syncRound();

			for (const side of [w.report(w.desktopDeps), w.report(w.serverDeps)]) {
				assert.equal(side.rawSessions.b, nextAttempt.chatId, "new attempt assignment is preserved");
				assert.equal(side.rawCompleted.includes("b"), false, "old completion credit is gone");
				assert.equal(side.viewSessions.b, nextAttempt.chatId);
				assert.equal(side.viewCompleted.includes("b"), false);
			}
			const steady = await w.syncRound();
			assert.equal(steady.maps.ok, true);
			if (steady.maps.ok) {
				assert.equal(steady.maps.sent, 0);
				assert.equal(steady.maps.applied, 0);
			}
		}
	});

	it("leaves unavailable, missing, temporarily unreadable, and unrelated sessions untouched", async () => {
		const w = createWorld();
		w.seed({ a: "desktop", b: "desktop", c: "server" });
		await w.syncRound();
		await w.syncRound();

		// Remove chat_c on server without authority tombstone (simulate temporarily missing/unreadable file
		// on a desktop-held session, plus desktop loses local copy? Keep chat_c absent on server only by
		// transferring lease to desktop first so scanInto does not tombstone it).
		assert.equal(w.authority.takeOver(DEVICE_ID, "chat_c", true).status, 200);
		fs.unlinkSync(path.join(w.serverDir, "chats", "chat_c.json"));
		// Also make desktop's chat_c temporarily unreadable while keeping the file on disk (so desktop does not DELETE it).
		const backupC = fs.readFileSync(path.join(w.desktopDir, "chats", "chat_c.json"), "utf-8");
		fs.writeFileSync(path.join(w.desktopDir, "chats", "chat_c.json"), "{not-json", "utf-8");

		// Confirm-delete only unit B while server renames folder.
		w.pass(5_000);
		w.desktopChats.deleteChat("chat_b");
		const detached = w.desktopOrg.read();
		detachTopicSessions(detached, new Set(["chat_b"]));
		w.desktopOrg.write(detached, w.now());

		w.pass(10_000);
		const renamed = w.serverOrg.read();
		renamed.folders[0]!.name = "Keep C";
		// Also add a legacy completed unit without an assignment: must stay untouched.
		renamed.folders[0]!.topic!.completedUnitIds.push("d");
		w.serverOrg.write(renamed, w.now());

		w.pass(5_000);
		await w.syncRound();

		// Restore desktop's chat_c file so desktop checks stay clean.
		fs.writeFileSync(path.join(w.desktopDir, "chats", "chat_c.json"), backupC, "utf-8");

		const serverReport = w.report(w.serverDeps);
		assert.equal(serverReport.name, "Keep C");
		assert.deepEqual(serverReport.rawSessions, { a: "chat_a", c: "chat_c" });
		assert.deepEqual(serverReport.rawCompleted, ["a", "c", "d"]);
		assert.deepEqual(serverReport.unavailable, ["c"], "non-tombstoned missing chat_c stays unavailable");
		assert.equal(serverReport.states.a, "complete");
		assert.equal(serverReport.states.b, "upcoming");
		assert.equal(serverReport.states.c, undefined);
		assert.equal(serverReport.states.d, "complete");

		const fakeState: AuthorityState = {
			version: 1,
			startedAt: BASE_TIME,
			backup: null,
			seq: 2,
			seen: {},
			sessions: {
				chat_live: { holder: DEVICE_ID, version: 1, seq: 1, stamp: "1:1", digest: "d" },
				chat_dead: { holder: DEVICE_ID, version: 2, seq: 2, stamp: null, digest: null, deletedAt: BASE_TIME },
			},
		};
		assert.deepEqual([...deletedSessionIds(fakeState)], ["chat_dead"]);
		assert.equal(deletedSessionIds(null).size, 0);
	});
});
