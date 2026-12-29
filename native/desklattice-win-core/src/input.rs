use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use crate::{EXECUTING_ACTION, KILL_SWITCH};

/// Windows WHEEL_DELTA = 120 per single notch (prevents double-scroll regression from OpenSky pre-0.9.13).
pub const WHEEL_DELTA: i32 = 120;
pub const TYPE_CHUNK_SIZE: usize = 4;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InputActionResult {
    pub ok: bool,
    pub hwnd: String,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub chars_typed: Option<usize>,
    pub scroll_delta: Option<i32>,
    pub error: Option<String>,
}

pub fn calibrate_single_tick_wheel(steps: i32) -> i32 {
    steps.clamp(-10, 10) * WHEEL_DELTA
}

/// Splits input text into 4-character chunks so the executor re-checks KILL_SWITCH
/// and foreground HWND after every 4 characters (ACC-07 & ACC-08).
pub fn chunk_text_for_guarded_typing(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    chars
        .chunks(TYPE_CHUNK_SIZE)
        .map(|chunk| chunk.iter().collect())
        .collect()
}

/// Checks whether a browser-safe Shift+Enter sequence should be used for `\n`
/// so chat/form fields do not prematurely submit.
pub fn is_browser_process(exe_path: &str) -> bool {
    let lower = exe_path.to_ascii_lowercase();
    lower.ends_with("chrome.exe")
        || lower.ends_with("msedge.exe")
        || lower.ends_with("firefox.exe")
        || lower.ends_with("brave.exe")
        || lower.ends_with("desklattice.exe")
        || lower.ends_with("electron.exe")
}

/// Runs a guarded chunked typing loop checking KILL_SWITCH before every chunk.
pub fn run_guarded_chunks<F>(text: &str, mut emit_chunk: F) -> Result<usize, &'static str>
where
    F: FnMut(&str) -> Result<(), &'static str>,
{
    EXECUTING_ACTION.store(true, Ordering::SeqCst);
    let mut written = 0usize;
    for chunk in chunk_text_for_guarded_typing(text) {
        if KILL_SWITCH.load(Ordering::SeqCst) {
            EXECUTING_ACTION.store(false, Ordering::SeqCst);
            return Err("ERR_STOPPED_MID_TYPE");
        }
        if let Err(code) = emit_chunk(&chunk) {
            EXECUTING_ACTION.store(false, Ordering::SeqCst);
            return Err(code);
        }
        written += chunk.chars().count();
    }
    EXECUTING_ACTION.store(false, Ordering::SeqCst);
    Ok(written)
}

/// An explicit request to activate the exact, verified target; Windows may refuse it.
/// No thread attachment, synthetic keyboard shortcuts, or background-input bypass.
#[cfg(target_os = "windows")]
pub fn activate_bound_window(hwnd_hex: &str, expected_pid: u32, expected_exe: &str) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};
    if expected_pid == 0 || expected_exe.is_empty() {
        return Err("ERR_IDENTITY_UNKNOWN".to_string());
    }
    if KILL_SWITCH.load(Ordering::SeqCst) { return Err("ERR_STOPPED".to_string()); }
    let (hwnd, _) = crate::integrity::verify_window_identity(hwnd_hex, Some(expected_pid), Some(expected_exe))?;
    if KILL_SWITCH.load(Ordering::SeqCst) { return Err("ERR_STOPPED".to_string()); }
    unsafe {
        if GetForegroundWindow() != hwnd && !SetForegroundWindow(hwnd).as_bool() {
            return Err("ERR_FOCUS_ACTIVATION_REFUSED".to_string());
        }
    }
    if KILL_SWITCH.load(Ordering::SeqCst) { return Err("ERR_STOPPED".to_string()); }
    crate::integrity::verify_window_identity(hwnd_hex, Some(expected_pid), Some(expected_exe))?;
    assert_foreground_matches(hwnd).map_err(str::to_string)
}

#[cfg(not(target_os = "windows"))]
pub fn activate_bound_window(_hwnd_hex: &str, _expected_pid: u32, _expected_exe: &str) -> Result<(), String> {
    Err("ERR_WINDOWS_ONLY".to_string())
}

