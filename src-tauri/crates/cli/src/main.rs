// 简聊 CLI（jianlian-cli）：与桌面端共用模型配置（config.json）与 DPAPI 密钥（keys.json）。
// 子命令：ask / chat / models / config [show|set-key]。
// 退出码：0 成功；1 一般错误；2 参数/配置错误；3 未配置密钥；4 网络/HTTP 错误；130 用户取消。

use clap::{Args, Parser, Subcommand, ValueEnum};
use jianlian_core::client::{self, CoreError};
use jianlian_core::config::{self, Config, ProviderConf};
use jianlian_core::keys;
use jianlian_core::request::{build_request, trim_messages, ChatMessage};
use jianlian_core::sse::{Delta, FullMessage, Usage};
use jianlian_core::store;
use std::io::{IsTerminal, Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::AsyncBufReadExt;
use tokio_util::sync::CancellationToken;

const VERSION: &str = env!("CARGO_PKG_VERSION");

// ============ 参数定义 ============

#[derive(Parser, Debug)]
#[command(
    name = "jianlian-cli",
    version,
    about = "简聊 CLI —— 与桌面端共用模型、配置与 DPAPI 密钥",
    long_about = "简聊命令行版：直接复用桌面端已配置的模型（含自定义模型）与 DPAPI 加密保存的 API Key。\n\n常用：\n  jianlian-cli ask \"用一句话介绍简聊\"\n  jianlian-cli chat\n  jianlian-cli models\n  jianlian-cli config\n  jianlian-cli config set-key custom:xxxx"
)]
struct Cli {
    /// 覆盖数据目录（默认：含 keys.json/config.json 的用户级目录 %APPDATA%\\jianlian）
    #[arg(long, global = true, value_name = "DIR")]
    data_dir: Option<PathBuf>,

    /// 不启用 ANSI 颜色（也可用环境变量 NO_COLOR）
    #[arg(long, global = true)]
    no_color: bool,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// 单轮提问（支持管道 stdin；Ctrl+C 可打断）
    Ask(AskArgs),
    /// 交互式多轮对话（REPL）
    Chat(ChatArgs),
    /// 列出预设与自定义模型（标出当前使用）
    Models,
    /// 查看当前配置；或 set-key 保存密钥（DPAPI）
    Config {
        #[command(subcommand)]
        action: Option<ConfigCmd>,
    },
}

#[derive(Subcommand, Debug)]
enum ConfigCmd {
    /// 查看当前配置（默认）
    Show,
    /// 交互输入并保存某个提供商的 API Key（DPAPI 加密）
    SetKey {
        /// 提供商 id：deepseek/glm/qwen/kimi 或 custom:xxxx
        provider: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
enum RoleArg {
    General,
    Writer,
    Coder,
    Custom,
}

impl RoleArg {
    fn as_str(self) -> &'static str {
        match self {
            RoleArg::General => "general",
            RoleArg::Writer => "writer",
            RoleArg::Coder => "coder",
            RoleArg::Custom => "custom",
        }
    }
}

#[derive(Args, Clone, Debug)]
struct CommonArgs {
    /// 模型名，或 provider:model（不填用配置里当前模型）
    #[arg(short = 'm', long, value_name = "MODEL")]
    model: Option<String>,

    /// 指定提供商：deepseek/glm/qwen/kimi 或 custom:xxxx
    #[arg(short = 'p', long, value_name = "ID")]
    provider: Option<String>,

    /// 覆盖角色系统提示词
    #[arg(short = 's', long, value_name = "PROMPT")]
    system: Option<String>,

    /// 覆盖角色：general/writer/coder/custom
    #[arg(long, value_enum)]
    role: Option<RoleArg>,

    /// 强制开启思考模式
    #[arg(long, conflicts_with = "no_think")]
    think: bool,

    /// 强制关闭思考模式
    #[arg(long, conflicts_with = "think")]
    no_think: bool,

    /// 空闲超时时间（秒）：超过该时间没收到新数据就判超时
    #[arg(long, default_value_t = 60, value_name = "SECS", value_parser = clap::value_parser!(u64).range(1..=3600))]
    timeout: u64,

    /// 临时覆盖 API 地址（仅本次运行，不写配置）
    #[arg(long, value_name = "URL")]
    base_url: Option<String>,
}

impl CommonArgs {
    fn think_override(&self) -> Option<bool> {
        if self.think {
            Some(true)
        } else if self.no_think {
            Some(false)
        } else {
            None
        }
    }
}

#[derive(Args, Debug)]
struct AskArgs {
    #[command(flatten)]
    common: CommonArgs,

    /// 问题文本；省略时从 stdin 读取（管道）
    prompt: Vec<String>,

    /// 非流式：一次性拿到完整回答再输出
    #[arg(long)]
    no_stream: bool,

    /// 结构化输出（非流式为单个 JSON；流式为 NDJSON 事件）
    #[arg(long)]
    json: bool,

    /// 只输出正文（便于脚本/管道）
    #[arg(short = 'q', long)]
    quiet: bool,

    /// 续接上一次 CLI 会话（默认会话 default）
    #[arg(short = 'c', long = "continue")]
    continue_session: bool,

    /// 指定/新建命名会话（回答后保存）
    #[arg(long, value_name = "NAME")]
    session: Option<String>,
}

#[derive(Args, Debug)]
struct ChatArgs {
    #[command(flatten)]
    common: CommonArgs,

