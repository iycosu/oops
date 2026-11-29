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
}

impl Core {
    pub fn program(program: impl Into<PathBuf>) -> Self {
        Core {
            program: program.into(),
            first_args: Vec::new(),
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
        hide_window(&mut cmd);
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
}

/// On Windows, don't flash a console window each time the core runs.
#[cfg(windows)]
fn hide_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_window(_cmd: &mut Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    /// The core as a plain Python script, from the repository.
    fn core() -> Core {
        let cli = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../core/cli.py");
        Core {
            program: "python3".into(),
            first_args: vec![cli.into()],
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
    }
}
