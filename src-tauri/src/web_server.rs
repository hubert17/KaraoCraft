use axum::body::Body;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Multipart, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::convert::Infallible;
use std::env;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{broadcast, oneshot, Semaphore};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::tunnel::TunnelRuntimeSnapshot;
use crate::tunnel_config::{
    PersistedTunnelConfig, TunnelMode, TunnelProtocol, save_secrets, save_tunnel_config,
};
use crate::{
    get_or_refresh_runtime, has_allowed_extension, infer_audio_mime, infer_image_mime,
    read_image_bytes_for_webview, run_align_lyrics_mms_core, run_generate_melody_guide_core,
    run_render_mp4_core, run_separate_stems_core, sanitize_ext, sanitize_filename,
    sanitize_folder_base_name, unique_stamp, update_json_asset_paths, AppState,
    MmsAlignmentResponse, RenderCoreParams, ALLOWED_AUDIO_EXTS, ALLOWED_IMAGE_EXTS,
};

pub(crate) const DEFAULT_WEB_PORT: u16 = 48210;
const SESSION_COOKIE_NAME: &str = "kc_session";
const SESSION_IDLE_TTL: Duration = Duration::from_secs(90 * 60); // 90 minutes
const JANITOR_INTERVAL: Duration = Duration::from_secs(5 * 60);
const MAX_SINGLE_UPLOAD_BYTES: usize = 95 * 1024 * 1024;
const CHUNK_SIZE_BYTES: usize = 32 * 1024 * 1024;
const MAX_CHUNK_BODY_BYTES: usize = 40 * 1024 * 1024;
const MAX_TOTAL_UPLOAD_BYTES: u64 = 500 * 1024 * 1024;
const GLOBAL_CACHE_QUOTA_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_LOG_ENTRIES: usize = 200;
const MAX_ZIP_ENTRIES: usize = 64;
const MAX_ZIP_UNCOMPRESSED_BYTES: u64 = 500 * 1024 * 1024;
const AUTH_WINDOW: Duration = Duration::from_secs(5 * 60);
const MAX_AUTH_FAILURES: usize = 10;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebServerConfig {
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "default_bind_mode")]
    pub bind_mode: String, // "localhost" | "lan"
    #[serde(default = "default_true")]
    pub require_passcode: bool,
    #[serde(default)]
    pub passcode: Option<String>,
    #[serde(default = "default_true")]
    pub fast_audio_proxy: bool,
    #[serde(default = "default_true")]
    pub keep_awake: bool,
    #[serde(default)]
    pub external_url: Option<String>,
}

fn default_port() -> u16 {
    DEFAULT_WEB_PORT
}
fn default_bind_mode() -> String {
    "localhost".to_string()
}
fn default_true() -> bool {
    true
}

impl Default for WebServerConfig {
    fn default() -> Self {
        Self {
            port: DEFAULT_WEB_PORT,
            bind_mode: "localhost".to_string(),
            require_passcode: true,
            passcode: None,
            fast_audio_proxy: true,
            keep_awake: true,
            external_url: None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebActivityEvent {
    pub id: u64,
    pub timestamp_ms: u64,
    pub level: String,    // "info" | "warn" | "error"
    pub category: String, // "server" | "auth" | "upload" | "job" | "zip" | "export" | "cache"
    pub client_ip: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebServerStatus {
    pub running: bool,
    pub port: u16,
    pub bind_mode: String,
    pub local_url: Option<String>,
    pub lan_url: Option<String>,
    pub external_url: Option<String>,
    pub effective_tunnel_url: Option<String>,
    pub orbstack_origin: String,
    pub require_passcode: bool,
    pub passcode: String,
    pub fast_audio_proxy: bool,
    pub keep_awake: bool,
    pub active_sessions: usize,
    pub active_jobs: usize,
    pub cache_bytes: u64,
    pub log_file_path: String,
    pub logs: Vec<WebActivityEvent>,
    pub tunnel: TunnelRuntimeSnapshot,
    pub auto_start_tunnel: bool,
    pub has_tunnel_token: bool,
}

#[derive(Clone)]
struct SessionAsset {
    file_name: String,
    path: PathBuf,
    mime_type: String,
    kind: String, // "audio" | "image" | "video" | "zip"
    opus_proxy_path: Option<PathBuf>,
    aac_proxy_path: Option<PathBuf>,
}

struct PendingUpload {
    file_name: String,
    kind: String,
    total_size: u64,
    received_bytes: u64,
    temp_path: PathBuf,
}

struct WebSession {
    dir: PathBuf,
    last_active: Instant,
    active_job_count: usize,
    assets: HashMap<String, SessionAsset>,
    pending_uploads: HashMap<String, PendingUpload>,
}

impl WebSession {
    fn total_bytes(&self) -> u64 {
        dir_size_bytes(&self.dir)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct JobSseEvent {
    event_type: String, // "queued" | "progress" | "complete" | "error"
    stage: String,
    percent: u8,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct JobEntry {
    session_id: String,
    tx: broadcast::Sender<JobSseEvent>,
    latest_event: JobSseEvent,
    finished: bool,
    cancelled: Arc<AtomicBool>,
    tracked_pid: Arc<AtomicU32>,
}

struct WebRuntimeInner {
    running: bool,
    config: WebServerConfig,
    passcode: String,
    bound_port: u16,
    lan_ip: Option<String>,
    sessions: HashMap<String, WebSession>,
    jobs: HashMap<String, JobEntry>,
    auth_failures: HashMap<String, VecDeque<Instant>>,
    logs: VecDeque<WebActivityEvent>,
    shutdown_tx: Option<oneshot::Sender<()>>,
    janitor_shutdown_tx: Option<oneshot::Sender<()>>,
    caffeinate_child: Option<Child>,
}

pub(crate) struct WebHostState {
    inner: Mutex<WebRuntimeInner>,
    gpu_semaphore: Arc<Semaphore>,
    next_log_id: AtomicU64,
}

impl WebHostState {
    pub(crate) fn new_with_external_url(external_url: Option<String>) -> Self {
        let loaded = load_recent_logs_from_file(&activity_log_file_path(), MAX_LOG_ENTRIES);
        let next_id = loaded.back().map(|e| e.id + 1).unwrap_or(1);
        let config = WebServerConfig {
            external_url,
            ..WebServerConfig::default()
        };
        Self {
            inner: Mutex::new(WebRuntimeInner {
                running: false,
                config,
                passcode: generate_passcode(),
                bound_port: DEFAULT_WEB_PORT,
                lan_ip: detect_lan_ipv4(),
                sessions: HashMap::new(),
                jobs: HashMap::new(),
                auth_failures: HashMap::new(),
                logs: loaded,
                shutdown_tx: None,
                janitor_shutdown_tx: None,
                caffeinate_child: None,
            }),
            gpu_semaphore: Arc::new(Semaphore::new(1)),
            next_log_id: AtomicU64::new(next_id),
        }
    }

    pub(crate) fn is_running(&self) -> bool {
        self.inner.lock().map(|g| g.running).unwrap_or(false)
    }

    pub(crate) fn last_config(&self) -> WebServerConfig {
        self.inner
            .lock()
            .map(|g| g.config.clone())
            .unwrap_or_default()
    }

    pub(crate) fn active_port(&self) -> u16 {
        self.inner
            .lock()
            .map(|g| if g.running { g.bound_port } else { g.config.port })
            .unwrap_or(DEFAULT_WEB_PORT)
    }

    pub(crate) fn status_snapshot_with_tunnel(
        &self,
        tunnel: TunnelRuntimeSnapshot,
        tunnel_cfg: &PersistedTunnelConfig,
        has_tunnel_token: bool,
        effective_tunnel_url: Option<String>,
    ) -> WebServerStatus {
        let guard = self.inner.lock().expect("web_host lock");
        let port = if guard.running {
            guard.bound_port
        } else {
            guard.config.port
        };
        let local_url = if guard.running {
            Some(format!("http://127.0.0.1:{}", port))
        } else {
            None
        };
        let lan_url = if guard.running && guard.config.bind_mode == "lan" {
            guard
                .lan_ip
                .as_ref()
                .map(|ip| format!("http://{}:{}", ip, port))
        } else {
            None
        };
        let external_url = guard
            .config
            .external_url
            .as_ref()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());

        let active_sessions = guard.sessions.len();
        let active_jobs = guard.jobs.values().filter(|j| !j.finished).count();
        let cache_bytes: u64 = guard.sessions.values().map(|s| s.total_bytes()).sum();
        let log_file_path = activity_log_file_path().to_string_lossy().to_string();
        let logs: Vec<WebActivityEvent> = guard.logs.iter().cloned().collect();

        WebServerStatus {
            running: guard.running,
            port,
            bind_mode: guard.config.bind_mode.clone(),
            local_url,
            lan_url,
            external_url,
            effective_tunnel_url,
            orbstack_origin: format!("http://host.docker.internal:{}", port),
            require_passcode: guard.config.require_passcode,
            passcode: guard.passcode.clone(),
            fast_audio_proxy: guard.config.fast_audio_proxy,
            keep_awake: guard.config.keep_awake,
            active_sessions,
            active_jobs,
            cache_bytes,
            log_file_path,
            logs,
            tunnel,
            auto_start_tunnel: tunnel_cfg.auto_start_tunnel,
            has_tunnel_token,
        }
    }

    pub(crate) fn push_tunnel_log(
        &self,
        app: Option<&AppHandle>,
        level: &str,
        message: impl Into<String>,
    ) {
        self.push_log(app, level, "tunnel", "cloudflared", message);
    }

    fn push_log(
        &self,
        app: Option<&AppHandle>,
        level: &str,
        category: &str,
        client_ip: &str,
        message: impl Into<String>,
    ) {
        let ev = WebActivityEvent {
            id: self.next_log_id.fetch_add(1, Ordering::Relaxed),
            timestamp_ms: now_ms(),
            level: level.to_string(),
            category: category.to_string(),
            client_ip: client_ip.to_string(),
            message: message.into(),
        };
        if let Ok(mut guard) = self.inner.lock() {
            append_log_capped(&mut guard.logs, ev.clone(), MAX_LOG_ENTRIES);
        }
        append_log_to_file(&activity_log_file_path(), &ev);
        if let Some(handle) = app {
            let _ = handle.emit("web-server-log", &ev);
        }
    }
}

pub(crate) fn activity_log_file_path() -> PathBuf {
    if let Ok(home) = env::var("HOME") {
        PathBuf::from(home)
            .join("Library")
            .join("Caches")
            .join("com.karaocraft.app")
            .join("temp-logs")
            .join("web-server-activity.log")
    } else {
        env::temp_dir()
            .join("karaocraft-temp-logs")
            .join("web-server-activity.log")
    }
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    (y, m as u32, d as u32)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn format_utc_timestamp(ms: u64) -> String {
    let total_secs = (ms / 1000) as i64;
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = secs_of_day / 3600;
    let min = (secs_of_day % 3600) / 60;
    let sec = secs_of_day % 60;
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02} UTC",
        year, month, day, hour, min, sec
    )
}

fn parse_utc_timestamp_ms(s: &str) -> Option<u64> {
    let clean = s.trim().strip_suffix("UTC")?.trim();
    let (date_part, time_part) = clean.split_once(' ')?;
    let mut dp = date_part.split('-');
    let y: i64 = dp.next()?.parse().ok()?;
    let m: i64 = dp.next()?.parse().ok()?;
    let d: i64 = dp.next()?.parse().ok()?;
    let mut tp = time_part.split(':');
    let hh: i64 = tp.next()?.parse().ok()?;
    let mm: i64 = tp.next()?.parse().ok()?;
    let ss: i64 = tp.next()?.parse().ok()?;
    let days = days_from_civil(y, m, d);
    let secs = days * 86_400 + hh * 3600 + mm * 60 + ss;
    u64::try_from(secs).ok().map(|s| s * 1000)
}

fn format_log_line(ev: &WebActivityEvent) -> String {
    let msg_single_line = ev.message.replace(['\r', '\n'], " ");
    format!(
        "[{}] [{}] [{}] [{}] {}\n",
        format_utc_timestamp(ev.timestamp_ms),
        ev.level.to_ascii_uppercase(),
        ev.category.to_ascii_uppercase(),
        ev.client_ip,
        msg_single_line
    )
}

fn parse_log_line(line: &str, id: u64) -> Option<WebActivityEvent> {
    let rest = line.trim().strip_prefix('[')?;
    let (ts_str, rest) = rest.split_once("] [")?;
    let (lvl_str, rest) = rest.split_once("] [")?;
    let (cat_str, rest) = rest.split_once("] [")?;
    let (ip_str, msg_str) = rest.split_once("] ")?;
    Some(WebActivityEvent {
        id,
        timestamp_ms: parse_utc_timestamp_ms(ts_str).unwrap_or_else(now_ms),
        level: lvl_str.to_ascii_lowercase(),
        category: cat_str.to_ascii_lowercase(),
        client_ip: ip_str.to_string(),
        message: msg_str.to_string(),
    })
}

fn append_log_to_file(path: &Path, ev: &WebActivityEvent) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = file.write_all(format_log_line(ev).as_bytes());
    }
}

fn load_recent_logs_from_file(path: &Path, cap: usize) -> VecDeque<WebActivityEvent> {
    let mut out = VecDeque::with_capacity(cap);
    let Ok(content) = fs::read_to_string(path) else {
        return out;
    };
    for (idx, line) in content.lines().enumerate() {
        if let Some(ev) = parse_log_line(line, (idx as u64) + 1) {
            append_log_capped(&mut out, ev, cap);
        }
    }
    out
}

fn append_log_capped(logs: &mut VecDeque<WebActivityEvent>, ev: WebActivityEvent, cap: usize) {
    while logs.len() >= cap {
        logs.pop_front();
    }
    logs.push_back(ev);
}

#[derive(Clone)]
struct ServerCtx {
    app: AppHandle,
    host: Arc<WebHostState>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

pub(crate) fn generate_passcode() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut raw = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut raw);
    let chars: String = raw
        .iter()
        .map(|&b| ALPHABET[(b as usize) % ALPHABET.len()] as char)
        .collect();
    format!("{}-{}", &chars[..4], &chars[4..])
}

fn normalize_passcode_input(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

fn constant_time_verify_passcode(expected: &str, candidate: &str) -> bool {
    let exp_norm = normalize_passcode_input(expected);
    let cand_norm = normalize_passcode_input(candidate);
    if exp_norm.is_empty() || exp_norm.len() != cand_norm.len() {
        return false;
    }
    bool::from(exp_norm.as_bytes().ct_eq(cand_norm.as_bytes()))
}

fn detect_lan_ipv4() -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let addr = sock.local_addr().ok()?;
    match addr.ip() {
        IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() => Some(v4.to_string()),
        _ => None,
    }
}

fn extract_client_ip(headers: &HeaderMap, peer: SocketAddr) -> String {
    if let Some(cf) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        return cf.to_string();
    }
    if let Some(xff) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
    {
        if let Some(first) = xff.split(',').next().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    peer.ip().to_string()
}

fn is_forwarded_https(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().eq_ignore_ascii_case("https"))
        .unwrap_or(false)
}

fn parse_session_cookie(headers: &HeaderMap) -> Option<String> {
    let cookie_hdr = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie_hdr.split(';') {
        let trimmed = part.trim();
        if let Some(val) = trimmed.strip_prefix(&format!("{}=", SESSION_COOKIE_NAME)) {
            let token = val.trim();
            if !token.is_empty() && token.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(token.to_string());
            }
        }
    }
    None
}

