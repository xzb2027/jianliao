// 请求构造：OpenAI 兼容（/chat/completions）与 Anthropic（/messages）两套协议，
// 以及「思考模式」参数体系（从 src/app.js 的 thinkingCapability / applyThinkingParams / buildRequest 移植）。

use crate::config::ProviderConf;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// 发给 AI 的历史消息上限（与前端 src/app.js 的 MAX_SEND_MSGS 保持一致）
/// 裁剪规则也必须一致：过滤 system → 超过上限取最后 40 条 → 若首条是 assistant 再切掉 1 条。
/// 前端的“上下文压缩”只是在这之前把更早消息换成了摘要，最终仍受同一上限约束。
pub const MAX_SEND_MSGS: usize = 40;

/// 消息附件：图片以 data URL 内嵌，纯文本文件以文字内嵌（与前端 app.js 的 attachments 结构一致）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub kind: String, // image | text
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mime: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub data_url: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub truncated: bool,
}

impl Attachment {
    pub fn image(name: impl Into<String>, data_url: impl Into<String>) -> Self {
        Self {
            kind: "image".into(),
            name: name.into(),
            mime: String::new(),
            size: 0,
            data_url: data_url.into(),
            text: None,
            truncated: false,
        }
    }
    pub fn text(name: impl Into<String>, text: impl Into<String>) -> Self {
        Self {
            kind: "text".into(),
            name: name.into(),
            mime: "text/plain".into(),
            size: 0,
            data_url: String::new(),
            text: Some(text.into()),
            truncated: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
}

impl ChatMessage {
    pub fn text(role: impl Into<String>, content: impl Into<String>) -> Self {
        Self { role: role.into(), content: content.into(), attachments: Vec::new() }
    }
    pub fn user(content: impl Into<String>) -> Self {
        Self::text("user", content)
    }
    pub fn assistant(content: impl Into<String>) -> Self {
        Self::text("assistant", content)
    }
    pub fn with_attachments(mut self, attachments: Vec<Attachment>) -> Self {
        self.attachments = attachments;
        self
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct RequestSpec {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Value,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThinkingCap {
    pub family: &'static str, // thinking | enable_thinking | effort | anthropic | generic | none
    pub vendor: &'static str,
    pub capable: bool,
    pub forced: bool,
    pub off_effort: Option<&'static str>,
}

fn re(p: &str) -> Regex {
    Regex::new(p).expect("valid regex")
}

/// 判断当前模型属于哪套「思考/推理」参数体系（逐条对应 app.js thinkingCapability）
pub fn thinking_capability(conf: &ProviderConf) -> ThinkingCap {
    if conf.api == "anthropic" {
        return ThinkingCap { family: "anthropic", vendor: "anthropic", capable: true, forced: false, off_effort: None };
    }
    let id = conf.id.as_str();
    let model = conf.model.trim().to_lowercase();
    let base = conf.base.trim().to_lowercase();
    let bare = model.rsplit('/').next().unwrap_or("").to_string();
    let m = if bare.is_empty() { model.clone() } else { bare.clone() };

    if id == "deepseek"
        || re(r"deepseek\.(com|cn)").is_match(&base)
        || re(r"^deepseek").is_match(&m)
    {
        let forced = re(r"reasoner|(?:^|[-_])r1(?:$|[-_])|thinking").is_match(&m);
        return ThinkingCap { family: "thinking", vendor: "deepseek", capable: true, forced, off_effort: None };
    }
    if id == "glm"
        || re(r"bigmodel\.cn|(?:^|\.)z\.ai").is_match(&base)
        || re(r"^glm").is_match(&m)
    {
        let capable = re(r"glm-(?:4\.5|4\.6|4\.7|4v|5(?:[.\-v]|$))|glm-z1|(?:^|[-_])thinking").is_match(&m);
        let forced = re(r"glm-(?:5\.[34](?:-flashx?)?|4\.7|4\.5v|4\.6v)(?:$|-)|(?:^|[-_])thinking").is_match(&m);
        return ThinkingCap { family: "thinking", vendor: "glm", capable, forced: capable && forced, off_effort: None };
    }
    if id == "qwen"
        || re(r"dashscope|aliyuncs\.com").is_match(&base)
        || re(r"^(?:qwen|qwq|qvq)").is_match(&m)
    {
        let forced = re(r"qwq|qvq|thinking").is_match(&m);
        return ThinkingCap { family: "enable_thinking", vendor: "qwen", capable: true, forced, off_effort: None };
    }
    if id == "kimi"
        || re(r"moonshot|kimi\.(?:ai|com|cn)").is_match(&base)
        || re(r"^(?:kimi|moonshot)").is_match(&m)
    {
        let capable = re(r"kimi-k[23]|k2\.\d|k3|thinking").is_match(&m);
        let forced = re(r"thinking|k3|k2\.7").is_match(&m);
        return ThinkingCap { family: "thinking", vendor: "kimi", capable, forced: capable && forced, off_effort: None };
    }
    if re(r"^gpt-5").is_match(&model) || re(r"^gpt-5").is_match(&m) {
        return ThinkingCap { family: "effort", vendor: "openai", capable: true, forced: false, off_effort: Some("minimal") };
    }
    if re(r"^o[134](?:-|$)").is_match(&model) || re(r"^o[134](?:-|$)").is_match(&m) {
        return ThinkingCap { family: "effort", vendor: "openai", capable: true, forced: true, off_effort: None };
    }
    if re(r"^gpt-(?:3|4)|^chatgpt").is_match(&model) || re(r"^(?:gpt-(?:3|4)|chatgpt)").is_match(&m) {
        return ThinkingCap { family: "effort", vendor: "openai", capable: false, forced: false, off_effort: None };
    }
    ThinkingCap { family: "generic", vendor: "custom", capable: true, forced: false, off_effort: None }
}

/// 把思考开关翻译成对应厂商的请求体参数（修改 body）
pub fn apply_thinking_params(body: &mut Map<String, Value>, conf: &ProviderConf, think: bool) -> ThinkingCap {
    let cap = thinking_capability(conf);
    if !cap.capable || cap.family == "anthropic" {
        return cap;
    }
    match cap.family {
        "thinking" => {
            if !cap.forced {
                body.insert("thinking".into(), json!({ "type": if think { "enabled" } else { "disabled" } }));
            } else if think {
                body.insert("thinking".into(), json!({ "type": "enabled" }));
            }
            // GLM / Kimi 的 reasoning_effort 只在部分新模型支持，传错会 400；DeepSeek 全系支持，显式给 high
            if think && cap.vendor == "deepseek" {
                body.insert("reasoning_effort".into(), json!("high"));
            }
        }
        "enable_thinking" => {
            if !cap.forced {
                body.insert("enable_thinking".into(), json!(think));
            } else if think {
                body.insert("enable_thinking".into(), json!(true));
            }
            if think {
                body.insert("temperature".into(), json!(0.6));
                body.insert("top_p".into(), json!(0.95));
            }
        }
        "effort" => {
            if think {
                body.insert("reasoning_effort".into(), json!("high"));
            } else if let Some(off) = cap.off_effort {
                body.insert("reasoning_effort".into(), json!(off));
            }
        }
        _ => {
            // 未知 OpenAI 兼容自定义接口：开启时尝试标准 reasoning_effort，关闭时不额外注入字段
            if think {
                body.insert("reasoning_effort".into(), json!("high"));
            }
        }
    }
    cap
}

/// 裁到最近 MAX_SEND_MSGS 条（过滤 system；若首条是 assistant 再切掉一条，避免孤零零开头）
pub fn trim_messages(messages: &[ChatMessage]) -> Vec<ChatMessage> {
    let mut filtered: Vec<ChatMessage> = messages
        .iter()
        .filter(|m| m.role != "system")
        .cloned()
        .collect();
    if filtered.len() > MAX_SEND_MSGS {
        let cut = filtered.len() - MAX_SEND_MSGS;
        filtered.drain(..cut);
        if filtered.first().map(|m| m.role == "assistant").unwrap_or(false) {
            filtered.remove(0);
        }
    }
    filtered
}

/// 解析受支持栅格图片的 data URL，返回 (media_type, base64 数据)。
fn parse_image_data_url(url: &str) -> Option<(&str, &str)> {
    let rest = url.strip_prefix("data:")?;
    let (head, data) = rest.split_once(',')?;
    let media = head.strip_suffix(";base64")?;
    let media = match media {
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/webp" => "image/webp",
        "image/gif" => "image/gif",
        _ => return None,
    };
    if data.trim().is_empty() {
        return None;
    }
    Some((media, data))
}

fn format_text_attachment(a: &Attachment) -> Option<String> {
    let text = a.text.as_deref()?;
    if text.is_empty() {
        return None;
    }
    let name = if a.name.trim().is_empty() { "未命名文件" } else { a.name.trim() };
    let note = if a.truncated { "（内容过长，已截取前面部分）" } else { "" };
    Some(format!("【附件文件：{}{}】\n{}\n【附件结束】", name, note, text))
}

fn compose_text_with_files(content: &str, files: &[String]) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !content.trim().is_empty() {
        parts.push(content.to_string());
    }
    parts.extend(files.iter().cloned());
    parts.join("\n\n")
}

fn openai_message(m: &ChatMessage) -> Value {
    let text_files: Vec<String> = m
        .attachments
        .iter()
        .filter(|a| a.kind == "text")
        .filter_map(format_text_attachment)
        .collect();
    let images: Vec<&Attachment> = m
        .attachments
        .iter()
        .filter(|a| a.kind == "image" && parse_image_data_url(&a.data_url).is_some())
        .collect();
    if images.is_empty() {
        return json!({
            "role": m.role,
            "content": compose_text_with_files(&m.content, &text_files),
        });
    }
    let mut text_parts: Vec<String> = Vec::new();
    if !m.content.trim().is_empty() {
        text_parts.push(m.content.clone());
    }
    text_parts.extend(text_files);
    let text = if text_parts.is_empty() {
        "请查看附带的图片。".to_string()
    } else {
        text_parts.join("\n\n")
    };
    let mut blocks: Vec<Value> = Vec::with_capacity(images.len() + 1);
    blocks.push(json!({ "type": "text", "text": text }));
    for a in images {
        blocks.push(json!({
            "type": "image_url",
            "image_url": { "url": a.data_url },
        }));
    }
    json!({ "role": m.role, "content": blocks })
}

fn anthropic_message(m: &ChatMessage) -> Value {
    let text_files: Vec<String> = m
        .attachments
        .iter()
        .filter(|a| a.kind == "text")
        .filter_map(format_text_attachment)
        .collect();
    let images: Vec<&Attachment> = m
        .attachments
        .iter()
        .filter(|a| a.kind == "image" && parse_image_data_url(&a.data_url).is_some())
        .collect();
    if images.is_empty() {
        return json!({
            "role": m.role,
            "content": compose_text_with_files(&m.content, &text_files),
        });
    }
    let mut blocks: Vec<Value> = Vec::new();
    if !m.content.trim().is_empty() {
        blocks.push(json!({ "type": "text", "text": m.content }));
    }
    for f in text_files {
        blocks.push(json!({ "type": "text", "text": f }));
    }
    for a in images {
        if let Some((media, data)) = parse_image_data_url(&a.data_url) {
            blocks.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": media,
                    "data": data,
                },
            }));
        }
    }
    if blocks.is_empty() {
        blocks.push(json!({ "type": "text", "text": "（附件）" }));
    }
    json!({ "role": m.role, "content": blocks })
}

