//! What oO!ps needs from a player's osu!lazer data: who has scores in the
//! database, which scores have a saved replay, and where each replay and
//! beatmap file sits in lazer's file store.
//!
//! Everything here only reads. `snapshot` copies `client.realm` out of the
//! osu! folder and the rest works on that copy; nothing is ever written to
//! the osu! folder, and the game's memory is never read.
//!
//! The Python package `lazer_reader/` does the same job and is the reference:
//! both are tested against the same private database copy.

pub mod attempts;
mod realm;

use std::collections::HashMap;
use std::fs;
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use realm::{Realm, Row, Table};
use serde::Serialize;

const OSU_RULESET: &str = "osu"; // osu!standard only
const EARLIEST: i64 = 1_000_000_000; // dates before 2001 are treated as broken

/// The tables and columns the reader depends on. If an osu!lazer update
/// renames or removes one, the reader says so plainly instead of failing
/// somewhere obscure or returning wrong data.
const EXPECTED_LAYOUT: &[(&str, &[&str])] = &[
    (
        "Score",
        &[
            "User",
            "Ruleset",
            "Files",
            "Date",
            "OnlineID",
            "Rank",
            "Accuracy",
            "MaxCombo",
            "Mods",
            "Statistics",
            "BeatmapHash",
            "BeatmapInfo",
        ],
    ),
    ("RealmUser", &["OnlineID"]),
    ("Ruleset", &["ShortName"]),
    ("RealmNamedFileUsage", &["Filename", "File"]),
    ("File", &["Hash"]),
    (
        "Beatmap",
        &[
            "OnlineID",
            "DifficultyName",
            "Hash",
            "MD5Hash",
            "BPM",
            "Length",
            "Metadata",
            "Difficulty",
        ],
    ),
    ("BeatmapMetadata", &["Artist", "Title"]),
    (
        "BeatmapDifficulty",
        &["ApproachRate", "CircleSize", "OverallDifficulty"],
    ),
];

/// A player with osu!standard scores in the database.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct User {
    pub user_id: i64,
    pub username: Option<String>,
    pub scores: u32,
    pub with_replay: u32,
}

/// One osu!standard score that has a saved replay.
#[derive(Debug, Clone, Serialize)]
pub struct Score {
    pub online_id: i64,
    pub date: i64,
    pub rank: i64,
    pub accuracy: f64,
    pub max_combo: i64,
    pub mods: Option<String>,
    pub statistics: Option<String>,
    pub replay_hash: String,
    pub replay_file: String,
    /// The beatmap file's hash. From the beatmap when the score is still
    /// linked to one, else as the score recorded it.
    pub map_hash: Option<String>,
    pub map_file: Option<String>,
    pub beatmap_in_database: bool,
    pub beatmap_id: Option<i64>,
    pub difficulty_name: Option<String>,
    pub map_md5: Option<String>,
    /// The map's status on the osu! website as lazer last knew it, as lazer's
    /// own number: -4 edited locally, -3 none, -2 graveyard, -1 WIP,
    /// 0 pending, 1 ranked, 2 approved, 3 qualified, 4 loved.
    pub map_status: Option<i64>,
    pub bpm: Option<f64>,
    pub length_ms: Option<f64>,
    pub artist: Option<String>,
    pub title: Option<String>,
    pub ar: Option<f64>,
    pub cs: Option<f64>,
    pub od: Option<f64>,
    /// Whether the replay and beatmap files are really there. Set only when
    /// the osu! folder was given.
    pub replay_exists: Option<bool>,
    pub map_exists: Option<bool>,
    pub scoreable: Option<bool>,
}

/// Where lazer keeps a file with this hash, relative to the osu! folder.
pub fn store_path(file_hash: &str) -> String {
    format!(
        "files/{}/{}/{}",
        &file_hash[..1],
        &file_hash[..2],
        file_hash
    )
}

