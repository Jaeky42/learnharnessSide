---
trigger: glob
description: "Cloud Sync protocol v3, session leases, Seamless Sessions, graph operation log, per-item maps, and Flashcards CRDT sync rules."
globs: "src/core/sync/**, src/server/sync/**, src/store/sync/**, components/cloud/**, app/api/sync/**, app/api/cloud/**"
---

# Cloud Sync Protocol v3 Rules

Before changing anything under `src/*/sync/`, `components/cloud/`, `app/api/sync/`, or `app/api/cloud/`, read `@docs/fork/cloud-sync.md` and `@docs/fork/releases.md`.

## Core Sync Invariants

1. **Protocol version & update ordering (`src/core/sync/protocol.ts`):**
   - `SYNC_PROTOCOL_VERSION` is currently **`3`**, sent in `x-lh-sync-protocol`. Mismatches return `409 protocol_mismatch` and pause sync non-destructively.
   - Any change raising `SYNC_PROTOCOL_VERSION` requires explicit owner approval and **must deploy to `claude/pensive-goldberg-7dty2m` (server) before `side-tutor` (Windows)**.
2. **Zero-overhead unpaired invariant:**
   - When unpaired, sync must stay completely inert: no background loops, no `/api/cloud` polling (`lh_cloud=1` cookie absent), and no extra files written (`tests/sync-inert.test.ts`).
3. **Pre-first-sync backups (`src/store/sync/backup.ts`):**
   - Both server and desktop must complete a dated backup under `backups/` before executing their first sync (and before their first Flashcards exchange).
4. **Four-stage sync model (`src/server/sync/round.ts`):**
   - **Sessions & Seamless Sessions:** Sessions are never merged; `sync/authority.json` tracks the single lease holder (`"cloud"` or `deviceId`) and monotonic version. Mutations on non-held sessions are blocked across three layers (`proxy.ts`, `chat-handler.ts`/`jobs.ts`, `guarded-stores.ts`), including background probe handoffs (`holdsSession` / `releasingSession`). Client interactions (`actHere`, `fetchHere` in `components/cloud/session-move.ts`) silently claim the lease; diverged offline edits reconcile cleanly with a discard notice rather than forking sessions. Base64 images transfer once by SHA-256.
   - **Ordered Graph Log (`graph-log.jsonl`):** `loggedGraphStore` journals ledger appends and deterministic destructive ops (`delete-chat`, `delete-node`, `delete-sources`, `simplify-chains`) before applying them.
   - **Per-Item Maps (`maps.ts`):** Server-clock-adjusted LWW for approved settings, prompt overrides, render settings, `source-organization.json`, sources, positions, custom theme files, and desktop vault top-level folder names (for server `ob` exclusion). **Appearance settings, provider API keys/OAuth, and local filesystem paths never sync.**
   - **Flashcards Library (`flashcards-*.ts`):** Item-level LWW + review union + desktop IANA timezone (`sync/time-zone.json` -> `applyStoredTimeZone()` in `instrumentation.ts`) + deterministic FSRS replay + disk mtime reload in `plugins/flashcards/src/store.cjs`.
5. **Performance selector discipline:** `CloudProvider` (`components/cloud/cloud-state.tsx`) polls `/api/cloud` every 10s; preserve structural equality (`sameJsonValue`) and per-chat `useSyncExternalStore` selectors so unchanged polls cause zero lesson re-renders (`docs/fork/performance.md`).
