//! System tray menu (Settings / Off / Idle / Normal / Window / Cursor / Quit) and shared tracking kill-switch emission.

use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    App, AppHandle, Manager,
};

use crate::contracts::AppMode;
use crate::state::{AppState, ModeMenuItems};

pub const TRACKING_EVENT: &str = "airdeck://tracking";
pub const TRAY_ID: &str = "main";
const MENU_SETTINGS_ID: &str = "settings";
const MENU_MODE_OFF_ID: &str = "mode_off";
const MENU_MODE_IDLE_ID: &str = "mode_idle";
const MENU_MODE_NORMAL_ID: &str = "mode_normal";
const MENU_MODE_WINDOW_ID: &str = "mode_window";
const MENU_MODE_CURSOR_ID: &str = "mode_cursor";
const MENU_QUIT_ID: &str = "quit";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct TrackingPayload {
    pub paused: bool,
}

/// Pure helper returning the tray menu label for an `AppMode` item, prefixed with `✓ ` when active.
pub fn mode_menu_label(item_mode: AppMode, active_mode: AppMode) -> &'static str {
    let active = item_mode == active_mode;
    match (item_mode, active) {
        (AppMode::Off, true) => "✓ Off",
        (AppMode::Off, false) => "Off",
        (AppMode::Idle, true) => "✓ Idle",
        (AppMode::Idle, false) => "Idle",
        (AppMode::Normal, true) => "✓ Normal",
        (AppMode::Normal, false) => "Normal",
        (AppMode::Window, true) => "✓ Window",
        (AppMode::Window, false) => "Window",
        (AppMode::Cursor, true) => "✓ Cursor",
        (AppMode::Cursor, false) => "Cursor",
    }
}

/// Updates all five mode tray item labels so only `active_mode` has a check mark.
pub fn sync_mode_menu_labels(state: &AppState, active_mode: AppMode) {
    if let Ok(guard) = state.mode_menu_items.lock() {
        if let Some(item) = guard.off.as_ref() {
            let _ = item.set_text(mode_menu_label(AppMode::Off, active_mode));
        }
        if let Some(item) = guard.idle.as_ref() {
            let _ = item.set_text(mode_menu_label(AppMode::Idle, active_mode));
        }
        if let Some(item) = guard.normal.as_ref() {
            let _ = item.set_text(mode_menu_label(AppMode::Normal, active_mode));
        }
        if let Some(item) = guard.window.as_ref() {
            let _ = item.set_text(mode_menu_label(AppMode::Window, active_mode));
        }
        if let Some(item) = guard.cursor.as_ref() {
            let _ = item.set_text(mode_menu_label(AppMode::Cursor, active_mode));
        }
    }
}

/// Toggles global tracking pause state (Cmd/Ctrl+Shift+G):
/// entering Off forgets any active sub-mode; resuming always returns to Normal.
pub fn toggle_tracking_paused(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let target = crate::modes::pause_toggle_target(state.app_mode());
    crate::modes::apply_app_mode(app, &state, target);
    target == AppMode::Off
}

/// Attaches the Settings / Off / Idle / Normal / Window / Cursor / Quit menu to the app tray icon.
pub fn setup_tray(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let state = app.state::<AppState>();
    let active_mode = state.app_mode();
    let settings_item = MenuItem::with_id(app, MENU_SETTINGS_ID, "Settings", true, None::<&str>)?;
    let off_item = MenuItem::with_id(
        app,
        MENU_MODE_OFF_ID,
        mode_menu_label(AppMode::Off, active_mode),
        true,
        None::<&str>,
    )?;
    let idle_item = MenuItem::with_id(
        app,
        MENU_MODE_IDLE_ID,
        mode_menu_label(AppMode::Idle, active_mode),
        true,
        None::<&str>,
    )?;
    let normal_item = MenuItem::with_id(
        app,
        MENU_MODE_NORMAL_ID,
        mode_menu_label(AppMode::Normal, active_mode),
        true,
        None::<&str>,
    )?;
    let window_item = MenuItem::with_id(
        app,
        MENU_MODE_WINDOW_ID,
        mode_menu_label(AppMode::Window, active_mode),
        true,
        None::<&str>,
    )?;
    let cursor_item = MenuItem::with_id(
        app,
        MENU_MODE_CURSOR_ID,
        mode_menu_label(AppMode::Cursor, active_mode),
        true,
        None::<&str>,
    )?;
    let separator_top = PredefinedMenuItem::separator(app)?;
    let separator_bottom = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, "Quit", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &settings_item,
            &separator_top,
            &off_item,
            &idle_item,
            &normal_item,
            &window_item,
            &cursor_item,
            &separator_bottom,
            &quit_item,
        ],
    )?;

    if let Ok(mut guard) = state.mode_menu_items.lock() {
        *guard = ModeMenuItems {
            off: Some(off_item),
            idle: Some(idle_item),
            normal: Some(normal_item),
            window: Some(window_item),
            cursor: Some(cursor_item),
        };
    }

    let handle_menu_event = |app: &AppHandle, event: tauri::menu::MenuEvent| match event.id().as_ref() {
        MENU_SETTINGS_ID => {
            let _ = crate::window::toggle_settings_window(app);
        }
        MENU_MODE_OFF_ID => {
            crate::modes::apply_app_mode(app, &app.state::<AppState>(), AppMode::Off);
        }
        MENU_MODE_IDLE_ID => {
            crate::modes::apply_app_mode(app, &app.state::<AppState>(), AppMode::Idle);
        }
        MENU_MODE_NORMAL_ID => {
            crate::modes::apply_app_mode(app, &app.state::<AppState>(), AppMode::Normal);
        }
        MENU_MODE_WINDOW_ID => {
            crate::modes::apply_app_mode(app, &app.state::<AppState>(), AppMode::Window);
        }
        MENU_MODE_CURSOR_ID => {
            crate::modes::apply_app_mode(app, &app.state::<AppState>(), AppMode::Cursor);
        }
        MENU_QUIT_ID => {
            app.exit(0);
        }
        _ => {}
    };

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu))?;
        tray.set_show_menu_on_left_click(true)?;
        tray.on_menu_event(handle_menu_event);
    } else {
        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .menu(&menu)
            .show_menu_on_left_click(true)
            .on_menu_event(handle_menu_event);
        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
        builder.build(app)?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_menu_label_prefixes_checkmark_only_on_active_mode() {
        assert_eq!(mode_menu_label(AppMode::Off, AppMode::Off), "✓ Off");
        assert_eq!(mode_menu_label(AppMode::Idle, AppMode::Idle), "✓ Idle");
        assert_eq!(mode_menu_label(AppMode::Idle, AppMode::Normal), "Idle");
        assert_eq!(mode_menu_label(AppMode::Normal, AppMode::Idle), "Normal");
        assert_eq!(mode_menu_label(AppMode::Normal, AppMode::Off), "Normal");
        assert_eq!(mode_menu_label(AppMode::Window, AppMode::Window), "✓ Window");
        assert_eq!(mode_menu_label(AppMode::Cursor, AppMode::Window), "Cursor");
        assert_eq!(mode_menu_label(AppMode::Cursor, AppMode::Cursor), "✓ Cursor");
        assert_eq!(mode_menu_label(AppMode::Normal, AppMode::Normal), "✓ Normal");
    }
}
