//! The web addresses the app is allowed to open in the player's browser.
//!
//! The app never loads web pages inside its own window. When a screen wants
//! to send the player somewhere, it asks this code, which opens the address
//! in the default browser only if it is on the short list below.

/// The testers' Discord.
pub const DISCORD: &str = "https://discord.gg/STrZucbvQg";

/// Pages on the osu! website (beatmaps, players).
const OSU_SITE: &str = "https://osu.ppy.sh/";

/// A beatmap opened straight in the game: `osu://b/<beatmap id>`.
/// Windows hands these to osu! itself, not to the browser.
const OSU_GAME_BEATMAP: &str = "osu://b/";

/// Is this an address the app may open?
pub fn allowed(url: &str) -> bool {
    if url == DISCORD {
        return true;
    }
    if let Some(id) = url.strip_prefix(OSU_GAME_BEATMAP) {
        return !id.is_empty() && id.len() <= 12 && id.chars().all(|c| c.is_ascii_digit());
    }
    match url.strip_prefix(OSU_SITE) {
        // Plain page paths only: no "..", no query strings, nothing odd.
        Some(path) => {
            path.len() <= 200
                && !path.contains("..")
                && !path.contains("//")
                && path
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '#'))
        }
        None => false,
    }
}

/// Open an allowed address: web addresses in the default browser, `osu://`
/// ones in the game.
pub fn open(url: &str) -> Result<(), String> {
    if !allowed(url) {
        return Err(format!("oO!ps does not open this address: {url}"));
    }
    let what = if url.starts_with(OSU_GAME_BEATMAP) { "osu! could not be opened" } else { "the browser could not be opened" };
    launch(url).map_err(|e| format!("{what}: {e}"))
}

#[cfg(windows)]
fn launch(url: &str) -> std::io::Result<()> {
    // Hands the address to Windows, which opens it in the default browser.
    // The address is passed as one argument; no command line is built from it.
    std::process::Command::new("rundll32.exe")
        .arg("url.dll,FileProtocolHandler")
        .arg(url)
        .spawn()
        .map(|_| ())
}

#[cfg(target_os = "macos")]
fn launch(url: &str) -> std::io::Result<()> {
    std::process::Command::new("open").arg(url).spawn().map(|_| ())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn launch(url: &str) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};
    let mut command = std::process::Command::new("xdg-open");
    command.arg(url);
    // Packed as an AppImage, the app runs with its own libraries and settings put first in the environment.
    // A program started from here would inherit them and can fail to start, so they are taken out again.
    let now: Vec<(String, String)> = std::env::vars().collect();
    for (name, value) in outside_environment(&now, std::env::var("APPDIR").ok().as_deref()) {
        match value {
            Some(v) => command.env(name, v),
            None => command.env_remove(name),
        };
    }
    let mut child = command.spawn()?;
    // xdg-open answers at once when nothing on the computer opens this kind of address. When something
    // does, it may stay running as long as that program does, so it is only watched for a moment.
    for _ in 0..10 {
        match child.try_wait()? {
            Some(status) if status.success() => return Ok(()),
            Some(status) if url.starts_with(OSU_GAME_BEATMAP) => {
                return Err(Error::new(
                    ErrorKind::NotFound,
                    format!("nothing on this computer is set to open osu:// links (xdg-open answered {}). osu!lazer installed as a Flatpak sets this up itself; the AppImage needs a desktop entry that handles x-scheme-handler/osu", status.code().unwrap_or(-1)),
                ));
            }
            Some(status) => return Err(Error::new(ErrorKind::Other, format!("xdg-open answered {}", status.code().unwrap_or(-1)))),
            None => std::thread::sleep(std::time::Duration::from_millis(100)),
        }
    }
    Ok(())
}

