//! 简聊共享核心（不依赖 Tauri）
//!
//! - [`store`]：数据目录、原子写入、跨进程文件锁、通用 config.json
//! - [`keys`]：DPAPI 加密的 API Key 存储（与桌面端共用 keys.json）
//! - [`config`]：提供商 / 自定义模型 / 角色的解析
//! - [`request`]：OpenAI 兼容 / Anthropic 两套协议的请求体构造 + 思考参数
//! - [`sse`]：UTF-8 流式解码、SSE 增量解析、非流式响应提取
//! - [`client`]：reqwest 流式 / 非流式请求，空闲超时与取消

pub mod client;
pub mod config;
pub mod keys;
pub mod request;
pub mod sse;
pub mod store;