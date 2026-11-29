# core

The scoring core. The same core will run in the desktop app and on the server.

Goal: given one replay and its beatmap, return the play's value on each board and its per-note breakdown, using a pinned model version.

## What is here so far

- `osr.py` reads a replay file: its header, mods, cursor and key frames, and which client made it.
- `osu.py` reads a beatmap file: difficulty settings and hit objects, and the settings as played with a replay's mods.

Both were carried over from the project's earlier replay script, and a test confirms they give the same output as that script on real files.

Not here yet: judging a replay against its map, and everything that depends on the skill model.
