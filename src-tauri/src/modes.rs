//! Master AppMode (`off | idle | normal | window | cursor`), transitions, central event emission, and IPC commands.

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::contracts::AppMode;
use crate::state::AppState;

pub const APP_MODE_EVENT: &str = "airdeck://app-mode";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AppModePayload {
    pub mode: AppMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppModeTransition {
    pub mode: AppMode,
    pub paused: bool,
    pub idle: bool,
    pub window: bool,
    pub pointer: bool,
    pub release_pointer_inputs: bool,
    pub end_drag: bool,
}

/// Pure derivation of `AppMode` from the underlying flags per v19 spec:
/// `off` if paused, else `idle` if idle, else `window` if window_mode, else `cursor` if pointer_mode, else `normal`.
pub fn derive_app_mode(
    paused: bool,
    idle: bool,
    window_mode: bool,
    pointer_mode: bool,
) -> AppMode {
    if paused {
        AppMode::Off
    } else if idle {
        AppMode::Idle
    } else if window_mode {
        AppMode::Window
    } else if pointer_mode {
        AppMode::Cursor
    } else {
        AppMode::Normal
    }
}

/// Target mode when pressing the Cmd/Ctrl+Shift+G pause toggle.
/// Entering Off remembers nothing; resuming from Off always goes to Normal.
pub fn pause_toggle_target(current: AppMode) -> AppMode {
    match current {
        AppMode::Off => AppMode::Normal,
        AppMode::Idle | AppMode::Normal | AppMode::Window | AppMode::Cursor => AppMode::Off,
    }
}

/// Applies the target `AppMode` to `AppState` via the existing transition helpers.
pub fn transition_app_mode(state: &AppState, target: AppMode) -> AppModeTransition {
    let was_window = state.is_window_mode();
    let was_pointer = state.is_pointer_mode();
    let paused = target == AppMode::Off;
    let idle = target == AppMode::Idle;
    let window = target == AppMode::Window;
    let pointer = target == AppMode::Cursor;

    state.set_paused(paused);
    state.set_idle(idle);
    let _ = crate::wmode::transition_window_mode(state, window);
    let release_from_pointer = crate::mode::transition_pointer_mode(state, pointer);

    AppModeTransition {
        mode: state.app_mode(),
        paused,
        idle,
        window,
        pointer,
        release_pointer_inputs: release_from_pointer || (was_pointer && !pointer),
        end_drag: was_window && !window,
    }
}

/// Central helper: updates the 5-item tray checkmarks and emits `airdeck://app-mode { mode }`.
pub fn emit_app_mode_and_sync_tray(app: &AppHandle, state: &AppState) -> AppMode {
    let mode = state.app_mode();
    crate::tray::sync_mode_menu_labels(state, mode);
    let _ = app.emit(APP_MODE_EVENT, AppModePayload { mode });
    mode
}

/// Applies `target` AppMode through existing transition/sync helpers, updates tray, and emits `airdeck://app-mode`.
pub fn apply_app_mode(app: &AppHandle, state: &AppState, target: AppMode) {
    let t = transition_app_mode(state, target);
    let wt = crate::wmode::WindowModeTransition {
        window: t.window,
        turned_off_pointer: false,
        release_inputs: t.release_pointer_inputs,
    };
    crate::wmode::sync_window_mode_effects(app, state, wt);
    crate::mode::sync_pointer_mode_effects(app, state, t.pointer);
    let _ = app.emit(
        crate::tray::TRACKING_EVENT,
        crate::tray::TrackingPayload { paused: t.paused },
    );
    let _ = emit_app_mode_and_sync_tray(app, state);
}

#[tauri::command]
pub fn get_app_mode(state: tauri::State<'_, AppState>) -> AppMode {
    state.app_mode()
}

#[tauri::command]
pub fn set_app_mode(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    mode: AppMode,
) -> Result<(), String> {
    apply_app_mode(&app, &state, mode);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derive_app_mode_follows_v19_precedence() {
        assert_eq!(derive_app_mode(true, false, false, false), AppMode::Off);
        assert_eq!(derive_app_mode(true, true, false, false), AppMode::Off);
        assert_eq!(derive_app_mode(true, true, true, true), AppMode::Off);
        assert_eq!(derive_app_mode(false, true, false, false), AppMode::Idle);
        assert_eq!(derive_app_mode(false, true, true, false), AppMode::Idle);
        assert_eq!(derive_app_mode(false, true, false, true), AppMode::Idle);
        assert_eq!(derive_app_mode(false, true, true, true), AppMode::Idle);
        assert_eq!(derive_app_mode(false, false, true, false), AppMode::Window);
        assert_eq!(derive_app_mode(false, false, true, true), AppMode::Window);
        assert_eq!(derive_app_mode(false, false, false, true), AppMode::Cursor);
        assert_eq!(derive_app_mode(false, false, false, false), AppMode::Normal);
    }

    #[test]
    fn app_mode_payload_serializes_lowercase() {
        assert_eq!(
            serde_json::to_string(&AppModePayload { mode: AppMode::Off }).unwrap(),
            r#"{"mode":"off"}"#
        );
        assert_eq!(
            serde_json::to_string(&AppModePayload { mode: AppMode::Idle }).unwrap(),
            r#"{"mode":"idle"}"#
        );
        assert_eq!(
            serde_json::to_string(&AppModePayload { mode: AppMode::Normal }).unwrap(),
            r#"{"mode":"normal"}"#
        );
        assert_eq!(
            serde_json::to_string(&AppModePayload { mode: AppMode::Window }).unwrap(),
            r#"{"mode":"window"}"#
        );
        assert_eq!(
            serde_json::to_string(&AppModePayload { mode: AppMode::Cursor }).unwrap(),
            r#"{"mode":"cursor"}"#
        );
    }

    #[test]
    fn transition_app_mode_covers_all_modes_and_mutual_exclusivity() {
        let state = AppState::default();
        assert_eq!(state.app_mode(), AppMode::Normal);

        let t_idle = transition_app_mode(&state, AppMode::Idle);
        assert_eq!(state.app_mode(), AppMode::Idle);
        assert!(!state.is_paused());
        assert!(state.is_idle());
        assert!(!state.is_window_mode());
        assert!(!state.is_pointer_mode());
        assert_eq!(t_idle.mode, AppMode::Idle);
        assert!(t_idle.idle);

        let t_win = transition_app_mode(&state, AppMode::Window);
        assert_eq!(state.app_mode(), AppMode::Window);
        assert!(!state.is_paused());
        assert!(!state.is_idle());
        assert!(state.is_window_mode());
        assert!(!state.is_pointer_mode());
        assert_eq!(t_win.mode, AppMode::Window);

        let t_cur = transition_app_mode(&state, AppMode::Cursor);
        assert_eq!(state.app_mode(), AppMode::Cursor);
        assert!(!state.is_paused());
        assert!(!state.is_idle());
        assert!(!state.is_window_mode());
        assert!(state.is_pointer_mode());
        assert!(t_cur.end_drag);

        let t_idle_from_cur = transition_app_mode(&state, AppMode::Idle);
        assert_eq!(state.app_mode(), AppMode::Idle);
        assert!(!state.is_paused());
        assert!(state.is_idle());
        assert!(!state.is_window_mode());
        assert!(!state.is_pointer_mode());
        assert!(t_idle_from_cur.release_pointer_inputs);

        let t_off = transition_app_mode(&state, AppMode::Off);
        assert_eq!(state.app_mode(), AppMode::Off);
        assert!(state.is_paused());
        assert!(!state.is_idle());
        assert!(!state.is_window_mode());
        assert!(!state.is_pointer_mode());
        assert!(!t_off.idle);

        let _ = transition_app_mode(&state, AppMode::Cursor);
        let t_off_from_cur = transition_app_mode(&state, AppMode::Off);
        assert!(t_off_from_cur.release_pointer_inputs);

        let _ = transition_app_mode(&state, AppMode::Idle);
        let _ = transition_app_mode(&state, AppMode::Normal);
        assert_eq!(state.app_mode(), AppMode::Normal);
        assert!(!state.is_paused());
        assert!(!state.is_idle());
        assert!(!state.is_window_mode());
        assert!(!state.is_pointer_mode());
    }

    #[test]
    fn pause_toggle_target_resumes_into_normal_and_remembers_nothing() {
        assert_eq!(pause_toggle_target(AppMode::Idle), AppMode::Off);
        assert_eq!(pause_toggle_target(AppMode::Normal), AppMode::Off);
        assert_eq!(pause_toggle_target(AppMode::Window), AppMode::Off);
        assert_eq!(pause_toggle_target(AppMode::Cursor), AppMode::Off);
        assert_eq!(pause_toggle_target(AppMode::Off), AppMode::Normal);
    }
}
