# oO!ps

**Open osu! Performance Score.** An osu! ranking and training framework, based on skill modeling. Attempting to create a human difficulty scale.

oO!ps is not affiliated with, endorsed by, or connected to ppy Pty Ltd or osu!. "osu!" is a trademark of its owner.

## Status

Experimental and early. The skill model is still changing, and nothing here is ready to use yet. Every result oO!ps produces is stamped with the model version that made it.

## What it does

- Reads a replay together with its beatmap and judges the play note by note.
- Gives the play a value on each skill board (aim, aim control, speed, streams, spaced streams, finger control, reading) and overall.
- Tracks a player's levels over time for training.

Only osu!standard is covered.

## Layout

| Folder | What goes there |
|---|---|
| `core/` | The scoring core: one replay and its map in, the play's values and per-note breakdown out, from a pinned model version. |
| `lazer_reader/` | Reads a player's own scores and maps from their osu!lazer files. Read only. |
| `app/` | The desktop app's screens: dashboard and trainer. |

## Rules this project keeps

- The app reads osu!lazer's files only. It never reads the game's memory and shows nothing during a map.
- It never writes to the osu! folders.
- No osu! API use, no website scraping, no re-hosting of beatmaps or raw replays.
- The app talks only to the oO!ps server, and uploads only when the player asks.
- No replays, beatmaps, player data or keys are stored in this repository (see `.gitignore`).

## Licence

No licence has been chosen yet. Until one is added, all rights are reserved.
