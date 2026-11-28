//! The small program behind the oO!ps window.
//!
//! It keeps the app's own data in the app's data folder on this PC. Nothing
//! here talks to a server.

mod store;

use serde_json::Value;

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

/// Where the app keeps its data, so the screens can tell the player.
#[tauri::command]
fn data_folder(app: tauri::AppHandle) -> Result<String, String> {
    Ok(store::data_dir(&app)?.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            checkins_load,
            checkins_save,
            settings_load,
            settings_save,
            data_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running the oO!ps app");
}