fn build_session_cookie(session_id: &str, secure: bool, clear: bool) -> HeaderValue {
    let mut s = if clear {
        format!(
            "{}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
            SESSION_COOKIE_NAME
        )
    } else {
        format!(
            "{}={}; HttpOnly; SameSite=Lax; Path=/",
            SESSION_COOKIE_NAME, session_id
        )
    };
    if secure {
        s.push_str("; Secure");
    }
    HeaderValue::from_str(&s).unwrap_or_else(|_| HeaderValue::from_static(""))
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut sum = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(meta) = entry.metadata() {
            if meta.is_dir() {
                sum = sum.saturating_add(dir_size_bytes(&path));
            } else {
                sum = sum.saturating_add(meta.len());
            }
        }
    }
    sum
}

pub(crate) fn cleanup_all_web_temp_dirs() {
    let tmp = env::temp_dir();
    let Ok(entries) = fs::read_dir(tmp) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.starts_with("karaocraft_web_") {
            if path.is_dir() {
                let _ = fs::remove_dir_all(&path);
            } else {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

fn evict_expired_sessions(
    sessions: &mut HashMap<String, WebSession>,
    jobs: &mut HashMap<String, JobEntry>,
    idle_ttl: Duration,
    now: Instant,
) -> Vec<(String, u64)> {
    let expired_ids: Vec<String> = sessions
        .iter()
        .filter(|(_, sess)| {
            sess.active_job_count == 0 && now.duration_since(sess.last_active) >= idle_ttl
        })
        .map(|(id, _)| id.clone())
        .collect();

    let mut freed = Vec::with_capacity(expired_ids.len());
    for id in expired_ids {
        if let Some(sess) = sessions.remove(&id) {
            let bytes = sess.total_bytes();
            let _ = fs::remove_dir_all(&sess.dir);
            jobs.retain(|_, job| job.session_id != id || !job.finished);
            freed.push((id, bytes));
        }
    }
    freed
}

fn is_rate_limited(
    failures: &mut HashMap<String, VecDeque<Instant>>,
    ip: &str,
    now: Instant,
) -> bool {
    let entry = failures.entry(ip.to_string()).or_default();
    while let Some(&front) = entry.front() {
        if now.duration_since(front) >= AUTH_WINDOW {
            entry.pop_front();
        } else {
            break;
        }
    }
    entry.len() >= MAX_AUTH_FAILURES
}

fn record_auth_failure(failures: &mut HashMap<String, VecDeque<Instant>>, ip: &str, now: Instant) {
    let entry = failures.entry(ip.to_string()).or_default();
    while let Some(&front) = entry.front() {
        if now.duration_since(front) >= AUTH_WINDOW {
            entry.pop_front();
        } else {
            break;
        }
    }
    entry.push_back(now);
}

fn create_session_in_locked(inner: &mut WebRuntimeInner) -> Result<String, String> {
    let session_id = random_hex(16);
    let session_dir = env::temp_dir().join(format!("karaocraft_web_{}", session_id));
    fs::create_dir_all(&session_dir)
        .map_err(|e| format!("Failed to create web session directory: {}", e))?;
    inner.sessions.insert(
        session_id.clone(),
        WebSession {
            dir: session_dir,
            last_active: Instant::now(),
            active_job_count: 0,
            assets: HashMap::new(),
            pending_uploads: HashMap::new(),
        },
    );
    Ok(session_id)
}

fn require_session(host: &WebHostState, headers: &HeaderMap) -> Result<String, StatusCode> {
    let mut guard = host.inner.lock().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if let Some(sid) = parse_session_cookie(headers) {
        if let Some(sess) = guard.sessions.get_mut(&sid) {
            sess.last_active = Instant::now();
            return Ok(sid);
        }
    }
    Err(StatusCode::UNAUTHORIZED)
}

fn check_global_quota(inner: &WebRuntimeInner, incoming_bytes: u64) -> Result<(), (StatusCode, String)> {
    let used: u64 = inner.sessions.values().map(|s| s.total_bytes()).sum();
    if used.saturating_add(incoming_bytes) > GLOBAL_CACHE_QUOTA_BYTES {
        return Err((
            StatusCode::INSUFFICIENT_STORAGE,
            "Host web cache quota (4 GB) reached. Clear cache on host Mac or wait for idle cleanup."
                .to_string(),
        ));
    }
    Ok(())
}

fn resolve_asset_kind(file_name: &str, explicit_kind: Option<&str>) -> Result<String, String> {
    let p = Path::new(file_name);
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match explicit_kind.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "image" => {
            if has_allowed_extension(p, ALLOWED_IMAGE_EXTS) {
                Ok("image".to_string())
            } else {
                Err("Unsupported image file extension.".to_string())
            }
        }
        "zip" => {
            if ext == "zip" {
                Ok("zip".to_string())
            } else {
                Err("Expected a .zip project archive.".to_string())
            }
        }
        "audio" => {
            if has_allowed_extension(p, ALLOWED_AUDIO_EXTS) {
                Ok("audio".to_string())
            } else {
                Err("Unsupported audio file extension.".to_string())
            }
        }
        _ => {
            if ext == "zip" {
                Ok("zip".to_string())
            } else if has_allowed_extension(p, ALLOWED_IMAGE_EXTS) {
                Ok("image".to_string())
            } else if has_allowed_extension(p, ALLOWED_AUDIO_EXTS) {
                Ok("audio".to_string())
            } else {
                Err("Unsupported file type for KaraoCraft web upload.".to_string())
            }
        }
    }
}

fn infer_mime_for_kind(path: &Path, kind: &str) -> String {
    match kind {
        "image" => infer_image_mime(path),
        "zip" => "application/zip".to_string(),
        "video" => "video/mp4".to_string(),
        _ => infer_audio_mime(path),
    }
}

pub(crate) fn emit_status_event(app: &AppHandle) {
    let state = app.state::<AppState>();
    let status = state.web_server_status();
    let _ = app.emit("web-server-status", &status);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    app: &'static str,
    mode: &'static str,
    auth_required: bool,
    authenticated: bool,
    session_alive: bool,
    fast_audio_proxy: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HealthQuery {
    passive: Option<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginRequest {
    passcode: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenQuery {
    token: Option<String>,
}

async fn api_health(
    State(ctx): State<ServerCtx>,
    Query(query): Query<HealthQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let passive = query.passive == Some(1);
    let mut guard = match ctx.host.inner.lock() {
        Ok(g) => g,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let require_passcode = guard.config.require_passcode;
    let fast_audio_proxy = guard.config.fast_audio_proxy;

    let existing_sid = parse_session_cookie(&headers).filter(|sid| guard.sessions.contains_key(sid));
    if !passive {
        if let Some(ref sid) = existing_sid {
            if let Some(sess) = guard.sessions.get_mut(sid) {
                sess.last_active = Instant::now();
            }
        }
    }

    let mut set_cookie: Option<HeaderValue> = None;
    let mut session_alive = existing_sid.is_some();
    let authenticated = if existing_sid.is_some() {
        true
    } else if !require_passcode {
        if passive {
            // Passive poll must not auto-create a session when checking if the previous session expired
            true
        } else {
            match create_session_in_locked(&mut guard) {
                Ok(sid) => {
                    let ip = extract_client_ip(&headers, peer);
                    let secure = is_forwarded_https(&headers);
                    set_cookie = Some(build_session_cookie(&sid, secure, false));
                    session_alive = true;
                    drop(guard);
                    ctx.host.push_log(
                        Some(&ctx.app),
                        "info",
                        "auth",
                        &ip,
                        "Auto-created open web session (passcode disabled)",
                    );
                    emit_status_event(&ctx.app);
                    true
                }
                Err(_) => false,
            }
        }
    } else {
        false
    };

    let body = Json(HealthResponse {
        app: "karaocraft",
        mode: "web",
        auth_required: require_passcode,
        authenticated,
        session_alive,
        fast_audio_proxy,
    });
    let mut resp = body.into_response();
    if let Some(cookie) = set_cookie {
        resp.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    resp
}

async fn api_login(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Response {
    let ip = extract_client_ip(&headers, peer);
    let secure = is_forwarded_https(&headers);
    let now = Instant::now();

    let mut guard = match ctx.host.inner.lock() {
        Ok(g) => g,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };

    if guard.config.require_passcode {
        if is_rate_limited(&mut guard.auth_failures, &ip, now) {
            drop(guard);
            ctx.host.push_log(
                Some(&ctx.app),
                "warn",
                "auth",
                &ip,
                "Rate-limited login attempt (too many wrong passcodes)",
            );
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({ "error": "Too many failed passcode attempts. Wait 5 minutes." })),
            )
                .into_response();
        }
        if !constant_time_verify_passcode(&guard.passcode, &payload.passcode) {
            record_auth_failure(&mut guard.auth_failures, &ip, now);
            drop(guard);
            ctx.host.push_log(
                Some(&ctx.app),
                "warn",
                "auth",
                &ip,
                "Rejected invalid access passcode",
            );
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "Invalid access passcode." })),
            )
                .into_response();
        }
    }

    let sid = match create_session_in_locked(&mut guard) {
        Ok(s) => s,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response();
        }
    };
    drop(guard);

    ctx.host
        .push_log(Some(&ctx.app), "info", "auth", &ip, "Browser session authenticated");
    emit_status_event(&ctx.app);

    let mut resp = Json(serde_json::json!({ "ok": true })).into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, build_session_cookie(&sid, secure, false));
    resp
}

