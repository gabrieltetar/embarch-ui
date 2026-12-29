//! The Atlas tab's server half: read-only routes over the open project's
//! `embarch/atlas/` (the files `embarch-atlas` writes), and nothing else.
//!
//! **No Core call, no hardware, no write to the atlas.** Everything the map
//! draws — nodes, clusters, positions, statuses, citations — is in the
//! atlas's own `graph.json`, which `embarch-atlas join` (or `graph`) writes;
//! this file lists the atlases, serves that file as it is, and opens the
//! sources a citation points at: a document's card or section, a rendered
//! page, the raw PDF, a code excerpt at the atlas's commit.
//!
//! The one thing written is a render cache of PDF pages, under the atlas
//! directory's existing `cache/`, so a page cited twice is rendered once.
//! It is presentation, not atlas content: deleting it loses nothing.
//!
//! **The second half of this file serves the 1.0 atlas** (`embarch-atlas/UI_design.md`):
//! it asks `embarch-atlas serve --data` the six lookups an agent asks, and
//! opens the files a reply cited. It writes nothing in the project at all:
//! what the server keeps (misses, verdicts of its store check) goes to this
//! UI's own state folder ([`Servers::own_folder`]), and a page is rendered
//! to a pipe. The routes above go when the old map does.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path as FsPath, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Json, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

use crate::AppState;

/// Every page render is at this resolution. Served in the index so the
/// browser can place a citation's box (in PDF points) on the image without
/// restating the number.
const PAGE_DPI: u32 = 110;

const NO_PROJECT: &str = "no project is open — pick a firmware repo in Project, at the bottom of the sidebar";

fn refuse(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, msg.into()).into_response()
}

/// The open project and its `embarch/atlas/`; `None` with no project open.
fn atlas_dir(state: &AppState) -> Option<(PathBuf, PathBuf)> {
    let repo = state.study_designer.repo_path()?;
    let dir = repo.join("embarch").join("atlas");
    Some((repo, dir))
}

/// An atlas id is `<target>@<commit12>`; anything else never reaches the
/// filesystem.
fn valid_atlas_id(id: &str) -> bool {
    let Some((target, commit)) = id.split_once('@') else {
        return false;
    };
    !target.is_empty()
        && target.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
        && (6..=40).contains(&commit.len())
        && commit.chars().all(|c| c.is_ascii_hexdigit())
}

/// A document id (`<slug>@<rev>`, `sch:<board>`) — no separators, no dots
/// in a row, so it cannot climb out of `docs/`.
fn valid_doc_id(doc: &str) -> bool {
    !doc.is_empty()
        && !doc.contains("..")
        && doc.chars().all(|c| c.is_ascii_alphanumeric() || "_.+@:-".contains(c))
}

fn git(repo: &FsPath, args: &[&str]) -> Option<std::process::Output> {
    std::process::Command::new("git").arg("-C").arg(repo).args(args).output().ok()
}

