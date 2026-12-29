use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const REDACTED_SECRET_VALUE: &str = "[REDACTED_SECRET]";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiaControlNode {
    pub id: String,
    pub name: String,
    pub role: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub enabled: bool,
    pub is_password: bool,
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiaObserveResult {
    pub ok: bool,
    pub hwnd: String,
    pub controls: Vec<UiaControlNode>,
    pub tree_hash: Option<String>,
    pub truncated: bool,
    pub error: Option<String>,
}

/// Redacts password/secret edit values in Rust before data ever crosses N-API into Node/LLM context.
pub fn sanitize_control_value(
    is_password: bool,
    control_name: &str,
    raw_value: Option<String>,
) -> Option<String> {
    if is_password {
        return Some(REDACTED_SECRET_VALUE.to_string());
    }
    let lower = control_name.to_ascii_lowercase();
    if lower.contains("password")
        || lower.contains("passcode")
        || lower.contains("secret")
        || lower.contains("token")
        || lower.contains("cvv")
        || lower.contains("pin")
    {
        return Some(REDACTED_SECRET_VALUE.to_string());
    }
    raw_value
}

pub fn compute_tree_hash(controls: &[UiaControlNode]) -> String {
    let serialized = serde_json::to_vec(controls).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(serialized);
    format!("{:x}", hasher.finalize())
}

#[cfg(target_os = "windows")]
fn map_control_type_name(control_type_id: i32) -> &'static str {
    // Standard Win32 UIA ControlTypeIds (uiautomationclient.h)
    match control_type_id {
        50000 => "button",
        50002 => "checkbox",
        50003 => "combobox",
        50004 => "edit",
        50005 => "hyperlink",
        50006 => "image",
        50007 => "listitem",
        50008 => "list",
        50009 => "menu",
        50011 => "menuitem",
        50013 => "radiobutton",
        50014 => "scrollbar",
        50015 => "slider",
        50018 => "tab",
        50019 => "tabitem",
        50020 => "text",
        50021 => "toolbar",
        50025 => "custom",
        50026 => "group",
        50030 => "document",
        50032 => "window",
        50033 => "pane",
        _ => "control",
    }
}

