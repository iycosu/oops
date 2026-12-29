//! The small program behind the oO!ps window.
//!
//! It keeps the app's own data in the app's data folder on this PC. Nothing
//! here talks to a server.

mod lazer;
mod store;

use serde_json::Value;
use tauri::{Emitter, Manager};

/// Every saved check-in.
#[tauri::command]
fn checkins_load(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    store::load_list(&store::data_file(&app, store::CHECKINS_FILE)?, "checkins")
}

/// Save one check-in. A check-in with the same id is replaced.
#[tauri::command]
fn checkins_save(app: tauri::AppHandle, checkin: Value) -> Result<(), String> {
    store::save_item(
        &store::data_file(&app, store::CHECKINS_FILE)?,
        "checkins",
        checkin,
    )
}

/// Every saved setting, as `{"id": <name>, "value": <value>}` items.
#[tauri::command]
fn settings_load(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    store::load_list(&store::data_file(&app, store::SETTINGS_FILE)?, "settings")
}

/// Save one setting. A setting with the same id is replaced.
#[tauri::command]
fn settings_save(app: tauri::AppHandle, setting: Value) -> Result<(), String> {
    store::save_item(
        &store::data_file(&app, store::SETTINGS_FILE)?,
        "settings",
        setting,
    )
}

/// The players found in this PC's osu!lazer data, most saved replays first.
///
/// Reads only: it copies lazer's database file into the app's own data
/// folder and reads the copy. Nothing in the osu! folder is changed.
/// (Off the window's own thread, like `plays_sync`: the first look at an
/// osu!stable installation reads every saved replay once.)
#[tauri::command]
async fn lazer_players(app: tauri::AppHandle) -> Result<Value, String> {
    if let Some(folder) = stable_folder(&app)? {
        // osu!stable was chosen in Settings: the players are the names in its saved replays
        let players = oops_stable_reader::users(&folder, &store::data_dir(&app)?.join("stable"))?;
        return Ok(serde_json::json!({ "osu_folder": folder.to_string_lossy(), "players": players, "source": "stable" }));
    }
    let osu = lazer::osu_folder(&app)?;
    let copy = oops_lazer_reader::snapshot(&osu, &store::data_dir(&app)?.join("lazer"))?;
    let players = oops_lazer_reader::users(&copy)?;
    Ok(serde_json::json!({
        "osu_folder": osu.to_string_lossy(),
        "players": players,
    }))
}

/// A fingerprint of lazer's database file, so the screens can tell cheaply
/// whether anything changed since the last look. Reads a few bytes only.
#[tauri::command]
fn lazer_stamp(app: tauri::AppHandle) -> Result<Option<String>, String> {
    if let Some(folder) = stable_folder(&app)? {
        return Ok(oops_stable_reader::stamp(&folder));
    }
    let lazer_now = oops_lazer_reader::stamp(&lazer::osu_folder(&app)?);
    // "both": a new replay in osu!stable counts as a change too. Its fingerprint lists a folder of files,
    // so it is taken at most every 20 seconds however often the screens ask.
    if let Some(also) = also_stable(&app)? {
        static LAST: std::sync::Mutex<Option<(std::time::Instant, std::path::PathBuf, Option<String>)>> = std::sync::Mutex::new(None);
        let mut last = LAST.lock().map_err(|e| e.to_string())?;
        let fresh = matches!(&*last, Some((at, folder, _)) if at.elapsed().as_secs() < 20 && *folder == also.folder);
        if !fresh {
            *last = Some((std::time::Instant::now(), also.folder.clone(), oops_stable_reader::stamp(&also.folder)));
        }
        let stable = last.as_ref().and_then(|(_, _, s)| s.clone()).unwrap_or_default();
        return Ok(lazer_now.map(|l| format!("{l}|{stable}")));
    }
    Ok(lazer_now)
}

/// Open a web address in the player's browser. Only the short list of
/// addresses in `oops-links` is allowed (the Discord, the osu! website).
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    oops_links::open(&url)
}

/// The osu!stable folder chosen in Settings as the place to read from, if
/// one was. None: the app reads osu!lazer, as it does unless told otherwise.
fn stable_folder(app: &tauri::AppHandle) -> Result<Option<std::path::PathBuf>, String> {
    let settings = store::load_list(&store::data_file(app, store::SETTINGS_FILE)?, "settings")?;
    Ok(oops_stable_reader::chosen_folder(&settings))
}

/// The osu!stable folder read beside osu!lazer, when "both" was chosen in Settings.
fn also_stable(app: &tauri::AppHandle) -> Result<Option<oops_stable_reader::Also>, String> {
    let settings = store::load_list(&store::data_file(app, store::SETTINGS_FILE)?, "settings")?;
    Ok(oops_stable_reader::also_folder(&settings))
}

/// The player names found in an osu!stable folder's saved replays, most replays first, for the player to
/// tick the ones that are theirs. Reads only. The first look reads every saved replay once.
#[tauri::command]
async fn stable_names(app: tauri::AppHandle, folder: String) -> Result<Value, String> {
    let folder = std::path::PathBuf::from(folder.trim());
    serde_json::to_value(oops_stable_reader::users(&folder, &store::data_dir(&app)?.join("stable"))?).map_err(|e| e.to_string())
}

/// Look at a folder (or, with none given, the usual place) and say whether
/// it is an osu!stable installation the app can read. Reads only.
#[tauri::command]
async fn stable_check(app: tauri::AppHandle, folder: Option<String>) -> Result<Value, String> {
    let folder = match folder.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
        Some(f) => std::path::PathBuf::from(f),
        None => oops_stable_reader::default_folder(
            &app.path().local_data_dir().map_err(|e| format!("can't find this PC's app data folder: {e}"))?,
        ),
    };
    serde_json::to_value(oops_stable_reader::check(&folder)).map_err(|e| e.to_string())
}

/// The "next map" hotkey the player bound in Settings, as the watcher below
/// uses it. None: no key is bound, and no key is asked about.
static HOTKEY: std::sync::Mutex<Option<oops_hotkey::Binding>> = std::sync::Mutex::new(None);

