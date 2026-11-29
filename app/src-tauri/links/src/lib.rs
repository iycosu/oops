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
    launch(url).map_err(|e| format!("the browser could not be opened: {e}"))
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
    std::process::Command::new("xdg-open").arg(url).spawn().map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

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
