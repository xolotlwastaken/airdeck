//! Shared backend runtime state managed by Tauri.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use std::time::Instant;
use tauri::menu::MenuItem;

use crate::actions::ScrollAccumulator;
use crate::audio::MicMuteState;
use crate::contracts::AppMode;

#[derive(Default)]
pub struct ModeMenuItems {
    pub off: Option<MenuItem<tauri::Wry>>,
    pub idle: Option<MenuItem<tauri::Wry>>,
    pub normal: Option<MenuItem<tauri::Wry>>,
    pub window: Option<MenuItem<tauri::Wry>>,
    pub cursor: Option<MenuItem<tauri::Wry>>,
}

#[derive(Debug, Default)]
pub struct ScrollRuntimeState {
    pub accumulator: ScrollAccumulator,
    pub last_tick: Option<Instant>,
}

pub struct AppState {
    paused: AtomicBool,
    idle: AtomicBool,
    pointer_mode: AtomicBool,
    window_mode: AtomicBool,
    pub mic_mute: Mutex<MicMuteState>,
    pub scroll: Mutex<ScrollRuntimeState>,
    pub mode_menu_items: Mutex<ModeMenuItems>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            paused: AtomicBool::new(false),
            idle: AtomicBool::new(false),
            pointer_mode: AtomicBool::new(false),
            window_mode: AtomicBool::new(false),
            mic_mute: Mutex::new(MicMuteState::new()),
            scroll: Mutex::new(ScrollRuntimeState::default()),
            mode_menu_items: Mutex::new(ModeMenuItems::default()),
        }
    }
}

impl AppState {
    /// Flips tracking pause state and returns the new `paused` value.
    pub fn toggle_paused(&self) -> bool {
        let was_paused = self.paused.fetch_xor(true, Ordering::SeqCst);
        !was_paused
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    /// Sets paused state and returns the previous value.
    pub fn set_paused(&self, paused: bool) -> bool {
        self.paused.swap(paused, Ordering::SeqCst)
    }

    pub fn is_idle(&self) -> bool {
        self.idle.load(Ordering::SeqCst)
    }

    /// Sets idle state and returns the previous value.
    pub fn set_idle(&self, idle: bool) -> bool {
        self.idle.swap(idle, Ordering::SeqCst)
    }

    pub fn app_mode(&self) -> AppMode {
        crate::modes::derive_app_mode(
            self.is_paused(),
            self.is_idle(),
            self.is_window_mode(),
            self.is_pointer_mode(),
        )
    }

    pub fn is_pointer_mode(&self) -> bool {
        self.pointer_mode.load(Ordering::SeqCst)
    }

    /// Sets pointer mode and returns the previous value.
    pub fn set_pointer_mode(&self, on: bool) -> bool {
        self.pointer_mode.swap(on, Ordering::SeqCst)
    }

    /// Flips pointer mode state and returns the new `pointer_mode` value.
    pub fn toggle_pointer_mode(&self) -> bool {
        let was_on = self.pointer_mode.fetch_xor(true, Ordering::SeqCst);
        !was_on
    }

    pub fn is_window_mode(&self) -> bool {
        self.window_mode.load(Ordering::SeqCst)
    }

    /// Sets window mode and returns the previous value.
    pub fn set_window_mode(&self, on: bool) -> bool {
        self.window_mode.swap(on, Ordering::SeqCst)
    }

    /// Flips window mode state and returns the new `window_mode` value.
    pub fn toggle_window_mode(&self) -> bool {
        let was_on = self.window_mode.fetch_xor(true, Ordering::SeqCst);
        !was_on
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toggle_paused_flips_state_and_returns_new_value() {
        let state = AppState::default();
        assert!(!state.is_paused());
        assert!(state.toggle_paused());
        assert!(state.is_paused());
        assert!(!state.toggle_paused());
        assert!(!state.is_paused());
    }

    #[test]
    fn pointer_mode_defaults_off_and_supports_set_and_toggle() {
        let state = AppState::default();
        assert!(!state.is_pointer_mode());
        assert!(state.toggle_pointer_mode());
        assert!(state.is_pointer_mode());
        state.set_pointer_mode(false);
        assert!(!state.is_pointer_mode());
        state.set_pointer_mode(true);
        assert!(state.is_pointer_mode());
    }

    #[test]
    fn window_mode_defaults_off_and_supports_set_and_toggle() {
        let state = AppState::default();
        assert!(!state.is_window_mode());
        assert!(state.toggle_window_mode());
        assert!(state.is_window_mode());
        assert!(state.set_window_mode(false));
        assert!(!state.is_window_mode());
        assert!(!state.set_window_mode(true));
        assert!(state.is_window_mode());
    }

    #[test]
    fn idle_defaults_off_and_supports_set() {
        let state = AppState::default();
        assert!(!state.is_idle());
        assert!(!state.set_idle(true));
        assert!(state.is_idle());
        assert!(state.set_idle(false));
        assert!(!state.is_idle());
    }
}
