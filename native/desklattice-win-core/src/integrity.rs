use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowIdentity {
    pub hwnd: String,
    pub pid: u32,
    pub exe_path: String,
    pub title: String,
    pub is_elevated: bool,
    pub is_app_container: bool,
    pub controllable: bool,
    pub refusal_code: Option<String>,
}

/// Parses a canonical hex HWND string (`0x...`) strictly; fails closed on invalid input.
pub fn parse_hwnd_hex(hwnd_hex: &str) -> Result<usize, String> {
    let trimmed = hwnd_hex.trim();
    let stripped = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .ok_or_else(|| format!("ERR_INVALID_HWND: expected 0x-prefixed hex handle, got '{trimmed}'"))?;
    let val = usize::from_str_radix(stripped, 16)
        .map_err(|_| format!("ERR_INVALID_HWND: unparseable hex handle '{trimmed}'"))?;
    if val == 0 {
        return Err("ERR_INVALID_HWND: null HWND is refused".to_string());
    }
    Ok(val)
}

#[cfg(target_os = "windows")]
pub fn inspect_single_hwnd(raw_hwnd: windows::Win32::Foundation::HWND) -> Result<WindowIdentity, String> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TokenIsAppContainer, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, OpenProcessToken, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindow, IsWindowVisible,
    };

    unsafe {
        if !IsWindow(raw_hwnd).as_bool() {
            return Err("ERR_WINDOW_NOT_FOUND: HWND is no longer a valid window".to_string());
        }
        let visible = IsWindowVisible(raw_hwnd).as_bool();
        let len = GetWindowTextLengthW(raw_hwnd);
        let title = if len > 0 {
            let mut buf = vec![0u16; (len as usize) + 1];
            let copied = GetWindowTextW(raw_hwnd, &mut buf);
            String::from_utf16_lossy(&buf[..copied as usize])
        } else {
            String::new()
        };

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(raw_hwnd, Some(&mut pid));
        if pid == 0 {
            return Err("ERR_IDENTITY_UNKNOWN: could not resolve owning PID".to_string());
        }

        let mut exe_path = String::new();
        let mut is_elevated = true; // Fail closed until verified non-elevated
        let mut is_app_container = true; // Fail closed until verified non-AppContainer
        let mut token_verified = false;

        if let Ok(proc_handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            let mut path_buf = vec![0u16; 1024];
            let mut path_len = path_buf.len() as u32;
            if QueryFullProcessImageNameW(
                proc_handle,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(path_buf.as_mut_ptr()),
                &mut path_len,
            )
            .is_ok()
            {
                exe_path = String::from_utf16_lossy(&path_buf[..path_len as usize]);
            }

            let mut token_handle = HANDLE::default();
            if OpenProcessToken(proc_handle, TOKEN_QUERY, &mut token_handle).is_ok() {
                let mut elevation = TOKEN_ELEVATION::default();
                let mut ret_len = 0u32;
                let elev_ok = GetTokenInformation(
                    token_handle,
                    TokenElevation,
                    Some(&mut elevation as *mut _ as *mut _),
                    std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                    &mut ret_len,
                )
                .is_ok();

                let mut app_container: u32 = 1;
                let mut ac_len = 0u32;
                let ac_ok = GetTokenInformation(
                    token_handle,
                    TokenIsAppContainer,
                    Some(&mut app_container as *mut _ as *mut _),
                    std::mem::size_of::<u32>() as u32,
                    &mut ac_len,
                )
                .is_ok();

                if elev_ok && ac_ok {
                    is_elevated = elevation.TokenIsElevated != 0;
                    is_app_container = app_container != 0;
                    token_verified = true;
                }
                let _ = CloseHandle(token_handle);
            }
            let _ = CloseHandle(proc_handle);
        }

        let (controllable, refusal_code) = if !visible {
            (false, Some("ERR_WINDOW_NOT_VISIBLE".to_string()))
        } else if exe_path.is_empty() || !token_verified {
            (false, Some("ERR_INTEGRITY_UNKNOWN".to_string()))
        } else if is_elevated || is_app_container {
            (false, Some("UNCONTROLLABLE_ELEVATED".to_string()))
        } else {
            (true, None)
        };

        Ok(WindowIdentity {
            hwnd: format!("0x{:X}", raw_hwnd.0 as usize),
            pid,
            exe_path,
            title,
            is_elevated,
            is_app_container,
            controllable,
            refusal_code,
        })
    }
}

/// Fail-closed verification of target HWND identity, process integrity, PID, and executable path.
#[cfg(target_os = "windows")]
pub fn verify_window_identity(
    hwnd_hex: &str,
    expected_pid: Option<u32>,
    expected_exe: Option<&str>,
) -> Result<(windows::Win32::Foundation::HWND, WindowIdentity), String> {
    let raw = parse_hwnd_hex(hwnd_hex)?;
    let hwnd = windows::Win32::Foundation::HWND(raw as *mut core::ffi::c_void);
    let identity = inspect_single_hwnd(hwnd)?;
    if !identity.controllable {
        return Err(identity
            .refusal_code
            .unwrap_or_else(|| "ERR_INTEGRITY_REFUSED".to_string()));
    }
    if let Some(pid) = expected_pid {
        if identity.pid != pid {
            return Err(format!(
                "ERR_IDENTITY_MISMATCH: expected PID {pid}, found {}",
                identity.pid
            ));
        }
    }
    if let Some(exe) = expected_exe {
        if !identity.exe_path.eq_ignore_ascii_case(exe) {
            return Err("ERR_IDENTITY_MISMATCH: executable path changed".to_string());
        }
    }
    Ok((hwnd, identity))
}

#[cfg(not(target_os = "windows"))]
pub fn verify_window_identity(
    hwnd_hex: &str,
    _expected_pid: Option<u32>,
    _expected_exe: Option<&str>,
) -> Result<(usize, WindowIdentity), String> {
    let _ = parse_hwnd_hex(hwnd_hex)?;
    Err("ERR_WINDOWS_ONLY: native window integrity verification requires Windows 11 x64".to_string())
}

#[cfg(target_os = "windows")]
pub fn get_foreground_window_identity() -> Option<WindowIdentity> {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return None;
        }
        inspect_single_hwnd(fg).ok()
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_foreground_window_identity() -> Option<WindowIdentity> {
    None
}

/// Safe process integrity enumeration that NEVER calls Process.StartTime (fixing OpenSky #731).
#[cfg(target_os = "windows")]
pub fn enumerate_top_level_windows() -> Vec<WindowIdentity> {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextLengthW, IsWindowVisible};

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let out = &mut *(lparam.0 as *mut Vec<WindowIdentity>);
        if !IsWindowVisible(hwnd).as_bool() || GetWindowTextLengthW(hwnd) <= 0 {
            return BOOL(1);
        }
        if let Ok(identity) = inspect_single_hwnd(hwnd) {
            out.push(identity);
        }
        BOOL(1)
    }

    let mut results = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut results as *mut _ as isize));
    }
    results
}

#[cfg(not(target_os = "windows"))]
pub fn enumerate_top_level_windows() -> Vec<WindowIdentity> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hex_hwnd_and_rejects_null_or_malformed() {
        assert_eq!(parse_hwnd_hex("0x1001").unwrap(), 0x1001);
        assert!(parse_hwnd_hex("0x0").is_err());
        assert!(parse_hwnd_hex("1001").is_err());
        assert!(parse_hwnd_hex("0xZZZZ").is_err());
    }
}