async fn api_logout(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let ip = extract_client_ip(&headers, peer);
    let secure = is_forwarded_https(&headers);
    if let Some(sid) = parse_session_cookie(&headers) {
        if let Ok(mut guard) = ctx.host.inner.lock() {
            if let Some(sess) = guard.sessions.remove(&sid) {
                let _ = fs::remove_dir_all(&sess.dir);
            }
            guard.jobs.retain(|_, j| j.session_id != sid || !j.finished);
        }
        ctx.host
            .push_log(Some(&ctx.app), "info", "auth", &ip, "Browser session signed out");
        emit_status_event(&ctx.app);
    }

    let mut resp = Json(serde_json::json!({ "ok": true })).into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, build_session_cookie("", secure, true));
    resp
}

async fn api_capabilities(State(ctx): State<ServerCtx>, headers: HeaderMap) -> Response {
    if let Err(code) = require_session(&ctx.host, &headers) {
        return code.into_response();
    }
    let app = ctx.app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let mut caps = get_or_refresh_runtime(&app, false).caps;
        // Never leak local Mac filesystem paths to remote browsers
        caps.ffmpeg_path = None;
        caps
    })
    .await;

    match res {
        Ok(caps) => Json(caps).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Capability check failed: {}", e) })),
        )
            .into_response(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UploadedAssetResponse {
    asset_id: String,
    file_name: String,
    mime_type: String,
    size: u64,
}

async fn api_upload_asset(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let mut explicit_kind: Option<String> = None;
    let mut uploaded_file_name: Option<String> = None;
    let mut temp_written_path: Option<PathBuf> = None;
    let mut written_bytes: u64 = 0;

    let session_dir = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        sess.dir.clone()
    };

    while let Ok(Some(mut field)) = multipart.next_field().await {
        let field_name = field.name().unwrap_or("").to_string();
        if field_name == "kind" {
            if let Ok(text) = field.text().await {
                explicit_kind = Some(text);
            }
            continue;
        }
        if field_name != "file" {
            continue;
        }

        let raw_name = field
            .file_name()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "upload.bin".to_string());
        let safe_name = sanitize_filename(&raw_name);
        uploaded_file_name = Some(safe_name.clone());

        let tmp_name = format!("up_{}_{}", unique_stamp(), safe_name);
        let dest_path = session_dir.join(tmp_name);
        let mut file = match File::create(&dest_path) {
            Ok(f) => f,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Failed to create upload file: {}", e) })),
                )
                    .into_response();
            }
        };

        while let Ok(Some(chunk)) = field.chunk().await {
            written_bytes = written_bytes.saturating_add(chunk.len() as u64);
            if written_bytes > MAX_SINGLE_UPLOAD_BYTES as u64 {
                drop(file);
                let _ = fs::remove_file(&dest_path);
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(serde_json::json!({ "error": "File exceeds 95 MB single upload limit; use chunked upload." })),
                )
                    .into_response();
            }
            if let Err(e) = file.write_all(&chunk) {
                drop(file);
                let _ = fs::remove_file(&dest_path);
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Failed writing upload chunk: {}", e) })),
                )
                    .into_response();
            }
        }
        temp_written_path = Some(dest_path);
        break;
    }

    let (Some(file_name), Some(dest_path)) = (uploaded_file_name, temp_written_path) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Missing multipart 'file' field." })),
        )
            .into_response();
    };

    let kind = match resolve_asset_kind(&file_name, explicit_kind.as_deref()) {
        Ok(k) => k,
        Err(msg) => {
            let _ = fs::remove_file(&dest_path);
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))).into_response();
        }
    };

    let mime_type = infer_mime_for_kind(&dest_path, &kind);
    let asset_id = random_hex(12);

    let mut guard = match ctx.host.inner.lock() {
        Ok(g) => g,
        Err(_) => {
            let _ = fs::remove_file(&dest_path);
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    if let Err((code, msg)) = check_global_quota(&guard, 0) {
        let _ = fs::remove_file(&dest_path);
        return (code, Json(serde_json::json!({ "error": msg }))).into_response();
    }
    let Some(sess) = guard.sessions.get_mut(&sid) else {
        let _ = fs::remove_file(&dest_path);
        return StatusCode::UNAUTHORIZED.into_response();
    };
    sess.last_active = Instant::now();
    sess.assets.insert(
        asset_id.clone(),
        SessionAsset {
            file_name: file_name.clone(),
            path: dest_path,
            mime_type: mime_type.clone(),
            kind,
            opus_proxy_path: None,
            aac_proxy_path: None,
        },
    );
    drop(guard);

    let mb = written_bytes as f64 / (1024.0 * 1024.0);
    ctx.host.push_log(
        Some(&ctx.app),
        "info",
        "upload",
        &ip,
        format!("Uploaded '{}' ({:.1} MB)", file_name, mb),
    );
    emit_status_event(&ctx.app);

    Json(UploadedAssetResponse {
        asset_id,
        file_name,
        mime_type,
        size: written_bytes,
    })
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkInitRequest {
    file_name: String,
    total_size: u64,
    #[serde(default)]
    kind: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChunkInitResponse {
    upload_id: String,
    chunk_size: usize,
}

async fn api_upload_init(
    State(ctx): State<ServerCtx>,
    headers: HeaderMap,
    Json(req): Json<ChunkInitRequest>,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let safe_name = sanitize_filename(&req.file_name);
    let kind = match resolve_asset_kind(&safe_name, req.kind.as_deref()) {
        Ok(k) => k,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))).into_response();
        }
    };
    if req.total_size == 0 || req.total_size > MAX_TOTAL_UPLOAD_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({ "error": "Upload size must be between 1 byte and 500 MB." })),
        )
            .into_response();
    }

    let mut guard = match ctx.host.inner.lock() {
        Ok(g) => g,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    if let Err((code, msg)) = check_global_quota(&guard, req.total_size) {
        return (code, Json(serde_json::json!({ "error": msg }))).into_response();
    }
    let Some(sess) = guard.sessions.get_mut(&sid) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let upload_id = random_hex(12);
    let part_path = sess.dir.join(format!("chunked_{}_{}", upload_id, safe_name));
    if let Err(e) = File::create(&part_path) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to allocate chunk upload: {}", e) })),
        )
            .into_response();
    }
    sess.pending_uploads.insert(
        upload_id.clone(),
        PendingUpload {
            file_name: safe_name,
            kind,
            total_size: req.total_size,
            received_bytes: 0,
            temp_path: part_path,
        },
    );
    Json(ChunkInitResponse {
        upload_id,
        chunk_size: CHUNK_SIZE_BYTES,
    })
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkQuery {
    offset: Option<u64>,
}

async fn api_upload_chunk(
    State(ctx): State<ServerCtx>,
    AxumPath(upload_id): AxumPath<String>,
    Query(query): Query<ChunkQuery>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    if body.len() > MAX_CHUNK_BODY_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({ "error": "Chunk exceeds 40 MB max." })),
        )
            .into_response();
    }

    let (part_path, expected_offset, max_total) = {
        let mut guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get_mut(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        sess.last_active = Instant::now();
        let Some(pending) = sess.pending_uploads.get(&upload_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Chunk upload session not found." })),
            )
                .into_response();
        };
        if let Some(off) = query.offset {
            if off != pending.received_bytes {
                return (
                    StatusCode::CONFLICT,
                    Json(serde_json::json!({ "error": format!("Unexpected chunk offset {} (expected {}).", off, pending.received_bytes) })),
                )
                    .into_response();
            }
        }
        if pending.received_bytes.saturating_add(body.len() as u64) > pending.total_size {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Chunk bytes exceed declared totalSize." })),
            )
                .into_response();
        }
        (
            pending.temp_path.clone(),
            pending.received_bytes,
            pending.total_size,
        )
    };

    let write_res = tokio::task::spawn_blocking(move || -> Result<u64, String> {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .open(&part_path)
            .map_err(|e| format!("Failed opening chunk file: {}", e))?;
        f.seek(SeekFrom::Start(expected_offset))
            .map_err(|e| format!("Failed seeking chunk file: {}", e))?;
        f.write_all(&body)
            .map_err(|e| format!("Failed writing chunk: {}", e))?;
        Ok(expected_offset + body.len() as u64)
    })
    .await;

    let new_offset = match write_res {
        Ok(Ok(n)) => n,
        Ok(Err(e)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e.to_string() })),
            )
                .into_response();
        }
    };

    if let Ok(mut guard) = ctx.host.inner.lock() {
        if let Some(sess) = guard.sessions.get_mut(&sid) {
            if let Some(pending) = sess.pending_uploads.get_mut(&upload_id) {
                pending.received_bytes = new_offset;
            }
        }
    }

    Json(serde_json::json!({
        "receivedBytes": new_offset,
        "totalSize": max_total
    }))
    .into_response()
}

async fn api_upload_complete(
    State(ctx): State<ServerCtx>,
    AxumPath(upload_id): AxumPath<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let mut guard = match ctx.host.inner.lock() {
        Ok(g) => g,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let Some(sess) = guard.sessions.get_mut(&sid) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some(pending) = sess.pending_uploads.remove(&upload_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Chunk upload session not found." })),
        )
            .into_response();
    };
    if pending.received_bytes != pending.total_size {
        let _ = fs::remove_file(&pending.temp_path);
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Incomplete chunk upload." })),
        )
            .into_response();
    }

    let mime_type = infer_mime_for_kind(&pending.temp_path, &pending.kind);
    let asset_id = random_hex(12);
    let file_name = pending.file_name.clone();
    let size = pending.total_size;

    sess.assets.insert(
        asset_id.clone(),
        SessionAsset {
            file_name: file_name.clone(),
            path: pending.temp_path,
            mime_type: mime_type.clone(),
            kind: pending.kind,
            opus_proxy_path: None,
            aac_proxy_path: None,
        },
    );
    drop(guard);

    let mb = size as f64 / (1024.0 * 1024.0);
    ctx.host.push_log(
        Some(&ctx.app),
        "info",
        "upload",
        &ip,
        format!("Uploaded '{}' via chunks ({:.1} MB)", file_name, mb),
    );
    emit_status_event(&ctx.app);

    Json(UploadedAssetResponse {
        asset_id,
        file_name,
        mime_type,
        size,
    })
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetQuery {
    download: Option<u8>,
    preview: Option<String>,
}

fn build_audio_preview_proxy(
    ffmpeg_path: &Path,
    master_path: &Path,
    out_dir: &Path,
    asset_id: &str,
    codec: &str,
) -> Result<(PathBuf, String), String> {
    if codec == "opus" {
        let out_path = out_dir.join(format!("proxy_{}_64k.webm", asset_id));
        if out_path.is_file() {
            return Ok((out_path, "audio/webm".to_string()));
        }
        let tmp_path = out_dir.join(format!("proxy_{}_64k.tmp.webm", asset_id));
        let out = Command::new(ffmpeg_path)
            .args([
                "-y",
                "-v",
                "error",
                "-i",
            ])
            .arg(master_path)
            .args([
                "-vn",
                "-c:a",
                "libopus",
                "-b:a",
                "64k",
                "-vbr",
                "on",
                "-application",
                "audio",
                "-f",
                "webm",
            ])
            .arg(&tmp_path)
            .output()
            .map_err(|e| format!("Failed launching FFmpeg Opus proxy: {}", e))?;
        if out.status.success() && tmp_path.is_file() {
            let _ = fs::rename(&tmp_path, &out_path);
            return Ok((out_path, "audio/webm".to_string()));
        }
        let _ = fs::remove_file(&tmp_path);
    }

    // Fallback or explicit AAC proxy
    let out_path = out_dir.join(format!("proxy_{}_96k.m4a", asset_id));
    if out_path.is_file() {
        return Ok((out_path, "audio/mp4".to_string()));
    }
    let tmp_path = out_dir.join(format!("proxy_{}_96k.tmp.m4a", asset_id));
    for encoder in ["aac_at", "aac"] {
        let out = Command::new(ffmpeg_path)
            .args(["-y", "-v", "error", "-i"])
            .arg(master_path)
            .args([
                "-vn",
                "-c:a",
                encoder,
                "-b:a",
                "96k",
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
            ])
            .arg(&tmp_path)
            .output();
        if let Ok(o) = out {
            if o.status.success() && tmp_path.is_file() {
                let _ = fs::rename(&tmp_path, &out_path);
                return Ok((out_path, "audio/mp4".to_string()));
            }
        }
        let _ = fs::remove_file(&tmp_path);
    }

    Err("Could not transcode audio preview proxy.".to_string())
}

