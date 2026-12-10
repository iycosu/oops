//! Reads an osu!stable installation: the replays stable saved for local
//! scores (`Data/r/*.osr`), and its list of beatmaps (`osu!.db`).
//!
//! Read only: nothing in the osu! folder is written, moved or deleted. The
//! files a play needs (its replay and its beatmap) are copied into the app's
//! own store, named by their hash the way osu!lazer names its files, so the
//! rest of the app finds them exactly as it finds lazer's.
//!
//! The file layouts follow osu!'s published description ("Legacy database
//! file structure" and ".osr (file format)"). This reader was written from
//! those descriptions; it is not actively maintained (iyc, 2026-12-08), as
//! stable itself is no longer actively developed.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use md5::Md5;
use oops_lazer_reader::{Score, User, store_path};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Ticks (100 ns since year 1) at 1970-01-01.
const UNIX_TICKS: i64 = 621_355_968_000_000_000;
/// Plays dated before osu! existed are bad data.
const EARLIEST: i64 = 1_167_609_600; // 2007-01-01

// ---------------------------------------------------------------- bytes

struct Reader<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn new(b: &'a [u8]) -> Self {
        Reader { b, at: 0 }
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(n).filter(|e| *e <= self.b.len()).ok_or("the file ends early")?;
        let out = &self.b[self.at..end];
        self.at = end;
        Ok(out)
    }
    fn skip(&mut self, n: usize) -> Result<(), String> {
        self.take(n).map(|_| ())
    }
    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, String> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn i32(&mut self) -> Result<i32, String> {
        Ok(i32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn i64(&mut self) -> Result<i64, String> {
        Ok(i64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn f32(&mut self) -> Result<f32, String> {
        Ok(f32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn uleb(&mut self) -> Result<usize, String> {
        let (mut out, mut shift) = (0usize, 0u32);
        loop {
            let byte = self.u8()?;
            if shift >= 35 {
                return Err("a length in the file is too long".into());
            }
            out |= ((byte & 0x7f) as usize) << shift;
            if byte & 0x80 == 0 {
                return Ok(out);
            }
            shift += 7;
        }
    }
    /// osu!'s string: 0x00 for none, or 0x0b, a length, and that many bytes.
    fn string(&mut self) -> Result<Option<String>, String> {
        match self.u8()? {
            0x00 => Ok(None),
            0x0b => {
                let n = self.uleb()?;
                Ok(Some(String::from_utf8_lossy(self.take(n)?).into_owned()))
            }
            other => Err(format!("a text in the file starts with {other:#04x}, which is not a text")),
        }
    }
    fn skip_string(&mut self) -> Result<(), String> {
        self.string().map(|_| ())
    }
}

fn unix(ticks: i64) -> i64 {
    (ticks - UNIX_TICKS) / 10_000_000
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

pub fn md5_hex(bytes: &[u8]) -> String {
    hex(&Md5::digest(bytes))
}

// ---------------------------------------------------------------- the folder

/// Where osu!stable usually is: `osu!` in the user's local app data.
pub fn default_folder(local_app_data: &Path) -> PathBuf {
    local_app_data.join("osu!")
}

/// The setting that says which osu! the app reads: its id in the app's settings.
pub const SOURCE_SETTING: &str = "file_source";

/// The osu!stable folder the player chose in Settings, from the app's saved
/// settings (`[{"id": ..., "value": ...}]`). None means osu!lazer, which is
/// what the app reads unless told otherwise.
pub fn chosen_folder(settings: &[serde_json::Value]) -> Option<PathBuf> {
    let value = &settings.iter().find(|s| s["id"] == SOURCE_SETTING)?["value"];
    if value["kind"] != "stable" {
        return None;
    }
    let folder = value["folder"].as_str()?.trim();
    (!folder.is_empty()).then(|| PathBuf::from(folder))
}

/// An osu!stable folder read beside osu!lazer (iyc, 2026-12-10: one player, both games' plays, no play twice).
#[derive(Debug, Clone, PartialEq)]
pub struct Also {
    pub folder: PathBuf,
    /// The names in stable's replays the player ticked as theirs. None: nothing was chosen yet, and the
    /// caller uses the player's osu!lazer name.
    pub names: Option<Vec<String>>,
}

/// The osu!stable folder to read as well as osu!lazer, when the player chose "both" in Settings.
/// None with osu!lazer alone, and with osu!stable alone (that is `chosen_folder`).
pub fn also_folder(settings: &[serde_json::Value]) -> Option<Also> {
    let value = &settings.iter().find(|s| s["id"] == SOURCE_SETTING)?["value"];
    if value["kind"] != "both" {
        return None;
    }
    let folder = value["folder"].as_str()?.trim();
    if folder.is_empty() {
        return None;
    }
    let names = value["names"].as_array().map(|list| list.iter().filter_map(|n| n.as_str()).map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).collect());
    Some(Also { folder: PathBuf::from(folder), names })
}

/// Whether two player names are the same player's: capitals and outer spaces aside, as `player_id` reads them.
pub fn same_name(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// What a folder holds, for the Settings screen to say before it is used.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Found {
    pub folder: String,
    /// true when this looks like an osu!stable installation the app can read
    pub usable: bool,
    pub has_map_list: bool,
    pub replay_files: u64,
    pub songs_folder: String,
    /// in plain words, why it is not usable (empty when it is)
    pub problem: String,
}

fn replay_folder(folder: &Path) -> PathBuf {
    folder.join("Data").join("r")
}

fn replay_files(folder: &Path) -> Vec<(String, PathBuf, u64, i64)> {
    let mut out = Vec::new();
    let Ok(dir) = fs::read_dir(replay_folder(folder)) else {
        return out;
    };
    for entry in dir.flatten() {
        let path = entry.path();
        if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("osr")) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let changed = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        out.push((entry.file_name().to_string_lossy().into_owned(), path, meta.len(), changed));
    }
    out.sort();
    out
}

/// The Songs folder: `Songs` inside the installation, unless one of stable's
/// settings files (`osu!.<Windows user>.cfg`) names another place.
pub fn songs_folder(folder: &Path) -> PathBuf {
    let mut named: Option<(i64, String)> = None;
    if let Ok(dir) = fs::read_dir(folder) {
        for entry in dir.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !(name.starts_with("osu!.") && name.ends_with(".cfg")) || name == "osu!.cfg" {
                continue;
            }
            let Ok(text) = fs::read(entry.path()) else { continue };
            let text = String::from_utf8_lossy(&text);
            let Some(value) = text.lines().find_map(|l| {
                let (k, v) = l.split_once('=')?;
                (k.trim() == "BeatmapDirectory").then(|| v.trim().to_string())
            }) else {
                continue;
            };
            let changed = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            // with several Windows users, the settings file used last wins
            if !value.is_empty() && named.as_ref().is_none_or(|(at, _)| changed > *at) {
                named = Some((changed, value));
            }
        }
    }
    match named {
        Some((_, value)) if Path::new(&value).is_absolute() => PathBuf::from(value),
        Some((_, value)) => folder.join(value),
        None => folder.join("Songs"),
    }
}

/// Look at a folder and say whether it is an osu!stable installation.
pub fn check(folder: &Path) -> Found {
    let has_map_list = folder.join("osu!.db").is_file();
    let replays = replay_files(folder).len() as u64;
    let problem = if !folder.is_dir() {
        "That folder does not exist.".to_string()
    } else if !has_map_list && replays == 0 && folder.join("client.realm").is_file() {
        "That is an osu!lazer folder, not osu!stable.".to_string()
    } else if !has_map_list {
        "There is no osu!.db in that folder, so it does not look like an osu!stable installation.".to_string()
    } else if replays == 0 {
        "osu!stable is there, but it has no saved replays (Data\\r is empty or missing).".to_string()
    } else {
        String::new()
    };
    Found {
        folder: folder.to_string_lossy().into_owned(),
        usable: has_map_list && replays > 0,
        has_map_list,
        replay_files: replays,
        songs_folder: songs_folder(folder).to_string_lossy().into_owned(),
        problem,
    }
}

/// A fingerprint of what the app reads, so the screens can tell cheaply
/// whether anything changed: how many replay files there are and the newest
/// one's time, and the beatmap list's size and time.
pub fn stamp(folder: &Path) -> Option<String> {
    let files = replay_files(folder);
    let newest = files.iter().map(|f| f.3).max().unwrap_or(0);
    let list = fs::metadata(folder.join("osu!.db")).ok()?;
    let list_at = list.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    Some(format!("stable:{}:{}:{}:{}", files.len(), newest, list.len(), list_at))
}

// ---------------------------------------------------------------- replays

/// The start of a replay file: everything but the cursor data.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReplayHead {
    pub mode: u8,
    pub version: i32,
    pub map_md5: String,
    pub player: String,
    pub n300: u16,
    pub n100: u16,
    pub n50: u16,
    pub miss: u16,
    pub score: i32,
    pub max_combo: u16,
    pub mods: u32,
    /// unix seconds
    pub date: i64,
    pub online_id: i64,
}

/// Read a replay file's own facts (`.osr`). The cursor data is not read here;
/// the model's core reads it when the play is judged.
pub fn replay_head(bytes: &[u8]) -> Result<ReplayHead, String> {
    let mut r = Reader::new(bytes);
    let mode = r.u8()?;
    let version = r.i32()?;
    let map_md5 = r.string()?.unwrap_or_default().to_lowercase();
    let player = r.string()?.unwrap_or_default();
    r.skip_string()?; // the replay's own md5
    let n300 = r.u16()?;
    let n100 = r.u16()?;
    let n50 = r.u16()?;
    r.skip(4)?; // gekis, katus
    let miss = r.u16()?;
    let score = r.i32()?;
    let max_combo = r.u16()?;
    r.skip(1)?; // perfect
    let mods = r.u32()?;
    r.skip_string()?; // life bar
    let date = unix(r.i64()?);
    let length = r.i32()?;
    if length > 0 {
        r.skip(length as usize)?;
    }
    // the online score id: 8 bytes since 2014-07-21, 4 before, none in the oldest files
    let online_id = if version >= 20140721 {
        r.i64().unwrap_or(0)
    } else if version >= 20121008 {
        r.i32().map(i64::from).unwrap_or(0)
    } else {
        0
    };
    Ok(ReplayHead { mode, version, map_md5, player, n300, n100, n50, miss, score, max_combo, mods, date, online_id })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Kept {
    size: u64,
    changed: i64,
    /// the replay file's sha256; None when the file could not be read as a replay
    hash: Option<String>,
    head: Option<ReplayHead>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Memory {
    /// by file name in Data/r
    replays: HashMap<String, Kept>,
    /// a beatmap file's md5 -> its sha256, for files already copied into the app's store
    maps: HashMap<String, String>,
}

fn memory_file(work_folder: &Path) -> PathBuf {
    work_folder.join("stable-files.json")
}

fn load_memory(work_folder: &Path) -> Memory {
    fs::read(memory_file(work_folder))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_memory(work_folder: &Path, memory: &Memory) -> Result<(), String> {
    fs::create_dir_all(work_folder).map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let file = memory_file(work_folder);
    let tmp = file.with_extension("part");
    fs::write(&tmp, serde_json::to_vec(memory).map_err(|e| e.to_string())?).map_err(|e| format!("can't write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, &file).map_err(|e| format!("can't finish {}: {e}", file.display()))
}

/// Every replay file's facts. A file is read once; after that the app
/// remembers it (in `work_folder`, the app's own) until its size or time changes.
fn index(folder: &Path, work_folder: &Path) -> Result<(Vec<(PathBuf, String, ReplayHead)>, Memory), String> {
    let mut memory = load_memory(work_folder);
    let files = replay_files(folder);
    let mut fresh = HashMap::with_capacity(files.len());
    let mut out = Vec::new();
    let mut read = 0;
    for (name, path, size, changed) in files {
        let kept = match memory.replays.remove(&name) {
            Some(k) if k.size == size && k.changed == changed => k,
            _ => {
                read += 1;
                match fs::read(&path) {
                    Ok(bytes) => match replay_head(&bytes) {
                        Ok(head) => Kept { size, changed, hash: Some(sha256_hex(&bytes)), head: Some(head) },
                        Err(_) => Kept { size, changed, hash: None, head: None },
                    },
                    // a file that can't be opened right now (the game is writing it) is tried again next time
                    Err(_) => continue,
                }
            }
        };
        if let (Some(hash), Some(head)) = (&kept.hash, &kept.head) {
            out.push((path, hash.clone(), head.clone()));
        }
        fresh.insert(name, kept);
    }
    let dropped = !memory.replays.is_empty();
    memory.replays = fresh;
    if read > 0 || dropped {
        save_memory(work_folder, &memory)?;
    }
    Ok((out, memory))
}

/// The id the app uses for a stable player. Stable's replays carry a name,
/// not an account number, so the id is made from the name: always below
/// zero, so it can never be taken for a real osu! account id, and the same
/// for the same name whatever its capitals.
pub fn player_id(name: &str) -> i64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in name.trim().to_lowercase().bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    -(((h >> 12) as i64) + 2)
}

/// The players with osu!standard replays in this installation, most replays first.
pub fn users(folder: &Path, work_folder: &Path) -> Result<Vec<User>, String> {
    let (replays, _) = index(folder, work_folder)?;
    let mut by: HashMap<i64, User> = HashMap::new();
    for (_, _, head) in &replays {
        if head.mode != 0 || head.player.trim().is_empty() {
            continue;
        }
        let id = player_id(&head.player);
        let u = by.entry(id).or_insert_with(|| User { user_id: id, username: Some(head.player.clone()), scores: 0, with_replay: 0 });
        u.scores += 1;
        u.with_replay += 1;
    }
    let mut out: Vec<User> = by.into_values().collect();
    out.sort_by(|a, b| (b.with_replay, &a.username).cmp(&(a.with_replay, &b.username)));
    Ok(out)
}

// ---------------------------------------------------------------- the beatmap list

/// One osu!standard beatmap as stable's own list (`osu!.db`) describes it.
#[derive(Debug, Clone, PartialEq)]
pub struct ListedMap {
    pub md5: String,
    pub folder_name: String,
    pub file_name: String,
    pub artist: Option<String>,
    pub title: Option<String>,
    pub difficulty_name: Option<String>,
    pub beatmap_id: Option<i64>,
    /// stable's own number: 0 unknown, 1 not submitted, 2 pending / WIP / graveyard, 4 ranked, 5 approved, 6 qualified, 7 loved
    pub status: u8,
    pub ar: f64,
    pub cs: f64,
    pub od: f64,
    pub length_ms: f64,
    pub mode: u8,
}

/// Stable's status number as lazer's (the one the rest of the app and the
/// model's core use): 1 ranked, 2 approved, 3 qualified, 4 loved, 0 pending,
/// -3 not submitted. Stable has one number for pending, WIP and graveyard;
/// it is passed as pending. None when stable does not know.
pub fn lazer_status(stable: u8) -> Option<i64> {
    match stable {
        4 => Some(1),
        5 => Some(2),
        6 => Some(3),
        7 => Some(4),
        2 => Some(0),
        1 => Some(-3),
        _ => None,
    }
}

/// A list of star ratings by mod combination: a count, then pairs of a
/// marked whole number and a marked decimal (4 bytes wide in lists written
/// since 2025, 8 before). Each pair says which it is, so it is read from the
/// pair and not from the file's version.
fn skip_star_list(r: &mut Reader) -> Result<(), String> {
    let n = r.u32()?;
    for _ in 0..n {
        if r.u8()? != 0x08 {
            return Err("a star rating in the beatmap list is not where it should be".into());
        }
        r.skip(4)?;
        match r.u8()? {
            0x0c => r.skip(4)?,
            0x0d => r.skip(8)?,
            other => return Err(format!("a star rating in the beatmap list has an unknown kind ({other:#04x})")),
        }
    }
    Ok(())
}

/// Read stable's beatmap list. Only the facts the app uses are kept.
pub fn map_list(bytes: &[u8]) -> Result<Vec<ListedMap>, String> {
    let mut r = Reader::new(bytes);
    let version = r.u32()?;
    r.skip(4 + 1 + 8)?; // folder count, account unlocked, unlock date
    r.skip_string()?; // player name
    let count = r.u32()?;
    let mut out = Vec::with_capacity(count.min(200_000) as usize);
    let old = version < 20140609;
    for _ in 0..count {
        if version < 20191106 {
            r.skip(4)?; // the entry's size
        }
        let artist = r.string()?;
        r.skip_string()?;
        let title = r.string()?;
        r.skip_string()?;
        r.skip_string()?; // creator
        let difficulty_name = r.string()?;
        r.skip_string()?; // audio file
        let md5 = r.string()?.unwrap_or_default().to_lowercase();
        let file_name = r.string()?.unwrap_or_default();
        let status = r.u8()?;
        r.skip(2 + 2 + 2 + 8)?; // circles, sliders, spinners, last modified
        let (ar, cs, od) = if old {
            let (ar, cs, _hp, od) = (r.u8()?, r.u8()?, r.u8()?, r.u8()?);
            (ar as f64, cs as f64, od as f64)
        } else {
            let (ar, cs, _hp, od) = (r.f32()?, r.f32()?, r.f32()?, r.f32()?);
            (ar as f64, cs as f64, od as f64)
        };
        r.skip(8)?; // slider velocity
        if !old {
            for _ in 0..4 {
                skip_star_list(&mut r)?;
            }
        }
        r.skip(4)?; // drain time
        let length_ms = r.u32()? as f64;
        r.skip(4)?; // preview time
        let points = r.u32()? as usize;
        r.skip(points.checked_mul(17).ok_or("the beatmap list is damaged")?)?;
        let beatmap_id = r.i32()?;
        r.skip(4 + 4 + 4 + 2 + 4)?; // set id, thread id, four grades, local offset, stack leniency
        let mode = r.u8()?;
        r.skip_string()?; // source
        r.skip_string()?; // tags
        r.skip(2)?; // online offset
        r.skip_string()?; // title font
        r.skip(1 + 8 + 1)?; // unplayed, last played, osz2
        let folder_name = r.string()?.unwrap_or_default();
        r.skip(8 + 5)?; // last checked, five switches
        if old {
            r.skip(2)?;
        }
        r.skip(4 + 1)?; // last modification, mania scroll speed
        out.push(ListedMap {
            md5,
            folder_name,
            file_name,
            artist,
            title,
            difficulty_name,
            beatmap_id: (beatmap_id > 0).then_some(beatmap_id as i64),
            status,
            ar,
            cs,
            od,
            length_ms,
            mode,
        });
    }
    Ok(out)
}

fn read_map_list(folder: &Path) -> Result<HashMap<String, ListedMap>, String> {
    let file = folder.join("osu!.db");
    let bytes = fs::read(&file).map_err(|e| format!("can't read {}: {e}", file.display()))?;
    let list = map_list(&bytes).map_err(|e| format!("can't read osu!stable's beatmap list ({}): {e}", file.display()))?;
    Ok(list.into_iter().filter(|m| !m.md5.is_empty()).map(|m| (m.md5.clone(), m)).collect())
}

// ---------------------------------------------------------------- scores

const MODS: [(u32, &str); 19] = [
    (1, "NF"),
    (2, "EZ"),
    (4, "TD"),
    (8, "HD"),
    (16, "HR"),
    (32, "SD"),
    (64, "DT"),
    (128, "RX"),
    (256, "HT"),
    (512, "NC"),
    (1024, "FL"),
    (2048, "AT"),
    (4096, "SO"),
    (8192, "AP"),
    (16384, "PF"),
    (1 << 22, "CN"),
    (1 << 23, "TP"),
    (1 << 29, "SV2"),
    (1 << 30, "MR"),
];

/// Stable's mod bits as lazer writes mods (`[{"acronym":"CL"},{"acronym":"HD"}]`).
/// Classic comes first, as on a stable score lazer has imported. Nightcore
/// and Perfect also set the bits of Double Time and Sudden Death; lazer names
/// only the stronger one, so the same is done here.
pub fn mods_json(bits: u32) -> String {
    let mut names = vec!["CL"];
    for (bit, name) in MODS {
        if bits & bit == 0 {
            continue;
        }
        if (name == "DT" && bits & 512 != 0) || (name == "SD" && bits & 16384 != 0) {
            continue;
        }
        names.push(name);
    }
    let list: Vec<serde_json::Value> = names.iter().map(|n| serde_json::json!({ "acronym": n })).collect();
    serde_json::Value::Array(list).to_string()
}

/// Accuracy as the game counts it for osu!standard, 0 to 1.
fn accuracy(h: &ReplayHead) -> f64 {
    let total = h.n300 as f64 + h.n100 as f64 + h.n50 as f64 + h.miss as f64;
    if total == 0.0 {
        return 0.0;
    }
    (300.0 * h.n300 as f64 + 100.0 * h.n100 as f64 + 50.0 * h.n50 as f64) / (300.0 * total)
}

/// The grade as lazer numbers it (0 D, 1 C, 2 B, 3 A, 4 S, 5 silver S, 6 SS,
/// 7 silver SS), by osu!stable's own rule for osu!standard. Silver with
/// Hidden or Flashlight.
fn grade(h: &ReplayHead) -> i64 {
    let total = h.n300 as f64 + h.n100 as f64 + h.n50 as f64 + h.miss as f64;
    if total == 0.0 {
        return 0;
    }
    let great = h.n300 as f64 / total;
    let meh = h.n50 as f64 / total;
    let silver = h.mods & (8 | 1024) != 0;
    let clean = h.miss == 0;
    if h.n300 as f64 == total {
        if silver { 7 } else { 6 }
    } else if great > 0.9 && meh <= 0.01 && clean {
        if silver { 5 } else { 4 }
    } else if (great > 0.8 && clean) || great > 0.9 {
        3
    } else if (great > 0.7 && clean) || great > 0.8 {
        2
    } else if great > 0.6 {
        1
    } else {
        0
    }
}

fn keep(src: &Path, store_folder: &Path, hash: &str) -> Result<(), String> {
    let dest = store_folder.join(store_path(hash));
    if dest.is_file() {
        return Ok(());
    }
    if let Some(dir) = dest.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    }
    // copy beside, then swap in, so a half-written copy is never taken for a whole one
    let tmp = dest.with_extension("part");
    fs::copy(src, &tmp).map_err(|e| format!("can't copy {}: {e}", src.display()))?;
    fs::rename(&tmp, &dest).map_err(|e| format!("can't finish {}: {e}", dest.display()))
}

/// One player's osu!standard replays, oldest first, in the same shape the
/// lazer reader gives, so the rest of the app treats them alike.
///
/// Each play's replay file, and its beatmap file when stable still has the
/// very version that was played, is copied into `store_folder` (the app's own
/// store of files, named by hash). A beatmap that was updated or deleted
/// since leaves the play without a beatmap file, and it can't be judged.
pub fn scores(folder: &Path, work_folder: &Path, store_folder: &Path, player: i64) -> Result<Vec<Score>, String> {
    scores_where(folder, work_folder, store_folder, |name| player_id(name) == player)
}

/// The same for every replay saved under one of `names` (capitals aside): the plays of a player who is
/// known by an osu!lazer account and reads osu!stable as well.
pub fn scores_named(folder: &Path, work_folder: &Path, store_folder: &Path, names: &[String]) -> Result<Vec<Score>, String> {
    scores_where(folder, work_folder, store_folder, |name| names.iter().any(|n| same_name(n, name)))
}

fn scores_where(folder: &Path, work_folder: &Path, store_folder: &Path, theirs: impl Fn(&str) -> bool) -> Result<Vec<Score>, String> {
    let (replays, mut memory) = index(folder, work_folder)?;
    let mine: Vec<_> = replays.into_iter().filter(|(_, _, h)| h.mode == 0 && theirs(&h.player)).collect();
    if mine.is_empty() {
        return Ok(Vec::new());
    }
    let listed = read_map_list(folder)?;
    let songs = songs_folder(folder);
    let latest = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(i64::MAX - 86_400) + 86_400;
    let mut learned = false;
    let mut out = Vec::with_capacity(mine.len());
    for (path, hash, head) in mine {
        if !(EARLIEST < head.date && head.date < latest) {
            continue;
        }
        keep(&path, store_folder, &hash)?;
        let map = listed.get(&head.map_md5);
        // the beatmap file, if stable still has the version this replay was played on
        let mut map_hash = memory.maps.get(&head.map_md5).filter(|h| store_folder.join(store_path(h)).is_file()).cloned();
        if map_hash.is_none() {
            if let Some(m) = map {
                let file = songs.join(&m.folder_name).join(&m.file_name);
                if let Ok(bytes) = fs::read(&file) {
                    if md5_hex(&bytes) == head.map_md5 {
                        let h = sha256_hex(&bytes);
                        keep(&file, store_folder, &h)?;
                        memory.maps.insert(head.map_md5.clone(), h.clone());
                        learned = true;
                        map_hash = Some(h);
                    }
                }
            }
        }
        let stats = serde_json::json!({ "great": head.n300, "ok": head.n100, "meh": head.n50, "miss": head.miss });
        out.push(Score {
            online_id: if head.online_id > 0 { head.online_id } else { -1 },
            date: head.date,
            rank: grade(&head),
            accuracy: accuracy(&head),
            max_combo: head.max_combo as i64,
            mods: Some(mods_json(head.mods)),
            statistics: Some(stats.to_string()),
            replay_file: store_path(&hash),
            replay_hash: hash,
            map_file: map_hash.as_deref().map(store_path),
            map_exists: Some(map_hash.is_some()),
            scoreable: Some(map_hash.is_some()),
            map_hash,
            beatmap_in_database: map.is_some(),
            beatmap_id: map.and_then(|m| m.beatmap_id),
            difficulty_name: map.and_then(|m| m.difficulty_name.clone()),
            map_md5: Some(head.map_md5.clone()),
            map_status: map.and_then(|m| lazer_status(m.status)),
            bpm: None,
            length_ms: map.map(|m| m.length_ms),
            artist: map.and_then(|m| m.artist.clone()),
            title: map.and_then(|m| m.title.clone()),
            ar: map.map(|m| m.ar),
            cs: map.map(|m| m.cs),
            od: map.map(|m| m.od),
            replay_exists: Some(true),
        });
    }
    if learned {
        save_memory(work_folder, &memory)?;
    }
    out.sort_by_key(|s| s.date);
    Ok(out)
}

/// The four hit counts of a play, from the statistics as the readers write them.
fn hit_counts(statistics: Option<&str>) -> Option<[i64; 4]> {
    let v: serde_json::Value = serde_json::from_str(statistics?).ok()?;
    let n = |k: &str| v[k].as_i64().unwrap_or(0);
    Some([n("great"), n("ok"), n("meh"), n("miss")])
}

/// Whether two records are the same play: the same replay file, or the same map played at the same second
/// (two seconds' slack) with the same hit counts and the same longest combo. The second test is for a play
/// osu!lazer imported from osu!stable and wrote out again as a file of its own.
pub fn same_play(a: &Score, b: &Score) -> bool {
    if a.replay_hash == b.replay_hash {
        return true;
    }
    let same_map = match (&a.map_md5, &b.map_md5) {
        (Some(x), Some(y)) => x.eq_ignore_ascii_case(y),
        _ => false,
    };
    let counts = hit_counts(a.statistics.as_deref());
    same_map && (a.date - b.date).abs() <= 2 && a.max_combo == b.max_combo && counts.is_some() && counts == hit_counts(b.statistics.as_deref())
}

/// Split the plays read from osu!stable into those to keep and those osu!lazer already has (`from_lazer`),
/// so that no play is counted twice. osu!lazer's copy is the one kept. Returns (kept, repeats).
pub fn split_repeats(from_stable: Vec<Score>, from_lazer: &[Score]) -> (Vec<Score>, Vec<Score>) {
    let mut on_map: HashMap<String, Vec<&Score>> = HashMap::new();
    for s in from_lazer {
        if let Some(md5) = &s.map_md5 {
            on_map.entry(md5.to_lowercase()).or_default().push(s);
        }
    }
    let files: std::collections::HashSet<&str> = from_lazer.iter().map(|s| s.replay_hash.as_str()).collect();
    from_stable.into_iter().partition(|s| {
        let twin = files.contains(s.replay_hash.as_str())
            || s.map_md5.as_ref().and_then(|md5| on_map.get(&md5.to_lowercase())).is_some_and(|list| list.iter().any(|l| same_play(s, l)));
        !twin
    })
}

#[cfg(test)]
mod tests;
