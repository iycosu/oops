# oO!ps

**Open osu! Performance Score.** An osu! ranking and training framework, based on skill modeling. Attempting to create a human difficulty scale.

oO!ps has no affiliation with ppy.

## Status

Experimental and early. The skill model is still changing, and nothing here is ready to use yet. Every result oO!ps produces is stamped with the model version that made it.

## What it does

- Reads a replay together with its beatmap and judges the play note by note.
- Gives the play a value on each skill board (aim, cursor control, speed, streams, spaced streams, finger control, reading) and overall.
- Tracks a player's levels over time for training.

Only osu!standard is covered.

## Layout

| Folder | What goes there |
|---|---|
| `core/` | The scoring core: one replay and its map in, the play's values and per-note breakdown out, from a pinned model version. |
| `lazer_reader/` | Reads a player's own scores and maps from their osu!lazer files. Read only. |
| `app/src-tauri/stable-reader/` | Reads saved replays and the beatmap list from an osu!stable installation the player chose in Settings. Read only. Not actively maintained. |
| `app/` | The desktop app's screens: dashboard and trainer. |

## Rules this project keeps

- The app reads osu!'s files only: osu!lazer's, or an osu!stable installation the player chose in Settings. It never reads the game's memory and shows nothing during a map. Every replay is judged by lazer's rules, whichever game it came from.
- It never writes to the osu! folders.
- No osu! API use, no website scraping, no re-hosting of beatmaps or raw replays.
- The app talks only to the oO!ps server, and uploads only when the player asks.
- No replays, beatmaps, player data or keys are stored in this repository (see `.gitignore`).

## Working here

`CLAUDE.md` holds the standing rules, who owns which part of the code, and how to check a change. Read it first.

## When the app's data changes

The Training tab hands players two prompts for an AI agent (`app/src/data/agent-prompts.ts`). They describe the app's data folder, the database tables, the check-in file, the boards and the pasted-session format. After any change to those, and after any large change to what the app does (a new tab, a new file, a field that means something else), read both prompts again and correct them. `app/tests/agent-prompts.test.ts` fails when the database format, a table, the core's version, a board, a check-in score or the session format has moved without the prompts being checked; it cannot see the other kinds of change.

## Licence

No licence has been chosen yet. Until one is added, all rights are reserved.

One part is different: `core/lazerpp/` is a translation of osu!'s pp calculation, which ppy Pty Ltd publishes under the MIT licence. Their copyright notice and licence are in `core/lazerpp/NOTICE.md` and apply to that folder.
