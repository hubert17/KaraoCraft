use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_dialog::{DialogExt, FilePath};

mod tray;
mod tunnel;
mod tunnel_config;
mod web_server;

static PREV_VERTICAL_BOUNDS: Mutex<Option<(i32, u32)>> = Mutex::new(None);
static STAMP_COUNTER: AtomicU64 = AtomicU64::new(1);

pub(crate) const ALLOWED_AUDIO_EXTS: &[&str] = &[
    "mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "aiff", "aif", "wma", "webm", "mp4", "mov",
];
pub(crate) const ALLOWED_IMAGE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "heic", "heif", "bmp", "gif", "tiff", "tif",
];
pub(crate) const ALLOWED_PROJECT_EXTS: &[&str] = &["json"];
const ALLOWED_OPEN_PROJECT_EXTS: &[&str] = &["json", "zip"];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemCapabilities {
    pub ffmpeg_available: bool,
    pub ffmpeg_path: Option<String>,
    pub libass_available: bool,
    pub aligner_available: bool,
    pub aligner_engine: Option<String>,
    pub separator_available: bool,
}

#[derive(Clone)]
pub(crate) struct CachedRuntime {
    pub caps: SystemCapabilities,
    pub ffmpeg_path: Option<PathBuf>,
    pub mms_python: Option<PathBuf>,
    pub separator_python: Option<PathBuf>,
    pub melody_python: Option<PathBuf>,
}

pub struct AppState {
    pub(crate) cached_runtime: Mutex<Option<CachedRuntime>>,
    pub(crate) active_pids: Mutex<Vec<u32>>,
    pub(crate) setup_in_progress: AtomicBool,
    pub(crate) web_host: Arc<web_server::WebHostState>,
    pub(crate) tunnel: Arc<tunnel::TunnelManager>,
    pub(crate) tunnel_config: Mutex<tunnel_config::PersistedTunnelConfig>,
    pub(crate) secrets: Mutex<tunnel_config::PersistedSecrets>,
    pub(crate) is_quitting: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        let tunnel_cfg = tunnel_config::load_tunnel_config();
        let secrets = tunnel_config::load_secrets();
        let initial_ext = {
            let trimmed = tunnel_cfg.public_tunnel_url.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        };
        let tunnel = Arc::new(tunnel::TunnelManager::new(
            app_runtime_dir().join("bin"),
            tunnel_cfg.mode,
            tunnel_cfg.protocol,
        ));
        Self {
            cached_runtime: Mutex::new(None),
            active_pids: Mutex::new(Vec::new()),
            setup_in_progress: AtomicBool::new(false),
            web_host: Arc::new(web_server::WebHostState::new_with_external_url(initial_ext)),
            tunnel,
            tunnel_config: Mutex::new(tunnel_cfg),
            secrets: Mutex::new(secrets),
            is_quitting: AtomicBool::new(false),
        }
    }
}

impl AppState {
    pub(crate) fn effective_tunnel_url(&self) -> Option<String> {
        let cfg = self
            .tunnel_config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let snap = self.tunnel.snapshot();
        let raw = match cfg.mode {
            tunnel_config::TunnelMode::QuickTunnel => snap.active_url,
            tunnel_config::TunnelMode::ManagedToken => {
                let configured = cfg.public_tunnel_url.trim();
                if !configured.is_empty() {
                    Some(configured.to_string())
                } else {
                    snap.active_url
                }
            }
            tunnel_config::TunnelMode::External => {
                let configured = cfg.public_tunnel_url.trim();
                if !configured.is_empty() {
                    Some(configured.to_string())
                } else {
                    None
                }
            }
        };
        raw.map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty())
    }

    pub(crate) fn web_server_status(&self) -> web_server::WebServerStatus {
        let tunnel_cfg = self
            .tunnel_config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let has_tunnel_token = self
            .secrets
            .lock()
            .map(|s| !s.cloudflare_tunnel_token.trim().is_empty())
            .unwrap_or(false);
        let tunnel_snap = self.tunnel.snapshot();
        let effective_url = self.effective_tunnel_url();
        self.web_host.status_snapshot_with_tunnel(
            tunnel_snap,
            &tunnel_cfg,
            has_tunnel_token,
            effective_url,
        )
    }
}

pub(crate) struct TempDirGuard(pub(crate) PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) struct PidGuard<'a> {
    state: &'a AppState,
    pid: u32,
    tracked_pid: Option<&'a AtomicU32>,
}

impl<'a> PidGuard<'a> {
    pub(crate) fn register_with_slot(
        state: &'a AppState,
        pid: u32,
        tracked_pid: Option<&'a AtomicU32>,
    ) -> Self {
        if let Ok(mut pids) = state.active_pids.lock() {
            pids.push(pid);
        }
        if let Some(slot) = tracked_pid {
            slot.store(pid, Ordering::SeqCst);
        }
        Self {
            state,
            pid,
            tracked_pid,
        }
    }
}

impl Drop for PidGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut pids) = self.state.active_pids.lock() {
            pids.retain(|&p| p != self.pid);
        }
        if let Some(slot) = self.tracked_pid {
            let _ = slot.compare_exchange(self.pid, 0, Ordering::SeqCst, Ordering::SeqCst);
        }
    }
}

fn terminate_active_children(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let pids: Vec<u32> = state
        .active_pids
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default();
    for pid in pids {
        let pid_str = pid.to_string();
        let _ = Command::new("kill").args(["-TERM", &pid_str]).status();
    }
}

