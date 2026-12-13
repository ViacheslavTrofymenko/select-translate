//! Select Translate: select text in any app, press a hotkey, read the translation.
//!
//! Flow: hotkey → read the selection → show the window → the UI calls `translate` →
//! `claude -p` streams the translation back as `translate:*` events.
//!
//! The app stays in the background (tray icon) after the first launch, so later hotkey
//! presses open the window instantly. On Windows and macOS it owns the global hotkey; on
//! Linux the desktop's own shortcut runs `select-translate --translate`, and the
//! single-instance plugin hands that request to the running app.

mod claude;
mod selection;
mod settings;

use serde::Serialize;
use settings::Settings;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

struct AppState {
    /// Selection captured by the last hotkey press, waiting for the UI to pick it up.
    pending: Mutex<Option<String>>,
    settings: Mutex<Settings>,
    translator: claude::Translator,
}

const WINDOW_STATE: StateFlags = StateFlags::SIZE.union(StateFlags::POSITION);

/// Hotkey pressed: grab the selection, show the window and tell the UI.
fn trigger(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let text = selection::read_selection();
        *app.state::<AppState>().pending.lock().unwrap() = Some(text);
        show_window(&app);
        let _ = app.emit("activate", ());
    });
}

fn show_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn hide(app: &AppHandle) {
    app.state::<AppState>().translator.cancel();
    let _ = app.save_window_state(WINDOW_STATE);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn register_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let shortcuts = app.global_shortcut();
    let _ = shortcuts.unregister_all();
    shortcuts
        .register(hotkey)
        .map_err(|e| format!("Can't use the shortcut {hotkey}: {e}"))
}

// ---------- commands called by the UI ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    os: &'static str,
    /// Whether the app registers the hotkey itself (Windows, macOS) or the desktop does (Linux).
    in_app_hotkey: bool,
    claude_found: bool,
}

#[tauri::command]
fn platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        in_app_hotkey: cfg!(any(target_os = "windows", target_os = "macos")),
        claude_found: claude::find_claude().is_some(),
    }
}

#[tauri::command]
fn take_pending(state: State<AppState>) -> Option<String> {
    state.pending.lock().unwrap().take()
}

#[tauri::command]
fn translate(
    app: AppHandle,
    state: State<AppState>,
    id: u64,
    text: String,
    target: String,
    fallback: String,
) -> Result<(), String> {
    let model = state.settings.lock().unwrap().model.clone();
    state.translator.start(app, id, text, &target, &fallback, &model)
}

#[tauri::command]
fn cancel(state: State<AppState>) {
    state.translator.cancel();
}

#[tauri::command]
fn copy_text(text: String) -> Result<(), String> {
    selection::copy(&text)
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    hide(&app);
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings(app: AppHandle, state: State<AppState>, settings: Settings) -> Result<Settings, String> {
    let mut new = settings;
    if !claude::MODELS.contains(&new.model.as_str()) {
        new.model = "haiku".into();
    }
    if !["system", "light", "dark"].contains(&new.theme.as_str()) {
        new.theme = "system".into();
    }
    let old = state.settings.lock().unwrap().clone();

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        use tauri_plugin_autostart::ManagerExt;
        if new.hotkey != old.hotkey {
            if let Err(e) = register_hotkey(&app, &new.hotkey) {
                let _ = register_hotkey(&app, &old.hotkey);
                return Err(e);
            }
        }
        if new.autostart != old.autostart {
            let launcher = app.autolaunch();
            let result = if new.autostart { launcher.enable() } else { launcher.disable() };
            result.map_err(|e| format!("Couldn't change launch at login: {e}"))?;
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        // Linux: the hotkey belongs to the desktop, and there is no autostart toggle.
        new.hotkey = old.hotkey.clone();
        new.autostart = old.autostart;
    }

    settings::save(&app, &new)?;
    *state.settings.lock().unwrap() = new.clone();
    Ok(new)
}

// ---------- app setup ----------

pub fn run() {
    #[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(unused_mut))]
    let mut builder = tauri::Builder::default()
        // Must come first: a second launch (e.g. the Linux shortcut) is forwarded here.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|a| a == "--translate") {
                trigger(app);
            } else {
                show_window(app);
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE)
                .build(),
        );

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        use tauri_plugin_global_shortcut::ShortcutState;
        builder = builder
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, _shortcut, event| {
                        // Act on release, when the user's fingers are mostly off the keys.
                        if event.state() == ShortcutState::Released {
                            trigger(app);
                        }
                    })
                    .build(),
            )
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--background"]),
            ));
    }

    builder
        .setup(|app| {
            let handle = app.handle().clone();
            let settings = settings::load(&handle);

            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory); // menu bar app, no Dock icon

            #[cfg(any(target_os = "windows", target_os = "macos"))]
            if let Err(e) = register_hotkey(&handle, &settings.hotkey) {
                eprintln!("{e}");
            }

            app.manage(AppState {
                pending: Mutex::new(None),
                settings: Mutex::new(settings),
                translator: claude::Translator::default(),
            });

            let open = MenuItem::with_id(app, "open", "Open Select Translate", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Select Translate")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            let args: Vec<String> = std::env::args().collect();
            if args.iter().any(|a| a == "--translate") {
                trigger(&handle);
            } else if !args.iter().any(|a| a == "--background") {
                show_window(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window only hides it: the app keeps running for the next hotkey press.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                hide(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            platform_info,
            take_pending,
            translate,
            cancel,
            copy_text,
            hide_window,
            get_settings,
            save_settings
        ])
        .run(tauri::generate_context!())
        .expect("error while running Select Translate");
}
