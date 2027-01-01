# 简聊

> 轻量、配置和会话都保存在本机的 Windows / Android AI 对话助手。

**[下载最新版](https://github.com/xzb2027/jianliao/releases/latest)** · Windows 安装包 `Jianliao_v2027.1.2_Setup.exe` / 绿色版 `Jianliao_v2027.1.2_Portable.zip` / Android `Jianliao_v2027.1.2_Android.apk` / CLI `JianliaoCLI_v2027.1.2_Windows_x64.zip`

- **平台**：Windows 10/11 x64 · Android（arm64-v8a）
- **Windows 签名**：当前 Windows 产物未做 Authenticode 代码签名，SmartScreen 可能提示未知发布者。
- **技术栈**：Tauri 2 + Rust + 原生 HTML/CSS/JS
- **模型**：支持配置多家服务商的 API，不绑定单一账号
- **特点**：流式对话、深度思考、上下文压缩、图片 / 文档附件、长会话管理、会话备份恢复；配置和 API 密钥保存在本机

![简聊对话界面](docs/previews/main.png)

## 这是什么

简聊是一个自带界面的 AI 对话客户端：填入你已有服务商的 API 地址、密钥和模型即可使用，支持多服务商配置和流式对话。对话只发送到你配置的服务商接口，不经过额外的账号或中转服务；会话保存在本机，可以按需导出、备份或压缩上下文。

## 主要功能

- 多服务商模型配置、流式对话与深度思考（自动 / 开启 / 关闭三态）
- 上下文压缩、长会话管理、会话备份 / 恢复 / 导出
- 图片与纯文本附件；本地解析新版 Word / Excel 为文本附件
- 适配 Windows 桌面与 Android，两端的配置和数据各自保存在本地
- 内置护眼米黄等多种主题，可在设置中切换

## 快速开始

1. 在 [Releases](https://github.com/xzb2027/jianliao/releases/latest) 下载 Windows 或 Android 版本。
2. 打开应用，在设置中填写服务商 API 地址、密钥和模型名称。
3. 新建会话开始聊天；如需导出或备份，从左侧栏的「会话数据」进入。

## 命令行版（CLI）

Windows 发布附件提供 `JianliaoCLI_v2027.1.2_Windows_x64.zip`，解压后运行 `jianlian-cli.exe`。CLI 与桌面端共用模型配置（`config.json`）和 DPAPI 加密保存的 API Key（`keys.json`）。

```powershell
# 单轮提问（省略问题文本时从 stdin 读取，支持管道）
jianlian-cli.exe ask "用一句话介绍简聊"
jianlian-cli.exe ask -c "继续展开"
jianlian-cli.exe ask --no-stream -q "只输出正文"

# 交互式多轮对话
jianlian-cli.exe chat

# 查看模型与配置
jianlian-cli.exe models
jianlian-cli.exe config show
jianlian-cli.exe config set-key custom:xxxx

# 管道输入
Get-Content .\note.md | jianlian-cli.exe ask -q "总结要点"
```

常用选项：`-m/--model` 指定模型，`-p/--provider` 指定提供商，`--json` 输出结构化结果，`--session <名称>` 使用命名会话，`-c/--continue` 续接上一次 CLI 会话。

## 目录说明

| 路径 | 说明 |
| --- | --- |
| `src/` | 前端成品：`index.html`、`theme-boot.js`、`app.js`、`styles.css` |
| `src-tauri/` | Rust 后端、Tauri 配置、Windows 安装脚本与安卓工程 `gen/android/` |
| `src-tauri/crates/core/` | 请求构造、SSE 解析、配置存储、流式客户端等共享核心（32 项单元测试） |
| `src-tauri/crates/cli/` | 命令行版 `jianlian-cli`，复用桌面端配置、密钥与共享核心 |
| `assets/` | 正式桌面图标（与 `src-tauri/icons/` 保持一致） |
| `tools/` | 打包辅助脚本 |
| `docs/` | 历史更新记录与界面预览图 |
| `installer.nsi` | Windows NSIS 安装脚本（图标取 `src-tauri/icons/icon.ico`） |
| `编译指南.md` | 构建环境与步骤 |

## 数据位置

- 数据目录默认用 `%APPDATA%\jianlian\`（安装版与绿色版共用同一份配置与密钥）；仅当用户目录还没有任何数据、而 exe 同级 `data\` 里已有旧版便携数据时沿用 exe 同级目录；用户目录不可写时才回落到 exe 同级 `data\`。
- 其中包含 `config.json`（界面与模型配置）、`keys.json`（Windows 下 DPAPI 加密保存的 API 密钥）、`sessions/`（一会话一文件，旧版 `sessions.json` 首次启动时自动拆分迁移）。
- WebView 缓存/本地存储位于 `%LOCALAPPDATA%\com.jianlian.chat\`；安卓端使用 App 私有数据目录。

卸载时安装器会询问是否同时删除用户设置与聊天记录，默认保留。

## 安卓说明

- 单版本「简聊」：包名 `com.jianlian.chat`，应用名「简聊」→ `dist/简聊_v2027.1.2_安卓版.apk`
- 版本名：`2027.1.2`；`versionCode` 为 `2027001203`（写在 `src-tauri/tauri.conf.json` 的 `bundle.android.versionCode`，可覆盖安装旧版本）
- 构建方式见 `编译指南.md` 第五节

## 更新记录（v2027.1.2）

### v2027.1.2

- **流畅性**：流式输出去掉每 token 全文扫描、Markdown 直出 DOM 片段并按渲染耗时自适应节流；输入框/上下文估算合并到每帧；会话切换不再重建侧栏或写盘，保存按轻量特征只序列化变化会话。
- **深度聊天**：默认上下文预算升级为 128000 tokens / 200 条消息（旧默认 8000/40、32000/80 自动迁移，自定义值保留；设置里可调到 200K/300K/600K/1M/2M，最高 2,000,000）；上下文指示按实际发送窗口估算并支持点按查看详情；压缩上下文改为静默流式、限制摘要输出、增加主界面进度横幅与取消按钮。
- **界面减法**：AI 正文去卡片铺开、操作按钮悬停显示；顶栏只留侧栏/会话标题/模型/新建；侧栏工具收进「⋯」菜单；手机端输入区收进「＋附件」菜单并加深表格横向滚动容器。
- **版本**：Windows / Android 统一为 `2027.1.2`，Android `versionCode` 升至 `2027001203`。
- **界面修订**：手机端顶栏会话标题不再被模型胶囊挤成“你·”；发送第一条消息后移除空会话提示；等待首包时显示“正在思考… 已等待 N 秒”并隐藏空的复制操作栏；隐藏输入框内滚动条；短用户消息不再显示“折叠”。

历史版本的完整更新记录见 [docs/更新记录.md](docs/更新记录.md)。

## 测试与数据参考

测试环境：Windows 11 LTSC x64，2026-12-25；界面截图使用隔离配置与匿名演示会话，未读取真实配置或 API 密钥。

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| `jianlian-core` 单元测试 | 32 / 32 通过 | `cargo test -p jianlian-core`，0 失败（含新增 `legacy_memory_field_is_ignored`） |
| 桌面主程序包单元测试 | 4 / 4 通过 | `cargo test -p jianlian --lib`，用时 <0.01s，0 失败 |
| 界面实机复核 | 通过 | 会话列表、消息气泡、代码块与复制按钮展示正常 |

## 维护说明

本项目为个人业余项目，无法及时回复反馈，敬请谅解。

## 许可证

本项目以 MIT 许可发布，详见 [LICENSE](LICENSE)。
所用第三方组件的许可与来源见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 同作者的其他开源项目

- **简表** — 轻量、离线的 Windows CSV / Excel 表格查看与编辑器：[xzb2027/jianbiao](https://github.com/xzb2027/jianbiao)
- **简账** — 本地记账与财务看板（Android 记账 + Windows 只读看板）：[xzb2027/jiancai](https://github.com/xzb2027/jiancai)
- **简记** — 轻量、完全离线的 Windows Markdown 编辑器：[xzb2027/jianji](https://github.com/xzb2027/jianji)
- **简压** — Windows 本地压缩 / 解压工具（7-Zip 内核 + WPF 界面）：[xzb2027/jianya](https://github.com/xzb2027/jianya)
- **简示** — Windows 输入状态指示器（仅在可编辑输入框光标旁显示）：[xzb2027/jianshi](https://github.com/xzb2027/jianshi)
- **UWF 系统保护控制台** — Windows 11 LTSC 统一写入筛选器（UWF）图形控制台：[xzb2027/uwfconsole](https://github.com/xzb2027/uwfconsole)
