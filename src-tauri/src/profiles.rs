//! Frontmost application detection, ProfileId mapping, and change-only 1s polling.

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::contracts::{ActiveApp, ProfileId};

pub const PROFILE_EVENT: &str = "airdeck://profile";
pub const PROFILE_POLL_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ProfileChangedPayload {
    pub profile: ProfileId,
    pub app: String,
}

/// Parses tab-delimited `app_name\tbundle_id\twindow_title` output from osascript.
pub fn parse_osascript_frontmost(stdout: &str) -> Option<(String, String, Option<String>)> {
    let trimmed = stdout.trim_end_matches(['\r', '\n']);
    if trimmed.trim().is_empty() {
        return None;
    }
    let mut parts = trimmed.splitn(3, '\t');
    let name = parts.next()?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let bundle_id = parts.next().unwrap_or("").trim().to_string();
    let window_title = parts
        .next()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(ToString::to_string);
    Some((name, bundle_id, window_title))
}

fn is_browser(name_lower: &str, bundle_lower: &str) -> bool {
    const BROWSER_NAMES: &[&str] = &[
        "safari",
        "google chrome",
        "chrome",
        "arc",
        "firefox",
        "brave browser",
        "brave",
        "microsoft edge",
        "edge",
        "opera",
        "vivaldi",
        "orion",
        "chromium",
        "zen",
        "zen browser",
        "dia",
    ];
    const BROWSER_BUNDLES: &[&str] = &[
        "com.apple.safari",
        "com.google.chrome",
        "company.thebrowser.browser",
        "org.mozilla.firefox",
        "com.brave.browser",
        "com.microsoft.edgemac",
        "com.operasoftware.opera",
        "com.vivaldi.vivaldi",
        "com.kagi.kagimacos",
        "org.chromium.chromium",
        "app.zen-browser.zen",
    ];

    BROWSER_NAMES.contains(&name_lower)
        || BROWSER_BUNDLES
            .iter()
            .any(|b| bundle_lower == *b || bundle_lower.starts_with(&format!("{b}.")))
}

fn is_presenter_app(name_lower: &str, bundle_lower: &str) -> bool {
    name_lower.contains("keynote")
        || name_lower.contains("powerpoint")
        || name_lower.contains("slides")
        || name_lower == "zoom.us"
        || name_lower.contains("zoom workplace")
        || name_lower == "zoom"
        || bundle_lower.contains("keynote")
        || bundle_lower.contains("powerpoint")
        || bundle_lower == "us.zoom.xos"
        || bundle_lower.contains("zoom.us")
}

fn is_media_app(name_lower: &str, bundle_lower: &str) -> bool {
    name_lower.contains("spotify")
        || name_lower == "vlc"
        || name_lower.contains("vlc media player")
        || name_lower.contains("youtube")
        || name_lower.contains("netflix")
        || bundle_lower.contains("spotify")
        || bundle_lower.contains("videolan.vlc")
        || bundle_lower.contains("netflix")
        || bundle_lower.contains("youtube")
}

fn is_pdf_reader(name_lower: &str, bundle_lower: &str) -> bool {
    name_lower == "preview"
        || name_lower.contains("acrobat")
        || name_lower.contains("pdf")
        || name_lower == "skim"
        || name_lower == "books"
        || name_lower == "kindle"
        || bundle_lower == "com.apple.preview"
        || bundle_lower.contains("adobe.reader")
        || bundle_lower.contains("adobe.acrobat")
        || bundle_lower.contains("skim-app.skim")
        || bundle_lower.contains("pdfexpert")
        || bundle_lower == "com.apple.ibooksx"
}

fn profile_from_browser_title(title_lower: &str) -> Option<ProfileId> {
    if title_lower.contains("google slides")
        || title_lower.contains("slides.google.com")
        || title_lower.contains(" - slides")
        || title_lower.contains("zoom meeting")
        || title_lower.contains("zoom webinar")
    {
        return Some(ProfileId::Presenter);
    }
    if title_lower.contains("youtube")
        || title_lower.contains("netflix")
        || title_lower.contains("spotify")
    {
        return Some(ProfileId::Media);
    }
    None
}