/// The "similar map" hotkey (round 13; iyc 2026-12-13), watched beside it.
static SIMILAR_HOTKEY: std::sync::Mutex<Option<oops_hotkey::Binding>> = std::sync::Mutex::new(None);

/// Read the bound hotkey from the saved settings again (at start, and after
/// the Settings screen changed it). Returns whether a key is bound.
fn hotkey_read(app: &tauri::AppHandle) -> Result<bool, String> {
    let settings = store::load_list(&store::data_file(app, store::SETTINGS_FILE)?, "settings")?;
    let bound = oops_hotkey::binding(&settings);
    *HOTKEY.lock().map_err(|_| "the hotkey could not be set".to_string())? = bound;
    let similar = oops_hotkey::binding_of(&settings, oops_hotkey::SIMILAR_SETTING);
    *SIMILAR_HOTKEY.lock().map_err(|_| "the hotkey could not be set".to_string())? = similar;
    Ok(bound.is_some() || similar.is_some())
}

#[tauri::command]
async fn hotkey_reload(app: tauri::AppHandle) -> Result<bool, String> {
    hotkey_read(&app)
}

/// Watch for the bound keys and tell the screens when one is pressed
/// (`oops:hotkey-next`, `oops:hotkey-similar`). Runs for as long as the app
/// does. It asks Windows whether those keys are down, a few dozen times a
/// second; it sits in nobody's way and looks at no other key (see the
/// hotkey crate).
fn hotkey_watch(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let keys: [(&std::sync::Mutex<Option<oops_hotkey::Binding>>, &str); 2] = [(&HOTKEY, "oops:hotkey-next"), (&SIMILAR_HOTKEY, "oops:hotkey-similar")];
        let mut watch = [oops_hotkey::Watch::default(), oops_hotkey::Watch::default()];
        let mut last: [Option<oops_hotkey::Binding>; 2] = [None, None];
        loop {
            std::thread::sleep(std::time::Duration::from_millis(oops_hotkey::POLL_MS));
            for (k, (slot, event)) in keys.iter().enumerate() {
                let bound = slot.lock().map(|b| *b).unwrap_or(None);
                if bound != last[k] {
                    // a new binding: a key still held from setting it is not a press
                    last[k] = bound;
                    watch[k].reset();
                    if let Some(b) = bound {
                        watch[k].step(&b, oops_hotkey::key_down);
                    }
                    continue;
                }
                if let Some(b) = bound {
                    if watch[k].step(&b, oops_hotkey::key_down) {
                        let _ = app.emit(event, ());
                    }
                }
            }
        }
    });
}

/// Whether a play is going on in osu!lazer right now, from lazer's newest
/// log file (read only; a few seconds behind the game). With osu!stable as
/// the source nothing is known.
#[tauri::command]
async fn lazer_playing(app: tauri::AppHandle) -> Result<Value, String> {
    let now = if stable_folder(&app)?.is_some() {
        oops_lazer_reader::attempts::Playing { known: false, in_play: false, since: None, map_text: None }
    } else {
        oops_lazer_reader::attempts::playing(&lazer::osu_folder(&app)?)
    };
    serde_json::to_value(now).map_err(|e| e.to_string())
}