fn parse_http_range(range_hdr: &str, file_len: u64) -> Option<(u64, u64)> {
    if file_len == 0 {
        return None;
    }
    let spec = range_hdr.trim().strip_prefix("bytes=")?;
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_len.saturating_sub(suffix);
        return Some((start, file_len - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= file_len {
        return None;
    }
    let end = if end_s.is_empty() {
        file_len - 1
    } else {
        end_s.parse::<u64>().ok()?.min(file_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

async fn api_get_asset(
    State(ctx): State<ServerCtx>,
    AxumPath(asset_id): AxumPath<String>,
    Query(query): Query<AssetQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let (asset, session_dir, fast_proxy_enabled) = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let Some(asset) = sess.assets.get(&asset_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Asset expired or not found. Please reload or re-upload." })),
            )
                .into_response();
        };
        (asset.clone(), sess.dir.clone(), guard.config.fast_audio_proxy)
    };

    let want_preview = query.preview.as_deref().unwrap_or("").trim().to_ascii_lowercase();
    let (serve_path, serve_mime) = if fast_proxy_enabled
        && asset.kind == "audio"
        && matches!(want_preview.as_str(), "opus" | "aac")
    {
        let cached_opt = if want_preview == "opus" {
            asset.opus_proxy_path.clone()
        } else {
            asset.aac_proxy_path.clone()
        };

        if let Some(p) = cached_opt.filter(|p| p.is_file()) {
            let mime = if want_preview == "opus" {
                "audio/webm".to_string()
            } else {
                "audio/mp4".to_string()
            };
            (p, mime)
        } else {
            let app_clone = ctx.app.clone();
            let master_path = asset.path.clone();
            let s_dir = session_dir.clone();
            let aid = asset_id.clone();
            let codec = want_preview.clone();
            let proxy_res = tokio::task::spawn_blocking(move || {
                let runtime = get_or_refresh_runtime(&app_clone, false);
                let Some(ffmpeg_path) = runtime.ffmpeg_path else {
                    return Err("FFmpeg unavailable".to_string());
                };
                build_audio_preview_proxy(&ffmpeg_path, &master_path, &s_dir, &aid, &codec)
            })
            .await;

            match proxy_res {
                Ok(Ok((proxy_path, proxy_mime))) => {
                    if let Ok(mut guard) = ctx.host.inner.lock() {
                        if let Some(sess) = guard.sessions.get_mut(&sid) {
                            if let Some(a) = sess.assets.get_mut(&asset_id) {
                                if want_preview == "opus" {
                                    a.opus_proxy_path = Some(proxy_path.clone());
                                } else {
                                    a.aac_proxy_path = Some(proxy_path.clone());
                                }
                            }
                        }
                    }
                    (proxy_path, proxy_mime)
                }
                _ => (asset.path.clone(), asset.mime_type.clone()),
            }
        }
    } else if asset.kind == "image" {
        let p = asset.path.clone();
        let converted = tokio::task::spawn_blocking(move || read_image_bytes_for_webview(&p)).await;
        match converted {
            Ok(Ok(bytes)) => {
                let mut resp = Response::new(Body::from(bytes));
                resp.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_str(&asset.mime_type)
                        .unwrap_or(HeaderValue::from_static("image/png")),
                );
                return resp;
            }
            _ => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    } else {
        (asset.path.clone(), asset.mime_type.clone())
    };

    if query.download == Some(1) && asset.kind == "video" {
        ctx.host.push_log(
            Some(&ctx.app),
            "info",
            "export",
            &ip,
            format!("Downloaded MP4 '{}'", asset.file_name),
        );
    }

    let range_header = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let read_res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, u64, Option<(u64, u64)>), std::io::Error> {
        let mut f = File::open(&serve_path)?;
        let total_len = f.metadata()?.len();
        if let Some(ref rh) = range_header {
            if let Some((start, end)) = parse_http_range(rh, total_len) {
                let len = (end - start + 1) as usize;
                let mut buf = vec![0u8; len];
                f.seek(SeekFrom::Start(start))?;
                f.read_exact(&mut buf)?;
                return Ok((buf, total_len, Some((start, end))));
            }
        }
        let mut buf = Vec::with_capacity(total_len as usize);
        f.read_to_end(&mut buf)?;
        Ok((buf, total_len, None))
    })
    .await;

    let (bytes, total_len, range_opt) = match read_res {
        Ok(Ok(data)) => data,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    let mut builder = Response::builder()
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_TYPE, serve_mime)
        .header(header::CACHE_CONTROL, "private, max-age=300");

    if query.download == Some(1) {
        let disp = format!("attachment; filename=\"{}\"", sanitize_filename(&asset.file_name));
        builder = builder.header(header::CONTENT_DISPOSITION, disp);
    }

    if let Some((start, end)) = range_opt {
        builder = builder
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", start, end, total_len))
            .header(header::CONTENT_LENGTH, bytes.len().to_string());
    } else {
        builder = builder
            .status(StatusCode::OK)
            .header(header::CONTENT_LENGTH, total_len.to_string());
    }

    builder
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn spawn_session_job<F>(
    ctx: ServerCtx,
    sid: String,
    ip: String,
    label: String,
    category: &'static str,
    work_fn: F,
) -> Result<String, (StatusCode, String)>
where
    F: FnOnce(&AppHandle, &AppState, &Arc<AtomicU32>, &dyn Fn(&str, u8, &str)) -> Result<serde_json::Value, String>
        + Send
        + 'static,
{
    let job_id = random_hex(12);
    let (tx, _) = broadcast::channel::<JobSseEvent>(64);
    let cancelled = Arc::new(AtomicBool::new(false));
    let tracked_pid = Arc::new(AtomicU32::new(0));

    let initial_ev = JobSseEvent {
        event_type: "queued".to_string(),
        stage: "queued".to_string(),
        percent: 1,
        message: format!("{} queued...", label),
        result: None,
        error: None,
    };

    {
        let mut guard = ctx
            .host
            .inner
            .lock()
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "State lock failed".to_string()))?;
        let Some(sess) = guard.sessions.get_mut(&sid) else {
            return Err((StatusCode::UNAUTHORIZED, "Session expired".to_string()));
        };
        sess.active_job_count = sess.active_job_count.saturating_add(1);
        sess.last_active = Instant::now();
        guard.jobs.insert(
            job_id.clone(),
            JobEntry {
                session_id: sid.clone(),
                tx: tx.clone(),
                latest_event: initial_ev.clone(),
                finished: false,
                cancelled: cancelled.clone(),
                tracked_pid: tracked_pid.clone(),
            },
        );
    }

    ctx.host
        .push_log(Some(&ctx.app), "info", category, &ip, format!("Started {}", label));
    emit_status_event(&ctx.app);

    let jid = job_id.clone();
    tauri::async_runtime::spawn(async move {
        let _permit = ctx.host.gpu_semaphore.clone().acquire_owned().await;
        let started_at = Instant::now();

        if cancelled.load(Ordering::SeqCst) {
            finalize_job(&ctx, &sid, &jid, &ip, &label, category, started_at, Err("Cancelled".to_string()));
            return;
        }

        let ctx_prog = ctx.clone();
        let jid_prog = jid.clone();
        let tx_prog = tx.clone();
        let on_progress = Arc::new(move |stage: &str, percent: u8, message: &str| {
            let ev = JobSseEvent {
                event_type: "progress".to_string(),
                stage: stage.to_string(),
                percent,
                message: message.to_string(),
                result: None,
                error: None,
            };
            if let Ok(mut guard) = ctx_prog.host.inner.lock() {
                if let Some(entry) = guard.jobs.get_mut(&jid_prog) {
                    entry.latest_event = ev.clone();
                }
            }
            let _ = tx_prog.send(ev);
        });

        let app_clone = ctx.app.clone();
        let tracked_clone = tracked_pid.clone();
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            let state = app_clone.state::<AppState>();
            work_fn(&app_clone, &state, &tracked_clone, &*on_progress)
        })
        .await;

        let final_res = match outcome {
            Ok(r) => r,
            Err(e) => Err(format!("Job panicked: {}", e)),
        };

        finalize_job(&ctx, &sid, &jid, &ip, &label, category, started_at, final_res);
    });

    Ok(job_id)
}

fn finalize_job(
    ctx: &ServerCtx,
    sid: &str,
    jid: &str,
    ip: &str,
    label: &str,
    category: &str,
    started_at: Instant,
    res: Result<serde_json::Value, String>,
) {
    let elapsed_sec = started_at.elapsed().as_secs_f64();
    let ev = match &res {
        Ok(val) => JobSseEvent {
            event_type: "complete".to_string(),
            stage: "done".to_string(),
            percent: 100,
            message: format!("{} complete", label),
            result: Some(val.clone()),
            error: None,
        },
        Err(err) => JobSseEvent {
            event_type: "error".to_string(),
            stage: "error".to_string(),
            percent: 0,
            message: err.clone(),
            result: None,
            error: Some(err.clone()),
        },
    };

    if let Ok(mut guard) = ctx.host.inner.lock() {
        if let Some(sess) = guard.sessions.get_mut(sid) {
            sess.active_job_count = sess.active_job_count.saturating_sub(1);
            sess.last_active = Instant::now();
        }
        if let Some(entry) = guard.jobs.get_mut(jid) {
            entry.latest_event = ev.clone();
            entry.finished = true;
            let _ = entry.tx.send(ev);
        }
    }

    match res {
        Ok(_) => ctx.host.push_log(
            Some(&ctx.app),
            "info",
            category,
            ip,
            format!("Completed {} ({:.1}s)", label, elapsed_sec),
        ),
        Err(ref err) => ctx.host.push_log(
            Some(&ctx.app),
            "error",
            category,
            ip,
            format!("{} failed ({:.1}s): {}", label, elapsed_sec, err),
        ),
    }
    emit_status_event(&ctx.app);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebSeparateRequest {
    asset_id: String,
    mode: String,
    #[serde(default)]
    song_title: Option<String>,
}

async fn api_job_separate(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<WebSeparateRequest>,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let (input_asset, session_dir) = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let Some(asset) = sess.assets.get(&req.asset_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Audio asset expired or not found." })),
            )
                .into_response();
        };
        (asset.clone(), sess.dir.clone())
    };

    let ctx_clone = ctx.clone();
    let sid_clone = sid.clone();
    let mode = req.mode.clone();
    let song_title = req.song_title.clone();
    let label = format!("AI Stem Separation ({})", if mode == "max" { "MAX" } else { "FAST" });

    match spawn_session_job(ctx, sid, ip, label, "job", move |app, state, tracked_pid, on_progress| {
        let runtime = get_or_refresh_runtime(app, false);
        let out_dir = session_dir.join(format!("stems_{}", unique_stamp()));
        let stem_base = Path::new(&input_asset.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| s.to_string())
            .or(song_title)
            .unwrap_or_else(|| "KaraoCraft_Song".to_string());
        let base_name = sanitize_filename(&stem_base);

        let res = run_separate_stems_core(
            &runtime,
            state,
            &input_asset.path,
            &out_dir,
            &mode,
            &base_name,
            Some(tracked_pid.as_ref()),
            |stage, pct, msg| on_progress(stage, pct, msg),
        )?;

        let register_stem = |path_str: &str| -> Result<serde_json::Value, String> {
            let p = PathBuf::from(path_str);
            let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let file_name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("stem.flac")
                .to_string();
            let mime_type = infer_audio_mime(&p);
            let aid = random_hex(12);
            let mut guard = ctx_clone
                .host
                .inner
                .lock()
                .map_err(|_| "State lock failed".to_string())?;
            let sess = guard
                .sessions
                .get_mut(&sid_clone)
                .ok_or_else(|| "Session expired during separation.".to_string())?;
            sess.assets.insert(
                aid.clone(),
                SessionAsset {
                    file_name: file_name.clone(),
                    path: p,
                    mime_type: mime_type.clone(),
                    kind: "audio".to_string(),
                    opus_proxy_path: None,
                    aac_proxy_path: None,
                },
            );
            Ok(serde_json::json!({
                "assetId": aid,
                "fileName": file_name,
                "mimeType": mime_type,
                "size": size
            }))
        };

        let vocal_asset = register_stem(&res.vocal_path)?;
        let inst_asset = register_stem(&res.instrumental_path)?;
        let backing_asset = match res.backing_vocal_path {
            Some(ref bp) => Some(register_stem(bp)?),
            None => None,
        };

        Ok(serde_json::json!({
            "vocalAsset": vocal_asset,
            "instrumentalAsset": inst_asset,
            "backingVocalAsset": backing_asset,
            "modeUsed": res.mode_used
        }))
    }) {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(serde_json::json!({ "jobId": job_id }))).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebAlignRequest {
    asset_id: String,
    lyric_words: Vec<String>,
}