    /// 只显示正文（不显示思考过程、统计与提示）
    #[arg(short = 'q', long)]
    quiet: bool,

    /// 续接上一次 CLI 会话（默认会话 default）
    #[arg(short = 'c', long = "continue")]
    continue_session: bool,

    /// 指定/新建命名会话
    #[arg(long, value_name = "NAME")]
    session: Option<String>,
}

// ============ 入口与公共工具 ============

fn main() {
    setup_console();
    let cli = Cli::parse();
    let dir = cli
        .data_dir
        .clone()
        .unwrap_or_else(store::cli_default_data_dir);
    store::set_data_dir_override(dir);
    store::init();
    if cli.no_color {
        std::env::set_var("NO_COLOR", "1");
    }
    let rt = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("初始化运行时失败：{}", e);
            std::process::exit(1);
        }
    };
    let code = rt.block_on(run(cli));
    std::process::exit(code);
}

#[cfg(windows)]
fn setup_console() {
    use windows::Win32::System::Console::{
        GetConsoleMode, GetStdHandle, SetConsoleCP, SetConsoleMode, SetConsoleOutputCP,
        ENABLE_VIRTUAL_TERMINAL_PROCESSING, STD_OUTPUT_HANDLE,
    };
    unsafe {
        let _ = SetConsoleOutputCP(65001);
        let _ = SetConsoleCP(65001);
        if let Ok(h) = GetStdHandle(STD_OUTPUT_HANDLE) {
            let mut mode = windows::Win32::System::Console::CONSOLE_MODE(0);
            if GetConsoleMode(h, &mut mode).is_ok() {
                let _ = SetConsoleMode(h, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING);
            }
        }
    }
}

#[cfg(not(windows))]
fn setup_console() {}

async fn run(cli: Cli) -> i32 {
    match cli.command {
        Commands::Ask(args) => cmd_ask(args).await,
        Commands::Chat(args) => cmd_chat(args).await,
        Commands::Models => {
            let cfg = load_config();
            print_models(&cfg, &cfg.provider);
            0
        }
        Commands::Config { action } => match action.unwrap_or(ConfigCmd::Show) {
            ConfigCmd::Show => {
                cmd_config_show();
                0
            }
            ConfigCmd::SetKey { provider } => cmd_set_key(&provider),
        },
    }
}

fn load_config() -> Config {
    match store::config_load("config") {
        Some(v) => Config::from_value(&v),
        None => Config::default(),
    }
}

fn exit_code_for(e: &CoreError) -> i32 {
    match e {
        CoreError::Config(_) | CoreError::BadUrl(_) => 2,
        CoreError::Key(_) => 3,
        CoreError::Http { .. } | CoreError::Net(_) | CoreError::Timeout => 4,
        CoreError::Cancelled => 130,
        CoreError::Parse(_) | CoreError::Other(_) => 1,
    }
}

#[derive(Clone, Copy)]
struct Style {
    on: bool,
}

impl Style {
    fn detect() -> Self {
        let on = std::io::stdout().is_terminal() && std::env::var_os("NO_COLOR").is_none();
        Self { on }
    }
    fn paint(&self, code: &str, s: &str) -> String {
        if self.on {
            format!("\x1b[{}m{}\x1b[0m", code, s)
        } else {
            s.to_string()
        }
    }
}

fn emit_raw(s: &str) {
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(s.as_bytes());
    let _ = out.flush();
}

/// 终端显示宽度（CJK 等全角字符按 2 列算，用于列表对齐）
fn disp_width(s: &str) -> usize {
    s.chars()
        .map(|c| {
            let u = c as u32;
            let wide = (0x1100..=0x115F).contains(&u)
                || (0x2E80..=0xA4CF).contains(&u)
                || (0xAC00..=0xD7A3).contains(&u)
                || (0xF900..=0xFAFF).contains(&u)
                || (0xFE30..=0xFE4F).contains(&u)
                || (0xFF00..=0xFF60).contains(&u)
                || (0xFFE0..=0xFFE6).contains(&u)
                || (0x20000..=0x3FFFD).contains(&u);
            if wide { 2 } else { 1 }
        })
        .sum()
}

fn pad_disp(s: &str, width: usize) -> String {
    let w = disp_width(s);
    format!("{}{}", s, " ".repeat(width.saturating_sub(w)))
}

fn mask_secret(key: &str) -> String {
    keys::mask_key(key.trim())
}

#[derive(Clone)]
struct Target {
    provider_id: String,
    conf: ProviderConf,
}

