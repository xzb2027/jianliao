// SSE / 流式解析（从 src/app.js 的 extractDelta 与 src-tauri/src/lib.rs 的 Utf8StreamDecoder 移植）
// - Utf8StreamDecoder：跨 chunk 截断的多字节 UTF-8 字符不会变成乱码
// - extract_delta：OpenAI 兼容与 Anthropic 两种协议的增量提取（正文 / 思考）
// - extract_full_message：非流式响应提取
// - extract_usage：从流式/非流式响应里尽量收集 token 用量

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 流式 UTF-8 解码器：网络分块可能把中文等多字节字符截断在两个 chunk 之间，
/// 直接对每个 chunk 做 from_utf8_lossy 会把半个字符永久变成 U+FFFD（乱码）。
/// 这里保留不完整尾部字节，等下一块到达后再解码。
pub struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub fn new() -> Self {
        Self { pending: Vec::new() }
    }

    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(s) => {
                    out.push_str(s);
                    self.pending.clear();
                    break;
                }
                Err(e) => {
                    let valid = e.valid_up_to();
                    if valid > 0 {
                        // SAFETY: valid_up_to 之前的字节已由 utf8 校验通过
                        out.push_str(unsafe { std::str::from_utf8_unchecked(&self.pending[..valid]) });
                    }
                    match e.error_len() {
                        Some(bad_len) => {
                            out.push('\u{FFFD}');
                            self.pending.drain(..valid + bad_len);
                        }
                        None => {
                            // 尾部是不完整的字符，留到下一次 push 再解码
                            self.pending.drain(..valid);
                            break;
                        }
                    }
                }
            }
        }
        out
    }

    pub fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let s = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        s
    }
}

