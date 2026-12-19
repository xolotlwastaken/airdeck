//! macOS Window Mode backend: window listing, focusing, dragging, snapping, app launching, and Mission Control.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::contracts::{
    DesktopDirection, MissionKind, NormRect, SnapZone, WindowActionKind, WindowInfo,
};

pub const MAX_WINDOWS: usize = 9;
pub const MIN_WINDOW_WIDTH: f64 = 80.0;
pub const MIN_WINDOW_HEIGHT: f64 = 60.0;
pub const MAX_APP_NAME_LEN: usize = 40;
pub const DEFAULT_MENU_BAR_HEIGHT: i32 = 25;
pub const DRAG_MIN_INTERVAL: Duration = Duration::from_millis(34); // <= 30 Hz
pub const VISIBLE_BOUNDS_TTL: Duration = Duration::from_secs(30);
pub const MINIMIZED_WINDOWS_TTL: Duration = Duration::from_secs(3);

/// Generic TTL cache for pure-logic unit testing and display bounds caching.
#[derive(Debug, Clone)]
pub struct TtlCache<T> {
    value: Option<T>,
    fetched_at: Option<Instant>,
    ttl: Duration,
}

impl<T: Clone> TtlCache<T> {
    pub fn new(ttl: Duration) -> Self {
        Self {
            value: None,
            fetched_at: None,
            ttl,
        }
    }

    pub fn get_fresh(&self, now: Instant) -> Option<T> {
        let fetched_at = self.fetched_at?;
        if now.saturating_duration_since(fetched_at) < self.ttl {
            self.value.clone()
        } else {
            None
        }
    }

    /// Drops the cached value so the next lookup queries fresh data.
    pub fn invalidate(&mut self) {
        self.value = None;
    }

    pub fn set(&mut self, value: T, now: Instant) {
        self.value = Some(value);
        self.fetched_at = Some(now);
    }
}

const FIELD_SEP: char = '\x1f';
const RECORD_SEP: char = '\x1e';

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedWindowId {
    pub pid: u32,
    pub index: usize,
    pub title_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DragTargetSpec {
    pub pid: u32,
    pub expected_title: Option<String>,
    pub title_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DragTarget {
    pub pid: u32,
    pub title: String,
    pub title_hash: String,
    pub ax_index: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DisplayBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub menu_bar_height: i32,
}

fn fnv1a_32(input: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in input.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// Returns `true` if `title`'s FNV-1a 32-bit hex digest matches `expected_hash` (case-insensitive).
pub fn title_matches_hash(title: &str, expected_hash: &str) -> bool {
    let actual = format!("{:08x}", fnv1a_32(title));
    actual.eq_ignore_ascii_case(expected_hash)
}

/// Resolves the 0-based AX window index by exact cached title, then title hash, else first window (`0`).
pub fn find_matching_window_index(
    titles: &[&str],
    expected_title: Option<&str>,
    expected_hash: &str,
) -> Option<usize> {
    if titles.is_empty() {
        return None;
    }
    if let Some(target) = expected_title
        && let Some(idx) = titles.iter().position(|t| *t == target)
    {
        return Some(idx);
    }
    if let Some(idx) = titles
        .iter()
        .position(|t| title_matches_hash(t, expected_hash))
    {
        return Some(idx);
    }
    Some(0)
}

/// Resolves the 0-based AX window index for an active drag target using title, hash, or 1-based AX index fallback.
pub fn find_target_window_index(
    titles: &[&str],
    expected_title: Option<&str>,
    expected_hash: &str,
    fallback_index_1based: Option<usize>,
) -> Option<usize> {
    if titles.is_empty() {
        return None;
    }
    let valid_fallback = fallback_index_1based
        .filter(|&idx| idx >= 1 && idx <= titles.len())
        .map(|idx| idx - 1);

    match expected_title {
        Some("") => {
            if let Some(fb) = valid_fallback
                && titles[fb].is_empty()
            {
                return Some(fb);
            }
            if let Some(idx) = titles.iter().position(|t| t.is_empty()) {
                return Some(idx);
            }
            valid_fallback.or(Some(0))
        }
        Some(target) => {
            if let Some(idx) = titles.iter().position(|t| *t == target) {
                return Some(idx);
            }
            if let Some(idx) = titles
                .iter()
                .position(|t| title_matches_hash(t, expected_hash))
            {
                return Some(idx);
            }
            valid_fallback.or(Some(0))
        }
        None => {
            if let Some(idx) = titles
                .iter()
                .position(|t| title_matches_hash(t, expected_hash))
            {
                return Some(idx);
            }
            valid_fallback.or(Some(0))
        }
    }
}

/// Candidate AX window metadata used to resolve the target window without spawning scripts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AxWindowCandidate {
    pub title: String,
    pub bounds: Option<Rect>,
}

/// Resolves the best 0-based AX window index using title, hash, CoreGraphics bounds, and optional 1-based fallback index.
///
/// Handles the common macOS case where `CGWindowListCopyWindowInfo` yields an empty `kCGWindowName`
/// (e.g. without Screen Recording permission) while `AXTitle` is populated, by falling back to
/// `expected_bounds` matching before falling back to index `0`.
pub fn find_best_ax_window_index(
    candidates: &[AxWindowCandidate],
    expected_title: Option<&str>,
    expected_hash: &str,
    expected_bounds: Option<Rect>,
    fallback_index_1based: Option<usize>,
) -> Option<usize> {
    if candidates.is_empty() {
        return None;
    }
    let valid_fallback = fallback_index_1based
        .filter(|&idx| idx >= 1 && idx <= candidates.len())
        .map(|idx| idx - 1);

    if let Some(target) = expected_title
        && !target.is_empty()
        && let Some(idx) = candidates.iter().position(|c| c.title == target)
    {
        return Some(idx);
    }

    if !title_matches_hash("", expected_hash)
        && let Some(idx) = candidates
            .iter()
            .position(|c| !c.title.is_empty() && title_matches_hash(&c.title, expected_hash))
    {
        return Some(idx);
    }

    if let Some(exp) = expected_bounds {
        let best = candidates
            .iter()
            .enumerate()
            .filter_map(|(idx, c)| {
                let b = c.bounds?;
                let dist = (b.x - exp.x).abs()
                    + (b.y - exp.y).abs()
                    + (b.width - exp.width).abs()
                    + (b.height - exp.height).abs();
                (dist <= 80).then_some((idx, dist))
            })
            .min_by_key(|&(_, dist)| dist);
        if let Some((idx, _)) = best {
            return Some(idx);
        }
    }

    if expected_title == Some("") {
        if let Some(fb) = valid_fallback
            && candidates[fb].title.is_empty()
        {
            return Some(fb);
        }
        if let Some(idx) = candidates.iter().position(|c| c.title.is_empty()) {
            return Some(idx);
        }
    }

    valid_fallback.or(Some(0))
}

/// Builds a `DragTargetSpec` from an explicit window ID (with optional cached title) or the topmost visible window.
pub fn resolve_drag_target_spec(
    id: Option<&str>,
    cached_title: Option<&str>,
    topmost: Option<&WindowInfo>,
) -> Result<DragTargetSpec, String> {
    if let Some(id_str) = id {
        let parsed = parse_window_id(id_str)?;
        return Ok(DragTargetSpec {
            pid: parsed.pid,
            expected_title: cached_title.map(str::to_string),
            title_hash: parsed.title_hash,
        });
    }

    let top = topmost
        .filter(|w| !w.minimized)
        .ok_or_else(|| "No visible non-AirDeck window available to drag".to_string())?;
    let parsed = parse_window_id(&top.id)?;
    Ok(DragTargetSpec {
        pid: parsed.pid,
        expected_title: Some(top.title.clone()),
        title_hash: parsed.title_hash,
    })
}

/// Formats a stable window ID as `"<pid>:<index>:<title-hash>"`.
pub fn format_window_id(pid: u32, index: usize, title: &str) -> String {
    format!("{pid}:{index}:{:08x}", fnv1a_32(title))
}

/// Parses `"<pid>:<index>:<title-hash>"`, rejecting malformed IDs.
pub fn parse_window_id(id: &str) -> Result<ParsedWindowId, String> {
    let mut parts = id.split(':');
    let pid_str = parts
        .next()
        .ok_or_else(|| "Window ID missing pid".to_string())?;
    let idx_str = parts
        .next()
        .ok_or_else(|| "Window ID missing index".to_string())?;
    let hash_str = parts
        .next()
        .ok_or_else(|| "Window ID missing title hash".to_string())?;
    if parts.next().is_some() {
        return Err("Window ID has too many segments".to_string());
    }

    let pid: u32 = pid_str
        .parse()
        .map_err(|_| "Window ID has invalid pid".to_string())?;
    if pid == 0 {
        return Err("Window ID pid must be positive".to_string());
    }

    let index: usize = idx_str
        .parse()
        .map_err(|_| "Window ID has invalid index".to_string())?;
    if index == 0 {
        return Err("Window ID index must be >= 1".to_string());
    }

    if hash_str.is_empty() || !hash_str.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Window ID has invalid title hash".to_string());
    }

    Ok(ParsedWindowId {
        pid,
        index,
        title_hash: hash_str.to_string(),
    })
}

/// Escapes a string for safe embedding inside an AppleScript double-quoted literal.
pub fn escape_applescript_string(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\r' | '\n' => out.push(' '),
            _ => out.push(ch),
        }
    }
    out
}

/// Strictly validates an app name for `open -a`: letters, digits, space, dot, dash only, <= 40 chars.
pub fn validate_app_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("App name cannot be empty".to_string());
    }
    if name.chars().count() > MAX_APP_NAME_LEN {
        return Err(format!("App name exceeds {MAX_APP_NAME_LEN} characters"));
    }
    if name.starts_with('-') || name == "." || name == ".." {
        return Err("App name cannot start with '-' or be '.' / '..'".to_string());
    }
    if !name
        .chars()
        .all(|c| c.is_alphanumeric() || c == ' ' || c == '.' || c == '-')
    {
        return Err("App name contains disallowed characters".to_string());
    }
    Ok(())
}

/// Computes `start + offset * display_size` for window dragging.
pub fn compute_drag_position(
    start: (i32, i32),
    display_size: (i32, i32),
    dx: f64,
    dy: f64,
) -> Result<(i32, i32), String> {
    if !dx.is_finite() || !dy.is_finite() {
        return Err("Drag offset must be finite".to_string());
    }
    if display_size.0 <= 0 || display_size.1 <= 0 {
        return Err("Display dimensions must be positive".to_string());
    }
    let nx = start.0 + (dx * f64::from(display_size.0)).round() as i32;
    let ny = start.1 + (dy * f64::from(display_size.1)).round() as i32;
    Ok((nx, ny))
}

/// Computes the target window rectangle for a `SnapZone` within `bounds` (excluding the menu bar).
pub fn compute_snap_rect(
    zone: SnapZone,
    bounds: DisplayBounds,
    current_size: (i32, i32),
) -> Rect {
    let ux = bounds.x;
    let uy = bounds.y + bounds.menu_bar_height;
    let uw = bounds.width.max(1);
    let uh = (bounds.height - bounds.menu_bar_height).max(1);

    let left_w = uw / 2;
    let right_w = uw - left_w;
    let top_h = uh / 2;
    let bottom_h = uh - top_h;

    match zone {
        SnapZone::Left => Rect {
            x: ux,
            y: uy,
            width: left_w,
            height: uh,
        },
        SnapZone::Right => Rect {
            x: ux + left_w,
            y: uy,
            width: right_w,
            height: uh,
        },
        SnapZone::Top => Rect {
            x: ux,
            y: uy,
            width: uw,
            height: top_h,
        },
        SnapZone::Bottom => Rect {
            x: ux,
            y: uy + top_h,
            width: uw,
            height: bottom_h,
        },
        SnapZone::TopLeft => Rect {
            x: ux,
            y: uy,
            width: left_w,
            height: top_h,
        },
        SnapZone::TopRight => Rect {
            x: ux + left_w,
            y: uy,
            width: right_w,
            height: top_h,
        },
        SnapZone::BottomLeft => Rect {
            x: ux,
            y: uy + top_h,
            width: left_w,
            height: bottom_h,
        },
        SnapZone::BottomRight => Rect {
            x: ux + left_w,
            y: uy + top_h,
            width: right_w,
            height: bottom_h,
        },
        SnapZone::Maximize => Rect {
            x: ux,
            y: uy,
            width: uw,
            height: uh,
        },
        SnapZone::Center => {
            let w = current_size.0.clamp(1, uw);
            let h = current_size.1.clamp(1, uh);
            Rect {
                x: ux + (uw - w) / 2,
                y: uy + (uh - h) / 2,
                width: w,
                height: h,
            }
        }
    }
}

/// Computes the target rectangle for maximizing a window within `bounds`.
pub fn compute_maximize_rect(bounds: DisplayBounds) -> Rect {
    compute_snap_rect(SnapZone::Maximize, bounds, (0, 0))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowActionOp {
    PressButton {
        button_attr: &'static str,
        action_name: &'static str,
    },
    SetBoolAttr {
        attr: &'static str,
        value: bool,
    },
    SetMaximizeRect {
        pos_attr: &'static str,
        size_attr: &'static str,
        zone: SnapZone,
    },
}

pub fn window_action_kind_label(action: WindowActionKind) -> &'static str {
    match action {
        WindowActionKind::Close => "close",
        WindowActionKind::Minimize => "minimize",
        WindowActionKind::Maximize => "maximize",
    }
}

pub fn window_action_op(action: WindowActionKind) -> WindowActionOp {
    match action {
        WindowActionKind::Close => WindowActionOp::PressButton {
            button_attr: "AXCloseButton",
            action_name: "AXPress",
        },
        WindowActionKind::Minimize => WindowActionOp::SetBoolAttr {
            attr: "AXMinimized",
            value: true,
        },
        WindowActionKind::Maximize => WindowActionOp::SetMaximizeRect {
            pos_attr: "AXPosition",
            size_attr: "AXSize",
            zone: SnapZone::Maximize,
        },
    }
}

pub fn check_window_action_target_pid(
    target_pid: i32,
    own_pid: u32,
    app_title: &str,
) -> Result<u32, String> {
    let pid_u32 = u32::try_from(target_pid)
        .map_err(|_| format!("Invalid focused application pid: {target_pid}"))?;
    if pid_u32 == 0 {
        return Err("Focused application has invalid pid 0".to_string());
    }
    if is_airdeck_window(pid_u32, app_title, "", Some(own_pid)) {
        return Err("Refusing window_action on AirDeck's own window".to_string());
    }
    Ok(pid_u32)
}

/// Converts AppKit `NSScreen.visibleFrame` (bottom-left origin, points) to AX top-left `DisplayBounds`.
pub fn appkit_visible_frame_to_display_bounds(
    vis_x: f64,
    vis_y: f64,
    vis_w: f64,
    vis_h: f64,
    primary_screen_height: f64,
) -> Option<DisplayBounds> {
    if !vis_x.is_finite()
        || !vis_y.is_finite()
        || !vis_w.is_finite()
        || !vis_h.is_finite()
        || !primary_screen_height.is_finite()
        || vis_w <= 0.0
        || vis_h <= 0.0
        || primary_screen_height <= 0.0
    {
        return None;
    }
    Some(DisplayBounds {
        x: vis_x.round() as i32,
        y: (primary_screen_height - (vis_y + vis_h)).round() as i32,
        width: vis_w.round() as i32,
        height: vis_h.round() as i32,
        menu_bar_height: 0,
    })
}

/// Returns the AppleScript command to switch macOS Spaces left or right via System Events.
pub fn desktop_switch_applescript(direction: DesktopDirection) -> &'static str {
    match direction {
        DesktopDirection::Left => {
            r#"tell application "System Events" to key code 123 using control down"#
        }
        DesktopDirection::Right => {
            r#"tell application "System Events" to key code 124 using control down"#
        }
    }
}

/// Normalizes pixel/point window coordinates to `[0.0, 1.0]` relative to `display_size`, clamping to bounds.
pub fn normalize_window_bounds(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    display_size: (i32, i32),
) -> Option<NormRect> {
    if display_size.0 <= 0 || display_size.1 <= 0 {
        return None;
    }
    if !x.is_finite() || !y.is_finite() || !w.is_finite() || !h.is_finite() || w <= 0.0 || h <= 0.0 {
        return None;
    }
    let dw = f64::from(display_size.0);
    let dh = f64::from(display_size.1);
    Some(NormRect {
        x: (x / dw).clamp(0.0, 1.0),
        y: (y / dh).clamp(0.0, 1.0),
        w: (w / dw).clamp(0.0, 1.0),
        h: (h / dh).clamp(0.0, 1.0),
    })
}