/// 解析 -p / -m：
/// - -m 支持 `provider:model`（仅当未显式 -p）；custom:xxx 这类含冒号的 id 取最长匹配
/// - 裸模型名先看当前提供商，再在其他提供商的模型列表里找；都没有则按当前提供商 + 任意模型名发送
fn resolve_target(cfg: &Config, provider: Option<&str>, model: Option<&str>) -> Result<Target, CoreError> {
    let known = config::all_provider_ids(cfg);
    let mut pid: String;
    if let Some(p) = provider {
        if !known.iter().any(|k| k == p) && !(p == "custom" && cfg.providers.contains_key("custom")) {
            return Err(CoreError::Config(format!(
                "未知提供商「{}」。可用：{}",
                p,
                known.join(", ")
            )));
        }
        pid = p.to_string();
    } else {
        pid = cfg.provider.clone();
    }
    let mut model_override: Option<String> = None;
    if let Some(m0) = model {
        let m = m0.trim();
        if m.is_empty() {
            return Err(CoreError::Config("模型名不能为空".into()));
        }
        let mut consumed = false;
        if provider.is_none() {
            let mut matches: Vec<&String> = known
                .iter()
                .filter(|k| m.starts_with(&format!("{}:", k)))
                .collect();
            matches.sort_by_key(|k| std::cmp::Reverse(k.len()));
            if let Some(id) = matches.first() {
                pid = (*id).clone();
                model_override = Some(m[id.len() + 1..].trim().to_string());
                consumed = true;
            }
        }
        if !consumed {
            let cur = config::prov_conf(cfg, &pid);
            if cur.models.iter().any(|x| x == m) {
                model_override = Some(m.to_string());
            } else {
                let mut found: Option<String> = None;
                for id in &known {
                    if id == &pid {
                        continue;
                    }
                    let c = config::prov_conf(cfg, id);
                    if c.models.iter().any(|x| x == m) {
                        found = Some(id.clone());
                        break;
                    }
                }
                if let Some(id) = found {
                    pid = id;
                }
                model_override = Some(m.to_string());
            }
        }
    }
    let mut conf = config::prov_conf(cfg, &pid);
    if let Some(m) = model_override {
        conf.model = m.clone();
        if !conf.models.contains(&m) {
            conf.models.push(m);
        }
    }
    Ok(Target { provider_id: pid, conf })
}

fn apply_base_url(conf: &mut ProviderConf, base_url: &Option<String>) {
    if let Some(u) = base_url {
        if !u.trim().is_empty() {
            conf.base = u.trim().to_string();
        }
    }
}

fn resolve_api_key(provider_id: &str) -> Result<String, CoreError> {
    if let Ok(k) = std::env::var("JIANLIAN_API_KEY") {
        if !k.trim().is_empty() {
            return Ok(k.trim().to_string());
        }
    }
    match keys::key_get(provider_id) {
        Ok(k) if !k.trim().is_empty() => Ok(k),
        Ok(_) => Err(CoreError::Key(format!(
            "提供商「{}」保存的 API Key 为空。请重新保存：jianlian-cli config set-key {}",
            provider_id, provider_id
        ))),
        Err(e) if e == "not found" => Err(CoreError::Key(format!(
            "未找到提供商「{}」的 API Key。请先在桌面端设置里填写，或运行：jianlian-cli config set-key {}",
            provider_id, provider_id
        ))),
        Err(e) => Err(CoreError::Key(format!(
            "读取 API Key 失败（{}）。请重新保存：jianlian-cli config set-key {}",
            e, provider_id
        ))),
    }
}

fn validate_session_name(name: &str) -> Result<(), CoreError> {
    let t = name.trim();
    if t.is_empty() || t.chars().count() > 64 || t.chars().any(|c| c.is_control()) {
        return Err(CoreError::Config("会话名不能为空、不能含控制字符，且不超过 64 字".into()));
    }
    Ok(())
}

fn to_chat_messages(stored: &[store::CliStoredMessage]) -> Vec<ChatMessage> {
    stored
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| ChatMessage::text(m.role.clone(), m.content.clone()))
        .collect()
}

fn save_session(name: &str, messages: &[store::CliStoredMessage]) -> Result<(), String> {
    let s = store::CliSession { messages: messages.to_vec() };
    store::cli_session_save(name, &s)
}

// ============ 输出打印 ============

struct StreamPrinter {
    style: Style,
    quiet: bool,
    json: bool,
    phase: u8, // 0=未开始 1=思考中 2=正文中
    last_char: Option<char>,
}

impl StreamPrinter {
    fn new(style: Style, quiet: bool, json: bool) -> Self {
        Self { style, quiet, json, phase: 0, last_char: None }
    }

    fn emit(&mut self, s: &str) {
        if s.is_empty() {
            return;
        }
        emit_raw(s);
        if let Some(c) = s.chars().last() {
            self.last_char = Some(c);
        }
    }

    fn print_json_line(v: &serde_json::Value) {
        println!("{}", serde_json::to_string(v).unwrap_or_default());
    }

    fn on_delta(&mut self, d: &Delta) {
        if self.json {
            if !d.reasoning.is_empty() {
                Self::print_json_line(&serde_json::json!({"type":"reasoning","delta":d.reasoning}));
            }
            if !d.text.is_empty() {
                Self::print_json_line(&serde_json::json!({"type":"text","delta":d.text}));
            }
            return;
        }
        if self.quiet {
            if !d.text.is_empty() {
                self.emit(&d.text);
            }
            return;
        }
        if !d.reasoning.is_empty() {
            if self.phase == 0 {
                if self.style.on {
                    self.emit("\x1b[2m");
                } else {
                    self.emit("[思考] ");
                }
                self.phase = 1;
            } else if self.phase == 2 {
                self.emit("\n");
                if self.style.on {
                    self.emit("\x1b[2m");
                } else {
                    self.emit("[思考] ");
                }
                self.phase = 1;
            }
            self.emit(&d.reasoning);
        }
        if !d.text.is_empty() {
            if self.phase == 1 {
                if self.style.on {
                    self.emit("\x1b[0m");
                }
                self.emit("\n");
            }
            self.phase = 2;
            self.emit(&d.text);
        }
    }

