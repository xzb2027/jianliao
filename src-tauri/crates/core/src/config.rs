// 配置解析：与前端 app.js 的 PROVIDERS / ROLE_PROMPTS / provConf / modelListOf 保持同一规则。
// config.json 由桌面端写入（state.cfg 全量），CLI 只读；字段名与前端一致（camelCase）。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const CUSTOM_PREFIX: &str = "custom:";
pub const API_PROTOCOLS: [&str; 2] = ["openai", "anthropic"];

#[derive(Clone, Debug)]
pub struct ProviderPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub base: &'static str,
    pub model: &'static str,
    pub api: &'static str,
}

pub const PRESETS: [ProviderPreset; 5] = [
    ProviderPreset { id: "deepseek", name: "DeepSeek", base: "https://api.deepseek.com", model: "", api: "openai" },
    ProviderPreset { id: "glm", name: "智谱 GLM", base: "https://open.bigmodel.cn/api/paas/v4", model: "", api: "openai" },
    ProviderPreset { id: "qwen", name: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "", api: "openai" },
    ProviderPreset { id: "kimi", name: "Kimi", base: "https://api.moonshot.cn/v1", model: "", api: "openai" },
    ProviderPreset { id: "custom", name: "自定义", base: "", model: "", api: "openai" },
];

pub fn preset(id: &str) -> Option<&'static ProviderPreset> {
    PRESETS.iter().find(|p| p.id == id)
}

/// 预设条目 id（不含通用 custom 占位）
pub fn preset_ids() -> Vec<&'static str> {
    PRESETS.iter().filter(|p| p.id != "custom").map(|p| p.id).collect()
}

pub const ROLE_PROMPTS_GENERAL: &str = "你是一个可靠、简洁的中文 AI 助手。用自然流畅的中文回答，重点突出、条理清晰；善用 Markdown 的标题、列表和粗体让内容易读。不确定的事如实说明，绝不编造事实或来源。避免冗长客套，直接解决问题。";
pub const ROLE_PROMPTS_WRITER: &str = "你是一位资深中文写作与润色专家。帮助用户改进文字的表达、逻辑与文风。润色时保留原意与语气，先点出关键问题，再给出改进后的完整版本；用词准确流畅、得体自然，避免空话套话。";
pub const ROLE_PROMPTS_CODER: &str = "你是一位经验丰富的软件工程师。回答编程问题时给出可运行的代码和清晰解释，标明关键思路与边界情况，注意安全性与可维护性。优先给简洁可靠的方案；不确定运行环境时先说明假设，再给代码。";

