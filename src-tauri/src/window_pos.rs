// 窗口坐标健壮性校验（简记同款）
// Windows 下窗口最小化时 outer_position() 常返回 (-32000, -32000) 这类屏幕外坐标。
// 若把它写入 window_state.json，下次启动 set_position 会把窗口放到屏幕外，
// 表现为任务栏有图标但看不到窗口页面。这里统一过滤这类异常坐标。

pub fn sane_window_pos(x: i32, y: i32) -> bool {
    // 正常多显示器布局的坐标很少低于 -10000 或高于 30000；
    // -32000 这个最小化哨兵值会被明确排除。
    x > -10000 && y > -10000 && x < 30000 && y < 30000
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_minimized_sentinel() {
        assert!(!sane_window_pos(-32000, -32000));
        assert!(!sane_window_pos(-32000, 100));
        assert!(!sane_window_pos(100, -32000));
    }

    #[test]
    fn accepts_normal_and_secondary_monitor_positions() {
        assert!(sane_window_pos(0, 0));
        assert!(sane_window_pos(100, 200));
        assert!(sane_window_pos(-1920, 0)); // 副屏在左
        assert!(sane_window_pos(1920, 0)); // 副屏在右
        assert!(sane_window_pos(-3840, 1080));
    }

    #[test]
    fn rejects_extreme_positions() {
        assert!(!sane_window_pos(50000, 0));
        assert!(!sane_window_pos(0, -50000));
        assert!(!sane_window_pos(32000, 32000));
    }
}