    /// 流结束（或取消/出错）时收尾：复位颜色并保证末尾换行
    fn finish(&mut self) {
        if self.json {
            return;
        }
        if self.phase == 1 {
            if self.style.on {
                self.emit("\x1b[0m");
            }
            self.emit("\n");
            return;
        }
        if self.phase == 2 || self.quiet {
            if let Some(c) = self.last_char {
                if c != '\n' {
                    self.emit("\n");
                }
            }
        }
    }
}

fn print_usage_after_result(style: Style, target: &Target, usage: &Usage) {
    let mut parts: Vec<String> = Vec::new();
    parts.push(format!("{} · {}", target.conf.name, target.conf.model));
    match (usage.input_tokens, usage.output_tokens) {
        (Some(i), Some(o)) => parts.push(format!("用量 入 {} / 出 {}", i, o)),
        (Some(i), None) => parts.push(format!("输入 {} tokens", i)),
        (None, Some(o)) => parts.push(format!("输出 {} tokens", o)),
        _ => {}
    }
    println!("{}", style.paint("2", &format!("— {}", parts.join(" · "))));
}

fn print_full_message(msg: &FullMessage, style: Style, quiet: bool) {
    if quiet {
        let text = &msg.content;
        let mut out = std::io::stdout().lock();
        let _ = out.write_all(text.as_bytes());
        if !text.ends_with('\n') {
            let _ = out.write_all(b"\n");
        }
        let _ = out.flush();
        return;
    }
    if !msg.reasoning.is_empty() {
        if style.on {
            emit_raw("\x1b[2m");
            emit_raw(&msg.reasoning);
            emit_raw("\x1b[0m\n");
        } else {
            println!("[思考] {}", msg.reasoning);
        }
    }
    if !msg.content.is_empty() {
        let mut out = std::io::stdout().lock();
        let _ = out.write_all(msg.content.as_bytes());
        if !msg.content.ends_with('\n') {
            let _ = out.write_all(b"\n");
        }
        let _ = out.flush();
    }
}

// ============ models ============

fn provider_line(cfg: &Config, id: &str, current: &str) -> Vec<String> {
    let c = config::prov_conf(cfg, id);
    let mark = if id == current { "*" } else { " " };
    let model = if c.model.trim().is_empty() { "未填模型".to_string() } else { c.model.clone() };
    let mut lines = vec![format!(
        "{} {} {} · {}",
        mark,
        pad_disp(id, 24),
        pad_disp(&c.name, 12),
        model
    )];
    for m in c.models.iter().filter(|m| *m != &c.model) {
        lines.push(format!("  {} └ {}", " ".repeat(24), m));
    }
    lines
}

fn print_models(cfg: &Config, current: &str) {
    println!("预设模型：");
    for id in config::preset_ids() {
        for l in provider_line(cfg, id, current) {
            println!("  {}", l);
        }
    }
    println!("\n自定义模型：");
    if cfg.custom_ids.is_empty() {
        println!("  （无，可在桌面端 设置 → 自定义模型 里添加）");
    } else {
        for id in &cfg.custom_ids {
            for l in provider_line(cfg, id, current) {
                println!("  {}", l);
            }
        }
    }
    println!("\n当前配置里的默认模型：{}", cfg.provider);
}

// ============ config ============

fn key_status(id: &str) -> String {
    match keys::key_get(id) {
        Ok(k) if !k.trim().is_empty() => format!("已保存（{}）", mask_secret(&k)),
        Ok(_) => "未保存".into(),
        Err(e) if e == "not found" => "未保存".into(),
        Err(_) => "已保存（无法解密）".into(),
    }
}

fn cmd_config_show() {
    let cfg = load_config();
    let cur = config::prov_conf(&cfg, &cfg.provider);
    let data_dir = store::data_dir();
    let cfg_file = data_dir.join("config.json");
    println!("数据目录：{}", data_dir.display());
    println!("配置文件：{}{}", cfg_file.display(), if cfg_file.exists() { "" } else { "（未找到，使用默认预设）" });
    println!("当前模型：{}（{}）", cfg.provider, cur.name);
    println!("  协议：{}", cur.api);
    println!("  地址：{}{}", cur.base, if cur.base.is_empty() { "（未填）" } else { "" });
    println!("  模型：{}", if cur.model.is_empty() { "（未填）" } else { &cur.model });
    if !cur.models.is_empty() {
        println!("  可用模型：{}", cur.models.join(" , "));
    }
    match keys::key_get(&cfg.provider) {
        Ok(k) if !k.trim().is_empty() => println!("  API Key：已保存（{}）", mask_secret(&k)),
        Ok(_) => println!("  API Key：未保存"),
        Err(e) if e == "not found" => println!("  API Key：未保存"),
        Err(_) => println!("  API Key：已保存（无法解密，请重新保存）"),
    }
    println!(
        "思考模式：总开关 {}；当前 {}",
        if cfg.thinking_enabled { "开启" } else { "关闭" },
        if cfg.thinking { "开启" } else { "关闭" }
    );
    println!("角色：{}", cfg.role);

    println!("\n提供商（* 为当前默认）：");
    for id in config::all_provider_ids(&cfg) {
        let c = config::prov_conf(&cfg, &id);
        let mark = if id == cfg.provider { "*" } else { " " };
        println!(
            "  {} {} {} 模型：{}  Key：{}",
            mark,
            pad_disp(&id, 24),
            pad_disp(&c.name, 12),
            pad_disp(if c.model.is_empty() { "未填模型" } else { &c.model }, 26),
            key_status(&id)
        );
    }
}