async fn api_job_align(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<WebAlignRequest>,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let audio_path = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let Some(asset) = sess.assets.get(&req.asset_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Vocal asset expired or not found." })),
            )
                .into_response();
        };
        asset.path.clone()
    };

    let words = req.lyric_words;
    match spawn_session_job(
        ctx,
        sid,
        ip,
        "MMS_FA Phonetic Alignment".to_string(),
        "job",
        move |app, state, tracked_pid, on_progress| {
            on_progress("aligning", 35, "Running phonetic alignment...");
            let runtime = get_or_refresh_runtime(app, false);
            let res: MmsAlignmentResponse = run_align_lyrics_mms_core(
                &runtime,
                state,
                &audio_path,
                &words,
                Some(tracked_pid.as_ref()),
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        },
    ) {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(serde_json::json!({ "jobId": job_id }))).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebMelodyRequest {
    vocal_asset_id: String,
    #[serde(default)]
    instrumental_asset_id: Option<String>,
    style: String,
    #[serde(default)]
    song_title: Option<String>,
}

async fn api_job_melody(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<WebMelodyRequest>,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let (vocal_path, inst_path, session_dir) = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let Some(v_asset) = sess.assets.get(&req.vocal_asset_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Vocal asset expired or not found." })),
            )
                .into_response();
        };
        let inst = req
            .instrumental_asset_id
            .as_ref()
            .and_then(|id| sess.assets.get(id))
            .map(|a| a.path.clone());
        (v_asset.path.clone(), inst, sess.dir.clone())
    };

    let ctx_clone = ctx.clone();
    let sid_clone = sid.clone();
    let style = req.style;
    let song_title = req.song_title;

    match spawn_session_job(
        ctx,
        sid,
        ip,
        format!("Melody Guide ({})", style),
        "job",
        move |app, state, tracked_pid, on_progress| {
            on_progress("synthesizing", 25, "Synthesizing melody guide...");
            let runtime = get_or_refresh_runtime(app, false);
            let out_dir = session_dir.join(format!("melody_{}", unique_stamp()));
            let raw_stem = song_title
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "KaraoCraft_Song".to_string());
            let base_name = sanitize_filename(&raw_stem);

            let res = run_generate_melody_guide_core(
                &runtime,
                state,
                &vocal_path,
                inst_path.as_deref(),
                &out_dir,
                &style,
                &base_name,
                Some(tracked_pid.as_ref()),
            )?;

            let p = PathBuf::from(&res.file_path);
            let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let mime_type = infer_audio_mime(&p);
            let aid = random_hex(12);

            {
                let mut guard = ctx_clone
                    .host
                    .inner
                    .lock()
                    .map_err(|_| "State lock failed".to_string())?;
                let sess = guard
                    .sessions
                    .get_mut(&sid_clone)
                    .ok_or_else(|| "Session expired.".to_string())?;
                sess.assets.insert(
                    aid.clone(),
                    SessionAsset {
                        file_name: res.file_name.clone(),
                        path: p,
                        mime_type: mime_type.clone(),
                        kind: "audio".to_string(),
                        opus_proxy_path: None,
                        aac_proxy_path: None,
                    },
                );
            }

            Ok(serde_json::json!({
                "asset": {
                    "assetId": aid,
                    "fileName": res.file_name,
                    "mimeType": mime_type,
                    "size": size
                },
                "style": res.style,
                "engineUsed": res.engine_used
            }))
        },
    ) {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(serde_json::json!({ "jobId": job_id }))).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebRenderRequest {
    ass_content: String,
    audio_asset_id: String,
    #[serde(default)]
    audio_gain_db: Option<f64>,
    #[serde(default)]
    backing_vocal_asset_id: Option<String>,
    #[serde(default)]
    backing_vocal_gain_db: Option<f64>,
    #[serde(default)]
    melody_guide_asset_id: Option<String>,
    #[serde(default)]
    melody_guide_gain_db: Option<f64>,
    bg_color: String,
    #[serde(default)]
    bg_image_asset_id: Option<String>,
    width: u32,
    height: u32,
    duration_sec: f64,
    output_filename: String,
}

async fn api_job_render(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<WebRenderRequest>,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let (audio_path, backing_path, melody_path, bg_path, session_dir) = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let Some(audio_asset) = sess.assets.get(&req.audio_asset_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Audio asset expired or not found." })),
            )
                .into_response();
        };
        let bv = req
            .backing_vocal_asset_id
            .as_ref()
            .and_then(|id| sess.assets.get(id))
            .map(|a| a.path.clone());
        let mg = req
            .melody_guide_asset_id
            .as_ref()
            .and_then(|id| sess.assets.get(id))
            .map(|a| a.path.clone());
        let bg = req
            .bg_image_asset_id
            .as_ref()
            .and_then(|id| sess.assets.get(id))
            .map(|a| a.path.clone());
        (audio_asset.path.clone(), bv, mg, bg, sess.dir.clone())
    };

    let ctx_clone = ctx.clone();
    let sid_clone = sid.clone();
    let safe_base = sanitize_filename(&req.output_filename);
    let final_name = if safe_base.to_lowercase().ends_with(".mp4") {
        safe_base
    } else {
        format!("{}.mp4", safe_base)
    };
    let label = format!("MP4 Render ({}x{})", req.width, req.height);

    match spawn_session_job(ctx, sid, ip, label, "export", move |app, state, tracked_pid, on_progress| {
        let mut runtime = get_or_refresh_runtime(app, false);
        if runtime.ffmpeg_path.is_none() || !runtime.caps.libass_available {
            runtime = get_or_refresh_runtime(app, true);
        }
        let aid = random_hex(12);
        let out_path = session_dir.join("renders").join(format!("{}_{}", aid, final_name));

        let res = run_render_mp4_core(
            &runtime,
            state,
            RenderCoreParams {
                ass_content: req.ass_content,
                audio_path,
                audio_gain_db: req.audio_gain_db,
                backing_vocal_path: backing_path,
                backing_vocal_gain_db: req.backing_vocal_gain_db,
                melody_guide_path: melody_path,
                melody_guide_gain_db: req.melody_guide_gain_db,
                bg_color: req.bg_color,
                bg_image_path: bg_path,
                width: req.width,
                height: req.height,
                duration_sec: req.duration_sec,
            },
            &out_path,
            Some(tracked_pid.as_ref()),
            |stage, pct, msg| on_progress(stage, pct, msg),
        )?;

        {
            let mut guard = ctx_clone
                .host
                .inner
                .lock()
                .map_err(|_| "State lock failed".to_string())?;
            let sess = guard
                .sessions
                .get_mut(&sid_clone)
                .ok_or_else(|| "Session expired.".to_string())?;
            sess.assets.insert(
                aid.clone(),
                SessionAsset {
                    file_name: final_name.clone(),
                    path: out_path,
                    mime_type: "video/mp4".to_string(),
                    kind: "video".to_string(),
                    opus_proxy_path: None,
                    aac_proxy_path: None,
                },
            );
        }

        Ok(serde_json::json!({
            "assetId": aid,
            "fileName": final_name,
            "downloadUrl": format!("/api/assets/{}?download=1", aid),
            "encoderUsed": res.encoder_used
        }))
    }) {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(serde_json::json!({ "jobId": job_id }))).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

async fn api_job_events(
    State(ctx): State<ServerCtx>,
    AxumPath(job_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };

    let (rx, snapshot, finished) = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(entry) = guard.jobs.get(&job_id) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if entry.session_id != sid {
            return StatusCode::FORBIDDEN.into_response();
        }
        (
            entry.tx.subscribe(),
            entry.latest_event.clone(),
            entry.finished,
        )
    };

    let initial = tokio_stream::once(Ok::<Event, Infallible>(
        Event::default()
            .event(&snapshot.event_type)
            .data(serde_json::to_string(&snapshot).unwrap_or_default()),
    ));

    if finished {
        return Sse::new(initial)
            .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("keepalive"))
            .into_response();
    }

    let live = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(ev) => {
            let data = serde_json::to_string(&ev).unwrap_or_default();
            Some(Ok::<Event, Infallible>(
                Event::default().event(&ev.event_type).data(data),
            ))
        }
        Err(_) => None,
    });

    Sse::new(initial.chain(live))
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("keepalive"))
        .into_response()
}

async fn api_job_cancel(
    State(ctx): State<ServerCtx>,
    AxumPath(job_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };

    let pid_to_kill = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(entry) = guard.jobs.get(&job_id) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if entry.session_id != sid {
            return StatusCode::FORBIDDEN.into_response();
        }
        entry.cancelled.store(true, Ordering::SeqCst);
        entry.tracked_pid.load(Ordering::SeqCst)
    };

    if pid_to_kill != 0 {
        let _ = Command::new("kill")
            .args(["-TERM", &pid_to_kill.to_string()])
            .status();
    }

    Json(serde_json::json!({ "cancelled": true })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebExportZipAssetSpec {
    role: String,
    #[serde(default)]
    track_index: Option<usize>,
    asset_id: String,
    ext: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebExportZipRequest {
    default_name: String,
    project_json: serde_json::Value,
    assets: Vec<WebExportZipAssetSpec>,
}

fn pack_project_zip_to_file(
    zip_path: &Path,
    base_name: &str,
    mut project_json: serde_json::Value,
    resolved_assets: &[(String, Option<usize>, PathBuf, String)],
) -> Result<(), String> {
    let file = File::create(zip_path)
        .map_err(|e| format!("Failed creating project archive: {}", e))?;
    let mut zip = ZipWriter::new(file);
    let stored_opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflated_opts =
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    for (role, track_index, src_path, ext) in resolved_assets {
        let safe_role: String = role
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        if safe_role.is_empty() || !src_path.is_file() {
            continue;
        }
        let fallback_ext = if safe_role == "background" {
            "png"
        } else {
            "flac"
        };
        let safe_ext = sanitize_ext(ext, fallback_ext);
        let dest_name = format!("{}.{}", safe_role, safe_ext);
        let rel_path = format!("./{}", dest_name);

        zip.start_file(&dest_name, stored_opts)
            .map_err(|e| format!("Failed writing zip entry '{}': {}", dest_name, e))?;
        let mut src = File::open(src_path)
            .map_err(|e| format!("Failed reading asset '{}': {}", dest_name, e))?;
        std::io::copy(&mut src, &mut zip)
            .map_err(|e| format!("Failed copying asset '{}' into zip: {}", dest_name, e))?;

        update_json_asset_paths(
            &mut project_json,
            &safe_role,
            *track_index,
            &dest_name,
            &rel_path,
        );
    }

    let json_name = format!("{}.karaocraft.json", base_name);
    let pretty_json = serde_json::to_string_pretty(&project_json)
        .map_err(|e| format!("Failed serializing project JSON: {}", e))?;
    zip.start_file(&json_name, deflated_opts)
        .map_err(|e| format!("Failed writing zip project JSON: {}", e))?;
    zip.write_all(pretty_json.as_bytes())
        .map_err(|e| format!("Failed writing JSON bytes to zip: {}", e))?;
    zip.finish()
        .map_err(|e| format!("Failed finalizing project zip: {}", e))?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedZipAsset {
    role: String,
    track_index: Option<usize>,
    file_name: String,
    mime_type: String,
    asset_id: String,
    size: u64,
}

fn extract_zip_to_dir_and_find_json(
    zip_path: &Path,
    dest_dir: &Path,
) -> Result<(PathBuf, String, serde_json::Value, Vec<PathBuf>), String> {
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed creating extraction dir: {}", e))?;
    let file = File::open(zip_path)
        .map_err(|e| format!("Failed opening zip archive: {}", e))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("Invalid KaraoCraft ZIP archive: {}", e))?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "ZIP archive has too many entries ({} > {}).",
            archive.len(),
            MAX_ZIP_ENTRIES
        ));
    }

    let mut total_uncompressed: u64 = 0;
    let mut extracted_files: Vec<PathBuf> = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed reading zip entry: {}", e))?;
        let Some(rel_enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("ZIP archive contains an unsafe file path.".to_string());
        };
        if entry.is_dir() {
            continue;
        }
        total_uncompressed = total_uncompressed.saturating_add(entry.size());
        if total_uncompressed > MAX_ZIP_UNCOMPRESSED_BYTES {
            return Err("ZIP archive exceeds 500 MB uncompressed limit.".to_string());
        }

        let out_path = dest_dir.join(&rel_enclosed);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating extracted directory: {}", e))?;
        }
        let mut out_file = File::create(&out_path)
            .map_err(|e| format!("Failed creating extracted file: {}", e))?;
        let mut limited = (&mut entry).take(MAX_ZIP_UNCOMPRESSED_BYTES + 1);
        let copied = std::io::copy(&mut limited, &mut out_file)
            .map_err(|e| format!("Failed extracting file from zip: {}", e))?;
        if copied > MAX_ZIP_UNCOMPRESSED_BYTES {
            return Err("ZIP entry exceeded maximum allowed size.".to_string());
        }
        extracted_files.push(out_path);
    }

    let json_path = extracted_files
        .iter()
        .find(|p| {
            p.file_name()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase().ends_with(".karaocraft.json"))
                .unwrap_or(false)
        })
        .or_else(|| {
            extracted_files.iter().find(|p| {
                p.extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.eq_ignore_ascii_case("json"))
                    .unwrap_or(false)
            })
        })
        .cloned()
        .ok_or_else(|| "No .karaocraft.json project file found inside ZIP archive.".to_string())?;

    let json_text = fs::read_to_string(&json_path)
        .map_err(|e| format!("Failed reading project JSON from ZIP: {}", e))?;
    let json_val: serde_json::Value = serde_json::from_str(&json_text)
        .map_err(|e| format!("Invalid project JSON inside ZIP: {}", e))?;

    Ok((json_path, json_text, json_val, extracted_files))
}