fn git_line(repo: &FsPath, args: &[&str]) -> Option<String> {
    let out = git(repo, args)?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[derive(Serialize)]
struct AtlasEntry {
    id: String,
    target: Option<String>,
    board: Option<String>,
    commit: Option<String>,
    created: Option<String>,
    /// `graph.json` exists: the map can draw this atlas. An atlas joined
    /// before the export existed lists, and says so, rather than vanishing.
    graph: bool,
    /// Its commit is the checkout's HEAD.
    head: bool,
    /// Commits from the atlas's commit to HEAD, when HEAD descends from it.
    behind: Option<u32>,
}

#[derive(Serialize)]
struct AtlasIndex {
    project: String,
    head: Option<String>,
    atlases: Vec<AtlasEntry>,
    /// The atlas the tab opens on: the one built at HEAD, else the newest
    /// one with a graph.
    default: Option<String>,
    page_dpi: u32,
}

/// `GET /api/atlas` — the open project's atlases, newest first.
pub async fn api_index(State(state): State<AppState>) -> Response {
    let Some((repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    let head = git_line(&repo, &["rev-parse", "HEAD"]);
    let mut atlases = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir.join("atlases")) {
        for entry in rd.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            if !valid_atlas_id(&id) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(entry.path().join("atlas.json")) else {
                continue;
            };
            let stamp: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let s = |k: &str| stamp.get(k).and_then(Value::as_str).map(str::to_string);
            let commit = s("commit");
            let at_head = matches!((&commit, &head), (Some(c), Some(h)) if c == h);
            let behind = match (&commit, &head) {
                (Some(c), Some(_)) if !at_head => git_line(&repo, &["rev-list", "--count", &format!("{c}..HEAD")])
                    .and_then(|n| n.parse().ok()),
                _ => None,
            };
            atlases.push(AtlasEntry {
                graph: entry.path().join("graph.json").is_file(),
                target: s("target"),
                board: s("board"),
                created: s("created"),
                head: at_head,
                behind,
                commit,
                id,
            });
        }
    }
    atlases.sort_by(|a, b| b.created.cmp(&a.created).then(a.id.cmp(&b.id)));
    let default = atlases
        .iter()
        .find(|a| a.head && a.graph)
        .or_else(|| atlases.iter().find(|a| a.graph))
        .map(|a| a.id.clone());
    Json(AtlasIndex {
        project: repo.to_string_lossy().into_owned(),
        head,
        atlases,
        default,
        page_dpi: PAGE_DPI,
    })
    .into_response()
}

/// `GET /api/atlas/{id}/graph` — the atlas's `graph.json`, byte for byte.
pub async fn api_graph(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let Some((_repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    if !valid_atlas_id(&id) {
        return refuse(StatusCode::BAD_REQUEST, "not an atlas id");
    }
    let path = dir.join("atlases").join(&id).join("graph.json");
    match tokio::fs::read(&path).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(_) => refuse(
            StatusCode::NOT_FOUND,
            format!("{id} has no graph.json — run `embarch-atlas graph {id}`"),
        ),
    }
}

fn valid_key12(key: &str) -> bool {
    key.len() == 12 && key.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

/// `GET /api/atlas/{id}/config/{key12}` — one computed hardware configuration's `overlay.json`, a patch of the
/// atlas's `graph.json`, byte for byte; the folder name is the first 12 hex digits of the configuration's content key.
pub async fn api_config(State(state): State<AppState>, Path((id, key)): Path<(String, String)>) -> Response {
    let Some((_repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    if !valid_atlas_id(&id) {
        return refuse(StatusCode::BAD_REQUEST, "not an atlas id");
    }
    if !valid_key12(&key) {
        return refuse(StatusCode::BAD_REQUEST, "not a configuration key (12 hex digits)");
    }
    let path = dir.join("atlases").join(&id).join("config").join(&key).join("overlay.json");
    match tokio::fs::read(&path).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(_) => refuse(
            StatusCode::NOT_FOUND,
            format!("{id} has no configuration {key} — run `embarch-atlas config build` for it"),
        ),
    }
}

pub async fn api_platform_preview(State(state): State<AppState>, Path((id, key)): Path<(String, String)>) -> Response {
    let Some((_repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    if !valid_atlas_id(&id) {
        return refuse(StatusCode::BAD_REQUEST, "not an atlas id");
    }
    if !valid_key12(&key) {
        return refuse(StatusCode::BAD_REQUEST, "not a platform key (12 hex digits)");
    }
    let path = dir.join("atlases").join(&id).join("platform").join(&key).join("overlay.json");
    match tokio::fs::read(&path).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(_) => refuse(
            StatusCode::NOT_FOUND,
            format!("{id} has no platform preview {key} — run `embarch-atlas platform preview` for it"),
        ),
    }
}

/// `GET /api/atlas/{id}/flight` — the atlas's `flight.json` (work in flight), byte for byte; 404 when the atlas has none.
pub async fn api_flight(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let Some((_repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    if !valid_atlas_id(&id) {
        return refuse(StatusCode::BAD_REQUEST, "not an atlas id");
    }
    let path = dir.join("atlases").join(&id).join("flight.json");
    match tokio::fs::read(&path).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(_) => refuse(StatusCode::NOT_FOUND, format!("{id} has no flight.json — run `embarch-atlas flight`")),
    }
}

/// `GET /api/atlas/doc/{doc}/{*file}` — a translated document's card, outline
/// or tier-2 section, as text. Only those three shapes are served.
pub async fn api_doc_file(State(state): State<AppState>, Path((doc, file)): Path<(String, String)>) -> Response {
    let Some((_repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    let file_ok = file == "card.md"
        || file == "toc.md"
        || file
            .strip_prefix("s/")
            .is_some_and(|f| f.ends_with(".md") && !f.contains('/') && !f.contains(".."));
    if !valid_doc_id(&doc) || !file_ok {
        return refuse(StatusCode::BAD_REQUEST, "not a document file");
    }
    match tokio::fs::read_to_string(dir.join("docs").join(&doc).join(&file)).await {
        Ok(text) => ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], text).into_response(),
        Err(_) => refuse(StatusCode::NOT_FOUND, format!("{doc} has no {file}")),
    }
}

/// The graph's `docs` table, cached on the file's mtime: page and PDF
/// requests come in bursts against one atlas.
fn doc_pdf(dir: &FsPath, id: &str, doc: &str) -> Option<PathBuf> {
    static CACHE: Mutex<Option<(PathBuf, SystemTime, Value)>> = Mutex::new(None);
    let path = dir.join("atlases").join(id).join("graph.json");
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
    let mut cache = CACHE.lock().unwrap();
    let fresh = matches!(&*cache, Some((p, t, _)) if *p == path && *t == mtime);
    if !fresh {
        let text = std::fs::read_to_string(&path).ok()?;
        let graph: Value = serde_json::from_str(&text).ok()?;
        *cache = Some((path, mtime, graph.get("docs").cloned().unwrap_or(Value::Null)));
    }
    let docs = &cache.as_ref()?.2;
    docs.get(doc)?.get("pdf")?.as_str().map(PathBuf::from).filter(|p| p.is_file())
}

/// `GET /api/atlas/{id}/page/{doc}/{page}` — one PDF page as a PNG, rendered
/// with `pdftoppm` on first request and served from the cache after that.
pub async fn api_page(
    State(state): State<AppState>,
    Path((id, doc, page)): Path<(String, String, u32)>,
) -> Response {
    let Some((_repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    if !valid_atlas_id(&id) || !valid_doc_id(&doc) || page == 0 {
        return refuse(StatusCode::BAD_REQUEST, "not a page");
    }
    let Some(pdf) = doc_pdf(&dir, &id, &doc) else {
        return refuse(StatusCode::NOT_FOUND, format!("{doc}: the source PDF is not on this machine"));
    };
    let cache = dir.join("cache").join("pages").join(doc.replace(':', "-"));
    let png = cache.join(format!("p{page:03}.png"));
    if !png.is_file() {
        if let Err(e) = tokio::fs::create_dir_all(&cache).await {
            return refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("page cache: {e}"));
        }
        let prefix = cache.join(format!("p{page:03}"));
        let out = tokio::process::Command::new("pdftoppm")
            .args(["-r", &PAGE_DPI.to_string(), "-png", "-singlefile"])
            .args(["-f", &page.to_string(), "-l", &page.to_string()])
            .arg(&pdf)
            .arg(&prefix)
            .output()
            .await;
        match out {
            Ok(o) if o.status.success() && png.is_file() => {}
            Ok(o) => {
                return refuse(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("pdftoppm: {}", String::from_utf8_lossy(&o.stderr).trim()),
                )
            }
            Err(e) => return refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("pdftoppm: {e}")),
        }
    }
    match tokio::fs::read(&png).await {
        Ok(bytes) => (
            [(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "private, max-age=3600")],
            bytes,
        )
            .into_response(),
        Err(e) => refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("{}: {e}", png.display())),
    }
}

/// `GET /api/atlas/{id}/pdf/{doc}` — the raw PDF, for the browser's own
/// viewer (the page opens it at `#page=N`).
pub async fn api_pdf(State(state): State<AppState>, Path((id, doc)): Path<(String, String)>) -> Response {
    let Some((_repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    if !valid_atlas_id(&id) || !valid_doc_id(&doc) {
        return refuse(StatusCode::BAD_REQUEST, "not a document");
    }
    let Some(pdf) = doc_pdf(&dir, &id, &doc) else {
        return refuse(StatusCode::NOT_FOUND, format!("{doc}: the source PDF is not on this machine"));
    };
    match tokio::fs::read(&pdf).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/pdf")], bytes).into_response(),
        Err(e) => refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("{}: {e}", pdf.display())),
    }
}

#[derive(Deserialize)]
pub struct CodeQuery {
    id: String,
    root: String,
    path: String,
    line: Option<u32>,
}

#[derive(Serialize)]
struct CodeExcerpt {
    path: String,
    line: Option<u32>,
    /// `[line number, text]`, a few lines either side of `line`.
    lines: Vec<(u32, String)>,
    /// `unchanged` / `changed` since the atlas's commit (the working tree
    /// against that commit), or `zephyr` for a file in the Zephyr tree,
    /// which the west manifest pins rather than this repo.
    state: &'static str,
    link: String,
}

/// `GET /api/atlas/code?id=&root=fw|zephyr&path=&line=` — the cited lines as
/// they were at the atlas's commit, whether the file has moved on since, and
/// a link that opens it in VS Code.
pub async fn api_code(State(state): State<AppState>, Query(q): Query<CodeQuery>) -> Response {
    let Some((repo, dir)) = atlas_dir(&state) else {
        return refuse(StatusCode::NOT_FOUND, NO_PROJECT);
    };
    if !valid_atlas_id(&q.id)
        || q.path.is_empty()
        || q.path.starts_with('/')
        || q.path.split('/').any(|seg| seg == ".." || seg.is_empty())
    {
        return refuse(StatusCode::BAD_REQUEST, "not a source path");
    }
    let stamp: Value = std::fs::read_to_string(dir.join("atlases").join(&q.id).join("atlas.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let commit = stamp.get("commit").and_then(Value::as_str).unwrap_or("");
    let (abs, text, state_name) = match q.root.as_str() {
        "fw" => {
            let abs = repo.join(&q.path);
            let at_commit = git(&repo, &["show", &format!("{commit}:{}", q.path)])
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
            let changed = git(&repo, &["diff", "--quiet", commit, "--", &q.path]).map(|o| o.status.code());
            let st = match changed {
                Some(Some(0)) => "unchanged",
                Some(Some(1)) => "changed",
                _ => "unknown",
            };
            (abs, at_commit, st)
        }
        "zephyr" => {
            let base = stamp
                .pointer("/build/zephyr_base")
                .and_then(Value::as_str)
                .map(PathBuf::from);
            let Some(base) = base else {
                return refuse(StatusCode::NOT_FOUND, "the atlas does not name its Zephyr tree");
            };
            let abs = base.join(&q.path);
            (abs.clone(), std::fs::read_to_string(&abs).ok(), "zephyr")
        }
        _ => return refuse(StatusCode::BAD_REQUEST, "root is fw or zephyr"),
    };
    let Some(text) = text else {
        return refuse(StatusCode::NOT_FOUND, format!("{} is not readable at {commit}", q.path));
    };
    let line = q.line.unwrap_or(1).max(1);
    let lo = line.saturating_sub(3).max(1);
    let lines = text
        .lines()
        .enumerate()
        .map(|(i, l)| (i as u32 + 1, l.to_string()))
        .filter(|(n, _)| *n >= lo && *n <= line + 6)
        .collect();
    let link = editor_link(&abs, line);
    Json(CodeExcerpt { path: q.path, line: q.line, lines, state: state_name, link }).into_response()
}

/// A link that opens a file at a line in VS Code, through WSL's remote when this runs there.
fn editor_link(file: &FsPath, line: u32) -> String {
    let file = file.to_string_lossy();
    match std::env::var("WSL_DISTRO_NAME") {
        Ok(distro) if !distro.is_empty() => format!("vscode://vscode-remote/wsl+{distro}{file}:{line}"),
        _ => format!("vscode://file{file}:{line}"),
    }
}

// ---------------------------------------------------------------- the 1.0 atlas: one server per working tree

/// The lookups `embarch-atlas serve` has. No other name reaches it.
const TOOLS: [&str; 6] = ["about", "net", "fw", "code", "search", "findings"];
/// Servers alive at once: the tree the engineer is in, and the one compared with it.
const MOST_SERVERS: usize = 2;
const IDLE: Duration = Duration::from_secs(600);
/// One call, its server's start and index included. Past it the server is ended.
const CALL_LIMIT: Duration = Duration::from_secs(120);
const RENDER_LIMIT: Duration = Duration::from_secs(30);
/// How much of a failed command's stderr an answer quotes.
const STDERR_KEPT: usize = 2000;
const MOST_LINES: u32 = 400;
const MOST_TEXT: u64 = 16 << 20;

/// A refusal before it is a response: small enough to return as an error.
type Refusal = (StatusCode, String);

/// Why a question has no answer.
#[derive(Debug)]
enum Failure {
    /// The server refused the call: an argument it does not take, an image it does not hold.
    Refused(String),
    /// `embarch-atlas` is missing, too old, or ended before it answered.
    Down(String),
    Slow,
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        match self {
            Failure::Refused(why) => refuse(StatusCode::BAD_REQUEST, why),
            Failure::Down(why) => refuse(StatusCode::BAD_GATEWAY, why),
            Failure::Slow => refuse(StatusCode::GATEWAY_TIMEOUT, "embarch-atlas took too long, and was stopped"),
        }
    }
}

/// One `embarch-atlas serve --data`. Dropping it kills it; when this UI ends
/// in any other way, its stdin closes and it ends by itself.
struct Server {
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    stdout: BufReader<tokio::process::ChildStdout>,
    stderr: tokio::task::JoinHandle<String>,
    stores: PathBuf,
    asked: u64,
}

impl Server {
    /// One JSON-RPC call. `None`: the server is gone.
    async fn call(&mut self, method: &str, params: Value) -> Option<Value> {
        self.asked += 1;
        let id = self.asked;
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})).await?;
        let mut line = Vec::new();
        loop {
            line.clear();
            if self.stdout.read_until(b'\n', &mut line).await.ok()? == 0 {
                return None;
            }
            match serde_json::from_slice::<Value>(&line) {
                Ok(reply) if reply.get("id").and_then(Value::as_u64) == Some(id) => return Some(reply),
                _ => {}
            }
        }
    }

    async fn send(&mut self, message: Value) -> Option<()> {
        self.stdin.write_all(format!("{message}\n").as_bytes()).await.ok()?;
        self.stdin.flush().await.ok()
    }

    async fn stop(mut self) {
        let _ = self.child.kill().await;
    }

    /// What it said before it ended.
    async fn last_words(mut self) -> String {
        let _ = self.child.kill().await;
        tokio::time::timeout(Duration::from_secs(1), self.stderr).await.ok().and_then(Result::ok).unwrap_or_default()
    }
}

/// The end of a command's stderr, read to its end so that it never blocks on a full pipe.
async fn tail(mut from: impl tokio::io::AsyncRead + Unpin) -> String {
    let (mut kept, mut chunk) = (Vec::new(), [0u8; 4096]);
    while let Ok(n @ 1..) = from.read(&mut chunk).await {
        kept.extend_from_slice(&chunk[..n]);
        let past = kept.len().saturating_sub(STDERR_KEPT);
        kept.drain(..past);
    }
    String::from_utf8_lossy(&kept).trim().to_string()
}

fn down(said: &str) -> Failure {
    let said = if said.is_empty() { "it said nothing" } else { said };
    Failure::Down(format!("embarch-atlas ended before it answered; the Atlas tab needs version 1.0 or later. {said}"))
}

/// One working tree's place: its server, when one runs.
struct Slot {
    tree: PathBuf,
    used: Mutex<Instant>,
    held: tokio::sync::Mutex<Held>,
}

#[derive(Default)]
struct Held {
    server: Option<Server>,
    /// Taken out of the list: whoever waited for it takes a new place.
    retired: bool,
}

impl Slot {
    fn touch(&self) {
        *self.used.lock().unwrap() = Instant::now();
    }

    fn used(&self) -> Instant {
        *self.used.lock().unwrap()
    }
}

async fn retire(held: &mut Held) {
    held.retired = true;
    if let Some(server) = held.server.take() {
        server.stop().await;
    }
}

/// The working tree of a question and the atlas folder that answers for it.
#[derive(Clone, Debug)]
struct Place {
    tree: PathBuf,
    /// The clone the worktrees share: a linked worktree has no atlas of its own, and reads this one's.
    main: PathBuf,
    atlas: PathBuf,
}

/// The servers of the open project's working trees, and the files their replies cited.
pub struct Servers {
    command: PathBuf,
    /// This UI's own folder for what `embarch-atlas` keeps while it answers the tab.
    state: PathBuf,
    idle: Duration,
    limit: Duration,
    slots: tokio::sync::Mutex<Vec<Arc<Slot>>>,
    cited: Mutex<HashMap<PathBuf, HashSet<String>>>,
    reaping: AtomicBool,
}

impl Servers {
    /// `state`: a per-user folder; the machine's temporary one when there is none.
    pub fn new(state: Option<PathBuf>) -> Arc<Servers> {
        let state = state.unwrap_or_else(|| std::env::temp_dir().join("embarch-ui"));
        Servers::with("embarch-atlas".into(), state.join("atlas"), IDLE, CALL_LIMIT)
    }

    fn with(command: PathBuf, state: PathBuf, idle: Duration, limit: Duration) -> Arc<Servers> {
        Arc::new(Servers {
            command,
            state,
            idle,
            limit,
            slots: Default::default(),
            cited: Default::default(),
            reaping: AtomicBool::new(false),
        })
    }

    /// The folder `ATLAS_INDEX_CACHE` names for one atlas. It reads the index
    /// and the freshness check a load left beside the stores, through links,
    /// so a first answer is as quick as an agent's; what a server writes (the
    /// verdict of a store check, its misses) lands here, not in the project.
    fn own_folder(&self, atlas: &FsPath) -> std::io::Result<PathBuf> {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        atlas.hash(&mut h);
        let own = self.state.join(format!("{:016x}", h.finish()));
        std::fs::create_dir_all(own.join("checked"))?;
        #[cfg(unix)]
        for kind in ["view", "fresh"] {
            // A link that is there is right: the folder is named after what it links to.
            match std::os::unix::fs::symlink(atlas.join("states").join(".cache").join(kind), own.join(kind)) {
                Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e),
                _ => {}
            }
        }
        Ok(own)
    }

    /// `embarch-atlas` for one place, with nothing of it writing in the project.
    fn atlas_command(&self, place: &Place) -> Result<(tokio::process::Command, PathBuf), Failure> {
        let own = self
            .own_folder(&place.atlas)
            .map_err(|e| Failure::Down(format!("the UI's own folder {}: {e}", self.state.display())))?;
        let mut c = tokio::process::Command::new(&self.command);
        c.current_dir(&place.tree)
            .env("ATLAS_INDEX_CACHE", &own)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        Ok((c, own))
    }

    fn spawn(&self, c: &mut tokio::process::Command) -> Result<tokio::process::Child, Failure> {
        c.spawn().map_err(|e| {
            Failure::Down(format!("{} does not start ({e}): run embarch-atlas's install.py, and see that the UI's PATH has it", self.command.display()))
        })
    }

    async fn start(&self, place: &Place) -> Result<Server, Failure> {
        let (mut c, own) = self.atlas_command(place)?;
        let stores = place.atlas.join("states");
        c.arg("serve").arg("--data").arg("--stores").arg(&stores).arg("--repo").arg(&place.tree);
        // An absolute path stands as it is; the server adds `tab-` before the name.
        c.arg("--miss-log").arg(own.join("misses.jsonl")).stdin(Stdio::piped());
        let mut child = self.spawn(&mut c)?;
        let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        Ok(Server {
            stdin: stdin.expect("piped"),
            stdout: BufReader::new(stdout.expect("piped")),
            stderr: tokio::spawn(tail(stderr.expect("piped"))),
            child,
            stores,
            asked: 0,
        })
    }

    /// The tree's place in the list. A third tree ends the server used longest ago.
    async fn slot(&self, tree: &FsPath) -> Arc<Slot> {
        let mut slots = self.slots.lock().await;
        if let Some(slot) = slots.iter().find(|s| s.tree == tree) {
            slot.touch();
            return slot.clone();
        }
        while slots.len() >= MOST_SERVERS {
            let oldest = (0..slots.len()).min_by_key(|&i| slots[i].used()).expect("not empty");
            let slot = slots.remove(oldest);
            retire(&mut *slot.held.lock().await).await;
        }
        let slot = Arc::new(Slot { tree: tree.to_path_buf(), used: Mutex::new(Instant::now()), held: Default::default() });
        slots.push(slot.clone());
        slot
    }

    /// Ends each server nobody asked for as long as `idle`. One task, for as long as the UI runs.
    fn reap(self: &Arc<Self>) {
        if self.reaping.swap(true, Ordering::Relaxed) {
            return;
        }
        let (servers, idle) = (Arc::downgrade(self), self.idle);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(idle / 10).await;
                let Some(servers) = servers.upgrade() else { return };
                let mut slots = servers.slots.lock().await;
                let mut kept = Vec::new();
                for slot in slots.drain(..) {
                    match slot.held.try_lock() {
                        Ok(mut held) if slot.used().elapsed() >= idle => retire(&mut held).await,
                        _ => kept.push(slot.clone()),
                    }
                }
                *slots = kept;
            }
        });
    }

    /// One lookup's reply as data. A server that died is started again, once.
    async fn ask(self: &Arc<Self>, place: &Place, tool: &str, args: &Value) -> Result<Value, Failure> {
        self.reap();
        loop {
            let slot = self.slot(&place.tree).await;
            let mut held = slot.held.lock().await;
            if held.retired {
                continue;
            }
            let got = tokio::time::timeout(self.limit, self.ask_held(&mut held, place, tool, args)).await;
            slot.touch();
            let reply = match got {
                Ok(reply) => reply?,
                Err(_) => {
                    if let Some(server) = held.server.take() {
                        server.stop().await;
                    }
                    return Err(Failure::Slow);
                }
            };
            drop(held);
            self.note_cited(&place.tree, &reply);
            return Ok(reply);
        }
    }

    async fn ask_held(&self, held: &mut Held, place: &Place, tool: &str, args: &Value) -> Result<Value, Failure> {
        let mut said = String::new();
        for _ in 0..2 {
            if held.server.as_ref().is_some_and(|s| s.stores != place.atlas.join("states")) {
                held.server.take().expect("just seen").stop().await;
            }
            if held.server.is_none() {
                let server = held.server.insert(self.start(place).await?);
                let hello = json!({"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "embarch-ui", "version": env!("CARGO_PKG_VERSION")}});
                if server.call("initialize", hello).await.is_some() {
                    let _ = server.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).await;
                }
            }
            let server = held.server.as_mut().expect("started");
            let Some(mut reply) = server.call("tools/call", json!({"name": tool, "arguments": args})).await else {
                said = held.server.take().expect("started").last_words().await;
                continue;
            };
            if let Some(data) = reply.pointer_mut("/result/structuredContent") {
                return Ok(data.take());
            }
            let text = reply.pointer("/result/content/0/text").or_else(|| reply.pointer("/error/message"));
            let text = text.and_then(Value::as_str).unwrap_or("no reason given").to_string();
            return Err(match reply.pointer("/result/isError") {
                Some(Value::Bool(true)) => Failure::Refused(text),
                _ => Failure::Down(format!("embarch-atlas answered with no data: {text}")),
            });
        }
        Err(down(&said))
    }

    /// Remember the files of a reply's cites. Its `args` are not looked at: they are what the browser sent.
    fn note_cited(&self, tree: &FsPath, reply: &Value) {
        fn files(v: &Value, out: &mut HashSet<String>) {
            match v {
                Value::Object(o) => {
                    if let (Some(Value::String(_)), Some(Value::String(file))) = (o.get("src"), o.get("file")) {
                        out.insert(file.clone());
                    }
                    o.values().for_each(|x| files(x, out));
                }
                Value::Array(a) => a.iter().for_each(|x| files(x, out)),
                _ => {}
            }
        }
        let mut cited = self.cited.lock().unwrap();
        let out = cited.entry(tree.to_path_buf()).or_default();
        for part in ["rows", "walks"] {
            files(&reply[part], out);
        }
    }

    fn was_cited(&self, tree: &FsPath, file: &str) -> bool {
        self.cited.lock().unwrap().get(tree).is_some_and(|files| files.contains(file))
    }

    /// One run of a read-only verb that prints JSON.
    async fn run(&self, place: &Place, verb: &[&str]) -> Result<Vec<u8>, Failure> {
        let (mut c, _) = self.atlas_command(place)?;
        c.arg("--atlas-dir").arg(&place.atlas).args(verb);
        let child = self.spawn(&mut c)?;
        let out = tokio::time::timeout(self.limit, child.wait_with_output()).await.map_err(|_| Failure::Slow)?;
        let out = out.map_err(|e| Failure::Down(format!("embarch-atlas: {e}")))?;
        if !out.status.success() {
            let said = tail(&out.stderr[..]).await;
            return Err(Failure::Down(format!("embarch-atlas {} failed: {said}", verb[0])));
        }
        match serde_json::from_slice::<serde::de::IgnoredAny>(&out.stdout) {
            Ok(_) => Ok(out.stdout),
            Err(e) => Err(Failure::Down(format!("embarch-atlas {} printed no JSON: {e}", verb[0]))),
        }
    }
}

