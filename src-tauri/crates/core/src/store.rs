// 数据目录、原子写入、跨进程锁与通用配置（原 src-tauri/src/store.rs 的共享部分）
// - 数据目录：可显式覆盖（CLI --data-dir）→ Android 注入 → 用户级目录（%APPDATA%/jianlian，已有数据时优先）；
//             用户目录还没有任何数据时沿用 exe 同级旧版 data/；用户目录不可写时才回落到 exe 同级 data/
// - atomic_write：tmp + fsync(数据) + rename，失败清理 tmp，原文件不动
// - 跨进程文件锁：create_new 锁文件 + 超时重试 + 陈旧锁清理，包住 keys.json / config.json 的读-改-写

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static DATA_DIR_OVERRIDE: OnceLock<PathBuf> = OnceLock::new();
static ALLOWED: OnceLock<std::sync::Mutex<HashSet<PathBuf>>> = OnceLock::new();
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

// Android：setup 阶段注入 App 私有沙盒目录（app_data_dir），优先于下面的桌面路径探测
#[cfg(target_os = "android")]
static ANDROID_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Android setup 时注入私有数据目录（须在首次 data_dir() 调用前设置）
#[cfg(target_os = "android")]
pub fn set_android_data_dir(p: PathBuf) {
    let _ = ANDROID_DATA_DIR.set(p);
}

/// 显式指定数据目录（CLI `--data-dir`）；须在首次 data_dir() 调用前设置
pub fn set_data_dir_override(p: PathBuf) {
    let _ = fs::create_dir_all(&p);
    let _ = DATA_DIR_OVERRIDE.set(p);
}

/// 平台默认用户级数据目录：Windows 为 %APPDATA%/jianlian，其余为 $HOME/.jianlian
pub fn user_data_dir() -> PathBuf {
    if let Some(h) = std::env::var_os("APPDATA") {
        return PathBuf::from(h).join("jianlian");
    }
    if let Some(h) = std::env::var_os("HOME") {
        return PathBuf::from(h).join(".jianlian");
    }
    PathBuf::from(".")
}

/// CLI 默认数据目录：优先「已经存有 keys.json/config.json 的用户级目录」，其次 exe 同级 data/，
/// 最后固定落到用户级目录（CLI 的 exe 位置不固定，不应在 exe 旁新建空目录而读不到桌面端数据）。
pub fn cli_default_data_dir() -> PathBuf {
    let user = user_data_dir();
    if user.join("keys.json").exists() || user.join("config.json").exists() {
        return user;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let d = dir.join("data");
            if d.join("keys.json").exists() || d.join("config.json").exists() {
                return d;
            }
        }
    }
    user
}

pub fn data_dir() -> &'static Path {
    DATA_DIR.get_or_init(|| {
        if let Some(p) = DATA_DIR_OVERRIDE.get() {
            let _ = fs::create_dir_all(p);
            return p.clone();
        }
        // Android 优先使用注入的 App 沙盒目录
        #[cfg(target_os = "android")]
        if let Some(p) = ANDROID_DATA_DIR.get() {
            if fs::create_dir_all(p).is_ok() {
                return p.clone();
            }
        }
        // 桌面端：优先「已经存有数据的用户级目录」，让安装版与绿色版共享同一份配置与密钥。
        // 旧逻辑无条件优先 exe 同级 data/，绿色版换个位置启动就会另建空库，读不到已保存的密钥，
        // 界面上表现为「明明填过 API Key 却一直提示填入」。
        let user = user_data_dir();
        let user_has_data = user.join("keys.json").exists() || user.join("config.json").exists();
        // 用户级目录还没有任何数据时，才迁就 exe 同级 data/ 里的历史便携数据（老版本遗留）
        if !user_has_data {
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    let d = dir.join("data");
                    if d.join("keys.json").exists() || d.join("config.json").exists() {
                        if fs::create_dir_all(&d).is_ok() {
                            return d;
                        }
                    }
                }
            }
        }
        if fs::create_dir_all(&user).is_ok() {
            return user;
        }
        // 用户级目录不可写的极端环境：退回 exe 同级 data/
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let d = dir.join("data");
                if fs::create_dir_all(&d).is_ok() {
                    return d;
                }
            }
        }
        PathBuf::from(".")
    })
}

