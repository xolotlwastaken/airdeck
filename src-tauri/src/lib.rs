pub mod actions;
pub mod audio;
pub mod contracts;
pub mod mode;
pub mod modes;
pub mod permissions;
pub mod pointer;
pub mod profiles;
pub mod state;
pub mod tray;
pub mod window;
pub mod winmgr;
pub mod wmode;

use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[cfg(target_os = "macos")]
const KILL_SWITCH_MODIFIERS: Modifiers = Modifiers::SUPER.union(Modifiers::SHIFT);

#[cfg(not(target_os = "macos"))]
const KILL_SWITCH_MODIFIERS: Modifiers = Modifiers::CONTROL.union(Modifiers::SHIFT);

fn register_kill_switch_shortcut(app: &tauri::App) {
    let shortcut = Shortcut::new(Some(KILL_SWITCH_MODIFIERS), Code::KeyG);
    if let Err(err) = app.global_shortcut().on_shortcut(shortcut, |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            tray::toggle_tracking_paused(app);
        }
    }) {
        eprintln!("[airdeck] failed to register kill-switch shortcut: {err}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(state::AppState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            actions::execute_action,
            audio::set_volume,
            audio::toggle_mic_mute,
            profiles::get_active_app,
            window::set_hud_passthrough,
            permissions::get_permission_status,
            permissions::open_permission_settings,
            pointer::pointer_move,
            pointer::pointer_button,
            mode::get_pointer_mode,
            mode::set_pointer_mode,
            winmgr::list_windows,
            winmgr::focus_window,
            winmgr::close_window,
            winmgr::new_window,
            winmgr::window_action,
            winmgr::begin_window_drag,
            winmgr::move_window_by,
            winmgr::cmd::end_window_drag,
            winmgr::launch_app,
            winmgr::switch_desktop,
            winmgr::mission_control,
            wmode::get_window_mode,
            wmode::set_window_mode,
            modes::get_app_mode,
            modes::set_app_mode,
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            let _ = app.handle().set_activation_policy(tauri::ActivationPolicy::Accessory);

            if let Err(err) = window::configure_hud_window(app.handle()) {
                eprintln!("[airdeck] HUD window setup warning: {err}");
            }
            window::spawn_hud_frame_watcher(app.handle().clone());
            window::configure_settings_window(app.handle());
            tray::setup_tray(app)?;
            register_kill_switch_shortcut(app);
            mode::setup_pointer_mode(app);
            wmode::setup_window_mode(app)?;
            profiles::spawn_profile_poller(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running AirDeck");
}
