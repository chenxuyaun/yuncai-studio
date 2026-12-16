//! 在线提示词库：从云章服务端按需搜索并取回提示词。
//!
//! 接口（已用真实请求确认）：
//!
//! ```text
//! GET {YZ_PROMPT_API}/api/library/prompts?q=&category=&offset=&limit=
//! Authorization: Bearer <YZ_PROMPT_TOKEN>
//! → { total, categories: [{name, count}], items: [{id, title, category, prompt, curated, source}] }
//! ```
//!
//! 约定：
//! - **只读**。库里有什么就显示什么，不在本地改/删服务端数据。
//! - 令牌只从环境变量或令牌文件读，**不写盘、不进日志**（与媒体桥同一套规矩）。
//! - 网络请求必须在工作线程里跑：UI 线程只调 [`PromptLoader::poll`] 取结果。

use std::sync::mpsc;

/// 服务基地址（登录/注册与提示词库共用），`YZ_PROMPT_API` 可覆盖。
pub fn api_base_url() -> String {
    std::env::var("YZ_PROMPT_API")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "https://yuncai.site/muse-api".to_owned())
}

/// 令牌从哪来的。界面要如实显示，否则用户改了凭据却没生效会一头雾水。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenOrigin {
    /// 没有令牌。
    None,
    /// 来自 `YZ_PROMPT_TOKEN` / `YZ_PROMPT_TOKEN_FILE`（优先级最高）。
    Env,
    /// 来自 Windows 凭据管理器。
    CredentialStore,
}

/// 提示词库连接配置。
#[derive(Clone, Debug, PartialEq)]
pub struct PromptConfig {
    pub base_url: String,
    pub token: String,
    origin: TokenOrigin,
}

impl PromptConfig {
    /// 解析顺序：环境变量 → 系统凭据 → 空。
    ///
    /// 环境变量优先是有意的：临时换账号/CI 里跑，不该被存在系统里的旧令牌挡住。
    /// 两种情况都会在设置面板里标出来。
    pub fn resolve() -> Self {
        let base_url = api_base_url();
        if let Some(token) = env_token() {
            return Self {
                base_url,
                token,
                origin: TokenOrigin::Env,
            };
        }
        if let Some(token) = crate::credentials::load_prompt_token() {
            return Self {
                base_url,
                token,
                origin: TokenOrigin::CredentialStore,
            };
        }
        Self {
            base_url,
            token: String::new(),
            origin: TokenOrigin::None,
        }
    }

    /// 有没有令牌。没有时界面直接提示怎么配，不发请求。
    pub fn is_configured(&self) -> bool {
        !self.token.is_empty()
    }

    pub fn origin(&self) -> TokenOrigin {
        self.origin
    }
}

/// 环境变量里的令牌（含令牌文件形式）。
fn env_token() -> Option<String> {
    std::env::var("YZ_PROMPT_TOKEN")
        .ok()
        .filter(|value| !value.is_empty())
        .or_else(|| {
            std::env::var("YZ_PROMPT_TOKEN_FILE")
                .ok()
                .and_then(|file| std::fs::read_to_string(file).ok())
                .map(|content| content.trim().to_owned())
                .filter(|value| !value.is_empty())
        })
}

/// 一条提示词（服务端字段的子集，够界面用就行）。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PromptEntry {
    pub id: String,
    pub title: String,
    pub category: String,
    pub prompt: String,
    pub source: String,
    /// 服务端的封面图地址（`coverUrl`）。没有就空串，界面放占位框，不假装有图。
    pub cover_url: String,
}

impl PromptEntry {
    /// 按字符数截断（保留省略号）。行内显示用。
    pub fn fit(text: &str, max: usize) -> String {
        if text.chars().count() <= max {
            text.to_owned()
        } else {
            let mut clipped: String = text.chars().take(max.saturating_sub(1)).collect();
            clipped.push('…');
            clipped
        }
    }

