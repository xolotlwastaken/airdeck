//! Volume and microphone mute logic + macOS osascript execution.

use std::sync::Mutex;

use crate::state::AppState;

pub const DEFAULT_RESTORE_INPUT_VOLUME: u8 = 75;

/// Clamps a normalized volume value to `0.0..=1.0`, treating NaN as `0.0`.
pub fn clamp_volume(level: f64) -> f64 {
    if level.is_nan() {
        return 0.0;
    }
    level.clamp(0.0, 1.0)
}

/// Converts a normalized `0.0..=1.0` volume level to an integer percentage `0..=100`.
pub fn volume_to_percent(level: f64) -> u8 {
    (clamp_volume(level) * 100.0).round() as u8
}

/// Converts a `0..=100` percentage back to a normalized `0.0..=1.0` level.
pub fn percent_to_volume(percent: u8) -> f64 {
    (percent.min(100) as f64) / 100.0
}

/// Parses `osascript -e 'input volume of (get volume settings)'` stdout into `0..=100`.
pub fn parse_input_volume_output(stdout: &str) -> Result<u8, String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("missing value") {
        return Err("No audio input device available".into());
    }
    let parsed: u16 = trimmed
        .parse()
        .map_err(|_| format!("Unexpected input volume output: {trimmed}"))?;
    Ok(parsed.min(100) as u8)
}

/// Tracks previous non-zero mic input volume across mute/unmute toggles.
#[derive(Debug, Default)]
pub struct MicMuteState {
    previous_input_volume: Option<u8>,
}

impl MicMuteState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Given the current OS input volume (`0..=100`), decides the target input volume
    /// and returns `(target_volume, is_now_muted)`.
    pub fn decide_toggle(&mut self, current_input_volume: u8) -> (u8, bool) {
        let current = current_input_volume.min(100);
        if current > 0 {
            self.previous_input_volume = Some(current);
            (0, true)
        } else {
            let restore = self
                .previous_input_volume
                .filter(|&v| v > 0)
                .unwrap_or(DEFAULT_RESTORE_INPUT_VOLUME);
            (restore, false)
        }
    }
}

#[cfg(target_os = "macos")]
fn run_osascript(script: &str) -> Result<String, String> {
    let output = std::process::Command::new("osascript")
        .args(["-e", script])
        .output()
        .map_err(|e| format!("Failed to launch osascript: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("osascript exited with status {}", output.status)
        } else {
            stderr
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Applies normalized output volume (`0.0..=1.0`) and returns the applied normalized value.
pub fn apply_output_volume(level: f64) -> Result<f64, String> {
    let pct = volume_to_percent(level);
    let applied = percent_to_volume(pct);

    #[cfg(target_os = "macos")]
    {
        let script = format!("set volume output volume {pct}");
        run_osascript(&script)?;
    }

    Ok(applied)
}

/// Toggles system microphone input volume between 0 and its previously saved level.
/// Returns `true` if the microphone is now muted, `false` if unmuted.
pub fn toggle_mic_mute_with_state(mic_state: &Mutex<MicMuteState>) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let stdout = run_osascript("input volume of (get volume settings)")?;
        let current = parse_input_volume_output(&stdout)?;
        let (target, muted) = {
            let mut guard = mic_state
                .lock()
                .map_err(|_| "Mic mute state lock poisoned".to_string())?;
            guard.decide_toggle(current)
        };
        let script = format!("set volume input volume {target}");
        run_osascript(&script)?;
        Ok(muted)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let mut guard = mic_state
            .lock()
            .map_err(|_| "Mic mute state lock poisoned".to_string())?;
        let current = if guard.previous_input_volume.is_some() {
            0
        } else {
            DEFAULT_RESTORE_INPUT_VOLUME
        };
        let (_target, muted) = guard.decide_toggle(current);
        if !muted {
            guard.previous_input_volume = None;
        }
        Ok(muted)
    }
}

#[tauri::command]
pub fn set_volume(level: f64) -> Result<f64, String> {
    apply_output_volume(level)
}

#[tauri::command]
pub fn toggle_mic_mute(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    toggle_mic_mute_with_state(&state.mic_mute)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_volume_bounds_and_nan() {
        assert_eq!(clamp_volume(0.0), 0.0);
        assert_eq!(clamp_volume(0.42), 0.42);
        assert_eq!(clamp_volume(1.0), 1.0);
        assert_eq!(clamp_volume(-0.5), 0.0);
        assert_eq!(clamp_volume(1.75), 1.0);
        assert_eq!(clamp_volume(f64::NAN), 0.0);
        assert_eq!(clamp_volume(f64::NEG_INFINITY), 0.0);
        assert_eq!(clamp_volume(f64::INFINITY), 1.0);
    }

    #[test]
    fn volume_percent_round_trip() {
        assert_eq!(volume_to_percent(0.0), 0);
        assert_eq!(volume_to_percent(0.5), 50);
        assert_eq!(volume_to_percent(0.556), 56);
        assert_eq!(volume_to_percent(1.0), 100);
        assert_eq!(volume_to_percent(2.0), 100);
        assert_eq!(volume_to_percent(-1.0), 0);
        assert_eq!(percent_to_volume(0), 0.0);
        assert_eq!(percent_to_volume(50), 0.5);
        assert_eq!(percent_to_volume(100), 1.0);
        assert_eq!(percent_to_volume(150), 1.0);
    }

    #[test]
    fn parse_input_volume_handles_valid_and_missing_value() {
        assert_eq!(parse_input_volume_output("68\n").unwrap(), 68);
        assert_eq!(parse_input_volume_output("  0 ").unwrap(), 0);
        assert_eq!(parse_input_volume_output("100").unwrap(), 100);
        assert_eq!(parse_input_volume_output("120").unwrap(), 100);
        assert!(parse_input_volume_output("missing value\n").is_err());
        assert!(parse_input_volume_output("").is_err());
    }

    #[test]
    fn mic_mute_state_mutes_and_restores_previous_volume() {
        let mut state = MicMuteState::new();
        assert_eq!(state.decide_toggle(64), (0, true));
        assert_eq!(state.decide_toggle(0), (64, false));
    }

    #[test]
    fn mic_mute_state_unmutes_to_default_when_started_at_zero() {
        let mut state = MicMuteState::new();
        assert_eq!(
            state.decide_toggle(0),
            (DEFAULT_RESTORE_INPUT_VOLUME, false)
        );
    }

    #[test]
    fn mic_mute_state_updates_saved_volume_after_user_adjustment() {
        let mut state = MicMuteState::new();
        assert_eq!(state.decide_toggle(80), (0, true));
        assert_eq!(state.decide_toggle(0), (80, false));
        // User manually changes mic gain to 45%, then mutes again
        assert_eq!(state.decide_toggle(45), (0, true));
        assert_eq!(state.decide_toggle(0), (45, false));
    }
}
