//! OS pointer control (normalized display move + mouse buttons + release-all safety).

use std::sync::{Mutex, OnceLock};

use enigo::{Button, Coordinate, Direction, Enigo, Mouse, Settings};

use crate::contracts::{MouseAction, MouseButton};

/// Clamps a normalized coordinate to `0.0..=1.0`, returning `None` for non-finite values.
pub fn clamp_normalized(value: f64) -> Option<f64> {
    if !value.is_finite() {
        return None;
    }
    Some(value.clamp(0.0, 1.0))
}

/// Maps normalized `0..=1` coordinates to absolute pixel/point coordinates on a display of `(width, height)`.
pub fn normalized_to_display_coords(
    x: f64,
    y: f64,
    width: i32,
    height: i32,
) -> Option<(i32, i32)> {
    if width <= 0 || height <= 0 {
        return None;
    }
    let nx = clamp_normalized(x)?;
    let ny = clamp_normalized(y)?;
    let max_x = (width - 1) as f64;
    let max_y = (height - 1) as f64;
    Some(((nx * max_x).round() as i32, (ny * max_y).round() as i32))
}

trait MouseBackend {
    fn main_display(&mut self) -> Result<(i32, i32), String>;
    fn move_mouse_abs(&mut self, x: i32, y: i32) -> Result<(), String>;
    fn button(&mut self, button: MouseButton, action: MouseAction) -> Result<(), String>;
}

struct EnigoBackend {
    enigo: Option<Enigo>,
}

impl EnigoBackend {
    fn new() -> Self {
        Self { enigo: None }
    }

    fn ensure_enigo(&mut self) -> Result<&mut Enigo, String> {
        if self.enigo.is_none() {
            let instance = Enigo::new(&Settings::default())
                .map_err(|e| format!("Failed to initialize enigo: {e}"))?;
            self.enigo = Some(instance);
        }
        Ok(self.enigo.as_mut().expect("enigo initialized"))
    }
}

impl MouseBackend for EnigoBackend {
    fn main_display(&mut self) -> Result<(i32, i32), String> {
        self.ensure_enigo()?
            .main_display()
            .map_err(|e| format!("Failed to query main display: {e}"))
    }

    fn move_mouse_abs(&mut self, x: i32, y: i32) -> Result<(), String> {
        self.ensure_enigo()?
            .move_mouse(x, y, Coordinate::Abs)
            .map_err(|e| format!("Failed to move mouse: {e}"))
    }

    fn button(&mut self, button: MouseButton, action: MouseAction) -> Result<(), String> {
        let enigo_button = match button {
            MouseButton::Left => Button::Left,
            MouseButton::Right => Button::Right,
        };
        let direction = match action {
            MouseAction::Down => Direction::Press,
            MouseAction::Up => Direction::Release,
            MouseAction::Click => Direction::Click,
        };
        self.ensure_enigo()?
            .button(enigo_button, direction)
            .map_err(|e| format!("Failed to send mouse button: {e}"))
    }
}

struct PointerController<B: MouseBackend> {
    backend: B,
    last_pos: Option<(i32, i32)>,
    held_left: bool,
    held_right: bool,
}

impl<B: MouseBackend> PointerController<B> {
    fn new(backend: B) -> Self {
        Self {
            backend,
            last_pos: None,
            held_left: false,
            held_right: false,
        }
    }

    fn is_held(&self, button: MouseButton) -> bool {
        match button {
            MouseButton::Left => self.held_left,
            MouseButton::Right => self.held_right,
        }
    }

    fn set_held(&mut self, button: MouseButton, held: bool) {
        match button {
            MouseButton::Left => self.held_left = held,
            MouseButton::Right => self.held_right = held,
        }
    }

    fn move_normalized(&mut self, x: f64, y: f64) -> Result<(), String> {
        let (width, height) = self.backend.main_display()?;
        let (px, py) = normalized_to_display_coords(x, y, width, height).ok_or_else(|| {
            format!("Invalid pointer coordinates ({x}, {y}) for display ({width}, {height})")
        })?;
        if self.last_pos == Some((px, py)) {
            return Ok(());
        }
        self.backend.move_mouse_abs(px, py)?;
        self.last_pos = Some((px, py));
        Ok(())
    }