/// The plays started in osu!lazer from `from` up to `to` (unix seconds), with or without a saved replay.
#[tauri::command]
async fn attempts_list(app: tauri::AppHandle, from: i64, to: i64) -> Result<Value, String> {
    let conn = open_db(&app)?;
    serde_json::to_value(oops_db::attempts_between(&conn, from, to)?).map_err(|e| e.to_string())
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn open_db(app: &tauri::AppHandle) -> Result<oops_db::Connection, String> {
    oops_db::open(&store::data_dir(app)?.join("oops.db"))
}

/// Bring the app's own record of the chosen player's plays up to date with
/// osu!lazer. Plays are added and refreshed, never removed.
///
/// Plays lazer saved while signed out (under its own ID, with the same name)
/// are brought in too, marked as not counting toward boards and levels.
#[tauri::command]
async fn plays_sync(
    app: tauri::AppHandle,
    user_id: i64,
    username: Option<String>,
    guests: Option<bool>,
) -> Result<Value, String> {
    use oops_lazer_reader as lazer_data;
    const SIGNED_OUT_ID: i64 = 1;
    if let Some(folder) = stable_folder(&app)? {
        // osu!stable: its saved replays under this player's name. Each play's replay and beatmap file is
        // copied into the app's own store as it is listed, where the rest of the app finds it.
        let data = store::data_dir(&app)?;
        let scores = oops_stable_reader::scores(&folder, &data.join("stable"), &data.join("archive"), user_id)?;
        let mut conn = open_db(&app)?;
        // a player kept from osu!lazer (a real account number) has no plays here: their record is left as it is
        let new = if user_id < 0 { oops_db::sync_plays(&mut conn, user_id, user_id, &scores, None, now())? } else { 0 };
        return serde_json::to_value(oops_db::summary(&conn, user_id, new)?).map_err(|e| e.to_string());
    }
    let osu = lazer::osu_folder(&app)?;
    let copy = lazer_data::snapshot(&osu, &store::data_dir(&app)?.join("lazer"))?;
    let mut conn = open_db(&app)?;
    let at = now();
    let scores = lazer_data::scores(&copy, user_id, None)?;
    let mut new = oops_db::sync_plays(&mut conn, user_id, user_id, &scores, None, at)?;
    let mut from_lazer = scores; // every play lazer gave for this player, to tell second copies in osu!stable by
    if user_id != SIGNED_OUT_ID && username.is_some() {
        let same_name = lazer_data::users(&copy)?
            .iter()
            .any(|u| u.user_id == SIGNED_OUT_ID && u.username == username);
        if same_name {
            let signed_out = lazer_data::scores(&copy, SIGNED_OUT_ID, None)?;
            new += oops_db::sync_plays(
                &mut conn,
                user_id,
                SIGNED_OUT_ID,
                &signed_out,
                Some(oops_db::SIGNED_OUT),
                at,
            )?;
            from_lazer.extend(signed_out);
        }
    }
    // Guest plays (Settings): every play of lazer's guest account, whatever name it carries, when the player
    // says those are theirs. Like signed-out plays they are valued but never move boards or levels.
    // osu!lazer saves a play made with nobody signed in under one of two numbers: 1 (its fallback when it
    // has no account to name) or 0 (its "Guest" account). Both are guest plays here.
    const GUEST_ID: i64 = 0;
    if guests == Some(true) && user_id > SIGNED_OUT_ID {
        let same_name = username.is_some() && lazer_data::users(&copy)?.iter().any(|u| u.user_id == SIGNED_OUT_ID && u.username == username);
        if !same_name {
            let guest = lazer_data::scores(&copy, SIGNED_OUT_ID, None)?;
            new += oops_db::sync_plays(&mut conn, user_id, SIGNED_OUT_ID, &guest, Some(oops_db::GUEST), at)?;
            from_lazer.extend(guest);
        }
        // kept under their own number, so that listing them never unlists the plays stored under 1
        let guest = lazer_data::scores(&copy, GUEST_ID, None)?;
        new += oops_db::sync_plays(&mut conn, user_id, GUEST_ID, &guest, Some(oops_db::GUEST), at)?;
        from_lazer.extend(guest);
    }
    // Every play started, from lazer's own logs, whether or not it left a replay. Lazer deletes its logs after
    // about a week, so they are read on every look. It never stops the plays being read: a log that can't be
    // read now is read next time.
    let _ = oops_db::sync_attempts(&mut conn, &osu);
    // "Both" in Settings: the plays osu!stable saved under this player's names are read as well and filed
    // under the same player. A play osu!lazer has too is kept once, as lazer's. A stable folder that can't
    // be read never stops lazer's plays being read: the screens are told what went wrong.
    let mut stable_note: Option<(i64, i64, Option<String>)> = None;
    if let Some(also) = also_stable(&app)? {
        let names = also.names.unwrap_or_else(|| username.iter().cloned().collect());
        let data = store::data_dir(&app)?;
        stable_note = Some(match oops_stable_reader::scores_named(&also.folder, &data.join("stable"), &data.join("archive"), &names) {
            Ok(found) => {
                let (keep, repeats) = oops_stable_reader::split_repeats(found, &from_lazer);
                // a second copy the app took in earlier, before lazer had the play: taken out again
                // (never a file lazer itself lists: that row is lazer's play)
                let lazer_files: std::collections::HashSet<&str> = from_lazer.iter().map(|s| s.replay_hash.as_str()).collect();
                let twins: Vec<String> = repeats.iter().filter(|s| !lazer_files.contains(s.replay_hash.as_str())).map(|s| s.replay_hash.clone()).collect();
                oops_db::forget_plays(&mut conn, &twins)?;
                new += oops_db::sync_plays(&mut conn, user_id, oops_db::FROM_STABLE, &keep, None, at)?;
                (keep.len() as i64, repeats.len() as i64, None)
            }
            Err(e) => (0, 0, Some(e)),
        });
    }
    let mut out = serde_json::to_value(oops_db::summary(&conn, user_id, new)?).map_err(|e| e.to_string())?;
    if let Some((kept, repeats, problem)) = stable_note {
        out["from_stable"] = serde_json::json!({ "plays": kept, "also_in_lazer": repeats, "problem": problem });
    }
    Ok(out)
}

/// Every play the app has for the chosen player, newest first.
#[tauri::command]
fn plays_list(app: tauri::AppHandle, user_id: i64) -> Result<Value, String> {
    serde_json::to_value(oops_db::plays(&open_db(&app)?, user_id)?).map_err(|e| e.to_string())
}

/// Copy the replay and beatmap files of a few more plays into the app's own
/// store, so they survive being deleted from osu!lazer. The screens call
/// this repeatedly until nothing remains. Only reads from the osu! folder.
#[tauri::command]
fn plays_keep_files(app: tauri::AppHandle, user_id: i64, limit: i64) -> Result<Value, String> {
    let osu = lazer::osu_folder(&app)?;
    let archive = store::data_dir(&app)?.join("archive");
    let mut conn = open_db(&app)?;
    let step = oops_db::archive_step(&mut conn, user_id, &osu, &archive, limit.clamp(1, 500))?;
    serde_json::to_value(step).map_err(|e| e.to_string())
}

/// The scoring core shipped inside the app (see `core-runner`).
fn scoring_core(app: &tauri::AppHandle) -> Result<oops_core_runner::Core, String> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("can't find the app's own files: {e}"))?;
    let name = if cfg!(windows) { "oops-core.exe" } else { "oops-core" };
    Ok(oops_core_runner::Core::program(dir.join("core").join(name)))
}

/// Is the scoring core there and answering? For the Settings screen.
#[tauri::command]
async fn core_check(app: tauri::AppHandle) -> Result<Value, String> {
    scoring_core(&app)?.version()
}

/// Judge one play by lazer's rules and return its header: unstable rate,
/// early/late offset, slider breaks and so on. Reads the app's own copy of
/// the replay and beatmap, or lazer's if the app hasn't copied them yet.
#[tauri::command]
async fn play_judge(app: tauri::AppHandle, replay_hash: String) -> Result<Value, String> {
    if replay_hash.is_empty() || !replay_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("that is not a play".to_string());
    }
    let map_hash = oops_db::play_map(&open_db(&app)?, &replay_hash)?
        .ok_or("the app has no such play")?
        .ok_or("this play's beatmap is not known, so it can't be judged")?;
    let archive = store::data_dir(&app)?.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let find = |hash: &str, what: &str| {
        let rel = oops_lazer_reader::store_path(hash);
        [archive.join(&rel), osu.join(&rel)]
            .into_iter()
            .find(|p| p.is_file())
            .ok_or(format!("the {what} file is no longer on this PC, so the play can't be judged"))
    };
    let replay = find(&replay_hash, "replay")?;
    let map = find(&map_hash, "beatmap")?;
    scoring_core(&app)?.judge(&replay, &map, false)
}

