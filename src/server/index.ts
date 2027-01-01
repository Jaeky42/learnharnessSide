/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
// Perf round: the composite session stamp, shared by the full GET, ?only=stamp and the lesson page.
export { browserState, readBrowserState, type BrowserState } from "./browser-stamp.ts";
export { projectNativePoseMessages } from "./antigravity-pose.ts";
export * from "./graph.ts";
export * from "./source-organization.ts";
export * from "./source-deletion.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export { convertPdf } from "../agent/subagents/pdf-ops.ts";
export { joinPages } from "../agent/subagents/pdf-markdown.ts";
export * from "./commit-positions.ts";
export * from "./jobs.ts";
export { prepareSubmissionImages, prepareSubmissionImageChannels } from "./submission-images.ts";
export * from "./stores.ts";
export { refreshWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	readSettingsSnapshot,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";
export { promptOverrides } from "../store/prompt-overrides.ts";
export { themeStore } from "../store/themes.ts";
export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";
export { richCodeBlocksBoot } from "./rich-code-blocks-boot.ts";
export { isValidSegmentPath } from "../core/prompt-segments.ts";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export { authStore, AuthStorageError } from "../store/auth.ts";
export * from "./settings-body.ts";
export { batchTranscriptionPost } from "./batch-stt.ts";
export { customSttKeyGet, customSttKeyMutation, clearCustomSttKey } from "./custom-stt-key.ts";
export { localSttStatusResponse, localSttDownloadResponse, localSttRemoveResponse, transcribeParakeet } from "./local-stt/http.ts";
export { fileAccessConfigurationError } from "./file-access.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { sideChats, createSideChatService, type SideChatService, type SideChatDeps, type SideStreamEvent } from "./side-chat.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export {
	notesTreeResponse,
	notesActionResponse,
	noteReadResponse,
	noteSaveResponse,
	noteAttachmentResponse,
	noteAssetResponse,
	noteHomeResponse,
	noteSetHomeResponse,
} from "./notes.ts";
export { abortPluginWorkerActivity } from "./plugin-worker-activity.ts";
export * from "./model-catalog.ts";
export { refreshModelCatalog } from "./remote-model-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
export { sessionCost } from "./pricing.ts";
export { initializePlugins, getPluginHost, getPluginAgentContributions, getPluginQuestionTypeResolver, pluginTransport, communityPluginCatalog } from "./plugins.ts";
export { createPluginDocumentRoute } from "./plugin-transport.ts";
// FORK (phone attachments): chat attachment document-to-Markdown route adapter.
export { createAttachmentDocumentRoute } from "./attachment-documents.ts";
export { pluginProblemAvailabilityOf, type ProblemTypeResolver } from "./plugin-problems.ts";
export { pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, preparePluginQuestionDismissal, type QuestionTypeResolver } from "./plugin-questions.ts";
export { claudeCodeInstallationResponse } from "./claude-code.ts";
export { antigravityInstallationResponse } from "./antigravity.ts";
// The custom endpoint module (registers into piModels() + probes for models).
// No import side effects; the boot sync lives in stores.ts.
export * from "./custom-provider.ts";
export { customProviderGet, customProviderMutation } from "./custom-provider-http.ts";
// FORK (server mode): server-mode login (cloud sync Phase 1; docs/fork/server.md).
export {
	serverModeEnabled,
	loginPageResponse,
	setupPageResponse,
	setupResponse,
	loginResponse,
	logoutResponse,
	accountResponse,
	changePasswordResponse,
	signOutEverywhereResponse,
	unpairAllResponse,
} from "./server-auth.ts";
// Multi-account: Download my data (a .zip of this copy's data folder).
export { accountExportResponse } from "./account-export.ts";
// FORK (server mode): Claude sign-in on the cloud server (cloud sync Phase 2).
export { claudeLoginStatusResponse, claudeLoginControlResponse, claudeLoginOpenResponse } from "./claude-login-http.ts";
// FORK (antigravity): Google Antigravity CLI connection, login & on-demand server install routes.
export { notifyAntigravityChange } from "./antigravity-config.ts";
export { antigravityStatusResponse, antigravityControlResponse, antigravityOpenResponse } from "./antigravity-http.ts";
export { obsidianStatusResponse, obsidianControlResponse } from "./obsidian-sync-http.ts";
// FORK (voice): the GPT-Live trial page's two routes, server mode only (Phase 0 of the voice plan).
export { voiceTrialAvailable, voiceTrialSessionResponse, voiceTrialHangupResponse, voiceTrialChatGPTModelsResponse } from "./voice-trial.ts";
// FORK (voice): Phase 1, the call for a lesson (server mode only).
export { voiceLessonSessionResponse, voiceLessonAliveResponse, voiceLessonHangupResponse } from "./voice-lesson.ts";
export { voiceLessonInterpretResponse } from "./voice-interpret.ts";
// FORK (cloud sync): Phase 5, pairing, and this copy's own sync control.
export { desktopsResponse, pairResponse, helloResponse, unpairSelfResponse, sessionsExchangeResponse, sessionBundleResponse, sessionTakeResponse, sessionPictureResponse, graphLogResponse, mapsExchangeResponse, flashcardsExchangeResponse } from "./sync/http.ts";
export { heldElsewhereResponse, holdsSession } from "./sync/engine.ts";
import "./sync/local-work.ts";
import "./sync/autostart.ts";
export { cloudStatusResponse, cloudActionResponse } from "./sync/cloud-http.ts";
// FORK (multi-session topics): topic coordinator, runtime instructions, and unit/split session advancement.
export { readChatTopic } from "./topic-context.ts";
export {
	advanceTopicSession,
	TopicAdvanceError,
	createTopicToolCoordinator,
	buildTopicRuntimeInstruction,
	flushTailExtraction,
} from "./topic-service.ts";
