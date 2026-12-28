# Plugins: what was tried, security, and the Apple Pencil

## Core plugin catalog at v0.9.3

The fork packages Flashcards, Coding Questions, Drawing Pad and Rich Code Blocks. The upstream Session Notes plugin is deferred. Use the existing Notes drawer and its Ctrl+Shift+N shortcut. The authoring bundle omits the deferred project even where upstream documentation describes it.

## The Drawing Pad

### The Drawing Pad, as tried on a computer (nothing of upstream's changed)

- **Draw** sits in the lesson's top bar right of Notes and the ring. With too little room (the notes drawer open, a narrow window, a long title) it moves into upstream's ⋯ menu.
- The pad covers the lesson under the top bar. **An open question is already on the sheet**, with its options, as a read-only picture to draw on or around; the answer is picked after closing the pad. With the notes drawer open the pad narrows beside it.
- Not tried: sending a drawing to the teacher (it needs a real model).
- **On an iPad (owner's):** a resting palm became one big selection box over the pad. The fork now cancels finger and palm touches on the pad's drawing area, makes the pad unselectable and clears a stuck selection at the next touch, from its own touch files, without changing upstream's plugin ("Palm rejection on the Drawing Pad" in `docs/fork/phone-and-tablet.md`).

## The other core plugins

### The other core plugins, as tried on a computer (nothing changed)

Run in a browser against a stand-in model that poses the questions and writes the cards; no real model, not on Windows, not in the server image.

- **Rich code blocks:** a `smiles` molecule, an `abc` score and a `tikz` diagram all draw; ordinary code fences stay code. The three families are off until switched on in the plugin's own Settings page. TikZ is compiled in the browser.
- **Coding questions:** a coding problem in a practice session and a coding question in a teaching session were posed, answered in the code editor and submitted; the tests ran ("Tests passed", "Tests failed" with the error text), the model solution showed, and the teacher got the result. A teaching "check" waits closed behind **Open**, like upstream's own checks.
  - It runs whatever program the teacher names, from the machine's PATH. The plugin has no list of languages: the teacher names the test program, its arguments and its code (`tests.program`, `tests.args`, `tests.code`), and the plugin's instruction text suggests `python3`, `node` and a shell. A program that isn't installed ends in "Could not run tests" ("Could not launch test process: spawn … ENOENT") and the answer is still accepted. On the PC the language's runtime must be installed and on PATH.
  - **On the server** (since the 0.8.0 round; the image didn't have Python before, so a Python question ended in "Could not run tests"): the image has JavaScript on its Node 26, Python as Debian bookworm's `python3` (3.11, with `python-is-python3` so `python` answers too) and SQL as the `sqlite3` command, which a shell program runs. C, C++ and Java are not installed (offered, not asked for); a question in one of them ends as above. The image's checks are in "Hosting and the image" in `docs/fork/server.md`. The programs run with an emptied environment ("The test program's environment" below).
  - **On a phone** it works since the 0.8.0 round ("Plugins on a phone" in `docs/fork/phone-and-tablet.md`); the tried-on-a-computer run above was before that.
- **Flashcards:** picking topics from the graph, the cost preview, generating, the deck, and a review with its four ratings all work. Generating from a file wasn't tried. Decks and review history were per device then (decision 17); since Flashcards sync, Flashcards' library syncs between the desktop app and the server ("Flashcards sync" in `docs/fork/cloud-sync.md`).

## Plugin security

### Plugin security: the facts, and the options

Read from the code by reviewers, first at the 0.6.0 merge and again at the 0.8.0 merge. The owner asked whether the concerns raised at decision 16 of the 0.6.0 merge can be fixed.

- **Plugin code gets onto a copy in two ways** (since the 0.8.0 merge; before it only the first was possible):
  1. **By hand:** copying a folder into `<data>/plugins` (on the server: over SSH).
  2. **From the catalog** (upstream's, shown as "Browse" inside Settings → Community plugins): the app downloads a plugin's ZIP and unpacks it itself. This replaces the earlier fact "Nothing in the app downloads or uploads plugin code"; the agents' file tools still only read.
- **How the catalog works, with its safety measures as built** (all upstream's, none of them the fork's; `src/server/community-plugin-catalog.ts`, `community-plugin-files.ts`, `community-plugin-zip.ts`, `community-readme-image.ts`, `src/core/community-catalog.ts`, `src/server/plugin-host.ts`, `components/settings/community-plugin-browser.tsx`):
  - **The feed** is `https://learnharness.ai/community-plugins.json` (256 KB at most), fetched again on each list, README, image and install request.
  - **Install** takes a ZIP from `github.com/<repo>/releases/download/<tag>/<asset>`. Redirects go only to two GitHub download hosts. The ZIP is at most 16 MB and its SHA-256 must match the feed's. Upstream's own ZIP reader allows at most 768 entries, 16 MB per file and 48 MB unpacked, only safe path segments, no symbolic links, and only root files and `assets/`. It is unpacked into a staging folder and then renamed into `<data>/plugins/<id>/dist`.
  - **Nothing runs at install**, and the plugin is left off. Update and uninstall work only for an unchanged build from the same repository that is off. Uninstall keeps the plugin's `data/`.
  - **The README** is fetched by the server from `raw.githubusercontent.com/<repo>/<pinned commit>/<path>` (128 KB at most) and rendered through `rehype-sanitize` with a narrow allow-list (`components/passive-markdown.tsx`). Images come only through `GET /api/plugin-catalog/<id>/image` (PNG or JPEG that the pinned README references, same repository and commit, at most 12, 1 MiB each).
  - **Routes:** `/api/plugin-catalog`, `/api/plugin-catalog/[id]` (GET, POST, DELETE), `/api/plugin-catalog/[id]/image` and `PUT /api/plugins`. All of them are inside `proxy.ts`'s matcher, so on the server `serverGate` covers them (behind the gateway they need scope `session`).
  - Upstream calls catalog plugins "unreviewed third-party code" (`PLUGIN_TRUST_WARNING` in `components/settings/plugins-section.tsx`).
- **Restricted mode** (upstream's, on by default; `communityEnabled` is false in `plugins-state.json`; `PUT /api/plugins {enabled}` flips it; per device, never synced). While it is on, Browse, README, image, install and uninstall refuse, **and every community plugin is fenced, a hand-copied one included**. So after the 0.8.0 update a community plugin copied in by hand stays off until Restricted mode is left on that device.
- **Where the catalog is offered:** everywhere, as upstream (the owner's decision 1 at the 0.8.0 merge). Anyone signed in on a computer or a tablet can leave Restricted mode and install and switch on catalog plugins in their own copy, **invited members of the accounts server included**. The phone layout has no way in: no Community plugins row on a phone, and a link to that section lands on the list ("Settings" in `docs/fork/phone-and-tablet.md`). A tablet sees Browse. No fork gate was built.
- **A switched-on plugin is fully trusted code**, core or community alike, however it got there: its back end is loaded into the server's own process (files, network, environment, child processes, every session, model calls on the owner's credentials, its own tools and prompt text for the agents), and its front end runs in the app's page with the app's own API rights. No permission model, no sandbox; upstream names this a non-goal (`docs/plugin-architecture.md`).
  - **On the accounts server** every copy's pages are on the one origin all accounts share, so a page of a catalog plugin one member installed runs beside the pages of other accounts' copies in the same browser. That adds to the known limit "All accounts share one origin" ("Known limits" under "Accounts on one server" in `docs/fork/server.md`). The server-side code of a plugin runs only in its own account's copy.
- **Coding questions is the one core plugin that runs model-written programs:** one spawn point (`plugins/coding-questions/src/runner.ts`), no shell, a 30-second limit, no isolation. The learner never sees the test program. The realistic attack is a web page or document the teacher reads steering it into writing a harmful one. The program runs as the app's user. Since the 0.8.0 round it gets an emptied environment ("The test program's environment" below), which hides values, not files: on the server the program can still read `/data` (notes, sign-ins, keys) and use the network.
- **What no option fixes:** a plugin the owner installs and switches on can do whatever LearnHarness can. On the Windows PC there is no practical sandbox for test programs.
- **The owner's direction since:** write the fork's own coding questions plugin, for Python, JavaScript and SQL, whose code and tests run in the learner's browser and never on the machine. **Replaced for now** at the 0.8.0 round by the owner's decision 8: upstream's plugin is extended instead ("Coding questions: the owner's decisions" in `docs/fork/upstream.md`). The draft plan `docs/fork/plans/own-coding-plugin-plan.md` stays a draft, not approved and not built.

### The owner's decisions and approved words

- **At the 0.8.0 merge, decision 1: the catalog everywhere, as upstream**, over a gate for the owner's own copy only and over the Windows app only. The owner was shown the consequences listed above before choosing.
- **Decision 11: an emptied environment for test programs**, over none and over a separate sealed container ("The test program's environment" below).

### Rulings, limits and open items

- **Options told to the owner** (the numbering is the one used since the 0.6.0 merge):
  1. server mode refuses community plugins (small). **Offered again at decision 1 of the 0.8.0 merge, in the form of a gate for the owner's copy only, and not chosen.** It is the option that would keep members out of the catalog;
  2. server mode doesn't offer Coding questions (small), or runs its programs in a second container with no `/data` and no network (medium; needs a few lines at upstream's spawn point). **Not built.** The second form is the sealed container the owner was told could come in a later round;
  3. test programs get an emptied environment. **Built** at the 0.8.0 round ("The test program's environment" below);
  4. a Content-Security-Policy for the app's pages, so plugin front-end code can't send data elsewhere (medium; `proxy.ts`). Not chosen;
  5. only run a community plugin whose content hash the owner approved (small to medium; upstream's activation code). Not chosen. The catalog's own SHA-256 check covers only that the downloaded ZIP is the one the feed names.
- **A plugin's own data is in no backup or export:** `<data>/plugins/<id>/data` is in neither Download my data (`docs/fork/server.md`) nor the sync backups, and uninstall keeps it. Found by the independent review of the 0.8.0 round, which also found that the catalog's routes are all inside `proxy.ts`'s matcher and so behind `serverGate`.
- **Not checked:** whether the server can reach the catalog's hosts (`learnharness.ai`, GitHub's download hosts); whether the owner has any hand-copied community plugin that Restricted mode now fences; the catalog on a real install.

## The test program's environment

- **What it is** (the 0.8.0 round, decision 11; option 3 above): the Coding questions plugin starts each test program with an environment built from an allow-list, never a deny-list, from the server's own environment at each spawn. `testEnvironment(parent, platform, workspace)` and `windowsSystemProgram` are in `plugins/coding-questions/src/test-environment.ts` (the fork's own file). Two marked edits in upstream's `plugins/coding-questions/src/runner.ts` (`FORK (test environment)`) use it: the test program's `env`, and the Windows timeout kill.
- **On Linux and macOS** the program gets `PATH`, `TZ`, `LANG`, `LC_ALL`, `LC_CTYPE` and `TMPDIR` when they are set, and `HOME` set to the run's workspace (the server's real home holds the app's sign-ins).
- **On Windows** names are matched in any casing and the parent's spelling is kept. It gets `PATH`, `TZ`, `LANG`, `LC_ALL` and `LC_CTYPE` (no `TMPDIR`, and no `HOME`) plus `PATHEXT`, `SystemRoot`, `SystemDrive`, `windir`, `ComSpec`, `TEMP`, `TMP`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, and the real profile folders `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `HOMEDRIVE` and `HOMEPATH`. Nothing is set to the workspace. Node on Windows adds `LOGONSERVER`, `USERDOMAIN` and `USERNAME` itself.
- **Never passed:** provider API keys (the key store copies saved keys into `process.env`), `LH_GATE_SECRET`, `LH_ACCOUNT_TAG`, any `LH_*` variable, and `NODE_OPTIONS`.
- **The Windows timeout kill** starts `taskkill.exe` by its absolute path in System32, with the same list.

### The owner's decisions and approved words

- **Decision 11:** the emptied environment, over none (as upstream) and over a separate sealed container (its own round, shown as possible later).

### Rulings, limits and open items

- **Ruling made after the independent review, for the owner to review: the Windows profile folders are passed through.** Pointing them at the workspace broke per-user tools on a learner's PC (rustup's `cargo` and `rustc`, `pip install --user` packages, possibly the Store Python alias). They are paths, not secrets.
- **Limits the owner was told:**
  - the list hides values, not files: the program runs as the app's user, can read the copy's data folder and can use the network;
  - `PATH` still includes `/data/home/.local/bin` on the server;
  - **found by the review:** on Linux a program that sets out to find them can read the app's own start-up environment from `/proc/$PPID/environ`, which holds a copy's `LH_GATE_SECRET`. So the list stops values reaching a program by accident or by a plain dump of its environment, not a program written to look. Only a separate sealed container would close both limits. It is not built; it is the owner's option for a later round.
- **Not verified:** anything on Windows (the exact names a Windows child receives, `taskkill`'s path at run time, that per-user toolchains start). The workflows ran at the 0.8.0 round's ship: the Windows step passed on the Windows runner and the image built with Python and SQLite (`docs/fork/history/ship-log.md`); only the log lines the lead read are counted, and the packaged app was not opened by hand.

### Code and tests

- **Code:** `plugins/coding-questions/src/test-environment.ts` (fork-owned), two marked edits in `plugins/coding-questions/src/runner.ts`, and one sentence of `plugins/coding-questions/README.md` corrected (no marker: it is shown to users).
- **Tests:** `plugins/coding-questions/tests/test-environment.test.ts` (the pure function for `linux` and `win32`; real `node -`, `python3 -` and `sh -s` programs that cannot see a canary secret set in the parent, which fail when the `env` line in the runner is removed; failure messages print the child's variable names, never values). The fork adapts `plugins/coding-questions/tests/runner.test.ts` to the allowed environment and tests Linux cleanup when the OS reaps a child between PID checks. See [release checks](releases.md#linux-release-checks).
- **In CI:** `.github/workflows/server-image.yml` runs both plugin test files (step "Coding questions runner and test-environment tests"); `.github/workflows/side-tutor-windows.yml` runs the test-environment file on Windows (step "Coding questions test environment on Windows"), the only place the Windows behaviour is observed (first run at the 0.8.0 round's ship: passed). Upstream's `runner.test.ts` is not run on Windows: its cases aren't known to pass there.

## Apple Pencil on an iPad

### Asked about, not started: Apple Pencil on an iPad (owner: "dont start working on it yet")

- The owner wants Notability-like Pencil use in the pad on an iPad: squeeze switches to the eraser, which removes whole strokes.
- **Already upstream's:** pen input with pressure, fingers ignored, and an eraser that removes every stroke it touches (undo restores them).
- **Not possible in a browser:** squeeze. iPadOS gives it to native apps only (UIPencilInteraction); Safari sends a page no event for it. Looked up, not tried on a device.
- **Unsure until tried on the owner's iPad:** how many Pencil samples Safari hands a page (smoothness), hover and barrel roll. LearnHarness had never been run on an iPad when this was asked; the owner has used it on an iPad since (the iPad fixes under "When it applies, and tablets" in `docs/fork/phone-and-tablet.md`), and it gets the computer layout there.
- **The two routes told to the owner:** stay a website and pick a stand-in gesture (a change to upstream's plugin), or a small native iPad app around the server's site that passes squeeze on (a separate project that needs a Mac and Xcode).