/// Everything the Play inspector shows for one play: the judged notes, the
/// map's objects, the cursor and every key press. Reads the app's own copy of
/// the replay and beatmap, or lazer's if the app hasn't copied them yet.
#[tauri::command]
async fn play_inspect(app: tauri::AppHandle, replay_hash: String, trace: Option<bool>) -> Result<Value, String> {
    if replay_hash.is_empty() || !replay_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("that is not a play".to_string());
    }
    let map_hash = oops_db::play_map(&open_db(&app)?, &replay_hash)?
        .ok_or("the app has no such play")?
        .ok_or("this play's beatmap is not known, so it can't be judged")?;
    let archive = store::data_dir(&app)?.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let find = |hash: &str, what: &str| {
        let rel = oops_lazer_reader::store_path(hash);
        [archive.join(&rel), osu.join(&rel)]
            .into_iter()
            .find(|p| p.is_file())
            .ok_or(format!("the {what} file is no longer on this PC, so the play can't be judged"))
    };
    let replay = find(&replay_hash, "replay")?;
    let map = find(&map_hash, "beatmap")?;
    if trace == Some(true) {
        // the cursor's speed and so on at every frame: made each time it is asked for, never stored
        return scoring_core(&app)?.trace(&replay, &map);
    }
    scoring_core(&app)?.inspect(&replay, &map)
}

/// The map of one play as the model sees it under the play's mods: its level
/// on each board and every per-note value. For Map analysis. Reads the app's own copy of
/// the replay and beatmap, or lazer's if the app hasn't copied them yet.
#[tauri::command]
async fn play_map_model(app: tauri::AppHandle, replay_hash: String, levels: Option<String>) -> Result<Value, String> {
    if replay_hash.is_empty() || !replay_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("that is not a play".to_string());
    }
    let map_hash = oops_db::play_map(&open_db(&app)?, &replay_hash)?
        .ok_or("the app has no such play")?
        .ok_or("this play's beatmap is not known, so it can't be judged")?;
    let archive = store::data_dir(&app)?.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let find = |hash: &str, what: &str| {
        let rel = oops_lazer_reader::store_path(hash);
        [archive.join(&rel), osu.join(&rel)]
            .into_iter()
            .find(|p| p.is_file())
            .ok_or(format!("the {what} file is no longer on this PC, so the play can't be judged"))
    };
    let replay = find(&replay_hash, "replay")?;
    let map = find(&map_hash, "beatmap")?;
    // with `levels`: the timing the model expects at those levels, in place of the map's entry
    scoring_core(&app)?.map_of_play_at(&replay, &map, levels.as_deref())
}

/// A map of the library with no play, for Map analysis: `model` false gives
/// its objects (what the playfield draws), `model` true the model's entry.
/// `mods` is "" or text like "HDDT".
#[tauri::command]
async fn map_alone(app: tauri::AppHandle, map_hash: String, mods: String, model: bool, levels: Option<String>) -> Result<Value, String> {
    if map_hash.is_empty() || !map_hash.chars().all(|c| c.is_ascii_hexdigit()) || !mods.chars().all(|c| c.is_ascii_uppercase()) {
        return Err("that is not a map".to_string());
    }
    let rel = oops_lazer_reader::store_path(&map_hash);
    let map = [lazer::osu_folder(&app)?.join(&rel), store::data_dir(&app)?.join("archive").join(&rel)]
        .into_iter()
        .find(|p| p.is_file())
        .ok_or("the beatmap file is no longer on this PC")?;
    let core = scoring_core(&app)?;
    if model {
        core.map_alone_at(&map, &mods, levels.as_deref())
    } else {
        core.inspect_map(&map, &mods)
    }
}

/// How many of the chosen player's plays haven't been judged yet.
#[tauri::command]
async fn judge_waiting(app: tauri::AppHandle, user_id: i64) -> Result<i64, String> {
    oops_core_runner::judge_waiting(&scoring_core(&app)?, &open_db(&app)?, user_id)
}

/// Judge a few more of the chosen player's plays and store the results.
/// The screens call this repeatedly, so it can be paused between calls.
/// Runs at the lowest priority on `workers` processor cores (one unless the
/// player chose more in Settings).
#[tauri::command]
async fn judge_step(app: tauri::AppHandle, user_id: i64, limit: i64, workers: Option<usize>) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let archive = data.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let step = oops_core_runner::judge_step(
        &scoring_core(&app)?,
        &open_db(&app)?,
        user_id,
        &[&archive, &osu],
        &data.join("work"),
        &data.join("model-cache"),
        limit.clamp(1, 400),
        workers.unwrap_or(1),
        now(),
    )?;
    serde_json::to_value(step).map_err(|e| e.to_string())
}

/// The numbers for the skill pages' graphs, for the groups of plays the
/// screens ask about (one per session and one for the whole time range).
#[tauri::command]
async fn skill_stats(app: tauri::AppHandle, user_id: i64, groups: Value, levels: Value) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    oops_core_runner::skill_stats(&scoring_core(&app)?, &open_db(&app)?, user_id, &groups, &levels, &data.join("work"))
}

/// The map statuses beyond ranked and approved the player chose in Settings ("Maps that are not ranked"):
/// their plays count toward levels, and their maps join the trainers' library.
fn also_statuses(app: &tauri::AppHandle) -> Result<Vec<String>, String> {
    let settings = store::load_list(&store::data_file(app, store::SETTINGS_FILE)?, "settings")?;
    Ok(oops_core_runner::also_statuses(&settings))
}

