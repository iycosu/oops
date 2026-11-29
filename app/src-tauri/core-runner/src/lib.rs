//! Runs the oO!ps scoring core and reads its answer.
//!
//! The scoring core is written in Python and shipped inside the app as a
//! small separate program (`oops-core`), so players never install Python.
//! The app starts it, hands it file paths, and reads back one line of JSON.
//! It is given no network access by the app and is only ever handed files
//! from the app's own store or the osu! folder, to read.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::Value;

/// How to start the core: a program, and any arguments that must come first.
///
/// In the installed app this is just `oops-core.exe`. In tests it is
/// `python3 core/cli.py`.
#[derive(Debug, Clone)]
pub struct Core {
    pub program: PathBuf,
    pub first_args: Vec<OsString>,
    /// Run at the lowest priority, so it only uses processor time nothing
    /// else wants. For judging many plays in the background.
    pub background: bool,
}

impl Core {
    pub fn program(program: impl Into<PathBuf>) -> Self {
        Core {
            program: program.into(),
            first_args: Vec::new(),
            background: false,
        }
    }

    /// The same core, run at the lowest priority.
    pub fn in_background(&self) -> Self {
        Core {
            background: true,
            ..self.clone()
        }
    }

    /// Run one command and return its answer.
    pub fn run(&self, args: &[OsString]) -> Result<Value, String> {
        if !self.program.is_file() && self.program.components().count() > 1 {
            return Err(format!(
                "the scoring core is missing from this install ({})",
                self.program.display()
            ));
        }
        let mut cmd = Command::new(&self.program);
        cmd.args(&self.first_args)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        quiet(&mut cmd, self.background);
        let out = cmd
            .output()
            .map_err(|e| format!("the scoring core could not be started: {e}"))?;
        let text = String::from_utf8_lossy(&out.stdout);
        let line = text.lines().rev().find(|l| !l.trim().is_empty());
        let Some(line) = line else {
            let err = String::from_utf8_lossy(&out.stderr);
            let tail: String = err.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
            return Err(format!("the scoring core gave no answer. {tail}"));
        };
        let value: Value = serde_json::from_str(line)
            .map_err(|e| format!("the scoring core's answer could not be read: {e}"))?;
        if value.get("ok").and_then(Value::as_bool) != Some(true) {
            let why = value
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("no reason given");
            return Err(format!("the scoring core reported a problem: {why}"));
        }
        Ok(value)
    }

    /// Which core this is: its own version numbers.
    pub fn version(&self) -> Result<Value, String> {
        self.run(&["version".into()])
    }

    /// Judge one play: the replay against its beatmap, by lazer's rules.
    /// Returns the play's header (and its per-note records if asked).
    pub fn judge(&self, replay: &Path, map: &Path, with_notes: bool) -> Result<Value, String> {
        let mut args: Vec<OsString> = vec![
            "judge".into(),
            "--replay".into(),
            replay.into(),
            "--map".into(),
            map.into(),
        ];
        if with_notes {
            args.push("--notes".into());
        }
        self.run(&args)
    }

    /// Everything the Play inspector shows for one play: the judged notes,
    /// the map's objects and measurements, the cursor and every key press.
    pub fn inspect(&self, replay: &Path, map: &Path) -> Result<Value, String> {
        self.run(&[
            "inspect".into(),
            "--replay".into(),
            replay.into(),
            "--map".into(),
            map.into(),
        ])
    }
}

/// On Windows, don't flash a console window each time the core runs, and
/// run background work at idle priority.
#[cfg(windows)]
fn quiet(cmd: &mut Command, background: bool) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;
    cmd.creation_flags(CREATE_NO_WINDOW | if background { IDLE_PRIORITY_CLASS } else { 0 });
}

#[cfg(not(windows))]
fn quiet(_cmd: &mut Command, _background: bool) {}

/// The osu! release the core's pp formula follows, asked from the core itself.
pub fn pp_version(core: &Core) -> Result<String, String> {
    core.version()?
        .get("pp_lazer_version")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or("this scoring core has no pp calculation".to_string())
}

/// How many of the player's plays still wait for pp.
pub fn pp_waiting(core: &Core, conn: &oops_db::Connection, owner_id: i64) -> Result<i64, String> {
    oops_db::pp_remaining(conn, owner_id, &pp_version(core)?)
}