impl Default for Utf8StreamDecoder {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Delta {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub reasoning: String,
}

impl Delta {
    pub fn is_empty(&self) -> bool {
        self.text.is_empty() && self.reasoning.is_empty()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Usage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
}

impl Usage {
    pub fn is_empty(&self) -> bool {
        self.input_tokens.is_none() && self.output_tokens.is_none()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct FullMessage {
    pub content: String,
    pub reasoning: String,
}

fn as_u64(v: &Value, key: &str) -> Option<u64> {
    v.get(key).and_then(|n| n.as_u64())
}

/// 从一条 SSE data 对应的 JSON 里取增量（对应前端 extractDelta）
pub fn extract_delta(obj: &Value, api: &str) -> Delta {
    if api == "anthropic" {
        if obj.get("type").and_then(|v| v.as_str()) == Some("content_block_delta") {
            if let Some(d) = obj.get("delta") {
                match d.get("type").and_then(|v| v.as_str()) {
                    Some("text_delta") => {
                        return Delta {
                            text: d.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                            reasoning: String::new(),
                        };
                    }
                    Some("thinking_delta") => {
                        return Delta {
                            text: String::new(),
                            reasoning: d.get("thinking").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        };
                    }
                    _ => {}
                }
            }
        }
        return Delta::default();
    }

    // OpenAI 兼容: choices[0].delta.content 为正文；reasoning_content / reasoning / thinking / reasoning_details 为思考
    let d = obj
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("delta"));
    let Some(d) = d else { return Delta::default() };
    let mut reasoning = d
        .get("reasoning_content")
        .and_then(|v| v.as_str())
        .or_else(|| d.get("reasoning").and_then(|v| v.as_str()))
        .or_else(|| d.get("thinking").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    if reasoning.is_empty() {
        if let Some(arr) = d.get("reasoning_details").and_then(|v| v.as_array()) {
            reasoning = arr
                .iter()
                .map(|x| {
                    x.get("text")
                        .and_then(|v| v.as_str())
                        .or_else(|| x.get("summary").and_then(|v| v.as_str()))
                        .unwrap_or("")
                })
                .collect::<String>();
        }
    }
    let text = d.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string();
    Delta { text, reasoning }
}

/// Anthropic 的 input_tokens 不含缓存读写：输入总量 = 普通输入 + 缓存写入 + 缓存命中
pub fn anthropic_input_tokens(u: &Value) -> Option<u64> {
    let base = as_u64(u, "input_tokens");
    let cache_create = as_u64(u, "cache_creation_input_tokens");
    let cache_read = as_u64(u, "cache_read_input_tokens");
    if base.is_none() && cache_create.is_none() && cache_read.is_none() {
        return None;
    }
    Some(base.unwrap_or(0) + cache_create.unwrap_or(0) + cache_read.unwrap_or(0))
}

/// 从响应 JSON 里提取 token 用量（OpenAI usage / Anthropic message_start / message_delta）
pub fn extract_usage(obj: &Value) -> Option<Usage> {
    if let Some(u) = obj.get("usage").filter(|v| v.is_object()) {
        // OpenAI 兼容的 prompt_tokens 已含缓存命中；Anthropic 的 input_tokens 不含，需额外相加
        let input = if as_u64(u, "prompt_tokens").is_some() {
            as_u64(u, "prompt_tokens")
        } else {
            anthropic_input_tokens(u)
        };
        let output = as_u64(u, "completion_tokens").or_else(|| as_u64(u, "output_tokens"));
        if input.is_some() || output.is_some() {
            return Some(Usage { input_tokens: input, output_tokens: output });
        }
    }
    if obj.get("type").and_then(|v| v.as_str()) == Some("message_start") {
        if let Some(u) = obj.get("message").and_then(|m| m.get("usage")) {
            let input = anthropic_input_tokens(u);
            let output = as_u64(u, "output_tokens");
            if input.is_some() || output.is_some() {
                return Some(Usage { input_tokens: input, output_tokens: output });
            }
        }
    }
    None
}

#[derive(Clone, Debug, Default)]
pub struct SseLineResult {
    pub delta: Option<Delta>,
    pub usage: Option<Usage>,
    pub done: bool,
}

/// 解析一行 SSE 文本（`data: ...`）。非 data 行、空行、[DONE]、非法 JSON 都安全忽略。
pub fn parse_sse_line(raw_line: &str, api: &str) -> SseLineResult {
    let mut out = SseLineResult::default();
    let line = raw_line.trim();
    let Some(rest) = line.strip_prefix("data:") else { return out };
    let data = rest.trim();
    if data.is_empty() {
        return out;
    }
    if data == "[DONE]" {
        out.done = true;
        return out;
    }
    let Ok(obj) = serde_json::from_str::<Value>(data) else { return out };
    let delta = extract_delta(&obj, api);
    if !delta.is_empty() {
        out.delta = Some(delta);
    }
    out.usage = extract_usage(&obj);
    out
}

/// 把任意分块文本按行切分，逐行回调（不完整的行留到下一次 feed）
pub struct SseBuffer {
    buf: String,
}

impl SseBuffer {
    pub fn new() -> Self {
        Self { buf: String::new() }
    }

    pub fn feed(&mut self, chunk: &str, mut on_line: impl FnMut(&str)) {
        self.buf.push_str(chunk);
        while let Some(idx) = self.buf.find('\n') {
            let line: String = self.buf.drain(..=idx).collect();
            let line = line.trim_end_matches(['\r', '\n']);
            on_line(line);
        }
    }

    pub fn flush(&mut self, mut on_line: impl FnMut(&str)) {
        if !self.buf.trim().is_empty() {
            let line = std::mem::take(&mut self.buf);
            on_line(line.trim_end_matches(['\r', '\n']));
        }
        self.buf.clear();
    }
}

impl Default for SseBuffer {
    fn default() -> Self {
        Self::new()
    }
}

fn content_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .map(|p| {
                p.get("text")
                    .and_then(|t| t.as_str())
                    .unwrap_or("")
                    .to_string()
            })
            .collect(),
        _ => String::new(),
    }
}

/// 非流式响应 → 正文 + 思考过程
pub fn extract_full_message(obj: &Value, api: &str) -> FullMessage {
    if api == "anthropic" {
        let mut content = String::new();
        let mut reasoning = String::new();
        if let Some(arr) = obj.get("content").and_then(|v| v.as_array()) {
            for b in arr {
                match b.get("type").and_then(|v| v.as_str()) {
                    Some("text") => content.push_str(b.get("text").and_then(|v| v.as_str()).unwrap_or("")),
                    Some("thinking") => reasoning.push_str(b.get("thinking").and_then(|v| v.as_str()).unwrap_or("")),
                    _ => {}
                }
            }
        }
        return FullMessage { content, reasoning };
    }

    let msg = obj
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"));
    let Some(msg) = msg else { return FullMessage::default() };
    let content = msg.get("content").map(content_to_string).unwrap_or_default();
    let mut reasoning = msg
        .get("reasoning_content")
        .and_then(|v| v.as_str())
        .or_else(|| msg.get("reasoning").and_then(|v| v.as_str()))
        .or_else(|| msg.get("thinking").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    if reasoning.is_empty() {
        if let Some(arr) = msg.get("reasoning_details").and_then(|v| v.as_array()) {
            reasoning = arr
                .iter()
                .map(|x| {
                    x.get("text")
                        .and_then(|v| v.as_str())
                        .or_else(|| x.get("summary").and_then(|v| v.as_str()))
                        .unwrap_or("")
                })
                .collect::<String>();
        }
    }
    FullMessage { content, reasoning }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn utf8_decoder_handles_split_multibyte_chars() {
        let bytes = "data: {\"text\":\"你好世界\"}\n\n".as_bytes();
        let mut dec = Utf8StreamDecoder::new();
        let mut out = String::new();
        for b in bytes {
            out.push_str(&dec.push(std::slice::from_ref(b)));
        }
        out.push_str(&dec.finish());
        assert_eq!(out, "data: {\"text\":\"你好世界\"}\n\n");
        assert!(!out.contains('\u{FFFD}'));
    }

    #[test]
    fn utf8_decoder_handles_invalid_bytes() {
        let mut dec = Utf8StreamDecoder::new();
        let mut out = dec.push(&[b'a', 0xFF, b'b']);
        out.push_str(&dec.finish());
        assert_eq!(out, "a\u{FFFD}b");
    }

    #[test]
    fn openai_delta_text_and_reasoning() {
        let d = extract_delta(&json!({"choices":[{"delta":{"content":"你","reasoning_content":"思"}}]}), "openai");
        assert_eq!(d.text, "你");
        assert_eq!(d.reasoning, "思");
        let d2 = extract_delta(&json!({"choices":[{"delta":{"reasoning_details":[{"text":"a"},{"summary":"b"}]}}]}), "openai");
        assert_eq!(d2.reasoning, "ab");
    }

    #[test]
    fn anthropic_delta_text_and_thinking() {
        let t = extract_delta(&json!({"type":"content_block_delta","delta":{"type":"text_delta","text":"正文"}}), "anthropic");
        assert_eq!(t.text, "正文");
        let r = extract_delta(&json!({"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"推理"}}), "anthropic");
        assert_eq!(r.reasoning, "推理");
    }

    #[test]
    fn sse_line_usage_and_done_and_buffer() {
        let r = parse_sse_line("data: [DONE]", "openai");
        assert!(r.done);
        let r = parse_sse_line("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2}}", "openai");
        assert_eq!(r.delta.unwrap().text, "hi");
        let u = r.usage.unwrap();
        assert_eq!(u.input_tokens, Some(3));
        assert_eq!(u.output_tokens, Some(2));
        let r = parse_sse_line(": keep-alive", "openai");
        assert!(r.delta.is_none() && r.usage.is_none() && !r.done);

        let mut buf = SseBuffer::new();
        let mut lines = Vec::new();
        buf.feed("data: {\"a\":1}\n\ndata: {\"b\"", |l| lines.push(l.to_string()));
        assert_eq!(lines, vec!["data: {\"a\":1}", ""]);
        buf.feed(":2}\n", |l| lines.push(l.to_string()));
        buf.flush(|l| lines.push(l.to_string()));
        assert_eq!(lines.last().unwrap(), "data: {\"b\":2}");
    }

    #[test]
    fn anthropic_usage_counts_cache_tokens() {
        // message_start：input_tokens 不含缓存读写，应与 cache_creation / cache_read 相加
        let r = parse_sse_line(
            "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10,\"cache_creation_input_tokens\":20,\"cache_read_input_tokens\":30,\"output_tokens\":1}}}",
            "anthropic",
        );
        let u = r.usage.unwrap();
        assert_eq!(u.input_tokens, Some(60));
        assert_eq!(u.output_tokens, Some(1));
        // OpenAI 兼容：prompt_tokens 已包含缓存命中，不能重复相加
        let openai = extract_usage(&json!({"usage":{"prompt_tokens":100,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":40}}})).unwrap();
        assert_eq!(openai.input_tokens, Some(100));
        assert_eq!(openai.output_tokens, Some(5));
    }

    #[test]
    fn full_message_both_protocols() {
        let o = extract_full_message(&json!({"choices":[{"message":{"content":"答","reasoning_content":"想"}}]}), "openai");
        assert_eq!(o.content, "答");
        assert_eq!(o.reasoning, "想");
        let a = extract_full_message(&json!({"content":[{"type":"thinking","thinking":"思"},{"type":"text","text":"答"}]}), "anthropic");
        assert_eq!(a.content, "答");
        assert_eq!(a.reasoning, "思");
    }
}