/// The trainer: bring the list of maps in lazer's library up to date, and say
/// how much of it still waits to be scored under these mod combinations.
#[tauri::command]
async fn library_sync(app: tauri::AppHandle, mods: Vec<String>) -> Result<Value, String> {
    use oops_lazer_reader as lazer_data;
    let osu = lazer::osu_folder(&app)?;
    let mut conn = open_db(&app)?;
    // with osu!stable as the source the library is not read (only plays are): what is already listed stays
    if stable_folder(&app)?.is_none() {
        let copy = lazer_data::snapshot(&osu, &store::data_dir(&app)?.join("lazer"))?;
        oops_db::sync_library(&mut conn, &lazer_data::beatmaps(&copy)?)?;
    }
    // the tempo range of the maps not read yet: a few thousand files per visit, so a large library fills in over a few
    oops_core_runner::library_tempo(&mut conn, &[&osu, &store::data_dir(&app)?.join("archive")], 5000)?;
    serde_json::to_value(oops_core_runner::library_waiting(&scoring_core(&app)?, &conn, &mods, &also_statuses(&app)?)?).map_err(|e| e.to_string())
}

/// Held while library maps are being rated, so the trainers' own rating and the background's never rate the same maps twice.
static LIBRARY_RATING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The mod combinations the background rates under: the trainers' own, and Easy with its combinations, from the file the screens read.
fn trainer_mods() -> Vec<String> {
    oops_core_runner::trainer_mods(include_str!("../../src/data/trainer-settings.json"))
}

/// Whether the player switched on rating the whole library in the background (Settings).
fn library_background_on(app: &tauri::AppHandle) -> bool {
    store::data_file(app, store::SETTINGS_FILE).and_then(|f| store::load_list(&f, "settings")).map(|s| oops_core_runner::library_background_on(&s)).unwrap_or(false)
}

/// One slow step of rating the whole library under every mod combination of the trainers. None when the
/// switch is off or the trainers' own rating is running just now.
fn library_background_step(app: &tauri::AppHandle) -> Result<Option<oops_core_runner::LibraryProgress>, String> {
    if !library_background_on(app) {
        return Ok(None);
    }
    let Ok(_one_at_a_time) = LIBRARY_RATING.try_lock() else { return Ok(None) };
    let data = store::data_dir(app)?;
    let (archive, osu) = (data.join("archive"), lazer::osu_folder(app)?);
    oops_core_runner::library_background_step(&scoring_core(app)?, &open_db(app)?, &[&osu, &archive], &data.join("work").join("library-background"), &trainer_mods(), now(), &also_statuses(app)?).map(Some)
}

/// Where rating the whole library stands: `{ on, mods, remaining, total }`, counted in (map, mods) pairs
/// over every mod combination of the trainers. Reads only; nothing is rated.
#[tauri::command]
async fn library_background(app: tauri::AppHandle) -> Result<Value, String> {
    let mods = trainer_mods();
    let p = oops_core_runner::library_waiting(&scoring_core(&app)?, &open_db(&app)?, &mods, &also_statuses(&app)?)?;
    Ok(serde_json::json!({ "on": library_background_on(&app), "mods": oops_core_runner::background_mod_order(&mods), "remaining": p.remaining, "total": p.total }))
}

/// The trainer: score a few more maps of the library. Called repeatedly, like `judge_step`.
#[tauri::command]
async fn library_step(app: tauri::AppHandle, mods: Vec<String>, limit: i64, workers: Option<usize>) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let archive = data.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let _one_at_a_time = LIBRARY_RATING.lock().unwrap_or_else(|e| e.into_inner()); // the background step waits its turn
    let step = oops_core_runner::library_step(
        &scoring_core(&app)?,
        &open_db(&app)?,
        &[&osu, &archive],
        &data.join("work"),
        &mods,
        limit.clamp(1, 400),
        workers.unwrap_or(1),
        now(),
        &also_statuses(&app)?,
    )?;
    serde_json::to_value(step).map_err(|e| e.to_string())
}

/// The trainer: the maps to choose from, and which were suggested in the last days.
#[tauri::command]
async fn trainer_data(app: tauri::AppHandle, user_id: i64, recent_days: i64) -> Result<Value, String> {
    let conn = open_db(&app)?;
    let mut data = oops_core_runner::trainer_data(&scoring_core(&app)?, &conn, &also_statuses(&app)?)?;
    data["recent"] = serde_json::json!(oops_db::suggested_since(&conn, user_id, now() - recent_days.clamp(0, 365) * 86_400)?);
    data["top_pp"] = oops_core_runner::top_pp_maps(&scoring_core(&app)?, &conn, user_id, 400)?;
    Ok(data)
}

/// The library's numbers for how alike two maps are, with the release's rule for comparing them (round 13).
/// A data command: the similar map hotkey is built on its answer. See `oops_core_runner::alike_library`.
#[tauri::command]
async fn alike_library(app: tauri::AppHandle) -> Result<Value, String> {
    let conn = open_db(&app)?;
    oops_core_runner::alike_library(&scoring_core(&app)?, &conn, &also_statuses(&app)?)
}

// ---- the prediction call: data commands (the screens are the UI session's) ----------------------------

/// The chosen player, from the settings file.
fn chosen_player(app: &tauri::AppHandle) -> Option<i64> {
    let settings = store::load_list(&store::data_file(app, store::SETTINGS_FILE).ok()?, "settings").ok()?;
    settings.iter().find(|s| s["id"] == "player")?["value"]["user_id"].as_i64()
}

