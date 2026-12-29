//! The "Claude link folder" (iyc 2026-12-28): a folder the player chose, where Claude drops a prediction
//! request or a training session as a file and the app answers with a file.
//!
//! Inside it the app makes two folders: `to app` (Claude writes, the app only reads) and `from app` (the app
//! writes its replies). A file is `<id>.json`; the reply has the same name.
//!
//! This crate finds the files, reads them as text, writes the replies and remembers which ids were handled.
//! What a file says is read by the screens' own parsers, the ones the Pasted session box uses.
//!
//! Safety:
//! - A file is data. Nothing in it is run, and nothing in it names a path: a reply's name comes from the
//!   name of a file this crate itself found in `to app`.
//! - Only ordinary files directly in `to app` are read. Links are not followed, neither for a file nor for
//!   the two folders. Files over 1 MB are ignored without being opened.
//! - Nothing in `to app` is ever changed.
//!
//! So the folders don't grow, the link's own files are deleted once they are over 48 hours old (`tidy`; iyc
//! 2026-12-29). A file still waiting to be handled is kept however old it is, and so is anything else.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use serde_json::{Value, json};

/// The saved setting: `{"on": bool, "folder": "<path>"}`. Nothing saved means off.
pub const SETTING: &str = "claude_link";
pub const TO_APP: &str = "to app";
pub const FROM_APP: &str = "from app";
/// A larger file is ignored.
pub const MAX_BYTES: u64 = 1024 * 1024;
/// How long a file has to stay unchanged before one that can't be read is reported as broken.
pub const SETTLE: Duration = Duration::from_secs(5);
/// How often the folder is looked at.
pub const POLL: Duration = Duration::from_secs(1);
/// How long handled files and their replies are kept.
pub const KEEP: Duration = Duration::from_secs(48 * 3600);
/// How often old files are looked for; the first time is when the link starts.
const TIDY_EVERY: Duration = Duration::from_secs(3600);
/// The list of handled ids, in the app's own data folder.
pub const HANDLED_FILE: &str = "claude-link.json";
const HANDLED_KEY: &str = "handled";

/// The folder from the saved settings; None while the link is off or no folder was chosen.
pub fn chosen_folder(settings: &[Value]) -> Option<PathBuf> {
    let value = &settings.iter().find(|s| s["id"] == SETTING)?["value"];
    let folder = value["folder"].as_str()?.trim();
    (value["on"] == true && !folder.is_empty()).then(|| PathBuf::from(folder))
}

/// A file waiting to be handled.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Waiting {
    pub id: String,
    /// None when the file could not be read as text.
    pub text: Option<String>,
    /// The file has not changed for `SETTLE`: if it still can't be read, it is broken and not half-written.
    pub settled: bool,
}

struct Seen {
    modified: Option<SystemTime>,
    bytes: u64,
    since: Instant,
}

/// One link folder being watched.
pub struct Link {
    to_app: PathBuf,
    from_app: PathBuf,
    record: PathBuf,
    /// id -> when it was handled, in seconds since 1970
    handled: HashMap<String, u64>,
    seen: HashMap<String, Seen>,
    tidied: Option<Instant>,
}

/// Windows does not tell `A.json` from `a.json`, so neither do the ids.
fn same(id: &str) -> String {
    id.to_lowercase()
}

fn unix(t: SystemTime) -> u64 {
    t.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn plain_folder(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => Ok(()),
        Ok(_) => Err(format!("{} is not an ordinary folder", path.display())),
        Err(_) => fs::create_dir(path).map_err(|e| format!("can't create {}: {e}", path.display())),
    }
}

