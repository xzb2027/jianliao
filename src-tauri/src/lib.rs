// 简聊 lib 入口：桌面与移动端共用。所有命令、state 与平台适配均在此。
// 简聊 —— 轻量级 AI 对话助手
// Rust 侧：窗口管理 + DPAPI key 存储 + 路径白名单 + 原子写入 + 外链安全 + 流式代理。

/// 发行版名称：现只有「简聊」。
/// 由 build.ps1 通过环境变量 JL_APP_NAME 在编译期注入；直接 cargo build 时默认「简聊」。
/// 注：旧「简聊·陪伴」双版本时期的标题识别分支仍保留在下方旧实例检测里，仅作历史兼容，当前不会触发。
const APP_NAME: &str = match option_env!("JL_APP_NAME") {
    Some(v) => v,
    None => "简聊",
};

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(not(target_os = "android"))]
use std::sync::atomic::AtomicU64;

use futures_util::future::{abortable, AbortHandle};
use jianlian_core::client::{self as core_client, CoreError, StreamOutcome};
use jianlian_core::request::RequestSpec;
use jianlian_core::{keys, store};
use serde::Serialize;
use tauri::Manager;
#[cfg(not(target_os = "android"))]
use tauri::WindowEvent;
#[cfg(target_os = "android")]
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;

mod fonts;
mod platform;
#[cfg(not(target_os = "android"))]
mod workarea;
#[cfg(not(target_os = "android"))]
mod window_pos;
#[cfg(not(target_os = "android"))]
use window_pos::sane_window_pos;

// ============ 窗口显示时机（对齐简记：前端决定显示，含看门狗） ============
// 桌面端 tauri.conf.json 把主窗口配成 visible:false + backgroundColor（Android 由
// tauri.android.conf.json 覆盖回 visible:true，保持原有行为），窗口创建后先隐藏；
// 前端把主题/字体/首屏内容落到 DOM 后调用 frontend_ready，这里幂等地 show() 一次
// （第一帧即成品外观，不再出现 WebView2 白底 → 主题翻色的白屏闪动）。
// 若前端脚本异常没回调，3 秒看门狗兜底 show()，保证不会出现「有进程没窗口」。
// 看门狗必须大于前端启动等待上限（配置 800ms + 会话 1200ms，共 2s），否则会在配置/会话水合完成前提前亮窗。

static FRONTEND_READY: AtomicBool = AtomicBool::new(false);
static SETUP_DONE: AtomicBool = AtomicBool::new(false);
#[cfg(not(target_os = "android"))]
static WINDOW_SHOWN: AtomicBool = AtomicBool::new(false);

#[cfg(not(target_os = "android"))]
const WINDOW_SHOW_TIMEOUT_MS: u64 = 3000;
#[cfg(not(target_os = "android"))]
const WINDOW_SHOW_POLL_MS: u64 = 50;

/// 幂等显示主窗口：只亮一次（frontend_ready 与看门狗谁先到谁生效），不重建 WebView。
#[cfg(not(target_os = "android"))]
fn reveal_main_window(app: &tauri::AppHandle) {
    if WINDOW_SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
        println!("[window] main shown (frontend_ready={})", FRONTEND_READY.load(Ordering::SeqCst));
    } else {
        println!("[window] window 'main' not found!");
    }
}

/// 看门狗：前端首屏就绪回调没来（脚本异常等）时兜底显示窗口，保证窗口不会一直隐藏。
#[cfg(not(target_os = "android"))]
fn show_watchdog(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut waited = 0u64;
        while waited < WINDOW_SHOW_TIMEOUT_MS {
            if WINDOW_SHOWN.load(Ordering::SeqCst) {
                return;
            }
            std::thread::sleep(Duration::from_millis(WINDOW_SHOW_POLL_MS));
            waited += WINDOW_SHOW_POLL_MS;
        }
        if !WINDOW_SHOWN.load(Ordering::SeqCst) {
            println!("[watchdog] frontend_ready 未到达，兜底显示主窗口");
            reveal_main_window(&app);
        }
    });
}