/// Bounded Win32 IUIAutomation traversal scoped strictly to a verified, non-elevated target HWND.
/// Runs on a dedicated COM STA thread (COINIT_APARTMENTTHREADED) to avoid MTA deadlocks.
#[cfg(target_os = "windows")]
pub fn inspect_window_bounded(
    hwnd_hex: &str,
    expected_pid: Option<u32>,
    expected_exe: Option<&str>,
    max_depth: u32,
    max_nodes: u32,
) -> UiaObserveResult {
    use std::collections::VecDeque;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern,
        UIA_ValuePatternId,
    };

    let (hwnd, _identity) = match crate::integrity::verify_window_identity(hwnd_hex, expected_pid, expected_exe) {
        Ok(v) => v,
        Err(err) => {
            return UiaObserveResult {
                ok: false,
                hwnd: hwnd_hex.to_string(),
                controls: Vec::new(),
                tree_hash: None,
                truncated: false,
                error: Some(err),
            };
        }
    };

    let hwnd_usize = hwnd.0 as usize;
    let hwnd_str = hwnd_hex.to_string();
    let depth_limit = max_depth.clamp(1, 10);
    let node_limit = max_nodes.clamp(1, 250) as usize;

    let handle = std::thread::spawn(move || -> UiaObserveResult {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            if hr.is_err() {
                return UiaObserveResult {
                    ok: false,
                    hwnd: hwnd_str,
                    controls: Vec::new(),
                    tree_hash: None,
                    truncated: false,
                    error: Some(format!("ERR_COM_INIT_FAILED: {hr:?}")),
                };
            }

            let result = (|| -> Result<(Vec<UiaControlNode>, bool), String> {
                let automation: IUIAutomation =
                    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                        .map_err(|e| format!("ERR_UIA_CREATE: {e}"))?;
                let target_hwnd = windows::Win32::Foundation::HWND(hwnd_usize as *mut core::ffi::c_void);
                let root: IUIAutomationElement = automation
                    .ElementFromHandle(target_hwnd)
                    .map_err(|e| format!("ERR_UIA_ELEMENT_FROM_HANDLE: {e}"))?;
                let walker = automation
                    .ControlViewWalker()
                    .map_err(|e| format!("ERR_UIA_WALKER: {e}"))?;

                let mut controls: Vec<UiaControlNode> = Vec::new();
                let mut queue: VecDeque<(IUIAutomationElement, u32)> = VecDeque::new();
                let mut truncated = false;
                queue.push_back((root, 0));

                while let Some((elem, depth)) = queue.pop_front() {
                    if crate::is_kill_switch_active() {
                        return Err("ERR_STOPPED".to_string());
                    }
                    if controls.len() >= node_limit {
                        truncated = true;
                        break;
                    }

                    let name = elem.CurrentName().map(|s| s.to_string()).unwrap_or_default();
                    let auto_id = elem
                        .CurrentAutomationId()
                        .map(|s| s.to_string())
                        .unwrap_or_default();
                    let ctrl_type_id = elem.CurrentControlType().map(|c| c.0).unwrap_or(0);
                    let role = map_control_type_name(ctrl_type_id).to_string();
                    let rect = elem.CurrentBoundingRectangle().unwrap_or_default();
                    let width = (rect.right - rect.left).max(0);
                    let height = (rect.bottom - rect.top).max(0);
                    let enabled = elem.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(false);
                    let is_password = elem.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true);
                    let sensitive = sanitize_control_value(is_password, &format!("{name} {auto_id}"), None).is_some();

                    let raw_value = if sensitive {
                        None
                    } else {
                        elem.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                            .ok()
                            .and_then(|vp| vp.CurrentValue().ok())
                            .map(|b| b.to_string())
                    };
                    let sanitized_value = sanitize_control_value(is_password, &format!("{name} {auto_id}"), raw_value);

                    let id = if !auto_id.is_empty() {
                        auto_id
                    } else {
                        format!("uia-{}-{}", depth, controls.len())
                    };

                    if width > 0 && height > 0 {
                        controls.push(UiaControlNode {
                            id,
                            name,
                            role,
                            x: rect.left,
                            y: rect.top,
                            width,
                            height,
                            enabled,
                            is_password: is_password || sanitized_value.as_deref() == Some(REDACTED_SECRET_VALUE),
                            value: sanitized_value,
                        });
                    }

                    if depth < depth_limit {
                        if let Ok(mut child) = walker.GetFirstChildElement(&elem) {
                            loop {
                                queue.push_back((child.clone(), depth + 1));
                                match walker.GetNextSiblingElement(&child) {
                                    Ok(next) => child = next,
                                    Err(_) => break,
                                }
                            }
                        }
                    }
                }

                Ok((controls, truncated))
            })();

            CoUninitialize();

            match result {
                Ok((controls, truncated)) => {
                    let tree_hash = Some(compute_tree_hash(&controls));
                    UiaObserveResult {
                        ok: true,
                        hwnd: hwnd_str,
                        controls,
                        tree_hash,
                        truncated,
                        error: None,
                    }
                }
                Err(err) => UiaObserveResult {
                    ok: false,
                    hwnd: hwnd_str,
                    controls: Vec::new(),
                    tree_hash: None,
                    truncated: false,
                    error: Some(err),
                },
            }
        }
    });

    handle.join().unwrap_or_else(|_| UiaObserveResult {
        ok: false,
        hwnd: hwnd_hex.to_string(),
        controls: Vec::new(),
        tree_hash: None,
        truncated: false,
        error: Some("ERR_UIA_STA_PANIC".to_string()),
    })
}

/// Pure facts from a raw hit-to-root chain. Only a same-process, noninteractive
/// Text child may lead to an exact Button AutomationId. All input still uses
/// the physical OS hit and foreground guard; this does not invoke UIA actions.
#[derive(Debug)]
struct ClickHitFact {
    pid: i32,
    id: String,
    role: i32,
    enabled: bool,
    secret: bool,
    focusable: bool,
    actionless: bool,
    contains_point: bool,
    is_root: bool,
}