impl Link {
    /// Start on a folder: check it, make the two folders inside it and read which ids were handled before.
    /// `data` is the app's own data folder; `never` are folders the link may not be in or around (osu!'s own).
    pub fn open(folder: &Path, data: &Path, never: &[PathBuf]) -> Result<Link, String> {
        if !folder.is_absolute() {
            return Err("Give the folder's whole path, for example C:\\Users\\you\\Documents\\app link.".to_string());
        }
        if !folder.is_dir() {
            return Err(format!("There is no folder at {}.", folder.display()));
        }
        let real = |p: &Path| fs::canonicalize(p).ok();
        let here = real(folder).ok_or_else(|| format!("can't open {}", folder.display()))?;
        for no in never.iter().filter_map(|p| real(p)) {
            if here.starts_with(&no) || no.starts_with(&here) {
                return Err("That folder is part of an osu! folder, or has one inside it. oO!ps never writes there: choose another.".to_string());
            }
        }
        // a record that can't be read stops the link: without it, old files would be handled again
        let record = data.join(HANDLED_FILE);
        let handled = oops_store::load_list(&record, HANDLED_KEY)?.iter().filter_map(|h| Some((same(h["id"].as_str()?), h["at"].as_u64().unwrap_or(0)))).collect();
        let link = Link { to_app: folder.join(TO_APP), from_app: folder.join(FROM_APP), record, handled, seen: HashMap::new(), tidied: None };
        link.folders()?;
        Ok(link)
    }

    fn folders(&self) -> Result<(), String> {
        plain_folder(&self.to_app)?;
        plain_folder(&self.from_app)
    }

    pub fn to_app(&self) -> &Path {
        &self.to_app
    }

    pub fn from_app(&self) -> &Path {
        &self.from_app
    }

    /// The ids in `to app` that were not handled yet, oldest file first. Opens no file.
    pub fn look(&mut self) -> Result<Vec<String>, String> {
        self.look_at(Instant::now())
    }

    fn look_at(&mut self, now: Instant) -> Result<Vec<String>, String> {
        self.folders()?;
        if self.tidied.is_none_or(|t| now.duration_since(t) >= TIDY_EVERY) {
            self.tidied = Some(now);
            self.tidy(unix(SystemTime::now()));
        }
        let entries = fs::read_dir(&self.to_app).map_err(|e| format!("can't read {}: {e}", self.to_app.display()))?;
        let mut found: Vec<(Option<SystemTime>, String)> = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.extension().is_some_and(|x| x.eq_ignore_ascii_case("json")) {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if !meta.is_file() || meta.len() > MAX_BYTES || self.handled.contains_key(&same(&id)) {
                continue;
            }
            let (modified, bytes) = (meta.modified().ok(), meta.len());
            let seen = self.seen.entry(id.clone()).or_insert(Seen { modified, bytes, since: now });
            if (seen.modified, seen.bytes) != (modified, bytes) {
                *seen = Seen { modified, bytes, since: now };
            }
            found.push((modified, id));
        }
        found.sort();
        Ok(found.into_iter().map(|(_, id)| id).collect())
    }

    /// Delete the link's own files that are over 48 hours old at `now` (seconds since 1970):
    /// - in `to app`: files that were handled (48 hours after that), half-written `.tmp` files, and `.json`
    ///   files too large to be read;
    /// - in `from app`: the app's replies, and `.json.tmp` files a crash left.
    ///
    /// A request or session not handled yet stays, and so does its "working" reply. Any other file, folder or
    /// link stays too. One that can't be deleted just now is tried again an hour later. The ids stay noted
    /// as handled.
    fn tidy(&self, now: u64) {
        let old = |at: u64| now.saturating_sub(at) > KEEP.as_secs();
        for (folder, replies) in [(&self.to_app, false), (&self.from_app, true)] {
            for path in fs::read_dir(folder).into_iter().flatten().flatten().map(|e| e.path()) {
                let Ok(meta) = fs::symlink_metadata(&path) else { continue };
                let Ok(changed) = meta.modified().map(unix) else { continue };
                if !meta.is_file() || !old(changed) {
                    continue;
                }
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
                let lower = name.to_lowercase();
                let go = if let Some(id) = lower.strip_suffix(".json") {
                    let handled = self.handled.get(id);
                    if replies {
                        let waiting = handled.is_none() && self.to_app.join(name).exists();
                        !waiting && is_reply(&path)
                    } else {
                        handled.map_or(meta.len() > MAX_BYTES, |at| old(*at))
                    }
                } else {
                    lower.ends_with(if replies { ".json.tmp" } else { ".tmp" })
                };
                if go {
                    let _ = fs::remove_file(&path);
                }
            }
        }
    }

