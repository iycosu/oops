# oO!ps

**oO!ps (oops): Open osu! Performance Score.** A free desktop app for osu! (osu) that reads your own osu!standard plays and works out how good you are at each skill, what a map asks of you, and how your next play is likely to go. An attempt at a human difficulty scale for osu!standard.

oO!ps is written with Claude (Anthropic's AI model), directed and tested by iyc. It has no affiliation with ppy.

**Current version: 0.4.0** (model: fit v16). Experimental: the model still changes, and every number is stamped with the model that made it.

## Testers wanted

oO!ps is looking for osu!standard players who already have a history of plays in osu!lazer (or osu!stable). The app reads the replays you already have, so it needs a play history to work with. Any level, mouse or tablet.

To join, message **iyc** on osu! or use the Discord invite: https://discord.gg/STrZucbvQg

## What it shows

- **Your levels on nine skills:** aim, cursor control, speed, streams, spaced streams, finger control, reading, slider tech, and general. Each play gets a value on each skill, and your level follows from your plays.
- **Every play, note by note:** where the misses and the timing went, set against what the model expected of a player at your level.
- **Predictions:** before a play, your expected accuracy, misses and unstable rate, from your own play history; after it, what you played beside what was predicted.
- **Training:** maps picked for a skill and a level, a search by the pp you are predicted to get, a hotkey that sends the most similar map in your library to osu!, and prompts for building sessions with an AI agent of your own.
- **Top plays** per skill, and a daily check-in for how your hands and arms feel.

Only osu!standard is covered. Every replay is judged by osu!lazer's rules.

## What it does and does not touch

- It **reads osu!'s files only**: osu!lazer's, or an osu!stable installation you point it at in Settings. It never writes, moves or deletes anything in the osu! folders.
- It **never reads the game's memory** and shows nothing during a map. It works from the replays osu! has already saved.
- It uses **no osu! API** and does not scrape the osu! website.
- It **uploads nothing** and talks to no server. The only things that leave the app are links you click, which open in your browser or in osu!. "Send your plays to the oO!ps model" makes a zip file on your PC; sending it is up to you.
- pp shown in the app is worked out on your PC from osu!'s published formula. It is an estimate, not official pp.

## Install

Downloads are on the [Releases page](../../releases).

- **Windows:** run the installer. It is **not signed**, so Windows SmartScreen will warn you ("Windows protected your PC"); choose "More info", then "Run anyway". Microsoft Defender once flagged a build as a false alarm. Each release lists a SHA-256 checksum so you can check the file is the one that was built here.
- **Linux:** one AppImage file. Make it executable and run it. The next-map hotkey is Windows only.

On first start the app finds osu!lazer by itself and asks which player you are. Judging a long history takes a while the first time, and again after each model update.

Reading an osu!stable installation is built from the file formats and has not been proven on a real install. It is not actively maintained.

## Where your data lives, and how to remove it

Everything the app keeps is on your PC:

- Windows: `%APPDATA%\app.oops.desktop` (and a small cache in `%LOCALAPPDATA%\app.oops.desktop`)
- Linux: `~/.local/share/app.oops.desktop`

It holds a database of your plays and their values, copies of your replays and of the maps you played, your settings, your check-ins and your training sessions. To remove oO!ps completely, uninstall it (Windows: Settings, Apps) and delete those folders. Nothing in the osu! folders was changed, so nothing there needs undoing.

## Something looks wrong?

Open an [issue](../../issues), or say so in the Discord. The model gets better with every tester's plays.

## For developers

| Folder | What is there |
|---|---|
| `core/` | The scoring core, in Python: a replay and its map in, the play's values and per-note breakdown out, from a pinned model release (`core/release/`). `core/lazerpp/` is the pp calculation. |
| `app/` | The desktop app (Tauri: Rust and TypeScript): the screens, the database, and the readers for osu!lazer's and osu!stable's files. |
| `tests/` | Tests of the core as the app calls it. |
| `lazer_reader/` | An early Python reader of osu!lazer's database, kept for reference. |

`CLAUDE.md` holds the project's standing rules, who owns which part of the code, and how to check a change. The code that fits the model, and the plays it is fitted on, are not in this repository; the tests that need real plays read them from a private one and are skipped without it.

The Training tab hands players two prompts for an AI agent (`app/src/data/agent-prompts.ts`) that describe the app's data. After any change to that data, read both prompts again and correct them; `app/tests/agent-prompts.test.ts` catches some such changes, not all.

## Licence

MIT: see [LICENSE](LICENSE).

`core/lazerpp/` is a Python translation of osu!'s own difficulty and pp calculation, which ppy Pty Ltd publishes under the MIT licence. Their copyright notice is in `core/lazerpp/NOTICE.md` and applies to that folder.