#[tauri::command]
fn frontend_ready(app: tauri::AppHandle) {
    FRONTEND_READY.store(true, Ordering::SeqCst);
    #[cfg(not(target_os = "android"))]
    reveal_main_window(&app);
    // Android 无多窗口概念，WebView 由 Activity 直接展示，无需 show
    #[cfg(target_os = "android")]
    let _ = &app;
}

// ============ 窗口几何记忆（移动/缩放节流落盘）——桌面端专属 ============

#[cfg(not(target_os = "android"))]
static SAVE_SEQ: AtomicU64 = AtomicU64::new(0);
#[cfg(not(target_os = "android"))]
static SAVE_DEBOUNCE_RUNNING: AtomicBool = AtomicBool::new(false);

#[cfg(not(target_os = "android"))]
fn save_window_now(win: &tauri::WebviewWindow) {
    if win.is_minimized().unwrap_or(false) || win.is_maximized().unwrap_or(false) {
        return;
    }
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        return;
    };
    if !sane_window_pos(pos.x, pos.y) || size.width < 400 || size.height < 300 {
        return;
    }
    let state = serde_json::json!({
        "x": pos.x,
        "y": pos.y,
        "width": size.width,
        "height": size.height,
    });
    let _ = store::config_save("window_state", &state);
}

/// 恢复上次保存的窗口位置与尺寸；返回是否读到并应用了有效状态。
#[cfg(not(target_os = "android"))]
fn restore_window_state(win: &tauri::WebviewWindow) -> bool {
    let Some(v) = store::config_load("window_state") else { return false };
    let (Some(x), Some(y), Some(w), Some(h)) = (
        v.get("x").and_then(|n| n.as_i64()),
        v.get("y").and_then(|n| n.as_i64()),
        v.get("width").and_then(|n| n.as_i64()),
        v.get("height").and_then(|n| n.as_i64()),
    ) else {
        return false;
    };
    if !sane_window_pos(x as i32, y as i32) || w < 640 || h < 420 || w > 20000 || h > 20000 {
        return false;
    }
    // 换显示器/拔掉副屏后，至少保证有一部分窗口落在某个现存显示器内
    let on_screen = win
        .available_monitors()
        .map(|monitors| {
            monitors.iter().any(|m| {
                let mp = m.position();
                let ms = m.size();
                let m_right = mp.x as i64 + ms.width as i64;
                let m_bottom = mp.y as i64 + ms.height as i64;
                x < m_right - 80
                    && x + w > mp.x as i64 + 80
                    && y < m_bottom - 40
                    && y + h > mp.y as i64 + 40
            })
        })
        .unwrap_or(false);
    if !on_screen {
        return false;
    }
    let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x as i32, y as i32)));
    let _ = win.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(w as u32, h as u32)));
    true
}

/// 单一去抖 worker：拖动/缩放窗口会连续触发几十上百个 Moved/Resized 事件，
/// 旧实现每个事件都 spawn 一个线程并各自等待 600ms，拖动时线程数暴涨且会同时读取窗口几何。
/// 现在最多只有一个 worker 存活：每次事件只递增序号，worker 等到序号 600ms 内不再变化才落盘一次。
#[cfg(not(target_os = "android"))]
fn save_window_throttled(app: tauri::AppHandle) {
    let seq = SAVE_SEQ.fetch_add(1, Ordering::AcqRel) + 1;
    if SAVE_DEBOUNCE_RUNNING.swap(true, Ordering::AcqRel) {
        return; // 已有 worker 在等，它醒来会检查到最新序号
    }
    std::thread::spawn(move || {
        let mut seen = seq;
        loop {
            std::thread::sleep(Duration::from_millis(600));
            let cur = SAVE_SEQ.load(Ordering::Acquire);
            if cur != seen {
                seen = cur;
                continue; // 期间又有新事件，重新等待 600ms 静默
            }
            if let Some(win) = app.get_webview_window("main") {
                save_window_now(&win);
            }
            // 保存本身可能耗时；期间若有新事件（序号变了）则继续等一轮，否则释放标记退出
            let after = SAVE_SEQ.load(Ordering::Acquire);
            if after != seen {
                seen = after;
                continue;
            }
            SAVE_DEBOUNCE_RUNNING.store(false, Ordering::Release);
            // 释放标记与 incoming 事件存在竞态：若刚释放就有新事件占了标记，由新 worker 负责；
            // 若新事件已递增序号但还没占标记，这里重新接管继续等待，避免最后一次移动丢失。
            if SAVE_SEQ.load(Ordering::Acquire) == seen {
                break;
            }
            if SAVE_DEBOUNCE_RUNNING.swap(true, Ordering::AcqRel) {
                break;
            }
            seen = SAVE_SEQ.load(Ordering::Acquire);
        }
    });
}