    /// The waiting files with their text.
    pub fn waiting(&mut self) -> Result<Vec<Waiting>, String> {
        self.waiting_at(Instant::now())
    }

    fn waiting_at(&mut self, now: Instant) -> Result<Vec<Waiting>, String> {
        let ids = self.look_at(now)?;
        let mut out = Vec::new();
        for id in ids {
            if self.answered(&id) {
                // answered, but the app closed before it could note that down
                self.note(&id, "answered")?;
                continue;
            }
            let settled = self.seen.get(&id).is_some_and(|s| now.duration_since(s.since) >= SETTLE);
            out.push(Waiting { text: self.read(&id), id, settled });
        }
        Ok(out)
    }

    fn read(&self, id: &str) -> Option<String> {
        let file = fs::File::open(self.to_app.join(format!("{id}.json"))).ok()?;
        let mut bytes = Vec::new();
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
        (bytes.len() as u64 <= MAX_BYTES).then(|| String::from_utf8(bytes).ok()).flatten()
    }

    /// Whether `from app` already holds a final reply to this id.
    fn answered(&self, id: &str) -> bool {
        let path = self.from_app.join(format!("{id}.json"));
        if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
            return false;
        }
        let reply: Value = fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
        reply["id"] == id && (reply["status"] == "done" || reply["status"] == "error")
    }

    fn note(&mut self, id: &str, status: &str) -> Result<(), String> {
        let at = unix(SystemTime::now());
        self.handled.insert(same(id), at);
        oops_store::save_item(&self.record, HANDLED_KEY, json!({ "id": id, "status": status, "at": at }))
    }

    /// Write the reply to a file this link found. "working" may be followed by another; "done" and "error"
    /// are final, and the id is then never handled again. Written as `.tmp` first and then renamed.
    pub fn reply(&mut self, id: &str, reply: &Reply) -> Result<(), String> {
        if !self.seen.contains_key(id) {
            return Err(format!("no file named {id}.json was found in the link folder"));
        }
        if self.handled.contains_key(&same(id)) {
            return Err(format!("{id} was already answered"));
        }
        let last = match reply.status {
            "working" => false,
            "done" | "error" => true,
            other => return Err(format!("{other} is not a reply's status")),
        };
        self.folders()?;
        let text = serde_json::to_string_pretty(&reply.body(id)).map_err(|e| e.to_string())?;
        let (tmp, path) = (self.from_app.join(format!("{id}.json.tmp")), self.from_app.join(format!("{id}.json")));
        let _ = fs::remove_file(&tmp); // one left by a crash; also makes sure a link is never written through
        let write = || -> std::io::Result<()> {
            let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
            std::io::Write::write_all(&mut file, text.as_bytes())
        };
        write().map_err(|e| format!("can't write {}: {e}", tmp.display()))?;
        // someone may be reading the "working" reply at this moment, which can hold up the swap on Windows
        let mut tries = 0;
        while let Err(e) = fs::rename(&tmp, &path) {
            tries += 1;
            if tries >= 10 {
                let _ = fs::remove_file(&tmp);
                return Err(format!("can't write {}: {e}", path.display()));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if last { self.note(id, reply.status) } else { Ok(()) }
    }
}

/// Whether a file in `from app` is a reply this app wrote, and not something put there by hand.
fn is_reply(path: &Path) -> bool {
    let reply: Value = fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    reply["id"].as_str().is_some_and(|id| path.file_stem().is_some_and(|s| s == id)) && reply["status"].is_string() && reply["app_version"].is_string()
}

/// What the app answers.
pub struct Reply<'a> {
    /// "working", "done" or "error"
    pub status: &'a str,
    pub error: Option<&'a str>,
    /// for a prediction request, what prediction-answers.json holds
    pub answers: Option<&'a Value>,
    pub app_version: &'a str,
    /// the model and core, as the app writes them everywhere; None when the core gave no answer
    pub model_stamp: Option<&'a str>,
}

