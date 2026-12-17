//! The oO!ps app's local database (`oops.db` in the app's data folder).
//!
//! It holds every play of the chosen player that the app has ever seen in
//! osu!lazer's data, and the app keeps its own copy of each play's replay and
//! beatmap file. So a play stays in oO!ps after it is deleted from lazer, and
//! can be scored again when the model changes.
//!
//! One fact is stored in one place: a beatmap's details are in `maps`, and a
//! play points to its map by hash. Sessions are not stored; they are worked
//! out from the plays' times.
//!
//! Nothing here is ever removed by a sync. A play that disappears from lazer
//! is only marked `in_lazer = 0`.

use std::fs;
use std::path::Path;

use oops_lazer_reader::{Score, store_path};
pub use rusqlite::Connection;

mod attempts;
pub use attempts::{AttemptRow, attempts_between, sync_attempts};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

/// Bumped with every change to the tables. Older databases are upgraded in
/// `migrate`, step by step, and never recreated.
const SCHEMA_VERSION: i64 = 17;

/// Why a play is scored but kept off the boards and levels, when it is known
/// at import. More reasons (loved maps, mods, rates) are added by the scoring.
pub const SIGNED_OUT: &str = "signed_out";
/// Plays made on lazer's guest account (under another name than the player's), brought in because the player asked for them.
pub const GUEST: &str = "guest";

/// The tables as the first version of the app made them. Never edited:
/// later changes are added as further steps in `migrate`.
const SCHEMA_V1: &str = "BEGIN;
     CREATE TABLE maps (
       map_hash        TEXT PRIMARY KEY,   -- hash of the .osu file, as lazer stores it
       map_md5         TEXT,
       beatmap_id      INTEGER,
       artist          TEXT,
       title           TEXT,
       difficulty_name TEXT,
       bpm             REAL,
       length_ms       REAL,
       ar              REAL,
       cs              REAL,
       od              REAL,
       -- 0 not yet, 1 the app has its own copy, -1 the file was already gone from lazer
       archived        INTEGER NOT NULL DEFAULT 0
     );
     CREATE TABLE plays (
       replay_hash  TEXT PRIMARY KEY,      -- hash of the .osr file
       user_id      INTEGER NOT NULL,      -- the ID lazer saved the play under
       owner_id     INTEGER NOT NULL,      -- the chosen player it was imported for (differs for signed-out plays)
       online_id    INTEGER,
       date         INTEGER NOT NULL,      -- seconds since 1970, UTC
       rank         INTEGER,               -- lazer's grade number (-1 F ... 7 SS with HD)
       accuracy     REAL,
       max_combo    INTEGER,
       mods         TEXT,                  -- lazer's own JSON
       statistics   TEXT,                  -- lazer's own JSON (hit counts)
       map_hash     TEXT REFERENCES maps(map_hash),
       off_boards   TEXT,                  -- why it stays off boards and levels, or NULL
       in_lazer     INTEGER NOT NULL DEFAULT 1,
       first_seen   INTEGER NOT NULL,
       last_seen    INTEGER NOT NULL,
       -- 0 not yet, 1 the app has its own copy, -1 the file was already gone from lazer
       archived     INTEGER NOT NULL DEFAULT 0
     );
     CREATE INDEX plays_by_owner_date ON plays(owner_id, date);
     PRAGMA user_version = 1;
     COMMIT;";

pub fn open(path: &Path) -> Result<Connection, String> {
    // One at a time through the setting up. Every part of the app opens the database for itself, and at a
    // first start (or the first start after an update) several do so at the same moment: each would read
    // the same old version and try the same steps, and all but the first would fail on a table or column
    // that is already there. Once the database is current the check under the lock is one quick read.
    static PREPARING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let conn = Connection::open(path).map_err(|e| format!("can't open {}: {e}", path.display()))?;
    let guard = PREPARING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    migrate(&conn).map_err(|e| format!("can't prepare {}: {e}", path.display()))?;
    drop(guard);
    Ok(conn)
}