// ============ 启动 ============

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct Bootstrap {
    ready: bool,
    app_name: String,
    version: String,
    dpapi_ok: bool,
}

#[tauri::command(async)]
fn bootstrap() -> Result<Bootstrap, String> {
    Ok(Bootstrap {
        ready: true,
        app_name: APP_NAME.into(),
        version: env!("CARGO_PKG_VERSION").into(),
        dpapi_ok: keys::dpapi_selftest(),
    })
}

#[tauri::command]
fn ping() -> Result<String, String> {
    Ok("pong".into())
}

// ============ key 存储（DPAPI） ============

// 文件 IO / 系统调用统一放到异步命令线程执行，避免同步命令在主线程做磁盘写入、fsync 和锁等待卡住 UI。
#[tauri::command(async)]
fn key_save(provider: String, key: String) -> Result<(), String> {
    keys::key_save(&provider, &key)
}

#[tauri::command(async)]
fn key_get(provider: String) -> Result<String, String> {
    keys::key_get(&provider)
}

#[tauri::command(async)]
fn key_delete(provider: String) -> Result<(), String> {
    keys::key_delete(&provider)
}

#[tauri::command(async)]
fn key_list() -> Result<Vec<String>, String> {
    Ok(keys::key_list())
}

// ============ 配置读写（atomic_write + 损坏回退） ============

#[tauri::command(async)]
fn config_save(name: String, value: serde_json::Value) -> Result<(), String> {
    store::config_save(&name, &value)
}

#[tauri::command(async)]
fn config_load(name: String) -> Result<Option<serde_json::Value>, String> {
    Ok(store::config_load(&name))
}

// ============ 会话读写（sessions.json；图片/大文件不再塞 localStorage） ============

#[tauri::command(async)]
fn sessions_save(value: serde_json::Value) -> Result<(), String> {
    store::config_save("sessions", &value)
}

#[tauri::command(async)]
fn sessions_load() -> Result<Option<serde_json::Value>, String> {
    Ok(store::config_load("sessions"))
}

// 会话分片存储：一会话一文件（data/sessions/<id>.json），避免整份重写与单文件损坏丢全部
#[tauri::command(async)]
fn session_put(id: String, value: serde_json::Value) -> Result<(), String> {
    store::session_put(&id, &value)
}

#[tauri::command(async)]
fn session_delete(id: String) -> Result<(), String> {
    store::session_delete(&id)
}

#[tauri::command(async)]
fn sessions_load_all() -> Result<Vec<serde_json::Value>, String> {
    Ok(store::sessions_load_all())
}

// ============ 导出文件（桌面端保存备份/导出文本到「下载\简聊」，不再走 data: 链接下载） ============

fn sanitize_export_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect();
    let mut base = cleaned.trim().trim_matches('.').to_string();
    if base.is_empty() || base == "." || base == ".." {
        base = "简聊导出.txt".into();
    }
    // 限制总长度（按字符而非字节），保留扩展名
    if base.chars().count() > 100 {
        let ext = Path::new(&base).extension().and_then(|s| s.to_str()).map(|s| format!(".{}", s)).unwrap_or_default();
        let keep = 100usize.saturating_sub(ext.chars().count());
        let stem: String = Path::new(&base).file_stem().and_then(|s| s.to_str()).unwrap_or("导出").chars().take(keep).collect();
        base = format!("{}{}", stem, ext);
    }
    base
}