    /// 列表里显示的一行摘要：把换行压平成空格，截断到 `max` 个字符。
    pub fn summary(&self, max: usize) -> String {
        let flat = self.prompt.split_whitespace().collect::<Vec<_>>().join(" ");
        Self::fit(&flat, max)
    }
}

/// 一页查询结果。
#[derive(Clone, Debug, Default)]
pub struct PromptPage {
    pub total: usize,
    pub categories: Vec<(String, usize)>,
    pub items: Vec<PromptEntry>,
}

/// 查询条件。`category` 为 `None` 表示不限分类。
#[derive(Clone, Debug, Default)]
pub struct PromptQuery {
    pub text: String,
    pub category: Option<String>,
    pub offset: usize,
    pub limit: usize,
}

impl PromptQuery {
    pub fn page(&self, page: usize) -> Self {
        let mut next = self.clone();
        next.offset = page * next.limit.max(1);
        next
    }
}

/// 同步客户端（在工作线程里调用）。
pub struct PromptClient {
    config: PromptConfig,
}

impl PromptClient {
    pub fn new(config: PromptConfig) -> Self {
        Self { config }
    }

    pub fn config(&self) -> &PromptConfig {
        &self.config
    }

    /// 拉一页。错误统一成一句中文，界面直接显示。
    pub fn fetch(&self, query: &PromptQuery) -> Result<PromptPage, String> {
        if !self.config.is_configured() {
            return Err("还没有配置提示词库令牌".to_owned());
        }
        let limit = query.limit.clamp(1, 100);
        let mut url = format!(
            "{}/api/library/prompts?offset={}&limit={}",
            self.config.base_url.trim_end_matches('/'),
            query.offset,
            limit
        );
        let text = query.text.trim();
        if !text.is_empty() {
            url.push_str(&format!("&q={}", percent_encode(text)));
        }
        if let Some(category) = query.category.as_deref().filter(|value| !value.is_empty()) {
            url.push_str(&format!("&category={}", percent_encode(category)));
        }

        let response = ureq::get(&url)
            .timeout(std::time::Duration::from_secs(20))
            .set("Authorization", &format!("Bearer {}", self.config.token))
            .call()
            .map_err(|error| match error {
                ureq::Error::Status(401, _) | ureq::Error::Status(403, _) => {
                    "提示词库拒绝了这次请求：令牌无效或已过期".to_owned()
                }
                ureq::Error::Status(code, _) => format!("提示词库返回 HTTP {code}"),
                ureq::Error::Transport(transport) => {
                    format!("连不上提示词库：{transport}")
                }
            })?;

        let value: serde_json::Value = response
            .into_json()
            .map_err(|error| format!("提示词库返回的不是 JSON：{error}"))?;
        parse_page(&value)
    }
}

