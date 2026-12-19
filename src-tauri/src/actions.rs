//! OS action dispatch (enigo media/slide/skip/scroll) + smooth scroll accumulator.

use std::time::Instant;

use enigo::{Axis, Direction, Enigo, Key, Keyboard, Mouse, Settings};

use crate::contracts::ActionId;
use crate::state::AppState;

/// Frozen thresholds from docs/STATE_MACHINE.md.
pub const SCROLL_DEAD_ZONE: f64 = 0.03;
pub const SCROLL_MAX_LINES_PER_SEC: f64 = 20.0;
pub const SCROLL_DEFAULT_DT_SECS: f64 = 0.05;
pub const SCROLL_MIN_DT_SECS: f64 = 0.005;
pub const SCROLL_MAX_DT_SECS: f64 = 0.15;
pub const SCROLL_RESET_GAP_SECS: f64 = 0.25;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscreteKeyAction {
    MediaPlayPause,
    NextSlide,
    PrevSlide,
    SkipForward10,
    SkipBack10,
}

/// Maps discrete `ActionId` variants to keystroke intents.
pub fn discrete_key_for_action(action: ActionId) -> Option<DiscreteKeyAction> {
    match action {
        ActionId::PlayPause => Some(DiscreteKeyAction::MediaPlayPause),
        ActionId::NextSlide => Some(DiscreteKeyAction::NextSlide),
        ActionId::PrevSlide => Some(DiscreteKeyAction::PrevSlide),
        ActionId::SkipForward10 => Some(DiscreteKeyAction::SkipForward10),
        ActionId::SkipBack10 => Some(DiscreteKeyAction::SkipBack10),
        ActionId::MicToggle | ActionId::SetVolume | ActionId::Scroll => None,
    }
}

/// Fractional line accumulator that converts continuous scroll velocity (`-1..=1`)
/// into smooth integer `enigo` vertical scroll deltas capped at `SCROLL_MAX_LINES_PER_SEC`.
#[derive(Debug, Default)]
pub struct ScrollAccumulator {
    remainder: f64,
    last_sign: i8,
}

impl ScrollAccumulator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        self.remainder = 0.0;
        self.last_sign = 0;
    }

    /// Advances the accumulator by `dt_secs` with signed `velocity` (`-1..=1`).
    /// Positive velocity (hand up) yields negative enigo vertical lines (scroll up);
    /// negative velocity (hand down) yields positive enigo vertical lines (scroll down).
    pub fn step(&mut self, velocity: f64, dt_secs: f64) -> i32 {
        if !velocity.is_finite() || velocity.abs() < SCROLL_DEAD_ZONE {
            self.reset();
            return 0;
        }
        let clamped_v = velocity.clamp(-1.0, 1.0);
        let sign: i8 = if clamped_v > 0.0 { 1 } else { -1 };
        if self.last_sign != 0 && self.last_sign != sign {
            self.remainder = 0.0;
        }
        self.last_sign = sign;

        let dt = if dt_secs.is_finite() {
            dt_secs.clamp(SCROLL_MIN_DT_SECS, SCROLL_MAX_DT_SECS)
        } else {
            SCROLL_DEFAULT_DT_SECS
        };

        // Negate so positive velocity (hand moved up) -> negative enigo scroll (scroll up)
        // and negative velocity (hand moved down) -> positive enigo scroll (scroll down).
        let delta = -clamped_v * SCROLL_MAX_LINES_PER_SEC * dt;
        self.remainder += delta;

        // Avoid floating point drift like 0.9999999999999999 missing a whole line.
        let eps = 1e-9;
        let whole = if self.remainder >= 0.0 {
            (self.remainder + eps).floor() as i32
        } else {
            (self.remainder - eps).ceil() as i32
        };
        if whole != 0 {
            self.remainder -= whole as f64;
        }
        whole
    }
}

fn new_enigo() -> Result<Enigo, String> {
    Enigo::new(&Settings::default()).map_err(|e| format!("Failed to initialize enigo: {e}"))
}

fn send_discrete_key(action: DiscreteKeyAction) -> Result<(), String> {
    let mut enigo = new_enigo()?;
    let key = match action {
        DiscreteKeyAction::MediaPlayPause => Key::MediaPlayPause,
        DiscreteKeyAction::NextSlide => Key::RightArrow,
        DiscreteKeyAction::PrevSlide => Key::LeftArrow,
        DiscreteKeyAction::SkipForward10 => Key::Unicode('l'),
        DiscreteKeyAction::SkipBack10 => Key::Unicode('j'),
    };
    enigo
        .key(key, Direction::Click)
        .map_err(|e| format!("Failed to send key {key:?}: {e}"))
}