/// Classifies `osascript` stderr into actionable messages for Automation/Accessibility denials.
pub fn classify_osascript_error(stderr: &str) -> String {
    let trimmed = stderr.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("-1743") || lower.contains("not authorized to send apple events") {
        return format!(
            "Automation permission denied (-1743): enable AirDeck under System Settings -> Privacy & Security -> Automation (System Events). ({trimmed})"
        );
    }
    if lower.contains("not allowed assistive access")
        || lower.contains("-1719")
        || lower.contains("-25211")
    {
        return format!(
            "Accessibility permission denied: enable AirDeck under System Settings -> Privacy & Security -> Accessibility. ({trimmed})"
        );
    }
    format!("osascript failed: {trimmed}")
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDisplaySize {
    w: f64,
    h: f64,
}

#[derive(Debug, Deserialize)]
struct RawBounds {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawWindow {
    pid: u32,
    window_number: usize,
    owner: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    bundle_id: String,
    layer: i64,
    alpha: f64,
    #[serde(default)]
    activation_policy: Option<i64>,
    bounds: Option<RawBounds>,
}

#[derive(Debug, Deserialize)]
struct RawWindowList {
    display: RawDisplaySize,
    windows: Vec<RawWindow>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMinimizedWindow {
    pid: u32,
    ax_index: usize,
    app: String,
    #[serde(default)]
    bundle_id: String,
    #[serde(default)]
    title: String,
}

/// Parses JXA System Events JSON for minimised windows (`AXMinimized == true`), filtering AirDeck/empty entries and disambiguating equal-title IDs.
pub fn parse_minimized_windows_json(raw: &str, own_pid: Option<u32>) -> Result<Vec<WindowInfo>, String> {
    let parsed: Vec<RawMinimizedWindow> = serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse minimized window list JSON: {e}"))?;

    let mut windows = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    for w in parsed {
        if w.pid == 0 || w.ax_index == 0 {
            continue;
        }
        let app = w.app.trim().to_string();
        if app.is_empty() {
            continue;
        }
        let bundle_trimmed = w.bundle_id.trim();
        if is_airdeck_window(w.pid, &app, bundle_trimmed, own_pid) {
            continue;
        }

        let title = w.title.trim().to_string();
        let mut idx = w.ax_index;
        let mut id = format_window_id(w.pid, idx, &title);
        while !seen_ids.insert(id.clone()) {
            idx = idx.saturating_add(1);
            id = format_window_id(w.pid, idx, &title);
        }

        let bundle_id = if bundle_trimmed.is_empty() {
            None
        } else {
            Some(bundle_trimmed.to_string())
        };

        windows.push(WindowInfo {
            id,
            app,
            title,
            bundle_id,
            frontmost: false,
            bounds: None,
            minimized: true,
        });
    }

    Ok(windows)
}

/// Merges visible windows (frontmost first) followed by minimised windows, capped at `MAX_WINDOWS` (9) with visible priority.
/// Slots always kept for minimised windows when any exist, so they stay reachable even if
/// 9+ windows are visible.
pub const RESERVED_MINIMIZED_SLOTS: usize = 3;

pub fn merge_windows(mut visible: Vec<WindowInfo>, minimized: Vec<WindowInfo>) -> Vec<WindowInfo> {
    let reserved = minimized.len().min(RESERVED_MINIMIZED_SLOTS);
    visible.truncate(MAX_WINDOWS - reserved);
    let remaining = MAX_WINDOWS.saturating_sub(visible.len());
    visible.extend(minimized.into_iter().take(remaining));
    visible
}

/// Merges visible windows with the result of minimised window discovery; logs and falls back to visible-only on error.
pub fn merge_windows_with_minimized_result(
    visible: Vec<WindowInfo>,
    minimized_res: Result<Vec<WindowInfo>, String>,
) -> Vec<WindowInfo> {
    match minimized_res {
        Ok(minimized) => merge_windows(visible, minimized),
        Err(e) => {
            eprintln!("[airdeck][winmgr] minimized windows lookup failed: {e}");
            let mut out = visible;
            out.truncate(MAX_WINDOWS);
            out
        }
    }
}

/// Builds the JXA script for `focus_window`, restoring `AXMinimized` before activating the app and calling `AXRaise`.
pub fn build_focus_window_script(
    parsed: &ParsedWindowId,
    cached_title: Option<&str>,
) -> Result<String, String> {
    let expected_title_json = serde_json::to_string(&cached_title)
        .map_err(|e| format!("Failed to encode title: {e}"))?;
    let expected_hash_json = serde_json::to_string(&parsed.title_hash)
        .map_err(|e| format!("Failed to encode hash: {e}"))?;

    Ok(format!(
        r#"const targetPid = {};
const expectedIndex = {};
const expectedTitle = {};
const expectedHash = {}.toLowerCase();
function fnv1a32Hex(str) {{
  const utf8 = unescape(encodeURIComponent(str || ""));
  let hash = 0x811c9dc5;
  for (let i = 0; i < utf8.length; i++) {{
    hash ^= utf8.charCodeAt(i) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }}
  return hash.toString(16).padStart(8, "0");
}}
const se = Application("System Events");
const procs = se.processes.whose({{ unixId: targetPid }});
if (procs.length === 0) {{
  throw new Error("No process found for pid " + targetPid);
}}
const targetProc = procs[0];
const procWins = targetProc.windows();
if (procWins.length === 0) {{
  throw new Error("No windows available for process");
}}
let targetWin = null;
if (expectedIndex >= 1 && expectedIndex <= procWins.length) {{
  const candidate = procWins[expectedIndex - 1];
  const t = String(candidate.name() || "").trim();
  if ((expectedTitle !== null && t === expectedTitle) || fnv1a32Hex(t) === expectedHash) {{
    targetWin = candidate;
  }}
}}
if (!targetWin && expectedTitle !== null) {{
  for (let i = 0; i < procWins.length; i++) {{
    const t = String(procWins[i].name() || "").trim();
    if (t === expectedTitle) {{
      targetWin = procWins[i];
      break;
    }}
  }}
}}
if (!targetWin) {{
  for (let i = 0; i < procWins.length; i++) {{
    const t = String(procWins[i].name() || "").trim();
    if (fnv1a32Hex(t) === expectedHash) {{
      targetWin = procWins[i];
      break;
    }}
  }}
}}
if (!targetWin) {{
  targetWin = procWins[0];
}}
try {{
  const minAttr = targetWin.attributes.byName("AXMinimized");
  if (minAttr && minAttr.value() === true) {{
    minAttr.value = false;
  }}
}} catch (_) {{}}
targetProc.frontmost = true;
targetWin.actions.byName("AXRaise").perform();"#,
        parsed.pid, parsed.index, expected_title_json, expected_hash_json
    ))
}

fn is_airdeck_window(pid: u32, owner: &str, bundle_id: &str, own_pid: Option<u32>) -> bool {
    if own_pid.is_some_and(|p| p == pid) {
        return true;
    }
    if owner.to_ascii_lowercase().contains("airdeck") {
        return true;
    }
    if bundle_id.to_ascii_lowercase().contains("airdeck") {
        return true;
    }
    false
}

/// Parses JXA CoreGraphics + NSScreen JSON output, preserving z-order, filtering per v4 spec, and capping at `MAX_WINDOWS` (9).
pub fn parse_windows_json(raw: &str, own_pid: Option<u32>) -> Result<Vec<WindowInfo>, String> {
    let parsed: RawWindowList =
        serde_json::from_str(raw.trim()).map_err(|e| format!("Failed to parse window list JSON: {e}"))?;

    let display_size = if parsed.display.w.is_finite()
        && parsed.display.h.is_finite()
        && parsed.display.w > 0.0
        && parsed.display.h > 0.0
    {
        Some((
            parsed.display.w.round() as i32,
            parsed.display.h.round() as i32,
        ))
    } else {
        None
    };

    let mut windows = Vec::new();
    for w in parsed.windows {
        if w.pid == 0 || w.window_number == 0 {
            continue;
        }
        if w.layer != 0 || !w.alpha.is_finite() || w.alpha <= 0.0 {
            continue;
        }
        // Exclude background-only apps (NSApplicationActivationPolicyProhibited = 2)
        if w.activation_policy == Some(2) {
            continue;
        }
        let owner = w.owner.trim().to_string();
        if owner.is_empty() {
            continue;
        }
        let bundle_trimmed = w.bundle_id.trim();
        if is_airdeck_window(w.pid, &owner, bundle_trimmed, own_pid) {
            continue;
        }
        let Some(b) = w.bounds else {
            continue;
        };
        if !b.w.is_finite()
            || !b.h.is_finite()
            || b.w < MIN_WINDOW_WIDTH
            || b.h < MIN_WINDOW_HEIGHT
        {
            continue;
        }

        let title = w.title.trim().to_string();
        let id = format_window_id(w.pid, w.window_number, &title);
        let bundle_id = if bundle_trimmed.is_empty() {
            None
        } else {
            Some(bundle_trimmed.to_string())
        };
        let bounds = display_size
            .and_then(|disp| normalize_window_bounds(b.x, b.y, b.w, b.h, disp));

        windows.push(WindowInfo {
            id,
            app: owner,
            title,
            bundle_id,
            frontmost: windows.is_empty(),
            bounds,
            minimized: false,
        });

        if windows.len() >= MAX_WINDOWS {
            break;
        }
    }

    Ok(windows)
}

/// Parses JXA window JSON and returns the topmost visible non-AirDeck window in z-order.
pub fn select_topmost_window_from_json(raw: &str, own_pid: Option<u32>) -> Result<WindowInfo, String> {
    parse_windows_json(raw, own_pid)?
        .into_iter()
        .next()
        .ok_or_else(|| "No visible non-AirDeck window available to drag".to_string())
}

/// Parses delimited System Events output (v2 with bounds or legacy v1) into `WindowInfo` items, sorted frontmost first, capped at `MAX_WINDOWS`.
pub fn parse_windows_output(raw: &str, display_size: Option<(i32, i32)>) -> Vec<WindowInfo> {
    let mut windows = Vec::new();
    for record in raw.split(RECORD_SEP) {
        let trimmed = record.trim_matches(['\r', '\n']);
        if trimmed.is_empty() {
            continue;
        }

        let (pid_str, idx_str, app, bundle, front_str, raw_bounds, title) =
            if let Some(rest) = trimmed.strip_prefix(&format!("v2{FIELD_SEP}")) {
                let mut fields = rest.splitn(10, FIELD_SEP);
                let Some(pid_str) = fields.next() else { continue };
                let Some(idx_str) = fields.next() else { continue };
                let Some(app) = fields.next() else { continue };
                let Some(bundle) = fields.next() else { continue };
                let Some(front_str) = fields.next() else { continue };
                let Some(bx) = fields.next() else { continue };
                let Some(by) = fields.next() else { continue };
                let Some(bw) = fields.next() else { continue };
                let Some(bh) = fields.next() else { continue };
                let title = fields.next().unwrap_or("").trim().to_string();
                (pid_str, idx_str, app, bundle, front_str, Some((bx, by, bw, bh)), title)
            } else {
                let mut fields = trimmed.splitn(6, FIELD_SEP);
                let Some(pid_str) = fields.next() else { continue };
                let Some(idx_str) = fields.next() else { continue };
                let Some(app) = fields.next() else { continue };
                let Some(bundle) = fields.next() else { continue };
                let Some(front_str) = fields.next() else { continue };
                let title = fields.next().unwrap_or("").trim().to_string();
                (pid_str, idx_str, app, bundle, front_str, None, title)
            };

        let Ok(pid) = pid_str.trim().parse::<u32>() else {
            continue;
        };
        let Ok(index) = idx_str.trim().parse::<usize>() else {
            continue;
        };
        if pid == 0 || index == 0 {
            continue;
        }

        let app_name = app.trim().to_string();
        if app_name.is_empty() {
            continue;
        }

        let bundle_trimmed = bundle.trim();
        let bundle_id = if bundle_trimmed.is_empty() {
            None
        } else {
            Some(bundle_trimmed.to_string())
        };
        let frontmost = front_str.trim().eq_ignore_ascii_case("true");
        let id = format_window_id(pid, index, &title);

        let bounds = match (raw_bounds, display_size) {
            (Some((bx, by, bw, bh)), Some(disp)) => {
                match (
                    bx.trim().parse::<f64>(),
                    by.trim().parse::<f64>(),
                    bw.trim().parse::<f64>(),
                    bh.trim().parse::<f64>(),
                ) {
                    (Ok(x), Ok(y), Ok(w), Ok(h)) => normalize_window_bounds(x, y, w, h, disp),
                    _ => None,
                }
            }
            _ => None,
        };

        windows.push(WindowInfo {
            id,
            app: app_name,
            title,
            bundle_id,
            frontmost,
            bounds,
            minimized: false,
        });
    }

    windows.sort_by_key(|w| !w.frontmost);
    windows.truncate(MAX_WINDOWS);
    windows
}

/// Parses `"x, y, width, height"` AppleScript output into a `Rect`.
pub fn parse_window_rect_output(raw: &str) -> Result<Rect, String> {
    let parts: Vec<&str> = raw.trim().split(',').collect();
    if parts.len() != 4 {
        return Err(format!("Expected 4 rect components, got {}", parts.len()));
    }
    let parse_i32 = |s: &str| -> Result<i32, String> {
        s.trim()
            .parse::<i32>()
            .map_err(|_| format!("Invalid integer in window rect: '{}'", s.trim()))
    };
    Ok(Rect {
        x: parse_i32(parts[0])?,
        y: parse_i32(parts[1])?,
        width: parse_i32(parts[2])?,
        height: parse_i32(parts[3])?,
    })
}

/// Throttles drag updates to <= 30 Hz and coalesces intermediate offsets.
#[derive(Debug)]
pub struct DragThrottle {
    last_sent_ms: Option<u64>,
    pending: Option<(f64, f64)>,
}

impl DragThrottle {
    pub fn new() -> Self {
        Self {
            last_sent_ms: None,
            pending: None,
        }
    }

    pub fn submit(&mut self, dx: f64, dy: f64, now_ms: u64) -> Option<(f64, f64)> {
        let min_ms = DRAG_MIN_INTERVAL.as_millis() as u64;
        let ready = match self.last_sent_ms {
            None => true,
            Some(prev) => now_ms.saturating_sub(prev) >= min_ms,
        };
        if ready {
            self.last_sent_ms = Some(now_ms);
            self.pending = None;
            Some((dx, dy))
        } else {
            self.pending = Some((dx, dy));
            None
        }
    }

    pub fn take_pending(&mut self) -> Option<(f64, f64)> {
        self.pending.take()
    }
}

impl Default for DragThrottle {
    fn default() -> Self {
        Self::new()
    }
}

/// Coordinates 30 Hz throttling with single-flight latest-wins coalescing for async window moves.
#[derive(Debug)]
pub struct MoveCoalescer {
    throttle: DragThrottle,
    in_flight: bool,
    latest_pending: Option<(f64, f64)>,
}

impl MoveCoalescer {
    pub fn new() -> Self {
        Self {
            throttle: DragThrottle::new(),
            in_flight: false,
            latest_pending: None,
        }
    }

    /// Submits a move offset. Returns `Some((dx, dy))` only when no worker is in flight and the
    /// 30 Hz throttle allows immediate dispatch; otherwise records the latest offset and returns `None`.
    pub fn submit(&mut self, dx: f64, dy: f64, now_ms: u64) -> Option<(f64, f64)> {
        if self.in_flight {
            self.latest_pending = Some((dx, dy));
            return None;
        }
        let coords = self.throttle.submit(dx, dy, now_ms)?;
        self.in_flight = true;
        Some(coords)
    }

    /// Called by the in-flight worker after applying one move; returns the latest coalesced offset
    /// if any arrived while busy, or clears `in_flight` and returns `None`.
    pub fn finish_one(&mut self) -> Option<(f64, f64)> {
        if let Some(next) = self.latest_pending.take() {
            Some(next)
        } else {
            self.in_flight = false;
            None
        }
    }

    /// Resets in-flight tracking on error so subsequent moves are not wedged.
    pub fn abort_in_flight(&mut self) {
        self.in_flight = false;
        self.latest_pending = None;
    }

    /// Returns the newest unapplied offset (prioritizing coalesced over throttled) on drag end.
    pub fn take_final_pending(&mut self) -> Option<(f64, f64)> {
        self.latest_pending
            .take()
            .or_else(|| self.throttle.take_pending())
    }
}

impl Default for MoveCoalescer {
    fn default() -> Self {
        Self::new()
    }
}

/// Converts integer AX coordinates or dimensions to `f64` for `CGPoint` / `CGSize`.
pub fn i32_pair_to_f64(a: i32, b: i32) -> (f64, f64) {
    (f64::from(a), f64::from(b))
}

/// Runs the native AX geometry setter when available, falling back once to the script path on error.
/// Returns `(result, invalidate_native)` where `invalidate_native` is `true` if the native path failed.
pub fn apply_geometry_with_fallback<N, S>(
    has_native: bool,
    native_fn: N,
    script_fn: S,
) -> (Result<(), String>, bool)
where
    N: FnOnce() -> Result<(), String>,
    S: FnOnce() -> Result<(), String>,
{
    if has_native {
        match native_fn() {
            Ok(()) => (Ok(()), false),
            Err(_) => (script_fn(), true),
        }
    } else {
        (script_fn(), false)
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use std::ffi::{c_char, c_void};
    use std::process::Command;
    use std::sync::atomic::{AtomicU64, Ordering};

    use enigo::{Direction, Enigo, Key, Keyboard, Mouse, Settings};

    type CFTypeRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type AXUIElementRef = *const c_void;
    type AXValueRef = *const c_void;
    type CFIndex = isize;
    type Boolean = u8;
    type CFStringEncoding = u32;
    type AXError = i32;
    type AXValueType = u32;

    const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
    const K_CF_NUMBER_SINT64_TYPE: CFIndex = 4;
    const K_CF_NUMBER_FLOAT64_TYPE: CFIndex = 6;
    const K_AX_ERROR_SUCCESS: AXError = 0;
    const K_AX_VALUE_TYPE_CG_POINT: AXValueType = 1;
    const K_AX_VALUE_TYPE_CG_SIZE: AXValueType = 2;
    const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
    const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
    const K_CG_NULL_WINDOW_ID: u32 = 0;

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    // SAFETY: `CGPoint` is `#[repr(C)] { f64, f64 }` matching macOS CoreGraphics/AppKit ABI.
    unsafe impl objc2::Encode for CGPoint {
        const ENCODING: objc2::Encoding =
            objc2::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }

    // SAFETY: `CGSize` is `#[repr(C)] { f64, f64 }` matching macOS CoreGraphics/AppKit ABI.
    unsafe impl objc2::Encode for CGSize {
        const ENCODING: objc2::Encoding =
            objc2::Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
    }

    // SAFETY: `CGRect` is `#[repr(C)] { CGPoint, CGSize }` matching macOS `NSRect`/`CGRect` ABI.
    unsafe impl objc2::Encode for CGRect {
        const ENCODING: objc2::Encoding =
            objc2::Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFBooleanTrue: CFTypeRef;
        static kCFBooleanFalse: CFTypeRef;
        fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFArrayGetTypeID() -> usize;
        fn CFArrayGetCount(the_array: CFArrayRef) -> CFIndex;
        fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: CFIndex) -> *const c_void;
        fn CFBooleanGetTypeID() -> usize;
        fn CFBooleanGetValue(boolean: CFTypeRef) -> Boolean;
        fn CFDictionaryGetTypeID() -> usize;
        fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: *const c_void) -> *const c_void;
        fn CFNumberGetTypeID() -> usize;
        fn CFNumberGetValue(
            number: CFTypeRef,
            the_type: CFIndex,
            value_ptr: *mut c_void,
        ) -> Boolean;
        fn CFStringGetTypeID() -> usize;
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: CFIndex,
            encoding: CFStringEncoding,
            is_external_representation: Boolean,
        ) -> CFStringRef;
        fn CFStringGetLength(the_string: CFStringRef) -> CFIndex;
        fn CFStringGetMaximumSizeForEncoding(
            length: CFIndex,
            encoding: CFStringEncoding,
        ) -> CFIndex;
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: CFIndex,
            encoding: CFStringEncoding,
        ) -> Boolean;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> CFArrayRef;
        fn CGRectMakeWithDictionaryRepresentation(
            dict: CFDictionaryRef,
            rect: *mut CGRect,
        ) -> Boolean;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
        fn AXUIElementCopyAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: *mut CFTypeRef,
        ) -> AXError;
        fn AXUIElementSetAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: CFTypeRef,
        ) -> AXError;
        fn AXValueCreate(the_type: AXValueType, value_ptr: *const c_void) -> AXValueRef;
        fn AXValueGetValue(
            value: AXValueRef,
            the_type: AXValueType,
            value_ptr: *mut c_void,
        ) -> Boolean;
        fn AXUIElementPerformAction(element: AXUIElementRef, action: CFStringRef) -> AXError;
    }

    /// Safe RAII wrapper around an owned (+1 retain count) CoreFoundation / Accessibility `CFTypeRef`.
    ///
    /// # Safety invariants
    /// - `0` is always a valid, non-null `CFTypeRef` with an owned retain count.
    /// - `Clone` increments the retain count via `CFRetain` and `Drop` decrements it via `CFRelease`.
    /// - Only used for thread-safe CF/AX types (`AXUIElementRef`, immutable `CFString`, `CFArray`, `AXValue`).
    struct CfRef(CFTypeRef);

    // SAFETY: CoreFoundation retain/release is atomic and AXUIElement/immutable CF types are thread-safe.
    unsafe impl Send for CfRef {}
    // SAFETY: Shared references only pass the opaque pointer to thread-safe CF/AX C APIs.
    unsafe impl Sync for CfRef {}

    impl CfRef {
        /// Takes ownership of a `+1` retained CoreFoundation object returned by a `Create`/`Copy` API.
        fn from_retained(ptr: CFTypeRef) -> Option<Self> {
            if ptr.is_null() {
                None
            } else {
                Some(Self(ptr))
            }
        }

        /// Retains a borrowed (`+0`) CoreFoundation object (e.g. from `CFArrayGetValueAtIndex`).
        ///
        /// # Safety
        /// `ptr` must be null or a valid live `CFTypeRef`.
        unsafe fn from_unretained(ptr: CFTypeRef) -> Option<Self> {
            if ptr.is_null() {
                None
            } else {
                // SAFETY: Caller guarantees `ptr` is a valid live CFTypeRef.
                let retained = unsafe { CFRetain(ptr) };
                Self::from_retained(retained)
            }
        }

        fn as_ptr(&self) -> CFTypeRef {
            self.0
        }
    }

    impl Clone for CfRef {
        fn clone(&self) -> Self {
            // SAFETY: `self.0` is a valid live CFTypeRef by struct invariant.
            let retained = unsafe { CFRetain(self.0) };
            Self(retained)
        }
    }

    impl Drop for CfRef {
        fn drop(&mut self) {
            // SAFETY: `self.0` is a valid non-null CFTypeRef with an owned retain count.
            unsafe { CFRelease(self.0) };
        }
    }

    #[derive(Clone)]
    struct AxWindowElement(CfRef);

    impl AxWindowElement {
        fn as_ptr(&self) -> AXUIElementRef {
            self.0.as_ptr()
        }
    }

    fn cf_string(s: &str) -> Result<CfRef, String> {
        let len = CFIndex::try_from(s.len()).map_err(|_| "CFString length overflow".to_string())?;
        // SAFETY: `s.as_ptr()` is valid for `len` UTF-8 bytes during the synchronous call.
        let ptr = unsafe {
            CFStringCreateWithBytes(
                std::ptr::null(),
                s.as_ptr(),
                len,
                K_CF_STRING_ENCODING_UTF8,
                0,
            )
        };
        CfRef::from_retained(ptr).ok_or_else(|| format!("CFStringCreateWithBytes failed for '{s}'"))
    }

    fn cf_string_to_rust(cf_str: CFStringRef) -> String {
        if cf_str.is_null() {
            return String::new();
        }
        // SAFETY: `cf_str` is non-null; verify its dynamic type is CFString before reading.
        let is_str = unsafe { CFGetTypeID(cf_str) == CFStringGetTypeID() };
        if !is_str {
            return String::new();
        }
        // SAFETY: `cf_str` is a valid CFStringRef.
        let len = unsafe { CFStringGetLength(cf_str) };
        if len <= 0 {
            return String::new();
        }
        // SAFETY: `len` is positive and `K_CF_STRING_ENCODING_UTF8` is valid.
        let max_size = unsafe { CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) } + 1;
        if max_size <= 1 {
            return String::new();
        }
        let mut buf = vec![0u8; max_size as usize];
        // SAFETY: `buf` has `max_size` writable bytes for the NUL-terminated UTF-8 output.
        let ok = unsafe {
            CFStringGetCString(
                cf_str,
                buf.as_mut_ptr().cast::<c_char>(),
                max_size,
                K_CF_STRING_ENCODING_UTF8,
            )
        };
        if ok == 0 {
            return String::new();
        }
        let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        String::from_utf8_lossy(&buf[..nul]).into_owned()
    }

    fn get_ax_point(element: AXUIElementRef, attr_name: &str) -> Result<CGPoint, String> {
        let attr = cf_string(attr_name)?;
        let mut raw: CFTypeRef = std::ptr::null();
        // SAFETY: `element` and `attr` are valid CF/AX objects; `raw` receives +1 ref on success.
        let err = unsafe { AXUIElementCopyAttributeValue(element, attr.as_ptr(), &raw mut raw) };
        if err != K_AX_ERROR_SUCCESS {
            return Err(format!(
                "AXUIElementCopyAttributeValue({attr_name}) failed: AXError {err}"
            ));
        }
        let val = CfRef::from_retained(raw)
            .ok_or_else(|| format!("{attr_name} attribute was null"))?;
        let mut pt = CGPoint { x: 0.0, y: 0.0 };
        // SAFETY: `val` is an AXValueRef and `pt` is a stack-allocated CGPoint.
        let ok = unsafe {
            AXValueGetValue(
                val.as_ptr(),
                K_AX_VALUE_TYPE_CG_POINT,
                (&raw mut pt).cast::<c_void>(),
            )
        };
        if ok == 0 {
            return Err(format!("AXValueGetValue({attr_name}) failed"));
        }
        Ok(pt)
    }

    fn get_ax_size(element: AXUIElementRef, attr_name: &str) -> Result<CGSize, String> {
        let attr = cf_string(attr_name)?;
        let mut raw: CFTypeRef = std::ptr::null();
        // SAFETY: `element` and `attr` are valid CF/AX objects; `raw` receives +1 ref on success.
        let err = unsafe { AXUIElementCopyAttributeValue(element, attr.as_ptr(), &raw mut raw) };
        if err != K_AX_ERROR_SUCCESS {
            return Err(format!(
                "AXUIElementCopyAttributeValue({attr_name}) failed: AXError {err}"
            ));
        }
        let val = CfRef::from_retained(raw)
            .ok_or_else(|| format!("{attr_name} attribute was null"))?;
        let mut sz = CGSize {
            width: 0.0,
            height: 0.0,
        };
        // SAFETY: `val` is an AXValueRef and `sz` is a stack-allocated CGSize.
        let ok = unsafe {
            AXValueGetValue(
                val.as_ptr(),
                K_AX_VALUE_TYPE_CG_SIZE,
                (&raw mut sz).cast::<c_void>(),
            )
        };
        if ok == 0 {
            return Err(format!("AXValueGetValue({attr_name}) failed"));
        }
        Ok(sz)
    }

    fn get_ax_rect(element: AXUIElementRef) -> Result<Rect, String> {
        let pt = get_ax_point(element, "AXPosition")?;
        let sz = get_ax_size(element, "AXSize")?;
        if !pt.x.is_finite() || !pt.y.is_finite() || !sz.width.is_finite() || !sz.height.is_finite() {
            return Err("AX window geometry is non-finite".to_string());
        }
        let width = sz.width.round() as i32;
        let height = sz.height.round() as i32;
        if width <= 0 || height <= 0 {
            return Err(format!("AX window has non-positive size ({width}x{height})"));
        }
        Ok(Rect {
            x: pt.x.round() as i32,
            y: pt.y.round() as i32,
            width,
            height,
        })
    }

    fn get_ax_title(element: AXUIElementRef) -> String {
        let Ok(title_attr) = cf_string("AXTitle") else {
            return String::new();
        };
        let mut title_raw: CFTypeRef = std::ptr::null();
        // SAFETY: `element` is a live AXUIElementRef; `title_raw` receives +1 ref on success.
        let t_err = unsafe {
            AXUIElementCopyAttributeValue(element, title_attr.as_ptr(), &raw mut title_raw)
        };
        if t_err == K_AX_ERROR_SUCCESS
            && let Some(title_cf) = CfRef::from_retained(title_raw)
        {
            cf_string_to_rust(title_cf.as_ptr()).trim().to_string()
        } else {
            String::new()
        }
    }

    fn is_ax_window_minimized(element: AXUIElementRef) -> bool {
        let Ok(attr) = cf_string("AXMinimized") else {
            return false;
        };
        let mut raw: CFTypeRef = std::ptr::null();
        // SAFETY: `element` and `attr` are valid CF/AX objects.
        let err = unsafe { AXUIElementCopyAttributeValue(element, attr.as_ptr(), &raw mut raw) };
        if err != K_AX_ERROR_SUCCESS {
            return false;
        }
        let Some(val) = CfRef::from_retained(raw) else {
            return false;
        };
        // SAFETY: `val` is a valid CFTypeRef.
        unsafe {
            CFGetTypeID(val.as_ptr()) == CFBooleanGetTypeID()
                && CFBooleanGetValue(val.as_ptr()) != 0
        }
    }

    fn cf_dict_get_i64(dict: CFDictionaryRef, key: &str) -> Option<i64> {
        let key_cf = cf_string(key).ok()?;
        // SAFETY: `dict` and `key_cf` are valid CF objects.
        let val = unsafe { CFDictionaryGetValue(dict, key_cf.as_ptr()) };
        if val.is_null() {
            return None;
        }
        // SAFETY: `val` is non-null; verify CFNumber type before reading.
        if unsafe { CFGetTypeID(val) != CFNumberGetTypeID() } {
            return None;
        }
        let mut out: i64 = 0;
        // SAFETY: `val` is a CFNumberRef and `out` is a stack i64.
        let ok = unsafe {
            CFNumberGetValue(val, K_CF_NUMBER_SINT64_TYPE, (&raw mut out).cast::<c_void>())
        };
        (ok != 0).then_some(out)
    }

    fn cf_dict_get_f64(dict: CFDictionaryRef, key: &str) -> Option<f64> {
        let key_cf = cf_string(key).ok()?;
        // SAFETY: `dict` and `key_cf` are valid CF objects.
        let val = unsafe { CFDictionaryGetValue(dict, key_cf.as_ptr()) };
        if val.is_null() {
            return None;
        }
        // SAFETY: `val` is non-null; verify CFNumber type before reading.
        if unsafe { CFGetTypeID(val) != CFNumberGetTypeID() } {
            return None;
        }
        let mut out: f64 = 0.0;
        // SAFETY: `val` is a CFNumberRef and `out` is a stack f64.
        let ok = unsafe {
            CFNumberGetValue(val, K_CF_NUMBER_FLOAT64_TYPE, (&raw mut out).cast::<c_void>())
        };
        (ok != 0).then_some(out)
    }

    fn cf_dict_get_string(dict: CFDictionaryRef, key: &str) -> String {
        let Ok(key_cf) = cf_string(key) else {
            return String::new();
        };
        // SAFETY: `dict` and `key_cf` are valid CF objects.
        let val = unsafe { CFDictionaryGetValue(dict, key_cf.as_ptr()) };
        cf_string_to_rust(val)
    }

    fn lookup_cg_window_bounds(target_pid: u32, window_number: usize) -> Option<Rect> {
        let opts = K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
        // SAFETY: `CGWindowListCopyWindowInfo` returns a +1 retained CFArrayRef or null.
        let list = CfRef::from_retained(unsafe {
            CGWindowListCopyWindowInfo(opts, K_CG_NULL_WINDOW_ID)
        })?;
        // SAFETY: `list` is a valid CFTypeRef.
        if unsafe { CFGetTypeID(list.as_ptr()) != CFArrayGetTypeID() } {
            return None;
        }
        let bounds_key = cf_string("kCGWindowBounds").ok()?;
        // SAFETY: `list` is verified to be a CFArrayRef.
        let count = unsafe { CFArrayGetCount(list.as_ptr()) };
        for i in 0..count {
            // SAFETY: `i` is in `0..count`.
            let dict = unsafe { CFArrayGetValueAtIndex(list.as_ptr(), i) };
            if dict.is_null() || unsafe { CFGetTypeID(dict) != CFDictionaryGetTypeID() } {
                continue;
            }
            if cf_dict_get_i64(dict, "kCGWindowOwnerPID") != Some(i64::from(target_pid)) {
                continue;
            }
            if cf_dict_get_i64(dict, "kCGWindowNumber") != Some(window_number as i64) {
                continue;
            }
            // SAFETY: `dict` and `bounds_key` are valid CF objects.
            let bounds_dict = unsafe { CFDictionaryGetValue(dict, bounds_key.as_ptr()) };
            if bounds_dict.is_null() {
                return None;
            }
            let mut cg_rect = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: 0.0,
                    height: 0.0,
                },
            };
            // SAFETY: `bounds_dict` is a CFDictionaryRef from `kCGWindowBounds`.
            let ok = unsafe {
                CGRectMakeWithDictionaryRepresentation(bounds_dict, &raw mut cg_rect)
            };
            if ok != 0
                && cg_rect.size.width.is_finite()
                && cg_rect.size.height.is_finite()
                && cg_rect.size.width > 0.0
                && cg_rect.size.height > 0.0
            {
                return Some(Rect {
                    x: cg_rect.origin.x.round() as i32,
                    y: cg_rect.origin.y.round() as i32,
                    width: cg_rect.size.width.round() as i32,
                    height: cg_rect.size.height.round() as i32,
                });
            }
        }
        None
    }

    fn running_app_meta(pid: i32) -> (String, i64) {
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject};

        let Some(cls) = AnyClass::get(c"NSRunningApplication") else {
            return (String::new(), -1);
        };
        // SAFETY: `+runningApplicationWithProcessIdentifier:` returns an autoreleased NSRunningApplication* or nil.
        let app: *mut AnyObject =
            unsafe { msg_send![cls, runningApplicationWithProcessIdentifier: pid] };
        if app.is_null() {
            return (String::new(), -1);
        }
        // SAFETY: `app` is a valid NSRunningApplication*.
        let policy: isize = unsafe { msg_send![app, activationPolicy] };
        // SAFETY: `bundleIdentifier` returns an NSString* (toll-free bridged to CFStringRef) or nil.
        let bundle_ns: *const c_void = unsafe { msg_send![app, bundleIdentifier] };
        let bundle_id = cf_string_to_rust(bundle_ns);
        (bundle_id, policy as i64)
    }

    fn topmost_visible_window_native() -> Result<(WindowInfo, usize), String> {
        let opts = K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
        // SAFETY: `CGWindowListCopyWindowInfo` returns a +1 retained CFArrayRef or null.
        let list = CfRef::from_retained(unsafe {
            CGWindowListCopyWindowInfo(opts, K_CG_NULL_WINDOW_ID)
        })
        .ok_or_else(|| "CGWindowListCopyWindowInfo returned null".to_string())?;
        // SAFETY: `list` is a valid CFTypeRef.
        if unsafe { CFGetTypeID(list.as_ptr()) != CFArrayGetTypeID() } {
            return Err("CGWindowListCopyWindowInfo did not return CFArray".to_string());
        }

        let bounds_key = cf_string("kCGWindowBounds")?;
        let own_pid = Some(std::process::id());
        let mut app_cache: HashMap<u32, (String, i64)> = HashMap::new();
        // SAFETY: `list` is verified to be a CFArrayRef.
        let count = unsafe { CFArrayGetCount(list.as_ptr()) };

        for i in 0..count {
            // SAFETY: `i` is in `0..count`.
            let dict = unsafe { CFArrayGetValueAtIndex(list.as_ptr(), i) };
            if dict.is_null() || unsafe { CFGetTypeID(dict) != CFDictionaryGetTypeID() } {
                continue;
            }
            if cf_dict_get_i64(dict, "kCGWindowLayer") != Some(0) {
                continue;
            }
            let alpha = cf_dict_get_f64(dict, "kCGWindowAlpha").unwrap_or(0.0);
            if !alpha.is_finite() || alpha <= 0.0 {
                continue;
            }
            let Some(pid_i64) = cf_dict_get_i64(dict, "kCGWindowOwnerPID") else {
                continue;
            };
            let Some(win_num_i64) = cf_dict_get_i64(dict, "kCGWindowNumber") else {
                continue;
            };
            let Ok(pid) = u32::try_from(pid_i64) else {
                continue;
            };
            let Ok(window_number) = usize::try_from(win_num_i64) else {
                continue;
            };
            if pid == 0 || window_number == 0 {
                continue;
            }
            let owner = cf_dict_get_string(dict, "kCGWindowOwnerName").trim().to_string();
            if owner.is_empty() {
                continue;
            }
            let (bundle_id, policy) = app_cache
                .entry(pid)
                .or_insert_with(|| running_app_meta(pid as i32))
                .clone();
            if policy == 2 || is_airdeck_window(pid, &owner, bundle_id.trim(), own_pid) {
                continue;
            }

            // SAFETY: `dict` and `bounds_key` are valid CF objects.
            let bounds_dict = unsafe { CFDictionaryGetValue(dict, bounds_key.as_ptr()) };
            if bounds_dict.is_null() {
                continue;
            }
            let mut cg_rect = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: 0.0,
                    height: 0.0,
                },
            };
            // SAFETY: `bounds_dict` is a CFDictionaryRef from `kCGWindowBounds`.
            let ok = unsafe {
                CGRectMakeWithDictionaryRepresentation(bounds_dict, &raw mut cg_rect)
            };
            if ok == 0
                || !cg_rect.size.width.is_finite()
                || !cg_rect.size.height.is_finite()
                || cg_rect.size.width < MIN_WINDOW_WIDTH
                || cg_rect.size.height < MIN_WINDOW_HEIGHT
            {
                continue;
            }

            let title = cf_dict_get_string(dict, "kCGWindowName").trim().to_string();
            let id = format_window_id(pid, window_number, &title);
            let bundle_opt = if bundle_id.trim().is_empty() {
                None
            } else {
                Some(bundle_id.trim().to_string())
            };
            return Ok((
                WindowInfo {
                    id,
                    app: owner,
                    title,
                    bundle_id: bundle_opt,
                    frontmost: true,
                    bounds: None,
                    minimized: false,
                },
                window_number,
            ));
        }

        Err("No visible non-AirDeck window found via CGWindowListCopyWindowInfo".to_string())
    }

    fn resolve_ax_window_for_spec(
        pid: u32,
        expected_title: Option<&str>,
        title_hash: &str,
        expected_bounds: Option<Rect>,
        fallback_ax_index: Option<usize>,
    ) -> Result<(AxWindowElement, String, usize, Option<Rect>), String> {
        if !is_ax_trusted() {
            return Err("Accessibility permission not granted (AXIsProcessTrusted=false)".to_string());
        }
        let pid_i32 = i32::try_from(pid).map_err(|_| "Target pid overflow".to_string())?;
        // SAFETY: `AXUIElementCreateApplication` returns a +1 retained AXUIElementRef or null.
        let app_el = CfRef::from_retained(unsafe { AXUIElementCreateApplication(pid_i32) })
            .ok_or_else(|| format!("AXUIElementCreateApplication({pid_i32}) returned null"))?;

        let windows_attr = cf_string("AXWindows")?;
        let mut windows_raw: CFTypeRef = std::ptr::null();
        // SAFETY: `app_el` and `windows_attr` are valid CF objects; `windows_raw` receives +1 ref on success.
        let err = unsafe {
            AXUIElementCopyAttributeValue(app_el.as_ptr(), windows_attr.as_ptr(), &raw mut windows_raw)
        };
        if err == K_AX_ERROR_SUCCESS
            && let Some(windows_cf) = CfRef::from_retained(windows_raw)
            && unsafe { CFGetTypeID(windows_cf.as_ptr()) == CFArrayGetTypeID() }
        {
            // SAFETY: `windows_cf` is verified to be a CFArrayRef.
            let count = unsafe { CFArrayGetCount(windows_cf.as_ptr()) };
            if count > 0 {
                let mut candidates = Vec::with_capacity(count as usize);
                for i in 0..count {
                    // SAFETY: `i` is in `0..count` on a valid CFArrayRef.
                    let win_ptr = unsafe { CFArrayGetValueAtIndex(windows_cf.as_ptr(), i) };
                    if win_ptr.is_null() {
                        candidates.push(AxWindowCandidate {
                            title: String::new(),
                            bounds: None,
                        });
                        continue;
                    }
                    let title = get_ax_title(win_ptr);
                    let bounds = get_ax_rect(win_ptr).ok();
                    candidates.push(AxWindowCandidate { title, bounds });
                }

                let matched_idx = find_best_ax_window_index(
                    &candidates,
                    expected_title,
                    title_hash,
                    expected_bounds,
                    fallback_ax_index,
                )
                .ok_or_else(|| "Target window could not be matched in AXWindows".to_string())?;

                // SAFETY: `matched_idx < candidates.len() == count as usize`.
                let matched_ptr =
                    unsafe { CFArrayGetValueAtIndex(windows_cf.as_ptr(), matched_idx as CFIndex) };
                // SAFETY: `matched_ptr` is a live element inside `windows_cf` which is still in scope.
                let retained = unsafe { CfRef::from_unretained(matched_ptr) }
                    .ok_or_else(|| "Matched AXWindow element was null".to_string())?;
                let matched = &candidates[matched_idx];
                return Ok((
                    AxWindowElement(retained),
                    matched.title.clone(),
                    matched_idx + 1,
                    matched.bounds,
                ));
            }
        }

        // Secondary AX lookup when AXWindows is empty/unavailable (e.g. window on another Space or single-window panel).
        for attr_name in ["AXFocusedWindow", "AXMainWindow"] {
            if let Ok(attr) = cf_string(attr_name) {
                let mut win_raw: CFTypeRef = std::ptr::null();
                let w_err = unsafe {
                    AXUIElementCopyAttributeValue(app_el.as_ptr(), attr.as_ptr(), &raw mut win_raw)
                };
                if w_err == K_AX_ERROR_SUCCESS
                    && let Some(win_cf) = CfRef::from_retained(win_raw)
                {
                    let title = get_ax_title(win_cf.as_ptr());
                    let bounds = get_ax_rect(win_cf.as_ptr()).ok();
                    return Ok((AxWindowElement(win_cf), title, 1, bounds));
                }
            }
        }

        Err(format!(
            "No AXWindows found for pid {pid} (AXError {err}; window may be on another Space)"
        ))
    }

    fn resolve_and_query_target_window_ax(
        spec: &DragTargetSpec,
        window_number: Option<usize>,
    ) -> Result<(Rect, DragTarget, AxWindowElement), String> {
        let expected_bounds = window_number.and_then(|wn| lookup_cg_window_bounds(spec.pid, wn));
        let (ax_win, ax_title, ax_index, cached_rect) = resolve_ax_window_for_spec(
            spec.pid,
            spec.expected_title.as_deref(),
            &spec.title_hash,
            expected_bounds,
            None,
        )?;
        if is_ax_window_minimized(ax_win.as_ptr()) {
            return Err("Cannot drag a minimised window".to_string());
        }
        let rect = match cached_rect {
            Some(r) => r,
            None => get_ax_rect(ax_win.as_ptr())?,
        };
        let title_hash = format!("{:08x}", fnv1a_32(&ax_title));
        Ok((
            rect,
            DragTarget {
                pid: spec.pid,
                title: ax_title,
                title_hash,
                ax_index,
            },
            ax_win,
        ))
    }

    fn activate_running_application(pid: i32) -> Result<(), String> {
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject};

        let cls = AnyClass::get(c"NSRunningApplication")
            .ok_or_else(|| "NSRunningApplication class not found".to_string())?;
        // SAFETY: `+runningApplicationWithProcessIdentifier:` returns an autoreleased NSRunningApplication* or nil.
        let app: *mut AnyObject =
            unsafe { msg_send![cls, runningApplicationWithProcessIdentifier: pid] };
        if app.is_null() {
            return Err(format!("No NSRunningApplication for pid {pid}"));
        }
        // NSApplicationActivateIgnoringOtherApps = 1 << 1
        let options: usize = 1 << 1;
        // SAFETY: `app` is a valid NSRunningApplication*.
        let ok: bool = unsafe { msg_send![app, activateWithOptions: options] };
        if !ok {
            return Err(format!(
                "NSRunningApplication.activateWithOptions failed for pid {pid}"
            ));
        }
        Ok(())
    }

    fn focus_window_native(
        parsed: &ParsedWindowId,
        cached_title: Option<&str>,
    ) -> Result<(), String> {
        let expected_bounds = lookup_cg_window_bounds(parsed.pid, parsed.index);
        let (ax_win, _title, _ax_idx, _bounds) = resolve_ax_window_for_spec(
            parsed.pid,
            cached_title,
            &parsed.title_hash,
            expected_bounds,
            Some(parsed.index),
        )?;

        if is_ax_window_minimized(ax_win.as_ptr()) {
            let min_attr = cf_string("AXMinimized")?;
            // SAFETY: `ax_win`, `min_attr`, and `kCFBooleanFalse` are valid CF/AX objects.
            let err = unsafe {
                AXUIElementSetAttributeValue(
                    ax_win.as_ptr(),
                    min_attr.as_ptr(),
                    kCFBooleanFalse,
                )
            };
            if err != K_AX_ERROR_SUCCESS {
                return Err(format!(
                    "AXUIElementSetAttributeValue(AXMinimized=false) failed: AXError {err}"
                ));
            }
        }

        let pid_i32 = i32::try_from(parsed.pid).map_err(|_| "Target pid overflow".to_string())?;
        activate_running_application(pid_i32)?;

        let raise_action = cf_string("AXRaise")?;
        // SAFETY: `ax_win` and `raise_action` are valid CF/AX objects.
        let err = unsafe { AXUIElementPerformAction(ax_win.as_ptr(), raise_action.as_ptr()) };
        if err != K_AX_ERROR_SUCCESS {
            return Err(format!("AXUIElementPerformAction(AXRaise) failed: AXError {err}"));
        }
        Ok(())
    }

    fn set_ax_window_geometry(
        ax_win: &AxWindowElement,
        pos: (i32, i32),
        size: Option<(i32, i32)>,
    ) -> Result<(), String> {
        let (px, py) = i32_pair_to_f64(pos.0, pos.1);
        let pt = CGPoint { x: px, y: py };
        // SAFETY: `pt` is a stack-allocated `CGPoint` valid for the duration of `AXValueCreate`.
        let pt_val = CfRef::from_retained(unsafe {
            AXValueCreate(K_AX_VALUE_TYPE_CG_POINT, (&raw const pt).cast::<c_void>())
        })
        .ok_or_else(|| "AXValueCreate(CGPoint) returned null".to_string())?;
        let pos_attr = cf_string("AXPosition")?;
        // SAFETY: `ax_win`, `pos_attr`, and `pt_val` are valid CF/AX objects.
        let err = unsafe {
            AXUIElementSetAttributeValue(ax_win.as_ptr(), pos_attr.as_ptr(), pt_val.as_ptr())
        };
        if err != K_AX_ERROR_SUCCESS {
            return Err(format!(
                "AXUIElementSetAttributeValue(AXPosition) failed: AXError {err}"
            ));
        }

        if let Some((w, h)) = size {
            let (sw, sh) = i32_pair_to_f64(w, h);
            let sz = CGSize {
                width: sw,
                height: sh,
            };
            // SAFETY: `sz` is a stack-allocated `CGSize` valid for the duration of `AXValueCreate`.
            let sz_val = CfRef::from_retained(unsafe {
                AXValueCreate(K_AX_VALUE_TYPE_CG_SIZE, (&raw const sz).cast::<c_void>())
            })
            .ok_or_else(|| "AXValueCreate(CGSize) returned null".to_string())?;
            let size_attr = cf_string("AXSize")?;
            // SAFETY: `ax_win`, `size_attr`, and `sz_val` are valid CF/AX objects.
            let err = unsafe {
                AXUIElementSetAttributeValue(ax_win.as_ptr(), size_attr.as_ptr(), sz_val.as_ptr())
            };
            if err != K_AX_ERROR_SUCCESS {
                return Err(format!(
                    "AXUIElementSetAttributeValue(AXSize) failed: AXError {err}"
                ));
            }
        }
        Ok(())
    }

    pub fn is_ax_trusted() -> bool {
        // SAFETY: `AXIsProcessTrusted` takes no arguments and is safe from any thread.
        unsafe { AXIsProcessTrusted() }
    }

    struct ActiveDrag {
        generation: u64,
        target: DragTarget,
        ax_window: Option<AxWindowElement>,
        start_rect: Rect,
        display_bounds: DisplayBounds,
        visible_bounds: DisplayBounds,
        coalescer: MoveCoalescer,
        started_at: Instant,
        move_count: u64,
    }

    static NEXT_DRAG_GENERATION: AtomicU64 = AtomicU64::new(1);

    #[derive(Debug, Clone)]
    struct CachedWindowMeta {
        title: String,
        minimized: bool,
    }

    static DRAG_STATE: OnceLock<Mutex<Option<ActiveDrag>>> = OnceLock::new();
    static WINDOW_TITLE_CACHE: OnceLock<Mutex<HashMap<String, CachedWindowMeta>>> = OnceLock::new();
    static VISIBLE_BOUNDS_CACHE: OnceLock<Mutex<TtlCache<DisplayBounds>>> = OnceLock::new();
    static MINIMIZED_WINDOWS_CACHE: OnceLock<Mutex<TtlCache<Vec<WindowInfo>>>> = OnceLock::new();

    fn drag_state() -> &'static Mutex<Option<ActiveDrag>> {
        DRAG_STATE.get_or_init(|| Mutex::new(None))
    }

    fn window_title_cache() -> &'static Mutex<HashMap<String, CachedWindowMeta>> {
        WINDOW_TITLE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn visible_bounds_cache() -> &'static Mutex<TtlCache<DisplayBounds>> {
        VISIBLE_BOUNDS_CACHE.get_or_init(|| Mutex::new(TtlCache::new(VISIBLE_BOUNDS_TTL)))
    }

    fn minimized_windows_cache() -> &'static Mutex<TtlCache<Vec<WindowInfo>>> {
        MINIMIZED_WINDOWS_CACHE.get_or_init(|| Mutex::new(TtlCache::new(MINIMIZED_WINDOWS_TTL)))
    }

    fn run_jxa(script: &str) -> Result<String, String> {
        let output = Command::new("osascript")
            .arg("-l")
            .arg("JavaScript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to run osascript (JXA): {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(classify_osascript_error(&stderr));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    fn new_enigo() -> Result<Enigo, String> {
        Enigo::new(&Settings::default()).map_err(|e| format!("Failed to initialize enigo: {e}"))
    }

    fn send_modified_key(modifier: Key, key: Key) -> Result<(), String> {
        let mut enigo = new_enigo()?;
        enigo
            .key(modifier, Direction::Press)
            .map_err(|e| format!("Failed to press modifier {modifier:?}: {e}"))?;
        let click_res = enigo
            .key(key, Direction::Click)
            .map_err(|e| format!("Failed to click key {key:?}: {e}"));
        let release_res = enigo
            .key(modifier, Direction::Release)
            .map_err(|e| format!("Failed to release modifier {modifier:?}: {e}"));
        click_res?;
        release_res?;
        Ok(())
    }

    #[derive(Debug, Deserialize)]
    struct AxWindowQueryResult {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        title: String,
        index: usize,
    }

    const JXA_FNV1A_HELPER: &str = r#"function fnv1a32Hex(str) {
  const utf8 = unescape(encodeURIComponent(str || ""));
  let hash = 0x811c9dc5;
  for (let i = 0; i < utf8.length; i++) {
    hash ^= utf8.charCodeAt(i) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}"#;

    fn query_target_window_ax(spec: &DragTargetSpec) -> Result<(Rect, DragTarget), String> {
        let expected_title_json = serde_json::to_string(&spec.expected_title)
            .map_err(|e| format!("Failed to encode title: {e}"))?;
        let expected_hash_json = serde_json::to_string(&spec.title_hash)
            .map_err(|e| format!("Failed to encode hash: {e}"))?;

        let script = format!(
            r#"const targetPid = {pid};
const expectedTitle = {expected_title_json};
const expectedHash = {expected_hash_json}.toLowerCase();
{JXA_FNV1A_HELPER}
const se = Application("System Events");
const procs = se.processes.whose({{ unixId: targetPid }});
if (procs.length === 0) {{
  throw new Error("No process found for pid " + targetPid);
}}
const targetProc = procs[0];
const procWins = targetProc.windows();
if (procWins.length === 0) {{
  throw new Error("No windows available for process " + targetPid);
}}
let matchedIdx = -1;
if (expectedTitle !== null && expectedTitle !== "") {{
  for (let i = 0; i < procWins.length; i++) {{
    const t = String(procWins[i].name() || "").trim();
    if (t === expectedTitle) {{
      matchedIdx = i;
      break;
    }}
  }}
}}
if (matchedIdx < 0) {{
  for (let i = 0; i < procWins.length; i++) {{
    const t = String(procWins[i].name() || "").trim();
    if (fnv1a32Hex(t) === expectedHash) {{
      matchedIdx = i;
      break;
    }}
  }}
}}
if (matchedIdx < 0) {{
  matchedIdx = 0;
}}
const targetWin = procWins[matchedIdx];
try {{
  const minAttr = targetWin.attributes.byName("AXMinimized");
  if (minAttr && minAttr.value() === true) {{
    throw new Error("Cannot drag a minimised window");
  }}
}} catch (e) {{
  if (String(e).includes("Cannot drag a minimised window")) throw e;
}}
const pos = targetWin.position();
const sz = targetWin.size();
const axTitle = String(targetWin.name() || "").trim();
JSON.stringify({{
  x: Math.round(Number(pos[0])),
  y: Math.round(Number(pos[1])),
  width: Math.round(Number(sz[0])),
  height: Math.round(Number(sz[1])),
  title: axTitle,
  index: matchedIdx + 1
}});"#,
            pid = spec.pid
        );

        let stdout = run_jxa(&script)?;
        let res: AxWindowQueryResult = serde_json::from_str(stdout.trim())
            .map_err(|e| format!("Failed to parse target window AX rect: {e}"))?;
        let title_hash = format!("{:08x}", fnv1a_32(&res.title));
        Ok((
            Rect {
                x: res.x,
                y: res.y,
                width: res.width,
                height: res.height,
            },
            DragTarget {
                pid: spec.pid,
                title: res.title,
                title_hash,
                ax_index: res.index,
            },
        ))
    }

    fn set_target_window_geometry(
        target: &DragTarget,
        pos: (i32, i32),
        size: Option<(i32, i32)>,
    ) -> Result<(), String> {
        let expected_title_json = serde_json::to_string(&target.title)
            .map_err(|e| format!("Failed to encode title: {e}"))?;
        let expected_hash_json = serde_json::to_string(&target.title_hash)
            .map_err(|e| format!("Failed to encode hash: {e}"))?;
        let size_stmt = match size {
            Some((w, h)) => format!("targetWin.size = [{w}, {h}];"),
            None => String::new(),
        };

        let script = format!(
            r#"const targetPid = {pid};
const expectedTitle = {expected_title_json};
const expectedHash = {expected_hash_json}.toLowerCase();
const fallbackIndex = {ax_index};
{JXA_FNV1A_HELPER}
const se = Application("System Events");
const procs = se.processes.whose({{ unixId: targetPid }});
if (procs.length === 0) {{
  throw new Error("Target process (pid " + targetPid + ") is not running");
}}
const procWins = procs[0].windows();
if (procWins.length === 0) {{
  throw new Error("Target process (pid " + targetPid + ") has no windows");
}}
let matchedIdx = -1;
if (expectedTitle === "") {{
  if (fallbackIndex >= 1 && fallbackIndex <= procWins.length) {{
    const t = String(procWins[fallbackIndex - 1].name() || "").trim();
    if (t === "") matchedIdx = fallbackIndex - 1;
  }}
  if (matchedIdx < 0) {{
    for (let i = 0; i < procWins.length; i++) {{
      if (String(procWins[i].name() || "").trim() === "") {{
        matchedIdx = i;
        break;
      }}
    }}
  }}
}} else {{
  for (let i = 0; i < procWins.length; i++) {{
    if (String(procWins[i].name() || "").trim() === expectedTitle) {{
      matchedIdx = i;
      break;
    }}
  }}
  if (matchedIdx < 0) {{
    for (let i = 0; i < procWins.length; i++) {{
      const t = String(procWins[i].name() || "").trim();
      if (fnv1a32Hex(t) === expectedHash) {{
        matchedIdx = i;
        break;
      }}
    }}
  }}
}}
if (matchedIdx < 0 && fallbackIndex >= 1 && fallbackIndex <= procWins.length) {{
  matchedIdx = fallbackIndex - 1;
}}
if (matchedIdx < 0) {{
  throw new Error("Target window could not be resolved for pid " + targetPid);
}}
const targetWin = procWins[matchedIdx];
targetWin.position = [{x}, {y}];
{size_stmt}"#,
            pid = target.pid,
            ax_index = target.ax_index,
            x = pos.0,
            y = pos.1,
        );
        run_jxa(&script).map(|_| ())
    }

    fn main_display_point_size_native() -> Option<(i32, i32)> {
        use objc2::msg_send;
        use objc2::rc::autoreleasepool;
        use objc2::runtime::{AnyClass, AnyObject};

        autoreleasepool(|_| {
            let cls = AnyClass::get(c"NSScreen")?;
            // SAFETY: `+mainScreen` returns an autoreleased NSScreen* or nil.
            let main: *mut AnyObject = unsafe { msg_send![cls, mainScreen] };
            if main.is_null() {
                return None;
            }
            // SAFETY: `main` is a valid NSScreen*.
            let frame: CGRect = unsafe { msg_send![main, frame] };
            if frame.size.width.is_finite()
                && frame.size.height.is_finite()
                && frame.size.width > 0.0
                && frame.size.height > 0.0
            {
                Some((
                    frame.size.width.round() as i32,
                    frame.size.height.round() as i32,
                ))
            } else {
                None
            }
        })
    }

    fn list_visible_windows_native() -> Result<Vec<WindowInfo>, String> {
        let opts = K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
        // SAFETY: `CGWindowListCopyWindowInfo` returns a +1 retained CFArrayRef or null.
        let list = CfRef::from_retained(unsafe {
            CGWindowListCopyWindowInfo(opts, K_CG_NULL_WINDOW_ID)
        })
        .ok_or_else(|| "CGWindowListCopyWindowInfo returned null".to_string())?;
        // SAFETY: `list` is a valid CFTypeRef.
        if unsafe { CFGetTypeID(list.as_ptr()) != CFArrayGetTypeID() } {
            return Err("CGWindowListCopyWindowInfo did not return CFArray".to_string());
        }

        let display_size = main_display_point_size_native();
        let bounds_key = cf_string("kCGWindowBounds")?;
        let own_pid = Some(std::process::id());
        let mut app_cache: HashMap<u32, (String, i64)> = HashMap::new();
        // SAFETY: `list` is verified to be a CFArrayRef.
        let count = unsafe { CFArrayGetCount(list.as_ptr()) };
        let mut windows = Vec::new();

        for i in 0..count {
            // SAFETY: `i` is in `0..count`.
            let dict = unsafe { CFArrayGetValueAtIndex(list.as_ptr(), i) };
            if dict.is_null() || unsafe { CFGetTypeID(dict) != CFDictionaryGetTypeID() } {
                continue;
            }
            if cf_dict_get_i64(dict, "kCGWindowLayer") != Some(0) {
                continue;
            }
            let alpha = cf_dict_get_f64(dict, "kCGWindowAlpha").unwrap_or(0.0);
            if !alpha.is_finite() || alpha <= 0.0 {
                continue;
            }
            let Some(pid_i64) = cf_dict_get_i64(dict, "kCGWindowOwnerPID") else {
                continue;
            };
            let Some(win_num_i64) = cf_dict_get_i64(dict, "kCGWindowNumber") else {
                continue;
            };
            let Ok(pid) = u32::try_from(pid_i64) else {
                continue;
            };
            let Ok(window_number) = usize::try_from(win_num_i64) else {
                continue;
            };
            if pid == 0 || window_number == 0 {
                continue;
            }
            let owner = cf_dict_get_string(dict, "kCGWindowOwnerName").trim().to_string();
            if owner.is_empty() {
                continue;
            }
            let (bundle_id, policy) = app_cache
                .entry(pid)
                .or_insert_with(|| objc2::rc::autoreleasepool(|_| running_app_meta(pid as i32)))
                .clone();
            if policy == 2 || is_airdeck_window(pid, &owner, bundle_id.trim(), own_pid) {
                continue;
            }

            // SAFETY: `dict` and `bounds_key` are valid CF objects.
            let bounds_dict = unsafe { CFDictionaryGetValue(dict, bounds_key.as_ptr()) };
            if bounds_dict.is_null() {
                continue;
            }
            let mut cg_rect = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: 0.0,
                    height: 0.0,
                },
            };
            // SAFETY: `bounds_dict` is a CFDictionaryRef from `kCGWindowBounds`.
            let ok = unsafe {
                CGRectMakeWithDictionaryRepresentation(bounds_dict, &raw mut cg_rect)
            };
            if ok == 0
                || !cg_rect.size.width.is_finite()
                || !cg_rect.size.height.is_finite()
                || cg_rect.size.width < MIN_WINDOW_WIDTH
                || cg_rect.size.height < MIN_WINDOW_HEIGHT
            {
                continue;
            }

            let title = cf_dict_get_string(dict, "kCGWindowName").trim().to_string();
            let id = format_window_id(pid, window_number, &title);
            let bundle_opt = if bundle_id.trim().is_empty() {
                None
            } else {
                Some(bundle_id.trim().to_string())
            };
            let bounds = display_size.and_then(|disp| {
                normalize_window_bounds(
                    cg_rect.origin.x,
                    cg_rect.origin.y,
                    cg_rect.size.width,
                    cg_rect.size.height,
                    disp,
                )
            });

            windows.push(WindowInfo {
                id,
                app: owner,
                title,
                bundle_id: bundle_opt,
                frontmost: windows.is_empty(),
                bounds,
                minimized: false,
            });

            if windows.len() >= MAX_WINDOWS {
                break;
            }
        }

        Ok(windows)
    }

    fn list_visible_windows_jxa() -> Result<Vec<WindowInfo>, String> {
        let script = r#"ObjC.import("CoreGraphics");
ObjC.import("AppKit");
const screen = $.NSScreen.mainScreen;
const frame = screen ? screen.frame : null;
const sw = frame ? Number(frame.size.width) : 0;
const sh = frame ? Number(frame.size.height) : 0;
const opts = $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements;
const list = $.CGWindowListCopyWindowInfo(opts, $.kCGNullWindowID);
const count = list ? $.CFArrayGetCount(list) : 0;
const appCache = {};
const windows = [];
for (let i = 0; i < count; i++) {
  const d = ObjC.castRefToObject($.CFArrayGetValueAtIndex(list, i));
  const layer = Number(ObjC.unwrap(d.objectForKey("kCGWindowLayer")));
  if (layer !== 0) continue;
  const alpha = Number(ObjC.unwrap(d.objectForKey("kCGWindowAlpha")));
  if (!(alpha > 0)) continue;
  const b = ObjC.unwrap(d.objectForKey("kCGWindowBounds"));
  const bx = b ? Number(ObjC.unwrap(b.X)) : 0;
  const by = b ? Number(ObjC.unwrap(b.Y)) : 0;
  const bw = b ? Number(ObjC.unwrap(b.Width)) : 0;
  const bh = b ? Number(ObjC.unwrap(b.Height)) : 0;
  if (bw < 80 || bh < 60) continue;
  const pid = Number(ObjC.unwrap(d.objectForKey("kCGWindowOwnerPID")));
  const owner = String(ObjC.unwrap(d.objectForKey("kCGWindowOwnerName")) || "");
  if (owner.toLowerCase().includes("airdeck")) continue;
  if (!(pid in appCache)) {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (app && app.isKindOfClass($.NSRunningApplication)) {
      appCache[pid] = {
        bundleId: String(ObjC.unwrap(app.bundleIdentifier) || ""),
        policy: Number(app.activationPolicy)
      };
    } else {
      appCache[pid] = { bundleId: "", policy: -1 };
    }
  }
  const appInfo = appCache[pid];
  if (appInfo.policy === 2) continue;
  const windowNumber = Number(ObjC.unwrap(d.objectForKey("kCGWindowNumber")));
  const title = String(ObjC.unwrap(d.objectForKey("kCGWindowName")) || "");
  windows.push({
    pid,
    windowNumber,
    owner,
    title,
    bundleId: appInfo.bundleId,
    layer,
    alpha,
    activationPolicy: appInfo.policy,
    bounds: { x: bx, y: by, w: bw, h: bh }
  });
}
JSON.stringify({ display: { w: sw, h: sh }, windows });"#;
        let stdout = run_jxa(script)?;
        parse_windows_json(&stdout, Some(std::process::id()))
    }

    fn list_minimized_windows_native() -> Result<Vec<WindowInfo>, String> {
        use objc2::msg_send;
        use objc2::rc::autoreleasepool;
        use objc2::runtime::{AnyClass, AnyObject};

        if !is_ax_trusted() {
            return Err("Accessibility permission not granted (AXIsProcessTrusted=false)".to_string());
        }

        let own_pid = Some(std::process::id());
        let regular_apps: Vec<(i32, String, String)> = autoreleasepool(|_| {
            let Some(ws_cls) = AnyClass::get(c"NSWorkspace") else {
                return Err("NSWorkspace class not found".to_string());
            };
            // SAFETY: `+sharedWorkspace` returns a shared NSWorkspace*.
            let ws: *mut AnyObject = unsafe { msg_send![ws_cls, sharedWorkspace] };
            if ws.is_null() {
                return Err("NSWorkspace.sharedWorkspace returned null".to_string());
            }
            // SAFETY: `runningApplications` returns an autoreleased NSArray<NSRunningApplication*>*.
            let apps: *mut AnyObject = unsafe { msg_send![ws, runningApplications] };
            if apps.is_null() {
                return Err("NSWorkspace.runningApplications returned null".to_string());
            }
            // SAFETY: `apps` is a valid NSArray*.
            let count: usize = unsafe { msg_send![apps, count] };
            let mut out = Vec::with_capacity(count);
            for i in 0..count {
                // SAFETY: `i < count`.
                let app: *mut AnyObject = unsafe { msg_send![apps, objectAtIndex: i] };
                if app.is_null() {
                    continue;
                }
                // SAFETY: `app` is a valid NSRunningApplication*.
                let policy: isize = unsafe { msg_send![app, activationPolicy] };
                // NSApplicationActivationPolicyRegular == 0
                if policy != 0 {
                    continue;
                }
                let pid_i32: i32 = unsafe { msg_send![app, processIdentifier] };
                if pid_i32 <= 0 {
                    continue;
                }
                let name_ns: *const c_void = unsafe { msg_send![app, localizedName] };
                let bundle_ns: *const c_void = unsafe { msg_send![app, bundleIdentifier] };
                let app_name = cf_string_to_rust(name_ns).trim().to_string();
                let bundle_id = cf_string_to_rust(bundle_ns).trim().to_string();
                if app_name.is_empty()
                    || is_airdeck_window(pid_i32 as u32, &app_name, &bundle_id, own_pid)
                {
                    continue;
                }
                out.push((pid_i32, app_name, bundle_id));
            }
            Ok(out)
        })?;

        let windows_attr = cf_string("AXWindows")?;
        let mut out = Vec::new();
        let mut seen_ids = std::collections::HashSet::new();

        for (pid_i32, app_name, bundle_id) in regular_apps {
            let pid = pid_i32 as u32;
            // SAFETY: `AXUIElementCreateApplication` returns a +1 retained AXUIElementRef or null.
            let Some(app_el) = CfRef::from_retained(unsafe { AXUIElementCreateApplication(pid_i32) })
            else {
                continue;
            };
            let mut windows_raw: CFTypeRef = std::ptr::null();
            // SAFETY: `app_el` and `windows_attr` are valid CF objects; `windows_raw` receives +1 ref on success.
            let err = unsafe {
                AXUIElementCopyAttributeValue(
                    app_el.as_ptr(),
                    windows_attr.as_ptr(),
                    &raw mut windows_raw,
                )
            };
            if err != K_AX_ERROR_SUCCESS {
                continue;
            }
            let Some(windows_cf) = CfRef::from_retained(windows_raw) else {
                continue;
            };
            if unsafe { CFGetTypeID(windows_cf.as_ptr()) != CFArrayGetTypeID() } {
                continue;
            }
            // SAFETY: `windows_cf` is verified to be a CFArrayRef.
            let win_count = unsafe { CFArrayGetCount(windows_cf.as_ptr()) };
            for w_idx in 0..win_count {
                // SAFETY: `w_idx` is in `0..win_count`.
                let win = unsafe { CFArrayGetValueAtIndex(windows_cf.as_ptr(), w_idx) };
                if win.is_null() || !is_ax_window_minimized(win) {
                    continue;
                }
                let title = get_ax_title(win).trim().to_string();
                let mut idx = (w_idx as usize).saturating_add(1);
                let mut id = format_window_id(pid, idx, &title);
                while !seen_ids.insert(id.clone()) {
                    idx = idx.saturating_add(1);
                    id = format_window_id(pid, idx, &title);
                }
                let bundle_opt = if bundle_id.is_empty() {
                    None
                } else {
                    Some(bundle_id.clone())
                };
                out.push(WindowInfo {
                    id,
                    app: app_name.clone(),
                    title,
                    bundle_id: bundle_opt,
                    frontmost: false,
                    bounds: None,
                    minimized: true,
                });
            }
        }

        Ok(out)
    }

    fn list_minimized_windows_jxa() -> Result<Vec<WindowInfo>, String> {
        let script = r#"const se = Application("System Events");
const procs = se.processes.whose({ backgroundOnly: false })();
const out = [];
for (let pIdx = 0; pIdx < procs.length; pIdx++) {
  const proc = procs[pIdx];
  let pid = 0;
  let app = "";
  let bundleId = "";
  let wins = [];
  try {
    pid = Number(proc.unixId());
    app = String(proc.name() || "");
    bundleId = String(proc.bundleIdentifier() || "");
    wins = proc.windows();
  } catch (_) {
    continue;
  }
  for (let wIdx = 0; wIdx < wins.length; wIdx++) {
    try {
      const win = wins[wIdx];
      const minAttr = win.attributes.byName("AXMinimized");
      if (minAttr && minAttr.value() === true) {
        const title = String(win.name() || "");
        out.push({
          pid,
          axIndex: wIdx + 1,
          app,
          bundleId,
          title
        });
      }
    } catch (_) {}
  }
}
JSON.stringify(out);"#;
        let stdout = run_jxa(script)?;
        parse_minimized_windows_json(&stdout, Some(std::process::id()))
    }

    fn list_minimized_windows() -> Result<Vec<WindowInfo>, String> {
        let now = Instant::now();
        if let Ok(cache) = minimized_windows_cache().lock()
            && let Some(fresh) = cache.get_fresh(now)
        {
            return Ok(fresh);
        }

        let res = match list_minimized_windows_native() {
            Ok(list) => Ok(list),
            Err(err) => {
                eprintln!(
                    "[airdeck-diag] list_windows minimized native failed ({err}); falling back to JXA"
                );
                list_minimized_windows_jxa()
            }
        };

        if let Ok(ref list) = res
            && let Ok(mut cache) = minimized_windows_cache().lock()
        {
            cache.set(list.clone(), Instant::now());
        }

        res
    }

    pub fn list_windows() -> Result<Vec<WindowInfo>, String> {
        let started = Instant::now();
        let visible = match list_visible_windows_native() {
            Ok(list) => list,
            Err(err) => {
                eprintln!(
                    "[airdeck-diag] list_windows visible native failed ({err}); falling back to JXA"
                );
                let res = list_visible_windows_jxa();
                if res.is_err() {
                    eprintln!(
                        "[airdeck-diag] list_windows ms={}",
                        started.elapsed().as_millis()
                    );
                }
                res?
            }
        };

        let visible_count = visible.len();
        let min_res = list_minimized_windows();
        match &min_res {
            Ok(m) => eprintln!(
                "[airdeck-diag] list_windows visible={visible_count} minimised={}",
                m.len()
            ),
            Err(e) => eprintln!("[airdeck-diag] list_windows minimised lookup failed: {e}"),
        }
        let windows = merge_windows_with_minimized_result(visible, min_res);
        if let Ok(mut cache) = window_title_cache().lock() {
            cache.clear();
            for w in &windows {
                cache.insert(
                    w.id.clone(),
                    CachedWindowMeta {
                        title: w.title.clone(),
                        minimized: w.minimized,
                    },
                );
            }
        }
        eprintln!(
            "[airdeck-diag] list_windows ms={}",
            started.elapsed().as_millis()
        );
        Ok(windows)
    }

    pub fn focus_window(id: &str) -> Result<(), String> {
        let parsed = parse_window_id(id)?;
        let cached_title = window_title_cache()
            .lock()
            .ok()
            .and_then(|c| c.get(id).map(|m| m.title.clone()));
        match focus_window_native(&parsed, cached_title.as_deref()) {
            Ok(()) => Ok(()),
            Err(err) => {
                eprintln!(
                    "[airdeck-diag] focus_window native failed (id={id}, reason={err}); falling back to osascript"
                );
                let script = build_focus_window_script(&parsed, cached_title.as_deref())?;
                run_jxa(&script).map(|_| ())
            }
        }
    }

    /// The fist gesture MINIMISES the frontmost window (Cmd+M) so it stays recoverable from the
    /// switcher; the command keeps its historical name `close_window`.
    pub fn close_window() -> Result<(), String> {
        send_modified_key(Key::Meta, Key::Unicode('m'))?;
        // Let the minimise animation finish, then drop the cached minimised list so the window
        // shows up in the switcher immediately instead of after the 3 s cache expires.
        std::thread::sleep(Duration::from_millis(700));
        if let Ok(mut cache) = minimized_windows_cache().lock() {
            cache.invalidate();
        }
        Ok(())
    }

    pub fn new_window() -> Result<(), String> {
        send_modified_key(Key::Meta, Key::Unicode('n'))
    }

    /// Returns (pid, localised name) of the frontmost application via NSWorkspace. The AX
    /// system-wide `AXFocusedApplication` query is unreliable (AXError -25212), this is not.
    fn frontmost_app_pid_and_name() -> Result<(i32, String), String> {
        use objc2::msg_send;
        use objc2::rc::autoreleasepool;
        use objc2::runtime::{AnyClass, AnyObject};

        autoreleasepool(|_| {
            let ws_cls = AnyClass::get(c"NSWorkspace")
                .ok_or_else(|| "NSWorkspace class not found".to_string())?;
            // SAFETY: `+sharedWorkspace` returns a shared NSWorkspace*.
            let ws: *mut AnyObject = unsafe { msg_send![ws_cls, sharedWorkspace] };
            if ws.is_null() {
                return Err("NSWorkspace.sharedWorkspace returned null".to_string());
            }
            // SAFETY: `frontmostApplication` returns an autoreleased NSRunningApplication* or nil.
            let app: *mut AnyObject = unsafe { msg_send![ws, frontmostApplication] };
            if app.is_null() {
                return Err("No frontmost application".to_string());
            }
            // SAFETY: `app` is a valid NSRunningApplication*.
            let pid: i32 = unsafe { msg_send![app, processIdentifier] };
            let name_ns: *const c_void = unsafe { msg_send![app, localizedName] };
            Ok((pid, cf_string_to_rust(name_ns).trim().to_string()))
        })
    }

    fn window_action_inner(action: WindowActionKind) -> Result<(), String> {
        let (pid, app_title) = frontmost_app_pid_and_name()?;
        check_window_action_target_pid(pid, std::process::id(), &app_title)?;
        // SAFETY: `AXUIElementCreateApplication` returns a +1 retained AXUIElementRef or null.
        let app_el = CfRef::from_retained(unsafe { AXUIElementCreateApplication(pid) })
            .ok_or_else(|| format!("AXUIElementCreateApplication({pid}) returned null"))?;

        // Prefer the focused window, then the main window, then the first window.
        let mut win_el: Option<CfRef> = None;
        let mut last_err = 0;
        for attr_name in ["AXFocusedWindow", "AXMainWindow"] {
            let attr = cf_string(attr_name)?;
            let mut win_raw: CFTypeRef = std::ptr::null();
            // SAFETY: `app_el` and `attr` are valid CF/AX objects; `win_raw` receives +1 ref on success.
            let err = unsafe {
                AXUIElementCopyAttributeValue(app_el.as_ptr(), attr.as_ptr(), &raw mut win_raw)
            };
            if err == K_AX_ERROR_SUCCESS {
                if let Some(w) = CfRef::from_retained(win_raw) {
                    win_el = Some(w);
                    break;
                }
            } else {
                last_err = err;
            }
        }
        if win_el.is_none() {
            let attr = cf_string("AXWindows")?;
            let mut raw: CFTypeRef = std::ptr::null();
            // SAFETY: valid CF/AX objects; `raw` receives +1 ref on success.
            let err = unsafe {
                AXUIElementCopyAttributeValue(app_el.as_ptr(), attr.as_ptr(), &raw mut raw)
            };
            if err == K_AX_ERROR_SUCCESS {
                if let Some(arr) = CfRef::from_retained(raw) {
                    // SAFETY: only read after verifying the type id is CFArray.
                    if unsafe { CFGetTypeID(arr.as_ptr()) == CFArrayGetTypeID() }
                        && unsafe { CFArrayGetCount(arr.as_ptr()) } > 0
                    {
                        // SAFETY: index 0 < count; Get rule -> retain to own it.
                        let first = unsafe { CFArrayGetValueAtIndex(arr.as_ptr(), 0) };
                        if !first.is_null() {
                            // SAFETY: `first` is a valid CF object kept alive by `arr`; CFRetain gives us +1.
                            win_el = CfRef::from_retained(unsafe { CFRetain(first) });
                        }
                    }
                }
            } else {
                last_err = err;
            }
        }
        let win_el = win_el.ok_or_else(|| {
            format!("{app_title} has no usable window (AXError {last_err})")
        })?;

        match window_action_op(action) {
            WindowActionOp::PressButton {
                button_attr,
                action_name,
            } => {
                let attr = cf_string(button_attr)?;
                let mut btn_raw: CFTypeRef = std::ptr::null();
                // SAFETY: `win_el` and `attr` are valid CF/AX objects; `btn_raw` receives +1 ref on success.
                let btn_err = unsafe {
                    AXUIElementCopyAttributeValue(win_el.as_ptr(), attr.as_ptr(), &raw mut btn_raw)
                };
                if btn_err != K_AX_ERROR_SUCCESS {
                    return Err(format!(
                        "Focused window has no {button_attr} (AXError {btn_err})"
                    ));
                }
                let btn_el = CfRef::from_retained(btn_raw)
                    .ok_or_else(|| format!("Focused window {button_attr} is null"))?;
                let ax_action = cf_string(action_name)?;
                // SAFETY: `btn_el` and `ax_action` are valid CF/AX objects.
                let press_err =
                    unsafe { AXUIElementPerformAction(btn_el.as_ptr(), ax_action.as_ptr()) };
                if press_err != K_AX_ERROR_SUCCESS {
                    return Err(format!(
                        "AXUIElementPerformAction({action_name}) failed (AXError {press_err})"
                    ));
                }
                Ok(())
            }
            WindowActionOp::SetBoolAttr { attr, value } => {
                let attr_cf = cf_string(attr)?;
                // SAFETY: `kCFBooleanTrue` / `kCFBooleanFalse` are static CoreFoundation constants.
                let bool_ref = unsafe {
                    if value {
                        kCFBooleanTrue
                    } else {
                        kCFBooleanFalse
                    }
                };
                // SAFETY: `win_el`, `attr_cf`, and `bool_ref` are valid CF/AX objects.
                let set_err = unsafe {
                    AXUIElementSetAttributeValue(win_el.as_ptr(), attr_cf.as_ptr(), bool_ref)
                };
                if set_err != K_AX_ERROR_SUCCESS {
                    return Err(format!(
                        "AXUIElementSetAttributeValue({attr}={value}) failed (AXError {set_err})"
                    ));
                }
                std::thread::sleep(Duration::from_millis(700));
                if let Ok(mut cache) = minimized_windows_cache().lock() {
                    cache.invalidate();
                }
                Ok(())
            }
            WindowActionOp::SetMaximizeRect { zone, .. } => {
                let visible_bounds = match query_visible_display_bounds_cached() {
                    Some(bounds) => bounds,
                    None => {
                        let enigo = new_enigo()?;
                        let (disp_w, disp_h) = enigo
                            .main_display()
                            .map_err(|e| format!("Failed to query main display: {e}"))?;
                        DisplayBounds {
                            x: 0,
                            y: 0,
                            width: disp_w,
                            height: disp_h,
                            menu_bar_height: DEFAULT_MENU_BAR_HEIGHT,
                        }
                    }
                };
                let rect = compute_snap_rect(zone, visible_bounds, (0, 0));
                let ax_win = AxWindowElement(win_el);
                set_ax_window_geometry(&ax_win, (rect.x, rect.y), Some((rect.width, rect.height)))
            }
        }
    }

    pub fn window_action(action: WindowActionKind) -> Result<(), String> {
        let started_at = Instant::now();
        let kind = window_action_kind_label(action);
        let res = window_action_inner(action);
        let ms = started_at.elapsed().as_millis();
        match &res {
            Ok(()) => eprintln!("[airdeck-diag] window_action {kind} ok done ms={ms}"),
            Err(err) => eprintln!("[airdeck-diag] window_action {kind} err {err} ms={ms}"),
        }
        res
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RawVisibleFrame {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        primary_h: f64,
    }

    fn query_visible_display_bounds_native() -> Result<DisplayBounds, String> {
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject};

        let cls = AnyClass::get(c"NSScreen")
            .ok_or_else(|| "NSScreen class not found".to_string())?;
        // SAFETY: `+mainScreen` and `+screens` return autoreleased AppKit objects or nil.
        let main: *mut AnyObject = unsafe { msg_send![cls, mainScreen] };
        if main.is_null() {
            return Err("NSScreen.mainScreen is null".to_string());
        }
        let screens: *mut AnyObject = unsafe { msg_send![cls, screens] };
        let count: usize = if screens.is_null() {
            0
        } else {
            // SAFETY: `screens` is a valid NSArray*.
            unsafe { msg_send![screens, count] }
        };
        let primary: *mut AnyObject = if count > 0 {
            // SAFETY: `count > 0` guarantees index 0 is valid.
            unsafe { msg_send![screens, objectAtIndex: 0usize] }
        } else {
            main
        };
        if primary.is_null() {
            return Err("NSScreen primary screen is null".to_string());
        }
        // SAFETY: `main` and `primary` are valid NSScreen* instances.
        let vis: CGRect = unsafe { msg_send![main, visibleFrame] };
        let p_frame: CGRect = unsafe { msg_send![primary, frame] };
        appkit_visible_frame_to_display_bounds(
            vis.origin.x,
            vis.origin.y,
            vis.size.width,
            vis.size.height,
            p_frame.size.height,
        )
        .ok_or_else(|| "NSScreen visibleFrame produced invalid DisplayBounds".to_string())
    }

    fn query_visible_display_bounds() -> Option<DisplayBounds> {
        let script = r#"ObjC.import("AppKit");
const screens = $.NSScreen.screens;
const main = $.NSScreen.mainScreen;
const primary = screens && screens.count > 0 ? screens.objectAtIndex(0) : main;
if (!main || !primary) { throw new Error("No NSScreen available"); }
const vis = main.visibleFrame;
const pFrame = primary.frame;
JSON.stringify({
  x: Number(vis.origin.x),
  y: Number(vis.origin.y),
  w: Number(vis.size.width),
  h: Number(vis.size.height),
  primaryH: Number(pFrame.size.height)
});"#;
        let stdout = run_jxa(script).ok()?;
        let raw: RawVisibleFrame = serde_json::from_str(stdout.trim()).ok()?;
        appkit_visible_frame_to_display_bounds(raw.x, raw.y, raw.w, raw.h, raw.primary_h)
    }

    fn query_visible_display_bounds_cached() -> Option<DisplayBounds> {
        let now = Instant::now();
        if let Ok(cache) = visible_bounds_cache().lock()
            && let Some(fresh) = cache.get_fresh(now)
        {
            return Some(fresh);
        }

        let queried = match query_visible_display_bounds_native() {
            Ok(bounds) => Some(bounds),
            Err(err) => {
                eprintln!(
                    "[airdeck-diag] query_visible_display_bounds native NSScreen failed ({err}); falling back to JXA"
                );
                query_visible_display_bounds()
            }
        };

        if let Some(bounds) = queried
            && let Ok(mut cache) = visible_bounds_cache().lock()
        {
            cache.set(bounds, Instant::now());
        }
        queried
    }

    pub fn begin_window_drag(id: Option<&str>) -> Result<(), String> {
        let begin_t0 = Instant::now();

        // If a drag is already active, end it cleanly before starting the new drag.
        let has_active_drag = drag_state()
            .lock()
            .map_err(|_| "Drag state lock poisoned".to_string())?
            .is_some();
        if has_active_drag {
            let _ = end_window_drag(None);
        }

        let (spec, window_number) = if let Some(id_str) = id {
            let parsed = parse_window_id(id_str)?;
            let cached = window_title_cache()
                .lock()
                .ok()
                .and_then(|c| c.get(id_str).cloned());
            if cached.as_ref().is_some_and(|m| m.minimized) {
                return Err("Cannot drag a minimised window".to_string());
            }
            let cached_title = cached.map(|m| m.title);
            (
                resolve_drag_target_spec(Some(id_str), cached_title.as_deref(), None)?,
                Some(parsed.index),
            )
        } else {
            match topmost_visible_window_native() {
                Ok((top, win_num)) => (
                    resolve_drag_target_spec(None, None, Some(&top))?,
                    Some(win_num),
                ),
                Err(err) => {
                    eprintln!(
                        "[airdeck-diag] begin_window_drag topmost native lookup failed ({err}); falling back to list_windows script"
                    );
                    let windows = list_windows()?;
                    let top = windows.first();
                    let win_num = top.and_then(|w| parse_window_id(&w.id).ok().map(|p| p.index));
                    (resolve_drag_target_spec(None, None, top)?, win_num)
                }
            }
        };

        // On macOS, enigo::Mouse::main_display() calls CGDisplayPixelsWide/High, which returns
        // logical POINTS (measured 1512x982 on 3024x1964 Retina), matching System Events AX points.
        let enigo = new_enigo()?;
        let (disp_w, disp_h) = enigo
            .main_display()
            .map_err(|e| format!("Failed to query main display: {e}"))?;

        let (start_rect, target, ax_window, native) =
            match resolve_and_query_target_window_ax(&spec, window_number) {
                Ok((rect, target, ax)) => (rect, target, Some(ax), true),
                Err(err) if err.contains("minimised") => return Err(err),
                Err(err) => {
                    eprintln!(
                        "[airdeck-diag] begin_window_drag native AX failed (pid={}, reason={err}); falling back to JXA script",
                        spec.pid
                    );
                    let (rect, target) = query_target_window_ax(&spec)?;
                    (rect, target, None, false)
                }
            };

        let fallback_bounds = DisplayBounds {
            x: 0,
            y: 0,
            width: disp_w,
            height: disp_h,
            menu_bar_height: DEFAULT_MENU_BAR_HEIGHT,
        };
        let visible_bounds = query_visible_display_bounds_cached().unwrap_or(fallback_bounds);
        let generation = NEXT_DRAG_GENERATION.fetch_add(1, Ordering::Relaxed);
        let target_pid = target.pid;

        let mut guard = drag_state()
            .lock()
            .map_err(|_| "Drag state lock poisoned".to_string())?;
        *guard = Some(ActiveDrag {
            generation,
            target,
            ax_window,
            start_rect,
            display_bounds: fallback_bounds,
            visible_bounds,
            coalescer: MoveCoalescer::new(),
            started_at: Instant::now(),
            move_count: 0,
        });
        let begin_ms = begin_t0.elapsed().as_secs_f64() * 1000.0;
        eprintln!(
            "[airdeck-diag] begin_window_drag native={native}, begin_ms={begin_ms:.2}, pid={target_pid}"
        );
        Ok(())
    }

    pub async fn move_window_by(dx: f64, dy: f64) -> Result<(), String> {
        if !dx.is_finite() || !dy.is_finite() {
            return Err("Drag offset must be finite".to_string());
        }

        let (generation, target, mut cur_ax, start_xy, disp_wh, mut cur_coords) = {
            let mut guard = drag_state()
                .lock()
                .map_err(|_| "Drag state lock poisoned".to_string())?;
            let drag = guard
                .as_mut()
                .ok_or_else(|| "No window drag in progress".to_string())?;
            let now_ms = drag.started_at.elapsed().as_millis() as u64;
            let Some((adx, ady)) = drag.coalescer.submit(dx, dy, now_ms) else {
                return Ok(());
            };
            (
                drag.generation,
                drag.target.clone(),
                drag.ax_window.clone(),
                (drag.start_rect.x, drag.start_rect.y),
                (drag.display_bounds.width, drag.display_bounds.height),
                (adx, ady),
            )
        };

        tauri::async_runtime::spawn_blocking(move || loop {
            let still_active = drag_state()
                .lock()
                .map_err(|_| "Drag state lock poisoned".to_string())?
                .as_ref()
                .is_some_and(|d| d.generation == generation);
            if !still_active {
                return Ok(());
            }

            let target_pos = compute_drag_position(start_xy, disp_wh, cur_coords.0, cur_coords.1)?;
            let has_native = cur_ax.is_some();
            let set_t0 = Instant::now();
            let (res, invalidate_native) = apply_geometry_with_fallback(
                has_native,
                || {
                    let ax = cur_ax
                        .as_ref()
                        .ok_or_else(|| "Missing AX element".to_string())?;
                    if let Err(err) = set_ax_window_geometry(ax, target_pos, None) {
                        eprintln!(
                            "[airdeck-diag] move_window_by native AX set failed ({err}); falling back to script"
                        );
                        return Err(err);
                    }
                    Ok(())
                },
                || set_target_window_geometry(&target, target_pos, None),
            );
            let set_ms = set_t0.elapsed().as_secs_f64() * 1000.0;

            let mut guard = drag_state()
                .lock()
                .map_err(|_| "Drag state lock poisoned".to_string())?;
            let Some(drag) = guard.as_mut() else {
                return Ok(());
            };
            if drag.generation != generation {
                return Ok(());
            }
            if invalidate_native {
                drag.ax_window = None;
            }
            drag.move_count = drag.move_count.saturating_add(1);
            if drag.move_count.is_multiple_of(30) {
                let used_native = has_native && !invalidate_native;
                eprintln!(
                    "[airdeck-diag] move_window_by move=#{} native={used_native} set_ms={set_ms:.2}",
                    drag.move_count
                );
            }
            if let Err(err) = res {
                drag.coalescer.abort_in_flight();
                return Err(err);
            }
            match drag.coalescer.finish_one() {
                Some(next_coords) => {
                    cur_coords = next_coords;
                    cur_ax = drag.ax_window.clone();
                }
                None => return Ok(()),
            }
        })
        .await
        .map_err(|e| format!("Window move task failed: {e}"))?
    }

    pub fn end_window_drag(snap: Option<SnapZone>) -> Result<(), String> {
        let mut drag = {
            let mut guard = drag_state()
                .lock()
                .map_err(|_| "Drag state lock poisoned".to_string())?;
            guard
                .take()
                .ok_or_else(|| "No window drag in progress".to_string())?
        };

        let result = if let Some(zone) = snap {
            let rect = compute_snap_rect(
                zone,
                drag.visible_bounds,
                (drag.start_rect.width, drag.start_rect.height),
            );
            let has_native = drag.ax_window.is_some();
            if !has_native {
                eprintln!(
                    "[airdeck-diag] end_window_drag snap using script path (no native AX element)"
                );
            }
            let (res, invalidate_native) = apply_geometry_with_fallback(
                has_native,
                || {
                    let ax = drag
                        .ax_window
                        .as_ref()
                        .ok_or_else(|| "Missing AX element".to_string())?;
                    if let Err(err) = set_ax_window_geometry(
                        ax,
                        (rect.x, rect.y),
                        Some((rect.width, rect.height)),
                    ) {
                        eprintln!(
                            "[airdeck-diag] end_window_drag snap native AX set failed ({err}); falling back to script"
                        );
                        return Err(err);
                    }
                    Ok(())
                },
                || {
                    set_target_window_geometry(
                        &drag.target,
                        (rect.x, rect.y),
                        Some((rect.width, rect.height)),
                    )
                },
            );
            if invalidate_native {
                drag.ax_window = None;
            }
            res
        } else if let Some((adx, ady)) = drag.coalescer.take_final_pending() {
            let target_pos = compute_drag_position(
                (drag.start_rect.x, drag.start_rect.y),
                (drag.display_bounds.width, drag.display_bounds.height),
                adx,
                ady,
            )?;
            let has_native = drag.ax_window.is_some();
            if !has_native {
                eprintln!(
                    "[airdeck-diag] end_window_drag final move using script path (no native AX element)"
                );
            }
            let (res, invalidate_native) = apply_geometry_with_fallback(
                has_native,
                || {
                    let ax = drag
                        .ax_window
                        .as_ref()
                        .ok_or_else(|| "Missing AX element".to_string())?;
                    if let Err(err) = set_ax_window_geometry(ax, target_pos, None) {
                        eprintln!(
                            "[airdeck-diag] end_window_drag final move native AX set failed ({err}); falling back to script"
                        );
                        return Err(err);
                    }
                    Ok(())
                },
                || set_target_window_geometry(&drag.target, target_pos, None),
            );
            if invalidate_native {
                drag.ax_window = None;
            }
            res
        } else {
            Ok(())
        };

        drop(drag);
        result
    }

    pub fn launch_app(name: &str) -> Result<(), String> {
        validate_app_name(name)?;
        let output = Command::new("open")
            .arg("-a")
            .arg(name)
            .output()
            .map_err(|e| format!("Failed to run open: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("open -a failed: {}", stderr.trim()));
        }
        Ok(())
    }

    pub fn switch_desktop(direction: DesktopDirection) -> Result<(), String> {
        let script = desktop_switch_applescript(direction);
        let output = Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to run osascript: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(classify_osascript_error(&stderr));
        }
        Ok(())
    }

    pub fn mission_control(kind: MissionKind) -> Result<(), String> {
        let key = match kind {
            MissionKind::All => Key::UpArrow,
            MissionKind::App => Key::DownArrow,
        };
        send_modified_key(Key::Control, key)
    }
}