fn cleanup_stale_temp_dirs() {
    let tmp = env::temp_dir();
    let Ok(entries) = fs::read_dir(tmp) else {
        return;
    };
    let cutoff = Duration::from_secs(6 * 3600);
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.starts_with("karaocraft_")
            || name == "karaocraft_mms_cache"
            || name.starts_with("karaocraft_web_")
        {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if let Ok(modified) = meta.modified() {
                if let Ok(age) = now.duration_since(modified) {
                    if age >= cutoff {
                        if path.is_dir() {
                            let _ = fs::remove_dir_all(&path);
                        } else {
                            let _ = fs::remove_file(&path);
                        }
                    }
                }
            }
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SetupProgressEvent {
    pub step: String,
    pub percent: u8,
    pub message: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SeparationProgressEvent {
    pub stage: String,
    pub percent: u8,
    pub message: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RenderProgressEvent {
    pub stage: String,
    pub percent: u8,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparateStemsRequest {
    #[serde(default)]
    pub audio_path: Option<String>,
    #[serde(default)]
    pub audio_base64: String,
    pub audio_ext: String,
    pub mode: String,
    #[serde(default)]
    pub song_title: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparateStemsResponse {
    pub output_dir: String,
    pub vocal_path: String,
    pub instrumental_path: String,
    pub backing_vocal_path: Option<String>,
    pub mode_used: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateMelodyGuideRequest {
    #[serde(default)]
    pub vocal_path: Option<String>,
    #[serde(default)]
    pub vocal_base64: String,
    pub vocal_ext: String,
    #[serde(default)]
    pub instrumental_path: Option<String>,
    pub style: String, // "flute" | "synth"
    #[serde(default)]
    pub song_title: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateMelodyGuideResponse {
    pub file_path: String,
    pub file_name: String,
    pub style: String,
    pub engine_used: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AlignedWord {
    pub word: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MmsAlignmentResponse {
    pub available: bool,
    pub engine: Option<String>,
    pub words: Vec<AlignedWord>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderMp4Request {
    pub ass_content: String,
    #[serde(default)]
    pub audio_path: Option<String>,
    #[serde(default)]
    pub audio_base64: String,
    pub audio_ext: String,
    #[serde(default)]
    pub audio_gain_db: Option<f64>,
    #[serde(default)]
    pub backing_vocal_path: Option<String>,
    #[serde(default)]
    pub backing_vocal_base64: Option<String>,
    #[serde(default)]
    pub backing_vocal_ext: Option<String>,
    #[serde(default)]
    pub backing_vocal_gain_db: Option<f64>,
    #[serde(default)]
    pub melody_guide_path: Option<String>,
    #[serde(default)]
    pub melody_guide_base64: Option<String>,
    #[serde(default)]
    pub melody_guide_ext: Option<String>,
    #[serde(default)]
    pub melody_guide_gain_db: Option<f64>,
    pub bg_color: String,
    #[serde(default)]
    pub bg_image_path: Option<String>,
    pub bg_image_base64: Option<String>,
    pub bg_image_ext: Option<String>,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub output_filename: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderMp4Response {
    pub output_path: String,
    pub encoder_used: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProjectFile {
    pub file_path: String,
    pub content: String,
    pub is_ephemeral: bool,
    pub source_dir: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileMeta {
    pub file_path: String,
    pub file_name: String,
    pub mime_type: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAssetCopySpec {
    pub role: String,
    #[serde(default)]
    pub track_index: Option<usize>,
    #[serde(default)]
    pub source_path: Option<String>,
    #[serde(default)]
    pub fallback_base64: Option<String>,
    pub ext: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProjectFolderRequest {
    pub default_name: String,
    #[serde(default)]
    pub current_path: Option<String>,
    #[serde(default)]
    pub initial_dir: Option<String>,
    pub project_json: serde_json::Value,
    pub assets: Vec<ProjectAssetCopySpec>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedAssetResult {
    pub role: String,
    pub track_index: Option<usize>,
    pub file_name: String,
    pub relative_path: String,
    pub absolute_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProjectFolderResponse {
    pub project_file_path: String,
    pub folder_path: String,
    pub copied_assets: Vec<CopiedAssetResult>,
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut table = [255u8; 256];
    for (i, &b) in b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        .iter()
        .enumerate()
    {
        table[b as usize] = i as u8;
    }

    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|&b| !b.is_ascii_whitespace() && b != b'=')
        .collect();

    let mut out = Vec::with_capacity(cleaned.len() * 3 / 4 + 4);
    let mut i = 0;
    while i < cleaned.len() {
        let rem = cleaned.len() - i;
        if rem < 2 {
            return Err("Invalid base64 input length".to_string());
        }
        let b0 = table[cleaned[i] as usize];
        let b1 = table[cleaned[i + 1] as usize];
        if b0 == 255 || b1 == 255 {
            return Err("Invalid base64 character".to_string());
        }
        out.push((b0 << 2) | (b1 >> 4));

        if rem > 2 {
            let b2 = table[cleaned[i + 2] as usize];
            if b2 == 255 {
                return Err("Invalid base64 character".to_string());
            }
            out.push((b1 << 4) | (b2 >> 2));

            if rem > 3 {
                let b3 = table[cleaned[i + 3] as usize];
                if b3 == 255 {
                    return Err("Invalid base64 character".to_string());
                }
                out.push((b2 << 6) | b3);
            }
        }
        i += 4;
    }

    Ok(out)
}

pub(crate) fn has_allowed_extension(path: &Path, allowed: &[&str]) -> bool {
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    allowed.contains(&lower.as_str())
}

pub(crate) fn sanitize_ext(raw: &str, fallback: &str) -> String {
    let ext: String = raw
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if ext.is_empty() {
        fallback.to_string()
    } else {
        ext.to_ascii_lowercase()
    }
}

pub(crate) fn sanitize_folder_base_name(raw: &str) -> String {
    let mut stem = raw.trim().to_string();
    loop {
        let lower = stem.to_ascii_lowercase();
        if lower.ends_with(".karaocraft.json") && stem.len() > ".karaocraft.json".len() {
            let cut = stem.len() - ".karaocraft.json".len();
            if stem.is_char_boundary(cut) {
                stem.truncate(cut);
                continue;
            }
        }
        if lower.ends_with(".json") && stem.len() > ".json".len() {
            let cut = stem.len() - ".json".len();
            if stem.is_char_boundary(cut) {
                stem.truncate(cut);
                continue;
            }
        }
        break;
    }

    let backslash = char::from(92);
    let cleaned: String = stem
        .chars()
        .map(|c| {
            if c == backslash || matches!(c, '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else if c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect();

    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c: char| c == '.' || c == ' ' || c == '-');

    if trimmed.is_empty() {
        return "KaraoCraft_Project".to_string();
    }

    let mut out = String::new();
    let mut char_count = 0usize;
    for ch in trimmed.chars() {
        if char_count >= 64 || out.len() + ch.len_utf8() > 120 {
            break;
        }
        out.push(ch);
        char_count += 1;
    }
    let final_str = out.trim_matches(|c: char| c == '.' || c == ' ' || c == '-');
    if final_str.is_empty() {
        "KaraoCraft_Project".to_string()
    } else {
        final_str.to_string()
    }
}

fn safe_path_from_dialog(fp: FilePath) -> Result<PathBuf, String> {
    fp.into_path()
        .map_err(|e| format!("Selected path is not a local filesystem path: {}", e))
}

fn spawn_tracked_output(
    state: &AppState,
    cmd: &mut Command,
    label: &str,
    tracked_pid: Option<&AtomicU32>,
) -> Result<Output, String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let child: Child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch {}: {}", label, e))?;
    let _pid_guard = PidGuard::register_with_slot(state, child.id(), tracked_pid);
    child
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for {}: {}", label, e))
}

fn emit_render_progress(app: &tauri::AppHandle, stage: &str, percent: u8, message: &str) {
    let _ = app.emit(
        "render-progress",
        RenderProgressEvent {
            stage: stage.to_string(),
            percent,
            message: message.to_string(),
        },
    );
}

fn parse_ffmpeg_progress_percent(line: &str, total_duration_sec: f64) -> Option<u8> {
    let trimmed = line.trim();
    if trimmed == "progress=end" {
        return Some(98);
    }

    let safe_total = if total_duration_sec.is_finite() && total_duration_sec > 0.1 {
        total_duration_sec
    } else {
        0.1
    };

    if let Some(raw_us) = trimmed.strip_prefix("out_time_us=") {
        if let Ok(us) = raw_us.trim().parse::<i64>() {
            if us >= 0 {
                let sec = (us as f64) / 1_000_000.0;
                let ratio = (sec / safe_total).clamp(0.0, 1.0);
                return Some((8.0 + ratio * 88.0).round() as u8);
            }
        }
        return None;
    }

    if let Some(raw_time) = trimmed.strip_prefix("out_time=") {
        let mut parts = raw_time.trim().split(':');
        if let (Some(h), Some(m), Some(s), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        {
            if let (Ok(hv), Ok(mv), Ok(sv)) =
                (h.parse::<f64>(), m.parse::<f64>(), s.parse::<f64>())
            {
                let sec = hv * 3600.0 + mv * 60.0 + sv;
                if sec.is_finite() && sec >= 0.0 {
                    let ratio = (sec / safe_total).clamp(0.0, 1.0);
                    return Some((8.0 + ratio * 88.0).round() as u8);
                }
            }
        }
    }

    None
}

fn run_ffmpeg_with_progress(
    state: &AppState,
    cmd: &mut Command,
    total_duration_sec: f64,
    label: &str,
    tracked_pid: Option<&AtomicU32>,
    on_progress: &mut dyn FnMut(&str, u8, &str),
) -> Result<(std::process::ExitStatus, Vec<u8>), String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child: Child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch {}: {}", label, e))?;
    let _pid_guard = PidGuard::register_with_slot(state, child.id(), tracked_pid);

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("Failed to capture stdout for {}", label))?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| format!("Failed to capture stderr for {}", label))?;

    let stderr_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        buf
    });

    let mut last_pct: u8 = 8;
    let reader = BufReader::new(stdout);
    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            break;
        };
        if let Some(pct) = parse_ffmpeg_progress_percent(&line, total_duration_sec) {
            if pct > last_pct {
                last_pct = pct;
                if pct >= 97 {
                    on_progress("finalizing", pct, "Finalizing video...");
                } else {
                    on_progress("rendering", pct, "Rendering video...");
                }
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for {}: {}", label, e))?;
    let stderr_bytes = stderr_handle.join().unwrap_or_default();
    Ok((status, stderr_bytes))
}

pub(crate) fn app_runtime_dir() -> PathBuf {
    if let Ok(home) = env::var("HOME") {
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("com.karaocraft.app")
    } else {
        env::temp_dir().join("com.karaocraft.app")
    }
}

pub(crate) fn build_enriched_path() -> String {
    let bin_dir = app_runtime_dir().join("bin");
    let existing_path = env::var("PATH").unwrap_or_default();
    format!(
        "{}:/opt/homebrew/opt/ffmpeg-full/bin:/usr/local/opt/ffmpeg-full/bin:/opt/homebrew/bin:/usr/local/bin:{}",
        bin_dir.display(),
        existing_path
    )
}

pub(crate) fn search_binary(names: &[&str]) -> Option<(String, PathBuf)> {
    let runtime_bin = app_runtime_dir().join("bin");
    let mut search_dirs: Vec<PathBuf> = vec![
        runtime_bin,
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
    ];

    if let Ok(home) = env::var("HOME") {
        search_dirs.insert(1, PathBuf::from(&home).join(".local/bin"));
        search_dirs.push(PathBuf::from(&home).join("Library/Python/3.11/bin"));
        search_dirs.push(PathBuf::from(&home).join("Library/Python/3.12/bin"));
        search_dirs.push(PathBuf::from(&home).join("Library/Python/3.13/bin"));
    }

    if let Ok(path_var) = env::var("PATH") {
        for dir in env::split_paths(&path_var) {
            if !search_dirs.contains(&dir) {
                search_dirs.push(dir);
            }
        }
    }

    for &name in names {
        for dir in &search_dirs {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some((name.to_string(), candidate));
            }
        }
    }
    None
}

fn ffmpeg_filters_support_ass(filters_output: &str) -> bool {
    filters_output.lines().any(|line| {
        let mut parts = line.split_whitespace();
        let _flags = parts.next();
        matches!(parts.next(), Some("ass"))
    })
}

fn check_ffmpeg_libass(ffmpeg_path: &Path) -> bool {
    match Command::new(ffmpeg_path).arg("-filters").output() {
        Ok(out) => {
            out.status.success()
                && ffmpeg_filters_support_ass(&String::from_utf8_lossy(&out.stdout))
        }
        Err(_) => false,
    }
}

fn ffmpeg_search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut push_unique = |dir: PathBuf| {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    };

    push_unique(app_runtime_dir().join("bin"));
    push_unique(PathBuf::from("/opt/homebrew/opt/ffmpeg-full/bin"));
    push_unique(PathBuf::from("/usr/local/opt/ffmpeg-full/bin"));

    if let Ok(home) = env::var("HOME") {
        push_unique(PathBuf::from(home).join(".local/bin"));
    }

    push_unique(PathBuf::from("/opt/homebrew/bin"));
    push_unique(PathBuf::from("/usr/local/bin"));
    push_unique(PathBuf::from("/usr/bin"));

    if let Ok(path_var) = env::var("PATH") {
        for dir in env::split_paths(&path_var) {
            push_unique(dir);
        }
    }

    dirs
}

pub(crate) fn find_ffmpeg_binary() -> Option<(PathBuf, bool)> {
    let mut first_any: Option<PathBuf> = None;

    for dir in ffmpeg_search_dirs() {
        let candidate = dir.join("ffmpeg");
        if !candidate.is_file() {
            continue;
        }
        if first_any.is_none() {
            first_any = Some(candidate.clone());
        }
        if check_ffmpeg_libass(&candidate) {
            return Some((candidate, true));
        }
    }

    first_any.map(|p| (p, false))
}

pub(crate) fn sanitize_filename(name: &str) -> String {
    let backslash = char::from(92);
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c == backslash || matches!(c, '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else if c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .trim()
        .to_string();

    if cleaned.is_empty() {
        "KaraoCraft_Video".to_string()
    } else {
        cleaned
    }
}

pub(crate) fn unique_stamp() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = STAMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}_{}_{}", ms, std::process::id(), seq)
}

fn find_mms_python() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = vec![
        app_runtime_dir().join("venv/bin/python"),
        app_runtime_dir().join("venv/bin/python3"),
    ];
    if let Ok(home) = env::var("HOME") {
        let home_path = PathBuf::from(&home);
        candidates.push(home_path.join(".local/pipx/venvs/openai-whisper/bin/python"));
        candidates.push(home_path.join(".local/pipx/venvs/openai-whisper/bin/python3"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/python3"));
    candidates.push(PathBuf::from("/usr/local/bin/python3"));

    for py in candidates {
        if !py.is_file() {
            continue;
        }
        if let Ok(status) = Command::new(&py)
            .args(["-c", "import torchaudio, uroman"])
            .status()
        {
            if status.success() {
                return Some(py);
            }
        }
    }
    None
}

const MMS_ALIGNER_SCRIPT: &str = r#"import json, os, re, subprocess, sys, numpy as np, torch
from torchaudio.pipelines import MMS_FA as bundle
import uroman as ur

try:
    import pykakasi
    kks = pykakasi.kakasi()
except Exception:
    kks = None

def compute_emissions_and_rms(audio_path, ffmpeg_bin):
    cmd = [ffmpeg_bin, "-v", "error", "-i", audio_path, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"]
    raw_pcm = subprocess.check_output(cmd)
    samples = np.frombuffer(raw_pcm, dtype=np.float32).copy()
    if len(samples) == 0:
        return None, None, 0.0
    if len(samples) < 640:
        samples = np.pad(samples, (0, 640 - len(samples)))
    duration = len(samples) / 16000.0

    def run_on_device(device):
        model = bundle.get_model(with_star=True).to(device)
        model.eval()
        stride = 60 * 16000
        pad = 80 * 320
        emissions = []
        with torch.inference_mode():
            pos = 0
            while pos < len(samples):
                end_pos = min(len(samples), pos + stride)
                left_pad = min(pos, pad)
                right_pad = min(len(samples) - end_pos, pad)
                seg = torch.from_numpy(samples[pos - left_pad : end_pos + right_pad]).unsqueeze(0).to(device)
                if seg.size(1) < 640:
                    seg = torch.nn.functional.pad(seg, (0, 640 - seg.size(1)))
                em, _ = model(seg)
                em = em[0].cpu()
                trim_left = left_pad // 320
                trim_right = em.size(0) - (right_pad // 320) if right_pad > 0 else em.size(0)
                if trim_right > trim_left:
                    emissions.append(em[trim_left:trim_right])
                pos = end_pos
        return torch.cat(emissions, dim=0) if emissions else None

    emission = None
    if torch.backends.mps.is_available():
        try:
            emission = run_on_device("mps")
        except Exception:
            emission = None
    if emission is None:
        emission = run_on_device("cpu")
    if emission is None or emission.size(0) == 0:
        return None, None, 0.0
    num_frames = emission.size(0)

    hop = max(1, len(samples) // num_frames)
    usable = num_frames * hop
    if usable <= len(samples):
        chunks = samples[:usable].reshape(num_frames, hop)
    else:
        padded = np.pad(samples, (0, usable - len(samples)))
        chunks = padded.reshape(num_frames, hop)
    frame_rms = np.sqrt(np.mean(chunks * chunks, axis=1)).astype(np.float32)
    smooth_rms = np.convolve(frame_rms, np.ones(5, dtype=np.float32) / 5.0, mode="same").astype(np.float32)
    return emission, smooth_rms, duration

def main():
    audio_path = sys.argv[1]
    words_json_path = sys.argv[2]
    out_json_path = sys.argv[3]
    ffmpeg_bin = sys.argv[4]
    cache_path = sys.argv[5] if len(sys.argv) > 5 and sys.argv[5] else None

    with open(words_json_path, "r", encoding="utf-8") as f:
        words_raw = json.load(f)

    if not words_raw:
        with open(out_json_path, "w", encoding="utf-8") as f:
            json.dump([], f)
        return

    emission = None
    smooth_rms = None
    duration = 0.0

    if cache_path and os.path.isfile(cache_path):
        try:
            cached = torch.load(cache_path, map_location="cpu", weights_only=True)
            em = cached["emission"].float()
            rms = cached["smooth_rms"].numpy()
            dur = float(cached["duration"])
            if em.ndim == 2 and em.size(0) > 0 and len(rms) == em.size(0) and dur > 0:
                emission = em
                smooth_rms = rms
                duration = dur
                try:
                    os.utime(cache_path, None)
                except Exception:
                    pass
        except Exception:
            emission = None

    if emission is None:
        emission, smooth_rms, duration = compute_emissions_and_rms(audio_path, ffmpeg_bin)
        if emission is None or smooth_rms is None or duration <= 0:
            with open(out_json_path, "w", encoding="utf-8") as f:
                json.dump([], f)
            return
        if cache_path:
            try:
                tmp_path = f"{cache_path}.{os.getpid()}.tmp"
                torch.save(
                    {
                        "emission": emission.half(),
                        "smooth_rms": torch.from_numpy(smooth_rms),
                        "duration": duration,
                    },
                    tmp_path,
                )
                os.replace(tmp_path, cache_path)
            except Exception:
                pass

    num_frames = emission.size(0)
    ratio = duration / num_frames

    p20 = float(np.percentile(smooth_rms, 20))
    p85 = float(np.percentile(smooth_rms, 85))
    sustain_thresh = max(0.012, p20 + (p85 - p20) * 0.12)

    uroman_inst = ur.Uroman()
    dictionary = bundle.get_dict(star="*")
    aligner = bundle.get_aligner()

    has_japanese_kana = any("\u3040" <= ch <= "\u30ff" for word in words_raw for ch in word)
    transcript = []
    for w in words_raw:
        w_conv = w
        if kks is not None and has_japanese_kana and any("\u3040" <= ch <= "\u9fff" for ch in w_conv):
            w_conv = "".join(item["hepburn"] for item in kks.convert(w_conv))
        w_norm = re.sub(r"([aeiou])-([aeiou])", r"\1\2", w_conv.lower())
        w_norm = re.sub(r"([aeiou])-", r"\1\1", w_norm)
        rom = uroman_inst.romanize_string(w_norm).lower()
        clean = "".join(c for c in rom if c in dictionary and c != "-" and c != "*")
        transcript.append(clean if clean else "*")

    tokens = [[dictionary[c] for c in w] for w in transcript]
    word_spans = aligner(emission, tokens)

    out_words = []
    for i, w in enumerate(words_raw):
        sp = word_spans[i]
        if not sp:
            prev_end = out_words[-1]["end"] if out_words else 0.0
            out_words.append({"word": w, "start": prev_end, "end": prev_end + 0.15})
            continue
        s_frame = sp[0].start
        e_frame = sp[-1].end
        next_s_frame = (
            word_spans[i + 1][0].start
            if (i + 1 < len(word_spans) and word_spans[i + 1])
            else num_frames - 1
        )
        max_f = max(e_frame, next_s_frame - 2)
        cur_f = e_frame
        silent_run = 0
        for f in range(e_frame, max_f):
            if smooth_rms[f] >= sustain_thresh:
                cur_f = f + 1
                silent_run = 0
            else:
                silent_run += 1
                if silent_run >= 9:
                    break
        s_sec = round(float(s_frame * ratio), 3)
        e_sec = round(float(max(s_sec + 0.08, cur_f * ratio)), 3)
        out_words.append({"word": w, "start": s_sec, "end": e_sec})

    with open(out_json_path, "w", encoding="utf-8") as f:
        json.dump(out_words, f)

if __name__ == "__main__":
    main()
"#;

fn find_separator_python() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = vec![
        app_runtime_dir().join("venv/bin/python"),
        app_runtime_dir().join("venv/bin/python3"),
        app_runtime_dir().join("separator-venv/bin/python"),
        app_runtime_dir().join("separator-venv/bin/python3"),
    ];
    if let Ok(home) = env::var("HOME") {
        let home_path = PathBuf::from(&home);
        candidates.push(home_path.join(".local/pipx/venvs/audio-separator/bin/python"));
        candidates.push(home_path.join(".local/pipx/venvs/openai-whisper/bin/python"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/python3"));
    candidates.push(PathBuf::from("/usr/local/bin/python3"));

    for py in candidates {
        if !py.is_file() {
            continue;
        }
        if let Ok(status) = Command::new(&py)
            .args(["-c", "from audio_separator.separator import Separator"])
            .status()
        {
            if status.success() {
                return Some(py);
            }
        }
    }
    None
}

const STEM_SEPARATOR_SCRIPT: &str = r#"import inspect, json, logging, os, re, shutil, sys, time

# Track active progress window so tqdm updates map cleanly into 0..84%
PROGRESS_STATE = {
    "start": 5,
    "end": 80,
    "stage": "separating",
    "label": "Extracting stems",
    "last_pct": -1,
    "last_ts": 0.0,
}

def emit_progress(stage, percent, message):
    pct = max(0, min(100, int(round(percent))))
    PROGRESS_STATE["last_pct"] = max(PROGRESS_STATE["last_pct"], pct)
    payload = {"stage": stage, "percent": PROGRESS_STATE["last_pct"], "message": message}
    sys.stdout.write("PROGRESS:" + json.dumps(payload) + "\n")
    sys.stdout.flush()

def install_tqdm_hook():
    try:
        import tqdm
        import tqdm.auto as tqdm_auto
    except Exception:
        return

    OrigTqdm = tqdm.tqdm

    class KaraoCraftTqdm(OrigTqdm):
        def __init__(self, *args, **kwargs):
            kwargs.setdefault("disable", False)
            super().__init__(*args, **kwargs)

        def update(self, n=1):
            res = super().update(n)
            total = getattr(self, "total", None)
            if total and total > 0:
                frac = max(0.0, min(1.0, float(self.n) / float(total)))
                s = PROGRESS_STATE["start"]
                e = PROGRESS_STATE["end"]
                mapped = s + frac * (e - s)
                now = time.monotonic()
                if int(mapped) >= PROGRESS_STATE["last_pct"] + 2 or (now - PROGRESS_STATE["last_ts"] >= 1.2 and int(mapped) > PROGRESS_STATE["last_pct"]):
                    PROGRESS_STATE["last_ts"] = now
                    emit_progress(
                        PROGRESS_STATE["stage"],
                        mapped,
                        PROGRESS_STATE["label"],
                    )
            return res

    tqdm.tqdm = KaraoCraftTqdm
    tqdm_auto.tqdm = KaraoCraftTqdm

def resolve_outputs(files, base_dir):
    resolved = []
    for f in files or []:
        p = f if os.path.isabs(f) else os.path.join(base_dir, f)
        if os.path.isfile(p):
            resolved.append(p)
    return resolved

def pick_vocal_and_other(paths):
    vocal = None
    other = None
    other_markers = ("instrumental", "no_vocals", "no vocals", "backing", "other")
    vocal_markers = ("vocals", "vocal", "lead")

    for p in paths:
        name = os.path.basename(p).lower()
        # Inspect the LAST parenthesized stem tag added by audio-separator
        # (e.g. "Song_(Vocals)_model_(Instrumental)_bs_roformer.flac" -> "instrumental")
        tags = re.findall(r"\(([^()]+)\)", name)
        if tags:
            last_tag = tags[-1].strip()
            if any(tok in last_tag for tok in other_markers):
                other = p
                continue
            if any(tok in last_tag for tok in vocal_markers):
                vocal = p
                continue
        last_other = max((name.rfind(tok) for tok in other_markers), default=-1)
        last_vocal = max((name.rfind(tok) for tok in ("_vocals", "-vocals")), default=-1)
        if last_other > last_vocal:
            other = p
        elif last_vocal > last_other:
            vocal = p
    if vocal is None and paths:
        for p in paths:
            if p != other:
                vocal = p
                break
        if vocal is None:
            vocal = paths[0]
    if other is None:
        for p in paths:
            if p != vocal:
                other = p
                break
    return vocal, other

def build_separator(Separator, models_dir, work_dir):
    kwargs = {
        "log_level": logging.WARNING,
        "model_file_dir": models_dir,
        "output_dir": work_dir,
        "output_format": "FLAC",
    }
    try:
        sig = inspect.signature(Separator.__init__)
        if "use_autocast" in sig.parameters:
            kwargs["use_autocast"] = True
        if "use_soundfile" in sig.parameters:
            # Keep False so pydub/ffmpeg handles FLAC export cleanly from any codec (.opus, .mp3, .m4a, etc.)
            kwargs["use_soundfile"] = False
    except Exception:
        pass
    return Separator(**kwargs)

def main():
    input_audio = sys.argv[1]
    output_dir = sys.argv[2]
    models_dir = sys.argv[3]
    mode = sys.argv[4].strip().lower()
    base_name = sys.argv[5]
    result_json = sys.argv[6]

    os.makedirs(output_dir, exist_ok=True)
    os.makedirs(models_dir, exist_ok=True)
    work_dir = os.path.join(output_dir, f".karaocraft_sep_{int(time.time() * 1000)}")
    os.makedirs(work_dir, exist_ok=True)

    install_tqdm_hook()
    emit_progress("init", 3, "Loading AI engine…")

    from audio_separator.separator import Separator

    FAST_KARAOKE_MODEL = "UVR_MDXNET_KARA_2.onnx"
    KARAOKE_MODEL = "bs_roformer_karaoke_anvuew.ckpt"
    FULL_VOCAL_MODEL = "model_bs_roformer_ep_317_sdr_12.9755.ckpt"

    sep = build_separator(Separator, models_dir, work_dir)

    final_vocal = os.path.join(output_dir, f"{base_name}_vocals.flac")
    final_inst = os.path.join(output_dir, f"{base_name}_instrumental.flac")
    final_backing = None

    try:
        if mode == "max":
            # Pass 1: Full-Vocal BS-Roformer -> Pure Instrumental + All Vocals
            PROGRESS_STATE.update({"start": 5, "end": 12, "stage": "downloading", "label": "Downloading model (1/2)…"})
            emit_progress("downloading", 6, "Downloading model (1/2)…")
            sep.load_model(model_filename=FULL_VOCAL_MODEL)

            PROGRESS_STATE.update({"start": 12, "end": 44, "stage": "separating", "label": "Extracting instrumental (1/2)"})
            emit_progress("separating", 12, "Extracting instrumental (1/2)")
            pass1_files = resolve_outputs(sep.separate(input_audio), work_dir)
            all_vocals_src, pure_inst_src = pick_vocal_and_other(pass1_files)
            if not all_vocals_src or not pure_inst_src:
                raise RuntimeError(f"Pass 1 did not produce both stems: {pass1_files}")

            shutil.move(pure_inst_src, final_inst)

            # Pass 2: BS-Roformer Karaoke (anvuew) on All Vocals -> Lead Vocals + Backing Vocals
            PROGRESS_STATE.update({"start": 45, "end": 50, "stage": "downloading", "label": "Downloading model (2/2)…"})
            emit_progress("downloading", 46, "Downloading model (2/2)…")
            sep.load_model(model_filename=KARAOKE_MODEL)

            PROGRESS_STATE.update({"start": 50, "end": 82, "stage": "separating", "label": "Splitting backing vocals (2/2)"})
            emit_progress("separating", 50, "Splitting backing vocals (2/2)")
            pass2_files = resolve_outputs(sep.separate(all_vocals_src), work_dir)
            lead_src, backing_src = pick_vocal_and_other(pass2_files)
            if not lead_src:
                raise RuntimeError(f"Pass 2 did not produce lead vocal stem: {pass2_files}")

            shutil.move(lead_src, final_vocal)
            if backing_src and os.path.isfile(backing_src):
                final_backing = os.path.join(output_dir, f"{base_name}_vocals_backing.flac")
                shutil.move(backing_src, final_backing)
        else:
            # FAST (1-Pass): MDX-Net UVR-MDX-NET Karaoke 2 -> Lead Vocals + Karaoke Backing (Inst + Harmonies)
            PROGRESS_STATE.update({"start": 5, "end": 16, "stage": "downloading", "label": "Downloading model…"})
            emit_progress("downloading", 6, "Downloading model…")
            sep.load_model(model_filename=FAST_KARAOKE_MODEL)

            PROGRESS_STATE.update({"start": 16, "end": 82, "stage": "separating", "label": "Extracting stems"})
            emit_progress("separating", 16, "Extracting stems")
            out_files = resolve_outputs(sep.separate(input_audio), work_dir)
            lead_src, karaoke_inst_src = pick_vocal_and_other(out_files)
            if not lead_src or not karaoke_inst_src:
                raise RuntimeError(f"Separation did not produce both stems: {out_files}")

            shutil.move(lead_src, final_vocal)
            shutil.move(karaoke_inst_src, final_inst)

        emit_progress("finalizing", 84, "Loading stems…")
        with open(result_json, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "outputDir": output_dir,
                    "vocalPath": final_vocal,
                    "instrumentalPath": final_inst,
                    "backingVocalPath": final_backing,
                    "modeUsed": "max" if mode == "max" else "fast",
                },
                f,
            )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

if __name__ == "__main__":
    main()
"#;

fn detect_runtime_uncached() -> CachedRuntime {
    let (ffmpeg_path, libass_available) = match find_ffmpeg_binary() {
        Some((path, has_libass)) => (Some(path), has_libass),
        None => (None, false),
    };

    let mms_python = find_mms_python();
    let separator_python = find_separator_python();
    let melody_python = if mms_python.is_some() {
        mms_python.clone()
    } else if separator_python.is_some() {
        separator_python.clone()
    } else {
        find_melody_python()
    };

    let caps = SystemCapabilities {
        ffmpeg_available: ffmpeg_path.is_some(),
        ffmpeg_path: ffmpeg_path
            .as_ref()
            .map(|p| p.to_string_lossy().to_string()),
        libass_available,
        aligner_available: mms_python.is_some(),
        aligner_engine: mms_python.as_ref().map(|_| "mms_fa".to_string()),
        separator_available: separator_python.is_some(),
    };

    CachedRuntime {
        caps,
        ffmpeg_path,
        mms_python,
        separator_python,
        melody_python,
    }
}

pub(crate) fn get_or_refresh_runtime(app: &tauri::AppHandle, force_refresh: bool) -> CachedRuntime {
    let state = app.state::<AppState>();
    if !force_refresh {
        if let Ok(guard) = state.cached_runtime.lock() {
            if let Some(ref cached) = *guard {
                return cached.clone();
            }
        }
    }
    let fresh = detect_runtime_uncached();
    if let Ok(mut guard) = state.cached_runtime.lock() {
        *guard = Some(fresh.clone());
    }
    fresh
}

fn invalidate_runtime_cache(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.cached_runtime.lock() {
        *guard = None;
    }
}

#[tauri::command]
async fn check_system_capabilities(app: tauri::AppHandle) -> Result<SystemCapabilities, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(get_or_refresh_runtime(&app, false).caps))
        .await
        .map_err(|e| format!("System capability check panicked: {}", e))?
}

pub(crate) fn run_separate_stems_core<F>(
    runtime: &CachedRuntime,
    state: &AppState,
    input_audio_path: &Path,
    output_dir: &Path,
    mode: &str,
    base_name: &str,
    tracked_pid: Option<&AtomicU32>,
    mut on_progress: F,
) -> Result<SeparateStemsResponse, String>
where
    F: FnMut(&str, u8, &str),
{
    let py_path = runtime
        .separator_python
        .clone()
        .or_else(find_separator_python)
        .ok_or_else(|| {
            "AI Stem Separator is not installed yet. Run First-Run Studio Setup to install audio-separator."
                .to_string()
        })?;

    let stamp = unique_stamp();
    let temp_dir = env::temp_dir().join(format!("karaocraft_sep_{}", stamp));
    fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Failed to create temp separation directory: {}", e))?;
    let _temp_guard = TempDirGuard(temp_dir.clone());

    fs::create_dir_all(output_dir).map_err(|e| {
        format!(
            "Failed to create stems output folder '{}': {}",
            output_dir.display(),
            e
        )
    })?;

    let models_dir = app_runtime_dir().join("models");
    fs::create_dir_all(&models_dir)
        .map_err(|e| format!("Failed to create models cache directory: {}", e))?;

    let script_path = temp_dir.join("separate_stems.py");
    let result_json_path = temp_dir.join("result.json");
    fs::write(&script_path, STEM_SEPARATOR_SCRIPT)
        .map_err(|e| format!("Failed to write separator script: {}", e))?;

    let mode_arg = if mode.trim().eq_ignore_ascii_case("max") {
        "max"
    } else {
        "fast"
    };

    let enriched_path = build_enriched_path();

    let mut child = Command::new(&py_path)
        .env("PATH", &enriched_path)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTORCH_ENABLE_MPS_FALLBACK", "1")
        .arg(&script_path)
        .arg(input_audio_path)
        .arg(output_dir)
        .arg(&models_dir)
        .arg(mode_arg)
        .arg(base_name)
        .arg(&result_json_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch AI stem separator: {}", e))?;

    let _pid_guard = PidGuard::register_with_slot(state, child.id(), tracked_pid);

    let stderr_handle = child.stderr.take().map(|err_pipe| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let mut reader = BufReader::new(err_pipe);
            let mut line = String::new();
            const MAX_STDERR_BYTES: usize = 65536;
            while let Ok(n) = reader.read_line(&mut line) {
                if n == 0 {
                    break;
                }
                buf.push_str(&line);
                if buf.len() > MAX_STDERR_BYTES {
                    let trim_at = buf.len() - MAX_STDERR_BYTES / 2;
                    let safe_at = (trim_at..buf.len())
                        .find(|&idx| buf.is_char_boundary(idx))
                        .unwrap_or(buf.len());
                    buf.drain(..safe_at);
                }
                line.clear();
            }
            buf
        })
    });

    if let Some(stdout_pipe) = child.stdout.take() {
        let reader = BufReader::new(stdout_pipe);
        for line in reader.lines().flatten() {
            if let Some(json_str) = line.strip_prefix("PROGRESS:") {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(json_str) {
                    let stage = val
                        .get("stage")
                        .and_then(|v| v.as_str())
                        .unwrap_or("separating");
                    let percent = val
                        .get("percent")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0)
                        .min(100) as u8;
                    let message = val
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Extracting stems...");
                    on_progress(stage, percent, message);
                }
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for AI stem separator: {}", e))?;
    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if !status.success() || !result_json_path.is_file() {
        let tail: String = stderr_text
            .lines()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(if tail.trim().is_empty() {
            "AI stem separation failed unexpectedly.".to_string()
        } else {
            format!("AI stem separation failed:\n{}", tail)
        });
    }

    let raw_json = fs::read_to_string(&result_json_path)
        .map_err(|e| format!("Failed to read separator output metadata: {}", e))?;

    let parsed: serde_json::Value = serde_json::from_str(&raw_json)
        .map_err(|e| format!("Failed to parse separator output metadata: {}", e))?;

    let vocal_path = parsed
        .get("vocalPath")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Separator did not return a vocal stem path.".to_string())?
        .to_string();
    let instrumental_path = parsed
        .get("instrumentalPath")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Separator did not return an instrumental stem path.".to_string())?
        .to_string();
    let backing_vocal_path = parsed
        .get("backingVocalPath")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let mode_used = parsed
        .get("modeUsed")
        .and_then(|v| v.as_str())
        .unwrap_or(mode_arg)
        .to_string();

    Ok(SeparateStemsResponse {
        output_dir: output_dir.to_string_lossy().to_string(),
        vocal_path,
        instrumental_path,
        backing_vocal_path,
        mode_used,
    })
}

#[tauri::command]
async fn separate_audio_stems(
    app: tauri::AppHandle,
    request: SeparateStemsRequest,
) -> Result<SeparateStemsResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = get_or_refresh_runtime(&app, false);
        let stamp = unique_stamp();
        let temp_dir = env::temp_dir().join(format!("karaocraft_sep_in_{}", stamp));
        fs::create_dir_all(&temp_dir)
            .map_err(|e| format!("Failed to create temp separation input directory: {}", e))?;
        let _temp_guard = TempDirGuard(temp_dir.clone());

        let safe_ext = sanitize_ext(&request.audio_ext, "mp3");

        let mut source_parent: Option<PathBuf> = None;
        let mut derived_stem: Option<String> = None;

        let input_audio_path = if let Some(ref direct) = request.audio_path {
            let p = PathBuf::from(direct.trim());
            if p.is_file() {
                source_parent = p.parent().map(|d| d.to_path_buf());
                derived_stem = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_string());
                p
            } else {
                let fallback = temp_dir.join(format!("input.{}", safe_ext));
                let bytes = decode_base64(&request.audio_base64)?;
                fs::write(&fallback, bytes)
                    .map_err(|e| format!("Failed to write temp audio for separation: {}", e))?;
                fallback
            }
        } else {
            let fallback = temp_dir.join(format!("input.{}", safe_ext));
            let bytes = decode_base64(&request.audio_base64)?;
            fs::write(&fallback, bytes)
                .map_err(|e| format!("Failed to write temp audio for separation: {}", e))?;
            fallback
        };

        let raw_base = derived_stem
            .or_else(|| request.song_title.clone().filter(|s| !s.trim().is_empty()))
            .unwrap_or_else(|| format!("KaraoCraft_Song_{}", stamp));
        let base_name = sanitize_filename(&raw_base);

        // Save in a sibling "<SongName> Stems/" folder next to the source song (fallback to app support)
        let output_dir = if let Some(parent) = source_parent {
            parent.join(format!("{} Stems", base_name))
        } else {
            app_runtime_dir().join("stems").join(&base_name)
        };

        let state = app.state::<AppState>();
        run_separate_stems_core(
            &runtime,
            &state,
            &input_audio_path,
            &output_dir,
            &request.mode,
            &base_name,
            None,
            |stage, percent, message| {
                let _ = app.emit(
                    "separation-progress",
                    SeparationProgressEvent {
                        stage: stage.to_string(),
                        percent,
                        message: message.to_string(),
                    },
                );
            },
        )
    })
    .await
    .map_err(|e| format!("Stem separation task panicked: {}", e))?
}

fn find_melody_python() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = vec![
        app_runtime_dir().join("venv/bin/python"),
        app_runtime_dir().join("venv/bin/python3"),
        app_runtime_dir().join("separator-venv/bin/python"),
    ];
    if let Ok(home) = env::var("HOME") {
        let home_path = PathBuf::from(&home);
        candidates.push(home_path.join(".local/pipx/venvs/audio-separator/bin/python"));
        candidates.push(home_path.join(".local/pipx/venvs/openai-whisper/bin/python"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/python3"));
    candidates.push(PathBuf::from("/usr/local/bin/python3"));

    for py in candidates {
        if !py.is_file() {
            continue;
        }
        if let Ok(status) = Command::new(&py)
            .args(["-c", "import numpy, scipy, soundfile"])
            .status()
        {
            if status.success() {
                return Some(py);
            }
        }
    }
    None
}

const MELODY_GUIDE_SCRIPT: &str = r#"import json, math, os, subprocess, sys
import numpy as np
import scipy.ndimage as ndimage
import scipy.signal as signal
import soundfile as sf

def decode_mono_pcm(audio_path, sr, ffmpeg_bin):
    cmd = [
        ffmpeg_bin, "-v", "error", "-i", audio_path,
        "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"
    ]
    raw = subprocess.check_output(cmd)
    return np.frombuffer(raw, dtype=np.float32).copy()

def extract_f0_100hz(audio_16k):
    """
    Extract 100 Hz (10ms hop) vocal pitch contour strictly as scalar Hz values.
    Zero human voice samples are ever passed to the output synthesizer.
    """
    n_samples = len(audio_16k)
    hop_16k = 160  # 10ms at 16 kHz -> 100 Hz
    target_frames = max(1, int(round(n_samples / hop_16k)))

    try:
        import torch
        import torchfcpe

        devices_to_try = ["mps", "cpu"] if torch.backends.mps.is_available() else ["cpu"]
        chunk_sec = 60
        overlap_sec = 1
        chunk_samples = chunk_sec * 16000
        overlap_samples = overlap_sec * 16000

        last_err = None
        for device in devices_to_try:
            try:
                model = torchfcpe.spawn_bundled_infer_model(device=device)
                f0_full = np.zeros(target_frames, dtype=np.float32)

                pos = 0
                with torch.inference_mode():
                    while pos < n_samples:
                        end_pos = min(n_samples, pos + chunk_samples)
                        left_pad = min(pos, overlap_samples)
                        right_pad = min(n_samples - end_pos, overlap_samples)
                        seg = audio_16k[pos - left_pad : end_pos + right_pad]
                        if len(seg) < 1600:
                            break
                        t_in = torch.from_numpy(seg).float().unsqueeze(0).unsqueeze(-1).to(device)
                        f0_seg = model.infer(
                            t_in,
                            sr=16000,
                            decoder_mode="local_argmax",
                            threshold=0.008,
                            f0_min=75.0,
                            f0_max=1050.0,
                            interp_uv=False,
                        )
                        f0_np = f0_seg.squeeze().detach().cpu().numpy().astype(np.float32)
                        if f0_np.ndim == 0:
                            f0_np = np.array([float(f0_np)], dtype=np.float32)

                        trim_l = int(round(left_pad / hop_16k))
                        out_start = int(round(pos / hop_16k))
                        out_end = min(target_frames, int(round(end_pos / hop_16k)))
                        need = out_end - out_start
                        sliced = f0_np[trim_l : trim_l + need]
                        if len(sliced) > 0:
                            f0_full[out_start : out_start + len(sliced)] = sliced
                        pos = end_pos

                return f0_full, f"torchfcpe ({device})"
            except Exception as err:
                last_err = err
                continue
        if last_err is not None:
            raise last_err
    except Exception:
        # Automatic zero-extra-dependency fallback using librosa.pyin
        import librosa
        f0, voiced_flag, voiced_prob = librosa.pyin(
            audio_16k,
            fmin=75.0,
            fmax=1050.0,
            sr=16000,
            frame_length=1024,
            hop_length=hop_16k,
            fill_na=0.0,
        )
        f0 = np.nan_to_num(f0, nan=0.0).astype(np.float32)
        if len(f0) < target_frames:
            f0 = np.pad(f0, (0, target_frames - len(f0)))
        else:
            f0 = f0[:target_frames]
        return f0, "librosa.pyin"

def condition_melody_controls(f0_raw, audio_16k, style):
    """
    Transform raw pitch + vocal RMS into clean, purely musical instrument controls:
    - Gates out low-level bleed / breath clicks
    - Removes short spurious voiced blips (< 70ms)
    - Bridges tiny consonant micro-gaps (< 40ms) for smooth legato phrasing
    - Gently stabilizes melody notes and shapes smooth instrument ADSR envelopes
    """
    hop = 160
    n_frames = len(f0_raw)

    # 1. Compute 100 Hz RMS solely to detect active vocal phrases (vectorized)
    full_frames = min(n_frames, len(audio_16k) // hop)
    rms = np.zeros(n_frames, dtype=np.float32)
    if full_frames > 0:
        chunks = audio_16k[: full_frames * hop].reshape(full_frames, hop)
        rms[:full_frames] = np.sqrt(np.mean(chunks * chunks, axis=1)).astype(np.float32)
    for i in range(full_frames, n_frames):
        s = i * hop
        e = min(len(audio_16k), s + hop)
        if e > s:
            seg = audio_16k[s:e]
            rms[i] = float(np.sqrt(np.mean(seg * seg)))

    smooth_rms = ndimage.gaussian_filter1d(rms, sigma=1.5)
    p95 = float(np.percentile(smooth_rms, 95)) if n_frames > 0 else 0.0
    rms_gate = max(0.006, p95 * 0.075)

    voiced = (f0_raw > 65.0) & (smooth_rms >= rms_gate)
    f0 = np.where(voiced, f0_raw, 0.0).astype(np.float32)

    # 2. Bridge tiny consonant gaps (< 50ms = 5 frames) when pitch is continuous
    i = 0
    while i < n_frames:
        if f0[i] <= 0:
            j = i
            while j < n_frames and f0[j] <= 0:
                j += 1
            gap_len = j - i
            if 0 < gap_len <= 4 and i > 0 and j < n_frames and f0[i - 1] > 0 and f0[j] > 0:
                semi_diff = abs(12.0 * math.log2(f0[j] / f0[i - 1]))
                if semi_diff <= 2.5:
                    f0[i:j] = np.linspace(f0[i - 1], f0[j], gap_len + 2)[1:-1]
            i = j
        else:
            i += 1

    # 3. Drop isolated voiced blips shorter than 70ms (7 frames)
    i = 0
    while i < n_frames:
        if f0[i] > 0:
            j = i
            while j < n_frames and f0[j] > 0:
                j += 1
            if (j - i) < 7:
                f0[i:j] = 0.0
            i = j
        else:
            i += 1

    voiced_mask = f0 > 0
    if not np.any(voiced_mask):
        return (
            np.zeros(n_frames, dtype=np.float32),
            np.zeros(n_frames, dtype=np.float32),
            np.zeros(n_frames, dtype=np.float32),
            np.zeros(n_frames, dtype=np.float32),
        )

    # 4. Shift +1 octave higher into the airy upper karaoke guide register (C5-C6)
    #    unless the original vocalist is already singing ultra-high (> 650 Hz median)
    med_f0 = float(np.median(f0[voiced_mask]))
    if med_f0 < 650.0:
        octave_mul = 2.0
    elif med_f0 > 1300.0:
        octave_mul = 0.5
    else:
        octave_mul = 1.0
    f0 = np.where(voiced_mask, f0 * octave_mul, 0.0)

    # 5. Smooth each voiced note segment in MIDI pitch space + subtle melodic pitch centering
    #    so the guide sounds like a real instrumentalist playing cleanly in tune
    f0_clean = np.zeros(n_frames, dtype=np.float32)
    note_onset = np.zeros(n_frames, dtype=np.float32)
    hold_age = np.zeros(n_frames, dtype=np.float32)

    i = 0
    while i < n_frames:
        if f0[i] > 0:
            j = i
            while j < n_frames and f0[j] > 0:
                j += 1
            seg_f0 = f0[i:j]
            midi = 69.0 + 12.0 * np.log2(np.maximum(seg_f0, 40.0) / 440.0)
            if len(midi) >= 5:
                midi = ndimage.median_filter(midi, size=5, mode="nearest")
            midi = ndimage.gaussian_filter1d(midi, sigma=1.6, mode="nearest")

            # Gentle magnetic pull toward nearest semitone on steady notes (preserves glides & vibrato)
            dm = np.abs(np.gradient(midi)) if len(midi) > 1 else np.zeros_like(midi)
            stability = np.clip(1.0 - dm / 0.35, 0.0, 1.0)
            nearest = np.round(midi)
            pull = 0.38 if style == "synth" else 0.25
            midi = midi + pull * stability * (nearest - midi)

            f0_clean[i:j] = (440.0 * np.power(2.0, (midi - 69.0) / 12.0)).astype(np.float32)

            # Detect phrase start + melodic note transitions (> 0.65 semitone jump) for natural attack chiff/bell
            note_onset[i] = 1.0
            last_note_start = i
            for k in range(i + 1, j):
                rel = k - i
                if abs(midi[rel] - midi[rel - 1]) > 0.65 and (k - last_note_start) >= 8:
                    note_onset[k] = 0.85
                    last_note_start = k
                hold_age[k] = (k - last_note_start) * 0.01  # seconds held on current note
            i = j
        else:
            i += 1

    # 6. Build smooth musical instrument amplitude envelope (strips syllabic vocal choppiness)
    norm_rms = np.clip(smooth_rms / max(p95, 1e-4), 0.0, 1.25)
    musical_dyn = np.where(f0_clean > 0, 0.45 + 0.55 * np.power(np.clip(norm_rms, 0.0, 1.0), 0.38), 0.0)

    # Smooth instrument ADSR attack/release follower (100 Hz = 10ms/frame)
    attack_tc = 0.032 if style == "flute" else 0.016
    release_tc = 0.115 if style == "flute" else 0.145
    a_att = 1.0 - math.exp(-0.01 / attack_tc)
    a_rel = 1.0 - math.exp(-0.01 / release_tc)

    env = np.zeros(n_frames, dtype=np.float32)
    cur = 0.0
    for k in range(n_frames):
        tgt = float(musical_dyn[k])
        alpha = a_att if tgt > cur else a_rel
        cur = cur + alpha * (tgt - cur)
        env[k] = cur

    # Extend f0 slightly across release tails so notes fade cleanly on pitch (never dropping to 0 Hz mid-release)
    last_hz = 440.0
    for k in range(n_frames):
        if f0_clean[k] > 0:
            last_hz = float(f0_clean[k])
        elif env[k] > 1e-4:
            f0_clean[k] = last_hz

    return f0_clean, env, note_onset, hold_age

def build_mono_reverb_ir(sr, decay_sec, hp_hz, lp_hz, seed):
    rng = np.random.default_rng(seed)
    n = int(sr * decay_sec)
    t = np.arange(n, dtype=np.float32) / sr
    decay = np.exp(-6.5 * t / decay_sec).astype(np.float32)
    # Soft pre-delay fade-in (14ms)
    pre = int(sr * 0.014)
    if pre < n:
        decay[:pre] *= np.linspace(0.0, 1.0, pre, dtype=np.float32)

    b_hp, a_hp = signal.butter(2, hp_hz / (sr * 0.5), btype="highpass")
    b_lp, a_lp = signal.butter(2, lp_hz / (sr * 0.5), btype="lowpass")

    ir = rng.standard_normal(n).astype(np.float32) * decay
    ir = signal.lfilter(b_lp, a_lp, signal.lfilter(b_hp, a_hp, ir))
    norm = max(1e-5, float(np.sqrt(np.sum(ir * ir))))
    return (ir / norm).astype(np.float32)

def synthesize_ddsp_instrument(f0_100, env_100, onset_100, hold_100, dur_sec, style, sr=44100):
    """
    Pure MONO (dead-center) DDSP Harmonic Synthesizer.
    Synthesizes 100% pure concert flute or modern KTV soft synth mono audio from scratch
    with zero human voice bleed and zero broadband hiss.
    """
    n_samples = max(1, int(round(dur_sec * sr)))
    n_frames = len(f0_100)
    if n_frames <= 1 or float(np.max(env_100)) < 1e-4:
        return np.zeros(n_samples, dtype=np.float32)

    x_frames = np.linspace(0.0, n_samples - 1, n_frames, dtype=np.float64)
    x_samples = np.arange(n_samples, dtype=np.float64)

    f0_s = np.interp(x_samples, x_frames, f0_100.astype(np.float64))
    env_s = np.interp(x_samples, x_frames, env_100.astype(np.float64)).astype(np.float32)
    hold_s = np.interp(x_samples, x_frames, hold_100.astype(np.float64)).astype(np.float32)

    # Build smooth exponential onset impulse envelope at sample rate
    onset_decay_sec = 0.032 if style == "flute" else 0.140
    onset_s = np.zeros(n_samples, dtype=np.float32)
    onset_indices = np.where(onset_100 > 0.1)[0]
    decay_len = int(sr * onset_decay_sec * 4.0)
    decay_curve = np.exp(-np.arange(decay_len, dtype=np.float32) / (sr * onset_decay_sec))
    for idx in onset_indices:
        s0 = int(round(x_frames[idx]))
        s1 = min(n_samples, s0 + decay_len)
        seg_len = s1 - s0
        if seg_len > 0:
            onset_s[s0:s1] = np.maximum(onset_s[s0:s1], float(onset_100[idx]) * decay_curve[:seg_len])

    t_sec = x_samples / sr
    nyquist = sr * 0.48

    if style == "flute":
        # Silky, hiss-free concert flute: pure loudness-conditioned harmonic bank + gentle vibrato
        vib_depth = np.clip((hold_s - 0.22) / 0.35, 0.0, 1.0) * 0.006  # ~ +/- 10 cents
        f0_mod = f0_s * (1.0 + vib_depth * np.sin(2.0 * math.pi * 5.2 * t_sec))
        phase = np.cumsum(2.0 * math.pi * f0_mod / sr)

        dyn = np.clip(env_s, 0.0, 1.0)
        harm_base = [1.00, 0.34, 0.11, 0.036, 0.012, 0.005]
        harm_dyn  = [0.00, 0.12, 0.05, 0.018, 0.006, 0.002]

        harmonic_sig = np.zeros(n_samples, dtype=np.float32)
        for k in range(1, len(harm_base) + 1):
            anti_alias = (f0_mod * k < nyquist).astype(np.float32)
            amp = (harm_base[k - 1] + harm_dyn[k - 1] * dyn) * anti_alias
            harmonic_sig += (amp * np.sin(k * phase)).astype(np.float32)

        # Ultra-subtle onset tonguing harmonic accent (zero broadband hiss/noise!)
        tongue_accent = (0.06 * onset_s * np.sin(2.0 * phase)).astype(np.float32)
        dry = (harmonic_sig + tongue_accent) * env_s

        # Smooth warmth low-pass at 5.2 kHz for pure woody flute tone
        b_w, a_w = signal.butter(2, 5200.0 / (sr * 0.5), btype="lowpass")
        dry = signal.lfilter(b_w, a_w, dry).astype(np.float32)

        ir = build_mono_reverb_ir(sr, decay_sec=0.62, hp_hz=300.0, lp_hz=4200.0, seed=101)
        wet = signal.fftconvolve(dry, ir, mode="full")[:n_samples]
        return (0.86 * dry + 0.16 * wet).astype(np.float32)

    else:
        # Modern DAM / JOYSOUND Karaoke Guide Synth (pure centered mono):
        # Silky sine-triangle electric celesta/pad with delicate bell onset shimmer
        phase = np.cumsum(2.0 * math.pi * f0_s / sr)

        body_weights = [1.00, 0.15, 0.070, 0.022, 0.008]
        bell_weights = [0.00, 0.13, 0.16,  0.08,  0.025]

        dry = np.zeros(n_samples, dtype=np.float32)
        for k in range(1, len(body_weights) + 1):
            anti_alias = (f0_s * k < nyquist).astype(np.float32)
            amp = (body_weights[k - 1] + bell_weights[k - 1] * onset_s) * anti_alias
            dry += (amp * np.sin(k * phase)).astype(np.float32)

        dry *= env_s

        # Soft silky low-pass at 5.2 kHz (zero harshness)
        b_s, a_s = signal.butter(2, 5200.0 / (sr * 0.5), btype="lowpass")
        dry = signal.lfilter(b_s, a_s, dry).astype(np.float32)

        ir = build_mono_reverb_ir(sr, decay_sec=0.72, hp_hz=280.0, lp_hz=4800.0, seed=202)
        wet = signal.fftconvolve(dry, ir, mode="full")[:n_samples]
        return (0.84 * dry + 0.18 * wet).astype(np.float32)

def measure_active_rms_db(mono):
    if len(mono) < 100:
        return -12.0
    frame = 1600  # 100ms at 16 kHz
    n = len(mono) // frame
    if n < 1:
        rms = float(np.sqrt(np.mean(mono * mono)))
        return 20.0 * math.log10(max(rms, 1e-6))
    sq = mono[: n * frame].reshape(n, frame)
    rms_vals = np.sqrt(np.mean(sq * sq, axis=1))
    active = rms_vals[rms_vals > 1e-4]
    if len(active) == 0:
        return -12.0
    ref = float(np.percentile(active, 75))
    return 20.0 * math.log10(max(ref, 1e-6))

def calibrate_guide_loudness(mono, inst_path, ffmpeg_bin):
    """
    Calibrate mono guide melody to sit ~21 dB below the instrumental's active RMS
    (so 0 dB is a polite subtle cue, and the default -3 dB sits ~24 dB below — barely audible).
    """
    frame = 4410  # 100ms at 44.1 kHz
    n = len(mono) // frame
    if n < 1:
        return mono
    rms_vals = np.sqrt(np.mean(mono[: n * frame].reshape(n, frame) ** 2, axis=1))
    active = rms_vals[rms_vals > 1e-4]
    if len(active) == 0:
        return mono
    cur_rms_db = 20.0 * math.log10(max(float(np.percentile(active, 75)), 1e-6))

    inst_rms_db = -11.0
    if inst_path and os.path.isfile(inst_path):
        try:
            inst_16k = decode_mono_pcm(inst_path, 16000, ffmpeg_bin)
            inst_rms_db = measure_active_rms_db(inst_16k)
        except Exception:
            inst_rms_db = -11.0

    target_rms_db = max(-35.0, min(-26.0, inst_rms_db - 21.0))
    gain_db = target_rms_db - cur_rms_db
    gain_lin = math.pow(10.0, gain_db / 20.0)
    out = mono * gain_lin

    # Hard peak safety ceiling at -20 dBFS so high octave notes never cut through harshly
    peak = float(np.max(np.abs(out)))
    max_peak = math.pow(10.0, -20.0 / 20.0)
    if peak > max_peak:
        out = out * (max_peak / peak)
    return np.clip(out, -0.95, 0.95).astype(np.float32)

def main():
    vocal_path = sys.argv[1]
    inst_path = sys.argv[2]
    style = sys.argv[3].strip().lower()
    out_flac = sys.argv[4]
    ffmpeg_bin = sys.argv[5]
    result_json = sys.argv[6]

    if style not in ("flute", "synth"):
        style = "flute"

    audio_16k = decode_mono_pcm(vocal_path, 16000, ffmpeg_bin)
    dur_sec = len(audio_16k) / 16000.0

    f0_raw, engine_used = extract_f0_100hz(audio_16k)
    f0_clean, env, onset, hold_age = condition_melody_controls(f0_raw, audio_16k, style)
    mono = synthesize_ddsp_instrument(f0_clean, env, onset, hold_age, dur_sec, style, sr=44100)
    mono = calibrate_guide_loudness(mono, inst_path, ffmpeg_bin)

    os.makedirs(os.path.dirname(os.path.abspath(out_flac)), exist_ok=True)
    # Export 1-channel pure MONO (center) FLAC
    sf.write(out_flac, mono, 44100, format="FLAC", subtype="PCM_16")

    with open(result_json, "w", encoding="utf-8") as f:
        json.dump(
            {
                "filePath": out_flac,
                "fileName": os.path.basename(out_flac),
                "style": style,
                "engineUsed": engine_used,
            },
            f,
        )

if __name__ == "__main__":
    main()
"#;

pub(crate) fn run_generate_melody_guide_core(
    runtime: &CachedRuntime,
    state: &AppState,
    vocal_input_path: &Path,
    instrumental_path: Option<&Path>,
    output_dir: &Path,
    style: &str,
    base_name: &str,
    tracked_pid: Option<&AtomicU32>,
) -> Result<GenerateMelodyGuideResponse, String> {
    let py_path = runtime
        .melody_python
        .clone()
        .or_else(find_melody_python)
        .ok_or_else(|| {
            "Python AI runtime not found. Please run First-Run Studio Setup to enable Melody Guide synthesis."
                .to_string()
        })?;
    let ffmpeg_path = runtime
        .ffmpeg_path
        .clone()
        .or_else(|| find_ffmpeg_binary().map(|(p, _)| p))
        .ok_or_else(|| {
            "FFmpeg was not found on your Mac. Install it via First-Run Setup.".to_string()
        })?;

    let style_clean = if style.trim().eq_ignore_ascii_case("synth") {
        "synth"
    } else {
        "flute"
    };

    let stamp = unique_stamp();
    let temp_dir = env::temp_dir().join(format!("karaocraft_melody_{}", stamp));
    fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Failed to create temp melody directory: {}", e))?;
    let _temp_guard = TempDirGuard(temp_dir.clone());

    fs::create_dir_all(output_dir)
        .map_err(|e| format!("Failed to create melody output directory: {}", e))?;

    let out_flac = output_dir.join(format!("{}_melody_{}.flac", base_name, style_clean));
    let script_path = temp_dir.join("generate_melody.py");
    let result_json_path = temp_dir.join("result.json");
    fs::write(&script_path, MELODY_GUIDE_SCRIPT)
        .map_err(|e| format!("Failed to write melody guide script: {}", e))?;

    let inst_arg = instrumental_path
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let enriched_path = build_enriched_path();
    let mut cmd = Command::new(&py_path);
    cmd.env("PATH", &enriched_path)
        .env("PYTORCH_ENABLE_MPS_FALLBACK", "1")
        .arg(&script_path)
        .arg(vocal_input_path)
        .arg(&inst_arg)
        .arg(style_clean)
        .arg(&out_flac)
        .arg(&ffmpeg_path)
        .arg(&result_json_path);

    let out = spawn_tracked_output(state, &mut cmd, "melody guide generator", tracked_pid)?;

    if !out.status.success() || !result_json_path.is_file() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let tail: String = stderr
            .lines()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(if tail.trim().is_empty() {
            "Melody guide generation failed unexpectedly.".to_string()
        } else {
            format!("Melody guide generation failed:\n{}", tail)
        });
    }

    let raw_json = fs::read_to_string(&result_json_path)
        .map_err(|e| format!("Failed to read melody guide output metadata: {}", e))?;

    let parsed: serde_json::Value = serde_json::from_str(&raw_json)
        .map_err(|e| format!("Failed to parse melody guide output metadata: {}", e))?;

    let file_path = parsed
        .get("filePath")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Melody guide generator did not return a file path.".to_string())?
        .to_string();
    let file_name = parsed
        .get("fileName")
        .and_then(|v| v.as_str())
        .unwrap_or("melody_guide.flac")
        .to_string();
    let engine_used = parsed
        .get("engineUsed")
        .and_then(|v| v.as_str())
        .unwrap_or("ddsp")
        .to_string();

    Ok(GenerateMelodyGuideResponse {
        file_path,
        file_name,
        style: style_clean.to_string(),
        engine_used,
    })
}

#[tauri::command]
async fn generate_melody_guide(
    app: tauri::AppHandle,
    request: GenerateMelodyGuideRequest,
) -> Result<GenerateMelodyGuideResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = get_or_refresh_runtime(&app, false);
        let stamp = unique_stamp();
        let temp_dir = env::temp_dir().join(format!("karaocraft_melody_in_{}", stamp));
        fs::create_dir_all(&temp_dir)
            .map_err(|e| format!("Failed to create temp melody directory: {}", e))?;
        let _temp_guard = TempDirGuard(temp_dir.clone());

        let safe_ext = sanitize_ext(&request.vocal_ext, "flac");

        let mut preferred_out_dir: Option<PathBuf> = None;
        let mut derived_stem: Option<String> = None;

        let vocal_input_path = if let Some(ref direct) = request.vocal_path {
            let p = PathBuf::from(direct.trim());
            if p.is_file() {
                preferred_out_dir = p.parent().map(|d| d.to_path_buf());
                derived_stem = p.file_stem().and_then(|s| s.to_str()).map(|s| s.to_string());
                p
            } else {
                let fallback = temp_dir.join(format!("vocal.{}", safe_ext));
                let bytes = decode_base64(&request.vocal_base64)?;
                fs::write(&fallback, bytes)
                    .map_err(|e| format!("Failed to write temp vocal for melody guide: {}", e))?;
                fallback
            }
        } else {
            let fallback = temp_dir.join(format!("vocal.{}", safe_ext));
            let bytes = decode_base64(&request.vocal_base64)?;
            fs::write(&fallback, bytes)
                .map_err(|e| format!("Failed to write temp vocal for melody guide: {}", e))?;
            fallback
        };

        // Prefer saving right next to the instrumental (e.g. inside "<Song> Stems/") if available
        if let Some(ref inst_p) = request.instrumental_path {
            let p = PathBuf::from(inst_p.trim());
            if let Some(parent) = p.parent() {
                if parent.is_dir() {
                    preferred_out_dir = Some(parent.to_path_buf());
                }
            }
        }

        let clean_stem = derived_stem
            .map(|s| {
                let lower = s.to_lowercase();
                for suffix in ["_vocals", "-vocals", " (vocals)", " [vocals]", " vocals"] {
                    if lower.ends_with(suffix) && s.len() > suffix.len() {
                        let cut = s.len() - suffix.len();
                        if s.is_char_boundary(cut) {
                            return s[..cut].to_string();
                        }
                    }
                }
                s
            })
            .or_else(|| request.song_title.clone().filter(|s| !s.trim().is_empty()))
            .unwrap_or_else(|| format!("KaraoCraft_Song_{}", stamp));
        let base_name = sanitize_filename(&clean_stem);

        let out_dir = preferred_out_dir.unwrap_or_else(|| app_runtime_dir().join("melody"));
        let inst_path = request
            .instrumental_path
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);

        let state = app.state::<AppState>();
        run_generate_melody_guide_core(
            &runtime,
            &state,
            &vocal_input_path,
            inst_path.as_deref(),
            &out_dir,
            &request.style,
            &base_name,
            None,
        )
    })
    .await
    .map_err(|e| format!("Melody guide task panicked: {}", e))?
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn prune_mms_cache(cache_dir: &Path, max_entries: usize) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut pt_files: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
        if ext == "tmp" {
            let _ = fs::remove_file(&p);
            continue;
        }
        if ext == "pt" {
            let mtime = fs::metadata(&p)
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            pt_files.push((mtime, p));
        }
    }
    if pt_files.len() <= max_entries {
        return;
    }
    pt_files.sort_by_key(|(t, _)| *t);
    for (_, path) in pt_files.iter().take(pt_files.len() - max_entries) {
        let _ = fs::remove_file(path);
    }
}

pub(crate) fn run_align_lyrics_mms_core(
    runtime: &CachedRuntime,
    state: &AppState,
    resolved_audio_path: &Path,
    lyric_words: &[String],
    tracked_pid: Option<&AtomicU32>,
) -> Result<MmsAlignmentResponse, String> {
    if lyric_words.is_empty() {
        return Ok(MmsAlignmentResponse {
            available: false,
            engine: None,
            words: Vec::new(),
        });
    }

    let Some(py_path) = runtime.mms_python.clone().or_else(find_mms_python) else {
        return Ok(MmsAlignmentResponse {
            available: false,
            engine: None,
            words: Vec::new(),
        });
    };
    let Some(ffmpeg_path) = runtime
        .ffmpeg_path
        .clone()
        .or_else(|| find_ffmpeg_binary().map(|(p, _)| p))
    else {
        return Ok(MmsAlignmentResponse {
            available: false,
            engine: None,
            words: Vec::new(),
        });
    };

    let bytes = fs::read(resolved_audio_path)
        .map_err(|e| format!("Failed to read vocal file for alignment: {}", e))?;
    let audio_hash = fnv1a_64(&bytes);

    let stamp = unique_stamp();
    let work_dir = env::temp_dir().join(format!("karaocraft_mms_{}", stamp));
    fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Failed to create temp directory: {}", e))?;
    let _temp_guard = TempDirGuard(work_dir.clone());

    let cache_dir = env::temp_dir().join("karaocraft_mms_cache");
    let _ = fs::create_dir_all(&cache_dir);
    prune_mms_cache(&cache_dir, 5);
    let cache_path = cache_dir.join(format!("{:016x}.pt", audio_hash));

    let enriched_path = build_enriched_path();
    let script_path = work_dir.join("align_mms.py");
    let words_in_path = work_dir.join("words_in.json");
    let words_out_path = work_dir.join("words_out.json");

    if fs::write(&script_path, MMS_ALIGNER_SCRIPT).is_ok()
        && serde_json::to_string(lyric_words)
            .ok()
            .and_then(|s| fs::write(&words_in_path, s).ok())
            .is_some()
    {
        let mut cmd = Command::new(&py_path);
        cmd.env("PATH", &enriched_path)
            .env("PYTORCH_ENABLE_MPS_FALLBACK", "1")
            .arg(&script_path)
            .arg(resolved_audio_path)
            .arg(&words_in_path)
            .arg(&words_out_path)
            .arg(&ffmpeg_path)
            .arg(&cache_path);

        if let Ok(out) = spawn_tracked_output(state, &mut cmd, "MMS_FA aligner", tracked_pid) {
            if out.status.success() && words_out_path.is_file() {
                if let Ok(raw_json) = fs::read_to_string(&words_out_path) {
                    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw_json) {
                        if let Some(arr) = parsed.as_array() {
                            let mut mms_words = Vec::with_capacity(arr.len());
                            for item in arr {
                                let text = item
                                    .get("word")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let start = item
                                    .get("start")
                                    .and_then(|v| v.as_f64())
                                    .filter(|v| v.is_finite())
                                    .unwrap_or(0.0);
                                let end = item
                                    .get("end")
                                    .and_then(|v| v.as_f64())
                                    .filter(|v| v.is_finite())
                                    .unwrap_or(start + 0.08);
                                mms_words.push(AlignedWord {
                                    word: text,
                                    start,
                                    end,
                                });
                            }
                            if !mms_words.is_empty() {
                                return Ok(MmsAlignmentResponse {
                                    available: true,
                                    engine: Some("mms_fa".to_string()),
                                    words: mms_words,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(MmsAlignmentResponse {
        available: false,
        engine: None,
        words: Vec::new(),
    })
}

#[tauri::command]
async fn align_lyrics_mms(
    app: tauri::AppHandle,
    audio_path: Option<String>,
    audio_base64: Option<String>,
    audio_ext: String,
    lyric_words: Vec<String>,
) -> Result<MmsAlignmentResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if lyric_words.is_empty() {
            return Ok(MmsAlignmentResponse {
                available: false,
                engine: None,
                words: Vec::new(),
            });
        }

        let runtime = get_or_refresh_runtime(&app, false);
        let stamp = unique_stamp();
        let work_dir = env::temp_dir().join(format!("karaocraft_mms_in_{}", stamp));
        fs::create_dir_all(&work_dir)
            .map_err(|e| format!("Failed to create temp directory: {}", e))?;
        let _temp_guard = TempDirGuard(work_dir.clone());

        let safe_ext = sanitize_ext(&audio_ext, "mp3");

        let resolved_audio_path = if let Some(ref direct) = audio_path {
            let p = PathBuf::from(direct.trim());
            if p.is_file() && has_allowed_extension(&p, ALLOWED_AUDIO_EXTS) {
                p
            } else if let Some(ref b64) = audio_base64 {
                if b64.trim().is_empty() {
                    return Err("No vocal audio provided for alignment.".to_string());
                }
                let audio_bytes = decode_base64(b64)?;
                let tmp_audio = work_dir.join(format!("vocal.{}", safe_ext));
                fs::write(&tmp_audio, &audio_bytes)
                    .map_err(|e| format!("Failed to write temp audio file: {}", e))?;
                tmp_audio
            } else {
                return Err("Vocal audio file not found on disk for alignment.".to_string());
            }
        } else if let Some(ref b64) = audio_base64 {
            if b64.trim().is_empty() {
                return Err("No vocal audio provided for alignment.".to_string());
            }
            let audio_bytes = decode_base64(b64)?;
            let tmp_audio = work_dir.join(format!("vocal.{}", safe_ext));
            fs::write(&tmp_audio, &audio_bytes)
                .map_err(|e| format!("Failed to write temp audio file: {}", e))?;
            tmp_audio
        } else {
            return Err("No vocal audio provided for alignment.".to_string());
        };

        let state = app.state::<AppState>();
        run_align_lyrics_mms_core(&runtime, &state, &resolved_audio_path, &lyric_words, None)
    })
    .await
    .map_err(|e| format!("MMS_FA alignment task panicked: {}", e))?
}

fn safe_clamp_f64(val: Option<f64>, default: f64, lo: f64, hi: f64) -> f64 {
    match val {
        Some(x) if x.is_finite() => x.clamp(lo, hi),
        _ => default,
    }
}

fn is_encoder_fallback_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("videotoolbox")
        || lower.contains("vtcompression")
        || lower.contains("unknown encoder")
        || lower.contains("encoder")
        || lower.contains("hardware")
        || lower.contains("error while opening encoder")
}

pub(crate) struct RenderCoreParams {
    pub ass_content: String,
    pub audio_path: PathBuf,
    pub audio_gain_db: Option<f64>,
    pub backing_vocal_path: Option<PathBuf>,
    pub backing_vocal_gain_db: Option<f64>,
    pub melody_guide_path: Option<PathBuf>,
    pub melody_guide_gain_db: Option<f64>,
    pub bg_color: String,
    pub bg_image_path: Option<PathBuf>,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
}

pub(crate) fn run_render_mp4_core<F>(
    runtime: &CachedRuntime,
    state: &AppState,
    params: RenderCoreParams,
    output_path: &Path,
    tracked_pid: Option<&AtomicU32>,
    mut on_progress: F,
) -> Result<RenderMp4Response, String>
where
    F: FnMut(&str, u8, &str),
{
    let (ffmpeg_path, has_libass) = match runtime.ffmpeg_path.as_ref() {
        Some(p) if runtime.caps.libass_available && p.is_file() => (p.clone(), true),
        _ => find_ffmpeg_binary().ok_or_else(|| {
            "FFmpeg with libass support was not found on your Mac. Install it via `brew install ffmpeg-full` or run First-Run Studio Setup."
                .to_string()
        })?,
    };
    if !has_libass {
        return Err(format!(
            "Your installed FFmpeg ({}) was built without libass subtitle support (Homebrew's default `ffmpeg` formula no longer includes `libass`).\n\nFix it by installing `ffmpeg-full`:\n  brew install ffmpeg-full\n\nOr re-run First-Run Studio Setup to install a compatible FFmpeg automatically.",
            ffmpeg_path.display()
        ));
    }

    if params.width < 160 || params.width > 7680 || params.height < 160 || params.height > 7680 {
        return Err(format!(
            "Invalid video dimensions ({}x{}). Expected 160..=7680.",
            params.width, params.height
        ));
    }
    let render_w = params.width & !1;
    let render_h = params.height & !1;

    if !params.duration_sec.is_finite() || params.duration_sec <= 0.0 {
        return Err("Invalid song duration for video render.".to_string());
    }
    let duration = params.duration_sec.max(1.0);
    let duration_str = format!("{:.3}", duration);
    on_progress("preparing", 2, "Preparing video...");

    let stamp = unique_stamp();
    let work_dir = env::temp_dir().join(format!("karaocraft_render_core_{}", stamp));
    fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Failed to create render directory: {}", e))?;
    let _temp_guard = TempDirGuard(work_dir.clone());

    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create render output directory: {}", e))?;
    }

    let ass_path = work_dir.join("karaoke.ass");
    fs::write(&ass_path, params.ass_content.as_bytes())
        .map_err(|e| format!("Failed to write ASS subtitles: {}", e))?;

    let audio_gain_db = safe_clamp_f64(params.audio_gain_db, 0.0, -12.0, 6.0);
    let backing_gain_db = safe_clamp_f64(params.backing_vocal_gain_db, 0.0, -12.0, 6.0);
    let melody_gain_db = safe_clamp_f64(params.melody_guide_gain_db, -3.0, -9.0, 3.0);
    let has_extra_tracks =
        params.backing_vocal_path.is_some() || params.melody_guide_path.is_some();
    let enable_limiter = has_extra_tracks
        || audio_gain_db >= 3.0
        || (params.backing_vocal_path.is_some() && backing_gain_db >= 3.0)
        || (params.melody_guide_path.is_some() && melody_gain_db >= 3.0);

    let hex_clean = params.bg_color.trim().trim_start_matches('#');
    let safe_hex = if hex_clean.len() == 6 && hex_clean.chars().all(|c| c.is_ascii_hexdigit()) {
        hex_clean.to_string()
    } else {
        "000000".to_string()
    };

    let color_src = format!(
        "color=c=0x{}:s={}x{}:r=30:d={:.3}",
        safe_hex, render_w, render_h, duration
    );

    let raw_bg_source: Option<PathBuf> = if let Some(ref p) = params.bg_image_path {
        if p.is_file() {
            let ext = p
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if matches!(ext.as_str(), "heic" | "heif" | "tif" | "tiff") {
                let conv_png = work_dir.join("bg_converted.png");
                let sips_ok = Command::new("sips")
                    .args(["-s", "format", "png"])
                    .arg(p)
                    .arg("--out")
                    .arg(&conv_png)
                    .output()
                    .map(|o| o.status.success())
                    .unwrap_or(false);
                if sips_ok && conv_png.is_file() {
                    Some(conv_png)
                } else {
                    Some(p.clone())
                }
            } else {
                Some(p.clone())
            }
        } else {
            None
        }
    } else {
        None
    };

    let mut prepared_bg_path: Option<PathBuf> = None;
    if let Some(ref raw_bg_path) = raw_bg_source {
        on_progress("preparing", 5, "Preparing video...");
        let prep_path = work_dir.join("bg_prepared.png");
        let base_color_1s = format!(
            "color=c=0x{}:s={}x{}:r=1:d=1",
            safe_hex, render_w, render_h
        );
        let fc = format!(
            "[1:v]scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},setsar=1[fg];[0:v][fg]overlay=0:0:shortest=1",
            render_w, render_h, render_w, render_h
        );
        let prep_out = Command::new(&ffmpeg_path)
            .current_dir(&work_dir)
            .args(["-y", "-f", "lavfi", "-i", &base_color_1s, "-i"])
            .arg(raw_bg_path)
            .args(["-filter_complex", &fc, "-frames:v", "1"])
            .arg(&prep_path)
            .output()
            .map_err(|e| format!("Failed to prepare background image with FFmpeg: {}", e))?;
        if !prep_out.status.success() || !prep_path.is_file() {
            let err_tail = String::from_utf8_lossy(&prep_out.stderr)
                .lines()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            return Err(format!("Failed to prepare background image: {}", err_tail));
        }
        prepared_bg_path = Some(prep_path);
    }

    let vf_arg = "ass=karaoke.ass";
    let bitrate = if render_h >= 1080 { "8M" } else { "4M" };

    let build_render_cmd = |video_codec_args: &[&str]| -> Command {
        let mut cmd = Command::new(&ffmpeg_path);
        cmd.current_dir(&work_dir)
            .arg("-y")
            .args(["-nostats", "-progress", "pipe:1"]);
        if let Some(ref bg_img) = prepared_bg_path {
            cmd.args(["-loop", "1", "-framerate", "30", "-t", &duration_str, "-i"])
                .arg(bg_img);
        } else {
            cmd.args(["-f", "lavfi", "-i", &color_src]);
        }
        cmd.arg("-i").arg(&params.audio_path);

        let mut extra_tracks: Vec<(&PathBuf, f64)> = Vec::new();
        if let Some(ref bv_path) = params.backing_vocal_path {
            extra_tracks.push((bv_path, backing_gain_db));
        }
        if let Some(ref mg_path) = params.melody_guide_path {
            extra_tracks.push((mg_path, melody_gain_db));
        }

        if !extra_tracks.is_empty() {
            for (track_path, _) in &extra_tracks {
                cmd.arg("-i").arg(track_path);
            }
            let limiter_suffix = if enable_limiter {
                ",alimiter=limit=0.95:attack=5:release=50"
            } else {
                ""
            };
            let mut fc_parts: Vec<String> = vec![
                format!("[0:v]{}[vout]", vf_arg),
                format!("[1:a]volume={:.2}dB[a1]", audio_gain_db),
            ];
            let mut mix_labels = String::from("[a1]");
            for (idx, (_, gain_db)) in extra_tracks.iter().enumerate() {
                let input_num = idx + 2;
                let label = format!("a{}", input_num);
                fc_parts.push(format!("[{}:a]volume={:.2}dB[{}]", input_num, gain_db, label));
                mix_labels.push_str(&format!("[{}]", label));
            }
            let total_inputs = 1 + extra_tracks.len();
            fc_parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0{}[aout]",
                mix_labels, total_inputs, limiter_suffix
            ));
            let fc = fc_parts.join(";");
            cmd.args(["-filter_complex", &fc, "-map", "[vout]", "-map", "[aout]"]);
        } else {
            cmd.args(["-vf", vf_arg]);
            if audio_gain_db.abs() > 0.01 {
                let af = if enable_limiter {
                    format!(
                        "volume={:.2}dB,alimiter=limit=0.95:attack=5:release=50",
                        audio_gain_db
                    )
                } else {
                    format!("volume={:.2}dB", audio_gain_db)
                };
                cmd.args(["-af", &af]);
            }
        }

        cmd.args(video_codec_args)
            .args([
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "256k",
                "-shortest",
                "-movflags",
                "+faststart",
            ])
            .arg(output_path);
        cmd
    };

    let format_tail = |stderr_bytes: &[u8]| -> String {
        let stderr = String::from_utf8_lossy(stderr_bytes);
        stderr
            .lines()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n")
    };

    // Attempt 1: Apple Silicon Hardware Encoder (h264_videotoolbox)
    on_progress("rendering", 8, "Rendering video...");
    let mut hw_cmd = build_render_cmd(&["-c:v", "h264_videotoolbox", "-b:v", bitrate]);
    let hw_run = run_ffmpeg_with_progress(
        state,
        &mut hw_cmd,
        duration,
        "video render",
        tracked_pid,
        &mut on_progress,
    );

    if let Ok((status, stderr_bytes)) = hw_run {
        if status.success() && output_path.is_file() {
            on_progress("done", 100, "Video rendered!");
            return Ok(RenderMp4Response {
                output_path: output_path.to_string_lossy().to_string(),
                encoder_used: "Apple VideoToolbox (Hardware H.264)".to_string(),
            });
        }
        let hw_tail = format_tail(&stderr_bytes);
        if !is_encoder_fallback_error(&hw_tail) {
            return Err(format!("Video render failed:\n{}", hw_tail));
        }
    }

    // Attempt 2: Software libx264 fallback
    on_progress("rendering", 8, "Rendering video...");
    let mut sw_cmd = build_render_cmd(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]);
    let (sw_status, sw_stderr) = run_ffmpeg_with_progress(
        state,
        &mut sw_cmd,
        duration,
        "video render",
        tracked_pid,
        &mut on_progress,
    )?;

    if !sw_status.success() {
        let tail = format_tail(&sw_stderr);
        return Err(format!("Video render failed:\n{}", tail));
    }

    on_progress("done", 100, "Video rendered!");
    Ok(RenderMp4Response {
        output_path: output_path.to_string_lossy().to_string(),
        encoder_used: "libx264 (Software H.264)".to_string(),
    })
}

#[tauri::command]
async fn render_karaoke_mp4(
    app: tauri::AppHandle,
    request: RenderMp4Request,
) -> Result<RenderMp4Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut runtime = get_or_refresh_runtime(&app, false);
        if runtime.ffmpeg_path.is_none() || !runtime.caps.libass_available {
            runtime = get_or_refresh_runtime(&app, true);
        }
        let stamp = unique_stamp();
        let work_dir = env::temp_dir().join(format!("karaocraft_render_{}", stamp));
        fs::create_dir_all(&work_dir)
            .map_err(|e| format!("Failed to create render directory: {}", e))?;
        let _temp_guard = TempDirGuard(work_dir.clone());

        let safe_ext = sanitize_ext(&request.audio_ext, "mp3");

        let audio_path = if let Some(ref direct_path) = request.audio_path {
            let p = PathBuf::from(direct_path.trim());
            if p.is_file() {
                p
            } else {
                let fallback = work_dir.join(format!("input.{}", safe_ext));
                let audio_bytes = decode_base64(&request.audio_base64)?;
                fs::write(&fallback, audio_bytes)
                    .map_err(|e| format!("Failed to write audio stream: {}", e))?;
                fallback
            }
        } else {
            let fallback = work_dir.join(format!("input.{}", safe_ext));
            let audio_bytes = decode_base64(&request.audio_base64)?;
            fs::write(&fallback, audio_bytes)
                .map_err(|e| format!("Failed to write audio stream: {}", e))?;
            fallback
        };

        let mut backing_vocal_path: Option<PathBuf> = None;
        if let Some(ref bv_direct) = request.backing_vocal_path {
            let p = PathBuf::from(bv_direct.trim());
            if p.is_file() {
                backing_vocal_path = Some(p);
            }
        }
        if backing_vocal_path.is_none() {
            if let Some(ref bv_b64) = request.backing_vocal_base64 {
                if !bv_b64.trim().is_empty() {
                    let bv_bytes = decode_base64(bv_b64)?;
                    let safe_bv_ext = sanitize_ext(
                        request.backing_vocal_ext.as_deref().unwrap_or("flac"),
                        "flac",
                    );
                    let bv_file = work_dir.join(format!("backing.{}", safe_bv_ext));
                    fs::write(&bv_file, bv_bytes)
                        .map_err(|e| format!("Failed to write backing vocal stream: {}", e))?;
                    backing_vocal_path = Some(bv_file);
                }
            }
        }

        let mut melody_guide_path: Option<PathBuf> = None;
        if let Some(ref mg_direct) = request.melody_guide_path {
            let p = PathBuf::from(mg_direct.trim());
            if p.is_file() {
                melody_guide_path = Some(p);
            }
        }
        if melody_guide_path.is_none() {
            if let Some(ref mg_b64) = request.melody_guide_base64 {
                if !mg_b64.trim().is_empty() {
                    let mg_bytes = decode_base64(mg_b64)?;
                    let safe_mg_ext = sanitize_ext(
                        request.melody_guide_ext.as_deref().unwrap_or("flac"),
                        "flac",
                    );
                    let mg_file = work_dir.join(format!("melody_guide.{}", safe_mg_ext));
                    fs::write(&mg_file, mg_bytes)
                        .map_err(|e| format!("Failed to write melody guide stream: {}", e))?;
                    melody_guide_path = Some(mg_file);
                }
            }
        }

        let raw_bg_input = if let Some(ref direct_bg) = request.bg_image_path {
            let p = PathBuf::from(direct_bg.trim());
            if p.is_file() {
                Some(p)
            } else {
                None
            }
        } else {
            None
        }
        .or_else(|| {
            request.bg_image_base64.as_ref().and_then(|bg_b64| {
                if bg_b64.trim().is_empty() {
                    return None;
                }
                let bg_bytes = decode_base64(bg_b64).ok()?;
                let safe_img_ext =
                    sanitize_ext(request.bg_image_ext.as_deref().unwrap_or("png"), "png");
                let raw_bg_path = work_dir.join(format!("bg_raw.{}", safe_img_ext));
                fs::write(&raw_bg_path, bg_bytes).ok()?;
                Some(raw_bg_path)
            })
        });

        let home_dir = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        let downloads_dir = PathBuf::from(&home_dir).join("Downloads");
        let target_dir = if downloads_dir.is_dir() {
            downloads_dir
        } else {
            PathBuf::from(&home_dir)
        };

        let base_name = sanitize_filename(&request.output_filename);
        let final_name = if base_name.to_lowercase().ends_with(".mp4") {
            base_name
        } else {
            format!("{}.mp4", base_name)
        };
        let output_path = target_dir.join(final_name);

        let state = app.state::<AppState>();
        run_render_mp4_core(
            &runtime,
            &state,
            RenderCoreParams {
                ass_content: request.ass_content,
                audio_path,
                audio_gain_db: request.audio_gain_db,
                backing_vocal_path,
                backing_vocal_gain_db: request.backing_vocal_gain_db,
                melody_guide_path,
                melody_guide_gain_db: request.melody_guide_gain_db,
                bg_color: request.bg_color,
                bg_image_path: raw_bg_input,
                width: request.width,
                height: request.height,
                duration_sec: request.duration_sec,
            },
            &output_path,
            None,
            |stage, percent, message| {
                emit_render_progress(&app, stage, percent, message);
            },
        )
    })
    .await
    .map_err(|e| format!("Render task panicked: {}", e))?
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("File no longer exists at path.".to_string());
    }
    Command::new("open")
        .arg("-R")
        .arg(&target)
        .spawn()
        .map_err(|e| format!("Failed to reveal file in Finder: {}", e))?;
    Ok(())
}

fn find_audio_path_on_disk(file_name: &str, file_size: Option<u64>) -> Option<PathBuf> {
    let trimmed = file_name.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
    {
        return None;
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(home) = env::var("HOME") {
        let home_pb = PathBuf::from(&home);
        for sub in ["Downloads", "Music", "Pictures", "Desktop", "Documents"] {
            let p = home_pb.join(sub).join(trimmed);
            if p.is_file() {
                candidates.push(p);
            }
        }
    }

    let escaped = trimmed.replace('\\', "\\\\").replace('\'', "\\'");
    let query = format!("kMDItemFSName == '{}'", escaped);
    if let Ok(out) = Command::new("mdfind").arg(&query).output() {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            for line in stdout.lines() {
                let p = PathBuf::from(line.trim());
                if p.is_file() && !candidates.contains(&p) {
                    candidates.push(p);
                }
            }
        }
    }

    if let Some(target_size) = file_size {
        for c in &candidates {
            if let Ok(meta) = fs::metadata(c) {
                if meta.len() == target_size {
                    return Some(c.clone());
                }
            }
        }
        return None;
    }

    candidates.into_iter().next()
}

fn resolve_asset_path(
    file_path: Option<&str>,
    file_name: Option<&str>,
    project_dir: Option<&str>,
    allowed_exts: &[&str],
) -> Option<PathBuf> {
    let valid_candidate = |p: PathBuf| -> Option<PathBuf> {
        if p.is_file() && has_allowed_extension(&p, allowed_exts) {
            Some(p)
        } else {
            None
        }
    };

    if let (Some(pdir), Some(fp)) = (project_dir, file_path) {
        let pdir_trimmed = pdir.trim();
        let fp_trimmed = fp.trim();
        if !pdir_trimmed.is_empty() && !fp_trimmed.is_empty() {
            let rel_candidate = fp_trimmed.strip_prefix("./").unwrap_or(fp_trimmed);
            let rel_path = Path::new(rel_candidate);
            if !rel_path.is_absolute()
                && !rel_candidate.contains("..")
            {
                if let Some(found) = valid_candidate(Path::new(pdir_trimmed).join(rel_path)) {
                    return Some(found);
                }
            }
        }
    }

    if let (Some(pdir), Some(fnm)) = (project_dir, file_name) {
        let pdir_trimmed = pdir.trim();
        let fnm_trimmed = fnm.trim();
        if !pdir_trimmed.is_empty()
            && !fnm_trimmed.is_empty()
            && !fnm_trimmed.contains("..")
            && !fnm_trimmed.contains('/')
            && !fnm_trimmed.contains('\\')
        {
            if let Some(found) = valid_candidate(Path::new(pdir_trimmed).join(fnm_trimmed)) {
                return Some(found);
            }
        }
    }

    if let Some(fp) = file_path {
        let trimmed = fp.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_absolute() {
                if let Some(found) = valid_candidate(p) {
                    return Some(found);
                }
            }
        }
    }

    if let Some(fnm) = file_name {
        if let Some(found) = find_audio_path_on_disk(fnm, None).and_then(valid_candidate) {
            return Some(found);
        }
    }

    if let Some(fp) = file_path {
        if let Some(base) = Path::new(fp.trim()).file_name().and_then(|s| s.to_str()) {
            if let Some(found) = find_audio_path_on_disk(base, None).and_then(valid_candidate) {
                return Some(found);
            }
        }
    }

    None
}

pub(crate) fn infer_audio_mime(path: &Path) -> String {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "wav" => "audio/wav".to_string(),
        "mp3" => "audio/mpeg".to_string(),
        "m4a" | "aac" => "audio/mp4".to_string(),
        "flac" => "audio/flac".to_string(),
        "ogg" | "opus" => "audio/ogg".to_string(),
        "mp4" => "video/mp4".to_string(),
        "webm" => "audio/webm".to_string(),
        _ => "audio/mpeg".to_string(),
    }
}

pub(crate) fn infer_image_mime(path: &Path) -> String {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "png" | "heic" | "heif" | "tif" | "tiff" => "image/png".to_string(),
        "jpg" | "jpeg" => "image/jpeg".to_string(),
        "webp" => "image/webp".to_string(),
        "gif" => "image/gif".to_string(),
        "bmp" => "image/bmp".to_string(),
        _ => "image/png".to_string(),
    }
}

fn read_image_bytes_for_webview(target_path: &Path) -> Result<Vec<u8>, String> {
    let ext = target_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if matches!(ext.as_str(), "heic" | "heif" | "tif" | "tiff") {
        let tmp_dir = env::temp_dir().join(format!("karaocraft_img_{}", unique_stamp()));
        fs::create_dir_all(&tmp_dir)
            .map_err(|e| format!("Failed to create temp image dir: {}", e))?;
        let _guard = TempDirGuard(tmp_dir.clone());
        let tmp_png = tmp_dir.join("converted.png");
        let sips_ok = Command::new("sips")
            .args(["-s", "format", "png"])
            .arg(target_path)
            .arg("--out")
            .arg(&tmp_png)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if sips_ok && tmp_png.is_file() {
            if let Ok(png_bytes) = fs::read(&tmp_png) {
                return Ok(png_bytes);
            }
        }
    }

    fs::read(target_path).map_err(|e| {
        format!(
            "Could not read image file '{}': {}",
            target_path.display(),
            e
        )
    })
}

fn meta_from_audio_path(target_path: &Path) -> LocalFileMeta {
    let name = target_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("audio.wav")
        .to_string();
    LocalFileMeta {
        file_path: target_path.to_string_lossy().to_string(),
        file_name: name,
        mime_type: infer_audio_mime(target_path),
    }
}

fn meta_from_image_path(target_path: &Path) -> LocalFileMeta {
    let name = target_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("background.png")
        .to_string();
    LocalFileMeta {
        file_path: target_path.to_string_lossy().to_string(),
        file_name: name,
        mime_type: infer_image_mime(target_path),
    }
}

#[tauri::command]
async fn resolve_local_audio_path(
    file_name: String,
    file_size: Option<u64>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(find_audio_path_on_disk(&file_name, file_size)
            .filter(|p| {
                has_allowed_extension(p, ALLOWED_AUDIO_EXTS)
                    || has_allowed_extension(p, ALLOWED_IMAGE_EXTS)
            })
            .map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Resolve audio path task panicked: {}", e))?
}

#[tauri::command]
async fn read_local_binary_file(
    file_path: String,
    kind: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(file_path.trim());
        if !p.is_file() {
            return Err(format!("File not found: {}", file_path));
        }
        let allowed = match kind.trim().to_ascii_lowercase().as_str() {
            "image" => ALLOWED_IMAGE_EXTS,
            _ => ALLOWED_AUDIO_EXTS,
        };
        if !has_allowed_extension(&p, allowed) {
            return Err(format!("Unsupported {} file extension.", kind));
        }
        let bytes = if kind.trim().eq_ignore_ascii_case("image") {
            read_image_bytes_for_webview(&p)?
        } else {
            fs::read(&p).map_err(|e| format!("Could not read file '{}': {}", p.display(), e))?
        };
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| format!("Read binary file task panicked: {}", e))?
}

#[tauri::command]
async fn read_local_image_file(
    file_path: Option<String>,
    file_name: Option<String>,
    project_dir: Option<String>,
) -> Result<LocalFileMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target_path = resolve_asset_path(
            file_path.as_deref(),
            file_name.as_deref(),
            project_dir.as_deref(),
            ALLOWED_IMAGE_EXTS,
        )
        .ok_or_else(|| {
            let label = file_path
                .or(file_name)
                .unwrap_or_else(|| "image file".to_string());
            format!("Background image file not found at: {}", label)
        })?;

        Ok(meta_from_image_path(&target_path))
    })
    .await
    .map_err(|e| format!("Read image task panicked: {}", e))?
}

