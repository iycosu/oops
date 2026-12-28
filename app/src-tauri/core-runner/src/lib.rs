//! Runs the oO!ps scoring core and reads its answer.
//!
//! The scoring core is written in Python and shipped inside the app as a
//! small separate program (`oops-core`), so players never install Python.
//! The app starts it, hands it file paths, and reads back one line of JSON.
//! It is given no network access by the app and is only ever handed files
//! from the app's own store or the osu! folder, to read.

use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::Value;

/// How long any run of the core may take when nothing closer is said. It is only there so that
/// nothing can hold the app up for good.
pub const DEFAULT_LIMIT: Duration = Duration::from_secs(900);

/// How long the core may take over one play or one map run alone, at normal priority. Far above
/// anything seen: a long map takes seconds. It is there for the map that never ends.
pub const SINGLE_LIMIT: Duration = Duration::from_secs(180);

/// How long a run of the core over a list of `items` plays or maps may take.
pub fn list_limit(items: usize) -> Duration {
    Duration::from_secs(120 + 30 * items as u64)
}

/// How an answer that was given up on begins, so it can be told apart from other failures.
pub const TOO_LONG: &str = "the scoring core took too long";

/// What running one worker's share of a list gave.
#[derive(Debug, Default)]
pub struct ShareOutcome {
    /// the core's answers: one for the whole share, or one per item when the share had to be taken apart
    pub answers: Vec<Value>,
    /// items the core could not get through even alone, each with why
    pub bad: Vec<(Value, String)>,
    /// set when nothing at all worked, which points at the core or the PC and not at one item
    pub nothing_worked: Option<String>,
}