#[cfg(target_os = "windows")]
fn assert_foreground_matches(expected: windows::Win32::Foundation::HWND) -> Result<(), &'static str> {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    unsafe {
        if GetForegroundWindow() != expected {
            return Err("ERR_FOCUS_LOST");
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn pointer_belongs_to_window(hwnd: windows::Win32::Foundation::HWND, point: windows::Win32::Foundation::POINT) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    unsafe {
        let hit = WindowFromPoint(point);
        !hit.0.is_null() && GetAncestor(hit, GA_ROOT) == hwnd
    }
}

#[cfg(target_os = "windows")]
pub fn send_click_window(
    hwnd_hex: &str,
    expected_pid: Option<u32>,
    expected_exe: Option<&str>,
    screen_x: i32,
    screen_y: i32,
    control_id: &str,
) -> InputActionResult {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
        MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, GetWindowRect, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    };

    if KILL_SWITCH.load(Ordering::SeqCst) {
        return InputActionResult {
            ok: false,
            hwnd: hwnd_hex.to_string(),
            x: None,
            y: None,
            chars_typed: None,
            scroll_delta: None,
            error: Some("ERR_STOPPED".to_string()),
        };
    }

    let (hwnd, identity) =
        match crate::integrity::verify_window_identity(hwnd_hex, expected_pid, expected_exe) {
            Ok(v) => v,
            Err(err) => {
                return InputActionResult {
                    ok: false,
                    hwnd: hwnd_hex.to_string(),
                    x: None,
                    y: None,
                    chars_typed: None,
                    scroll_delta: None,
                    error: Some(err),
                };
            }
        };

    if let Err(code) = assert_foreground_matches(hwnd) {
        return InputActionResult {
            ok: false,
            hwnd: hwnd_hex.to_string(),
            x: None,
            y: None,
            chars_typed: None,
            scroll_delta: None,
            error: Some(code.to_string()),
        };
    }

    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return InputActionResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                x: None,
                y: None,
                chars_typed: None,
                scroll_delta: None,
                error: Some("ERR_WINDOW_RECT_FAILED".to_string()),
            };
        }
        // Fail closed if click coordinate falls outside the bound target window rect
        if screen_x < rect.left || screen_x >= rect.right || screen_y < rect.top || screen_y >= rect.bottom {
            return InputActionResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                x: Some(screen_x),
                y: Some(screen_y),
                chars_typed: None,
                scroll_delta: None,
                error: Some("ERR_COORDINATE_OUTSIDE_TARGET_WINDOW".to_string()),
            };
        }

        let point = windows::Win32::Foundation::POINT { x: screen_x, y: screen_y };
        let denied = |code: &str| InputActionResult { ok: false, hwnd: hwnd_hex.to_string(), x: None, y: None, chars_typed: None, scroll_delta: None, error: Some(code.to_string()) };
        if !pointer_belongs_to_window(hwnd, point) { return denied("ERR_TARGET_POINTER_UNVERIFIED"); }
        if let Err(code) = crate::uia::verify_input_control(hwnd, identity.pid, control_id, Some((screen_x, screen_y))) { return denied(code); }
        if let Err(code) = assert_foreground_matches(hwnd) { return denied(code); }
        if !pointer_belongs_to_window(hwnd, point) { return denied("ERR_TARGET_POINTER_UNVERIFIED"); }
        if KILL_SWITCH.load(Ordering::SeqCst) { return denied("ERR_STOPPED"); }

        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
        let norm_x = (((screen_x - vx) as i64 * 65535) / vw as i64).clamp(0, 65535) as i32;
        let norm_y = (((screen_y - vy) as i64 * 65535) / vh as i64).clamp(0, 65535) as i32;

        EXECUTING_ACTION.store(true, Ordering::SeqCst);
        let inputs = [
            INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: norm_x,
                        dy: norm_y,
                        dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                        ..Default::default()
                    },
                },
            },
            INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: norm_x,
                        dy: norm_y,
                        dwFlags: MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                        ..Default::default()
                    },
                },
            },
            INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: norm_x,
                        dy: norm_y,
                        dwFlags: MOUSEEVENTF_LEFTUP | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                        ..Default::default()
                    },
                },
            },
        ];

        let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        EXECUTING_ACTION.store(false, Ordering::SeqCst);

        if sent != inputs.len() as u32 {
            return InputActionResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                x: Some(screen_x),
                y: Some(screen_y),
                chars_typed: None,
                scroll_delta: None,
                error: Some("ERR_SENDINPUT_BLOCKED".to_string()),
            };
        }

        InputActionResult {
            ok: true,
            hwnd: hwnd_hex.to_string(),
            x: Some(screen_x),
            y: Some(screen_y),
            chars_typed: None,
            scroll_delta: None,
            error: None,
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn send_click_window(
    hwnd_hex: &str,
    _expected_pid: Option<u32>,
    _expected_exe: Option<&str>,
    _screen_x: i32,
    _screen_y: i32,
    _control_id: &str,
) -> InputActionResult {
    InputActionResult {
        ok: false,
        hwnd: hwnd_hex.to_string(),
        x: None,
        y: None,
        chars_typed: None,
        scroll_delta: None,
        error: Some("ERR_WINDOWS_ONLY: Native SendInput click requires Windows 11 x64.".to_string()),
    }
}

#[cfg(target_os = "windows")]
pub fn send_scroll_window(
    hwnd_hex: &str,
    expected_pid: Option<u32>,
    expected_exe: Option<&str>,
    steps: i32,
) -> InputActionResult {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };

    if KILL_SWITCH.load(Ordering::SeqCst) {
        return InputActionResult {
            ok: false,
            hwnd: hwnd_hex.to_string(),
            x: None,
            y: None,
            chars_typed: None,
            scroll_delta: Some(0),
            error: Some("ERR_STOPPED".to_string()),
        };
    }

    let (hwnd, _identity) =
        match crate::integrity::verify_window_identity(hwnd_hex, expected_pid, expected_exe) {
            Ok(v) => v,
            Err(err) => {
                return InputActionResult {
                    ok: false,
                    hwnd: hwnd_hex.to_string(),
                    x: None,
                    y: None,
                    chars_typed: None,
                    scroll_delta: Some(0),
                    error: Some(err),
                };
            }
        };

    let clamped = steps.clamp(-10, 10);
    let ticks = clamped.abs();
    let sign = if clamped < 0 { -1 } else { 1 };
    let mut applied_delta = 0i32;

    EXECUTING_ACTION.store(true, Ordering::SeqCst);
    for _ in 0..ticks {
        if KILL_SWITCH.load(Ordering::SeqCst) {
            EXECUTING_ACTION.store(false, Ordering::SeqCst);
            return InputActionResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                x: None,
                y: None,
                chars_typed: None,
                scroll_delta: Some(applied_delta),
                error: Some("ERR_STOPPED".to_string()),
            };
        }
        if let Err(code) = assert_foreground_matches(hwnd) {
            EXECUTING_ACTION.store(false, Ordering::SeqCst);
            return InputActionResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                x: None,
                y: None,
                chars_typed: None,
                scroll_delta: Some(applied_delta),
                error: Some(code.to_string()),
            };
        }
        let mut cursor = windows::Win32::Foundation::POINT::default();
        if unsafe { windows::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut cursor) }.is_err() || !pointer_belongs_to_window(hwnd, cursor) || assert_foreground_matches(hwnd).is_err() || KILL_SWITCH.load(Ordering::SeqCst) {
            EXECUTING_ACTION.store(false, Ordering::SeqCst);
            return InputActionResult { ok: false, hwnd: hwnd_hex.to_string(), x: None, y: None, chars_typed: None, scroll_delta: Some(applied_delta), error: Some("ERR_SCROLL_POINTER_UNVERIFIED".to_string()) };
        }
        let tick_delta = sign * WHEEL_DELTA;
        let input = [INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    mouseData: tick_delta as u32,
                    dwFlags: MOUSEEVENTF_WHEEL,
                    ..Default::default()
                },
            },
        }];
        let sent = unsafe { SendInput(&input, std::mem::size_of::<INPUT>() as i32) };
        if sent != 1 {
            EXECUTING_ACTION.store(false, Ordering::SeqCst);
            return InputActionResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                x: None,
                y: None,
                chars_typed: None,
                scroll_delta: Some(applied_delta),
                error: Some("ERR_SENDINPUT_BLOCKED".to_string()),
            };
        }
        applied_delta += tick_delta;
    }
    EXECUTING_ACTION.store(false, Ordering::SeqCst);

    InputActionResult {
        ok: true,
        hwnd: hwnd_hex.to_string(),
        x: None,
        y: None,
        chars_typed: None,
        scroll_delta: Some(applied_delta),
        error: None,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn send_scroll_window(
    hwnd_hex: &str,
    _expected_pid: Option<u32>,
    _expected_exe: Option<&str>,
    _steps: i32,
) -> InputActionResult {
    InputActionResult {
        ok: false,
        hwnd: hwnd_hex.to_string(),
        x: None,
        y: None,
        chars_typed: None,
        scroll_delta: Some(0),
        error: Some("ERR_WINDOWS_ONLY: Native SendInput scroll requires Windows 11 x64.".to_string()),
    }
}

#[cfg(target_os = "windows")]
pub fn send_type_window(
    hwnd_hex: &str,
    expected_pid: Option<u32>,
    expected_exe: Option<&str>,
    text: &str,
    control_id: &str,
) -> InputActionResult {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
        VK_RETURN, VK_SHIFT,
    };

    let (hwnd, identity) =
        match crate::integrity::verify_window_identity(hwnd_hex, expected_pid, expected_exe) {
            Ok(v) => v,
            Err(err) => {
                return InputActionResult {
                    ok: false,
                    hwnd: hwnd_hex.to_string(),
                    x: None,
                    y: None,
                    chars_typed: Some(0),
                    scroll_delta: None,
                    error: Some(err),
                };
            }
        };

    let use_shift_enter = is_browser_process(&identity.exe_path);

    let res = run_guarded_chunks(text, |chunk| {
        assert_foreground_matches(hwnd)?;
        crate::uia::verify_input_control(hwnd, identity.pid, control_id, None)?;
        assert_foreground_matches(hwnd)?;
        if KILL_SWITCH.load(Ordering::SeqCst) { return Err("ERR_STOPPED"); }
        if chunk.chars().any(|ch| ch.is_control()) { return Err("ERR_CONTROL_CHAR_REFUSED"); }
        let mut batch: Vec<INPUT> = Vec::with_capacity(chunk.len() * 4);
        for ch in chunk.chars() {
            if ch == '\n' && use_shift_enter {
                batch.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT { wVk: VK_SHIFT, ..Default::default() },
                    },
                });
                batch.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT { wVk: VK_RETURN, ..Default::default() },
                    },
                });
                batch.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT { wVk: VK_RETURN, dwFlags: KEYEVENTF_KEYUP, ..Default::default() },
                    },
                });
                batch.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT { wVk: VK_SHIFT, dwFlags: KEYEVENTF_KEYUP, ..Default::default() },
                    },
                });
            } else {
                let mut utf16 = [0u16; 2];
                for code_unit in ch.encode_utf16(&mut utf16).iter().copied() {
                    batch.push(INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wScan: code_unit,
                                dwFlags: KEYEVENTF_UNICODE,
                                ..Default::default()
                            },
                        },
                    });
                    batch.push(INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wScan: code_unit,
                                dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                                ..Default::default()
                            },
                        },
                    });
                }
            }
        }
        if !batch.is_empty() {
            let sent = unsafe { SendInput(&batch, std::mem::size_of::<INPUT>() as i32) };
            if sent != batch.len() as u32 {
                return Err("ERR_SENDINPUT_BLOCKED");
            }
        }
        Ok(())
    });

    match res {
        Ok(written) => InputActionResult {
            ok: true,
            hwnd: hwnd_hex.to_string(),
            x: None,
            y: None,
            chars_typed: Some(written),
            scroll_delta: None,
            error: None,
        },
        Err(code) => InputActionResult {
            ok: false,
            hwnd: hwnd_hex.to_string(),
            x: None,
            y: None,
            chars_typed: None,
            scroll_delta: None,
            error: Some(code.to_string()),
        },
    }
}

#[cfg(not(target_os = "windows"))]
pub fn send_type_window(
    hwnd_hex: &str,
    _expected_pid: Option<u32>,
    _expected_exe: Option<&str>,
    _text: &str,
    _control_id: &str,
) -> InputActionResult {
    InputActionResult {
        ok: false,
        hwnd: hwnd_hex.to_string(),
        x: None,
        y: None,
        chars_typed: Some(0),
        scroll_delta: None,
        error: Some("ERR_WINDOWS_ONLY: Native SendInput typing requires Windows 11 x64.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_tick_scroll_and_4char_chunking() {
        assert_eq!(calibrate_single_tick_wheel(-1), -120);
        assert_eq!(calibrate_single_tick_wheel(1), 120);
        assert_eq!(
            chunk_text_for_guarded_typing("DeskLattice12345"),
            vec!["Aste", "rim1", "2345"]
        );
        assert!(is_browser_process("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"));
    }
}