pub(crate) fn extract_project_zip_for_desktop(zip_path: &Path) -> Result<(PathBuf, String), String> {
    let dest_dir = env::temp_dir().join(format!("karaocraft_openzip_{}", unique_stamp()));
    match extract_zip_to_dir_and_find_json(zip_path, &dest_dir) {
        Ok((json_path, json_text, _, _)) => Ok((json_path, json_text)),
        Err(err) => {
            let _ = fs::remove_dir_all(&dest_dir);
            Err(err)
        }
    }
}

fn unpack_project_zip_to_dir(
    zip_path: &Path,
    dest_dir: &Path,
) -> Result<(String, Vec<(String, Option<usize>, PathBuf, String)>), String> {
    let (json_path, json_text, json_val, extracted_files) =
        extract_zip_to_dir_and_find_json(zip_path, dest_dir)?;
    let json_dir = json_path.parent().unwrap_or(dest_dir);

    let resolve_rel = |path_str: Option<&str>, name_str: Option<&str>, allowed: &[&str]| -> Option<PathBuf> {
        let candidates = [path_str, name_str];
        for cand in candidates.into_iter().flatten() {
            let trimmed = cand.trim().trim_start_matches("./");
            if trimmed.is_empty() || trimmed.contains("..") {
                continue;
            }
            let direct = json_dir.join(trimmed);
            if direct.is_file() && has_allowed_extension(&direct, allowed) {
                return Some(direct);
            }
            if let Some(base) = Path::new(trimmed).file_name() {
                let by_name = json_dir.join(base);
                if by_name.is_file() && has_allowed_extension(&by_name, allowed) {
                    return Some(by_name);
                }
                if let Some(found) = extracted_files.iter().find(|p| {
                    p.file_name() == Some(base) && has_allowed_extension(p, allowed)
                }) {
                    return Some(found.clone());
                }
            }
        }
        None
    };

    let mut matched: Vec<(String, Option<usize>, PathBuf, String)> = Vec::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

    if let Some(p) = resolve_rel(
        json_val.get("vocalFilePath").and_then(|v| v.as_str()),
        json_val.get("vocalFileName").and_then(|v| v.as_str()),
        ALLOWED_AUDIO_EXTS,
    ) {
        seen_paths.insert(p.clone());
        matched.push(("vocal_main".to_string(), None, p, "audio".to_string()));
    }

    if let Some(tracks) = json_val.get("tracks").and_then(|v| v.as_array()) {
        for (idx, tr) in tracks.iter().enumerate() {
            let is_primary = tr.get("isPrimary").and_then(|v| v.as_bool()) == Some(true);
            if let Some(p) = resolve_rel(
                tr.get("vocalFilePath").and_then(|v| v.as_str()),
                tr.get("vocalFileName").and_then(|v| v.as_str()),
                ALLOWED_AUDIO_EXTS,
            ) {
                if !is_primary || !seen_paths.contains(&p) {
                    let role = if is_primary {
                        "vocal_main".to_string()
                    } else {
                        format!("vocal_track_{}", idx)
                    };
                    seen_paths.insert(p.clone());
                    matched.push((role, Some(idx), p, "audio".to_string()));
                }
            }
        }
    }

    if let Some(p) = resolve_rel(
        json_val.get("instrumentalFilePath").and_then(|v| v.as_str()),
        json_val.get("instrumentalFileName").and_then(|v| v.as_str()),
        ALLOWED_AUDIO_EXTS,
    ) {
        matched.push(("instrumental".to_string(), None, p, "audio".to_string()));
    }
    if let Some(p) = resolve_rel(
        json_val.get("backingVocalFilePath").and_then(|v| v.as_str()),
        json_val.get("backingVocalFileName").and_then(|v| v.as_str()),
        ALLOWED_AUDIO_EXTS,
    ) {
        matched.push(("backing_vocals".to_string(), None, p, "audio".to_string()));
    }
    if let Some(p) = resolve_rel(
        json_val.get("melodyGuideFilePath").and_then(|v| v.as_str()),
        json_val.get("melodyGuideFileName").and_then(|v| v.as_str()),
        ALLOWED_AUDIO_EXTS,
    ) {
        matched.push(("melody_guide".to_string(), None, p, "audio".to_string()));
    }
    if let Some(p) = resolve_rel(
        json_val.get("bgImageFilePath").and_then(|v| v.as_str()),
        json_val.get("bgImageFileName").and_then(|v| v.as_str()),
        ALLOWED_IMAGE_EXTS,
    ) {
        matched.push(("background".to_string(), None, p, "image".to_string()));
    }

    Ok((json_text, matched))
}

async fn api_project_export_zip(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<WebExportZipRequest>,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let (session_dir, resolved_assets) = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let mut resolved = Vec::new();
        for spec in &req.assets {
            if let Some(asset) = sess.assets.get(&spec.asset_id) {
                resolved.push((
                    spec.role.clone(),
                    spec.track_index,
                    asset.path.clone(),
                    spec.ext.clone(),
                ));
            }
        }
        (sess.dir.clone(), resolved)
    };

    let base_name = sanitize_folder_base_name(&req.default_name);
    let zip_file_name = format!("{}.karaocraft.zip", base_name);
    let aid = random_hex(12);
    let zip_path = session_dir.join(format!("{}_{}", aid, zip_file_name));
    let zip_path_clone = zip_path.clone();
    let base_clone = base_name.clone();
    let project_json = req.project_json;

    let pack_res = tokio::task::spawn_blocking(move || {
        pack_project_zip_to_file(&zip_path_clone, &base_clone, project_json, &resolved_assets)
    })
    .await;

    match pack_res {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e.to_string() })),
            )
                .into_response();
        }
    }

    let size = fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
    if let Ok(mut guard) = ctx.host.inner.lock() {
        if let Some(sess) = guard.sessions.get_mut(&sid) {
            sess.assets.insert(
                aid.clone(),
                SessionAsset {
                    file_name: zip_file_name.clone(),
                    path: zip_path,
                    mime_type: "application/zip".to_string(),
                    kind: "zip".to_string(),
                    opus_proxy_path: None,
                    aac_proxy_path: None,
                },
            );
        }
    }

    ctx.host.push_log(
        Some(&ctx.app),
        "info",
        "zip",
        &ip,
        format!(
            "Packed project '{}' ({:.1} MB)",
            zip_file_name,
            size as f64 / (1024.0 * 1024.0)
        ),
    );
    emit_status_event(&ctx.app);

    Json(serde_json::json!({
        "assetId": aid,
        "fileName": zip_file_name,
        "downloadUrl": format!("/api/assets/{}?download=1", aid)
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebImportZipRequest {
    asset_id: String,
}

async fn api_project_import_zip(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<WebImportZipRequest>,
) -> Response {
    let sid = match require_session(&ctx.host, &headers) {
        Ok(s) => s,
        Err(code) => return code.into_response(),
    };
    let ip = extract_client_ip(&headers, peer);

    let (zip_path, zip_name, extract_dir) = {
        let guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let Some(asset) = sess.assets.get(&req.asset_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "ZIP asset expired or not found." })),
            )
                .into_response();
        };
        (
            asset.path.clone(),
            asset.file_name.clone(),
            sess.dir.join(format!("imported_{}", unique_stamp())),
        )
    };

    let unpack_res =
        tokio::task::spawn_blocking(move || unpack_project_zip_to_dir(&zip_path, &extract_dir))
            .await;

    let (project_json_text, matched_files) = match unpack_res {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": e })))
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e.to_string() })),
            )
                .into_response();
        }
    };

    let mut imported_assets = Vec::with_capacity(matched_files.len());
    {
        let mut guard = match ctx.host.inner.lock() {
            Ok(g) => g,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
        let Some(sess) = guard.sessions.get_mut(&sid) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        for (role, track_index, path, kind) in matched_files {
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            let file_name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("asset")
                .to_string();
            let mime_type = infer_mime_for_kind(&path, &kind);
            let aid = random_hex(12);
            sess.assets.insert(
                aid.clone(),
                SessionAsset {
                    file_name: file_name.clone(),
                    path,
                    mime_type: mime_type.clone(),
                    kind,
                    opus_proxy_path: None,
                    aac_proxy_path: None,
                },
            );
            imported_assets.push(ImportedZipAsset {
                role,
                track_index,
                file_name,
                mime_type,
                asset_id: aid,
                size,
            });
        }
    }

    ctx.host.push_log(
        Some(&ctx.app),
        "info",
        "zip",
        &ip,
        format!(
            "Opened project '{}' ({} asset(s))",
            zip_name,
            imported_assets.len()
        ),
    );
    emit_status_event(&ctx.app);

    Json(serde_json::json!({
        "projectJsonText": project_json_text,
        "assets": imported_assets
    }))
    .into_response()
}

fn infer_static_mime(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else {
        "application/octet-stream"
    }
}

fn resolve_spa_asset(app: &AppHandle, raw_path: &str) -> Option<(Vec<u8>, &'static str)> {
    let clean = raw_path.trim_start_matches('/');
    if clean.contains("..") {
        return None;
    }

    let lookup = if clean.is_empty() { "index.html" } else { clean };
    if let Some(asset) = app.asset_resolver().get(lookup.to_string()) {
        return Some((asset.bytes, infer_static_mime(lookup)));
    }

    #[cfg(debug_assertions)]
    {
        let dist_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
        let candidate = dist_dir.join(lookup);
        if candidate.is_file() {
            if let Ok(bytes) = fs::read(&candidate) {
                return Some((bytes, infer_static_mime(lookup)));
            }
        }
    }

    // SPA client-route fallback (only when path has no file extension)
    if !lookup.contains('.') {
        if let Some(index) = app.asset_resolver().get("index.html".to_string()) {
            return Some((index.bytes, "text/html; charset=utf-8"));
        }
        #[cfg(debug_assertions)]
        {
            let index_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/index.html");
            if index_path.is_file() {
                if let Ok(bytes) = fs::read(&index_path) {
                    return Some((bytes, "text/html; charset=utf-8"));
                }
            }
        }
    }

    None
}

