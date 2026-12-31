// 流式 / 非流式 HTTP 客户端（reqwest 0.12 + rustls 内置根证书，跨平台一致）
// - stream_raw：原样吐出 SSE 文本分块（GUI 的 stream_proxy 薄封装直接复用）
// - stream_chat：解析 SSE 增量（正文 / 思考 / usage），供 CLI 使用
// - post_json：非流式请求（CLI --no-stream）
// 支持空闲超时（两次收到数据之间）与 CancellationToken 取消。

use crate::request::RequestSpec;
use crate::sse::{extract_full_message, parse_sse_line, FullMessage, SseBuffer, Usage, Utf8StreamDecoder};
use futures_util::StreamExt;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone)]
pub enum CoreError {
    BadUrl(String),
    Http { status: u16, body: String },
    Net(String),
    Timeout,
    Cancelled,
    Parse(String),
    Config(String),
    Key(String),
    Other(String),
}

impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CoreError::BadUrl(s) => write!(f, "{}", s),
            CoreError::Http { status, body } => write!(f, "HTTP {} {}", status, body),
            CoreError::Net(s) => write!(f, "{}", s),
            CoreError::Timeout => write!(f, "timeout"),
            CoreError::Cancelled => write!(f, "cancelled"),
            CoreError::Parse(s) => write!(f, "parse: {}", s),
            CoreError::Config(s) => write!(f, "{}", s),
            CoreError::Key(s) => write!(f, "{}", s),
            CoreError::Other(s) => write!(f, "{}", s),
        }
    }
}

impl std::error::Error for CoreError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamOutcome {
    Done,
    Cancelled,
}

#[derive(Clone, Debug, Default)]
pub struct StreamResult {
    pub content: String,
    pub reasoning: String,
    pub usage: Usage,
}

pub const CONNECT_TIMEOUT_SECS: u64 = 15;

pub fn build_client() -> Result<reqwest::Client, CoreError> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .build()
        .map_err(|e| CoreError::Net(format!("构建客户端失败: {}", e)))
}

fn error_chain(e: &dyn std::error::Error) -> String {
    let mut detail = e.to_string();
    let mut cur: Option<&dyn std::error::Error> = e.source();
    while let Some(src) = cur {
        detail.push_str(" <- ");
        detail.push_str(&src.to_string());
        cur = src.source();
    }
    detail
}

async fn send_request(
    client: &reqwest::Client,
    req: &RequestSpec,
    accept: &str,
) -> Result<reqwest::Response, CoreError> {
    let body = serde_json::to_string(&req.body).map_err(|e| CoreError::Other(format!("序列化请求体失败: {}", e)))?;
    let mut rb = client.post(&req.url);
    let mut has_accept = false;
    for (k, v) in &req.headers {
        if k.eq_ignore_ascii_case("accept") {
            has_accept = true;
        }
        rb = rb.header(k.as_str(), v.as_str());
    }
    if !has_accept {
        rb = rb.header("Accept", accept);
    }
    rb.body(body).send().await.map_err(|e| CoreError::Net(error_chain(&e)))
}

fn validate_url(url: &str) -> Result<(), CoreError> {
    // URL 协议名大小写不敏感：HTTPS:// 也应当被接受（reqwest 解析时会自动规范化）
    let low = url.trim().to_ascii_lowercase();
    if low.starts_with("https://") || low.starts_with("http://") {
        Ok(())
    } else {
        Err(CoreError::BadUrl("代理仅支持 http/https 地址".into()))
    }
}

