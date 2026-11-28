# lazer_reader

Reads a player's own scores and beatmaps from their osu!lazer files.

Read only: it never writes to the osu! folders and never reads the game's memory.

## What it does

- `snapshot(osu_folder, dest_folder)` copies `client.realm` (lazer's database) out of the osu! folder. The reader then works on the copy.
- `LazerData(copy).users()` lists every player with osu!standard scores in the database, most saved replays first. A lazer database also holds other players' scores, so the app asks the player which user is theirs.
- `LazerData(copy).scores(user_id)` lists that user's osu!standard scores that have a saved replay, with the place of the replay file and the beatmap file in lazer's file store (`files/x/xx/<hash>`).

## Try it

    python -m lazer_reader users  <copy of client.realm>
    python -m lazer_reader scores <copy of client.realm> <user id>

## Where it comes from

`realm.py` is a small parser for the Realm file format, written for this project. It reads the file's bytes directly, so it needs no database library and cannot change the file. It follows the table and column names of osu!lazer's own database (osu!lazer is MIT licensed).

## Status

First version. Checked on one real database (2026-11-27): it listed the same 3,680 scores as the project's earlier script, with every compared field equal. There is no automated test yet, because a test needs a database file and those are never stored in this repository.
