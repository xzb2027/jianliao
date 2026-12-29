// 桌面/移动端平台相关的小工具：外链安全（协议白名单 + 桌面 ShellExecuteW / Android 系统 Intent）。
// 数据目录、密钥、配置读写、协议构造、SSE 解析、流式客户端均已下沉到 jianlian-core，与 CLI 共用。

pub fn is_openable(url: &str) -> bool {
    let u = url.trim().to_ascii_lowercase();
    u.starts_with("https://") || u.starts_with("http://")
}

#[cfg(windows)]
pub fn open_external(url: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    if !is_openable(url) {
        return Err("协议不在白名单（仅 http/https）".into());
    }
    let wide_url: Vec<u16> = OsStr::new(url).encode_wide().chain(std::iter::once(0)).collect();
    let wide_open: Vec<u16> = OsStr::new("open").encode_wide().chain(std::iter::once(0)).collect();
    let res = unsafe {
        ShellExecuteW(
            HWND::default(),
            PCWSTR::from_raw(wide_open.as_ptr()),
            PCWSTR::from_raw(wide_url.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if res.0 as isize <= 32 {
        return Err(format!("ShellExecuteW 失败: {}", res.0 as isize));
    }
    Ok(())
}

#[cfg(all(not(windows), not(target_os = "android")))]
pub fn open_external(url: &str) -> Result<(), String> {
    if !is_openable(url) {
        return Err("协议不在白名单（仅 http/https）".into());
    }
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_whitelist() {
        assert!(is_openable("https://platform.deepseek.com"));
        assert!(is_openable("http://localhost:11434"));
        assert!(is_openable("HTTPS://example.com/path")); // 与前端 /^https?:\/\//i 一致，大小写不敏感
        assert!(!is_openable("javascript:alert(1)"));
        assert!(!is_openable("file:///C:/x"));
        assert!(!is_openable("ftp://x"));
    }
}