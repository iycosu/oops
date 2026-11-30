# core

The scoring core. The same core will run in the desktop app and on the server.

Goal: given one replay and its beatmap, return the play's value on each board and its per-note breakdown, using a pinned model version.

## What is here so far

- `osr.py` reads a replay file: its header, mods, cursor and key frames, and which client made it.
- `osu.py` reads a beatmap file: difficulty settings and hit objects, and the settings as played with a replay's mods.

Both were carried over from the project's earlier replay script, and a test confirms they give the same output as that script on real files.

- `judge.py` judges one play by lazer's rules: every note's outcome, plus a header for the play (unstable rate, early/late offset, slider breaks, notelocks and so on). Standard library only.
- `cli.py` is the command the desktop app runs: `oops-core version`, `judge`, `judge-many` and `inspect`. It prints one line of JSON.

- `mapnotes.py` measures one beatmap under one mod combination, note by note. Standard library only.
- `inspect_play.py` arranges what the app's Play inspector shows for one play: the judged notes, the map's objects and slider paths, the cursor, and every key press. It belongs to the app side and decides nothing about a play itself.

- `lazerpp/` works out pp: a map's star rating under a mod combination, and the pp of a play on it. Standard library only. `cli.py`'s `pp-many` command runs it for a list of plays.

## Where `lazerpp/` comes from

It is a translation into Python of osu!'s own difficulty and performance calculation for osu!standard, from the published source of osu!lazer `2026.1117.0` (and the slider path code of osu!framework), both by ppy Pty Ltd under the MIT licence. `lazerpp/NOTICE.md` carries their copyright notice and licence, which must stay with the code and goes into the installer. It has nothing to do with the oO!ps model and is never used to check it.

What it gives is an estimate, not an official number. A test holds it to lazer's own pp on real plays (within 0.02 pp; in a wider private check, 438 of 438 plays were within 0.01). It covers the mods NM, EZ, HR, HD, DT, NC, HT, DC, DA, FL, NF, SO, SD, PF, CL and MR; a play with any other mod gets no number. Flashlight is translated but has not been checked against lazer's own numbers (no Flashlight plays were to hand); the tests only hold it to sensible behaviour. When osu! changes its formula, this copy has to be brought up to date by hand and `LAZER_VERSION` changed, after which the app works every play's pp out again.

## Where `judge.py` and `mapnotes.py` come from

Both are written by the model work, not edited here. They are copies of `analyzer/core/judge.py` and `analyzer/core/mapnotes.py` from the model project (copied 2026-11-29; sha256 starting `8d22be59adbcd20b` and `57fe8a1971fd6f29`). To update one, replace the file with the newer one and run the tests. Don't change them in this repository: a change made here would be lost at the next copy.

`inspect_play.py` uses a few of `mapnotes.py`'s inner functions (`prep`, `slider_events`, `_ball`, `mods_dict`) to get slider paths. If a newer copy renames them, the tests say so.

## How the app uses it

The Windows build packs `cli.py` and `judge.py` into a small program with PyInstaller and ships it inside the installer, so players never install Python. The app starts it for each play it wants judged (about a quarter of a second) and reads the answer. See `app/src-tauri/core-runner`.

Not here yet: the skill model, a play's value on each board, and levels.