#[tauri::command(async)]
fn save_export_file(app: tauri::AppHandle, file_name: String, content: String) -> Result<String, String> {
    let safe_name = sanitize_export_name(&file_name);
    let dir = app
        .path()
        .download_dir()
        .map_err(|e| format!("找不到下载目录：{}", e))?
        .join("简聊");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{}", e))?;
    let mut path = dir.join(&safe_name);
    if path.exists() {
        let p = Path::new(&safe_name);
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("简聊导出");
        let ext = p.extension().and_then(|s| s.to_str()).map(|s| format!(".{}", s)).unwrap_or_default();
        let mut i = 1u32;
        loop {
            let candidate = dir.join(format!("{} ({}){}", stem, i, ext));
            if !candidate.exists() || i > 9999 {
                path = candidate;
                break;
            }
            i += 1;
        }
    }
    store::atomic_write(&path, content.as_bytes())?;
    Ok(path.to_string_lossy().into_owned())
}

// ============ 外链（协议白名单：桌面 ShellExecuteW / Android 系统 Intent） ============

#[tauri::command(async)]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !platform::is_openable(&url) {
        return Err("协议不在白名单（仅 http/https）".into());
    }
    #[cfg(target_os = "android")]
    {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| format!("打开链接失败: {}", e))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        platform::open_external(&url)
    }
}

// ============ 系统字体（枚举中文字体，供前端设置界面字体） ============

#[tauri::command(async)]
fn list_fonts() -> Result<Vec<String>, String> {
    Ok(fonts::list_chinese_fonts())
}

// ============ 流式 HTTP 代理 ============
// 浏览器/WebView 直连第三方 API 会被 CORS 拦截（智谱 BigModel 即如此）。
// 由 Rust 侧发请求并逐块回传，绕开浏览器同源策略。仅做透明转发，不落地任何数据。
// 协议约定（通过 Channel<String> 回传）：
//   正常数据块：原样 SSE 文本（含 "data: ...\n"）
//   HTTP 错误： 前缀 "\u{1}ERR\u{1}<status>\u{1}<body>"（前端解析后走既有错误映射）
//   连接失败： 前缀 "\u{1}NET\u{1}<message>"
//   结束：      前端在命令 Promise resolve 后收尾
// 取消：前端点击停止/超时后调用 stream_cancel(request_id)，立刻中止网络流。

#[derive(Default)]
struct StreamInner {
    handles: HashMap<String, AbortHandle>,
    // 取消命令可能比 stream_proxy 注册先到（例如刚点发送就立刻点停止），先记下来。
    // 记录时间用于过期清理：迟到的取消最多保留 15 秒，避免只取消不注册的请求长期占用表项。
    cancelled: HashMap<String, std::time::Instant>,
}

impl StreamInner {
    fn prune_cancelled(&mut self) {
        const CANCEL_TTL: Duration = Duration::from_secs(15);
        const MAX_CANCELLED: usize = 64;
        let now = std::time::Instant::now();
        self.cancelled.retain(|_, t| now.saturating_duration_since(*t) < CANCEL_TTL);
        while self.cancelled.len() >= MAX_CANCELLED {
            let Some(oldest) = self.cancelled.iter().min_by_key(|(_, t)| **t).map(|(k, _)| k.clone()) else { break };
            self.cancelled.remove(&oldest);
        }
    }
}

#[derive(Clone, Default)]
struct StreamRegistry(Arc<Mutex<StreamInner>>);