fn cmd_set_key(provider: &str) -> i32 {
    let cfg = load_config();
    let known = config::all_provider_ids(&cfg);
    if !known.iter().any(|k| k == provider) && !(provider == "custom" && cfg.providers.contains_key("custom")) {
        eprintln!(
            "错误：未知提供商「{}」。可用：{}",
            provider,
            known.join(", ")
        );
        return 2;
    }
    let secret = if std::io::stdin().is_terminal() {
        match rpassword::prompt_password(format!("请输入 {} 的 API Key（输入时不回显）: ", provider)) {
            Ok(s) => {
                println!();
                s.trim().to_string()
            }
            Err(e) => {
                eprintln!("错误：读取密钥失败：{}", e);
                return 1;
            }
        }
    } else {
        let mut s = String::new();
        if let Err(e) = std::io::stdin().read_to_string(&mut s) {
            eprintln!("错误：读取标准输入失败：{}", e);
            return 1;
        }
        s.trim().to_string()
    };
    if secret.is_empty() {
        eprintln!("错误：API Key 不能为空，未保存");
        return 2;
    }
    match keys::key_save(provider, &secret) {
        Ok(()) => {
            println!(
                "已保存 {} 的 API Key（DPAPI 加密，{}）",
                provider,
                store::data_dir().join("keys.json").display()
            );
            println!("提示：{}", mask_secret(&secret));
            0
        }
        Err(e) => {
            eprintln!("错误：保存失败：{}", e);
            1
        }
    }
}

// ============ ask ============

fn format_error_json(e: &CoreError, stream_mode: bool) -> serde_json::Value {
    let msg = client::describe_error(e);
    let code = exit_code_for(e);
    if stream_mode {
        serde_json::json!({"type":"error","error":msg,"code":code})
    } else {
        serde_json::json!({"content":"","reasoning":"","model":"","provider":"","usage":serde_json::Value::Null,"error":msg,"code":code})
    }
}

async fn cmd_ask(args: AskArgs) -> i32 {
    let style = Style::detect();
    let cfg = load_config();
    let target = match resolve_target(&cfg, args.common.provider.as_deref(), args.common.model.as_deref()) {
        Ok(mut t) => {
            apply_base_url(&mut t.conf, &args.common.base_url);
            t
        }
        Err(e) => {
            report_error(&e, &style, args.json, !args.no_stream);
            return exit_code_for(&e);
        }
    };
    if target.conf.base.trim().is_empty() {
        let e = CoreError::Config(format!(
            "提供商「{}」没有配置 API 地址。请在桌面端设置里填写，或加 --base-url 临时指定",
            target.provider_id
        ));
        report_error(&e, &style, args.json, !args.no_stream);
        return exit_code_for(&e);
    }
    if target.conf.model.trim().is_empty() {
        let e = CoreError::Config(format!(
            "提供商「{}」没有配置模型名。请用 -m 指定",
            target.provider_id
        ));
        report_error(&e, &style, args.json, !args.no_stream);
        return exit_code_for(&e);
    }
    // 读取问题 / stdin
    let mut question = args.prompt.join(" ");
    let stdin_is_tty = std::io::stdin().is_terminal();
    if !stdin_is_tty {
        let mut piped = String::new();
        let _ = std::io::stdin().read_to_string(&mut piped);
        let piped = piped.trim_end_matches(['\r', '\n']).to_string();
        if question.trim().is_empty() {
            question = piped;
        } else if !piped.trim().is_empty() {
            question = format!("{}\n\n[标准输入]\n{}", question, piped);
        }
    }
    if question.trim().is_empty() {
        let e = CoreError::Config(
            "请提供问题文本，例如：jianlian-cli ask \"用一句话介绍简聊\"；或通过管道传入".into(),
        );
        report_error(&e, &style, args.json, !args.no_stream);
        return exit_code_for(&e);
    }
    let api_key = match resolve_api_key(&target.provider_id) {
        Ok(k) => k,
        Err(e) => {
            report_error(&e, &style, args.json, !args.no_stream);
            return exit_code_for(&e);
        }
    };

    // 会话（仅在 --continue / --session 时读写）
    let persist_name: Option<String> = if let Some(s) = &args.session {
        if let Err(e) = validate_session_name(s) {
            report_error(&e, &style, args.json, !args.no_stream);
            return exit_code_for(&e);
        }
        Some(s.trim().to_string())
    } else if args.continue_session {
        Some("default".to_string())
    } else {
        None
    };
    let mut stored: Vec<store::CliStoredMessage> = persist_name
        .as_ref()
        .and_then(|n| store::cli_sessions_load_all().get(n).cloned())
        .map(|s| s.messages)
        .unwrap_or_default();

    let mut prompt_cfg = cfg.clone();
    if let Some(role) = args.common.role {
        prompt_cfg.role = role.as_str().to_string();
    }
    let system = config::system_prompt(&prompt_cfg, args.common.system.as_deref());
    let think = args.common.think_override().unwrap_or(cfg.thinking);

    let mut all_msgs = stored.clone();
    all_msgs.push(store::CliStoredMessage { role: "user".into(), content: question.clone(), thinking: None });
    let messages = trim_messages(&to_chat_messages(&all_msgs));
    let stream = !args.no_stream;
    let req = build_request(&target.conf, &api_key, &system, &messages, think, stream);

    let cancel = CancellationToken::new();
    spawn_ctrlc(cancel.clone());
    let idle = Some(Duration::from_secs(args.common.timeout));

    if args.no_stream {
        let result = client::complete_chat(&req, &target.conf.api, idle, &cancel).await;
        match result {
            Ok((msg, usage)) => {
                if args.json {
                    let v = serde_json::json!({
                        "content": msg.content,
                        "reasoning": msg.reasoning,
                        "model": target.conf.model,
                        "provider": target.provider_id,
                        "usage": usage,
                        "error": serde_json::Value::Null,
                    });
                    println!("{}", serde_json::to_string(&v).unwrap_or_default());
                } else {
                    print_full_message(&msg, style, args.quiet);
                    if !args.quiet {
                        print_usage_after_result(style, &target, &usage);
                    }
                }
                if let Some(name) = &persist_name {
                    stored.push(store::CliStoredMessage { role: "user".into(), content: question.clone(), thinking: None });
                    stored.push(store::CliStoredMessage {
                        role: "assistant".into(),
                        content: msg.content.clone(),
                        thinking: if msg.reasoning.is_empty() { None } else { Some(msg.reasoning.clone()) },
                    });
                    let _ = save_session(name, &stored);
                }
                0
            }
            Err(e) => {
                report_error(&e, &style, args.json, false);
                exit_code_for(&e)
            }
        }
    } else {
        let mut printer = StreamPrinter::new(style, args.quiet, args.json);
        let res = {
            let mut cb = |d: &Delta| printer.on_delta(d);
            client::stream_chat(&req, &target.conf.api, idle, &cancel, &mut cb).await
        };
        match res {
            Ok(sr) => {
                printer.finish();
                if args.json {
                    let v = serde_json::json!({
                        "type": "done",
                        "content": sr.content,
                        "reasoning": sr.reasoning,
                        "model": target.conf.model,
                        "provider": target.provider_id,
                        "usage": sr.usage,
                    });
                    println!("{}", serde_json::to_string(&v).unwrap_or_default());
                } else if !args.quiet {
                    print_usage_after_result(style, &target, &sr.usage);
                }
                if let Some(name) = &persist_name {
                    stored.push(store::CliStoredMessage { role: "user".into(), content: question.clone(), thinking: None });
                    stored.push(store::CliStoredMessage {
                        role: "assistant".into(),
                        content: sr.content.clone(),
                        thinking: if sr.reasoning.is_empty() { None } else { Some(sr.reasoning.clone()) },
                    });
                    let _ = save_session(name, &stored);
                }
                0
            }
            Err(e) => {
                printer.finish();
                report_error(&e, &style, args.json, true);
                exit_code_for(&e)
            }
        }
    }
}