#[cfg(not(target_os = "macos"))]
mod macos {
    use super::*;

    fn unsupported() -> String {
        "Window Mode is only supported on macOS".to_string()
    }

    pub fn list_windows() -> Result<Vec<WindowInfo>, String> {
        Err(unsupported())
    }

    pub fn focus_window(_id: &str) -> Result<(), String> {
        Err(unsupported())
    }

    pub fn close_window() -> Result<(), String> {
        Err(unsupported())
    }

    pub fn new_window() -> Result<(), String> {
        Err(unsupported())
    }

    pub fn window_action(_action: WindowActionKind) -> Result<(), String> {
        Err(unsupported())
    }

    pub fn begin_window_drag(_id: Option<&str>) -> Result<(), String> {
        Err(unsupported())
    }

    pub async fn move_window_by(_dx: f64, _dy: f64) -> Result<(), String> {
        Err(unsupported())
    }

    pub fn end_window_drag(_snap: Option<SnapZone>) -> Result<(), String> {
        Err(unsupported())
    }

    pub fn launch_app(_name: &str) -> Result<(), String> {
        Err(unsupported())
    }

    pub fn switch_desktop(_direction: DesktopDirection) -> Result<(), String> {
        Err(unsupported())
    }

    pub fn mission_control(_kind: MissionKind) -> Result<(), String> {
        Err(unsupported())
    }
}