    fn button(&mut self, button: MouseButton, action: MouseAction) -> Result<(), String> {
        match action {
            MouseAction::Down => {
                if self.is_held(button) {
                    return Ok(());
                }
                self.backend.button(button, MouseAction::Down)?;
                self.set_held(button, true);
            }
            MouseAction::Up => {
                self.backend.button(button, MouseAction::Up)?;
                self.set_held(button, false);
            }
            MouseAction::Click => {
                self.backend.button(button, MouseAction::Click)?;
                self.set_held(button, false);
            }
        }
        Ok(())
    }

    fn release_all_buttons(&mut self) {
        for button in [MouseButton::Left, MouseButton::Right] {
            if self.is_held(button) {
                let _ = self.backend.button(button, MouseAction::Up);
                self.set_held(button, false);
            }
        }
        self.last_pos = None;
    }
}

fn controller() -> &'static Mutex<PointerController<EnigoBackend>> {
    static CONTROLLER: OnceLock<Mutex<PointerController<EnigoBackend>>> = OnceLock::new();
    CONTROLLER.get_or_init(|| Mutex::new(PointerController::new(EnigoBackend::new())))
}

#[tauri::command]
pub fn pointer_move(x: f64, y: f64) -> Result<(), String> {
    let mut guard = controller()
        .lock()
        .map_err(|_| "Pointer state lock poisoned".to_string())?;
    guard.move_normalized(x, y)
}

#[tauri::command]
pub fn pointer_button(button: MouseButton, action: MouseAction) -> Result<(), String> {
    let mut guard = controller()
        .lock()
        .map_err(|_| "Pointer state lock poisoned".to_string())?;
    guard.button(button, action)
}

