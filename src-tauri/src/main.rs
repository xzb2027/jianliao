// 简聊 —— Windows 桌面入口
// windows_subsystem 仅在 Windows 有效，隐藏控制台窗口；其余平台不声明。
#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

fn main() {
    jianlian_lib::run();
}