fn report_error(e: &CoreError, style: &Style, json: bool, stream_mode: bool) {
    let msg = client::describe_error(e);
    if json {
        let v = format_error_json(e, stream_mode);
        println!("{}", serde_json::to_string(&v).unwrap_or_default());
    } else if matches!(e, CoreError::Cancelled) {
        eprintln!("已取消");
    } else {
        eprintln!("{}", style.paint("31", &format!("错误：{}", msg)));
    }
}

fn spawn_ctrlc(token: CancellationToken) {
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            token.cancel();
        }
    });
}

fn spawn_ctrlc_shared(current: Arc<Mutex<CancellationToken>>) {
    tokio::spawn(async move {
        loop {
            if tokio::signal::ctrl_c().await.is_err() {
                break;
            }
            if let Ok(guard) = current.lock() {
                guard.cancel();
            }
        }
    });
}

// ============ chat REPL ============

const CHAT_HELP: &str = "/model [模型]        查看或切换模型（可填模型名、provider:model 或提供商 id）
/models             列出全部模型（含自定义）
/system [文字]      查看/设置系统提示词覆盖（/system clear 取消覆盖）
/role [角色]        查看/切换角色 general|writer|coder|custom
/think [on|off|auto] 查看/切换思考模式
/session [名字]     查看或切换命名会话
/clear              清空当前会话历史
/copy               复制上一条 AI 回复到剪贴板
/help               显示本帮助
/exit               退出";

