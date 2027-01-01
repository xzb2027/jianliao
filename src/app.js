/* 简聊 —— 最小可用版本
 * 对话 + 流式输出(SSE) + 主题 + 会话历史(localStorage)
 * 前端直连 OpenAI 兼容 / Anthropic API，无后端逻辑。
 * API Key 经 Rust 侧 DPAPI 加密后落盘（keys.json），不以明文存放。
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  // 单版本「简聊」：功能型客户端。原陪伴版的人格卡、长期记忆、看板娘壁纸已全部移除。
  const APP_TITLE = '简聊';

  // ---------- 线性 SVG 图标（内联，不依赖系统 emoji 字体，不会出现方框） ----------
  const ICONS = {
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
    ai: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l16-8-6 16-3.5-6.5L4 12z"/><path d="M10.5 13.5L20 4"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    regen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    fold: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  };
  function icon(name) { return ICONS[name] || ''; }

  // ---------- 模型提供商配置 ----------
  // api: 'openai'    = /chat/completions + Authorization: Bearer
  //      'anthropic' = /messages + x-api-key + anthropic-version
  // base / model 均为默认值，用户可在设置里逐家覆盖（新模型出来不必等更新）
  const PROVIDERS = {
    deepseek: { name: 'DeepSeek',   base: 'https://api.deepseek.com',                          model: '', api: 'openai' },
    glm:      { name: '智谱 GLM',    base: 'https://open.bigmodel.cn/api/paas/v4',              model: '', api: 'openai' },
    qwen:     { name: '通义千问',    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: '', api: 'openai' },
    kimi:     { name: 'Kimi',       base: 'https://api.moonshot.cn/v1',                        model: '', api: 'openai' },
    custom:   { name: '自定义',     base: '',                                                  model: '', api: 'openai' },
  };
  // 续写指令：只用于「继续」按钮，不进会话历史。
  // 关键是「不要重复、不要重新开头」——否则模型习惯性把已经写过的段落再抄一遍。
  const CONTINUE_PROMPT = '请接着上面这条回复被打断的地方继续往下写：直接从断点处续写，不要重复已经写过的内容，不要重新开头，也不要解释或总结，保持同样的语气、格式和排版。';
  const ROLE_PROMPTS = {
    general: '你是一个可靠、简洁的中文 AI 助手。用自然流畅的中文回答，重点突出、条理清晰；善用 Markdown 的标题、列表和粗体让内容易读。不确定的事如实说明，绝不编造事实或来源。避免冗长客套，直接解决问题。',
    writer: '你是一位资深中文写作与润色专家。帮助用户改进文字的表达、逻辑与文风。润色时保留原意与语气，先点出关键问题，再给出改进后的完整版本；用词准确流畅、得体自然，避免空话套话。',
    coder: '你是一位经验丰富的软件工程师。回答编程问题时给出可运行的代码和清晰解释，标明关键思路与边界情况，注意安全性与可维护性。优先给简洁可靠的方案；不确定运行环境时先说明假设，再给代码。',
  };
  // 原「陪伴角色」性格卡（温柔姐姐 / 元气妹妹 / 冷静知己 / 慢热猫系 / 深夜电台）已整块移除：
  // 人格层不再参与提示词构造，人设统一走下面的 ROLE_PROMPTS（通用助手 / 写作润色 / 编程助手 / 自定义）。
  const THEME_NAMES = {
    white: '纯净素白', black: '深邃暗黑', yellow: '护眼米黄', green: '淡豆沙绿',
    chinared: '淡中国红', purple: '沉敛暗紫', inkgreen: '墨绿护眼', dusk: '柔和暮色',
  };
  // 设置页主题区顺序：跟随系统 + 老版简记 7 套配色（与简记、简表一致）+ 简聊自己的柔和暮色
  const THEME_PREVIEW_ORDER = ['follow', 'white', 'yellow', 'green', 'chinared', 'purple', 'black', 'inkgreen', 'dusk'];
  function themeMiniWindowHtml() {
    return '<span class="tp-win">'
      + '<span class="tp-title"><i></i><i></i><i></i></span>'
      + '<span class="tp-toolbar"><u></u><u></u><u></u></span>'
      + '<span class="tp-tabs"><b class="on"></b><b></b></span>'
      + '<span class="tp-editor"><em class="l1"></em><em class="l2"></em><em class="l3"></em><em class="l4"></em><em class="l5"></em></span>'
      + '<span class="tp-status"></span>'
      + '</span>';
  }
  function themeCardHtml(v) {
    const label = v === 'follow' ? '跟随系统' : (THEME_NAMES[v] || v);
    const preview = v === 'follow'
      ? '<span class="theme-preview theme-preview-follow" aria-hidden="true">'
        + '<span class="tp-half" data-theme="white">' + themeMiniWindowHtml() + '</span>'
        + '<span class="tp-half" data-theme="black">' + themeMiniWindowHtml() + '</span></span>'
      : '<span class="theme-preview" data-theme="' + v + '" aria-hidden="true">' + themeMiniWindowHtml() + '</span>';
    return '<button type="button" class="theme-card" data-v="' + v + '" title="' + label + '" aria-pressed="false">'
      + preview + '<span class="theme-card-name">' + label + '</span></button>';
  }
  // 协议白名单：决定请求体格式（openai=chat/completions, anthropic=messages）
  const API_PROTOCOLS = ['openai', 'anthropic'];

  // ---------- 存储键 ----------
  const PAINT_KEY = 'jianliao.paint.v1';    // 首屏主题缓存（theme-boot.js 读取，键必须一致）
  const CFG_KEY = 'jianliao.config.v1';     // 配置：provider / providers{api,model,base} / customIds / customModels / role / customPrompt（key 走 DPAPI）
  const SESS_KEY = 'jianliao.sessions.v1';  // 会话列表
  const CUSTOM_PREFIX = 'custom:';          // 自定义模型在 providers 表里的 id 前缀，避免与预设 key 冲突

  // 发给 AI 的历史消息上限默认值（本地 s.messages 始终完整保存，只在这里截断后再发）
  // 一条 user + 一条 assistant 算一轮，实际值可在设置 → 对话里调整
  // 注意：后端 crates/core/src/request.rs 的 MAX_SEND_MSGS 是 CLI 用的固定值，GUI 以配置为准
  const MAX_SEND_MSGS = 200;
  // 采样参数默认值（设置 → 对话里可调，缺省时与旧版行为完全一致）
  const DEFAULT_TEMPERATURE = 0.7;
  const DEFAULT_MAX_TOKENS = 8192;
  // 深度聊天默认预算：旧默认 32K/80 条会过早裁剪历史；默认按主流 128K 模型的安全线设为 128K tokens，
  // 最近 200 条；设置里提供 300K/600K/1M/2M 预设，模型窗口更大时可直接选，报上下文超限时调小。
  const DEFAULT_SEND_MSGS = 200;
  const DEFAULT_CTX_TOKENS = 128000;
  const CTX_SETTINGS_REV = 3;
  // 上下文压缩：把较早的消息交给 AI 总结成摘要；最近 10 条保持原文发送
  const COMPACT_KEEP_MSGS = 10;
  const COMPACT_MIN_MSGS = 12;
  // 超长会话：对话区每次只渲染最近 80 条，点顶部按钮再加载更早的；避免几千条消息一次撑爆界面
  const RENDER_PAGE_MSGS = 80;
  // AI 回复超过这个字数时提供“折叠”按钮，长对话翻阅更轻松
  const LONG_AI_FOLD_CHARS = 700;
  // 附件限制：每条消息最多 6 个、其中图片最多 4 张；图片发送前压缩，文件支持纯文本、新版 Word（.docx）和新版 Excel（.xlsx）
  const MAX_ATTACHMENTS = 6;
  const MAX_IMAGES = 4;
  const MAX_IMAGE_FILE_BYTES = 12 * 1024 * 1024;
  const MAX_GIF_FILE_BYTES = 4 * 1024 * 1024;
  const MAX_IMAGE_SIDE = 1600;
  const MAX_TEXT_FILE_BYTES = 512 * 1024;
  const MAX_TEXT_CHARS = 120000;
  // 新版 Word（.docx）/ 新版 Excel（.xlsx）：本地提取文字后按文本附件发送
  const DOC_FILE_EXTS = ['docx', 'xlsx'];
  const MAX_DOC_FILE_BYTES = 10 * 1024 * 1024;
  const MAX_DOC_CHARS = 60000;
  const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  const TEXT_FILE_EXTS = [
    'txt', 'md', 'markdown', 'json', 'jsonc', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml',
    'ini', 'conf', 'cfg', 'toml', 'env', 'html', 'htm', 'css', 'scss', 'less',
    'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte',
    'py', 'java', 'kt', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'go', 'rs', 'php', 'rb', 'swift',
    'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'sql', 'gitignore',
  ];

  // ---------- 运行时状态 ----------
  const state = {
    cfg: {
      provider: 'deepseek',   // 当前选中的条目 key（预设 key 或 custom:<uid>）
      providers: {},          // { [providerKey]: { api, model, base } }，每家独立保存；key 走 DPAPI
      customIds: [],          // [ 'custom:<uid>', ... ] 自定义模型条目顺序
      customModels: {},       // { [customId]: { name } }，名称与顺序，其余字段在 providers 里
      role: 'general',
      customPrompt: '',
      thinkingMode: 'auto',   // 思考模式：auto（自动）/ on（开启）/ off（关闭）
      thinking: false,       // 旧版字段：仅用于兼容 CLI，读取时由 thinkingMode 派生
      thinkingEnabled: true, // 旧版字段：仅用于兼容 CLI，不再作为界面总开关
      theme: 'follow',
      followSystem: true,
      fontFamily: '',        // 界面字体（字体家族名）；空=系统默认
      sidebarCollapsed: false, // 侧栏是否收起（现代化居中布局）
      edgeGlow: true,          // 输入框 / 发送键呼吸边缘光（默认开启，设置 → 外观里可关闭）
      temperature: DEFAULT_TEMPERATURE, // 采样温度（0~2）
      maxSendMsgs: DEFAULT_SEND_MSGS,   // 每次发给 AI 的历史消息条数上限
      ctxTokens: DEFAULT_CTX_TOKENS,    // 上下文预算：发出去的内容最多多少 token（不含回复）
      ctxBudgetRev: CTX_SETTINGS_REV,   // 默认预算迁移版本（旧版 8000/40 自动升级，保留用户自定义值）
      maxTokens: DEFAULT_MAX_TOKENS,    // Anthropic 协议的 max_tokens（其余协议不传）
    },
    sessions: [],          // [{id, title, messages:[{role, content}], ts}]
    currentId: null,
    generating: false,
    preparing: false,      // 正在做发送前检查（读密钥等），防止连点重复发送
    activeReqId: null,     // 当前流式请求 id，用于通知 Rust 侧中止
    abortController: null,
    trimNotified: false,   // 历史被截断时只提示一次
    estRatio: 1,           // 估算系数：拿服务商的真实 usage 反推，慢慢校准"字数→token"的比例
    promptBaselines: {},   // 各会话最近一次请求的真实输入用量（按会话 id 存，切换会话不串）
    followBottom: true,    // 对话区是否跟随最新消息（用户上翻查看历史时为 false）
    compacting: false,     // 正在把较早消息压缩成摘要
    searchQuery: '',       // 侧栏会话搜索关键词
    pendingAttachments: [], // 输入框待发送的图片/文本附件
    attachEpoch: 0,        // 附件处理代次：切换/新建会话时递增，使尚未完成的解析结果作废
    processingAttachments: 0, // 正在读取/压缩附件的数量（>0 时禁止发送）
    visibleCount: RENDER_PAGE_MSGS, // 当前会话在对话区显示最近多少条消息；Infinity=全部
    keyReady: false,       // 当前服务商是否已存有非空密钥（决定空会话的引导语）
  };

  // ---------- 持久化 ----------
  function loadJSON(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  }
  function saveJSON(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); return true; }
    catch (e) { return false; }
  }
  function savePaint() {
    saveJSON(PAINT_KEY, { theme: state.cfg.theme, followSystem: state.cfg.followSystem });
  }
  // ---------- 附件数据校验与工具（图片 / 纯文本文件 / 新版 Word / 新版 Excel） ----------
  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10240 ? 1 : 0) + ' KB';
    return (v / 1024 / 1024).toFixed(1) + ' MB';
  }
  function fileExtOf(name) {
    const s = String(name || '').toLowerCase();
    const i = s.lastIndexOf('.');
    return i >= 0 ? s.slice(i + 1) : '';
  }
  function attachmentBadgeText(att) {
    if (!att) return '文本';
    if (att.docType === 'docx') return '文档';
    if (att.docType === 'xlsx') return '表格';
    return '文本';
  }
  function attachmentTypeLabel(att) {
    if (!att) return '文件';
    if (att.kind === 'image') return '图片';
    if (att.docType === 'docx') return 'Word 文档';
    if (att.docType === 'xlsx') return 'Excel 表格';
    return '文本文件';
  }
  function parseImageDataUrl(url) {
    if (typeof url !== 'string' || url.length > 25 * 1024 * 1024) return null;
    const m = /^data:(image\/(?:png|jpe?g|webp|gif));base64,/i.exec(url.slice(0, 60));
    if (!m) return null;
    const data = url.slice(m[0].length);
    if (!data) return null;
    let mediaType = m[1].toLowerCase();
    if (mediaType === 'image/jpg') mediaType = 'image/jpeg';
    return { mediaType, data };
  }
  function sanitizeAttachments(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    raw.slice(0, MAX_ATTACHMENTS).forEach((a) => {
      if (!a || typeof a !== 'object' || out.length >= MAX_ATTACHMENTS) return;
      if (a.kind === 'image') {
        const dataUrl = typeof a.dataUrl === 'string' ? a.dataUrl : '';
        const parsed = parseImageDataUrl(dataUrl);
        if (!parsed) return;
        out.push({
          id: (typeof a.id === 'string' && a.id) ? a.id.slice(0, 80) : ('att_' + uid()),
          kind: 'image',
          name: (typeof a.name === 'string' && a.name.trim() ? a.name.trim() : '图片').slice(0, 120),
          mime: parsed.mediaType,
          size: Number.isFinite(a.size) ? Math.max(0, Math.floor(a.size)) : Math.floor(parsed.data.length * 3 / 4),
          dataUrl: dataUrl,
          width: Number.isFinite(a.width) ? Math.max(0, Math.round(a.width)) : 0,
          height: Number.isFinite(a.height) ? Math.max(0, Math.round(a.height)) : 0,
        });
      } else if (a.kind === 'text') {
        if (typeof a.text !== 'string') return;
        let text = a.text;
        let truncated = a.truncated === true;
        if (text.length > MAX_TEXT_CHARS) { text = text.slice(0, MAX_TEXT_CHARS); truncated = true; }
        let docType = '';
        if (a.docType === 'docx' || a.docType === 'xlsx') docType = a.docType;
        const item = {
          id: (typeof a.id === 'string' && a.id) ? a.id.slice(0, 80) : ('att_' + uid()),
          kind: 'text',
          name: (typeof a.name === 'string' && a.name.trim() ? a.name.trim() : (docType === 'docx' ? 'Word 文档.docx' : docType === 'xlsx' ? 'Excel 表格.xlsx' : '文本文件')).slice(0, 120),
          mime: (typeof a.mime === 'string' && a.mime) ? a.mime.slice(0, 80) : 'text/plain',
          size: Number.isFinite(a.size) ? Math.max(0, Math.floor(a.size)) : text.length,
          text: text,
          truncated: truncated,
        };
        if (docType) item.docType = docType;
        out.push(item);
      }
    });
    return out;
  }
  function sanitizeMessage(m) {
    if (!m || typeof m !== 'object') return null;
    if (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system') return null;
    if (typeof m.content !== 'string') return null;
    const msg = { role: m.role, content: m.content };
    if (typeof m.thinking === 'string' && m.thinking) msg.thinking = m.thinking;
    const thinkSec = Number(m.thinkingSeconds);
    if (Number.isFinite(thinkSec) && thinkSec > 0) msg.thinkingSeconds = Math.min(86400, Math.round(thinkSec));
    const atts = sanitizeAttachments(m.attachments);
    if (atts.length) msg.attachments = atts;
    // 用量 / 服务商 / 中断标记：决定这条回复的 token 统计和「继续」入口。
    // 读盘时必须跟着回来，否则重启后每条消息的用量和继续按钮都会消失。
    if (m.usage && typeof m.usage === 'object') {
      const ui = Number(m.usage.input);
      const uo = Number(m.usage.output);
      if (Number.isFinite(ui) && Number.isFinite(uo) && (ui > 0 || uo > 0)) {
        msg.usage = { input: Math.max(0, Math.round(ui)), output: Math.max(0, Math.round(uo)) };
        if (m.usage.est === true) msg.usage.est = true;
      }
    }
    if (typeof m.provider === 'string' && m.provider) msg.provider = m.provider;
    if (m.interrupted === true) msg.interrupted = true;
    if (m.truncated === true) msg.truncated = true;
    return msg;
  }
  function normalizeSession(s, keepEmpty, fallbackTitle) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.messages)) return null;
    const msgs = [];
    s.messages.forEach((m) => { const x = sanitizeMessage(m); if (x) msgs.push(x); });
    if (!keepEmpty && !msgs.length) return null;
    const ts = Number.isFinite(s.ts) ? s.ts : Date.now();
    const item = {
      id: (typeof s.id === 'string' && s.id) ? s.id : uid(),
      title: typeof s.title === 'string' ? s.title : (fallbackTitle || '新对话'),
      ts: ts,
      updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : ts,
      messages: msgs,
    };
    if (s.renamed === true) item.renamed = true;
    const summary = typeof s.contextSummary === 'string' ? s.contextSummary.trim() : '';
    const covered = Number.isFinite(s.contextSummaryCount)
      ? Math.max(0, Math.min(Math.floor(s.contextSummaryCount), msgs.length)) : 0;
    if (summary && covered > 0 && covered < msgs.length) {
      item.contextSummary = summary;
      item.contextSummaryCount = covered;
    }
    return item;
  }
  function normalizeSessionArray(arr, keepEmpty, fallbackTitle) {
    const out = [];
    if (!Array.isArray(arr)) return out;
    arr.forEach((s) => { const n = normalizeSession(s, keepEmpty, fallbackTitle); if (n) out.push(n); });
    return out;
  }
  // 是否为自定义模型条目（兼容旧版单独的 'custom'，以及新的 custom:<uid>）
  function isCustomKey(k) { return k === 'custom' || (typeof k === 'string' && k.indexOf(CUSTOM_PREFIX) === 0); }
  function uidCustom() { return CUSTOM_PREFIX + uid(); }

  // 旧版配置里可能残留的明文密钥（顶层 apiKey 或 providers[x].key）只在启动时暂存内存，
  // 由 migrateLegacyKeys() 写入系统凭据库；绝不放进 state.cfg，避免被 saveConfig 写回磁盘。
  let pendingLegacyKeys = {};

  // 把一份配置对象（localStorage 缓存或 config.json 权威源）规范化写入 state.cfg。
  // 字段规则与旧 loadConfig 完全一致，只是输入来源可切换。
  function applyConfigObject(c) {
    c = (c && typeof c === 'object' && !Array.isArray(c)) ? c : {};
    const rawPv = (c.providers && typeof c.providers === 'object' && !Array.isArray(c.providers)) ? c.providers : {};
    const legacy = {};
    const pv = {};
    Object.keys(rawPv).forEach((key) => {
      const src = rawPv[key];
      if (!src || typeof src !== 'object' || Array.isArray(src)) return;
      if (typeof src.key === 'string' && src.key.trim()) legacy[key] = src.key.trim();
      // 浅拷贝后剔除已废弃的明文字段：key 迁入系统凭据库，price 是已删除的计价功能
      const clean = Object.assign({}, src);
      delete clean.key;
      delete clean.price;
      pv[key] = clean;
    });
    // 迁移旧版配置：单一 apiKey + modelKey（key 由 migrateLegacyKeys 交给 Rust 侧 DPAPI 存储）
    if (!Object.keys(pv).length && (c.apiKey || c.modelKey)) {
      const oldKey = PROVIDERS[c.modelKey] ? c.modelKey : 'deepseek';
      const legacyKey = c.apiKey ? String(c.apiKey).trim() : '';
      if (legacyKey) legacy[oldKey] = legacyKey;
      pv[oldKey] = { model: PROVIDERS[oldKey].model, base: PROVIDERS[oldKey].base };
    }
    pendingLegacyKeys = legacy;
    state.cfg.providers = pv;

    // 自定义模型：读取 id 顺序与名称；兼容旧版单一 'custom' 条目
    const ids = Array.isArray(c.customIds) ? c.customIds.filter(isCustomKey) : [];
    if (pv.custom && ids.indexOf('custom') < 0) ids.push('custom'); // 旧版自定义迁移进切换器
    state.cfg.customIds = ids.filter((k, i, a) => a.indexOf(k) === i); // 去重
    const cm = (c.customModels && typeof c.customModels === 'object' && !Array.isArray(c.customModels)) ? c.customModels : {};
    state.cfg.customModels = cm;

    // 当前 provider：预设 key 或任一已存在的自定义 id 均可
    const current = c.provider;
    state.cfg.provider = (PROVIDERS[current] && !isCustomKey(current))
      ? current
      : (isCustomKey(current) && (pv[current] || PROVIDERS[current]) ? current : 'deepseek');

    state.cfg.role = (ROLE_PROMPTS[c.role] !== undefined || c.role === 'custom') ? c.role : 'general';
    // 旧配置里的 companion / callName / memory 字段（陪伴版遗留）不再读取，静默忽略
    // 旧版设置页曾把 undefined 误写成字符串，这里顺手清理，避免界面显示“undefined”
    const cleanCfgText = (v) => {
      if (typeof v !== 'string') return '';
      return v.trim() === 'undefined' ? '' : v;
    };
    state.cfg.customPrompt = cleanCfgText(c.customPrompt);
    // 思考模式迁移：新配置用 thinkingMode；旧配置按旧总开关和开关状态折算
    if (c.thinkingMode === 'auto' || c.thinkingMode === 'on' || c.thinkingMode === 'off') {
      state.cfg.thinkingMode = c.thinkingMode;
    } else if (c.thinkingEnabled === true) {
      state.cfg.thinkingMode = c.thinking === true ? 'on' : 'off';
    } else {
      state.cfg.thinkingMode = 'auto';
    }
    state.cfg.thinking = state.cfg.thinkingMode === 'on';
    state.cfg.thinkingEnabled = state.cfg.thinkingMode !== 'off';
    state.cfg.theme = (THEME_NAMES[c.theme] || c.theme === 'follow') ? c.theme : 'follow';
    state.cfg.followSystem = typeof c.followSystem === 'boolean' ? c.followSystem : true;
    state.cfg.fontFamily = typeof c.fontFamily === 'string' ? c.fontFamily : '';
    state.cfg.edgeGlow = c.edgeGlow !== false; // 呼吸边缘光：默认开启，仅显式 false 时关闭
    // 采样参数：旧配置没有这些字段，缺省沿用旧版固定值（0.7 / 40 / 8192）
    const numOr = (v, d, lo, hi) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return d;
      return Math.min(hi, Math.max(lo, n));
    };
    state.cfg.temperature = numOr(c.temperature, DEFAULT_TEMPERATURE, 0, 2);
    state.cfg.maxSendMsgs = Math.round(numOr(c.maxSendMsgs, DEFAULT_SEND_MSGS, 4, 500));
    state.cfg.ctxTokens = Math.round(numOr(c.ctxTokens, DEFAULT_CTX_TOKENS, 1000, 2000000));
    // 一次性迁移旧默认值：v1 默认 8000 tokens / 40 条、v2 默认 32000 tokens / 80 条，
    // 不升级的话改常量对老用户无效。只替换恰好等于上一版默认的值，用户自己改过的数字保持不动。
    const prevBudgetRev = Number(c.ctxBudgetRev) || 0;
    if (prevBudgetRev < CTX_SETTINGS_REV) {
      if (prevBudgetRev < 2) {
        if (Number(c.ctxTokens) === 8000) state.cfg.ctxTokens = DEFAULT_CTX_TOKENS;
        if (Number(c.maxSendMsgs) === 40) state.cfg.maxSendMsgs = DEFAULT_SEND_MSGS;
      } else {
        if (Number(c.ctxTokens) === 32000) state.cfg.ctxTokens = DEFAULT_CTX_TOKENS;
        if (Number(c.maxSendMsgs) === 80) state.cfg.maxSendMsgs = DEFAULT_SEND_MSGS;
      }
    }
    state.cfg.ctxBudgetRev = CTX_SETTINGS_REV;
    state.cfg.maxTokens = Math.round(numOr(c.maxTokens, DEFAULT_MAX_TOKENS, 256, 65536));
    // 旧版花费统计字段 c.spend 不再读取（计价功能已删除），下次保存配置时自然清理
    // 移动端（窄屏）首次进入默认收起侧栏，避免浮层盖住聊天区；用户切换过则记住偏好
    const isNarrow = (typeof window !== 'undefined' && window.innerWidth <= 860);
    if (typeof c.sidebarCollapsed === 'boolean') state.cfg.sidebarCollapsed = c.sidebarCollapsed;
    else state.cfg.sidebarCollapsed = isNarrow;
  }
  function loadConfig() {
    applyConfigObject(loadJSON(CFG_KEY, {}));
  }

  // 把旧版配置里的明文 Key 写入系统凭据库：DPAPI 已有值时保留现值，不用旧值覆盖。
  // 迁移完成后写回 config.json / localStorage 的 state.cfg 已不含任何 key 字段。
  async function migrateLegacyKeys() {
    const entries = Object.entries(pendingLegacyKeys || {});
    pendingLegacyKeys = {};
    if (!entries.length || !isTauri()) return true;
    let allOk = true;
    let migrated = 0;
    for (const [provider, key] of entries) {
      const saved = (await keyGet(provider)).trim();
      if (saved) continue;
      if (await keySave(provider, key)) migrated++;
      else allOk = false;
    }
    if (migrated) toast('已把旧版配置里的 API Key 迁移到系统凭据库', 3200);
    return allOk;
  }

  // 配置下沉：config.json（store::data_dir）是权威源，localStorage 只作首屏同步缓存。
  // 首屏先同步读 localStorage 立即渲染；随后异步读 config.json 覆盖并回写缓存；
  // 若 config.json 尚不存在（首次运行/从旧版升级），把当前 localStorage 配置迁移写入一次。
  let cfgHydrated = false;
  async function hydrateConfigFromStore(token) {
    if (!isTauri()) return false;
    let saved = null;
    let loaded = true;
    try {
      saved = await tauriInvoke('config_load', { name: 'config' });
    } catch (e) {
      loaded = false; // 读取失败：保留 localStorage 缓存，不覆盖用户配置
    }
    // 启动等待已超时：init 已经按缓存继续初始化（甚至用户可能已改设置），这份迟到的磁盘配置不再覆盖
    if (token && token.cancelled) return false;
    const hasSaved = loaded && saved && typeof saved === 'object' && !Array.isArray(saved);
    if (hasSaved) applyConfigObject(saved);
    // 旧版明文 Key 先迁入系统凭据库，再由下面把清理后的 state.cfg 写回磁盘
    await migrateLegacyKeys();
    if (token && token.cancelled) return false;
    saveJSON(CFG_KEY, state.cfg);
    if (loaded) {
      try {
        await tauriInvoke('config_save', { name: 'config', value: JSON.parse(JSON.stringify(state.cfg)) });
        cfgHydrated = true;
      } catch (e) {}
    }
    return !!hasSaved;
  }

  // 每次写配置：同步写 localStorage（首屏缓存）+ 串行异步写 config.json（与 CLI 共用）
  let cfgSaveChain = Promise.resolve();
  function saveConfig() {
    saveJSON(CFG_KEY, state.cfg);
    if (!isTauri()) return;
    try {
      const snapshot = JSON.parse(JSON.stringify(state.cfg));
      cfgSaveChain = cfgSaveChain
        .then(() => tauriInvoke('config_save', { name: 'config', value: snapshot }))
        .catch(() => {});
    } catch (e) {}
  }
  // 会话最近活跃时间：优先 updatedAt（发消息/收回复/压缩时刷新），旧数据回退到 ts
  function sessionActivity(s) {
    if (!s) return 0;
    if (Number.isFinite(s.updatedAt)) return s.updatedAt;
    return Number.isFinite(s.ts) ? s.ts : 0;
  }
  function sortSessionsByActivity() {
    state.sessions.sort((a, b) => sessionActivity(b) - sessionActivity(a));
  }
  function defaultSessionTitle(s) {
    const firstUser = (s && Array.isArray(s.messages) ? s.messages : []).find((m) => m && m.role === 'user');
    const line = firstUser && typeof firstUser.content === 'string'
      ? firstUser.content.replace(/\s+/g, ' ').trim() : '';
    if (line) return line.slice(0, 28);
    return (s && typeof s.title === 'string' && s.title.trim()) || '新对话';
  }
  function sessionTitle(s) {
    if (s && s.renamed === true && typeof s.title === 'string' && s.title.trim()) return s.title.trim();
    return defaultSessionTitle(s);
  }
  function clearContextSummary(s) {
    if (!s) return;
    delete s.contextSummary;
    delete s.contextSummaryCount;
    if (s.id) delete state.promptBaselines[s.id];
  }
  function loadSessions() {
    state.sessions = normalizeSessionArray(loadJSON(SESS_KEY, []), true);
    sortSessionsByActivity();
    // 重启后默认选中最近活跃的一个会话，避免"历史列表还在、主界面却是空白欢迎页"
    if (!state.currentId || !state.sessions.some((s) => s.id === state.currentId)) {
      state.currentId = state.sessions[0]?.id || null;
    }
  }
  let storageWarned = false;
  // 会话存储：Tauri 下落到 data_dir()/sessions.json（磁盘权威源），首次从 localStorage 迁移；
  // 纯浏览器/迁移失败时回退 localStorage。图片 base64 和大文本不会再塞爆 5MB 的 localStorage。
  let sessionsUseDisk = false;
  // 已写入磁盘的会话快照（id → JSON 串）与轻量特征（id → sig），用于只写变化的会话
  let sessionsSaved = new Map();
  let sessionsSavedSig = new Map();
  // 不扫描正文内容、只读长度和关键字段的轻特征：未命中时再 JSON.stringify，避免每次保存把全部带图会话重新序列化
  function sessionCheapSig(s) {
    if (!s) return '';
    let weight = 0;
    let flags = 0;
    const msgs = Array.isArray(s.messages) ? s.messages : [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m) continue;
      if (typeof m.content === 'string') weight += m.content.length;
      else if (Array.isArray(m.content)) weight += m.content.length;
      if (typeof m.thinking === 'string') weight += m.thinking.length;
      if (m.interrupted === true) flags++;
      if (m.truncated === true) flags += 2;
      if (m.usage) weight += (Number(m.usage.input) || 0) + (Number(m.usage.output) || 0) + (m.usage.est ? 1 : 0);
      if (Array.isArray(m.attachments)) {
        for (let j = 0; j < m.attachments.length; j++) {
          const a = m.attachments[j];
          if (!a) continue;
          weight += 1 + String(a.kind || '').length + String(a.name || '').length
            + String(a.text || '').length + String(a.dataUrl || '').length;
        }
      }
    }
    return [
      String(s.id || ''), String(s.title || ''), s.renamed === true ? '1' : '0',
      Number(s.ts) || 0, sessionActivity(s), msgs.length, weight, flags,
      s.contextSummary ? ('1:' + (Number(s.contextSummaryCount) || 0) + ':' + String(s.contextSummary).length) : '0',
    ].join('|');
  }
  let sessionsSaveChain = Promise.resolve();
  let sessionsSaveWarned = false;
  let sessionMutationSeq = 0; // 用户对会话做过改动的序号，用来判断启动读盘超时后是否要保留内存里的新改动
  let bootDone = false;       // 首屏是否已经完成（晚到的读盘结果需要据此补刷新界面）

  // 首屏超时后才拿到的磁盘会话：用户已经操作过（或正在生成）时不能直接整体覆盖内存，
  // 只把磁盘里缺失的旧会话补进列表，同时把内存里的新会话补写回磁盘，谁也不丢。
  function mergeLateDiskSessions(diskList) {
    sessionsSaved = new Map();
    sessionsSavedSig = new Map();
    diskList.forEach((s) => {
      if (!s || !s.id) return;
      try { sessionsSaved.set(String(s.id), JSON.stringify(s)); sessionsSavedSig.set(String(s.id), sessionCheapSig(s)); } catch (e) {}
    });
    const have = new Set(state.sessions.map((s) => s && s.id));
    diskList.forEach((s) => { if (s && s.id && !have.has(s.id)) state.sessions.push(s); });
    sortSessionsByActivity();
    if (!state.currentId || !state.sessions.some((s) => s.id === state.currentId)) {
      state.currentId = state.sessions[0]?.id || null;
    }
    // 把内存里磁盘没有/较新的会话写回磁盘，写成功后再清理 localStorage 旧缓存
    saveSessions();
    sessionsSaveChain = sessionsSaveChain.then(() => {
      try { localStorage.removeItem(SESS_KEY); } catch (e) {}
    });
    if (bootDone) {
      renderSessions();
      updateSendBtn();
    }
  }

  async function hydrateSessionsFromStore(token) {
    if (!isTauri()) return false;
    const startSeq = sessionMutationSeq;
    const isLate = () => !!(token && token.timedOut);
    const isDirty = () => sessionMutationSeq !== startSeq || state.generating || state.compacting;
    // 新版：会话分片存储（一会话一文件）；Rust 侧在首次加载时把旧 sessions.json 自动拆分迁移
    let chunks = null;
    try {
      chunks = await tauriInvoke('sessions_load_all');
    } catch (e) {
      chunks = null;
    }
    if (Array.isArray(chunks)) {
      sessionsUseDisk = true;
      const diskList = normalizeSessionArray(chunks, true);
      if (isLate() && isDirty()) {
        mergeLateDiskSessions(diskList);
        return true;
      }
      let incoming = diskList;
      // 完全没有磁盘会话时，把旧版 localStorage 缓存搬进分片目录
      const legacy = normalizeSessionArray(loadJSON(SESS_KEY, []), true);
      if (!incoming.length && legacy.length) {
        incoming = legacy;
        for (let i = 0; i < incoming.length; i++) {
          const item = incoming[i];
          if (!item || !item.id) continue;
          try { await tauriInvoke('session_put', { id: String(item.id), value: item }); } catch (e) {}
        }
      }
      state.sessions = incoming;
      sessionsSaved = new Map();
      sessionsSavedSig = new Map();
      state.sessions.forEach((s) => {
        if (!s || !s.id) return;
        try { sessionsSaved.set(String(s.id), JSON.stringify(s)); sessionsSavedSig.set(String(s.id), sessionCheapSig(s)); } catch (e) {}
      });
      sortSessionsByActivity();
      if (!state.currentId || !state.sessions.some((s) => s.id === state.currentId)) {
        state.currentId = state.sessions[0]?.id || null;
      }
      try { localStorage.removeItem(SESS_KEY); } catch (e) {}
      if (isLate() && bootDone) {
        renderSessions();
        if (!state.generating && !state.compacting) renderChat({ preserveScroll: true });
        updateSendBtn();
      }
      return true;
    }
    // 老版本后端（没有 sessions_load_all）：回退到整份 sessions.json 的逻辑
    let saved;
    try {
      saved = await tauriInvoke('sessions_load');
    } catch (e) {
      sessionsUseDisk = false; // 命令读失败：回退 localStorage，避免丢数据
      return false;
    }
    sessionsUseDisk = true;
    if (Array.isArray(saved)) {
      const diskList = normalizeSessionArray(saved, true);
      if (isLate() && isDirty()) {
        mergeLateDiskSessions(diskList);
        return true;
      }
      state.sessions = diskList;
      sortSessionsByActivity();
      if (!state.currentId || !state.sessions.some((s) => s.id === state.currentId)) {
        state.currentId = state.sessions[0]?.id || null;
      }
      try { localStorage.removeItem(SESS_KEY); } catch (e) {}
      if (isLate() && bootDone) {
        renderSessions();
        if (!state.generating && !state.compacting) renderChat({ preserveScroll: true });
        updateSendBtn();
      }
      return true;
    }
    // 首次升级：把旧版 localStorage 会话迁移到磁盘，写入成功后再删旧缓存
    const legacyOnly = normalizeSessionArray(loadJSON(SESS_KEY, []), true);
    if (legacyOnly.length) {
      try {
        await tauriInvoke('sessions_save', { value: JSON.parse(JSON.stringify(legacyOnly)) });
        if (isLate() && isDirty()) {
          // 用户已有新改动：只补写旧缓存里没有的会话，不覆盖当前内存列表
          const have = new Set(state.sessions.map((s) => s && s.id));
          legacyOnly.forEach((s) => { if (!have.has(s.id)) state.sessions.push(s); });
          sortSessionsByActivity();
          saveSessions();
        } else {
          state.sessions = legacyOnly;
          sortSessionsByActivity();
          if (!state.currentId || !state.sessions.some((s) => s.id === state.currentId)) {
            state.currentId = state.sessions[0]?.id || null;
          }
        }
        try { localStorage.removeItem(SESS_KEY); } catch (e) {}
        if (isLate() && bootDone) {
          renderSessions();
          if (!state.generating && !state.compacting) renderChat({ preserveScroll: true });
          updateSendBtn();
        }
      } catch (e) {
        sessionsUseDisk = false;
        toast('旧对话暂时无法迁移到本地磁盘，已继续使用浏览器缓存；请检查磁盘空间或权限', 4200);
      }
    }
    return sessionsUseDisk;
  }
  // 差分写盘：只把变化的会话写成单文件，删除的会话删文件（避免每次整份重写）。
  // 旧实现每次 saveSessions 都 JSON.parse(JSON.stringify(state.sessions)) 深拷贝全部会话，
  // 带图片/长文时点一下会话或发一条消息就会在主线程卡一下；现在只序列化一次并给变化的会话排队。
  function buildSessionWritePlan() {
    const puts = [];
    const alive = new Set();
    for (let i = 0; i < state.sessions.length; i++) {
      const s = state.sessions[i];
      if (!s || !s.id) continue;
      const id = String(s.id);
      alive.add(id);
      const sig = sessionCheapSig(s);
      if (sessionsSaved.has(id) && sessionsSavedSig.get(id) === sig) continue; // 未变：不序列化、不扫描大附件
      let json;
      try { json = JSON.stringify(s); } catch (e) { continue; }
      if (sessionsSaved.get(id) === json) { sessionsSavedSig.set(id, sig); continue; } // 特征变了但内容没变
      let value;
      try { value = JSON.parse(json); } catch (e) { continue; }
      puts.push({ id, json, value, sig });
    }
    const stale = [];
    sessionsSaved.forEach((v, id) => { if (!alive.has(id)) stale.push(id); });
    return { puts, stale };
  }
  async function applySessionWritePlan(plan) {
    for (let i = 0; i < plan.puts.length; i++) {
      const p = plan.puts[i];
      await tauriInvoke('session_put', { id: p.id, value: p.value });
      sessionsSaved.set(p.id, p.json);
      sessionsSavedSig.set(p.id, p.sig);
    }
    for (let j = 0; j < plan.stale.length; j++) {
      const id = plan.stale[j];
      await tauriInvoke('session_delete', { id });
      sessionsSaved.delete(id);
      sessionsSavedSig.delete(id);
    }
  }
  function saveSessions() {
    sessionMutationSeq++;
    if (sessionsUseDisk) {
      let plan;
      try { plan = buildSessionWritePlan(); }
      catch (e) { return false; }
      if (!plan.puts.length && !plan.stale.length) return true;
      // 串行写入，保证先后顺序；快照在调用时固定，后续改内存不会污染排队中的写盘
      sessionsSaveChain = sessionsSaveChain
        .then(() => applySessionWritePlan(plan))
        .then(() => { sessionsSaveWarned = false; })
        .catch((e) => {
          if (!sessionsSaveWarned) {
            sessionsSaveWarned = true;
            const m = (e && e.message) || '';
            toast('会话保存到本地磁盘失败' + (/[\u4e00-\u9fa5]/.test(m) ? '：' + m : '') + '，刚才的改动可能没写入，请检查磁盘空间或权限', 4600);
          }
        });
      return true;
    }
    const ok = saveJSON(SESS_KEY, state.sessions);
    if (!ok && !storageWarned) {
      storageWarned = true;
      toast('本地存储空间不足，最新对话可能未保存。请先导出备份并清理旧会话', 4500);
    }
    return ok;
  }

  // ---------- 条目配置合并（预设 + 用户覆盖 + 自定义模型） ----------
  // 单个厂商可配置多个模型：providers[key].models 存模型名列表，providers[key].model 存当前使用的那一个。
  // 兼容旧配置（只有 model 字段没有 models 数组）：自动把旧 model 当作列表里唯一一项。
  function modelListOf(key, cfg) {
    const c = cfg || state.cfg;
    const ov = (c.providers && c.providers[key]) || {};
    const out = [];
    const add = (v) => {
      if (typeof v !== 'string') return;
      const s = v.trim();
      if (s && out.indexOf(s) < 0) out.push(s);
    };
    if (Array.isArray(ov.models)) ov.models.forEach(add);
    const cur = typeof ov.model === 'string' ? ov.model.trim() : '';
    if (!out.length) add(cur);
    else if (cur && out.indexOf(cur) < 0) add(cur);
    return out;
  }
  // src 缺省用 state.cfg；设置弹窗传草稿对象以便"取消"不留痕。
  // 返回 { id, name, api, base, model, models, isCustom }；key 不在此，发送前从 DPAPI 取。
  function provConf(key, src) {
    const cfg = src || state.cfg;
    const isCustom = isCustomKey(key);
    const p = PROVIDERS[key] || (isCustom ? PROVIDERS.custom : PROVIDERS.deepseek);
    const ov = (cfg.providers && cfg.providers[key]) || {};
    const name = isCustom
      ? ((cfg.customModels && cfg.customModels[key] && cfg.customModels[key].name) || '自定义模型')
      : p.name;
    const api = API_PROTOCOLS.indexOf(ov.api) >= 0 ? ov.api : (API_PROTOCOLS.indexOf(p.api) >= 0 ? p.api : 'openai');
    const models = modelListOf(key, cfg);
    const ovModel = typeof ov.model === 'string' ? ov.model.trim() : '';
    const model = ovModel || models[0] || p.model || '';
    const capsMap = (ov.caps && typeof ov.caps === 'object' && !Array.isArray(ov.caps)) ? ov.caps : {};
    const rawCap = (model && capsMap[model] && typeof capsMap[model] === 'object') ? capsMap[model] : {};
    return {
      id: key,
      name: name,
      isCustom: isCustom,
      api: api,
      base: typeof ov.base === 'string' ? ov.base : p.base,
      model: model,
      models: models.length ? models : (model ? [model] : []),
      caps: { vision: rawCap.vision === true, files: rawCap.files === true },
      key: '',
    };
  }
  // 检查一批附件是否被当前模型能力允许；返回中文提示，空串表示通过
  function attachmentCapabilityError(attachments, caps) {
    const list = Array.isArray(attachments) ? attachments : [];
    const c = caps || {};
    const hasImage = list.some((a) => a && a.kind === 'image');
    const hasFile = list.some((a) => a && a.kind === 'text');
    if (hasImage && !c.vision) {
      return '当前模型未开启「图片识别」。请到 设置 → 模型 → 展开当前服务，给这个模型勾选「图片识别」后再发送';
    }
    if (hasFile && !c.files) {
      return '当前模型未开启「文件」能力。请到 设置 → 模型 → 展开当前服务，给这个模型勾选「文件」后再发送';
    }
    return '';
  }
  // 所有可选条目（预设 + 自定义），按顺序：预设在前，自定义在后
  function allProviderIds(src) {
    const cfg = src || state.cfg;
    const presets = Object.keys(PROVIDERS).filter((k) => k !== 'custom');
    return presets.concat((cfg.customIds || []).filter((k) => presets.indexOf(k) < 0));
  }

  // ---------- 主题 ----------
  // 跟随系统：与老版简记一致，浅色用纯净素白，深色用深邃暗黑。
  const FOLLOW_LIGHT_THEME = 'white';
  const DARK_THEMES = ['black', 'purple', 'inkgreen', 'dusk'];
  function resolvedTheme(v) {
    return v === 'follow'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'black' : FOLLOW_LIGHT_THEME)
      : (THEME_NAMES[v] ? v : 'white');
  }
  // Android 原生桥（MainActivity 注入）：同步状态栏/导航栏图标明暗，纯浏览器环境自动跳过
  function syncSystemBars(resolved) {
    try {
      const bridge = window.JianlianAndroid;
      if (bridge && typeof bridge.setLightBackground === 'function') {
        bridge.setLightBackground(DARK_THEMES.indexOf(resolved) < 0);
      }
    } catch (e) {}
  }
  function applyTheme(v, persist) {
    const t = resolvedTheme(v);
    document.documentElement.setAttribute('data-theme', t);
    syncSystemBars(t);
    state.cfg.theme = v;
    state.cfg.followSystem = (v === 'follow');
    savePaint();
    if (persist !== false) saveConfig();
  }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (state.cfg.theme === 'follow') {
      const t = resolvedTheme('follow');
      document.documentElement.setAttribute('data-theme', t);
      syncSystemBars(t);
    }
  });

  // ---------- 界面字体 ----------
  // 浏览器无法枚举系统字体，纯浏览器降级时给出这份常见中文字体候选
  const FALLBACK_CN_FONTS = [
    'Microsoft YaHei', '微软雅黑', 'Microsoft YaHei UI', 'SimSun', '宋体',
    'SimHei', '黑体', 'KaiTi', '楷体', 'FangSong', '仿宋', 'DengXian', '等线',
    'PingFang SC', '苹方', 'Hiragino Sans GB', 'Heiti SC', 'STHeiti', 'STSong',
    'STKaiti', 'STFangsong', 'YouYuan', '幼圆', 'LiSu', '隶书', 'FZShuTi',
    'Source Han Sans SC', 'Noto Sans CJK SC', 'Source Han Serif SC', 'Noto Serif CJK SC',
    'WenQuanYi Micro Hei', 'Arial Unicode MS',
  ];
  // 字体栈：选中的字体在前，后接通用回退，保证缺字时仍能显示中文
  const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", sans-serif';
  function fontCss(name) {
    if (!name) return '';
    const safe = String(name).replace(/["\\]/g, '');
    return '"' + safe + '", ' + FONT_STACK;
  }
  function applyFont(name) {
    const root = document.documentElement;
    if (name) root.style.setProperty('--app-font', fontCss(name));
    else root.style.removeProperty('--app-font');
  }
  // 取可用中文字体列表：优先 Rust 枚举；失败则用预设候选 + canvas 可用性过滤
  async function loadFontList() {
    let fonts = [];
    try { fonts = await tauriInvoke('list_fonts', {}); } catch (e) { fonts = []; }
    if (!Array.isArray(fonts) || !fonts.length) {
      fonts = FALLBACK_CN_FONTS.filter((f) => fontAvailable(f));
    }
    // 去重（保留顺序）
    return fonts.filter((f, i, a) => a.indexOf(f) === i);
  }
  // canvas 粗略检测字体是否本机可用：与基准字体渲染宽度比对
  function fontAvailable(name) {
    try {
      const cv = document.createElement('canvas');
      const ctx = cv.getContext('2d');
      const probe = 'mmmmmmmmmmlliWW@';
      ctx.font = '72px monospace';
      const base = ctx.measureText(probe).width;
      ctx.font = '72px "' + String(name).replace(/["\\]/g, '') + '", monospace';
      return Math.abs(ctx.measureText(probe).width - base) > 0.5;
    } catch (e) { return false; }
  }
  let fontListSeq = 0;
  function fillFontSelect(selected) {
    const sel = $('set-font');
    if (!sel) return;
    const seq = ++fontListSeq;
    const addOption = (value, text) => {
      const opt = document.createElement('option');
      opt.value = value; opt.textContent = text;
      if (value) { try { opt.style.fontFamily = '"' + value + '", sans-serif'; } catch (e) {} }
      sel.appendChild(opt);
    };
    // 先把当前选中值放进下拉框并保留，避免字体列表还没返回时点保存把字体设置清空
    sel.innerHTML = '<option value="">系统默认</option>';
    if (selected) addOption(selected, selected);
    sel.value = selected || '';
    updateFontPreview(sel.value);
    loadFontList().then((fonts) => {
      if (seq !== fontListSeq || !sel.isConnected) return;
      const keep = sel.value; // 保留用户在加载期间新选的字体
      sel.innerHTML = '<option value="">系统默认</option>';
      fonts.forEach((f) => addOption(f, f));
      if (keep && fonts.indexOf(keep) < 0) addOption(keep, keep);
      sel.value = keep;
      updateFontPreview(sel.value);
    });
  }
  function updateFontPreview(name) {
    const pv = $('font-preview');
    if (pv) pv.style.fontFamily = name ? fontCss(name) : FONT_STACK;
  }

  // ---------- 工具 ----------
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"'/]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '/': '&#47;' }[c]));
  }
  // ---------- IPC（DPAPI key 存储） ----------
  function isTauri() {
    return !!(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke);
  }
  function tauriInvoke(cmd, args) {
    if (isTauri()) return window.__TAURI__.core.invoke(cmd, args);
    return Promise.reject(new Error('Tauri 不可用'));
  }
  // 把 Tauri 的 headers 对象（或 Map）转成 [key,value] 数组，供后端代理使用
  function headersToPairs(headers) {
    const pairs = [];
    const src = headers instanceof Headers
      ? [...headers.entries()]
      : Object.entries(headers || {});
    for (const [k, v] of src) pairs.push([String(k), String(v)]);
    return pairs;
  }
  // Android 新版本用系统 Keystore（AES-GCM）保存 API Key；旧版本/桌面端仍走 Rust 命令
  function androidKeyBridge() {
    const b = window.JianlianAndroid;
    return (b && typeof b.getKey === 'function' && typeof b.saveKey === 'function' && typeof b.deleteKey === 'function') ? b : null;
  }
  async function keyGet(provider) {
    const b = androidKeyBridge();
    if (b) {
      try {
        const v = String(b.getKey(provider) || '');
        if (v.trim()) return v;
      } catch (e) {}
      // 兼容升级前的旧 XOR keys.json：读出后转存进 Android Keystore，再删掉旧副本
      try {
        const legacy = String(await tauriInvoke('key_get', { provider }) || '');
        if (legacy.trim()) {
          try {
            const r = String(b.saveKey(provider, legacy) || '');
            if (r.indexOf('OK') === 0) { try { await tauriInvoke('key_delete', { provider }); } catch (e2) {} }
          } catch (e2) {}
          return legacy;
        }
      } catch (e) {}
      return '';
    }
    try { return await tauriInvoke('key_get', { provider }); } catch (e) { return ''; }
  }
  async function keySave(provider, key) {
    const b = androidKeyBridge();
    if (b) {
      try {
        const r = String(b.saveKey(provider, key) || '');
        if (r.indexOf('ERR|') === 0) throw new Error(r.slice(4) || '系统密钥库不可用');
        try { await tauriInvoke('key_delete', { provider }); } catch (e2) {}
        return true;
      } catch (e) {
        const m = (e && e.message) || '未知错误';
        toast('密钥保存失败：' + (/[\u4e00-\u9fa5]/.test(m) ? m : '系统密钥库不可用，请重试'));
        return false;
      }
    }
    try {
      await tauriInvoke('key_save', { provider, key });
      return true;
    } catch (e) {
      const m = (e && e.message) || '未知错误';
      toast('密钥保存失败：' + (/[\u4e00-\u9fa5]/.test(m) ? m : '本机加密存储不可用，请检查程序是否完整'));
      return false;
    }
  }
  async function keyDelete(provider) {
    const b = androidKeyBridge();
    let ok = true;
    if (b) {
      try {
        const r = String(b.deleteKey(provider) || '');
        if (r.indexOf('ERR|') === 0) ok = false;
      } catch (e) { ok = false; }
    }
    try { await tauriInvoke('key_delete', { provider }); } catch (e) { if (!b) ok = false; }
    return ok;
  }
  // 重新计算「当前服务商是否已有密钥」：保存设置、切换模型后都要重算，否则空会话的引导语会停留在旧状态
  async function refreshKeyReady() {
    try { state.keyReady = !!(await keyGet(state.cfg.provider)).trim(); }
    catch (e) { state.keyReady = false; }
    return state.keyReady;
  }
  let toastTimer;
  function toast(msg, ms) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms || 2200);
  }
  // 外链统一交给系统浏览器打开（桌面 ShellExecuteW / Android 系统 Intent）
  async function openExternal(url) {
    if (!/^https?:\/\//i.test(url || '')) return;
    if (isTauri()) {
      try {
        await tauriInvoke('open_external', { url });
      } catch (e) {
        toast('打开链接失败：' + describeError(e));
      }
      return;
    }
    try { window.open(url, '_blank', 'noopener,noreferrer'); } catch (e) { toast('浏览器拦截了新窗口'); }
  }
  function systemPrompt() {
    // 单版本：人设只有一层——角色预设（通用助手 / 写作润色 / 编程助手），或你自己写的自定义提示词。
    // 原陪伴人格与长期记忆的注入点已移除，提示词保持中性、可预期。
    const custom = state.cfg.role === 'custom' ? String(state.cfg.customPrompt || '').trim() : '';
    const base = custom || ROLE_PROMPTS[state.cfg.role] || ROLE_PROMPTS.general;
    return base;
  }

  // ---------- 历史遗留标记清理 ----------
  // 旧版陪伴版让模型在回复里写 [[记]]要点[[/记]]（早期写作 <mem>…</mem>），前端会把这段并进长期记忆。
  // 记忆功能已移除，但旧会话里可能还留着这些标记；这里只做显示层剥离，不再解析、不再写入。
  const MEM_RE = /(?:<mem>|\[\[记\]\])([\s\S]*?)(?:<\/mem>|\[\[\/记\]\])/gi;
  const MEM_OPEN_RE = /(?:<mem>|\[\[记\]\])/i;
  const MEM_ANY_RE = /(?:<mem>|<\/mem>|\[\[记\]\]|\[\[\/记\]\])/i;
  function stripMemTags(text) {
    let out = String(text || '');
    // 绝大多数回复里没有旧版记忆标记；一次轻量检测避免每个增量都跑全文替换（保留大小写不敏感语义）。
    if (!MEM_ANY_RE.test(out)) return out.replace(/\s+$/, '');
    out = out.replace(MEM_RE, '');
    const open = out.search(MEM_OPEN_RE);
    if (open >= 0) out = out.slice(0, open);
    return out.replace(/\s+$/, '');
  }
  // ---------- Markdown 渲染（marked + DOMPurify，成熟方案） ----------
  // marked：完整的 CommonMark + GFM（标题/列表/表格/引用/删除线/代码块等）。
  // DOMPurify：解析后清理 HTML，挡掉 XSS（AI 返回内容不可信）。
  // 库均为本地文件（见 index.html），离线可用，不依赖 CDN。
  const MD_LIBS_OK = !!(window.marked && window.marked.parse && window.DOMPurify && window.DOMPurify.sanitize);
  function renderMarkdown(text) {
    let raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    if (!MD_LIBS_OK) return escapeHtml(raw);  // 极端情况库没加载：至少安全降级为纯文本
    let html;
    try {
      html = window.marked.parse(raw, { gfm: true, breaks: true });
    } catch (e) {
      return escapeHtml(raw);
    }
    // DOMPurify 白名单清理：保留常用标签与属性，强制链接安全打开
    html = window.DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ['target'],
      FORBID_TAGS: ['style', 'form', 'input', 'button'],
      FORBID_ATTR: ['style', 'onerror', 'onload'],
    });
    // 给代码块加语言标签（marked 输出 <pre><code class="language-xxx">）
    html = html.replace(/<pre><code class="language-([^"]+)">/g,
      (m, lang) => '<pre data-lang="' + lang + '"><code class="language-' + lang + '">');
    // 每个代码块加「复制」按钮：注入在 DOMPurify 之后，不经过白名单过滤（button 在白名单里是禁止标签）
    html = html.replace(/<pre[^>]*>/g,
      (open) => open + '<button type="button" class="code-copy" data-codecopy="1" title="复制这段代码">复制</button>');
    // 所有链接新窗口打开 + noopener（安全）
    html = html.replace(/<a href=/g, '<a target="_blank" rel="noopener noreferrer" href=');
    // 表格外层包一层横向滚动容器：手机上宽表格不会撑破气泡
    html = html.replace(/<table(?:\s[^>]*)?>/g, (m) => '<div class="table-wrap">' + m);
    html = html.replace(/<\/table>/g, '</table></div>');
    return html;
  }

  // 流式阶段直接拿到清理后的 DOM 片段：跳过「DOMPurify 序列化回字符串 -> 再 innerHTML 解析一次」
  // 的双重解析，长回复每次刷新都少一次整段 DOM 构建。代码块语言角标 / 复制按钮 / 外链属性在这里补。
  function markdownHtmlToFragment(html) {
    const frag = window.DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ['target'],
      FORBID_TAGS: ['style', 'form', 'input', 'button'],
      FORBID_ATTR: ['style', 'onerror', 'onload'],
      RETURN_DOM_FRAGMENT: true,
    });
    const pres = frag.querySelectorAll('pre');
    for (let i = 0; i < pres.length; i++) {
      const pre = pres[i];
      const code = pre.querySelector('code');
      if (code) {
        const cls = String(code.className || '');
        const m = cls.match(/(?:^|\s)language-([^\s]+)/);
        if (m) pre.setAttribute('data-lang', m[1]);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'code-copy';
      btn.dataset.codecopy = '1';
      btn.title = '复制这段代码';
      btn.textContent = '复制';
      pre.appendChild(btn);
    }
    const links = frag.querySelectorAll('a[href]');
    for (let i = 0; i < links.length; i++) {
      links[i].setAttribute('target', '_blank');
      links[i].setAttribute('rel', 'noopener noreferrer');
    }
    const tables = frag.querySelectorAll('table');
    for (let i = 0; i < tables.length; i++) {
      const t = tables[i];
      if (!t.parentNode) continue;
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      t.parentNode.insertBefore(wrap, t);
      wrap.appendChild(t);
    }
    return frag;
  }
  function renderMarkdownFragment(text) {
    const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    const fallback = () => {
      const f = document.createDocumentFragment();
      f.appendChild(document.createTextNode(raw));
      return f;
    };
    if (!MD_LIBS_OK) return fallback();
    let html;
    try {
      html = window.marked.parse(raw, { gfm: true, breaks: true });
      return markdownHtmlToFragment(html);
    } catch (e) {
      return fallback();
    }
  }

  // 历史消息 Markdown 缓存：切换会话/重绘时同一段内容不再重复 marked + DOMPurify 解析。
  // 流式阶段文本不断增长，不写入缓存，避免用半成品把缓存撑满。
  const mdCache = new Map();
  const MD_CACHE_MAX = 160;
  function renderMarkdownCached(text) {
    const raw = String(text == null ? '' : text);
    if (raw.length > 200000) return renderMarkdown(raw);
    const hit = mdCache.get(raw);
    if (hit !== undefined) return hit;
    const html = renderMarkdown(raw);
    mdCache.set(raw, html);
    if (mdCache.size > MD_CACHE_MAX) mdCache.delete(mdCache.keys().next().value);
    return html;
  }

  // 流式阶段自动补上未闭合的代码围栏，避免代码块一直吞到流末尾、下一段再突然跳出来。
  function closeOpenCodeFence(text) {
    const lineRe = /^ {0,3}(`{3,}|~{3,})(.*)$/;
    let fence = null;
    const lines = String(text || '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(lineRe);
      if (!m) continue;
      const run = m[1];
      const rest = m[2] || '';
      if (!fence) {
        // CommonMark：反引号围栏的 info string 不能包含反引号
        if (run[0] === '`' && rest.indexOf('`') >= 0) continue;
        fence = { ch: run[0], len: run.length };
      } else if (run[0] === fence.ch && run.length >= fence.len && !rest.trim()) {
        fence = null;
      }
    }
    if (!fence) return String(text || '');
    return String(text || '') + '\n' + fence.ch.repeat(fence.len);
  }

  // 流式阶段按顶层节点做最小替换：只重画末尾发生变化的那一块，
  // 避免每个增量都整段重建 innerHTML 造成代码块/表格闪烁与滚动跳动。
  function patchStreamingMarkdown(box, text) {
    const frag = renderMarkdownFragment(closeOpenCodeFence(text));
    const nextNodes = Array.from(frag.childNodes);
    let cursor = null;
    const curAll = Array.from(box.childNodes);
    for (let i = 0; i < curAll.length; i++) {
      if (curAll[i].nodeType === 1 && curAll[i].classList && curAll[i].classList.contains('typing-cursor')) {
        cursor = curAll[i];
        break;
      }
    }
    if (!cursor) {
      cursor = document.createElement('span');
      cursor.className = 'typing-cursor';
    }
    const oldNodes = Array.from(box.childNodes).filter((n) => n !== cursor);
    // 先把光标放回容器末尾，后面的新节点统一插在光标前
    if (box.lastChild !== cursor) box.appendChild(cursor);
    const max = Math.max(oldNodes.length, nextNodes.length);
    for (let i = 0; i < max; i++) {
      const oldN = oldNodes[i] || null;
      const newN = nextNodes[i] || null;
      if (oldN && newN) {
        if (!oldN.isEqualNode(newN)) box.replaceChild(newN, oldN);
      } else if (oldN) {
        if (oldN.parentNode === box) box.removeChild(oldN);
      } else if (newN) {
        box.insertBefore(newN, cursor);
      }
    }
  }

  // ---------- 会话管理 ----------
  function isNarrowScreen() { return window.innerWidth <= 860; }
  function closeMobileSidebar() {
    if (isNarrowScreen() && !state.cfg.sidebarCollapsed) {
      state.cfg.sidebarCollapsed = true;
      applySidebar();
      saveConfig();
    }
  }
  // 切换/新建会话时中止正在进行的请求，避免旧请求结束后回写全局生成状态
  function abortGenerationForSwitch() {
    if (state.generating) stopGeneration();
    state.generating = false;
    state.preparing = false;
    state.activeReqId = null;
    state.abortController = null;
    state.stopFlags = null;
    updateSendBtn();
  }
  function clearSessionSearch() {
    state.searchQuery = '';
    const q = $('session-search');
    if (q) q.value = '';
  }
  function newSession() {
    abortGenerationForSwitch();
    clearSessionSearch();
    clearPendingAttachments();
    const now = Date.now();
    const s = { id: uid(), title: '新对话', messages: [], ts: now, updatedAt: now };
    state.sessions.unshift(s);
    state.currentId = s.id;
    state.visibleCount = RENDER_PAGE_MSGS;
    saveSessions();
    renderSessions();
    renderChat();
    updateSendBtn();
    closeMobileSidebar();
  }
  function currentSession() {
    return state.sessions.find((s) => s.id === state.currentId);
  }
  function switchSession(id) {
    if (state.currentId === id) { closeMobileSidebar(); return; }
    abortGenerationForSwitch();
    clearPendingAttachments();
    state.currentId = id;
    state.visibleCount = RENDER_PAGE_MSGS;
    // 切换会话本身没有改动任何会话数据，不需要写盘；只切一下侧栏选中态
    updateActiveSessionItem();
    renderChat();
    updateSendBtn();
    closeMobileSidebar();
  }
  function startRenameSession(item, s) {
    if (!item || !s || item.querySelector('.session-rename-input')) return;
    const ttl = item.querySelector('.ttl');
    if (!ttl) return;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'session-rename-input';
    inp.value = sessionTitle(s);
    inp.maxLength = 60;
    inp.setAttribute('aria-label', '会话名称');
    ttl.replaceWith(inp);
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (commit) {
        const val = inp.value.trim();
        if (val) {
          s.title = val.slice(0, 60);
          s.renamed = true;
          saveSessions();
        }
      }
      renderSessions();
    };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('click', (e) => e.stopPropagation());
    inp.addEventListener('blur', () => finish(true));
    inp.focus();
    inp.select();
  }
  function filteredSessions() {
    const q = state.searchQuery.trim().toLowerCase();
    const list = state.sessions.filter((s) => {
      if (!q) return true;
      if (sessionTitle(s).toLowerCase().indexOf(q) >= 0) return true;
      return (s.messages || []).some((m) => {
        if (!m || m.role === 'system') return false;
        if (String(m.content || '').toLowerCase().indexOf(q) >= 0) return true;
        return Array.isArray(m.attachments) && m.attachments.some((a) => a && String(a.name || '').toLowerCase().indexOf(q) >= 0);
      });
    });
    return list.sort((a, b) => sessionActivity(b) - sessionActivity(a));
  }
  function updateTopbarTitle() {
    const el = $('topbar-title');
    if (!el) return;
    const s = currentSession();
    const title = (s ? sessionTitle(s) : '') || APP_TITLE;
    el.textContent = title;
    el.title = title;
  }
  function renderSessions() {
    updateTopbarTitle();
    const box = $('session-list');
    if (!box) return;
    box.innerHTML = '';
    const list = filteredSessions();
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = state.searchQuery.trim() ? '没有找到匹配的会话' : '还没有历史会话';
      box.appendChild(empty);
      return;
    }
    list.forEach((s) => {
      const el = document.createElement('div');
      el.className = 'session-item' + (s.id === state.currentId ? ' active' : '');
      el.dataset.id = s.id;
      const title = sessionTitle(s);
      el.innerHTML = '<span class="ttl"></span>' +
        '<button type="button" class="ren" title="重命名">' + icon('edit') + '</button>' +
        '<span class="del" title="删除">×</span>';
      const ttl = el.querySelector('.ttl');
      ttl.textContent = title;
      ttl.title = title;
      ttl.onclick = () => switchSession(s.id);
      el.querySelector('.ren').onclick = (e) => {
        e.stopPropagation();
        startRenameSession(el, s);
      };
      el.querySelector('.del').onclick = (e) => {
        e.stopPropagation();
        if (!confirm('删除这个会话？')) return;
        deleteSessionById(s.id);
      };
      box.appendChild(el);
    });
  }
  // 切换会话只更新选中态，不重建整个侧栏 DOM（会话多时切换更跟手）
  function updateActiveSessionItem() {
    const box = $('session-list');
    if (!box) return;
    const items = box.querySelectorAll('.session-item');
    for (let i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', items[i].dataset.id === state.currentId);
    }
  }
  // 删除会话并处理当前选中的会话：优先选中剩下的最近会话，没有就新建一个
  function deleteSessionById(id) {
    if (state.generating && state.currentId === id) abortGenerationForSwitch();
    if (state.currentId === id) clearPendingAttachments();
    delete state.promptBaselines[id];
    state.sessions = state.sessions.filter((x) => x.id !== id);
    if (state.currentId === id) {
      sortSessionsByActivity();
      state.currentId = state.sessions[0]?.id || null;
      state.visibleCount = RENDER_PAGE_MSGS;
    }
    if (!state.currentId) newSession();
    else { saveSessions(); renderSessions(); renderChat(); updateSendBtn(); }
    closeMobileSidebar();
  }

  // ---------- 附件：选择、预处理、预览 ----------
  function isTextLikeFile(file) {
    const name = String((file && file.name) || '').toLowerCase();
    const mime = String((file && file.type) || '').toLowerCase();
    const ext = name.indexOf('.') >= 0 ? name.split('.').pop() : '';
    if (ext && TEXT_FILE_EXTS.indexOf(ext) >= 0) return true;
    if (mime.indexOf('text/') === 0) return true;
    return ['application/json', 'application/xml', 'application/javascript', 'application/x-yaml', 'application/x-sh']
      .indexOf(mime) >= 0;
  }
  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('读取图片失败'));
      r.readAsDataURL(file);
    });
  }
  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败，文件可能已损坏'));
      img.src = src;
    });
  }
  function dataUrlBinarySize(dataUrl) {
    const i = dataUrl.indexOf(',');
    const b64 = i >= 0 ? dataUrl.slice(i + 1) : '';
    return Math.floor(b64.length * 3 / 4);
  }
  async function prepareImageAttachment(file, index) {
    const mime = String(file.type || '').toLowerCase();
    if (IMAGE_MIME_TYPES.indexOf(mime) < 0) throw new Error('只支持 JPG / PNG / WebP / GIF 图片');
    if (file.size > MAX_IMAGE_FILE_BYTES) throw new Error('图片太大（超过 12 MB）');
    if (mime === 'image/gif' && file.size > MAX_GIF_FILE_BYTES) throw new Error('GIF 太大（超过 4 MB）');
    let dataUrl = await readFileAsDataUrl(file);
    const img = await loadImageElement(dataUrl);
    let width = img.naturalWidth || 0;
    let height = img.naturalHeight || 0;
    let outMime = mime;
    const maxSide = Math.max(width, height);
    // GIF 保留原样（动图无法用 canvas 保留帧）；其他大图缩到最长边 1600 并转 JPEG，减小请求体积
    const needCompress = mime !== 'image/gif' && (maxSide > MAX_IMAGE_SIDE || file.size > 2 * 1024 * 1024);
    if (needCompress) {
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width || 1, height || 1));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('图片压缩失败');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      let quality = 0.84;
      dataUrl = canvas.toDataURL('image/jpeg', quality);
      while (dataUrl.length > 4.2 * 1024 * 1024 && quality > 0.56) {
        quality -= 0.1;
        dataUrl = canvas.toDataURL('image/jpeg', quality);
      }
      outMime = 'image/jpeg';
      width = w;
      height = h;
    }
    const fallbackName = '图片-' + (index || 1) + '.png';
    return {
      id: 'att_' + uid(),
      kind: 'image',
      name: String(file.name || fallbackName).slice(0, 120),
      mime: outMime,
      size: dataUrlBinarySize(dataUrl),
      dataUrl: dataUrl,
      width: width,
      height: height,
    };
  }
  async function prepareTextAttachment(file) {
    if (!isTextLikeFile(file)) throw new Error('只支持纯文本类文件（如 txt、md、json、csv、代码文件）');
    if (file.size > MAX_TEXT_FILE_BYTES) throw new Error('文本文件太大（超过 512 KB）');
    let text = await file.text();
    if (text.indexOf('\u0000') >= 0) throw new Error('这个文件包含二进制内容，不是纯文本');
    let truncated = false;
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS);
      truncated = true;
    }
    return {
      id: 'att_' + uid(),
      kind: 'text',
      name: String(file.name || '文本文件.txt').slice(0, 120),
      mime: file.type || 'text/plain',
      size: file.size,
      text: text,
      truncated: truncated,
    };
  }
  async function prepareDocAttachment(file, ext) {
    if (!file) throw new Error('没有选到文件');
    if (file.size > MAX_DOC_FILE_BYTES) throw new Error('文件太大（超过 10 MB）');
    if (!file.size) throw new Error('文件是空的');
    if (!window.JianliaoDocParser || typeof window.JianliaoDocParser.extract !== 'function') {
      throw new Error('文档解析组件没加载，请重新打开简聊再试');
    }
    let res;
    try {
      const buf = await file.arrayBuffer();
      res = await window.JianliaoDocParser.extract(new Uint8Array(buf), ext, { maxChars: MAX_DOC_CHARS });
    } catch (e) {
      throw new Error((e && e.message) || '读取文件失败');
    }
    if (!res || typeof res.text !== 'string' || !res.text.trim()) {
      throw new Error(ext === 'docx'
        ? '这个 Word 文档里没有读到文字（可能是空文档，或者内容全是图片）'
        : '这个 Excel 表格里没有读到内容（可能是空表，或者内容全是图片）');
    }
    let text = res.text;
    let truncated = res.truncated === true;
    if (text.length > MAX_DOC_CHARS) { text = text.slice(0, MAX_DOC_CHARS); truncated = true; }
    const mime = ext === 'docx'
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return {
      id: 'att_' + uid(),
      kind: 'text',
      docType: ext,
      name: String(file.name || (ext === 'docx' ? 'Word 文档.docx' : 'Excel 表格.xlsx')).slice(0, 120),
      mime: file.type || mime,
      size: file.size,
      text: text,
      truncated: truncated,
    };
  }
  async function prepareFileAttachment(file) {
    const ext = fileExtOf(file && file.name);
    if (ext === 'doc' || ext === 'wps') throw new Error('老版 Word（.doc）不支持，请在 Word 或 WPS 里另存为 .docx 后再上传');
    if (ext === 'xls' || ext === 'et') throw new Error('老版 Excel（.xls）不支持，请在 Excel 或 WPS 里另存为 .xlsx 后再上传');
    if (ext === 'pdf') throw new Error('目前不支持 PDF 文件，只支持新版 Word（.docx）和新版 Excel（.xlsx）');
    if (DOC_FILE_EXTS.indexOf(ext) >= 0) return prepareDocAttachment(file, ext);
    return prepareTextAttachment(file);
  }
  function ensureAttachCapability(kind) {
    const c = provConf(state.cfg.provider);
    if (!c.model) {
      toast('请先在 设置 → 模型 里填写并选中模型，再添加附件');
      return false;
    }
    const caps = c.caps || {};
    if (kind === 'image' && !caps.vision) {
      toast('当前模型「' + c.name + ' · ' + c.model + '」未开启图片识别。请到 设置 → 模型 → 展开该服务，勾选这个模型的「图片识别」', 4600);
      return false;
    }
    if (kind === 'text' && !caps.files) {
      toast('当前模型「' + c.name + ' · ' + c.model + '」未开启文件能力。请到 设置 → 模型 → 展开该服务，勾选这个模型的「文件」', 4600);
      return false;
    }
    return true;
  }
  function updateAttachButtons() {
    const bi = $('btn-attach-image');
    const bf = $('btn-attach-file');
    const bp = $('btn-attach-plus');
    if (!bi && !bf && !bp) return;
    const c = provConf(state.cfg.provider);
    const caps = c.caps || {};
    const dis = !!state.generating || !!state.compacting || !!state.preparing || state.processingAttachments > 0;
    if (bi) {
      bi.disabled = dis;
      bi.classList.toggle('cap-off', !caps.vision);
      bi.title = caps.vision
        ? '添加图片（当前模型已开启图片识别）'
        : '当前模型未开启图片识别，点击查看开启方法';
    }
    if (bf) {
      bf.disabled = dis;
      bf.classList.toggle('cap-off', !caps.files);
      bf.title = caps.files
        ? '添加文件（纯文本、新版 Word、新版 Excel）'
        : '当前模型未开启文件能力，点击查看开启方法';
    }
    if (bp) {
      bp.disabled = dis;
      bp.classList.toggle('cap-off', !caps.vision && !caps.files);
      bp.title = (caps.vision || caps.files) ? '添加图片或文件' : '当前模型未开启图片或文件能力';
    }
  }
  function renderAttachPreview() {
    const box = $('attach-preview');
    if (!box) return;
    box.innerHTML = '';
    const list = state.pendingAttachments || [];
    box.classList.toggle('hidden', !list.length);
    list.forEach((att) => {
      const chip = document.createElement('div');
      chip.className = 'att-chip ' + att.kind;
      if (att.kind === 'image') {
        const img = document.createElement('img');
        img.src = att.dataUrl;
        img.alt = att.name || '图片';
        img.title = '点击预览';
        img.onclick = () => openAttachmentViewer(att);
        chip.appendChild(img);
      } else {
        const badge = document.createElement('span');
        badge.className = 'att-file-badge';
        badge.textContent = attachmentBadgeText(att);
        chip.appendChild(badge);
      }
      const meta = document.createElement('div');
      meta.className = 'att-meta';
      const nm = document.createElement('span');
      nm.className = 'att-name';
      nm.textContent = att.name;
      nm.title = att.name;
      const sub = document.createElement('span');
      sub.className = 'att-sub';
      if (att.kind === 'image') {
        sub.textContent = formatBytes(att.size) + (att.width && att.height ? ' · ' + att.width + '×' + att.height : '');
      } else {
        sub.textContent = attachmentTypeLabel(att) + ' · ' + formatBytes(att.size) + (att.truncated ? ' · 已截取' : '');
      }
      meta.appendChild(nm);
      meta.appendChild(sub);
      chip.appendChild(meta);
      if (att.kind === 'text') {
        const view = document.createElement('button');
        view.type = 'button';
        view.className = 'att-view';
        view.title = '预览提取出的文字';
        view.textContent = '看';
        view.onclick = (e) => { e.stopPropagation(); openAttachmentViewer(att); };
        chip.appendChild(view);
      }
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'att-remove';
      x.title = '移除附件';
      x.textContent = '×';
      x.onclick = () => {
        state.pendingAttachments = state.pendingAttachments.filter((a) => a !== att);
        renderAttachPreview();
      };
      chip.appendChild(x);
      box.appendChild(chip);
    });
    syncComposerHeight();
  }
  function clearPendingAttachments() {
    // 无论当前有没有待发附件都推进代次：附件可能还在异步解析中，切换/新建会话后这些结果必须作废
    state.attachEpoch = (state.attachEpoch || 0) + 1;
    state.processingAttachments = 0;
    if (!state.pendingAttachments || !state.pendingAttachments.length) return;
    state.pendingAttachments = [];
    renderAttachPreview();
  }
  async function handleAttachFiles(kind, fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (!ensureAttachCapability(kind)) return;
    const epoch = state.attachEpoch || 0;
    const sessionId = state.currentId;
    const stale = () => epoch !== (state.attachEpoch || 0) || state.currentId !== sessionId;
    state.processingAttachments++;
    updateSendBtn();
    try {
      for (let i = 0; i < files.length; i++) {
        if (stale()) break;
        const file = files[i];
        if (state.pendingAttachments.length >= MAX_ATTACHMENTS) {
          toast('每条消息最多添加 ' + MAX_ATTACHMENTS + ' 个附件', 3000);
          break;
        }
        if (kind === 'image' && state.pendingAttachments.filter((a) => a.kind === 'image').length >= MAX_IMAGES) {
          toast('每条消息最多添加 ' + MAX_IMAGES + ' 张图片', 3000);
          break;
        }
        try {
          const att = kind === 'image'
            ? await prepareImageAttachment(file, i + 1)
            : await prepareFileAttachment(file);
          // 解析期间切换/新建了会话：丢弃结果，避免上个会话的附件串到新会话
          if (stale()) break;
          state.pendingAttachments.push(att);
          if (att.kind === 'text' && att.truncated) {
            const tip = att.docType
              ? (file.name || '文件') + ' 内容较长，只发送前 ' + att.text.length + ' 字'
              : (file.name || '文件') + ' 较长，只截取前 ' + MAX_TEXT_CHARS + ' 字发送';
            toast(tip, 3400);
          }
        } catch (e) {
          if (stale()) break;
          toast((file.name || '文件') + '：' + ((e && e.message) || '读取失败'), 3800);
        }
        if (stale()) break;
        renderAttachPreview();
      }
    } finally {
      if (epoch === (state.attachEpoch || 0)) {
        state.processingAttachments = Math.max(0, state.processingAttachments - 1);
      }
      updateSendBtn();
      renderAttachPreview();
    }
  }
  function openAttachmentViewer(att) {
    if (!att) return;
    const panel = $('attachment-viewer');
    const body = $('att-viewer-body');
    const title = $('att-viewer-title');
    if (!panel || !body) return;
    if (title) {
      if (att.kind === 'image') title.textContent = att.name || '图片预览';
      else if (att.docType) title.textContent = attachmentTypeLabel(att) + '（提取出的文字）：' + (att.name || '未命名');
      else title.textContent = '文本文件：' + (att.name || '未命名');
    }
    body.innerHTML = '';
    if (att.kind === 'image') {
      if (!parseImageDataUrl(att.dataUrl)) { toast('图片数据无效'); return; }
      const img = document.createElement('img');
      img.src = att.dataUrl;
      img.alt = att.name || '图片';
      body.appendChild(img);
    } else {
      const raw = String(att.text || '');
      const pre = document.createElement('pre');
      pre.className = 'att-viewer-text';
      pre.textContent = raw.slice(0, 40000) + (raw.length > 40000 ? '\n\n…（预览只显示前 4 万字，发送给 AI 的是完整内容）' : '');
      body.appendChild(pre);
    }
    panel.classList.remove('hidden');
  }

  // ---------- 渲染对话 ----------
  function fmtThinkSeconds(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '';
    return Math.max(1, Math.round(n)) + ' 秒';
  }
  function mkMsg(role, content, streaming, idx, thinkingText, attachments, thinkingSeconds) {
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + (role === 'user' ? 'user' : 'ai');
    // 记住消息下标：续写、定位气泡时按这个找（系统提示等杂项元素不会打乱它）
    if (typeof idx === 'number') wrap.dataset.mi = String(idx);
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.innerHTML = icon(role === 'user' ? 'user' : 'ai');
    const bubble = document.createElement('div');
    bubble.className = 'bubble' + (streaming ? ' streaming' : '');
    if (role === 'assistant') {
      bubble.innerHTML = content
        ? renderMarkdownCached(content)
        : (thinkingText ? '<span class="think-only-note">（仅返回了思考过程，未生成正文）</span>'
          : (streaming ? '<span class="stream-wait">正在思考…</span>' : ''));
    } else {
      const atts = sanitizeAttachments(attachments);
      if (atts.length) {
        bubble.classList.add('has-attach');
        const attBox = document.createElement('div');
        attBox.className = 'msg-attachments';
        atts.forEach((att) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          if (att.kind === 'image') {
            btn.className = 'msg-att-img';
            btn.title = '查看图片：' + att.name;
            const img = document.createElement('img');
            img.src = att.dataUrl;
            img.alt = att.name;
            img.loading = 'lazy';
            btn.appendChild(img);
          } else {
            btn.className = 'msg-att-file';
            btn.title = '查看' + attachmentTypeLabel(att) + '：' + att.name;
            const ico = document.createElement('span');
            ico.className = 'msg-att-file-ico';
            ico.textContent = attachmentBadgeText(att);
            const nm = document.createElement('span');
            nm.className = 'msg-att-file-name';
            nm.textContent = att.name;
            btn.appendChild(ico);
            btn.appendChild(nm);
          }
          btn.onclick = (e) => { e.stopPropagation(); openAttachmentViewer(att); };
          attBox.appendChild(btn);
        });
        bubble.appendChild(attBox);
      }
      if (content) {
        const textEl = document.createElement('div');
        textEl.className = 'bubble-text';
        textEl.textContent = content;
        bubble.appendChild(textEl);
      }
    }
    if (streaming) {
      const cur = document.createElement('span');
      cur.className = 'typing-cursor';
      bubble.appendChild(cur);
    }
    wrap.appendChild(avatar);
    // AI 消息：历史思考区默认收起，只显示一行摘要，点开再看过程
    wrap._think = null;
    if (role === 'assistant' && thinkingText) {
      const details = document.createElement('details');
      details.className = 'think-block';
      details.innerHTML =
        '<summary><span class="think-label">已完成思考</span>' +
        '<span class="think-time"></span></summary>' +
        '<div class="think-content"></div>';
      const tc = details.querySelector('.think-content');
      tc.textContent = thinkingText;
      const secText = fmtThinkSeconds(thinkingSeconds);
      if (secText) details.querySelector('.think-time').textContent = secText;
      wrap._think = details;
      wrap.appendChild(details);
    }
    wrap.appendChild(bubble);
    // 操作按钮放一组：AI 回复=长回复折叠+复制+重新生成；用户消息=折叠+编辑
    let actions = null;
    const ensureActions = () => {
      if (!actions) { actions = document.createElement('div'); actions.className = 'msg-actions'; wrap.appendChild(actions); }
      return actions;
    };
    const addFoldButton = (startFolded) => {
      const foldBtn = document.createElement('button');
      foldBtn.type = 'button';
      foldBtn.className = 'fold-btn';
      foldBtn.innerHTML = icon('fold') + '<span class="fold-label">折叠</span>';
      foldBtn.title = '折叠/展开这条消息';
      if (startFolded) {
        wrap.classList.add('folded');
        const initLabel = foldBtn.querySelector('.fold-label');
        if (initLabel) initLabel.textContent = '展开';
      }
      const toggleFold = (e) => {
        if (e) e.stopPropagation();
        const folded = wrap.classList.toggle('folded');
        const label = foldBtn.querySelector('.fold-label');
        if (label) label.textContent = folded ? '展开' : '折叠';
      };
      foldBtn.onclick = toggleFold;
      wrap._toggleFold = toggleFold;
      ensureActions().appendChild(foldBtn);
    };
    if (role === 'assistant') {
      wrap._rawText = content || '';
      if (!streaming && (content || '').length > LONG_AI_FOLD_CHARS) addFoldButton(true);
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'copy-btn';
      copyBtn.innerHTML = icon('copy') + '<span>复制</span>';
      copyBtn.title = '复制这条回复的文字';
      copyBtn.onclick = () => copyText(wrap._rawText || '', copyBtn);
      ensureActions().appendChild(copyBtn);
      // 重新生成：按这条 AI 回复对应的问题重问。idx = 该 AI 消息在 s.messages 中的下标
      if (!streaming && typeof idx === 'number') {
        const regenBtn = document.createElement('button');
        regenBtn.type = 'button';
        regenBtn.className = 'regen-btn';
        regenBtn.innerHTML = icon('regen') + '<span>重新生成</span>';
        regenBtn.title = '丢弃这条回复，用同样的问题重新回答';
        regenBtn.onclick = () => regenerateAt(idx);
        actions.appendChild(regenBtn);
      }
      // 「继续」：由 callAI 在这条回复被停止 / 超时 / 出错 / 空响应时调用补上按钮，
      // 历史消息重新渲染时不加（否则每条老回复后面都挂一个继续，噪音太大）。
      wrap._addContinue = (i) => {
        if (wrap._hasContinue || typeof i !== 'number') return;
        wrap._hasContinue = true;
        const contBtn = document.createElement('button');
        contBtn.type = 'button';
        contBtn.className = 'regen-btn';
        contBtn.innerHTML = '<span>继续</span>';
        contBtn.title = '从这条回复的结尾接着往下写（不重复已写内容，也不重发整个上下文）';
        contBtn.onclick = () => continueAt(i);
        wrap._contBtn = contBtn;
        ensureActions().appendChild(contBtn);
      };
    } else if (role === 'user' && typeof idx === 'number') {
      // 折叠按钮只给长消息/多行消息，短消息（如“你好”）下面不再挂一个无意义的“折叠”
      const userText = String(content || '');
      if (userText.length > 120 || userText.split('\n').length >= 3) addFoldButton();
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'edit-btn';
      editBtn.innerHTML = icon('edit') + '<span>编辑</span>';
      editBtn.title = '修改这条消息并重新发送';
      editBtn.onclick = (e) => { e.stopPropagation(); editAt(idx, wrap); };
      ensureActions().appendChild(editBtn);
    }
    return { wrap, bubble };
  }
  // 复制文字到剪贴板：优先现代接口，失败则回退到旧办法（兼容 WebView2）
  async function copyText(text, btn) {
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text); ok = true;
      }
    } catch (e) { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) { ok = false; }
    }
    if (btn) {
      const label = btn.querySelector('span');
      const old = label ? label.textContent : btn.textContent;
      const setLabel = (txt) => {
        if (label) label.textContent = txt;
        else btn.textContent = txt;
      };
      setLabel(ok ? '已复制' : '复制失败');
      setTimeout(() => { if (btn.isConnected) setLabel(old); }, 1500);
    }
    if (!ok) toast('复制失败，请手动选中文字复制');
  }
  function addSysMsg(text, isError, extraClass) {
    const el = document.createElement('div');
    el.className = 'sys-msg' + (isError ? ' error' : '') + (extraClass ? ' ' + extraClass : '');
    el.innerHTML = '<span>' + escapeHtml(text) + '</span>';
    $('chat-inner').appendChild(el);
    scrollBottom(false);
  }
  // 空会话引导只属于“还没有消息”的状态；发出第一条消息时要移除，否则会一直挂在对话顶部
  function removeWelcomeMsg() {
    const box = $('chat-inner');
    if (!box) return;
    box.querySelectorAll('.sys-msg.welcome-msg').forEach((el) => el.remove());
  }
  // 统一的文件导出：安卓走原生 MediaStore 写入“下载/简聊”，桌面走系统下载；
// 只有拿到明确的成功结果才提示成功，失败时给出真实原因，并可退回剪贴板。
  function isAndroidWebView() {
    return /Android/i.test((navigator && navigator.userAgent) || '');
  }
  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  async function saveTextFile(filename, mime, text) {
    if (isAndroidWebView()) {
      const bridge = window.JianlianAndroid;
      if (!bridge || typeof bridge.saveTextFile !== 'function') {
        return { ok: false, error: '当前安卓安装包不支持直接保存，请安装新版简聊' };
      }
      try {
        // 原生接口返回 "OK|下载/简聊/文件名" 或 "ERR|原因"
        const raw = String(bridge.saveTextFile(filename, mime, text) || '');
        if (raw.indexOf('OK|') === 0) {
          return { ok: true, where: raw.slice(3) };
        }
        const reason = raw.indexOf('ERR|') === 0 ? raw.slice(4) : '系统没有返回保存结果';
        return { ok: false, error: reason || '系统拒绝保存' };
      } catch (e) {
        return { ok: false, error: (e && e.message) ? String(e.message) : '系统保存失败' };
      }
    }
    if (isTauri()) {
      // 桌面端：交给 Rust 直接写进系统“下载/简聊”目录，避免大备份用 data URL 下载失败却假报成功
      try {
        const where = String(await tauriInvoke('save_export_file', { fileName: filename, content: text }) || '');
        return { ok: true, where: where || '下载/简聊/' + filename };
      } catch (e) {
        const m = (e && e.message) ? String(e.message) : '';
        return { ok: false, error: /[\u4e00-\u9fa5]/.test(m) ? m : '写入下载文件夹失败，请检查磁盘空间或权限' };
      }
    }
    try {
      // 纯浏览器：用 data URL 下载
      const url = 'data:' + mime + ';charset=utf-8,' + encodeURIComponent(text);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return { ok: true, where: '', method: 'download' };
    } catch (e) {
      return { ok: false, error: (e && e.message) ? String(e.message) : '下载失败' };
    }
  }
  async function exportFailureToast(prefix, err, text) {
    const copied = await copyToClipboard(text);
    const msg = prefix + '失败：' + (err || '未知错误') + (copied ? '。内容已复制到剪贴板，可粘贴保存' : '');
    toast(msg, copied ? 4600 : 3600);
  }
  // 导出当前会话为 Markdown 文件
  async function exportCurrentChat() {
    const s = currentSession();
    if (!s || !s.messages.length) { toast('当前对话是空的，没有可导出的内容'); return; }
    const lines = [];
    lines.push('# ' + (sessionTitle(s) || '简聊对话'));
    lines.push('');
    lines.push('> 导出时间：' + new Date().toLocaleString('zh-CN') + '　｜　消息数：' + s.messages.filter((m) => m.role !== 'system').length);
    lines.push('');
    s.messages.forEach((m) => {
      if (m.role === 'system') return;
      lines.push('## ' + (m.role === 'user' ? '我' : 'AI'));
      lines.push('');
      if (m.content) lines.push(m.content);
      const atts = sanitizeAttachments(m.attachments);
      atts.forEach((a) => {
        if (a.kind === 'image') {
          lines.push('');
          lines.push('> [图片附件：' + a.name + '，' + formatBytes(a.size) + '；Markdown 导出不嵌入图片原图]');
        } else {
          lines.push('');
          lines.push('> [' + attachmentTypeLabel(a) + '附件：' + a.name + '，' + formatBytes(a.size) + (a.truncated ? '，发送时已截取前面部分' : '') + ']');
          lines.push('');
          lines.push('```text');
          const t = String(a.text || '');
          lines.push(t.length > 3000 ? (t.slice(0, 3000) + '\n…（内容过长，Markdown 导出仅列前 3000 字）') : t);
          lines.push('```');
        }
      });
      lines.push('');
    });
    const text = lines.join('\n');
    // 文件名用本地时间，形如 简聊-20261215-123456.md
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
                  pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    const filename = '简聊-' + stamp + '.md';
    const res = await saveTextFile(filename, 'text/markdown', text);
    if (!res.ok) { await exportFailureToast('导出', res.error, text); return; }
    if (res.method === 'download') {
      toast('已发起下载：' + filename + '（请到系统下载文件夹查看）', 3400);
    } else {
      toast('已导出到 ' + res.where, 3600);
    }
  }

  // ---------- 会话备份 / 恢复（全部会话导出为 JSON，可从 JSON 合并恢复） ----------
  // 备份格式：{ app, format, version, exportedAt, sessions:[{id,title,ts,messages}] }
  async function exportBackup() {
    if (!state.sessions.length) { toast('还没有任何会话可以备份'); return; }
    const payload = {
      app: '简聊',
      format: 'jianliao-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      sessions: state.sessions,
    };
    const text = JSON.stringify(payload, null, 2);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
                  pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    const filename = '简聊-会话备份-' + stamp + '.json';
    const res = await saveTextFile(filename, 'application/json', text);
    if (!res.ok) { await exportFailureToast('备份', res.error, text); return; }
    if (res.method === 'download') {
      toast('已发起备份下载：' + filename + '（共 ' + state.sessions.length + ' 个会话，请到系统下载文件夹查看）', 3800);
    } else {
      toast('已备份 ' + state.sessions.length + ' 个会话到 ' + res.where, 3800);
    }
  }

  // 导入备份：校验结构后按 id 合并；同 id 保留较新的（ts 大），避免旧备份覆盖新对话
  function importBackup(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => toast('读取文件失败，请重试');
    reader.onload = () => {
      let data;
      try { data = JSON.parse(String(reader.result)); }
      catch (e) { toast('这不是有效的 JSON 文件'); return; }
      // 兼容两种：完整备份对象 {sessions:[...]}，或直接一个会话数组 [...]
      let arr = Array.isArray(data) ? data : (data && Array.isArray(data.sessions) ? data.sessions : null);
      if (!arr) { toast('文件里找不到会话数据'); return; }

      // 清洗 + 校验，挡住损坏或恶意数据；图片/文本附件与上下文摘要一并保留
      const valid = normalizeSessionArray(arr, false, '导入的对话');
      if (!valid.length) { toast('文件里没有可恢复的对话'); return; }

      let added = 0, updated = 0, skipped = 0;
      valid.forEach((incoming) => {
        const i = state.sessions.findIndex((x) => x.id === incoming.id);
        if (i < 0) {
          state.sessions.push(incoming); added++;
        } else if (sessionActivity(incoming) > sessionActivity(state.sessions[i])) {
          state.sessions[i] = incoming; updated++;
        } else {
          skipped++;
        }
      });
      sortSessionsByActivity();
      state.promptBaselines = {};
      saveSessions();
      renderSessions();
      // 若当前指向的会话被更新，重绘对话；否则保持当前视图
      renderChat();
      toast('恢复完成：新增 ' + added + ' 个、更新 ' + updated + ' 个' +
            (skipped ? '、跳过较旧 ' + skipped + ' 个' : ''), 3200);
    };
    reader.readAsText(file, 'utf-8');
  }
  const SCROLL_NEAR_PX = 56;
  let scrollBtnHidden = true;   // 与 index.html 初始 class="hidden" 保持一致，避免无谓的 classList 写入
  function setScrollBottomHidden(hidden) {
    if (scrollBtnHidden === hidden) return;
    scrollBtnHidden = hidden;
    const btn = $('scroll-bottom');
    if (btn) btn.classList.toggle('hidden', hidden);
  }
  function updateScrollCtl(dist) {
    const c = $('chat');
    const inner = $('chat-inner');
    if (!c || !inner) return;
    if (typeof dist !== 'number') dist = c.scrollHeight - c.scrollTop - c.clientHeight;
    const hasContent = inner.children.length > 0;
    setScrollBottomHidden(!(hasContent && dist > SCROLL_NEAR_PX));
  }
  // force=true：强制回到底部并恢复跟随；force=false/缺省：只有原本在跟随才滚到底
  // 注意：不要在这里每帧调用 updateScrollCtl() 再读一次布局；到底后按钮一定是隐藏的。
  let lastScrollCtlCheck = 0;
  function scrollBottom(force) {
    if (force === true) state.followBottom = true;
    const c = $('chat');
    if (!c) return;
    if (state.followBottom) {
      c.scrollTop = c.scrollHeight;
      setScrollBottomHidden(true);
      return;
    }
    // 用户已经往上滚、流式仍在增长时，低频刷新「回到底部」按钮即可，不必每帧强制布局
    const now = performance.now();
    if (now - lastScrollCtlCheck >= 250) {
      lastScrollCtlCheck = now;
      updateScrollCtl();
    }
  }
  function onChatScroll() {
    const c = $('chat');
    if (!c) return;
    const dist = c.scrollHeight - c.scrollTop - c.clientHeight;
    state.followBottom = dist <= SCROLL_NEAR_PX;
    updateScrollCtl(dist);
  }
  function buildSummaryBlock(s) {
    const details = document.createElement('details');
    details.className = 'ctx-summary';
    const covered = Math.min(s.contextSummaryCount || 0, (s.messages || []).filter((m) => m.role !== 'system').length);
    details.innerHTML =
      '<summary>' +
      '<svg class="ctx-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M4 12h10M4 17h7"></path><path d="M17 14l3 3-3 3"></path><path d="M20 17h-6"></path></svg>' +
      '<span class="ctx-label">前 ' + covered + ' 条消息已压缩为上下文摘要</span>' +
      '<span class="ctx-count">点击查看</span>' +
      '</summary>' +
      '<div class="ctx-body"></div>';
    const body = details.querySelector('.ctx-body');
    const text = document.createElement('div');
    text.style.whiteSpace = 'pre-wrap';
    text.textContent = s.contextSummary;
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ctx-clear';
    clearBtn.textContent = '取消压缩（恢复发送完整历史）';
    clearBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      delete s.contextSummary;
      delete s.contextSummaryCount;
      delete state.promptBaselines[s.id];
      saveSessions();
      renderChat();
      updateCtxEst();
      toast('已取消上下文压缩，本地消息不受影响');
    };
    body.appendChild(text);
    body.appendChild(clearBtn);
    return details;
  }
  function sessionByteSize(s) {
    try { return new Blob([JSON.stringify(s)]).size; }
    catch (e) {
      try { return JSON.stringify(s).length * 2; } catch (e2) { return 0; }
    }
  }
  function makeEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function trimCurrentSession(keep) {
    const s = currentSession();
    if (!s) return;
    const indexed = [];
    s.messages.forEach((m, i) => { if (m && m.role !== 'system') indexed.push({ m, i }); });
    const total = indexed.length;
    if (total <= keep) { toast('消息本来就不多，不需要清理'); return; }
    const removeCount = total - keep;
    // 若标题还是自动生成的，先固化，避免删掉最早的问题后标题突然变化
    if (s.renamed !== true) {
      s.title = sessionTitle(s);
      s.renamed = true;
    }
    const firstKeptIndex = indexed[total - keep].i;
    s.messages = s.messages.slice(firstKeptIndex);
    clearContextSummary(s);
    delete state.promptBaselines[s.id];
    s.updatedAt = Date.now();
    state.visibleCount = RENDER_PAGE_MSGS;
    saveSessions();
    renderSessions();
    renderChat();
    updateSendBtn();
    renderSessionManager();
    toast('已保留最近 ' + keep + ' 条消息，删除了 ' + removeCount + ' 条早期消息', 3200);
  }
  function renderSessionManager() {
    const body = $('session-manager-body');
    if (!body) return;
    body.innerHTML = '';
    const s = currentSession();
    if (!s) {
      body.appendChild(makeEl('p', 'sm-empty', '当前没有可以管理的会话。'));
      return;
    }
    const msgs = (s.messages || []).filter((m) => m && m.role !== 'system');
    let userCount = 0, aiCount = 0, imgCount = 0, fileCount = 0;
    msgs.forEach((m) => {
      if (m.role === 'user') userCount++; else aiCount++;
      sanitizeAttachments(m.attachments).forEach((a) => { if (a.kind === 'image') imgCount++; else fileCount++; });
    });
    const total = msgs.length;
    const bytes = sessionByteSize(s);
    const covered = s.contextSummary ? Math.min(s.contextSummaryCount || 0, total) : 0;

    body.appendChild(makeEl('div', 'sm-title', sessionTitle(s)));

    const stats = makeEl('div', 'sm-stats');
    const addStat = (label, value, sub) => {
      const card = makeEl('div', 'sm-stat');
      card.appendChild(makeEl('div', 'sm-stat-label', label));
      card.appendChild(makeEl('div', 'sm-stat-value', value));
      if (sub) card.appendChild(makeEl('div', 'sm-stat-sub', sub));
      stats.appendChild(card);
    };
    addStat('消息', total + ' 条', '我 ' + userCount + ' · AI ' + aiCount);
    addStat('附件', (imgCount + fileCount) + ' 个', '图片 ' + imgCount + ' · 文件 ' + fileCount);
    addStat('本机占用', formatBytes(bytes), '含附件与摘要');
    addStat('上下文摘要', covered > 0 ? ('前 ' + covered + ' 条') : '未压缩', covered > 0 ? '发送时只带摘要+最近原文' : '超过 ' + RENDER_PAGE_MSGS + ' 条会分段显示');
    const u = sessionUsage(s);
    addStat('累计用量', u.count ? ('↑' + fmtTokens(u.input) + ' · ↓' + fmtTokens(u.output)) : '暂无',
      u.count ? ((u.anyEst ? '含估算' : '服务商返回') + ' · 共 ' + u.count + ' 轮') : '发送消息后记录');
    const usageCard = stats.lastElementChild;
    if (usageCard) {
      usageCard.classList.add('sm-stat-wide');
      if (u.count) usageCard.title = '输入 ' + u.input + ' tokens · 输出 ' + u.output + ' tokens';
    }
    body.appendChild(stats);

    const tip = makeEl('p', 'sm-note',
      '超长会话在对话区只显示最近 ' + RENDER_PAGE_MSGS + ' 条，顶部可加载更早消息或显示全部；本地保存和导出仍包含完整消息。' +
      '清理早期消息能减小占用，但删除后无法恢复，建议先导出 Markdown 或备份全部。');
    body.appendChild(tip);

    const actions = makeEl('div', 'sm-actions');
    const makeBtn = (text, cls, fn) => {
      const b = makeEl('button', cls, text);
      b.type = 'button';
      b.onclick = fn;
      return b;
    };
    actions.appendChild(makeBtn('导出当前会话（Markdown）', 'sm-btn', () => exportCurrentChat()));
    const compactBtn = makeBtn(state.compacting ? '正在压缩上下文…' : '压缩上下文', 'sm-btn', () => {
      $('session-manager').classList.add('hidden');
      compactContext();
    });
    compactBtn.disabled = state.compacting || state.generating || total < COMPACT_MIN_MSGS;
    actions.appendChild(compactBtn);
    body.appendChild(actions);

    const trimBox = makeEl('div', 'sm-trim');
    trimBox.appendChild(makeEl('div', 'sm-section-title', '清理早期消息'));
    const trimRow = makeEl('div', 'sm-trim-row');
    trimRow.appendChild(makeEl('label', 'sm-trim-label', '只保留最近'));
    const keepSel = document.createElement('select');
    keepSel.id = 'sm-keep-select';
    keepSel.className = 'sm-select';
    keepSel.setAttribute('aria-label', '保留最近多少条消息');
    const options = [50, 100, 200].filter((n) => n < total);
    if (!options.length) {
      keepSel.disabled = true;
      const o = document.createElement('option');
      o.value = String(total);
      o.textContent = '当前只有 ' + total + ' 条';
      keepSel.appendChild(o);
    } else {
      options.forEach((n) => {
        const o = document.createElement('option');
        o.value = String(n);
        o.textContent = n + ' 条';
        keepSel.appendChild(o);
      });
      keepSel.value = String(options.indexOf(100) >= 0 ? 100 : options[options.length - 1]);
    }
    trimRow.appendChild(keepSel);
    trimRow.appendChild(makeEl('span', 'sm-trim-unit', '消息'));
    const trimBtn = makeBtn('清理更早消息', 'sm-btn sm-danger', () => {
      const keep = Number(keepSel.value) || 0;
      const removeCount = total - keep;
      if (removeCount <= 0) { toast('没有可清理的更早消息'); return; }
      const extra = covered > 0 ? '\n旧的上下文摘要也会一起清除。' : '';
      if (!confirm('确定删除更早的 ' + removeCount + ' 条消息？\n\n只保留最近 ' + keep + ' 条。' + extra + '\n删除后无法恢复，建议先导出或备份。')) return;
      trimCurrentSession(keep);
    });
    trimBtn.disabled = !options.length || state.generating || state.compacting;
    trimRow.appendChild(trimBtn);
    trimBox.appendChild(trimRow);
    trimBox.appendChild(makeEl('p', 'sm-note', '按整条消息删除：保留最近一段完整对话，原有上下文摘要会清空。'));
    body.appendChild(trimBox);

    const dangerBox = makeEl('div', 'sm-danger-zone');
    const delBtn = makeBtn('删除当前会话', 'sm-btn sm-danger', () => {
      if (state.generating) { toast('AI 正在回复中，请先停止生成'); return; }
      if (!confirm('删除当前会话「' + sessionTitle(s) + '」及全部消息？\n删除后无法恢复，建议先导出或备份。')) return;
      $('session-manager').classList.add('hidden');
      deleteSessionById(s.id);
      toast('会话已删除');
    });
    delBtn.disabled = state.generating || state.compacting;
    dangerBox.appendChild(delBtn);
    body.appendChild(dangerBox);
  }
  function openSessionManager() {
    if (state.generating) { toast('AI 正在回复中，请先停止生成再管理会话'); return; }
    if (!currentSession()) return;
    if (state.compacting) { toast('正在压缩上下文，请稍候'); return; }
    closeMobileSidebar();
    renderSessionManager();
    $('session-manager').classList.remove('hidden');
  }
  function buildHistoryBar(total, shown, start) {
    const bar = makeEl('div', 'history-bar');
    bar.appendChild(makeEl('span', 'history-info', '共 ' + total + ' 条消息，当前显示最近 ' + shown + ' 条'));
    const acts = makeEl('div', 'history-actions');
    const canReloadHistory = () => {
      if (state.generating) { toast('AI 正在回复中，请稍候再加载历史消息', 2600); return false; }
      if (state.compacting) { toast('正在压缩上下文，请稍候', 2200); return false; }
      return true;
    };
    const older = makeEl('button', 'history-btn', '加载更早的 ' + Math.min(RENDER_PAGE_MSGS, start) + ' 条');
    older.type = 'button';
    older.onclick = () => {
      if (!canReloadHistory()) return;
      state.visibleCount = shown + RENDER_PAGE_MSGS;
      renderChat({ preserveScroll: true });
    };
    const all = makeEl('button', 'history-btn', '显示全部');
    all.type = 'button';
    all.onclick = () => {
      if (!canReloadHistory()) return;
      state.visibleCount = Infinity;
      renderChat({ preserveScroll: true });
    };
    const mgr = makeEl('button', 'history-btn', '管理会话');
    mgr.type = 'button';
    mgr.onclick = openSessionManager;
    acts.appendChild(older);
    acts.appendChild(all);
    acts.appendChild(mgr);
    bar.appendChild(acts);
    return bar;
  }
  function renderChat(opts) {
    updateTopbarTitle();
    const preserveScroll = !!(opts && opts.preserveScroll);
    const chatEl = $('chat');
    const oldHeight = chatEl ? chatEl.scrollHeight : 0;
    const oldTop = chatEl ? chatEl.scrollTop : 0;
    const box = $('chat-inner');
    box.innerHTML = '';
    if (!preserveScroll) state.followBottom = true;
    const s = currentSession();
    if (s && s.contextSummary && (s.contextSummaryCount || 0) > 0) {
      box.appendChild(buildSummaryBlock(s));
    }
    if (!s || !s.messages.length) {
      addSysMsg(state.keyReady ? '开始一段新对话吧。' : '开始一段新对话吧。先在「设置」里填入 API Key。', false, 'welcome-msg');
      updateCompactButton();
      updateSessionUsage();
      updateCtxEst();
      return;
    }
    const indexed = [];
    s.messages.forEach((m, i) => {
      if (m && m.role !== 'system') indexed.push({ m, i });
    });
    const total = indexed.length;
    const limit = Number.isFinite(state.visibleCount) ? Math.max(1, Math.floor(state.visibleCount)) : total;
    const shown = Math.min(total, limit);
    const start = total - shown;
    const frag = document.createDocumentFragment();
    if (start > 0) frag.appendChild(buildHistoryBar(total, shown, start));
    indexed.slice(start).forEach(({ m, i }) => {
      const { wrap } = mkMsg(m.role, m.content, false, i, m.thinking || '', m.attachments || [], m.thinkingSeconds);
      if (m.usage) renderUsageLine(wrap, m.usage);
      if (m.role === 'assistant' && m.truncated) {
        const b = wrap.querySelector('.bubble');
        if (b) b.insertAdjacentHTML('beforeend', '<div class="reply-truncated-note">达到回复上限，回答已截断。可点「继续」接着写，或在设置里调高「回复上限」。</div>');
      }
      // 上次是被中断/空响应收尾的：重启或重绘后仍然能点「继续」接着写
      if (m.role === 'assistant' && m.interrupted && wrap._addContinue) wrap._addContinue(i);
      frag.appendChild(wrap);
    });
    box.appendChild(frag);
    updateCompactButton();
    updateSessionUsage();
    updateCtxEst();
    if (preserveScroll && chatEl) {
      state.followBottom = false;
      requestAnimationFrame(() => {
        const c = $('chat');
        if (!c) return;
        const prev = c.style.scrollBehavior;
        c.style.scrollBehavior = 'auto';
        // 在顶部点“加载更早/显示全部”时停在最上面，直接看到新加载的最早消息；否则保持原来的阅读位置
        c.scrollTop = oldTop <= 8 ? 0 : oldTop + Math.max(0, c.scrollHeight - oldHeight);
        c.style.scrollBehavior = prev;
        updateScrollCtl();
      });
    } else {
      state.followBottom = true;
      scrollBottom(true);
    }
  }

  // ---------- 发送 + 流式 ----------
  // 输入框 / 发送键边缘光状态（CSS 依据 html[data-edge-glow] 渲染）：
  // off = 设置里关闭；idle = 没有 AI 回答（按主题常亮）；busy = AI 回答中（按主题呼吸）
  function updateEdgeGlow() {
    const v = state.cfg.edgeGlow === false ? 'off' : (state.generating ? 'busy' : 'idle');
    document.documentElement.setAttribute('data-edge-glow', v);
  }
  function updateCompactButton() {
    const btn = $('btn-compact');
    if (!btn) return;
    const label = $('compact-label');
    const busy = !!state.compacting;
    btn.disabled = busy || state.generating;
    btn.classList.toggle('compacting', busy);
    if (label) label.textContent = busy ? '正在压缩…' : '压缩上下文';
    const s = currentSession();
    const n = s ? s.messages.filter((m) => m.role !== 'system').length : 0;
    if (busy) btn.title = '正在请求 AI 生成摘要…';
    else if (n < COMPACT_MIN_MSGS) btn.title = '对话达到 ' + COMPACT_MIN_MSGS + ' 条后可压缩';
    else btn.title = '把较早的对话压缩成摘要，节省上下文；本地原文仍完整保留';
  }
  function updateSendBtn() {
    const btn = $('send-btn');
    if (state.generating) {
      // 生成中：按钮变成「停止」，仍可点击（不再禁用）
      btn.disabled = false;
      btn.innerHTML = icon('stop');
      btn.title = '停止生成';
      btn.classList.add('stopping');
    } else {
      const busyAttach = state.processingAttachments > 0;
      btn.disabled = !!state.preparing || !!state.compacting || busyAttach;
      btn.innerHTML = icon('send');
      btn.title = busyAttach ? '正在处理附件，请稍候…'
        : (state.compacting ? '正在压缩上下文…' : (state.preparing ? '请稍候…' : '发送'));
      btn.classList.remove('stopping');
    }
    // 压缩上下文期间仍允许继续把下一句打完（发送按钮禁用，回车也会被 sendMessage 拦截）
    $('input').disabled = state.generating;
    updateAttachButtons();
    // generating 的每次变化都会经过这里 → 顺带刷新边缘光（空闲常亮 → 回答中呼吸 → 结束回空闲）
    updateEdgeGlow();
    updateCompactButton();
  }
  function cancelBackendStream(reqId) {
    if (isTauri() && reqId) {
      tauriInvoke('stream_cancel', { requestId: reqId }).catch(() => {});
    }
  }
  // 手动停止：中断当前请求（区别于 60 秒无数据的自动停止）
  function stopGeneration() {
    if (!state.generating) return;
    state.manualStop = true;
    if (state.stopFlags) state.stopFlags.manualStop = true;
    cancelBackendStream(state.activeReqId);
    if (state.abortController) {
      try { state.abortController.abort(); } catch (e) {}
    }
  }

  // 把各种报错翻成中文；HTTP 状态码、断网、超时、解析失败都覆盖
  const HTTP_ERRORS = {
    400: '请求格式不对（模型名或参数可能有误）',
    401: 'API Key 不对或已过期，请到设置里重新填写',
    402: '账户余额不足，请先充值',
    403: '没有权限访问，请检查 Key 的权限或地区',
    404: '找不到这个模型或接口，请检查模型名和接口地址',
    408: '请求超时，请稍后重试',
    409: '请求冲突，请稍后重试',
    413: '请求内容太大（附件或上下文过长），请减少附件或先压缩上下文',
    422: '参数不被接受，请检查模型名或内容格式',
    429: '请求太频繁或额度用完了（429），请稍等几分钟再试，或检查账户额度/并发限制',
    500: 'AI 服务内部出错，请稍后重试',
    502: 'AI 服务暂时不可用，请稍后重试',
    503: 'AI 服务繁忙或维护中，请稍后重试',
    504: 'AI 服务响应超时，请稍后重试',
  };
  function describeError(e) {
    const raw = (e && e.message) ? String(e.message) : String(e || '未知错误');
    // 用户主动抛出的中文错误（含"｜原文"）直接用
    if (/[\u4e00-\u9fa5]/.test(raw) && !/Failed to fetch|NetworkError|Load failed/i.test(raw)) return raw;
    if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) {
      return '连不上 AI 服务：请检查网络、API 地址是否正确。海外模型还需确认能正常访问外网';
    }
    // reqwest/Rust 侧连接失败（域名解析失败、拒绝连接、断网等）也给出可读提示，不把英文错误链直接甩给用户
    if (/error sending request|client error \(connect\)|dns error|connection refused|tcp connect error|failed to lookup|network is unreachable|no route to host|connection reset/i.test(raw)) {
      return '连不上 AI 服务：请检查网络、API 地址和代理设置。海外模型还需确认能正常访问外网';
    }
    // 证书/TLS 校验失败（reqwest 展开的错误链里会出现这些关键词），给出可操作的中文提示。
    if (/invalid certificate|certificate verify|unknown issuer|TLS|handshake|rustls|webpki|certificate required/i.test(raw)) {
      return '证书校验失败：请确认手机时间正确、API 地址使用有效证书｜原文：' + raw.slice(0, 200);
    }
    if (/代理仅支持|proxy only/i.test(raw)) return raw;
    if (/timeout|timed out|超时/i.test(raw)) return '请求超时，请稍后重试';
    if (/abort/i.test(raw)) return '请求已停止';
    if (/JSON|parse|解析/i.test(raw)) return 'AI 返回内容无法解析，请稍后重试';
    if (/CORS|cross-origin|跨域/i.test(raw)) return '被浏览器的跨域限制拦住了，请检查 API 地址是否支持浏览器直连';
    return '请求失败：' + raw;
  }

  // 判断当前模型属于哪套“思考/推理”参数体系。
  // capable=模型支持思考；alwaysOn=模型本身无法关闭思考（如 R1 / o1 / qwq）。
  // 未知自定义模型不再假装支持，统一按“不支持”处理，避免界面开关和实际请求对不上。
  function thinkingCapability(conf) {
    if (!conf) return { family: 'none', vendor: '', capable: false, alwaysOn: false, offEffort: null };
    if (conf.api === 'anthropic') return { family: 'anthropic', vendor: 'anthropic', capable: true, alwaysOn: false, offEffort: null };
    const id = conf.id || '';
    const model = String(conf.model || '').trim().toLowerCase();
    const base = String(conf.base || '').trim().toLowerCase();
    const has = (re) => re.test(model);
    const bare = model.split('/').pop(); // 兼容 openrouter 等带厂商前缀的模型名
    const m = bare || model;
    if (id === 'deepseek' || /deepseek\.(com|cn)/.test(base) || /^deepseek/.test(m)) {
      const alwaysOn = /reasoner|(?:^|[-_])r1(?:$|[-_])|thinking/.test(m);
      return { family: 'thinking', vendor: 'deepseek', capable: true, alwaysOn, offEffort: null };
    }
    if (id === 'glm' || /bigmodel\.cn|(?:^|\.)z\.ai/.test(base) || /^glm/.test(m)) {
      const capable = /glm-(?:4\.5|4\.6|4\.7|4v|5(?:[.\-v]|$))|glm-z1|(?:^|[-_])thinking/.test(m);
      const alwaysOn = /glm-(?:5\.[34](?:-flashx?)?|4\.7|4\.5v|4\.6v)(?:$|-)|(?:^|[-_])thinking/.test(m);
      return { family: 'thinking', vendor: 'glm', capable, alwaysOn: capable && alwaysOn, offEffort: null };
    }
    if (id === 'qwen' || /dashscope|aliyuncs\.com/.test(base) || /^(?:qwen|qwq|qvq)/.test(m)) {
      const alwaysOn = /qwq|qvq|thinking/.test(m);
      return { family: 'enable_thinking', vendor: 'qwen', capable: true, alwaysOn, offEffort: null };
    }
    if (id === 'kimi' || /moonshot|kimi\.(?:ai|com|cn)/.test(base) || /^(?:kimi|moonshot)/.test(m)) {
      const capable = /kimi-k[23]|k2\.\d|k3|thinking/.test(m);
      const alwaysOn = /thinking|k3|k2\.7/.test(m);
      return { family: 'thinking', vendor: 'kimi', capable, alwaysOn: capable && alwaysOn, offEffort: null };
    }
    if (has(/^gpt-5/) || /^gpt-5/.test(m)) {
      return { family: 'effort', vendor: 'openai', capable: true, alwaysOn: false, offEffort: 'minimal' };
    }
    if (has(/^o[134](?:-|$)/) || /^o[134](?:-|$)/.test(m)) {
      return { family: 'effort', vendor: 'openai', capable: true, alwaysOn: true, offEffort: null };
    }
    if (has(/^gpt-(?:3|4)|^chatgpt/) || /^(?:gpt-(?:3|4)|chatgpt)/.test(m)) {
      return { family: 'effort', vendor: 'openai', capable: false, alwaysOn: false, offEffort: null };
    }
    return { family: 'generic', vendor: 'custom', capable: false, alwaysOn: false, offEffort: null };
  }

  function normalizeThinkingMode(v) {
    return (v === 'on' || v === 'off' || v === 'auto') ? v : 'auto';
  }
  // 某个模型最终生效的思考模式：不支持→off；无法关闭→on；其余按用户选择（auto/on/off）
  function effectiveThinkingMode(conf) {
    const cap = thinkingCapability(conf);
    const requested = normalizeThinkingMode(
      conf && conf.thinkingMode !== undefined ? conf.thinkingMode : state.cfg.thinkingMode
    );
    if (!cap.capable) return 'off';
    if (cap.alwaysOn) return 'on';
    return requested;
  }
  // 把自动/开启/关闭同步到旧字段，供 CLI 等仍读 thinking / thinkingEnabled 的模块兼容
  function syncLegacyThinkingFields() {
    const cap = thinkingCapability(provConf(state.cfg.provider));
    const mode = effectiveThinkingMode(provConf(state.cfg.provider));
    state.cfg.thinking = mode === 'on';
    state.cfg.thinkingEnabled = mode !== 'off';
    return cap;
  }

  // 把思考模式翻译成对应厂商的参数；auto 不注入任何字段，让服务商用自己的默认值
  function applyThinkingParams(body, conf, mode) {
    const cap = thinkingCapability(conf);
    if (!cap.capable || cap.family === 'anthropic' || mode === 'auto') return cap;
    const on = mode === 'on';
    if (cap.family === 'thinking') {
      if (!cap.alwaysOn) body.thinking = { type: on ? 'enabled' : 'disabled' };
      else if (on) body.thinking = { type: 'enabled' };
      // GLM / Kimi 的 reasoning_effort 只在部分新模型支持，传错会 400；用默认强度最稳。
      // DeepSeek 全系支持 reasoning_effort（high/max），显式给 high。
      if (on && cap.vendor === 'deepseek') body.reasoning_effort = 'high';
      return cap;
    }
    if (cap.family === 'enable_thinking') {
      if (!cap.alwaysOn) body.enable_thinking = on;
      else if (on) body.enable_thinking = true;
      if (on) { body.temperature = 0.6; body.top_p = 0.95; }
      return cap;
    }
    if (cap.family === 'effort') {
      if (on) body.reasoning_effort = 'high';
      else if (mode === 'off' && cap.offEffort) body.reasoning_effort = cap.offEffort;
      return cap;
    }
    return cap;
  }

  // 把一条消息的附件按当前模型能力过滤后的副本；模型没开图片/文件时历史里的对应附件不发送
  function prepareMessageForModel(m, caps) {
    const atts = sanitizeAttachments(m.attachments);
    const allowed = atts.filter((a) => a.kind === 'image' ? !!(caps && caps.vision) : (a.kind === 'text' ? !!(caps && caps.files) : false));
    let content = typeof m.content === 'string' ? m.content : '';
    if (!content && atts.length && !allowed.length) {
      content = '（此前发送过附件，当前模型未开启对应能力，附件未附带）';
    }
    const out = { role: m.role, content: content };
    if (allowed.length) out.attachments = allowed;
    return out;
  }
  function formatTextAttachmentBlock(a) {
    if (!a || typeof a.text !== 'string' || !a.text) return '';
    const name = (a.name && a.name.trim()) ? a.name.trim() : '未命名文件';
    const note = a.truncated ? '（内容过长，已截取前面部分）' : '';
    return '【附件文件：' + name + note + '】\n' + a.text + '\n【附件结束】';
  }
  function composeTextWithFiles(main, files) {
    const parts = [];
    if (main && main.trim()) parts.push(main);
    files.forEach((f) => { if (f) parts.push(f); });
    return parts.join('\n\n');
  }
  function openaiCompatMessage(m) {
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    const textFiles = atts.filter((a) => a && a.kind === 'text').map(formatTextAttachmentBlock).filter(Boolean);
    const images = atts.filter((a) => a && a.kind === 'image' && parseImageDataUrl(a.dataUrl));
    const text = m.content || '';
    if (!images.length) {
      return { role: m.role, content: composeTextWithFiles(text, textFiles) };
    }
    const textParts = [];
    if (text.trim()) textParts.push(text);
    textParts.push(...textFiles);
    const blocks = [{ type: 'text', text: textParts.length ? textParts.join('\n\n') : '请查看附带的图片。' }];
    images.forEach((a) => blocks.push({ type: 'image_url', image_url: { url: a.dataUrl } }));
    return { role: m.role, content: blocks };
  }
  function anthropicMessage(m) {
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    const textFiles = atts.filter((a) => a && a.kind === 'text').map(formatTextAttachmentBlock).filter(Boolean);
    const images = atts.filter((a) => a && a.kind === 'image' && parseImageDataUrl(a.dataUrl));
    const text = m.content || '';
    if (!images.length) {
      return { role: m.role, content: composeTextWithFiles(text, textFiles) };
    }
    const blocks = [];
    if (text.trim()) blocks.push({ type: 'text', text: text });
    textFiles.forEach((f) => blocks.push({ type: 'text', text: f }));
    images.forEach((a) => {
      const p = parseImageDataUrl(a.dataUrl);
      if (p) blocks.push({ type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } });
    });
    if (!blocks.length) blocks.push({ type: 'text', text: '（附件）' });
    return { role: m.role, content: blocks };
  }

  // 采样参数读取（越界时夹到合理区间；缺省值与旧版固定行为一致）
  function cfgTemperature() {
    const n = Number(state.cfg.temperature);
    return Number.isFinite(n) ? Math.min(2, Math.max(0, n)) : DEFAULT_TEMPERATURE;
  }
  function cfgMaxTokens() {
    const n = Number(state.cfg.maxTokens);
    return Number.isFinite(n) ? Math.min(65536, Math.max(256, Math.round(n))) : DEFAULT_MAX_TOKENS;
  }
  function cfgSendLimit() {
    const n = Number(state.cfg.maxSendMsgs);
    return Number.isFinite(n) ? Math.min(500, Math.max(4, Math.round(n))) : DEFAULT_SEND_MSGS;
  }

  // ---------- token 用量与上下文预算 ----------
  // 粗估：中文/全角按 1 token、ASCII 按约 3 字符 1 token。只用于"发之前估一下"和裁剪历史；
  // 真实数值以服务商返回的 usage 为准，两边分开展示（估算值前面带「≈」）
  function estimateTokens(text) {
    const s = String(text || '');
    let n = 0;
    for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) < 128 ? 0.3 : 1;
    return Math.round(n);
  }
  function fmtTokens(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    const lang = String((document.documentElement && document.documentElement.lang)
      || (typeof navigator !== 'undefined' && navigator.language) || 'zh-CN');
    const zh = /^zh/i.test(lang);
    const trim = (x) => String(Math.round(x * 10) / 10).replace(/\.0$/, '');
    if (zh) {
      if (v < 10000) return String(v);
      if (v < 100000000) {
        const w = Math.round(v / 1000) / 10; // 万，保留一位小数
        if (w >= 10000) return trim(v / 100000000) + '亿';
        return trim(w) + '万';
      }
      return trim(v / 100000000) + '亿';
    }
    if (v < 1000) return String(v);
    if (v < 1000000) return trim(v / 1000) + 'K';
    if (v < 1000000000) return trim(v / 1000000) + 'M';
    return trim(v / 1000000000) + 'B';
  }
  // 一条消息塞进请求后的估算长度（多模态只算文字，每张图按 800 估）
  function estimateMessageTokens(m) {
    if (!m) return 0;
    let n = 4; // 角色包装的固定开销
    const c = m.content;
    if (typeof c === 'string') n += estimateTokens(c);
    else if (Array.isArray(c)) {
      c.forEach((part) => {
        if (!part) return;
        if (typeof part.text === 'string') n += estimateTokens(part.text);
        else if (part.type === 'image') n += 800;
      });
    }
    const atts = (typeof sanitizeAttachments === 'function') ? sanitizeAttachments(m.attachments) : [];
    atts.forEach((a) => { n += a.kind === 'image' ? 800 : estimateTokens(a.text || ''); });
    if (m.thinking) n += estimateTokens(m.thinking);
    return n;
  }
  function cfgCtxTokens() {
    const n = Number(state.cfg.ctxTokens);
    if (!Number.isFinite(n)) return DEFAULT_CTX_TOKENS;
    return Math.min(2000000, Math.max(1000, Math.round(n)));
  }
  // 按当前设置选出「这次真正会发给模型」的消息窗口：摘要在前 + 最近条数 + token 预算裁剪。
  // 发送（callAI）和右下角上下文指示共用同一份逻辑，避免指示器把整个历史都算进去导致误报“上下文超出”。
  function buildSendContext(s, caps) {
    const filtered = (s && Array.isArray(s.messages) ? s.messages : []).filter((m) => m && m.role !== 'system');
    const covered = s && s.contextSummary ? Math.min(s.contextSummaryCount || 0, filtered.length) : 0;
    const summaryMsgs = [];
    let recentAll;
    if (s && s.contextSummary && covered > 0) {
      summaryMsgs.push(
        { role: 'user', content: '【更早对话摘要，仅供你了解上下文】\n' + s.contextSummary },
        { role: 'assistant', content: '已了解上述摘要。' }
      );
      recentAll = filtered.slice(covered).map((m) => prepareMessageForModel(m, caps));
      if (recentAll[0] && recentAll[0].role === 'assistant') recentAll = recentAll.slice(1);
    } else {
      recentAll = filtered.map((m) => prepareMessageForModel(m, caps));
    }
    const limit = cfgSendLimit();
    const maxRecent = Math.max(1, limit - summaryMsgs.length);
    let recent = recentAll;
    if (recent.length > maxRecent) {
      recent = recent.slice(-maxRecent);
      if (recent[0] && recent[0].role === 'assistant') recent = recent.slice(1);
    }
    const budget = cfgCtxTokens();
    let acc = estimateTokens(systemPrompt()) + summaryMsgs.reduce((n, m) => n + estimateMessageTokens(m), 0);
    const kept = [];
    for (let i = recent.length - 1; i >= 0; i--) {
      const t = estimateMessageTokens(recent[i]);
      if (kept.length && acc + t > budget) break;
      kept.unshift(recent[i]);
      acc += t;
    }
    if (kept.length && kept[0] && kept[0].role === 'assistant') kept.shift();
    if (!kept.length && recent.length) kept.push(recent[recent.length - 1]);
    const dropped = recentAll.length - kept.length;
    const messages = summaryMsgs.concat(kept);
    const requestEstIn = estimateTokens(systemPrompt()) + messages.reduce((n, x) => n + estimateMessageTokens(x), 0);
    return { messages, dropped, covered, requestEstIn };
  }
  // 会话累计：有真实用量就用真实值，缺的轮次不计入
  function sessionUsage(s) {
    const out = { input: 0, output: 0, anyEst: false, count: 0 };
    if (!s || !Array.isArray(s.messages)) return out;
    s.messages.forEach((m) => {
      if (!m || m.role !== 'assistant' || !m.usage) return;
      out.input += Number(m.usage.input) || 0;
      out.output += Number(m.usage.output) || 0;
      if (m.usage.est) out.anyEst = true;
      out.count++;
    });
    return out;
  }
  // 单轮 token 数不再铺在每条回复下面，精确累计放到「管理当前会话」详情里
  function renderUsageLine(wrap, u) {
    if (!wrap || !u) return;
    wrap.dataset.usage = '↑' + fmtTokens(u.input) + ' · ↓' + fmtTokens(u.output);
  }
  function updateSessionUsage() {
    const el = $('session-usage');
    if (!el) return;
    const s = currentSession();
    const u = sessionUsage(s);
    if (!u.count) { el.textContent = ''; el.title = '本会话还没有用量记录'; return; }
    el.textContent = '↑' + fmtTokens(u.input) + ' · ↓' + fmtTokens(u.output);
    el.title = '本会话累计 ' + u.count + ' 轮'
      + (u.anyEst ? '（含按字数估算的部分）' : '（全部是服务商返回的真实值）');
  }
  // 输入区右下角：只显示“上下文已用百分比”，精确 token 放在悬停提示里
  // 上下文估算缓存：长会话里每次按键都遍历所有消息估 token 会让输入发涩；
  // 用「会话 id + 更新时间 + 消息规模」轻量签名缓存基线，输入期间只重算当前输入框那点文字。
  let ctxBaseCache = { sid: null, sig: '', base: 0 };
  function updateCtxEst() {
    const el = $('ctx-est');
    if (!el) return;
    const budget = cfgCtxTokens();
    const s = currentSession();
    const input = String(($('input') && $('input').value) || '');
    const ratio = Number(state.estRatio) || 1;
    // 基线按会话分开存：切到别的会话/新建对话时不会沿用上一个会话的输入 token
    let base = state.currentId ? Number(state.promptBaselines[state.currentId]) || 0 : 0;
    let droppedHint = 0;
    let coveredHint = 0;
    if (!base && s) {
      let scale = 0;
      for (let i = 0; i < s.messages.length; i++) {
        const m = s.messages[i];
        if (!m) continue;
        if (typeof m.content === 'string') scale += m.content.length;
        else if (Array.isArray(m.content)) scale += m.content.length;
        if (m.thinking) scale += m.thinking.length;
        if (Array.isArray(m.attachments)) {
          for (let j = 0; j < m.attachments.length; j++) {
            const a = m.attachments[j];
            scale += 1 + (a && typeof a.text === 'string' ? a.text.length : 0);
          }
        }
      }
      const caps = provConf(state.cfg.provider).caps || {};
      const capSig = (caps.vision ? 'v' : '') + (caps.files ? 'f' : '');
      const sig = String(state.currentId) + '|' + sessionActivity(s) + '|' + s.messages.length + '|' + scale
        + '|' + (s.contextSummary ? ((s.contextSummaryCount || 0) + ':' + s.contextSummary.length) : '0')
        + '|' + systemPrompt() + '|' + ratio + '|' + capSig + '|' + cfgSendLimit() + '|' + budget;
      if (ctxBaseCache.sid === state.currentId && ctxBaseCache.sig === sig) {
        base = ctxBaseCache.base;
        droppedHint = ctxBaseCache.dropped || 0;
        coveredHint = ctxBaseCache.covered || 0;
      } else {
        const selected = buildSendContext(s, caps);
        base = Math.round(selected.requestEstIn * ratio);
        droppedHint = selected.dropped;
        coveredHint = selected.covered;
        ctxBaseCache = { sid: state.currentId, sig, base, dropped: droppedHint, covered: coveredHint };
      }
    }
    if (!coveredHint && s && s.contextSummary && (s.contextSummaryCount || 0) > 0) {
      coveredHint = s.contextSummaryCount || 0;
    }
    const total = Math.round(base) + Math.round(estimateTokens(input) * ratio);
    if (!s || (!s.messages.length && !input.trim())) {
      el.textContent = '';
      el.title = '';
      el.classList.remove('warn', 'over');
      return;
    }
    const pct = Math.round((total / budget) * 100);
    el.textContent = total > budget ? '上下文超出' : ('上下文已用 ' + Math.min(999, Math.max(0, pct)) + '%');
    el.classList.toggle('over', total > budget);
    el.classList.toggle('warn', total <= budget && (pct >= 80 || droppedHint > 0));
    let tip = total > budget
      ? '已超过上下文上限，本次只会保留最新内容；可点左侧「压缩上下文」保留前文要点'
      : '这次大约发送 ' + fmtTokens(total) + ' / ' + fmtTokens(budget) + ' tokens（按字数估算，实际以服务商为准）';
    if (total <= budget && droppedHint > 0) {
      tip += '；较早的 ' + droppedHint + ' 条消息超出窗口不会随本次发送，可点「压缩上下文」把要点保留进摘要';
    }
    if (s.contextSummary && coveredHint > 0) tip += '；已有摘要覆盖前 ' + coveredHint + ' 条';
    el.title = tip;
  }

  // 根据协议类型构建 URL / headers / body
  function buildRequest(conf, messages) {
    const base = (conf.base || '').replace(/\/+$/, '');
    const mode = effectiveThinkingMode(conf);
    const think = mode === 'on';
    if (conf.api === 'anthropic') {
      const mt = cfgMaxTokens();
      const body = {
        model: conf.model,
        messages: messages.map(anthropicMessage),
        system: systemPrompt(),
        stream: true,
        max_tokens: mt,
      };
      if (think) {
        // Claude 扩展思考：budget_tokens 必须 ≥ 1024 且严格小于 max_tokens，开启时不能传 temperature。
        // 回复上限放不下思考预算（mt ≤ 1024）时退回普通模式并按设置的温度采样，避免必然 400。
        const budget = Math.min(4096, Math.max(1024, Math.floor(mt / 2)), mt - 1);
        if (mt > 1024 && budget >= 1024) {
          body.thinking = { type: 'enabled', budget_tokens: budget };
        } else {
          body.temperature = cfgTemperature();
        }
      } else {
        // 未开思考（自动/关闭）：按用户在设置里的温度采样
        body.temperature = cfgTemperature();
      }
      return {
        url: base + '/messages',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': conf.key,
          'anthropic-version': '2023-06-01',
          // 浏览器/WebView 直连 Claude 必须带此头，否则被 CORS 拦截
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body,
      };
    }
    // OpenAI 兼容（含自定义 provider / Gemini 兼容层）
    const body = {
      model: conf.model,
      messages: [{ role: 'system', content: systemPrompt() }].concat(messages.map(openaiCompatMessage)),
      stream: true,
      temperature: cfgTemperature(),
      // 回复上限对所有协议都生效（部分服务商或推理模型可能忽略该字段，不会因此报错）
      max_tokens: cfgMaxTokens(),
      // 请服务商在流末尾补一条 usage，才拿得到和账单一致的 token 数；不认这个字段的服务商会忽略它
      stream_options: { include_usage: true },
    };
    applyThinkingParams(body, conf, mode);
    return {
      url: base + '/chat/completions',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + conf.key,
      },
      body,
    };
  }

  // 统一的结束原因：OpenAI 兼容协议叫 length，Anthropic 叫 max_tokens，都表示达到输出上限被截断
  function normalizeFinishReason(r) {
    const s = String(r || '').toLowerCase();
    if (s === 'length' || s === 'max_tokens') return 'length';
    return s;
  }
  // 从一条 SSE data 里取出增量：返回 { text, reasoning, usage, finishReason }
  // usage 是服务商给的用量：add=false 表示覆盖（OpenAI 一次给全量；Anthropic 的 input 只给一次，
  // message_delta 里的 output_tokens 也是这条消息累计到当前的输出总量，不是增量，必须覆盖而不是累加）
  function extractDelta(obj, api) {
    if (api === 'anthropic') {
      if (obj.type === 'message_start' && obj.message && obj.message.usage) {
        // Anthropic 的 input_tokens 不含缓存读写，输入总量 = 普通输入 + 缓存写入 + 缓存命中
        const mu = obj.message.usage;
        const inputTotal = (Number(mu.input_tokens) || 0)
          + (Number(mu.cache_creation_input_tokens) || 0)
          + (Number(mu.cache_read_input_tokens) || 0);
        return { text: '', reasoning: '', usage: { input: inputTotal, add: false } };
      }
      if (obj.type === 'message_delta') {
        const out = { text: '', reasoning: '' };
        if (obj.usage && typeof obj.usage.output_tokens === 'number') {
          out.usage = { output: obj.usage.output_tokens, add: false };
        }
        const sr = obj.delta && obj.delta.stop_reason;
        if (sr) out.finishReason = normalizeFinishReason(sr);
        if (out.usage || out.finishReason) return out;
      }
      // Anthropic: text_delta -> 正文；thinking_delta -> 思考过程
      if (obj.type === 'content_block_delta' && obj.delta) {
        if (obj.delta.type === 'text_delta') return { text: obj.delta.text || '', reasoning: '' };
        if (obj.delta.type === 'thinking_delta') return { text: '', reasoning: obj.delta.thinking || '' };
      }
      return { text: '', reasoning: '' };
    }
    // OpenAI 兼容: choices[0].delta.content 为正文；reasoning_content / reasoning / reasoning_details 为思考
    const ch = obj.choices && obj.choices[0];
    const d = (ch && ch.delta) || {};
    let reasoning = d.reasoning_content || d.reasoning || d.thinking || '';
    if (!reasoning && Array.isArray(d.reasoning_details)) {
      reasoning = d.reasoning_details.map((x) => (x && (x.text || x.summary)) || '').join('');
    }
    const out = {
      text: typeof d.content === 'string' ? d.content : '',
      reasoning: typeof reasoning === 'string' ? reasoning : '',
      usage: (obj.usage && typeof obj.usage.prompt_tokens === 'number')
        ? { input: obj.usage.prompt_tokens, output: obj.usage.completion_tokens || 0, add: false }
        : null,
    };
    if (ch && ch.finish_reason) out.finishReason = normalizeFinishReason(ch.finish_reason);
    return out;
  }

  // 取当前配置 + 实时密钥，缺项则弹设置并返回 null
  async function preflight() {
    const conf = provConf(state.cfg.provider);
    const liveKey = await keyGet(state.cfg.provider);
    if (!liveKey.trim()) { toast('请先在当前模型下填写 API Key'); openSettings('models'); return null; }
    if (!conf.model.trim()) { toast('请先填写模型名称'); openSettings('models'); return null; }
    if (!conf.base.trim()) { toast('请先填写 API 地址'); openSettings('models'); return null; }
    return { conf, liveKey };
  }

  // 流式请求核心：传入已构建好的 req、协议类型、以及承载输出的 AI 气泡。
  // 返回 { ok, reply, stopReason }。不碰 state.generating / s.messages（由调用方决定如何落库）。
  async function streamReply(req, api, aiWrap, aiBubble, reqId, prefix, opts) {
    const silent = !!(opts && opts.silent); // 后台摘要等场景只需要最终文本，不碰任何 DOM / 滚动
    // 续写时 prefix 是这条回复原来已经写好的部分；渲染一律「prefix + 本次增量」，
    // 这样气泡里看到的是完整的一整段，而落库只存本次增量加回原消息。
    prefix = String(prefix || '');
    state.abortController = new AbortController();
    const flags = { timedOut: false, manualStop: false };
    state.stopFlags = flags;
    let reply = '';
    let reasoning = '';
    let thinkStarted = 0;
    let thinkTouched = false;
    let thinkDone = false;
    let thinkSeconds = 0;
    let buf = '';
    // 本轮真实用量：优先用服务商在流里返回的 usage，拿不到时由调用方按字数估算
    const used = { input: 0, output: 0 };
    let lastPaint = 0;
    let lastPaintedRaw = null;
    let paintCost = 0;       // 上次 markdown 重绘耗时，用来自适应限流，避免长文占满主线程
    let lastThinkPaint = 0;  // 思考内容同样限流：折叠时看不到，不需要每个 token 都重写 DOM
    let waitTimer = null;
    let waitStart = 0;
    let finishReason = '';
    let truncated = false;
    // 思考区：默认只显示“正在思考…”一行，用户点开才看过程；结束后折叠为“已完成思考 · N 秒”
    const finishThink = (doneLabel) => {
      if (!reasoning || thinkDone) return;
      thinkDone = true;
      if (thinkStarted) thinkSeconds = Math.max(1, Math.round((performance.now() - thinkStarted) / 1000));
      const t = aiWrap._think;
      if (!t) return;
      t.classList.remove('thinking');
      const label = t.querySelector('.think-label');
      if (label) label.textContent = doneLabel || '已完成思考';
      const time = t.querySelector('.think-time');
      if (time) time.textContent = thinkSeconds ? thinkSeconds + ' 秒' : '';
    };
    const paintThink = (force) => {
      if (silent) return;
      const t = aiWrap._think;
      if (!t) return;
      const now = performance.now();
      if (!force && now - lastThinkPaint < 80) return;
      const content = t.querySelector('.think-content');
      if (!content) return;
      content.textContent = reasoning;
      lastThinkPaint = performance.now();
    };
    const settleThink = (collapse, doneLabel) => {
      if (silent) return;
      if (reasoning) paintThink(true);
      finishThink(doneLabel);
      const t = aiWrap._think;
      if (!t) return;
      if (collapse && !thinkTouched) t.open = false;
    };

    // 自动停止：拆成两段计时，避免把「长上下文预填充 / 长思考」的服务商误杀。
    //   · 还没收到任何数据时给 150 秒（TCP 慢、冷启动、长 prompt 预填充都算这一段）
    //   · 已经开始出字之后，60 秒没有新数据才算真卡住
    const FIRST_WAIT = 150 * 1000;
    const IDLE_TIMEOUT = 60 * 1000;
    let gotAny = false;
    let idleTimer = null;
    let lastTick = 0;
    let wakeGrace = false;   // 系统从睡眠/挂起恢复后只宽限一次，避免无限续命
    const armTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      lastTick = performance.now();
      const limit = gotAny ? IDLE_TIMEOUT : FIRST_WAIT;
      idleTimer = setTimeout(() => {
        if (flags.manualStop) return;
        const waited = performance.now() - lastTick;
        // 定时器被系统节流提前触发，或者电脑刚休眠恢复导致它晚触发很久：
        // 这两种都不是「服务端真的不吭声」，重新计时，不误杀正常请求。
        if (waited < limit) { armTimer(); return; }
        if (waited > limit * 2 && !wakeGrace) { wakeGrace = true; armTimer(); return; }
        flags.timedOut = true;
        cancelBackendStream(reqId);
        if (state.abortController) {
          try { state.abortController.abort(); } catch (e2) {}
        }
      }, limit);
    };
    armTimer();

    // 首包前的等待提示：发出请求就显示“正在思考…”，超过 3 秒追加已等待秒数，避免慢服务商被误认为卡死
    const waitNote = silent ? null : aiBubble.querySelector('.stream-wait');
    if (waitNote) {
      waitStart = performance.now();
      waitTimer = setInterval(() => {
        if (!waitNote.isConnected) {
          if (waitTimer) { clearInterval(waitTimer); waitTimer = null; }
          return;
        }
        const sec = Math.floor((performance.now() - waitStart) / 1000);
        if (sec >= 3) waitNote.textContent = '正在思考… 已等待 ' + sec + ' 秒';
      }, 1000);
    }
    const clearWaitTimer = () => {
      if (waitTimer) { clearInterval(waitTimer); waitTimer = null; }
    };

    // 统一的"停止/超时"收尾（fetch 的 AbortError 与代理的停止标志共用）
    const finishStopped = () => {
      const reason = flags.manualStop ? 'manual' : (flags.timedOut ? 'timeout' : 'manual');
      const shownStop = stripMemTags(prefix + reply);
      if (silent) {
        aiWrap._rawText = shownStop;
        return { ok: false, reply, reasoning, stopReason: reason, usage: used, thinkingSeconds: thinkSeconds };
      }
      if (reasoning) paintThink(true);
      settleThink(true, '思考已停止');
      const tail = reason === 'timeout'
        ? '<em>（太久没响应，已自动停止）</em>'
        : '<em>（已手动停止）</em>';
      aiBubble.innerHTML = renderMarkdown(shownStop) + ((prefix || reply) ? '\n\n' : '') + tail;
      aiWrap._rawText = shownStop;
      if (reason === 'timeout') toast('太久没收到回复，已自动停止');
      return { ok: false, reply, reasoning, stopReason: reason, usage: used, thinkingSeconds: thinkSeconds };
    };

    // 解析单独一行 SSE data（两种传输模式共用）
    const processLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let delta = { text: '', reasoning: '' };
      try {
        const obj = JSON.parse(data);
        delta = extractDelta(obj, api);
      } catch (e) { return; }
      // 用量：add=false 覆盖、add=true 累加（见 extractDelta 注释）
      if (delta.usage) {
        if (delta.usage.add) {
          used.output += Number(delta.usage.output) || 0;
        } else {
          if (typeof delta.usage.input === 'number') used.input = delta.usage.input;
          if (typeof delta.usage.output === 'number') used.output = delta.usage.output;
        }
      }
      if (delta.finishReason) {
        finishReason = delta.finishReason;
        if (finishReason === 'length') truncated = true;
      }
      // 思考增量：lazy 创建思考区并实时累积
      if (delta.reasoning) {
        if (!thinkStarted) thinkStarted = performance.now();
        reasoning += delta.reasoning;
        if (!silent) {
          if (waitNote && waitNote.isConnected) { clearWaitTimer(); waitNote.remove(); }
          if (!aiWrap._think) {
            const details = document.createElement('details');
            details.className = 'think-block thinking';
            details.innerHTML =
              '<summary><span class="think-label">正在思考<span class="think-dots"></span></span>' +
              '<span class="think-time"></span></summary><div class="think-content"></div>';
            const sum = details.querySelector('summary');
            if (sum) sum.addEventListener('click', () => { thinkTouched = true; });
            aiWrap._think = details;
            aiWrap.insertBefore(details, aiBubble);
          }
          paintThink(false);
        }
      }
      if (delta.text) {
        if (silent) { reply += delta.text; return; }
        if (waitNote && waitNote.isConnected) { clearWaitTimer(); waitNote.remove(); }
        // 正文开始输出：思考动画结束；若用户没手动动过思考区，则自动收起，让正文成为焦点
        if (!reply && reasoning && aiWrap._think) settleThink(true);
        reply += delta.text;
        const now = performance.now();
        const contentLen = prefix.length + reply.length;
        // 长回复整段重渲染 markdown 是 O(n²)：按长度设置基础刷新间隔，
        // 再根据上一次实际渲染耗时自适应放大（最多 220ms），把主线程留给输入和滚动。
        // 关键优化：没到刷新点时不再对累计全文调用 stripMemTags（旧实现每个 token 都扫全文）。
        const baseGap = contentLen > 16000 ? 100 : (contentLen > 4000 ? 50 : 16);
        const paintGap = Math.min(220, Math.max(baseGap, paintCost * 3));
        if (now - lastPaint >= paintGap) {
          const rawNow = stripMemTags(prefix + reply);
          if (rawNow !== lastPaintedRaw) {
            const t0 = performance.now();
            patchStreamingMarkdown(aiBubble, rawNow);
            paintCost = performance.now() - t0;
            lastPaintedRaw = rawNow;
            aiWrap._rawText = rawNow;
            scrollBottom(false);
            lastPaint = performance.now();
          }
        }
      }
    };

    // 把一段文本按行解析 SSE data，驱动思考区/正文渲染（两种传输模式共用）
    const feedChunk = (text) => {
      gotAny = true;
      armTimer();
      buf += text;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        processLine(line);
      }
    };
    // 流结束时把没有换行结尾的最后一行也解析掉
    const flushSSE = () => {
      if (buf.trim()) processLine(buf);
      buf = '';
      if (reasoning) paintThink(true);
    };

    // —— 自动重试 ——
    // 只在「一个字都还没上屏」的瞬时故障上重发：网络抖动、连接超时、限流 429、5xx。
    // 一旦已经有正文或思考内容上屏就不再重发——重发会重复计费，也会打乱用户已经看到的内容。
    // 参数错、Key 无效、余额不足这类确定性错误直接报，不白费额度。
    const MAX_ATTEMPTS = 3;
    const isRetryable = (err) => {
      if (!err) return false;
      if (flags.manualStop || flags.timedOut) return false;
      const st = Number(err.httpStatus || 0);
      if (st) return st === 408 || st === 409 || st === 425 || st === 429 || st >= 500;
      const m = String(err.message || err);
      if (/不是合法 JSON|仅支持 http|构建客户端失败|请求体|Key|模型名|地址/i.test(m)) return false;
      return true;   // 断网、连接超时、代理中断等
    };

    let attempt = 0;
    try {
      for (attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
      if (isTauri()) {
        // ===== Tauri 环境：走 Rust 后端代理，绕过 CORS =====
        const Channel = window.__TAURI__.core.Channel;
        let netErr = null;
        const onChunk = new Channel((chunk) => {
          // 停止/超时后丢弃后续数据，不再上屏
          if (flags.manualStop || flags.timedOut) return;
          if (typeof chunk === 'string' && chunk.startsWith('\u{1}NET\u{1}')) {
            netErr = new Error(chunk.slice(5));
            return;
          }
          if (typeof chunk === 'string' && chunk.startsWith('\u{1}ERR\u{1}')) {
            const parts = chunk.split('\u{1}');
            const status = Number(parts[2]);
            const errText = parts.slice(3).join('\u{1}');
            const head = HTTP_ERRORS[status] || ('请求失败（HTTP ' + status + '）');
            let detail = '';
            try {
              const j = JSON.parse(errText);
              if (j.error && j.error.message) detail = j.error.message;
              else if (j.message) detail = j.message;
              else detail = errText.slice(0, 160);
            } catch (e) { detail = errText.slice(0, 160); }
            const msg = detail && !/[\u4e00-\u9fa5]/.test(detail)
              ? head + '｜原文：' + detail
              : head + (detail && detail !== head ? '｜' + detail : '');
            const err = new Error(msg);
            err.httpStatus = status;   // 交给重试判定：429/5xx 可重试，4xx 直接报
            netErr = err;
            return;
          }
          feedChunk(chunk);
        });
        try {
          await tauriInvoke('stream_proxy', {
            requestId: reqId,
            url: req.url,
            headers: headersToPairs(req.headers),
            body: JSON.stringify(req.body),
            onChunk,
          });
        } catch (e) {
          // 后端命令本身返回错误（如协议白名单拒绝）也走统一错误展示
          if (!netErr) netErr = e instanceof Error ? e : new Error(String(e));
        }
        if (flags.manualStop || flags.timedOut) return finishStopped();
        if (netErr) throw netErr;
        flushSSE();
      } else {
        // ===== 纯浏览器环境（调试用）：原 fetch 直连 =====
        const resp = await fetch(req.url, {
          method: 'POST',
          headers: req.headers,
          body: JSON.stringify(req.body),
          signal: state.abortController.signal,
        });
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          const head = HTTP_ERRORS[resp.status] || ('请求失败（HTTP ' + resp.status + '）');
          let detail = '';
          try {
            const j = JSON.parse(errText);
            if (j.error && j.error.message) detail = j.error.message;
            else if (j.message) detail = j.message;
            else detail = errText.slice(0, 160);
          } catch (e) { detail = errText.slice(0, 160); }
          const msg = detail && !/[\u4e00-\u9fa5]/.test(detail)
            ? head + '｜原文：' + detail
            : head + (detail && detail !== head ? '｜' + detail : '');
          const err = new Error(msg);
          err.httpStatus = resp.status;
          throw err;
        }
        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          feedChunk(decoder.decode(value, { stream: true }));
        }
        feedChunk(decoder.decode());
        flushSSE();
      }
          break;   // 本次尝试正常走完（服务端正常结流），跳出重试循环
        } catch (e) {
          // 已上屏内容、用户主动停止、确定性错误、重试用尽 → 都交给外层统一收尾
          if (flags.manualStop || flags.timedOut || reply || reasoning || attempt >= MAX_ATTEMPTS || !isRetryable(e)) throw e;
          buf = '';   // 丢掉上次尝试残留的半行 SSE，别拼进下一次解析
          finishReason = '';
          truncated = false;
          if (!silent) {
            aiBubble.innerHTML = '<span class="retry-note">第 ' + attempt + '/' + (MAX_ATTEMPTS - 1) + ' 次重连（' + escapeHtml(describeError(e)) + '）</span>';
            scrollBottom(true);
          }
          await new Promise((r) => setTimeout(r, 700 * attempt * attempt));   // 700ms → 2.8s
          if (flags.manualStop || flags.timedOut) throw e;
          armTimer();   // 重新计时：还没收到字时按首字节时长（150s）
        }
      }
      // 代理模式下 abort 不会中断后端，但停止标志已置位——按停止收尾，行为与 fetch 一致
      if (flags.manualStop || flags.timedOut) return finishStopped();
      const shownText = stripMemTags(prefix + reply);
      const cutByLimit = truncated || finishReason === 'length';
      if (silent) {
        aiWrap._rawText = shownText;
        return {
          ok: !cutByLimit && !!(reply || reasoning),
          reply,
          reasoning,
          stopReason: cutByLimit ? 'length' : ((reply || reasoning) ? '' : 'empty'),
          usage: used,
          thinkingSeconds: thinkSeconds,
        };
      }
      if (reasoning) paintThink(true);
      settleThink(true);
      const truncNote = '达到回复上限，回答已截断。可点「继续」接着写，或在设置里调高「回复上限」。';
      if (reply || prefix) {
        aiBubble.innerHTML = renderMarkdown(shownText);
        if (cutByLimit) aiBubble.insertAdjacentHTML('beforeend', '<div class="reply-truncated-note">' + truncNote + '</div>');
      } else if (reasoning) {
        aiBubble.innerHTML = cutByLimit
          ? '<span class="think-only-note">（思考过程已达到回复上限，尚未生成正文。可点「继续」接着写，或在设置里调高「回复上限」）</span>'
          : '<span class="think-only-note">（模型只返回了思考过程，没有生成正文。可重新生成，或关闭思考模式后重试）</span>';
      } else {
        // 流正常打开却一个字都没收到：不能静默留一个空气泡，用户会以为软件坏了
        aiBubble.innerHTML = cutByLimit
          ? '<span class="think-only-note">（已达到回复上限，但没有返回内容。可点「继续」重试，或在设置里调高「回复上限」）</span>'
          : '<span class="think-only-note">（服务端没有返回任何内容：可能流被提前断开或模型空响应，可重新生成再试一次）</span>';
        if (!cutByLimit) addSysMsg('本次请求没有拿到回复内容', true);
      }
      aiWrap._rawText = shownText;
      if (cutByLimit) toast('回答达到回复上限，已截断；可点「继续」接着写', 3800);
      return {
        ok: !cutByLimit && !!(reply || reasoning),
        reply,
        reasoning,
        stopReason: cutByLimit ? 'length' : ((reply || reasoning) ? '' : 'empty'),
        usage: used,
        thinkingSeconds: thinkSeconds,
      };
    } catch (e) {
      if (e.name === 'AbortError' || flags.manualStop || flags.timedOut) {
        return finishStopped();
      }
      const msg = describeError(e);
      if (silent) {
        return { ok: false, reply, reasoning, stopReason: 'error', usage: used, thinkingSeconds: thinkSeconds };
      }
      if (reasoning) paintThink(true);
      settleThink(true, '思考已停止');
      // 中途断流但已经收到正文：保住用户看到的内容，只在末尾标一句中断原因，别整段清空
      if (reply || prefix) {
        aiBubble.innerHTML = renderMarkdown(stripMemTags(prefix + reply)) + '\n\n<em>（回复中断：' + escapeHtml(msg) + '）</em>';
        aiWrap._rawText = stripMemTags(prefix + reply);
        addSysMsg('回复中断：' + msg, true);
        return { ok: false, reply, reasoning, stopReason: 'error', usage: used, thinkingSeconds: thinkSeconds };
      }
      aiBubble.innerHTML = '<span style="color:var(--error)">' + escapeHtml(msg) + '</span>';
      addSysMsg('请求失败：' + msg, true);
      return { ok: false, reply, reasoning, stopReason: 'error', usage: used, thinkingSeconds: thinkSeconds };
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      clearWaitTimer();
      aiWrap.classList.remove('pending');
      if (state.activeReqId === reqId) state.stopFlags = null;
    }
  }

  function showCompactBanner(text) {
    const b = $('compact-banner');
    if (!b) return;
    const t = $('compact-banner-text');
    if (t) t.textContent = text || '正在压缩上下文…';
    b.classList.remove('hidden');
  }
  function hideCompactBanner() {
    const b = $('compact-banner');
    if (b) b.classList.add('hidden');
  }
  function cancelCompaction() {
    if (!state.compacting) return;
    state.manualStop = true;
    if (state.stopFlags) state.stopFlags.manualStop = true;
    cancelBackendStream(state.activeReqId);
    if (state.abortController) {
      try { state.abortController.abort(); } catch (e) {}
    }
    const t = $('compact-banner-text');
    if (t) t.textContent = '正在取消压缩…';
  }

  // 把较早的对话交给 AI 总结成上下文摘要：本地原文完整保留，只影响发给模型的历史
  async function compactContext() {
    if (state.generating) { toast('AI 正在回复中，请稍后再压缩'); return; }
    if (state.preparing || state.compacting) return;
    const s = currentSession();
    if (!s) return;
    const filtered = s.messages.filter((m) => m.role !== 'system');
    if (filtered.length < COMPACT_MIN_MSGS) {
      toast('对话还短，达到 ' + COMPACT_MIN_MSGS + ' 条后再压缩');
      return;
    }
    // 保留最近若干条原文，并让原文部分尽量从一条用户消息开始
    let cut = filtered.length - COMPACT_KEEP_MSGS;
    while (cut > 1 && cut < filtered.length && filtered[cut].role !== 'user') cut++;
    if (cut <= 0 || cut >= filtered.length) cut = Math.max(1, filtered.length - COMPACT_KEEP_MSGS);
    const prevCovered = s.contextSummary ? Math.min(s.contextSummaryCount || 0, filtered.length) : 0;
    if (cut <= prevCovered) { toast('当前上下文已经压缩过了'); return; }
    const oldSummary = s.contextSummary ? String(s.contextSummary).trim() : '';
    const newlyOld = filtered.slice(prevCovered, cut);
    if (!newlyOld.length) { toast('当前上下文已经压缩过了'); return; }

    const pre = await preflight();
    if (!pre) return;
    const lines = newlyOld.map((m) => {
      let text = String(m.content || '').trim();
      const atts = sanitizeAttachments(m.attachments);
      atts.forEach((a) => {
        if (a.kind === 'image') {
          text += '\n[图片：' + a.name + '（图片未放入摘要，仅保留文件名）]';
        } else if (a.kind === 'text') {
          const body = String(a.text || '');
          text += '\n[' + attachmentTypeLabel(a) + '：' + a.name + ']\n' + body.slice(0, 1500) + (body.length > 1500 ? '…（已截取）' : '');
        }
      });
      return (m.role === 'user' ? '用户：' : 'AI：') + text.trim();
    }).join('\n\n');
    const prompt =
      '请把下面的对话压缩成一份供后续对话继续使用的上下文摘要。' +
      '要求：用中文，分点列出；保留人名、项目名、数字、结论、约定、待办和未解决的问题；' +
      '删掉寒暄和重复内容；不要编造；控制在 600 字以内。\n\n' +
      (oldSummary ? '【已有摘要，请合并到新摘要里】\n' + oldSummary + '\n\n' : '') +
      '【需要压缩的对话】\n' + lines;

    state.compacting = true;
    state.manualStop = false;
    updateSendBtn();
    closeMobileSidebar();
    showCompactBanner('正在压缩上下文：整理前 ' + cut + ' 条消息，请稍候…');
    let res = null;
    try {
      const req = buildRequest({ ...pre.conf, key: pre.liveKey, thinkingMode: 'off' }, [{ role: 'user', content: prompt }]);
      // 摘要只需要 600 字左右：给这次请求单独压一个较低的 max_tokens，避免个别服务商按默认大上限慢生成。
      try { if (req && req.body) req.body.max_tokens = Math.min(Number(req.body.max_tokens) || 2000, 2000); } catch (e) {}
      const tempWrap = document.createElement('div');
      const tempBubble = document.createElement('div');
      tempWrap._think = null;
      const reqId = uid();
      const prevActive = state.activeReqId;
      state.activeReqId = reqId;
      try {
        // silent：不渲染临时 Markdown、不滚动聊天区，长摘要压缩更快，也不会把用户正在看的位置拽到底部
        res = await streamReply(req, pre.conf.api, tempWrap, tempBubble, reqId, '', { silent: true });
      } finally {
        if (state.activeReqId === reqId) state.activeReqId = prevActive || null;
      }
    } catch (e) {
      res = { ok: false, stopReason: 'error' };
    } finally {
      state.compacting = false;
      state.manualStop = false;
      state.abortController = null;
      state.stopFlags = null;
      hideCompactBanner();
      updateSendBtn();
    }
    if (res && (res.ok || res.stopReason === 'length') && res.reply && res.reply.trim()) {
      // 压缩期间用户可能切换了会话：按 id 找回原会话再写入摘要
      const target = state.sessions.find((x) => x.id === s.id) || s;
      target.contextSummary = res.reply.trim();
      target.contextSummaryCount = cut;
      delete state.promptBaselines[target.id];
      target.updatedAt = Date.now();
      saveSessions();
      if (state.currentId === target.id) renderChat();
      renderSessions();
      updateSendBtn();
      toast('已把前 ' + cut + ' 条消息压缩为摘要，本地原文仍完整保留', 3200);
    } else if (res && res.stopReason === 'error') {
      toast('上下文压缩失败，请稍后重试', 3000);
    } else if (res && res.stopReason === 'timeout') {
      toast('上下文压缩超时，请稍后重试', 3000);
    } else {
      toast('上下文压缩已取消', 2400);
    }
  }

  // 高层调用：基于当前 s.messages 发起一次请求，建占位气泡→流式→落库。
  // 调用前保证 s.messages 里最后一条是要问的 user 消息。
  async function callAI(s, conf, liveKey, opts) {
    opts = opts || {};
    // 续写模式：prefix 是这条回复已经写出来的部分，渲染时拼在增量前面
    const prefix = String(opts.prefix || '');
    // 本地 s.messages 始终完整保留；发给 AI 时统一由 buildSendContext 选窗口：
    // 摘要在前 + 最近条数 + token 预算裁剪（右下角上下文指示器共用同一套逻辑）。
    const caps = conf.caps || { vision: false, files: false };
    const selected = buildSendContext(s, caps);
    const dropped = selected.dropped;
    let messages = selected.messages;
    if (dropped > 0 && !state.trimNotified) {
      state.trimNotified = true;
      toast('对话较长，已省略 ' + dropped + ' 条较早消息；可点左侧「压缩上下文」把前文压缩成摘要', 4200);
    }
    // 续写：末尾追加一条「接着往下写」的指令。只存在于本次请求，不写进会话历史。
    if (opts.continuation) {
      messages = messages.concat([{ role: 'user', content: CONTINUE_PROMPT }]);
    }
    const requestEstIn = estimateTokens(systemPrompt()) + messages.reduce((n, x) => n + estimateMessageTokens(x), 0);
    const req = buildRequest({ ...conf, key: liveKey, thinkingMode: state.cfg.thinkingMode }, messages);
    let aiWrap, aiBubble;
    if (opts.wrap && opts.bubble) {
      // 续写复用原气泡：旧思考块留在原位，新思考另起一块，避免把旧内容覆盖掉
      aiWrap = opts.wrap;
      aiBubble = opts.bubble;
      aiWrap._think = null;
    } else {
      const box = mkMsg('assistant', '', true, undefined, '');
      aiWrap = box.wrap;
      aiBubble = box.bubble;
      aiWrap.classList.add('pending');
      $('chat-inner').appendChild(aiWrap);
    }
    scrollBottom(true);

    const reqId = uid();
    state.generating = true;
    state.activeReqId = reqId;
    state.manualStop = false;
    updateSendBtn();
    // 从这里开始整段用 try/finally 收口：无论正常结束、中途出错还是渲染异常，
    // 只要这次请求还是「当前请求」，就一定把生成状态复位，按钮不会卡在「停止」。
    // 若用户期间切到别的会话并发了新请求（activeReqId 已变），finally 里不会动别人的状态。
    try {
    // streamReply 内部已经把网络/HTTP/停止/超时全部收拢成返回值，正常不会抛。
    // 但渲染、DOM、意外异常仍有极小概率穿透——兜一层，避免异常把 state.generating 永久卡住，
    // 否则按钮会永远停在「停止」，整个客户端就再也发不出消息。
    let res;
    try {
      res = await streamReply(req, conf.api, aiWrap, aiBubble, reqId, prefix);
    } catch (e) {
      res = { ok: false, reply: '', reasoning: '', stopReason: 'error', usage: { input: 0, output: 0 }, thinkingSeconds: 0 };
      try {
        aiBubble.innerHTML = '<span style="color:var(--error)">' + escapeHtml('渲染回复时出错：' + describeError(e)) + '</span>';
        addSysMsg('渲染回复时出错，已恢复可继续对话', true);
      } catch (e2) {}
    }

    // 旧会话遗留的 [[记]] 标记在渲染层已剥离；这里不再解析写入任何长期记忆。

    // 落库：续写（appendIdx）把新内容拼回原来那条消息，否则新增一条
    if (opts.appendIdx != null && s.messages[opts.appendIdx]) {
      const target = s.messages[opts.appendIdx];
      if (res.reply || res.reasoning) {
        target.content = (target.content || '') + (res.reply || '');
        if (res.reasoning) target.thinking = (target.thinking ? target.thinking + '\n' : '') + res.reasoning;
        if (res.thinkingSeconds) target.thinkingSeconds = (Number(target.thinkingSeconds) || 0) + res.thinkingSeconds;
        const uu2 = res.usage || {};
        const prevU = target.usage || { input: 0, output: 0, est: false };
        if (uu2.input || uu2.output) {
          target.usage = {
            input: (Number(prevU.input) || 0) + (Number(uu2.input) || 0),
            output: (Number(prevU.output) || 0) + (Number(uu2.output) || 0),
            est: !!prevU.est,
          };
        } else if (res.reply) {
          target.usage = {
            input: Number(prevU.input) || 0,
            output: (Number(prevU.output) || 0) + estimateTokens(res.reply),
            est: true,
          };
        }
        if (!target.provider) target.provider = state.cfg.provider;
        s.updatedAt = Date.now();
        if (target.usage) {
          renderUsageLine(aiWrap, target.usage);
          // 用量是「本次请求」的输入 token（续写多次会累计进 target.usage 作为花费统计）；
          // 当前上下文基线取最近一次请求的输入量
          state.promptBaselines[s.id] = (uu2.input || uu2.output) ? (Number(uu2.input) || requestEstIn) : requestEstIn;
          updateSessionUsage();
          updateCtxEst();
        }
      }
      // 续写之后仍然可能被打断，留一个可继续的入口；真写完了就把按钮收掉
      if (aiWrap._addContinue) aiWrap._addContinue(opts.appendIdx);
      // 标记是否还处于「没写完」状态：成功续上就清掉，下次打开也还能继续
      if (res.stopReason === 'length') target.truncated = true;
      else if (res.ok) delete target.truncated;
      if (res.ok) {
        delete target.interrupted;
        if (aiWrap._contBtn) { aiWrap._contBtn.remove(); aiWrap._contBtn = null; aiWrap._hasContinue = false; }
      } else {
        target.interrupted = true;
      }
    } else if (res.reply || res.reasoning) {
      const msg = { role: 'assistant', content: res.reply || '', provider: state.cfg.provider };
      if (res.reasoning) msg.thinking = res.reasoning;
      if (res.thinkingSeconds) msg.thinkingSeconds = res.thinkingSeconds;
      if (res.stopReason === 'length') msg.truncated = true;
      // 用量：服务商给了真值就存真值，没给就按字数估算并打 est 标记
      const uu = res.usage || { input: 0, output: 0 };
      const estIn = requestEstIn;
      if (uu.input || uu.output) {
        msg.usage = { input: uu.input || 0, output: uu.output || 0, est: false };
        // 拿真实值反推估算系数：中文实际 token 数往往比"一字一 token"低，这里慢慢校准
        if (estIn > 80 && uu.input > 20) {
          const r = uu.input / estIn;
          state.estRatio = Math.max(0.3, Math.min(3, state.estRatio * 0.6 + r * 0.4));
        }
      } else if (res.reply) {
        msg.usage = { input: estIn, output: estimateTokens(res.reply), est: true };
      }
      s.messages.push(msg);
      const newIdx = s.messages.length - 1;
      aiWrap.dataset.mi = String(newIdx);
      s.updatedAt = Date.now();
      // 统计必须在入库之后算，否则累计会落后一轮
      if (msg.usage) {
        renderUsageLine(aiWrap, msg.usage);
        state.promptBaselines[s.id] = msg.usage.input;
        updateSessionUsage();
        updateCtxEst();
      }
      // 被停止 / 超时 / 出错 / 空响应：这条回复没写完，给一个「继续」入口
      if (aiWrap._addContinue && !res.ok) aiWrap._addContinue(newIdx);
      // 落库里的中断标记：重开软件或重新渲染后，「继续」按钮还在
      if (res.ok) delete msg.interrupted; else msg.interrupted = true;
    }
    saveSessions(); renderSessions();

    scrollBottom(false);
    return res;
    } finally {
      if (aiWrap) aiWrap.classList.remove('pending');
      // 复位放在 finally：正常、异常、提前 return 都会经过这里；reqId 不匹配则说明
      // 这次请求已经被用户切走，状态归新请求管，不能在这里改。
      if (state.activeReqId === reqId) {
        state.generating = false;
        state.abortController = null;
        state.manualStop = false;
        state.activeReqId = null;
        state.stopFlags = null;
        updateSendBtn();
      }
    }
  }

  async function sendMessage() {
    if (state.generating) { toast('AI 正在回复中…'); return; }
    if (state.compacting) { toast('正在压缩上下文，请稍候'); return; }
    if (state.preparing) return;
    if (state.processingAttachments > 0) { toast('正在处理附件，请稍候'); return; }
    const text = $('input').value.trim();
    const attachments = sanitizeAttachments(state.pendingAttachments);
    if (!text && !attachments.length) return;
    const startId = state.currentId;
    state.preparing = true;
    updateSendBtn();
    try {
      const pre = await preflight();
      if (!pre) return;
      const capErr = attachmentCapabilityError(attachments, pre.conf.caps);
      if (capErr) { toast(capErr, 4800); return; }
      if (state.currentId !== startId) return; // 检查期间用户已切换会话
      let s = currentSession();
      if (!s) { newSession(); s = currentSession(); }
      const userIdx = s.messages.length;
      const userMsg = { role: 'user', content: text };
      if (attachments.length) userMsg.attachments = attachments;
      s.messages.push(userMsg);
      delete state.promptBaselines[s.id];
      s.updatedAt = Date.now();
      // 只追加新气泡，不整表重绘（保留已有气泡上的按钮状态）
      removeWelcomeMsg();
      $('chat-inner').appendChild(mkMsg('user', text, false, userIdx, '', attachments).wrap);
      $('input').value = '';
      state.pendingAttachments = [];
      state.attachEpoch = (state.attachEpoch || 0) + 1;
      renderAttachPreview();
      autoResizeInput();
      updateCtxEst();
      saveSessions(); renderSessions(); scrollBottom(true);
      state.preparing = false;
      updateSendBtn();
      await callAI(s, pre.conf, pre.liveKey);
    } catch (e) {
      addSysMsg('发送出错：' + describeError(e), true);
    } finally {
      state.preparing = false;
      updateSendBtn();
    }
  }

  // 重新生成：丢弃指定 AI 回复及其之后的消息，用它对应的那个问题重问一遍。
  async function regenerateAt(idx) {
    if (state.generating) { toast('AI 正在回复中…'); return; }
    if (state.compacting) { toast('正在压缩上下文，请稍候'); return; }
    if (state.preparing) return;
    const s = currentSession();
    if (!s || !s.messages[idx] || s.messages[idx].role !== 'assistant') return;
    const sid = s.id;
    // 重新生成旧回复会连同后面的对话一起删掉：有后续消息时必须先让用户确认
    const laterCount = s.messages.slice(idx + 1).filter((m) => m && m.role !== 'system').length;
    if (laterCount > 0) {
      if (!confirm('这条回复之后还有 ' + laterCount + ' 条消息。重新生成会删除这条回复及其后的全部消息，且无法恢复。确定继续？')) return;
    }
    state.preparing = true;
    updateSendBtn();
    try {
      const pre = await preflight();
      if (!pre) return;
      if (state.currentId !== sid) return;
      // 往前找这条 AI 对应的 user 消息（它之前最近的一条 user）
      let qIdx = idx - 1;
      while (qIdx >= 0 && s.messages[qIdx].role !== 'user') qIdx--;
      if (qIdx < 0) { toast('找不到对应的问题，无法重新生成'); return; }
      const capErr = attachmentCapabilityError(s.messages[qIdx].attachments, pre.conf.caps);
      if (capErr) { toast(capErr, 4800); return; }
      // 从问题处截断（保留问题本身，丢弃旧回复及其后所有消息）
      s.messages = s.messages.slice(0, qIdx + 1);
      // 被重新生成的提问本身若落在摘要覆盖范围内（摘要覆盖前 N 条，即下标 0..N-1），
      // 截断后摘要和当前问题对不上，必须清掉摘要；否则 callAI 会从摘要之后开始取，把当前问题也跳过。
      if ((s.contextSummaryCount || 0) > qIdx) clearContextSummary(s);
      delete state.promptBaselines[sid];
      s.updatedAt = Date.now();
      saveSessions();
      renderChat();
      state.preparing = false;
      updateSendBtn();
      await callAI(s, pre.conf, pre.liveKey);
    } catch (e) {
      addSysMsg('重新生成出错：' + describeError(e), true);
    } finally {
      state.preparing = false;
      updateSendBtn();
    }
  }

  // 续写：不重发整个上下文，只补一条「接着往下写」的指令，增量拼回原来那条回复。
  // 命中场景：手动停止、长时间无响应被自动停、网络中断、模型空响应。
  async function continueAt(idx) {
    if (state.generating) { toast('AI 正在回复中…'); return; }
    if (state.compacting) { toast('正在压缩上下文，请稍候'); return; }
    if (state.preparing) return;
    const s = currentSession();
    if (!s || !s.messages[idx] || s.messages[idx].role !== 'assistant') return;
    if (idx !== s.messages.length - 1) { toast('只能续写最后一条回复'); return; }
    const sid = s.id;
    state.preparing = true;
    updateSendBtn();
    try {
      const pre = await preflight();
      if (!pre) return;
      if (state.currentId !== sid) return;
      const wrapEl = $('chat-inner') && $('chat-inner').querySelector('.msg[data-mi="' + idx + '"]');
      if (!wrapEl) { toast('找不到这条回复，切换一下会话再回来试'); return; }
      const bubbleEl = wrapEl.querySelector('.bubble');
      if (!bubbleEl) return;
      state.preparing = false;
      updateSendBtn();
      await callAI(s, pre.conf, pre.liveKey, {
        prefix: s.messages[idx].content || '',
        wrap: wrapEl,
        bubble: bubbleEl,
        appendIdx: idx,
        continuation: true,
      });
      scrollBottom(false);
    } catch (e) {
      addSysMsg('继续出错：' + describeError(e), true);
    } finally {
      state.preparing = false;
      updateSendBtn();
    }
  }

  // 发送编辑后的用户消息：确认后才截断旧消息，取消不会丢历史
  async function sendEditedMessage(s, idx, text) {
    if (state.generating) { toast('AI 正在回复中…'); return false; }
    if (state.compacting) { toast('正在压缩上下文，请稍候'); return false; }
    if (state.preparing) return false;
    const sid = s.id;
    const oldAtts = sanitizeAttachments(s.messages[idx] && s.messages[idx].attachments);
    state.preparing = true;
    updateSendBtn();
    try {
      const pre = await preflight();
      if (!pre) return false;
      const capErr = attachmentCapabilityError(oldAtts, pre.conf.caps);
      if (capErr) { toast(capErr, 4800); return false; }
      if (state.currentId !== sid) return false;
      s.messages = s.messages.slice(0, idx);
      // 被编辑位置落在摘要覆盖范围内：原摘要已不准确，清掉
      if ((s.contextSummaryCount || 0) > idx) clearContextSummary(s);
      delete state.promptBaselines[sid];
      const nextMsg = { role: 'user', content: text };
      if (oldAtts.length) nextMsg.attachments = oldAtts;
      s.messages.push(nextMsg);
      s.updatedAt = Date.now();
      saveSessions();
      renderSessions();
      renderChat();
      state.preparing = false;
      updateSendBtn();
      await callAI(s, pre.conf, pre.liveKey);
      return true;
    } catch (e) {
      addSysMsg('发送出错：' + describeError(e), true);
      return false;
    } finally {
      state.preparing = false;
      updateSendBtn();
    }
  }

  // 编辑用户消息：原地展开编辑框，点「保存并发送」才替换历史，「取消」不丢任何消息。
  function editAt(idx, wrap) {
    if (state.generating) { toast('AI 正在回复中…'); return; }
    if (state.preparing) return;
    const s = currentSession();
    if (!s || !s.messages[idx] || s.messages[idx].role !== 'user') return;
    if (!wrap || wrap.querySelector('.edit-box')) return;
    const bubble = wrap.querySelector('.bubble');
    const actions = wrap.querySelector('.msg-actions');
    if (!bubble) return;
    const original = s.messages[idx].content || '';
    const editAtts = sanitizeAttachments(s.messages[idx].attachments);
    bubble.innerHTML = '';
    const box = document.createElement('textarea');
    box.className = 'edit-box';
    box.value = original;
    if (editAtts.length) box.placeholder = '输入消息（可留空，只发送附件）';
    const btns = document.createElement('div');
    btns.className = 'edit-box-actions';
    const okBtn = document.createElement('button');
    okBtn.type = 'button'; okBtn.className = 'eb-confirm'; okBtn.textContent = '保存并发送';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button'; cancelBtn.textContent = '取消';
    btns.appendChild(okBtn); btns.appendChild(cancelBtn);
    bubble.appendChild(box);
    if (editAtts.length) {
      const note = document.createElement('div');
      note.className = 'edit-att-note';
      note.textContent = '将保留 ' + editAtts.length + ' 个附件一起重新发送';
      bubble.appendChild(note);
    }
    bubble.appendChild(btns);
    if (actions) actions.classList.add('hidden');
    const sizeBox = () => { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, 260) + 'px'; };
    box.addEventListener('input', sizeBox);
    sizeBox();
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    cancelBtn.onclick = () => renderChat();
    const submit = async () => {
      const text = box.value.trim();
      if (!text && !editAtts.length) { toast('内容不能为空'); box.focus(); return; }
      okBtn.disabled = true; cancelBtn.disabled = true;
      const ok = await sendEditedMessage(s, idx, text);
      if (!ok) { okBtn.disabled = false; cancelBtn.disabled = false; }
    };
    okBtn.onclick = submit;
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); cancelBtn.click(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    });
  }

  // ---------- 输入框自适应 ----------
  let composerRaf = 0;
  let lastComposerPx = -1;
  // 输入事件只排一帧：一帧内多次 IME/粘贴/键盘输入合并成一次布局读取，避免每按一个字都强制重排
  function scheduleComposerUpdate() {
    if (composerRaf) return;
    composerRaf = requestAnimationFrame(() => {
      composerRaf = 0;
      autoResizeInput();
      updateCtxEst();
    });
  }
  function autoResizeInput() {
    const el = $('input');
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, 160) + 'px';
    if (el.style.height !== next) el.style.height = next;
    syncComposerHeight();
  }
  // 把输入区实际高度写给 CSS，供「回到底部」按钮悬浮在输入区上方
  function syncComposerHeight() {
    const comp = $('composer');
    const main = $('main');
    if (!comp || !main) return;
    const h = comp.offsetHeight;
    if (h === lastComposerPx) return;
    lastComposerPx = h;
    main.style.setProperty('--composer-h', h + 'px');
  }

// ---------- 设置弹窗（顶部标签页：模型 / 对话 / 外观） ----------
  let themeOnOpen = 'follow';
  let resolvedOnOpen = 'white';
  let fontOnOpen = '';        // 打开设置时的字体，取消时恢复
  let settingsDraft = null;   // 打开设置时的配置草稿；只有"保存"才提交到 state.cfg
  let expandedModelCard = null; // 当前展开的模型卡片 key
  let activeSettingsTab = 'models';

  function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }
  function providerDefault(key) {
    return PROVIDERS[key] || (isCustomKey(key) ? PROVIDERS.custom : PROVIDERS.deepseek);
  }
  // 兼容旧配置（只有 model 没有 models 数组，或多模型但缺当前项）；始终至少保留一行输入框
  function ensureDraftProvider(key) {
    if (!settingsDraft.providers || typeof settingsDraft.providers !== 'object') settingsDraft.providers = {};
    const def = providerDefault(key);
    let ov = settingsDraft.providers[key];
    if (!ov || typeof ov !== 'object') ov = settingsDraft.providers[key] = {};
    if (API_PROTOCOLS.indexOf(ov.api) < 0) ov.api = def.api;
    if (typeof ov.base !== 'string') ov.base = def.base;
    if (!Array.isArray(ov.models)) {
      const legacy = typeof ov.model === 'string' ? ov.model.trim() : '';
      ov.models = legacy ? [legacy] : [''];
    } else {
      ov.models = ov.models.map((m) => (typeof m === 'string' ? m : ''));
      if (!ov.models.length) ov.models = [''];
    }
    let cur = typeof ov.model === 'string' ? ov.model.trim() : '';
    if (cur && !ov.models.some((m) => m.trim() === cur)) ov.models.push(cur);
    if (!cur || !ov.models.some((m) => m.trim() === cur)) {
      cur = ov.models.map((m) => m.trim()).find(Boolean) || '';
    }
    ov.model = cur;
    if (!ov.caps || typeof ov.caps !== 'object' || Array.isArray(ov.caps)) ov.caps = {};
    return ov;
  }
  function cardTitleFor(key) {
    if (isCustomKey(key)) {
      const cm = (settingsDraft.customModels || {})[key];
      return ((cm && cm.name) || '').trim() || '自定义模型';
    }
    return providerDefault(key).name;
  }
  function refreshCardHead(card, key) {
    const ov = ensureDraftProvider(key);
    const active = settingsDraft.provider === key;
    card.classList.toggle('active', active);
    const titleEl = card.querySelector('.mc-title');
    const subEl = card.querySelector('.mc-sub');
    const badge = card.querySelector('.mc-badge');
    if (titleEl) titleEl.textContent = cardTitleFor(key);
    if (subEl) subEl.textContent = ov.model || '未填模型';
    if (badge) badge.classList.toggle('hidden', !active);
  }
  function syncCardPicks() {
    document.querySelectorAll('#model-cards .mc-card').forEach((card) => {
      const key = card.dataset.id;
      const ov = ensureDraftProvider(key);
      const active = settingsDraft.provider === key;
      card.classList.toggle('active', active);
      const badge = card.querySelector('.mc-badge');
      if (badge) badge.classList.toggle('hidden', !active);
      const subEl = card.querySelector('.mc-sub');
      if (subEl) subEl.textContent = ov.model || '未填模型';
      card.querySelectorAll('.mc-row').forEach((row, idx) => {
        const rb = row.querySelector('.mc-pick');
        if (!rb) return;
        const val = (ov.models[idx] || '').trim();
        rb.checked = active && !!val && val === ov.model;
      });
    });
  }
  function findModelCard(key) {
    const cards = document.querySelectorAll('#model-cards .mc-card');
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].dataset.id === key) return cards[i];
    }
    return null;
  }
  // 统一的模型管理：固定服务与自定义服务都是同一张卡片、同一套编辑方式
  function renderModelCards() {
    const box = $('model-cards');
    if (!box || !settingsDraft) return;
    box.innerHTML = '';
    const ids = allProviderIds(settingsDraft);
    ids.forEach((key) => {
      const ov = ensureDraftProvider(key);
      const isCustom = isCustomKey(key);
      const active = settingsDraft.provider === key;
      const open = expandedModelCard === key;
      const card = document.createElement('div');
      card.className = 'mc-card' + (active ? ' active' : '') + (open ? ' open' : '');
      card.dataset.id = key;

      const head = document.createElement('div');
      head.className = 'mc-head';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'mc-open';
      openBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      openBtn.innerHTML =
        '<svg class="mc-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>' +
        '<span class="mc-title-wrap"><span class="mc-title"></span><span class="mc-sub"></span></span>';
      openBtn.querySelector('.mc-title').textContent = cardTitleFor(key);
      openBtn.querySelector('.mc-sub').textContent = ov.model || '未填模型';
      openBtn.onclick = () => {
        expandedModelCard = open ? null : key;
        renderModelCards();
      };
      const badge = document.createElement('span');
      badge.className = 'mc-badge' + (active ? '' : ' hidden');
      badge.textContent = '当前';
      head.appendChild(openBtn);
      head.appendChild(badge);
      if (isCustom) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'mc-del';
        del.textContent = '删除';
        del.title = '删除这个模型服务';
        del.onclick = () => {
          if (!confirm('删除这个模型服务？它的密钥也会从本机移除。')) return;
          settingsDraft.customIds = (settingsDraft.customIds || []).filter((x) => x !== key);
          if (settingsDraft.customModels) delete settingsDraft.customModels[key];
          if (settingsDraft.providers) delete settingsDraft.providers[key];
          if (settingsDraft.keys) delete settingsDraft.keys[key];
          settingsDraft.deletedKeys = settingsDraft.deletedKeys || [];
          if (settingsDraft.deletedKeys.indexOf(key) < 0) settingsDraft.deletedKeys.push(key);
          if (settingsDraft.provider === key) {
            const fallback = allProviderIds(settingsDraft).find((k) => provConf(k, settingsDraft).model) || 'deepseek';
            settingsDraft.provider = fallback;
          }
          if (expandedModelCard === key) expandedModelCard = null;
          renderModelCards();
        };
        head.appendChild(del);
      }
      card.appendChild(head);

      if (open) {
        const body = document.createElement('div');
        body.className = 'mc-body';
        const grid = document.createElement('div');
        grid.className = 'mc-grid';

        if (isCustom) {
          const nameLabel = document.createElement('label');
          nameLabel.className = 'full';
          nameLabel.textContent = '名称';
          const nameInp = document.createElement('input');
          nameInp.type = 'text';
          nameInp.className = 'mc-name';
          nameInp.placeholder = '例如：硅基流动';
          nameInp.autocomplete = 'off';
          nameInp.spellcheck = false;
          nameInp.value = ((settingsDraft.customModels && settingsDraft.customModels[key] && settingsDraft.customModels[key].name) || '');
          nameInp.addEventListener('input', () => {
            if (!settingsDraft.customModels) settingsDraft.customModels = {};
            const prev = settingsDraft.customModels[key] || {};
            settingsDraft.customModels[key] = Object.assign({}, prev, { name: nameInp.value });
            refreshCardHead(card, key);
          });
          nameLabel.appendChild(nameInp);
          grid.appendChild(nameLabel);
        }

        const apiLabel = document.createElement('label');
        apiLabel.textContent = '协议';
        const apiSel = document.createElement('select');
        apiSel.className = 'mc-api';
        API_PROTOCOLS.forEach((p) => {
          const opt = document.createElement('option');
          opt.value = p;
          opt.textContent = (p === 'openai' ? 'OpenAI 兼容' : 'Anthropic');
          apiSel.appendChild(opt);
        });
        apiSel.value = ov.api;
        apiSel.addEventListener('change', () => {
          ensureDraftProvider(key).api = apiSel.value;
        });
        apiLabel.appendChild(apiSel);
        grid.appendChild(apiLabel);

        const baseLabel = document.createElement('label');
        baseLabel.className = 'full';
        baseLabel.textContent = 'API 地址';
        const baseInp = document.createElement('input');
        baseInp.type = 'text';
        baseInp.className = 'mc-base';
        baseInp.placeholder = 'https://api.example.com/v1';
        baseInp.autocomplete = 'off';
        baseInp.spellcheck = false;
        baseInp.value = ov.base;
        baseInp.addEventListener('input', () => {
          ensureDraftProvider(key).base = baseInp.value;
        });
        baseLabel.appendChild(baseInp);
        grid.appendChild(baseLabel);

        const keyLabel = document.createElement('label');
        keyLabel.className = 'full';
        keyLabel.textContent = 'API Key';
        const keyInp = document.createElement('input');
        keyInp.type = 'password';
        keyInp.className = 'mc-key';
        keyInp.placeholder = '读取中…';
        keyInp.autocomplete = 'off';
        keyInp.value = (settingsDraft.keys && settingsDraft.keys[key]) || '';
        let savedExists = false;
        let keyLoaded = false;
        const keyClear = document.createElement('button');
        keyClear.type = 'button';
        keyClear.className = 'mc-key-clear hidden';
        keyClear.textContent = '清除已保存的密钥';
        keyClear.title = '删除这个服务已保存的 API Key（保存设置后生效）';
        const syncKeyUi = () => {
          const deleted = (settingsDraft.deletedKeys || []).indexOf(key) >= 0;
          const hasSaved = savedExists && !deleted;
          keyClear.classList.toggle('hidden', !hasSaved);
          if (keyLoaded) keyInp.placeholder = hasSaved ? '已保存（留空不变）' : 'sk-…';
        };
        keyInp.addEventListener('input', () => {
          if (!settingsDraft.keys) settingsDraft.keys = {};
          const fresh = keyInp.value.trim();
          if (fresh) {
            settingsDraft.keys[key] = fresh;
            settingsDraft.deletedKeys = (settingsDraft.deletedKeys || []).filter((x) => x !== key);
          } else {
            delete settingsDraft.keys[key];
          }
          syncKeyUi();
        });
        keyClear.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!confirm('清除这个服务已保存的 API Key？')) return;
          if (settingsDraft.keys) delete settingsDraft.keys[key];
          if (!settingsDraft.deletedKeys) settingsDraft.deletedKeys = [];
          if (settingsDraft.deletedKeys.indexOf(key) < 0) settingsDraft.deletedKeys.push(key);
          keyInp.value = '';
          savedExists = false;
          syncKeyUi();
          keyInp.focus();
        };
        keyLabel.appendChild(keyInp);
        keyLabel.appendChild(keyClear);
        grid.appendChild(keyLabel);
        keyGet(key).then((saved) => {
          savedExists = !!saved;
          keyLoaded = true;
          if (!keyInp.isConnected) return;
          syncKeyUi();
        });
        body.appendChild(grid);

        const modelsBox = document.createElement('div');
        modelsBox.className = 'mc-models';
        const modelsHead = document.createElement('div');
        modelsHead.className = 'mc-models-h';
        modelsHead.textContent = '模型';
        modelsBox.appendChild(modelsHead);
        ov.models.forEach((m, idx) => {
          const row = document.createElement('div');
          row.className = 'mc-row';
          row.dataset.idx = String(idx);
          const rowMain = document.createElement('div');
          rowMain.className = 'mc-row-main';
          const pick = document.createElement('input');
          pick.type = 'radio';
          pick.className = 'mc-pick';
          pick.name = 'mc-pick-' + key;
          pick.title = '设为当前使用';
          const trimmed = (m || '').trim();
          pick.checked = active && !!trimmed && trimmed === ov.model;
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'mc-model';
          inp.placeholder = '例如 deepseek-chat';
          inp.autocomplete = 'off';
          inp.spellcheck = false;
          inp.value = m || '';
          const rowDel = document.createElement('button');
          rowDel.type = 'button';
          rowDel.className = 'mc-row-del';
          rowDel.textContent = '删除';
          rowDel.title = '删除这个模型';
          pick.addEventListener('change', () => {
            const val = (ov.models[idx] || '').trim();
            if (!val) {
              pick.checked = false;
              toast('先填写模型名');
              inp.focus();
              return;
            }
            ov.model = val;
            settingsDraft.provider = key;
            syncCardPicks();
          });
          let rowKey = trimmed;
          let pendingCap = (trimmed && ov.caps && ov.caps[trimmed]) ? ov.caps[trimmed] : null;
          inp.addEventListener('input', () => {
            const oldVal = rowKey;
            ov.models[idx] = inp.value;
            const newVal = inp.value.trim();
            // 模型改名时把已勾选的能力跟着搬过去（包括清空后重填名字的情况）
            if (oldVal !== newVal) {
              if (!ov.caps || typeof ov.caps !== 'object') ov.caps = {};
              let cap = pendingCap;
              if (oldVal && Object.prototype.hasOwnProperty.call(ov.caps, oldVal)) {
                cap = ov.caps[oldVal];
                delete ov.caps[oldVal];
              }
              if (newVal) {
                if (cap) ov.caps[newVal] = cap;
                pendingCap = null;
              } else {
                pendingCap = cap;
              }
              rowKey = newVal;
            }
            if (!ov.model || ov.model === oldVal) ov.model = newVal;
            refreshCardHead(card, key);
            syncCardPicks();
          });
          rowDel.addEventListener('click', () => {
            const removedName = (ov.models[idx] || '').trim();
            const wasCur = (ov.model === removedName);
            ov.models.splice(idx, 1);
            if (removedName && ov.caps && !ov.models.some((x) => (x || '').trim() === removedName)) {
              delete ov.caps[removedName];
            }
            if (!ov.models.length) ov.models.push('');
            if (wasCur) ov.model = ov.models.map((x) => x.trim()).find(Boolean) || '';
            expandedModelCard = key;
            renderModelCards();
          });
          const capsBar = document.createElement('div');
          capsBar.className = 'mc-caps';
          const capsHint = document.createElement('span');
          capsHint.className = 'mc-caps-hint';
          capsHint.textContent = '能力';
          capsBar.appendChild(capsHint);
          const makeCap = (capKey, label, title) => {
            const lab = document.createElement('label');
            lab.className = 'mc-cap';
            lab.title = title;
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'mc-cap-' + capKey;
            const nameNow = (ov.models[idx] || '').trim();
            const saved = (nameNow && ov.caps && ov.caps[nameNow] && typeof ov.caps[nameNow] === 'object') ? ov.caps[nameNow] : null;
            cb.checked = !!(saved && saved[capKey] === true);
            cb.addEventListener('change', () => {
              const nm = (ov.models[idx] || '').trim();
              if (!nm) {
                cb.checked = false;
                toast('先填写模型名，再勾选能力');
                inp.focus();
                return;
              }
              if (!ov.caps || typeof ov.caps !== 'object') ov.caps = {};
              const prev = (ov.caps[nm] && typeof ov.caps[nm] === 'object') ? ov.caps[nm] : {};
              const next = { vision: prev.vision === true, files: prev.files === true };
              next[capKey] = cb.checked;
              if (next.vision || next.files) ov.caps[nm] = next;
              else delete ov.caps[nm];
            });
            const txt = document.createElement('span');
            txt.textContent = label;
            lab.appendChild(cb);
            lab.appendChild(txt);
            return lab;
          };
          capsBar.appendChild(makeCap('vision', '图片识别', '勾选后，这个模型可以接收你上传的图片'));
          capsBar.appendChild(makeCap('files', '文件', '勾选后，这个模型可以接收纯文本文件、新版 Word 和 Excel 提取出的文字'));
          // 能力自检：真发一张极小纯色图，看这个模型到底能不能「看见」
          const probeBtn = document.createElement('button');
          probeBtn.type = 'button';
          probeBtn.className = 'mc-probe';
          probeBtn.textContent = '测图';
          probeBtn.title = '用一张 8×8 的纯色图片实测该模型的图片识别能力（会消耗一次极小的额度）';
          probeBtn.onclick = () => probeVision(key, (ov.models[idx] || '').trim(), probeBtn);
          capsBar.appendChild(probeBtn);
          rowMain.appendChild(pick);
          rowMain.appendChild(inp);
          rowMain.appendChild(rowDel);
          row.appendChild(rowMain);
          row.appendChild(capsBar);
          modelsBox.appendChild(row);
        });
        const addModelBtn = document.createElement('button');
        addModelBtn.type = 'button';
        addModelBtn.className = 'mc-add-model';
        addModelBtn.textContent = '＋ 添加模型';
        addModelBtn.onclick = () => {
          ov.models.push('');
          expandedModelCard = key;
          renderModelCards();
          const cardNow = findModelCard(key);
          if (cardNow) {
            const rows = cardNow.querySelectorAll('.mc-row');
            const last = rows[rows.length - 1];
            if (last) {
              const mi = last.querySelector('.mc-model');
              if (mi) mi.focus();
            }
          }
        };
        modelsBox.appendChild(addModelBtn);
        body.appendChild(modelsBox);
        const tip = document.createElement('p');
        tip.className = 'mc-tip';
        tip.textContent = '圆点选当前模型；密钥留空表示保持不变，也可点「清除已保存的密钥」；图片识别 / 文件按模型分别勾选。';
        body.appendChild(tip);
        card.appendChild(body);
      }
      box.appendChild(card);
    });
  }
  // ---------- 模型能力自检（图片识别） ----------
  // 测试图当场用 canvas 画一张 8×8 纯红方块，不读本地文件、不发任何用户数据。
  function probePngDataUrl() {
    try {
      const c = document.createElement('canvas');
      c.width = 8;
      c.height = 8;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 0, 8, 8);
      return c.toDataURL('image/png');
    } catch (e) {
      return '';
    }
  }
  // 真发一次非流式请求，根据返回内容判断模型能否识别图片；通过后自动把「图片识别」勾上
  async function probeVision(key, modelName, btn) {
    if (!isTauri()) { toast('能力自检只能在桌面或安卓客户端里用'); return; }
    if (!settingsDraft) return;
    const name = (modelName || '').trim();
    if (!name) { toast('先填写模型名，再测试'); return; }
    const conf = provConf(key, settingsDraft);
    if (!conf.base.trim()) { toast('先填写 API 地址'); return; }
    let liveKey = (settingsDraft.keys && settingsDraft.keys[key]) || '';
    const pendingCleared = (settingsDraft.deletedKeys || []).indexOf(key) >= 0;
    if (!String(liveKey).trim() && !pendingCleared) liveKey = await keyGet(key);
    if (!String(liveKey || '').trim()) { toast('先填写 API Key 再测试'); return; }
    const png = probePngDataUrl();
    if (!png) { toast('无法生成测试图片'); return; }
    const oldLabel = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '测试中…'; }
    try {
      const probeConf = { ...conf, key: String(liveKey).trim(), thinkingMode: 'off' };
      const probeMsg = {
        role: 'user',
        content: '这张图是纯色方块，请直接回答它是什么颜色（只回答一个颜色词）。',
        attachments: [{ kind: 'image', name: 'probe.png', dataUrl: png, mime: 'image/png', size: 0 }],
      };
      const req = buildRequest(probeConf, [probeMsg]);
      if (req && req.body) req.body.stream = false; // 非流式：一次返回完整 JSON，便于判定
      const Channel = window.__TAURI__.core.Channel;
      let acc = '';
      let errMsg = '';
      const onChunk = new Channel((chunk) => {
        if (typeof chunk !== 'string' || !chunk) return;
        if (chunk.startsWith('\u{1}ERR\u{1}')) {
          const parts = chunk.split('\u{1}');
          const body = parts.slice(3).join('\u{1}');
          errMsg = 'HTTP ' + parts[2] + (body ? '｜' + body.slice(0, 140) : '');
          return;
        }
        if (chunk.startsWith('\u{1}NET\u{1}')) { errMsg = chunk.slice(5); return; }
        acc += chunk;
      });
      await tauriInvoke('stream_proxy', {
        requestId: 'probe-' + uid(),
        url: req.url,
        headers: headersToPairs(req.headers),
        body: JSON.stringify(req.body),
        onChunk,
      });
      if (errMsg) {
        toast('图片识别实测未通过：' + errMsg, 5200);
        return;
      }
      const text = acc.trim();
      if (!text) { toast('图片识别实测未通过：模型没有返回任何内容', 4600); return; }
      // 模型明确表示看不到图 → 判定不支持
      if (/看不到|无法查看|无法识别|不能识别|不支持图片|cannot see|can't see|not able to see|unable to (?:view|see)/i.test(text)) {
        toast('该模型返回了「看不到图片」，判定不支持图片识别', 5000);
        return;
      }
      // 通过：自动勾上「图片识别」
      const ov = ensureDraftProvider(key);
      const nm = name;
      if (!ov.caps || typeof ov.caps !== 'object') ov.caps = {};
      const prev = (ov.caps[nm] && typeof ov.caps[nm] === 'object') ? ov.caps[nm] : {};
      ov.caps[nm] = { vision: true, files: prev.files === true };
      toast('图片识别实测通过（模型回答：' + text.slice(0, 40).replace(/\s+/g, ' ') + '），已自动勾选', 5200);
      renderModelCards();
    } catch (e) {
      toast('图片识别实测失败：' + ((e && e.message) || '未知错误'), 4600);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = oldLabel; }
    }
  }
  function addCustomProvider() {
    if (!settingsDraft) return;
    const id = uidCustom();
    if (!settingsDraft.customIds) settingsDraft.customIds = [];
    settingsDraft.customIds.push(id);
    if (!settingsDraft.customModels || typeof settingsDraft.customModels !== 'object') settingsDraft.customModels = {};
    settingsDraft.customModels[id] = { name: '' };
    if (!settingsDraft.providers || typeof settingsDraft.providers !== 'object') settingsDraft.providers = {};
    settingsDraft.providers[id] = { api: 'openai', base: '', model: '', models: [''], caps: {} };
    expandedModelCard = id;
    renderModelCards();
    const card = findModelCard(id);
    if (card) {
      const inp = card.querySelector('.mc-name');
      if (inp) inp.focus();
      card.scrollIntoView({ block: 'nearest' });
    }
  }
  function setSettingsTab(tab) {
    const valid = (tab === 'chat' || tab === 'appearance') ? tab : 'models';
    activeSettingsTab = valid;
    document.querySelectorAll('#settings-tabs .settings-tab').forEach((b) => {
      const on = b.dataset.tab === valid;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('#settings-panel .settings-pane').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.pane !== valid);
    });
    const modal = document.querySelector('#settings-panel .modal');
    if (modal) modal.scrollTop = 0;
  }
  function openSettings(tab) {
    closeMobileSidebar();
    settingsDraft = {
      provider: state.cfg.provider,
      providers: deepCopy(state.cfg.providers || {}),
      customIds: (state.cfg.customIds || []).slice(),
      customModels: deepCopy(state.cfg.customModels || {}),
      // 对话页字段也要放进草稿，否则打开设置时 select/textarea 会拿到 undefined（显示成 undefined，保存还会写坏配置）
      role: (ROLE_PROMPTS[state.cfg.role] !== undefined || state.cfg.role === 'custom') ? state.cfg.role : 'general',
      customPrompt: typeof state.cfg.customPrompt === 'string' ? state.cfg.customPrompt : '',
      theme: state.cfg.theme || 'follow',
      fontFamily: state.cfg.fontFamily || '',
      edgeGlow: state.cfg.edgeGlow !== false,
      temperature: cfgTemperature(),
      maxSendMsgs: cfgSendLimit(),
      ctxTokens: cfgCtxTokens(),
      maxTokens: cfgMaxTokens(),
      keys: {}, deletedKeys: [],
    };
    const ids = allProviderIds(settingsDraft);
    if (ids.indexOf(settingsDraft.provider) < 0) settingsDraft.provider = ids[0] || 'deepseek';
    expandedModelCard = settingsDraft.provider;
    themeOnOpen = state.cfg.theme;
    resolvedOnOpen = resolvedTheme(themeOnOpen);
    fontOnOpen = state.cfg.fontFamily || '';
    fillFontSelect(fontOnOpen);
    $('set-font').onchange = () => {
      applyFont($('set-font').value);
      updateFontPreview($('set-font').value);
    };
    $('set-role').value = settingsDraft.role || 'general';
    $('set-prompt').value = settingsDraft.customPrompt || '';
    $('set-prompt').disabled = settingsDraft.role !== 'custom';
    // 采样参数：填入草稿值并绑定温度滑块的实时读数
    $('set-temp').value = String(settingsDraft.temperature);
    $('set-send-limit').value = String(settingsDraft.maxSendMsgs);
    $('set-ctx-tokens').value = String(settingsDraft.ctxTokens);
    $('set-max-tokens').value = String(settingsDraft.maxTokens);
    updateTempLabel();
    $('set-temp').oninput = () => {
      settingsDraft.temperature = Number($('set-temp').value);
      updateTempLabel();
    };
    $('set-edge-glow').checked = state.cfg.edgeGlow !== false;
    $('set-theme').value = themeOnOpen;
    renderThemeCards(themeOnOpen);
    renderModelCards();
    setSettingsTab(tab || 'models');
    $('settings-panel').classList.remove('hidden');
  }
  // 温度滑块读数（0~2，实时显示语义提示）
  function updateTempLabel() {
    const el = $('set-temp-val');
    const inp = $('set-temp');
    if (!el || !inp) return;
    const n = Number(inp.value);
    const v = Number.isFinite(n) ? n : DEFAULT_TEMPERATURE;
    const tip = v <= 0.3 ? '更稳定、更贴近原话' : (v >= 1 ? '更发散、更有创意' : '越低越稳，越高越发散');
    el.textContent = v.toFixed(2) + ' · ' + tip;
  }
  function renderThemeCards(selected) {
    const box = $('theme-cards');
    if (!box) return;
    if (!box.dataset.ready) {
      box.innerHTML = THEME_PREVIEW_ORDER.map(themeCardHtml).join('');
      box.dataset.ready = '1';
    }
    const mark = (v) => {
      box.querySelectorAll('.theme-card').forEach((c) => {
        const on = c.dataset.v === v;
        c.classList.toggle('sel', on);
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    };
    mark(selected);
    // 点卡片即时预览（只改页面，不写配置；保存后才落盘）
    box.onclick = (ev) => {
      const card = ev.target.closest('.theme-card');
      if (!card) return;
      const v = card.dataset.v;
      const preview = resolvedTheme(v);
      document.documentElement.setAttribute('data-theme', preview);
      syncSystemBars(preview);
      $('set-theme').value = v;
      mark(v);
    };
  }
  function restoreTheme() {
    document.documentElement.setAttribute('data-theme', resolvedOnOpen);
    syncSystemBars(resolvedOnOpen);
  }
  function closeSettings() {
    settingsDraft = null;
    expandedModelCard = null;
    restoreTheme();
    applyFont(fontOnOpen);   // 取消：恢复打开设置时的字体
    $('settings-panel').classList.add('hidden');
  }
  async function saveSettings() {
    if (!settingsDraft) return;
    // 所有改动都直接写在 settingsDraft 上；这里只做一次规范化，避免旧界面字段回写覆盖新值
    const providers = {};
    Object.keys(settingsDraft.providers || {}).forEach((key) => {
      const src = settingsDraft.providers[key] || {};
      const def = providerDefault(key);
      const models = [];
      (Array.isArray(src.models) ? src.models : []).forEach((m) => {
        const s = (typeof m === 'string' ? m : '').trim();
        if (s && models.indexOf(s) < 0) models.push(s);
      });
      let cur = (typeof src.model === 'string' ? src.model.trim() : '');
      if (cur && models.indexOf(cur) < 0) models.unshift(cur);
      if (!cur) cur = models[0] || '';
      const rawCaps = (src.caps && typeof src.caps === 'object' && !Array.isArray(src.caps)) ? src.caps : {};
      const caps = {};
      models.forEach((m) => {
        const rc = rawCaps[m];
        if (rc && typeof rc === 'object') {
          const vision = rc.vision === true;
          const files = rc.files === true;
          if (vision || files) caps[m] = { vision: vision, files: files };
        }
      });
      providers[key] = {
        api: API_PROTOCOLS.indexOf(src.api) >= 0 ? src.api : def.api,
        base: (typeof src.base === 'string' ? src.base.trim() : def.base),
        model: cur,
        models: models,
        caps: caps,
      };
    });
    const customIds = (settingsDraft.customIds || []).filter(isCustomKey);
    const customModels = {};
    customIds.forEach((id) => {
      const rawName = settingsDraft.customModels && settingsDraft.customModels[id] && settingsDraft.customModels[id].name;
      customModels[id] = { name: (typeof rawName === 'string' && rawName.trim()) ? rawName.trim() : '自定义模型' };
      if (!providers[id]) providers[id] = { api: 'openai', base: '', model: '', models: [], caps: {} };
    });
    const pendingKeys = Object.assign({}, settingsDraft.keys || {});
    const pendingDeletes = (settingsDraft.deletedKeys || []).slice();
    const chosen = settingsDraft.provider;
    const chosenOk = (PROVIDERS[chosen] && !isCustomKey(chosen)) || (isCustomKey(chosen) && customIds.indexOf(chosen) >= 0);
    // 提交草稿到运行时配置
    state.cfg.providers = providers;
    state.cfg.customIds = customIds;
    state.cfg.customModels = customModels;
    state.cfg.provider = chosenOk ? chosen : 'deepseek';
    const roleVal = $('set-role').value;
    state.cfg.role = (ROLE_PROMPTS[roleVal] !== undefined || roleVal === 'custom') ? roleVal : 'general';
    state.cfg.customPrompt = String($('set-prompt').value || '').trim();
    state.cfg.fontFamily = $('set-font').value || '';
    applyFont(state.cfg.fontFamily);
    state.cfg.edgeGlow = !!$('set-edge-glow').checked;
    updateEdgeGlow();
    // 采样参数：从界面读，越界自动夹回合理区间
    const readNum = (id, d, lo, hi) => {
      const n = Number($(id).value);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
    };
    state.cfg.temperature = Math.round(readNum('set-temp', DEFAULT_TEMPERATURE, 0, 2) * 100) / 100;
    state.cfg.maxSendMsgs = Math.round(readNum('set-send-limit', DEFAULT_SEND_MSGS, 4, 500));
    state.cfg.ctxTokens = Math.round(readNum('set-ctx-tokens', DEFAULT_CTX_TOKENS, 1000, 2000000));
    state.cfg.ctxBudgetRev = CTX_SETTINGS_REV;
    state.cfg.maxTokens = Math.round(readNum('set-max-tokens', DEFAULT_MAX_TOKENS, 256, 65536));
    syncLegacyThinkingFields();
    saveConfig();
    // 主题即时生效（applyTheme 会写 paint 缓存与配置）
    applyTheme($('set-theme').value);
    settingsDraft = null;
    expandedModelCard = null;
    updateModelBadge();
    updateThinkToggle();
    renderModelMenu();
    updateCtxEst();
    $('settings-panel').classList.add('hidden');
    // 等密钥写入/删除全部完成再提示：先删后写，避免“删服务后又被并发保存写回密钥”
    const results = [];
    for (const id of pendingDeletes) {
      if (String(pendingKeys[id] || '').trim()) continue; // 同一个服务又填了新密钥，不删
      results.push(await keyDelete(id));
    }
    for (const id of Object.keys(pendingKeys)) {
      const v = String(pendingKeys[id] || '').trim();
      if (v) results.push(await keySave(id, v));
    }
    const allOk = results.every(Boolean);
    // 密钥状态可能刚变化：立即重算并刷新引导语，避免「填过了提示还在、必须重启才消失」
    await refreshKeyReady();
    const curSession = currentSession();
    // 模型可能刚改过：重绘一次当前会话，让每条回复的用量和顶栏累计立刻按新模型刷新
    if (curSession) renderChat({ preserveScroll: true });
    updateSessionUsage();
    toast(allOk ? '设置已保存' : '设置已保存，但部分密钥写入失败，请重新填写后保存', allOk ? 2200 : 3800);
  }

  // ---------- 顶栏模型切换器 ----------
  // 侧栏折叠：写到 html 的 data-sidebar，CSS 据此滑动侧栏；状态持久化到 cfg
  function applySidebar() {
    document.documentElement.setAttribute('data-sidebar', state.cfg.sidebarCollapsed ? 'collapsed' : 'expanded');
    const t = $('btn-sidebar-toggle');
    if (t) t.title = state.cfg.sidebarCollapsed ? '展开侧栏' : '收起侧栏';
  }

  // 移动端：窄屏下侧栏是浮层，展开时会盖上半透明遮罩(scrim)并拦截点击。
  // 因此窄屏一律强制收起侧栏，避免遮罩误触发导致"界面发灰、点不动"。
  // 高度交给 CSS 的 dvh + Android 的 adjustResize，不用 visualViewport 写死像素
  // （真机上 visualViewport.height 与布局高度不一致，会把输入框顶出屏幕）。
  function enforceNarrowSidebar() {
    if (window.innerWidth <= 860 && !state.cfg.sidebarCollapsed) {
      state.cfg.sidebarCollapsed = true;
      applySidebar();
    }
  }
  function onViewportResize() {
    enforceNarrowSidebar();
    placeModelSwitch();
    syncComposerHeight();
  }
  function toggleSidebar() {
    state.cfg.sidebarCollapsed = !state.cfg.sidebarCollapsed;
    applySidebar();
    saveConfig();
  }
  function updateModelBadge() {
    const c = provConf(state.cfg.provider);
    const label = c.name + ' · ' + (c.model || '未填模型');
    $('model-badge').innerHTML = escapeHtml(label) + '<span class="model-caret" aria-hidden="true">▾</span>';
    $('model-badge').title = '点击切换当前模型（当前：' + c.name + '）';
    const top = $('topbar-model');
    if (top) top.textContent = label;
    updateAttachButtons();
    updateThinkToggle();
  }
  function updateThinkToggle() {
    const btn = $('think-toggle');
    if (!btn) return;
    const conf = provConf(state.cfg.provider);
    const cap = thinkingCapability(conf);
    const label = btn.querySelector('#think-toggle-label') || btn.querySelector('span');
    const mode = effectiveThinkingMode(Object.assign({}, conf, { thinkingMode: state.cfg.thinkingMode }));
    const locked = !cap.capable || cap.alwaysOn;
    const shownMode = !cap.capable ? 'off' : (cap.alwaysOn ? 'on' : mode);
    btn.classList.remove('hidden');
    btn.classList.toggle('locked', locked);
    btn.classList.toggle('on', shownMode === 'on');
    btn.classList.toggle('auto', !locked && shownMode === 'auto');
    btn.setAttribute('aria-pressed', shownMode === 'on' ? 'true' : 'false');
    if (label) {
      label.textContent = !cap.capable
        ? '思考：不支持'
        : (cap.alwaysOn ? '思考：始终开启' : '思考：' + (shownMode === 'on' ? '开启' : (shownMode === 'off' ? '关闭' : '自动')));
    }
    if (!cap.capable) {
      btn.title = '当前模型不支持思考模式';
    } else if (cap.alwaysOn) {
      btn.title = '当前模型始终进行深度思考，无法关闭';
    } else if (shownMode === 'auto') {
      btn.title = '自动：由模型决定是否深度思考；点击切换为开启';
    } else if (shownMode === 'on') {
      btn.title = '开启：请求模型进行深度思考；点击切换为关闭';
    } else {
      btn.title = '关闭：请求模型不进行深度思考；点击切换为自动';
    }
  }
  function renderModelMenu() {
    const menu = $('model-menu');
    menu.innerHTML = '<div class="mm-title">切换当前模型</div>';
    const ids = allProviderIds();
    const presets = Object.keys(PROVIDERS).filter((k) => k !== 'custom');
    // 只列出真正填了模型名的条目；没配置的预设/空自定义不再出现在切换器里
    const groups = [];
    ids.forEach((id) => {
      const c = provConf(id);
      const raw = (c.models && c.models.length ? c.models : (c.model ? [c.model] : []));
      const models = [];
      raw.forEach((m) => {
        const s = String(m || '').trim();
        if (s && models.indexOf(s) < 0) models.push(s);
      });
      if (models.length) groups.push({ id: id, c: c, models: models });
    });
    const presetGroups = groups.filter((g) => presets.indexOf(g.id) >= 0);
    const customGroups = groups.filter((g) => presets.indexOf(g.id) < 0);
    const addGroup = (g) => {
      g.models.forEach((m) => {
        const active = g.id === state.cfg.provider && m === (g.c.model || '');
        const item = document.createElement('div');
        item.className = 'mm-item' + (active ? ' active' : '');
        item.dataset.id = g.id;
        item.dataset.model = m;
        item.innerHTML =
          '<span class="mm-check">' + (active ? '✓' : '') + '</span>' +
          '<span class="mm-name">' + escapeHtml(g.c.name) + (g.models.length > 1 ? '<span class="mm-count">' + g.models.length + '</span>' : '') + '</span>' +
          '<span class="mm-model">' + escapeHtml(m) + '</span>';
        item.onclick = () => switchModel(g.id, m);
        menu.appendChild(item);
      });
    };
    presetGroups.forEach(addGroup);
    if (presetGroups.length && customGroups.length) {
      const sep = document.createElement('div'); sep.className = 'mm-sep'; menu.appendChild(sep);
    }
    if (customGroups.length) {
      const t = document.createElement('div'); t.className = 'mm-title'; t.textContent = '自定义模型'; menu.appendChild(t);
      customGroups.forEach(addGroup);
    }
    if (!groups.length) {
      const empty = document.createElement('div'); empty.className = 'mm-empty'; empty.textContent = '还没有可用模型，请先在设置里填写。'; menu.appendChild(empty);
    }
    const manage = document.createElement('div');
    manage.className = 'mm-item mm-manage';
    manage.innerHTML = '<span class="mm-check">⚙</span><span class="mm-name">管理模型…</span>';
    manage.onclick = () => { $('model-menu').classList.add('hidden'); openSettings('models'); };
    menu.appendChild(manage);
  }
  function switchModel(id, model) {
    const c = provConf(id);
    const target = typeof model === 'string' ? model.trim() : c.model;
    const models = (c.models || []).slice();
    if (target && models.indexOf(target) < 0) models.push(target);
    const nextModel = target || c.model || '';
    if (id === state.cfg.provider && nextModel === c.model) {
      $('model-menu').classList.add('hidden');
      return;
    }
    state.cfg.provider = id;
    if (nextModel) {
      const prev = (state.cfg.providers && state.cfg.providers[id]) || {};
      state.cfg.providers = state.cfg.providers || {};
      state.cfg.providers[id] = Object.assign({}, prev, {
        api: prev.api || c.api,
        base: typeof prev.base === 'string' ? prev.base : c.base,
        model: nextModel,
        models: models,
      });
    }
    syncLegacyThinkingFields();
    saveConfig();
    updateModelBadge();
    renderModelMenu();
    $('model-menu').classList.add('hidden');
    const nc = provConf(id);
    toast('已切换到 ' + nc.name + (nc.model ? ' · ' + nc.model : ''));
    // 切换服务商后密钥状态可能变化，重算并刷新空会话引导语
    refreshKeyReady().then(() => {
      const cur = currentSession();
      if (cur && !cur.messages.length) renderChat({ preserveScroll: true });
    });
  }

  function clearCurrentChat() {
    if (state.generating) { toast('AI 正在回复中，请先停止生成'); return; }
    if (state.compacting) { toast('正在压缩上下文，请稍候'); return; }
    const s = currentSession();
    if (!s || !s.messages.length) return;
    if (!confirm('清空当前对话的消息？')) return;
    s.messages = [];
    clearContextSummary(s);
    delete state.promptBaselines[s.id];
    state.visibleCount = RENDER_PAGE_MSGS;
    s.updatedAt = Date.now();
    saveSessions();
    renderSessions();
    renderChat();
  }
  function pickImportFile() {
    $('import-file').value = '';
    $('import-file').click();
  }

  // ---------- 事件绑定 ----------
  function closeSessionTools() {
    const m = $('session-tools-menu');
    if (m) m.classList.add('hidden');
    const b = $('btn-session-tools');
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  function bind() {
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    $('send-btn').onclick = () => { if (state.generating) stopGeneration(); else sendMessage(); };
    $('input').addEventListener('input', scheduleComposerUpdate);
    $('input').addEventListener('keydown', (e) => {
      // 中文/日文输入法选词时按 Enter 只是上屏，不能当成发送
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    });
    // 输入框直接粘贴截图/图片
    $('input').addEventListener('paste', (e) => {
      const files = e.clipboardData && e.clipboardData.files ? Array.from(e.clipboardData.files) : [];
      const images = files.filter((f) => f && /^image\//.test(f.type || ''));
      if (!images.length) return;
      e.preventDefault();
      if (!ensureAttachCapability('image')) return;
      handleAttachFiles('image', images);
    });
    on('btn-attach-image', () => {
      if (!ensureAttachCapability('image')) return;
      const fi = $('attach-image-input');
      if (fi) { fi.value = ''; fi.click(); }
    });
    on('btn-attach-file', () => {
      if (!ensureAttachCapability('text')) return;
      const fi = $('attach-file-input');
      if (fi) { fi.value = ''; fi.click(); }
    });
    // 手机端附件入口收成一个「＋ 附件」按钮，菜单里选图片 / 文件
    const attachPlus = $('btn-attach-plus');
    const attachMenu = $('attach-menu');
    if (attachPlus && attachMenu) {
      attachPlus.addEventListener('click', (e) => {
        e.stopPropagation();
        attachMenu.classList.toggle('hidden');
      });
    }
    on('attach-menu-image', () => {
      if (attachMenu) attachMenu.classList.add('hidden');
      const b = $('btn-attach-image');
      if (b) b.click();
    });
    on('attach-menu-file', () => {
      if (attachMenu) attachMenu.classList.add('hidden');
      const b = $('btn-attach-file');
      if (b) b.click();
    });
    const toolsBtn = $('btn-session-tools');
    const toolsMenu = $('session-tools-menu');
    if (toolsBtn && toolsMenu) {
      toolsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const show = toolsMenu.classList.contains('hidden');
        toolsMenu.classList.toggle('hidden', !show);
        toolsBtn.setAttribute('aria-expanded', show ? 'true' : 'false');
      });
      toolsMenu.querySelectorAll('button').forEach((b) => {
        b.addEventListener('click', () => closeSessionTools());
      });
    }
    const imgInput = $('attach-image-input');
    if (imgInput) imgInput.addEventListener('change', (e) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      handleAttachFiles('image', files);
    });
    const fileInput = $('attach-file-input');
    if (fileInput) fileInput.addEventListener('change', (e) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      handleAttachFiles('text', files);
    });
    on('new-chat', newSession);
    on('btn-new-top', newSession);
    on('btn-compact', compactContext);
    on('compact-cancel', cancelCompaction);
    on('btn-session-manage', openSessionManager);
    on('btn-sidebar-toggle', toggleSidebar);
    const scrim = $('sidebar-scrim');
    if (scrim) scrim.onclick = () => { if (isNarrowScreen() && !state.cfg.sidebarCollapsed) toggleSidebar(); };
    const sSearch = $('session-search');
    if (sSearch) {
      sSearch.addEventListener('input', () => {
        state.searchQuery = sSearch.value || '';
        renderSessions();
      });
      sSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && sSearch.value) {
          e.stopPropagation();
          sSearch.value = '';
          state.searchQuery = '';
          renderSessions();
        }
      });
    }
    on('scroll-bottom', () => scrollBottom(true));
    // 手机端没有悬停提示：点一下上下文用量就把它弹成 toast，方便看清是否省略了较早消息
    on('ctx-est', () => {
      const el = $('ctx-est');
      if (el && el.title) toast(el.title, 5200);
    });
    const chatBox = $('chat');
    if (chatBox) chatBox.addEventListener('scroll', onChatScroll, { passive: true });
    // 拖拽文件到对话区：按类型分流到图片 / 文件两条既有附件通道（能力未开启时由 handleAttachFiles 给提示）
    if (chatBox) {
      let dragDepth = 0;
      const dragHasFiles = (e) => {
        const dt = e.dataTransfer;
        if (!dt) return false;
        const types = Array.prototype.slice.call(dt.types || []);
        return types.indexOf('Files') >= 0;
      };
      const dropEnd = () => { dragDepth = 0; chatBox.classList.remove('dropping'); };
      chatBox.addEventListener('dragenter', (e) => {
        if (!dragHasFiles(e)) return;
        e.preventDefault();
        dragDepth++;
        chatBox.classList.add('dropping');
      });
      chatBox.addEventListener('dragover', (e) => {
        if (!dragHasFiles(e)) return;
        e.preventDefault();
        try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      });
      chatBox.addEventListener('dragleave', (e) => {
        if (!dragHasFiles(e)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (!dragDepth) chatBox.classList.remove('dropping');
      });
      chatBox.addEventListener('drop', (e) => {
        if (!dragHasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        dropEnd();
        const files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
        if (!files.length) return;
        const imgs = [];
        const docs = [];
        files.forEach((f) => {
          const isImg = IMAGE_MIME_TYPES.indexOf(f.type) >= 0 || /\.(png|jpe?g|webp|gif)$/i.test(f.name || '');
          if (isImg) imgs.push(f); else docs.push(f);
        });
        if (imgs.length) handleAttachFiles('image', imgs);
        if (docs.length) handleAttachFiles('text', docs);
      });
      // 拖到窗口其它位置时拦住默认行为，避免 WebView 直接把文件当页面打开
      window.addEventListener('dragover', (e) => { if (dragHasFiles(e)) e.preventDefault(); });
      window.addEventListener('drop', (e) => { if (dragHasFiles(e)) { e.preventDefault(); dropEnd(); } });
    }
    on('btn-clear', clearCurrentChat);
    on('sb-clear', clearCurrentChat);
    on('btn-export', exportCurrentChat);
    on('sb-export', exportCurrentChat);
    on('btn-backup', exportBackup);
    on('sb-backup', exportBackup);
    on('btn-restore', pickImportFile);
    on('sb-restore', pickImportFile);
    $('import-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importBackup(f);
    });
    on('btn-settings', () => openSettings('models'));
    on('save-settings', saveSettings);
    on('btn-theme', () => openSettings('appearance'));
    on('model-add', addCustomProvider);
    document.querySelectorAll('#settings-tabs .settings-tab').forEach((b) => {
      b.onclick = () => setSettingsTab(b.dataset.tab);
    });
    // AI 回复中的链接交给系统浏览器打开（Android 直接 target=_blank 可能把 WebView 导航走或没反应）
    $('chat-inner').addEventListener('click', (e) => {
      // 代码块「复制」按钮：优先用现代剪贴板，失败回退 execCommand
      const codeBtn = e.target && e.target.closest ? e.target.closest('.code-copy') : null;
      if (codeBtn) {
        const pre = codeBtn.closest('pre');
        const codeEl = pre ? pre.querySelector('code') : null;
        // 取代码正文：优先 <code>，没有时从 <pre> 里剔掉按钮文字
        const codeText = codeEl ? codeEl.textContent : (pre ? pre.textContent.replace(/复制$/, '') : '');
        copyToClipboard(String(codeText || '')).then((ok) => {
          if (!ok) { toast('复制失败，请手动选中代码复制'); return; }
          const old = codeBtn.textContent;
          codeBtn.textContent = '已复制';
          codeBtn.classList.add('copied');
          setTimeout(() => { codeBtn.textContent = old; codeBtn.classList.remove('copied'); }, 1400);
        });
        return;
      }
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (!/^https?:\/\//i.test(href)) return;
      e.preventDefault();
      openExternal(href);
    });
    // 输入区模型切换器：点 badge 展开/收起，点外面关闭
    $('model-badge').onclick = (e) => {
      e.stopPropagation();
      renderModelMenu();
      $('model-menu').classList.toggle('hidden');
    };
    $('model-menu').onclick = (e) => e.stopPropagation();
    // 思考模式开关：自动 → 开启 → 关闭 → 自动，即时持久化
    $('think-toggle').onclick = () => {
      const c = provConf(state.cfg.provider);
      const cap = thinkingCapability(c);
      if (!cap.capable) { toast('当前模型不支持思考模式'); return; }
      if (cap.alwaysOn) { toast('当前模型始终思考，无法关闭'); return; }
      const cur = normalizeThinkingMode(state.cfg.thinkingMode);
      const next = cur === 'auto' ? 'on' : (cur === 'on' ? 'off' : 'auto');
      state.cfg.thinkingMode = next;
      syncLegacyThinkingFields();
      saveConfig();
      updateThinkToggle();
      if (next === 'auto') toast('思考模式：自动（由模型决定）');
      else if (next === 'on') toast('思考模式：已开启');
      else toast('思考模式：已关闭');
    };
    document.addEventListener('click', () => {
      const mm = $('model-menu');
      if (mm) mm.classList.add('hidden');
      closeSessionTools();
      const am = $('attach-menu');
      if (am) am.classList.add('hidden');
    });
    document.querySelectorAll('[data-close]').forEach((el) => {
      el.onclick = () => {
        const p = $(el.dataset.close);
        if (p === $('settings-panel')) closeSettings();
        else p.classList.add('hidden');
      };
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('settings-panel').classList.contains('hidden')) closeSettings();
        else if ($('session-manager') && !$('session-manager').classList.contains('hidden')) $('session-manager').classList.add('hidden');
        else if ($('attachment-viewer') && !$('attachment-viewer').classList.contains('hidden')) {
          $('attachment-viewer').classList.add('hidden');
          if ($('att-viewer-body')) $('att-viewer-body').innerHTML = '';
        }
        else if ($('attach-menu') && !$('attach-menu').classList.contains('hidden')) $('attach-menu').classList.add('hidden');
        else if ($('session-tools-menu') && !$('session-tools-menu').classList.contains('hidden')) closeSessionTools();
        else if (state.compacting) cancelCompaction();
        else $('model-menu').classList.add('hidden');
      }
    });
    // 主题窗口卡片的事件绑定在 renderThemeCards() 里，每次打开设置时按当前主题重绘选中态
    $('set-role').onchange = () => {
      $('set-prompt').disabled = $('set-role').value !== 'custom';
    };
  }

  // ---------- 窄屏：把模型切换器搬到顶栏，最大化输入区空间 ----------
  function placeModelSwitch() {
    const sw = document.querySelector('.model-switch');
    const slot = $('topbar-model-slot');
    const toolbar = document.querySelector('.composer-toolbar');
    const topModel = $('topbar-model');
    if (!sw || !slot || !toolbar) return;
    const narrow = window.matchMedia('(max-width: 860px)').matches;
    // 移动端输入框较窄，长提示语会折行被截断；改用简短占位符
    const inp = $('input');
    if (inp) inp.placeholder = narrow ? '输入消息…' : '输入消息... Enter 发送，Shift+Enter 换行';
    if (narrow) {
      // 窄屏：移入顶栏占位处，隐藏原来只读的模型文字
      if (sw.parentElement !== slot) slot.appendChild(sw);
      if (topModel) topModel.style.display = 'none';
    } else {
      // 宽屏：移回输入工具条最前，恢复顶栏只读文字
      const first = toolbar.firstElementChild;
      if (sw.parentElement !== toolbar) toolbar.insertBefore(sw, first);
      if (topModel) topModel.style.display = '';
    }
  }

  // ---------- 启动 ----------
  // 窗口「亮出来」的时机归前端控制（对齐简记）：
  // 桌面端窗口创建时 visible:false（见 src-tauri/tauri.conf.json；Android 由
  // tauri.android.conf.json 保持 visible:true），
  // 等主题 / 字体 / 侧栏 / 首屏消息都落到 DOM 后再让 Rust 侧 show()。
  // 这样用户看到的第一帧就是成品外观，不会再出现「WebView2 白底 → 浅色界面 → 暗色界面」的白屏闪动。
  // 后端另有 3s 看门狗（大于前端配置 800ms + 会话 1200ms 的启动等待上限）兜底，前端脚本异常时窗口也不会一直不显示。
  let windowShown = false;
  function notifyReady() {
    if (windowShown) return;
    windowShown = true;
    try {
      const p = tauriInvoke('frontend_ready', {});
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  }
  // init 若在 notifyReady 之前抛异常，窗口只能等看门狗。这里兜底：任何未捕获脚本错误都触发一次（幂等），让窗口立刻可操作。
  window.addEventListener('error', () => { try { notifyReady(); } catch (e) {} });

  // 单版本标题统一为「简聊」；原基础版隐藏陪伴/记忆入口、回退暮色主题的逻辑已随单版本合并移除。
  function applyProfile() {
    if ($('app-name')) $('app-name').textContent = APP_TITLE;
    updateTopbarTitle();
    if (document.title && document.title.indexOf('简聊') === 0) document.title = APP_TITLE;
  }

  // 安卓系统返回键：先关弹窗/菜单/侧栏，再停生成，最后才交回系统退出应用（由 MainActivity 调用）
  function handleAndroidBack() {
    const tm = $('session-tools-menu');
    if (tm && !tm.classList.contains('hidden')) { closeSessionTools(); return true; }
    const am = $('attach-menu');
    if (am && !am.classList.contains('hidden')) { am.classList.add('hidden'); return true; }
    const sp = $('settings-panel');
    if (sp && !sp.classList.contains('hidden')) { closeSettings(); return true; }
    const sm = $('session-manager');
    if (sm && !sm.classList.contains('hidden')) { sm.classList.add('hidden'); return true; }
    const av = $('attachment-viewer');
    if (av && !av.classList.contains('hidden')) {
      av.classList.add('hidden');
      if ($('att-viewer-body')) $('att-viewer-body').innerHTML = '';
      return true;
    }
    const mm = $('model-menu');
    if (mm && !mm.classList.contains('hidden')) { mm.classList.add('hidden'); return true; }
    if (isNarrowScreen() && !state.cfg.sidebarCollapsed) { toggleSidebar(); return true; }
    if (state.compacting) { cancelCompaction(); return true; }
    if (state.generating) { stopGeneration(); toast('已停止生成'); return true; }
    return false;
  }
  window.__jianliaoHandleBack = handleAndroidBack;

  async function init() {
    loadConfig();
    // 配置下沉：等 config.json（权威源）合并完成再应用主题/字体/侧栏，最多等 800ms 防止异常卡住首屏
    // 超时后 init 按缓存继续，迟到的读盘结果直接作废（token.cancelled），不再覆盖用户可能已经改过的配置。
    const cfgToken = { cancelled: false, timedOut: false };
    await Promise.race([
      hydrateConfigFromStore(cfgToken).catch(() => false),
      new Promise((r) => setTimeout(() => { cfgToken.timedOut = true; cfgToken.cancelled = true; r(); }, 800)),
    ]);
    loadSessions();
    // 会话下沉到本地磁盘：等 sessions.json 读完/迁移完再首屏渲染，避免先闪旧缓存。
    // 超时后继续用缓存初始化；迟到的磁盘结果由 hydrateSessionsFromStore 负责合并，不会覆盖用户新建的会话。
    const sessToken = { timedOut: false };
    await Promise.race([
      hydrateSessionsFromStore(sessToken).catch(() => false),
      new Promise((r) => setTimeout(() => { sessToken.timedOut = true; r(); }, 1200)),
    ]);
    applyProfile();
    // 初始化阶段只应用主题，不写回配置：此时磁盘权威配置可能还没读完/失败回退缓存，不能抢先覆盖 config.json
    applyTheme(state.cfg.theme, false);
    applyFont(state.cfg.fontFamily);
    // 先按屏幕宽度收窄侧栏，再应用，避免窄屏首帧被遮罩盖住。
    if (window.innerWidth <= 860) state.cfg.sidebarCollapsed = true;
    applySidebar();
    bind();
    placeModelSwitch();
    syncComposerHeight();
    if (window.ResizeObserver) {
      try { new ResizeObserver(syncComposerHeight).observe($('composer')); } catch (e) {}
    }
    window.addEventListener('resize', onViewportResize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onViewportResize);
    }
    updateModelBadge();
    updateThinkToggle();
    // 密钥状态要在首次渲染对话区之前定下来，空会话引导语才能显示正确版本
    await refreshKeyReady();
    if (!state.sessions.length) newSession();
    else { renderSessions(); renderChat(); }
    updateSendBtn();
    bootDone = true;
    // 主题、字体、侧栏、首屏内容都已落到 DOM → 通知后端亮出窗口（只亮一次；非 Tauri 环境自动跳过）
    notifyReady();
    // DPAPI 自检：Rust 侧 bootstrap 返回 dpapi_ok；密钥存储失败时保存会明确报错
    try {
      const b = await tauriInvoke('bootstrap', {});
      if (b && b.dpapiOk === false) {
        addSysMsg('密钥存储自检失败：暂时无法安全保存 API Key，请检查程序是否完整。', true);
      }
    } catch (e) { /* 非 Tauri 环境（纯浏览器调试）跳过 */ }
    // 空会话的 API Key 引导语已改由 renderChat() 按 state.keyReady 动态生成（保存设置后即时刷新）
  }

  init();

  // 调试导出（发布版不携带）
  // window.__JIANLIAO__ = { state, PROVIDERS, provConf };
})();
