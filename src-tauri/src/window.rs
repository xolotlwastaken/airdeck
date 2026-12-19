//! HUD overlay window configuration, click-through command, and settings window toggling.

use tauri::{AppHandle, Manager, WindowEvent};

pub const HUD_WINDOW_LABEL: &str = "hud";
pub const SETTINGS_WINDOW_LABEL: &str = "settings";

/// Configures the transparent HUD window: click-through, visible across all workspaces,
/// floats above full-screen apps on macOS, and never steals focus.
pub fn configure_hud_window(app: &AppHandle) -> Result<(), String> {
    let hud = app
        .get_webview_window(HUD_WINDOW_LABEL)
        .ok_or_else(|| format!("Window '{HUD_WINDOW_LABEL}' not found"))?;

    hud.set_ignore_cursor_events(true)
        .map_err(|e| format!("Failed to set HUD ignore cursor events: {e}"))?;
    hud.set_visible_on_all_workspaces(true)
        .map_err(|e| format!("Failed to set HUD visible on all workspaces: {e}"))?;
    hud.set_always_on_top(true)
        .map_err(|e| format!("Failed to set HUD always on top: {e}"))?;
    hud.set_focusable(false)
        .map_err(|e| format!("Failed to set HUD non-focusable: {e}"))?;

    #[cfg(target_os = "macos")]
    configure_macos_hud_nswindow(&hud)?;

    Ok(())
}

#[cfg(target_os = "macos")]
fn configure_macos_hud_nswindow(hud: &tauri::WebviewWindow) -> Result<(), String> {
    use std::sync::Once;
    use objc2::msg_send;
    use objc2_app_kit::{NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior};

    static LOGGED_HUD_FRAME: Once = Once::new();

    let ns_window_ptr = hud
        .ns_window()
        .map_err(|e| format!("Failed to access HUD NSWindow: {e}"))?;
    if ns_window_ptr.is_null() {
        return Err("HUD NSWindow pointer was null".into());
    }

    // SAFETY: Tauri returns a valid NSWindow* for an existing WebviewWindow on macOS,
    // and this function is called on the main thread.
    unsafe {
        let ns_window = &*(ns_window_ptr as *const NSWindow);
        let behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle;
        ns_window.setCollectionBehavior(behavior);
        ns_window.setLevel(NSScreenSaverWindowLevel);
        ns_window.setHidesOnDeactivate(false);

        if let Some(screen_rect) = main_screen_full_frame() {
            let current_cg: CGRect = msg_send![ns_window, frame];
            let current_rect = HudRect::from(current_cg);
            if !frames_match(current_rect, screen_rect) {
                let target_cg = CGRect::from(screen_rect);
                let _: () = msg_send![ns_window, setFrame: target_cg, display: true];
            }
            let actual_cg: CGRect = msg_send![ns_window, frame];
            let actual_rect = HudRect::from(actual_cg);
            LOGGED_HUD_FRAME.call_once(|| {
                eprintln!("{}", format_hud_frame_diag(actual_rect, screen_rect));
            });
        }
    }

    Ok(())
}

/// Checks if the HUD window frame drifted from the main screen's full frame and re-applies
/// HUD configuration (frame, click-through, level, collection behavior) when needed.
#[cfg(target_os = "macos")]
fn sync_hud_window_frame(app: &AppHandle) -> Result<(), String> {
    use objc2::msg_send;
    use objc2_app_kit::NSWindow;

    let Some(screen_rect) = main_screen_full_frame() else {
        return Ok(());
    };
    let Some(hud) = app.get_webview_window(HUD_WINDOW_LABEL) else {
        return Ok(());
    };
    let ns_window_ptr = hud
        .ns_window()
        .map_err(|e| format!("Failed to access HUD NSWindow: {e}"))?;
    if ns_window_ptr.is_null() {
        return Ok(());
    }

    // SAFETY: Tauri returns a valid NSWindow* for an existing WebviewWindow on macOS,
    // and sync_hud_window_frame is dispatched on the main thread.
    let current_rect = unsafe {
        let ns_window = &*(ns_window_ptr as *const NSWindow);
        let cg: CGRect = msg_send![ns_window, frame];
        HudRect::from(cg)
    };

    if !frames_match(current_rect, screen_rect) {
        configure_hud_window(app)?;
    }

    Ok(())
}