/// 原始流式请求：每收到一段可解码的 UTF-8 文本就回调 on_text。
/// 非 2xx 返回 CoreError::Http（body 已读出）；空闲超时返回 Timeout；cancel 触发返回 Cancelled。
pub async fn stream_raw<F: FnMut(String) + Send>(
    req: &RequestSpec,
    idle: Option<Duration>,
    cancel: &CancellationToken,
    on_text: &mut F,
) -> Result<StreamOutcome, CoreError> {
    validate_url(&req.url)?;
    let client = build_client()?;
    let resp = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Ok(StreamOutcome::Cancelled),
        r = send_request(&client, req, "text/event-stream") => r?,
    };
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        let text = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(StreamOutcome::Cancelled),
            r = resp.text() => r.unwrap_or_default(),
        };
        return Err(CoreError::Http { status, body: text });
    }

    let mut decoder = Utf8StreamDecoder::new();
    let mut stream = Box::pin(resp.bytes_stream());
    loop {
        let next = async {
            match idle {
                Some(d) => match tokio::time::timeout(d, stream.next()).await {
                    Ok(item) => Ok(item),
                    Err(_) => Err(CoreError::Timeout),
                },
                None => Ok(stream.next().await),
            }
        };
        let item = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(StreamOutcome::Cancelled),
            r = next => r?,
        };
        match item {
            None => break,
            Some(Ok(bytes)) => {
                let s = decoder.push(&bytes);
                if !s.is_empty() {
                    on_text(s);
                }
            }
            Some(Err(e)) => return Err(CoreError::Net(error_chain(&e))),
        }
    }
    let tail = decoder.finish();
    if !tail.is_empty() {
        on_text(tail);
    }
    Ok(StreamOutcome::Done)
}

fn merge_usage(into: &mut Usage, u: Usage) {
    if u.input_tokens.is_some() {
        into.input_tokens = u.input_tokens;
    }
    if u.output_tokens.is_some() {
        into.output_tokens = u.output_tokens;
    }
}

/// 流式对话：解析 SSE 的正文 / 思考增量，实时通过 on_delta 回调。
/// 返回累计的正文、思考过程与 usage。取消 / 超时分别返回 CoreError::Cancelled / Timeout。
pub async fn stream_chat(
    req: &RequestSpec,
    api: &str,
    idle: Option<Duration>,
    cancel: &CancellationToken,
    on_delta: &mut (dyn FnMut(&crate::sse::Delta) + Send),
) -> Result<StreamResult, CoreError> {
    let mut buf = SseBuffer::new();
    let mut res = StreamResult::default();
    let raw = {
        let mut process_line = |line: &str| {
            let r = parse_sse_line(line, api);
            if let Some(d) = r.delta {
                res.content.push_str(&d.text);
                res.reasoning.push_str(&d.reasoning);
                on_delta(&d);
            }
            if let Some(u) = r.usage {
                merge_usage(&mut res.usage, u);
            }
        };
        stream_raw(req, idle, cancel, &mut |chunk| {
            buf.feed(&chunk, |line| process_line(line));
        })
        .await
    };
    // 流正常结束（或取消/出错前已收到部分内容时）都把缓冲里最后一行解析掉
    {
        let mut tail_res = StreamResult::default();
        let mut on_line = |line: &str| {
            let r = parse_sse_line(line, api);
            if let Some(d) = r.delta {
                tail_res.content.push_str(&d.text);
                tail_res.reasoning.push_str(&d.reasoning);
                on_delta(&d);
            }
            if let Some(u) = r.usage {
                merge_usage(&mut tail_res.usage, u);
            }
        };
        buf.flush(&mut on_line);
        res.content.push_str(&tail_res.content);
        res.reasoning.push_str(&tail_res.reasoning);
        merge_usage(&mut res.usage, tail_res.usage);
    }
    match raw {
        Ok(StreamOutcome::Done) => Ok(res),
        Ok(StreamOutcome::Cancelled) => Err(CoreError::Cancelled),
        Err(e) => Err(e),
    }
}