/// 构建一次聊天请求。`system_prompt` 由 config::system_prompt() 得出；
/// `thinking` 是已结合总开关后的最终开关；`stream` 为 false 时请求非流式响应。
pub fn build_request(
    conf: &ProviderConf,
    api_key: &str,
    system_prompt: &str,
    messages: &[ChatMessage],
    thinking: bool,
    stream: bool,
) -> RequestSpec {
    let base = conf.base.trim_end_matches('/').to_string();
    if conf.api == "anthropic" {
        let converted: Vec<Value> = messages.iter().map(anthropic_message).collect();
        let mut body = json!({
            "model": conf.model,
            "messages": converted,
            "system": system_prompt,
            "stream": stream,
            "max_tokens": 8192,
        });
        if thinking {
            // Claude 扩展思考：budget_tokens 必须小于 max_tokens，且开启时 temperature 需为 1（这里不传）
            if let Some(obj) = body.as_object_mut() {
                obj.insert("thinking".into(), json!({ "type": "enabled", "budget_tokens": 4096 }));
                obj.insert("max_tokens".into(), json!(8192));
                obj.remove("temperature");
            }
        }
        return RequestSpec {
            url: format!("{}/messages", base),
            headers: vec![
                ("Content-Type".into(), "application/json".into()),
                ("x-api-key".into(), api_key.to_string()),
                ("anthropic-version".into(), "2023-06-01".into()),
                ("anthropic-dangerous-direct-browser-access".into(), "true".into()),
            ],
            body,
        };
    }

    // OpenAI 兼容（含自定义 provider）
    let mut msgs: Vec<Value> = Vec::with_capacity(messages.len() + 1);
    msgs.push(json!({ "role": "system", "content": system_prompt }));
    for m in messages {
        msgs.push(openai_message(m));
    }
    let mut body = Map::new();
    body.insert("model".into(), json!(conf.model));
    body.insert("messages".into(), Value::Array(msgs));
    body.insert("stream".into(), json!(stream));
    body.insert("temperature".into(), json!(0.7));
    apply_thinking_params(&mut body, conf, thinking);
    RequestSpec {
        url: format!("{}/chat/completions", base),
        headers: vec![
            ("Content-Type".into(), "application/json".into()),
            ("Authorization".into(), format!("Bearer {}", api_key)),
        ],
        body: Value::Object(body),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{prov_conf, Config};

    fn conf(id: &str, base: &str, model: &str, api: &str) -> ProviderConf {
        let cfg = Config::default();
        let mut c = prov_conf(&cfg, "deepseek");
        c.id = id.into();
        c.base = base.into();
        c.model = model.into();
        c.api = api.into();
        c
    }

    #[test]
    fn openai_body_basic_and_deepseek_thinking() {
        let c = conf("deepseek", "https://api.deepseek.com/", "deepseek-chat", "openai");
        let req = build_request(&c, "sk-1", "sys", &[ChatMessage::user("你好")], true, true);
        assert_eq!(req.url, "https://api.deepseek.com/chat/completions");
        assert!(req.headers.iter().any(|(k, v)| k == "Authorization" && v == "Bearer sk-1"));
        assert_eq!(req.body["model"], "deepseek-chat");
        assert_eq!(req.body["stream"], true);
        assert_eq!(req.body["temperature"], 0.7);
        assert_eq!(req.body["messages"][0]["role"], "system");
        assert_eq!(req.body["messages"][1]["content"], "你好");
        assert_eq!(req.body["thinking"]["type"], "enabled");
        assert_eq!(req.body["reasoning_effort"], "high");

        let req_off = build_request(&c, "sk-1", "sys", &[ChatMessage::user("hi")], false, false);
        assert_eq!(req_off.body["thinking"]["type"], "disabled");
        assert_eq!(req_off.body["stream"], false);
        assert!(req_off.body.get("reasoning_effort").is_none());
    }

    #[test]
    fn qwen_enable_thinking_and_temp() {
        let c = conf("qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus", "openai");
        let req = build_request(&c, "k", "s", &[ChatMessage::user("x")], true, true);
        assert_eq!(req.body["enable_thinking"], true);
        assert_eq!(req.body["temperature"], 0.6);
        assert_eq!(req.body["top_p"], 0.95);
        let off = build_request(&c, "k", "s", &[ChatMessage::user("x")], false, true);
        assert_eq!(off.body["enable_thinking"], false);
        assert_eq!(off.body["temperature"], 0.7);
    }

    #[test]
    fn gpt5_effort_off_uses_minimal() {
        let c = conf("custom:x", "https://example.com/v1", "gpt-5-mini", "openai");
        let on = build_request(&c, "k", "s", &[ChatMessage::user("x")], true, true);
        assert_eq!(on.body["reasoning_effort"], "high");
        let off = build_request(&c, "k", "s", &[ChatMessage::user("x")], false, true);
        assert_eq!(off.body["reasoning_effort"], "minimal");
    }

    #[test]
    fn anthropic_request_shape() {
        let c = conf("custom:claude", "https://api.anthropic.com/v1/", "claude-sonnet-4-5", "anthropic");
        let req = build_request(&c, "sk-ant", "sys", &[ChatMessage::user("hi")], true, true);
        assert_eq!(req.url, "https://api.anthropic.com/v1/messages");
        assert!(req.headers.iter().any(|(k, v)| k == "x-api-key" && v == "sk-ant"));
        assert!(req.headers.iter().any(|(k, v)| k == "anthropic-version" && v == "2023-06-01"));
        assert_eq!(req.body["system"], "sys");
        assert_eq!(req.body["max_tokens"], 8192);
        assert_eq!(req.body["thinking"]["budget_tokens"], 4096);
        assert!(req.body.get("temperature").is_none());
        assert!(req.body["messages"][0].get("role").is_some());
    }

    #[test]
    fn trim_keeps_recent_and_starts_with_user() {
        let mut msgs = Vec::new();
        for i in 0..45 {
            msgs.push(ChatMessage::text(
                if i == 0 { "system" } else if i % 2 == 0 { "user" } else { "assistant" },
                i.to_string(),
            ));
        }
        let t = trim_messages(&msgs);
        // 44 条裁到最近 40 条（i=5..44），首条 i=5 恰为 assistant，再切 1 条 → 39 条从 user 开始
        assert_eq!(t.len(), 39);
        assert_eq!(t[0].role, "user");
        assert_eq!(t[0].content, "6");
        assert_eq!(t.last().unwrap().content, "44");
        assert!(t.iter().all(|m| m.role != "system"));
    }

    #[test]
    fn trim_boundary_matches_frontend_rule() {
        // 恰好 40 条：一条不裁
        let exact: Vec<ChatMessage> = (0..MAX_SEND_MSGS)
            .map(|i| ChatMessage::text(if i % 2 == 0 { "user" } else { "assistant" }, i.to_string()))
            .collect();
        let kept = trim_messages(&exact);
        assert_eq!(kept.len(), MAX_SEND_MSGS);
        assert_eq!(kept[0].content, "0");

        // 41 条：取最后 40 条后首条是 assistant，再去掉一条，从 user 开始
        let mut over = exact.clone();
        over.push(ChatMessage::assistant("40"));
        let trimmed = trim_messages(&over);
        assert_eq!(trimmed.len(), MAX_SEND_MSGS - 1);
        assert_eq!(trimmed[0].role, "user");
        assert_eq!(trimmed[0].content, "2");
        assert_eq!(trimmed.last().unwrap().content, "40");

        // system 消息不占额度
        let mut with_system = vec![ChatMessage::text("system", "sys")];
        with_system.extend(exact);
        assert_eq!(trim_messages(&with_system).len(), MAX_SEND_MSGS);
    }

    #[test]
    fn openai_multimodal_attachment_shape() {
        let c = conf("custom:v", "https://example.com/v1", "gpt-4o", "openai");
        let msg = ChatMessage::user("看看图和文件").with_attachments(vec![
            Attachment::image("a.png", "data:image/png;base64,AAAA"),
            Attachment::text("note.txt", "第一行\n第二行"),
        ]);
        let req = build_request(&c, "k", "sys", &[msg], false, true);
        let content = &req.body["messages"][1]["content"];
        assert!(content.is_array());
        assert_eq!(content[0]["type"], "text");
        assert!(content[0]["text"].as_str().unwrap().contains("看看图和文件"));
        assert!(content[0]["text"].as_str().unwrap().contains("【附件文件：note.txt】"));
        assert!(content[0]["text"].as_str().unwrap().contains("第一行\n第二行"));
        assert_eq!(content[1]["type"], "image_url");
        assert_eq!(content[1]["image_url"]["url"], "data:image/png;base64,AAAA");

        // 只有文本文件、没有图片：保持字符串 content，兼容旧接口
        let text_only = ChatMessage::user("总结一下").with_attachments(vec![
            Attachment::text("a.md", "# 标题"),
        ]);
        let req2 = build_request(&c, "k", "sys", &[text_only], false, true);
        let c2 = req2.body["messages"][1]["content"].as_str().unwrap();
        assert!(c2.contains("总结一下"));
        assert!(c2.contains("【附件文件：a.md】"));
        assert!(c2.contains("# 标题"));
    }

    #[test]
    fn anthropic_multimodal_attachment_shape() {
        let c = conf("custom:claude", "https://api.anthropic.com/v1", "claude-sonnet-4-5", "anthropic");
        let msg = ChatMessage::user("描述图片").with_attachments(vec![
            Attachment::image("b.jpg", "data:image/jpg;base64,BBBB"),
            Attachment::text("n.txt", "abc"),
        ]);
        let req = build_request(&c, "k", "sys", &[msg], false, true);
        let content = &req.body["messages"][0]["content"];
        assert!(content.is_array());
        assert_eq!(content[0]["type"], "text");
        assert_eq!(content[0]["text"], "描述图片");
        assert_eq!(content[1]["type"], "text");
        assert!(content[1]["text"].as_str().unwrap().contains("【附件文件：n.txt】"));
        assert_eq!(content[2]["type"], "image");
        assert_eq!(content[2]["source"]["type"], "base64");
        assert_eq!(content[2]["source"]["media_type"], "image/jpeg");
        assert_eq!(content[2]["source"]["data"], "BBBB");
    }

    #[test]
    fn trim_preserves_attachments() {
        let msg = ChatMessage::user("q").with_attachments(vec![
            Attachment::image("x.png", "data:image/png;base64,CCCC"),
        ]);
        let trimmed = trim_messages(&[ChatMessage::text("system", "s"), msg.clone()]);
        assert_eq!(trimmed.len(), 1);
        assert_eq!(trimmed[0], msg);
    }
}