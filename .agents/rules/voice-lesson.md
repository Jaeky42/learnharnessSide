---
trigger: glob
description: "Server-mode GPT-Live Voice View, visual board, gpt-6-luna fast listener, held Tutor delegations, and non-persistence invariants."
globs: "components/voice/**, src/core/voice/**, src/server/voice-*, src/agent/voice-note.ts, app/api/chats/*/voice/**, app/voice-trial/**, app/api/voice-trial/**"
---

# Voice Lesson View Rules

Before modifying any voice lesson or `/voice-trial` code, read `@docs/fork/voice.md` and `@docs/fork/plans/voice-session-plan.md`.

## Critical Voice Invariants

1. **Server-mode teaching sessions only:**
   - `VoiceTalkControl` (`components/voice/voice-talk.tsx`) renders **only** when `useServerMode() === true` (`lh_server=1` cookie) and `kind !== "practice"`. Desktop Electron and practice sessions must show zero voice UI and make zero voice requests.
2. **Zero persisted or synced voice state:**
   - Nothing about voice calls, captions, picker choices (`localStorage` per device), or live call timer/cost is written to `ChatRecord` or synced over Cloud Sync (`SYNC_PROTOCOL_VERSION` stays untouched).
3. **"Learner's model prepares, GPT-Live delivers":**
   - The session's configured teaching model authors all teaching content (receiving transient `VOICE_TEACHER_NOTE` via `withVoiceNote` in `convertToLlm` while `VoiceView` is open — never persisted in history).
   - Browser WebRTC audio connects through the server SDP proxy (`/api/chats/[id]/voice/{session,alive,hangup}`; `OPENAI_API_KEY` never leaves the server; 60s idle auto-pause, 10m paused hangup, 2h max, 8 concurrent calls/copy).
   - `splitForVoice` and `SpeakDriver` / `HandoverPacer` stream spoken prose in bounded commentaries while sending formulas, tables, code, figures, and demos to `VoiceBoard` (`components/voice/voice-board.tsx`). **Never expose open quiz answer keys to GPT-Live.**
4. **Hearing, Fast Listener & Open-Question Delegation Gate:**
   - While a question is open, spoken thoughts accumulate silently into "Your thinking" / "Your answer" without GPT-Live interrupting the learner; `"Don't interrupt"` mode restricts interruptions strictly to the 6 approved stop phrases (`src/core/voice/no-interrupt.ts`).
   - Utterances not settled by deterministic grammar rules (`src/core/voice/hear.ts`) call `POST /api/chats/[id]/voice/interpret`, querying fast listener `openai:gpt-6-luna` (thinking off, 6s cap, `store: false`) first, falling back to the session's teaching model, then loose phrase tables (recording token usage on the session meter).
   - While a question is open, GPT-Live delegations are held (`holdDelegation`) and forwarded to the side-chat Tutor **only** when the listener classifies the utterance as a genuine `question` (preventing paraphrased quiz answers from leaking into Tutor delegations).
5. **Approved wording:** All on-screen voice controls, instructions, and prompts carry owner-approved wording recorded in `docs/fork/voice.md` — never alter wording without explicit owner approval.
