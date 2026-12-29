use std::sync::atomic::{AtomicBool, Ordering};
use napi_derive::napi;

pub mod capture;
pub mod input;
pub mod integrity;
pub mod uia;

/// Global sub-millisecond kill-switch flipped by Electron Global Stop hotkey/pill.
pub static KILL_SWITCH: AtomicBool = AtomicBool::new(false);

/// Active-execution-only takeover guard flag (OFF during WAITING_FOR_MODEL to avoid OpenSky #220).
pub static EXECUTING_ACTION: AtomicBool = AtomicBool::new(false);

#[napi]
pub fn set_kill_switch(stopped: bool) {
    KILL_SWITCH.store(stopped, Ordering::SeqCst);
}

#[napi]
pub fn is_kill_switch_active() -> bool {
    KILL_SWITCH.load(Ordering::SeqCst)
}

#[napi]
pub fn list_windows_json() -> String {
    let windows = integrity::enumerate_top_level_windows();
    serde_json::to_string(&windows).unwrap_or_else(|_| "[]".to_string())
}

#[napi]
pub fn get_foreground_window_json() -> String {
    match integrity::get_foreground_window_identity() {
        Some(win) => serde_json::to_string(&win).unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    }
}

#[napi]
pub fn verify_window_integrity_json(
    hwnd: String,
    expected_pid: Option<u32>,
    expected_exe: Option<String>,
) -> String {
    match integrity::verify_window_identity(&hwnd, expected_pid, expected_exe.as_deref()) {
        Ok((_, identity)) => serde_json::json!({ "ok": true, "identity": identity }).to_string(),
        Err(error) => serde_json::json!({ "ok": false, "error": error }).to_string(),
    }
}

#[napi]
pub fn activate_window_json(hwnd: String, expected_pid: u32, expected_exe: String) -> String {
    match input::activate_bound_window(&hwnd, expected_pid, &expected_exe) {
        Ok(()) => serde_json::json!({ "ok": true }).to_string(),
        Err(error) => serde_json::json!({ "ok": false, "error": error }).to_string(),
    }
}

#[napi]
pub fn observe_window_uia_json(
    hwnd: String,
    expected_pid: Option<u32>,
    expected_exe: Option<String>,
    max_depth: u32,
    max_nodes: u32,
) -> String {
    if is_kill_switch_active() {
        return serde_json::json!({ "ok": false, "error": "ERR_STOPPED" }).to_string();
    }
    let result = uia::inspect_window_bounded(
        &hwnd,
        expected_pid,
        expected_exe.as_deref(),
        max_depth.min(10),
        max_nodes.min(250),
    );
    serde_json::to_string(&result).unwrap_or_else(|_| "{\"ok\":false}".to_string())
}

#[napi]
pub fn capture_window_json(
    hwnd: String,
    expected_pid: Option<u32>,
    expected_exe: Option<String>,
) -> String {
    let result = capture::capture_target_window(&hwnd, expected_pid, expected_exe.as_deref());
    serde_json::to_string(&result).unwrap_or_else(|_| "{\"ok\":false}".to_string())
}

#[napi]
pub fn click_window_json(
    hwnd: String,
    expected_pid: Option<u32>,
    expected_exe: Option<String>,
    x: i32,
    y: i32,
    control_id: String,
) -> String {
    let result = input::send_click_window(&hwnd, expected_pid, expected_exe.as_deref(), x, y, &control_id);
    serde_json::to_string(&result).unwrap_or_else(|_| "{\"ok\":false}".to_string())
}

#[napi]
pub fn scroll_window_json(
    hwnd: String,
    expected_pid: Option<u32>,
    expected_exe: Option<String>,
    steps: i32,
) -> String {
    let result = input::send_scroll_window(&hwnd, expected_pid, expected_exe.as_deref(), steps);
    serde_json::to_string(&result).unwrap_or_else(|_| "{\"ok\":false}".to_string())
}

#[napi]
pub fn type_window_json(
    hwnd: String,
    expected_pid: Option<u32>,
    expected_exe: Option<String>,
    text: String,
    control_id: String,
) -> String {
    let result = input::send_type_window(&hwnd, expected_pid, expected_exe.as_deref(), &text, &control_id);
    serde_json::to_string(&result).unwrap_or_else(|_| "{\"ok\":false}".to_string())
}

#[napi]
pub fn verified_scroll_delta(steps: i32) -> i32 {
    input::calibrate_single_tick_wheel(steps)
}
