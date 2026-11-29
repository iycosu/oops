# core

The scoring core. The same core will run in the desktop app and on the server.

Goal: given one replay and its beatmap, return the play's value on each board and its per-note breakdown, using a pinned model version.

## What is here so far

- `osr.py` reads a replay file: its header, mods, cursor and key frames, and which client made it.
- `osu.py` reads a beatmap file: difficulty settings and hit objects, and the settings as played with a replay's mods.

Both were carried over from the project's earlier replay script, and a test confirms they give the same output as that script on real files.

- `judge.py` judges one play by lazer's rules: every note's outcome, plus a header for the play (unstable rate, early/late offset, slider breaks, notelocks and so on). Standard library only.
- `cli.py` is the command the desktop app runs: `oops-core version` and `oops-core judge --replay <file> --map <file> [--notes]`. It prints one line of JSON.

## Where `judge.py` comes from

`judge.py` is written by the model work, not edited here. It is a copy of `analyzer/core/judge.py` from the model project (copied 2026-11-29, sha256 starting `8d22be59adbcd20b`). To update it, replace the file with the newer one and run the tests. Don't change it in this repository: a change made here would be lost at the next copy.

## How the app uses it

The Windows build packs `cli.py` and `judge.py` into a small program with PyInstaller and ships it inside the installer, so players never install Python. The app starts it for each play it wants judged (about a quarter of a second) and reads the answer. See `app/src-tauri/core-runner`.

Not here yet: measuring a map, the skill model, a play's value on each board, and levels.
