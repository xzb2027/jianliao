package com.jianlian.chat

import android.content.ContentValues
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.io.FileOutputStream

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Android 15+ 强制 edge-to-edge：系统栏/刘海/输入法键盘会盖在 WebView 内容上。
    // 由原生层统一处理安全区（含软键盘 IME），把 WebView 缩进到安全区域内；
    // 随后把已处理的 inset 类型归零再向下传递，避免 WebView 再按 CSS safe-area 加一遍造成双重留白。
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, windowInsets ->
      val types = WindowInsetsCompat.Type.systemBars() or
        WindowInsetsCompat.Type.displayCutout() or
        WindowInsetsCompat.Type.ime()
      val insets = windowInsets.getInsets(types)
      view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
      WindowInsetsCompat.Builder(windowInsets)
        .setInsets(types, Insets.NONE)
        .build()
    }
    ViewCompat.requestApplyInsets(content)
  }

  // 把系统状态栏/导航栏图标的明暗权交给前端：应用内切换浅色/深色主题时，
  // 系统图标同步变深/变浅，避免“浅色主题配白色图标看不见”或深色主题配深色图标。
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // 首帧底色跟随系统深浅色：避免 WebView 默认白底在页面样式接管前闪一下
    val night = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
      android.content.res.Configuration.UI_MODE_NIGHT_YES
    val launchBg = android.graphics.Color.parseColor(if (night) "#16161A" else "#F6F2E7")
    runOnUiThread { webView.setBackgroundColor(launchBg) }
    webView.addJavascriptInterface(object {
      @JavascriptInterface
      fun setLightBackground(lightBackground: Boolean) {
        runOnUiThread {
          val controller = WindowCompat.getInsetsController(window, window.decorView)
          controller.isAppearanceLightStatusBars = lightBackground
          controller.isAppearanceLightNavigationBars = lightBackground
        }
      }

      // 真正把导出的 Markdown / JSON 写到系统“下载/简聊”目录。
      // 返回值：成功 "OK|下载/简聊/文件名"；失败 "ERR|中文原因"，前端据此提示，不再假报成功。
      @JavascriptInterface
      fun saveTextFile(fileName: String, mime: String, content: String): String {
        val result = try {
          val safeName = this@MainActivity.sanitizeFileName(fileName)
          val bytes = content.toByteArray(Charsets.UTF_8)
          val mimeType = if (mime.isBlank()) "application/octet-stream" else mime
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
              put(MediaStore.Downloads.DISPLAY_NAME, safeName)
              put(MediaStore.Downloads.MIME_TYPE, mimeType)
              put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/简聊")
              put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = applicationContext.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
              ?: throw IllegalStateException("无法在下载目录创建文件")
            try {
              val out = resolver.openOutputStream(uri)
                ?: throw IllegalStateException("无法打开输出文件")
              out.use { it.write(bytes) }
              val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
              resolver.update(uri, done, null, null)
            } catch (e: Throwable) {
              try { resolver.delete(uri, null, null) } catch (_: Throwable) {}
              throw e
            }
            "OK|下载/简聊/$safeName"
          } else {
            // Android 9 及以下没有 MediaStore.Downloads，存到应用专属下载目录（文件管理器可访问）
            val base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
            val dir = File(base, "简聊")
            if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("无法创建保存目录")
            val out = File(dir, safeName)
            FileOutputStream(out).use { it.write(bytes) }
            "OK|" + out.absolutePath
          }
        } catch (e: Throwable) {
          "ERR|" + (e.message ?: e.javaClass.simpleName)
        }
        return result.replace('\n', ' ').replace('\r', ' ')
      }

      }, "JianlianAndroid")
  }

  private fun sanitizeFileName(name: String): String {
    var cleaned = name.trim()
    if (cleaned.isEmpty()) cleaned = "简聊导出.txt"
    for (ch in charArrayOf('/', '\\', ':', '*', '?', '"', '<', '>', '|')) {
      cleaned = cleaned.replace(ch.toString(), "_")
    }
    cleaned = cleaned.filter { it.code >= 32 }.replace("..", "_").take(120)
    return if (cleaned.isBlank()) "简聊导出.txt" else cleaned
  }
}