async fn spa_fallback_handler(
    State(ctx): State<ServerCtx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(token_q): Query<TokenQuery>,
    headers: HeaderMap,
    uri: Uri,
    method: Method,
) -> Response {
    if uri.path().starts_with("/api/") {
        return StatusCode::NOT_FOUND.into_response();
    }

    // Magic-link token entry: GET /?token=XXXX-XXXX -> validate, set HttpOnly cookie, redirect to /
    if method == Method::GET && uri.path() == "/" {
        if let Some(ref token) = token_q.token {
            let ip = extract_client_ip(&headers, peer);
            let secure = is_forwarded_https(&headers);
            let now = Instant::now();
            if let Ok(mut guard) = ctx.host.inner.lock() {
                if !is_rate_limited(&mut guard.auth_failures, &ip, now) {
                    let ok = !guard.config.require_passcode
                        || constant_time_verify_passcode(&guard.passcode, token);
                    if ok {
                        if let Ok(sid) = create_session_in_locked(&mut guard) {
                            drop(guard);
                            ctx.host.push_log(
                                Some(&ctx.app),
                                "info",
                                "auth",
                                &ip,
                                "Browser unlocked via magic invite link",
                            );
                            emit_status_event(&ctx.app);
                            let mut redir = Redirect::to("/").into_response();
                            redir
                                .headers_mut()
                                .insert(header::SET_COOKIE, build_session_cookie(&sid, secure, false));
                            return redir;
                        }
                    } else {
                        record_auth_failure(&mut guard.auth_failures, &ip, now);
                        drop(guard);
                        ctx.host.push_log(
                            Some(&ctx.app),
                            "warn",
                            "auth",
                            &ip,
                            "Rejected invalid magic invite link token",
                        );
                    }
                }
            }
            return Redirect::to("/").into_response();
        }
    }

    let Some((bytes, mime)) = resolve_spa_asset(&ctx.app, uri.path()) else {
        return (
            StatusCode::NOT_FOUND,
            "KaraoCraft frontend bundle not found. Run `npm run build` first if running in debug mode.",
        )
            .into_response();
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("X-Frame-Options", "DENY")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn build_router(ctx: ServerCtx) -> Router {
    Router::new()
        .route("/api/health", get(api_health))
        .route("/api/auth/login", post(api_login))
        .route("/api/auth/logout", post(api_logout))
        .route("/api/capabilities", get(api_capabilities))
        .route(
            "/api/assets",
            post(api_upload_asset).layer(DefaultBodyLimit::max(MAX_SINGLE_UPLOAD_BYTES)),
        )
        .route("/api/assets/{asset_id}", get(api_get_asset))
        .route("/api/uploads/init", post(api_upload_init))
        .route(
            "/api/uploads/{upload_id}/chunk",
            put(api_upload_chunk).layer(DefaultBodyLimit::max(MAX_CHUNK_BODY_BYTES)),
        )
        .route("/api/uploads/{upload_id}/complete", post(api_upload_complete))
        .route("/api/jobs/separate", post(api_job_separate))
        .route("/api/jobs/align", post(api_job_align))
        .route("/api/jobs/melody", post(api_job_melody))
        .route("/api/jobs/render", post(api_job_render))
        .route("/api/jobs/{job_id}/events", get(api_job_events))
        .route("/api/jobs/{job_id}", delete(api_job_cancel))
        .route("/api/project/export-zip", post(api_project_export_zip))
        .route("/api/project/import-zip", post(api_project_import_zip))
        .fallback(spa_fallback_handler)
        .with_state(ctx)
}

fn stop_server_locked(inner: &mut WebRuntimeInner) -> usize {
    inner.running = false;
    if let Some(tx) = inner.shutdown_tx.take() {
        let _ = tx.send(());
    }
    if let Some(tx) = inner.janitor_shutdown_tx.take() {
        let _ = tx.send(());
    }
    if let Some(mut child) = inner.caffeinate_child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    for (_, job) in inner.jobs.drain() {
        job.cancelled.store(true, Ordering::SeqCst);
        let pid = job.tracked_pid.load(Ordering::SeqCst);
        if pid != 0 {
            let _ = Command::new("kill")
                .args(["-TERM", &pid.to_string()])
                .status();
        }
    }
    let cleared = inner.sessions.len();
    for (_, sess) in inner.sessions.drain() {
        let _ = fs::remove_dir_all(&sess.dir);
    }
    cleared
}

pub(crate) fn shutdown_web_server_sync(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.web_host.inner.lock() {
        if guard.running || !guard.sessions.is_empty() {
            stop_server_locked(&mut guard);
        }
    }
    cleanup_all_web_temp_dirs();
}

#[tauri::command]
pub async fn get_web_server_status(app: AppHandle) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.web_host.inner.lock() {
        guard.lan_ip = detect_lan_ipv4();
    }
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn start_web_server(
    app: AppHandle,
    config: WebServerConfig,
) -> Result<WebServerStatus, String> {
    start_web_server_inner(&app, config, true).await
}

async fn start_web_server_inner(
    app: &AppHandle,
    mut config: WebServerConfig,
    allow_auto_start_tunnel: bool,
) -> Result<WebServerStatus, String> {
    if config.port == 0 {
        config.port = DEFAULT_WEB_PORT;
    }
    if config.bind_mode != "lan" {
        config.bind_mode = "localhost".to_string();
    }

    let bind_ip = if config.bind_mode == "lan" {
        "0.0.0.0"
    } else {
        "127.0.0.1"
    };
    let addr: SocketAddr = format!("{}:{}", bind_ip, config.port)
        .parse()
        .map_err(|e| format!("Invalid bind address: {}", e))?;

    {
        let state = app.state::<AppState>();
        let mut guard = state
            .web_host
            .inner
            .lock()
            .map_err(|_| "Web host lock poisoned".to_string())?;
        if guard.running {
            stop_server_locked(&mut guard);
        }
    }

    let listener = tokio::net::TcpListener::bind(addr).await.map_err(|e| {
        format!(
            "Failed to bind KaraoCraft Web Server on {}:{}: {}",
            bind_ip, config.port, e
        )
    })?;
    let bound_port = listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(config.port);

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    let (janitor_tx, mut janitor_rx) = oneshot::channel::<()>();

    let host_arc = {
        let state = app.state::<AppState>();
        if let Ok(mut tcfg) = state.tunnel_config.lock() {
            tcfg.public_tunnel_url = config
                .external_url
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_string();
            save_tunnel_config(&tcfg);
        }

        let mut guard = state
            .web_host
            .inner
            .lock()
            .map_err(|_| "Web host lock poisoned".to_string())?;

        if let Some(ref custom_pass) = config.passcode {
            let trimmed = custom_pass.trim();
            if !trimmed.is_empty() {
                guard.passcode = trimmed.to_string();
            }
        }
        guard.config = config.clone();
        guard.bound_port = bound_port;
        guard.lan_ip = detect_lan_ipv4();
        guard.running = true;
        guard.shutdown_tx = Some(shutdown_tx);
        guard.janitor_shutdown_tx = Some(janitor_tx);

        if config.keep_awake {
            let my_pid = std::process::id().to_string();
            if let Ok(child) = Command::new("caffeinate")
                .args(["-i", "-w", &my_pid])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                guard.caffeinate_child = Some(child);
            }
        }
        state.web_host.clone()
    };

    let ctx = ServerCtx {
        app: app.clone(),
        host: host_arc.clone(),
    };
    let router = build_router(ctx);

    let app_srv = app.clone();
    let host_srv = host_arc.clone();
    tauri::async_runtime::spawn(async move {
        let server = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = shutdown_rx.await;
        });

        if let Err(err) = server.await {
            host_srv.push_log(
                Some(&app_srv),
                "error",
                "server",
                "host",
                format!("Web server stopped with error: {}", err),
            );
        }
    });

    // 90-minute inactivity cache janitor (runs every 5 minutes)
    let app_jan = app.clone();
    let host_jan = host_arc.clone();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(JANITOR_INTERVAL);
        interval.tick().await; // skip immediate first tick
        loop {
            tokio::select! {
                _ = interval.tick() => {
                    let freed = if let Ok(mut guard) = host_jan.inner.lock() {
                        let now = Instant::now();
                        let g = &mut *guard;
                        evict_expired_sessions(&mut g.sessions, &mut g.jobs, SESSION_IDLE_TTL, now)
                    } else {
                        Vec::new()
                    };
                    if !freed.is_empty() {
                        let total_bytes: u64 = freed.iter().map(|(_, b)| *b).sum();
                        host_jan.push_log(
                            Some(&app_jan),
                            "info",
                            "cache",
                            "janitor",
                            format!(
                                "Expired {} idle session(s) (>90m) — freed {:.1} MB",
                                freed.len(),
                                total_bytes as f64 / (1024.0 * 1024.0)
                            ),
                        );
                        emit_status_event(&app_jan);
                    }
                }
                _ = &mut janitor_rx => {
                    break;
                }
            }
        }
    });

    host_arc.push_log(
        Some(app),
        "info",
        "server",
        "host",
        format!(
            "Web server started on {}:{} (passcode: {}, opus proxy: {})",
            bind_ip,
            bound_port,
            if config.require_passcode { "on" } else { "off" },
            if config.fast_audio_proxy { "on" } else { "off" }
        ),
    );

    if allow_auto_start_tunnel {
        let state = app.state::<AppState>();
        let (mode, protocol, auto_start_tunnel) = state
            .tunnel_config
            .lock()
            .map(|c| (c.mode, c.protocol, c.auto_start_tunnel))
            .unwrap_or((TunnelMode::External, TunnelProtocol::Auto, true));
        if mode != TunnelMode::External && auto_start_tunnel && !state.tunnel.is_active() {
            let has_bin = state.tunnel.has_binary_installed();
            let token_opt = if mode == TunnelMode::ManagedToken {
                state
                    .secrets
                    .lock()
                    .ok()
                    .map(|s| s.cloudflare_tunnel_token.trim().to_string())
                    .filter(|t| !t.is_empty())
            } else {
                None
            };
            if !has_bin {
                state.web_host.push_tunnel_log(
                    Some(app),
                    "info",
                    "Cloudflare tunnel auto-start skipped: cloudflared is not installed yet. Click Download or Start Tunnel to install it.",
                );
            } else if mode == TunnelMode::ManagedToken && token_opt.is_none() {
                state.web_host.push_tunnel_log(
                    Some(app),
                    "warn",
                    "Cloudflare tunnel auto-start skipped: no Cloudflare Tunnel Token is saved.",
                );
            } else if let Err(err) = state
                .tunnel
                .start(mode, protocol, bound_port, token_opt)
                .await
            {
                state.web_host.push_tunnel_log(
                    Some(app),
                    "warn",
                    format!("Cloudflare tunnel auto-start failed: {err}"),
                );
            }
        }
    }

    emit_status_event(app);
    crate::tray::refresh_tray_menu(app);

    let state = app.state::<AppState>();
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn stop_web_server(app: AppHandle) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    state.tunnel.stop().await;

    let cleared = {
        let mut guard = state
            .web_host
            .inner
            .lock()
            .map_err(|_| "Web host lock poisoned".to_string())?;
        stop_server_locked(&mut guard)
    };
    cleanup_all_web_temp_dirs();

    state.web_host.push_log(
        Some(&app),
        "info",
        "server",
        "host",
        format!("Web server stopped (cleared {} session(s))", cleared),
    );
    emit_status_event(&app);
    crate::tray::refresh_tray_menu(&app);

    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn regenerate_web_passcode(app: AppHandle) -> Result<WebServerStatus, String> {
    let new_code = generate_passcode();
    let state = app.state::<AppState>();
    {
        let mut guard = state
            .web_host
            .inner
            .lock()
            .map_err(|_| "Web host lock poisoned".to_string())?;
        guard.passcode = new_code;
        for (_, sess) in guard.sessions.drain() {
            let _ = fs::remove_dir_all(&sess.dir);
        }
        guard.jobs.clear();
    }
    state.web_host.push_log(
        Some(&app),
        "info",
        "auth",
        "host",
        "Access passcode regenerated (existing web sessions signed out)",
    );
    emit_status_event(&app);
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn clear_web_activity_logs(app: AppHandle) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.web_host.inner.lock() {
        guard.logs.clear();
    }
    let log_path = activity_log_file_path();
    if log_path.exists() {
        let _ = fs::remove_file(&log_path);
    }
    emit_status_event(&app);
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn clear_web_cache_now(app: AppHandle) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    let freed = if let Ok(mut guard) = state.web_host.inner.lock() {
        let now = Instant::now();
        let g = &mut *guard;
        evict_expired_sessions(&mut g.sessions, &mut g.jobs, Duration::ZERO, now)
    } else {
        Vec::new()
    };

    let total_bytes: u64 = freed.iter().map(|(_, b)| *b).sum();
    state.web_host.push_log(
        Some(&app),
        "info",
        "cache",
        "host",
        format!(
            "Cleared {} idle session(s) — freed {:.1} MB",
            freed.len(),
            total_bytes as f64 / (1024.0 * 1024.0)
        ),
    );
    emit_status_event(&app);
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn update_tunnel_settings(
    app: AppHandle,
    mode: TunnelMode,
    protocol: TunnelProtocol,
    auto_start_tunnel: bool,
    public_tunnel_url: Option<String>,
    tunnel_token: Option<String>,
    clear_tunnel_token: Option<bool>,
) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    let cleared = clear_tunnel_token.unwrap_or(false);

    let normalized_new_token = if !cleared
        && let Some(raw_tok) = tunnel_token.as_deref()
        && !raw_tok.trim().is_empty()
    {
        Some(crate::tunnel::normalize_tunnel_token(raw_tok)?)
    } else {
        None
    };

    let mut token_changed = false;
    {
        let mut sec = state
            .secrets
            .lock()
            .map_err(|_| "Secrets lock poisoned".to_string())?;
        if cleared {
            if !sec.cloudflare_tunnel_token.is_empty() {
                sec.cloudflare_tunnel_token.clear();
                save_secrets(&sec);
                token_changed = true;
            }
        } else if let Some(tok) = normalized_new_token
            && sec.cloudflare_tunnel_token != tok
        {
            sec.cloudflare_tunnel_token = tok;
            save_secrets(&sec);
            token_changed = true;
        }
    }

    let (mode_changed, protocol_changed, next_url) = {
        let mut cfg = state
            .tunnel_config
            .lock()
            .map_err(|_| "Tunnel config lock poisoned".to_string())?;
        let mode_changed = cfg.mode != mode;
        let protocol_changed = cfg.protocol != protocol;
        cfg.mode = mode;
        cfg.protocol = protocol;
        cfg.auto_start_tunnel = auto_start_tunnel;
        if let Some(url) = public_tunnel_url {
            cfg.public_tunnel_url = url.trim().to_string();
        }
        save_tunnel_config(&cfg);
        let url_opt = {
            let trimmed = cfg.public_tunnel_url.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        };
        (mode_changed, protocol_changed, url_opt)
    };

    if let Ok(mut guard) = state.web_host.inner.lock() {
        guard.config.external_url = next_url;
    }

    let active_port = state.web_host.active_port();
    let was_active = state.tunnel.is_active();
    if mode == TunnelMode::External {
        state.tunnel.stop().await;
        state.tunnel.set_mode_and_protocol(mode, protocol);
    } else if was_active && (mode_changed || protocol_changed || token_changed) {
        if cleared && mode == TunnelMode::ManagedToken {
            state.tunnel.stop().await;
            state.tunnel.set_mode_and_protocol(mode, protocol);
        } else {
            let token = if mode == TunnelMode::ManagedToken {
                state
                    .secrets
                    .lock()
                    .ok()
                    .map(|s| s.cloudflare_tunnel_token.clone())
                    .filter(|t| !t.trim().is_empty())
            } else {
                None
            };
            if mode == TunnelMode::ManagedToken && token.is_none() {
                state.tunnel.stop().await;
                state.tunnel.set_mode_and_protocol(mode, protocol);
            } else {
                state
                    .tunnel
                    .start(mode, protocol, active_port, token)
                    .await?;
            }
        }
    } else {
        state.tunnel.set_mode_and_protocol(mode, protocol);
    }

    emit_status_event(&app);
    crate::tray::refresh_tray_menu(&app);
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn start_tunnel(
    app: AppHandle,
    server_config: Option<WebServerConfig>,
) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    let (mode, protocol) = state
        .tunnel_config
        .lock()
        .map(|c| (c.mode, c.protocol))
        .unwrap_or((TunnelMode::External, TunnelProtocol::Auto));

    if mode == TunnelMode::External {
        return Err(
            "Tunnel mode is set to External. Switch to Built-in Token or Quick Tunnel first."
                .to_string(),
        );
    }

    let token = if mode == TunnelMode::ManagedToken {
        let tok = state
            .secrets
            .lock()
            .ok()
            .map(|s| s.cloudflare_tunnel_token.clone())
            .filter(|t| !t.trim().is_empty());
        if tok.is_none() {
            return Err(
                "Paste a Cloudflare Tunnel Token before starting Built-in Token mode.".to_string(),
            );
        }
        tok
    } else {
        None
    };

    if !state.web_host.is_running() {
        let cfg = server_config.unwrap_or_else(|| state.web_host.last_config());
        start_web_server_inner(&app, cfg, false).await?;
    }

    let active_port = state.web_host.active_port();
    state
        .tunnel
        .start(mode, protocol, active_port, token)
        .await?;

    emit_status_event(&app);
    crate::tray::refresh_tray_menu(&app);
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn stop_tunnel(app: AppHandle) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    state.tunnel.stop().await;
    emit_status_event(&app);
    crate::tray::refresh_tray_menu(&app);
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn install_or_update_cloudflared(app: AppHandle) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    state.tunnel.install_or_update().await?;
    emit_status_event(&app);
    crate::tray::refresh_tray_menu(&app);
    Ok(state.web_server_status())
}