#[tauri::command]
async fn open_image_dialog(
    app: tauri::AppHandle,
    prompt: Option<String>,
    initial_dir: Option<String>,
) -> Result<Option<LocalFileMeta>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let default_pictures = env::var("HOME")
            .ok()
            .map(|h| PathBuf::from(h).join("Pictures").to_string_lossy().to_string());
        let start_dir = resolve_dialog_dir(initial_dir.as_deref(), default_pictures.as_deref());
        let title = prompt.unwrap_or_else(|| "Select Background Image".to_string());

        let picked = app
            .dialog()
            .file()
            .set_title(&title)
            .set_directory(&start_dir)
            .add_filter("Image Files", ALLOWED_IMAGE_EXTS)
            .blocking_pick_file();

        let Some(fp) = picked else {
            return Ok(None);
        };
        let target_path = safe_path_from_dialog(fp)?;
        if !target_path.is_file() || !has_allowed_extension(&target_path, ALLOWED_IMAGE_EXTS) {
            return Err("Please select a supported image file.".to_string());
        }
        Ok(Some(meta_from_image_path(&target_path)))
    })
    .await
    .map_err(|e| format!("Open image dialog task panicked: {}", e))?
}

#[tauri::command]
async fn read_local_audio_file(
    file_path: Option<String>,
    file_name: Option<String>,
    project_dir: Option<String>,
) -> Result<LocalFileMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target_path = resolve_asset_path(
            file_path.as_deref(),
            file_name.as_deref(),
            project_dir.as_deref(),
            ALLOWED_AUDIO_EXTS,
        )
        .ok_or_else(|| {
            let label = file_path
                .or(file_name)
                .unwrap_or_else(|| "audio file".to_string());
            format!("Audio file not found at: {}", label)
        })?;

        Ok(meta_from_audio_path(&target_path))
    })
    .await
    .map_err(|e| format!("Read audio task panicked: {}", e))?
}