/// 把服务端 JSON 解析成 [`PromptPage`]。字段缺失按空值处理，不 panic。
fn parse_page(value: &serde_json::Value) -> Result<PromptPage, String> {
    if value.get("items").is_none() {
        return Err("提示词库响应缺少 items 字段".to_owned());
    }
    let as_str = |item: &serde_json::Value, key: &str| {
        item.get(key)
            .and_then(|value| value.as_str())
            .unwrap_or_default()
            .to_owned()
    };
    let items = value
        .get("items")
        .and_then(|value| value.as_array())
        .map(|array| {
            array
                .iter()
                .map(|item| PromptEntry {
                    id: as_str(item, "id"),
                    title: as_str(item, "title"),
                    category: as_str(item, "category"),
                    prompt: as_str(item, "prompt"),
                    source: as_str(item, "source"),
                    cover_url: as_str(item, "coverUrl"),
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let categories = value
        .get("categories")
        .and_then(|value| value.as_array())
        .map(|array| {
            array
                .iter()
                .filter_map(|item| {
                    let name = item.get("name")?.as_str()?.to_owned();
                    let count = item
                        .get("count")
                        .and_then(|value| value.as_u64())
                        .unwrap_or(0);
                    Some((name, count as usize))
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let total = value
        .get("total")
        .and_then(|value| value.as_u64())
        .unwrap_or(items.len() as u64) as usize;
    Ok(PromptPage {
        total,
        categories,
        items,
    })
}

/// 最小百分号编码（只保留 unreserved 字符）。不引 url crate，够用。
fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

enum LoaderMsg {
    Result {
        seq: u64,
        key: CacheKey,
        page: Result<PromptPage, String>,
    },
}

/// 缓存键：同一组查询条件算同一页。
type CacheKey = (String, Option<String>, usize, usize);

fn cache_key(query: &PromptQuery) -> CacheKey {
    (
        query.text.trim().to_owned(),
        query.category.clone().filter(|value| !value.is_empty()),
        query.offset,
        query.limit,
    )
}

/// 极简 LRU：容量很小（翻几页的量级），用 Vec 就够，不必上哈希表 + 双向链表。
/// 末尾是最近用过的；命中时把条目挪到末尾，满了淘汰最前面。
struct PageCache {
    capacity: usize,
    entries: Vec<(CacheKey, PromptPage)>,
}

impl PageCache {
    fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: Vec::new(),
        }
    }

    fn get(&mut self, key: &CacheKey) -> Option<PromptPage> {
        let index = self.entries.iter().position(|(slot, _)| slot == key)?;
        let entry = self.entries.remove(index);
        let page = entry.1.clone();
        self.entries.push(entry);
        Some(page)
    }

    fn put(&mut self, key: CacheKey, page: PromptPage) {
        if let Some(index) = self.entries.iter().position(|(slot, _)| *slot == key) {
            self.entries.remove(index);
        }
        self.entries.push((key, page));
        while self.entries.len() > self.capacity {
            self.entries.remove(0);
        }
    }

    fn len(&self) -> usize {
        self.entries.len()
    }
}

/// 后台加载器：UI 线程只发查询、取结果，绝不阻塞。
///
/// - 连点搜索时旧请求不取消（HTTP 已在路上），结果带回 `seq`，只有最新那次的会被交付。
/// - 命中缓存时会**立刻**可交付，不再发请求（翻回上一页不会重复打接口）。
pub struct PromptLoader {
    tx: mpsc::Sender<(u64, CacheKey, PromptQuery)>,
    rx: mpsc::Receiver<LoaderMsg>,
    seq: u64,
    waiting: bool,
    config: PromptConfig,
    cache: PageCache,
    ready: Option<Result<PromptPage, String>>,
}

impl PromptLoader {
    pub fn new(config: PromptConfig) -> Self {
        let (job_tx, job_rx) = mpsc::channel::<(u64, CacheKey, PromptQuery)>();
        let (result_tx, result_rx) = mpsc::channel::<LoaderMsg>();
        let client = PromptClient::new(config.clone());
        std::thread::spawn(move || {
            while let Ok((seq, key, query)) = job_rx.recv() {
                let page = client.fetch(&query);
                if result_tx
                    .send(LoaderMsg::Result { seq, key, page })
                    .is_err()
                {
                    break;
                }
            }
        });
        Self {
            tx: job_tx,
            rx: result_rx,
            seq: 0,
            waiting: false,
            config,
            cache: PageCache::new(24),
            ready: None,
        }
    }

    pub fn config(&self) -> &PromptConfig {
        &self.config
    }

    /// 有没有配置令牌。没有时界面不该发起请求，直接提示怎么配。
    pub fn is_configured(&self) -> bool {
        self.config.is_configured()
    }

    /// 发起一次查询。命中缓存时结果在下一次 `poll` 里立刻可取。
    pub fn request(&mut self, query: PromptQuery) {
        self.seq += 1;
        let key = cache_key(&query);
        if let Some(page) = self.cache.get(&key) {
            self.waiting = false;
            self.ready = Some(Ok(page));
            return;
        }
        self.waiting = true;
        let _ = self.tx.send((self.seq, key, query));
    }

    /// 是否还有请求在飞（用于显示「加载中」）。
    pub fn is_waiting(&self) -> bool {
        self.waiting
    }

    /// 取结果。只有最新一次请求的结果会被返回，过期结果直接丢弃。
    pub fn poll(&mut self) -> Option<Result<PromptPage, String>> {
        if let Some(ready) = self.ready.take() {
            return Some(ready);
        }
        let mut latest = None;
        while let Ok(LoaderMsg::Result { seq, key, page }) = self.rx.try_recv() {
            if seq != self.seq {
                continue;
            }
            if let Ok(ref value) = page {
                self.cache.put(key, value.clone());
            }
            latest = Some(page);
        }
        if latest.is_some() {
            self.waiting = false;
        }
        latest
    }

    /// 缓存里现在有几页（测试用）。
    pub fn cached_pages(&self) -> usize {
        self.cache.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_page_reads_cover_url_and_tolerates_missing() {
        let value = serde_json::json!({
            "total": 2,
            "categories": [],
            "items": [
                {"id": "a", "title": "有图", "category": "插画", "prompt": "p", "source": "s",
                 "coverUrl": "https://example.com/a.jpg"},
                {"id": "b", "title": "没图", "category": "插画", "prompt": "p", "source": "s"}
            ]
        });
        let page = parse_page(&value).unwrap();
        assert_eq!(page.items[0].cover_url, "https://example.com/a.jpg");
        assert_eq!(page.items[1].cover_url, "", "缺字段要当空串，不能 panic");
    }
    #[test]
    fn parses_server_payload() {
        let value = serde_json::json!({
            "total": 42,
            "categories": [{ "name": "平面设计", "count": 20 }, { "name": "人像写真", "count": 22 }],
            "items": [{
                "id": "g0001",
                "title": "信息图可视化设计",
                "category": "平面设计",
                "prompt": "Vertical 9:16 isometric cutaway infographic",
                "curated": true,
                "source": "aigc-studio"
            }]
        });
        let page = parse_page(&value).expect("应当能解析");
        assert_eq!(page.total, 42);
        assert_eq!(page.categories.len(), 2);
        assert_eq!(page.categories[0].0, "平面设计");
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].title, "信息图可视化设计");
        assert_eq!(page.items[0].source, "aigc-studio");
    }

    #[test]
    fn missing_items_is_an_error_not_a_panic() {
        let value = serde_json::json!({ "error": "Sign in to YunZhang" });
        assert!(parse_page(&value).is_err());
    }

    #[test]
    fn summary_flattens_newlines_and_truncates() {
        let entry = PromptEntry {
            prompt: "第一行\n第二行\t带制表符".to_owned(),
            ..Default::default()
        };
        assert_eq!(entry.summary(100), "第一行 第二行 带制表符");
        let long = PromptEntry {
            prompt: "一二三四五六七八九十".to_owned(),
            ..Default::default()
        };
        // 截断后的总长度不超过给定预算（省略号也算一个字符）
        assert_eq!(long.summary(4), "一二三…");
        assert_eq!(long.summary(4).chars().count(), 4);
    }

    #[test]
    fn percent_encoding_keeps_unreserved_and_escapes_rest() {
        assert_eq!(percent_encode("abc-_.~123"), "abc-_.~123");
        assert_eq!(percent_encode("a b"), "a%20b");
        assert_eq!(percent_encode("中文"), "%E4%B8%AD%E6%96%87");
        assert_eq!(percent_encode("a&b=c"), "a%26b%3Dc");
    }

    #[test]
    fn page_offset_is_derived_from_limit() {
        let query = PromptQuery {
            text: "庭院".to_owned(),
            category: Some("风景建筑".to_owned()),
            offset: 0,
            limit: 30,
        };
        assert_eq!(query.page(0).offset, 0);
        assert_eq!(query.page(2).offset, 60);
        assert_eq!(query.page(2).text, "庭院");
    }

    #[test]
    fn unconfigured_client_refuses_without_sending() {
        let client = PromptClient::new(PromptConfig {
            base_url: "http://127.0.0.1:1".to_owned(),
            token: String::new(),
            origin: TokenOrigin::None,
        });
        let error = client
            .fetch(&PromptQuery {
                limit: 5,
                ..Default::default()
            })
            .expect_err("没有令牌不该发请求");
        assert!(error.contains("令牌"), "错误应说明缺令牌：{error}");
    }

    fn page(total: usize) -> PromptPage {
        PromptPage {
            total,
            categories: Vec::new(),
            items: Vec::new(),
        }
    }

    fn key(offset: usize) -> CacheKey {
        ("".to_owned(), None, offset, 30)
    }

    #[test]
    fn cache_returns_what_was_put() {
        let mut cache = PageCache::new(4);
        cache.put(key(0), page(11));
        assert_eq!(cache.get(&key(0)).map(|page| page.total), Some(11));
        assert!(cache.get(&key(30)).is_none(), "没存过的页不该命中");
    }

    #[test]
    fn cache_evicts_least_recently_used() {
        let mut cache = PageCache::new(2);
        cache.put(key(0), page(1));
        cache.put(key(30), page(2));
        // 访问第 0 页，让它变成最近使用
        assert!(cache.get(&key(0)).is_some());
        // 再放一页，应当淘汰最久没用的第 30 页
        cache.put(key(60), page(3));
        assert!(cache.get(&key(0)).is_some(), "刚用过的应当留下");
        assert!(cache.get(&key(30)).is_none(), "最久没用的应当被淘汰");
        assert!(cache.get(&key(60)).is_some());
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn cache_key_ignores_whitespace_and_empty_category() {
        let a = PromptQuery {
            text: "  庭院 ".to_owned(),
            category: Some(String::new()),
            offset: 0,
            limit: 30,
        };
        let b = PromptQuery {
            text: "庭院".to_owned(),
            category: None,
            offset: 0,
            limit: 30,
        };
        assert_eq!(cache_key(&a), cache_key(&b));
    }

    /// 起一个只会说同一页的假服务，并统计被打了几次。
    fn spawn_counting_server() -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;
        use std::sync::atomic::AtomicUsize;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&hits);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let body = r#"{"total":1,"categories":[{"name":"平面设计","count":1}],"items":[{"id":"g1","title":"标题","category":"平面设计","prompt":"正文","source":"test"}]}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        (format!("http://{addr}"), hits)
    }

    fn wait_once(loader: &mut PromptLoader) -> Option<Result<PromptPage, String>> {
        for _ in 0..100 {
            if let Some(result) = loader.poll() {
                return Some(result);
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        None
    }

    #[test]
    fn loader_serves_repeat_queries_from_cache() {
        let (url, hits) = spawn_counting_server();
        let mut loader = PromptLoader::new(PromptConfig {
            base_url: url,
            token: "test-token".to_owned(),
            origin: TokenOrigin::Env,
        });
        let query = PromptQuery {
            text: "庭院".to_owned(),
            category: None,
            offset: 0,
            limit: 30,
        };

        loader.request(query.clone());
        let first = wait_once(&mut loader).expect("第一次应当有结果");
        let page = first.expect("第一次应当成功");
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].title, "标题");
        assert_eq!(loader.cached_pages(), 1);

        // 同样的查询再来一次：应当立刻从缓存拿到，服务端计数不涨。
        loader.request(query.clone());
        let second = wait_once(&mut loader).expect("第二次应当有结果");
        assert!(second.is_ok());
        assert_eq!(
            hits.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "重复查询不该再打接口"
        );

        // 换一页则必须走网络。
        loader.request(PromptQuery {
            offset: 30,
            ..query
        });
        let _ = wait_once(&mut loader).expect("第三页应当有结果");
        assert_eq!(
            hits.load(std::sync::atomic::Ordering::SeqCst),
            2,
            "不同页应当重新请求"
        );
    }
}