#[derive(Serialize, Debug, PartialEq)]
struct Tree {
    path: PathBuf,
    commit: Option<String>,
    branch: Option<String>,
    /// The project the UI has open, which a question without a tree is asked of.
    open: bool,
}

/// The working trees of the open project, and the clone they share (git lists it first).
fn trees(project: &FsPath) -> (Vec<Tree>, PathBuf) {
    let open = project.canonicalize().unwrap_or_else(|_| project.to_path_buf());
    let listed = git(project, &["worktree", "list", "--porcelain", "-z"]).filter(|o| o.status.success());
    let text = listed.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let (mut found, mut main): (Vec<Tree>, Option<PathBuf>) = (Vec::new(), None);
    for record in text.split("\0\0") {
        let (mut path, mut commit, mut branch, mut usable) = (None, None, None, true);
        for line in record.split('\0') {
            match line.split_once(' ').unwrap_or((line, "")) {
                ("worktree", p) => path = FsPath::new(p).canonicalize().ok(),
                ("HEAD", c) => commit = Some(c.to_string()),
                ("branch", b) => branch = Some(b.trim_start_matches("refs/heads/").to_string()),
                ("bare" | "prunable", _) => usable = false,
                _ => {}
            }
        }
        let Some(path) = path else { continue };
        main.get_or_insert_with(|| path.clone());
        if usable {
            found.push(Tree { open: path == open, path, commit, branch });
        }
    }
    if !found.iter().any(|t| t.open) {
        found.insert(0, Tree { path: open.clone(), commit: git_line(project, &["rev-parse", "HEAD"]), branch: None, open: true });
    }
    (found, main.unwrap_or(open))
}