fn apply_scroll(velocity: f64, state: &AppState) -> Result<(), String> {
    let lines = {
        let mut guard = state
            .scroll
            .lock()
            .map_err(|_| "Scroll state lock poisoned".to_string())?;
        let now = Instant::now();
        let dt = match guard.last_tick {
            Some(prev) => {
                let elapsed = now.duration_since(prev).as_secs_f64();
                if elapsed > SCROLL_RESET_GAP_SECS {
                    guard.accumulator.reset();
                    SCROLL_DEFAULT_DT_SECS
                } else {
                    elapsed
                }
            }
            None => SCROLL_DEFAULT_DT_SECS,
        };
        guard.last_tick = Some(now);
        guard.accumulator.step(velocity, dt)
    };

    if lines != 0 {
        let mut enigo = new_enigo()?;
        enigo
            .scroll(lines, Axis::Vertical)
            .map_err(|e| format!("Failed to send scroll event: {e}"))?;
    }

    Ok(())
}

#[tauri::command]
pub fn execute_action(
    action: ActionId,
    amount: Option<f64>,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    if let Some(key_action) = discrete_key_for_action(action) {
        return send_discrete_key(key_action);
    }

    match action {
        ActionId::MicToggle => {
            crate::audio::toggle_mic_mute_with_state(&state.mic_mute).map(|_| ())
        }
        ActionId::SetVolume => {
            let level = amount.ok_or_else(|| "SET_VOLUME requires an amount".to_string())?;
            crate::audio::apply_output_volume(level).map(|_| ())
        }
        ActionId::Scroll => apply_scroll(amount.unwrap_or(0.0), &state),
        ActionId::PlayPause
        | ActionId::NextSlide
        | ActionId::PrevSlide
        | ActionId::SkipForward10
        | ActionId::SkipBack10 => unreachable!("handled by discrete_key_for_action"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_discrete_actions_to_expected_keys() {
        assert_eq!(
            discrete_key_for_action(ActionId::PlayPause),
            Some(DiscreteKeyAction::MediaPlayPause)
        );
        assert_eq!(
            discrete_key_for_action(ActionId::NextSlide),
            Some(DiscreteKeyAction::NextSlide)
        );
        assert_eq!(
            discrete_key_for_action(ActionId::PrevSlide),
            Some(DiscreteKeyAction::PrevSlide)
        );
        assert_eq!(
            discrete_key_for_action(ActionId::SkipForward10),
            Some(DiscreteKeyAction::SkipForward10)
        );
        assert_eq!(
            discrete_key_for_action(ActionId::SkipBack10),
            Some(DiscreteKeyAction::SkipBack10)
        );
        assert_eq!(discrete_key_for_action(ActionId::MicToggle), None);
        assert_eq!(discrete_key_for_action(ActionId::SetVolume), None);
        assert_eq!(discrete_key_for_action(ActionId::Scroll), None);
    }

    #[test]
    fn scroll_dead_zone_produces_zero_and_resets_remainder() {
        let mut acc = ScrollAccumulator::new();
        assert_eq!(acc.step(0.029, 0.05), 0);
        assert_eq!(acc.step(-0.029, 0.05), 0);
        assert_eq!(acc.step(0.0, 0.05), 0);
        assert_eq!(acc.step(f64::NAN, 0.05), 0);
    }

    #[test]
    fn scroll_full_speed_respects_20_lines_per_second_cap() {
        let mut acc = ScrollAccumulator::new();
        // 20 ticks at 50ms = 1.0 second at max velocity (+1.0 -> scroll up -> negative enigo lines)
        let total: i32 = (0..20).map(|_| acc.step(1.0, 0.05)).sum();
        assert_eq!(total, -20);

        // Velocity above 1.0 is clamped to 1.0
        acc.reset();
        let total_clamped: i32 = (0..20).map(|_| acc.step(-5.0, 0.05)).sum();
        assert_eq!(total_clamped, 20);
    }

    #[test]
    fn scroll_fractional_accumulation_handles_slow_velocity() {
        let mut acc = ScrollAccumulator::new();
        // velocity = -0.25 -> 5 lines/sec -> over 1.0s at 30Hz (30 ticks of 1/30s) = +5 lines
        let total: i32 = (0..30).map(|_| acc.step(-0.25, 1.0 / 30.0)).sum();
        assert_eq!(total, 5);
    }

    #[test]
    fn scroll_direction_flip_clears_stale_remainder() {
        let mut acc = ScrollAccumulator::new();
        // Build up partial remainder in positive direction (0.5 * 20 * 0.04 = 0.4 lines)
        assert_eq!(acc.step(0.5, 0.04), 0);
        // Flip direction immediately; should not be dragged back by previous opposite remainder
        assert_eq!(acc.step(-1.0, 0.05), 1);
    }
}