/// Work out pp for up to `limit` of the player's plays that have none yet,
/// newest first, and store it. One run of the core at the lowest priority;
/// call again until `remaining` is 0.
///
/// pp comes from the score as osu!lazer saved it (accuracy, combo, hit
/// counts, mods) and the beatmap file; the replay isn't needed. A play that
/// can't have a number is stored with the reason, so it isn't tried again:
/// `failed` (lazer gives failed plays no pp), `map_gone`, `map`, `mod`, `score`.
pub fn pp_step(
    core: &Core,
    conn: &oops_db::Connection,
    owner_id: i64,
    folders: &[&Path],
    work_folder: &Path,
    limit: i64,
    now: i64,
) -> Result<JudgeProgress, String> {
    let version = pp_version(core)?;
    let waiting = oops_db::to_pp(conn, owner_id, &version, limit)?;
    let find = |hash: &str| {
        let rel = oops_lazer_reader::store_path(hash);
        folders.iter().map(|f| f.join(&rel)).find(|p| p.is_file())
    };
    let none = |hash: &str, why: &str| oops_db::save_pp(conn, hash, &version, None, Some(why), None, now);
    let mut list = Vec::new();
    for p in &waiting {
        if p.rank == Some(-1) {
            none(&p.replay_hash, "failed")?;
            continue;
        }
        let Some(map) = p.map_hash.as_deref().and_then(find) else {
            none(&p.replay_hash, "map_gone")?;
            continue;
        };
        let (Some(accuracy), Some(max_combo)) = (p.accuracy, p.max_combo) else {
            none(&p.replay_hash, "score")?;
            continue;
        };
        list.push(serde_json::json!({
            "id": p.replay_hash, "map": map, "mods": p.mods.as_deref().unwrap_or("[]"),
            "accuracy": accuracy, "max_combo": max_combo, "statistics": p.statistics.as_deref().unwrap_or("{}"),
        }));
    }
    if !list.is_empty() {
        std::fs::create_dir_all(work_folder)
            .map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
        let list_file = work_folder.join("pp-list.json");
        std::fs::write(&list_file, Value::Array(list).to_string())
            .map_err(|e| format!("can't write {}: {e}", list_file.display()))?;
        let answer = core
            .in_background()
            .run(&["pp-many".into(), "--list".into(), list_file.clone().into()]);
        let _ = std::fs::remove_file(&list_file);
        let answer = answer?;
        for item in answer["results"].as_array().into_iter().flatten() {
            let Some(id) = item["id"].as_str() else { continue };
            match item["pp"].as_f64() {
                Some(pp) => oops_db::save_pp(conn, id, &version, Some(pp), None, item["stars"].as_f64(), now)?,
                None => none(id, item["why"].as_str().unwrap_or("score"))?,
            }
        }
    }
    Ok(JudgeProgress {
        done_now: waiting.len() as i64,
        remaining: oops_db::pp_remaining(conn, owner_id, &version)?,
    })
}

/// How far the judging of a player's plays has got.
#[derive(Debug, serde::Serialize, PartialEq)]
pub struct JudgeProgress {
    /// plays handled by this call
    pub done_now: i64,
    /// plays still waiting
    pub remaining: i64,
}

/// The core's output format, asked once from the core itself.
pub fn core_format(core: &Core) -> Result<i64, String> {
    core.version()?
        .get("format_version")
        .and_then(Value::as_i64)
        .ok_or("the scoring core did not say which output format it uses".to_string())
}

/// How many of the player's plays still wait to be judged.
pub fn judge_waiting(core: &Core, conn: &oops_db::Connection, owner_id: i64) -> Result<i64, String> {
    oops_db::judge_remaining(conn, owner_id, core_format(core)?)
}