#[tauri::command]
async fn find_sibling_backing_vocal(
    instrumental_path: String,
) -> Result<Option<LocalFileMeta>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let inst = PathBuf::from(instrumental_path.trim());
        let Some(parent) = inst.parent() else {
            return Ok(None);
        };
        if !parent.is_dir() {
            return Ok(None);
        }
        let Some(inst_stem) = inst.file_stem().and_then(|s| s.to_str()) else {
            return Ok(None);
        };
        let inst_ext_lower = inst
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();

        let inst_stem_lower = inst_stem.to_lowercase();
        let inst_suffixes = [
            "_instrumental",
            "-instrumental",
            " (instrumental)",
            " [instrumental]",
            " instrumental",
        ];
        let mut base_name: Option<String> = None;
        for suffix in inst_suffixes {
            if inst_stem_lower.ends_with(suffix) && inst_stem.len() > suffix.len() {
                let cut = inst_stem.len() - suffix.len();
                if inst_stem.is_char_boundary(cut) {
                    base_name = Some(inst_stem[..cut].to_string());
                    break;
                }
            }
        }
        let Some(base) = base_name else {
            return Ok(None);
        };

        let base_lower = base.to_lowercase();
        let backing_suffixes = [
            "_vocals_backing",
            "_backing_vocals",
            "_backing",
            " (backing vocals)",
            " [backing vocals]",
            " (backing)",
            "-vocals-backing",
            "-backing-vocals",
        ];
        let audio_exts = ["flac", "wav", "mp3", "m4a", "aac", "ogg", "opus"];

        let Ok(entries) = fs::read_dir(parent) else {
            return Ok(None);
        };

        let mut best_match: Option<(usize, bool, PathBuf)> = None;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || path == inst {
                continue;
            }
            let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
                continue;
            };
            let ext_lower = ext.to_lowercase();
            if !audio_exts.contains(&ext_lower.as_str()) {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let stem_lower = stem.to_lowercase();
            if !stem_lower.starts_with(&base_lower) {
                continue;
            }
            let remainder = &stem_lower[base_lower.len()..];
            if let Some(priority) = backing_suffixes.iter().position(|s| *s == remainder) {
                let same_ext = !inst_ext_lower.is_empty() && ext_lower == inst_ext_lower;
                let replace = match &best_match {
                    None => true,
                    Some((best_prio, best_same_ext, _)) => {
                        priority < *best_prio || (priority == *best_prio && same_ext && !*best_same_ext)
                    }
                };
                if replace {
                    best_match = Some((priority, same_ext, path));
                }
            }
        }

        let Some((_, _, target_path)) = best_match else {
            return Ok(None);
        };

        Ok(Some(meta_from_audio_path(&target_path)))
    })
    .await
    .map_err(|e| format!("Find sibling backing vocal task panicked: {}", e))?
}