/// The background work on predictions (iyc 2026-12-17): runs for as long as the app does, with no approval
/// asked, one step at a time on one core at the lowest priority, each step saved. It looks once a minute
/// whether there is something to do for the chosen player; while the core has the work switched off, or
/// something fails, every five minutes. The screens hear `oops:predictions-changed` after a step that did something.
///
/// The same worker rates the whole library when the player switched that on (iyc 2026-12-27): only while the
/// predictions have nothing to do and no plays wait to be judged, twelve (map, mods) pairs a step, on the same
/// one core at the lowest priority. The screens hear `oops:library-changed` with the progress after each step.
fn prediction_watch(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(20)); // let the app start first
        loop {
            let step = (|| -> Result<oops_core_runner::PredictionProgress, String> {
                let user_id = chosen_player(&app).ok_or("no player chosen")?;
                let data = store::data_dir(&app)?;
                let (archive, osu) = (data.join("archive"), lazer::osu_folder(&app)?);
                oops_core_runner::prediction_step(&scoring_core(&app)?, &mut open_db(&app)?, user_id, &[&archive, &osu], &data.join("work"), &data.join("model-cache"), now())
            })();
            // the library is rated only when the predictions have nothing to do, so the two never share the core
            let free = !matches!(step.as_ref().map(|p| p.did), Ok("own") | Ok("block") | Ok("waiting"));
            let mut wait = match step.as_ref().map(|p| p.did) {
                Ok("own") | Ok("block") => {
                    let _ = app.emit("oops:predictions-changed", step.ok());
                    1
                }
                Ok("nothing") | Ok("waiting") => 60,
                _ => 300,
            };
            if free {
                match library_background_step(&app) {
                    Ok(Some(p)) if p.done_now > 0 => {
                        let _ = app.emit("oops:library-changed", &p);
                        wait = 1;
                    }
                    Ok(_) => wait = wait.min(60), // off, busy or all rated: look again in a minute
                    Err(_) => {}
                }
            }
            std::thread::sleep(std::time::Duration::from_secs(wait));
        }
    });
}

/// Where the background work on predictions stands for a player.
#[tauri::command]
async fn prediction_progress(app: tauri::AppHandle, user_id: i64) -> Result<Value, String> {
    serde_json::to_value(oops_core_runner::prediction_progress(&scoring_core(&app)?, &open_db(&app)?, user_id)?).map_err(|e| e.to_string())
}

/// Predicted and played for stored plays; null while the player has no own numbers.
#[tauri::command]
async fn play_predictions(app: tauri::AppHandle, user_id: i64, replay_hashes: Vec<String>) -> Result<Value, String> {
    oops_core_runner::play_predictions(&scoring_core(&app)?, &open_db(&app)?, user_id, &replay_hashes)
}

/// Predictions on demand for maps under mods ("" or "HDDT"); null while the player has no own numbers.
#[tauri::command]
async fn predict_maps(app: tauri::AppHandle, user_id: i64, maps: Vec<(String, String, String)>, by_skill: bool) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let (archive, osu) = (data.join("archive"), lazer::osu_folder(&app)?);
    oops_core_runner::predict_maps(&scoring_core(&app)?, &open_db(&app)?, user_id, &[&osu, &archive], &data.join("work"), &data.join("model-cache"), &maps, by_skill)
}

/// The file the answers to a prediction request are written to, in the app's data folder, where an AI agent
/// with read access finds them. Each request replaces the one before.
const PREDICTION_ANSWERS_FILE: &str = "prediction-answers.json";

/// Real predictions for a short list of maps an AI agent asked for (iyc 2026-12-17), by beatmap id and mods.
/// The answers are returned and also written to `prediction-answers.json` in the app's data folder.
#[tauri::command]
async fn prediction_request(app: tauri::AppHandle, user_id: i64, maps: Vec<(i64, String)>) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let (archive, osu) = (data.join("archive"), lazer::osu_folder(&app)?);
    let mut answers = oops_core_runner::prediction_request(&scoring_core(&app)?, &open_db(&app)?, user_id, &[&osu, &archive], &data.join("work"), &data.join("model-cache"), &maps, now())?;
    let file = data.join(PREDICTION_ANSWERS_FILE);
    let text = serde_json::to_string_pretty(&answers).map_err(|e| e.to_string())?;
    std::fs::write(&file, text).map_err(|e| format!("can't write {}: {e}", file.display()))?;
    answers["file"] = file.to_string_lossy().into_owned().into();
    Ok(answers)
}

/// The Claude link folder (iyc 2026-12-28): whether it is on, and what became of opening it.
#[derive(Default)]
struct ClaudeLink {
    on: bool,
    link: Option<oops_claude_link::Link>,
    problem: Option<String>,
}

/// The link folder, among the app's own files (iyc 2026-12-29), so it outlives updates of the program.
///
/// Known risk, told to iyc before the choice: Windows puts NEW files that a packaged (MSIX) program writes in
/// AppData in a private copy no other program sees. If Claude runs that way, its files never arrive here and
/// neither side gets an error. The prompts tell an agent what to do when no reply comes.
fn claude_link_folder(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(store::data_dir(app)?.join(oops_claude_link::FOLDER))
}

static CLAUDE_LINK: std::sync::Mutex<Option<ClaudeLink>> = std::sync::Mutex::new(None);

fn claude_link_slot() -> std::sync::MutexGuard<'static, Option<ClaudeLink>> {
    CLAUDE_LINK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Read the setting and open the folder (at start, and after Settings changed it).
fn claude_link_open(app: &tauri::AppHandle) -> Result<(), String> {
    let settings = store::load_list(&store::data_file(app, store::SETTINGS_FILE)?, "settings")?;
    let mut now = ClaudeLink { on: oops_claude_link::is_on(&settings), ..Default::default() };
    if now.on {
        match claude_link_folder(app).and_then(|f| oops_claude_link::Link::open(&f, &store::data_dir(app)?)) {
            Ok(link) => now.link = Some(link),
            Err(e) => now.problem = Some(e),
        }
    }
    *claude_link_slot() = Some(now);
    Ok(())
}

fn claude_link_now(app: &tauri::AppHandle) -> Value {
    let slot = claude_link_slot();
    serde_json::json!({
        "on": slot.as_ref().is_some_and(|l| l.on),
        "folder": claude_link_folder(app).ok().map(|f| f.to_string_lossy().into_owned()),
        "problem": slot.as_ref().and_then(|l| l.problem.clone()),
    })
}

/// Whether the Claude link is on and working: `{ on, folder, problem }`.
#[tauri::command]
fn claude_link_status(app: tauri::AppHandle) -> Value {
    claude_link_now(&app)
}

/// Take in a changed setting; answers like `claude_link_status`.
#[tauri::command]
async fn claude_link_reload(app: tauri::AppHandle) -> Result<Value, String> {
    claude_link_open(&app)?;
    Ok(claude_link_now(&app))
}

