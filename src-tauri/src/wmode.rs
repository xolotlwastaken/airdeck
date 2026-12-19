//! Window mode state, global shortcut (Cmd/Ctrl+Shift+W), tray sync, and IPC commands.

use serde::Serialize;
use tauri::{App, AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::state::AppState;

pub const WINDOW_MODE_EVENT: &str = "airdeck://window-mode";

#[cfg(target_os = "macos")]
const WINDOW_MODE_MODIFIERS: Modifiers = Modifiers::SUPER.union(Modifiers::SHIFT);

#[cfg(not(target_os = "macos"))]
const WINDOW_MODE_MODIFIERS: Modifiers = Modifiers::CONTROL.union(Modifiers::SHIFT);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WindowModePayload {
    pub window: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowModeTransition {
    pub window: bool,
    pub turned_off_pointer: bool,
    pub release_inputs: bool,
}

/// Returns the global shortcut for toggling window mode (Cmd/Ctrl+Shift+W).
pub fn window_mode_shortcut() -> Shortcut {
    Shortcut::new(Some(WINDOW_MODE_MODIFIERS), Code::KeyW)
}

/// Applies window mode state transition, disabling pointer mode and idle when turning ON.
pub fn transition_window_mode(state: &AppState, on: bool) -> WindowModeTransition {
    state.set_window_mode(on);
    if on {
        state.set_idle(false);
        let pointer_was_on = state.set_pointer_mode(false);
        WindowModeTransition {
            window: true,
            turned_off_pointer: pointer_was_on,
            release_inputs: pointer_was_on,
        }
    } else {
        WindowModeTransition {
            window: false,
            turned_off_pointer: false,
            release_inputs: true,
        }
    }
}

/// Computes the next window mode value for the Cmd/Ctrl+Shift+W toggle shortcut:
/// while idle, always turns window mode ON (never toggles off).
pub fn next_window_mode_on_toggle(state: &AppState) -> bool {
    state.is_idle() || !state.is_window_mode()
}

pub(crate) fn sync_window_mode_effects(app: &AppHandle, state: &AppState, transition: WindowModeTransition) {
    let _ = state;
    if transition.release_inputs {
        crate::pointer::release_all_buttons();
    }

    if !transition.window {
        let _ = crate::winmgr::end_window_drag(None);
    }

    if transition.window {
        let _ = app.emit(
            crate::mode::MODE_EVENT,
            crate::mode::ModePayload { pointer: false },
        );
    }

    let _ = app.emit(
        WINDOW_MODE_EVENT,
        WindowModePayload {
            window: transition.window,
        },
    );
}

#[tauri::command]
pub fn get_window_mode(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    Ok(state.is_window_mode())
}

#[tauri::command]
pub fn set_window_mode(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    on: bool,
) -> Result<(), String> {
    if on && state.set_paused(false) {
        let _ = app.emit(
            crate::tray::TRACKING_EVENT,
            crate::tray::TrackingPayload { paused: false },
        );
    }
    let transition = transition_window_mode(&state, on);
    sync_window_mode_effects(&app, &state, transition);
    let _ = crate::modes::emit_app_mode_and_sync_tray(&app, &state);
    Ok(())
}

pub fn toggle_window_mode(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let next = next_window_mode_on_toggle(&state);
    if next && state.set_paused(false) {
        let _ = app.emit(
            crate::tray::TRACKING_EVENT,
            crate::tray::TrackingPayload { paused: false },
        );
    }
    let transition = transition_window_mode(&state, next);
    sync_window_mode_effects(app, &state, transition);
    let _ = crate::modes::emit_app_mode_and_sync_tray(app, &state);
    next
}

pub fn setup_window_mode(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let shortcut = window_mode_shortcut();
    if let Err(err) = app.global_shortcut().on_shortcut(shortcut, |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            toggle_window_mode(app);
        }
    }) {
        eprintln!("[airdeck] failed to register window-mode shortcut: {err}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_mode_payload_serializes_with_window_field() {
        let json = serde_json::to_string(&WindowModePayload { window: true }).unwrap();
        assert_eq!(json, r#"{"window":true}"#);
        let json_off = serde_json::to_string(&WindowModePayload { window: false }).unwrap();
        assert_eq!(json_off, r#"{"window":false}"#);
    }

    #[test]
    fn window_mode_shortcut_uses_expected_key_and_modifiers() {
        let shortcut = window_mode_shortcut();
        assert_eq!(shortcut.key, Code::KeyW);
        assert_eq!(shortcut.mods, WINDOW_MODE_MODIFIERS);
    }

    #[test]
    fn transition_window_mode_on_turns_pointer_off_and_requests_release_if_pointer_was_on() {
        let state = AppState::default();
        state.set_pointer_mode(true);

        let on_from_pointer = transition_window_mode(&state, true);
        assert!(state.is_window_mode());
        assert!(!state.is_pointer_mode());
        assert_eq!(
            on_from_pointer,
            WindowModeTransition {
                window: true,
                turned_off_pointer: true,
                release_inputs: true,
            }
        );

        let off = transition_window_mode(&state, false);
        assert!(!state.is_window_mode());
        assert_eq!(
            off,
            WindowModeTransition {
                window: false,
                turned_off_pointer: false,
                release_inputs: true,
            }
        );
    }

    #[test]
    fn transition_window_mode_on_when_pointer_was_off_does_not_request_release() {
        let state = AppState::default();
        let on_clean = transition_window_mode(&state, true);
        assert!(state.is_window_mode());
        assert!(!state.is_pointer_mode());
        assert_eq!(
            on_clean,
            WindowModeTransition {
                window: true,
                turned_off_pointer: false,
                release_inputs: false,
            }
        );
    }

    #[test]
    fn transition_window_mode_on_clears_idle_and_toggle_turns_on_from_idle() {
        let state = AppState::default();
        state.set_idle(true);
        assert!(next_window_mode_on_toggle(&state));

        let _ = transition_window_mode(&state, true);
        assert!(state.is_window_mode());
        assert!(!state.is_idle());
        assert!(!next_window_mode_on_toggle(&state));
    }
}