fn resolve_dialog_dir(primary: Option<&str>, fallback: Option<&str>) -> PathBuf {
    for candidate in [primary, fallback].into_iter().flatten() {
        let trimmed = candidate.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = Path::new(trimmed);
        if p.is_dir() {
            return p.to_path_buf();
        }
        if let Some(parent) = p.parent() {
            if parent.is_dir() {
                return parent.to_path_buf();
            }
        }
    }
    env::var("HOME")
        .ok()
        .map(|h| PathBuf::from(h).join("Downloads"))
        .filter(|d| d.is_dir())
        .unwrap_or_else(|| PathBuf::from("/tmp"))
}

#[tauri::command]
async fn open_audio_dialog(
    app: tauri::AppHandle,
    prompt: Option<String>,
    initial_dir: Option<String>,
) -> Result<Option<LocalFileMeta>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let start_dir = resolve_dialog_dir(initial_dir.as_deref(), None);
        let title = prompt.unwrap_or_else(|| "Select Audio File".to_string());

        let picked = app
            .dialog()
            .file()
            .set_title(&title)
            .set_directory(&start_dir)
            .add_filter("Audio & Video Files", ALLOWED_AUDIO_EXTS)
            .blocking_pick_file();

        let Some(fp) = picked else {
            return Ok(None);
        };
        let target_path = safe_path_from_dialog(fp)?;
        if !target_path.is_file() || !has_allowed_extension(&target_path, ALLOWED_AUDIO_EXTS) {
            return Err("Please select a supported audio file.".to_string());
        }
        Ok(Some(meta_from_audio_path(&target_path)))
    })
    .await
    .map_err(|e| format!("Open audio dialog task panicked: {}", e))?
}

