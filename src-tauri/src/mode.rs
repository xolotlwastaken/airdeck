//! Pointer mode state, global shortcut (Cmd/Ctrl+Shift+M), tray sync, and IPC commands.

use serde::Serialize;
use tauri::{App, AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::state::AppState;

pub const MODE_EVENT: &str = "airdeck://mode";

#[cfg(target_os = "macos")]
const POINTER_MODE_MODIFIERS: Modifiers = Modifiers::SUPER.union(Modifiers::SHIFT);

#[cfg(not(target_os = "macos"))]
const POINTER_MODE_MODIFIERS: Modifiers = Modifiers::CONTROL.union(Modifiers::SHIFT);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ModePayload {
    pub pointer: bool,
}

/// Returns the global shortcut for toggling pointer mode (Cmd/Ctrl+Shift+M).
pub fn pointer_mode_shortcut() -> Shortcut {
    Shortcut::new(Some(POINTER_MODE_MODIFIERS), Code::KeyM)
}

/// Applies pointer mode state transition and returns whether held buttons should be released.
pub fn transition_pointer_mode(state: &AppState, on: bool) -> bool {
    state.set_pointer_mode(on);
    if on {
        state.set_idle(false);
        state.set_window_mode(false);
    }
    !on
}

/// Computes the next pointer mode value for the Cmd/Ctrl+Shift+M toggle shortcut:
/// while idle, always turns pointer mode ON (never toggles off).
pub fn next_pointer_mode_on_toggle(state: &AppState) -> bool {
    state.is_idle() || !state.is_pointer_mode()
}

pub(crate) fn sync_pointer_mode_effects(app: &AppHandle, state: &AppState, on: bool) {
    let _ = state;
    if !on {
        crate::pointer::release_all_buttons();
    } else {
        let _ = crate::winmgr::end_window_drag(None);
        let _ = app.emit(
            crate::wmode::WINDOW_MODE_EVENT,
            crate::wmode::WindowModePayload { window: false },
        );
    }

    let _ = app.emit(MODE_EVENT, ModePayload { pointer: on });
}

#[tauri::command]
pub fn get_pointer_mode(state: tauri::State<'_, AppState>) -> bool {
    state.is_pointer_mode()
}

#[tauri::command]
pub fn set_pointer_mode(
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
    let _ = transition_pointer_mode(&state, on);
    sync_pointer_mode_effects(&app, &state, on);
    let _ = crate::modes::emit_app_mode_and_sync_tray(&app, &state);
    Ok(())
}

pub fn toggle_pointer_mode(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let next = next_pointer_mode_on_toggle(&state);
    if next && state.set_paused(false) {
        let _ = app.emit(
            crate::tray::TRACKING_EVENT,
            crate::tray::TrackingPayload { paused: false },
        );
    }
    let _ = transition_pointer_mode(&state, next);
    sync_pointer_mode_effects(app, &state, next);
    let _ = crate::modes::emit_app_mode_and_sync_tray(app, &state);
    next
}

pub fn setup_pointer_mode(app: &App) {
    let shortcut = pointer_mode_shortcut();
    if let Err(err) = app.global_shortcut().on_shortcut(shortcut, |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            toggle_pointer_mode(app);
        }
    }) {
        eprintln!("[airdeck] failed to register pointer-mode shortcut: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_payload_serializes_with_pointer_field() {
        let json = serde_json::to_string(&ModePayload { pointer: true }).unwrap();
        assert_eq!(json, r#"{"pointer":true}"#);
        let json_off = serde_json::to_string(&ModePayload { pointer: false }).unwrap();
        assert_eq!(json_off, r#"{"pointer":false}"#);
    }

    #[test]
    fn pointer_mode_shortcut_uses_expected_key_and_modifiers() {
        let shortcut = pointer_mode_shortcut();
        assert_eq!(shortcut.key, Code::KeyM);
        assert_eq!(shortcut.mods, POINTER_MODE_MODIFIERS);
    }

    #[test]
    fn transition_pointer_mode_updates_state_and_requests_release_when_off() {
        let state = AppState::default();
        assert!(!state.is_pointer_mode());

        let should_release_on = transition_pointer_mode(&state, true);
        assert!(state.is_pointer_mode());
        assert!(!should_release_on);

        let should_release_off = transition_pointer_mode(&state, false);
        assert!(!state.is_pointer_mode());
        assert!(should_release_off);
    }

    #[test]
    fn transition_pointer_mode_on_turns_window_mode_off() {
        let state = AppState::default();
        state.set_window_mode(true);
        assert!(state.is_window_mode());

        let _ = transition_pointer_mode(&state, true);
        assert!(state.is_pointer_mode());
        assert!(!state.is_window_mode());
    }

    #[test]
    fn transition_pointer_mode_on_clears_idle_and_toggle_turns_on_from_idle() {
        let state = AppState::default();
        state.set_idle(true);
        assert!(next_pointer_mode_on_toggle(&state));

        let _ = transition_pointer_mode(&state, true);
        assert!(state.is_pointer_mode());
        assert!(!state.is_idle());
        assert!(!next_pointer_mode_on_toggle(&state));
    }
}
