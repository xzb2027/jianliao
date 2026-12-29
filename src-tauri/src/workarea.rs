// 当前显示器工作区适配（去掉任务栏后的可用区域）。
//
// 背景：tauri.conf.json 里的 width/height 是固定的逻辑像素，在高 DPI 或小屏上
// 加上标题栏后会顶到任务栏；恢复上次窗口状态时也可能把超出工作区的尺寸/坐标套回来。
// 本模块在窗口显示前统一做两层收口：
//   1. 尺寸不超过当前显示器工作区的 92%，四周至少留 24px 安全边距；
//   2. 首次启动或无可用记忆位置时在工作区内居中；恢复状态超出工作区时同样纠正。
// Windows 用 GetMonitorInfoW 的 rcWork（已排除任务栏）；非 Windows 保持原样。

const WORK_RATIO_PERCENT: i64 = 92;
const WORK_MARGIN: i32 = 24;
const MIN_INNER_WIDTH: i32 = 320;
const MIN_INNER_HEIGHT: i32 = 240;

#[derive(Clone, Copy, Debug)]
struct WorkArea {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[cfg(target_os = "windows")]
fn current_work_area(win: &tauri::WebviewWindow) -> Option<WorkArea> {
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };

    // Tauri 2 的 hwnd() 来自较新的 windows crate，这里取裸指针再包成本工程 windows 0.58 的 HWND，
    // 避免两套 windows-core 类型不兼容；HWND 本身只是透明指针。
    let raw_hwnd = win.hwnd().ok()?.0;
    let hwnd = windows::Win32::Foundation::HWND(raw_hwnd);
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if monitor.is_invalid() {
            return None;
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return None;
        }
        let rect = info.rcWork;
        let width = rect.right.checked_sub(rect.left)?;
        let height = rect.bottom.checked_sub(rect.top)?;
        if width <= 0 || height <= 0 {
            return None;
        }
        Some(WorkArea {
            x: rect.left,
            y: rect.top,
            width,
            height,
        })
    }
}

#[cfg(target_os = "windows")]
fn fit_window(win: &tauri::WebviewWindow, center: bool) {
    use tauri::{PhysicalPosition, PhysicalSize};

    if win.is_maximized().unwrap_or(false) {
        return;
    }
    let Some(area) = current_work_area(win) else {
        return;
    };
    let Ok(outer) = win.outer_size() else { return };
    let Ok(inner) = win.inner_size() else { return };
    if outer.width == 0 || outer.height == 0 || inner.width == 0 || inner.height == 0 {
        return;
    }

    // 标题栏/边框占用 = 外框尺寸 - 内容尺寸；限制的是外框，避免内容高度刚好却压到任务栏
    let frame_w = (outer.width as i32 - inner.width as i32).max(0);
    let frame_h = (outer.height as i32 - inner.height as i32).max(0);
    let max_outer_w = ((area.width as i64 * WORK_RATIO_PERCENT / 100) as i32)
        .min(area.width.saturating_sub(WORK_MARGIN * 2))
        .max(MIN_INNER_WIDTH + frame_w);
    let max_outer_h = ((area.height as i64 * WORK_RATIO_PERCENT / 100) as i32)
        .min(area.height.saturating_sub(WORK_MARGIN * 2))
        .max(MIN_INNER_HEIGHT + frame_h);
    let max_inner_w = (max_outer_w - frame_w).max(MIN_INNER_WIDTH);
    let max_inner_h = (max_outer_h - frame_h).max(MIN_INNER_HEIGHT);

    let target_w = (inner.width as i32).min(max_inner_w);
    let target_h = (inner.height as i32).min(max_inner_h);
    let resized = target_w != inner.width as i32 || target_h != inner.height as i32;
    if resized {
        let _ = win.set_size(PhysicalSize::new(target_w as u32, target_h as u32));
    }

    let outer_w = target_w.saturating_add(frame_w).min(area.width);
    let outer_h = target_h.saturating_add(frame_h).min(area.height);
    let pos = win.outer_position().ok();
    let inside = pos
        .map(|p| {
            let px = p.x as i64;
            let py = p.y as i64;
            let right = area.x as i64 + area.width as i64;
            let bottom = area.y as i64 + area.height as i64;
            px >= area.x as i64
                && py >= area.y as i64
                && px + outer_w as i64 <= right
                && py + outer_h as i64 <= bottom
        })
        .unwrap_or(false);

    // 用户自己调整过且完全在工作区内：保持原位置；首次启动或越界/被收口时在工作区内居中
    if center || !inside || resized {
        let x = area.x + (area.width - outer_w).max(0) / 2;
        let y = area.y + (area.height - outer_h).max(0) / 2;
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
}

/// 把主窗口收口到当前显示器工作区并避免压住任务栏。
/// `center` 为 true 时强制在工作区内居中；为 false 时只有当窗口越界或尺寸被收口才重新居中。
pub fn fit_window_to_work_area(win: &tauri::WebviewWindow, center: bool) {
    #[cfg(target_os = "windows")]
    {
        fit_window(win, center);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (win, center);
    }
}