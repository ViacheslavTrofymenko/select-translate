//! User settings, stored as JSON in the app's config directory.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Language code to translate into; empty means "pick from the system language".
    pub target_lang: String,
    /// Used when the text is already in the target language; empty means automatic.
    pub fallback_lang: String,
    /// "system", "light" or "dark".
    pub theme: String,
    /// "haiku", "sonnet" or "opus".
    pub model: String,
    /// Global hotkey (Windows and macOS), in Tauri accelerator format.
    pub hotkey: String,
    /// Start in the background at login (Windows and macOS).
    pub autostart: bool,
}

pub fn default_hotkey() -> &'static str {
    // Ctrl+Alt+T on Windows, ⌘⌥T on macOS.
    "CommandOrControl+Alt+T"
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            target_lang: String::new(),
            fallback_lang: String::new(),
            theme: "system".into(),
            model: "haiku".into(),
            hotkey: default_hotkey().into(),
            autostart: false,
        }
    }
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = path(app).ok_or("No config directory")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}
