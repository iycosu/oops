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
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

/// Bumped with every change to the tables. Older databases are upgraded in
/// `migrate`, step by step, and never recreated.
const SCHEMA_VERSION: i64 = 6;

/// Why a play is scored but kept off the boards and levels, when it is known
/// at import. More reasons (loved maps, mods, rates) are added by the scoring.
pub const SIGNED_OUT: &str = "signed_out";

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
    let conn = Connection::open(path).map_err(|e| format!("can't open {}: {e}", path.display()))?;
    migrate(&conn).map_err(|e| format!("can't prepare {}: {e}", path.display()))?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > SCHEMA_VERSION {
        return Err(rusqlite::Error::InvalidParameterName(
            "this database was made by a newer version of oO!ps".to_string(),
        ));
    }
    if version < 1 {
        conn.execute_batch(SCHEMA_V1)?;
    }
    if version < 2 {
        // The map's status on the osu! website (ranked, loved, ...), as lazer's
        // own number. The scoring needs it to decide whether a play counts.
        // It can change over time, so each sync stores the latest.
        conn.execute_batch(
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
        conn.execute_batch(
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
        conn.execute_batch(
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
        conn.execute_batch(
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
        conn.execute_batch(
            "BEGIN;
             DELETE FROM pp WHERE why = 'mod';
             PRAGMA user_version = 6;
             COMMIT;",
        )?;
    }
    Ok(())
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
    /// pp by osu!'s published formula, once worked out; None also when there is no number for the play
    pub pp: Option<f64>,
    /// why there is no pp: failed, mod, map, map_gone, score. None while not worked out yet, or when there is a number.
    pub pp_why: Option<String>,
}

/// Every play of the chosen player, newest first.
pub fn plays(conn: &Connection, owner_id: i64) -> Result<Vec<PlayRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.user_id, p.online_id, p.date, p.rank, p.accuracy, p.max_combo, p.mods,
                    p.statistics, p.off_boards, p.in_lazer, p.archived, p.map_hash,
                    m.beatmap_id, m.artist, m.title, m.difficulty_name, m.bpm, m.length_ms, m.ar, m.cs, m.od,
                    m.archived, m.status, j.header, pp.pp, pp.why
             FROM plays p LEFT JOIN maps m ON m.map_hash = p.map_hash
                          LEFT JOIN judged j ON j.replay_hash = p.replay_hash
                          LEFT JOIN pp ON pp.replay_hash = p.replay_hash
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

/// Plays of the chosen player not yet judged by a core of this output
/// format, newest first: (replay hash, beatmap hash if known).
pub fn to_judge(
    conn: &Connection,
    owner_id: i64,
    core_format: i64,
    limit: i64,
) -> Result<Vec<(String, Option<String>)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.map_hash FROM plays p
             LEFT JOIN judged j ON j.replay_hash = p.replay_hash AND j.core_format = ?2
             WHERE p.owner_id = ?1 AND j.replay_hash IS NULL
             ORDER BY p.date DESC, p.replay_hash LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, core_format, limit], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// How many of the chosen player's plays still wait to be judged.
pub fn judge_remaining(conn: &Connection, owner_id: i64, core_format: i64) -> Result<i64, String> {
    conn.query_row(
        "SELECT count(*) FROM plays p
         LEFT JOIN judged j ON j.replay_hash = p.replay_hash AND j.core_format = ?2
         WHERE p.owner_id = ?1 AND j.replay_hash IS NULL",
        params![owner_id, core_format],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Store what judging one play gave. A newer result replaces an older one.
pub fn save_judged(
    conn: &Connection,
    replay_hash: &str,
    core_format: i64,
    judged: bool,
    header_json: &str,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO judged (replay_hash, core_format, judged, header, at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(replay_hash) DO UPDATE SET
           core_format = excluded.core_format, judged = excluded.judged, header = excluded.header, at = excluded.at",
        params![replay_hash, core_format, judged as i64, header_json, now],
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

/// One beatmap as played: its file hash, the mods that change it (the
/// model's spelling) and the settings of those mods the model reads.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MapKey {
    pub map_hash: String,
    pub mods: String,
    pub settings: String,
}

/// The maps (with mods) the player's judged plays were made on that this
/// model release hasn't scored yet, most recently played first.
///
/// A play's mods and settings come from its stored judging header, so a
/// play has to be judged before its map can be scored.
pub fn maps_to_score(
    conn: &Connection,
    owner_id: i64,
    model: &str,
    core_format: i64,
    limit: i64,
) -> Result<Vec<MapKey>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.map_hash, json_extract(j.header, '$.key_mods') AS mods,
                    coalesce(json_extract(j.header, '$.key_settings'), '') AS settings,
                    max(p.date) AS last
             FROM plays p JOIN judged j ON j.replay_hash = p.replay_hash AND j.judged = 1
             WHERE p.owner_id = ?1 AND p.map_hash IS NOT NULL AND mods IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM map_scores m
                               WHERE m.map_hash = p.map_hash AND m.mods = mods AND m.settings = settings
                                 AND m.model = ?2 AND m.core_format = ?3)
             GROUP BY p.map_hash, mods, settings
             ORDER BY last DESC, p.map_hash LIMIT ?4",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, model, core_format, limit], |r| {
            Ok(MapKey {
                map_hash: r.get(0)?,
                mods: r.get(1)?,
                settings: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Store what scoring one map gave. `entry_file` is where the full entry was
/// written (inside the app's data folder); `None` with a `problem` when the
/// map couldn't be scored, so it isn't tried again every time.
#[allow(clippy::too_many_arguments)]
pub fn save_map_score(
    conn: &Connection,
    key: &MapKey,
    model: &str,
    core_format: i64,
    levels_json: &str,
    entry_file: Option<&str>,
    problem: Option<&str>,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO map_scores (map_hash, mods, settings, model, core_format, levels, entry_file, problem, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(map_hash, mods, settings, model) DO UPDATE SET
           core_format = excluded.core_format, levels = excluded.levels,
           entry_file = excluded.entry_file, problem = excluded.problem, at = excluded.at",
        params![key.map_hash, key.mods, key.settings, model, core_format, levels_json, entry_file, problem, now],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// A map's stored score: its level on each board (JSON) and where its full entry is.
pub fn map_score(conn: &Connection, key: &MapKey, model: &str) -> Result<Option<(String, Option<String>)>, String> {
    conn.query_row(
        "SELECT levels, entry_file FROM map_scores WHERE map_hash = ?1 AND mods = ?2 AND settings = ?3 AND model = ?4",
        params![key.map_hash, key.mods, key.settings, model],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// A play waiting for its board values, with the map entry to score it against.
#[derive(Debug, Serialize, PartialEq)]
pub struct PlayToScore {
    pub replay_hash: String,
    pub key: MapKey,
    pub entry_file: String,
}

/// The player's judged plays whose map is scored but which have no values
/// from this model release yet, newest first.
pub fn plays_to_score(
    conn: &Connection,
    owner_id: i64,
    model: &str,
    core_format: i64,
    limit: i64,
) -> Result<Vec<PlayToScore>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.map_hash, m.mods, m.settings, m.entry_file
             FROM plays p
             JOIN judged j ON j.replay_hash = p.replay_hash AND j.judged = 1
             JOIN map_scores m ON m.map_hash = p.map_hash
                              AND m.mods = json_extract(j.header, '$.key_mods')
                              AND m.settings = coalesce(json_extract(j.header, '$.key_settings'), '')
                              AND m.model = ?2 AND m.core_format = ?3 AND m.entry_file IS NOT NULL
             LEFT JOIN play_scores s ON s.replay_hash = p.replay_hash AND s.model = ?2 AND s.core_format = ?3
             WHERE p.owner_id = ?1 AND s.replay_hash IS NULL
             ORDER BY p.date DESC, p.replay_hash LIMIT ?4",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, model, core_format, limit], |r| {
            Ok(PlayToScore {
                replay_hash: r.get(0)?,
                key: MapKey {
                    map_hash: r.get(1)?,
                    mods: r.get(2)?,
                    settings: r.get(3)?,
                },
                entry_file: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Store one play's values on the boards. A newer result replaces an older one.
#[allow(clippy::too_many_arguments)]
pub fn save_play_score(
    conn: &Connection,
    replay_hash: &str,
    key: &MapKey,
    model: &str,
    core_format: i64,
    reasons_json: &str,
    boards_json: &str,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO play_scores (replay_hash, model, core_format, mods, settings, reasons, boards, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(replay_hash, model) DO UPDATE SET
           core_format = excluded.core_format, mods = excluded.mods, settings = excluded.settings,
           reasons = excluded.reasons, boards = excluded.boards, at = excluded.at",
        params![replay_hash, model, core_format, key.mods, key.settings, reasons_json, boards_json, now],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// How much of the scoring is still to do for a player: maps, then plays.
#[derive(Debug, Serialize, PartialEq)]
pub struct ScoreWaiting {
    pub maps: i64,
    pub plays: i64,
}

pub fn score_waiting(conn: &Connection, owner_id: i64, model: &str, core_format: i64) -> Result<ScoreWaiting, String> {
    Ok(ScoreWaiting {
        maps: maps_to_score(conn, owner_id, model, core_format, -1)?.len() as i64,
        plays: plays_to_score(conn, owner_id, model, core_format, -1)?.len() as i64,
    })
}

/// One scored play as the levels call needs it: the stored result, plus what
/// the app knows now about the play (the map's online status, signed in or not).
/// Those two facts are passed fresh each time and never stored with the score,
/// because they can change.
#[derive(Debug, Serialize, PartialEq)]
pub struct ScoredPlay {
    pub replay_hash: String,
    pub date: i64,
    pub key: MapKey,
    /// JSON list
    pub reasons: String,
    /// JSON
    pub boards: String,
    pub map_status: Option<i64>,
    pub signed_in: bool,
}

/// Every scored play of the player under this model release, in the order played.
pub fn scored_plays(conn: &Connection, owner_id: i64, model: &str) -> Result<Vec<ScoredPlay>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.replay_hash, p.date, p.map_hash, s.mods, s.settings, s.reasons, s.boards, m.status, p.off_boards
             FROM play_scores s JOIN plays p ON p.replay_hash = s.replay_hash
             LEFT JOIN maps m ON m.map_hash = p.map_hash
             WHERE p.owner_id = ?1 AND s.model = ?2
             ORDER BY p.date, p.replay_hash",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, model], |r| {
            Ok(ScoredPlay {
                replay_hash: r.get(0)?,
                date: r.get(1)?,
                key: MapKey {
                    map_hash: r.get(2)?,
                    mods: r.get(3)?,
                    settings: r.get(4)?,
                },
                reasons: r.get(5)?,
                boards: r.get(6)?,
                map_status: r.get(7)?,
                signed_in: r.get::<_, Option<String>>(8)?.as_deref() != Some(SIGNED_OUT),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// A board's level now.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LevelNow {
    pub board: String,
    pub level: Option<f64>,
    pub counted: i64,
    pub enough: bool,
}

/// A board's level after one counted play.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LevelPoint {
    pub board: String,
    pub replay_hash: String,
    pub date: i64,
    pub level: f64,
}

/// Replace the player's levels under this model release with a fresh answer
/// from the levels call: the level on each board now, and after every counted
/// play. Levels depend on the order of every play, so they are never patched,
/// always replaced whole. `history` must be in play order within each board.
pub fn replace_levels(
    conn: &mut Connection,
    owner_id: i64,
    model: &str,
    now_levels: &[LevelNow],
    history: &[LevelPoint],
    now: i64,
) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM level_history WHERE owner_id = ?1 AND model = ?2", params![owner_id, model])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM levels_now WHERE owner_id = ?1 AND model = ?2", params![owner_id, model])
        .map_err(|e| e.to_string())?;
    {
        let mut put_now = tx
            .prepare("INSERT INTO levels_now (owner_id, model, board, level, counted, enough, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
            .map_err(|e| e.to_string())?;
        for l in now_levels {
            put_now
                .execute(params![owner_id, model, l.board, l.level, l.counted, l.enough as i64, now])
                .map_err(|e| e.to_string())?;
        }
        let mut put_point = tx
            .prepare("INSERT INTO level_history (owner_id, model, board, seq, replay_hash, date, level) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
            .map_err(|e| e.to_string())?;
        let mut seq: std::collections::HashMap<&str, i64> = std::collections::HashMap::new();
        for h in history {
            let n = seq.entry(h.board.as_str()).or_insert(0);
            put_point
                .execute(params![owner_id, model, h.board, *n, h.replay_hash, h.date, h.level])
                .map_err(|e| e.to_string())?;
            *n += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

/// The player's level on each board now.
pub fn levels_now(conn: &Connection, owner_id: i64, model: &str) -> Result<Vec<LevelNow>, String> {
    let mut stmt = conn
        .prepare("SELECT board, level, counted, enough FROM levels_now WHERE owner_id = ?1 AND model = ?2 ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, model], |r| {
            Ok(LevelNow {
                board: r.get(0)?,
                level: r.get(1)?,
                counted: r.get(2)?,
                enough: r.get::<_, i64>(3)? != 0,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// One board's level after every counted play, in the order played: what a
/// progress graph draws.
pub fn level_history(conn: &Connection, owner_id: i64, model: &str, board: &str) -> Result<Vec<LevelPoint>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT board, replay_hash, date, level FROM level_history
             WHERE owner_id = ?1 AND model = ?2 AND board = ?3 ORDER BY seq",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![owner_id, model, board], |r| {
            Ok(LevelPoint {
                board: r.get(0)?,
                replay_hash: r.get(1)?,
                date: r.get(2)?,
                level: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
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
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for (replay, map) in &todo {
        let state = keep_copy(osu_folder, archive_folder, replay)?;
        tx.execute(
            "UPDATE plays SET archived = ?1 WHERE replay_hash = ?2",
            params![state, replay],
        )
        .map_err(|e| e.to_string())?;
        if let Some(map) = map {
            let have: i64 = tx
                .query_row(
                    "SELECT archived FROM maps WHERE map_hash = ?1",
                    [map],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if have != 1 {
                let state = keep_copy(osu_folder, archive_folder, map)?;
                tx.execute(
                    "UPDATE maps SET archived = ?1 WHERE map_hash = ?2",
                    params![state, map],
                )
                .map_err(|e| e.to_string())?;
            }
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
        assert_eq!(judge_remaining(&conn, 5, 1).unwrap(), 2);
        assert_eq!(to_judge(&conn, 5, 1, 10).unwrap()[0].0, "bbbb");
        save_judged(&conn, "bbbb", 1, true, r#"{"unstable_rate":90.5}"#, 7).unwrap();
        assert_eq!(judge_remaining(&conn, 5, 1).unwrap(), 1);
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
        assert_eq!(judge_remaining(&conn, 5, 2).unwrap(), 2);
        save_judged(&conn, "bbbb", 2, false, "{}", 8).unwrap();
        assert_eq!(judge_remaining(&conn, 5, 2).unwrap(), 1);
        // it comes back if lazer lists it again
        sync_plays(&mut conn, 5, 5, &both, None, 1003).unwrap();
        assert_eq!(summary(&conn, 5, 0).unwrap().gone_from_lazer, 0);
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
    fn the_models_results_are_stored_per_release_and_levels_replaced_whole() {
        let dir = temp("results");
        let mut conn = open(&dir.join("oops.db")).unwrap();
        // three plays: two on map m1 (one with DT), one signed out on m2
        let a = score("aaaa", 100, Some("m1"));
        let b = score("bbbb", 200, Some("m1"));
        let mut c = score("cccc", 300, Some("m2"));
        c.map_status = Some(4);
        sync_plays(&mut conn, 5, 5, &[a, b], None, 1).unwrap();
        sync_plays(&mut conn, 5, 1, &[c], Some(SIGNED_OUT), 1).unwrap();
        // nothing can be scored before the plays are judged: the mods come from the judging
        assert!(maps_to_score(&conn, 5, "fit-v13", 1, 10).unwrap().is_empty());
        save_judged(&conn, "aaaa", 1, true, r#"{"key_mods":"NM","key_settings":""}"#, 2).unwrap();
        save_judged(&conn, "bbbb", 1, true, r#"{"key_mods":"HDDT","key_settings":"DT(speed_change=1.4)"}"#, 2).unwrap();
        save_judged(&conn, "cccc", 1, true, r#"{"key_mods":"NM","key_settings":""}"#, 2).unwrap();
        let maps = maps_to_score(&conn, 5, "fit-v13", 1, 10).unwrap();
        let key = |h: &str, m: &str, s: &str| MapKey { map_hash: h.into(), mods: m.into(), settings: s.into() };
        assert_eq!(maps, vec![key("m2", "NM", ""), key("m1", "HDDT", "DT(speed_change=1.4)"), key("m1", "NM", "")]);
        assert_eq!(score_waiting(&conn, 5, "fit-v13", 1).unwrap(), ScoreWaiting { maps: 3, plays: 0 });

        // score two maps; the third can't be scored
        save_map_score(&conn, &maps[0], "fit-v13", 1, r#"{"general":700}"#, Some("cache/a.json.gz"), None, 3).unwrap();
        save_map_score(&conn, &maps[2], "fit-v13", 1, r#"{"general":650}"#, Some("cache/b.json.gz"), None, 3).unwrap();
        save_map_score(&conn, &maps[1], "fit-v13", 1, "{}", None, Some("the beatmap file is gone"), 3).unwrap();
        assert!(maps_to_score(&conn, 5, "fit-v13", 1, 10).unwrap().is_empty());
        assert_eq!(map_score(&conn, &maps[0], "fit-v13").unwrap(), Some((r#"{"general":700}"#.into(), Some("cache/a.json.gz".into()))));
        // now the plays on scored maps wait, newest first; the one on the unscorable map doesn't
        let waiting = plays_to_score(&conn, 5, "fit-v13", 1, 10).unwrap();
        assert_eq!(waiting.iter().map(|p| p.replay_hash.as_str()).collect::<Vec<_>>(), ["cccc", "aaaa"]);
        assert_eq!(waiting[0].entry_file, "cache/a.json.gz");
        for p in &waiting {
            save_play_score(&conn, &p.replay_hash, &p.key, "fit-v13", 1, "[]", r#"{"general":{"value":600}}"#, 4).unwrap();
        }
        assert_eq!(score_waiting(&conn, 5, "fit-v13", 1).unwrap(), ScoreWaiting { maps: 0, plays: 0 });

        // what the levels call is handed: play order, with the app's facts as they are now
        let scored = scored_plays(&conn, 5, "fit-v13").unwrap();
        assert_eq!(scored.iter().map(|p| p.replay_hash.as_str()).collect::<Vec<_>>(), ["aaaa", "cccc"]);
        assert_eq!((scored[0].signed_in, scored[0].map_status), (true, Some(1)));
        assert_eq!((scored[1].signed_in, scored[1].map_status), (false, Some(4)));

        // levels: replaced whole each time
        let point = |board: &str, hash: &str, date: i64, level: f64| LevelPoint { board: board.into(), replay_hash: hash.into(), date, level };
        let now1 = vec![LevelNow { board: "general".into(), level: Some(600.0), counted: 1, enough: false }];
        replace_levels(&mut conn, 5, "fit-v13", &now1, &[point("general", "aaaa", 100, 600.0)], 5).unwrap();
        let now2 = vec![
            LevelNow { board: "general".into(), level: Some(612.5), counted: 2, enough: true },
            LevelNow { board: "aim".into(), level: None, counted: 0, enough: false },
        ];
        let hist2 = vec![point("general", "aaaa", 100, 600.0), point("aim", "aaaa", 100, 590.0), point("general", "cccc", 300, 612.5)];
        replace_levels(&mut conn, 5, "fit-v13", &now2, &hist2, 6).unwrap();
        assert_eq!(levels_now(&conn, 5, "fit-v13").unwrap(), now2);
        assert_eq!(level_history(&conn, 5, "fit-v13", "general").unwrap(), vec![hist2[0].clone(), hist2[2].clone()]);
        assert_eq!(level_history(&conn, 5, "fit-v13", "aim").unwrap().len(), 1);

        // a new model release starts from nothing and leaves the old one's results alone
        assert_eq!(score_waiting(&conn, 5, "fit-v14", 1).unwrap(), ScoreWaiting { maps: 3, plays: 0 });
        assert!(levels_now(&conn, 5, "fit-v14").unwrap().is_empty());
        assert_eq!(scored_plays(&conn, 5, "fit-v13").unwrap().len(), 2);
        // and so does a new output format of the core, for the same release
        assert_eq!(score_waiting(&conn, 5, "fit-v13", 2).unwrap().maps, 3);
        // another player's levels are separate
        assert!(levels_now(&conn, 6, "fit-v13").unwrap().is_empty());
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
}