fn open_project_from_local_path(target_path: &Path) -> Result<OpenedProjectFile, String> {
    if !target_path.is_file() || !has_allowed_extension(target_path, ALLOWED_OPEN_PROJECT_EXTS) {
        return Err("Only .json or .zip KaraoCraft project files can be opened.".to_string());
    }

    let source_dir = target_path
        .parent()
        .map(|p| p.to_string_lossy().to_string());
    let is_zip = target_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("zip"))
        .unwrap_or(false);

    if is_zip {
        let (extracted_json_path, content) = web_server::extract_project_zip_for_desktop(target_path)?;
        return Ok(OpenedProjectFile {
            file_path: extracted_json_path.to_string_lossy().to_string(),
            content,
            is_ephemeral: true,
            source_dir,
        });
    }

    let content = fs::read_to_string(target_path).map_err(|e| {
        format!(
            "Could not read project file '{}': {}",
            target_path.display(),
            e
        )
    })?;

    Ok(OpenedProjectFile {
        file_path: target_path.to_string_lossy().to_string(),
        content,
        is_ephemeral: false,
        source_dir,
    })
}

#[tauri::command]
async fn open_project_dialog(
    app: tauri::AppHandle,
    initial_dir: Option<String>,
) -> Result<Option<OpenedProjectFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let start_dir = resolve_dialog_dir(initial_dir.as_deref(), None);
        let picked = app
            .dialog()
            .file()
            .set_title("Open KaraoCraft Project (.json / .zip)")
            .set_directory(&start_dir)
            .add_filter("KaraoCraft Project (.json, .zip)", ALLOWED_OPEN_PROJECT_EXTS)
            .blocking_pick_file();

        let Some(fp) = picked else {
            return Ok(None);
        };
        let target_path = safe_path_from_dialog(fp)?;
        open_project_from_local_path(&target_path).map(Some)
    })
    .await
    .map_err(|e| format!("Open project dialog task panicked: {}", e))?
}