/// Maps frontmost app name, bundle identifier, and optional window title to a `ProfileId`.
///
/// Precedence:
/// 1. Native Presenter apps (Keynote, PowerPoint, Slides, Zoom)
/// 2. Native Media apps (Spotify, VLC, YouTube, Netflix)
/// 3. Browser window-title detection (Google Slides / Zoom -> Presenter; YouTube / Netflix -> Media)
/// 4. Reading apps (Preview, PDF readers, browsers)
/// 5. Fallback -> `ProfileId::Default`
pub fn map_app_to_profile(
    app_name: &str,
    bundle_id: &str,
    window_title: Option<&str>,
) -> ProfileId {
    let name_lower = app_name.trim().to_ascii_lowercase();
    let bundle_lower = bundle_id.trim().to_ascii_lowercase();

    if is_presenter_app(&name_lower, &bundle_lower) {
        return ProfileId::Presenter;
    }
    if is_media_app(&name_lower, &bundle_lower) {
        return ProfileId::Media;
    }
    if is_browser(&name_lower, &bundle_lower) {
        if let Some(title) = window_title {
            let title_lower = title.to_ascii_lowercase();
            if let Some(profile) = profile_from_browser_title(&title_lower) {
                return profile;
            }
        }
        return ProfileId::Reading;
    }
    if is_pdf_reader(&name_lower, &bundle_lower) {
        return ProfileId::Reading;
    }
    ProfileId::Default
}

/// Emits a `ProfileChangedPayload` only when `(profile, app)` changes.
#[derive(Debug, Default)]
pub struct ProfileChangeTracker {
    last: Option<(ProfileId, String)>,
}

impl ProfileChangeTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update(&mut self, profile: ProfileId, app: &str) -> Option<ProfileChangedPayload> {
        let next = (profile, app.to_string());
        if self.last.as_ref() == Some(&next) {
            return None;
        }
        self.last = Some(next.clone());
        Some(ProfileChangedPayload {
            profile: next.0,
            app: next.1,
        })
    }
}

#[cfg(target_os = "macos")]
const FRONTMOST_APP_SCRIPT: &str = r#"
tell application "System Events"
    set frontProc to first application process whose frontmost is true
    set appName to name of frontProc
    set bundleId to ""
    try
        set bundleId to bundle identifier of frontProc
    end try
    set winTitle to ""
    try
        set winTitle to name of first window of frontProc
    end try
    return appName & tab & bundleId & tab & winTitle
end tell
"#;

/// Queries the OS for the currently focused application and maps it to a `ProfileId`.
pub fn detect_active_app() -> Result<ActiveApp, String> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("osascript")
            .args(["-e", FRONTMOST_APP_SCRIPT])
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

        let stdout = String::from_utf8_lossy(&output.stdout);
        let (name, bundle_id, window_title) = parse_osascript_frontmost(&stdout)
            .ok_or_else(|| "Empty frontmost application response".to_string())?;
        let profile = map_app_to_profile(&name, &bundle_id, window_title.as_deref());
        Ok(ActiveApp {
            name,
            bundle_id,
            profile,
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(ActiveApp {
            name: String::new(),
            bundle_id: String::new(),
            profile: ProfileId::Default,
        })
    }
}

/// Spawns a 1-second background polling thread that emits `airdeck://profile` only on change.
pub fn spawn_profile_poller(app: AppHandle) {
    let _ = std::thread::Builder::new()
        .name("airdeck-profile-poller".into())
        .spawn(move || {
            let mut tracker = ProfileChangeTracker::new();
            loop {
                if let Ok(active) = detect_active_app()
                    && let Some(payload) = tracker.update(active.profile, &active.name)
                {
                    let _ = app.emit(PROFILE_EVENT, payload);
                }
                std::thread::sleep(PROFILE_POLL_INTERVAL);
            }
        });
}