/// Run one step of bringing an older database up to date. Each step is one transaction that ends by
/// writing its version number.
///
/// A step whose table or column is already there was done before, and the version number is behind the
/// database: before 0.3.2 two parts of the app could set a new database up at the same moment, and the
/// slower one could write an older number over the newer (a tester's database was left at 4 with every
/// table of 16 in it, and then failed at every start). Such a step is undone, counted as done, and the
/// number set to its own, so the database repairs itself on the next start.
fn step(conn: &Connection, repaired: &mut bool, sql: &str) -> rusqlite::Result<()> {
    let Err(e) = conn.execute_batch(sql) else { return Ok(()) };
    let _ = conn.execute_batch("ROLLBACK");
    let said = e.to_string();
    let number = sql.rsplit("PRAGMA user_version = ").next().and_then(|rest| rest.split(';').next()).and_then(|n| n.trim().parse::<i64>().ok());
    match number {
        Some(number) if said.contains("already exists") || said.contains("duplicate column name") => {
            conn.execute_batch(&format!("PRAGMA user_version = {number};"))?;
            *repaired = true;
            Ok(())
        }
        _ => Err(e),
    }
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > SCHEMA_VERSION {
        return Err(rusqlite::Error::InvalidParameterName(
            "this database was made by a newer version of oO!ps".to_string(),
        ));
    }
    // true once a step was found already done: the database had been left between versions
    let mut repaired = false;
    if version < 1 {
        step(conn, &mut repaired, SCHEMA_V1)?;
    }
    if version < 2 {
        // The map's status on the osu! website (ranked, loved, ...), as lazer's
        // own number. The scoring needs it to decide whether a play counts.
        // It can change over time, so each sync stores the latest.
        step(conn, &mut repaired, 
            "BEGIN;
             ALTER TABLE maps ADD COLUMN status INTEGER;
             PRAGMA user_version = 2;
             COMMIT;",
        )?;
    }
    if version < 3 {
        // What judging a play by lazer's rules gave: the scoring core's play
        // header, as the JSON it returned. `core_format` is the core's output
        // format at the time, so plays are judged again when it changes.
        step(conn, &mut repaired, 
            "BEGIN;
             CREATE TABLE judged (
               replay_hash  TEXT PRIMARY KEY REFERENCES plays(replay_hash),
               core_format  INTEGER NOT NULL,
               judged       INTEGER NOT NULL,   -- 1 the notes could be judged, 0 not (the header says why)
               header       TEXT NOT NULL,      -- the core's play header, JSON
               at           INTEGER NOT NULL
             );
             PRAGMA user_version = 3;
             COMMIT;",
        )?;
    }
    if version < 4 {
        // Where the model's results are kept. Everything here can be worked
        // out again from the replays and beatmaps, so a new model release or
        // core output format simply fills these in again under its own name.
        //
        // The model's own numbers are stored as the JSON it returned (named
        // fields), so a later release can add fields without a change here.
        step(conn, &mut repaired, 
            "BEGIN;
             -- One beatmap under one set of the mods that change it, scored once.
             CREATE TABLE map_scores (
               map_hash     TEXT NOT NULL,
               mods         TEXT NOT NULL,      -- the model's own spelling, e.g. NM, HDDT
               settings     TEXT NOT NULL,      -- the settings of those mods the model reads; '' for none
               model        TEXT NOT NULL,      -- the model release, e.g. fit-v13
               core_format  INTEGER NOT NULL,
               levels       TEXT NOT NULL,      -- JSON: the map's level on each board
               entry_file   TEXT,               -- the full entry, kept as a file in the app's data folder; NULL if it couldn't be scored
               problem      TEXT,               -- why it couldn't be scored
               at           INTEGER NOT NULL,
               PRIMARY KEY (map_hash, mods, settings, model)
             );
             -- One play's values on the boards.
             CREATE TABLE play_scores (
               replay_hash  TEXT NOT NULL REFERENCES plays(replay_hash),
               model        TEXT NOT NULL,
               core_format  INTEGER NOT NULL,
               mods         TEXT NOT NULL,
               settings     TEXT NOT NULL,
               reasons      TEXT NOT NULL,      -- JSON list: reasons from the two files themselves (failed, fun_mod, ...)
               boards       TEXT NOT NULL,      -- JSON: per board the marks lost, claims, value, counts or not
               at           INTEGER NOT NULL,
               PRIMARY KEY (replay_hash, model)
             );
             CREATE INDEX play_scores_model ON play_scores(model);
             -- The level on each board after every counted play, in the order played.
             CREATE TABLE level_history (
               owner_id     INTEGER NOT NULL,
               model        TEXT NOT NULL,
               board        TEXT NOT NULL,
               seq          INTEGER NOT NULL,   -- 0 for the first counted play on this board
               replay_hash  TEXT NOT NULL,
               date         INTEGER NOT NULL,
               level        REAL NOT NULL,
               PRIMARY KEY (owner_id, model, board, seq)
             );
             -- The level on each board now.
             CREATE TABLE levels_now (
               owner_id     INTEGER NOT NULL,
               model        TEXT NOT NULL,
               board        TEXT NOT NULL,
               level        REAL,               -- NULL when there are no counted plays
               counted      INTEGER NOT NULL,   -- plays that count on this board
               enough       INTEGER NOT NULL,   -- 1 when there are enough plays to show the level
               at           INTEGER NOT NULL,
               PRIMARY KEY (owner_id, model, board)
             );
             PRAGMA user_version = 4;
             COMMIT;",
        )?;
    }
    if version < 5 {
        // pp for each play, worked out on this PC by osu!'s published formula.
        // `lazer_version` is the osu! release the formula follows, so plays
        // are worked out again when the app's copy of the formula is updated.
        step(conn, &mut repaired, 
            "BEGIN;
             CREATE TABLE pp (
               replay_hash    TEXT PRIMARY KEY REFERENCES plays(replay_hash),
               lazer_version  TEXT NOT NULL,
               pp             REAL,               -- NULL when there is no number for this play
               why            TEXT,               -- then why: failed, mod, map, map_gone, score
               stars          REAL,               -- the map's star rating with the play's mods
               at             INTEGER NOT NULL
             );
             PRAGMA user_version = 5;
             COMMIT;",
        )?;
    }
    if version < 6 {
        // The pp calculation learned Flashlight. Plays that got no pp because
        // of a mod are forgotten here, so they are tried again once.
        step(conn, &mut repaired, 
            "BEGIN;
             DELETE FROM pp WHERE why = 'mod';
             PRAGMA user_version = 6;
             COMMIT;",
        )?;
    }
    if version < 7 {
        // The model's core arrived (core 1.0.3, fit v13). The tables made for
        // it in advance (always empty) are replaced by ones that match it:
        // a judged play also carries its values on the boards, both under the
        // stamp of the core that made them; maps keep a small summary; a
        // player's levels are kept as the core returned them.
        step(conn, &mut repaired, 
            "BEGIN;
             DROP TABLE IF EXISTS map_scores;
             DROP TABLE IF EXISTS play_scores;
             DROP TABLE IF EXISTS level_history;
             DROP TABLE IF EXISTS levels_now;
             ALTER TABLE judged ADD COLUMN stamp TEXT NOT NULL DEFAULT '';
             ALTER TABLE judged ADD COLUMN scored TEXT;   -- JSON: the map's key and the play's values on the boards
             CREATE TABLE map_summaries (
               key       TEXT PRIMARY KEY,     -- the core's own map key, as JSON
               map_hash  TEXT NOT NULL,
               stamp     TEXT NOT NULL,
               summary   TEXT NOT NULL,        -- JSON: the map's level on each board and so on
               at        INTEGER NOT NULL
             );
             CREATE INDEX map_summaries_map ON map_summaries(map_hash);
             CREATE TABLE levels (
               owner_id  INTEGER PRIMARY KEY,
               stamp     TEXT NOT NULL,
               plays     INTEGER NOT NULL,     -- how many plays went into them
               result    TEXT NOT NULL,        -- JSON: the core's levels output
               at        INTEGER NOT NULL
             );
             PRAGMA user_version = 7;
             COMMIT;",
        )?;
    }
    if version < 8 {
        // The core's small block of counts and sums per play, for the skill
        // pages' graphs. Stored as the core gives it; the app never reads inside it.
        step(conn, &mut repaired, 
            "BEGIN;
             ALTER TABLE judged ADD COLUMN skill_stats TEXT;
             PRAGMA user_version = 8;
             COMMIT;",
        )?;
    }
    if version < 9 {
        // The trainer: every map of the lazer library, each map's level on
        // the boards under each mod combination, and what was suggested when.
        step(conn, &mut repaired, 
            "BEGIN;
             CREATE TABLE library (
               map_hash        TEXT PRIMARY KEY,
               map_md5         TEXT,
               beatmap_id      INTEGER,
               artist          TEXT,
               title           TEXT,
               difficulty_name TEXT,
               bpm             REAL,
               length_ms       REAL,
               status          INTEGER,
               stars           REAL,
               in_lazer        INTEGER NOT NULL DEFAULT 1   -- 0 once the map is no longer in lazer
             );
             CREATE TABLE trainer_maps (
               map_hash TEXT NOT NULL,
               mods     TEXT NOT NULL,        -- '' for no mod, else as the trainer names them: HD, HDDT ...
               stamp    TEXT NOT NULL,
               summary  TEXT NOT NULL,        -- JSON from the core: the map's level on each board and so on
               at       INTEGER NOT NULL,
               PRIMARY KEY (map_hash, mods)
             );
             CREATE TABLE suggested (
               owner_id INTEGER NOT NULL,
               map_hash TEXT NOT NULL,
               mods     TEXT NOT NULL,
               at       INTEGER NOT NULL
             );
             CREATE INDEX suggested_owner ON suggested(owner_id, at);
             PRAGMA user_version = 9;
             COMMIT;",
        )?;
    }
    if version < 10 {
        // Export: which plays were put into an export file, so none is sent twice.
        step(conn, &mut repaired, 
            "BEGIN;
             CREATE TABLE exported (
               owner_id    INTEGER NOT NULL,
               replay_hash TEXT NOT NULL,
               at          INTEGER NOT NULL,
               file        TEXT NOT NULL,
               PRIMARY KEY (owner_id, replay_hash)
             );
             PRAGMA user_version = 10;
             COMMIT;",
        )?;
    }
    if version < 11 {
        // Strain: each play's demand on the tapping and aiming hand, second by second (JSON), under the measure's version.
        step(conn, &mut repaired, 
            "BEGIN;
             CREATE TABLE strain (
               replay_hash TEXT PRIMARY KEY REFERENCES plays(replay_hash),
               version     TEXT NOT NULL,
               load        TEXT NOT NULL,
               at          INTEGER NOT NULL
             );
             PRAGMA user_version = 11;
             COMMIT;",
        )?;
    }
    if version < 12 {
        // Strain is kept on a fixed scale: each play's strain is stored once, with the limits it was counted
        // against, and is not counted again when the player's limits move.
        step(conn, &mut repaired, 
            "BEGIN;
             ALTER TABLE strain ADD COLUMN scored TEXT;
             PRAGMA user_version = 12;
             COMMIT;",
        )?;
    }
    if version < 13 {
        // The lowest and highest tempo of each library map between its first and last note, read from the
        // map's own file, so a map whose tempo changes can be told from a steady one. `tempo_read` is 1
        // once the file has been looked at (the two numbers stay NULL when it held nothing usable).
        step(conn, &mut repaired, 
            "BEGIN;
             ALTER TABLE library ADD COLUMN bpm_min REAL;
             ALTER TABLE library ADD COLUMN bpm_max REAL;
             ALTER TABLE library ADD COLUMN tempo_read INTEGER NOT NULL DEFAULT 0;
             PRAGMA user_version = 13;
             COMMIT;",
        )?;
    }
    if version < 14 {
        // Trim library: maps the player set aside as far outside their level. They stay in the list,
        // but the trainers no longer rate or suggest them until the player brings them back.
        step(conn, &mut repaired, 
            "BEGIN;
             ALTER TABLE library ADD COLUMN trimmed INTEGER NOT NULL DEFAULT 0;
             PRAGMA user_version = 14;
             COMMIT;",
        )?;
    }
    if version < 15 {
        // Every play started in lazer, from lazer's own logs, whether or not a replay was saved
        // (see `attempts.rs`). Not per player: the logs do not say who was playing.
        step(conn, &mut repaired, 
            "BEGIN;
             CREATE TABLE attempts (
               started_at  INTEGER PRIMARY KEY,   -- unix seconds, when the play screen was entered
               ended_at    INTEGER NOT NULL,      -- when the play stopped (results came up, or the screen was left)
               finished    INTEGER NOT NULL,      -- 1 when it went on to the results screen
               closed      INTEGER NOT NULL,      -- 0 while the log had not shown its end yet
               map_text    TEXT,                  -- the beatmap as lazer's log names it
               map_hash    TEXT,                  -- the beatmap, when the app could tell which it is
               replay_hash TEXT                   -- the saved play this attempt became, when there is one
             );
             CREATE TABLE attempt_logs (
               name    TEXT PRIMARY KEY,          -- the log file's name
               size    INTEGER NOT NULL,
               changed INTEGER NOT NULL
             );
             PRAGMA user_version = 15;
             COMMIT;",
        )?;
    }
    if version < 16 {
        // Who made each library map (iyc, 2026-12-10: "the mapper for every map"). NULL until the
        // library is next read from lazer, and for a map whose lazer database does not say.
        step(conn, &mut repaired, 
            "BEGIN;
             ALTER TABLE library ADD COLUMN mapper TEXT;
             PRAGMA user_version = 16;
             COMMIT;",
        )?;
    }
    if version < 17 {
        // The prediction call (core 1.0.24, fit v16; iyc 2026-12-17). Player modelling feeds predictions
        // only: nothing here is read for a score, a level or a board. Both tables hold the core's answers
        // as the JSON it returned, under the stamp that made them, and are filled again by a new model.
        step(conn, &mut repaired,
            "BEGIN;
             -- A player's own numbers as they stand now, made from the player's plays up to newest_date.
             CREATE TABLE own_numbers (
               owner_id     INTEGER PRIMARY KEY,
               stamp        TEXT NOT NULL,
               own          TEXT NOT NULL,      -- JSON: the core's own numbers, given back to it as they are
               shape        TEXT,               -- JSON: the player's shape (a description for a player's page)
               plays        INTEGER NOT NULL,   -- how many plays the core read for them
               newest_date  INTEGER NOT NULL,   -- the date of the newest play they were made from
               at           INTEGER NOT NULL
             );
             -- One play: what the core predicted for it from the plays BEFORE it, and what was played.
             CREATE TABLE predictions (
               replay_hash  TEXT PRIMARY KEY REFERENCES plays(replay_hash),
               stamp        TEXT NOT NULL,
               map_key      TEXT,               -- JSON [map hash, mods, mod settings]: the same map and mods = the same text
               predicted    TEXT,               -- JSON: the core's prediction, without the attempts part; NULL when none could be made
               played       TEXT,               -- JSON: the same quantities as played, with complete true or false
               why          TEXT,               -- when predicted is NULL: too_few_earlier, or the core's reason
               at           INTEGER NOT NULL
             );
             CREATE INDEX predictions_map ON predictions(map_key);
             PRAGMA user_version = 17;
             COMMIT;",
        )?;
    }
    if repaired {
        // tables of the first formats, dropped at format 7: a database left between versions can hold
        // them again, empty
        conn.execute_batch("DROP TABLE IF EXISTS map_scores; DROP TABLE IF EXISTS play_scores; DROP TABLE IF EXISTS level_history; DROP TABLE IF EXISTS levels_now;")?;
    }
    Ok(())
}

/// A map of the library as the trainer's screens get it.
#[derive(Debug, Serialize, PartialEq)]
pub struct LibraryRow {
    pub map_hash: String,
    pub beatmap_id: Option<i64>,
    pub artist: Option<String>,
    pub title: Option<String>,
    pub difficulty_name: Option<String>,
    /// who made the map; None until the library was read again after the update that added it
    pub mapper: Option<String>,
    pub bpm: Option<f64>,
    pub length_ms: Option<f64>,
    pub status: Option<i64>,
    pub stars: Option<f64>,
}

/// lazer's numbers for ranked and approved: the statuses whose plays always count toward levels.
pub const COUNTING_STATUSES: [i64; 2] = [1, 2];

/// The statuses the trainer looks at, as SQL: `(1, 2)`. The caller passes ranked and approved plus
/// whatever the player added in Settings; an empty list means ranked and approved.
fn status_list(statuses: &[i64]) -> String {
    let s = if statuses.is_empty() { &COUNTING_STATUSES[..] } else { statuses };
    format!("({})", s.iter().map(i64::to_string).collect::<Vec<_>>().join(", "))
}