#[tauri::command]
async fn open_project_path(file_path: String) -> Result<OpenedProjectFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target_path = PathBuf::from(file_path.trim());
        open_project_from_local_path(&target_path)
    })
    .await
    .map_err(|e| format!("Open project path task panicked: {}", e))?
}

#[tauri::command]
async fn save_project_dialog(
    app: tauri::AppHandle,
    default_name: String,
    current_path: Option<String>,
    initial_dir: Option<String>,
    content: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let start_dir = resolve_dialog_dir(current_path.as_deref(), initial_dir.as_deref());
        let base_stem = sanitize_folder_base_name(&default_name);
        let suggested = format!("{}.karaocraft.json", base_stem);

        let picked = app
            .dialog()
            .file()
            .set_title("Save KaraoCraft Project (.karaocraft.json)")
            .set_directory(&start_dir)
            .set_file_name(&suggested)
            .add_filter("KaraoCraft Project (.json)", ALLOWED_PROJECT_EXTS)
            .blocking_save_file();

        let Some(fp) = picked else {
            return Ok(None);
        };
        let mut target_path = safe_path_from_dialog(fp)?;
        if !has_allowed_extension(&target_path, ALLOWED_PROJECT_EXTS) {
            let file_name = target_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("KaraoCraft_Project");
            let safe_stem = sanitize_folder_base_name(file_name);
            target_path.set_file_name(format!("{}.karaocraft.json", safe_stem));
        }

        fs::write(&target_path, content.as_bytes()).map_err(|e| {
            format!(
                "Failed to save project file '{}': {}",
                target_path.display(),
                e
            )
        })?;

        Ok(Some(target_path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Save project dialog task panicked: {}", e))?
}

pub(crate) fn update_json_asset_paths(
    project_json: &mut serde_json::Value,
    role: &str,
    track_index: Option<usize>,
    file_name: &str,
    rel_path: &str,
) {
    let Some(obj) = project_json.as_object_mut() else {
        return;
    };
    match role {
        "vocal_main" => {
            obj.insert(
                "vocalFilePath".to_string(),
                serde_json::Value::String(rel_path.to_string()),
            );
            obj.insert(
                "vocalFileName".to_string(),
                serde_json::Value::String(file_name.to_string()),
            );
            if let Some(tracks) = obj.get_mut("tracks").and_then(|v| v.as_array_mut()) {
                let target_idx = track_index.unwrap_or_else(|| {
                    tracks
                        .iter()
                        .position(|t| t.get("isPrimary").and_then(|b| b.as_bool()) == Some(true))
                        .unwrap_or(0)
                });
                if let Some(tr) = tracks.get_mut(target_idx).and_then(|v| v.as_object_mut()) {
                    tr.insert(
                        "vocalFilePath".to_string(),
                        serde_json::Value::String(rel_path.to_string()),
                    );
                    tr.insert(
                        "vocalFileName".to_string(),
                        serde_json::Value::String(file_name.to_string()),
                    );
                }
            }
        }
        r if r.starts_with("vocal_track") => {
            if let Some(idx) = track_index {
                if let Some(tracks) = obj.get_mut("tracks").and_then(|v| v.as_array_mut()) {
                    if let Some(tr) = tracks.get_mut(idx).and_then(|v| v.as_object_mut()) {
                        tr.insert(
                            "vocalFilePath".to_string(),
                            serde_json::Value::String(rel_path.to_string()),
                        );
                        tr.insert(
                            "vocalFileName".to_string(),
                            serde_json::Value::String(file_name.to_string()),
                        );
                    }
                }
            }
        }
        "instrumental" => {
            obj.insert(
                "instrumentalFilePath".to_string(),
                serde_json::Value::String(rel_path.to_string()),
            );
            obj.insert(
                "instrumentalFileName".to_string(),
                serde_json::Value::String(file_name.to_string()),
            );
        }
        "backing_vocals" => {
            obj.insert(
                "backingVocalFilePath".to_string(),
                serde_json::Value::String(rel_path.to_string()),
            );
            obj.insert(
                "backingVocalFileName".to_string(),
                serde_json::Value::String(file_name.to_string()),
            );
        }
        r if r.starts_with("melody_guide") => {
            obj.insert(
                "melodyGuideFilePath".to_string(),
                serde_json::Value::String(rel_path.to_string()),
            );
            obj.insert(
                "melodyGuideFileName".to_string(),
                serde_json::Value::String(file_name.to_string()),
            );
        }
        "background" => {
            obj.insert(
                "bgImageFilePath".to_string(),
                serde_json::Value::String(rel_path.to_string()),
            );
            obj.insert(
                "bgImageFileName".to_string(),
                serde_json::Value::String(file_name.to_string()),
            );
        }
        _ => {}
    }
}

#[tauri::command]
async fn save_project_folder_dialog(
    app: tauri::AppHandle,
    mut request: SaveProjectFolderRequest,
) -> Result<Option<SaveProjectFolderResponse>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let start_dir = resolve_dialog_dir(
            request.current_path.as_deref(),
            request.initial_dir.as_deref(),
        );
        let initial_base = sanitize_folder_base_name(&request.default_name);
        let suggested_json = format!("{}.karaocraft.json", initial_base);

        let picked = app
            .dialog()
            .file()
            .set_title("Save KaraoCraft Project Folder")
            .set_directory(&start_dir)
            .set_file_name(&suggested_json)
            .add_filter("KaraoCraft Project (.json)", ALLOWED_PROJECT_EXTS)
            .blocking_save_file();

        let Some(fp) = picked else {
            return Ok(None);
        };
        let chosen_path = safe_path_from_dialog(fp)?;
        let raw_stem = chosen_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&initial_base);
        let base_name = sanitize_folder_base_name(raw_stem);
        let chosen_parent = chosen_path
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or(start_dir);

        let already_in_named_folder = chosen_parent
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case(&base_name))
            .unwrap_or(false);

        let target_dir = if already_in_named_folder {
            chosen_parent
        } else {
            chosen_parent.join(&base_name)
        };
        fs::create_dir_all(&target_dir).map_err(|e| {
            format!(
                "Failed to create project folder '{}': {}",
                target_dir.display(),
                e
            )
        })?;

        let json_path = target_dir.join(format!("{}.karaocraft.json", base_name));
        let mut copied_assets = Vec::new();

        for asset in &request.assets {
            let safe_role: String = asset
                .role
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if safe_role.is_empty() {
                continue;
            }
            let fallback_ext = if safe_role == "background" {
                "png"
            } else {
                "flac"
            };
            let safe_ext = sanitize_ext(&asset.ext, fallback_ext);
            let dest_name = format!("{}.{}", safe_role, safe_ext);
            let dest_path = target_dir.join(&dest_name);

            let mut copied_ok = false;
            if let Some(ref src_str) = asset.source_path {
                let src_path = PathBuf::from(src_str.trim());
                if src_path.is_file() {
                    let same_file = match (fs::canonicalize(&src_path), fs::canonicalize(&dest_path)) {
                        (Ok(a), Ok(b)) => a == b,
                        _ => false,
                    };
                    if !same_file {
                        fs::copy(&src_path, &dest_path).map_err(|e| {
                            format!(
                                "Failed to copy '{}' to '{}': {}",
                                src_path.display(),
                                dest_path.display(),
                                e
                            )
                        })?;
                    }
                    copied_ok = true;
                }
            }

            if !copied_ok {
                if let Some(ref b64) = asset.fallback_base64 {
                    if !b64.trim().is_empty() {
                        let bytes = decode_base64(b64)?;
                        fs::write(&dest_path, bytes).map_err(|e| {
                            format!(
                                "Failed to write asset '{}' to project folder: {}",
                                dest_name, e
                            )
                        })?;
                        copied_ok = true;
                    }
                }
            }

            if copied_ok {
                let rel_path = format!("./{}", dest_name);
                update_json_asset_paths(
                    &mut request.project_json,
                    &safe_role,
                    asset.track_index,
                    &dest_name,
                    &rel_path,
                );
                copied_assets.push(CopiedAssetResult {
                    role: safe_role,
                    track_index: asset.track_index,
                    file_name: dest_name,
                    relative_path: rel_path,
                    absolute_path: dest_path.to_string_lossy().to_string(),
                });
            }
        }

        let pretty_json = serde_json::to_string_pretty(&request.project_json)
            .map_err(|e| format!("Failed to serialize project JSON: {}", e))?;
        fs::write(&json_path, pretty_json.as_bytes()).map_err(|e| {
            format!(
                "Failed to save project file '{}': {}",
                json_path.display(),
                e
            )
        })?;

        Ok(Some(SaveProjectFolderResponse {
            project_file_path: json_path.to_string_lossy().to_string(),
            folder_path: target_dir.to_string_lossy().to_string(),
            copied_assets,
        }))
    })
    .await
    .map_err(|e| format!("Save project folder task panicked: {}", e))?
}

#[tauri::command]
async fn write_project_file(file_path: String, content: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = file_path.trim();
        if trimmed.is_empty() {
            return Err("Project file path is empty.".to_string());
        }
        let target = PathBuf::from(trimmed);
        if !has_allowed_extension(&target, ALLOWED_PROJECT_EXTS) {
            return Err("Project file path must end with .json.".to_string());
        }
        fs::write(&target, content.as_bytes())
            .map_err(|e| format!("Failed to save project file '{}': {}", trimmed, e))?;
        Ok(trimmed.to_string())
    })
    .await
    .map_err(|e| format!("Write project file task panicked: {}", e))?
}

#[tauri::command]
fn start_window_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_window_maximize(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }

    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "No monitor found".to_string())?;

    let work = monitor.work_area();
    let work_y = work.position.y;
    let work_h = work.size.height;

    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let keep_x = pos.x;
    let keep_w = size.width;

    let mut guard = PREV_VERTICAL_BOUNDS
        .lock()
        .map_err(|_| "Lock error".to_string())?;

    let is_full_height =
        (pos.y - work_y).abs() <= 24 && (size.height as i32 - work_h as i32).abs() <= 24;

    if is_full_height {
        if let Some((saved_y, saved_h)) = guard.take() {
            let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
                keep_w, saved_h,
            )));
            let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
                keep_x, saved_y,
            )));
            return Ok(());
        }
    }

    *guard = Some((pos.y, size.height));
    let target_pos = tauri::Position::Physical(tauri::PhysicalPosition::new(keep_x, work_y));
    let target_size = tauri::Size::Physical(tauri::PhysicalSize::new(keep_w, work_h));
    window.set_position(target_pos).map_err(|e| e.to_string())?;
    window.set_size(target_size).map_err(|e| e.to_string())?;
    window.set_position(target_pos).map_err(|e| e.to_string())?;

    Ok(())
}