/// Spawns a lightweight background check (every 5s) that dispatches to the main thread
/// to re-apply the HUD full-screen frame if display parameters change.
pub fn spawn_hud_frame_watcher(app: AppHandle) {
    #[cfg(target_os = "macos")]
    {
        const HUD_FRAME_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);
        let _ = std::thread::Builder::new()
            .name("airdeck-hud-frame-watcher".into())
            .spawn(move || loop {
                std::thread::sleep(HUD_FRAME_POLL_INTERVAL);
                let handle = app.clone();
                if app
                    .run_on_main_thread(move || {
                        let _ = sync_hud_window_frame(&handle);
                    })
                    .is_err()
                {
                    break;
                }
            });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Keeps the settings window alive when closed so tray "Settings" can re-open it cleanly.
pub fn configure_settings_window(app: &AppHandle) {
    if let Some(settings) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        let win = settings.clone();
        settings.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = win.hide();
            }
        });
    }
}

/// Shows & focuses the settings window if hidden, or hides it if currently visible.
pub fn toggle_settings_window(app: &AppHandle) -> Result<(), String> {
    let settings = app
        .get_webview_window(SETTINGS_WINDOW_LABEL)
        .ok_or_else(|| format!("Window '{SETTINGS_WINDOW_LABEL}' not found"))?;

    let visible = settings
        .is_visible()
        .map_err(|e| format!("Failed to query settings visibility: {e}"))?;

    if visible {
        settings
            .hide()
            .map_err(|e| format!("Failed to hide settings window: {e}"))?;
    } else {
        settings
            .show()
            .map_err(|e| format!("Failed to show settings window: {e}"))?;
        let _ = settings.unminimize();
        settings
            .set_focus()
            .map_err(|e| format!("Failed to focus settings window: {e}"))?;
    }

    Ok(())
}

#[tauri::command]
pub fn set_hud_passthrough(app: AppHandle, passthrough: bool) -> Result<(), String> {
    let hud = app
        .get_webview_window(HUD_WINDOW_LABEL)
        .ok_or_else(|| format!("Window '{HUD_WINDOW_LABEL}' not found"))?;
    hud.set_ignore_cursor_events(passthrough)
        .map_err(|e| format!("Failed to update HUD passthrough: {e}"))
}

#[derive(Copy, Clone, Debug, PartialEq)]
struct HudRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Copy, Clone, Debug)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Copy, Clone, Debug)]
struct CGSize {
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Copy, Clone, Debug)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