#[tauri::command]
pub fn get_active_app() -> Result<ActiveApp, String> {
    detect_active_app()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_presenter_apps_by_name_and_bundle() {
        assert_eq!(
            map_app_to_profile("Keynote", "com.apple.iWork.Keynote", None),
            ProfileId::Presenter
        );
        assert_eq!(
            map_app_to_profile("Microsoft PowerPoint", "com.microsoft.Powerpoint", None),
            ProfileId::Presenter
        );
        assert_eq!(
            map_app_to_profile("zoom.us", "us.zoom.xos", None),
            ProfileId::Presenter
        );
        assert_eq!(
            map_app_to_profile("Google Slides", "com.google.Chrome.app.slides", None),
            ProfileId::Presenter
        );
    }

    #[test]
    fn maps_media_apps_by_name_and_bundle() {
        assert_eq!(
            map_app_to_profile("Spotify", "com.spotify.client", None),
            ProfileId::Media
        );
        assert_eq!(
            map_app_to_profile("VLC", "org.videolan.vlc", None),
            ProfileId::Media
        );
        assert_eq!(
            map_app_to_profile("YouTube", "com.google.Chrome.app.yt", None),
            ProfileId::Media
        );
        assert_eq!(
            map_app_to_profile("Netflix", "com.netflix.desktop", None),
            ProfileId::Media
        );
    }

    #[test]
    fn maps_browser_tabs_to_presenter_media_or_reading() {
        assert_eq!(
            map_app_to_profile(
                "Google Chrome",
                "com.google.Chrome",
                Some("Q4 Roadmap - Google Slides")
            ),
            ProfileId::Presenter
        );
        assert_eq!(
            map_app_to_profile(
                "Safari",
                "com.apple.Safari",
                Some("Lo-fi Beats - YouTube")
            ),
            ProfileId::Media
        );
        assert_eq!(
            map_app_to_profile("Arc", "company.thebrowser.Browser", Some("Stranger Things - Netflix")),
            ProfileId::Media
        );
        assert_eq!(
            map_app_to_profile("Safari", "com.apple.Safari", Some("The Rust Programming Language")),
            ProfileId::Reading
        );
        assert_eq!(
            map_app_to_profile("Firefox", "org.mozilla.firefox", None),
            ProfileId::Reading
        );
    }

    #[test]
    fn maps_pdf_readers_to_reading_and_other_apps_to_default() {
        assert_eq!(
            map_app_to_profile("Preview", "com.apple.Preview", Some("paper.pdf")),
            ProfileId::Reading
        );
        assert_eq!(
            map_app_to_profile("Adobe Acrobat Reader", "com.adobe.Reader", None),
            ProfileId::Reading
        );
        assert_eq!(
            map_app_to_profile("Skim", "net.sourceforge.skim-app.skim", None),
            ProfileId::Reading
        );
        assert_eq!(
            map_app_to_profile("PDF Expert", "com.readdle.PDFExpert-Mac", None),
            ProfileId::Reading
        );
        assert_eq!(
            map_app_to_profile("Finder", "com.apple.finder", None),
            ProfileId::Default
        );
        assert_eq!(
            map_app_to_profile("Code", "com.microsoft.VSCode", None),
            ProfileId::Default
        );
    }

    #[test]
    fn parses_osascript_frontmost_output() {
        let parsed = parse_osascript_frontmost("Safari\tcom.apple.Safari\tRust Docs\n").unwrap();
        assert_eq!(
            parsed,
            (
                "Safari".to_string(),
                "com.apple.Safari".to_string(),
                Some("Rust Docs".to_string())
            )
        );

        let no_title = parse_osascript_frontmost("Spotify\tcom.spotify.client\t\n").unwrap();
        assert_eq!(
            no_title,
            ("Spotify".to_string(), "com.spotify.client".to_string(), None)
        );

        assert!(parse_osascript_frontmost("   \n").is_none());
    }

    #[test]
    fn profile_change_tracker_emits_only_on_change() {
        let mut tracker = ProfileChangeTracker::new();
        assert_eq!(
            tracker.update(ProfileId::Media, "Spotify"),
            Some(ProfileChangedPayload {
                profile: ProfileId::Media,
                app: "Spotify".into()
            })
        );
        // Same app + profile -> no event
        assert_eq!(tracker.update(ProfileId::Media, "Spotify"), None);
        // App changes -> emits
        assert_eq!(
            tracker.update(ProfileId::Reading, "Safari"),
            Some(ProfileChangedPayload {
                profile: ProfileId::Reading,
                app: "Safari".into()
            })
        );
        // Same again -> no event
        assert_eq!(tracker.update(ProfileId::Reading, "Safari"), None);
    }
}