// 请求发送、UTF-8 流式解码、错误文案统一走 jianlian-core（与 CLI 共用同一份实现）；
// 这里只负责把 core 的结果转成前端约定的哨兵协议。
async fn run_stream_proxy(
    url: String,
    headers: Vec<(String, String)>,
    body: String,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    let body_value: serde_json::Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => {
            let _ = on_chunk.send(format!("\u{1}NET\u{1}请求体不是合法 JSON: {}", e));
            return Ok(());
        }
    };
    let req = RequestSpec { url, headers, body: body_value };
    let cancel = CancellationToken::new();
    let outcome = {
        let mut on_text = |chunk: String| {
            let _ = on_chunk.send(chunk);
        };
        core_client::stream_raw(&req, None, &cancel, &mut on_text).await
    };
    match outcome {
        Ok(StreamOutcome::Done) | Ok(StreamOutcome::Cancelled) => Ok(()),
        Err(CoreError::BadUrl(m)) => Err(m),
        Err(CoreError::Http { status, body }) => {
            let _ = on_chunk.send(format!("\u{1}ERR\u{1}{}\u{1}{}", status, body));
            Ok(())
        }
        Err(e) => {
            // 所有错误（含 Net 连接/DNS 失败）统一走 core 的文案映射，不把英文错误链直接透传给用户
            let msg = core_client::describe_error(&e);
            let _ = on_chunk.send(format!("\u{1}NET\u{1}{}", msg));
            Ok(())
        }
    }
}

#[tauri::command(async)]
async fn stream_proxy(
    request_id: String,
    url: String,
    headers: Vec<(String, String)>,
    body: String,
    on_chunk: tauri::ipc::Channel<String>,
    registry: tauri::State<'_, StreamRegistry>,
) -> Result<(), String> {
    let (abortable_fut, abort_handle) =
        abortable(run_stream_proxy(url, headers, body, on_chunk));
    {
        let mut inner = registry.0.lock().map_err(|_| "流式请求注册表不可用".to_string())?;
        inner.prune_cancelled();
        if inner.cancelled.remove(&request_id).is_some() {
            return Ok(());
        }
        if let Some(old) = inner.handles.insert(request_id.clone(), abort_handle) {
            old.abort();
        }
    }
    let result = abortable_fut.await;
    if let Ok(mut inner) = registry.0.lock() {
        inner.handles.remove(&request_id);
    }
    match result {
        Ok(inner) => inner,
        Err(_aborted) => Ok(()), // 前端主动停止 / 空闲超时取消
    }
}

#[tauri::command(async)]
fn stream_cancel(request_id: String, registry: tauri::State<'_, StreamRegistry>) -> Result<(), String> {
    if let Ok(mut inner) = registry.0.lock() {
        inner.prune_cancelled();
        if let Some(h) = inner.handles.remove(&request_id) {
            h.abort();
        } else {
            inner.cancelled.insert(request_id, std::time::Instant::now());
        }
    }
    Ok(())
}

/// 进程级单实例互斥体：命名互斥体在第一个进程退出（句柄随进程关闭）后自动销毁。
/// 不能用「枚举可见窗口」代替：主窗口初启是隐藏的（visible:false），冷启动阶段第二个实例检测不到第一个，
/// 会一起抢 WebView2 用户数据目录，表现为「双击没反应 / 窗口出不来」。
/// 返回 true 表示本进程是唯一实例；false 表示已有实例。成功时故意不关闭句柄，让互斥体随本进程存活。
#[cfg(windows)]
fn try_acquire_single_instance() -> bool {
    use std::sync::atomic::AtomicIsize;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;

    static MUTEX_HANDLE: AtomicIsize = AtomicIsize::new(0);
    let name: Vec<u16> = "Local\\Jianliao_SingleInstance_2027\0".encode_utf16().collect();
    unsafe {
        match CreateMutexW(None, windows::Win32::Foundation::BOOL(0), PCWSTR(name.as_ptr())) {
            Ok(h) => {
                if GetLastError() == ERROR_ALREADY_EXISTS {
                    // 拿到的只是已存在互斥体的新句柄，关掉不影响第一个实例的互斥体
                    let _ = CloseHandle(h);
                    false
                } else {
                    MUTEX_HANDLE.store(h.0 as isize, Ordering::SeqCst);
                    true
                }
            }
            Err(_) => true, // 创建互斥体失败不应阻止应用启动
        }
    }
}