async fn cmd_chat(args: ChatArgs) -> i32 {
    let style = Style::detect();
    let cfg = load_config();
    let mut target = match resolve_target(&cfg, args.common.provider.as_deref(), args.common.model.as_deref()) {
        Ok(mut t) => {
            apply_base_url(&mut t.conf, &args.common.base_url);
            t
        }
        Err(e) => {
            eprintln!("错误：{}", client::describe_error(&e));
            return exit_code_for(&e);
        }
    };
    let mut session_name = match &args.session {
        Some(s) => match validate_session_name(s) {
            Ok(()) => s.trim().to_string(),
            Err(e) => {
                eprintln!("错误：{}", client::describe_error(&e));
                return exit_code_for(&e);
            }
        },
        None => "default".to_string(),
    };
    let load_existing = args.continue_session || args.session.is_some();
    let mut history: Vec<store::CliStoredMessage> = if load_existing {
        store::cli_sessions_load_all()
            .get(&session_name)
            .cloned()
            .map(|s| s.messages)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let mut system_override: Option<String> = args.common.system.clone();
    let mut role_override: Option<String> = args.common.role.map(|r| r.as_str().to_string());
    let mut think_override: Option<bool> = args.common.think_override();
    let base_url_override = args.common.base_url.clone();

    if !args.quiet {
        println!("{}", style.paint("2", &format!("简聊 CLI {} —— 与桌面端共用配置与密钥", VERSION)));
        println!(
            "{}",
            style.paint(
                "2",
                &format!(
                    "当前：{}（{}）· {} · 会话「{}」· /help 查看命令，/exit 退出",
                    target.provider_id, target.conf.name, target.conf.model, session_name
                )
            )
        );
    }

    let current_token = Arc::new(Mutex::new(CancellationToken::new()));
    spawn_ctrlc_shared(current_token.clone());

    let stdin = tokio::io::stdin();
    let mut lines = tokio::io::BufReader::new(stdin).lines();

    loop {
        let token = CancellationToken::new();
        if let Ok(mut g) = current_token.lock() {
            *g = token.clone();
        }
        if !args.quiet {
            emit_raw(&style.paint("36", "简聊> "));
        }
        let line = tokio::select! {
            biased;
            _ = token.cancelled() => {
                println!();
                continue;
            }
            r = lines.next_line() => match r {
                Ok(Some(l)) => l,
                Ok(None) => {
                    if !args.quiet { println!(); }
                    break;
                }
                Err(e) => {
                    eprintln!("读取输入失败：{}", e);
                    break;
                }
            }
        };
        let input = line.trim_end_matches(['\r', '\n']).trim();
        if input.is_empty() {
            continue;
        }
        if input.starts_with('/') {
            let handled = handle_chat_command(
                input,
                &cfg,
                &mut target,
                &mut session_name,
                &mut history,
                &mut system_override,
                &mut role_override,
                &mut think_override,
                &base_url_override,
                &style,
                args.quiet,
            );
            match handled {
                ChatCmd::Continue => continue,
                ChatCmd::Exit => break,
            }
        }

        // 普通提问
        let api_key = match resolve_api_key(&target.provider_id) {
            Ok(k) => k,
            Err(e) => {
                eprintln!("{}", style.paint("31", &format!("错误：{}", client::describe_error(&e))));
                continue;
            }
        };
        let mut prompt_cfg = cfg.clone();
        if let Some(r) = &role_override {
            prompt_cfg.role = r.clone();
        }
        let system = config::system_prompt(&prompt_cfg, system_override.as_deref());
        let think = think_override.unwrap_or(cfg.thinking);

        let mut turn = history.clone();
        turn.push(store::CliStoredMessage { role: "user".into(), content: input.to_string(), thinking: None });
        let messages = trim_messages(&to_chat_messages(&turn));
        let req = build_request(&target.conf, &api_key, &system, &messages, think, true);

        let mut printer = StreamPrinter::new(style, args.quiet, false);
        let t0 = Instant::now();
        let (res, first_delta) = {
            let mut first: Option<Duration> = None;
            let mut cb = |d: &Delta| {
                if first.is_none() {
                    first = Some(t0.elapsed());
                }
                printer.on_delta(d);
            };
            let res = client::stream_chat(
                &req,
                &target.conf.api,
                Some(Duration::from_secs(args.common.timeout)),
                &token,
                &mut cb,
            )
            .await;
            (res, first)
        };
        printer.finish();
        match res {
            Ok(sr) => {
                if !args.quiet {
                    let elapsed = t0.elapsed().as_secs_f32();
                    let first_s = first_delta.map(|d| d.as_secs_f32()).unwrap_or(elapsed);
                    let mut stats = format!(
                        "— {} · {} · 用时 {:.1}s · 首字 {:.2}s",
                        target.conf.name, target.conf.model, elapsed, first_s
                    );
                    match (sr.usage.input_tokens, sr.usage.output_tokens) {
                        (Some(i), Some(o)) => stats.push_str(&format!(" · 入 {} / 出 {} tokens", i, o)),
                        (Some(i), None) => stats.push_str(&format!(" · 入 {} tokens", i)),
                        (None, Some(o)) => stats.push_str(&format!(" · 出 {} tokens", o)),
                        _ => {}
                    }
                    println!("{}", style.paint("2", &stats));
                }
                history.push(store::CliStoredMessage { role: "user".into(), content: input.to_string(), thinking: None });
                history.push(store::CliStoredMessage {
                    role: "assistant".into(),
                    content: sr.content,
                    thinking: if sr.reasoning.is_empty() { None } else { Some(sr.reasoning) },
                });
                if let Err(e) = save_session(&session_name, &history) {
                    eprintln!("{}", style.paint("33", &format!("提示：会话保存失败：{}", e)));
                }
            }
            Err(CoreError::Cancelled) => {
                if !args.quiet {
                    println!("{}", style.paint("2", "（已取消，本次提问未写入会话）"));
                }
            }
            Err(e) => {
                eprintln!("{}", style.paint("31", &format!("错误：{}", client::describe_error(&e))));
            }
        }
    }
    0
}

enum ChatCmd {
    Continue,
    Exit,
}

#[allow(clippy::too_many_arguments)]
fn handle_chat_command(
    input: &str,
    cfg: &Config,
    target: &mut Target,
    session_name: &mut String,
    history: &mut Vec<store::CliStoredMessage>,
    system_override: &mut Option<String>,
    role_override: &mut Option<String>,
    think_override: &mut Option<bool>,
    base_url_override: &Option<String>,
    style: &Style,
    quiet: bool,
) -> ChatCmd {
    let mut parts = input.splitn(2, char::is_whitespace);
    let cmd = parts.next().unwrap_or("").to_lowercase();
    let arg = parts.next().unwrap_or("").trim().to_string();
    match cmd.as_str() {
        "/exit" | "/quit" => ChatCmd::Exit,
        "/help" => {
            println!("{}", CHAT_HELP);
            ChatCmd::Continue
        }
        "/models" => {
            print_models(cfg, &target.provider_id);
            ChatCmd::Continue
        }
        "/model" => {
            if arg.is_empty() {
                println!("当前：{}（{}）· {}", target.provider_id, target.conf.name, target.conf.model);
                return ChatCmd::Continue;
            }
            let known = config::all_provider_ids(cfg);
            let res = if known.iter().any(|k| k == &arg) {
                resolve_target(cfg, Some(&arg), None)
            } else {
                resolve_target(cfg, None, Some(&arg))
            };
            match res {
                Ok(mut t) => {
                    apply_base_url(&mut t.conf, base_url_override);
                    println!("已切换：{}（{}）· {}", t.provider_id, t.conf.name, t.conf.model);
                    *target = t;
                }
                Err(e) => eprintln!("{}", style.paint("31", &format!("错误：{}", client::describe_error(&e)))),
            }
            ChatCmd::Continue
        }
        "/system" => {
            if arg.is_empty() {
                match system_override {
                    Some(s) => println!("当前系统提示词覆盖：{}", s),
                    None => println!("当前未覆盖系统提示词（使用角色设定）"),
                }
            } else if arg.eq_ignore_ascii_case("clear") || arg.eq_ignore_ascii_case("reset") {
                *system_override = None;
                println!("已取消系统提示词覆盖");
            } else {
                *system_override = Some(arg);
                println!("已设置系统提示词覆盖（仅本次运行有效）");
            }
            ChatCmd::Continue
        }
        "/role" => {
            if arg.is_empty() {
                println!("当前角色：{}（覆盖：{}）", cfg.role, role_override.as_deref().unwrap_or("无"));
                return ChatCmd::Continue;
            }
            match arg.as_str() {
                "general" | "writer" | "coder" | "custom" => {
                    *role_override = Some(arg.clone());
                    println!("已切换角色：{}（仅本次运行有效）", arg);
                }
                _ => eprintln!("用法：/role general|writer|coder|custom"),
            }
            ChatCmd::Continue
        }
        "/think" => {
            match arg.as_str() {
                "" => {
                    let cur = think_override.unwrap_or(cfg.thinking);
                    println!(
                        "思考模式：{}（覆盖：{}）",
                        if cur { "开启" } else { "关闭" },
                        match think_override {
                            Some(true) => "强制开启",
                            Some(false) => "强制关闭",
                            None => "跟随配置",
                        }
                    );
                }
                "on" => {
                    *think_override = Some(true);
                    println!("思考模式：开启（仅本次运行有效）");
                }
                "off" => {
                    *think_override = Some(false);
                    println!("思考模式：关闭（仅本次运行有效）");
                }
                "auto" => {
                    *think_override = None;
                    println!("思考模式：跟随配置");
                }
                _ => eprintln!("用法：/think [on|off|auto]"),
            }
            ChatCmd::Continue
        }
        "/session" => {
            if arg.is_empty() {
                let all = store::cli_sessions_load_all();
                let names: Vec<String> = all.keys().cloned().collect();
                println!("当前会话：{}（{} 条消息）", session_name, history.len());
                if !names.is_empty() {
                    println!("已有会话：{}", names.join(" , "));
                }
            } else if let Err(e) = validate_session_name(&arg) {
                eprintln!("{}", style.paint("31", &format!("错误：{}", client::describe_error(&e))));
            } else {
                *session_name = arg.trim().to_string();
                *history = store::cli_sessions_load_all()
                    .get(session_name.as_str())
                    .cloned()
                    .map(|s| s.messages)
                    .unwrap_or_default();
                println!("已切换会话「{}」（{} 条消息）", session_name, history.len());
            }
            ChatCmd::Continue
        }
        "/clear" => {
            history.clear();
            let _ = save_session(session_name, history);
            println!("已清空当前会话「{}」", session_name);
            ChatCmd::Continue
        }
        "/copy" => {
            let last = history.iter().rev().find(|m| m.role == "assistant").map(|m| m.content.clone());
            match last {
                Some(text) => match copy_to_clipboard(&text) {
                    Ok(()) => println!("已复制上一条回复（{} 字）到剪贴板", text.chars().count()),
                    Err(e) => eprintln!("复制失败：{}", e),
                },
                None => println!("还没有可复制的 AI 回复"),
            }
            ChatCmd::Continue
        }
        _ => {
            if !quiet {
                println!("未知命令 {}，输入 /help 查看可用命令", cmd);
            }
            ChatCmd::Continue
        }
    }
}

fn copy_to_clipboard(text: &str) -> Result<(), String> {
    use std::process::{Command, Stdio};
    let (mut cmd, args): (Command, &[&str]) = if cfg!(windows) {
        (Command::new("clip.exe"), &[])
    } else if cfg!(target_os = "macos") {
        (Command::new("pbcopy"), &[])
    } else {
        (Command::new("xclip"), &["-selection", "clipboard"])
    };
    let mut child = cmd
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("找不到剪贴板命令：{}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("剪贴板命令退出码 {:?}", status.code()))
    }
}