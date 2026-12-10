//! Every time a play was started in osu!lazer, from lazer's own log files,
//! whether or not a replay was saved (iyc, 2026-12-08).
//!
//! Lazer writes a line to `logs/<start time>.runtime.log` each time a screen
//! is entered or left, and each time the selected beatmap changes. A play is
//! the time between entering and leaving the play screen. That gives a count
//! and a duration, and the beatmap's name as text; it says nothing about
//! mods, hits or how far the play got, and it can't be judged.
//!
//! Read only. Two limits the app has to live with: lazer deletes its logs
//! after about a week, so they have to be read at least that often; and the
//! wording of the log is not something lazer promises to keep, so a line
//! that is not understood is skipped and never guessed at.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

/// One time a play was started.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Attempt {
    /// unix seconds (the log's times are UTC), when the play screen was entered
    pub started_at: i64,
    /// when the play stopped: the results screen came up, or the play screen was left
    pub ended_at: i64,
    /// true when the play went on to the results screen
    pub finished: bool,
    /// false when the log stops before the play does (the game is still in it, or it closed); `ended_at` is then the log's last line
    pub closed: bool,
    /// the beatmap as lazer names it: "Artist - Title (mapper) [difficulty]"
    pub map_text: Option<String>,
}

/// Days from 1970-01-01 to a date of the ordinary calendar.
fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// A line's time ("2026-12-08 11:33:26 [verbose]: ...") and what follows the level.
fn split(line: &str) -> Option<(i64, &str)> {
    let b = line.as_bytes();
    if b.len() < 21 || b[4] != b'-' || b[7] != b'-' || b[10] != b' ' || b[13] != b':' || b[16] != b':' || b[19] != b' ' {
        return None;
    }
    let n = |from: usize, to: usize| line.get(from..to)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, s) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?, n(17, 19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || s > 60 {
        return None;
    }
    let rest = line.get(20..)?;
    let rest = rest.split_once("]: ").map(|(_, r)| r).unwrap_or(rest);
    Some((days(y, mo, d) * 86_400 + h * 3600 + mi * 60 + s, rest))
}

/// The screen a line names after `word` ("entered SoloPlayer#644" gives "SoloPlayer#644").
fn screen<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    let at = text.find(word)? + word.len();
    let rest = &text[at..];
    let end = rest.find(|c: char| c.is_whitespace()).unwrap_or(rest.len());
    let name = &rest[..end];
    name.contains('#').then_some(name)
}

/// A screen the player plays on: lazer names them "...Player" (SoloPlayer,
/// and the multiplayer and playlist ones). Watching a replay or another
/// player is not a play, and neither is the loading screen before one.
fn is_play(screen: &str) -> bool {
    let name = screen.split('#').next().unwrap_or("");
    name.ends_with("Player") && !name.contains("Replay") && !name.contains("Spectator") && !name.contains("Loader")
}

/// The plays started in one runtime log.
pub fn attempts_in(log: &str) -> Vec<Attempt> {
    let mut out: Vec<Attempt> = Vec::new();
    let mut map: Option<String> = None;
    let mut open: Option<(String, usize)> = None; // the play screen now on, and its place in `out`
    let mut last = 0;
    for line in log.lines() {
        let Some((at, text)) = split(line) else { continue };
        last = at;
        if let Some(name) = text.strip_prefix("Game-wide working beatmap updated to ") {
            let name = name.trim();
            map = (!name.is_empty() && !name.starts_with("please select or load a beatmap")).then(|| name.to_string());
            continue;
        }
        if !text.contains("ScreenStack#") {
            continue;
        }
        if let Some(s) = screen(text, ") entered ").filter(|s| is_play(s)) {
            // a play that never logged its own end stops where the next one starts
            if let Some((_, i)) = open.take() {
                if !out[i].closed {
                    out[i].ended_at = at;
                    out[i].closed = true;
                }
            }
            out.push(Attempt { started_at: at, ended_at: at, finished: false, closed: false, map_text: map.clone() });
            open = Some((s.to_string(), out.len() - 1));
        } else if let Some((s, i)) = open.as_ref() {
            let i = *i;
            if screen(text, ") suspended ").is_some_and(|x| x == s) && text.contains("waiting on") && text.contains("Results") {
                // the play is over and its results are up: the time spent looking at them is not play
                if !out[i].closed {
                    out[i].ended_at = at;
                    out[i].closed = true;
                    out[i].finished = true;
                }
            } else if screen(text, ") exit from ").is_some_and(|x| x == s) {
                if !out[i].closed {
                    out[i].ended_at = at;
                    out[i].closed = true;
                }
                open = None;
            }
        }
    }
    if let Some((_, i)) = open {
        if !out[i].closed {
            out[i].ended_at = last.max(out[i].started_at);
        }
    }
    out
}

/// One of lazer's runtime logs, as it is on disk now.
#[derive(Debug, Clone, PartialEq)]
pub struct LogFile {
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    /// unix seconds
    pub changed: i64,
}