/// 把已存在实例的窗口提到前台；找到并激活返回 true。
#[cfg(windows)]
fn focus_existing_instance() -> bool {
    use std::sync::atomic::{AtomicIsize, Ordering};
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, IsWindowVisible, SetForegroundWindow, ShowWindow, SW_RESTORE,
    };

    static FOUND: AtomicIsize = AtomicIsize::new(0);

    unsafe extern "system" fn cb(hwnd: HWND, _l: LPARAM) -> BOOL {
        let mut buf = [0u16; 256];
        let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
        if n > 0 {
            let title = String::from_utf16_lossy(&buf[..n as usize]);
            // 只认本发行版的标题（"简聊 · AI 对话助手" 或 "简聊·陪伴 · AI 对话助手"）：
            // 既避免误伤简压/简表/简记等同系程序，也避免基础版把陪伴版当成自己的旧实例拉起来
            let mine = title.trim() == APP_NAME
                || title.starts_with(&format!("{} · ", APP_NAME))
                || title.starts_with(&format!("{} - ", APP_NAME));
            if mine && unsafe { IsWindowVisible(hwnd) }.as_bool() {
                FOUND.store(hwnd.0 as isize, Ordering::Relaxed);
                return BOOL(0); // 找到即停止枚举
            }
        }
        BOOL(1)
    }

    unsafe {
        FOUND.store(0, Ordering::Relaxed);
        let _ = EnumWindows(Some(cb), LPARAM(0));
        let h = FOUND.load(Ordering::Relaxed);
        if h == 0 {
            return false;
        }
        let hwnd = HWND(h as *mut core::ffi::c_void);
        let _ = ShowWindow(hwnd, SW_RESTORE);
        let _ = SetForegroundWindow(hwnd);
        true
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 桌面端单实例：已有实例就等它的窗口显示出来并拉到前台，本进程直接退出。
    // 第一个实例冷启动阶段窗口是隐藏的，需要重试等待（看门狗 3 秒兜底 + 正常首屏约 1~2 秒），最多等 8 秒。
    #[cfg(windows)]
    {
        if !try_acquire_single_instance() {
            let deadline = std::time::Instant::now() + Duration::from_secs(8);
            loop {
                if focus_existing_instance() {
                    break;
                }
                if std::time::Instant::now() >= deadline {
                    break;
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            return;
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(StreamRegistry::default())
        .setup(|app| {
            // Android：先注入 App 私有沙盒目录作为数据根目录
            #[cfg(target_os = "android")]
            {
                if let Ok(dir) = app.path().app_data_dir() {
                    store::set_android_data_dir(dir);
                }
            }
            store::init();

            // 密钥存储自检：失败则启动警告（保存密钥会明确报错，不会写空值）
            if !keys::dpapi_selftest() {
                println!("[WARN] key storage selftest failed");
            }

            // 桌面端：恢复窗口位置/尺寸 + 看门狗；移动端无多窗口概念，跳过
            #[cfg(not(target_os = "android"))]
            {
                if let Some(win) = app.get_webview_window("main") {
                    println!("[setup] window found, visible={:?}", win.is_visible());
                    let restored = restore_window_state(&win);
                    if let Ok(pos) = win.outer_position() {
                        if !sane_window_pos(pos.x, pos.y) {
                            let _ = win.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(100.0, 100.0)));
                        }
                    }
                    // 首次启动或无有效状态时在工作区内居中；旧状态超出工作区时自动收口
                    workarea::fit_window_to_work_area(&win, !restored);
                    let app_handle = app.handle().clone();
                    win.on_window_event(move |event| match event {
                        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                            save_window_throttled(app_handle.clone());
                        }
                        WindowEvent::CloseRequested { .. } => {
                            if let Some(w) = app_handle.get_webview_window("main") {
                                save_window_now(&w);
                            }
                        }
                        _ => {}
                    });
                }
                SETUP_DONE.store(true, Ordering::SeqCst);
                show_watchdog(app.handle().clone());
            }
            #[cfg(target_os = "android")]
            {
                SETUP_DONE.store(true, Ordering::SeqCst);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            frontend_ready,
            bootstrap,
            ping,
            key_save,
            key_get,
            key_delete,
            key_list,
            config_save,
            config_load,
            sessions_save,
            sessions_load,
            session_put,
            session_delete,
            sessions_load_all,
            open_external,
            save_export_file,
            list_fonts,
            stream_proxy,
            stream_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running jianlian");
}