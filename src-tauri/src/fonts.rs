// 系统字体枚举（仅 Windows）
// 浏览器 JS 无法枚举已安装字体，这里用 Windows GDI 枚举字体家族，
// 再用 GetGlyphIndicesW 检测是否含中文字形（汉字“中”），只返回中文字体。

#[cfg(windows)]
use std::collections::BTreeSet;
#[cfg(any(windows, target_os = "android"))]
use std::sync::OnceLock;

// 字体枚举涉及注册表/GDI 字形检测，耗时较长；缓存结果，避免每次打开设置都卡一下。
#[cfg(windows)]
static FONT_CACHE: OnceLock<Vec<String>> = OnceLock::new();

#[cfg(windows)]
pub fn list_chinese_fonts() -> Vec<String> {
    FONT_CACHE.get_or_init(scan_chinese_fonts).clone()
}

#[cfg(windows)]
fn scan_chinese_fonts() -> Vec<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        CreateFontW, DeleteObject, GetDC, GetGlyphIndicesW, ReleaseDC, SelectObject, HGDIOBJ,
        GGI_MARK_NONEXISTING_GLYPHS,
    };
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    const FONTS_PATH: &str = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts";

    // 1) 从注册表收集字体家族名（HKLM 系统 + HKCU 用户）
    let mut families: BTreeSet<String> = BTreeSet::new();
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        if let Ok(key) = RegKey::predef(root).open_subkey(FONTS_PATH) {
            for item in key.enum_values().flatten() {
                let cleaned = clean_font_name(&item.0);
                if !cleaned.is_empty() {
                    families.insert(cleaned);
                }
            }
        }
    }

    if families.is_empty() {
        return Vec::new();
    }

    // 2) 检测每个字体是否含汉字“中”的字形
    let hdc = unsafe { GetDC(HWND::default()) };
    if hdc.is_invalid() {
        // 拿不到 DC 时降级：返回全部候选（交由前端再过滤）
        return families.into_iter().collect();
    }

    let han: Vec<u16> = "中".encode_utf16().chain(std::iter::once(0)).collect();
    let mut result: Vec<String> = Vec::new();
    for fam in &families {
        let face: Vec<u16> = fam.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            // DEFAULT_CHARSET=1, weight=400(常规), 其余取默认
            let font = CreateFontW(48, 0, 0, 0, 400, 0, 0, 0, 1, 0, 0, 0, 0, PCWSTR(face.as_ptr()));
            if !font.is_invalid() {
                let old = SelectObject(hdc, HGDIOBJ(font.0));
                let mut idx: u16 = 0xFFFF;
                GetGlyphIndicesW(hdc, PCWSTR(han.as_ptr()), 1, &mut idx, GGI_MARK_NONEXISTING_GLYPHS);
                // GGI_MARK_NONEXISTING_GLYPHS：缺字形时索引为 0xFFFF
                if idx != 0xFFFF {
                    result.push(fam.clone());
                }
                if !old.is_invalid() {
                    SelectObject(hdc, old);
                }
                let _ = DeleteObject(font);
            }
        }
    }
    unsafe {
        ReleaseDC(HWND::default(), hdc);
    }

    result.sort();
    result.dedup();
    result
}

// Android：扫描系统字体目录，返回常见中文字体家族名。
// Android 系统字体位于 /system/fonts，常见中文有 Noto Sans CJK / Noto Serif CJK 等。
// 这里返回一组通用家族名（前端也带降级预设），保证字体下拉不为空。
#[cfg(target_os = "android")]
static FONT_CACHE: OnceLock<Vec<String>> = OnceLock::new();

#[cfg(target_os = "android")]
pub fn list_chinese_fonts() -> Vec<String> {
    FONT_CACHE.get_or_init(scan_chinese_fonts_android).clone()
}

#[cfg(target_os = "android")]
fn scan_chinese_fonts_android() -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    // 优先探测系统字体文件是否含 CJK，有则加入对应家族名
    let candidates: &[(&str, &str)] = &[
        ("/system/fonts/NotoSansCJK-Regular.ttc", "Noto Sans CJK SC"),
        ("/system/fonts/NotoSansCJKsc-Regular.otf", "Noto Sans CJK SC"),
        ("/system/fonts/NotoSerifCJK-Regular.ttc", "Noto Serif CJK SC"),
        ("/system/fonts/SourceHanSansSC-Regular.otf", "Source Han Sans SC"),
        ("/system/fonts/DroidSansFallback.ttf", "Droid Sans Fallback"),
    ];
    for (path, family) in candidates {
        if std::path::Path::new(path).exists() && !v.contains(&family.to_string()) {
            v.push((*family).to_string());
        }
    }
    // 无论探测结果如何，给出通用回退家族（Web 视图必可用）
    for f in ["sans-serif", "serif", "monospace"] {
        if !v.contains(&f.to_string()) {
            v.push(f.to_string());
        }
    }
    v.sort();
    v.dedup();
    v
}

#[cfg(all(not(windows), not(target_os = "android")))]
pub fn list_chinese_fonts() -> Vec<String> {
    Vec::new()
}

// 清理注册表字体名：去掉 “(TrueType)/(OpenType)” 等括号后缀与常规样式后缀
#[cfg(windows)]
fn clean_font_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if let Some(i) = s.find(" (") {
        s.truncate(i);
    }
    for style in [
        " Regular", " Bold", " Italic", " Light", " Medium", " Semibold", " DemiBold",
        " ExtraBold", " Black", " Thin", " Condensed", " Narrow",
    ] {
        if s.ends_with(style) {
            s.truncate(s.len() - style.len());
        }
    }
    s.trim().to_string()
}