/// Run a share of a list through `run`. If that fails, each item is run alone, so one play or map the
/// core hangs or falls over on cannot hold up the rest: it ends up in `bad` and the others go through.
/// An item alone is tried twice before it is called bad. When every item of a share of three or more
/// fails, the fault is not in the items; nothing is called bad and `nothing_worked` says why.
pub fn run_share(items: Vec<Value>, run: &dyn Fn(&[Value]) -> Result<Value, String>) -> ShareOutcome {
    let mut out = ShareOutcome::default();
    if items.is_empty() {
        return out;
    }
    let first = match run(&items) {
        Ok(answer) => {
            out.answers.push(answer);
            return out;
        }
        Err(e) => e,
    };
    let alone = |item: &Value| run(std::slice::from_ref(item)).or_else(|_| run(std::slice::from_ref(item)));
    for item in &items {
        match alone(item) {
            Ok(answer) => out.answers.push(answer),
            Err(e) => out.bad.push((item.clone(), e)),
        }
    }
    if out.answers.is_empty() && items.len() >= 3 {
        out.bad.clear();
        out.nothing_worked = Some(first);
    }
    out
}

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

    /// Run one command and return its answer. The core is given `DEFAULT_LIMIT` to finish.
    pub fn run(&self, args: &[OsString]) -> Result<Value, String> {
        self.run_within(args, DEFAULT_LIMIT)
    }

    /// Run one command and return its answer, giving up (and stopping the core) after `limit`.
    /// Without a limit, one beatmap the core never finishes would hold the app up for good.
    pub fn run_within(&self, args: &[OsString], limit: Duration) -> Result<Value, String> {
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
        let mut child = cmd.spawn().map_err(|e| format!("the scoring core could not be started: {e}"))?;
        // what it writes is read as it comes, so a long answer can't fill the pipe and stall the core
        let read = |pipe: Option<Box<dyn Read + Send>>| {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                if let Some(mut p) = pipe {
                    let _ = p.read_to_end(&mut bytes);
                }
                bytes
            })
        };
        let out_reader = read(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
        let err_reader = read(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if started.elapsed() >= limit => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("{TOO_LONG} (stopped after {} seconds)", limit.as_secs()));
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                Err(e) => return Err(format!("the scoring core could not be waited for: {e}")),
            }
        }
        let stdout = out_reader.join().unwrap_or_default();
        let stderr = err_reader.join().unwrap_or_default();
        let text = String::from_utf8_lossy(&stdout);
        let line = text.lines().rev().find(|l| !l.trim().is_empty());
        let Some(line) = line else {
            let err = String::from_utf8_lossy(&stderr);
            let tail: String = err
                .chars()
                .rev()
                .take(300)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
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
    /// One map as the model sees it under a replay's mods, with every
    /// per-note field: for Map analysis. Takes a quarter of a second to a few seconds.
    pub fn map_of_play(&self, replay: &Path, map: &Path) -> Result<Value, String> {
        self.map_of_play_at(replay, map, None)
    }

    /// The same, or with `levels` (a number of points, or one per board, as JSON text) the timing the
    /// model expects on each of the map's notes at those levels in place of the entry.
    pub fn map_of_play_at(&self, replay: &Path, map: &Path, levels: Option<&str>) -> Result<Value, String> {
        let mut args: Vec<OsString> = vec!["map".into(), "--map".into(), map.into(), "--replay".into(), replay.into(), "--cache".into(), "unused".into()];
        if let Some(levels) = levels {
            args.extend(["--levels".into(), levels.into()]);
        }
        self.run(&args)
    }

    /// A map alone under a mod combination ("" or "HDDT"), as the model sees it. For Map analysis without a play.
    pub fn map_alone(&self, map: &Path, mods: &str) -> Result<Value, String> {
        self.map_alone_at(map, mods, None)
    }

    /// The same, or with `levels` the timing the model expects at those levels in place of the entry.
    pub fn map_alone_at(&self, map: &Path, mods: &str, levels: Option<&str>) -> Result<Value, String> {
        let mut args: Vec<OsString> = vec!["map".into(), "--map".into(), map.into(), "--mods".into(), mods.into(), "--cache".into(), "unused".into()];
        if let Some(levels) = levels {
            args.extend(["--levels".into(), levels.into()]);
        }
        self.run(&args)
    }

    /// The same shape as `inspect`, for a map with no play: its objects and measurements, nothing played.
    pub fn inspect_map(&self, map: &Path, mods: &str) -> Result<Value, String> {
        self.run(&["inspect".into(), "--map".into(), map.into(), "--mods".into(), mods.into()])
    }

    /// The cursor's speed, acceleration and jerk at every frame of one play. Made when asked for; nothing of it is stored.
    pub fn trace(&self, replay: &Path, map: &Path) -> Result<Value, String> {
        self.run(&["trace".into(), "--replay".into(), replay.into(), "--map".into(), map.into()])
    }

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
    let none =
        |hash: &str, why: &str| oops_db::save_pp(conn, hash, &version, None, Some(why), None, now);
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
        let answer = core.in_background().run(&[
            "pp-many".into(),
            "--list".into(),
            list_file.clone().into(),
        ]);
        let _ = std::fs::remove_file(&list_file);
        let answer = answer?;
        for item in answer["results"].as_array().into_iter().flatten() {
            let Some(id) = item["id"].as_str() else {
                continue;
            };
            match item["pp"].as_f64() {
                Some(pp) => oops_db::save_pp(
                    conn,
                    id,
                    &version,
                    Some(pp),
                    None,
                    item["stars"].as_f64(),
                    now,
                )?,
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

/// The stamp of the core in this install: model release, code version,
/// output format and numpy's major version, as one line. Stored results are
/// kept under it; a change in any part means plays are done again.
pub fn core_stamp(core: &Core) -> Result<String, String> {
    stamp_of(&core.version()?)
}

fn stamp_of(v: &Value) -> Result<String, String> {
    match v.get("stamp_text").and_then(Value::as_str) {
        Some(text) => Ok(text.to_string()),
        None => Err(format!(
            "the model can't run in this install: {}",
            v.get("stamp_error")
                .and_then(Value::as_str)
                .unwrap_or("the scoring core did not say why")
        )),
    }
}

/// How many of the player's plays still wait to be judged and valued.
pub fn judge_waiting(
    core: &Core,
    conn: &oops_db::Connection,
    owner_id: i64,
) -> Result<i64, String> {
    let stamp = core_stamp(core)?;
    // a new model or core: its numbers replace the old ones, and until they are made nothing old is shown
    oops_db::forget_other_models(conn, &stamp)?;
    oops_db::judge_remaining(conn, owner_id, &stamp)
}

/// Judge and value up to `limit` of the player's waiting plays, newest
/// first, and store the results. One run of the core at the lowest priority;
/// call again until `remaining` is 0.
///
/// One pass does both: the play's header (unstable rate, slider breaks and
/// so on) and its value on each board. The maps scored on the way are kept
/// by the core as compressed files in `cache_folder`, and their small
/// summaries in the database. A play whose files are gone is stored with
/// the reason, so it isn't tried again.
pub fn judge_step(
    core: &Core,
    conn: &oops_db::Connection,
    owner_id: i64,
    folders: &[&Path],
    work_folder: &Path,
    cache_folder: &Path,
    limit: i64,
    workers: usize,
    now: i64,
) -> Result<JudgeProgress, String> {
    let stamp = core_stamp(core)?;
    oops_db::forget_other_models(conn, &stamp)?;
    let waiting = oops_db::to_judge(conn, owner_id, &stamp, limit)?;
    let find = |hash: &str| {
        let rel = oops_lazer_reader::store_path(hash);
        folders.iter().map(|f| f.join(&rel)).find(|p| p.is_file())
    };
    let cant = |hash: &str, reason: &str, error: &str| {
        let header =
            serde_json::json!({ "judged": false, "reasons": [reason], "error": error }).to_string();
        oops_db::save_judged(conn, hash, &stamp, false, &header, None, None, now)
    };
    let mut list = Vec::new();
    for (replay_hash, map_hash, mods) in &waiting {
        let Some(replay) = find(replay_hash) else {
            cant(replay_hash, "replay_gone", "")?;
            continue;
        };
        let Some(map) = map_hash.as_deref().and_then(find) else {
            cant(replay_hash, "map_gone", "")?;
            continue;
        };
        list.push((map_hash.clone().unwrap_or_default(), serde_json::json!({ "id": replay_hash, "replay": replay, "map": map, "mods": mods.as_deref().unwrap_or("[]") })));
    }
    if !list.is_empty() {
        std::fs::create_dir_all(work_folder)
            .map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
        // The plays are shared out between `workers` runs of the core, each
        // on its own processor core. Plays of one map all go to the same run,
        // so no two runs ever write the same map's cache file.
        let workers = workers.clamp(1, 16).min(list.len());
        let mut shares: Vec<Vec<Value>> = vec![Vec::new(); workers];
        let mut share_of: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        for (map_hash, item) in list {
            let next = (0..workers).min_by_key(|i| shares[*i].len()).unwrap_or(0);
            let i = *share_of.entry(map_hash).or_insert(next);
            shares[i].push(item);
        }
        let background = core.in_background();
        let outcomes: Vec<ShareOutcome> = std::thread::scope(|scope| {
            let runs: Vec<_> = shares
                .into_iter()
                .enumerate()
                .filter(|(_, share)| !share.is_empty())
                .map(|(i, share)| {
                    let background = &background;
                    scope.spawn(move || {
                        // a play the core hangs or falls over on is found by running the share's plays alone
                        run_share(share, &|items: &[Value]| {
                            let list_file = work_folder.join(format!("judge-list-{i}.json"));
                            std::fs::write(&list_file, Value::Array(items.to_vec()).to_string())
                                .map_err(|e| format!("can't write {}: {e}", list_file.display()))?;
                            // One play alone runs at normal priority: in the background the core only gets
                            // processor time nothing else wants, and a busy PC must not look like a play that never ends.
                            let args: [OsString; 5] = ["score-many".into(), "--list".into(), list_file.clone().into(), "--cache".into(), cache_folder.into()];
                            let answer = if items.len() == 1 { core.run_within(&args, SINGLE_LIMIT) } else { background.run_within(&args, list_limit(items.len())) };
                            let _ = std::fs::remove_file(&list_file);
                            answer
                        })
                    })
                })
                .collect();
            runs.into_iter()
                .map(|r| r.join().unwrap_or_else(|_| ShareOutcome { nothing_worked: Some("a run of the scoring core stopped unexpectedly".into()), ..Default::default() }))
                .collect()
        });
        // what the runs that worked gave is stored even if another run failed
        let mut failed = None;
        let mut answers = Vec::new();
        for outcome in outcomes {
            failed = failed.or(outcome.nothing_worked);
            // a play the core could not get through is stored as such, so it is not tried again and again
            for (item, why) in &outcome.bad {
                if let Some(id) = item["id"].as_str() {
                    cant(id, if why.starts_with(TOO_LONG) { "core_too_long" } else { "core_failed" }, why)?;
                }
            }
            answers.extend(outcome.answers);
        }
        for answer in answers {
            for item in answer["results"].as_array().into_iter().flatten() {
                let Some(id) = item["id"].as_str() else {
                    continue;
                };
                match item.get("header") {
                    Some(header) => {
                        let ok = header["judged"].as_bool() == Some(true);
                        let scored = (ok && item["map_key"].is_array())
                        .then(|| serde_json::json!({ "map_key": item["map_key"], "boards": item["boards"] }).to_string());
                        let stats =
                            (ok && item["stats"].is_object()).then(|| item["stats"].to_string());
                        oops_db::save_judged(
                            conn,
                            id,
                            &stamp,
                            ok,
                            &header.to_string(),
                            scored.as_deref(),
                            stats.as_deref(),
                            now,
                        )?;
                    }
                    None => cant(id, "unreadable", item["error"].as_str().unwrap_or(""))?,
                }
            }
            for map in answer["maps"].as_array().into_iter().flatten() {
                if let Some(hash) = map["key"][0].as_str() {
                    oops_db::save_map_summary(
                        conn,
                        &map["key"].to_string(),
                        hash,
                        &stamp,
                        &map.to_string(),
                        now,
                    )?;
                }
            }
        }
        if let Some(e) = failed {
            return Err(e);
        }
    }
    Ok(JudgeProgress {
        done_now: waiting.len() as i64,
        remaining: oops_db::judge_remaining(conn, owner_id, &stamp)?,
    })
}

/// How far the trainer's scoring of the library has come.
#[derive(Debug, serde::Serialize, PartialEq)]
pub struct LibraryProgress {
    pub done_now: i64,
    pub remaining: i64,
    pub total: i64,
}

/// lazer's numbers for the map statuses the trainer's library holds: the release's counting statuses
/// (ranked, approved) and those of `also` (the player's choice in Settings) the release lets a player add.
/// The words for the numbers are the release's own, asked from the core. If the core does not say, it is
/// ranked and approved.
pub fn library_statuses(core: &Core, also: &[String]) -> Vec<i64> {
    let told = core.version().ok().map(|v| v["map_statuses"].clone()).unwrap_or(Value::Null);
    statuses_from(&told, also)
}

/// The core's stamp and the library's statuses from one question to the core, since each question starts it.
fn stamp_and_statuses(core: &Core, also: &[String]) -> Result<(String, Vec<i64>), String> {
    let v = core.version()?;
    Ok((stamp_of(&v)?, statuses_from(&v["map_statuses"], also)))
}

fn statuses_from(told: &Value, also: &[String]) -> Vec<i64> {
    let words = |key: &str| -> Vec<&str> { told[key].as_array().into_iter().flatten().filter_map(Value::as_str).collect() };
    let (counting, addable) = (words("counting"), words("addable"));
    let mut out: Vec<i64> = told["names"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, name)| {
            let name = name.as_str().unwrap_or("");
            counting.contains(&name) || (addable.contains(&name) && also.iter().any(|a| a == name))
        })
        .filter_map(|(number, _)| number.parse().ok())
        .collect();
    if out.is_empty() {
        out = oops_db::COUNTING_STATUSES.to_vec();
    }
    out.sort();
    out
}

/// How many (map, mods) pairs of the library the trainer has no level for yet.
pub fn library_waiting(core: &Core, conn: &oops_db::Connection, mods: &[String], also: &[String]) -> Result<LibraryProgress, String> {
    let (stamp, statuses) = stamp_and_statuses(core, also)?;
    let (remaining, total) = oops_db::library_remaining(conn, &stamp, mods, &statuses)?;
    Ok(LibraryProgress { done_now: 0, remaining, total })
}

/// Read the tempo range of up to `limit` more library maps from their own files (in `folders`), and keep
/// it. Quick: no core is run. A map whose file is not there is left for a later call. Gives back how
/// many were read.
pub fn library_tempo(conn: &mut oops_db::Connection, folders: &[&Path], limit: i64) -> Result<i64, String> {
    let mut read = Vec::new();
    for hash in oops_db::library_without_tempo(conn, limit)? {
        let Some(file) = folders.iter().map(|f| f.join(oops_lazer_reader::store_path(&hash))).find(|p| p.is_file()) else { continue };
        // a file that can't be read as text counts as read, with nothing found
        let range = std::fs::read(&file).ok().and_then(|bytes| oops_lazer_reader::tempo_range(&String::from_utf8_lossy(&bytes)));
        read.push((hash, range));
    }
    oops_db::save_tempo(conn, &read)?;
    Ok(read.len() as i64)
}

/// Score up to `limit` more maps of the library for the trainer (each under
/// one of `mods`, no mod first), shared between `workers` runs of the core at
/// the lowest priority. Only the map's level on each board is kept. A map
/// whose file is gone is stored as such, so it isn't tried again.
pub fn library_step(
    core: &Core,
    conn: &oops_db::Connection,
    folders: &[&Path],
    work_folder: &Path,
    mods: &[String],
    limit: i64,
    workers: usize,
    now: i64,
    also: &[String],
) -> Result<LibraryProgress, String> {
    let (stamp, statuses) = stamp_and_statuses(core, also)?;
    let waiting = oops_db::library_to_score(conn, &stamp, mods, limit, &statuses)?;
    let workers = workers.clamp(1, 16).min(waiting.len().max(1));
    let mut shares: Vec<Vec<Value>> = vec![Vec::new(); workers];
    for (i, (hash, m)) in waiting.iter().enumerate() {
        let file = folders.iter().map(|f| f.join(oops_lazer_reader::store_path(hash))).find(|p| p.is_file());
        match file {
            Some(file) => shares[i % workers].push(serde_json::json!({ "id": [hash, m], "map": file, "mods": m })),
            None => oops_db::save_trainer_map(conn, hash, m, &stamp, r#"{"scored":false,"reasons":["map_gone"]}"#, now)?,
        }
    }
    std::fs::create_dir_all(work_folder).map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let background = core.in_background();
    let outcomes: Vec<ShareOutcome> = std::thread::scope(|scope| {
        let runs: Vec<_> = shares
            .into_iter()
            .enumerate()
            .filter(|(_, share)| !share.is_empty())
            .map(|(i, share)| {
                let background = &background;
                scope.spawn(move || {
                    // a map the core hangs or falls over on is found by running the share's maps alone
                    run_share(share, &|items: &[Value]| {
                        let list_file = work_folder.join(format!("library-list-{i}.json"));
                        std::fs::write(&list_file, Value::Array(items.to_vec()).to_string())
                            .map_err(|e| format!("can't write {}: {e}", list_file.display()))?;
                        // one map alone runs at normal priority, so a busy PC does not look like a map that never ends
                        let args: [OsString; 3] = ["score-maps".into(), "--list".into(), list_file.clone().into()];
                        let answer = if items.len() == 1 { core.run_within(&args, SINGLE_LIMIT) } else { background.run_within(&args, list_limit(items.len())) };
                        let _ = std::fs::remove_file(&list_file);
                        answer
                    })
                })
            })
            .collect();
        runs.into_iter()
            .map(|r| r.join().unwrap_or_else(|_| ShareOutcome { nothing_worked: Some("a run of the scoring core stopped unexpectedly".into()), ..Default::default() }))
            .collect()
    });
    let mut failed = None;
    let mut answers = Vec::new();
    for outcome in outcomes {
        failed = failed.or(outcome.nothing_worked);
        // a map the core could not get through is stored as such, so it is not tried again and again
        for (item, why) in &outcome.bad {
            if let (Some(hash), Some(m)) = (item["id"][0].as_str(), item["id"][1].as_str()) {
                let reason = if why.starts_with(TOO_LONG) { "core_too_long" } else { "core_failed" };
                oops_db::save_trainer_map(conn, hash, m, &stamp, &serde_json::json!({ "scored": false, "reasons": [reason] }).to_string(), now)?;
            }
        }
        answers.extend(outcome.answers);
    }
    for answer in answers {
        for item in answer["results"].as_array().into_iter().flatten() {
            if let (Some(hash), Some(m)) = (item["id"][0].as_str(), item["id"][1].as_str()) {
                oops_db::save_trainer_map(conn, hash, m, &stamp, &item["summary"].to_string(), now)?;
            }
        }
    }
    if let Some(e) = failed {
        return Err(e);
    }
    let (remaining, total) = oops_db::library_remaining(conn, &stamp, mods, &statuses)?;
    Ok(LibraryProgress { done_now: waiting.len() as i64, remaining, total })
}

/// The saved setting that lets the app rate the whole library by itself (iyc 2026-12-27): `true` or `false`.
pub const LIBRARY_BACKGROUND_SETTING: &str = "library_background";

/// How many (map, mods) pairs one background step rates: a few seconds of one core at the lowest priority.
pub const LIBRARY_BACKGROUND_STEP: i64 = 12;

/// Whether the player switched on rating the whole library in the background. Nothing saved means no.
pub fn library_background_on(settings: &[Value]) -> bool {
    settings.iter().find(|s| s["id"] == LIBRARY_BACKGROUND_SETTING).map(|s| s["value"] == true).unwrap_or(false)
}

/// The mod combinations the background rates the library under, from the trainer's settings file: the
/// trainers' own (`"mods": ["", "HD", ...]`) and after them those rated in the background only
/// (`"background_also": ["EZ", "EZDT", ...]`, iyc 2026-12-27 and 28), each once, as written.
pub fn trainer_mods(settings_text: &str) -> Vec<String> {
    let v: Value = serde_json::from_str(settings_text).unwrap_or(Value::Null);
    let mut out: Vec<String> = Vec::new();
    for m in ["mods", "background_also"].iter().flat_map(|key| v[*key].as_array().into_iter().flatten()).filter_map(Value::as_str) {
        if !out.iter().any(|have| have == m) {
            out.push(m.to_string());
        }
    }
    out
}

/// The order the background goes through the mod combinations (iyc 2026-12-27): every combination without
/// Hidden first, then Hidden and its combinations; within each group the order they were given in.
pub fn background_mod_order(mods: &[String]) -> Vec<String> {
    let hidden = |m: &String| m.as_bytes().chunks(2).any(|pair| pair == b"HD");
    mods.iter().filter(|m| !hidden(m)).chain(mods.iter().filter(|m| hidden(m))).cloned().collect()
}

/// One slow step of rating the whole library under every one of `mods`, in `background_mod_order` (all maps
/// under the first, then the next): `LIBRARY_BACKGROUND_STEP` pairs in one run of the core on one core at the
/// lowest priority. It is `library_step` with those sizes, so what it stores is what the trainers' own rating stores.
pub fn library_background_step(core: &Core, conn: &oops_db::Connection, folders: &[&Path], work_folder: &Path, mods: &[String], now: i64, also: &[String]) -> Result<LibraryProgress, String> {
    library_step(core, conn, folders, work_folder, &background_mod_order(mods), LIBRARY_BACKGROUND_STEP, 1, now, also)
}

/// Everything the trainer's screens choose from: the counting maps of the
/// library, and each (map, mods) the core has scored, with its summary.
pub fn trainer_data(core: &Core, conn: &oops_db::Connection, also: &[String]) -> Result<Value, String> {
    let (stamp, statuses) = stamp_and_statuses(core, also)?;
    let (library, maps) = oops_db::trainer_rows(conn, &stamp, &statuses)?;
    let maps: Vec<Value> = maps
        .into_iter()
        .filter_map(|(hash, mods, summary)| {
            let s: Value = serde_json::from_str(&summary).ok()?;
            (s["scored"].as_bool() == Some(true)).then(|| serde_json::json!([hash, mods, s["lv"], s["no"], s["lc"]]))
        })
        .collect();
    Ok(serde_json::json!({ "library": library, "maps": maps }))
}

/// The library's numbers for how alike two maps are, with the release's rule for comparing them (round 13):
/// `{ rule, maps: [{ map_hash, beatmap_id, name, alike }] }`. A map is in the answer when it is one of the
/// trainers' library (so it follows the "Maps that are not ranked" boxes), is rated with no mod under the
/// current model, and its rating carries the core's `alike` numbers. `rule` is boards.json `map_alike` as it
/// is; null when the release has none. Nothing is worked out here: the numbers are the core's as stored.
pub fn alike_library(core: &Core, conn: &oops_db::Connection, also: &[String]) -> Result<Value, String> {
    let v = core.version()?;
    let (stamp, statuses) = (stamp_of(&v)?, statuses_from(&v["map_statuses"], also));
    let (library, ratings) = oops_db::trainer_rows(conn, &stamp, &statuses)?;
    let by_hash: std::collections::HashMap<&str, &oops_db::LibraryRow> = library.iter().map(|m| (m.map_hash.as_str(), m)).collect();
    let maps: Vec<Value> = ratings
        .iter()
        .filter(|(_, mods, _)| mods.is_empty())
        .filter_map(|(hash, _, summary)| {
            let s: Value = serde_json::from_str(summary).ok()?;
            let m = by_hash.get(hash.as_str())?;
            (s["scored"].as_bool() == Some(true) && s["alike"].is_object()).then(|| {
                let name = match (&m.artist, &m.title) {
                    (Some(artist), Some(title)) => Some(format!("{artist} - {title} [{}]", m.difficulty_name.as_deref().unwrap_or("?"))),
                    _ => None,
                };
                serde_json::json!({ "map_hash": hash, "beatmap_id": m.beatmap_id, "name": name, "alike": s["alike"] })
            })
        })
        .collect();
    Ok(serde_json::json!({ "rule": v["map_alike"], "maps": maps }))
}

/// The maps the player's pp comes from: their highest pp plays, each with the
/// map's level on every board under the play's mods, as [replay, pp, map hash, {board: level}].
pub fn top_pp_maps(core: &Core, conn: &oops_db::Connection, owner_id: i64, limit: i64) -> Result<Value, String> {
    let rows = oops_db::top_pp_maps(conn, owner_id, &core_stamp(core)?, limit)?;
    Ok(Value::Array(
        rows.into_iter()
            .filter_map(|(replay, pp, map, summary)| {
                let s: Value = serde_json::from_str(&summary).ok()?;
                s["map_level"].is_object().then(|| serde_json::json!([replay, pp, map, s["map_level"]]))
            })
            .collect(),
    ))
}

/// What the player can expect from a few maps (the core's estimate at the
/// player's levels). `picks` are [map hash, mods]. Each map is scored again
/// for this (a quarter second each), since only its summary is kept.
pub fn trainer_estimate(core: &Core, folders: &[&Path], work_folder: &Path, picks: &[(String, String)], levels: &Value) -> Result<Value, String> {
    let items: Vec<Value> = picks
        .iter()
        .filter_map(|(hash, m)| {
            let file = folders.iter().map(|f| f.join(oops_lazer_reader::store_path(hash))).find(|p| p.is_file())?;
            Some(serde_json::json!({ "id": [hash, m], "map": file, "mods": m }))
        })
        .collect();
    std::fs::create_dir_all(work_folder).map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let file = work_folder.join("trainer-estimate.json");
    std::fs::write(&file, serde_json::json!({ "items": items, "levels": levels }).to_string())
        .map_err(|e| format!("can't write {}: {e}", file.display()))?;
    let answer = core.run(&["estimate-maps".into(), "--input".into(), file.clone().into()]);
    let _ = std::fs::remove_file(&file);
    Ok(answer?["results"].clone())
}

/// The version of the strain measure the packed core holds.
pub fn strain_version(core: &Core) -> Result<String, String> {
    Ok(core.run(&["strain-version".into()])?["version"].as_str().unwrap_or("?").to_string())
}

pub fn strain_waiting(core: &Core, conn: &oops_db::Connection, owner_id: i64) -> Result<i64, String> {
    oops_db::strain_remaining(conn, owner_id, &strain_version(core)?)
}

/// Work out the strain of up to `limit` more plays (their demand second by
/// second, from the replay) and store it. A play whose files are gone is
/// stored as such, so it isn't tried again.
pub fn strain_step(core: &Core, conn: &oops_db::Connection, owner_id: i64, folders: &[&Path], work_folder: &Path, limit: i64, now: i64) -> Result<JudgeProgress, String> {
    let version = strain_version(core)?;
    let waiting = oops_db::to_strain(conn, owner_id, &version, limit)?;
    let find = |hash: &str| folders.iter().map(|f| f.join(oops_lazer_reader::store_path(hash))).find(|p| p.is_file());
    let mut list = Vec::new();
    for (replay_hash, map_hash) in &waiting {
        match (find(replay_hash), map_hash.as_deref().and_then(find)) {
            (Some(replay), Some(map)) => list.push(serde_json::json!({ "id": replay_hash, "replay": replay, "map": map })),
            _ => oops_db::save_strain(conn, replay_hash, &version, r#"{"ok":false,"why":"files_gone"}"#, now)?,
        }
    }
    if !list.is_empty() {
        std::fs::create_dir_all(work_folder).map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
        let list_file = work_folder.join("strain-list.json");
        std::fs::write(&list_file, Value::Array(list).to_string()).map_err(|e| format!("can't write {}: {e}", list_file.display()))?;
        let answer = core.in_background().run(&["strain-many".into(), "--list".into(), list_file.clone().into()]);
        let _ = std::fs::remove_file(&list_file);
        for item in answer?["results"].as_array().into_iter().flatten() {
            if let Some(id) = item["id"].as_str() {
                oops_db::save_strain(conn, id, &version, &item["load"].to_string(), now)?;
            }
        }
    }
    Ok(JudgeProgress { done_now: waiting.len() as i64, remaining: oops_db::strain_remaining(conn, owner_id, &version)? })
}

/// The stored strain of the player's plays since a moment, as [[replay hash, load]].
pub fn strain_data(core: &Core, conn: &oops_db::Connection, owner_id: i64, since: i64) -> Result<Value, String> {
    let rows = oops_db::strain_rows(conn, owner_id, &strain_version(core)?, since)?;
    Ok(Value::Array(
        rows.into_iter()
            .filter_map(|(hash, load)| {
                let l: Value = serde_json::from_str(&load).ok()?;
                (l["ok"].as_bool() == Some(true)).then(|| serde_json::json!([hash, l["tap"], l["finger"], l["aim"]]))
            })
            .collect(),
    ))
}

/// The measured plays whose strain is not fixed yet, oldest first, as [[replay hash, when played]].
pub fn strain_unscored(core: &Core, conn: &oops_db::Connection, owner_id: i64) -> Result<Value, String> {
    Ok(serde_json::json!(oops_db::strain_unscored(conn, owner_id, &strain_version(core)?)?))
}

/// The fixed strain of the player's plays since a moment, as [[replay hash, strain]].
pub fn strain_scores(core: &Core, conn: &oops_db::Connection, owner_id: i64, since: i64) -> Result<Value, String> {
    let rows = oops_db::strain_scores(conn, owner_id, &strain_version(core)?, since)?;
    Ok(Value::Array(rows.into_iter().filter_map(|(hash, scored)| Some(serde_json::json!([hash, serde_json::from_str::<Value>(&scored).ok()?]))).collect()))
}

/// The pp trainer: pp of a full combo at `accuracy` on each of `picks`
/// ([map hash, mods]), by osu!'s published formula. A few hundredths of a
/// second per map; nothing is stored.
pub fn trainer_pp(core: &Core, folders: &[&Path], work_folder: &Path, picks: &[(String, String)], accuracy: f64) -> Result<Value, String> {
    let items: Vec<Value> = picks
        .iter()
        .filter_map(|(hash, m)| {
            let file = folders.iter().map(|f| f.join(oops_lazer_reader::store_path(hash))).find(|p| p.is_file())?;
            Some(serde_json::json!({ "id": [hash, m], "map": file, "mods": m }))
        })
        .collect();
    std::fs::create_dir_all(work_folder).map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let file = work_folder.join("trainer-pp.json");
    std::fs::write(&file, serde_json::json!({ "items": items, "accuracy": accuracy }).to_string())
        .map_err(|e| format!("can't write {}: {e}", file.display()))?;
    let answer = core.in_background().run(&["pp-maps".into(), "--input".into(), file.clone().into()]);
    let _ = std::fs::remove_file(&file);
    Ok(answer?["results"].clone())
}

/// Bundle the player's plays the model's fit wants, and that were not sent
/// before, into one zip in `out_folder`, named from the date and the
/// player's id number. Which plays are wanted is decided in the core (see
/// `export_plays` in cli.py). With `dry` nothing is written or noted: the
/// answer only says how many plays and maps an export would hold.
#[allow(clippy::too_many_arguments)]
pub fn export_plays(
    core: &Core,
    conn: &mut oops_db::Connection,
    owner_id: i64,
    folders: &[&Path],
    work_folder: &Path,
    out_folder: &Path,
    app_version: &str,
    dry: bool,
    now: i64,
) -> Result<Value, String> {
    let stamp = core_stamp(core)?;
    let inputs = oops_db::level_inputs(conn, owner_id, &stamp)?;
    let already = oops_db::exported(conn, owner_id)?;
    let maps = oops_db::play_maps(conn, owner_id)?;
    // why the core's levels left each play out; a play it counted has an empty list, and without levels nothing is known
    let left_out: Option<Value> = oops_db::levels(conn, owner_id)?
        .filter(|(s, ..)| *s == stamp)
        .and_then(|(_, _, result, _)| serde_json::from_str::<Value>(&result).ok())
        .map(|r| r["reasons"].clone());
    let find = |hash: &str| folders.iter().map(|f| f.join(oops_lazer_reader::store_path(hash))).find(|p| p.is_file());
    let plays: Vec<Value> = inputs
        .iter()
        .filter(|p| !already.contains(&p.replay_hash))
        .filter_map(|p| {
            let header: Value = serde_json::from_str(&p.header).ok()?;
            let general: Option<Value> = serde_json::from_str::<Value>(&p.scored).ok().map(|s| s["boards"]["general"]["value"].clone());
            let map_hash = maps.get(&p.replay_hash);
            Some(serde_json::json!({
                "id": p.replay_hash,
                "header": header,
                "facts": { "map_status": p.map_status, "signed_in": p.signed_in },
                "left_out": left_out.as_ref().map(|r| r.get(&p.replay_hash).cloned().unwrap_or_else(|| serde_json::json!([]))),
                "replay": find(&p.replay_hash),
                "map": map_hash.and_then(|h| find(h)),
                "map_hash": map_hash,
                "general_value": general,
            }))
        })
        .collect();
    std::fs::create_dir_all(work_folder).map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let file = work_folder.join("export.json");
    let input = serde_json::json!({ "player_id": owner_id, "plays": plays, "out_folder": out_folder, "dry": dry, "app_version": app_version });
    std::fs::write(&file, input.to_string()).map_err(|e| format!("can't write {}: {e}", file.display()))?;
    let answer = core.in_background().run(&["export".into(), "--input".into(), file.clone().into()]);
    let _ = std::fs::remove_file(&file);
    let mut answer = answer?;
    let sent: Vec<String> = answer["sent"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_string)).collect();
    if !dry && !sent.is_empty() {
        oops_db::save_exported(conn, owner_id, &sent, answer["file"].as_str().unwrap_or(""), now)?;
    }
    answer["already_sent"] = serde_json::json!(already.len());
    answer["levels_known"] = serde_json::json!(left_out.is_some());
    if let Some(o) = answer.as_object_mut() {
        o.remove("sent");
    }
    Ok(answer)
}

/// Work the player's levels out anew from every valued play, and store them.
/// The two facts that decide whether a play counts but aren't in its files
/// (the map's online status, signed in or not) are passed as the app knows
/// them now. The status goes in as lazer's own number; a map whose status
/// lazer doesn't know is passed without one, and the core then leaves the
/// play out until the status is known (iyc, 2026-11-29).
/// Returns the core's levels output.
///
/// `also`: the map statuses beyond ranked and approved that the player asked
/// to count as well (Settings; see `also_statuses`). The core decides what
/// that does; only names its release allows have any effect.
pub fn levels_update(
    core: &Core,
    conn: &oops_db::Connection,
    owner_id: i64,
    work_folder: &Path,
    cache_folder: &Path,
    now: i64,
    also: &[String],
) -> Result<Value, String> {
    let stamp = core_stamp(core)?;
    let inputs = oops_db::level_inputs(conn, owner_id, &stamp)?;
    let mut plays = Vec::with_capacity(inputs.len());
    let mut facts = serde_json::Map::new();
    for p in &inputs {
        let (Ok(header), Ok(scored)) = (
            serde_json::from_str::<Value>(&p.header),
            serde_json::from_str::<Value>(&p.scored),
        ) else {
            continue;
        };
        plays.push(serde_json::json!({ "header": header, "map_key": scored["map_key"], "boards": scored["boards"] }));
        facts.insert(
            p.replay_hash.clone(),
            serde_json::json!({ "map_status": p.map_status, "signed_in": p.signed_in }),
        );
    }
    std::fs::create_dir_all(work_folder)
        .map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let file = work_folder.join("levels-plays.json");
    std::fs::write(
        &file,
        serde_json::json!({ "plays": plays, "facts": facts, "as_of": null, "also_statuses": also }).to_string(),
    )
    .map_err(|e| format!("can't write {}: {e}", file.display()))?;
    // not in the background: the screens wait for this, and at the lowest priority it can take many
    // times longer while a game is running (it is a second or two of work)
    let answer = core.run(&[
        "levels".into(),
        "--plays".into(),
        file.clone().into(),
        "--cache".into(),
        cache_folder.into(),
    ]);
    let _ = std::fs::remove_file(&file);
    let answer = answer?;
    oops_db::save_levels(
        conn,
        owner_id,
        &stamp,
        plays.len() as i64,
        &answer.to_string(),
        now,
    )?;
    Ok(answer)
}

/// The numbers for the skill pages' graphs. `groups` is the screens' own
/// choice of plays: `[{"id": ..., "plays": [replay hash, ...]}]` (one group
/// per session and one for the whole time range). `levels` is passed on to
/// the core as it is (`{group id: {board id: points}}`, or null). The stored
/// blocks are looked up here and sent once each; every definition is the core's.
pub fn skill_stats(
    core: &Core,
    conn: &oops_db::Connection,
    owner_id: i64,
    groups: &Value,
    levels: &Value,
    work_folder: &Path,
) -> Result<Value, String> {
    let stamp = core_stamp(core)?;
    let wanted: std::collections::HashSet<&str> = groups
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|g| g["plays"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect();
    let mut blocks = serde_json::Map::new();
    for (replay, block) in oops_db::skill_stats_blocks(conn, owner_id, &stamp)? {
        if wanted.contains(replay.as_str()) {
            if let Ok(v) = serde_json::from_str::<Value>(&block) {
                blocks.insert(replay, v);
            }
        }
    }
    std::fs::create_dir_all(work_folder)
        .map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let file = work_folder.join("skill-stats.json");
    std::fs::write(
        &file,
        serde_json::json!({ "blocks": blocks, "groups": groups, "levels": levels }).to_string(),
    )
    .map_err(|e| format!("can't write {}: {e}", file.display()))?;
    // not in the background either: the Skills page is open and waiting for these
    let answer = core.run(&["skill-stats".into(), "--input".into(), file.clone().into()]);
    let _ = std::fs::remove_file(&file);
    answer
}

/// The player's stored levels, if they were made by the core in this
/// install and nothing has been valued since: `{"levels": ..., "plays": n}`.
/// `None` means they must be worked out (again).
///
/// They also have to have been made with the same choice of further map
/// statuses (`also`) as is asked for now: the stored answer says which it
/// counted, so flipping the switch in Settings works them out again.
pub fn levels_stored(
    core: &Core,
    conn: &oops_db::Connection,
    owner_id: i64,
    also: &[String],
) -> Result<Option<Value>, String> {
    let stamp = core_stamp(core)?;
    oops_db::forget_other_models(conn, &stamp)?;
    let Some((stored_stamp, plays, result, _)) = oops_db::levels(conn, owner_id)? else {
        return Ok(None);
    };
    if stored_stamp != stamp || plays != oops_db::level_inputs(conn, owner_id, &stamp)?.len() as i64
    {
        return Ok(None);
    }
    let Ok(stored) = serde_json::from_str::<Value>(&result) else {
        return Ok(None);
    };
    // the core answers with the statuses it really added (names its release does not allow are dropped), so a
    // choice is the same when every name the stored answer added is asked for and nothing asked for could add more
    let counted: Vec<&str> = stored["also_statuses"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let addable: Vec<&str> = stored["addable_map_statuses"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let mut asked: Vec<&str> = also.iter().map(String::as_str).filter(|s| addable.contains(s)).collect();
    let mut counted_sorted = counted.clone();
    asked.sort_unstable();
    asked.dedup();
    counted_sorted.sort_unstable();
    if stored.get("addable_map_statuses").is_none() || asked != counted_sorted {
        return Ok(None);
    }
    Ok(Some(stored))
}

/// The setting that says which map statuses beyond ranked and approved count: its id in the app's settings.
pub const ALSO_STATUSES_SETTING: &str = "also_map_statuses";

// ---- the prediction call (core 1.0.24, fit v16) ---------------------------------------------------
//
// iyc 2026-12-17: the stored history gets predictions too, worked through in the background, one core at
// the lowest priority, newest plays first, saved block by block, started with no approval asked. Each
// block's plays are predicted with own numbers made ONLY from plays before the block. Player modelling
// feeds predictions only: nothing here is read for a score, a level or a board.

/// Where the prediction work stands for a player, and what the last step did.
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct PredictionProgress {
    /// the player's own numbers exist: predictions can be asked for
    pub ready: bool,
    /// plays with values under the current model that have been worked through, and all of them
    pub plays_done: i64,
    pub plays_total: i64,
    /// every such play has been worked through: own learning means something only now
    pub history_done: bool,
    /// what this step did: "off" (the core has the work switched off), "own" (the own numbers were made
    /// again), "block" (a block of plays was predicted), "waiting" (plays are still being judged; it starts after),
    /// "nothing" (nothing was waiting)
    pub did: &'static str,
}

/// The core's switch for the work and its two sizes: (own numbers made again after this many new plays,
/// plays in a block). None while the core has it switched off.
fn prediction_sizes(version: &Value) -> Option<(usize, usize)> {
    let p = &version["prediction"];
    (p["on"].as_bool() == Some(true)).then(|| (p["remake_after"].as_u64().unwrap_or(25).max(1) as usize, p["block"].as_u64().unwrap_or(50).max(1) as usize))
}

fn ask_prediction(core: &Core, work_folder: &Path, command: &str, request: &Value, cache_folder: Option<&Path>) -> Result<Value, String> {
    std::fs::create_dir_all(work_folder).map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    let file = work_folder.join(format!("{command}-{}.json", std::process::id()));
    std::fs::write(&file, request.to_string()).map_err(|e| format!("can't write {}: {e}", file.display()))?;
    let mut args: Vec<OsString> = vec![command.into(), "--request".into(), file.clone().into()];
    if let Some(cache) = cache_folder {
        args.extend(["--cache".into(), cache.into()]);
    }
    // the own numbers of a long history take minutes: the usual limit for a call is too short for them
    let answer = core.run_within(&args, Duration::from_secs(3600));
    let _ = std::fs::remove_file(&file);
    answer
}

fn progress_of(plays: &[oops_db::PredictionPlay], ready: bool, on: bool, did: &'static str) -> PredictionProgress {
    let done = plays.iter().filter(|p| p.done).count() as i64;
    PredictionProgress { ready, plays_done: done, plays_total: plays.len() as i64, history_done: on && !plays.is_empty() && done == plays.len() as i64, did }
}

/// Where the prediction work stands, without doing any. `did` says what is going on now, so a screen can say
/// why it is empty: "off" (switched off in the core), "waiting" (plays are still being judged; the work
/// starts after), "too_few" (the player has fewer plays than own numbers need), "own" (the own numbers are
/// being made), "block" (the history is being worked through), "nothing" (all done).
pub fn prediction_progress(core: &Core, conn: &oops_db::Connection, owner_id: i64) -> Result<PredictionProgress, String> {
    let v = core.version()?;
    let stamp = stamp_of(&v)?;
    let on = prediction_sizes(&v).is_some();
    let plays = oops_db::prediction_plays(conn, owner_id, &stamp)?;
    let ready = on && oops_db::own_numbers(conn, owner_id, &stamp)?.is_some();
    let needed = v["prediction"]["min_earlier"].as_u64().unwrap_or(1) as usize;
    let done = plays.iter().filter(|p| p.done).count();
    let now = if !on {
        "off"
    } else if oops_db::judge_remaining(conn, owner_id, &stamp)? > 0 {
        "waiting"
    } else if !ready {
        // every play with values is counted here, complete or not: a player just over the number with plays
        // that stopped early is told "own" although none can be made yet
        if plays.len() < needed { "too_few" } else { "own" }
    } else if done < plays.len() {
        "block"
    } else {
        "nothing"
    };
    Ok(progress_of(&plays, ready, on, now))
}

/// One step of the background work: the own numbers made again, or one block of plays predicted. Call it
/// until it says "nothing". Every step is saved whole, so stopping between steps loses nothing and
/// stopping inside one loses that step only.
pub fn prediction_step(core: &Core, conn: &mut oops_db::Connection, owner_id: i64, folders: &[&Path], work_folder: &Path, cache_folder: &Path, now: i64) -> Result<PredictionProgress, String> {
    let v = core.version()?;
    let stamp = stamp_of(&v)?;
    let plays = oops_db::prediction_plays(conn, owner_id, &stamp)?; // newest first
    let Some((remake_after, block)) = prediction_sizes(&v) else {
        return Ok(progress_of(&plays, false, false, "off"));
    };
    // not while plays still wait to be judged under this model (they are judged newest first): the own
    // numbers would be made from a part of the history, and blocks would be cut where the judging happens to be
    if oops_db::judge_remaining(conn, owner_id, &stamp)? > 0 {
        return Ok(progress_of(&plays, oops_db::own_numbers(conn, owner_id, &stamp)?.is_some(), true, "waiting"));
    }
    let core = core.in_background();
    let find = |hash: &str| folders.iter().map(|f| f.join(oops_lazer_reader::store_path(hash))).find(|p| p.is_file());
    let item = |p: &oops_db::PredictionPlay| Some(serde_json::json!({ "id": p.replay_hash, "replay": find(&p.replay_hash)?, "map": find(p.map_hash.as_deref()?)?, "played_ts": p.date }));
    // the own numbers from the plays older than `before` (all of them when None), with the date of the newest
    let make_own = |before: Option<i64>, shape: bool| -> Result<Option<oops_db::OwnNumbers>, String> {
        let from: Vec<&oops_db::PredictionPlay> = plays.iter().filter(|p| before.is_none_or(|b| p.date < b)).collect();
        let items: Vec<Value> = from.iter().filter_map(|p| item(p)).collect();
        if items.is_empty() {
            return Ok(None);
        }
        let got = ask_prediction(&core, work_folder, "own-numbers", &serde_json::json!({ "plays": items, "shape": shape }), Some(cache_folder))?;
        Ok(got["own"].is_object().then(|| oops_db::OwnNumbers {
            own: got["own"].to_string(),
            shape: got["shape"].is_object().then(|| got["shape"].to_string()),
            plays: got["plays_read"].as_i64().unwrap_or(0),
            newest_date: from[0].date,
            at: now,
        }))
    };
    let stored = oops_db::own_numbers(conn, owner_id, &stamp)?;
    let Some(own) = stored else {
        // first of all the own numbers as they stand now, so predictions can be asked for
        return Ok(match make_own(None, true)? {
            Some(made) => {
                oops_db::save_own_numbers(conn, owner_id, &stamp, &made)?;
                progress_of(&plays, true, true, "own")
            }
            None => progress_of(&plays, false, true, "nothing"), // no complete play yet
        });
    };
    let waiting: Vec<&oops_db::PredictionPlay> = plays.iter().filter(|p| !p.done).collect();
    let stale = plays.iter().filter(|p| p.date > own.newest_date).count() >= remake_after;
    let new_waiting = waiting.iter().any(|p| p.date > own.newest_date);
    if stale && !new_waiting {
        // the new plays have their predictions (made with the numbers as they stood before them): now the numbers move on
        if let Some(made) = make_own(None, true)? {
            oops_db::save_own_numbers(conn, owner_id, &stamp, &made)?;
        }
        return Ok(progress_of(&plays, true, true, "own"));
    }
    if waiting.is_empty() {
        return Ok(progress_of(&plays, true, true, "nothing"));
    }
    // the newest block still waiting, and own numbers from before its oldest play
    let batch = &waiting[..waiting.len().min(block)];
    let oldest = batch[batch.len() - 1].date;
    let between = plays.iter().filter(|p| p.date > own.newest_date && p.date < oldest).count();
    let before = if own.newest_date < oldest && between < remake_after { Some(own.own.clone()) } else { make_own(Some(oldest), false)?.map(|o| o.own) };
    let mut rows: Vec<oops_db::PredictionRow> = Vec::new();
    match before {
        // the oldest plays of a history: nothing before them to size own numbers on
        // Their played result is kept all the same: whether such a play was complete is what the attempts part needs of it.
        None => {
            let items: Vec<Value> = batch.iter().filter_map(|p| item(p)).collect();
            let got = if items.is_empty() { Value::Null } else { ask_prediction(&core, work_folder, "predict-plays", &serde_json::json!({ "own": null, "plays": items }), Some(cache_folder))? };
            for p in batch {
                let played = got["results"].as_array().into_iter().flatten().find(|r| r["id"] == p.replay_hash.as_str()).map(|r| &r["played"]).filter(|v| v.is_object());
                rows.push((p.replay_hash.clone(), p.map_key.clone(), None, played.map(|v| v.to_string()), Some("too_few_earlier".to_string())));
            }
        }
        Some(own_json) => {
            let own_value: Value = serde_json::from_str(&own_json).map_err(|e| format!("the stored own numbers can't be read: {e}"))?;
            let items: Vec<Value> = batch.iter().filter_map(|p| item(p)).collect();
            let got = if items.is_empty() { Value::Null } else { ask_prediction(&core, work_folder, "predict-plays", &serde_json::json!({ "own": own_value, "plays": items }), Some(cache_folder))? };
            for p in batch {
                let r = got["results"].as_array().into_iter().flatten().find(|r| r["id"] == p.replay_hash.as_str());
                rows.push(match r {
                    Some(r) if r["predicted"].is_object() => (p.replay_hash.clone(), Some(r["map_key"].to_string()), Some(r["predicted"].to_string()), Some(r["played"].to_string()), None),
                    Some(r) => (p.replay_hash.clone(), p.map_key.clone(), None, None, Some(r["reason"].as_str().or(r["error"].as_str()).unwrap_or("not_predicted").to_string())),
                    None => (p.replay_hash.clone(), p.map_key.clone(), None, None, Some("files_gone".to_string())),
                });
            }
        }
    }
    oops_db::save_predictions(conn, &stamp, &rows, now)?;
    let plays = oops_db::prediction_plays(conn, owner_id, &stamp)?;
    Ok(progress_of(&plays, true, true, "block"))
}

/// Say on a prediction that it is low confidence, for the screens (iyc 2026-12-17 19:04: "show it with a low
/// confidence indicator"). Since core 1.0.25 the core says so itself (`confidence`: level and reasons, kept as
/// they are): the app does not work out which rates of play the model was tested on. `low_confidence` is then
/// "changed_speed" when the mods' settings change the speed, "mod_settings" for another setting, "untested_speed"
/// for a low confidence with no settings. A prediction stored by an older core has no `confidence`: there the
/// settings in the third part of its key decide, as before. A normal prediction does not get the field.
fn mark_low_confidence(prediction: &mut Value) {
    if !prediction.is_object() {
        return;
    }
    let settings = prediction["key"][2].as_str().unwrap_or("").to_string();
    let low = match prediction["confidence"]["level"].as_str() {
        Some(level) => level == "low",
        None => !settings.is_empty(),
    };
    if low {
        prediction["low_confidence"] = if settings.contains("speed_change") { "changed_speed" } else if !settings.is_empty() { "mod_settings" } else { "untested_speed" }.into();
    }
}

/// Predicted and played for these plays, as stored: [{replay_hash, predicted, played}]. A play with no stored
/// prediction is left out. Null while there are no own numbers.
pub fn play_predictions(core: &Core, conn: &oops_db::Connection, owner_id: i64, replay_hashes: &[String]) -> Result<Value, String> {
    let stamp = core_stamp(core)?;
    if oops_db::own_numbers(conn, owner_id, &stamp)?.is_none() {
        return Ok(Value::Null);
    }
    let parse = |t: &Option<String>| t.as_deref().and_then(|t| serde_json::from_str::<Value>(t).ok());
    Ok(oops_db::predictions(conn, &stamp, replay_hashes)?
        .iter()
        .filter_map(|(hash, _, predicted, played, _)| {
            let mut predicted = parse(predicted)?;
            mark_low_confidence(&mut predicted);
            Some(serde_json::json!({ "replay_hash": hash, "predicted": predicted, "played": parse(played)? }))
        })
        .collect())
}

/// The player's shape as stored with the own numbers; null when there is none. Each board also gets the
/// usual range the release has for it (`usual`: [low, high], see `shape_range` in core/cli.py), or, where
/// this player's misses expected on the board are under the number the range needs, `usual: null` with
/// `usual_too_few: true` (iyc 2026-12-17: the band is shown from 50 misses expected). `usual_from` says in
/// words what the ranges rest on. A release with no ranges adds nothing.
pub fn player_shape(core: &Core, conn: &oops_db::Connection, owner_id: i64) -> Result<Value, String> {
    let v = core.version()?;
    let own = oops_db::own_numbers(conn, owner_id, &stamp_of(&v)?)?;
    let Some(mut shape) = own.and_then(|o| o.shape).and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
        return Ok(Value::Null);
    };
    let ranges = &v["shape_range"];
    let least = ranges["min_misses_expected"].as_f64().unwrap_or(0.0);
    if let (Some(boards), Some(of)) = (shape.as_object_mut(), ranges["boards"].as_object()) {
        for (name, board) in boards.iter_mut() {
            let (Some(range), true) = (of.get(name), board.is_object()) else { continue };
            let enough = board["misses_expected"].as_f64().is_some_and(|m| m >= least);
            board["usual"] = if enough { range.clone() } else { Value::Null };
            board["usual_too_few"] = (!enough).into();
            board["usual_from"] = ranges["from"].clone();
        }
    }
    Ok(shape)
}

/// The player's stored plays of the current model as the core's attempts rule wants them, by map hash,
/// oldest first: each {map_key, predicted or null, played or null}.
fn attempts_by_map(conn: &oops_db::Connection, owner_id: i64, stamp: &str) -> Result<std::collections::HashMap<String, Vec<Value>>, String> {
    let stored: std::collections::HashMap<String, oops_db::PredictionRow> = oops_db::predictions_of(conn, owner_id, stamp)?.into_iter().map(|(_, row)| (row.0.clone(), row)).collect();
    let parse = |t: &Option<String>| t.as_deref().and_then(|t| serde_json::from_str::<Value>(t).ok());
    let mut by_map: std::collections::HashMap<String, Vec<Value>> = std::collections::HashMap::new();
    for p in oops_db::prediction_plays(conn, owner_id, stamp)?.iter().rev() {
        let Some(map_hash) = &p.map_hash else { continue };
        let row = stored.get(&p.replay_hash);
        by_map.entry(map_hash.clone()).or_default().push(serde_json::json!({
            "map_key": parse(&row.and_then(|r| r.1.clone()).or(p.map_key.clone())),
            "predicted": row.and_then(|r| parse(&r.2)),
            "played": row.and_then(|r| parse(&r.3)),
        }));
    }
    Ok(by_map)
}

/// Predictions on demand for maps, played or not (iyc 2026-12-17), each (map hash, mods as "" or "HDDT", the
/// mods' own settings as the core's map key writes them, "" for none): [{id: [map hash, mods, settings], prediction}] with
/// the next attempts where every earlier play of the map and mods has been worked through. Null while there
/// are no own numbers. A map whose file is gone is left out.
pub fn predict_maps(core: &Core, conn: &oops_db::Connection, owner_id: i64, folders: &[&Path], work_folder: &Path, cache_folder: &Path, maps: &[(String, String, String)], by_skill: bool) -> Result<Value, String> {
    let stamp = core_stamp(core)?;
    let Some(own) = oops_db::own_numbers(conn, owner_id, &stamp)? else {
        return Ok(Value::Null);
    };
    let own_value: Value = serde_json::from_str(&own.own).map_err(|e| format!("the stored own numbers can't be read: {e}"))?;
    let attempts = attempts_by_map(conn, owner_id, &stamp)?;
    let items: Vec<Value> = maps
        .iter()
        .filter_map(|(hash, mods, settings)| {
            let file = folders.iter().map(|f| f.join(oops_lazer_reader::store_path(hash))).find(|p| p.is_file())?;
            Some(serde_json::json!({ "id": [hash, mods, settings], "map": file, "mods": mods, "settings": settings, "attempts": attempts.get(hash).cloned().unwrap_or_default() }))
        })
        .collect();
    if items.is_empty() {
        return Ok(Value::Array(Vec::new()));
    }
    let mut got = ask_prediction(core, work_folder, "predict-maps", &serde_json::json!({ "own": own_value, "by_skill": by_skill, "maps": items }), Some(cache_folder))?;
    for r in got["results"].as_array_mut().into_iter().flatten() {
        mark_low_confidence(&mut r["prediction"]);
    }
    Ok(got["results"].take())
}

/// The format number of the answers to a prediction request (the block and file an AI agent reads).
pub const PREDICTION_ANSWERS_FORMAT: i64 = 1;
/// The most maps one request may name (iyc 2026-12-17: "100 maps cap").
pub const PREDICTION_REQUEST_MAX: usize = 100;

/// The answers to a list of maps an AI agent asked real predictions for (iyc 2026-12-17), by beatmap id and
/// mods ("" or "HDDT"), in the order asked. Every map gets a row: its prediction, or the reason there is
/// none ("not_in_library": osu! does not have the map on this PC; "no_prediction": its file is gone or the
/// model does not score it under these mods; "not_ready": the player has no own numbers yet).
pub fn prediction_request(core: &Core, conn: &oops_db::Connection, owner_id: i64, folders: &[&Path], work_folder: &Path, cache_folder: &Path, asked: &[(i64, String)], now: i64) -> Result<Value, String> {
    if asked.len() > PREDICTION_REQUEST_MAX {
        return Err(format!("That is {} maps; the most one request can name is {PREDICTION_REQUEST_MAX}.", asked.len()));
    }
    let v = core.version()?;
    let ready = oops_db::own_numbers(conn, owner_id, &stamp_of(&v)?)?.is_some();
    let ids: Vec<i64> = asked.iter().map(|(id, _)| *id).collect();
    let found = oops_db::library_by_beatmap_ids(conn, &ids)?;
    let of = |id: i64| found.iter().find(|(i, _, _)| *i == id);
    let maps: Vec<(String, String, String)> = asked.iter().filter_map(|(id, mods)| Some((of(*id)?.1.clone(), mods.clone(), String::new()))).collect();
    let got = if ready && !maps.is_empty() { predict_maps(core, conn, owner_id, folders, work_folder, cache_folder, &maps, false)? } else { Value::Null };
    let rows: Vec<Value> = asked
        .iter()
        .map(|(id, mods)| {
            let mut row = serde_json::json!({ "map": id, "mods": mods, "name": of(*id).and_then(|f| f.2.clone()) });
            let prediction = of(*id).and_then(|f| got.as_array()?.iter().find(|r| r["id"][0] == f.1.as_str() && r["id"][1] == mods.as_str())).map(|r| &r["prediction"]).filter(|p| p.is_object());
            match prediction {
                Some(p) => row["prediction"] = p.clone(),
                None => row["reason"] = if of(*id).is_none() { "not_in_library" } else if !ready { "not_ready" } else { "no_prediction" }.into(),
            }
            row
        })
        .collect();
    Ok(serde_json::json!({ "oops_prediction_answers": PREDICTION_ANSWERS_FORMAT, "made_at": now, "model": v["stamp_text"], "ready": ready, "maps": rows }))
}

/// What a repeat of a map is worth to this player against the average. Null until the whole history has
/// been worked through (the model session, 2026-12-17: it is right only then).
pub fn own_learning(core: &Core, conn: &oops_db::Connection, owner_id: i64, work_folder: &Path) -> Result<Value, String> {
    if !prediction_progress(core, conn, owner_id)?.history_done {
        return Ok(Value::Null);
    }
    let stamp = core_stamp(core)?;
    let parse = |t: &Option<String>| t.as_deref().and_then(|t| serde_json::from_str::<Value>(t).ok());
    let plays: Vec<Value> = oops_db::predictions_of(conn, owner_id, &stamp)?
        .iter()
        .map(|(_, (_, key, predicted, played, _))| serde_json::json!({ "map_key": parse(key), "predicted": parse(predicted), "played": parse(played) }))
        .collect();
    Ok(ask_prediction(core, work_folder, "own-learning", &serde_json::json!({ "plays": plays }), None)?["learning"].clone())
}

/// The map statuses the player asked to count as well, from the app's saved
/// settings (`[{"id": ..., "value": ...}]`): a list of the core's status
/// names (`"loved"`, `"graveyard"`, ...). Nothing saved means none.
pub fn also_statuses(settings: &[Value]) -> Vec<String> {
    let mut out: Vec<String> = settings
        .iter()
        .find(|s| s["id"] == ALSO_STATUSES_SETTING)
        .and_then(|s| s["value"].as_array())
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    out.sort();
    out.dedup();
    out
}

/// Trend figures for series of points over time (the Timing page): the
/// screens send `{id: {points: [[unix seconds, value], ...], reference_time,
/// lower_is_better}}` and draw what the core answers for each id. Every
/// figure, and whether there are enough points for one, is the core's.
pub fn trend(core: &Core, series: &Value, work_folder: &Path) -> Result<Value, String> {
    std::fs::create_dir_all(work_folder)
        .map_err(|e| format!("can't create {}: {e}", work_folder.display()))?;
    // several screens can ask at once: each call has its own file
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let file = work_folder.join(format!("trend-{}-{n}.json", std::process::id()));
    std::fs::write(&file, serde_json::json!({ "series": series }).to_string())
        .map_err(|e| format!("can't write {}: {e}", file.display()))?;
    let answer = core.run_within(&["trend".into(), "--input".into(), file.clone().into()], SINGLE_LIMIT);
    let _ = std::fs::remove_file(&file);
    let answer = answer?;
    Ok(answer["series"].clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_core_that_never_finishes_is_stopped() {
        let mut core = Core::program("python3");
        core.first_args = vec!["-c".into(), "import time; time.sleep(60)".into()];
        let started = Instant::now();
        let err = core.run_within(&[], Duration::from_millis(400)).unwrap_err();
        assert!(err.starts_with(TOO_LONG), "{err}");
        assert!(started.elapsed() < Duration::from_secs(10));
        // a core that answers in time is read as before, long answers included
        core.first_args = vec!["-c".into(), "import json; print(json.dumps({'ok': True, 'pad': 'x' * 300000}))".into()];
        assert_eq!(core.run_within(&[], Duration::from_secs(30)).unwrap()["pad"].as_str().unwrap().len(), 300000);
    }

    #[test]
    fn one_bad_item_does_not_hold_up_the_rest_of_its_share() {
        let items: Vec<Value> = ["a", "bad", "c", "d"].iter().map(|id| serde_json::json!({ "id": id })).collect();
        let calls = std::cell::Cell::new(0);
        // a core that fails on any list holding "bad", and answers with the ids otherwise
        let run = |list: &[Value]| {
            calls.set(calls.get() + 1);
            if list.iter().any(|i| i["id"] == "bad") {
                return Err(format!("{TOO_LONG} (stopped)"));
            }
            Ok(serde_json::json!({ "results": list }))
        };
        let out = run_share(items.clone(), &run);
        assert_eq!(out.answers.len(), 3);
        assert_eq!(out.bad.len(), 1);
        assert_eq!(out.bad[0].0["id"], "bad");
        assert!(out.bad[0].1.starts_with(TOO_LONG) && out.nothing_worked.is_none());
        assert_eq!(calls.get(), 1 + 3 + 2, "the whole share once, then each item alone, the bad one twice");
        // a share that goes through is run once
        calls.set(0);
        let fine = run_share(items[2..].to_vec(), &run);
        assert_eq!((fine.answers.len(), fine.bad.len(), calls.get()), (1, 0, 1));
        // when nothing works at all, no item is blamed
        let broken = run_share(items.clone(), &|_: &[Value]| Err("the core is missing".to_string()));
        assert!(broken.bad.is_empty() && broken.answers.is_empty());
        assert_eq!(broken.nothing_worked.as_deref(), Some("the core is missing"));
        // one item alone that fails is blamed (after a second try)
        let single = run_share(items[1..2].to_vec(), &run);
        assert_eq!((single.bad.len(), single.nothing_worked.is_none()), (1, true));
    }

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
            serde_json::from_str(&std::fs::read_to_string(data.join("picks.json")).unwrap())
                .unwrap();
        let picked: Vec<&str> = picks
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["replay_hash"].as_str().unwrap())
            .collect();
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
            let p = judge_step(
                &core,
                &conn,
                4049894,
                &[&data],
                &dir,
                &dir.join("cache"),
                15,
                3,
                2,
            )
            .unwrap();
            assert!(p.done_now > 0 && p.remaining < left);
            left = p.remaining;
            steps += 1;
        }
        assert!(steps >= 3);
        let list = oops_db::plays(&conn, 4049894).unwrap();
        let stats: Vec<Value> = list
            .iter()
            .map(|p| serde_json::from_str(p.stats.as_deref().unwrap()).unwrap())
            .collect();
        let judged = stats.iter().filter(|s| s["judged"] == true).count();
        let gone = stats
            .iter()
            .filter(|s| s["reasons"][0] == "replay_gone" || s["reasons"][0] == "map_gone")
            .count();
        assert!(
            judged >= 5,
            "the plays with files in the test data are judged: {judged}"
        );
        assert_eq!(judged + gone, list.len());
        assert!(
            stats
                .iter()
                .filter(|s| s["judged"] == true)
                .all(|s| s["unstable_rate"].as_f64().unwrap() > 20.0)
        );
        assert!(
            !dir.join("judge-list.json").exists(),
            "the work file is cleaned up"
        );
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
        assert!(
            list.iter().all(|p| p.pp.is_some() != p.pp_why.is_some()),
            "each play has a number or a reason, never both"
        );
        assert!(
            list.iter()
                .filter_map(|p| p.pp)
                .all(|pp| pp > 1.0 && pp < 1000.0)
        );
        assert!(list.iter().any(|p| p.pp_why.as_deref() == Some("map_gone")));
        assert!(!dir.join("pp-list.json").exists());
        // every judged play was valued in the same pass: its map key and its boards
        let valued: Vec<Value> = list
            .iter()
            .filter_map(|p| p.scored.as_deref())
            .map(|t| serde_json::from_str(t).unwrap())
            .collect();
        assert_eq!(valued.len(), judged);
        assert!(
            valued
                .iter()
                .any(|v| v["boards"]["general"]["value"].as_f64().unwrap_or(0.0) > 100.0)
        );
        assert!(
            valued.iter().any(|v| v["map_key"][1] == "HDDT")
                && valued.iter().any(|v| v["map_key"][1] == "NM")
        );
        // the maps' summaries are kept, and their full entries are in the core's cache
        let stamp = core_stamp(&core).unwrap();
        assert!(stamp.contains("fit v") && stamp.contains("core "), "{stamp}");
        let key0 = valued[0]["map_key"][0].as_str().unwrap();
        let sums = oops_db::map_summaries(&conn, key0, &stamp).unwrap();
        assert!(!sums.is_empty() && sums[0].1.contains("map_level"));
        assert!(dir.join("cache").is_dir());
        // nothing is judged twice
        assert_eq!(
            judge_step(
                &core,
                &conn,
                4049894,
                &[&data],
                &dir,
                &dir.join("cache"),
                15,
                1,
                3
            )
            .unwrap(),
            JudgeProgress {
                done_now: 0,
                remaining: 0
            }
        );
        // levels: worked out from the valued plays, stored, and found again until something changes
        assert!(levels_stored(&core, &conn, 4049894, &[]).unwrap().is_none());
        let levels = levels_update(&core, &conn, 4049894, &dir, &dir.join("cache"), 5, &[]).unwrap();
        assert!(
            levels["boards"]["general"]["plays_counted"]
                .as_i64()
                .unwrap()
                >= 1,
            "{}",
            levels["reasons"]
        );
        assert!(levels["boards"]["general"]["level"].as_f64().unwrap() > 100.0);
        assert_eq!(
            levels_stored(&core, &conn, 4049894, &[]).unwrap().unwrap()["boards"]["general"]["level"],
            levels["boards"]["general"]["level"]
        );
        assert!(!dir.join("levels-plays.json").exists());
        // every play's timing against what the model expected of it comes with the levels (core 1.0.17)
        assert!(levels["timing"].as_array().is_some_and(|t| !t.is_empty() && t.iter().all(|r| r.get("ratio").is_some())));
        // the Settings switch for maps that are not ranked: the stored levels only stand for the choice they were made with
        let loved = vec!["loved".to_string()];
        assert_eq!(levels["also_statuses"], serde_json::json!([]));
        assert!(levels_stored(&core, &conn, 4049894, &loved).unwrap().is_none());
        // a name the release does not let a player add changes nothing, so the stored levels still stand
        assert!(levels_stored(&core, &conn, 4049894, &["made up".to_string()]).unwrap().is_some());
        let with_loved = levels_update(&core, &conn, 4049894, &dir, &dir.join("cache"), 6, &loved).unwrap();
        assert_eq!(with_loved["also_statuses"], serde_json::json!(["loved"]));
        assert!(with_loved["counted_map_statuses"].as_array().unwrap().contains(&serde_json::json!("loved")));
        assert!(levels_stored(&core, &conn, 4049894, &loved).unwrap().is_some());
        assert!(levels_stored(&core, &conn, 4049894, &[]).unwrap().is_none());
        levels_update(&core, &conn, 4049894, &dir, &dir.join("cache"), 7, &[]).unwrap();
        assert!(levels_stored(&core, &conn, 4049894, &[]).unwrap().is_some());
        // the setting as the screens save it
        let saved = |v: Value| vec![serde_json::json!({ "id": "text_size", "value": 1 }), serde_json::json!({ "id": ALSO_STATUSES_SETTING, "value": v })];
        assert_eq!(also_statuses(&saved(serde_json::json!(["loved", " graveyard ", "loved", "", 3]))), ["graveyard", "loved"]);
        assert!(also_statuses(&saved(serde_json::json!("loved"))).is_empty() && also_statuses(&[]).is_empty());
        // the trainers' library follows the same choice: the release's words turned into lazer's numbers
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(library_statuses(&core, &[]), [1, 2]);
        assert_eq!(library_statuses(&core, &names(&["loved"])), [1, 2, 4]);
        assert_eq!(library_statuses(&core, &names(&["graveyard", "loved", "no such status"])), [-2, 1, 2, 4]);
        // a core that does not say (an older one) means ranked and approved; a word the release does not let a player add is dropped
        assert_eq!(statuses_from(&Value::Null, &names(&["loved"])), [1, 2]);
        let told = serde_json::json!({ "names": { "1": "ranked", "3": "qualified", "4": "loved" }, "counting": ["ranked"], "addable": ["loved"] });
        assert_eq!(statuses_from(&told, &names(&["qualified", "loved"])), [1, 4]);
        // trend figures: the core's, for each series sent; too few points gives no figure
        let day = 86_400;
        let points: Vec<Value> = (0..20).map(|i| serde_json::json!([1_700_000_000 + i * 2 * day, 200 - i * 2])).collect();
        let trends = trend(&core, &serde_json::json!({ "falling": { "points": points, "lower_is_better": true }, "few": { "points": [[1_700_000_000, 5]] } }), &dir).unwrap();
        assert_eq!(trends["falling"]["enough"], true);
        assert!((trends["falling"]["per_month"].as_f64().unwrap() + 30.0).abs() < 0.5);
        assert_eq!((&trends["few"]["enough"], &trends["few"]["per_month"]), (&Value::Bool(false), &Value::Null));
        assert!(std::fs::read_dir(&dir).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().starts_with("trend-")));
        // the skill pages' numbers: every valued play has a stored block, and the core turns groups of them into graphs' numbers
        let with_block: Vec<String> = oops_db::skill_stats_blocks(&conn, 4049894, &stamp)
            .unwrap()
            .into_iter()
            .map(|(r, _)| r)
            .collect();
        assert_eq!(with_block.len(), judged);
        let groups = serde_json::json!([{ "id": "all", "plays": with_block }, { "id": "one", "plays": [with_block[0]] }, { "id": "none", "plays": ["nope"] }]);
        let stats = skill_stats(&core, &conn, 4049894, &groups, &Value::Null, &dir).unwrap();
        let got = stats["groups"].as_array().unwrap();
        assert_eq!(
            (
                got[0]["plays"].as_i64(),
                got[1]["plays"].as_i64(),
                got[2]["plays"].as_i64()
            ),
            (Some(judged as i64), Some(1), Some(0))
        );
        assert!(
            got[0]["boards"]["aim"]["offset_pct_of_radius"]
                .as_f64()
                .unwrap()
                > 1.0
        );
        assert!(!dir.join("skill-stats.json").exists());
        // strain: every play gets its demand second by second, once
        let total = strain_waiting(&core, &conn, 4049894).unwrap();
        assert!(total >= judged as i64);
        assert_eq!(strain_step(&core, &conn, 4049894, &[&data], &dir, 100, 8).unwrap(), JudgeProgress { done_now: total, remaining: 0 });
        let strain = strain_data(&core, &conn, 4049894, 0).unwrap();
        let strain = strain.as_array().unwrap();
        assert!(strain.len() >= judged, "{} of {judged}", strain.len());
        let (tap, finger, aim) = (strain[0][1].as_array().unwrap(), strain[0][2].as_array().unwrap(), strain[0][3].as_array().unwrap());
        assert!(tap.len() > 30 && tap.len() == finger.len() && tap.len() == aim.len());
        let most = |list: &Vec<Value>| list.iter().filter_map(|v| v.as_f64()).fold(0.0, f64::max);
        assert!(most(tap) > 3.0 && most(tap) < 30.0 && most(finger) <= most(tap) && most(aim) > 200.0, "{} {} {}", most(tap), most(finger), most(aim));
        // a play's strain is fixed once and never counted again
        let open = strain_unscored(&core, &conn, 4049894).unwrap();
        let open = open.as_array().unwrap();
        assert_eq!(open.len(), strain.len());
        assert!(open[0][1].as_i64().unwrap() <= open[open.len() - 1][1].as_i64().unwrap(), "oldest first");
        let first = open[0][0].as_str().unwrap();
        oops_db::save_strain_score(&conn, first, r#"{"tap":10}"#).unwrap();
        oops_db::save_strain_score(&conn, first, r#"{"tap":99}"#).unwrap();
        let fixed = strain_scores(&core, &conn, 4049894, 0).unwrap();
        assert_eq!(fixed, serde_json::json!([[first, { "tap": 10 }]]));
        assert_eq!(strain_unscored(&core, &conn, 4049894).unwrap().as_array().unwrap().len(), strain.len() - 1);
        // the pp trainer's starting point: the highest pp plays, each with its map's level on the boards
        let top = top_pp_maps(&core, &conn, 4049894, 30).unwrap();
        let top = top.as_array().unwrap();
        assert_eq!(top.len(), with_pp.min(30).min(judged), "every judged play with pp has its map's summary");
        assert!(top[0][1].as_f64().unwrap() >= top[top.len() - 1][1].as_f64().unwrap());
        assert!(top[0][3]["aim"].as_f64().unwrap() > 100.0);
        // export: the plays the core's levels count go into one zip named from the date and the player's id; none is sent twice
        let out = dir.join("out");
        let dry = export_plays(&core, &mut conn, 4049894, &[&data], &dir, &out, "test", true, 6).unwrap();
        let wanted = dry["plays"].as_i64().unwrap();
        assert!(wanted >= 1 && wanted <= judged as i64, "{dry}");
        assert!(dry["file"].is_null() && !out.exists(), "a dry run writes nothing");
        assert_eq!(dry["rule"], "core", "the core's own export_wanted decides");
        assert_eq!(dry["maps"], 0, "beatmap files do not travel (the release's map_file_travels)");
        let done = export_plays(&core, &mut conn, 4049894, &[&data], &dir, &out, "test", false, 6).unwrap();
        let file = PathBuf::from(done["file"].as_str().unwrap());
        let name = file.file_name().unwrap().to_string_lossy().to_string();
        assert!(name.starts_with("oops-4049894-20") && name.ends_with(".zip"), "{name}");
        assert!(file.is_file() && done["bytes"].as_i64().unwrap() > 10_000);
        assert_eq!((done["plays"].as_i64(), done["maps"].as_i64()), (Some(wanted), Some(0)));
        let again = export_plays(&core, &mut conn, 4049894, &[&data], &dir, &out, "test", false, 7).unwrap();
        assert_eq!((again["plays"].as_i64(), again["already_sent"].as_i64(), again["file"].is_null()), (Some(0), Some(wanted), true));
        assert!(!dir.join("export.json").exists());
    }

    #[test]
    fn the_history_is_predicted_block_by_block_from_earlier_plays_only() {
        let Some(data) = std::env::var_os("OOPS_TEST_DATA").map(PathBuf::from) else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let dir = std::env::temp_dir().join(format!("oops-predict-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut conn = oops_db::open(&dir.join("oops.db")).unwrap();
        // the plays the test data has both files for
        let picks: Value = serde_json::from_str(&std::fs::read_to_string(data.join("picks.json")).unwrap()).unwrap();
        let picked: Vec<&str> = picks.as_array().unwrap().iter().filter(|p| data.join(p["map_file"].as_str().unwrap()).is_file()).map(|p| p["replay_hash"].as_str().unwrap()).collect();
        let some: Vec<_> = oops_lazer_reader::scores(&data.join("client.realm"), 4049894, None).unwrap().into_iter().filter(|s| picked.contains(&s.replay_hash.as_str())).collect();
        oops_db::sync_plays(&mut conn, 4049894, 4049894, &some, None, 1).unwrap();
        let core = core();
        let (cache, me) = (dir.join("cache"), 4049894);
        while judge_step(&core, &conn, me, &[&data], &dir, &cache, 15, 1, 2).unwrap().remaining > 0 {}
        let stamp = core_stamp(&core).unwrap();
        let plays = oops_db::prediction_plays(&conn, me, &stamp).unwrap();
        let n = plays.len();
        assert!(n >= 5 && plays.windows(2).all(|w| w[0].date > w[1].date), "newest first, no two at the same moment");
        let step = |conn: &mut oops_db::Connection| prediction_step(&core, conn, me, &[&data], &dir, &cache, 3).unwrap();

        // with the real sizes a handful of plays is too few for own numbers (under 50 complete plays): nothing is made and nothing can be asked for
        let off = step(&mut conn);
        assert_eq!((off.did, off.ready, off.plays_done, off.plays_total, off.history_done), ("nothing", false, 0, n as i64, false));
        assert!(predict_maps(&core, &conn, me, &[&data], &dir, &cache, &[(plays[0].map_hash.clone().unwrap(), String::new(), String::new())], false).unwrap().is_null());
        assert!(player_shape(&core, &conn, me).unwrap().is_null() && own_learning(&core, &conn, me, &dir).unwrap().is_null());
        let unready = prediction_request(&core, &conn, me, &[&data], &dir, &cache, &[(9, String::new())], 5).unwrap();
        assert!(unready["ready"] == false && unready["maps"][0]["reason"] == "not_in_library");

        assert_eq!(prediction_progress(&core, &conn, me).unwrap().did, "too_few");
        // sized for the test: the own numbers made again after 2 plays, blocks of 2, and one earlier complete play enough
        unsafe { std::env::set_var("OOPS_PREDICTION_TEST", "2,2,1") };
        assert_eq!(prediction_progress(&core, &conn, me).unwrap().did, "own", "enough plays for the test's sizes, and no own numbers yet");
        let first = step(&mut conn);
        assert_eq!((first.did, first.ready, first.plays_done), ("own", true, 0));
        assert_eq!(prediction_progress(&core, &conn, me).unwrap().did, "block", "the history waits to be worked through");
        let own = oops_db::own_numbers(&conn, me, &stamp).unwrap().unwrap();
        assert_eq!((own.newest_date, own.at), (plays[0].date, 3));
        assert!(player_shape(&core, &conn, me).unwrap()["Aim"]["shape"].is_f64());
        // each board comes with the release's usual range, or says this player has too few misses expected there to set against it
        let shape = player_shape(&core, &conn, me).unwrap();
        let ranges = core.version().unwrap()["shape_range"].clone();
        assert!(ranges["min_misses_expected"] == 50 && ranges["boards"].as_object().unwrap().len() == 7);
        for (name, range) in ranges["boards"].as_object().unwrap() {
            let board = &shape[name];
            let enough = board["misses_expected"].as_f64().unwrap() >= 50.0;
            assert_eq!((&board["usual"], board["usual_too_few"].as_bool().unwrap()), (if enough { range } else { &Value::Null }, !enough), "{name}");
            assert!(range[0].as_f64().unwrap() < range[1].as_f64().unwrap() && board["usual_from"].as_str().unwrap().contains("13 players"));
        }
        // the history, newest block first
        let mut did = Vec::new();
        loop {
            let p = step(&mut conn);
            if p.did == "nothing" {
                assert!(p.history_done && p.plays_done == n as i64);
                break;
            }
            did.push((p.did, p.plays_done));
            assert!(did.len() < 20);
        }
        assert_eq!(did, (1..=n.div_ceil(2)).map(|b| ("block", (2 * b).min(n) as i64)).collect::<Vec<_>>());
        let hashes: Vec<String> = plays.iter().map(|p| p.replay_hash.clone()).collect();
        let rows = oops_db::predictions(&conn, &stamp, &hashes).unwrap();
        // a play with nothing before its block has no prediction, and says why; every other play has one
        let lone = 2 - n % 2; // the plays of the oldest block
        for (i, (hash, key, predicted, played, why)) in rows.iter().enumerate() {
            assert_eq!(hash, &hashes[i]);
            if i >= n - lone {
                assert!(predicted.is_none() && why.as_deref() == Some("too_few_earlier"));
                assert!(serde_json::from_str::<Value>(played.as_deref().unwrap()).unwrap()["complete"].is_boolean(), "its played result is kept: the attempts part counts it");
            } else {
                assert!(why.is_none() && key.as_deref() == plays[i].map_key.as_deref());
                let (was, got): (Value, Value) = (serde_json::from_str(predicted.as_deref().unwrap()).unwrap(), serde_json::from_str(played.as_deref().unwrap()).unwrap());
                assert!(was["predicted_for_this_player"]["accuracy"].is_f64() && was.get("next_attempts").is_none() && got["complete"].is_boolean());
            }
        }
        // the newest play was predicted from the plays before its block, not from the own numbers that include it
        let before = {
            let items: Vec<Value> = plays[2..].iter().map(|p| serde_json::json!({ "id": p.replay_hash, "replay": data.join(oops_lazer_reader::store_path(&p.replay_hash)), "map": data.join(oops_lazer_reader::store_path(p.map_hash.as_deref().unwrap())), "played_ts": p.date })).collect();
            ask_prediction(&core, &dir, "own-numbers", &serde_json::json!({ "plays": items }), Some(&cache)).unwrap()["own"].clone()
        };
        let newest = serde_json::json!({ "id": plays[0].replay_hash, "replay": data.join(oops_lazer_reader::store_path(&plays[0].replay_hash)), "map": data.join(oops_lazer_reader::store_path(plays[0].map_hash.as_deref().unwrap())) });
        let honest = ask_prediction(&core, &dir, "predict-plays", &serde_json::json!({ "own": before, "plays": [newest.clone()] }), Some(&cache)).unwrap()["results"][0]["predicted"].clone();
        let stored: Value = serde_json::from_str(rows[0].2.as_deref().unwrap()).unwrap();
        assert_eq!(stored["predicted_for_this_player"], honest["predicted_for_this_player"]);
        let own_now: Value = serde_json::from_str(&own.own).unwrap();
        let peeking = ask_prediction(&core, &dir, "predict-plays", &serde_json::json!({ "own": own_now, "plays": [newest] }), Some(&cache)).unwrap()["results"][0]["predicted"].clone();
        assert_ne!(stored["predicted_for_this_player"], peeking["predicted_for_this_player"]);

        assert_eq!(prediction_progress(&core, &conn, me).unwrap().did, "nothing");
        // a play not judged yet under this model: the work waits, and says so
        conn.execute("INSERT INTO plays (replay_hash, user_id, owner_id, date, in_lazer, first_seen, last_seen) VALUES ('not-judged', ?1, ?1, 1, 1, 1, 1)", [me]).unwrap();
        assert_eq!((prediction_progress(&core, &conn, me).unwrap().did, step(&mut conn).did), ("waiting", "waiting"));
        conn.execute("DELETE FROM plays WHERE replay_hash = 'not-judged'", []).unwrap();
        // what the screens ask for
        let shown = play_predictions(&core, &conn, me, &hashes).unwrap();
        assert_eq!(shown.as_array().unwrap().len(), n - lone);
        assert!(shown[0]["replay_hash"] == hashes[0].as_str() && shown[0]["played"]["misses"].is_i64());
        // on demand: the newest play's map has every earlier play of it worked through, the oldest play's has one that could not be
        let asked = [(plays[0].map_hash.clone().unwrap(), String::new(), String::new()), (plays[n - 1].map_hash.clone().unwrap(), String::new(), String::new()), ("0".repeat(64), String::new(), String::new())];
        let on_demand = predict_maps(&core, &conn, me, &[&data], &dir, &cache, &asked, true).unwrap();
        let on_demand = on_demand.as_array().unwrap();
        assert_eq!(on_demand.len(), 2, "the map whose file is gone is left out");
        for r in on_demand {
            // every play of the map has been worked through, so the next attempts are there; a play among the oldest,
            // which has no prediction, is counted as an earlier attempt and left out of the map's own offset (core 1.0.25)
            let key = r["prediction"]["key"].to_string();
            let complete = |i: usize| rows[i].3.as_deref().is_some_and(|t| serde_json::from_str::<Value>(t).unwrap()["complete"] == true);
            let of_it: Vec<usize> = (0..n).filter(|&i| plays[i].map_key.as_deref() == Some(key.as_str()) && complete(i)).collect();
            let next = &r["prediction"]["next_attempts"];
            assert_eq!(next[0]["earlier_attempts"].as_u64().unwrap() as usize, of_it.len(), "{key}");
            assert!(next.as_array().unwrap().len() == 3 && r["prediction"]["confidence"]["level"] == "normal" && r["prediction"]["predicted_for_this_player"]["game_accuracy"].is_f64());
            assert!(r["prediction"]["expected_at_these_levels"]["by_skill"].is_object());
        }
        assert!(own_learning(&core, &conn, me, &dir).unwrap()["accuracy"].is_f64());

        // a changed speed: the prediction is given, and marked as low confidence; plain mods are not marked
        let fast = [(plays[0].map_hash.clone().unwrap(), "DT".to_string(), "DT(speed_change=1.3)".to_string()), (plays[0].map_hash.clone().unwrap(), "DT".to_string(), String::new())];
        let fast = predict_maps(&core, &conn, me, &[&data], &dir, &cache, &fast, false).unwrap();
        let (changed, plain) = (&fast[0]["prediction"], &fast[1]["prediction"]);
        assert!(changed["key"][2].as_str().unwrap().contains("1.3") && changed["low_confidence"] == "changed_speed" && changed["predicted_for_this_player"]["pp"].is_null());
        assert!(plain["key"][2] == "" && plain.get("low_confidence").is_none() && plain["predicted_for_this_player"]["pp"].is_f64());
        assert!(changed["confidence"]["level"] == "low" && !changed["confidence"]["reasons"][0].as_str().unwrap().is_empty() && plain["confidence"]["level"] == "normal");
        // a prediction stored by the core before it said so itself: the settings in its key decide
        let mut old = serde_json::json!({ "key": ["h", "DT", "DT(speed_change=1.3)"] });
        mark_low_confidence(&mut old);
        let mut old_plain = serde_json::json!({ "key": ["h", "DT", ""] });
        mark_low_confidence(&mut old_plain);
        assert!(old["low_confidence"] == "changed_speed" && old_plain.get("low_confidence").is_none());
        assert_ne!(changed["predicted_for_this_player"]["accuracy"], plain["predicted_for_this_player"]["accuracy"]);
        assert!(shown.as_array().unwrap().iter().all(|p| p["predicted"].get("low_confidence").is_none()));

        // a list of maps an AI agent asked for, by beatmap id: every map asked gets a row, in order, with a prediction or the reason
        let hash = plays[0].map_hash.clone().unwrap();
        conn.execute("INSERT INTO library (map_hash, beatmap_id, artist, title, difficulty_name, status) VALUES (?1, 4242, 'An artist', 'A title', 'Hard', 1)", [&hash]).unwrap();
        conn.execute("INSERT INTO library (map_hash, beatmap_id, status) VALUES (?1, 4343, 1)", ["f".repeat(64)]).unwrap();
        let asked = [(4242, String::new()), (9, String::new()), (4242, "HD".to_string()), (4343, String::new())];
        let answers = prediction_request(&core, &conn, me, &[&data], &dir, &cache, &asked, 5).unwrap();
        assert!(answers["oops_prediction_answers"] == 1 && answers["ready"] == true && answers["made_at"] == 5 && answers["model"].as_str().unwrap().contains("fit v"));
        let answered = answers["maps"].as_array().unwrap();
        assert_eq!(answered.iter().map(|r| (r["map"].as_i64().unwrap(), r["reason"].as_str().unwrap_or("")) ).collect::<Vec<_>>(), [(4242, ""), (9, "not_in_library"), (4242, ""), (4343, "no_prediction")]);
        assert!(answered[0]["name"] == "An artist - A title [Hard]" && answered[0]["prediction"]["key"][1] == "NM" && answered[2]["prediction"]["key"][1] == "HD");
        assert_ne!(answered[0]["prediction"]["predicted_for_this_player"], answered[2]["prediction"]["predicted_for_this_player"]);
        assert!(prediction_request(&core, &conn, me, &[&data], &dir, &cache, &vec![(1, String::new()); 101], 5).unwrap_err().contains("101 maps"));

        // two new plays come in: they are predicted with the numbers as they stood, and only then do the numbers move on
        conn.execute("UPDATE own_numbers SET newest_date = ?1, own = ?2", (plays[2].date, before.to_string())).unwrap();
        conn.execute("DELETE FROM predictions WHERE replay_hash IN (?1, ?2)", [&hashes[0], &hashes[1]]).unwrap();
        assert_eq!(step(&mut conn).did, "block");
        assert_eq!(oops_db::predictions(&conn, &stamp, &hashes[..1]).unwrap()[0].2, rows[0].2);
        assert_eq!(oops_db::own_numbers(&conn, me, &stamp).unwrap().unwrap().newest_date, plays[2].date);
        assert_eq!(step(&mut conn).did, "own");
        assert_eq!(oops_db::own_numbers(&conn, me, &stamp).unwrap().unwrap().newest_date, plays[0].date);
        assert_eq!(step(&mut conn).did, "nothing");

        // a new model: its numbers go with the rest
        oops_db::forget_other_models(&conn, "another stamp").unwrap();
        assert!(oops_db::own_numbers(&conn, me, &stamp).unwrap().is_none() && oops_db::predictions(&conn, &stamp, &hashes).unwrap().is_empty());
        unsafe { std::env::remove_var("OOPS_PREDICTION_TEST") };
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_real_play_is_judged() {
        let Some(data) = std::env::var_os("OOPS_TEST_DATA").map(PathBuf::from) else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let picks: Value =
            serde_json::from_str(&std::fs::read_to_string(data.join("picks.json")).unwrap())
                .unwrap();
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
        assert_eq!(
            full["objects"].as_array().unwrap().len(),
            full["facts"].as_array().unwrap().len()
        );
    }

    #[test]
    fn the_background_library_switch_and_the_mod_list_are_read() {
        assert!(!library_background_on(&[]));
        assert!(!library_background_on(&[serde_json::json!({ "id": "library_background", "value": false })]));
        assert!(!library_background_on(&[serde_json::json!({ "id": "library_background", "value": "yes" })]));
        assert!(library_background_on(&[serde_json::json!({ "id": "other", "value": 1 }), serde_json::json!({ "id": "library_background", "value": true })]));
        assert_eq!(trainer_mods(r#"{"mods": ["", "HD", "HDDT"], "count": 3}"#), vec!["", "HD", "HDDT"]);
        assert_eq!(trainer_mods(r#"{"mods": ["", "HD"], "background_also": ["EZ", "HD"]}"#), vec!["", "HD", "EZ"]);
        // the app's own file: the trainers' seven, and Easy with its combinations for the background
        let ours = trainer_mods(include_str!("../../../src/data/trainer-settings.json"));
        assert_eq!(background_mod_order(&ours), vec!["", "HR", "DT", "HT", "EZ", "EZDT", "EZHT", "HD", "HDHR", "HDDT", "EZHD", "EZHDDT"]);
        assert!(trainer_mods("not json").is_empty());
        let order = |mods: &[&str]| background_mod_order(&mods.iter().map(|m| m.to_string()).collect::<Vec<_>>());
        assert_eq!(order(&["", "HD", "HR", "HDHR", "DT", "HDDT", "HT"]), vec!["", "HR", "DT", "HT", "HD", "HDHR", "HDDT"]);
    }

    #[test]
    fn the_trainer_scores_library_maps_and_estimates_them() {
        let Some(data) = std::env::var_os("OOPS_TEST_DATA").map(PathBuf::from) else {
            return eprintln!("skipped: OOPS_TEST_DATA is not set");
        };
        let dir = std::env::temp_dir().join(format!("oops-trainer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut conn = oops_db::open(&dir.join("oops.db")).unwrap();
        // a small library: the maps of the picked plays (their files are in the test data), and one whose file is gone
        let picks: Value = serde_json::from_slice(&std::fs::read(data.join("picks.json")).unwrap()).unwrap();
        let mut hashes: Vec<String> = picks.as_array().unwrap().iter().map(|p| p["map_file"].as_str().unwrap().rsplit('/').next().unwrap().to_string()).collect();
        hashes.sort();
        hashes.dedup();
        hashes.retain(|h| data.join(oops_lazer_reader::store_path(h)).is_file());
        assert!(hashes.len() >= 3);
        let map = |hash: &str| oops_lazer_reader::Beatmap {
            map_hash: hash.into(),
            map_md5: None,
            beatmap_id: Some(1),
            difficulty_name: Some("Hard".into()),
            artist: Some("An artist".into()),
            title: Some("A title".into()),
            mapper: None,
            bpm: None,
            length_ms: None,
            status: Some(1),
            stars: None,
        };
        let mut library: Vec<_> = hashes.iter().map(|h| map(h)).collect();
        library.push(map("0000gone"));
        oops_db::sync_library(&mut conn, &library).unwrap();
        // the tempo of every map whose file is there is read once; the gone one waits
        assert_eq!(library_tempo(&mut conn, &[&data], 1000).unwrap(), hashes.len() as i64);
        assert_eq!(library_tempo(&mut conn, &[&data], 1000).unwrap(), 0);
        let (with, low_ok): (i64, i64) = conn.query_row("SELECT COUNT(bpm_min), SUM(bpm_min > 30 AND bpm_max >= bpm_min AND bpm_max < 1000) FROM library WHERE tempo_read = 1", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((with, low_ok), (hashes.len() as i64, hashes.len() as i64));
        assert_eq!(oops_db::library_without_tempo(&conn, 10).unwrap(), vec!["0000gone".to_string()]);
        let core = core();
        let mods = vec!["".to_string(), "HDDT".to_string()];
        let total = library.len() as i64 * 2;
        assert_eq!(library_waiting(&core, &conn, &mods, &[]).unwrap(), LibraryProgress { done_now: 0, remaining: total, total });
        let mut left = total;
        while left > 0 {
            let p = library_step(&core, &conn, &[&data], &dir, &mods, 4, 2, 9, &[]).unwrap();
            assert!(p.done_now > 0 && p.remaining < left);
            left = p.remaining;
        }
        let got = trainer_data(&core, &conn, &[]).unwrap();
        assert_eq!(got["library"].as_array().unwrap().len(), library.len());
        let maps = got["maps"].as_array().unwrap();
        assert_eq!(maps.len(), hashes.len() * 2, "the map whose file is gone has no level");
        let of = |mods: &str| maps.iter().find(|m| m[0] == hashes[0].as_str() && m[1] == mods).unwrap()[2]["general"].as_f64().unwrap();
        assert!(of("HDDT") > of("") + 50.0, "Double Time makes the map harder: {} against {}", of("HDDT"), of(""));
        let levels = serde_json::json!({ "general": 600, "aim": 600 });
        let est = trainer_estimate(&core, &[&data], &dir, &[(hashes[0].clone(), "HDDT".into())], &levels).unwrap();
        let general = &est[0]["boards"]["general"];
        assert!(general["value_clean"].as_f64().unwrap() > general["value_as_expected"].as_f64().unwrap());
        assert!((general["map_level"].as_f64().unwrap() - of("HDDT")).abs() < 0.1);
        // the pp trainer: Double Time is worth more than no mod, and 99% more than 95%
        let pp = |mods: &str, acc: f64| trainer_pp(&core, &[&data], &dir, &[(hashes[0].clone(), mods.into())], acc).unwrap()[0]["pp"].as_f64().unwrap();
        assert!(pp("DT", 0.98) > pp("", 0.98) * 1.5);
        assert!(pp("", 0.99) > pp("", 0.95) && pp("", 0.95) > 20.0);
        // The numbers for how alike two maps are come with the no-mod ratings, as the core gave them, beside
        // the release's rule (the similar map hotkey reads both)
        let alike = alike_library(&core, &conn, &[]).unwrap();
        assert!(alike["rule"]["level_boards"].as_array().is_some_and(|b| b.len() == 9) && alike["rule"]["level_spread"].as_f64().unwrap() > 0.0);
        let alike_maps = alike["maps"].as_array().unwrap();
        assert_eq!(alike_maps.len(), hashes.len(), "one per map rated with no mod, none for the map whose file is gone");
        for m in alike_maps {
            assert!(hashes.iter().any(|h| m["map_hash"] == h.as_str()));
            assert!(m["alike"]["levels"]["general"].as_f64().unwrap() > 100.0 && m["alike"]["notes"].as_i64().unwrap() > 10);
            assert!(m["alike"]["shares"].is_object() && m["alike"]["speed_counts"].is_boolean());
            assert!(m["name"] == "An artist - A title [Hard]" && m["beatmap_id"].is_i64());
        }
        assert_eq!(alike_maps.iter().find(|m| m["map_hash"] == hashes[0].as_str()).unwrap()["alike"]["levels"]["general"].as_f64().unwrap(), of(""));
        // Trim: a map set aside is gone from the trainer's list, is not waited for, and comes back with the rest
        assert_eq!(oops_db::trim_library(&mut conn, &[hashes[0].clone(), "not-a-map".into()]).unwrap(), 1);
        let trimmed = trainer_data(&core, &conn, &[]).unwrap();
        assert!(alike_library(&core, &conn, &[]).unwrap()["maps"].as_array().unwrap().iter().all(|m| m["map_hash"] != hashes[0].as_str()));
        assert_eq!(trimmed["library"].as_array().unwrap().len(), library.len() - 1);
        assert!(trimmed["maps"].as_array().unwrap().iter().all(|m| m[0] != hashes[0].as_str()));
        assert_eq!(library_waiting(&core, &conn, &mods, &[]).unwrap().total, total - 2);
        assert_eq!(oops_db::library_counts(&conn).unwrap(), (total, 1));
        assert_eq!(oops_db::untrim_library(&conn).unwrap(), 1);
        assert_eq!(trainer_data(&core, &conn, &[]).unwrap()["maps"].as_array().unwrap().len(), hashes.len() * 2);
        // Purge: every rating goes, the maps stay and wait to be rated again
        assert_eq!(oops_db::purge_trainer_maps(&conn).unwrap(), total);
        assert_eq!(library_waiting(&core, &conn, &mods, &[]).unwrap(), LibraryProgress { done_now: 0, remaining: total, total });
        assert_eq!(trainer_data(&core, &conn, &[]).unwrap()["library"].as_array().unwrap().len(), library.len());
        // the slow background step rates them again, twelve (map, mods) pairs at a time, then finds nothing left
        let first = library_background_step(&core, &conn, &[&data], &dir.join("background"), &mods, 9, &[]).unwrap();
        assert_eq!(first, LibraryProgress { done_now: total.min(LIBRARY_BACKGROUND_STEP), remaining: total - total.min(LIBRARY_BACKGROUND_STEP), total });
        let mut last = first;
        while last.remaining > 0 {
            last = library_background_step(&core, &conn, &[&data], &dir.join("background"), &mods, 9, &[]).unwrap();
            assert!(last.done_now > 0);
        }
        assert_eq!(library_background_step(&core, &conn, &[&data], &dir.join("background"), &mods, 9, &[]).unwrap(), LibraryProgress { done_now: 0, remaining: 0, total });
        assert_eq!(trainer_data(&core, &conn, &[]).unwrap()["maps"].as_array().unwrap().len(), hashes.len() * 2);
    }
}
