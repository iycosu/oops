# core

The scoring core. The same core will run in the desktop app and on the server.

Goal: given one replay and its beatmap, return the play's value on each board and its per-note breakdown, using a pinned model version.

## What is here

**The model's core** (written by the model work, copied here unchanged; see below):

- `oops.py` holds the three calls the app is built on: `score_map` (one beatmap under one mod combination), `score_play` (one replay and its beatmap: the play's header, its value on each of the nine boards, and what happened on every note) and `levels` (a player's level on each board from all their plays). Also `estimate`, for a map not played yet.
- `judge.py` judges a play by lazer's rules; `mapnotes.py` measures a map note by note; `skills.py`, `inputs.py`, `rulers.py`, `expect.py`, `play.py` and `table.py` are the model itself; `stats.py` makes the small block of counts and sums each play carries for the skill pages, and turns groups of those blocks into the numbers the graphs show (`oops.skill_stats`).
- `release/fit-v15-reduced/` is the pinned model release: four plain JSON files (`rulers.json`, `boards.json`, `skills.json`, `mods.json`). **Every number of the fit is in these files and nowhere in code**, so a refit is a new folder.
- `FIELDS.md` describes every field the calls return and every reason code. `check_reference.py` proves a copy of the core gives the release's numbers.
- Needs Python 3.8 or later and numpy; `judge.py` and `mapnotes.py` need the standard library only.

**The app's side:**

- `cli.py` is the command the desktop app runs. It prints one line of JSON. Commands: `version`, `judge`, `judge-many`, `inspect`, `pp-many`, `score-many`, `levels`, `map`, `skill-stats`, `trend`, `reference-check`.
- `inspect_play.py` arranges what the Play inspector shows for one play. It decides nothing about a play itself.
- `osr.py` and `osu.py` read a replay file and a beatmap file (carried over from the project's earlier script; a test holds them to it).
- `lazerpp/` works out pp: a map's star rating under a mod combination, and the pp of a play on it. Standard library only. Nothing to do with the model.

## How results are kept

Every output of the core carries the model release, the code version and the output format. The app keeps results under those three plus numpy's major version (outputs differ in the last digits between numpy 1 and 2); when any of them changes, plays are done again.

- A scored map (about 250 KB as JSON) is kept by `cli.py` as one compressed file per map and mod combination in the app's data folder (`model-cache/`), about 70 KB each. The map's key is always the core's own (`oops.replay_key` / `oops.map_key`), never built by the app.
- A play's header, board values and skill-stats block (about 3 KB, stored as the core gives it and never read by the app) are kept in the app's database. Its per-note record is made again when the play is opened (about a twentieth of a second).
- Levels are worked out anew from all stored plays whenever a play is added.

## The reference check

The release comes with three reference plays and the exact outputs the three calls must give for them. `cli.py reference-check` runs them and compares. The replays and their beatmaps are not in this repository: they are in the private test data repository (`reference/fit-v15-reduced/`). `core/reference-data.txt` names the exact commit of that repository this copy of the core is checked against; change it whenever the core is taken again. The Windows build fetches that commit when the `TEST_DATA_TOKEN` secret is set, runs the check inside the packed program, stops if it fails, and writes the result into the program; the app then says the build was checked. Without the secret the build still works and the app says it was not checked.

## Where the model's core comes from

The nine files, `FIELDS.md`, `check_reference.py` and the release folder are copies from `analyzer\core\` of the model project (core 1.0.22, fit v15 reduced, copied 2026-12-10). They are written by the model work and not edited here: a change made here would be lost at the next copy. To update, replace the files, run the tests and the reference check.

## Where `lazerpp/` comes from

It is a translation into Python of osu!'s own difficulty and performance calculation for osu!standard, from the published source of osu!lazer `2026.1117.0` (and the slider path code of osu!framework), both by ppy Pty Ltd under the MIT licence. `lazerpp/NOTICE.md` carries their copyright notice and licence, which must stay with the code and goes into the installer. It has nothing to do with the oO!ps model and is never used to check it.

What it gives is an estimate, not an official number. A test holds it to lazer's own pp on real plays (within 0.02 pp; in a wider private check, 438 of 438 plays were within 0.01). It covers the mods NM, EZ, HR, HD, DT, NC, HT, DC, DA, FL, NF, SO, SD, PF, CL and MR; a play with any other mod gets no number. Flashlight is translated but has not been checked against lazer's own numbers (no Flashlight plays were to hand); the tests only hold it to sensible behaviour. When osu! changes its formula, this copy has to be brought up to date by hand and `LAZER_VERSION` changed, after which the app works every play's pp out again.

## The Play inspector's use of `mapnotes.py`

`inspect_play.py` uses four functions of `mapnotes.py` to get slider paths: `prep`, `slider_events`, `ball` and `mods_dict`. The model work promises to keep their names, arguments and results (core 1.0.6).

## How the app uses it

The Windows build packs `cli.py`, the core, the release folder and numpy into a small program with PyInstaller and ships it inside the installer, so players never install Python. The app starts it for each play it wants judged (about a quarter of a second) and reads the answer. See `app/src-tauri/core-runner`.

