//! AirDeck IPC contract. Agent 2 implements bodies in sibling modules; signatures here are frozen.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ActionId {
    PlayPause,
    NextSlide,
    PrevSlide,
    SkipForward10,
    SkipBack10,
    MicToggle,
    SetVolume,
    Scroll,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ProfileId {
    Presenter,
    Media,
    Reading,
    Default,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PermState {
    Granted,
    Denied,
    Undetermined,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PermissionStatus {
    pub camera: PermState,
    pub accessibility: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ActiveApp {
    pub name: String,
    pub bundle_id: String,
    pub profile: ProfileId,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MouseButton { Left, Right }

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MouseAction { Down, Up, Click }

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum PermissionKind {
    Camera,
    Accessibility,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct NormRect { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WindowInfo { pub id: String, pub app: String, pub title: String, pub bundle_id: Option<String>, pub frontmost: bool, pub bounds: Option<NormRect>, #[serde(default)] pub minimized: bool }

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SnapZone { Left, Right, Top, Bottom, TopLeft, TopRight, BottomLeft, BottomRight, Maximize, Center }

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AppMode { Off, Idle, Normal, Window, Cursor }

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WindowActionKind { Close, Minimize, Maximize }

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DesktopDirection { Left, Right }

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MissionKind { All, App }

/* Frozen command signatures (registered in lib.rs via generate_handler!):

#[tauri::command] fn execute_action(action: ActionId, amount: Option<f64>) -> Result<(), String>;
#[tauri::command] fn set_volume(level: f64 /*0..1*/) -> Result<f64, String>;   // returns applied level
#[tauri::command] fn toggle_mic_mute() -> Result<bool, String>;               // returns muted
#[tauri::command] fn get_active_app() -> Result<ActiveApp, String>;
#[tauri::command] fn set_hud_passthrough(app: tauri::AppHandle, passthrough: bool) -> Result<(), String>;
#[tauri::command] fn get_permission_status() -> Result<PermissionStatus, String>;
#[tauri::command] fn open_permission_settings(kind: PermissionKind) -> Result<(), String>;

#[tauri::command] fn pointer_move(x: f64, y: f64) -> Result<(), String>;   // normalized 0..1 of main display; sets absolute cursor position
#[tauri::command] fn pointer_button(button: MouseButton, action: MouseAction) -> Result<(), String>;
Window Mode commands (frozen; serde camelCase for struct fields):
#[tauri::command] fn list_windows() -> Result<Vec<WindowInfo>, String>;        // visible windows of regular apps frontmost first, THEN minimised windows (minimized=true, bounds None); total cap 9, visible windows take priority
#[tauri::command] fn focus_window(id: String) -> Result<(), String>;           // raise app + window; if the window is minimised, restore it first (AXMinimized=false)
#[tauri::command] fn close_window() -> Result<(), String>;                     // MINIMISES the frontmost window (Cmd+M); name kept for compatibility
#[tauri::command] fn new_window() -> Result<(), String>;                       // Cmd+N in frontmost app
#[tauri::command] fn begin_window_drag(id: Option<String>) -> Result<(), String>; // id = exact window to move (pid+title resolution as focus_window); None = topmost visible window in z-order; caches its AX position/size + display bounds; move/end act ONLY on that window
#[tauri::command] fn move_window_by(dx: f64, dy: f64) -> Result<(), String>;   // offset from drag start, normalized to display size; coalesce to <=30Hz
#[tauri::command] fn end_window_drag(snap: Option<SnapZone>) -> Result<(), String>; // apply snap (left/right half, maximize, center) or leave dropped
#[tauri::command] fn launch_app(name: String) -> Result<(), String>;           // `open -a`, name validated (no path chars)
#[tauri::command] fn window_action(action: WindowActionKind) -> Result<(), String>; // on the FRONTMOST window of the frontmost app: close = press its close button, minimize = minimise it, maximize = fill the visible screen area (not full screen)
#[tauri::command] fn get_app_mode() -> AppMode;                                  // Off if paused, else Window / Cursor / Normal from the existing flags
#[tauri::command] fn set_app_mode(mode: AppMode) -> Result<(), String>;        // see docs/STATE_MACHINE.md v14; emits airdeck://app-mode {mode}
#[tauri::command] fn switch_desktop(direction: DesktopDirection) -> Result<(), String>; // Control+Left/Right arrow (System Events key code 123/124 using control down) = previous/next Space
#[tauri::command] fn mission_control(kind: MissionKind) -> Result<(), String>; // Ctrl+Up (all) / Ctrl+Down (app expose)
#[tauri::command] fn get_window_mode() -> Result<bool, String>;
#[tauri::command] fn set_window_mode(on: bool) -> Result<(), String>;          // emits airdeck://window-mode {window: bool}; turning ON turns pointer mode OFF
Global shortcut Cmd/Ctrl+Shift+W toggles window mode (tray item 'Window Mode: On/Off').
Global shortcut Cmd/Ctrl+Shift+M toggles pointer mode and emits airdeck://mode {pointer: bool}; tray has a matching item.

Backend -> frontend events (see src/contracts/gestures.ts EVENTS):
  airdeck://profile  {profile, app}      every 1s poll, only on change
  airdeck://tracking {paused: bool}      Cmd/Ctrl+Shift+G global shortcut
*/