fn validate_click_hit_path(path: &[ClickHitFact], expected_pid: u32, selected_id: &str) -> Result<(), &'static str> {
    let mut found_exact_control = false;
    for (index, node) in path.iter().enumerate() {
        if node.pid < 0 || node.pid as u32 != expected_pid {
            return Err("ERR_UIA_HIT_OTHER_PROCESS");
        }
        if !found_exact_control {
            if node.id == selected_id {
                if !node.enabled || node.secret || !node.contains_point {
                    return Err("ERR_UIA_SELECTED_CONTROL_UNVERIFIED");
                }
                // The observed native WPF Button has a passive TextBlock child at its center.
                // Do not infer arbitrary actionable ancestors or allow an independent child.
                if index > 0 && node.role != 50000 {
                    return Err("ERR_UIA_DESCENDANT_PARENT_UNSUPPORTED");
                }
                found_exact_control = true;
            } else if node.is_root
                || !node.id.is_empty() || node.role != 50020
                || !node.enabled || node.secret || node.focusable || !node.actionless
                || !node.contains_point {
                return Err("ERR_UIA_HIT_NOT_SELECTED_CONTROL");
            }
        }
        if node.is_root {
            return if found_exact_control { Ok(()) } else { Err("ERR_UIA_TARGET_OUTSIDE_ROOT") };
        }
    }
    Err("ERR_UIA_TARGET_OUTSIDE_ROOT")
}