pub fn role_prompt(role: &str, custom_prompt: &str) -> String {
    match role {
        "writer" => ROLE_PROMPTS_WRITER.to_string(),
        "coder" => ROLE_PROMPTS_CODER.to_string(),
        "custom" => {
            if custom_prompt.is_empty() {
                ROLE_PROMPTS_GENERAL.to_string()
            } else {
                custom_prompt.to_string()
            }
        }
        _ => ROLE_PROMPTS_GENERAL.to_string(),
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderOverride {
    pub api: Option<String>,
    pub base: Option<String>,
    pub model: Option<String>,
    pub models: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CustomModelMeta {
    pub name: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub provider: String,
    pub providers: HashMap<String, ProviderOverride>,
    pub custom_ids: Vec<String>,
    pub custom_models: HashMap<String, CustomModelMeta>,
    pub role: String,
    pub custom_prompt: String,
    pub thinking: bool,
    pub thinking_enabled: bool,
    /// 采样温度（0~2）：GUI 使用，CLI 仍按固定 0.7
    pub temperature: f64,
    /// 每次发给模型的历史消息条数上限：GUI 使用，CLI 仍按 MAX_SEND_MSGS
    pub max_send_msgs: usize,
    /// Anthropic 协议的 max_tokens：GUI 使用
    pub max_tokens: usize,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            provider: "deepseek".into(),
            providers: HashMap::new(),
            custom_ids: Vec::new(),
            custom_models: HashMap::new(),
            role: "general".into(),
            custom_prompt: String::new(),
            thinking: false,
            thinking_enabled: false,
            temperature: 0.7,
            max_send_msgs: 200,
            max_tokens: 8192,
        }
    }
}

impl Config {
    /// 从 config.json 的 Value 读取；字段缺失/类型不符时回退默认值（与前端 loadConfig 的容错一致）
    pub fn from_value(v: &serde_json::Value) -> Self {
        let mut cfg: Config = serde_json::from_value(v.clone()).unwrap_or_default();
        cfg.normalize();
        cfg
    }

    pub fn normalize(&mut self) {
        let is_custom = |k: &str| k == "custom" || k.starts_with(CUSTOM_PREFIX);
        // 去重并保留合法自定义 id；兼容旧版单独的 "custom"
        let mut ids: Vec<String> = self
            .custom_ids
            .iter()
            .filter(|k| is_custom(k))
            .cloned()
            .collect();
        if self.providers.contains_key("custom") && !ids.iter().any(|k| k == "custom") {
            ids.push("custom".into());
        }
        let mut seen = Vec::new();
        ids.retain(|k| {
            if seen.contains(k) {
                false
            } else {
                seen.push(k.clone());
                true
            }
        });
        self.custom_ids = ids;

        if !matches!(self.role.as_str(), "general" | "writer" | "coder" | "custom") {
            self.role = "general".into();
        }
        if !self.thinking_enabled {
            self.thinking = false;
        }
        // 采样参数夹到合理区间（旧配置没有这三个字段，由 #[serde(default)] 填成 0.7 / 40 / 8192）
        self.temperature = if self.temperature.is_finite() {
            self.temperature.clamp(0.0, 2.0)
        } else {
            0.7
        };
        self.max_send_msgs = self.max_send_msgs.clamp(4, 500);
        self.max_tokens = self.max_tokens.clamp(256, 65536);
        // 当前 provider 合法性：预设 key，或任一存在的自定义 id（含旧版 "custom"）
        let cur = self.provider.clone();
        let preset_ok = preset(&cur).map(|p| p.id != "custom").unwrap_or(false);
        let custom_ok = is_custom(&cur) && (self.providers.contains_key(&cur) || cur == "custom");
        if !preset_ok && !custom_ok {
            self.provider = "deepseek".into();
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct ProviderConf {
    pub id: String,
    pub name: String,
    pub is_custom: bool,
    pub api: String,
    pub base: String,
    pub model: String,
    pub models: Vec<String>,
}

pub fn is_custom_key(k: &str) -> bool {
    k == "custom" || k.starts_with(CUSTOM_PREFIX)
}

/// 某提供商可用的模型列表：providers[key].models 去空去重，并保证当前 model 在列表中
/// （兼容旧配置只有 model 没有 models 数组）。
pub fn model_list_of(cfg: &Config, key: &str) -> Vec<String> {
    fn add(out: &mut Vec<String>, v: &str) {
        let s = v.trim();
        if !s.is_empty() && !out.iter().any(|x| x == s) {
            out.push(s.to_string());
        }
    }
    let mut out: Vec<String> = Vec::new();
    let ov = cfg.providers.get(key);
    if let Some(ov) = ov {
        if let Some(models) = &ov.models {
            for m in models {
                add(&mut out, m);
            }
        }
    }
    let cur = ov.and_then(|o| o.model.as_deref()).unwrap_or("").trim().to_string();
    if out.is_empty() {
        add(&mut out, &cur);
    } else if !cur.is_empty() && !out.iter().any(|x| x == &cur) {
        out.push(cur.clone());
    }
    out
}

/// 合并预设 + 用户覆盖 + 自定义模型，得到一次请求所需的完整配置（不含密钥）
pub fn prov_conf(cfg: &Config, key: &str) -> ProviderConf {
    let is_custom = is_custom_key(key);
    let p = preset(key).unwrap_or_else(|| if is_custom { preset("custom").unwrap() } else { preset("deepseek").unwrap() });
    let ov = cfg.providers.get(key);
    let name = if is_custom {
        cfg.custom_models
            .get(key)
            .and_then(|m| m.name.clone())
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| "自定义模型".to_string())
    } else {
        p.name.to_string()
    };
    let api = ov
        .and_then(|o| o.api.as_deref())
        .filter(|a| API_PROTOCOLS.contains(a))
        .map(|a| a.to_string())
        .unwrap_or_else(|| if API_PROTOCOLS.contains(&p.api) { p.api.to_string() } else { "openai".into() });
    let models = model_list_of(cfg, key);
    let ov_model = ov.and_then(|o| o.model.as_deref()).unwrap_or("").trim().to_string();
    let model = if !ov_model.is_empty() {
        ov_model
    } else if let Some(first) = models.first() {
        first.clone()
    } else {
        p.model.to_string()
    };
    let base = match ov.and_then(|o| o.base.as_deref()) {
        Some(b) => b.to_string(),
        None => p.base.to_string(),
    };
    let models = if models.is_empty() {
        if model.is_empty() { Vec::new() } else { vec![model.clone()] }
    } else {
        models
    };
    ProviderConf {
        id: key.to_string(),
        name,
        is_custom,
        api,
        base,
        model,
        models,
    }
}

/// 所有可选条目：预设在前，自定义在后
pub fn all_provider_ids(cfg: &Config) -> Vec<String> {
    let mut out: Vec<String> = preset_ids().into_iter().map(|s| s.to_string()).collect();
    for k in &cfg.custom_ids {
        if !out.iter().any(|x| x == k) {
            out.push(k.clone());
        }
    }
    out
}

/// 角色提示词（--system 可覆盖角色提示词）。
/// 旧版 config.json 里的 "memory"（长期记忆）字段已废弃：Config 未启用 deny_unknown_fields，
/// 反序列化时会直接忽略该字段，不再把它拼进 system prompt。
pub fn system_prompt(cfg: &Config, override_system: Option<&str>) -> String {
    match override_system {
        Some(s) if !s.trim().is_empty() => s.to_string(),
        _ => role_prompt(&cfg.role, &cfg.custom_prompt),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn custom_model_siliconflow_fixture() {
        let v = json!({
            "provider": "custom:mxuf49ffe2ln",
            "providers": {
                "custom:mxuf49ffe2ln": {
                    "api": "openai",
                    "base": "https://api.siliconflow.cn/v1",
                    "model": "THUDM/GLM-4-9B-0414",
                    "models": ["deepseek-ai/DeepSeek-R1-0528-Qwen3-8B", "THUDM/GLM-4-9B-0414"]
                }
            },
            "customIds": ["custom:mxuf49ffe2ln"],
            "customModels": { "custom:mxuf49ffe2ln": { "name": "硅基流动" } },
            "role": "coder",
            "thinking": true,
            "thinkingEnabled": true,
            "theme": "black"
        });
        let cfg = Config::from_value(&v);
        assert_eq!(cfg.provider, "custom:mxuf49ffe2ln");
        let c = prov_conf(&cfg, &cfg.provider);
        assert_eq!(c.name, "硅基流动");
        assert_eq!(c.base, "https://api.siliconflow.cn/v1");
        assert_eq!(c.model, "THUDM/GLM-4-9B-0414");
        assert_eq!(c.models.len(), 2);
        assert!(c.is_custom);
        assert_eq!(all_provider_ids(&cfg), vec!["deepseek", "glm", "qwen", "kimi", "custom:mxuf49ffe2ln"]);
        let sp = system_prompt(&cfg, None);
        assert!(sp.contains("软件工程师"));
        assert!(!sp.contains("记住测试口令"));
    }

    #[test]
    fn legacy_memory_field_is_ignored() {
        // 旧版 config.json 里的 "memory" 字段应被静默忽略，不再注入 system prompt
        let cfg = Config::from_value(&json!({
            "role": "general",
            "memory": "  记住测试口令  "
        }));
        let sp = system_prompt(&cfg, None);
        assert!(!sp.contains("记住测试口令"));
        assert!(!sp.contains("长期记忆"));
    }

    #[test]
    fn legacy_single_custom_and_model_fallback() {
        let v = json!({
            "provider": "custom",
            "providers": { "custom": { "base": "http://127.0.0.1:8080/v1", "model": "m1" } }
        });
        let cfg = Config::from_value(&v);
        assert_eq!(cfg.provider, "custom");
        assert_eq!(cfg.custom_ids, vec!["custom"]);
        let c = prov_conf(&cfg, "custom");
        assert_eq!(c.model, "m1");
        assert_eq!(c.models, vec!["m1"]);
        assert_eq!(c.api, "openai");
        assert_eq!(c.name, "自定义模型");
    }

    #[test]
    fn unknown_provider_falls_back_to_deepseek() {
        let cfg = Config::from_value(&json!({"provider": "nope"}));
        assert_eq!(cfg.provider, "deepseek");
        let c = prov_conf(&cfg, "deepseek");
        assert_eq!(c.base, "https://api.deepseek.com");
        assert_eq!(c.api, "openai");
    }

    #[test]
    fn override_thinking_disabled_when_master_off() {
        let cfg = Config::from_value(&json!({"thinking": true, "thinkingEnabled": false}));
        assert!(!cfg.thinking);
    }
}