#[tauri::command]
pub async fn list_windows() -> Result<Vec<WindowInfo>, String> {
    tauri::async_runtime::spawn_blocking(macos::list_windows)
        .await
        .map_err(|e| format!("list_windows task failed: {e}"))?
}

#[tauri::command]
pub async fn focus_window(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || macos::focus_window(&id))
        .await
        .map_err(|e| format!("focus_window task failed: {e}"))?
}

#[tauri::command]
pub async fn close_window() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(macos::close_window)
        .await
        .map_err(|e| format!("close_window task failed: {e}"))?
}

#[tauri::command]
pub async fn new_window() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(macos::new_window)
        .await
        .map_err(|e| format!("new_window task failed: {e}"))?
}

#[tauri::command]
pub async fn window_action(action: WindowActionKind) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || macos::window_action(action))
        .await
        .map_err(|e| format!("window_action task failed: {e}"))?
}

#[tauri::command]
pub async fn begin_window_drag(id: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || macos::begin_window_drag(id.as_deref()))
        .await
        .map_err(|e| format!("begin_window_drag task failed: {e}"))?
}

#[tauri::command]
pub async fn move_window_by(dx: f64, dy: f64) -> Result<(), String> {
    macos::move_window_by(dx, dy).await
}

/// Synchronous helper for internal Rust callers (`mode`, `tray`, `wmode`).
pub fn end_window_drag(snap: Option<SnapZone>) -> Result<(), String> {
    macos::end_window_drag(snap)
}