/// The files waiting in "to app", as text: `[{ id, text, settled }]`. The screens read them with the parsers
/// of the Pasted session box and answer each with `claude_link_reply`.
#[tauri::command]
async fn claude_link_files() -> Result<Vec<oops_claude_link::Waiting>, String> {
    match claude_link_slot().as_mut().and_then(|l| l.link.as_mut()) {
        Some(link) => link.waiting(),
        None => Ok(Vec::new()),
    }
}

/// Write the reply to one file: "working", "done" or "error". The last two are final.
#[tauri::command]
async fn claude_link_reply(app: tauri::AppHandle, id: String, status: String, error: Option<String>, answers: Option<Value>) -> Result<(), String> {
    static STAMP: std::sync::OnceLock<String> = std::sync::OnceLock::new(); // asking the core starts a program: once is enough
    if STAMP.get().is_none() {
        if let Some(s) = scoring_core(&app).and_then(|c| c.version()).ok().and_then(|v| v["stamp_text"].as_str().map(str::to_string)) {
            let _ = STAMP.set(s);
        }
    }
    let version = app.package_info().version.to_string();
    let reply = oops_claude_link::Reply { status: &status, error: error.as_deref(), answers: answers.as_ref(), app_version: &version, model_stamp: STAMP.get().map(String::as_str) };
    match claude_link_slot().as_mut().and_then(|l| l.link.as_mut()) {
        Some(link) => link.reply(&id, &reply),
        None => Err("the Claude link folder is off".to_string()),
    }
}

/// Look in the link folder once a second for as long as the app runs, and tell the screens when a file waits
/// (`oops:claude-files`). It is done here and not by a timer on the page, because the page's timers slow down
/// while the window is behind osu!. With the link off it does nothing.
fn claude_link_watch(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut since_open = 0;
        let _ = claude_link_open(&app);
        loop {
            std::thread::sleep(oops_claude_link::POLL);
            let (mut waiting, mut closed) = (false, false);
            if let Some(l) = claude_link_slot().as_mut() {
                match l.link.as_mut().map(|k| k.look()) {
                    Some(Ok(ids)) => (waiting, l.problem) = (!ids.is_empty(), None),
                    Some(Err(e)) => l.problem = Some(e), // the folder went away: it is looked for again every second
                    None => closed = l.on,
                }
            }
            if waiting {
                let _ = app.emit("oops:claude-files", ());
            }
            // a folder that could not be opened is tried again now and then
            since_open = if closed { since_open + 1 } else { 0 };
            if since_open >= 15 {
                since_open = 0;
                let _ = claude_link_open(&app);
            }
        }
    });
}

/// The player's shape (a description for a player's page); null when there is none yet.
#[tauri::command]
async fn player_shape(app: tauri::AppHandle, user_id: i64) -> Result<Value, String> {
    oops_core_runner::player_shape(&scoring_core(&app)?, &open_db(&app)?, user_id)
}

/// What a repeat of a map is worth to this player; null until the whole history has been worked through.
#[tauri::command]
async fn own_learning(app: tauri::AppHandle, user_id: i64) -> Result<Value, String> {
    oops_core_runner::own_learning(&scoring_core(&app)?, &open_db(&app)?, user_id, &store::data_dir(&app)?.join("work"))
}

/// The trainer: what the player can expect from the chosen maps, and a note that they were suggested.
#[tauri::command]
async fn trainer_estimate(app: tauri::AppHandle, user_id: i64, picks: Vec<(String, String)>, levels: Value, log: bool) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let archive = data.join("archive");
    let osu = lazer::osu_folder(&app)?;
    if log {
        oops_db::log_suggested(&open_db(&app)?, user_id, &picks, now())?;
    }
    oops_core_runner::trainer_estimate(&scoring_core(&app)?, &[&osu, &archive], &data.join("work"), &picks, &levels)
}

/// The pp trainer: pp of a full combo at one accuracy on the given maps.
#[tauri::command]
async fn trainer_pp(app: tauri::AppHandle, picks: Vec<(String, String)>, accuracy: f64) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let archive = data.join("archive");
    let osu = lazer::osu_folder(&app)?;
    oops_core_runner::trainer_pp(&scoring_core(&app)?, &[&osu, &archive], &data.join("work"), &picks, accuracy)
}

/// The chosen player's level on each board, as the model's core gives it.
/// Stored levels are returned when nothing has changed since they were
/// made; otherwise they are worked out anew (well under a second).
#[tauri::command]
async fn levels(app: tauri::AppHandle, user_id: i64) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let core = scoring_core(&app)?;
    let conn = open_db(&app)?;
    let also = also_statuses(&app)?;
    if let Some(stored) = oops_core_runner::levels_stored(&core, &conn, user_id, &also)? {
        return Ok(stored);
    }
    oops_core_runner::levels_update(&core, &conn, user_id, &data.join("work"), &data.join("model-cache"), now(), &also)
}

/// Trend figures for series of points over time, worked out by the model's
/// core (the Timing page: change per month, then, latest, best).
#[tauri::command]
async fn trend(app: tauri::AppHandle, series: Value) -> Result<Value, String> {
    oops_core_runner::trend(&scoring_core(&app)?, &series, &store::data_dir(&app)?.join("work"))
}

/// Export: bundle the plays the model's fit wants, and that were not sent
/// before, into one zip in the Downloads folder. `dry` only counts.
/// `forget` first forgets what was sent, so everything is bundled again.
#[tauri::command]
async fn export_plays(app: tauri::AppHandle, user_id: i64, dry: bool, forget: bool) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let archive = data.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let out = app.path().download_dir().map_err(|e| format!("can't find your Downloads folder: {e}"))?;
    let mut conn = open_db(&app)?;
    if forget {
        oops_db::forget_exported(&conn, user_id)?;
    }
    let version = app.package_info().version.to_string();
    oops_core_runner::export_plays(&scoring_core(&app)?, &mut conn, user_id, &[&archive, &osu], &data.join("work"), &out, &version, dry, now())
}

