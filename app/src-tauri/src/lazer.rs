//! Where this PC's osu!lazer data is.

use std::path::PathBuf;

use tauri::Manager;

/// The osu! folder: `osu` in the user's roaming app data, unless lazer was
/// told to keep its data somewhere else.
pub fn osu_folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let roaming = app
        .path()
        .data_dir()
        .map_err(|e| format!("can't find this PC's app data folder: {e}"))?;
    Ok(oops_lazer_reader::resolve_osu_folder(&roaming.join("osu")))
}