pub fn release_all_buttons() {
    if let Ok(mut guard) = controller().lock() {
        guard.release_all_buttons();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeMouseBackend {
        display: (i32, i32),
        moves: Vec<(i32, i32)>,
        buttons: Vec<(MouseButton, MouseAction)>,
    }

    impl FakeMouseBackend {
        fn new(width: i32, height: i32) -> Self {
            Self {
                display: (width, height),
                moves: Vec::new(),
                buttons: Vec::new(),
            }
        }
    }

    impl MouseBackend for FakeMouseBackend {
        fn main_display(&mut self) -> Result<(i32, i32), String> {
            Ok(self.display)
        }

        fn move_mouse_abs(&mut self, x: i32, y: i32) -> Result<(), String> {
            self.moves.push((x, y));
            Ok(())
        }

        fn button(&mut self, button: MouseButton, action: MouseAction) -> Result<(), String> {
            self.buttons.push((button, action));
            Ok(())
        }
    }

    #[test]
    fn clamp_normalized_bounds_and_non_finite() {
        assert_eq!(clamp_normalized(0.5), Some(0.5));
        assert_eq!(clamp_normalized(-0.25), Some(0.0));
        assert_eq!(clamp_normalized(1.75), Some(1.0));
        assert_eq!(clamp_normalized(f64::NAN), None);
        assert_eq!(clamp_normalized(f64::INFINITY), None);
        assert_eq!(clamp_normalized(f64::NEG_INFINITY), None);
    }

    #[test]
    fn normalized_to_display_coords_maps_and_clamps() {
        assert_eq!(normalized_to_display_coords(0.0, 0.0, 1920, 1080), Some((0, 0)));
        assert_eq!(
            normalized_to_display_coords(1.0, 1.0, 1920, 1080),
            Some((1919, 1079))
        );
        assert_eq!(
            normalized_to_display_coords(0.5, 0.5, 1920, 1080),
            Some((960, 540))
        );
        assert_eq!(
            normalized_to_display_coords(-0.5, 1.5, 1920, 1080),
            Some((0, 1079))
        );
        assert_eq!(normalized_to_display_coords(0.5, 0.5, 0, 1080), None);
        assert_eq!(normalized_to_display_coords(0.5, 0.5, 1920, -1), None);
        assert_eq!(normalized_to_display_coords(f64::NAN, 0.5, 1920, 1080), None);
    }

    #[test]
    fn normalized_to_display_coords_edge_cases() {
        // All four corners on a Retina logical display size map to [0..=size-1].
        assert_eq!(normalized_to_display_coords(0.0, 0.0, 1728, 1117), Some((0, 0)));
        assert_eq!(normalized_to_display_coords(1.0, 0.0, 1728, 1117), Some((1727, 0)));
        assert_eq!(normalized_to_display_coords(0.0, 1.0, 1728, 1117), Some((0, 1116)));
        assert_eq!(normalized_to_display_coords(1.0, 1.0, 1728, 1117), Some((1727, 1116)));

        // 1x1 display maps any valid normalized coord to (0, 0).
        assert_eq!(normalized_to_display_coords(1.0, 1.0, 1, 1), Some((0, 0)));
        assert_eq!(normalized_to_display_coords(0.0, 0.0, 1, 1), Some((0, 0)));

        // Out-of-range and non-finite edge cases.
        assert_eq!(normalized_to_display_coords(1.0001, -0.0001, 1728, 1117), Some((1727, 0)));
        assert_eq!(normalized_to_display_coords(0.5, 0.5, -1, 1080), None);
        assert_eq!(normalized_to_display_coords(0.5, f64::INFINITY, 1728, 1117), None);
    }

    #[test]
    fn pointer_controller_skips_redundant_moves() {
        let mut ctrl = PointerController::new(FakeMouseBackend::new(1920, 1080));
        ctrl.move_normalized(0.5, 0.5).unwrap();
        ctrl.move_normalized(0.50001, 0.50001).unwrap();
        ctrl.move_normalized(0.25, 0.25).unwrap();

        assert_eq!(ctrl.backend.moves, vec![(960, 540), (480, 270)]);
    }

    #[test]
    fn pointer_controller_tracks_held_buttons_and_releases_all() {
        let mut ctrl = PointerController::new(FakeMouseBackend::new(1920, 1080));
        ctrl.move_normalized(0.5, 0.5).unwrap();

        ctrl.button(MouseButton::Left, MouseAction::Down).unwrap();
        ctrl.button(MouseButton::Left, MouseAction::Down).unwrap();
        ctrl.button(MouseButton::Right, MouseAction::Down).unwrap();

        assert!(ctrl.is_held(MouseButton::Left));
        assert!(ctrl.is_held(MouseButton::Right));
        assert_eq!(
            ctrl.backend.buttons,
            vec![
                (MouseButton::Left, MouseAction::Down),
                (MouseButton::Right, MouseAction::Down),
            ]
        );

        ctrl.release_all_buttons();
        assert!(!ctrl.is_held(MouseButton::Left));
        assert!(!ctrl.is_held(MouseButton::Right));
        assert_eq!(
            ctrl.backend.buttons,
            vec![
                (MouseButton::Left, MouseAction::Down),
                (MouseButton::Right, MouseAction::Down),
                (MouseButton::Left, MouseAction::Up),
                (MouseButton::Right, MouseAction::Up),
            ]
        );

        // Calling release_all_buttons again is a no-op.
        ctrl.release_all_buttons();
        assert_eq!(ctrl.backend.buttons.len(), 4);

        // last_pos was cleared on release_all_buttons, so moving to same coords sends move again.
        ctrl.move_normalized(0.5, 0.5).unwrap();
        assert_eq!(ctrl.backend.moves, vec![(960, 540), (960, 540)]);
    }

    #[test]
    fn pointer_controller_up_and_click_clear_held_state() {
        let mut ctrl = PointerController::new(FakeMouseBackend::new(1920, 1080));
        ctrl.button(MouseButton::Left, MouseAction::Down).unwrap();
        assert!(ctrl.is_held(MouseButton::Left));

        ctrl.button(MouseButton::Left, MouseAction::Up).unwrap();
        assert!(!ctrl.is_held(MouseButton::Left));

        ctrl.button(MouseButton::Right, MouseAction::Click).unwrap();
        assert!(!ctrl.is_held(MouseButton::Right));

        assert_eq!(
            ctrl.backend.buttons,
            vec![
                (MouseButton::Left, MouseAction::Down),
                (MouseButton::Left, MouseAction::Up),
                (MouseButton::Right, MouseAction::Click),
            ]
        );
    }
}
