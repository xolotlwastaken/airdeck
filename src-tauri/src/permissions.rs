//! Camera & Accessibility permission queries and System Settings deep links.

use crate::contracts::{PermState, PermissionKind, PermissionStatus};

pub const CAMERA_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera";
pub const ACCESSIBILITY_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

/// Maps AVFoundation `AVAuthorizationStatus` raw integer to `PermState`.
/// 0 = NotDetermined, 1 = Restricted, 2 = Denied, 3 = Authorized.
pub fn av_auth_status_to_perm_state(code: isize) -> PermState {
    match code {
        0 => PermState::Undetermined,
        1 | 2 => PermState::Denied,
        3 => PermState::Granted,
        _ => PermState::Undetermined,
    }
}

/// Returns the macOS System Settings deep link URL for a `PermissionKind`.
pub fn permission_settings_url(kind: PermissionKind) -> &'static str {
    match kind {
        PermissionKind::Camera => CAMERA_SETTINGS_URL,
        PermissionKind::Accessibility => ACCESSIBILITY_SETTINGS_URL,
    }
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {
    static AVMediaTypeVideo: *const objc2_foundation::NSString;
}

#[cfg(target_os = "macos")]
fn query_accessibility_trusted() -> bool {
    // SAFETY: AXIsProcessTrusted takes no parameters and is safe to call from any thread.
    unsafe { AXIsProcessTrusted() }
}

#[cfg(target_os = "macos")]
fn query_camera_permission() -> PermState {
    use objc2::msg_send;
    use objc2::runtime::AnyClass;

    let Some(cls) = AnyClass::get(c"AVCaptureDevice") else {
        return PermState::Undetermined;
    };

    // SAFETY: AVMediaTypeVideo is an immutable global NSString* from AVFoundation, and
    // +[AVCaptureDevice authorizationStatusForMediaType:] returns NSInteger (isize).
    let status: isize = unsafe {
        let media_type = AVMediaTypeVideo;
        if media_type.is_null() {
            return PermState::Undetermined;
        }
        msg_send![cls, authorizationStatusForMediaType: media_type]
    };
    av_auth_status_to_perm_state(status)
}

#[tauri::command]
pub fn get_permission_status() -> Result<PermissionStatus, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(PermissionStatus {
            camera: query_camera_permission(),
            accessibility: query_accessibility_trusted(),
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(PermissionStatus {
            camera: PermState::Undetermined,
            accessibility: true,
        })
    }
}

#[tauri::command]
pub fn open_permission_settings(kind: PermissionKind) -> Result<(), String> {
    let url = permission_settings_url(kind);

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg(url)
            .status()
            .map_err(|e| format!("Failed to open System Settings: {e}"))?;
        if !status.success() {
            return Err(format!("open command exited with status {status}"));
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = url;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_av_authorization_status_codes() {
        assert_eq!(av_auth_status_to_perm_state(0), PermState::Undetermined);
        assert_eq!(av_auth_status_to_perm_state(1), PermState::Denied);
        assert_eq!(av_auth_status_to_perm_state(2), PermState::Denied);
        assert_eq!(av_auth_status_to_perm_state(3), PermState::Granted);
        assert_eq!(av_auth_status_to_perm_state(99), PermState::Undetermined);
    }

    #[test]
    fn builds_exact_macos_privacy_deep_links() {
        assert_eq!(
            permission_settings_url(PermissionKind::Camera),
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera"
        );
        assert_eq!(
            permission_settings_url(PermissionKind::Accessibility),
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_permission_status_query_succeeds() {
        let status = get_permission_status().expect("permission query should succeed on macOS");
        assert!(matches!(
            status.camera,
            PermState::Granted | PermState::Denied | PermState::Undetermined
        ));
    }
}
