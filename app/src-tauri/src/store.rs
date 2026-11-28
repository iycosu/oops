//! Plain JSON files in the app's data folder.
//!
//! Each file looks like `{"format": 1, "<name>": [ ...items... ]}` and every
//! item has a string `id`. The files are ordinary text so that other parts of
//! oO!ps (the scoring core, the trainer) can read them without this program.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use tauri::Manager;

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

/// The items of a data file. A file that doesn't exist yet is an empty list.
/// A file that exists but can't be read is an error, so that it is never
/// silently replaced by an empty one.
pub fn load_list(path: &Path, key: &str) -> Result<Vec<Value>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text =
        fs::read_to_string(path).map_err(|e| format!("can't read {}: {e}", path.display()))?;
    let doc: Value = serde_json::from_str(&text)
        .map_err(|e| format!("{} is damaged and was left untouched: {e}", path.display()))?;
    match doc.get(key) {
        Some(Value::Array(items)) => Ok(items.clone()),
        _ => Err(format!(
            "{} has no \"{key}\" list and was left untouched",
            path.display()
        )),
    }
}

/// Add an item, or replace the one with the same id, and write the file.
/// The new file is written beside the old one and then swapped in, so a crash
/// part-way can't leave a half-written file.
pub fn save_item(path: &Path, key: &str, item: Value) -> Result<(), String> {
    let id = match item.get("id").and_then(Value::as_str) {
        Some(id) if !id.is_empty() => id.to_string(),
        _ => return Err("the item has no id".to_string()),
    };
    let mut items = load_list(path, key)?;
    let existing = items
        .iter()
        .position(|it| it.get("id").and_then(Value::as_str) == Some(id.as_str()));
    match existing {
        Some(i) => items[i] = item,
        None => items.push(item),
    }
    let mut doc = serde_json::Map::new();
    doc.insert("format".to_string(), json!(1));
    doc.insert(key.to_string(), Value::Array(items));
    let text = serde_json::to_string_pretty(&Value::Object(doc))
        .map_err(|e| format!("can't prepare {}: {e}", path.display()))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("can't write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("can't replace {}: {e}", path.display()))?;
    Ok(())
}
