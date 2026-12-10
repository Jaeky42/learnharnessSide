---
trigger: glob
description: "VPS server mode, multi-account gateway/maker/Caddy isolation, forced-SSH CI deployment, and headless Obsidian/Claude/ChatGPT login rules."
globs: "gateway/**, deploy/**, Dockerfile, .dockerignore, scripts/build-gateway.mjs, src/server/server-auth*, src/server/claude-login*, src/server/chatgpt-paste*, src/server/obsidian-sync*, src/server/account-export*, src/core/accounts*, src/core/server-auth*"
---

# Server Mode & Multi-Account VPS Rules

Before changing server mode, `gateway/`, `deploy/`, `Dockerfile`, or headless provider/Obsidian integrations, read `@docs/fork/server.md` (and `@docs/fork/plans/multi-account-plan.md` + `@docs/fork/plans/multi-account-build.md` for multi-account work).

## 1. Multi-Account Stack & Security Isolation

- **Four byte-sorted Docker network tiers (`deploy/compose.yaml`, `gateway/maker.ts`):**
  1. `lh-0-front` (`caddy` + `gateway`, external egress — sorting first keeps Caddy's default route stable when hot-joining account networks; `maker` also sets `GwPriority: -1`).
  2. `lh-1-owner` (`caddy` + owner `lh`).
  3. `lh-2-maker` (`internal: true`, `gateway` + `maker`, no internet).
  4. `lh-acct-<tag>-net` (`caddy` + `lh-acct-<tag>`).
  - Zero lateral container-to-container reachability across copies (`deploy/test/crossing.mjs` runs 111 isolation assertions in CI).
- **Least privilege:** `lh-maker` (`gateway/maker.ts`, `:9100`) is the **sole** holder of `/var/run/docker.sock` and stamps per-account containers strictly from its fixed hardened `copyTemplate` (3-char Crockford Base32 tags only).
- **Caddy & Gateway trust boundary (`deploy/Caddyfile`, `gateway/gate.ts`, `src/server/server-auth.ts`):**
  - Caddy strips incoming `X-LH-*` headers, blocks `Service-Worker` (`403`) and `/api/internal/*` (`404`), runs `forward_auth gateway:9000/gate` (failing closed unless `X-LH-Upstream` and `X-LH-Scope` validate), and **strips `__Host-lh_session`** before proxying to app copies.
  - Each copy's `gatewayGate()` verifies `X-LH-Gate` in constant time (`>= 32` chars) and re-verifies `X-LH-Scope` against its own parsed pathname.
- **Gateway bundle boundary (`scripts/build-gateway.mjs`):** `gateway/*.ts` may import only pure `src/core/{accounts,account-screens,server-auth}`, `src/core/sync/devices`, and Node builtins. Rebuild with `npm run gateway:build` after editing `gateway/`.

## 2. CI Auto-Deploy, Sandbox & Testing Guardrails

- **Zero-leak CI deploy (`deploy/ci-update.sh`, `.github/workflows/server-image.yml`):** `ci-update.sh` is an `authorized_keys` forced command on the VPS. It checks `LH_CHANNEL` (`dev` requires checkout on `claude/pensive-goldberg-7dty2m`; `latest` requires `side-tutor`), fast-forwards, runs `update.sh`, and outputs **only 4 fixed status lines** so public CI logs never leak hostnames, IPs, or paths.
- **Gateway fixed-clock tests:** `tests/helpers/gateway-fakes.ts` starts at `T0 = 2026-11-15`; always pass `now: () => h.clock.now` into `startGateway` so 7-day invites and 30-day sessions never expire on real wall clocks.
- **Never run two Docker Compose stacks simultaneously** on the same daemon (shared container/network/volume prefixes collide), and never edit the real `Dockerfile` for local sandbox proxy/CA workarounds.
- **Never run real `claude auth login/logout` in a dev session**; use a stand-in `claude` script on `PATH` (as in `tests/server-sign-in.test.ts`).
- **Owner server guides:** Prefix every VPS Docker Compose command given to the owner with `cd ~/learnharnessSide/deploy &&`.