impl Reply<'_> {
    fn body(&self, id: &str) -> Value {
        let mut out = json!({ "id": id, "status": self.status, "app_version": self.app_version, "model_stamp": self.model_stamp });
        if let Some(e) = self.error {
            out["error"] = e.into();
        }
        if let Some(a) = self.answers {
            out["answers"] = a.clone();
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A made-up PC: the link folder and the app's data folder.
    fn place(test: &str) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("oops-link-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (link, data) = (dir.join("app link"), dir.join("data"));
        fs::create_dir_all(&link).unwrap();
        fs::create_dir_all(&data).unwrap();
        (link, data)
    }

    fn done(answers: Option<&Value>) -> Reply<'_> {
        Reply { status: "done", error: None, answers, app_version: "0.4.0", model_stamp: Some("fit-v16 (core 1.0.25)") }
    }

    fn ids(link: &mut Link) -> Vec<String> {
        link.waiting().unwrap().into_iter().map(|w| w.id).collect()
    }

    #[test]
    fn it_is_off_until_switched_on_with_a_folder() {
        let with = |v: Value| chosen_folder(&[json!({ "id": SETTING, "value": v })]);
        assert_eq!(chosen_folder(&[]), None);
        assert_eq!(with(json!({ "on": false, "folder": "/x" })), None);
        assert_eq!(with(json!({ "on": true, "folder": "  " })), None);
        assert_eq!(with(json!({ "on": "yes", "folder": "/x" })), None);
        assert_eq!(with(json!({ "on": true, "folder": " /x " })), Some(PathBuf::from("/x")));
    }

    #[test]
    fn the_two_folders_are_made_and_only_json_files_directly_in_one_are_found() {
        let (dir, data) = place("found");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        assert!(dir.join("to app").is_dir() && dir.join("from app").is_dir());
        let to = dir.join("to app");
        fs::write(to.join("a.json"), "{}").unwrap();
        fs::write(to.join("b.json.tmp"), "{}").unwrap();
        fs::write(to.join("c.txt"), "{}").unwrap();
        fs::create_dir(to.join("d.json")).unwrap();
        fs::write(to.join("d.json/e.json"), "{}").unwrap();
        fs::write(dir.join("from app/f.json"), "{}").unwrap();
        fs::write(dir.join("g.json"), "{}").unwrap();
        assert_eq!(link.waiting().unwrap(), vec![Waiting { id: "a".into(), text: Some("{}".into()), settled: false }]);
    }

    #[test]
    fn a_file_over_1_mb_is_ignored_and_one_of_exactly_1_mb_is_not() {
        let (dir, data) = place("large");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        fs::write(dir.join("to app/large.json"), vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        assert!(ids(&mut link).is_empty());
        fs::write(dir.join("to app/just.json"), vec![b' '; MAX_BYTES as usize]).unwrap();
        assert_eq!(ids(&mut link), vec!["just"]);
    }

    #[test]
    fn a_reply_is_written_whole_and_the_request_is_left_alone() {
        let (dir, data) = place("reply");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        let asked = dir.join("to app/2026-12-28-slider-tech-request.json");
        fs::write(&asked, "{\"x\": 1}").unwrap();
        let id = ids(&mut link).remove(0);
        let read = || serde_json::from_slice::<Value>(&fs::read(dir.join("from app").join(format!("{id}.json"))).unwrap()).unwrap();
        link.reply(&id, &Reply { status: "working", ..done(None) }).unwrap();
        assert_eq!(read()["status"], "working");
        assert_eq!(ids(&mut link), vec![id.clone()], "a file being worked on is not handled yet");
        link.reply(&id, &done(Some(&json!({ "maps": [1] })))).unwrap();
        assert_eq!(read(), json!({ "id": id, "status": "done", "app_version": "0.4.0", "model_stamp": "fit-v16 (core 1.0.25)", "answers": { "maps": [1] } }));
        assert_eq!(fs::read_dir(dir.join("from app")).unwrap().count(), 1, "no .tmp is left");
        assert_eq!(fs::read_to_string(&asked).unwrap(), "{\"x\": 1}");
        assert!(ids(&mut link).is_empty());
        assert!(link.reply(&id, &done(None)).is_err(), "answered once");
    }

    #[test]
    fn a_handled_id_stays_handled_after_a_restart_even_when_the_reply_is_gone() {
        let (dir, data) = place("restart");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        for id in ["one", "two"] {
            fs::write(dir.join(format!("to app/{id}.json")), "{}").unwrap();
        }
        assert_eq!(ids(&mut link).len(), 2);
        link.reply("one", &done(None)).unwrap();
        link.reply("two", &Reply { status: "working", ..done(None) }).unwrap(); // and the app closes
        fs::remove_file(dir.join("from app/one.json")).unwrap();
        fs::write(dir.join("to app/one.json"), "{\"changed\": true}").unwrap();
        let mut again = Link::open(&dir, &data, &[]).unwrap();
        assert_eq!(ids(&mut again), vec!["two"], "only the one that never got its answer");
    }

    #[test]
    fn a_final_reply_counts_as_handled_when_the_record_missed_it() {
        let (dir, data) = place("record");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        fs::write(dir.join("to app/one.json"), "{}").unwrap();
        ids(&mut link);
        link.reply("one", &done(None)).unwrap();
        fs::remove_file(data.join(HANDLED_FILE)).unwrap();
        let mut again = Link::open(&dir, &data, &[]).unwrap();
        assert!(ids(&mut again).is_empty());
        assert!(fs::read_to_string(data.join(HANDLED_FILE)).unwrap().contains("\"one\""), "and it is noted down again");
    }

    /// Make a file look as if it was last changed this many hours ago.
    fn age(path: &Path, hours: u64) {
        let t = SystemTime::now() - Duration::from_secs(hours * 3600);
        fs::File::options().write(true).open(path).unwrap().set_modified(t).unwrap();
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut n: Vec<_> = fs::read_dir(folder).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        n.sort();
        n
    }

    #[test]
    fn what_was_handled_over_48_hours_ago_is_deleted_at_the_next_start_and_not_repeated() {
        let (dir, data) = place("tidy");
        let (to, from) = (dir.join("to app"), dir.join("from app"));
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        for id in ["Old", "fresh"] {
            fs::write(to.join(format!("{id}.json")), "{}").unwrap();
        }
        ids(&mut link);
        link.reply("Old", &done(None)).unwrap();
        link.reply("fresh", &done(None)).unwrap();
        age(&to.join("Old.json"), 49);
        age(&from.join("Old.json"), 49);
        let later = |link: &Link, hours: u64| link.tidy(unix(SystemTime::now()) + hours * 3600);
        later(&link, 0);
        assert_eq!(names(&to), ["Old.json", "fresh.json"], "an old file handled just now is kept: 48 hours count from the handling");
        // two days pass and the app starts again
        let record = data.join(HANDLED_FILE);
        oops_store::save_item(&record, HANDLED_KEY, json!({ "id": "Old", "status": "done", "at": unix(SystemTime::now()) - 49 * 3600 })).unwrap();
        let mut again = Link::open(&dir, &data, &[]).unwrap();
        assert!(ids(&mut again).is_empty());
        assert_eq!((names(&to), names(&from)), (vec!["fresh.json".to_string()], vec!["fresh.json".to_string()]));
        fs::write(to.join("Old.json"), "{}").unwrap();
        assert!(ids(&mut again).is_empty(), "the id is still known as handled");
        later(&again, 47);
        assert_eq!(names(&from), ["fresh.json"]);
        later(&again, 49);
        assert!(names(&from).is_empty() && names(&to).is_empty());
    }

    #[test]
    fn only_the_links_own_leftovers_are_deleted() {
        let (dir, data) = place("keep");
        let (to, from) = (dir.join("to app"), dir.join("from app"));
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        fs::write(to.join("waiting.json"), "{}").unwrap();
        ids(&mut link);
        link.reply("waiting", &Reply { status: "working", ..done(None) }).unwrap();
        fs::write(to.join("half.tmp"), "{").unwrap();
        fs::write(to.join("half2.json.tmp"), "{").unwrap();
        fs::write(to.join("huge.json"), vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        fs::write(to.join("notes.txt"), "mine").unwrap();
        fs::write(from.join("crash.json.tmp"), "{").unwrap();
        fs::write(from.join("mine.json"), "{\"id\": \"other\"}").unwrap();
        fs::write(from.join("mine.tmp"), "mine").unwrap();
        fs::write(dir.join("beside.json"), "{}").unwrap();
        fs::create_dir(to.join("folder.json")).unwrap();
        link.tidy(unix(SystemTime::now()) + 47 * 3600);
        assert_eq!(names(&to).len(), 6, "nothing goes before 48 hours");
        link.tidy(unix(SystemTime::now()) + 1000 * 3600);
        assert_eq!(names(&to), ["folder.json", "notes.txt", "waiting.json"]);
        assert_eq!(names(&from), ["mine.json", "mine.tmp", "waiting.json"]);
        assert!(dir.join("beside.json").exists());
        assert_eq!(ids(&mut link), vec!["waiting"], "however long the app was closed");
    }

    #[test]
    fn a_damaged_record_stops_the_link_instead_of_repeating_everything() {
        let (dir, data) = place("damaged");
        fs::write(data.join(HANDLED_FILE), "{ not json").unwrap();
        assert!(Link::open(&dir, &data, &[]).is_err());
    }

    #[test]
    fn a_file_settles_after_five_quiet_seconds_and_a_change_starts_them_again() {
        let (dir, data) = place("settle");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        let file = dir.join("to app/half.json");
        fs::write(&file, "{\"oops").unwrap();
        let start = Instant::now();
        let settled = |link: &mut Link, s: u64| link.waiting_at(start + Duration::from_secs(s)).unwrap()[0].settled;
        assert!(!settled(&mut link, 0));
        assert!(!settled(&mut link, 4));
        fs::write(&file, "{\"oops_training_session\": 1").unwrap();
        assert!(!settled(&mut link, 6));
        assert!(!settled(&mut link, 10));
        assert!(settled(&mut link, 11));
    }

    #[test]
    fn text_that_is_not_utf_8_is_passed_on_as_unreadable() {
        let (dir, data) = place("bytes");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        fs::write(dir.join("to app/odd.json"), [0xff, 0xfe, 0x7b]).unwrap();
        assert_eq!(link.waiting().unwrap()[0].text, None);
    }

    #[test]
    fn a_reply_goes_only_to_a_file_that_was_found() {
        let (dir, data) = place("names");
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        for id in ["../evil", "..", "never-seen", "/etc/x", "C:x"] {
            assert!(link.reply(id, &done(None)).is_err(), "{id}");
        }
        assert_eq!(fs::read_dir(dir.join("from app")).unwrap().count(), 0);
    }

    #[test]
    fn folders_that_can_not_be_used_say_why() {
        let (dir, data) = place("folders");
        let osu = dir.join("osu");
        fs::create_dir_all(osu.join("files")).unwrap();
        let why = |p: &Path, never: &[PathBuf]| Link::open(p, &data, never).err().unwrap();
        assert!(why(Path::new("app link"), &[]).contains("whole path"));
        assert!(why(&dir.join("nothing"), &[]).contains("There is no folder"));
        for bad in [&osu, &osu.join("files"), &dir] {
            assert!(why(bad, &[osu.clone()]).contains("osu! folder"));
            assert!(!bad.join("to app").exists(), "nothing is made there");
        }
        // a folder that only starts with the same letters is another folder
        let near = dir.join("osu!persoimprove");
        fs::create_dir(&near).unwrap();
        assert!(Link::open(&near, &data, &[osu]).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        use std::os::unix::fs::symlink;
        let (dir, data) = place("links");
        let outside = data.join("secret.json");
        fs::write(&outside, "{\"secret\": 1}").unwrap();
        let mut link = Link::open(&dir, &data, &[]).unwrap();
        symlink(&outside, dir.join("to app/a.json")).unwrap();
        assert!(ids(&mut link).is_empty());
        fs::write(dir.join("to app/b.json"), "{}").unwrap();
        ids(&mut link);
        symlink(&outside, dir.join("from app/b.json.tmp")).unwrap();
        symlink(&outside, dir.join("from app/b.json")).unwrap();
        link.reply("b", &done(None)).unwrap();
        assert_eq!(fs::read_to_string(&outside).unwrap(), "{\"secret\": 1}");
        // and a "from app" that is itself a link is refused
        fs::remove_dir_all(dir.join("from app")).unwrap();
        symlink(&data, dir.join("from app")).unwrap();
        assert!(link.look().is_err());
        assert!(Link::open(&dir, &data, &[]).is_err());
    }
}