struct SetupGuard<'a>(&'a AtomicBool);
impl Drop for SetupGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
async fn install_runtime_dependencies(app: tauri::AppHandle) -> Result<SystemCapabilities, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if state
            .setup_in_progress
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("Studio dependency setup is already in progress.".to_string());
        }
        let _setup_guard = SetupGuard(&state.setup_in_progress);

        let emit_progress = |step: &str, percent: u8, message: &str| {
            let _ = app.emit(
                "setup-progress",
                SetupProgressEvent {
                    step: step.to_string(),
                    percent,
                    message: message.to_string(),
                },
            );
        };

        let runtime_dir = app_runtime_dir();
        let bin_dir = runtime_dir.join("bin");
        let venv_dir = runtime_dir.join("venv");
        fs::create_dir_all(&bin_dir)
            .map_err(|e| format!("Failed to create runtime directory: {}", e))?;

        let enriched_path = build_enriched_path();

        // Step 1: Ensure FFmpeg with libass is available (prefer Homebrew ffmpeg-full on macOS)
        emit_progress("ffmpeg", 10, "Checking FFmpeg video engine...");
        let has_libass_ffmpeg = || {
            find_ffmpeg_binary()
                .map(|(_, has_libass)| has_libass)
                .unwrap_or(false)
        };
        if !has_libass_ffmpeg() {
            emit_progress("ffmpeg", 18, "Installing FFmpeg with libass for macOS...");
            if let Some((_, brew_bin)) = search_binary(&["brew"]) {
                let _ = Command::new(brew_bin)
                    .env("PATH", &enriched_path)
                    .args(["install", "ffmpeg-full"])
                    .status();
            }
            if !has_libass_ffmpeg() {
                let zip_path = bin_dir.join("ffmpeg.zip");
                let target_ffmpeg = bin_dir.join("ffmpeg");
                let dl = Command::new("curl")
                    .args([
                        "-L",
                        "-sS",
                        "--fail",
                        "https://evermeet.cx/ffmpeg/getrelease/zip",
                        "-o",
                    ])
                    .arg(&zip_path)
                    .status();
                if dl.map(|s| s.success()).unwrap_or(false) && zip_path.is_file() {
                    let unzip_ok = Command::new("unzip")
                        .args(["-o", "-q"])
                        .arg(&zip_path)
                        .arg("-d")
                        .arg(&bin_dir)
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                    let _ = fs::remove_file(&zip_path);
                    if unzip_ok && target_ffmpeg.is_file() {
                        let _ = Command::new("chmod").arg("+x").arg(&target_ffmpeg).status();
                        if !check_ffmpeg_libass(&target_ffmpeg) {
                            let _ = fs::remove_file(&target_ffmpeg);
                        }
                    }
                }
            }
            if !has_libass_ffmpeg() {
                return Err(
                    "Could not install FFmpeg with libass automatically. Please run `brew install ffmpeg-full` and retry."
                        .to_string(),
                );
            }
        }

        // Step 2: Ensure uv + Python 3.12 venv + torchaudio, uroman, pykakasi, audio-separator & torchfcpe
        emit_progress("python", 30, "Checking AI alignment & stem separation runtimes...");
        let need_mms = find_mms_python().is_none();
        let need_sep = find_separator_python().is_none();
        if need_mms || need_sep {
            let uv_bin = if let Some((_, existing_uv)) = search_binary(&["uv"]) {
                existing_uv
            } else {
                emit_progress("python", 38, "Installing lightweight Python package manager (uv)...");
                let uv_tmp_dir = env::temp_dir().join(format!("karaocraft_uv_{}", unique_stamp()));
                fs::create_dir_all(&uv_tmp_dir)
                    .map_err(|e| format!("Failed to create temp directory for uv installer: {}", e))?;
                let _uv_guard = TempDirGuard(uv_tmp_dir.clone());
                let uv_script = uv_tmp_dir.join("install_uv.sh");
                let dl_uv = Command::new("curl")
                    .args(["-LsSf", "--fail", "https://astral.sh/uv/install.sh", "-o"])
                    .arg(&uv_script)
                    .status()
                    .map_err(|e| format!("Failed to download uv installer: {}", e))?;
                if !dl_uv.success() || !uv_script.is_file() {
                    return Err("Failed to download uv package manager installer.".to_string());
                }
                let run_uv = Command::new("sh")
                    .env("UV_INSTALL_DIR", &bin_dir)
                    .arg(&uv_script)
                    .status()
                    .map_err(|e| format!("Failed to run uv installer: {}", e))?;
                if !run_uv.success() {
                    return Err("uv package manager installation failed.".to_string());
                }
                bin_dir.join("uv")
            };

            if !uv_bin.is_file() {
                return Err(
                    "Could not install uv package manager. Please check your internet connection."
                        .to_string(),
                );
            }

            let venv_py = venv_dir.join("bin/python");
            let venv_needs_recreate = if !venv_py.is_file() {
                true
            } else {
                !Command::new(&venv_py)
                    .args(["-c", "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)"])
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
            };

            if venv_needs_recreate {
                emit_progress("python", 46, "Creating isolated Python 3.12 environment...");
                let venv_status = Command::new(&uv_bin)
                    .env("PATH", &enriched_path)
                    .args(["venv", "--clear", "--python", "3.12"])
                    .arg(&venv_dir)
                    .status()
                    .map_err(|e| format!("Failed to create Python venv: {}", e))?;

                if !venv_status.success() {
                    return Err("Failed to initialize Python 3.12 virtual environment.".to_string());
                }
            }

            let run_uv_pip = |py: &Path, pkgs: &[&str]| -> Result<(), String> {
                let mut cmd = Command::new(&uv_bin);
                cmd.env("PATH", &enriched_path)
                    .args(["pip", "install", "--python"])
                    .arg(py)
                    .args(pkgs);
                let out = spawn_tracked_output(&state, &mut cmd, "uv pip install", None)?;
                if !out.status.success() {
                    let tail = String::from_utf8_lossy(&out.stderr)
                        .lines()
                        .rev()
                        .take(6)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join("\n");
                    return Err(format!("Python package install failed:\n{}", tail));
                }
                Ok(())
            };

            if need_mms && need_sep {
                emit_progress(
                    "packages",
                    58,
                    "Installing PyTorch Audio, phonetic aligner & BS-Roformer stem separator...",
                );
                let unified = run_uv_pip(
                    &venv_py,
                    &[
                        "audio-separator[cpu]",
                        "scipy>=1.16",
                        "audioread",
                        "torchfcpe",
                        "librosa",
                        "soundfile",
                        "torchaudio",
                        "uroman",
                        "pykakasi",
                        "numpy",
                    ],
                );

                if unified.is_err() {
                    run_uv_pip(
                        &venv_py,
                        &[
                            "torchaudio",
                            "uroman",
                            "pykakasi",
                            "torchfcpe",
                            "librosa",
                            "soundfile",
                            "scipy>=1.16",
                            "numpy",
                        ],
                    )?;

                    let sep_venv_dir = runtime_dir.join("separator-venv");
                    let sep_py = sep_venv_dir.join("bin/python");
                    let sep_venv_ok = Command::new(&uv_bin)
                        .env("PATH", &enriched_path)
                        .args(["venv", "--clear", "--python", "3.12"])
                        .arg(&sep_venv_dir)
                        .status()
                        .map_err(|e| format!("Failed to create separator venv: {}", e))?;
                    if !sep_venv_ok.success() {
                        return Err("Failed to initialize separator Python environment.".to_string());
                    }
                    run_uv_pip(
                        &sep_py,
                        &[
                            "audio-separator[cpu]",
                            "scipy>=1.16",
                            "audioread",
                            "soundfile",
                            "torchfcpe",
                            "librosa",
                        ],
                    )?;
                }
            } else if need_mms {
                emit_progress(
                    "packages",
                    60,
                    "Installing PyTorch Audio & universal phonetic libraries (torchaudio, uroman, pykakasi)...",
                );
                run_uv_pip(
                    &venv_py,
                    &[
                        "torchaudio",
                        "uroman",
                        "pykakasi",
                        "torchfcpe",
                        "librosa",
                        "soundfile",
                        "scipy>=1.16",
                        "numpy",
                    ],
                )?;
            } else if need_sep {
                emit_progress(
                    "packages",
                    65,
                    "Installing AI Stem Separator (audio-separator for BS-Roformer)...",
                );
                let main_sep = run_uv_pip(
                    &venv_py,
                    &[
                        "audio-separator[cpu]",
                        "scipy>=1.16",
                        "audioread",
                        "soundfile",
                        "torchfcpe",
                        "librosa",
                    ],
                );
                if main_sep.is_err() {
                    let sep_venv_dir = runtime_dir.join("separator-venv");
                    let sep_py = sep_venv_dir.join("bin/python");
                    let sep_venv_ok = Command::new(&uv_bin)
                        .env("PATH", &enriched_path)
                        .args(["venv", "--clear", "--python", "3.12"])
                        .arg(&sep_venv_dir)
                        .status()
                        .map_err(|e| format!("Failed to create separator venv: {}", e))?;
                    if !sep_venv_ok.success() {
                        return Err("Failed to initialize separator Python environment.".to_string());
                    }
                    run_uv_pip(
                        &sep_py,
                        &[
                            "audio-separator[cpu]",
                            "scipy>=1.16",
                            "audioread",
                            "soundfile",
                            "torchfcpe",
                            "librosa",
                        ],
                    )?;
                }
            }
        }

        // Step 3: Ensure MMS_FA model checkpoint is downloaded and cached
        if let Some(py_bin) = find_mms_python() {
            emit_progress(
                "model",
                85,
                "Downloading & verifying Meta MMS_FA phonetic alignment model (one-time setup)...",
            );
            let mut model_cmd = Command::new(&py_bin);
            model_cmd.env("PATH", &enriched_path).args([
                "-c",
                "from torchaudio.pipelines import MMS_FA; MMS_FA.get_model(with_star=True)",
            ]);
            let model_out = spawn_tracked_output(&state, &mut model_cmd, "MMS_FA model download", None)?;
            if !model_out.status.success() {
                return Err("Failed to download and verify Meta MMS_FA model checkpoint.".to_string());
            }
        }

        invalidate_runtime_cache(&app);
        let fresh_caps = get_or_refresh_runtime(&app, true).caps;
        emit_progress("done", 100, "KaraoCraft studio setup complete!");
        Ok(fresh_caps)
    })
    .await
    .map_err(|e| format!("Installer task panicked: {}", e))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            web_server::cleanup_all_web_temp_dirs();
            std::thread::spawn(cleanup_stale_temp_dirs);
            tray::setup_tray(app)?;

            let app_state = app.state::<AppState>();
            let handle_for_change = app.handle().clone();
            app_state.tunnel.set_on_change(move || {
                let h = handle_for_change.clone();
                tauri::async_runtime::spawn(async move {
                    web_server::emit_status_event(&h);
                    tray::refresh_tray_menu(&h);
                });
            });

            let handle_for_log = app.handle().clone();
            app_state.tunnel.set_on_log(move |level, message| {
                let st = handle_for_log.state::<AppState>();
                st.web_host
                    .push_tunnel_log(Some(&handle_for_log), level, message);
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let quitting = state.is_quitting.load(Ordering::SeqCst);
                let should_hide =
                    !quitting && (state.web_host.is_running() || state.tunnel.is_active());
                if should_hide {
                    api.prevent_close();
                    tray::hide_main_window(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_system_capabilities,
            align_lyrics_mms,
            separate_audio_stems,
            generate_melody_guide,
            render_karaoke_mp4,
            reveal_in_finder,
            resolve_local_audio_path,
            read_local_binary_file,
            read_local_audio_file,
            find_sibling_backing_vocal,
            read_local_image_file,
            open_audio_dialog,
            open_image_dialog,
            open_project_dialog,
            open_project_path,
            save_project_dialog,
            save_project_folder_dialog,
            write_project_file,
            start_window_drag,
            toggle_window_maximize,
            install_runtime_dependencies,
            web_server::get_web_server_status,
            web_server::start_web_server,
            web_server::stop_web_server,
            web_server::regenerate_web_passcode,
            web_server::clear_web_activity_logs,
            web_server::clear_web_cache_now,
            web_server::update_tunnel_settings,
            web_server::start_tunnel,
            web_server::stop_tunnel,
            web_server::install_or_update_cloudflared,
            web_server::check_cloudflared_update
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => {
                tray::show_main_window(app_handle);
            }
            RunEvent::Exit => {
                app_handle.state::<AppState>().tunnel.force_kill_sync();
                web_server::shutdown_web_server_sync(app_handle);
                terminate_active_children(app_handle);
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_folder_base_name_strips_extensions_and_caps_length() {
        assert_eq!(
            sanitize_folder_base_name("Artist - Song.karaocraft.json"),
            "Artist - Song"
        );
        assert_eq!(sanitize_folder_base_name("my_song.JSON"), "my_song");
        assert_eq!(sanitize_folder_base_name("  /\\:*?\"<>|  "), "KaraoCraft_Project");

        let long_ascii = "A".repeat(120);
        let capped_ascii = sanitize_folder_base_name(&long_ascii);
        assert_eq!(capped_ascii.chars().count(), 64);

        // 50 3-byte CJK chars = 150 bytes -> capped <= 120 bytes on clean char boundary
        let long_cjk = "あ".repeat(50);
        let capped_cjk = sanitize_folder_base_name(&long_cjk);
        assert!(capped_cjk.len() <= 120);
        assert!(capped_cjk.chars().count() <= 40);
    }

    #[test]
    fn allowed_extension_checks_reject_disallowed_and_traversal() {
        assert!(has_allowed_extension(
            Path::new("/tmp/project.karaocraft.json"),
            ALLOWED_PROJECT_EXTS
        ));
        assert!(!has_allowed_extension(
            Path::new("/tmp/project.txt"),
            ALLOWED_PROJECT_EXTS
        ));
        assert!(has_allowed_extension(
            Path::new("/tmp/song.FLAC"),
            ALLOWED_AUDIO_EXTS
        ));
        assert!(!has_allowed_extension(
            Path::new("/tmp/script.sh"),
            ALLOWED_AUDIO_EXTS
        ));
        assert!(find_audio_path_on_disk("../secret.wav", None).is_none());
        assert!(find_audio_path_on_disk("sub/vocal.wav", None).is_none());
    }

    #[test]
    fn temp_dir_guard_removes_directory_on_drop() {
        let dir = env::temp_dir().join(format!("karaocraft_guard_test_{}", unique_stamp()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("sample.txt"), b"ok").unwrap();
        assert!(dir.is_dir());
        {
            let _guard = TempDirGuard(dir.clone());
        }
        assert!(!dir.exists());
    }

    #[test]
    fn stem_separator_pick_vocal_and_other_handles_pass2_vocals_prefix() {
        if let Ok(py) = Command::new("python3").arg("--version").output() {
            if !py.status.success() {
                return;
            }
        } else {
            return;
        }
        // Extract only the pick_vocal_and_other function up to `def build_separator`
        let end_idx = STEM_SEPARATOR_SCRIPT
            .find("def build_separator")
            .expect("build_separator marker");
        let snippet = format!(
            "import os, re, json\n{}\n\
            # Simulate Pass 2: input was 'Song_(Vocals)_model.flac', so BOTH outputs contain '(Vocals)' in prefix!\n\
            paths = [\n\
              '/tmp/Song_(Vocals)_model_(Instrumental)_bs_roformer_karaoke_anvuew.flac',\n\
              '/tmp/Song_(Vocals)_model_(Vocals)_bs_roformer_karaoke_anvuew.flac',\n\
            ]\n\
            v, o = pick_vocal_and_other(paths)\n\
            print(json.dumps({{'v': os.path.basename(v), 'o': os.path.basename(o)}}))\n",
            &STEM_SEPARATOR_SCRIPT[STEM_SEPARATOR_SCRIPT.find("def pick_vocal_and_other").unwrap()..end_idx]
        );
        let out = Command::new("python3")
            .args(["-c", &snippet])
            .output()
            .expect("run python3 test");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let parsed: serde_json::Value =
            serde_json::from_slice(&out.stdout).expect("parse python output");
        assert!(parsed["v"].as_str().unwrap().contains("_(Vocals)_bs_roformer"));
        assert!(parsed["o"].as_str().unwrap().contains("_(Instrumental)_bs_roformer"));
    }

    #[test]
    fn parse_ffmpeg_progress_percent_maps_time_and_end_cleanly() {
        assert_eq!(parse_ffmpeg_progress_percent("out_time_us=0", 100.0), Some(8));
        assert_eq!(parse_ffmpeg_progress_percent("out_time_us=50000000", 100.0), Some(52));
        assert_eq!(parse_ffmpeg_progress_percent("out_time=00:01:40.000", 100.0), Some(96));
        assert_eq!(parse_ffmpeg_progress_percent("out_time_us=N/A", 100.0), None);
        assert_eq!(parse_ffmpeg_progress_percent("progress=end", 100.0), Some(98));
        assert_eq!(parse_ffmpeg_progress_percent("fps=60.0", 100.0), None);
    }

    #[test]
    fn ffmpeg_filters_support_ass_detects_ass_filter_precisely() {
        let with_ass = "\
Filters:
 .. ass               V->V       Render ASS subtitles onto input video using the libass library.
 .. subtitles         V->V       Render text subtitles onto input video using the libass library.
";
        assert!(ffmpeg_filters_support_ass(with_ass));

        let with_timeline_ass = " T. ass               V->V       Render ASS subtitles.\n";
        assert!(ffmpeg_filters_support_ass(with_timeline_ass));

        let without_ass = "\
Filters:
 TS allpass           A->A       Apply a two-pole all-pass filter.
 TS bandpass          A->A       Apply a two-pole Butterworth band-pass filter.
 TS bass              A->A       Boost or cut lower frequencies.
 T. virtualbass       A->A       Audio Virtual Bass.
 T. drawbox           V->V       Draw a colored box on the input video.
";
        assert!(!ffmpeg_filters_support_ass(without_ass));
        assert!(!ffmpeg_filters_support_ass(""));
    }

    #[test]
    fn ffmpeg_search_dirs_prioritizes_runtime_and_keg_only_ffmpeg_full() {
        let dirs = ffmpeg_search_dirs();
        let idx = |p: PathBuf| dirs.iter().position(|d| d == &p).expect("dir present");

        let runtime_idx = idx(app_runtime_dir().join("bin"));
        let arm_full_idx = idx(PathBuf::from("/opt/homebrew/opt/ffmpeg-full/bin"));
        let intel_full_idx = idx(PathBuf::from("/usr/local/opt/ffmpeg-full/bin"));
        let arm_std_idx = idx(PathBuf::from("/opt/homebrew/bin"));
        let intel_std_idx = idx(PathBuf::from("/usr/local/bin"));

        assert!(runtime_idx < arm_full_idx);
        assert!(arm_full_idx < arm_std_idx);
        assert!(intel_full_idx < arm_std_idx);
        assert!(arm_full_idx < intel_std_idx);
        assert!(intel_full_idx < intel_std_idx);
    }
}
