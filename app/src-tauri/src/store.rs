//! Where the app's data files live. How they are read and written is in the
//! `oops-store` crate (`store-core/`), which has the tests.

use std::fs;
use std::path::PathBuf;

use tauri::Manager;

pub use oops_store::{load_list, save_item};

pub const CHECKINS_FILE: &str = "checkins.json";
pub const SETTINGS_FILE: &str = "settings.json";

/// The app's data folder, created if it isn't there yet.
pub fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("can't find the app's data folder: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    Ok(dir)
}

pub fn data_file(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(name))
}
