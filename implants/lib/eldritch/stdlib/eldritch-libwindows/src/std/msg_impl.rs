use alloc::string::{String, ToString};
use eldritch_core::Value;

pub fn msg(
    message: String,
    target: Option<Value>,
    title: Option<String>,
    timeout: Option<i64>,
) -> Result<i64, String> {
    #[cfg(target_os = "windows")]
    {
        msg_windows(message, target, title, timeout).map_err(|e| e.to_string())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (message, target, title, timeout);
        Err("msg is only supported on Windows".to_string())
    }
}

#[cfg(target_os = "windows")]
enum Target {
    All,
    Session(u32),
}

#[cfg(target_os = "windows")]
fn parse_target(target: Option<Value>) -> anyhow::Result<Target> {
    match target {
        None => Ok(Target::All),
        Some(Value::String(s)) if s == "*" => Ok(Target::All),
        Some(Value::Int(id)) => {
            anyhow::ensure!(id >= 0, "invalid session id: {}", id);
            Ok(Target::Session(id as u32))
        }
        _ => Err(anyhow::anyhow!(
            "target must be \"*\" or a session id (int)"
        )),
    }
}

#[cfg(target_os = "windows")]
fn msg_windows(
    message: String,
    target: Option<Value>,
    title: Option<String>,
    timeout: Option<i64>,
) -> anyhow::Result<i64> {
    use windows_sys::Win32::Foundation::FALSE;
    use windows_sys::Win32::System::RemoteDesktop::WTS_CURRENT_SERVER_HANDLE;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND, MESSAGEBOX_RESULT,
    };

    let parsed = parse_target(target)?;
    let title = title.unwrap_or_else(|| "Message".to_string());
    let timeout_raw = timeout.unwrap_or(0);
    anyhow::ensure!(timeout_raw >= 0, "invalid timeout: {}", timeout_raw);
    let timeout_secs = timeout_raw as u32;

    let session_ids = resolve_sessions(&parsed)?;

    let mut sent: i64 = 0;
    let title_wide: alloc::vec::Vec<u16> =
        title.encode_utf16().chain(core::iter::once(0)).collect();
    let msg_wide: alloc::vec::Vec<u16> =
        message.encode_utf16().chain(core::iter::once(0)).collect();

    let style = MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND;

    for session_id in session_ids {
        let mut response: MESSAGEBOX_RESULT = 0;

        let result = unsafe {
            windows_sys::Win32::System::RemoteDesktop::WTSSendMessageW(
                WTS_CURRENT_SERVER_HANDLE,
                session_id,
                title_wide.as_ptr(),
                (title_wide.len() as u32 - 1) * 2,
                msg_wide.as_ptr(),
                (msg_wide.len() as u32 - 1) * 2,
                style,
                timeout_secs,
                &mut response,
                FALSE,
            )
        };

        if result == 0 {
            return Err(anyhow::anyhow!(
                "WTSSendMessageW failed for session {}: {}",
                session_id,
                std::io::Error::last_os_error()
            ));
        }
        sent += 1;
    }

    Ok(sent)
}

#[cfg(target_os = "windows")]
fn resolve_sessions(target: &Target) -> anyhow::Result<alloc::vec::Vec<u32>> {
    use alloc::vec::Vec;
    use windows_sys::Win32::System::RemoteDesktop::{
        WTS_CURRENT_SERVER_HANDLE, WTS_SESSION_INFOW, WTSActive, WTSEnumerateSessionsW,
        WTSFreeMemory,
    };

    match target {
        Target::Session(id) => Ok(Vec::from([*id])),
        Target::All => {
            let mut session_info_ptr: *mut WTS_SESSION_INFOW = core::ptr::null_mut();
            let mut session_count: u32 = 0;

            let ok = unsafe {
                WTSEnumerateSessionsW(
                    WTS_CURRENT_SERVER_HANDLE,
                    0,
                    1,
                    &mut session_info_ptr,
                    &mut session_count,
                )
            };

            anyhow::ensure!(
                ok != 0,
                "WTSEnumerateSessionsW failed: {}",
                std::io::Error::last_os_error()
            );

            if session_info_ptr.is_null() {
                return Ok(Vec::new());
            }

            let sessions =
                unsafe { core::slice::from_raw_parts(session_info_ptr, session_count as usize) };

            let result = sessions
                .iter()
                .filter(|s| s.State == WTSActive)
                .map(|s| s.SessionId)
                .collect();

            unsafe {
                WTSFreeMemory(session_info_ptr as *mut core::ffi::c_void);
            }

            Ok(result)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_msg_unsupported_on_non_windows() {
        #[cfg(not(target_os = "windows"))]
        assert!(msg("test".into(), None, None, None).is_err());
    }
}