/// 初始化白名单（数据目录）
pub fn init() {
    let _ = data_dir();
    let mut set = HashSet::new();
    set.insert(data_dir().to_path_buf());
    let _ = ALLOWED.set(std::sync::Mutex::new(set));
}

/// 把路径规范为绝对路径并检查是否在白名单内
#[allow(dead_code)]
pub fn is_allowed(p: &Path) -> bool {
    let abs = match p.canonicalize() {
        Ok(a) => a,
        Err(_) => match p.is_absolute() {
            true => p.to_path_buf(),
            false => data_dir().join(p),
        },
    };
    let Some(guard) = ALLOWED.get() else { return false };
    let Ok(set) = guard.lock() else { return false };
    set.iter().any(|base| abs.starts_with(base))
}

/// 文件对话框选择后登记路径
#[allow(dead_code)]
pub fn allow_path(p: &Path) {
    if let Some(abs) = p.canonicalize().ok() {
        if let Some(guard) = ALLOWED.get() {
            if let Ok(mut set) = guard.lock() {
                set.insert(abs);
            }
        }
    }
}

/// 原子写入：tmp + fsync + rename；失败清理 tmp，原文件不动
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| "no parent dir".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("mkdir: {}", e))?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), seq));
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("create tmp: {}", e))?;
        f.write_all(data).map_err(|e| format!("write: {}", e))?;
        f.sync_all().map_err(|e| format!("fsync data: {}", e))?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("rename: {}", e)
    })?;
    Ok(())
}

/// 跨进程锁的 RAII 守卫：退出作用域时删除锁文件
struct LockGuard(PathBuf);

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// 用锁文件包住一次「读-改-写」。获取失败（超时）时返回错误而不是静默丢更新。
/// 陈旧锁（创建超过 30 秒，例如进程崩溃留下的）会被清理后重试。
pub fn with_file_lock<T>(lock_path: &Path, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    if let Some(parent) = lock_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let deadline = std::time::Instant::now() + Duration::from_millis(2500);
    let guard = loop {
        match fs::OpenOptions::new().write(true).create_new(true).open(lock_path) {
            Ok(mut f) => {
                let _ = write!(f, "{}", std::process::id());
                break LockGuard(lock_path.to_path_buf());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if is_stale_lock(lock_path) {
                    let _ = fs::remove_file(lock_path);
                    continue;
                }
                if std::time::Instant::now() >= deadline {
                    return Err("另一个简聊进程正在写入配置/密钥，请稍后重试".into());
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("无法创建锁文件: {}", e)),
        }
    };
    let result = f();
    drop(guard);
    result
}

fn is_stale_lock(path: &Path) -> bool {
    match fs::metadata(path).and_then(|m| m.modified()) {
        Ok(mtime) => match SystemTime::now().duration_since(mtime) {
            Ok(age) => age > Duration::from_secs(30),
            Err(_) => false,
        },
        Err(_) => true,
    }
}

// ============ 通用配置（config.json） ============

fn config_file_name(name: &str) -> Result<String, String> {
    if name.is_empty()
        || name.len() > 64
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("配置名只允许字母、数字、下划线和短横线".into());
    }
    Ok(format!("{}.json", name))
}

pub fn config_save(name: &str, obj: &serde_json::Value) -> Result<(), String> {
    let file = config_file_name(name)?;
    let p = data_dir().join(&file);
    let lock = data_dir().join(format!("{}.lock", file));
    let bytes = serde_json::to_vec(obj).map_err(|e| e.to_string())?;
    with_file_lock(&lock, || atomic_write(&p, &bytes))
}

pub fn config_load(name: &str) -> Option<serde_json::Value> {
    let file = config_file_name(name).ok()?;
    fs::read_to_string(data_dir().join(file))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

// ============ CLI 会话文件（cli_sessions.json） ============

#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct CliSession {
    #[serde(default)]
    pub messages: Vec<CliStoredMessage>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CliStoredMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
}

