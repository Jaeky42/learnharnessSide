/**
 * THE CORE PUBLIC API — the only module the shell (app/, components/) may
 * import. Everything exported here is browser-safe: pure logic + types,
 * no node builtins, no fs, no network.
 *
 * Server-side surfaces (chat streaming, store reads) live behind
 * src/server's barrel instead — the import law (eslint.config.mjs):
 *
 *   components/**  →  "@/src/core"        (this barrel, ONLY)
 *   app/**         →  "@/src/core" + "@/src/server"
 *
 * Server-only core modules (core/graph.ts emission/derivation) are pure
 * but need storage ports passed in by a server caller, so they are
 * deliberately NOT re-exported here — the server imports them directly.
 * The storage PORT TYPES are types-only and browser-safe, hence re-exported.
 */

export * from "./contracts.ts";
export { embedLearnerImage } from "./learner-image-svg.ts";
export * from "./ports.ts";
export * from "./chains.ts";
export * from "./source-organization.ts";
export * from "./source-selection.ts";
export * from "./session-folders.ts";
export * from "./source-label.ts";
export * from "./render-settings.ts";

export * from "./question-core.ts";
// The event bus (push architecture, 2026-10-02): vocabulary + emit/subscribe
// for every layer; the browser shell consumes the types + the runtime names
// through this barrel (shell law: pure core via @/src/core only).
export * from "./events.ts";
// clusters.ts (Louvain) is deliberately NOT re-exported: nothing in the
// shell runs community detection — the snapshot carries the partition
// from the server. Keeping it out keeps the heavy clustering deps out of the
// client bundle (verified 2026-09-13: chunks contained it while this
// line existed). Same logic as layout-settle.ts below.
export * from "./layout.ts";
export * from "./plan-tree.ts";
export * from "./phases.ts";
export * from "./pending.ts";
export * from "./prompt-segments.ts";
export * from "./math-delims.ts";
// Wave B (owner-approved 2026-09-26): the native record (LhMessage), the
// and the input-events contract — all
// pure logic, browser-safe.
export * from "./native-messages.ts";
// Perf round: the browser copy of a record leaves reasoning signatures out.
export { withoutThinkingSignatures } from "./browser-record.ts";
export * from "./random-id.ts";
export { copyImmutableData } from "./immutable-data.ts";
export * from "./compaction.ts";
export * from "./input-events.ts";
export { parseFilePaths, quoteFilePath, filePathLabel, isDirectoryReference, directoryReferencePath } from "./file-paths.ts";
export type { FilePathPart } from "./file-paths.ts";
export * from "./citations.ts";
export { parseComposerTokens } from "./composer-tokens.ts";
export type { ComposerToken } from "./composer-tokens.ts";
// Wave D (owner-approved 2026-09-26): the client view model — the grouping
// canon (one continuous assistant document, step separators) ported from
// the deleted server projection to the client side. Pure, browser-safe.
export * from "./view.ts";
export { continueTranscriptSource, provisionalTranscriptSource, transcriptViewSource } from "./transcript-view-source.ts";
export * from "./tool-parts.ts";
export * from "./answer-presentation.ts";
export * from "./prices.ts";
export * from "./context-usage.ts";
export type { ChatGPTStatus, ChatGPTControlBridge } from "./contracts/chatgpt.ts";
export { NATIVE_SUBSCRIPTIONS } from "./contracts/subscriptions.ts";
export type { NativeSubscriptionProviderId, NativeSubscriptionLogicalId, NativeSubscriptionStatus, NativeSubscriptionSnapshot, NativeSubscriptionScope, NativeSubscriptionControlBridge, SubscriptionInteraction, SubscriptionPrompt } from "./contracts/subscriptions.ts";
export * from "./cost-summary.ts";
export { CLAUDE_CODE_PROVIDER, CLAUDE_CODE_MINIMUM_VERSION, CLAUDE_CODE_MODEL_ALIASES, type ClaudeCodeStatus } from "./contracts/claude-code.ts";
// FORK (antigravity): Google Antigravity CLI ACP contract constants & types.
export {
	ANTIGRAVITY_PROVIDER,
	ANTIGRAVITY_LABEL,
	ANTIGRAVITY_MINIMUM_VERSION,
	type AntigravityInstallationState,
	type AntigravityInstallationStatus,
	type AntigravityLoginPhase,
	type AntigravityLoginView,
	type AntigravitySettings,
	type AntigravityStatus,
	type AntigravityConnectionStatus,
	isAntigravitySideContinuationUnavailable,
} from "./contracts/antigravity.ts";
export { parseAntigravityVersion } from "./antigravity-version.ts";
export * from "./fuzzy.ts";
// settings.ts + settings-resolution.ts (settings-storage wave, 2026-09-19):
// the user-settings record's shape/sanitizer (pure) and its fully-resolved
// view. Browser-safe — the Wave-4 panel imports these directly.
export * from "./settings.ts";
export * from "./file-access.ts";
// themes.ts (theme wave, 2026-11-04): the 12-color theme vocabulary, the
// presets and the theme → CSS-token adapter — pure, shared by the layout,
// the provider, Settings and the themes API.
export * from "./themes.ts";
export * from "./dictation.ts";
export * from "./local-stt.ts";
// graph-deletion.ts (wave 6): the whole module is PURE but storage-port
// driven — the deletion RUNS server-side only. The shell needs exactly one
// two type-only things from it: the ChatDeleteMode union (the delete
// dialog's two-option design + the DELETE query param) and the stats
// shape its success line describes, hence this type-only re-export.
export type { ChatDeleteMode, ChatDeletionStats } from "./graph-deletion.ts";
export * from "./settings-resolution.ts";
export * from "./search.ts"; // search port (search wave, 2026-09-20)
export * from "./session-find.ts";
export * from "./session-navigation.ts";
// auth-keys.ts (auth-keys wave, 2026-09-19): the curated key catalog +
// shape rules + masking — pure, browser-safe (the auth page binds to the
// /api/keys routes built on it).
export * from "./auth-keys.ts";
// keyboard.ts: the shortcut registry + binding normalization (pure, browser-safe).
export * from "./keyboard.ts";
export * from "./plugin-shortcuts.ts";
export * from "./coverage.ts";
// session-markdown.ts (2026-09-27 engine; first consumer 2026-10-06): the
// ONE session→markdown formatter — the extractor's view and the user-facing
// export share it. Pure, browser-safe.
export * from "./session-markdown.ts";
// The Tutor window's view of upstream's side conversations: order and step labels. Pure.
export * from "./tutor-view.ts";
// The notes drawer's pure logic (properties, sections, links, split plans).
export * from "./notes.ts";
// The Obsidian vault on the cloud server (cloud sync Phase 4): rules and wording.
export * from "./obsidian-sync.ts";
// The sync screens (cloud sync Phase 6): the approved wording, and the
// server address rule the pairing form shares with the engine. Both pure.
export * from "./sync/screens.ts";
export { normalizeServerAddress, type ServerAddress } from "./sync/address.ts";
// Accounts on one server: the approved wording for the account screens
// (import-free, browser-safe; a test keeps it so) and the owner screen's view type.
export * from "./account-screens.ts";
export type { AccountsView } from "./accounts.ts";
// side-chat.ts (shared side conversations): ask-input validation,
// thread lookup and the side model's lesson document. Pure, browser-safe.
export * from "./side-chat.ts";
export * from "./plugins.ts";
export { normalizePluginIcon } from "./plugin-icon.ts";
export { COMMUNITY_CREDIT_URL, COMMUNITY_SECURITY_URL, COMMUNITY_README_IMAGE_COUNT, communityListingReport, communityReadmeBase, communityReadmeImagePath, communitySource, type CommunityOffer, type CommunityReadme } from "./community-catalog.ts";
export { pluginVersionLabel, type PluginUpdateSettings } from "./plugin-update-settings.ts";
export * from "./plugin-questions.ts";
export * from "./plugin-problems.ts";
export * from "./plugin-view-context.ts";
export * from "./plugin-submissions.ts";
export type * from "./plugin-ui.ts";
export type * from "./plugin-tree.ts";
export * from "./plugin-agents.ts";
// FORK (empty reply): the page hides a dropped empty ChatGPT/OpenAI attempt
// with the agent guard's own definition. Pure, browser-safe.
export { isGuardedEmptyReply } from "./empty-reply.ts";
// FORK (voice): the GPT-Live trial's pure rules (models, voices, prices, the
// trial's words, captions, which option was said). Pure, browser-safe.
export * from "./voice/live.ts";
export * from "./voice/blocks.ts";
// FORK (voice): Phase 1, the lesson speaks: the call's fixed parts, the words on
// screen, the words handed to the voice, and the speak driver. Pure, browser-safe.
export * from "./voice/lesson.ts";
export * from "./voice/screens.ts";
export * from "./voice/handover.ts";
export * from "./voice/speak.ts";
// FORK (voice): Phase 2, hearing the learner and the interpreter's prompt.
export * from "./voice/hear.ts";
export * from "./voice/no-interrupt.ts";
export * from "./voice/interpret.ts";
// FORK (multi-session topics): pure topic DAG, unit statuses, handoff brief, and seed message engine.
export * from "./topic.ts";
export * from "./topic-navigation.ts";
export * from "./topic-progress.ts";