/// What to change in the environment for a program started from inside an AppImage (`appdir` is the folder
/// the AppImage is unpacked in): for each name, the value to give it, or None to take it out. Lists of
/// folders lose the folders inside the AppImage; a setting that points into the AppImage goes altogether.
/// Outside an AppImage nothing changes.
#[cfg(any(test, all(unix, not(target_os = "macos"))))]
fn outside_environment(now: &[(String, String)], appdir: Option<&str>) -> Vec<(String, Option<String>)> {
    let Some(appdir) = appdir.map(|a| a.trim_end_matches('/')).filter(|a| !a.is_empty()) else {
        return Vec::new();
    };
    let inside = |v: &str| v == appdir || v.starts_with(&format!("{appdir}/"));
    const LISTS: [&str; 4] = ["LD_LIBRARY_PATH", "PATH", "XDG_DATA_DIRS", "GST_PLUGIN_SYSTEM_PATH"];
    let mut out = Vec::new();
    for (name, value) in now {
        if LISTS.contains(&name.as_str()) {
            let kept: Vec<&str> = value.split(':').filter(|part| !part.is_empty() && !inside(part)).collect();
            if kept.len() != value.split(':').count() {
                out.push((name.clone(), if kept.is_empty() { None } else { Some(kept.join(":")) }));
            }
        } else if name != "APPDIR" && inside(value) {
            out.push((name.clone(), None));
        } else if name == "GTK_THEME" || name == "APPDIR" || name == "APPIMAGE" || name == "ARGV0" || name == "OWD" {
            out.push((name.clone(), None));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_started_from_an_appimage_does_not_inherit_its_insides() {
        let env = |pairs: &[(&str, &str)]| pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        let now = env(&[
            ("APPDIR", "/tmp/.mount_oopsAb"),
            ("APPIMAGE", "/home/bob/oops.AppImage"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_oopsAb/usr/lib:/tmp/.mount_oopsAb/usr/lib/x86_64-linux-gnu"),
            ("PATH", "/tmp/.mount_oopsAb/usr/bin:/usr/local/bin:/usr/bin"),
            ("XDG_DATA_DIRS", "/tmp/.mount_oopsAb/usr/share:/usr/share:/home/bob/.local/share/flatpak/exports/share"),
            ("GTK_PATH", "/tmp/.mount_oopsAb//usr/lib/gtk-3.0"),
            ("GIO_MODULE_DIR", "/tmp/.mount_oopsAb//usr/lib/gio/modules"),
            ("GTK_THEME", ""),
            ("HOME", "/home/bob"),
            ("DISPLAY", ":0"),
        ]);
        let mut got = outside_environment(&now, Some("/tmp/.mount_oopsAb"));
        got.sort();
        let some = |s: &str| Some(s.to_string());
        assert_eq!(
            got,
            vec![
                ("APPDIR".to_string(), None),
                ("APPIMAGE".to_string(), None),
                ("GIO_MODULE_DIR".to_string(), None),
                ("GTK_PATH".to_string(), None),
                ("GTK_THEME".to_string(), None),
                ("LD_LIBRARY_PATH".to_string(), None),
                ("PATH".to_string(), some("/usr/local/bin:/usr/bin")),
                ("XDG_DATA_DIRS".to_string(), some("/usr/share:/home/bob/.local/share/flatpak/exports/share")),
            ]
        );
        // not in an AppImage: nothing is touched
        assert!(outside_environment(&now, None).is_empty() && outside_environment(&now, Some("")).is_empty());
        // a folder that only begins like the AppImage's is not the AppImage's
        let near = env(&[("PATH", "/tmp/.mount_oopsAbc/bin:/usr/bin"), ("X", "/tmp/.mount_oopsAbc")]);
        assert!(outside_environment(&near, Some("/tmp/.mount_oopsAb")).is_empty());
    }

    #[test]
    fn the_listed_addresses_are_allowed() {
        assert!(allowed(DISCORD));
        assert!(allowed("https://osu.ppy.sh/b/129891"));
        assert!(allowed("https://osu.ppy.sh/beatmapsets/39804#osu/129891"));
        assert!(allowed("https://osu.ppy.sh/users/4049894"));
        assert!(allowed("osu://b/129891"));
    }

    #[test]
    fn everything_else_is_refused() {
        for url in [
            "",
            "https://discord.gg/somewhere-else",
            "https://discord.gg/STrZucbvQg/extra",
            "http://osu.ppy.sh/b/1",
            "https://osu.ppy.sh.evil.example/b/1",
            "https://osu.ppy.sh@evil.example/",
            "https://osu.ppy.sh/../x",
            "https://osu.ppy.sh/b/1?x=1",
            "https://osu.ppy.sh/b/1 & calc",
            "https://osu.ppy.sh//evil.example",
            "https://example.com/",
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\System32\\calc.exe",
            "javascript:alert(1)",
            "osu://b/",
            "osu://b/12a",
            "osu://b/1/../x",
            "osu://b/1234567890123",
            "osu://edit/00:00:000",
            "osu://dl/1",
            "osump://1",
        ] {
            assert!(!allowed(url), "{url} should be refused");
            assert!(open(url).is_err());
        }
    }
}
