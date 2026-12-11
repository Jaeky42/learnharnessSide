# The fork's docs

This repository is a fork of amosblomqvist/learnharness, based on upstream **v0.8.0** (merged with `git merge`, first v0.6.0, then v0.7.0 and then v0.8.0, each on top of the one before; the owner's choices at the three merges are in `docs/fork/upstream.md`). The 0.8.0 round (the merge, Coding questions and the voice work) is shipped to both release branches at `bd47a3f`, as release 0.8.57, and not yet confirmed on the owner's devices: `docs/fork/status.md`. The fork adds:

- the side tutor and the notes drawer;
- a separately installed Windows app that updates itself from this fork's releases;
- cloud sync between the desktop app and a self-hosted server, with several accounts on one server;
- phone and tablet layouts for the server's site, and its home-screen app;
- Coding questions on the server (Python and SQLite in the image, an emptied environment for test programs) and on a phone (shipped with release 0.8.57, not yet confirmed on a device);
- a voice view of a teaching lesson on the server's site (OpenAI's GPT-Live speaks and listens; the learner's own model teaches);
- native multi-session topics (connected master topic maps, unit handoffs, mid-lesson 2-compaction splits, and shared topic notes);
- smaller additions to the lesson screen, the model lists and the agents.

Everything in `docs/fork/` is the fork's. Every other file under `docs/` is the upstream project's and is left as upstream wrote it, so that a later upstream release merges cleanly.

## The map: read this before you change that

| Before changing… | Read |
|---|---|
| anything: what shipped, on which branch, what the owner has confirmed, what is open | `status.md` |
| the release workflows, the Windows packaging, which branch gets a push, the order of updating the server and the PC | `releases.md` |
| the Tutor: its window, bubble, look, Dictate button, conversations, phone sheet | `side-tutor.md` |
| the notes drawer | `notes.md` |
| the lesson screen: a check that opens by scrolling, where a lesson rests when it opens, money and formulas, demos and the theme, the highlight toolbar on touch, dictation | `lesson.md` |
| multi-session topics: the `Multi-session` toggle, the `This session \| Full topic` map, unit handoffs, 2-compaction splits, shared `"This topic"` notes | `multi-session-topics.md` |
| the voice view of a lesson: the call, what is spoken, the board, answers by voice, the teacher's note, the trial page | `voice.md` |
| sync: pairing, sessions and leases, seamless sessions, the graph log, settings, session folders, deleting a folder with its sessions, timing, the sync screens, Flashcards sync, the protocol number | `cloud-sync.md` |
| server mode: the login, model sign-ins, the Obsidian vault on the server, the image and hosting, accounts on one server, server updates | `server.md` |
| the phone layout, touch behaviour on a phone or a tablet (session folders included), the keyboard, the home-screen app, plugins on a phone | `phone-and-tablet.md` |
| the model lists (Fable, GPT-6.2) or the research agent | `models-and-agents.md` |
| plugins: the Drawing Pad, the core plugins (Coding questions' languages), plugin security (the catalog, Restricted mode), the test program's environment | `plugins.md` |
| a file that upstream also has, or anything at the next upstream release | `upstream.md` (the 0.6.0, 0.7.0 and 0.8.0 decisions, and the list of the fork's edits to upstream files) |
| anything for speed on long sessions | `performance.md` |

In Google Antigravity, `GEMINI.md` and the progressive domain rules in `.agents/rules/*.md` route sessions to the matching topic files above on demand (staying within Antigravity's 24 KB per-rule limit); in legacy Claude Code sessions, `CLAUDE.md` loads them directly. These additional files are read when the work needs them:

| File | Holds |
|---|---|
| `development.md` | development notes and recipes: commands, Node versions, known test failures, running server mode, two copies for a sync run, browser runs at phone size, the stand-ins for Obsidian and for the accounts stack |
| `history/<topic>.md` | for each topic file: how it got built (rounds, attempts, reverts) and the records of what was run and measured; also text about screens that no longer exist, each marked with what retired it |
| `history/ship-log.md` | each round's ship record, as written at the time: branch, commits, release, way back, what the owner said |
| `plans/` | the approved plans (`multi-account-plan.md`, `multi-account-build.md`, `phone-plugins-plan.md`, and `voice-session-plan.md`: a voice view inside a teaching lesson; Phase 0, the trial page, is built and tried, and Phases 1 and 2, the lesson speaks and is answered by voice, reached both release branches with the 0.8.0 round's ship) and one draft that is not approved (`own-coding-plugin-plan.md`, with its spike in `spikes/`) |
| `review-policy.md` | the operator reference for the Option B selective-review policy in `GEMINI.md` (and legacy `CLAUDE.md`) |

## How each topic file is laid out

Each `##` section is one subject. Inside it, in this order:

1. how it works now;
2. `### The owner's decisions and approved words`: change one only with the owner's approval;
3. `### Rulings, limits and open items`: what was decided while building and is waiting for the owner's review, known limits, what only the owner's devices or the real server can show, what is open;
4. `### Code and tests`.

## Where new text goes

- A change in how something works: the topic file, in the section for that subject. Correct the sentence that is no longer true; don't add a "since then" note beside it.
- A decision of the owner's, or approved wording: the same section's decisions block, in the owner's words. A decision that replaces an earlier one: note it at the earlier one, and move retired on-screen words to the history file.
- What was run, measured or reviewed, and how a round went: `history/<topic>.md`.
- A ship: one entry in `history/ship-log.md` (branch, commits, release, way back, the owner's word), and one row in `status.md`.
- A recipe or a development note: `development.md`.
- Keep everything technical. The fork is public: no personal information.

## How the owner works

- **Per AGENTS.md:**
  - Investigate first, then ask design questions **one per `ask_question` call** (or `AskUserQuestion` in legacy Claude Code).
  - Get the phase plan approved, then build.
  - Never guess a design or wording decision.
- **The owner prefers visuals.** Use diagrams and mockups in questions, and phone-friendly step-by-step guides as Artifact pages for anything done on the server. Each command is tagged with where it runs, and the guide has fill-in boxes for values like the domain.
- **The owner is new to servers.** The PC is Windows (PowerShell, not Command Prompt). Spell out every command and what success looks like. Never ask the owner to paste secrets, setup codes or sign-in codes into chat.
- **Each phase ends with:**
  - tests and `npm test` / typecheck / lint;
  - a real browser check (Playwright) in server mode;
  - a commit and push to the branch;
  - a "what to try on your server" list.
- The guide's server commands must each start with `cd ~/learnharnessSide/deploy &&`: `docker compose` only works from that folder (the owner hit this).
