# Working on oO!ps

Read this before changing anything. It holds the project's standing rules, who owns which part, and how to check your work. The owner (iyc on osu!) is not a programmer: explain plainly, and ask before anything hard to undo.

## Rules that are never broken

- **The osu! game folders are read-only.** Never write, move or delete anything in them. The app only reads osu!'s files (osu!lazer's, or an osu!stable installation the player chose in Settings); it never reads the game's memory and shows nothing during a map.
- **No osu! website or API use** without the owner deciding so for that case. No scraping. No re-hosting of beatmaps or raw replays. Nothing that makes the app look official.
- **Never commit** replays, beatmaps, the lazer database, check-in data, API keys, the `lazer-sr` DLLs, or any player's plays. Test data lives in the private repository `iycosu/oops-test-data`.
- **Never change the model.** Everything under `core/` except the app-owned files listed below is copied unchanged from the model's own home, by the session that handles the core. A change there is undone by the next copy and breaks the reference check.
- **Numbers come from the core.** Fit values come only from the release folder (`core/release/<fit>/`), never from numbers written in app code. What a screen shows about skill, levels, chances or timing is worked out by the core; the app only draws it. If a screen needs a number the core does not give, ask for it; do not work it out in the app.
- **Nobody but iyc is identifiable.** This repository is public. No file, file name, commit message, branch name, pull request, issue or build log names or points to any player other than iyc: no username, user id, real name, nickname or folder name, and nothing said about how a particular other player plays. Other players are "a tester", "a player" or a player number. This is a hard rule (iyc, 2026-12-18), and it holds for the model's files too: a release that names a player is not taken. What was already in the history before that day stays there.
- pp is never used to judge the model.
- "Finger control" is never shortened to "FC". No emojis in anything a player might paste into Discord.
- Every graph shows the upright line that follows the pointer, with the graph's values there (`setProbe` in `app/src/charts.ts`). `app/tests/graph-line.test.ts` checks it; its exceptions (three now) need iyc's word to grow.

## Who owns what

More than one session can work here at once. Staying in your own area is what keeps them from colliding.

Since 2026-12-13 (iyc): **features go through the UI session; the app session is responsible for data management and model integration.** A feature is anything a player does or sees: a screen, a hotkey, a notice, sending a map to osu!, a search over the library, a Settings section for a feature. Data is what is stored, read from osu!, or asked of the core.

| Area | Files | Owner |
|---|---|---|
| Features: screens, how they look, and the logic and desktop pieces a feature needs | `app/src/panels/`, `app/src/styles/`, `app/src/charts.ts`, `app/src/draw.ts`, `app/src/nav.ts`, `app/src/osu-link.ts`, `app/src/data/glossary.ts`, `app/src/features/` (a feature's own logic), `app/src/data/hotkey.ts`, `app/src/data/autonext.ts`, `app/src-tauri/hotkey/` | the UI session |
| Data and model integration: what is stored, read from osu! and asked of the core | `app/src/data/` (the rest), `app/src-tauri/` (the rest), `core/cli.py`, `core/inspect_play.py`, `core/strain.py`, `core/lazerpp/`, `tests/`, `.github/`, `app/src/data/agent-prompts.ts` | the app session |
| The model | the rest of `core/`, `core/release/` | the model session, through the app session only |

If a feature needs something new from the data side (a stored field, a reader, a number from the core), the UI session asks the app session, which adds it and says what it means; the feature is then built on top. The same the other way: the app session does not build a feature. The exception is a small, obvious fix in passing; say so in the pull request.

Three files are shared ground and collide easily. Touch them only when the task needs it, keep the change small, and say so in the pull request:

- `app/src/panels/inspector.ts` (very large)
- `app/src/data/plays.ts` (the shapes of the data the screens draw)
- `app/src-tauri/src/lib.rs` (the commands the screens call: a feature's commands are the UI session's, the data commands the app session's)

## Working alongside another session

- Work on your own branch, named for the change (`ui/...` or `app/...`). Never push to a branch another session made, and never to `main`.
- Start every task from fresh `main` (`git fetch`, then branch from `origin/main`). Most conflicts come from building on an old copy.
- One change per pull request, aimed at `main`, kept small. The owner merges; you do not.
- If `main` moved under you and the pull request conflicts, merge `main` into your branch and resolve it there. Keep both sides' changes unless they truly contradict.
- Styles: a rule goes in the file of the screen it belongs to, at the end of that file (`app/src/styles/`; the class prefix says which). Only something every screen shares goes in `base.css`. `app/src/styles.css` only lists the files.

## Checking your work

From `app/`:

- `npm test` runs the screen and data tests. `npm run build` type-checks and builds the screens. Both must pass before a pull request.
- To look at a screen: `npm run build`, then `npx vite preview` and open it in a browser. Outside the desktop app the screens run on made-up data. Three files they ask for (`/demo-inspect.json`, `/demo-map-model.json`, `/demo-skill-stats.json`) are in the private test-data repository under `demo/`: copy them into `app/dist/` after building, and never commit them here. Without them the Play inspector and Skills pages say they need the desktop app. Take a screenshot and look at it before saying a visual change works.

From the repository root, with the private test data cloned and `OOPS_TEST_DATA` pointing at it:

- `python3 -m pytest -q tests` (the core as the app calls it)
- `cargo test` in `app/src-tauri/db`, `lazer-reader`, `stable-reader`, `core-runner`, `store-core`, `links`, `hotkey`, `claude-link`

`app/src-tauri/src/lib.rs` (the commands the screens call) needs the window's libraries to compile. On Linux, with `libwebkit2gtk-4.1-dev` and `librsvg2-dev` installed and an empty folder `app/src-tauri/core-dist/oops-core`, `cargo check` in `app/src-tauri` checks it without a build. Its Windows-only parts are still unproven until a Windows build.

Say plainly in the pull request what was checked and what was not ("not tried in the running app", "seen on made-up data only").

## Builds

The Windows installer is built on GitHub when a branch named `build-test/<anything>` is pushed (force-push your work to it). Each build takes about six minutes of a limited monthly budget, so build when the owner asks or when a change cannot be proven any other way, and tell the owner how long it took.

- the app session uses `build-test/shell`
- the UI session uses `build-test/ui`

Using another session's build branch overwrites its build.

The Linux version (one AppImage file) is built the same way from a branch named `build-linux/<anything>`; the app session uses `build-linux/shell`. It is a separate build with its own cost, so make one only for a release or when a change is about Linux.

## Pull requests and commits

- Title: what changes for the player, in plain words. Body: what changed, why, and what was checked.
- End commit messages and pull request bodies with the attribution lines your own session is given. Do not copy another session's.

## When the app's data changes

The Training tab hands players two prompts for an AI agent (`app/src/data/agent-prompts.ts`) that describe the app's data. `app/tests/agent-prompts.test.ts` fails when the database format, a table, the core's version, a board, a check-in score or the session format has moved without the prompts being read again. The fix is to read both prompts, correct them, and update `DESCRIBES`; it is the app session's job. See the README for the changes a test cannot see.