/// The place a request names, or its refusal: a tree is one git lists for the open project, spelled as `trees` spells it.
fn place(state: &AppState, tree: Option<&str>) -> Result<Place, Refusal> {
    let Some(project) = state.study_designer.repo_path() else {
        return Err((StatusCode::NOT_FOUND, NO_PROJECT.into()));
    };
    place_in(&project, tree).ok_or_else(|| (StatusCode::FORBIDDEN, "not a working tree of the open project".into()))
}

fn place_in(project: &FsPath, tree: Option<&str>) -> Option<Place> {
    let (listed, main) = trees(project);
    let tree = listed.into_iter().find(|t| tree.map_or(t.open, |asked| t.path.as_os_str() == asked))?.path;
    let atlas = |of: &FsPath| of.join("embarch").join("atlas");
    let own = atlas(&tree);
    let atlas = if own.is_dir() { own } else { atlas(&main) };
    Some(Place { tree, main, atlas })
}

/// The folders a cited file may lie in: the working tree, the clone, the
/// atlas, and what the stores were made from (the documents' folder, shared
/// libraries, the toolchain, Zephyr and its modules).
fn allowed_roots(place: &Place) -> Vec<PathBuf> {
    let mut named: Vec<PathBuf> = Vec::new();
    for state in std::fs::read_dir(place.atlas.join("states")).into_iter().flatten().flatten() {
        let request = std::fs::read(state.path().join("request.json")).ok();
        let request: Value = request.and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let shared = request.pointer("/hardware/shared").and_then(Value::as_array).into_iter().flatten().map(|s| s.get("atlas"));
        let of = [request.pointer("/hardware/fw_path"), request.pointer("/hardware/atlas"), request.get("toolchain")];
        named.extend(of.into_iter().chain(shared).flatten().filter_map(Value::as_str).map(PathBuf::from));
        let build = state.path().join("build");
        let read = |name: &str| std::fs::read(build.join(name)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        let cache = read("CMakeCache.txt");
        named.extend(cache.lines().filter_map(|l| l.strip_prefix("ZEPHYR_BASE:")?.split_once('=')).map(|(_, p)| PathBuf::from(p)));
        // `"name":"path":"cmake folder"`
        named.extend(read("zephyr_modules.txt").lines().filter_map(|l| l.split('"').nth(3)).map(PathBuf::from));
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).and_then(|h| h.canonicalize().ok());
    let narrow = |root: &PathBuf| root.components().any(|c| matches!(c, Component::Normal(_))) && !home.as_ref().is_some_and(|h| h.starts_with(root));
    let named = named.into_iter().filter(|p| p.is_absolute()).filter_map(|p| p.canonicalize().ok()).filter(narrow);
    [&place.tree, &place.main, &place.atlas].into_iter().filter_map(|p| p.canonicalize().ok()).chain(named).collect()
}

/// The real path of a file a reply cited, or the refusal. Links are followed
/// first, so one that leads out of the allowed folders opens nothing.
fn cited_file(servers: &Servers, place: &Place, file: &str) -> Result<PathBuf, Refusal> {
    if !servers.was_cited(&place.tree, file) {
        return Err((StatusCode::FORBIDDEN, "no reply of this tree cited that file: ask first".into()));
    }
    let Ok(real) = FsPath::new(file).canonicalize() else {
        return Err((StatusCode::NOT_FOUND, "the cited file is not on this machine any more".into()));
    };
    if !allowed_roots(place).iter().any(|root| real.starts_with(root)) {
        return Err((StatusCode::FORBIDDEN, "the cited file lies outside the project and the folders its atlas was made from".into()));
    }
    if !real.is_file() {
        return Err((StatusCode::NOT_FOUND, "the cited path is not a file".into()));
    }
    Ok(real)
}

/// `GET /api/atlas/trees` — the working trees a question can be asked of.
pub async fn api_trees(State(state): State<AppState>) -> Response {
    match state.study_designer.repo_path() {
        Some(project) => Json(trees(&project).0).into_response(),
        None => refuse(StatusCode::NOT_FOUND, NO_PROJECT),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    tool: String,
    #[serde(default)]
    args: serde_json::Map<String, Value>,
    tree: Option<String>,
}

/// `POST /api/atlas/ask` `{tool, args, tree}` — one lookup, answered with the
/// server's reply as data (`embarch-atlas`'s `schemas/factstore/reply.schema.json`).
pub async fn api_ask(State(state): State<AppState>, Json(q): Json<Ask>) -> Response {
    if !TOOLS.contains(&q.tool.as_str()) {
        return refuse(StatusCode::BAD_REQUEST, format!("not a lookup: the atlas has {}", TOOLS.join(", ")));
    }
    let place = match place(&state, q.tree.as_deref()) {
        Ok(place) => place,
        Err(refused) => return refused.into_response(),
    };
    let servers = state.atlas.clone();
    // A task of its own: a browser that goes away must not leave half a reply in the pipe.
    let asked = tokio::spawn(async move { servers.ask(&place, &q.tool, &Value::Object(q.args)).await });
    match asked.await {
        Ok(Ok(reply)) => Json(reply).into_response(),
        Ok(Err(failure)) => failure.into_response(),
        Err(e) => refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("the question was dropped: {e}")),
    }
}

#[derive(Deserialize)]
pub struct TreeQuery {
    tree: Option<String>,
}

async fn printed_json(state: &AppState, tree: Option<&str>, verb: &[&str]) -> Response {
    let place = match place(state, tree) {
        Ok(place) => place,
        Err(refused) => return refused.into_response(),
    };
    match state.atlas.run(&place, verb).await {
        Ok(text) => ([(header::CONTENT_TYPE, "application/json")], text).into_response(),
        Err(failure) => failure.into_response(),
    }
}

/// `GET /api/atlas/waiting?tree=` — what waits for the engineer: `relay open --json`, as printed.
pub async fn api_waiting(State(state): State<AppState>, Query(q): Query<TreeQuery>) -> Response {
    printed_json(&state, q.tree.as_deref(), &["relay", "open", "--json"]).await
}

/// `GET /api/atlas/names?tree=` — `[address, [names], cite]` a fact, for the ask box: `names --json`, as printed.
pub async fn api_names(State(state): State<AppState>, Query(q): Query<TreeQuery>) -> Response {
    printed_json(&state, q.tree.as_deref(), &["names", "--json"]).await
}

#[derive(Deserialize)]
pub struct SourcePage {
    tree: Option<String>,
    file: String,
    page: u32,
}

/// `GET /api/atlas/source/page?tree=&file=&page=` — one page of a cited PDF as a PNG.
pub async fn api_source_page(State(state): State<AppState>, Query(q): Query<SourcePage>) -> Response {
    let file = match place(&state, q.tree.as_deref()).and_then(|place| cited_file(&state.atlas, &place, &q.file)) {
        Ok(file) => file,
        Err(refused) => return refused.into_response(),
    };
    let mut magic = [0u8; 5];
    let is_pdf = match tokio::fs::File::open(&file).await {
        Ok(mut f) => f.read_exact(&mut magic).await.is_ok() && &magic == b"%PDF-",
        Err(e) => return refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("{}: {e}", file.display())),
    };
    if !is_pdf || q.page == 0 {
        return refuse(StatusCode::BAD_REQUEST, "not a page of a PDF");
    }
    let page = q.page.to_string();
    let render = tokio::process::Command::new("pdftoppm")
        .args(["-r", &PAGE_DPI.to_string(), "-png", "-singlefile", "-f", &page, "-l", &page])
        .arg(&file)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    match tokio::time::timeout(RENDER_LIMIT, render).await {
        Err(_) => refuse(StatusCode::GATEWAY_TIMEOUT, "pdftoppm took too long, and was stopped"),
        Ok(Err(e)) => refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("pdftoppm: {e}")),
        Ok(Ok(o)) if o.stdout.starts_with(b"\x89PNG") => {
            ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "private, max-age=300")], o.stdout).into_response()
        }
        Ok(Ok(o)) => refuse(StatusCode::NOT_FOUND, format!("page {page} does not render: {}", String::from_utf8_lossy(&o.stderr).trim())),
    }
}