/// UIA can expose a legacy MSAA proxy even for a WPF TextBlock. Only the
/// verified passive static-text shape is allowed; all actual default actions,
/// actionable roles, and unknown/nonzero state continue to fail closed.
fn passive_legacy_static_text(role: u32, state: u32, default_action_empty: bool) -> bool {
    role == 41 /* ROLE_SYSTEM_STATICTEXT */ && state == 0 && default_action_empty
}
#[cfg(target_os = "windows")]
fn passive_text_has_no_action_patterns(element: &windows::Win32::UI::Accessibility::IUIAutomationElement) -> Result<bool, &'static str> {
    use windows::Win32::UI::Accessibility::*;
    // SynchronizedInput and read-only Text patterns are not independent actions.
    // Any actual action/focus capability or unverified availability refuses the descendant.
    let properties = [
        UIA_IsInvokePatternAvailablePropertyId, UIA_IsTogglePatternAvailablePropertyId,
        UIA_IsSelectionItemPatternAvailablePropertyId, UIA_IsSelectionPatternAvailablePropertyId,
        UIA_IsExpandCollapsePatternAvailablePropertyId, UIA_IsValuePatternAvailablePropertyId,
        UIA_IsRangeValuePatternAvailablePropertyId, UIA_IsScrollPatternAvailablePropertyId,
        UIA_IsScrollItemPatternAvailablePropertyId, UIA_IsLegacyIAccessiblePatternAvailablePropertyId,
        UIA_IsDragPatternAvailablePropertyId, UIA_IsDropTargetPatternAvailablePropertyId,
        UIA_IsTextEditPatternAvailablePropertyId, UIA_IsTransformPatternAvailablePropertyId,
        UIA_IsDockPatternAvailablePropertyId, UIA_IsWindowPatternAvailablePropertyId,
        UIA_IsCustomNavigationPatternAvailablePropertyId, UIA_IsVirtualizedItemPatternAvailablePropertyId,
        UIA_IsItemContainerPatternAvailablePropertyId, UIA_IsMultipleViewPatternAvailablePropertyId,
    ];
    for property in properties {
        let value = unsafe { element.GetCurrentPropertyValue(property) }.map_err(|_| "ERR_UIA_DESCENDANT_PATTERN_UNVERIFIED")?;
        // UI Automation pattern-availability properties must actually be VT_BOOL.
        // Do not treat an unsupported object or coercible string/integer as false.
        if unsafe { value.as_raw().Anonymous.Anonymous.vt } != 11 /* VT_BOOL */ {
            return Err("ERR_UIA_DESCENDANT_PATTERN_UNVERIFIED");
        }
        if bool::try_from(&value).map_err(|_| "ERR_UIA_DESCENDANT_PATTERN_UNVERIFIED")? {
            if property == UIA_IsLegacyIAccessiblePatternAvailablePropertyId {
                // Verified on the owned WPF fixture: native UIA may advertise an
                // IAccessible proxy for a static TextBlock with no default action.
                // Inspect metadata only. Never invoke the legacy pattern.
                let legacy = unsafe { element.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(UIA_LegacyIAccessiblePatternId) }
                    .map_err(|_| "ERR_UIA_DESCENDANT_LEGACY_UNVERIFIED")?;
                let role = unsafe { legacy.CurrentRole() }.map_err(|_| "ERR_UIA_DESCENDANT_LEGACY_UNVERIFIED")?;
                let state = unsafe { legacy.CurrentState() }.map_err(|_| "ERR_UIA_DESCENDANT_LEGACY_UNVERIFIED")?;
                let empty = unsafe { legacy.CurrentDefaultAction() }.map_err(|_| "ERR_UIA_DESCENDANT_LEGACY_UNVERIFIED")?.is_empty();
                if !passive_legacy_static_text(role, state, empty) { return Ok(false); }
            } else {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// Validate a real UIA control under the exact authorized HWND, using its stable AutomationId.
/// Clicking permits only the exact element or its verified passive Text child; typing still
/// requires the exact focused edit. No coordinate-only or traversal-index fallback.
#[cfg(target_os = "windows")]
pub fn verify_input_control(
    hwnd: windows::Win32::Foundation::HWND,
    expected_pid: u32,
    control_id: &str,
    point: Option<(i32, i32)>,
) -> Result<(), &'static str> {
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation};
    if control_id.is_empty() || control_id.starts_with("uia-") { return Err("ERR_CONTROL_ID_UNVERIFIED"); }
    let key = control_id.to_owned();
    let hwnd_value = hwnd.0 as usize;
    std::thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() { return Err("ERR_UIA_INIT"); }
        let checked = (|| -> Result<(), &'static str> {
            let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(|_| "ERR_UIA_CREATE")?;
            let root = automation.ElementFromHandle(HWND(hwnd_value as *mut core::ffi::c_void)).map_err(|_| "ERR_UIA_ROOT")?;
            let walker = automation.RawViewWalker().map_err(|_| "ERR_UIA_WALKER")?;
            if let Some((x, y)) = point {
                let mut current = automation.ElementFromPoint(POINT { x, y }).map_err(|_| "ERR_UIA_TARGET")?;
                let mut path = Vec::new();
                let mut found = false;
                for _ in 0..64 {
                    if crate::is_kill_switch_active() { return Err("ERR_STOPPED"); }
                    let pid = current.CurrentProcessId().map_err(|_| "ERR_UIA_TARGET_PID")?;
                    if pid < 0 || pid as u32 != expected_pid { return Err("ERR_UIA_HIT_OTHER_PROCESS"); }
                    let is_root = automation.CompareElements(&current, &root).map_err(|_| "ERR_UIA_COMPARE")?.as_bool();
                    // Once the selected exact control is found, prove its raw root ancestry
                    // without inspecting unrelated container values or action properties.
                    if found {
                        path.push(ClickHitFact {
                            pid, id: String::new(), role: 0, enabled: true, secret: false,
                            focusable: false, actionless: true, contains_point: true, is_root,
                        });
                    } else {
                        let id = current.CurrentAutomationId().map_err(|_| "ERR_UIA_TARGET_ID")?.to_string();
                        let name = current.CurrentName().map_err(|_| "ERR_UIA_TARGET_NAME")?.to_string();
                        let role = current.CurrentControlType().map_err(|_| "ERR_UIA_CONTROL_TYPE")?.0;
                        let enabled = current.CurrentIsEnabled().map_err(|_| "ERR_UIA_TARGET_ENABLED")?.as_bool();
                        let password = current.CurrentIsPassword().map_err(|_| "ERR_UIA_TARGET_SECRET")?.as_bool();
                        let secret = sanitize_control_value(password, &format!("{name} {id}"), None).is_some();
                        let rect = current.CurrentBoundingRectangle().map_err(|_| "ERR_UIA_TARGET_RECT")?;
                        let on_screen = !current.CurrentIsOffscreen().map_err(|_| "ERR_UIA_TARGET_OFFSCREEN")?.as_bool();
                        let contains_point = on_screen && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
                        let focusable = current.CurrentIsKeyboardFocusable().map_err(|_| "ERR_UIA_TARGET_FOCUSABLE")?.as_bool();
                        let actionless = if id.is_empty() && role == 50020 && !focusable {
                            passive_text_has_no_action_patterns(&current)?
                        } else { false };
                        found = id == key;
                        path.push(ClickHitFact { pid, id, role, enabled, secret, focusable, actionless, contains_point, is_root });
                        // Fail fast on an unrelated/interactable hit instead of climbing arbitrary UI.
                        if !found && (is_root || !actionless || !enabled || secret || !contains_point) {
                            return Err("ERR_UIA_HIT_NOT_SELECTED_CONTROL");
                        }
                    }
                    if is_root { return validate_click_hit_path(&path, expected_pid, &key); }
                    current = walker.GetParentElement(&current).map_err(|_| "ERR_UIA_TARGET_OUTSIDE_ROOT")?;
                }
                return Err("ERR_UIA_TARGET_OUTSIDE_ROOT");
            }

            let target = automation.GetFocusedElement().map_err(|_| "ERR_UIA_TARGET")?;
            let pid = target.CurrentProcessId().map_err(|_| "ERR_UIA_TARGET_PID")?;
            let id = target.CurrentAutomationId().map_err(|_| "ERR_UIA_TARGET_ID")?.to_string();
            let name = target.CurrentName().map_err(|_| "ERR_UIA_TARGET_NAME")?.to_string();
            let enabled = target.CurrentIsEnabled().map_err(|_| "ERR_UIA_TARGET_ENABLED")?.as_bool();
            let password = target.CurrentIsPassword().map_err(|_| "ERR_UIA_TARGET_SECRET")?.as_bool();
            if pid < 0 || pid as u32 != expected_pid || id != key || !enabled || sanitize_control_value(password, &format!("{name} {id}"), None).is_some() {
                return Err("ERR_UIA_TARGET_MISMATCH");
            }
            if !target.CurrentHasKeyboardFocus().map_err(|_| "ERR_UIA_FOCUS")?.as_bool() || target.CurrentControlType().map_err(|_| "ERR_UIA_CONTROL_TYPE")?.0 != 50004 {
                return Err("ERR_UIA_FOCUSED_EDIT_REQUIRED");
            }
            let mut current = target;
            for _ in 0..64 {
                if automation.CompareElements(&current, &root).map_err(|_| "ERR_UIA_COMPARE")?.as_bool() { return Ok(()); }
                current = walker.GetParentElement(&current).map_err(|_| "ERR_UIA_TARGET_OUTSIDE_ROOT")?;
            }
            Err("ERR_UIA_TARGET_OUTSIDE_ROOT")
        })();
        CoUninitialize();
        checked
    }).join().unwrap_or(Err("ERR_UIA_STA_PANIC"))
}