/// 读取全部命名会话（文件缺失或损坏时回退为空）
pub fn cli_sessions_load_all() -> std::collections::BTreeMap<String, CliSession> {
    fs::read_to_string(data_dir().join("cli_sessions.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn cli_session_save(name: &str, session: &CliSession) -> Result<(), String> {
    let p = data_dir().join("cli_sessions.json");
    let lock = data_dir().join("cli_sessions.json.lock");
    with_file_lock(&lock, || {
        let mut all = cli_sessions_load_all();
        all.insert(name.to_string(), session.clone());
        let bytes = serde_json::to_vec(&all).map_err(|e| e.to_string())?;
        atomic_write(&p, &bytes)
    })
}

// ============ 会话分片存储（data/sessions/<id>.json） ============
// 目的：不再每次整份重写 sessions.json（会话多时是写放大，一次写坏就全丢）。
// 旧版 sessions.json（数组）在首次加载时自动拆分，成功后改名 sessions.json.migrated 留底。

fn sessions_dir() -> PathBuf {
    let d = data_dir().join("sessions");
    let _ = fs::create_dir_all(&d);
    d
}

/// 会话 id 只允许字母/数字/下划线/短横线（前端 uid() 生成），挡住路径穿越
fn session_file_name(id: &str) -> Result<String, String> {
    if id.is_empty() || id.len() > 96 {
        return Err("会话 id 长度不合法".into());
    }
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("会话 id 只允许字母、数字、下划线和短横线".into());
    }
    Ok(format!("{}.json", id))
}

/// 写单个会话（原子写 + 跨进程锁）
pub fn session_put(id: &str, value: &serde_json::Value) -> Result<(), String> {
    let file = session_file_name(id)?;
    let dir = sessions_dir();
    let p = dir.join(&file);
    let lock = dir.join(format!(".{}.lock", file));
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    with_file_lock(&lock, || atomic_write(&p, &bytes))
}

/// 删除单个会话（不存在视为成功）
pub fn session_delete(id: &str) -> Result<(), String> {
    let file = session_file_name(id)?;
    let p = sessions_dir().join(&file);
    match fs::remove_file(&p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除会话失败: {}", e)),
    }
}

/// 把旧版 sessions.json（单个数组）拆成一会话一文件；有写入失败就保留原文件不动
fn migrate_legacy_sessions() -> Result<usize, String> {
    let legacy = data_dir().join("sessions.json");
    if !legacy.exists() {
        return Ok(0);
    }
    let text = fs::read_to_string(&legacy).map_err(|e| format!("读取旧会话失败: {}", e))?;
    let arr: Vec<serde_json::Value> = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => return Ok(0), // 旧文件损坏：不动它，由前端回退逻辑处理
    };
    let mut n = 0usize;
    for item in arr.iter() {
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if id.is_empty() {
            continue;
        }
        session_put(id, item)?;
        n += 1;
    }
    let bak = data_dir().join("sessions.json.migrated");
    let _ = fs::remove_file(&bak); // Windows 上 rename 不覆盖已存在目标
    let _ = fs::rename(&legacy, &bak);
    Ok(n)
}

/// 读取全部会话（首次调用会先做旧文件迁移）；单个文件损坏时跳过，不影响其它会话
pub fn sessions_load_all() -> Vec<serde_json::Value> {
    let dir = sessions_dir();
    let _ = migrate_legacy_sessions();
    let mut out: Vec<serde_json::Value> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    if let Ok(rd) = fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if name.starts_with('.') {
                continue; // 锁文件等隐藏文件
            }
            if let Ok(text) = fs::read_to_string(&path) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                    // id 必须是「非空字符串」且全局唯一：脏数据（id 是对象/null/空串）或重复 id 一律跳过，
                    // 否则前端会拿到选不中、或同 id 互相覆盖写的会话。
                    if let Some(id) = v.get("id").and_then(|x| x.as_str()) {
                        if !id.is_empty() && seen.insert(id.to_string()) {
                            out.push(v);
                        }
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_name_validation() {
        assert!(config_file_name("config").is_ok());
        assert!(config_file_name("../evil").is_err());
        assert!(config_file_name("").is_err());
        assert!(config_file_name("a/b").is_err());
    }

    #[test]
    fn atomic_write_and_lock() {
        let dir = std::env::temp_dir().join(format!("jl-core-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let p = dir.join("x.json");
        atomic_write(&p, b"{\"a\":1}").unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "{\"a\":1}");
        let lock = dir.join("x.json.lock");
        let v = with_file_lock(&lock, || Ok(42)).unwrap();
        assert_eq!(v, 42);
        assert!(!lock.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}