/// Judge up to `limit` of the player's plays that haven't been judged yet,
/// newest first, and store each play's header. One run of the core, on one
/// processor core, at the lowest priority.
///
/// Meant to be called again and again until `remaining` is 0, so the work
/// can be paused at any point and picks up where it stopped.
///
/// A play whose files are gone is stored as "can't be judged" with the
/// reason, so it isn't tried again every time.
pub fn judge_step(
    core: &Core,
    conn: &oops_db::Connection,
    owner_id: i64,
    folders: &[&Path],
    work_folder: &Path,
    limit: i64,
    now: i64,
) -> Result<JudgeProgress, String> {
    let format = core_format(core)?;
    let waiting = oops_db::to_judge(conn, owner_id, format, limit)?;
    let find = |hash: &str| {
        let rel = oops_lazer_reader::store_path(hash);
        folders.iter().map(|f| f.join(&rel)).find(|p| p.is_file())
    };
    let cant = |hash: &str, reason: &str| {
        let header = serde_json::json!({ "judged": false, "reasons": [reason] }).to_string();
        oops_db::save_judged(conn, hash, format, false, &header, now)
    };
    let mut list = Vec::new();
    for (replay_hash, map_hash) in &waiting {
        let Some(replay) = find(replay_hash) else {
            cant(replay_hash, "replay_gone")?;
            continue;
        };
        let Some(map) = map_hash.as_deref().and_then(find) else {
            cant(replay_hash, "map_gone")?;
            continue;
        };
        list.push(serde_json::json!({ "id": replay_hash, "replay": replay, "map": map }));
    }
    if !list.is_empty() {
        std::fs::create_dir_all(work_folder)
            .map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
        let list_file = work_folder.join("judge-list.json");
        std::fs::write(&list_file, Value::Array(list).to_string())
            .map_err(|e| format!("can't write {}: {e}", list_file.display()))?;
        let answer = core
            .in_background()
            .run(&["judge-many".into(), "--list".into(), list_file.clone().into()]);
        let _ = std::fs::remove_file(&list_file);
        let answer = answer?;
        for item in answer["results"].as_array().into_iter().flatten() {
            let Some(id) = item["id"].as_str() else { continue };
            match item.get("header") {
                Some(header) => {
                    let ok = header["judged"].as_bool() == Some(true);
                    oops_db::save_judged(conn, id, format, ok, &header.to_string(), now)?;
                }
                None => {
                    let header = serde_json::json!({
                        "judged": false, "reasons": ["unreadable"],
                        "error": item["error"].as_str().unwrap_or(""),
                    });
                    oops_db::save_judged(conn, id, format, false, &header.to_string(), now)?;
                }
            }
        }
    }
    Ok(JudgeProgress {
        done_now: waiting.len() as i64,
        remaining: oops_db::judge_remaining(conn, owner_id, format)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The core as a plain Python script, from the repository.
    fn core() -> Core {
        let cli = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../core/cli.py");
        Core {
            program: "python3".into(),
            first_args: vec![cli.into()],
            background: false,
        }
    }

    #[test]
    fn the_core_answers_with_its_version() {
        let v = core().version().unwrap();
        assert!(v["format_version"].as_i64().unwrap() >= 1);
    }

    #[test]
    fn a_missing_file_is_a_readable_error() {
        let err = core()
            .judge(Path::new("nope.osr"), Path::new("nope.osu"), false)
            .unwrap_err();
        assert!(err.contains("nope.osr"), "{err}");
    }

    #[test]
    fn a_missing_core_says_so() {
        let err = Core::program("/nowhere/at/all/oops-core.exe")
            .version()
            .unwrap_err();
        assert!(err.contains("missing from this install"), "{err}");
    }

    #[test]
    fn a_players_plays_are_judged_in_steps_and_stored() {
        let Some(data) = std::env::var_os("OOPS_TEST_DATA").map(PathBuf::from) else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let dir = std::env::temp_dir().join(format!("oops-judge-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut conn = oops_db::open(&dir.join("oops.db")).unwrap();
        let scores = oops_lazer_reader::scores(&data.join("client.realm"), 4049894, None).unwrap();
        // keep the test short: the newest 40 plays plus every play the test data has files for
        let picks: Value =
            serde_json::from_str(&std::fs::read_to_string(data.join("picks.json")).unwrap()).unwrap();
        let picked: Vec<&str> = picks.as_array().unwrap().iter().map(|p| p["replay_hash"].as_str().unwrap()).collect();
        let n = scores.len();
        let some: Vec<_> = scores
            .into_iter()
            .enumerate()
            .filter(|(i, s)| *i + 40 >= n || picked.contains(&s.replay_hash.as_str()))
            .map(|(_, s)| s)
            .collect();
        oops_db::sync_plays(&mut conn, 4049894, 4049894, &some, None, 1).unwrap();
        let total = some.len() as i64;
        let core = core();
        assert_eq!(judge_waiting(&core, &conn, 4049894).unwrap(), total);
        let mut left = total;
        let mut steps = 0;
        while left > 0 {
            let p = judge_step(&core, &conn, 4049894, &[&data], &dir, 15, 2).unwrap();
            assert!(p.done_now > 0 && p.remaining < left);
            left = p.remaining;
            steps += 1;
        }
        assert!(steps >= 3);
        let list = oops_db::plays(&conn, 4049894).unwrap();
        let stats: Vec<Value> = list.iter().map(|p| serde_json::from_str(p.stats.as_deref().unwrap()).unwrap()).collect();
        let judged = stats.iter().filter(|s| s["judged"] == true).count();
        let gone = stats.iter().filter(|s| s["reasons"][0] == "replay_gone" || s["reasons"][0] == "map_gone").count();
        assert!(judged >= 5, "the plays with files in the test data are judged: {judged}");
        assert_eq!(judged + gone, list.len());
        assert!(stats.iter().filter(|s| s["judged"] == true).all(|s| s["unstable_rate"].as_f64().unwrap() > 20.0));
        assert!(!dir.join("judge-list.json").exists(), "the work file is cleaned up");
        // pp for the same plays: a number for those whose map is in the test data, a reason for the rest
        let mut left = pp_waiting(&core, &conn, 4049894).unwrap();
        assert_eq!(left, total);
        while left > 0 {
            let p = pp_step(&core, &conn, 4049894, &[&data], &dir, 25, 4).unwrap();
            assert!(p.done_now > 0 && p.remaining < left);
            left = p.remaining;
        }
        let list = oops_db::plays(&conn, 4049894).unwrap();
        let with_pp = list.iter().filter(|p| p.pp.is_some()).count();
        assert!(with_pp >= 5, "plays on the test maps have pp: {with_pp}");
        assert!(list.iter().all(|p| p.pp.is_some() != p.pp_why.is_some()), "each play has a number or a reason, never both");
        assert!(list.iter().filter_map(|p| p.pp).all(|pp| pp > 1.0 && pp < 1000.0));
        assert!(list.iter().any(|p| p.pp_why.as_deref() == Some("map_gone")));
        assert!(!dir.join("pp-list.json").exists());
        // the judged plays tell the app which maps (with which mods) the model must score
        let maps = oops_db::maps_to_score(&conn, 4049894, "fit-v13", 1, -1).unwrap();
        assert!(maps.len() >= 5 && maps.len() <= judged, "{} maps for {judged} judged plays", maps.len());
        assert!(maps.iter().any(|m| m.mods == "HDDT") && maps.iter().any(|m| m.mods == "NM"));
        // nothing is judged twice
        assert_eq!(judge_step(&core, &conn, 4049894, &[&data], &dir, 15, 3).unwrap(), JudgeProgress { done_now: 0, remaining: 0 });
    }

    #[test]
    fn a_real_play_is_judged() {
        let Some(data) = std::env::var_os("OOPS_TEST_DATA").map(PathBuf::from) else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let picks: Value =
            serde_json::from_str(&std::fs::read_to_string(data.join("picks.json")).unwrap()).unwrap();
        let p = &picks[0];
        let out = core()
            .judge(
                &data.join(p["replay_file"].as_str().unwrap()),
                &data.join(p["map_file"].as_str().unwrap()),
                false,
            )
            .unwrap();
        let h = &out["header"];
        assert_eq!(h["judged"], true);
        assert_eq!(h["replay_sha256"], p["replay_hash"]);
        assert!(h["unstable_rate"].as_f64().unwrap() > 20.0);
        assert!(out.get("notes").is_none());
        // the inspector's view of the same play
        let full = core()
            .inspect(
                &data.join(p["replay_file"].as_str().unwrap()),
                &data.join(p["map_file"].as_str().unwrap()),
            )
            .unwrap();
        assert_eq!(full["header"]["replay_sha256"], p["replay_hash"]);
        assert!(full["frames"].as_array().unwrap().len() > 1000);
        // facts cover every object (spinners too); notes cover circles and sliders
        assert!(full["notes"].as_array().unwrap().len() <= full["facts"].as_array().unwrap().len());
        assert_eq!(full["objects"].as_array().unwrap().len(), full["facts"].as_array().unwrap().len());
    }
}
