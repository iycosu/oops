//! Plays started in lazer, kept from lazer's logs before lazer deletes them.
//!
//! The logs give a start, an end and the beatmap's name as text. Here each
//! one is kept, tied to the saved play it became when there is one (by time),
//! and to its beatmap when the app can tell which it is.

use std::collections::HashMap;
use std::path::Path;

use oops_lazer_reader::attempts::{attempts_in, read_log, runtime_logs};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

/// A saved play's time is written when the play ends; allow this much either side of the attempt.
const SLACK: i64 = 10;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AttemptRow {
    pub started_at: i64,
    pub ended_at: i64,
    pub finished: bool,
    /// false while lazer's log had not shown the play's end when it was last read
    pub closed: bool,
    pub map_text: Option<String>,
    pub map_hash: Option<String>,
    /// the beatmap's number on the osu! website, when the beatmap is known and has one
    pub beatmap_id: Option<i64>,
    /// the saved play this attempt became; None for an attempt that left no replay
    pub replay_hash: Option<String>,
}

/// Read lazer's runtime logs that are new or have grown, and keep the plays
/// started in them. Returns how many attempts were added. Reads only.
///
/// A log that can't be opened now is left for next time. Attempts already
/// kept stay when lazer deletes the log they came from.
pub fn sync_attempts(conn: &mut Connection, osu_folder: &Path) -> Result<usize, String> {
    let e = |err: rusqlite::Error| format!("can't keep the plays started: {err}");
    let mut added = 0;
    // it reads before it writes, so the write lock is taken at the start: a transaction that begins by reading
    // is refused at once ("database is locked") when another part of the app is writing, where this one waits
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(e)?;
    for file in runtime_logs(osu_folder) {
        let seen: Option<(i64, i64)> = tx
            .query_row("SELECT size, changed FROM attempt_logs WHERE name = ?1", [&file.name], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(e)?;
        if seen == Some((file.size as i64, file.changed)) {
            continue;
        }
        let Some(text) = read_log(&file) else { continue };
        for a in attempts_in(&text) {
            // a play read while it was still going is filled in when its log is read again
            let known: Option<i64> = tx.query_row("SELECT closed FROM attempts WHERE started_at = ?1", [a.started_at], |r| r.get(0)).optional().map_err(e)?;
            match known {
                Some(1) => {}
                Some(_) => {
                    tx.execute(
                        "UPDATE attempts SET ended_at = ?2, finished = ?3, closed = ?4 WHERE started_at = ?1",
                        params![a.started_at, a.ended_at, a.finished, a.closed],
                    )
                    .map_err(e)?;
                }
                None => {
                    tx.execute(
                        "INSERT INTO attempts (started_at, ended_at, finished, closed, map_text) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![a.started_at, a.ended_at, a.finished, a.closed, a.map_text],
                    )
                    .map_err(e)?;
                    added += 1;
                }
            }
        }
        tx.execute(
            "INSERT INTO attempt_logs (name, size, changed) VALUES (?1, ?2, ?3)
             ON CONFLICT(name) DO UPDATE SET size = excluded.size, changed = excluded.changed",
            params![file.name, file.size as i64, file.changed],
        )
        .map_err(e)?;
    }
    tie(&tx).map_err(e)?;
    tx.commit().map_err(e)?;
    Ok(added)
}

/// Tie attempts to saved plays and to beatmaps, as far as can be told.
fn tie(conn: &Connection) -> rusqlite::Result<()> {
    // 1. The saved play an attempt became: the one whose time falls in the attempt. A play belongs to one attempt.
    let open: Vec<(i64, i64)> = conn
        .prepare("SELECT started_at, ended_at FROM attempts WHERE replay_hash IS NULL AND closed = 1 ORDER BY started_at")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (start, end) in open {
        let play: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT replay_hash, map_hash FROM plays
                 WHERE date BETWEEN ?1 AND ?2 AND replay_hash NOT IN (SELECT replay_hash FROM attempts WHERE replay_hash IS NOT NULL)
                 ORDER BY ABS(date - ?3) LIMIT 1",
                params![start, end + SLACK, end],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((replay, map)) = play {
            conn.execute("UPDATE attempts SET replay_hash = ?2, map_hash = COALESCE(?3, map_hash) WHERE started_at = ?1", params![start, replay, map])?;
        }
    }
    // 2. The same name in the log is the same beatmap: what a saved play told about one attempt goes for the others.
    //    (Only where every tied attempt of that name agrees.)
    conn.execute_batch(
        "UPDATE attempts SET map_hash = (
           SELECT MIN(b.map_hash) FROM attempts b WHERE b.map_text = attempts.map_text AND b.map_hash IS NOT NULL
         )
         WHERE map_hash IS NULL AND map_text IS NOT NULL
           AND (SELECT COUNT(DISTINCT b.map_hash) FROM attempts b WHERE b.map_text = attempts.map_text AND b.map_hash IS NOT NULL) = 1;",
    )?;
    // 3. Otherwise by name: "Artist - Title (mapper) [difficulty]" against the beatmaps the app knows. The app does not
    //    keep the mapper, so a name is taken only when exactly one known beatmap fits it.
    let texts: Vec<String> = conn
        .prepare("SELECT DISTINCT map_text FROM attempts WHERE map_hash IS NULL AND map_text IS NOT NULL")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if texts.is_empty() {
        return Ok(());
    }
    let mut by_difficulty: HashMap<String, Vec<(String, String, String)>> = HashMap::new();
    let mut known = conn.prepare(
        "SELECT map_hash, artist, title, difficulty_name FROM library WHERE in_lazer = 1 AND difficulty_name IS NOT NULL
         UNION
         SELECT map_hash, artist, title, difficulty_name FROM maps WHERE difficulty_name IS NOT NULL",
    )?;
    let rows = known.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?)))?;
    for row in rows {
        let (hash, artist, title, difficulty) = row?;
        by_difficulty.entry(difficulty).or_default().push((hash, artist.unwrap_or_default(), title.unwrap_or_default()));
    }
    for text in texts {
        // the difficulty is the [...] the name ends with; a difficulty's own name can hold brackets, so every place it
        // could start is tried
        if !text.ends_with(']') {
            continue;
        }
        let mut fits: Vec<&str> = Vec::new();
        for (open, _) in text.match_indices(" [") {
            let difficulty = &text[open + 2..text.len() - 1];
            let front = &text[..open];
            fits.extend(
                by_difficulty
                    .get(difficulty)
                    .into_iter()
                    .flatten()
                    .filter(|(_, artist, title)| front.starts_with(&format!("{artist} - {title} (")) && front.ends_with(')'))
                    .map(|(hash, _, _)| hash.as_str()),
            );
        }
        fits.sort_unstable();
        fits.dedup();
        if let [only] = fits[..] {
            conn.execute("UPDATE attempts SET map_hash = ?2 WHERE map_text = ?1 AND map_hash IS NULL", params![text, only])?;
        }
    }
    Ok(())
}

