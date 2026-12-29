# 第三方组件与许可

本项目以 MIT 许可发布，详见 [LICENSE](LICENSE)。

## 随源码分发

### Tauri 2 框架及官方插件
- 本项目基于 Tauri 2 构建（`tauri`、`tauri-build` 及实际使用的官方插件）；底层窗口与 WebView 绑定组件（`tao`、`wry`）同属 Tauri 项目。
- 版权：Tauri Programme within The Commons Conservancy 及各贡献者。
- 许可：MIT 或 Apache-2.0（可任选其一）；许可全文见 Tauri 仓库根目录的 `LICENSE_MIT` 与 `LICENSE_APACHE`。
- 源码：https://github.com/tauri-apps/tauri

### Rust 依赖库
- 本项目使用的 Rust 依赖库及版本由 `src-tauri/Cargo.lock` 锁定，各依赖库遵循其各自许可（以 MIT、Apache-2.0 为主，其他依赖按其实际许可分发）。
- 源码与许可文本：https://crates.io/ 及各依赖库源码仓库。

### 前端第三方库
- marked（`src/marked.min.js`）：MIT
- DOMPurify（`src/purify.min.js`）：Apache-2.0 或 MPL-2.0（本项目按 Apache-2.0 使用）
- fflate（`src/fflate.min.js`）：MIT，许可文本见 `src/fflate-LICENSE.txt`
- ws（Node 端依赖）：MIT

### Gradle Wrapper（`src-tauri/gen/android/gradle/wrapper/gradle-wrapper.jar`）
- 许可：Apache-2.0；版权 Gradle Inc.

## 随产物分发

### WebView2Loader.dll
- 来自 Microsoft Edge WebView2 SDK，按 Microsoft 软件许可条款随应用再分发。

## 仅用于构建，不随产物分发

- NSIS 3（zlib/libpng，生成安装包）
- esbuild（MIT，前端打包）
- Rust 工具链、mingw-w64