/// Bring the list of maps in lazer's library up to date. Maps no longer in
/// lazer are kept but marked. Returns how many maps lazer has now.
pub fn sync_library(conn: &mut Connection, maps: &[oops_lazer_reader::Beatmap]) -> Result<i64, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE library SET in_lazer = 0", []).map_err(|e| e.to_string())?;
    {
        let mut put = tx
            .prepare(
                "INSERT INTO library (map_hash, map_md5, beatmap_id, artist, title, difficulty_name, bpm, length_ms, status, stars, mapper, in_lazer)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1)
                 ON CONFLICT(map_hash) DO UPDATE SET map_md5 = ?2, beatmap_id = ?3, artist = ?4, title = ?5, difficulty_name = ?6,
                   bpm = ?7, length_ms = ?8, status = ?9, stars = ?10, mapper = coalesce(?11, mapper), in_lazer = 1",
            )
            .map_err(|e| e.to_string())?;
        for m in maps {
            put.execute(rusqlite::params![m.map_hash, m.map_md5, m.beatmap_id, m.artist, m.title, m.difficulty_name, m.bpm, m.length_ms, m.status, m.stars, m.mapper])
                .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(maps.len() as i64)
}

/// Forget every rating of a library map (the trainers' data). The maps, the plays and everything else
/// stay; rating them again takes as long as the first time. Gives back how many ratings went.
pub fn purge_trainer_maps(conn: &Connection) -> Result<i64, String> {
    conn.execute("DELETE FROM trainer_maps", []).map(|n| n as i64).map_err(|e| e.to_string())
}

/// Set these library maps aside: the trainers stop rating and suggesting them. Gives back how many were set aside.
pub fn trim_library(conn: &mut Connection, map_hashes: &[String]) -> Result<i64, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut n = 0;
    {
        let mut put = tx.prepare("UPDATE library SET trimmed = 1 WHERE map_hash = ?1 AND trimmed = 0").map_err(|e| e.to_string())?;
        for hash in map_hashes {
            n += put.execute([hash]).map_err(|e| e.to_string())? as i64;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(n)
}

/// Bring every trimmed map back. Gives back how many came back.
pub fn untrim_library(conn: &Connection) -> Result<i64, String> {
    conn.execute("UPDATE library SET trimmed = 0 WHERE trimmed = 1", []).map(|n| n as i64).map_err(|e| e.to_string())
}

/// How many ratings of library maps are kept, and how many library maps (still in lazer) are trimmed.
pub fn library_counts(conn: &Connection) -> Result<(i64, i64), String> {
    let ratings = conn.query_row("SELECT COUNT(*) FROM trainer_maps", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    let trimmed = conn.query_row("SELECT COUNT(*) FROM library WHERE trimmed = 1 AND in_lazer = 1", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    Ok((ratings, trimmed))
}

/// Up to `limit` library maps whose tempo range has not been read yet.
pub fn library_without_tempo(conn: &Connection, limit: i64) -> Result<Vec<String>, String> {
    let mut find = conn.prepare("SELECT map_hash FROM library WHERE in_lazer = 1 AND tempo_read = 0 LIMIT ?1").map_err(|e| e.to_string())?;
    let rows = find.query_map([limit], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Keep what reading the tempo of some library maps gave: the lowest and highest BPM, or None where
/// the file held nothing usable. `tempo_read` is set either way, so a file is read once.
pub fn save_tempo(conn: &mut Connection, read: &[(String, Option<(f64, f64)>)]) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
        let mut put = tx.prepare("UPDATE library SET bpm_min = ?2, bpm_max = ?3, tempo_read = 1 WHERE map_hash = ?1").map_err(|e| e.to_string())?;
        for (hash, range) in read {
            put.execute(rusqlite::params![hash, range.map(|r| r.0), range.map(|r| r.1)]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

/// Up to `limit` (map, mods) pairs the trainer has no level for yet under
/// this stamp: every map under the first mod combination before any map
/// under the second, so no-mod suggestions are ready first.
pub fn library_to_score(conn: &Connection, stamp: &str, mods: &[String], limit: i64, statuses: &[i64]) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    let trainer_statuses = status_list(statuses);
    let mut find = conn
        .prepare(&format!(
            "SELECT l.map_hash FROM library l
             WHERE l.in_lazer = 1 AND l.trimmed = 0 AND l.status IN {trainer_statuses}
               AND NOT EXISTS (SELECT 1 FROM trainer_maps t WHERE t.map_hash = l.map_hash AND t.mods = ?1 AND t.stamp = ?2)
             LIMIT ?3"
        ))
        .map_err(|e| e.to_string())?;
    for m in mods {
        let left = limit - out.len() as i64;
        if left <= 0 {
            break;
        }
        let rows = find
            .query_map(rusqlite::params![m, stamp, left], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for hash in rows {
            out.push((hash.map_err(|e| e.to_string())?, m.clone()));
        }
    }
    Ok(out)
}

/// How many (map, mods) pairs wait for the trainer, and how many there are in all.
pub fn library_remaining(conn: &Connection, stamp: &str, mods: &[String], statuses: &[i64]) -> Result<(i64, i64), String> {
    let trainer_statuses = status_list(statuses);
    let maps: i64 = conn
        .query_row(&format!("SELECT COUNT(*) FROM library WHERE in_lazer = 1 AND trimmed = 0 AND status IN {trainer_statuses}"), [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let mut done = 0;
    for m in mods {
        let n: i64 = conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM trainer_maps t JOIN library l ON l.map_hash = t.map_hash
                     WHERE l.in_lazer = 1 AND l.trimmed = 0 AND l.status IN {trainer_statuses} AND t.mods = ?1 AND t.stamp = ?2"
                ),
                rusqlite::params![m, stamp],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        done += n;
    }
    let total = maps * mods.len() as i64;
    Ok((total - done, total))
}

pub fn save_trainer_map(conn: &Connection, map_hash: &str, mods: &str, stamp: &str, summary_json: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO trainer_maps (map_hash, mods, stamp, summary, at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(map_hash, mods) DO UPDATE SET stamp = ?3, summary = ?4, at = ?5",
        rusqlite::params![map_hash, mods, stamp, summary_json, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// The trainer's maps: every map of these statuses still in lazer, and each (map, mods, summary) scored under this stamp.
pub fn trainer_rows(conn: &Connection, stamp: &str, statuses: &[i64]) -> Result<(Vec<LibraryRow>, Vec<(String, String, String)>), String> {
    let trainer_statuses = status_list(statuses);
    let mut q = conn
        .prepare(&format!(
            "SELECT map_hash, beatmap_id, artist, title, difficulty_name, bpm, length_ms, status, stars, mapper FROM library
             WHERE in_lazer = 1 AND trimmed = 0 AND status IN {trainer_statuses}"
        ))
        .map_err(|e| e.to_string())?;
    let library = q
        .query_map([], |r| {
            Ok(LibraryRow {
                map_hash: r.get(0)?,
                beatmap_id: r.get(1)?,
                artist: r.get(2)?,
                title: r.get(3)?,
                difficulty_name: r.get(4)?,
                bpm: r.get(5)?,
                length_ms: r.get(6)?,
                status: r.get(7)?,
                stars: r.get(8)?,
                mapper: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let mut q = conn
        .prepare(&format!(
            "SELECT t.map_hash, t.mods, t.summary FROM trainer_maps t JOIN library l ON l.map_hash = t.map_hash
             WHERE l.in_lazer = 1 AND l.trimmed = 0 AND l.status IN {trainer_statuses} AND t.stamp = ?1"
        ))
        .map_err(|e| e.to_string())?;
    let maps = q
        .query_map([stamp], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok((library, maps))
}

/// Up to `limit` of the player's plays with no strain under this version yet, newest first: (replay hash, map hash).
pub fn to_strain(conn: &Connection, owner_id: i64, version: &str, limit: i64) -> Result<Vec<(String, Option<String>)>, String> {
    let mut q = conn
        .prepare(
            "SELECT p.replay_hash, p.map_hash FROM plays p LEFT JOIN strain s ON s.replay_hash = p.replay_hash AND s.version = ?2
             WHERE p.owner_id = ?1 AND s.replay_hash IS NULL ORDER BY p.date DESC, p.replay_hash LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map(rusqlite::params![owner_id, version, limit], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn strain_remaining(conn: &Connection, owner_id: i64, version: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT count(*) FROM plays p LEFT JOIN strain s ON s.replay_hash = p.replay_hash AND s.version = ?2
         WHERE p.owner_id = ?1 AND s.replay_hash IS NULL",
        rusqlite::params![owner_id, version],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

pub fn save_strain(conn: &Connection, replay_hash: &str, version: &str, load_json: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO strain (replay_hash, version, load, at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(replay_hash) DO UPDATE SET version = excluded.version, load = excluded.load, at = excluded.at, scored = NULL",
        rusqlite::params![replay_hash, version, load_json, now],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// The stored strain of the player's plays made since a moment: (replay hash, load as JSON).
pub fn strain_rows(conn: &Connection, owner_id: i64, version: &str, since: i64) -> Result<Vec<(String, String)>, String> {
    let mut q = conn
        .prepare(
            "SELECT s.replay_hash, s.load FROM strain s JOIN plays p ON p.replay_hash = s.replay_hash
             WHERE p.owner_id = ?1 AND s.version = ?2 AND p.date >= ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map(rusqlite::params![owner_id, version, since], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// The player's measured plays whose strain has not been fixed yet, oldest first: (replay hash, when played).
pub fn strain_unscored(conn: &Connection, owner_id: i64, version: &str) -> Result<Vec<(String, i64)>, String> {
    let mut q = conn
        .prepare(
            "SELECT s.replay_hash, p.date FROM strain s JOIN plays p ON p.replay_hash = s.replay_hash
             WHERE p.owner_id = ?1 AND s.version = ?2 AND s.scored IS NULL AND json_extract(s.load, '$.ok') = 1
             ORDER BY p.date",
        )
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map(rusqlite::params![owner_id, version], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Fix a play's strain. A play that already has one keeps it: strain is never counted again.
pub fn save_strain_score(conn: &Connection, replay_hash: &str, scored_json: &str) -> Result<(), String> {
    conn.execute("UPDATE strain SET scored = ?2 WHERE replay_hash = ?1 AND scored IS NULL", rusqlite::params![replay_hash, scored_json])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// The fixed strain of the player's plays made since a moment: (replay hash, strain as JSON).
pub fn strain_scores(conn: &Connection, owner_id: i64, version: &str, since: i64) -> Result<Vec<(String, String)>, String> {
    let mut q = conn
        .prepare(
            "SELECT s.replay_hash, s.scored FROM strain s JOIN plays p ON p.replay_hash = s.replay_hash
             WHERE p.owner_id = ?1 AND s.version = ?2 AND p.date >= ?3 AND s.scored IS NOT NULL",
        )
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map(rusqlite::params![owner_id, version, since], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// The plays already put into an export file.
pub fn exported(conn: &Connection, owner_id: i64) -> Result<std::collections::HashSet<String>, String> {
    let mut q = conn.prepare("SELECT replay_hash FROM exported WHERE owner_id = ?1").map_err(|e| e.to_string())?;
    let rows = q
        .query_map([owner_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<std::collections::HashSet<String>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Note that these plays went into an export file.
pub fn save_exported(conn: &mut Connection, owner_id: i64, replays: &[String], file: &str, now: i64) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for r in replays {
        tx.execute("INSERT OR REPLACE INTO exported (owner_id, replay_hash, at, file) VALUES (?1, ?2, ?3, ?4)", rusqlite::params![owner_id, r, now, file])
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// Forget what was exported, so the next export holds everything again.
pub fn forget_exported(conn: &Connection, owner_id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM exported WHERE owner_id = ?1", [owner_id]).map_err(|e| e.to_string())?;
    Ok(())
}

/// Each of the player's plays with its map's hash.
pub fn play_maps(conn: &Connection, owner_id: i64) -> Result<std::collections::HashMap<String, String>, String> {
    let mut q = conn
        .prepare("SELECT replay_hash, map_hash FROM plays WHERE owner_id = ?1 AND map_hash IS NOT NULL")
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map([owner_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<std::collections::HashMap<String, String>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// The player's plays with the most pp, each with its map's summary under the
/// play's mods (the map's level on each board): (replay, pp, map hash, summary as JSON).
/// For the pp trainer, which looks for maps like the ones the player's pp comes from.
pub fn top_pp_maps(conn: &Connection, owner_id: i64, stamp: &str, limit: i64) -> Result<Vec<(String, f64, String, String)>, String> {
    let mut q = conn
        .prepare(
            "SELECT p.replay_hash, pp.pp, p.map_hash, s.summary
             FROM plays p JOIN pp ON pp.replay_hash = p.replay_hash AND pp.pp IS NOT NULL
                          JOIN judged j ON j.replay_hash = p.replay_hash AND j.stamp = ?2 AND j.scored IS NOT NULL
                          JOIN map_summaries s ON s.key = json_extract(j.scored, '$.map_key') AND s.stamp = ?2
             WHERE p.owner_id = ?1 AND p.map_hash IS NOT NULL
             ORDER BY pp.pp DESC LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map(rusqlite::params![owner_id, stamp, limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Note that these maps were suggested to the player now.
pub fn log_suggested(conn: &Connection, owner_id: i64, picks: &[(String, String)], now: i64) -> Result<(), String> {
    for (hash, mods) in picks {
        conn.execute("INSERT INTO suggested (owner_id, map_hash, mods, at) VALUES (?1, ?2, ?3, ?4)", rusqlite::params![owner_id, hash, mods, now])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The maps suggested to the player since a moment.
pub fn suggested_since(conn: &Connection, owner_id: i64, since: i64) -> Result<Vec<String>, String> {
    let mut q = conn
        .prepare("SELECT DISTINCT map_hash FROM suggested WHERE owner_id = ?1 AND at >= ?2")
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map(rusqlite::params![owner_id, since], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[derive(Debug, Serialize, PartialEq)]
pub struct SyncSummary {
    /// plays in the database after this sync
    pub total: i64,
    /// plays seen for the first time
    pub new: i64,
    /// plays the app has that are no longer in lazer (kept, not removed)
    pub gone_from_lazer: i64,
    /// plays whose files the app hasn't copied yet
    pub to_archive: i64,
}

/// The id plays read from osu!stable are stored under when their owner is an osu!lazer account ("both" in
/// Settings). Stable's own players have ids of -2 and below, so -1 is no player's.
pub const FROM_STABLE: i64 = -1;

/// Take plays out of the app's record altogether, with everything worked out for them. Only for a play
/// that turned out to be a second copy of one osu!lazer has (the stable reader's `split_repeats`): any other play is kept
/// for good. Returns how many were there.
pub fn forget_plays(conn: &mut Connection, replay_hashes: &[String]) -> Result<i64, String> {
    if replay_hashes.is_empty() {
        return Ok(0);
    }
    // reads before it writes: take the write lock at the start, so it waits for another writer and is not refused
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    // every table that keeps something by replay, whatever tables later versions add
    let tables: Vec<String> = {
        let mut find = tx
            .prepare("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'replay_hash' WHERE m.type = 'table' AND m.name != 'plays'")
            .map_err(|e| e.to_string())?;
        let rows = find.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
    };
    let mut gone = 0;
    for hash in replay_hashes {
        for table in &tables {
            tx.execute(&format!("DELETE FROM \"{table}\" WHERE replay_hash = ?1"), [hash]).map_err(|e| e.to_string())?;
        }
        gone += tx.execute("DELETE FROM plays WHERE replay_hash = ?1", [hash]).map_err(|e| e.to_string())? as i64;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(gone)
}

/// Record the scores lazer currently has under one user ID, for the chosen
/// player `owner_id`. The two are the same except for plays made while signed
/// out, which lazer saves under its own ID.
///
/// New plays are added, known ones refreshed, and nothing is removed: a play
/// that lazer no longer has is marked `in_lazer = 0`.
pub fn sync_plays(
    conn: &mut Connection,
    owner_id: i64,
    user_id: i64,
    scores: &[Score],
    off_boards: Option<&str>,
    now: i64,
) -> Result<i64, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut new = 0;
    // Every play of this user is marked "not in lazer"; the ones lazer lists
    // are marked back below. What is left unmarked was deleted from lazer,
    // and is kept.
    tx.execute(
        "UPDATE plays SET in_lazer = 0 WHERE owner_id = ?1 AND user_id = ?2",
        [owner_id, user_id],
    )
    .map_err(|e| e.to_string())?;
    {
        let mut put_map = tx
            .prepare(
                "INSERT INTO maps (map_hash, map_md5, beatmap_id, artist, title, difficulty_name, bpm, length_ms, ar, cs, od, status)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(map_hash) DO UPDATE SET
                   map_md5 = coalesce(excluded.map_md5, map_md5),
                   beatmap_id = coalesce(excluded.beatmap_id, beatmap_id),
                   artist = coalesce(excluded.artist, artist),
                   title = coalesce(excluded.title, title),
                   difficulty_name = coalesce(excluded.difficulty_name, difficulty_name),
                   bpm = coalesce(excluded.bpm, bpm),
                   length_ms = coalesce(excluded.length_ms, length_ms),
                   ar = coalesce(excluded.ar, ar),
                   cs = coalesce(excluded.cs, cs),
                   od = coalesce(excluded.od, od),
                   status = coalesce(excluded.status, status)",
            )
            .map_err(|e| e.to_string())?;
        let mut known = tx
            .prepare("SELECT 1 FROM plays WHERE replay_hash = ?1")
            .map_err(|e| e.to_string())?;
        let mut put_play = tx
            .prepare(
                "INSERT INTO plays (replay_hash, user_id, owner_id, online_id, date, rank, accuracy, max_combo, mods, statistics,
                                    map_hash, off_boards, in_lazer, first_seen, last_seen)
                 VALUES (?1, ?2, ?13, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12, ?12)
                 ON CONFLICT(replay_hash) DO UPDATE SET
                   online_id = excluded.online_id, rank = excluded.rank, accuracy = excluded.accuracy,
                   max_combo = excluded.max_combo, mods = excluded.mods, statistics = excluded.statistics,
                   map_hash = coalesce(excluded.map_hash, map_hash), owner_id = excluded.owner_id,
                   user_id = excluded.user_id,
                   in_lazer = 1, last_seen = excluded.last_seen",
            )
            .map_err(|e| e.to_string())?;
        for s in scores {
            if let Some(hash) = &s.map_hash {
                put_map
                    .execute(params![
                        hash,
                        s.map_md5,
                        s.beatmap_id,
                        s.artist,
                        s.title,
                        s.difficulty_name,
                        s.bpm,
                        s.length_ms,
                        s.ar,
                        s.cs,
                        s.od,
                        s.map_status
                    ])
                    .map_err(|e| e.to_string())?;
            }
            let seen: Option<i64> = known
                .query_row([&s.replay_hash], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            if seen.is_none() {
                new += 1;
            }
            put_play
                .execute(params![
                    s.replay_hash,
                    user_id,
                    s.online_id,
                    s.date,
                    s.rank,
                    s.accuracy,
                    s.max_combo,
                    s.mods,
                    s.statistics,
                    s.map_hash,
                    off_boards,
                    now,
                    owner_id
                ])
                .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(new)
}

pub fn summary(conn: &Connection, owner_id: i64, new: i64) -> Result<SyncSummary, String> {
    let count = |sql: &str| -> Result<i64, String> {
        conn.query_row(sql, [owner_id], |r| r.get(0))
            .map_err(|e| e.to_string())
    };
    Ok(SyncSummary {
        total: count("SELECT count(*) FROM plays WHERE owner_id = ?1")?,
        new,
        gone_from_lazer: count("SELECT count(*) FROM plays WHERE owner_id = ?1 AND in_lazer = 0")?,
        to_archive: count("SELECT count(*) FROM plays WHERE owner_id = ?1 AND archived = 0")?,
    })
}

/// One play with its map's details, as the screens show it.
#[derive(Debug, Serialize)]
pub struct PlayRow {
    pub replay_hash: String,
    pub user_id: i64,
    pub online_id: Option<i64>,
    pub date: i64,
    pub rank: Option<i64>,
    pub accuracy: Option<f64>,
    pub max_combo: Option<i64>,
    pub mods: Option<String>,
    pub statistics: Option<String>,
    /// why the play stays off the boards and levels, or None if it counts
    pub off_boards: Option<String>,
    pub in_lazer: bool,
    /// 1 the app has its own copy of the replay, 0 not yet, -1 it was already gone
    pub archived: i64,
    pub map_hash: Option<String>,
    pub beatmap_id: Option<i64>,
    pub artist: Option<String>,
    pub title: Option<String>,
    pub difficulty_name: Option<String>,
    pub bpm: Option<f64>,
    pub length_ms: Option<f64>,
    pub ar: Option<f64>,
    pub cs: Option<f64>,
    pub od: Option<f64>,
    /// 1 the app has its own copy of the beatmap, 0 not yet, -1 it was already gone
    pub map_archived: Option<i64>,
    /// the map's status on the osu! website as lazer last knew it (1 ranked, 4 loved, ...)
    pub map_status: Option<i64>,
    /// the scoring core's play header (JSON), once the play has been judged
    pub stats: Option<String>,
    /// the play's map key and values on the boards (JSON), once valued
    pub scored: Option<String>,
    /// pp by osu!'s published formula, once worked out; None also when there is no number for the play
    pub pp: Option<f64>,
    /// why there is no pp: failed, mod, map, map_gone, score. None while not worked out yet, or when there is a number.
    pub pp_why: Option<String>,
    /// the level of the play's map under the play's mods on each board (JSON, by board id), as the core
    /// that valued the play worked it out; None until the play is valued
    pub map_level: Option<String>,
    /// the boards on which the core marks that level as less sure (JSON), when it says so
    pub map_level_low_confidence: Option<String>,
}

/// Every play of the chosen player, newest first.
pub fn plays(conn: &Connection, owner_id: i64) -> Result<Vec<PlayRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.user_id, p.online_id, p.date, p.rank, p.accuracy, p.max_combo, p.mods,
                    p.statistics, p.off_boards, p.in_lazer, p.archived, p.map_hash,
                    m.beatmap_id, m.artist, m.title, m.difficulty_name, m.bpm, m.length_ms, m.ar, m.cs, m.od,
                    m.archived, m.status, j.header, pp.pp, pp.why, j.scored,
                    json_extract(s.summary, '$.map_level'), json_extract(s.summary, '$.map_level_low_confidence')
             FROM plays p LEFT JOIN maps m ON m.map_hash = p.map_hash
                          LEFT JOIN judged j ON j.replay_hash = p.replay_hash
                          LEFT JOIN pp ON pp.replay_hash = p.replay_hash
                          LEFT JOIN map_summaries s ON j.scored IS NOT NULL
                               AND s.key = json_extract(j.scored, '$.map_key') AND s.stamp = j.stamp
             WHERE p.owner_id = ?1
             ORDER BY p.date DESC, p.replay_hash",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([owner_id], |r| {
            Ok(PlayRow {
                replay_hash: r.get(0)?,
                user_id: r.get(1)?,
                online_id: r.get(2)?,
                date: r.get(3)?,
                rank: r.get(4)?,
                accuracy: r.get(5)?,
                max_combo: r.get(6)?,
                mods: r.get(7)?,
                statistics: r.get(8)?,
                off_boards: r.get(9)?,
                in_lazer: r.get::<_, i64>(10)? != 0,
                archived: r.get(11)?,
                map_hash: r.get(12)?,
                beatmap_id: r.get(13)?,
                artist: r.get(14)?,
                title: r.get(15)?,
                difficulty_name: r.get(16)?,
                bpm: r.get(17)?,
                length_ms: r.get(18)?,
                ar: r.get(19)?,
                cs: r.get(20)?,
                od: r.get(21)?,
                map_archived: r.get(22)?,
                map_status: r.get(23)?,
                stats: r.get(24)?,
                pp: r.get(25)?,
                pp_why: r.get(26)?,
                scored: r.get(27)?,
                map_level: r.get(28)?,
                map_level_low_confidence: r.get(29)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// The beatmap a play was made on: its file hash, if the app knows it.
/// `None` when the app has no such play.
pub fn play_map(conn: &Connection, replay_hash: &str) -> Result<Option<Option<String>>, String> {
    conn.query_row(
        "SELECT map_hash FROM plays WHERE replay_hash = ?1",
        [replay_hash],
        |r| r.get::<_, Option<String>>(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// Plays of the chosen player not yet judged and valued by the current core,
/// newest first: (replay, map, lazer's mods as JSON).
pub fn to_judge(conn: &Connection, owner_id: i64, stamp: &str, limit: i64) -> Result<Vec<(String, Option<String>, Option<String>)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.map_hash, p.mods FROM plays p
             LEFT JOIN judged j ON j.replay_hash = p.replay_hash AND j.stamp = ?2
             WHERE p.owner_id = ?1 AND j.replay_hash IS NULL
             ORDER BY p.date DESC, p.replay_hash LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, stamp, limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// How many of the chosen player's plays still wait for the current core.
pub fn judge_remaining(conn: &Connection, owner_id: i64, stamp: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT count(*) FROM plays p
         LEFT JOIN judged j ON j.replay_hash = p.replay_hash AND j.stamp = ?2
         WHERE p.owner_id = ?1 AND j.replay_hash IS NULL",
        params![owner_id, stamp],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Take away everything a different model or core worked out, so that no
/// screen shows an old number beside a new one while plays are being valued
/// again (iyc 2026-12-09: "the tables depopulate until updated data is
/// availilbe"). `stamp` is the model and core the app runs now.
///
/// Cleared: each play's values on the boards and its skill-page counts (the
/// play stays, with what the game itself recorded and how it was judged),
/// the kept map levels, the trainer's map ratings and the stored levels.
/// All of it is worked out again by the usual steps. Returns how many plays
/// lost their values; 0 when there was nothing old.
pub fn forget_other_models(conn: &Connection, stamp: &str) -> Result<usize, String> {
    let e = |err: rusqlite::Error| format!("can't clear the old model's numbers: {err}");
    let plays = conn
        .execute(
            "UPDATE judged SET scored = NULL, skill_stats = NULL
             WHERE stamp != ?1 AND (scored IS NOT NULL OR skill_stats IS NOT NULL)",
            [stamp],
        )
        .map_err(e)?;
    conn.execute("DELETE FROM map_summaries WHERE stamp != ?1", [stamp]).map_err(e)?;
    conn.execute("DELETE FROM trainer_maps WHERE stamp != ?1", [stamp]).map_err(e)?;
    conn.execute("DELETE FROM levels WHERE stamp != ?1", [stamp]).map_err(e)?;
    conn.execute("DELETE FROM predictions WHERE stamp != ?1", [stamp]).map_err(e)?;
    conn.execute("DELETE FROM own_numbers WHERE stamp != ?1", [stamp]).map_err(e)?;
    Ok(plays)
}

/// Store a play's judged header and, when it could be valued, its map key
/// and board values. A newer result replaces an older one.
pub fn save_judged(
    conn: &Connection,
    replay_hash: &str,
    stamp: &str,
    judged: bool,
    header_json: &str,
    scored_json: Option<&str>,
    skill_stats_json: Option<&str>,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO judged (replay_hash, core_format, stamp, judged, header, scored, skill_stats, at) VALUES (?1, 0, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(replay_hash) DO UPDATE SET
           stamp = excluded.stamp, judged = excluded.judged, header = excluded.header, scored = excluded.scored,
           skill_stats = excluded.skill_stats, at = excluded.at",
        params![replay_hash, stamp, judged as i64, header_json, scored_json, skill_stats_json, now],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

// ---- the prediction call -----------------------------------------------------------

/// One of the player's plays that has values under the current model, for the prediction work.
#[derive(Debug, Clone, PartialEq)]
pub struct PredictionPlay {
    pub replay_hash: String,
    pub map_hash: Option<String>,
    pub date: i64,
    /// the map and mods as the core keyed them (JSON text), from the play's stored values
    pub map_key: Option<String>,
    /// a row in `predictions` under this stamp, with or without a prediction in it
    pub done: bool,
}

/// The player's plays with values under `stamp`, newest first.
pub fn prediction_plays(conn: &Connection, owner_id: i64, stamp: &str) -> Result<Vec<PredictionPlay>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.map_hash, p.date, json_extract(j.scored, '$.map_key'), d.replay_hash IS NOT NULL
             FROM plays p JOIN judged j ON j.replay_hash = p.replay_hash AND j.stamp = ?2 AND j.scored IS NOT NULL
             LEFT JOIN predictions d ON d.replay_hash = p.replay_hash AND d.stamp = ?2
             WHERE p.owner_id = ?1 ORDER BY p.date DESC, p.replay_hash",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, stamp], |r| Ok(PredictionPlay { replay_hash: r.get(0)?, map_hash: r.get(1)?, date: r.get(2)?, map_key: r.get(3)?, done: r.get(4)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// A stored row of `predictions`: (replay hash, map key, predicted, played, why).
pub type PredictionRow = (String, Option<String>, Option<String>, Option<String>, Option<String>);

/// Store a block's predictions in one go: all of it or none, so a block stopped halfway is done again whole.
pub fn save_predictions(conn: &mut Connection, stamp: &str, rows: &[PredictionRow], now: i64) -> Result<(), String> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    for (replay_hash, map_key, predicted, played, why) in rows {
        tx.execute(
            "INSERT INTO predictions (replay_hash, stamp, map_key, predicted, played, why, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(replay_hash) DO UPDATE SET stamp = excluded.stamp, map_key = excluded.map_key, predicted = excluded.predicted,
               played = excluded.played, why = excluded.why, at = excluded.at",
            params![replay_hash, stamp, map_key, predicted, played, why, now],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// The stored predictions of these plays under `stamp`; a play with none is left out.
pub fn predictions(conn: &Connection, stamp: &str, replay_hashes: &[String]) -> Result<Vec<PredictionRow>, String> {
    let mut stmt = conn
        .prepare("SELECT replay_hash, map_key, predicted, played, why FROM predictions WHERE replay_hash = ?1 AND stamp = ?2")
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for hash in replay_hashes {
        let row = stmt.query_row(params![hash, stamp], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).optional().map_err(|e| e.to_string())?;
        out.extend(row);
    }
    Ok(out)
}

/// Every stored prediction of the player under `stamp`, oldest play first: (date, row).
pub fn predictions_of(conn: &Connection, owner_id: i64, stamp: &str) -> Result<Vec<(i64, PredictionRow)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.date, d.replay_hash, d.map_key, d.predicted, d.played, d.why FROM predictions d JOIN plays p ON p.replay_hash = d.replay_hash
             WHERE p.owner_id = ?1 AND d.stamp = ?2 ORDER BY p.date, p.replay_hash",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![owner_id, stamp], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// The library maps with these beatmap ids (the numbers of osu.ppy.sh/b/<id>) that osu! has on this PC:
/// (beatmap id, map hash, "Artist - Title [Difficulty]" when the library knows it). An id not there is left out.
pub fn library_by_beatmap_ids(conn: &Connection, beatmap_ids: &[i64]) -> Result<Vec<(i64, String, Option<String>)>, String> {
    let mut stmt = conn
        .prepare("SELECT map_hash, artist, title, difficulty_name FROM library WHERE beatmap_id = ?1 AND in_lazer = 1 ORDER BY map_hash LIMIT 1")
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for id in beatmap_ids {
        let row = stmt
            .query_row([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?)))
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((hash, artist, title, difficulty)) = row {
            let name = artist.zip(title).map(|(a, t)| format!("{a} - {t} [{}]", difficulty.as_deref().unwrap_or("?")));
            out.push((*id, hash, name));
        }
    }
    Ok(out)
}

/// A player's stored own numbers under `stamp`.
#[derive(Debug, Clone, PartialEq)]
pub struct OwnNumbers {
    pub own: String,
    pub shape: Option<String>,
    pub plays: i64,
    pub newest_date: i64,
    pub at: i64,
}

pub fn own_numbers(conn: &Connection, owner_id: i64, stamp: &str) -> Result<Option<OwnNumbers>, String> {
    conn.query_row("SELECT own, shape, plays, newest_date, at FROM own_numbers WHERE owner_id = ?1 AND stamp = ?2", params![owner_id, stamp], |r| {
        Ok(OwnNumbers { own: r.get(0)?, shape: r.get(1)?, plays: r.get(2)?, newest_date: r.get(3)?, at: r.get(4)? })
    })
    .optional()
    .map_err(|e| e.to_string())
}

pub fn save_own_numbers(conn: &Connection, owner_id: i64, stamp: &str, own: &OwnNumbers) -> Result<(), String> {
    conn.execute(
        "INSERT INTO own_numbers (owner_id, stamp, own, shape, plays, newest_date, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(owner_id) DO UPDATE SET stamp = excluded.stamp, own = excluded.own, shape = excluded.shape, plays = excluded.plays,
           newest_date = excluded.newest_date, at = excluded.at",
        params![owner_id, stamp, own.own, own.shape, own.plays, own.newest_date, own.at],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

// ---- pp ---------------------------------------------------------------------------

/// What working out a play's pp needs from the app's record of it.
#[derive(Debug, Serialize, PartialEq)]
pub struct PpInput {
    pub replay_hash: String,
    pub map_hash: Option<String>,
    pub rank: Option<i64>,
    pub accuracy: Option<f64>,
    pub max_combo: Option<i64>,
    /// lazer's own JSON
    pub mods: Option<String>,
    /// lazer's own JSON
    pub statistics: Option<String>,
}

/// The player's plays with no pp from this version of the formula yet, newest first.
pub fn to_pp(conn: &Connection, owner_id: i64, lazer_version: &str, limit: i64) -> Result<Vec<PpInput>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.map_hash, p.rank, p.accuracy, p.max_combo, p.mods, p.statistics
             FROM plays p LEFT JOIN pp ON pp.replay_hash = p.replay_hash AND pp.lazer_version = ?2
             WHERE p.owner_id = ?1 AND pp.replay_hash IS NULL
             ORDER BY p.date DESC, p.replay_hash LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, lazer_version, limit], |r| {
            Ok(PpInput {
                replay_hash: r.get(0)?,
                map_hash: r.get(1)?,
                rank: r.get(2)?,
                accuracy: r.get(3)?,
                max_combo: r.get(4)?,
                mods: r.get(5)?,
                statistics: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// How many of the player's plays still wait for pp.
pub fn pp_remaining(conn: &Connection, owner_id: i64, lazer_version: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT count(*) FROM plays p LEFT JOIN pp ON pp.replay_hash = p.replay_hash AND pp.lazer_version = ?2
         WHERE p.owner_id = ?1 AND pp.replay_hash IS NULL",
        params![owner_id, lazer_version],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Store a play's pp, or why it has none. A newer result replaces an older one.
pub fn save_pp(
    conn: &Connection,
    replay_hash: &str,
    lazer_version: &str,
    pp: Option<f64>,
    why: Option<&str>,
    stars: Option<f64>,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO pp (replay_hash, lazer_version, pp, why, stars, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(replay_hash) DO UPDATE SET
           lazer_version = excluded.lazer_version, pp = excluded.pp, why = excluded.why, stars = excluded.stars, at = excluded.at",
        params![replay_hash, lazer_version, pp, why, stars, now],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

// ---- the model's results --------------------------------------------------------
//
// A play's judged header and its values on the boards are kept in `judged`
// (one pass of the core makes both). Each row carries the stamp of the core
// that made it (model release, code version, output format, numpy's major
// version); a play with another stamp is simply done again.

/// The small part of a scored map (its level on each board and so on), as the core's JSON.
pub fn save_map_summary(conn: &Connection, key_json: &str, map_hash: &str, stamp: &str, summary_json: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO map_summaries (key, map_hash, stamp, summary, at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(key) DO UPDATE SET map_hash = excluded.map_hash, stamp = excluded.stamp, summary = excluded.summary, at = excluded.at",
        params![key_json, map_hash, stamp, summary_json, now],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Every scored mod combination of one map, from the current core: (key, summary), both JSON.
pub fn map_summaries(conn: &Connection, map_hash: &str, stamp: &str) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT key, summary FROM map_summaries WHERE map_hash = ?1 AND stamp = ?2 ORDER BY key")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![map_hash, stamp], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// One stored play as the core's `levels` call wants it, with the two facts the app adds.
#[derive(Debug, Serialize, PartialEq)]
pub struct LevelInput {
    pub replay_hash: String,
    /// the core's play header (JSON)
    pub header: String,
    /// {"map_key": [...], "boards": {...}} (JSON)
    pub scored: String,
    /// lazer's own number for the map's online status, if known
    pub map_status: Option<i64>,
    pub signed_in: bool,
}

/// The player's plays that were judged and valued by the current core.
pub fn level_inputs(conn: &Connection, owner_id: i64, stamp: &str) -> Result<Vec<LevelInput>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, j.header, j.scored, m.status, p.off_boards
             FROM plays p JOIN judged j ON j.replay_hash = p.replay_hash AND j.stamp = ?2 AND j.judged = 1 AND j.scored IS NOT NULL
                          LEFT JOIN maps m ON m.map_hash = p.map_hash
             WHERE p.owner_id = ?1 ORDER BY p.date, p.replay_hash",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, stamp], |r| {
            let off: Option<String> = r.get(4)?;
            Ok(LevelInput {
                replay_hash: r.get(0)?,
                header: r.get(1)?,
                scored: r.get(2)?,
                map_status: r.get(3)?,
                signed_in: !matches!(off.as_deref(), Some(SIGNED_OUT) | Some(GUEST)),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// The stored skill-stats blocks of the player's plays, from the current core: (replay, block as JSON).
/// Only plays that have one (a play that was not played to the end has none).
pub fn skill_stats_blocks(conn: &Connection, owner_id: i64, stamp: &str) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, j.skill_stats FROM plays p
             JOIN judged j ON j.replay_hash = p.replay_hash AND j.stamp = ?2 AND j.skill_stats IS NOT NULL
             WHERE p.owner_id = ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, stamp], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Keep the player's levels as the core returned them (JSON), replacing the earlier ones.
pub fn save_levels(conn: &Connection, owner_id: i64, stamp: &str, plays: i64, result_json: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO levels (owner_id, stamp, plays, result, at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(owner_id) DO UPDATE SET stamp = excluded.stamp, plays = excluded.plays, result = excluded.result, at = excluded.at",
        params![owner_id, stamp, plays, result_json, now],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// The player's stored levels: (stamp, how many plays went in, the core's JSON, when).
pub fn levels(conn: &Connection, owner_id: i64) -> Result<Option<(String, i64, String, i64)>, String> {
    conn.query_row("SELECT stamp, plays, result, at FROM levels WHERE owner_id = ?1", params![owner_id], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
    })
    .optional()
    .map_err(|e| e.to_string())
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ArchiveProgress {
    /// plays handled by this call
    pub done_now: i64,
    /// plays still waiting
    pub remaining: i64,
}

/// Copy one file out of lazer's store into the app's, if it isn't there yet.
/// -> 1 the app has a copy, -1 the file is gone from lazer.
fn keep_copy(osu_folder: &Path, archive_folder: &Path, hash: &str) -> Result<i64, String> {
    let rel = store_path(hash);
    let dest = archive_folder.join(&rel);
    if dest.is_file() {
        return Ok(1);
    }
    let src = osu_folder.join(&rel);
    if !src.is_file() {
        return Ok(-1);
    }
    if let Some(dir) = dest.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    }
    // copy beside, then swap in, so a half-written copy is never taken for a whole one
    let tmp = dest.with_extension("part");
    fs::copy(&src, &tmp).map_err(|e| format!("can't copy {}: {e}", src.display()))?;
    fs::rename(&tmp, &dest).map_err(|e| format!("can't finish {}: {e}", dest.display()))?;
    Ok(1)
}

/// Copy the replay and beatmap files of up to `limit` plays that the app
/// hasn't copied yet, newest first. Only reads from the osu! folder.
///
/// Meant to be called again and again until `remaining` is 0, so the window
/// stays responsive and the work can stop at any point.
pub fn archive_step(
    conn: &mut Connection,
    owner_id: i64,
    osu_folder: &Path,
    archive_folder: &Path,
    limit: i64,
) -> Result<ArchiveProgress, String> {
    let todo: Vec<(String, Option<String>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT replay_hash, map_hash FROM plays WHERE owner_id = ?1 AND archived = 0 ORDER BY date DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([owner_id, limit], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    // The files are copied first, with the database free: copying can be slow (a full or slow disk, an
    // antivirus), and a write lock held meanwhile makes every other part of the app wait or fail.
    let mut copied: Vec<(&String, i64, Option<(&String, i64)>)> = Vec::with_capacity(todo.len());
    let mut maps_done: std::collections::HashMap<&String, i64> = std::collections::HashMap::new();
    for (replay, map) in &todo {
        let state = keep_copy(osu_folder, archive_folder, replay)?;
        let mut map_state = None;
        if let Some(map) = map {
            let have = match maps_done.get(map) {
                Some(have) => *have,
                None => conn.query_row("SELECT archived FROM maps WHERE map_hash = ?1", [map], |r| r.get(0)).map_err(|e| e.to_string())?,
            };
            if have != 1 {
                let state = keep_copy(osu_folder, archive_folder, map)?;
                maps_done.insert(map, state);
                map_state = Some((map, state));
            }
        }
        copied.push((replay, state, map_state));
    }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    for (replay, state, map_state) in &copied {
        tx.execute("UPDATE plays SET archived = ?1 WHERE replay_hash = ?2", params![state, replay]).map_err(|e| e.to_string())?;
        if let Some((map, state)) = map_state {
            tx.execute("UPDATE maps SET archived = ?1 WHERE map_hash = ?2", params![state, map]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    let remaining: i64 = conn
        .query_row(
            "SELECT count(*) FROM plays WHERE owner_id = ?1 AND archived = 0",
            [owner_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(ArchiveProgress {
        done_now: todo.len() as i64,
        remaining,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oops-db-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn score(replay: &str, date: i64, map: Option<&str>) -> Score {
        Score {
            online_id: 1,
            date,
            rank: 3,
            accuracy: 0.95,
            max_combo: 100,
            mods: Some("[]".into()),
            statistics: Some("{}".into()),
            replay_hash: replay.into(),
            replay_file: store_path(replay),
            map_hash: map.map(String::from),
            map_file: map.map(store_path),
            beatmap_in_database: map.is_some(),
            beatmap_id: Some(7),
            difficulty_name: Some("Hard".into()),
            map_md5: None,
            map_status: Some(1),
            bpm: Some(180.0),
            length_ms: Some(60000.0),
            artist: Some("Artist".into()),
            title: Some("Title".into()),
            ar: Some(9.0),
            cs: Some(4.0),
            od: Some(8.0),
            replay_exists: None,
            map_exists: None,
            scoreable: None,
        }
    }

    #[test]
    fn a_new_model_takes_the_old_numbers_away_until_they_are_made_again() {
        let dir = temp("forget");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        sync_plays(&mut conn, 5, 5, &[score("aaaa", 100, Some("m1")), score("bbbb", 200, Some("m1"))], None, 1).unwrap();
        let valued = r#"{"map_key":["m1","NM",""],"boards":{"aim":{"value":500.0,"counts":true}}}"#;
        save_judged(&conn, "aaaa", "old", true, r#"{"judged":true,"unstable_rate":90}"#, Some(valued), Some(r#"{"v":3}"#), 2).unwrap();
        save_judged(&conn, "bbbb", "new", true, r#"{"judged":true}"#, Some(valued), Some(r#"{"v":4}"#), 2).unwrap();
        save_map_summary(&conn, r#"["m1","NM",""]"#, "m1", "old", r#"{"map_level":{"aim":700}}"#, 3).unwrap();
        save_map_summary(&conn, r#"["m1","HD",""]"#, "m1", "new", r#"{"map_level":{"aim":800}}"#, 3).unwrap();
        save_levels(&conn, 5, "old", 2, "{}", 4).unwrap();
        conn.execute("INSERT INTO trainer_maps (map_hash, mods, stamp, summary, at) VALUES ('m1', '', 'old', '{}', 1), ('m1', 'HD', 'new', '{}', 1)", []).unwrap();
        // the app now runs "new": the play valued by "old" loses its values and its map level, and waits to be valued again
        assert_eq!(forget_other_models(&conn, "new").unwrap(), 1);
        let listed = plays(&conn, 5).unwrap();
        let of = |h: &str| listed.iter().find(|p| p.replay_hash == h).unwrap();
        assert!(of("aaaa").scored.is_none() && of("aaaa").map_level.is_none());
        // what the game recorded and how the play was judged stay
        assert!(of("aaaa").stats.as_deref().is_some_and(|h| h.contains("unstable_rate")));
        assert!(of("bbbb").scored.is_some());
        assert_eq!(judge_remaining(&conn, 5, "new").unwrap(), 1);
        assert!(skill_stats_blocks(&conn, 5, "old").unwrap().is_empty());
        assert!(levels(&conn, 5).unwrap().is_none());
        let left = |table: &str| conn.query_row(&format!("SELECT group_concat(stamp) FROM {table}"), [], |r| r.get::<_, Option<String>>(0)).unwrap();
        assert_eq!((left("map_summaries").as_deref(), left("trainer_maps").as_deref()), (Some("new"), Some("new")));
        // a second time there is nothing left to clear
        assert_eq!(forget_other_models(&conn, "new").unwrap(), 0);
    }

    #[test]
    fn plays_are_added_once_and_never_removed() {
        let dir = temp("sync");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        let both = [
            score("aaaa", 100, Some("m1")),
            score("bbbb", 200, Some("m1")),
        ];
        assert_eq!(sync_plays(&mut conn, 5, 5, &both, None, 1000).unwrap(), 2);
        assert_eq!(sync_plays(&mut conn, 5, 5, &both, None, 1001).unwrap(), 0);
        // lazer no longer lists the first play
        assert_eq!(
            sync_plays(&mut conn, 5, 5, &both[1..], None, 1002).unwrap(),
            0
        );
        let s = summary(&conn, 5, 0).unwrap();
        assert_eq!((s.total, s.gone_from_lazer), (2, 1));
        let list = plays(&conn, 5).unwrap();
        assert_eq!(list[0].replay_hash, "bbbb"); // newest first
        assert!(list[0].in_lazer);
        assert!(!list[1].in_lazer);
        assert_eq!(list[1].title.as_deref(), Some("Title"));
        assert_eq!(play_map(&conn, "aaaa").unwrap(), Some(Some("m1".to_string())));
        assert_eq!(play_map(&conn, "zzzz").unwrap(), None);
        // judging: both wait, newest first; a stored result takes a play off the list
        assert_eq!(judge_remaining(&conn, 5, "s1").unwrap(), 2);
        assert_eq!(to_judge(&conn, 5, "s1", 10).unwrap()[0].0, "bbbb");
        save_judged(&conn, "bbbb", "s1", true, r#"{"unstable_rate":90.5}"#, Some(r#"{"map_key":["m","NM",""],"boards":{}}"#), None, 7).unwrap();
        assert_eq!(judge_remaining(&conn, 5, "s1").unwrap(), 1);
        assert_eq!(plays(&conn, 5).unwrap()[0].stats.as_deref(), Some(r#"{"unstable_rate":90.5}"#));
        // pp: both wait; a number or a reason takes a play off the list; a newer formula starts again
        assert_eq!(pp_remaining(&conn, 5, "2026.1117.0").unwrap(), 2);
        assert_eq!(to_pp(&conn, 5, "2026.1117.0", 10).unwrap()[0].replay_hash, "bbbb");
        save_pp(&conn, "bbbb", "2026.1117.0", Some(123.456), None, Some(5.5), 7).unwrap();
        save_pp(&conn, "aaaa", "2026.1117.0", None, Some("failed"), None, 7).unwrap();
        assert_eq!(pp_remaining(&conn, 5, "2026.1117.0").unwrap(), 0);
        let with_pp = plays(&conn, 5).unwrap();
        assert_eq!((with_pp[0].pp, with_pp[0].pp_why.clone()), (Some(123.456), None));
        assert_eq!((with_pp[1].pp, with_pp[1].pp_why.as_deref()), (None, Some("failed")));
        assert_eq!(pp_remaining(&conn, 5, "2027.101.0").unwrap(), 2);
        // a core with a newer output format judges everything again
        assert_eq!(judge_remaining(&conn, 5, "s2").unwrap(), 2);
        save_judged(&conn, "bbbb", "s2", false, "{}", None, None, 8).unwrap();
        assert_eq!(judge_remaining(&conn, 5, "s2").unwrap(), 1);
        // it comes back if lazer lists it again
        sync_plays(&mut conn, 5, 5, &both, None, 1003).unwrap();
        assert_eq!(summary(&conn, 5, 0).unwrap().gone_from_lazer, 0);
    }

    #[test]
    fn stable_plays_join_a_lazer_players_and_a_second_copy_can_be_taken_out() {
        let mut conn = open(&temp("both").join("oops.db")).unwrap();
        // the player's osu!lazer plays, then the osu!stable ones filed under the same player
        sync_plays(&mut conn, 7, 7, &[score("lazer-a", 100, Some("m1"))], None, 1).unwrap();
        assert_eq!(sync_plays(&mut conn, 7, FROM_STABLE, &[score("stable-a", 50, Some("m1")), score("stable-b", 60, Some("m2"))], None, 1).unwrap(), 2);
        assert_eq!(summary(&conn, 7, 0).unwrap().total, 3);
        // a later look at lazer alone leaves the stable plays as they are, and the other way round
        sync_plays(&mut conn, 7, 7, &[score("lazer-a", 100, Some("m1"))], None, 2).unwrap();
        sync_plays(&mut conn, 7, FROM_STABLE, &[score("stable-a", 50, Some("m1")), score("stable-b", 60, Some("m2"))], None, 2).unwrap();
        assert_eq!(summary(&conn, 7, 0).unwrap().total, 3);
        // stable-b turns out to be a play lazer has too: it goes, with what was worked out for it
        save_judged(&conn, "stable-b", "s1", true, r#"{"judged":true}"#, None, None, 3).unwrap();
        save_judged(&conn, "stable-a", "s1", true, r#"{"judged":true}"#, None, None, 3).unwrap();
        assert_eq!(forget_plays(&mut conn, &["stable-b".to_string(), "never-seen".to_string()]).unwrap(), 1);
        assert_eq!(forget_plays(&mut conn, &[]).unwrap(), 0);
        // stable-a is then found in lazer as the very same file: it becomes lazer's play, and stays listed
        // when stable's reading no longer brings it
        sync_plays(&mut conn, 7, 7, &[score("lazer-a", 100, Some("m1")), score("stable-a", 50, Some("m1"))], None, 4).unwrap();
        sync_plays(&mut conn, 7, FROM_STABLE, &[], None, 4).unwrap();
        assert_eq!(summary(&conn, 7, 0).unwrap().gone_from_lazer, 0);
        assert_eq!(summary(&conn, 7, 0).unwrap().total, 2);
        let judged: i64 = conn.query_row("SELECT count(*) FROM judged", [], |r| r.get(0)).unwrap();
        assert_eq!(judged, 1);
        let left: Vec<String> = conn.prepare("SELECT replay_hash FROM plays ORDER BY date").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(left, ["stable-a", "lazer-a"]);
    }

    #[test]
    fn a_new_database_opened_from_many_places_at_once_is_prepared_once() {
        // The app's screens ask several things at the moment it starts, each opening the database. On a
        // first start every one of them finds it empty and sets it up: without a guard the slower ones
        // fail with "table ... already exists" (a tester's first start on Linux, 2026-12-11).
        for round in 0..20 {
            let path = temp(&format!("race-{round}")).join("oops.db");
            let threads: Vec<_> = (0..8)
                .map(|_| {
                    let path = path.clone();
                    std::thread::spawn(move || open(&path).map(|_| ()))
                })
                .collect();
            for t in threads {
                assert_eq!(t.join().unwrap(), Ok(()));
            }
            let conn = open(&path).unwrap();
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(version, SCHEMA_VERSION);
        }
    }

    #[test]
    fn a_database_left_between_versions_repairs_itself() {
        // What the tester's database looked like: every table of the current format, a play in it, and the
        // version number written back to an older one. Whatever older number it carries, opening it works,
        // ends at the current version, and keeps what was in it.
        for left_at in 0..SCHEMA_VERSION {
            let path = temp(&format!("stuck-{left_at}")).join("oops.db");
            {
                let mut conn = open(&path).unwrap();
                sync_plays(&mut conn, 7, 7, &[score("kept", 100, Some("m1"))], None, 1).unwrap();
                save_judged(&conn, "kept", "s1", true, r#"{"judged":true}"#, None, None, 3).unwrap();
                if left_at == 4 {
                    // exactly as it happened: the slower opener made the old tables of format 4 again
                    conn.execute_batch("CREATE TABLE map_scores (x); CREATE TABLE play_scores (replay_hash TEXT); CREATE TABLE level_history (x); CREATE TABLE levels_now (x);").unwrap();
                }
                conn.execute_batch(&format!("PRAGMA user_version = {left_at};")).unwrap();
            }
            let conn = open(&path).unwrap_or_else(|e| panic!("left at {left_at}: {e}"));
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(version, SCHEMA_VERSION, "left at {left_at}");
            assert_eq!(summary(&conn, 7, 0).unwrap().total, 1, "left at {left_at}");
            let judged: i64 = conn.query_row("SELECT count(*) FROM judged WHERE replay_hash = 'kept'", [], |r| r.get(0)).unwrap();
            assert_eq!(judged, 1, "left at {left_at}");
            let old: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE name IN ('map_scores', 'play_scores', 'level_history', 'levels_now')", [], |r| r.get(0)).unwrap();
            assert_eq!(old, 0, "left at {left_at}");
            // and it is as usable as any other: a second opening changes nothing
            drop(conn);
            open(&path).unwrap();
        }
        // an error that is not "already there" is still an error
        let path = temp("stuck-other").join("oops.db");
        std::fs::write(&path, b"this is not a database at all, just some text that is long enough").unwrap();
        assert!(open(&path).is_err());
    }

    #[test]
    fn another_users_sync_does_not_mark_this_users_plays() {
        let dir = temp("users");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        sync_plays(&mut conn, 5, 5, &[score("aaaa", 100, None)], None, 1000).unwrap();
        sync_plays(
            &mut conn,
            5,
            1,
            &[score("cccc", 150, None)],
            Some(SIGNED_OUT),
            1001,
        )
        .unwrap();
        let list = plays(&conn, 5).unwrap();
        assert!(list.iter().all(|p| p.in_lazer));
        assert_eq!(list[0].off_boards.as_deref(), Some(SIGNED_OUT));
        assert_eq!(list[1].off_boards, None);
    }

    #[test]
    fn each_chosen_player_sees_only_their_own_plays() {
        let dir = temp("owners");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        sync_plays(&mut conn, 5, 5, &[score("aaaa", 100, None)], None, 1000).unwrap();
        sync_plays(&mut conn, 9, 9, &[score("dddd", 100, None)], None, 1001).unwrap();
        assert_eq!(plays(&conn, 5).unwrap().len(), 1);
        assert_eq!(plays(&conn, 9).unwrap()[0].replay_hash, "dddd");
        assert!(plays(&conn, 5).unwrap()[0].in_lazer);
        assert_eq!(summary(&conn, 9, 0).unwrap().total, 1);
    }

    #[test]
    fn a_map_keeps_its_details_when_a_later_score_has_none() {
        let dir = temp("maps");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        sync_plays(
            &mut conn,
            5,
            5,
            &[score("aaaa", 100, Some("m1"))],
            None,
            1000,
        )
        .unwrap();
        let mut bare = score("bbbb", 200, Some("m1"));
        bare.title = None;
        bare.artist = None;
        sync_plays(
            &mut conn,
            5,
            5,
            &[score("aaaa", 100, Some("m1")), bare],
            None,
            1001,
        )
        .unwrap();
        assert!(
            plays(&conn, 5)
                .unwrap()
                .iter()
                .all(|p| p.title.as_deref() == Some("Title"))
        );
    }

    #[test]
    fn files_are_copied_and_missing_ones_are_marked() {
        let dir = temp("archive");
        let (osu, archive) = (dir.join("osu"), dir.join("archive"));
        let put = |hash: &str, text: &str| {
            let p = osu.join(store_path(hash));
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        };
        put("aaaa", "replay a");
        put("m1m1", "map one");
        put("bbbb", "replay b"); // its map m2m2 is missing from lazer
        let mut conn = open(&dir.join("oops.db")).unwrap();
        let scores = [
            score("aaaa", 100, Some("m1m1")),
            score("bbbb", 200, Some("m2m2")),
            score("cccc", 300, None),
        ];
        sync_plays(&mut conn, 5, 5, &scores, None, 1000).unwrap();
        assert_eq!(summary(&conn, 5, 0).unwrap().to_archive, 3);

        let step = archive_step(&mut conn, 5, &osu, &archive, 2).unwrap();
        assert_eq!(
            step,
            ArchiveProgress {
                done_now: 2,
                remaining: 1
            }
        );
        let step = archive_step(&mut conn, 5, &osu, &archive, 2).unwrap();
        assert_eq!(
            step,
            ArchiveProgress {
                done_now: 1,
                remaining: 0
            }
        );
        assert_eq!(
            archive_step(&mut conn, 5, &osu, &archive, 2)
                .unwrap()
                .done_now,
            0
        );

        assert_eq!(
            fs::read_to_string(archive.join(store_path("aaaa"))).unwrap(),
            "replay a"
        );
        assert_eq!(
            fs::read_to_string(archive.join(store_path("m1m1"))).unwrap(),
            "map one"
        );
        let list = plays(&conn, 5).unwrap();
        let by = |h: &str| list.iter().find(|p| p.replay_hash == h).unwrap();
        assert_eq!((by("aaaa").archived, by("aaaa").map_archived), (1, Some(1)));
        assert_eq!(
            (by("bbbb").archived, by("bbbb").map_archived),
            (1, Some(-1))
        );
        assert_eq!(by("cccc").archived, -1); // its replay was never in the folder

        // the osu! folder is untouched, and deleting from it loses nothing
        assert_eq!(
            fs::read_to_string(osu.join(store_path("aaaa"))).unwrap(),
            "replay a"
        );
        fs::remove_dir_all(&osu).unwrap();
        sync_plays(&mut conn, 5, 5, &[], None, 2000).unwrap();
        assert_eq!(plays(&conn, 5).unwrap().len(), 3);
        assert_eq!(
            fs::read_to_string(archive.join(store_path("aaaa"))).unwrap(),
            "replay a"
        );
    }

    #[test]
    fn a_database_from_the_first_version_is_upgraded_and_keeps_its_plays() {
        let dir = temp("upgrade");
        let path = dir.join("oops.db");
        {
            let old = Connection::open(&path).unwrap();
            old.execute_batch(SCHEMA_V1).unwrap();
            old.execute_batch(
                "INSERT INTO maps (map_hash, title, archived) VALUES ('m1', 'Old Title', 1);
                 INSERT INTO plays (replay_hash, user_id, owner_id, date, map_hash, first_seen, last_seen, archived)
                 VALUES ('r1', 5, 5, 100, 'm1', 1, 1, 1);",
            )
            .unwrap();
        }
        let mut conn = open(&path).unwrap();
        let before = plays(&conn, 5).unwrap();
        assert_eq!(before.len(), 1);
        assert_eq!(before[0].title.as_deref(), Some("Old Title"));
        assert_eq!((before[0].archived, before[0].map_archived), (1, Some(1)));
        assert_eq!(before[0].map_status, None, "not known until the next sync");
        // the next sync fills the status in, and a later change replaces it
        let mut s = score("r1", 100, Some("m1"));
        s.map_status = Some(4);
        sync_plays(&mut conn, 5, 5, &[s], None, 2).unwrap();
        assert_eq!(plays(&conn, 5).unwrap()[0].map_status, Some(4));
        let mut s = score("r1", 100, Some("m1"));
        s.map_status = Some(1);
        sync_plays(&mut conn, 5, 5, &[s], None, 3).unwrap();
        assert_eq!(plays(&conn, 5).unwrap()[0].map_status, Some(1));
        drop(conn);
        drop(open(&path).unwrap()); // opening again changes nothing
    }

    #[test]
    fn the_models_results_are_kept_under_the_cores_stamp() {
        let dir = temp("results");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        // three plays: two on map m1, one signed out on m2
        let a = score("aaaa", 100, Some("m1"));
        let b = score("bbbb", 200, Some("m1"));
        let c = score("cccc", 300, Some("m2"));
        sync_plays(&mut conn, 5, 5, &[a, b], None, 1).unwrap();
        sync_plays(&mut conn, 5, 1, &[c], Some("signed_out"), 1).unwrap();
        let valued = r#"{"map_key":["m1","NM",""],"boards":{"aim":{"value":500.0,"counts":true}}}"#;
        save_judged(&conn, "aaaa", "s1", true, r#"{"judged":true}"#, Some(valued), Some(r#"{"v":3}"#), 2).unwrap();
        save_judged(&conn, "bbbb", "s1", false, r#"{"judged":false,"reasons":["map_gone"]}"#, None, None, 2).unwrap();
        save_judged(&conn, "cccc", "s1", true, r#"{"judged":true}"#, Some(valued), None, 2).unwrap();
        // the skill-stats blocks: only the plays that have one, only from this core
        assert_eq!(skill_stats_blocks(&conn, 5, "s1").unwrap(), vec![("aaaa".to_string(), r#"{"v":3}"#.to_string())]);
        assert!(skill_stats_blocks(&conn, 5, "s2").unwrap().is_empty());
        // only plays that were valued go into levels, oldest first, with the two facts the app adds
        let inputs = level_inputs(&conn, 5, "s1").unwrap();
        assert_eq!(inputs.iter().map(|p| p.replay_hash.as_str()).collect::<Vec<_>>(), vec!["aaaa", "cccc"]);
        assert_eq!((inputs[0].signed_in, inputs[1].signed_in), (true, false));
        assert_eq!(inputs[0].scored, valued);
        // another core's stamp sees none of them
        assert!(level_inputs(&conn, 5, "s2").unwrap().is_empty());
        // the list of plays carries the values too
        assert_eq!(plays(&conn, 5).unwrap().iter().filter(|p| p.scored.is_some()).count(), 2);
        // and, once the map's summary is kept, the map's level under the play's mods: only from the core that valued the play
        assert!(plays(&conn, 5).unwrap().iter().all(|p| p.map_level.is_none()));
        save_map_summary(&conn, r#"["m1","HDDT",""]"#, "m1", "s1", r#"{"map_level":{"aim":900}}"#, 3).unwrap();
        assert!(plays(&conn, 5).unwrap().iter().all(|p| p.map_level.is_none()));
        save_map_summary(&conn, r#"["m1","NM",""]"#, "m1", "s1", r#"{"map_level":{"aim":700.5},"map_level_low_confidence":{"aim":true}}"#, 3).unwrap();
        let listed = plays(&conn, 5).unwrap();
        let of = |h: &str| listed.iter().find(|p| p.replay_hash == h).unwrap();
        assert_eq!(of("aaaa").map_level.as_deref(), Some(r#"{"aim":700.5}"#));
        assert_eq!(of("aaaa").map_level_low_confidence.as_deref(), Some(r#"{"aim":true}"#));
        assert_eq!(of("cccc").map_level.as_deref(), Some(r#"{"aim":700.5}"#));
        assert!(of("bbbb").map_level.is_none());
        save_map_summary(&conn, r#"["m1","NM",""]"#, "m1", "s2", r#"{"map_level":{"aim":1.0}}"#, 4).unwrap();
        assert!(plays(&conn, 5).unwrap().iter().all(|p| p.map_level.is_none()));
        // map summaries: kept per key, replaced by a newer one, found by map
        save_map_summary(&conn, r#"["m1","NM",""]"#, "m1", "s1", r#"{"map_level":{"aim":700}}"#, 3).unwrap();
        save_map_summary(&conn, r#"["m1","HDDT",""]"#, "m1", "s1", r#"{"map_level":{"aim":900}}"#, 3).unwrap();
        save_map_summary(&conn, r#"["m1","NM",""]"#, "m1", "s1", r#"{"map_level":{"aim":701}}"#, 4).unwrap();
        let found = map_summaries(&conn, "m1", "s1").unwrap();
        assert_eq!(found.len(), 2);
        assert!(found.iter().any(|(_, s)| s.contains("701")));
        assert!(map_summaries(&conn, "m1", "s2").unwrap().is_empty());
        // levels: one stored result per player, replaced whole
        assert!(levels(&conn, 5).unwrap().is_none());
        save_levels(&conn, 5, "s1", 2, r#"{"boards":{}}"#, 5).unwrap();
        save_levels(&conn, 5, "s1", 3, r#"{"boards":{"aim":{"level":512.5}}}"#, 6).unwrap();
        let (stamp, n, result, at) = levels(&conn, 5).unwrap().unwrap();
        assert_eq!((stamp.as_str(), n, at), ("s1", 3, 6));
        assert!(result.contains("512.5"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_database_from_a_newer_version_is_refused() {
        let dir = temp("newer");
        let path = dir.join("oops.db");
        drop(open(&path).unwrap());
        Connection::open(&path)
            .unwrap()
            .execute_batch("PRAGMA user_version = 99")
            .unwrap();
        assert!(open(&path).is_err());
    }

    #[test]
    fn the_real_database_loads_in_full() {
        let Some(data) = std::env::var_os("OOPS_TEST_DATA").map(PathBuf::from) else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let realm = data.join("client.realm");
        let scores = oops_lazer_reader::scores(&realm, 4049894, None).unwrap();
        let signed_out = oops_lazer_reader::scores(&realm, 1, None).unwrap();
        let dir = temp("real");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        assert_eq!(
            sync_plays(&mut conn, 4049894, 4049894, &scores, None, 1000).unwrap(),
            3680
        );
        assert_eq!(
            sync_plays(&mut conn, 4049894, 1, &signed_out, Some(SIGNED_OUT), 1000).unwrap(),
            17
        );
        assert_eq!(
            sync_plays(&mut conn, 4049894, 4049894, &scores, None, 1001).unwrap(),
            0
        );
        let list = plays(&conn, 4049894).unwrap();
        assert_eq!(list.len(), 3697);
        assert!(list.windows(2).all(|w| w[0].date >= w[1].date));
        assert_eq!(list.iter().filter(|p| p.off_boards.is_some()).count(), 17);
        let mut by_status = std::collections::BTreeMap::new();
        for p in &list {
            *by_status.entry(p.map_status).or_insert(0) += 1;
        }
        eprintln!("map status of the real plays: {by_status:?}");
        assert!(by_status.get(&Some(1)).copied().unwrap_or(0) > 1000, "most plays are on ranked maps");
        // the 12 picked plays have files in the test data; archive those
        let archive = dir.join("archive");
        let mut left = 3697;
        while left > 0 {
            left = archive_step(&mut conn, 4049894, &data, &archive, 500)
                .unwrap()
                .remaining;
        }
        let kept = plays(&conn, 4049894)
            .unwrap()
            .iter()
            .filter(|p| p.archived == 1)
            .count();
        assert_eq!(kept, 12);
    }

    #[test]
    fn the_trainer_keeps_the_library_and_scores_it_one_mod_at_a_time() {
        let dir = std::env::temp_dir().join(format!("oops-db-trainer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut conn = open(&dir.join("oops.db")).unwrap();
        let map = |hash: &str, status: i64| oops_lazer_reader::Beatmap {
            map_hash: hash.into(),
            map_md5: None,
            beatmap_id: Some(7),
            difficulty_name: Some("Insane".into()),
            artist: Some("a".into()),
            title: Some("t".into()),
            mapper: None,
            bpm: Some(180.0),
            length_ms: Some(90000.0),
            status: Some(status),
            stars: Some(5.1),
        };
        assert_eq!(sync_library(&mut conn, &[map("aa", 1), map("bb", 2), map("cc", 4)]).unwrap(), 3);
        // the mapper comes with the library, and a later reading that does not know it keeps it
        let by = |name: Option<&str>| oops_lazer_reader::Beatmap { mapper: name.map(str::to_string), ..map("aa", 1) };
        let mapper_of_aa = |conn: &Connection| trainer_rows(conn, "s1", &COUNTING_STATUSES).unwrap().0.into_iter().find(|m| m.map_hash == "aa").unwrap().mapper;
        assert_eq!(mapper_of_aa(&conn), None);
        sync_library(&mut conn, &[by(Some("Sotarks")), map("bb", 2), map("cc", 4)]).unwrap();
        assert_eq!(mapper_of_aa(&conn).as_deref(), Some("Sotarks"));
        sync_library(&mut conn, &[by(None), map("bb", 2), map("cc", 4)]).unwrap();
        assert_eq!(mapper_of_aa(&conn).as_deref(), Some("Sotarks"));
        let mods = vec!["".to_string(), "HD".to_string()];
        // the loved map is not scored; no mod comes before HD
        let ranked = COUNTING_STATUSES;
        assert_eq!(library_remaining(&conn, "s1", &mods, &ranked).unwrap(), (4, 4));
        // with nothing named it is ranked and approved all the same
        assert_eq!(library_remaining(&conn, "s1", &mods, &[]).unwrap(), (4, 4));
        let first = library_to_score(&conn, "s1", &mods, 3, &ranked).unwrap();
        assert_eq!(first.len(), 3);
        assert_eq!(first.iter().filter(|(_, m)| m.is_empty()).count(), 2);
        for (hash, m) in &first {
            save_trainer_map(&conn, hash, m, "s1", "{}", 5).unwrap();
        }
        assert_eq!(library_remaining(&conn, "s1", &mods, &ranked).unwrap(), (1, 4));
        assert_eq!(library_to_score(&conn, "s1", &mods, 9, &ranked).unwrap().len(), 1);
        // the player adds loved maps in Settings: the loved map joins, and it waits beside the one left
        let with_loved = [1, 2, 4];
        assert_eq!(library_remaining(&conn, "s1", &mods, &with_loved).unwrap(), (3, 6));
        let more = library_to_score(&conn, "s1", &mods, 9, &with_loved).unwrap();
        assert_eq!(more.iter().filter(|(h, _)| h == "cc").count(), 2);
        assert_eq!(trainer_rows(&conn, "s1", &with_loved).unwrap().0.len(), 3);
        // taken out again, its rating stays stored but out of sight
        save_trainer_map(&conn, "cc", "", "s1", "{}", 6).unwrap();
        let (library, maps) = trainer_rows(&conn, "s1", &ranked).unwrap();
        assert_eq!((library.len(), maps.iter().any(|(h, _, _)| h == "cc")), (2, false));
        assert_eq!(trainer_rows(&conn, "s1", &with_loved).unwrap().1.iter().filter(|(h, _, _)| h == "cc").count(), 1);
        // a new stamp means every pair again
        assert_eq!(library_remaining(&conn, "s2", &mods, &ranked).unwrap(), (4, 4));
        // a map that left lazer drops out; coming back, its scores are still there
        sync_library(&mut conn, &[map("aa", 1)]).unwrap();
        let (library, maps) = trainer_rows(&conn, "s1", &ranked).unwrap();
        assert_eq!((library.len(), maps.iter().all(|(h, _, _)| h == "aa")), (1, true));
        log_suggested(&conn, 1, &[("aa".into(), "HD".into())], 100).unwrap();
        assert_eq!(suggested_since(&conn, 1, 50).unwrap(), vec!["aa".to_string()]);
        assert!(suggested_since(&conn, 1, 150).unwrap().is_empty());
        assert!(suggested_since(&conn, 2, 0).unwrap().is_empty());
    }
}