#[cfg(target_os = "macos")]
// SAFETY: `CGPoint` is `#[repr(C)] { f64, f64 }` matching macOS CoreGraphics/AppKit ABI.
unsafe impl objc2::Encode for CGPoint {
    const ENCODING: objc2::Encoding =
        objc2::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

#[cfg(target_os = "macos")]
// SAFETY: `CGSize` is `#[repr(C)] { f64, f64 }` matching macOS CoreGraphics/AppKit ABI.
unsafe impl objc2::Encode for CGSize {
    const ENCODING: objc2::Encoding =
        objc2::Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}

#[cfg(target_os = "macos")]
// SAFETY: `CGRect` is `#[repr(C)] { CGPoint, CGSize }` matching macOS `NSRect`/`CGRect` ABI.
unsafe impl objc2::Encode for CGRect {
    const ENCODING: objc2::Encoding =
        objc2::Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
}

#[cfg(target_os = "macos")]
impl From<CGRect> for HudRect {
    fn from(r: CGRect) -> Self {
        Self {
            x: r.origin.x,
            y: r.origin.y,
            width: r.size.width,
            height: r.size.height,
        }
    }
}

#[cfg(target_os = "macos")]
impl From<HudRect> for CGRect {
    fn from(r: HudRect) -> Self {
        Self {
            origin: CGPoint { x: r.x, y: r.y },
            size: CGSize {
                width: r.width,
                height: r.height,
            },
        }
    }
}

#[cfg(target_os = "macos")]
fn main_screen_full_frame() -> Option<HudRect> {
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::{AnyClass, AnyObject};

    autoreleasepool(|_| {
        let cls = AnyClass::get(c"NSScreen")?;
        // SAFETY: `+mainScreen` returns an autoreleased NSScreen* or nil.
        let mut screen: *mut AnyObject = unsafe { msg_send![cls, mainScreen] };
        if screen.is_null() {
            // Fallback to primary screen (`screens[0]`) if no window is active.
            let screens: *mut AnyObject = unsafe { msg_send![cls, screens] };
            if !screens.is_null() {
                let count: usize = unsafe { msg_send![screens, count] };
                if count > 0 {
                    screen = unsafe { msg_send![screens, objectAtIndex: 0usize] };
                }
            }
        }
        if screen.is_null() {
            return None;
        }
        // SAFETY: `screen` is a valid NSScreen*.
        let frame: CGRect = unsafe { msg_send![screen, frame] };
        let rect = HudRect::from(frame);
        if is_valid_screen_frame(rect) {
            Some(rect)
        } else {
            None
        }
    })
}

#[cfg(any(target_os = "macos", test))]
fn is_valid_screen_frame(rect: HudRect) -> bool {
    rect.x.is_finite()
        && rect.y.is_finite()
        && rect.width.is_finite()
        && rect.height.is_finite()
        && rect.width > 0.0
        && rect.height > 0.0
}

#[cfg(any(target_os = "macos", test))]
fn frames_match(a: HudRect, b: HudRect) -> bool {
    const EPSILON: f64 = 0.5;
    (a.x - b.x).abs() <= EPSILON
        && (a.y - b.y).abs() <= EPSILON
        && (a.width - b.width).abs() <= EPSILON
        && (a.height - b.height).abs() <= EPSILON
}

#[cfg(any(target_os = "macos", test))]
fn format_hud_frame_diag(actual: HudRect, screen: HudRect) -> String {
    format!(
        "[airdeck-diag] hud frame set to {}x{} at ({},{}) screen={}x{}",
        actual.width.round() as i32,
        actual.height.round() as i32,
        actual.x.round() as i32,
        actual.y.round() as i32,
        screen.width.round() as i32,
        screen.height.round() as i32,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screen_frame_validation_rejects_non_positive_or_non_finite() {
        assert!(is_valid_screen_frame(HudRect {
            x: 0.0,
            y: 0.0,
            width: 1728.0,
            height: 1117.0,
        }));
        assert!(!is_valid_screen_frame(HudRect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 1117.0,
        }));
        assert!(!is_valid_screen_frame(HudRect {
            x: 0.0,
            y: 0.0,
            width: 1728.0,
            height: -10.0,
        }));
        assert!(!is_valid_screen_frame(HudRect {
            x: f64::NAN,
            y: 0.0,
            width: 1728.0,
            height: 1117.0,
        }));
        assert!(!is_valid_screen_frame(HudRect {
            x: 0.0,
            y: 0.0,
            width: f64::INFINITY,
            height: 1117.0,
        }));
    }

    #[test]
    fn frames_match_within_tolerance_and_detects_drift() {
        let screen = HudRect {
            x: 0.0,
            y: 0.0,
            width: 1728.0,
            height: 1117.0,
        };
        assert!(frames_match(screen, screen));
        assert!(frames_match(
            HudRect {
                x: 0.1,
                y: 0.2,
                width: 1728.0,
                height: 1117.0,
            },
            screen
        ));
        assert!(!frames_match(
            HudRect {
                x: 0.0,
                y: 0.0,
                width: 1728.0,
                height: 1080.0,
            },
            screen
        ));
        assert!(!frames_match(
            HudRect {
                x: 0.0,
                y: 38.0,
                width: 1728.0,
                height: 1042.0,
            },
            screen
        ));
    }

    #[test]
    fn format_hud_frame_diag_matches_expected_format() {
        let actual = HudRect {
            x: 0.0,
            y: 0.0,
            width: 1728.0,
            height: 1117.0,
        };
        let screen = HudRect {
            x: 0.0,
            y: 0.0,
            width: 1728.0,
            height: 1117.0,
        };
        assert_eq!(
            format_hud_frame_diag(actual, screen),
            "[airdeck-diag] hud frame set to 1728x1117 at (0,0) screen=1728x1117"
        );
    }
}