/// Lazer's runtime logs, oldest first. An osu! folder without logs gives none.
pub fn runtime_logs(osu_folder: &Path) -> Vec<LogFile> {
    let mut out = Vec::new();
    let Ok(dir) = fs::read_dir(osu_folder.join("logs")) else {
        return out;
    };
    for entry in dir.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".runtime.log") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let changed = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0);
        out.push(LogFile { name, path: entry.path(), size: meta.len(), changed });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Read one log. A log that can't be opened right now (lazer is writing it) gives None and is tried again later.
pub fn read_log(file: &LogFile) -> Option<String> {
    fs::read(&file.path).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// Whether a play is going on right now, as far as lazer's newest log says.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Playing {
    /// false when there is no log to go by (no logs, or the newest can't be read now): nothing is known
    pub known: bool,
    /// the play screen was entered and has not been left (a paused play counts: the screen is still up)
    pub in_play: bool,
    /// when that play started, unix seconds
    pub since: Option<i64>,
    /// the beatmap of that play, as the log names it
    pub map_text: Option<String>,
}

/// Is a play going on? Read from the newest runtime log: the last play in it
/// is going on if the log has not shown its end. The log trails the game by a
/// few seconds. If lazer closed without logging the end (a crash), this says
/// "in a play" until lazer is started again and writes a new log.
pub fn playing(osu_folder: &Path) -> Playing {
    let nothing = Playing { known: false, in_play: false, since: None, map_text: None };
    let Some(newest) = runtime_logs(osu_folder).pop() else {
        return nothing;
    };
    let Some(text) = read_log(&newest) else {
        return nothing;
    };
    match attempts_in(&text).pop() {
        Some(a) if !a.closed => Playing { known: true, in_play: true, since: Some(a.started_at), map_text: a.map_text },
        _ => Playing { known: true, in_play: false, since: None, map_text: None },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = "----------------------------------------------------------
runtime Log (LogLevel: Verbose)
Running osu 2026.1117.0.0 on .NET 10.0.12
----------------------------------------------------------
2026-12-08 11:32:45 [verbose]: Game-wide working beatmap updated to please select or load a beatmap! - no beatmap selected!
2026-12-08 11:33:23 [verbose]: Game-wide working beatmap updated to Feint - Starseed (feat. Leah Rye) (STaLeRGooD) [Expert]
2026-12-08 11:33:23 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:5) entered SoloSongSelect+PlayerLoader#584
2026-12-08 11:33:24 [verbose]: Score submission token retrieved (2212580833)
2026-12-08 11:33:26 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:5) suspended SoloSongSelect+PlayerLoader#584 (waiting on SoloPlayer#644)
2026-12-08 11:33:26 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:6) entered SoloPlayer#644
2026-12-08 11:33:26 [verbose]: GameplayClockContainer started via call to StartGameplayClock
2026-12-08 11:37:38 [verbose]: Score submission completed! (token:2212580833 id:8039654360)
2026-12-08 11:37:39 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:6) suspended SoloPlayer#644 (waiting on SoloResultsScreen#640)
2026-12-08 11:37:39 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:7) entered SoloResultsScreen#640
2026-12-08 11:37:52 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:6) resume to SoloPlayer#644
2026-12-08 11:37:52 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:5) exit from SoloPlayer#644
2026-12-08 11:38:10 [verbose]: Game-wide working beatmap updated to TUYU - Doro no Bunzai de Watashi dake no Taisetsu o Ubaou da Nante (mapper) [Extra]
2026-12-08 11:38:19 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:6) entered SoloPlayer#515
2026-12-08 11:38:31 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:5) exit from SoloPlayer#515
2026-12-08 11:38:33 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:6) entered SoloPlayer#516
a line with no time at all
2026-12-08 11:38:40 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:5) exit from SoloPlayer#516
2026-12-08 11:40:00 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:6) entered ReplayPlayer#700
2026-12-08 11:41:00 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:5) exit from ReplayPlayer#700
2026-12-08 11:41:30 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:7) entered SoloResultsScreen#641
2026-12-08 11:42:00 [verbose]: \u{1f4fa} OsuScreenStack#583(depth:6) entered MultiplayerPlayer#800
2026-12-08 11:43:10 [verbose]: something else happened
";

    #[test]
    fn a_log_gives_every_play_started_with_its_times_and_map() {
        let t = |h: i64, m: i64, s: i64| days(2026, 12, 8) * 86_400 + h * 3600 + m * 60 + s;
        assert_eq!(days(1970, 1, 1), 0);
        assert_eq!(days(2026, 12, 8) * 86_400 + 11 * 3600 + 32 * 60 + 27, 1_796_729_547); // the name of the log this was taken from
        let got = attempts_in(LOG);
        let starseed = Some("Feint - Starseed (feat. Leah Rye) (STaLeRGooD) [Expert]".to_string());
        let tuyu = Some("TUYU - Doro no Bunzai de Watashi dake no Taisetsu o Ubaou da Nante (mapper) [Extra]".to_string());
        assert_eq!(
            got,
            vec![
                // played through: it ends when the results come up, not when they are left
                Attempt { started_at: t(11, 33, 26), ended_at: t(11, 37, 39), finished: true, closed: true, map_text: starseed },
                // given up after 12 seconds, then started again
                Attempt { started_at: t(11, 38, 19), ended_at: t(11, 38, 31), finished: false, closed: true, map_text: tuyu.clone() },
                Attempt { started_at: t(11, 38, 33), ended_at: t(11, 38, 40), finished: false, closed: true, map_text: tuyu.clone() },
                // a multiplayer play still going when the log stops: watching a replay and looking at old results were not plays
                Attempt { started_at: t(11, 42, 0), ended_at: t(11, 43, 10), finished: false, closed: false, map_text: tuyu },
            ]
        );
        assert!(attempts_in("").is_empty());
        assert!(attempts_in("nothing\nlike a log\n2026-13-40 99:99:99 [verbose]: entered SoloPlayer#1").is_empty());
    }

    #[test]
    fn the_newest_log_says_whether_a_play_is_going_on() {
        let root = std::env::temp_dir().join(format!("oops-playing-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        // no logs: nothing is known, and that is not "in a play"
        assert_eq!(playing(&root), Playing { known: false, in_play: false, since: None, map_text: None });
        fs::create_dir_all(root.join("logs")).unwrap();
        // the whole sample ends inside a multiplayer play
        fs::write(root.join("logs").join("1796729547.runtime.log"), LOG).unwrap();
        let now = playing(&root);
        assert!(now.known && now.in_play && now.map_text.as_deref().is_some_and(|m| m.starts_with("TUYU")));
        assert_eq!(now.since, Some(days(2026, 12, 8) * 86_400 + 11 * 3600 + 42 * 60));
        // a newer log (lazer was started again): the old unfinished play no longer counts
        fs::write(root.join("logs").join("1796800000.runtime.log"), "2026-12-09 07:00:00 [verbose]: X OsuScreenStack#1(depth:6) entered SoloPlayer#1\n2026-12-09 07:01:00 [verbose]: X OsuScreenStack#1(depth:5) exit from SoloPlayer#1\n").unwrap();
        assert_eq!(playing(&root), Playing { known: true, in_play: false, since: None, map_text: None });
        // on the results screen after a play: not in a play
        fs::write(root.join("logs").join("1796800001.runtime.log"), "2026-12-09 07:00:00 [verbose]: X OsuScreenStack#1(depth:6) entered SoloPlayer#1\n2026-12-09 07:01:00 [verbose]: X OsuScreenStack#1(depth:6) suspended SoloPlayer#1 (waiting on SoloResultsScreen#2)\n").unwrap();
        assert!(!playing(&root).in_play);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_play_whose_end_was_never_logged_stops_where_the_next_starts() {
        let log = "2026-12-08 10:00:00 [verbose]: X OsuScreenStack#1(depth:6) entered SoloPlayer#1
2026-12-08 10:00:30 [verbose]: X OsuScreenStack#1(depth:6) entered SoloPlayer#2
2026-12-08 10:01:00 [verbose]: X OsuScreenStack#1(depth:5) exit from SoloPlayer#2
";
        let got = attempts_in(log);
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].ended_at - got[0].started_at, got[0].closed, got[1].ended_at - got[1].started_at), (30, true, 30));
    }

    /// The owner's real logs, when the private test data has them: what the reader counts must be what a plain
    /// search of the same files counts, and every play must have a sensible length.
    #[test]
    fn real_logs_are_counted_whole() {
        let Ok(data) = std::env::var("OOPS_TEST_DATA") else {
            eprintln!("OOPS_TEST_DATA is not set: skipped");
            return;
        };
        let folder = PathBuf::from(data).join("lazer-logs");
        let files = runtime_logs(&folder);
        if files.is_empty() {
            eprintln!("no lazer logs in the test data: skipped");
            return;
        }
        let mut total = 0;
        for f in &files {
            let text = read_log(f).unwrap();
            let got = attempts_in(&text);
            assert_eq!(got.len(), text.matches(") entered SoloPlayer#").count(), "{}", f.name);
            assert_eq!(got.iter().filter(|a| a.finished).count(), text.matches("suspended SoloPlayer#").count(), "{}", f.name);
            for a in &got {
                assert!(a.closed && a.map_text.is_some(), "{}: {a:?}", f.name);
                assert!((0..3 * 3600).contains(&(a.ended_at - a.started_at)), "{}: {a:?}", f.name);
            }
            assert!(got.windows(2).all(|w| w[0].ended_at <= w[1].started_at), "{}", f.name);
            total += got.len();
        }
        assert!(total > 20, "only {total} plays in the test logs");
    }
}
