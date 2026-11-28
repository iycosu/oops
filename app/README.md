# app

The oO!ps desktop app: a window with the dashboard and trainer screens.

Built with [Tauri](https://tauri.app). The screens are a web page (`index.html`, `src/`) that ships inside the app; `src-tauri/` is the small program that opens the window.

## Status

**Check-in** and **Settings** (theme, player) work; the other four tabs are placeholders. On first run the app asks which player you are, from the players found in your osu!lazer data.

## Where the app keeps its data

In the app's data folder on the player's PC, as plain JSON files that the scoring core and the trainer can also read:

| File | What |
|---|---|
| `checkins.json` | Every check-in: `{"format": 1, "checkins": [...]}`. Health data: never uploaded. |
| `settings.json` | Settings such as the theme: `{"format": 1, "settings": [{"id": ..., "value": ...}]}`. |

Every save first keeps the previous file as `<name>.backup.json`, and a file the app can't read is never overwritten.

**Protecting saved history.** `fixtures/` holds a made-up sample of every format the app has saved. Tests load them through the real code: `npm test` here, and `cargo test` in `src-tauri/store-core/`. Both run in seconds without building the app. When the saved format changes, add a new sample; never edit an old one.

Screens reach this data through `src/data/` (for check-ins, `src/data/checkins.ts`); the program side is `src-tauri/store-core/` (reading and writing) and `src-tauri/src/store.rs` (where the files live).

## Reading osu!lazer

`src-tauri/lazer-reader/` reads a player's scores from osu!lazer's database. It copies `client.realm` into the app's own data folder and reads the copy, so nothing in the osu! folder is ever changed and the game's memory is never read. It is the same reader as the Python one in `lazer_reader/` at the top of the repository, and its tests check it gives the same 3,680 scores on the private test database (`OOPS_TEST_DATA=<folder> cargo test` in that folder; skipped without the data).

## Safety choices

- The screens ship inside the app and never load pages from a server.
- The window may only do what `src-tauri/capabilities/default.json` lists, which is the minimum.
- There is no update channel. The app will only say when a newer version exists; installing it is done by hand.

## Building

The Windows installer is built on GitHub (see `.github/workflows/build-windows.yml`), started by hand or by pushing a `build-test/...` branch.

To work on the screens alone, in this folder: `npm install`, then `npm run dev` and open the address it prints.