#[tauri::command]
pub async fn check_cloudflared_update(
    app: AppHandle,
    force: Option<bool>,
) -> Result<WebServerStatus, String> {
    let state = app.state::<AppState>();
    let _ = state
        .tunnel
        .check_latest_release(force.unwrap_or(false))
        .await;
    emit_status_event(&app);
    Ok(state.web_server_status())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TempDirGuard;

    #[test]
    fn passcode_verification_is_case_and_hyphen_tolerant_and_rejects_wrong() {
        assert!(constant_time_verify_passcode("AB12-CD34", "ab12cd34"));
        assert!(constant_time_verify_passcode("AB12-CD34", " ab12-cd34 "));
        assert!(!constant_time_verify_passcode("AB12-CD34", "AB12-CD35"));
        assert!(!constant_time_verify_passcode("AB12-CD34", ""));
    }

    #[test]
    fn ip_rate_limiter_blocks_after_ten_failures() {
        let mut map = HashMap::new();
        let t0 = Instant::now();
        for _ in 0..MAX_AUTH_FAILURES {
            assert!(!is_rate_limited(&mut map, "1.2.3.4", t0));
            record_auth_failure(&mut map, "1.2.3.4", t0);
        }
        assert!(is_rate_limited(&mut map, "1.2.3.4", t0 + Duration::from_secs(10)));
        assert!(!is_rate_limited(&mut map, "1.2.3.4", t0 + AUTH_WINDOW + Duration::from_secs(1)));
    }

    #[test]
    fn proxy_headers_extract_client_ip_and_https_proto() {
        let mut hdrs = HeaderMap::new();
        hdrs.insert("cf-connecting-ip", HeaderValue::from_static("203.0.113.9"));
        hdrs.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.1, 10.0.0.1"),
        );
        hdrs.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        assert_eq!(extract_client_ip(&hdrs, peer), "203.0.113.9");
        assert!(is_forwarded_https(&hdrs));

        hdrs.remove("cf-connecting-ip");
        assert_eq!(extract_client_ip(&hdrs, peer), "198.51.100.1");
    }

    #[test]
    fn ninety_minute_ttl_evicts_idle_sessions_only() {
        let tmp_idle = env::temp_dir().join(format!("karaocraft_web_test_idle_{}", unique_stamp()));
        let tmp_busy = env::temp_dir().join(format!("karaocraft_web_test_busy_{}", unique_stamp()));
        fs::create_dir_all(&tmp_idle).unwrap();
        fs::create_dir_all(&tmp_busy).unwrap();
        fs::write(tmp_idle.join("stem.flac"), b"123456").unwrap();

        let now = Instant::now();
        let old = now - Duration::from_secs(91 * 60);

        let mut sessions = HashMap::new();
        sessions.insert(
            "idle".to_string(),
            WebSession {
                dir: tmp_idle.clone(),
                last_active: old,
                active_job_count: 0,
                assets: HashMap::new(),
                pending_uploads: HashMap::new(),
            },
        );
        sessions.insert(
            "busy".to_string(),
            WebSession {
                dir: tmp_busy.clone(),
                last_active: old,
                active_job_count: 1,
                assets: HashMap::new(),
                pending_uploads: HashMap::new(),
            },
        );
        let mut jobs = HashMap::new();
        let freed = evict_expired_sessions(&mut sessions, &mut jobs, SESSION_IDLE_TTL, now);
        assert_eq!(freed.len(), 1);
        assert_eq!(freed[0].0, "idle");
        assert_eq!(freed[0].1, 6);
        assert!(!tmp_idle.exists());
        assert!(sessions.contains_key("busy"));
        let _ = fs::remove_dir_all(&tmp_busy);
    }

    #[test]
    fn activity_log_ring_buffer_caps_at_200() {
        let mut logs = VecDeque::new();
        for i in 0..250 {
            append_log_capped(
                &mut logs,
                WebActivityEvent {
                    id: i,
                    timestamp_ms: i,
                    level: "info".to_string(),
                    category: "server".to_string(),
                    client_ip: "127.0.0.1".to_string(),
                    message: format!("msg {}", i),
                },
                MAX_LOG_ENTRIES,
            );
        }
        assert_eq!(logs.len(), MAX_LOG_ENTRIES);
        assert_eq!(logs.front().unwrap().id, 50);
        assert_eq!(logs.back().unwrap().id, 249);
    }

    #[test]
    fn project_zip_pack_unpack_round_trip_and_zip_slip_rejection() {
        let work = env::temp_dir().join(format!("karaocraft_web_zip_test_{}", unique_stamp()));
        fs::create_dir_all(&work).unwrap();
        let _guard = TempDirGuard(work.clone());

        let vocal_src = work.join("lead.flac");
        fs::write(&vocal_src, b"FAKE_FLAC_DATA").unwrap();
        let zip_path = work.join("My Song.karaocraft.zip");
        let project_json = serde_json::json!({
            "version": 3,
            "title": "My Song",
            "artist": "Tester",
            "vocalFileName": "lead.flac",
            "vocalFilePath": "/Users/someone/Desktop/lead.flac",
            "tracks": [{ "id": "t0", "isPrimary": true, "vocalFileName": "lead.flac", "vocalFilePath": "/Users/someone/Desktop/lead.flac" }]
        });

        pack_project_zip_to_file(
            &zip_path,
            "My Song",
            project_json,
            &[("vocal_main".to_string(), None, vocal_src, "flac".to_string())],
        )
        .unwrap();

        let extract_dir = work.join("extracted");
        let (json_text, matched) = unpack_project_zip_to_dir(&zip_path, &extract_dir).unwrap();
        assert!(json_text.contains("./vocal_main.flac"));
        assert_eq!(matched.len(), 1);
        assert_eq!(matched[0].0, "vocal_main");
        assert!(matched[0].2.is_file());

        // Zip-slip check
        let evil_zip = work.join("evil.zip");
        {
            let f = File::create(&evil_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("../evil.txt", opts).unwrap();
            zw.write_all(b"boom").unwrap();
            zw.finish().unwrap();
        }
        let evil_out = work.join("evil_out");
        assert!(unpack_project_zip_to_dir(&evil_zip, &evil_out).is_err());
    }

    #[test]
    fn activity_log_persists_to_text_file_and_reloads_utc() {
        let dir = env::temp_dir().join(format!("karaocraft_log_test_{}", unique_stamp()));
        fs::create_dir_all(&dir).unwrap();
        let _guard = TempDirGuard(dir.clone());
        let log_path = dir.join("web-server-activity.log");

        let ev = WebActivityEvent {
            id: 1,
            timestamp_ms: 1_765_000_000_000,
            level: "info".to_string(),
            category: "auth".to_string(),
            client_ip: "192.168.1.50".to_string(),
            message: "Browser session authenticated".to_string(),
        };
        append_log_to_file(&log_path, &ev);
        let content = fs::read_to_string(&log_path).unwrap();
        assert!(content.contains("[INFO] [AUTH] [192.168.1.50] Browser session authenticated"));

        let loaded = load_recent_logs_from_file(&log_path, 200);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].category, "auth");
        assert_eq!(loaded[0].client_ip, "192.168.1.50");
        assert_eq!(loaded[0].timestamp_ms, 1_765_000_000_000);
    }

    #[test]
    fn desktop_zip_extraction_validates_json_and_rejects_bad_archives() {
        let work = env::temp_dir().join(format!("karaocraft_deskzip_test_{}", unique_stamp()));
        fs::create_dir_all(&work).unwrap();
        let _guard = TempDirGuard(work.clone());

        let vocal_src = work.join("lead.flac");
        fs::write(&vocal_src, b"FLAC").unwrap();
        let valid_zip = work.join("Demo.karaocraft.zip");
        pack_project_zip_to_file(
            &valid_zip,
            "Demo",
            serde_json::json!({ "version": 3, "title": "Demo", "lines": [] }),
            &[("vocal_main".to_string(), None, vocal_src, "flac".to_string())],
        )
        .unwrap();

        let (json_path, json_text) = extract_project_zip_for_desktop(&valid_zip).unwrap();
        assert!(json_path.is_file());
        assert!(json_text.contains("./vocal_main.flac"));
        if let Some(parent) = json_path.parent() {
            let _ = fs::remove_dir_all(parent);
        }

        // Archive without JSON fails cleanly
        let no_json_zip = work.join("no_json.zip");
        {
            let f = File::create(&no_json_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            zw.start_file("notes.txt", SimpleFileOptions::default()).unwrap();
            zw.write_all(b"hello").unwrap();
            zw.finish().unwrap();
        }
        assert!(extract_project_zip_for_desktop(&no_json_zip).is_err());
    }
}
