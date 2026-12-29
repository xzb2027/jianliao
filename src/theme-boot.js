/* 简聊 —— 首屏防闪烁（FOUC）引导脚本
 * 在样式表之前同步执行，把 <html> 的 data-theme 设成上次保存的主题，
 * 让第一帧就是最终配色，避免「米黄闪一下再翻暗色」。
 * 数据来自 localStorage 中 app.js 写入的 paint 缓存（同步读、零 IPC）。
 * 约束：外链脚本（CSP 禁止内联）、极小、无依赖、绝不抛错。
 * 与 app.js 的 PAINT_KEY 严格一致。
 */
(function () {
  var KEY = 'jianliao.paint.v1';
  var theme = 'follow';
  try {
    var raw = localStorage.getItem(KEY);
    if (raw) {
      var o = JSON.parse(raw);
      if (o && typeof o.theme === 'string' && o.theme) theme = o.theme;
      if (o && o.followSystem === true) theme = 'follow';
    }
  } catch (e) {}
  try {
    if (theme === 'follow') {
      // 与 app.js 的 FOLLOW_LIGHT_THEME 保持一致：跟随系统时浅色用纯净素白，深色用深邃暗黑
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'black' : 'white';
    }
  } catch (e) { theme = 'white'; }
  if (!/^[a-z]{3,12}$/.test(String(theme))) theme = '';
  try { if (theme) document.documentElement.setAttribute('data-theme', theme); } catch (e) {}
  // Android：第一时间把状态栏/导航栏图标明暗同步到首屏主题，避免启动时图标看不清
  try {
    if (theme && window.JianlianAndroid && typeof window.JianlianAndroid.setLightBackground === 'function') {
      var dark = theme === 'black' || theme === 'purple' || theme === 'inkgreen' || theme === 'dusk';
      window.JianlianAndroid.setLightBackground(!dark);
    }
  } catch (e) {}
})();