/// 非流式请求：返回完整 JSON 响应（已校验 2xx）
pub async fn post_json(
    req: &RequestSpec,
    timeout: Option<Duration>,
    cancel: &CancellationToken,
) -> Result<serde_json::Value, CoreError> {
    validate_url(&req.url)?;
    let client = build_client()?;
    let deadline = async {
        match timeout {
            Some(d) => tokio::time::sleep(d).await,
            None => std::future::pending::<()>().await,
        }
    };
    tokio::pin!(deadline);
    let resp = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(CoreError::Cancelled),
        _ = &mut deadline => return Err(CoreError::Timeout),
        r = send_request(&client, req, "application/json") => r?,
    };
    let status = resp.status().as_u16();
    let text = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(CoreError::Cancelled),
        _ = &mut deadline => return Err(CoreError::Timeout),
        r = resp.text() => r.map_err(|e| CoreError::Net(error_chain(&e)))?,
    };
    if !(200..300).contains(&status) {
        return Err(CoreError::Http { status, body: text });
    }
    serde_json::from_str::<serde_json::Value>(&text)
        .map_err(|e| CoreError::Parse(format!("解析 JSON 失败: {}", e)))
}

/// 非流式对话：返回正文 + 思考过程 + usage
pub async fn complete_chat(
    req: &RequestSpec,
    api: &str,
    timeout: Option<Duration>,
    cancel: &CancellationToken,
) -> Result<(FullMessage, Usage), CoreError> {
    let v = post_json(req, timeout, cancel).await?;
    let msg = extract_full_message(&v, api);
    let usage = crate::sse::extract_usage(&v).unwrap_or_default();
    Ok((msg, usage))
}

// ============ 错误文案（从 app.js 的 HTTP_ERRORS / describeError 移植） ============

pub fn http_error_message(status: u16, body: &str) -> String {
    let head: String = match status {
        400 => "请求格式不对（模型名或参数可能有误）".into(),
        401 => "API Key 不对或已过期，请到设置里重新填写".into(),
        402 => "账户余额不足，请先充值".into(),
        403 => "没有权限访问，请检查 Key 的权限或地区".into(),
        404 => "找不到这个模型或接口，请检查模型名和接口地址".into(),
        408 => "请求超时，请稍后重试".into(),
        409 => "请求冲突，请稍后重试".into(),
        413 => "请求内容太大，服务商拒绝接收（请减少图片/附件长度或数量）".into(),
        422 => "参数不被接受，请检查模型名或内容格式".into(),
        429 => "请求太频繁或额度用完了（429），请稍等几分钟再试，或检查账户额度/并发限制".into(),
        500 => "AI 服务内部出错，请稍后重试".into(),
        502 => "AI 服务暂时不可用，请稍后重试".into(),
        503 => "AI 服务繁忙或维护中，请稍后重试".into(),
        504 => "AI 服务响应超时，请稍后重试".into(),
        _ => format!("请求失败（HTTP {}）", status),
    };
    let mut detail = String::new();
    if let Ok(j) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(m) = j.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            detail = m.to_string();
        } else if let Some(m) = j.get("message").and_then(|m| m.as_str()) {
            detail = m.to_string();
        }
    }
    if detail.is_empty() {
        detail = body.chars().take(160).collect();
    }
    let detail = detail.trim().to_string();
    if detail.is_empty() {
        return head;
    }
    if !has_chinese(&detail) {
        format!("{}｜原文：{}", head, detail)
    } else if detail != head {
        format!("{}｜{}", head, detail)
    } else {
        head
    }
}

fn has_chinese(s: &str) -> bool {
    s.chars().any(|c| ('\u{4e00}'..='\u{9fa5}').contains(&c))
}