#[cfg(not(target_os = "windows"))]
pub fn inspect_window_bounded(
    hwnd_hex: &str,
    _expected_pid: Option<u32>,
    _expected_exe: Option<&str>,
    _max_depth: u32,
    _max_nodes: u32,
) -> UiaObserveResult {
    UiaObserveResult {
        ok: false,
        hwnd: hwnd_hex.to_string(),
        controls: Vec::new(),
        tree_hash: None,
        truncated: false,
        error: Some("ERR_WINDOWS_ONLY: Native IUIAutomation requires Windows 11 x64.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_password_controls_before_napi_crossing() {
        assert_eq!(
            sanitize_control_value(true, "Field", Some("hunter2".to_string())),
            Some(REDACTED_SECRET_VALUE.to_string())
        );
        assert_eq!(
            sanitize_control_value(false, "Mock Secret Input", Some("topsecret".to_string())),
            Some(REDACTED_SECRET_VALUE.to_string())
        );
        assert_eq!(
            sanitize_control_value(false, "Candidate Name", Some("Jane Doe".to_string())),
            Some("Jane Doe".to_string())
        );
    }
}

#[cfg(test)]
mod click_hit_tests {
    use super::*;

    fn fact(pid: i32, id: &str, role: i32, is_root: bool) -> ClickHitFact {
        ClickHitFact {
            pid, id: id.to_owned(), role, enabled: true, secret: false, focusable: false,
            actionless: id.is_empty() && role == 50020, contains_point: true, is_root,
        }
    }
    fn text() -> ClickHitFact { fact(4100, "", 50020, false) }
    fn button() -> ClickHitFact { fact(4100, "desklattice-qa-highlight", 50000, false) }
    fn root() -> ClickHitFact { fact(4100, "", 50032, true) }


    #[test]
    fn accepts_only_evidenced_passive_static_legacy_proxy() {
        assert!(passive_legacy_static_text(41, 0, true));
        assert!(!passive_legacy_static_text(41, 0, false)); // actual default action
        assert!(!passive_legacy_static_text(43, 0, true)); // pushbutton role
        assert!(!passive_legacy_static_text(30, 0, true)); // link role
        assert!(!passive_legacy_static_text(41, 0x0010_0000, true)); // focusable/stateful proxy
        assert!(!passive_legacy_static_text(41, 1, true)); // unknown/nonzero state
    }
    #[test]
    fn accepts_exact_button_or_its_verified_passive_text_child() {
        assert!(validate_click_hit_path(&[button(), root()], 4100, "desklattice-qa-highlight").is_ok());
        assert!(validate_click_hit_path(&[text(), button(), root()], 4100, "desklattice-qa-highlight").is_ok());
    }

    #[test]
    fn denies_sibling_or_stale_selected_id() {
        assert!(validate_click_hit_path(&[text(), fact(4100, "other-button", 50000, false), root()], 4100, "desklattice-qa-highlight").is_err());
        assert!(validate_click_hit_path(&[button(), root()], 4100, "stale-id").is_err());
    }

    #[test]
    fn denies_other_process_even_under_matching_parent() {
        assert_eq!(validate_click_hit_path(&[fact(4200, "", 50020, false), button(), root()], 4100, "desklattice-qa-highlight"), Err("ERR_UIA_HIT_OTHER_PROCESS"));
        assert_eq!(validate_click_hit_path(&[text(), button(), fact(4200, "", 50032, true)], 4100, "desklattice-qa-highlight"), Err("ERR_UIA_HIT_OTHER_PROCESS"));
    }

    #[test]
    fn denies_any_nested_actionable_child_or_separate_stable_id() {
        let mut actionable_text = text();
        actionable_text.actionless = false;
        assert!(validate_click_hit_path(&[actionable_text, button(), root()], 4100, "desklattice-qa-highlight").is_err());
        let mut focusable_text = text();
        focusable_text.focusable = true;
        assert!(validate_click_hit_path(&[focusable_text, button(), root()], 4100, "desklattice-qa-highlight").is_err());
        assert!(validate_click_hit_path(&[fact(4100, "", 50000, false), button(), root()], 4100, "desklattice-qa-highlight").is_err());
        let mut independent = text();
        independent.id = "child-action".to_owned();
        assert!(validate_click_hit_path(&[independent, button(), root()], 4100, "desklattice-qa-highlight").is_err());
    }

    #[test]
    fn denies_overlay_or_missing_exact_root_even_when_id_matches() {
        let mut overlay = text();
        overlay.is_root = true;
        assert!(validate_click_hit_path(&[overlay], 4100, "desklattice-qa-highlight").is_err());
        assert_eq!(validate_click_hit_path(&[text(), button()], 4100, "desklattice-qa-highlight"), Err("ERR_UIA_TARGET_OUTSIDE_ROOT"));
    }

    #[test]
    fn denies_secret_disabled_or_pixel_outside_target_or_nonbutton_ancestor() {
        let mut secret = text();
        secret.secret = true;
        assert!(validate_click_hit_path(&[secret, button(), root()], 4100, "desklattice-qa-highlight").is_err());
        let mut disabled = button();
        disabled.enabled = false;
        assert!(validate_click_hit_path(&[text(), disabled, root()], 4100, "desklattice-qa-highlight").is_err());
        let mut outside = button();
        outside.contains_point = false;
        assert!(validate_click_hit_path(&[text(), outside, root()], 4100, "desklattice-qa-highlight").is_err());
        assert_eq!(validate_click_hit_path(&[text(), fact(4100, "desklattice-qa-highlight", 50004, false), root()], 4100, "desklattice-qa-highlight"), Err("ERR_UIA_DESCENDANT_PARENT_UNSUPPORTED"));
    }
}