/// Copy client.realm out of the osu! folder and return the copy's path.
///
/// The reader works on the copy so that it never holds lazer's live database
/// open. Only this one file is read from the osu! folder, and nothing there
/// is changed.
pub fn snapshot(osu_folder: &Path, dest_folder: &Path) -> Result<PathBuf, String> {
    let src = osu_folder.join("client.realm");
    if !src.is_file() {
        return Err(format!(
            "no osu!lazer database was found in {}",
            osu_folder.display()
        ));
    }
    fs::create_dir_all(dest_folder)
        .map_err(|e| format!("can't create {}: {e}", dest_folder.display()))?;
    let dest = dest_folder.join("client.realm.copy");
    fs::copy(&src, &dest).map_err(|e| format!("can't copy the osu!lazer database: {e}"))?;
    Ok(dest)
}

/// A short fingerprint of lazer's database file, for noticing that it changed
/// without reading it: its size, when it was last written, and its first few
/// bytes (which lazer's database rewrites every time it saves something).
///
/// This is what lets the app check for new plays every few seconds at almost
/// no cost. `None` if the file isn't there or can't be looked at right now.
pub fn stamp(osu_folder: &Path) -> Option<String> {
    use std::io::Read;
    let path = osu_folder.join("client.realm");
    let meta = fs::metadata(&path).ok()?;
    let written = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut head = [0u8; 24];
    let mut file = fs::File::open(&path).ok()?;
    let got = file.read(&mut head).ok()?;
    let hex: String = head[..got].iter().map(|b| format!("{b:02x}")).collect();
    Some(format!("{}-{}-{}", meta.len(), written, hex))
}

/// The osu! folder lazer really uses: `default_folder`, unless lazer was told
/// to keep its data elsewhere (it then leaves a storage.ini pointing there).
pub fn resolve_osu_folder(default_folder: &Path) -> PathBuf {
    if let Ok(text) = fs::read_to_string(default_folder.join("storage.ini")) {
        for line in text.lines() {
            if let Some((key, value)) = line.split_once('=') {
                let value = value.trim();
                if key.trim() == "FullPath" && !value.is_empty() && Path::new(value).is_dir() {
                    return PathBuf::from(value);
                }
            }
        }
    }
    default_folder.to_path_buf()
}

struct Tables<'a> {
    score: Table<'a>,
    user: Table<'a>,
    ruleset: Table<'a>,
    usage: Table<'a>,
    file: Table<'a>,
    beatmap: Table<'a>,
    meta: Table<'a>,
    diff: Table<'a>,
    rf: &'a Realm,
    osu_ruleset: HashMap<i64, bool>,
}

