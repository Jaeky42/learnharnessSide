# Models and agents: the fork's additions

## Claude Code: Fable in the model list

- The Claude Code (CLI billing) list is upstream's own four entries: `opus`, `sonnet`, `haiku` and `fable`, all short names that the CLI resolves itself. Since the 0.7.0 merge the fork adds nothing to it: `src/agent/claude-code/provider.ts` (`CLAUDE_CODE_MODELS`) and `src/agent/claude-code/constants.ts` are upstream's again.
- **What the fork still adds:** the model menus keep the Claude Code models together at the bottom, alphabetically (`compareModels` in `components/settings/model-menu.tsx`); everything else stays alphabetical by id. Upstream sorted only by id, which put haiku, opus and sonnet at the bottom by chance and fable near the top.
- **Retired at the 0.7.0 merge:** the fork's own "Claude Fable" entry, and the mapping `claudeCliModel` that passed the full id `claude-fable-5-2` to `claude --model`. Upstream now lists `fable` itself and the CLI knows it as a short name (the Claude Code program, version 2.1.332, lists `fable` among its short names in its help). The owner chose upstream's entry ("The owner's decisions and approved words" below).
- **Untouched by the 0.8.0 merge:** upstream v0.8.0 changed neither `src/agent/claude-code/provider.ts` nor `src/agent/claude-code/constants.ts` (checked with `git diff v0.7.0 v0.8.0`), so the list is as above. It did change the CLI's discovery and stream files (`binary.ts`, `cli-events.ts`, `installation.ts`, `rejected-output.ts`, `stream.ts` in `src/agent/claude-code/`): the app finds `claude.exe` inside a global npm install on Windows and accepts four-part CLI versions; nothing of the fork's is in them.
- Whether a Claude plan can use Fable through Claude Code is up to Anthropic; if not, the CLI's error shows in the lesson.
- **Not checked:** no real request was made with `--model fable`; only the program's help text was read.
- Tests that pin the list: `tests/claude-code-provider.test.ts`, `model-catalog.test.ts`, `claude-code-usage.test.tsx`, `claude-code-opt-in.test.ts` (upstream's, unedited by the fork); the order: `tests/phone-layout.test.ts`.

### The owner's decisions and approved words

- **Upstream's short name `fable`, and the fork's mapping removed** (the owner's choice at the 0.7.0 merge, "The owner's decisions at the 0.7.0 merge" in `docs/fork/upstream.md`). It replaces the owner's earlier ask for a fork entry listed as `fable` with the full id behind it (`docs/fork/history/models-and-agents.md`, "Claude Code: the fork's Fable entry").

## Google Antigravity (`agy` CLI): Gemini models

- **What it is:** LearnHarness invokes the unmodified Google Antigravity CLI (`agy acp`, minimum version `1.5.17`, `ANTIGRAVITY_MINIMUM_VERSION`) using the learner's Google account's Gemini plan (Free, Google AI Pro, or Google AI Ultra). Credentials remain inside `agy` and never fall back to an API key (`src/agent/antigravity/`).
- **UI and connection (`components/settings/antigravity-connection.tsx`):**
  - Shown under **Settings → Providers → Subscriptions** (`Google Antigravity`) and `SetupDialog`, matching `ChatGPTConnection`'s visual layout 1:1: disconnected shows `Connect`, and connected shows an account email chip (`status.account`, falling back to `"Google Antigravity account"`) beside `Manage…`.
  - The Connect / Manage dialog shows the Desktop or Server privacy/plan notice (in Connect view), `Allow background use` toggle (default On, `"Background work counts toward your Google Antigravity plan usage."`), `Google privacy` and `Antigravity` links, and a branded `[G] Continue with Google Antigravity` button (`Enable background use` slot helpers also appear on `cheap` and `vision` slots in `components/settings/agent-section.tsx` and `components/setup-dialog.tsx`). Desktop shows CLI install/update commands with an inline `Check again` button only when `agy` is missing or outdated; Server shows zero technical install clutter and runs on-demand installation seamlessly (`"Preparing Google Antigravity…"`). Pending sign-in shows `"Waiting for browser sign-in…"` and the code-paste card (`Open Google sign-in ↗`, `Finish sign-in`, countdown timer). Manage view renders the account identity strip (plus `Sign in again` if `signedIn === false`) and `"Disconnect account?"` confirmation (`Disconnect account`).
  - **Desktop Zero-Overhead Law:** `AntigravityUIProvider` wraps `SettingsDialogProvider` (`components/settings/settings-dialog.tsx`) and never fetches `/api/antigravity` on initial app mount; it fetches lazily only when `AntigravityConnection` mounts, `openDialog()` is called, or `AntigravityBackgroundAccess` mounts with `provider === "antigravity"`. No browser storage (`localStorage`, `sessionStorage`, `indexedDB`) is used.
- **Active Gemini model catalog and subscription classification (`src/agent/antigravity/provider.ts`, `src/core/prices.ts`):**
  - Curated models (`ANTIGRAVITY_MODELS`): `gemini-4-neon` (Gemini 4 Neon: `low`, `medium`, `high`, `xhigh`), `gemini-4-carbon` (Gemini 4 Carbon: `low`, `medium`, `high`, `32,768` max output tokens), `gemini-4-hydrogen` (Gemini 4 Hydrogen: `low`, `medium`, `high`, `xhigh`), `gemini-3.1-pro` (Gemini 3.1 Pro: `low`, `high`), `gemini-3.7-flash` (Gemini 3.7 Flash: `low`, `medium`, `high`), and `gemini-3.6-flash` (Gemini 3.6 Flash: `low`, `medium`, `high`), each supporting `["text", "image"]` input, a `1,048,576`-token (`1M`) context window, `null` on unsupported entries in `thinkingLevelMap` so UI pickers show only supported effort levels, and `clampThinkingLevel`-backed wire clamping in `mapThinkingEffort`.
  - Retired models excluded from dynamic discovery (`RETIRED_ANTIGRAVITY_MODELS`): `gemini-4-argon` and `gemini-3.8-flash`.
  - Newly advertised `gemini-*` entries returned by `agy` `session/new` `configOptions` are registered at runtime (`recordDiscoveredAntigravityModels`, defaulting to `low`/`medium`/`high` and dynamically syncing their `thinkingLevelMap` via `recordDiscoveredAntigravityThinkingLevels` when `agy acp` returns `thought_level` options).
  - `src/core/prices.ts` (`isAntigravityPlan`, `subscriptionLabel`) returns `"Google Antigravity"` for `antigravity:*` models (`isSubscriptionModel("antigravity:...") === true`), so turns count as subscription usage with zero `Unpriced turns`; `src/server/model-catalog.ts` exposes `antigravity` models (with `cost: null` and their `1,048,576` context window) when opted-in (`antigravity.enabled`) and `agy` is installed (`antigravityAvailable()`).
- **Model menu sorting and subscription badge (`components/settings/model-menu.tsx`):**
  - `compareModels` pins **only** `claude-code` at the bottom; `antigravity` models sort **alphabetically in the main model list**.
  - Through `subscriptionLabel`, `ModelMenuList` natively renders the `"Google Antigravity"` badge (`title="Subscription connection"`), `"Google Antigravity (subscription) · <id>"` subtitle, and `"1M"` context window.
- **Runtime, context budget, and isolation:**
  - Each ACP turn builds an ephemeral private workspace (`src/agent/antigravity/agent-files.ts`, `.agents/agents/learnharness.md` with `commandExecutionPolicy: off` and `tools: []`), strips both LearnHarness `fillGap` keys and ambient OS `GEMINI_API_KEY` / `GOOGLE_API_KEY` / `GOOGLE_GEMINI_API_KEY` / `GOOGLE_GEMINI_BASE_URL` (`toAntigravityEnv` in `src/agent/antigravity/stream.ts`) with zero API-key fallback on `-32000`, and exposes LearnHarness tools over a loopback-only (`127.0.0.1`) Bearer-authenticated MCP HTTP bridge (`src/agent/antigravity/tool-bridge.ts`).
  - Side Tutor (`src/agent/side-chat.ts`), Voice View utterance interpretation (`src/server/voice-interpret.ts`), and one-shot plugin inference (`src/server/plugin-inference.ts`) omit `sessionId` for `antigravity` so auxiliary calls never touch a parked main ACP process.
  - `StatsBar` (`components/stats-bar.tsx`) renders `"Google Antigravity"` subscription usage (`Usage` summary row and per-turn `"Google Antigravity"`, never `"CLI"` or `Unpriced turns`); `contextLimitForModel` (alongside `cliContextWindowOf` in `src/core/native-messages.ts` and `sideContextWindow` in `src/server/side-context-budget.ts`) prefers a live session-reported ACP `cliContextWindow` when present and otherwise falls back to the catalog `1M` limit, showing `"Window reported by Google Antigravity CLI."` only when `cliContextWindow` matches the selected model.
  - Background consent (`allowBackgroundUse`, `src/agent/antigravity/bridge.ts` + `src/agent/subscription-connections.ts` + `antigravityStream` in `src/agent/models.ts`) gates background helper jobs (`researcher`, `demoBuilder`, `visualMaker`, `pdfReader`), knowledge-graph extraction, compaction, background `continue`, background plugin inference, and automatic follow-up steer delivery (`src/server/jobs.ts` + `src/server/chat-handler.ts`), while keeping foreground lessons, Side Tutor, and Voice View active and immediately waking parked steers when re-enabled.
  - Credential paths `.config/antigravity` (`~/.config/antigravity/plugin-secrets.json`) and `.gemini` are hard-blocked from all agent filesystem tools (`SENSITIVE_HOME_PATHS` in `src/agent/tools/fs-shared.ts`).

### The owner's decisions and approved words

1. **Unmodified `agy` CLI as a first-class subscription connection:** Run `agy acp` using the Google account's Gemini plan (Free, Google AI Pro, or Google AI Ultra) with credentials kept inside `agy` and no API-key fallback; expose it under **Settings → Providers → Subscriptions** matching `ChatGPTConnection`'s `[ email ] Manage…` row, `[G] Continue with Google Antigravity` button, `Google privacy` / `Antigravity` links, and `Allow background use` toggle (default On).
2. **Main-list alphabetical sorting & native `"Google Antigravity"` subscription classification:** Keep `compareModels` pinning only `claude-code` at the bottom so `antigravity` models sort alphabetically in the main model list, and classify `antigravity:*` via `subscriptionLabel` (`"Google Antigravity"`) so model menus and `StatsBar` display `"Google Antigravity"` subscription badges/usage and `1M` context windows rather than `"CLI billing"` or `Unpriced turns`.
3. **Active Gemini model catalog + dynamic discovery:** Ship the active Gemini 4 / Gemini 3.x lineup (`gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-3.1-pro`, `gemini-3.7-flash`, `gemini-3.6-flash`, retiring `gemini-4-argon` and `gemini-3.8-flash`) with 1M context window (overridden by live ACP `cliContextWindow` when reported), image input, thinking-level clamping, and runtime `session/new` `gemini-*` discovery.
4. **Per-container server install strategy:** Pre-install `agy` on container start only when `LH_ACCOUNT_TAG` is unset (owner/single-copy container); invited member containers skip the ~338 MB boot download and install `agy` seamlessly **on demand** (`$HOME/.local/bin`, `"Preparing Google Antigravity…"`) when **Continue with Google Antigravity** is clicked, while Desktop prompts users to install locally (`irm https://antigravity.google/cli/install.ps1 | iex` / `install.sh`) and click **Check again** only when `agy` is missing or outdated.
5. **Asymmetric disconnect semantics & credential isolation:** Desktop **Disconnect account** disables Antigravity in LearnHarness settings only without signing out the user's shared OS keyring session for local Antigravity app/CLI; Server **Disconnect account** disables it in settings and runs `agy logout` in the container (surfacing an explicit error if CLI sign-out fails); `.config/antigravity` and `.gemini` remain blocked in `fs-shared.ts`.

### Rulings, limits and open items

- **Not checked against a live Google account:** Offline ACP/MCP round-trips were smoke-tested against `agy` v1.5.29 over `127.0.0.1` loopback, while OAuth login/installer and UI flows drive scripted CLI doubles and mocked `/api/antigravity` responses. Live Google account `agy login --no-browser`, real Gemini quota/billing behavior, and per-container VPS install require live Desktop and VPS verification.

### Code and tests

- **Code:** `src/core/contracts/antigravity.ts`, `src/core/{index,prices,settings,native-messages}.ts`, `src/agent/antigravity/{binary,bridge,constants,installation,agent-files,acp-client,tool-bridge,transcript,launch,provider,stream}.ts`, `src/agent/{models,side-chat,subscription-connections}.ts`, `src/agent/tools/fs-shared.ts`, `src/server/{antigravity-config,antigravity-login,antigravity-http,model-catalog,keys,pricing,chat-handler,jobs,plugin-inference,voice-interpret,side-context-budget,settings-body,index}.ts`, `app/api/antigravity/{route,open/route}.ts`, `app/api/settings/[section]/route.ts`, `components/settings/{antigravity-connection,subscription-connections,settings-dialog,agent-section,model-menu}.tsx`, `components/{setup-dialog,stats-bar}.tsx`, `deploy/{docker-entrypoint.sh,update.sh}`.
- **Tests:** `tests/antigravity-binary-and-install.test.ts`, `tests/antigravity-acp-stream.test.ts`, `tests/antigravity-login-http.test.ts`, `tests/antigravity-connection-ui.test.tsx`, `tests/antigravity-background.test.ts`, `tests/subscription-usage.test.tsx`.


## OpenAI and ChatGPT: GPT-6.2 in the model list

- **Why:** the owner asked for the ChatGPT models released on 17 November 2026, **GPT-6.2 Astra** and **GPT-6.2 Sol** (API ids `gpt-6.2-astra` and `gpt-6.2-sol`). The model library had no entry for them, so the fork added its own until the library caught up.
- **Since the 0.8.0 merge the library lists both** (`@earendil-works/pi-ai` and `pi-agent-core` 1.7.0; 1.5.2 before), so the fork's extras are removed: `src/agent/extra-models.ts` and `tests/extra-models.test.ts` are deleted, and `src/agent/models.ts` and `src/server/model-catalog.ts` are identical to upstream v0.8.0 (no fork edit is left in either). The ChatGPT list shows a model when the account's own list offers it and the library's `openai` catalog has the same id (`refreshChatGPTModels` in `src/agent/chatgpt-bridge.ts`), and the library now has both. The old text is in `docs/fork/history/models-and-agents.md`, "GPT-6.2: the fork's own entries (retired at the 0.8.0 merge)".
- **What the library gives them:** the values the fork had copied from GPT-6.1 Sol: a 272,000-token context window, 128,000 output tokens, the thinking levels low to max (no "off"). The library also lists healthcare variants of both with a 1,050,000-token window.
- **Cost** (an API key only; a ChatGPT plan shows no cost): the library's own. Astra: 8 input and 40 output per million tokens, cache 0.4 and 10, plus a tier above 272,000 input tokens (16 and 60, cache 0.8 and 20). Sol: GPT-6.1 Sol's, with the same tier. This replaces the fork's Astra prices, which came from press reports (their cache prices had been only guessed); the library's values were not checked against OpenAI's own pages.
- **Where the 272k comes from** (the owner asked): the library's `openai` catalog lists 272,000 for nearly every newer model, with a price tier that starts above 272,000 input tokens; only the "pro" models and the healthcare variants are listed at 1,050,000. The ChatGPT list takes its entries from that catalog, not from the library's separate `openai-codex` catalog, which lists GPT-6.1 Sol at 500,000. The compaction trigger is the smaller of the Settings value (150,000 by upstream's default; Settings → Agent → Context → "Compaction threshold") and the window less 16,384, so with the default the window's size changes nothing.
- **Upstream's remote catalog** (Settings → Agent, "Refresh model catalog"; `POST /api/models`) overlays the library's catalog under an API key. The ChatGPT list never takes that overlay, as upstream intends.

### The owner's decisions and approved words

- **At the 0.7.0 merge** the owner chose, of three, to add the models in the fork at once, over waiting for the library. **Removing the extras once the library had them** was approved with the 0.8.0 plan, without a question of its own.

### Rulings, limits and open items

- **Test** (`tests/gpt-62-in-library.test.ts`): both ids once through `piModels()`, and the real `refreshConnectionCatalog("chatgpt")` with a scripted account lists both. It fails with a message that says the library dropped a model, and that `src/agent/extra-models.ts` is to be restored (from git history), if a newer library loses one.
- **Not verified:** OpenAI's own pages couldn't be reached from the development sandbox; no real request and no real ChatGPT account list was tried. If ChatGPT lists the models under other ids on an account, they don't show. If OpenAI refuses a request, the error shows in the lesson; the owner's first use is the test.

## Research: one wrap-up request

- **A research job that ends without a brief gets one wrap-up request** (owner's report: research agents fail to produce text).
  - **The fault is upstream's**: the brief is the text of the run's **last** assistant message (`runSubagent` in `src/agent/subagents/pi-run.ts`), and a run with no text there fails with "Research failed: the researcher produced no text" (`src/agent/subagents/runner.ts`).
  - **No limit on model calls, as upstream** (since the 0.7.0 merge). Upstream removed every background helper's implicit turn cap (`maxTurns` is optional in `runSubagent`, and the researcher passes none), so a run can no longer end on a capped tool call. The fork's own 16-call limit is gone.
  - **Three ways to get there, each reproduced** with the real researcher loop and scripted model replies (no real model; a fourth, the call limit, existed until 0.7.0):
    1. **hidden text:** the last message has only thinking. Newer Claude models return text written next to a tool call as a thinking block, and the researcher has no tool to hand its brief in (the teacher and the Tutor have `send_to_user`);
    2. **the brief too early:** the brief and one more tool call in one message, then a closing message without text;
    3. **cut off:** the last message runs out of output room while thinking.
  - **Which of these the owner met isn't known**: that needs a failed job's record. (With the old limit, `usage.steps` at the limit meant the call limit.)
  - **The rule** (`wrapUp` on `runSubagent`, used by the researcher only):
    - when the run's last message has no text, the researcher is sent the wrap-up message once, and that reply's text is the brief. (A last message that is a tool call counts too, but only an explicit `maxTurns` on a caller that also passes `wrapUp` can leave one; the researcher passes neither.)
    - a tool call in that reply is refused, not run. The tools stay declared: taking them away in the middle of a run invalidates the earlier thinking blocks on newer Claude models;
    - still no text: the same failure as before;
    - not after Stop or a provider's error. The wrap-up call is counted in the job's usage like any other;
    - a run that ends with a brief makes no extra call, and nothing on screen changed.
  - **Not changed:** the PDF reader (its own loop) and every other helper.

### The owner's decisions and approved words

- **The owner's decisions** (one question each):
  - **a wrap-up request**, over that plus a hand-in tool for the brief (sturdier on Claude models, but it changes the researcher's prompt for every run) and over no fix;
  - **no limit on model calls, as upstream** (0.7.0 merge; over keeping 16 and over a higher safety limit of about 40). It replaces the earlier "the limit is 16 model calls" (`docs/fork/history/models-and-agents.md`, "Research: the 16-call limit and the first wrap-up words");
  - **the wrap-up request stays** for a run whose last message has no text (0.7.0 merge; over dropping it as upstream);
  - **the wrap-up's words** (0.7.0 merge; `RESEARCH_WRAP_UP_MESSAGE` in `src/agent/subagents/researcher.ts`): "Your last message contained no brief. Do not call any more tools. Write your final brief now, in the required format, using only what you have already gathered. If something could not be established, say so under Gaps." Chosen over dropping only the first sentence and over keeping "Your research time is up.", which no longer fits a run with no time limit. The first wording is in the history file.

### Rulings, limits and open items

- **Not checked:** a real model (whether it follows the wrap-up message, and how a real provider takes a refused tool call), and a job through the real screen.
- **Known limit:** a brief written beside one more tool call, followed by a closing message that has some text ("Done."), still delivers the closing text. A real brief can't be told from a closing remark without guessing.
- **A run with no limit can run long:** nothing but Stop ends a researcher that keeps calling tools. This is upstream's behaviour and the owner's choice over a safety limit.

### Code and tests

- **Code:** `src/agent/subagents/researcher.ts` and `pi-run.ts` (each edit marked `FORK (research wrap-up)`). Both files are untouched by upstream's 0.8.0 (nothing to merge).
- **Tests:** `tests/researcher-wrap-up.test.ts` (the wrap-up's words; no limit: 20 tool turns then a brief, with no wrap-up; each of the three ways; a refused tool call in the wrap-up reply; abort and provider errors send none; `runSubagent` without `wrapUp` as before). `tests/background-turn-limits.test.ts` is upstream's, with one case changed for the wrap-up: a naturally empty reply now takes two requests, and the second reply is still no brief.

## ChatGPT and OpenAI: an empty reply is asked again

- **Why:** on ChatGPT models (GPT-6.2 Astra was where it was reported) a lesson sometimes stopped right after the learner answered a question. The model's reply was empty: no text and no tool call (on the owner's server, no thinking block either). The agent loop takes any reply without a tool call for the end of the run, the app saved it as a finished reply, nothing owed a continuation, and the lesson waited until the learner typed. A plain retry of the same request came back empty every time ("The plain retry, as it failed in use" in `docs/fork/history/models-and-agents.md`); a "continue" typed by the learner got the lesson going.
- **What happens now** (`src/agent/empty-reply-guard.ts`, wired into the agents' `finishTurn` and `convertToLlm` in `src/agent/teacher-agent.ts`):
  - **The empty reply is dropped and one more request is sent, with a nudge**, in the same turn. The empty reply is taken out of the next request's context, out of the loop's new messages and out of the agent's state, so it is neither sent nor saved. The new request is the same conversation with one user message added at its end: "Continue. (Your previous reply was empty; respond to the learner's last input now and do not mention this note.)" (`EMPTY_REPLY_NUDGE_TEXT`). At most 2 requests per empty turn.
  - **The nudge is in that one request only.** It is added where the conversation is converted for the model (the guard's `withNudge` wraps `toLlmMessages`), and used up there. It is never in the agent's state, the saved record, sync or the events the page receives, and no later request of the run or of a later turn carries it. Nothing new is stored: no new message type and no added message.
  - **Still empty after the nudge:** that reply is saved as a failed reply (`stopReason: "error"`, with the sentence below as its error), so the lesson shows the existing red failed-reply line and its Retry button, which work unchanged. The line reads "Something went wrong: The teacher returned an empty reply. Retry when ready.": the first three words are that line's own prefix for every failed reply. The run ends there, as it does after a provider's error. Retry starts a normal turn, without the nudge.
  - **When it applies, all of these:**
    - the conversation model's provider is `chatgpt` (the plan sign-in) or `openai` (an API key); every other provider behaves as before;
    - the agent is one of the lesson's own three (prober, teacher, practice). Not the Tutor's side questions, and not the helpers;
    - the reply ended normally (`stopReason: "stop"`; never after an error, a stop, a cut-off or a tool call) and has no tool call and no text with anything but whitespace;
    - no earlier reply of this turn had a tool call or text: a turn that ran a tool and then returned empty is not nudged;
    - the request is owed to the learner: a request the app counts as automatic (`callPurpose.background`, a wake from a finished helper) is not nudged.
  - **Where it sits among upstream's guards** (0.8.0 merge; checked by reading `src/agent/teacher-agent.ts`): the order is upstream's length check inside the stream (`guardEmptyLengthStream`: a reply cut off for length with no text and no tool call becomes a retryable error), then the agent loop, then `finishTurn`: the question, problem and `probe_done` stops first, then the fork's guard. The two rules never meet: upstream acts on `stopReason: "length"`, the fork on `"stop"`. **One visible difference:** a nudged request that comes back empty with `length` ends with upstream's output-limit line, not "The teacher returned an empty reply."
  - **Usage:** the empty attempt was a real request, and its usage is counted in the turn's usage as before.
  - **On screen:** the learner sees none of it. The server still streams the dropped attempt; when the next assistant message starts, the page removes the empty one it had just streamed, so the new message takes its place (`components/session-core.ts`, `applyWireEvent`). The same holds for a reattach, which replays the same events. The page uses the guard's own definition of empty (`isGuardedEmptyReply` in `src/core/empty-reply.ts`): a ChatGPT or OpenAI reply that ended with `stop` and has no tool call and no text. It never removes another provider's message, a message already in the record, or a failed reply.
  - **The ChatGPT request cycle:** the nudged request is a new loop turn (`turn_start`), so it gets its own lease and its own dispatch, as any request does. That is why it is made in the agent loop and not inside the stream function.
- **The server log:** each time the guard looks at an empty reply owed to the learner, one line: `[LearnHarness] Empty reply: <provider>:<model>; <agent>; empty reply <1 or 2>; <nudging | giving up | not retried: follows other output in this turn>; thinking: <yes | no>; phases before: <labels>`. The labels are the phase of each text block of the assistant message before the empty reply, read from its OpenAI text signature (`commentary`, `final_answer`, or `none`). The line carries no lesson text, question, answer or id, and never the nudge. Automatic requests are not logged.

### The owner's decisions and approved words

- **The nudge** (it replaces the plain retry below): "remove the silent retries and nudge the model and make sure the user is unaware of this behavior". One request with a hidden instruction, transient, and the empty attempt hidden on the page.
- **The instruction**, word for word (`EMPTY_REPLY_NUDGE_TEXT`): "Continue. (Your previous reply was empty; respond to the learner's last input now and do not mention this note.)". "Both together" was chosen over "Continue." alone and over an explicit note alone.
- **If the nudged reply is empty too, the existing failed-reply line with Retry**, confirmed with the nudge's plan.
- **A plain retry**, over a hidden nudge (a message asking the model to go on) and over a visible line with a button. The nudge was declined then because it would store a new hidden message that syncs. **Replaced by the nudge:** in use the same request came back empty every time, and the nudge as built is never stored.
- **Up to 2 silent retries.** **Replaced by the nudge** (one nudged request, no plain retries), for the same reason.
- **If it is still empty, the existing failed-reply line with Retry**, over stopping silently and over more retries.
- **The sentence**, word for word (`EMPTY_REPLY_TEXT`): "The teacher returned an empty reply. Retry when ready."
- **ChatGPT and OpenAI models only**, over every model.
- **The request refused before it is sent** (the section below): leave it, write it down.

### Rulings, limits and open items

- **Read while building:** when the guard gives up, the run ends at once (`{ action: "end" }`), as the loop does after a provider's error, so no queued message starts another request after the failed reply and the failed reply stays the record's last message.
- **Known limits:**
  - a turn that runs a tool the learner doesn't see and then returns empty still stops. It is logged ("not retried: follows other output in this turn");
  - an answer that travels with a waiting helper result counts as automatic and is not nudged;
  - a message the learner queues while the nudged request is being prepared joins that request, before the nudge, as it would join any next request of the turn;
  - the model may still open its reply with an acknowledgement of the note, although the note asks it not to;
  - the page removes an empty ChatGPT or OpenAI reply it has just streamed whenever another assistant message follows in the same live turn, also in the rare case where the server kept it (an automatic wake's empty reply followed by a queued message's request). The record still has it, and it shows after the turn settles.
- **A lead on the cause, from the 0.8.0 merge, not a finding:** model library 1.7.0 replays tool calls with `status: "completed"` (its own comment: without it, "from GPT-6.2 on OpenAI drops the reasoning that follows", a `prefix_mismatch`) and records reasoning OpenAI removed as `diagnostics` on the assistant message. That change may be what the nudge works around; only the owner's use and the server log after the update can show. The nudge stays (approved with the 0.8.0 plan).
- **The cause is still not known.** The guess that the text before the question was labelled `final_answer` is discarded: the owner's server logged `phases before: commentary`, and the reply had no thinking block. Two candidates remain: the model really returns nothing for this shape of conversation (the answer arrives as a tool result after a `commentary` text), or it returns an output item the model library drops. The raw provider recorder (`LH_PROVIDER_EVENTS=1`, `src/agent/provider-events.ts`) would tell them apart; it has not been switched on.
- **Not checked:** no real ChatGPT or OpenAI model was run (only a scripted Responses backend and scripted engines). The nudge rests on the owner's experience that a typed "continue" gets the lesson going; whether the hidden one does, only the owner's use and the server log can show.

### Code and tests

- **Code:** `src/agent/empty-reply-guard.ts` (fork-owned: the instruction, the sentence, the rules, the per-run decision, the nudge's one use, the log line); `src/core/empty-reply.ts` (fork-owned: what an empty reply is, shared by the guard and the page; `isGuardedEmptyReply` exported through the core barrel); marked edits in upstream's `src/agent/teacher-agent.ts` (`baseAgentOptions`: the guard, `finishTurn`, `convertToLlm`, `FORK (empty reply)`) and `components/session-core.ts` (`applyWireEvent`, `FORK (empty reply)`).
- **Tests:** `tests/empty-reply-guard.test.ts` (the providers, what counts as empty, each stop reason, the "follows other output" rule, automatic requests, the nudge armed for one conversion and cleared by any reply, the instruction's text, the log line's content, and the guard and the page agreeing on what is empty); `tests/empty-reply-flow.test.ts` (the real `handleChatInput` through the real ChatGPT stream with a scripted backend: empty then a nudged request then a normal reply, with the nudge as the request's last input item and nowhere in the record or on the wire, and the page fed that wire showing one reply; empty twice then Retry without the nudge; a nudged reply that calls a tool, then a request without the nudge; an automatic wake; a tool call then an empty reply; usage for every request; and, with scripted engines through the same handler, an Anthropic-labelled engine not nudged and an OpenAI-labelled one nudged); `tests/empty-reply-page.test.ts` (the page: the empty attempt replaced by the next message while streaming and after, also on a reattach replay; another provider's empty reply, a failed reply, a tool-call reply, a reply with text and a message already in the record all kept).

## ChatGPT: a request refused before it is sent (known fault, not fixed)

- **What happens:** a ChatGPT request refused before it is sent, for a reason other than the background-use consent (the sign-in token can't be refreshed, or the account's model list changed in that instant), ends the turn with nothing shown and nothing saved. `finishNativeCycle` in `src/agent/subscription-request-cycle.ts` drops the error reply along with the request's other held events.
- **What follows:** read from the page's code, not run: the record then owes a continuation, and the page continues by itself (`continueIfOwed` in `components/session-core.ts`).
- **Reproduced** on the server side with a scripted backend: the wire carries only `agent_start` and `agent_end`, and the saved record ends on the answer's tool result.

### The owner's decisions and approved words

- **Leave it, write it down.** Nothing is changed.