fn truncate_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// 把底层错误翻成可读中文（对应前端 describeError）
pub fn describe_error(err: &CoreError) -> String {
    match err {
        CoreError::Http { status, body } => http_error_message(*status, body),
        CoreError::Timeout => "请求超时，请稍后重试".into(),
        CoreError::Cancelled => "请求已停止".into(),
        CoreError::BadUrl(s) => s.clone(),
        CoreError::Config(s) => s.clone(),
        CoreError::Key(s) => s.clone(),
        CoreError::Other(s) => s.clone(),
        CoreError::Parse(s) => format!("AI 返回内容无法解析，请稍后重试（{}）", s),
        CoreError::Net(raw) => {
            let low = raw.to_lowercase();
            let network_like = low.contains("failed to fetch") || low.contains("networkerror") || low.contains("load failed");
            if has_chinese(raw) && !network_like {
                return raw.clone();
            }
            if network_like {
                return "连不上 AI 服务：请检查网络、API 地址是否正确。海外模型还需确认能正常访问外网".into();
            }
            // reqwest 的连接/DNS/拒绝连接等底层错误链：翻成可读中文，不把英文错误直接甩给用户
            if low.contains("error sending request")
                || low.contains("client error (connect)")
                || low.contains("dns error")
                || low.contains("connection refused")
                || low.contains("tcp connect error")
                || low.contains("failed to lookup")
                || low.contains("network is unreachable")
                || low.contains("no route to host")
                || low.contains("connection reset")
            {
                return "连不上 AI 服务：请检查网络、API 地址和代理设置。海外模型还需确认能正常访问外网".into();
            }
            if low.contains("invalid certificate")
                || low.contains("certificate verify")
                || low.contains("unknown issuer")
                || low.contains("tls")
                || low.contains("handshake")
                || low.contains("rustls")
                || low.contains("webpki")
                || low.contains("certificate required")
            {
                return format!("证书校验失败：请确认手机时间正确、API 地址使用有效证书｜原文：{}", truncate_chars(raw, 200));
            }
            if low.contains("timeout") || low.contains("timed out") || raw.contains("超时") {
                return "请求超时，请稍后重试".into();
            }
            if low.contains("abort") {
                return "请求已停止".into();
            }
            if low.contains("json") || low.contains("parse") || raw.contains("解析") {
                return "AI 返回内容无法解析，请稍后重试".into();
            }
            if low.contains("cors") || low.contains("cross-origin") || raw.contains("跨域") {
                return "被浏览器的跨域限制拦住了，请检查 API 地址是否支持浏览器直连".into();
            }
            format!("请求失败：{}", raw)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::request::{build_request, trim_messages, ChatMessage};
    use crate::config::{prov_conf, Config};
    use std::io::{Read, Write};

    fn spawn_mock(response: Vec<u8>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut sock, _)) = listener.accept() {
                let _ = sock.set_read_timeout(Some(Duration::from_secs(3)));
                let mut buf = [0u8; 8192];
                let mut total = Vec::new();
                // 读到请求头 + 请求体（按 Content-Length）
                loop {
                    match sock.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            total.extend_from_slice(&buf[..n]);
                            if let Some(pos) = total.windows(4).position(|w| w == b"\r\n\r\n") {
                                let head = String::from_utf8_lossy(&total[..pos]).to_lowercase();
                                let cl = head
                                    .lines()
                                    .find_map(|l| l.strip_prefix("content-length:"))
                                    .and_then(|v| v.trim().parse::<usize>().ok())
                                    .unwrap_or(0);
                                if total.len() >= pos + 4 + cl {
                                    break;
                                }
                            }
                        }
                        Err(_) => break,
                    }
                }
                let _ = sock.write_all(&response);
                let _ = sock.flush();
            }
        });
        format!("http://{}", addr)
    }

    fn make_req(base: &str, api: &str) -> RequestSpec {
        let mut cfg = Config::default();
        cfg.providers.insert(
            "test".into(),
            crate::config::ProviderOverride {
                api: Some(api.into()),
                base: Some(base.into()),
                model: Some("mock-model".into()),
                models: None,
            },
        );
        cfg.provider = "test".into();
        let c = prov_conf(&cfg, "test");
        let msgs = trim_messages(&[ChatMessage::user("你好")]);
        build_request(&c, "sk-test", "sys", &msgs, false, true)
    }

    #[tokio::test]
    async fn stream_chat_parses_split_utf8_sse() {
        let sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"先想一想\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"你好，\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"世界\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":6}}\n\n",
            "data: [DONE]\n\n"
        );
        let bytes = sse.as_bytes();
        let mut http = Vec::new();
        http.extend_from_slice(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
        // 故意每 5 字节拆一个 HTTP chunk，让中文字符被截断在两个网络块之间
        for part in bytes.chunks(5) {
            http.extend_from_slice(format!("{:x}\r\n", part.len()).as_bytes());
            http.extend_from_slice(part);
            http.extend_from_slice(b"\r\n");
        }
        http.extend_from_slice(b"0\r\n\r\n");
        let base = spawn_mock(http);
        let req = make_req(&base, "openai");
        let cancel = CancellationToken::new();
        let mut deltas: Vec<crate::sse::Delta> = Vec::new();
        let mut on_delta = |d: &crate::sse::Delta| deltas.push(d.clone());
        let res = tokio::time::timeout(
            Duration::from_secs(10),
            stream_chat(&req, "openai", Some(Duration::from_secs(5)), &cancel, &mut on_delta),
        )
        .await
        .expect("not hang")
        .expect("stream ok");
        assert_eq!(res.content, "你好，世界");
        assert_eq!(res.reasoning, "先想一想");
        assert_eq!(res.usage.input_tokens, Some(5));
        assert_eq!(res.usage.output_tokens, Some(6));
        assert_eq!(deltas.len(), 3);
        assert!(!res.content.contains('\u{FFFD}'));
    }

    #[tokio::test]
    async fn stream_chat_http_error_maps_to_chinese() {
        let body = "{\"error\":{\"message\":\"invalid api key\"}}";
        let http = format!(
            "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .into_bytes();
        let base = spawn_mock(http);
        let req = make_req(&base, "openai");
        let cancel = CancellationToken::new();
        let mut on_delta = |_: &crate::sse::Delta| {};
        let err = stream_chat(&req, "openai", Some(Duration::from_secs(5)), &cancel, &mut on_delta)
            .await
            .expect_err("should fail");
        match &err {
            CoreError::Http { status, .. } => assert_eq!(*status, 401),
            other => panic!("unexpected error: {:?}", other),
        }
        let msg = describe_error(&err);
        assert!(msg.contains("API Key 不对"), "{}", msg);
        assert!(msg.contains("invalid api key"), "{}", msg);
    }

    #[tokio::test]
    async fn stream_chat_cancel_returns_cancelled() {
        let http = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n".to_vec();
        let base = spawn_mock(http);
        let req = make_req(&base, "openai");
        let cancel = CancellationToken::new();
        cancel.cancel();
        let mut on_delta = |_: &crate::sse::Delta| {};
        let err = stream_chat(&req, "openai", Some(Duration::from_secs(5)), &cancel, &mut on_delta)
            .await
            .expect_err("cancelled");
        assert!(matches!(err, CoreError::Cancelled), "{:?}", err);
    }

    #[tokio::test]
    async fn complete_chat_non_stream_openai() {
        let body = "{\"choices\":[{\"message\":{\"content\":\"完整回答\",\"reasoning_content\":\"推理\"}}],\"usage\":{\"prompt_tokens\":2,\"completion_tokens\":3}}";
        let http = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .into_bytes();
        let base = spawn_mock(http);
        let mut req = make_req(&base, "openai");
        req.body["stream"] = serde_json::json!(false);
        let cancel = CancellationToken::new();
        let (msg, usage) = complete_chat(&req, "openai", Some(Duration::from_secs(5)), &cancel)
            .await
            .expect("ok");
        assert_eq!(msg.content, "完整回答");
        assert_eq!(msg.reasoning, "推理");
        assert_eq!(usage.input_tokens, Some(2));
        assert_eq!(usage.output_tokens, Some(3));
    }

    #[test]
    fn error_message_formatting() {
        let m = http_error_message(429, "{\"message\":\"rate limit\"}");
        assert!(m.contains("429") && m.contains("原文：rate limit"));
        let m2 = http_error_message(401, "{\"error\":{\"message\":\"密钥已失效\"}}");
        assert!(m2.contains("密钥已失效"));
        assert!(!m2.contains("原文："));
        let d = describe_error(&CoreError::Timeout);
        assert_eq!(d, "请求超时，请稍后重试");
    }
}