impl<'a> Tables<'a> {
    fn open(rf: &'a Realm) -> Result<Tables<'a>, String> {
        let mut missing = Vec::new();
        let mut opened: HashMap<&str, Table<'a>> = HashMap::new();
        for (table, cols) in EXPECTED_LAYOUT {
            match Table::open(rf, table) {
                None => missing.push(format!("table {table}")),
                Some(t) => {
                    missing.extend(
                        cols.iter()
                            .filter(|c| !t.has(c))
                            .map(|c| format!("{table}.{c}")),
                    );
                    opened.insert(table, t);
                }
            }
        }
        if !missing.is_empty() {
            return Err(format!(
                "This osu!lazer database has a layout oO!ps doesn't know (missing: {}). \
                 osu!lazer may have been updated; oO!ps needs an update before it can read this database.",
                missing.join(", ")
            ));
        }
        let mut take = |name: &str| opened.remove(name).unwrap();
        Ok(Tables {
            score: take("Score"),
            user: take("RealmUser"),
            ruleset: take("Ruleset"),
            usage: take("RealmNamedFileUsage"),
            file: take("File"),
            beatmap: take("Beatmap"),
            meta: take("BeatmapMetadata"),
            diff: take("BeatmapDifficulty"),
            rf,
            osu_ruleset: HashMap::new(),
        })
    }

    /// Hash of the .osr file among a score's files, if there is one.
    fn replay_hash(&mut self, files_ref: i64) -> Option<String> {
        if files_ref == 0 {
            return None;
        }
        let mut found = None;
        for key in self.rf.link_list(files_ref as usize) {
            let Some(row) = self.usage.row(key) else {
                continue;
            };
            let is_replay = self
                .usage
                .str(row, "Filename")
                .is_some_and(|n| n.to_lowercase().ends_with(".osr"));
            if !is_replay {
                continue;
            }
            let link = self.usage.int(row, "File");
            if let Some(frow) = self.file.linked(link) {
                found = self.file.str(frow, "Hash");
            }
        }
        found
    }

    fn is_osu(&mut self, ruleset_link: i64) -> bool {
        if let Some(&known) = self.osu_ruleset.get(&ruleset_link) {
            return known;
        }
        let is = match self.ruleset.linked(ruleset_link) {
            Some(row) => self.ruleset.str(row, "ShortName").as_deref() == Some(OSU_RULESET),
            None => false,
        };
        self.osu_ruleset.insert(ruleset_link, is);
        is
    }

    fn user_of(&mut self, score: Row) -> Option<Row> {
        let link = self.score.int(score, "User");
        self.user.linked(link)
    }
}

/// Run a read on the database copy, turning any failure into a message.
fn read<T>(realm_copy: &Path, f: impl FnOnce(&mut Tables) -> T) -> Result<T, String> {
    let data =
        fs::read(realm_copy).map_err(|e| format!("can't read {}: {e}", realm_copy.display()))?;
    let outcome = panic::catch_unwind(AssertUnwindSafe(|| -> Result<T, String> {
        let rf = Realm::new(data)?;
        let mut tables = Tables::open(&rf)?;
        Ok(f(&mut tables))
    }));
    match outcome {
        Ok(result) => result,
        Err(_) => Err(
            "This osu!lazer database couldn't be read: its contents weren't what oO!ps \
                       expects. osu!lazer may have been updated; oO!ps needs an update."
                .to_string(),
        ),
    }
}

/// Every player with osu!standard scores in the database.
///
/// A lazer database also holds other players' scores (imported replays), so
/// the app asks the player which user is theirs. The list is sorted with the
/// most saved replays first, which is nearly always the owner.
pub fn users(realm_copy: &Path) -> Result<Vec<User>, String> {
    read(realm_copy, |t| {
        let mut out: Vec<User> = Vec::new();
        let mut at: HashMap<i64, usize> = HashMap::new();
        for (_, row) in t.score.rows() {
            let ruleset = t.score.int(row, "Ruleset");
            if !t.is_osu(ruleset) {
                continue;
            }
            let Some(urow) = t.user_of(row) else { continue };
            let uid = t.user.int(urow, "OnlineID");
            let i = match at.get(&uid) {
                Some(&i) => i,
                None => {
                    let username = if t.user.has("Username") {
                        t.user.str(urow, "Username")
                    } else {
                        None
                    };
                    out.push(User {
                        user_id: uid,
                        username,
                        scores: 0,
                        with_replay: 0,
                    });
                    at.insert(uid, out.len() - 1);
                    out.len() - 1
                }
            };
            out[i].scores += 1;
            let files = t.score.int(row, "Files");
            if t.replay_hash(files).is_some() {
                out[i].with_replay += 1;
            }
        }
        out.sort_by(|a, b| (b.with_replay, b.scores).cmp(&(a.with_replay, a.scores)));
        out
    })
}

/// One osu!standard beatmap (one difficulty) in the player's lazer library.
#[derive(Debug, Clone, Serialize)]
pub struct Beatmap {
    pub map_hash: String,
    pub map_md5: Option<String>,
    pub beatmap_id: Option<i64>,
    pub difficulty_name: Option<String>,
    pub artist: Option<String>,
    pub title: Option<String>,
    /// who made the map, as lazer names them; None when this database does not say
    pub mapper: Option<String>,
    pub bpm: Option<f64>,
    pub length_ms: Option<f64>,
    /// lazer's own number for the map's status on the osu! website (1 ranked, 2 approved, 4 loved ...)
    pub status: Option<i64>,
    /// the star rating lazer last worked out for the map without mods, if it has one
    pub stars: Option<f64>,
}

/// Every osu!standard beatmap in the library, for the trainer. Maps of other
/// game modes and maps hidden in lazer are left out.
pub fn beatmaps(realm_copy: &Path) -> Result<Vec<Beatmap>, String> {
    read(realm_copy, |t| {
        let mut out = Vec::new();
        if !t.beatmap.has("Ruleset") {
            return out; // without the mode there is no telling which maps are osu!standard
        }
        let mut seen = std::collections::HashSet::new();
        for (_, m) in t.beatmap.rows() {
            let ruleset = t.beatmap.int(m, "Ruleset");
            if !t.is_osu(ruleset) {
                continue;
            }
            if t.beatmap.has("Hidden") && t.beatmap.int(m, "Hidden") != 0 {
                continue;
            }
            let Some(hash) = t.beatmap.str(m, "Hash").filter(|h| !h.is_empty()) else { continue };
            if !seen.insert(hash.clone()) {
                continue;
            }
            let mut b = Beatmap {
                map_hash: hash,
                map_md5: t.beatmap.str(m, "MD5Hash"),
                beatmap_id: Some(t.beatmap.int(m, "OnlineID")).filter(|id| *id > 0),
                difficulty_name: t.beatmap.str(m, "DifficultyName"),
                artist: None,
                title: None,
                mapper: None,
                bpm: Some(t.beatmap.dbl(m, "BPM")),
                length_ms: Some(t.beatmap.dbl(m, "Length")),
                status: t.beatmap.has("Status").then(|| t.beatmap.int(m, "Status")),
                stars: t.beatmap.has("StarRating").then(|| t.beatmap.dbl(m, "StarRating")).filter(|s| *s > 0.0),
            };
            let meta_link = t.beatmap.int(m, "Metadata");
            if let Some(r) = t.meta.linked(meta_link) {
                b.artist = t.meta.str(r, "Artist");
                b.title = t.meta.str(r, "Title");
                // the mapper is a user record of its own that the map's details point at. Not asked for
                // in COLUMNS: a database without it still reads, and the mapper is then not known.
                if t.meta.has("Author") && t.user.has("Username") {
                    let author = t.meta.int(r, "Author");
                    if let Some(u) = t.user.linked(author) {
                        b.mapper = t.user.str(u, "Username").filter(|n| !n.is_empty());
                    }
                }
            }
            out.push(b);
        }
        out
    })
}

/// The user's osu!standard scores that have a saved replay, oldest first.
///
/// With `osu_folder` (the osu! folder, or any folder holding a copy of its
/// `files` tree), each score also says whether its replay and beatmap files
/// are really there. A play whose beatmap was deleted or updated since has a
/// replay but no beatmap file, and can't be scored.
pub fn scores(
    realm_copy: &Path,
    user_id: i64,
    osu_folder: Option<&Path>,
) -> Result<Vec<Score>, String> {
    let latest = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(i64::MAX - 86_400)
        + 86_400;
    read(realm_copy, |t| {
        let mut out = Vec::new();
        for (_, row) in t.score.rows() {
            let Some(urow) = t.user_of(row) else { continue };
            if t.user.int(urow, "OnlineID") != user_id {
                continue;
            }
            let ruleset = t.score.int(row, "Ruleset");
            if !t.is_osu(ruleset) {
                continue;
            }
            let files = t.score.int(row, "Files");
            let Some(replay) = t.replay_hash(files) else {
                continue;
            };
            let date = t.score.secs(row, "Date");
            if !(EARLIEST < date && date < latest) {
                continue;
            }
            let recorded = t.score.str(row, "BeatmapHash").filter(|h| !h.is_empty());
            let mut s = Score {
                online_id: t.score.int(row, "OnlineID"),
                date,
                rank: t.score.int(row, "Rank"),
                accuracy: t.score.dbl(row, "Accuracy"),
                max_combo: t.score.int(row, "MaxCombo"),
                mods: t.score.str(row, "Mods"),
                statistics: t.score.str(row, "Statistics"),
                replay_file: store_path(&replay),
                replay_hash: replay,
                map_hash: recorded,
                map_file: None,
                beatmap_in_database: false,
                beatmap_id: None,
                difficulty_name: None,
                map_md5: None,
                map_status: None,
                bpm: None,
                length_ms: None,
                artist: None,
                title: None,
                ar: None,
                cs: None,
                od: None,
                replay_exists: None,
                map_exists: None,
                scoreable: None,
            };
            let map_link = t.score.int(row, "BeatmapInfo");
            if let Some(m) = t.beatmap.linked(map_link) {
                s.beatmap_in_database = true;
                if let Some(h) = t.beatmap.str(m, "Hash").filter(|h| !h.is_empty()) {
                    s.map_hash = Some(h);
                }
                s.beatmap_id = Some(t.beatmap.int(m, "OnlineID"));
                s.difficulty_name = t.beatmap.str(m, "DifficultyName");
                s.map_md5 = t.beatmap.str(m, "MD5Hash");
                if t.beatmap.has("Status") {
                    s.map_status = Some(t.beatmap.int(m, "Status"));
                }
                s.bpm = Some(t.beatmap.dbl(m, "BPM"));
                s.length_ms = Some(t.beatmap.dbl(m, "Length"));
                let meta_link = t.beatmap.int(m, "Metadata");
                if let Some(r) = t.meta.linked(meta_link) {
                    s.artist = t.meta.str(r, "Artist");
                    s.title = t.meta.str(r, "Title");
                }
                let diff_link = t.beatmap.int(m, "Difficulty");
                if let Some(r) = t.diff.linked(diff_link) {
                    s.ar = Some(t.diff.dbl(r, "ApproachRate"));
                    s.cs = Some(t.diff.dbl(r, "CircleSize"));
                    s.od = Some(t.diff.dbl(r, "OverallDifficulty"));
                }
            }
            s.map_file = s.map_hash.as_deref().map(store_path);
            if let Some(folder) = osu_folder {
                let replay_exists = folder.join(&s.replay_file).is_file();
                let map_exists = s
                    .map_file
                    .as_ref()
                    .is_some_and(|f| folder.join(f).is_file());
                s.replay_exists = Some(replay_exists);
                s.map_exists = Some(map_exists);
                s.scoreable = Some(replay_exists && map_exists);
            }
            out.push(s);
        }
        out.sort_by_key(|s| s.date);
        out
    })
}

/// The lowest and highest tempo (BPM) a beatmap file holds between its first
/// and last note, from its timing points. A map with one tempo gives the same
/// number twice. None when the file has no usable timing point or no notes.
///
/// A timing point sets the tempo when it is "uninherited"; the others only
/// change slider speed. A tempo that ends before the first note or starts
/// after the last one is left out.
pub fn tempo_range(osu: &str) -> Option<(f64, f64)> {
    let mut section = "";
    let mut points: Vec<(f64, f64)> = Vec::new(); // time, beat length in ms
    let (mut first, mut last) = (f64::INFINITY, f64::NEG_INFINITY);
    for line in osu.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            section = line;
            continue;
        }
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        let f: Vec<&str> = line.split(',').collect();
        if section == "[TimingPoints]" {
            let (Some(t), Some(beat)) = (f.first().and_then(|v| v.trim().parse::<f64>().ok()), f.get(1).and_then(|v| v.trim().parse::<f64>().ok())) else { continue };
            // old files have no "uninherited" field: there, a positive beat length is a tempo
            let sets_tempo = f.get(6).map(|v| v.trim() == "1").unwrap_or(beat > 0.0);
            if sets_tempo && beat.is_finite() && beat > 0.0 && t.is_finite() {
                points.push((t, beat));
            }
        } else if section == "[HitObjects]" {
            if let Some(t) = f.get(2).and_then(|v| v.trim().parse::<f64>().ok()) {
                first = first.min(t);
                last = last.max(t);
            }
        }
    }
    if points.is_empty() || !first.is_finite() {
        return None;
    }
    points.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for (i, (t, beat)) in points.iter().enumerate() {
        let from = if i == 0 { f64::NEG_INFINITY } else { *t }; // the first tempo also holds before its own time
        let until = points.get(i + 1).map(|p| p.0).unwrap_or(f64::INFINITY);
        if until > first && from <= last {
            let bpm = 60000.0 / beat;
            low = low.min(bpm);
            high = high.max(bpm);
        }
    }
    low.is_finite().then_some((low, high))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn stamp_changes_when_the_database_file_does() {
        let dir = std::env::temp_dir().join(format!("oops-stamp-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(stamp(&dir), None, "no database file, no stamp");
        let file = dir.join("client.realm");
        fs::write(&file, [1u8; 64]).unwrap();
        let first = stamp(&dir).unwrap();
        assert_eq!(stamp(&dir).unwrap(), first, "unchanged file, same stamp");
        // Same size, different first bytes: what a save by lazer looks like.
        let mut bytes = [1u8; 64];
        bytes[23] = 2;
        fs::write(&file, bytes).unwrap();
        assert_ne!(stamp(&dir).unwrap(), first);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Fields compared with `expected-scores.json`, which the Python reader wrote.
    const FIELDS: &[&str] = &[
        "online_id",
        "date",
        "rank",
        "accuracy",
        "max_combo",
        "mods",
        "statistics",
        "replay_hash",
        "map_hash",
        "beatmap_in_database",
        "beatmap_id",
        "difficulty_name",
        "map_md5",
        "bpm",
        "length_ms",
        "artist",
        "title",
        "ar",
        "cs",
        "od",
    ];

    /// The private test data folder, or None (the test is then skipped).
    fn data() -> Option<PathBuf> {
        let dir = PathBuf::from(std::env::var_os("OOPS_TEST_DATA")?);
        dir.join("client.realm").is_file().then_some(dir)
    }

    #[test]
    fn refuses_a_file_that_is_not_a_database() {
        let dir = std::env::temp_dir().join(format!("oops-lazer-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("fake.realm");
        fs::write(&p, "this is not a realm file, just some text. ".repeat(4)).unwrap();
        assert!(users(&p).is_err());
        // right magic, nonsense inside: an error, not a crash
        let mut junk = vec![0xFFu8; 4096];
        junk[16..20].copy_from_slice(b"T-DB");
        fs::write(&p, junk).unwrap();
        assert!(users(&p).is_err());
    }

    #[test]
    fn store_paths_match_lazer() {
        assert_eq!(store_path("abcdef"), "files/a/ab/abcdef");
    }

    #[test]
    fn storage_ini_moves_the_folder() {
        let base = std::env::temp_dir().join(format!("oops-lazer-ini-{}", std::process::id()));
        let moved = base.join("elsewhere");
        fs::create_dir_all(&moved).unwrap();
        assert_eq!(resolve_osu_folder(&base), base);
        fs::write(
            base.join("storage.ini"),
            format!("FullPath = {}\n", moved.display()),
        )
        .unwrap();
        assert_eq!(resolve_osu_folder(&base), moved);
        fs::write(
            base.join("storage.ini"),
            "FullPath = /no/such/folder/anywhere\n",
        )
        .unwrap();
        assert_eq!(resolve_osu_folder(&base), base);
    }

    #[test]
    fn owner_is_listed_first() {
        let Some(dir) = data() else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let expected: Value =
            serde_json::from_str(&fs::read_to_string(dir.join("expected-scores.json")).unwrap())
                .unwrap();
        let list = users(&dir.join("client.realm")).unwrap();
        assert_eq!(list[0].user_id, expected["user_id"].as_i64().unwrap());
        assert!(
            list.windows(2)
                .all(|w| w[0].with_replay >= w[1].with_replay)
        );
    }

    #[test]
    fn scores_match_the_python_reader() {
        let Some(dir) = data() else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let expected: Value =
            serde_json::from_str(&fs::read_to_string(dir.join("expected-scores.json")).unwrap())
                .unwrap();
        let want = expected["scores"].as_array().unwrap();
        let got = scores(
            &dir.join("client.realm"),
            expected["user_id"].as_i64().unwrap(),
            None,
        )
        .unwrap();
        assert_eq!(got.len(), want.len());
        for (g, w) in got.iter().zip(want) {
            let g = serde_json::to_value(g).unwrap();
            for f in FIELDS {
                assert_eq!(g[f], w[f], "field {f} of score dated {}", w["date"]);
            }
        }
    }

    #[test]
    fn says_which_plays_can_be_scored() {
        let Some(dir) = data() else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let Ok(text) = fs::read_to_string(dir.join("picks.json")) else {
            return eprintln!("skipped: no picks.json in the test data");
        };
        let picks: Value = serde_json::from_str(&text).unwrap();
        for p in picks.as_array().unwrap() {
            let list = scores(
                &dir.join("client.realm"),
                p["user_id"].as_i64().unwrap(),
                Some(&dir),
            )
            .unwrap();
            let s = list
                .iter()
                .find(|s| Some(s.replay_hash.as_str()) == p["replay_hash"].as_str())
                .unwrap();
            assert_eq!(s.replay_exists, Some(true));
            assert_eq!(
                s.scoreable,
                Some(p["label"] != "not linked to a map"),
                "{}",
                p["label"]
            );
        }
    }

    #[test]
    fn the_library_lists_osu_standard_beatmaps() {
        let Some(data) = std::env::var_os("OOPS_TEST_DATA").map(PathBuf::from) else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let maps = beatmaps(&data.join("client.realm")).unwrap();
        assert!(maps.len() > 500, "only {} maps", maps.len());
        let hashes: std::collections::HashSet<_> = maps.iter().map(|m| &m.map_hash).collect();
        assert_eq!(hashes.len(), maps.len(), "a map is listed once");
        // every map a score of the player points at, and that is still in the library, is listed
        let scores = scores(&data.join("client.realm"), 4049894, None).unwrap();
        let linked = scores.iter().filter(|s| s.beatmap_in_database).count();
        let found = scores.iter().filter(|s| s.beatmap_in_database && s.map_hash.as_ref().is_some_and(|h| hashes.contains(h))).count();
        assert!(found * 100 >= linked * 95, "{found} of {linked}");
        assert!(maps.iter().filter(|m| m.status == Some(1)).count() > 100, "ranked maps carry their status");
        assert!(maps.iter().any(|m| m.stars.is_some() && m.title.is_some()));
        // the mapper of nearly every map is known, and there are many different ones
        let with_mapper = maps.iter().filter(|m| m.mapper.is_some()).count();
        assert!(with_mapper * 100 >= maps.len() * 95, "{with_mapper} of {} maps have a mapper", maps.len());
        let mappers: std::collections::HashSet<_> = maps.iter().filter_map(|m| m.mapper.as_deref()).collect();
        assert!(mappers.len() > 50, "only {} mappers", mappers.len());
        // lazer's own log names a map "Artist - Title (mapper) [difficulty]": the library gives the same
        // mapper for maps the test data's logs name
        let logged = ["Doxx & Feint - The Pink Fields (Bearizm) [Divine]", "Yooh - LegenD. (Flask) [ReoLen's InfinitE.]", "Thaehan - Ohayou ! (azamaki) [Glorious Morning]"];
        let named: std::collections::HashSet<String> = maps
            .iter()
            .filter(|m| m.mapper.is_some())
            .map(|m| format!("{} - {} ({}) [{}]", m.artist.clone().unwrap_or_default(), m.title.clone().unwrap_or_default(), m.mapper.clone().unwrap(), m.difficulty_name.clone().unwrap_or_default()))
            .collect();
        let found = logged.iter().filter(|l| named.contains(**l)).count();
        assert!(found >= 2, "{found} of the logged names were found in the library");
    }

    #[test]
    fn the_tempo_range_of_a_map_is_read_from_its_timing_points() {
        let map = |points: &str| format!("osu file format v14\n\n[TimingPoints]\n{points}\n\n[HitObjects]\n100,100,1000,1,0\n200,200,5000,1,0\n");
        // one tempo; the inherited point (slider speed) is not a tempo
        assert_eq!(tempo_range(&map("0,333.333333,4,2,1,60,1,0\n2000,-50,4,2,1,60,0,0")), Some((60000.0 / 333.333333, 60000.0 / 333.333333)));
        // a change in the middle
        let (low, high) = tempo_range(&map("0,300,4,2,1,60,1,0\n3000,400,4,2,1,60,1,0")).unwrap();
        assert!((low - 150.0).abs() < 1e-9 && (high - 200.0).abs() < 1e-9);
        // a tempo that ends before the first note, and one that starts after the last, do not count
        let (low, high) = tempo_range(&map("-500,1000,4,2,1,60,1,0\n500,300,4,2,1,60,1,0\n6000,600,4,2,1,60,1,0")).unwrap();
        assert!((low - 200.0).abs() < 1e-9 && (high - 200.0).abs() < 1e-9);
        // an old file without the uninherited field; and files with nothing to read
        assert_eq!(tempo_range(&map("0,500\n2000,-100")), Some((120.0, 120.0)));
        assert_eq!(tempo_range(&map("")), None);
        assert_eq!(tempo_range("[TimingPoints]\n0,500,4,2,1,60,1,0\n"), None);
    }
}