/// How many of the chosen player's plays have no pp yet.
#[tauri::command]
async fn pp_waiting(app: tauri::AppHandle, user_id: i64) -> Result<i64, String> {
    oops_core_runner::pp_waiting(&scoring_core(&app)?, &open_db(&app)?, user_id)
}

/// Work out pp for a few more of the chosen player's plays and store it.
/// Called repeatedly by the screens, like `judge_step`.
#[tauri::command]
async fn pp_step(app: tauri::AppHandle, user_id: i64, limit: i64) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let archive = data.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let step = oops_core_runner::pp_step(
        &scoring_core(&app)?,
        &open_db(&app)?,
        user_id,
        &[&archive, &osu],
        &data.join("work"),
        limit.clamp(1, 200),
        now(),
    )?;
    serde_json::to_value(step).map_err(|e| e.to_string())
}

/// Strain: how many of the player's plays have none yet.
#[tauri::command]
async fn strain_waiting(app: tauri::AppHandle, user_id: i64) -> Result<i64, String> {
    oops_core_runner::strain_waiting(&scoring_core(&app)?, &open_db(&app)?, user_id)
}

/// Strain: work it out for a few more plays. Called repeatedly, like `pp_step`.
#[tauri::command]
async fn strain_step(app: tauri::AppHandle, user_id: i64, limit: i64) -> Result<Value, String> {
    let data = store::data_dir(&app)?;
    let archive = data.join("archive");
    let osu = lazer::osu_folder(&app)?;
    let step = oops_core_runner::strain_step(&scoring_core(&app)?, &open_db(&app)?, user_id, &[&archive, &osu], &data.join("work"), limit.clamp(1, 200), now())?;
    serde_json::to_value(step).map_err(|e| e.to_string())
}

/// Strain: the stored demand of the player's plays of the last `days` days.
#[tauri::command]
async fn strain_data(app: tauri::AppHandle, user_id: i64, days: i64) -> Result<Value, String> {
    oops_core_runner::strain_data(&scoring_core(&app)?, &open_db(&app)?, user_id, now() - days.clamp(1, 36500) * 86_400)
}

/// Strain: the measured plays whose strain is not fixed yet.
#[tauri::command]
async fn strain_unscored(app: tauri::AppHandle, user_id: i64) -> Result<Value, String> {
    oops_core_runner::strain_unscored(&scoring_core(&app)?, &open_db(&app)?, user_id)
}

/// Strain: fix the strain of these plays ([replay hash, strain]). A play that has one already keeps it.
#[tauri::command]
async fn strain_freeze(app: tauri::AppHandle, scores: Vec<(String, Value)>) -> Result<(), String> {
    let conn = open_db(&app)?;
    for (hash, scored) in &scores {
        oops_db::save_strain_score(&conn, hash, &scored.to_string())?;
    }
    Ok(())
}

/// Strain: the fixed strain of the player's plays of the last `days` days.
#[tauri::command]
async fn strain_scores(app: tauri::AppHandle, user_id: i64, days: i64) -> Result<Value, String> {
    oops_core_runner::strain_scores(&scoring_core(&app)?, &open_db(&app)?, user_id, now() - days.clamp(1, 36500) * 86_400)
}

/// Data management: how much room the app's data takes, part by part, and the program itself.
#[tauri::command]
async fn data_sizes(app: tauri::AppHandle) -> Result<Value, String> {
    let program = std::env::current_exe().ok().and_then(|p| p.parent().map(oops_store::size_of)).unwrap_or(0);
    let conn = open_db(&app)?;
    let (ratings, trimmed) = oops_db::library_counts(&conn)?;
    Ok(serde_json::json!({ "data": oops_store::sizes_inside(&store::data_dir(&app)?), "program": program, "ratings": ratings, "trimmed": trimmed }))
}

/// Data management: forget every rating of a library map. Gives back how many went.
#[tauri::command]
async fn library_purge(app: tauri::AppHandle) -> Result<i64, String> {
    oops_db::purge_trainer_maps(&open_db(&app)?)
}

/// Data management: set these library maps aside (trim), or with `back` bring every trimmed map back.
#[tauri::command]
async fn library_trim(app: tauri::AppHandle, map_hashes: Vec<String>, back: bool) -> Result<i64, String> {
    let mut conn = open_db(&app)?;
    if back {
        oops_db::untrim_library(&conn)
    } else {
        oops_db::trim_library(&mut conn, &map_hashes)
    }
}

/// Where the app keeps its data, so the screens can tell the player.
#[tauri::command]
fn data_folder(app: tauri::AppHandle) -> Result<String, String> {
    Ok(store::data_dir(&app)?.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let _ = hotkey_read(&handle); // no settings yet, or none readable: no key is bound
            hotkey_watch(handle.clone());
            prediction_watch(handle.clone());
            claude_link_watch(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            checkins_load,
            checkins_save,
            settings_load,
            settings_save,
            lazer_players,
            lazer_stamp,
            stable_check,
            stable_names,
            attempts_list,
            lazer_playing,
            hotkey_reload,
            open_link,
            core_check,
            play_judge,
            play_inspect,
            play_map_model,
            map_alone,
            judge_waiting,
            judge_step,
            levels,
            skill_stats,
            trend,
            library_sync,
            library_step,
            library_background,
            trainer_data,
            alike_library,
            prediction_progress,
            play_predictions,
            predict_maps,
            prediction_request,
            claude_link_status,
            claude_link_reload,
            claude_link_files,
            claude_link_reply,
            player_shape,
            own_learning,
            trainer_estimate,
            trainer_pp,
            export_plays,
            strain_waiting,
            strain_step,
            strain_data,
            strain_unscored,
            strain_freeze,
            strain_scores,
            pp_waiting,
            pp_step,
            plays_sync,
            plays_list,
            plays_keep_files,
            data_folder,
            data_sizes,
            library_purge,
            library_trim
        ])
        .run(tauri::generate_context!())
        .expect("error while running the oO!ps app");
}
