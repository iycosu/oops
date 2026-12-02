//! Plain JSON files in the app's data folder.
//!
//! Each file looks like `{"format": 1, "<name>": [ ...items... ]}` and every
//! item has a string `id`. The files are ordinary text so that other parts of
//! oO!ps (the scoring core, the trainer) can read them without this program.
//!
//! Rules that protect the player's history:
//! - A file that exists but can't be read is an error. It is never replaced
//!   by an empty one.
//! - Every save first keeps the previous file as `<name>.backup.json`.
//! - The new file is written beside the old one and then swapped in, so a
//!   crash part-way can't leave a half-written file.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// The newest file format this code writes. Older formats must keep loading:
/// add a sample of each to `app/fixtures/` and a test below.
pub const FORMAT: u64 = 1;

/// Where the previous version of a data file is kept.
pub fn backup_path(path: &Path) -> PathBuf {
    path.with_extension("backup.json")
}

/// The items of a data file. A file that doesn't exist yet is an empty list.
pub fn load_list(path: &Path, key: &str) -> Result<Vec<Value>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text =
        fs::read_to_string(path).map_err(|e| format!("can't read {}: {e}", path.display()))?;
    let doc: Value = serde_json::from_str(&text)
        .map_err(|e| format!("{} is damaged and was left untouched: {e}", path.display()))?;
    if let Some(format) = doc.get("format").and_then(Value::as_u64) {
        if format > FORMAT {
            return Err(format!(
                "{} was saved by a newer version of oO!ps and was left untouched",
                path.display()
            ));
        }
    }
    match doc.get(key) {
        Some(Value::Array(items)) => Ok(items.clone()),
        _ => Err(format!(
            "{} has no \"{key}\" list and was left untouched",
            path.display()
        )),
    }
}

/// Add an item, or replace the one with the same id, and write the file.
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
    doc.insert("format".to_string(), json!(FORMAT));
    doc.insert(key.to_string(), Value::Array(items));
    let text = serde_json::to_string_pretty(&Value::Object(doc))
        .map_err(|e| format!("can't prepare {}: {e}", path.display()))?;

    if path.exists() {
        let backup = backup_path(path);
        fs::copy(path, &backup)
            .map_err(|e| format!("can't back up to {}: {e}", backup.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("can't write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("can't replace {}: {e}", path.display()))?;
    Ok(())
}

/// The bytes a file or a whole folder takes (what the files hold, not what the disk rounds it up to).
/// Anything that can't be read counts as nothing. Links are not followed.
pub fn size_of(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else { return 0 };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    let Ok(entries) = fs::read_dir(path) else { return 0 };
    entries.flatten().map(|e| size_of(&e.path())).sum()
}

/// The size of each thing directly inside a folder, by name, largest first.
pub fn sizes_inside(folder: &Path) -> Vec<(String, u64)> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let mut out: Vec<(String, u64)> = entries.flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), size_of(&e.path()))).collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_are_added_up_through_folders() {
        let dir = std::env::temp_dir().join(format!("oops-store-sizes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("archive/files/a")).unwrap();
        fs::write(dir.join("oops.db"), vec![0u8; 10]).unwrap();
        fs::write(dir.join("archive/files/a/one"), vec![0u8; 300]).unwrap();
        fs::write(dir.join("archive/two"), vec![0u8; 50]).unwrap();
        assert_eq!(sizes_inside(&dir), vec![("archive".to_string(), 350), ("oops.db".to_string(), 10)]);
        assert_eq!(size_of(&dir), 360);
        assert_eq!(size_of(&dir.join("nothing-here")), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures")
            .join(name)
    }

    /// A fresh copy of a fixture in its own temporary folder.
    fn working_copy(test: &str, fixture_name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oops-store-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("checkins.json");
        fs::copy(fixture(fixture_name), &path).unwrap();
        path
    }

    #[test]
    fn a_missing_file_is_an_empty_list() {
        let path = std::env::temp_dir()
            .join("oops-store-none")
            .join("checkins.json");
        assert_eq!(load_list(&path, "checkins").unwrap().len(), 0);
    }

    #[test]
    fn format_1_check_ins_still_load() {
        let items = load_list(&fixture("checkins-format-1.json"), "checkins").unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0]["id"], "2026-11-25");
        assert_eq!(items[0]["scores"]["tap_wrist"], 3);
        assert_eq!(items[0]["scores"]["fatigue"], 4);
        assert_eq!(items[1]["id"], "2026-11-25_2045");
        assert_eq!(items[2]["scores"]["aim_shoulder"], 8);
        assert_eq!(items[2]["sensations"]["tap"][0], "tingling");
    }

    #[test]
    fn saving_keeps_every_earlier_check_in() {
        let path = working_copy("keep", "checkins-format-1.json");
        let before = load_list(&path, "checkins").unwrap();
        save_item(
            &path,
            "checkins",
            json!({"id": "2026-11-29", "notes": "new"}),
        )
        .unwrap();
        let after = load_list(&path, "checkins").unwrap();
        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(&after[..before.len()], &before[..]);
        assert_eq!(after[before.len()]["notes"], "new");
    }

    #[test]
    fn saving_an_existing_id_replaces_only_that_one() {
        let path = working_copy("replace", "checkins-format-1.json");
        let before = load_list(&path, "checkins").unwrap();
        save_item(
            &path,
            "checkins",
            json!({"id": "2026-11-25_2045", "notes": "edited"}),
        )
        .unwrap();
        let after = load_list(&path, "checkins").unwrap();
        assert_eq!(after.len(), before.len());
        assert_eq!(after[0], before[0]);
        assert_eq!(after[1]["notes"], "edited");
        assert_eq!(after[2], before[2]);
    }

    #[test]
    fn every_save_backs_up_the_previous_file() {
        let path = working_copy("backup", "checkins-format-1.json");
        let original = fs::read_to_string(&path).unwrap();
        save_item(&path, "checkins", json!({"id": "2026-11-29"})).unwrap();
        assert_eq!(fs::read_to_string(backup_path(&path)).unwrap(), original);
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn a_damaged_file_is_never_overwritten() {
        let path = working_copy("damaged", "checkins-format-1.json");
        fs::write(&path, "{ not json").unwrap();
        assert!(load_list(&path, "checkins").is_err());
        assert!(save_item(&path, "checkins", json!({"id": "2026-11-29"})).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{ not json");
    }

    #[test]
    fn a_file_from_a_newer_version_is_never_overwritten() {
        let path = working_copy("newer", "checkins-format-1.json");
        let newer = r#"{"format": 99, "checkins": []}"#;
        fs::write(&path, newer).unwrap();
        assert!(load_list(&path, "checkins").is_err());
        assert!(save_item(&path, "checkins", json!({"id": "2026-11-29"})).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), newer);
    }

    #[test]
    fn an_item_without_an_id_is_refused() {
        let path = working_copy("noid", "checkins-format-1.json");
        assert!(save_item(&path, "checkins", json!({"notes": "x"})).is_err());
    }
}