pub mod cmd {
    use super::*;

    #[tauri::command]
    pub async fn end_window_drag(snap: Option<SnapZone>) -> Result<(), String> {
        tauri::async_runtime::spawn_blocking(move || macos::end_window_drag(snap))
            .await
            .map_err(|e| format!("end_window_drag task failed: {e}"))?
    }
}

#[tauri::command]
pub fn launch_app(name: String) -> Result<(), String> {
    macos::launch_app(&name)
}

#[tauri::command]
pub fn switch_desktop(direction: DesktopDirection) -> Result<(), String> {
    macos::switch_desktop(direction)
}

#[tauri::command]
pub fn mission_control(kind: MissionKind) -> Result<(), String> {
    macos::mission_control(kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_id_format_and_parse_round_trip() {
        let id = format_window_id(1234, 2, "AirDeck — Main");
        let parsed = parse_window_id(&id).expect("valid id");
        assert_eq!(parsed.pid, 1234);
        assert_eq!(parsed.index, 2);
        assert!(!parsed.title_hash.is_empty());

        // Deterministic across calls
        assert_eq!(id, format_window_id(1234, 2, "AirDeck — Main"));
        // Different title produces different hash
        assert_ne!(id, format_window_id(1234, 2, "Other Title"));
    }

    #[test]
    fn window_id_parse_rejects_malformed_inputs() {
        assert!(parse_window_id("").is_err());
        assert!(parse_window_id("123:1").is_err());
        assert!(parse_window_id("123:1:abcd:extra").is_err());
        assert!(parse_window_id("0:1:abcd").is_err());
        assert!(parse_window_id("abc:1:abcd").is_err());
        assert!(parse_window_id("123:0:abcd").is_err());
        assert!(parse_window_id("123:1:").is_err());
        assert!(parse_window_id("123:1:zzzz").is_err());
    }

    #[test]
    fn escape_applescript_string_handles_quotes_backslashes_and_newlines() {
        assert_eq!(escape_applescript_string(r#"a"b\c"#), r#"a\"b\\c"#);
        assert_eq!(escape_applescript_string("line1\nline2\r"), "line1 line2 ");
    }

    #[test]
    fn validate_app_name_allows_safe_names_and_rejects_unsafe_ones() {
        assert!(validate_app_name("Safari").is_ok());
        assert!(validate_app_name("Visual Studio Code").is_ok());
        assert!(validate_app_name("Notes.app").is_ok());
        assert!(validate_app_name("Sublime-Text 4").is_ok());
        assert!(validate_app_name(&"a".repeat(40)).is_ok());

        assert!(validate_app_name("").is_err());
        assert!(validate_app_name("   ").is_err());
        assert!(validate_app_name(&"a".repeat(41)).is_err());
        assert!(validate_app_name("../Safari").is_err());
        assert!(validate_app_name("/Applications/Safari.app").is_err());
        assert!(validate_app_name("Safari; rm -rf /").is_err());
        assert!(validate_app_name("Safari$(whoami)").is_err());
        assert!(validate_app_name("-a").is_err());
        assert!(validate_app_name("..").is_err());
    }

    #[test]
    fn compute_drag_position_applies_normalized_offset_to_display_size() {
        let pos = compute_drag_position((100, 200), (1920, 1080), 0.25, -0.10).unwrap();
        assert_eq!(pos, (100 + 480, 200 - 108));

        assert!(compute_drag_position((0, 0), (1920, 1080), f64::NAN, 0.0).is_err());
        assert!(compute_drag_position((0, 0), (1920, 1080), 0.0, f64::INFINITY).is_err());
        assert!(compute_drag_position((0, 0), (0, 1080), 0.1, 0.1).is_err());
    }

    #[test]
    fn compute_snap_rect_handles_all_zones_with_menu_bar() {
        let bounds = DisplayBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            menu_bar_height: 25,
        };
        assert_eq!(
            compute_snap_rect(SnapZone::Left, bounds, (800, 600)),
            Rect {
                x: 0,
                y: 25,
                width: 960,
                height: 1055,
            }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Right, bounds, (800, 600)),
            Rect {
                x: 960,
                y: 25,
                width: 960,
                height: 1055,
            }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Maximize, bounds, (800, 600)),
            Rect {
                x: 0,
                y: 25,
                width: 1920,
                height: 1055,
            }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Center, bounds, (800, 600)),
            Rect {
                x: 560,
                y: 25 + (1055 - 600) / 2,
                width: 800,
                height: 600,
            }
        );
    }

    #[test]
    fn compute_snap_rect_handles_all_10_zones_on_visible_frame() {
        // Visible frame already excludes menu bar (38pt) and Dock (60pt bottom, 70pt left)
        let vis = DisplayBounds {
            x: 70,
            y: 38,
            width: 1442,
            height: 884,
            menu_bar_height: 0,
        };
        assert_eq!(
            compute_snap_rect(SnapZone::TopLeft, vis, (800, 600)),
            Rect { x: 70, y: 38, width: 721, height: 442 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Top, vis, (800, 600)),
            Rect { x: 70, y: 38, width: 1442, height: 442 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::TopRight, vis, (800, 600)),
            Rect { x: 70 + 721, y: 38, width: 721, height: 442 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Left, vis, (800, 600)),
            Rect { x: 70, y: 38, width: 721, height: 884 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Right, vis, (800, 600)),
            Rect { x: 70 + 721, y: 38, width: 721, height: 884 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::BottomLeft, vis, (800, 600)),
            Rect { x: 70, y: 38 + 442, width: 721, height: 442 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Bottom, vis, (800, 600)),
            Rect { x: 70, y: 38 + 442, width: 1442, height: 442 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::BottomRight, vis, (800, 600)),
            Rect { x: 70 + 721, y: 38 + 442, width: 721, height: 442 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Maximize, vis, (800, 600)),
            Rect { x: 70, y: 38, width: 1442, height: 884 }
        );
        assert_eq!(
            compute_snap_rect(SnapZone::Center, vis, (800, 600)),
            Rect {
                x: 70 + (1442 - 800) / 2,
                y: 38 + (884 - 600) / 2,
                width: 800,
                height: 600,
            }
        );

        // Odd dimensions: halves must sum to full width/height without gaps
        let odd = DisplayBounds {
            x: 0,
            y: 25,
            width: 1001,
            height: 701,
            menu_bar_height: 0,
        };
        let tl = compute_snap_rect(SnapZone::TopLeft, odd, (400, 300));
        let br = compute_snap_rect(SnapZone::BottomRight, odd, (400, 300));
        assert_eq!(tl.width + br.width, 1001);
        assert_eq!(tl.height + br.height, 701);
        assert_eq!(br.x, odd.x + tl.width);
        assert_eq!(br.y, odd.y + tl.height);
    }

    #[test]
    fn appkit_visible_frame_converts_to_ax_top_left_coords() {
        // Primary 1512x982, 38pt menu bar at top, 60pt Dock at bottom
        let b = appkit_visible_frame_to_display_bounds(0.0, 60.0, 1512.0, 884.0, 982.0)
            .expect("valid visible frame");
        assert_eq!(
            b,
            DisplayBounds {
                x: 0,
                y: 38,
                width: 1512,
                height: 884,
                menu_bar_height: 0,
            }
        );

        // Dock on left (70pt), 38pt menu bar at top
        let left_dock =
            appkit_visible_frame_to_display_bounds(70.0, 0.0, 1442.0, 944.0, 982.0)
                .expect("valid left dock");
        assert_eq!(
            left_dock,
            DisplayBounds {
                x: 70,
                y: 38,
                width: 1442,
                height: 944,
                menu_bar_height: 0,
            }
        );

        // Rejects non-positive or non-finite values
        assert!(appkit_visible_frame_to_display_bounds(0.0, 0.0, 0.0, 900.0, 982.0).is_none());
        assert!(appkit_visible_frame_to_display_bounds(0.0, 0.0, 1000.0, 900.0, f64::NAN).is_none());
    }

    #[test]
    fn desktop_switch_applescript_uses_control_arrow_key_codes() {
        assert_eq!(
            desktop_switch_applescript(DesktopDirection::Left),
            r#"tell application "System Events" to key code 123 using control down"#
        );
        assert_eq!(
            desktop_switch_applescript(DesktopDirection::Right),
            r#"tell application "System Events" to key code 124 using control down"#
        );
    }

    #[test]
    fn drag_throttle_enforces_30hz_and_coalesces_pending_moves() {
        let mut throttle = DragThrottle::new();

        // First move goes through immediately
        assert_eq!(throttle.submit(0.1, 0.2, 1000), Some((0.1, 0.2)));
        assert_eq!(throttle.take_pending(), None);

        // Moves within 34ms are throttled and coalesced to latest
        assert_eq!(throttle.submit(0.2, 0.3, 1010), None);
        assert_eq!(throttle.submit(0.3, 0.4, 1025), None);
        assert_eq!(throttle.take_pending(), Some((0.3, 0.4)));

        // Re-submit at 1030 (still < 1034), then at 1034 goes through
        assert_eq!(throttle.submit(0.35, 0.45, 1030), None);
        assert_eq!(throttle.submit(0.4, 0.5, 1034), Some((0.4, 0.5)));
        assert_eq!(throttle.take_pending(), None);
    }

    #[test]
    fn parse_windows_output_sorts_frontmost_first_and_caps_at_9() {
        let mut lines = Vec::new();
        for i in 1..=15 {
            let front = if i == 5 { "true" } else { "false" };
            lines.push(format!(
                "v2\x1f{}\x1f{}\x1fApp{}\x1fcom.example.app{}\x1f{}\x1f100\x1f50\x1f800\x1f600\x1fWindow {}",
                100 + i,
                1,
                i,
                i,
                front,
                i
            ));
        }
        let raw = lines.join("\x1e");
        let parsed = parse_windows_output(&raw, Some((1600, 1000)));
        assert_eq!(parsed.len(), 9);
        assert!(parsed[0].frontmost);
        assert_eq!(parsed[0].app, "App5");
        assert_eq!(parsed[0].bundle_id.as_deref(), Some("com.example.app5"));
        assert_eq!(
            parsed[0].bounds,
            Some(NormRect {
                x: 100.0 / 1600.0,
                y: 50.0 / 1000.0,
                w: 800.0 / 1600.0,
                h: 600.0 / 1000.0,
            })
        );
        assert!(!parsed[1].frontmost);
    }

    #[test]
    fn parse_windows_json_preserves_z_order_filters_and_caps_at_9() {
        let json = r#"{
            "display": { "w": 1512, "h": 982 },
            "windows": [
                { "pid": 458, "windowNumber": 6, "owner": "Window Server", "title": "Menubar", "bundleId": "", "layer": 24, "alpha": 1.0, "activationPolicy": 2, "bounds": { "x": 0, "y": 0, "w": 1512, "h": 33 } },
                { "pid": 999, "windowNumber": 10, "owner": "airdeck", "title": "AirDeck HUD", "bundleId": "com.airdeck.app", "layer": 0, "alpha": 1.0, "activationPolicy": 1, "bounds": { "x": 0, "y": 0, "w": 1512, "h": 982 } },
                { "pid": 888, "windowNumber": 11, "owner": "Helper", "title": "AirDeck Settings", "bundleId": "com.airdeck.helper", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 100, "y": 100, "w": 400, "h": 400 } },
                { "pid": 777, "windowNumber": 12, "owner": "BgAgent", "title": "Hidden", "bundleId": "com.bg.agent", "layer": 0, "alpha": 1.0, "activationPolicy": 2, "bounds": { "x": 0, "y": 0, "w": 300, "h": 300 } },
                { "pid": 101, "windowNumber": 13, "owner": "Invisible", "title": "ZeroAlpha", "bundleId": "", "layer": 0, "alpha": 0.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 300, "h": 300 } },
                { "pid": 102, "windowNumber": 14, "owner": "Tiny", "title": "TooNarrow", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 79, "h": 100 } },
                { "pid": 103, "windowNumber": 15, "owner": "Tiny2", "title": "TooShort", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 100, "h": 59 } },
                { "pid": 201, "windowNumber": 501, "owner": "Google Chrome", "title": "Docs", "bundleId": "com.google.Chrome", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 33, "w": 1512, "h": 888 } },
                { "pid": 202, "windowNumber": 502, "owner": "Finder", "title": "Downloads", "bundleId": "com.apple.finder", "layer": 0, "alpha": 0.9, "activationPolicy": 0, "bounds": { "x": 100, "y": 100, "w": 80, "h": 60 } },
                { "pid": 203, "windowNumber": 503, "owner": "Terminal", "title": "zsh", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 20, "y": 40, "w": 600, "h": 400 } },
                { "pid": 204, "windowNumber": 504, "owner": "App4", "title": "W4", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 200, "h": 200 } },
                { "pid": 205, "windowNumber": 505, "owner": "App5", "title": "W5", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 200, "h": 200 } },
                { "pid": 206, "windowNumber": 506, "owner": "App6", "title": "W6", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 200, "h": 200 } },
                { "pid": 207, "windowNumber": 507, "owner": "App7", "title": "W7", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 200, "h": 200 } },
                { "pid": 208, "windowNumber": 508, "owner": "App8", "title": "W8", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 200, "h": 200 } },
                { "pid": 209, "windowNumber": 509, "owner": "App9", "title": "W9", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 200, "h": 200 } },
                { "pid": 210, "windowNumber": 510, "owner": "App10", "title": "W10", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 200, "h": 200 } }
            ]
        }"#;

        let parsed = parse_windows_json(json, Some(5555)).expect("valid json");
        assert_eq!(parsed.len(), 9);
        assert_eq!(parsed[0].app, "Google Chrome");
        assert!(parsed[0].frontmost);
        assert_eq!(parsed[0].id, format_window_id(201, 501, "Docs"));
        assert_eq!(parsed[0].bundle_id.as_deref(), Some("com.google.Chrome"));
        assert_eq!(
            parsed[0].bounds,
            Some(NormRect {
                x: 0.0,
                y: 33.0 / 982.0,
                w: 1.0,
                h: 888.0 / 982.0,
            })
        );

        assert_eq!(parsed[1].app, "Finder");
        assert!(!parsed[1].frontmost);
        assert_eq!(parsed[2].app, "Terminal");
        assert_eq!(parsed[2].bundle_id, None);
        assert_eq!(parsed[8].app, "App9");
    }

    #[test]
    fn parse_windows_json_excludes_own_pid() {
        let json = r#"{
            "display": { "w": 1512, "h": 982 },
            "windows": [
                { "pid": 5555, "windowNumber": 100, "owner": "SomethingElse", "title": "Main", "bundleId": "", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 500, "h": 500 } },
                { "pid": 6666, "windowNumber": 101, "owner": "Safari", "title": "Home", "bundleId": "com.apple.Safari", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 0, "w": 500, "h": 500 } }
            ]
        }"#;
        let parsed = parse_windows_json(json, Some(5555)).expect("valid json");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].app, "Safari");
        assert!(parsed[0].frontmost);
    }

    #[test]
    fn title_matching_resolves_by_exact_title_or_hash_or_falls_back_to_first() {
        let titles = ["Inbox", "AirDeck — Main", "Settings"];
        let id = format_window_id(123, 456, "AirDeck — Main");
        let parsed = parse_window_id(&id).unwrap();

        assert!(title_matches_hash("AirDeck — Main", &parsed.title_hash));
        assert!(!title_matches_hash("Other", &parsed.title_hash));

        // Exact title match
        assert_eq!(
            find_matching_window_index(&titles, Some("AirDeck — Main"), &parsed.title_hash),
            Some(1)
        );
        // Hash-only match (no cached title)
        assert_eq!(
            find_matching_window_index(&titles, None, &parsed.title_hash),
            Some(1)
        );
        // No match -> fallback to first window (0)
        assert_eq!(
            find_matching_window_index(&titles, Some("Missing"), "deadbeef"),
            Some(0)
        );
        // Empty list -> None
        assert_eq!(
            find_matching_window_index(&[], None, &parsed.title_hash),
            None
        );
    }

    #[test]
    fn parse_windows_output_handles_unreadable_bounds_clamping_and_v1_records() {
        let raw = [
            // v2 with out-of-range coordinates (should clamp to 0..1)
            "v2\x1f101\x1f1\x1fSafari\x1fcom.apple.Safari\x1ftrue\x1f-50\x1f0\x1f2000\x1f1200\x1fHome",
            // v2 with unreadable bounds (missing value / empty) -> bounds: None
            "v2\x1f102\x1f1\x1fNotes\x1fcom.apple.Notes\x1ffalse\x1f\x1f\x1f\x1f\x1fScratch",
            // v2 with zero width -> bounds: None
            "v2\x1f103\x1f1\x1fFinder\x1fcom.apple.finder\x1ffalse\x1f10\x1f20\x1f0\x1f400\x1fDesktop",
            // v1 legacy record -> bounds: None
            "104\x1f1\x1fPreview\x1fcom.apple.Preview\x1ffalse\x1fDoc.pdf",
        ]
        .join("\x1e");

        let parsed = parse_windows_output(&raw, Some((1000, 1000)));
        assert_eq!(parsed.len(), 4);
        assert_eq!(
            parsed[0].bounds,
            Some(NormRect {
                x: 0.0,
                y: 0.0,
                w: 1.0,
                h: 1.0,
            })
        );
        assert_eq!(parsed[1].app, "Notes");
        assert_eq!(parsed[1].bounds, None);
        assert_eq!(parsed[2].app, "Finder");
        assert_eq!(parsed[2].bounds, None);
        assert_eq!(parsed[3].app, "Preview");
        assert_eq!(parsed[3].bounds, None);

        // Without display size, v2 bounds also fall back to None
        let no_disp = parse_windows_output(&raw, None);
        assert!(no_disp.iter().all(|w| w.bounds.is_none()));
    }

    #[test]
    fn classify_osascript_error_detects_accessibility_and_automation_denials() {
        let auto_err = classify_osascript_error(
            "execution error: Not authorized to send Apple events to System Events. (-1743)",
        );
        assert!(auto_err.contains("Automation"));
        assert!(auto_err.contains("-1743"));

        let ax_err = classify_osascript_error(
            "execution error: System Events got an error: osascript is not allowed assistive access. (-1719)",
        );
        assert!(ax_err.contains("Accessibility"));

        let generic = classify_osascript_error("some other failure");
        assert_eq!(generic, "osascript failed: some other failure");
    }

    #[test]
    fn parse_window_rect_output_parses_four_integers() {
        assert_eq!(
            parse_window_rect_output("120, 45, 1024, 768\n").unwrap(),
            Rect {
                x: 120,
                y: 45,
                width: 1024,
                height: 768,
            }
        );
        assert!(parse_window_rect_output("120, 45, 1024").is_err());
        assert!(parse_window_rect_output("abc, 45, 1024, 768").is_err());
    }

    #[test]
    fn resolve_drag_target_spec_handles_explicit_id_and_topmost_fallback() {
        let id = format_window_id(4242, 99, "Design Doc");
        let parsed = parse_window_id(&id).unwrap();

        // Explicit id with cached title
        let spec = resolve_drag_target_spec(Some(&id), Some("Design Doc"), None).unwrap();
        assert_eq!(
            spec,
            DragTargetSpec {
                pid: 4242,
                expected_title: Some("Design Doc".to_string()),
                title_hash: parsed.title_hash.clone(),
            }
        );

        // Explicit id without cached title
        let spec_no_cache = resolve_drag_target_spec(Some(&id), None, None).unwrap();
        assert_eq!(
            spec_no_cache,
            DragTargetSpec {
                pid: 4242,
                expected_title: None,
                title_hash: parsed.title_hash,
            }
        );

        // Malformed id -> clear Err
        assert!(resolve_drag_target_spec(Some("bad-id"), None, None).is_err());

        // id = None -> uses topmost visible window
        let topmost = WindowInfo {
            id: format_window_id(7777, 12, "Terminal"),
            app: "Terminal".to_string(),
            title: "Terminal".to_string(),
            bundle_id: None,
            frontmost: true,
            bounds: None,
            minimized: false,
        };
        let from_topmost = resolve_drag_target_spec(None, None, Some(&topmost)).unwrap();
        assert_eq!(from_topmost.pid, 7777);
        assert_eq!(from_topmost.expected_title.as_deref(), Some("Terminal"));

        // id = None and no topmost -> clear Err
        assert!(resolve_drag_target_spec(None, None, None).is_err());
    }

    #[test]
    fn select_topmost_window_from_json_skips_airdeck_and_returns_first_visible() {
        let json = r#"{
            "display": { "w": 1512, "h": 982 },
            "windows": [
                { "pid": 5555, "windowNumber": 10, "owner": "airdeck", "title": "HUD", "bundleId": "com.airdeck.app", "layer": 0, "alpha": 1.0, "activationPolicy": 1, "bounds": { "x": 0, "y": 0, "w": 1512, "h": 982 } },
                { "pid": 201, "windowNumber": 501, "owner": "Finder", "title": "Downloads", "bundleId": "com.apple.finder", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 100, "y": 100, "w": 600, "h": 400 } },
                { "pid": 202, "windowNumber": 502, "owner": "Safari", "title": "Docs", "bundleId": "com.apple.Safari", "layer": 0, "alpha": 1.0, "activationPolicy": 0, "bounds": { "x": 0, "y": 33, "w": 1200, "h": 800 } }
            ]
        }"#;
        let top = select_topmost_window_from_json(json, Some(5555)).expect("topmost window");
        assert_eq!(top.app, "Finder");
        assert_eq!(top.title, "Downloads");

        let empty_json = r#"{"display": {"w": 1512, "h": 982}, "windows": []}"#;
        assert!(select_topmost_window_from_json(empty_json, Some(5555)).is_err());
    }

    #[test]
    fn find_target_window_index_resolves_by_title_hash_and_fallback_index() {
        let titles = ["Inbox", "AirDeck — Main", "Settings"];
        let id = format_window_id(123, 456, "AirDeck — Main");
        let parsed = parse_window_id(&id).unwrap();

        // Exact title match
        assert_eq!(
            find_target_window_index(&titles, Some("AirDeck — Main"), &parsed.title_hash, Some(1)),
            Some(1)
        );
        // Hash match when cached title is absent
        assert_eq!(
            find_target_window_index(&titles, None, &parsed.title_hash, Some(1)),
            Some(1)
        );
        // Title changed during drag -> falls back to 1-based AX index (3 -> index 2)
        assert_eq!(
            find_target_window_index(&titles, Some("Old Title"), "deadbeef", Some(3)),
            Some(2)
        );
        // Untitled windows -> uses 1-based fallback index if that slot is also untitled
        let untitled = ["", "", "Doc"];
        let empty_hash = format!("{:08x}", fnv1a_32(""));
        assert_eq!(
            find_target_window_index(&untitled, Some(""), &empty_hash, Some(2)),
            Some(1)
        );
        // Empty list -> None
        assert_eq!(
            find_target_window_index(&[], Some("Anything"), &parsed.title_hash, Some(1)),
            None
        );
    }

    #[test]
    fn parse_minimized_windows_json_extracts_minimized_and_filters_airdeck() {
        let json = r#"[
            { "pid": 5555, "axIndex": 1, "app": "AirDeck", "bundleId": "com.airdeck.app", "title": "Settings" },
            { "pid": 301, "axIndex": 1, "app": "Safari", "bundleId": "com.apple.Safari", "title": "Untitled" },
            { "pid": 301, "axIndex": 2, "app": "Safari", "bundleId": "com.apple.Safari", "title": "Untitled" },
            { "pid": 302, "axIndex": 1, "app": "Notes", "bundleId": "", "title": "Scratchpad" }
        ]"#;
        let wins = parse_minimized_windows_json(json, Some(5555)).expect("valid minimized json");
        assert_eq!(wins.len(), 3);

        assert_eq!(wins[0].app, "Safari");
        assert_eq!(wins[0].title, "Untitled");
        assert_eq!(wins[0].bundle_id.as_deref(), Some("com.apple.Safari"));
        assert!(!wins[0].frontmost);
        assert!(wins[0].bounds.is_none());
        assert!(wins[0].minimized);

        assert_eq!(wins[1].app, "Safari");
        assert_eq!(wins[1].title, "Untitled");
        assert_ne!(wins[0].id, wins[1].id, "equal-title minimized windows must have distinct ids");
        let p0 = parse_window_id(&wins[0].id).expect("parse id 0");
        let p1 = parse_window_id(&wins[1].id).expect("parse id 1");
        assert_eq!(p0.pid, 301);
        assert_eq!(p1.pid, 301);
        assert_ne!(p0.index, p1.index);

        assert_eq!(wins[2].app, "Notes");
        assert_eq!(wins[2].bundle_id, None);
        assert!(wins[2].minimized);
        assert!(wins[2].bounds.is_none());
    }

    #[test]
    fn ttl_cache_invalidate_forces_a_miss() {
        let mut cache: TtlCache<u32> = TtlCache::new(Duration::from_secs(60));
        let now = Instant::now();
        cache.set(7, now);
        assert_eq!(cache.get_fresh(now), Some(7));
        cache.invalidate();
        assert_eq!(cache.get_fresh(now), None);
    }

    #[test]
    fn merge_windows_caps_at_9_with_visible_priority() {
        let make_win = |i: usize, minimized: bool| WindowInfo {
            id: format_window_id(100 + i as u32, i + 1, &format!("Win {i}")),
            app: "App".to_string(),
            title: format!("Win {i}"),
            bundle_id: None,
            frontmost: !minimized && i == 0,
            bounds: if minimized { None } else { Some(NormRect { x: 0.0, y: 0.0, w: 0.5, h: 0.5 }) },
            minimized,
        };

        let visible_7: Vec<_> = (0..7).map(|i| make_win(i, false)).collect();
        let minimized_5: Vec<_> = (10..15).map(|i| make_win(i, true)).collect();
        let merged = merge_windows(visible_7, minimized_5);
        assert_eq!(merged.len(), 9);
        // 5 minimised exist -> 3 reserved slots, so 6 visible + 3 minimised.
        assert_eq!(merged.iter().filter(|w| !w.minimized).count(), 6);
        assert_eq!(merged.iter().filter(|w| w.minimized).count(), 3);
        assert!(!merged[5].minimized);
        assert!(merged[6].minimized);
        assert!(merged[8].minimized);

        // With a full visible list, up to RESERVED_MINIMIZED_SLOTS slots go to minimised windows.
        let visible_9: Vec<_> = (0..9).map(|i| make_win(i, false)).collect();
        let minimized_2: Vec<_> = (10..12).map(|i| make_win(i, true)).collect();
        let merged_full = merge_windows(visible_9, minimized_2);
        assert_eq!(merged_full.len(), 9);
        assert_eq!(merged_full.iter().filter(|w| w.minimized).count(), 2);
        assert_eq!(merged_full.iter().filter(|w| !w.minimized).count(), 7);

        let visible_9b: Vec<_> = (0..9).map(|i| make_win(i, false)).collect();
        let minimized_5b: Vec<_> = (10..15).map(|i| make_win(i, true)).collect();
        let merged_cap = merge_windows(visible_9b, minimized_5b);
        assert_eq!(merged_cap.len(), 9);
        assert_eq!(merged_cap.iter().filter(|w| w.minimized).count(), RESERVED_MINIMIZED_SLOTS);
    }

    #[test]
    fn merge_windows_with_minimized_result_returns_visible_on_error() {
        let vis = vec![WindowInfo {
            id: format_window_id(200, 1, "Editor"),
            app: "Code".to_string(),
            title: "Editor".to_string(),
            bundle_id: Some("com.microsoft.VSCode".to_string()),
            frontmost: true,
            bounds: Some(NormRect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 }),
            minimized: false,
        }];
        let merged = merge_windows_with_minimized_result(vis.clone(), Err("Automation denied".to_string()));
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].id, vis[0].id);
        assert!(!merged[0].minimized);
    }

    #[test]
    fn resolve_drag_target_spec_rejects_minimized_topmost() {
        let minimized_top = WindowInfo {
            id: format_window_id(7777, 1, "Terminal"),
            app: "Terminal".to_string(),
            title: "Terminal".to_string(),
            bundle_id: None,
            frontmost: false,
            bounds: None,
            minimized: true,
        };
        assert!(resolve_drag_target_spec(None, None, Some(&minimized_top)).is_err());
    }

    #[test]
    fn build_focus_window_script_restores_minimized_before_activate_and_raise() {
        let id = format_window_id(4242, 2, "Notes");
        let parsed = parse_window_id(&id).unwrap();
        let script = build_focus_window_script(&parsed, Some("Notes")).expect("script");
        let min_idx = script.find("AXMinimized").expect("checks AXMinimized");
        let restore_idx = script.find("= false").expect("restores AXMinimized = false");
        let front_idx = script.find("targetProc.frontmost = true").expect("activates app");
        let raise_idx = script.find("AXRaise").expect("raises window");
        assert!(min_idx < restore_idx);
        assert!(restore_idx < front_idx);
        assert!(front_idx < raise_idx);
        assert!(script.contains("expectedIndex = 2"));
    }

    #[test]
    fn move_coalescer_enforces_single_flight_and_latest_wins() {
        let mut c = MoveCoalescer::new();
        // First submit dispatches immediately and marks in_flight.
        assert_eq!(c.submit(0.1, 0.2, 0), Some((0.1, 0.2)));
        // While in_flight, subsequent submits coalesce to latest-wins regardless of timestamp.
        assert_eq!(c.submit(0.3, 0.4, 40), None);
        assert_eq!(c.submit(0.5, 0.6, 80), None);
        // finish_one returns the latest coalesced move and stays in_flight.
        assert_eq!(c.finish_one(), Some((0.5, 0.6)));
        // Next submit while still in_flight is coalesced.
        assert_eq!(c.submit(0.7, 0.8, 120), None);
        assert_eq!(c.finish_one(), Some((0.7, 0.8)));
        // When no more pending moves exist, finish_one clears in_flight.
        assert_eq!(c.finish_one(), None);
        // Now a new submit after 34ms dispatches again.
        assert_eq!(c.submit(0.9, 1.0, 120), Some((0.9, 1.0)));
    }

    #[test]
    fn move_coalescer_take_final_pending_prefers_latest_coalesced() {
        let mut c = MoveCoalescer::new();
        assert_eq!(c.submit(0.1, 0.1, 0), Some((0.1, 0.1)));
        assert_eq!(c.submit(0.2, 0.2, 10), None);
        assert_eq!(c.take_final_pending(), Some((0.2, 0.2)));
        assert_eq!(c.take_final_pending(), None);

        // When not in flight, throttled moves are still returned by take_final_pending.
        let mut c2 = MoveCoalescer::new();
        assert_eq!(c2.submit(0.1, 0.1, 0), Some((0.1, 0.1)));
        assert_eq!(c2.finish_one(), None);
        assert_eq!(c2.submit(0.3, 0.3, 10), None);
        assert_eq!(c2.take_final_pending(), Some((0.3, 0.3)));
    }

    #[test]
    fn apply_geometry_with_fallback_selects_and_falls_back_once() {
        let mut script_calls = 0;
        let (res, invalidate) = apply_geometry_with_fallback(
            true,
            || Ok(()),
            || {
                script_calls += 1;
                Ok(())
            },
        );
        assert!(res.is_ok());
        assert!(!invalidate);
        assert_eq!(script_calls, 0);

        let mut script_calls = 0;
        let (res, invalidate) = apply_geometry_with_fallback(
            true,
            || Err("AXError -25204".to_string()),
            || {
                script_calls += 1;
                Ok(())
            },
        );
        assert!(res.is_ok());
        assert!(invalidate);
        assert_eq!(script_calls, 1);

        let mut script_calls = 0;
        let (res, invalidate) = apply_geometry_with_fallback(
            true,
            || Err("AXError -25204".to_string()),
            || {
                script_calls += 1;
                Err("script failed".to_string())
            },
        );
        assert_eq!(res.unwrap_err(), "script failed");
        assert!(invalidate);
        assert_eq!(script_calls, 1);

        let mut script_calls = 0;
        let (res, invalidate) = apply_geometry_with_fallback(
            false,
            || unreachable!("native should not be called"),
            || {
                script_calls += 1;
                Ok(())
            },
        );
        assert!(res.is_ok());
        assert!(!invalidate);
        assert_eq!(script_calls, 1);
    }

    #[test]
    fn i32_pair_to_f64_converts_coordinates_and_dimensions() {
        assert_eq!(i32_pair_to_f64(-120, 45), (-120.0, 45.0));
        assert_eq!(i32_pair_to_f64(1440, 900), (1440.0, 900.0));
    }

    #[test]
    fn ttl_cache_respects_30s_expiry_and_refresh() {
        let mut cache = TtlCache::new(VISIBLE_BOUNDS_TTL);
        let t0 = Instant::now();
        assert_eq!(cache.get_fresh(t0), None);

        let bounds = DisplayBounds {
            x: 0,
            y: 0,
            width: 1512,
            height: 982,
            menu_bar_height: 37,
        };
        cache.set(bounds, t0);
        assert_eq!(cache.get_fresh(t0), Some(bounds));
        assert_eq!(
            cache.get_fresh(t0 + Duration::from_secs(29)),
            Some(bounds)
        );
        assert_eq!(cache.get_fresh(t0 + Duration::from_secs(30)), None);

        let updated = DisplayBounds {
            menu_bar_height: 25,
            ..bounds
        };
        let t1 = t0 + Duration::from_secs(31);
        cache.set(updated, t1);
        assert_eq!(
            cache.get_fresh(t1 + Duration::from_secs(10)),
            Some(updated)
        );
    }

    #[test]
    fn find_best_ax_window_index_resolves_title_hash_and_cg_bounds() {
        let candidates = vec![
            AxWindowCandidate {
                title: "Main".to_string(),
                bounds: Some(Rect {
                    x: 100,
                    y: 100,
                    width: 800,
                    height: 600,
                }),
            },
            AxWindowCandidate {
                title: "Inspector".to_string(),
                bounds: Some(Rect {
                    x: 920,
                    y: 120,
                    width: 400,
                    height: 500,
                }),
            },
        ];

        // Exact title match
        assert_eq!(
            find_best_ax_window_index(
                &candidates,
                Some("Inspector"),
                "00000000",
                None,
                Some(4821),
            ),
            Some(1)
        );

        // Hash match when expected_title is None
        let inspector_hash = format!("{:08x}", fnv1a_32("Inspector"));
        assert_eq!(
            find_best_ax_window_index(&candidates, None, &inspector_hash, None, None),
            Some(1)
        );

        // Empty kCGWindowName (no Screen Recording perm) + empty hash: resolves via CGWindowBounds
        let empty_hash = format!("{:08x}", fnv1a_32(""));
        assert_eq!(
            find_best_ax_window_index(
                &candidates,
                Some(""),
                &empty_hash,
                Some(Rect {
                    x: 922,
                    y: 118,
                    width: 400,
                    height: 500,
                }),
                Some(4821),
            ),
            Some(1)
        );

        // Title changed between list and drag: resolves via CGWindowBounds
        assert_eq!(
            find_best_ax_window_index(
                &candidates,
                Some("Old Tab Title"),
                &format!("{:08x}", fnv1a_32("Old Tab Title")),
                Some(Rect {
                    x: 920,
                    y: 120,
                    width: 400,
                    height: 500,
                }),
                None,
            ),
            Some(1)
        );

        // Empty candidates returns None
        assert_eq!(
            find_best_ax_window_index(&[], Some("Main"), &empty_hash, None, Some(1)),
            None
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn ax_is_process_trusted_links_and_queries_without_panic() {
        let _trusted: bool = macos::is_ax_trusted();
    }

    #[test]
    fn window_action_op_maps_kinds_to_ax_attributes_and_actions() {
        assert_eq!(window_action_kind_label(WindowActionKind::Close), "close");
        assert_eq!(
            window_action_kind_label(WindowActionKind::Minimize),
            "minimize"
        );
        assert_eq!(
            window_action_kind_label(WindowActionKind::Maximize),
            "maximize"
        );

        assert_eq!(
            window_action_op(WindowActionKind::Close),
            WindowActionOp::PressButton {
                button_attr: "AXCloseButton",
                action_name: "AXPress",
            }
        );
        assert_eq!(
            window_action_op(WindowActionKind::Minimize),
            WindowActionOp::SetBoolAttr {
                attr: "AXMinimized",
                value: true,
            }
        );
        assert_eq!(
            window_action_op(WindowActionKind::Maximize),
            WindowActionOp::SetMaximizeRect {
                pos_attr: "AXPosition",
                size_attr: "AXSize",
                zone: SnapZone::Maximize,
            }
        );
    }

    #[test]
    fn check_window_action_target_pid_blocks_own_pid_and_airdeck() {
        assert!(check_window_action_target_pid(1234, 1234, "Finder").is_err());
        assert!(check_window_action_target_pid(5678, 1234, "AirDeck").is_err());
        assert!(check_window_action_target_pid(0, 1234, "Finder").is_err());
        assert!(check_window_action_target_pid(-1, 1234, "Finder").is_err());
        assert_eq!(
            check_window_action_target_pid(5678, 1234, "Finder"),
            Ok(5678)
        );
    }

    #[test]
    fn compute_maximize_rect_fills_visible_bounds() {
        let bounds = DisplayBounds {
            x: 64,
            y: 0,
            width: 1448,
            height: 982,
            menu_bar_height: 25,
        };
        assert_eq!(
            compute_maximize_rect(bounds),
            Rect {
                x: 64,
                y: 25,
                width: 1448,
                height: 957,
            }
        );
    }
}