/// The plays started from `from` up to (not including) `to`, oldest first.
pub fn attempts_between(conn: &Connection, from: i64, to: i64) -> Result<Vec<AttemptRow>, String> {
    let e = |err: rusqlite::Error| format!("can't read the plays started: {err}");
    // the beatmap's number: from the beatmaps of saved plays, else from the library (an attempt is most often on a
    // map the player has no saved play on)
    conn.prepare(
        "SELECT a.started_at, a.ended_at, a.finished, a.closed, a.map_text, a.map_hash, a.replay_hash,
                COALESCE((SELECT m.beatmap_id FROM maps m WHERE m.map_hash = a.map_hash AND m.beatmap_id > 0),
                         (SELECT l.beatmap_id FROM library l WHERE l.map_hash = a.map_hash AND l.beatmap_id > 0))
         FROM attempts a WHERE a.started_at >= ?1 AND a.started_at < ?2 ORDER BY a.started_at",
    )
        .map_err(e)?
        .query_map([from, to], |r| {
            Ok(AttemptRow {
                started_at: r.get(0)?,
                ended_at: r.get(1)?,
                finished: r.get(2)?,
                closed: r.get(3)?,
                map_text: r.get(4)?,
                map_hash: r.get(5)?,
                replay_hash: r.get(6)?,
                beatmap_id: r.get(7)?,
            })
        })
        .map_err(e)?
        .collect::<rusqlite::Result<_>>()
        .map_err(e)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{open, sync_library, sync_plays};
    use oops_lazer_reader::{Beatmap, Score, store_path};
    use std::fs;

    const DAY: i64 = 20_795 * 86_400; // 2026-12-08, as the log lines below are dated

    fn line(h: i64, m: i64, s: i64, text: &str) -> String {
        format!("2026-12-08 {h:02}:{m:02}:{s:02} [verbose]: {text}\n")
    }
    fn at(h: i64, m: i64, s: i64) -> i64 {
        DAY + h * 3600 + m * 60 + s
    }
    fn play(n: u32, from: (i64, i64, i64), to: (i64, i64, i64), results: bool) -> String {
        let mut out = line(from.0, from.1, from.2, &format!("TV OsuScreenStack#1(depth:6) entered SoloPlayer#{n}"));
        if results {
            out += &line(to.0, to.1, to.2, &format!("TV OsuScreenStack#1(depth:6) suspended SoloPlayer#{n} (waiting on SoloResultsScreen#9)"));
            out += &line(to.0, to.1, to.2 + 20, &format!("TV OsuScreenStack#1(depth:5) exit from SoloPlayer#{n}"));
        } else {
            out += &line(to.0, to.1, to.2, &format!("TV OsuScreenStack#1(depth:5) exit from SoloPlayer#{n}"));
        }
        out
    }
    fn on(map: &str) -> String {
        line(9, 59, 0, &format!("Game-wide working beatmap updated to {map}"))
    }
    fn score(replay: &str, date: i64, map: &str) -> Score {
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
            map_hash: Some(map.into()),
            map_file: Some(store_path(map)),
            beatmap_in_database: true,
            beatmap_id: Some(7),
            difficulty_name: Some("Hard".into()),
            map_md5: None,
            map_status: Some(1),
            bpm: None,
            length_ms: None,
            artist: Some("Artist".into()),
            title: Some("Title".into()),
            ar: None,
            cs: None,
            od: None,
            replay_exists: None,
            map_exists: None,
            scoreable: None,
        }
    }

    #[test]
    fn plays_started_are_kept_and_tied_to_their_play_and_map() {
        let root = std::env::temp_dir().join(format!("oops-db-attempts-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let osu = root.join("osu");
        fs::create_dir_all(osu.join("logs")).unwrap();
        let mut conn = open(&root.join("oops.db")).unwrap();
        // no logs at all (or not lazer): nothing, and no error
        assert_eq!(sync_attempts(&mut conn, &root.join("nowhere")).unwrap(), 0);

        let lib = |hash: &str, artist: &str, title: &str, difficulty: &str| Beatmap {
            map_hash: hash.into(),
            artist: Some(artist.into()),
            title: Some(title.into()),
            mapper: None,
            difficulty_name: Some(difficulty.into()),
            map_md5: None,
            beatmap_id: Some(if hash == "other" { 4242 } else { 0 }),
            bpm: None,
            length_ms: None,
            status: Some(1),
            stars: None,
        };
        sync_library(&mut conn, &[lib("other", "Other", "Song (TV Size)", "Insane [1.1x]"), lib("twin1", "Twin", "Song", "Hard"), lib("twin2", "Twin", "Song", "Hard")]).unwrap();
        // one saved play, written as the first attempt ended
        sync_plays(&mut conn, 5, 5, &[score("aaaa", at(10, 4, 1), "m1"), score("old", at(8, 0, 0), "m0")], None, 1).unwrap();

        let log = osu.join("logs").join("1796724000.runtime.log");
        let first = on("Artist - Title (mapper) [Hard]")
            + &play(1, (10, 0, 0), (10, 4, 0), true)
            + &play(2, (10, 5, 0), (10, 5, 12), false)
            + &on("Other - Song (TV Size) (someone) [Insane [1.1x]]")
            + &play(3, (10, 6, 0), (10, 6, 30), false)
            + &on("Nobody - Knows (x) [Y]")
            + &play(4, (10, 7, 0), (10, 7, 5), false)
            + &on("Twin - Song (a) [Hard]")
            + &play(5, (10, 8, 0), (10, 8, 5), false);
        fs::write(&log, &first).unwrap();
        fs::write(osu.join("logs").join("1796724000.network.log"), "entered SoloPlayer#77 is not in a runtime log").unwrap();
        assert_eq!(sync_attempts(&mut conn, &osu).unwrap(), 5);
        let got = attempts_between(&conn, 0, i64::MAX).unwrap();
        let facts: Vec<_> = got.iter().map(|a| (a.started_at, a.ended_at - a.started_at, a.finished, a.map_hash.as_deref(), a.replay_hash.as_deref())).collect();
        assert_eq!(
            facts,
            [
                (at(10, 0, 0), 240, true, Some("m1"), Some("aaaa")), // the saved play, by its time
                (at(10, 5, 0), 12, false, Some("m1"), None),         // no replay; the same name as the attempt above
                (at(10, 6, 0), 30, false, Some("other"), None),      // by name, brackets inside the name and all
                (at(10, 7, 0), 5, false, None, None),                // a map the app does not know
                (at(10, 8, 0), 5, false, None, None),                // two maps fit the name: not guessed
            ]
        );
        // the map's number on the website: from the saved play's map (7), from the library (4242), none when the map is not known
        assert_eq!(got.iter().map(|a| a.beatmap_id).collect::<Vec<_>>(), [Some(7), Some(7), Some(4242), None, None]);
        // read again with nothing new: nothing added, nothing changed
        assert_eq!(sync_attempts(&mut conn, &osu).unwrap(), 0);
        assert_eq!(attempts_between(&conn, 0, i64::MAX).unwrap(), got);

        // the log grows: a play still going when it is read, then finished the next time
        let going = line(10, 9, 0, "TV OsuScreenStack#1(depth:6) entered SoloPlayer#6") + &line(10, 9, 40, "GameplayClockContainer seeking to 0");
        fs::write(&log, first.clone() + &going).unwrap();
        assert_eq!(sync_attempts(&mut conn, &osu).unwrap(), 1);
        let last = attempts_between(&conn, at(10, 9, 0), at(10, 9, 1)).unwrap();
        assert_eq!((last.len(), last[0].closed, last[0].ended_at), (1, false, at(10, 9, 40)));
        fs::write(&log, first + &going + &line(10, 11, 0, "TV OsuScreenStack#1(depth:5) exit from SoloPlayer#6")).unwrap();
        assert_eq!(sync_attempts(&mut conn, &osu).unwrap(), 0);
        let last = attempts_between(&conn, at(10, 9, 0), at(10, 9, 1)).unwrap();
        assert_eq!((last[0].closed, last[0].ended_at, last[0].map_hash.is_none()), (true, at(10, 11, 0), true));

        // lazer deletes its logs after a week: what was kept stays
        fs::remove_file(&log).unwrap();
        assert_eq!(sync_attempts(&mut conn, &osu).unwrap(), 0);
        assert_eq!(attempts_between(&conn, 0, i64::MAX).unwrap().len(), 6);
        assert_eq!(attempts_between(&conn, at(10, 5, 0), at(10, 7, 0)).unwrap().len(), 2);
        let _ = fs::remove_dir_all(&root);
    }
}
