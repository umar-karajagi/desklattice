use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowCaptureResult {
    pub ok: bool,
    pub hwnd: String,
    pub width: i32,
    pub height: i32,
    pub sha256: Option<String>,
    pub format: String,
    pub byte_len: usize,
    pub error: Option<String>,
}

/// Computes deterministic SHA-256 digest of a captured window frame or control crop
/// to detect UI drift between observation and execution.
pub fn compute_frame_hash(bgra_bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bgra_bytes);
    format!("{:x}", hasher.finalize())
}

/// Returns true if the target control rect drifted beyond the allowed pixel tolerance.
pub fn has_rect_drifted(
    pre: (i32, i32, i32, i32),
    post: (i32, i32, i32, i32),
    max_delta_px: i32,
) -> bool {
    (pre.0 - post.0).abs() > max_delta_px
        || (pre.1 - post.1).abs() > max_delta_px
        || (pre.2 - post.2).abs() > max_delta_px
        || (pre.3 - post.3).abs() > max_delta_px
}

/// Captures ONLY the explicitly authorized target HWND via PrintWindow(PW_RENDERFULLCONTENT)
/// with target-window-DC BitBlt fallback. Never captures full desktop / arbitrary screen.
#[cfg(target_os = "windows")]
pub fn capture_target_window(
    hwnd_hex: &str,
    expected_pid: Option<u32>,
    expected_exe: Option<&str>,
) -> WindowCaptureResult {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetWindowDC,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, SRCCOPY,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsIconic};

    if crate::is_kill_switch_active() {
        return WindowCaptureResult {
            ok: false,
            hwnd: hwnd_hex.to_string(),
            width: 0,
            height: 0,
            sha256: None,
            format: "win32-bgra32".to_string(),
            byte_len: 0,
            error: Some("ERR_STOPPED".to_string()),
        };
    }

    let (hwnd, _identity) =
        match crate::integrity::verify_window_identity(hwnd_hex, expected_pid, expected_exe) {
            Ok(v) => v,
            Err(err) => {
                return WindowCaptureResult {
                    ok: false,
                    hwnd: hwnd_hex.to_string(),
                    width: 0,
                    height: 0,
                    sha256: None,
                    format: "win32-bgra32".to_string(),
                    byte_len: 0,
                    error: Some(err),
                };
            }
        };

    unsafe {
        if IsIconic(hwnd).as_bool() {
            return WindowCaptureResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                width: 0,
                height: 0,
                sha256: None,
                format: "win32-bgra32".to_string(),
                byte_len: 0,
                error: Some("ERR_WINDOW_MINIMIZED".to_string()),
            };
        }

        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return WindowCaptureResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                width: 0,
                height: 0,
                sha256: None,
                format: "win32-bgra32".to_string(),
                byte_len: 0,
                error: Some("ERR_WINDOW_RECT_FAILED".to_string()),
            };
        }

        let width = (rect.right - rect.left).clamp(0, 7680);
        let height = (rect.bottom - rect.top).clamp(0, 4320);
        if width <= 0 || height <= 0 {
            return WindowCaptureResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                width: 0,
                height: 0,
                sha256: None,
                format: "win32-bgra32".to_string(),
                byte_len: 0,
                error: Some("ERR_WINDOW_EMPTY_RECT".to_string()),
            };
        }

        let win_dc = GetWindowDC(hwnd);
        if win_dc.is_invalid() {
            return WindowCaptureResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                width,
                height,
                sha256: None,
                format: "win32-bgra32".to_string(),
                byte_len: 0,
                error: Some("ERR_WINDOW_DC_FAILED".to_string()),
            };
        }

        let mem_dc = CreateCompatibleDC(win_dc);
        if mem_dc.is_invalid() {
            ReleaseDC(hwnd, win_dc);
            return WindowCaptureResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                width,
                height,
                sha256: None,
                format: "win32-bgra32".to_string(),
                byte_len: 0,
                error: Some("ERR_MEM_DC_FAILED".to_string()),
            };
        }

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bits_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits_ptr, None, 0);
        let dib_handle = match dib {
            Ok(h) if !h.is_invalid() && !bits_ptr.is_null() => h,
            _ => {
                let _ = DeleteDC(mem_dc);
                ReleaseDC(hwnd, win_dc);
                return WindowCaptureResult {
                    ok: false,
                    hwnd: hwnd_hex.to_string(),
                    width,
                    height,
                    sha256: None,
                    format: "win32-bgra32".to_string(),
                    byte_len: 0,
                    error: Some("ERR_DIB_ALLOC_FAILED".to_string()),
                };
            }
        };

        let prev_obj = SelectObject(mem_dc, dib_handle);
        // PW_RENDERFULLCONTENT (0x00000002) captures DirectComposition/Electron/Edge surfaces
        let mut captured = PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(2)).as_bool();
        if !captured {
            captured = BitBlt(mem_dc, 0, 0, width, height, win_dc, 0, 0, SRCCOPY).is_ok();
        }

        let byte_len = (width as usize) * (height as usize) * 4;
        let hash = if captured {
            let slice = std::slice::from_raw_parts(bits_ptr as *const u8, byte_len);
            Some(compute_frame_hash(slice))
        } else {
            None
        };

        SelectObject(mem_dc, prev_obj);
        let _ = DeleteObject(dib_handle);
        let _ = DeleteDC(mem_dc);
        ReleaseDC(hwnd, win_dc);

        if let Some(sha256) = hash {
            WindowCaptureResult {
                ok: true,
                hwnd: hwnd_hex.to_string(),
                width,
                height,
                sha256: Some(sha256),
                format: "win32-printwindow-bgra32".to_string(),
                byte_len,
                error: None,
            }
        } else {
            WindowCaptureResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                width,
                height,
                sha256: None,
                format: "win32-printwindow-bgra32".to_string(),
                byte_len: 0,
                error: Some("ERR_CAPTURE_FAILED".to_string()),
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn capture_target_window(
    hwnd_hex: &str,
    _expected_pid: Option<u32>,
    _expected_exe: Option<&str>,
) -> WindowCaptureResult {
    WindowCaptureResult {
        ok: false,
        hwnd: hwnd_hex.to_string(),
        width: 0,
        height: 0,
        sha256: None,
        format: "win32-printwindow-bgra32".to_string(),
        byte_len: 0,
        error: Some("ERR_WINDOWS_ONLY: Native window capture requires Windows 11 x64.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_drift_beyond_tolerance() {
        assert!(!has_rect_drifted((100, 200, 120, 36), (102, 200, 120, 36), 3));
        assert!(has_rect_drifted((100, 200, 120, 36), (110, 200, 120, 36), 3));
    }
}
