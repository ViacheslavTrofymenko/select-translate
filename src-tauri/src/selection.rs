//! Reading the selected text and writing to the clipboard on each platform.
//!
//! Linux has a separate "primary selection" (whatever is highlighted with the mouse), so it
//! is read directly. Windows and macOS have no such thing: the app presses the copy
//! shortcut for the user, reads the clipboard, and then puts the old clipboard back.

use std::env;

const MAX_CHARS: usize = 20_000;

pub fn read_selection() -> String {
    // For tests: translate this text instead of the selection.
    if let Ok(text) = env::var("SELECT_TRANSLATE_TEXT") {
        return clamp(&text);
    }
    clamp(&platform::read().unwrap_or_default())
}

pub fn copy(text: &str) -> Result<(), String> {
    platform::copy(text)
}

fn clamp(text: &str) -> String {
    text.trim().chars().take(MAX_CHARS).collect()
}

#[cfg(target_os = "linux")]
mod platform {
    use std::io::Write;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn wayland() -> bool {
        std::env::var_os("WAYLAND_DISPLAY").is_some()
    }

    /// Run a clipboard tool with a timeout: a stuck tool must never freeze the app.
    fn run(args: &[&str], input: Option<&str>) -> Option<String> {
        let mut child = Command::new(args[0])
            .args(&args[1..])
            .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(if input.is_some() { Stdio::null() } else { Stdio::piped() })
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
            let _ = stdin.write_all(text.as_bytes());
        }
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(_)) => return None,
                Ok(None) if started.elapsed() > Duration::from_secs(2) => {
                    let _ = child.kill();
                    return None;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                Err(_) => return None,
            }
        }
        let mut out = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            use std::io::Read;
            let _ = stdout.read_to_string(&mut out);
        }
        Some(out)
    }

    pub fn read() -> Option<String> {
        let candidates: &[&[&str]] = if wayland() {
            &[&["wl-paste", "--primary", "--no-newline"], &["wl-paste", "--no-newline"]]
        } else {
            &[
                &["xclip", "-o", "-selection", "primary"],
                &["xsel", "-o", "-p"],
                &["xclip", "-o", "-selection", "clipboard"],
            ]
        };
        candidates
            .iter()
            .filter_map(|args| run(args, None))
            .find(|text| !text.trim().is_empty())
    }

    pub fn copy(text: &str) -> Result<(), String> {
        // wl-copy and xclip stay in the background, so the clipboard outlives the window.
        let args: &[&str] = if wayland() { &["wl-copy"] } else { &["xclip", "-selection", "clipboard"] };
        run(args, Some(text))
            .map(|_| ())
            .ok_or_else(|| format!("Couldn't copy: is {} installed?", args[0]))
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
mod platform {
    use arboard::Clipboard;
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};
    use std::thread::sleep;
    use std::time::Duration;

    // Physical key codes for "C", so copying works with any keyboard layout (e.g. Cyrillic).
    #[cfg(target_os = "windows")]
    const COPY_MODIFIER: Key = Key::Control;
    #[cfg(target_os = "windows")]
    const KEY_C: Key = Key::Other(0x43); // VK_C
    #[cfg(target_os = "macos")]
    const COPY_MODIFIER: Key = Key::Meta;
    #[cfg(target_os = "macos")]
    const KEY_C: Key = Key::Other(8); // kVK_ANSI_C

    pub fn read() -> Option<String> {
        let mut clipboard = Clipboard::new().ok()?;
        let saved = clipboard.get_text().ok();
        let _ = clipboard.clear();

        let mut enigo = Enigo::new(&Settings::default()).ok()?;
        // Modifiers of the app's own hotkey may still be held down; Ctrl+Alt+C is not "copy".
        sleep(Duration::from_millis(120));
        let held: &[Key] = if cfg!(target_os = "macos") {
            &[Key::Shift, Key::Alt, Key::Control, Key::Meta]
        } else {
            &[Key::Shift, Key::Alt, Key::Control] // releasing Win alone would open the Start menu
        };
        for key in held {
            let _ = enigo.key(*key, Direction::Release);
        }
        let _ = enigo.key(COPY_MODIFIER, Direction::Press);
        let _ = enigo.key(KEY_C, Direction::Click);
        let _ = enigo.key(COPY_MODIFIER, Direction::Release);

        let mut text = None;
        for _ in 0..15 {
            sleep(Duration::from_millis(40));
            if let Ok(t) = clipboard.get_text() {
                if !t.trim().is_empty() {
                    text = Some(t);
                    break;
                }
            }
        }
        // Put back whatever the user had in the clipboard.
        match saved {
            Some(old) => {
                let _ = clipboard.set_text(old);
            }
            None => {
                let _ = clipboard.clear();
            }
        }
        text
    }

    pub fn copy(text: &str) -> Result<(), String> {
        Clipboard::new()
            .and_then(|mut c| c.set_text(text.to_string()))
            .map_err(|e| format!("Couldn't copy: {e}"))
    }
}