#[derive(Deserialize)]
pub struct SourceCode {
    tree: Option<String>,
    file: String,
    line: Option<u32>,
    end: Option<u32>,
}

/// `GET /api/atlas/source/code?tree=&file=&line=&end=` — the cited lines of a
/// text file as it is now, a few either side. Whether it moved since the store
/// was built is the reply's `mark`, not worked out again here.
pub async fn api_source_code(State(state): State<AppState>, Query(q): Query<SourceCode>) -> Response {
    let file = match place(&state, q.tree.as_deref()).and_then(|place| cited_file(&state.atlas, &place, &q.file)) {
        Ok(file) => file,
        Err(refused) => return refused.into_response(),
    };
    let size = tokio::fs::metadata(&file).await.map(|m| m.len());
    let bytes = match size {
        Ok(n) if n > MOST_TEXT => return refuse(StatusCode::PAYLOAD_TOO_LARGE, "the cited file is too large to show"),
        Ok(_) => tokio::fs::read(&file).await,
        Err(e) => Err(e),
    };
    let bytes = match bytes {
        Ok(bytes) if bytes.starts_with(b"%PDF-") || bytes.contains(&0) => return refuse(StatusCode::BAD_REQUEST, "not a text file"),
        Ok(bytes) => bytes,
        Err(e) => return refuse(StatusCode::INTERNAL_SERVER_ERROR, format!("{}: {e}", file.display())),
    };
    let line = q.line.unwrap_or(1).max(1);
    let end = q.end.unwrap_or(line).clamp(line, line.saturating_add(MOST_LINES));
    let (from, to) = (line.saturating_sub(3).max(1), end.saturating_add(6));
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<(u32, &str)> = (1..).zip(text.lines()).skip(from as usize - 1).take_while(|(n, _)| *n <= to).collect();
    Json(json!({"file": q.file, "line": q.line, "end": q.end, "lines": lines, "link": editor_link(&file, line)})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The map's vocabulary — layer names, node kinds, status names, symbol
    /// names — comes from the atlas's `graph.json`, never from `atlas.js`
    /// (the same rule `app.js` keeps for the Study Designer's vocabularies).
    /// A copy here would go stale the day `embarch-atlas` renames a layer.
    #[test]
    fn atlas_js_restates_no_served_vocabulary() {
        const ATLAS_JS: &str = include_str!("../assets/atlas.js");
        for word in [
            "\"Middleware\"",
            "\"Drivers\"",
            "SoC peripherals",
            "Components + signals",
            "\"unverified\"",
            "\"mismatch\"",
            "\"Resistor\"",
            "\"Capacitor\"",
            "\"MCU pin\"",
            "\"Peripheral\"",
        ] {
            assert!(!ATLAS_JS.contains(word), "atlas.js restates served vocabulary: {word}");
        }
        assert!(ATLAS_JS.contains("VOC.status") && ATLAS_JS.contains("VOC.layers"));
    }

    #[test]
    fn atlas_ids_are_target_at_commit_and_nothing_else() {
        assert!(valid_atlas_id("demo@0123456789ab"));
        assert!(valid_atlas_id("demo-board_2@abcdef"));
        assert!(!valid_atlas_id("core"));
        assert!(!valid_atlas_id("../x@abcdef"));
        assert!(!valid_atlas_id("core@xyz123"));
        assert!(!valid_atlas_id("core@abc"));
    }

    #[test]
    fn configuration_keys_are_twelve_hex_digits_and_nothing_else() {
        assert!(valid_key12("0123456789ab"));
        assert!(!valid_key12("0123456789AB"));
        assert!(!valid_key12("0123456789a"));
        assert!(!valid_key12("../../../etc"));
        assert!(!valid_key12("main@A+chg-1"));
    }

    #[test]
    fn doc_ids_cannot_leave_docs() {
        assert!(valid_doc_id("lsw100@04b"));
        assert!(valid_doc_id("sch:B"));
        assert!(valid_doc_id("mcu-rm@6"));
        assert!(!valid_doc_id("../hardware"));
        assert!(!valid_doc_id("a/b"));
        assert!(!valid_doc_id(""));
    }

    /// A command that says its pid and a call's thing, sleeps when told to, and lives until its stdin closes.
    #[cfg(unix)]
    fn stand_in(name: &str, idle: Duration, limit: Duration) -> (Arc<Servers>, Place, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("embarch-ui-servers-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("fw/embarch/atlas")).unwrap();
        let command = dir.join("embarch-atlas");
        let script = "#!/usr/bin/env python3\nimport json, os, sys, time\nfor l in sys.stdin:\n    m = json.loads(l)\n    if 'id' not in m: continue\n    \
            t = (m['params'].get('arguments') or {}).get('thing')\n    if t == 'slow': time.sleep(60)\n    \
            print(json.dumps({'id': m['id'], 'result': {'structuredContent': {'pid': os.getpid()}}}), flush=True)\n";
        std::fs::write(&command, script).unwrap();
        std::fs::set_permissions(&command, PermissionsExt::from_mode(0o755)).unwrap();
        let tree = dir.join("fw");
        let place = Place { main: tree.clone(), atlas: tree.join("embarch/atlas"), tree };
        (Servers::with(command, dir.join("state"), idle, limit), place, dir)
    }

    #[cfg(unix)]
    async fn gone(pid: &Value) -> bool {
        for _ in 0..100 {
            if !FsPath::new(&format!("/proc/{pid}")).exists() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_idle_server_is_ended_and_the_next_question_starts_another() {
        let (servers, place, dir) = stand_in("idle", Duration::from_millis(400), Duration::from_secs(20));
        let first = servers.ask(&place, "about", &json!({})).await.unwrap();
        assert!(gone(&first["pid"]).await, "still running after its idle time");
        assert!(servers.slots.lock().await.is_empty());
        let second = servers.ask(&place, "about", &json!({})).await.unwrap();
        assert_ne!(first["pid"], second["pid"]);
        drop(servers);
        assert!(gone(&second["pid"]).await, "a server outlived the list that held it");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_call_past_the_limit_ends_its_server_and_a_missing_command_says_so() {
        let (servers, place, dir) = stand_in("slow", IDLE, Duration::from_secs(2));
        let first = servers.ask(&place, "about", &json!({})).await.unwrap();
        assert!(matches!(servers.ask(&place, "about", &json!({"thing": "slow"})).await, Err(Failure::Slow)));
        assert!(gone(&first["pid"]).await);
        assert!(servers.ask(&place, "about", &json!({})).await.is_ok());
        let none = Servers::with(dir.join("no-such"), dir.join("state"), IDLE, CALL_LIMIT);
        let failure = none.ask(&place, "about", &json!({})).await.unwrap_err();
        assert!(matches!(&failure, Failure::Down(why) if why.contains("does not start")), "{failure:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_folder_that_holds_the_home_folder_is_no_allowed_root() {
        let dir = std::env::temp_dir().join(format!("embarch-ui-roots-{}", std::process::id()));
        let place = Place { tree: dir.join("fw"), main: dir.join("fw"), atlas: dir.join("fw/embarch/atlas") };
        let state = place.atlas.join("states/app@1");
        for folder in [state.join("build"), dir.join("zephyr"), dir.join("hal"), dir.join("lib")] {
            std::fs::create_dir_all(folder).unwrap();
        }
        let request = json!({"toolchain": "/", "hardware": {"fw_path": std::env::var("HOME").unwrap_or_default(), "atlas": "relative", "shared": [{"name": "s", "atlas": dir.join("lib")}]}});
        std::fs::write(state.join("request.json"), request.to_string()).unwrap();
        std::fs::write(state.join("build/CMakeCache.txt"), format!("# x\nZEPHYR_BASE:PATH={}\n", dir.join("zephyr").display())).unwrap();
        std::fs::write(state.join("build/zephyr_modules.txt"), format!("\"hal\":\"{0}\":\"{0}/zephyr\"\n", dir.join("hal").display())).unwrap();
        let real = dir.canonicalize().unwrap();
        let mut found = allowed_roots(&place);
        found.sort();
        found.dedup();
        assert_eq!(found, ["fw", "fw/embarch/atlas", "hal", "lib", "zephyr"].map(|p| real.join(p)));
        let _ = std::fs::remove_dir_all(dir);
    }
}
