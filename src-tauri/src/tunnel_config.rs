use serde::{Deserialize, Serialize};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use crate::app_runtime_dir;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TunnelMode {
    #[default]
    External,
    ManagedToken,
    QuickTunnel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TunnelProtocol {
    #[default]
    Auto,
    Quic,
    Http2,
}

impl TunnelProtocol {
    pub fn as_cli_arg(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Quic => "quic",
            Self::Http2 => "http2",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PersistedTunnelConfig {
    pub mode: TunnelMode,
    pub protocol: TunnelProtocol,
    pub auto_start_tunnel: bool,
    pub public_tunnel_url: String,
}

impl Default for PersistedTunnelConfig {
    fn default() -> Self {
        Self {
            mode: TunnelMode::External,
            protocol: TunnelProtocol::Auto,
            auto_start_tunnel: true,
            public_tunnel_url: String::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PersistedSecrets {
    pub cloudflare_tunnel_token: String,
}

pub fn load_tunnel_config_in(dir: &Path) -> PersistedTunnelConfig {
    let path = dir.join("tunnel-config.json");
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => PersistedTunnelConfig::default(),
    }
}

pub fn save_tunnel_config_in(dir: &Path, cfg: &PersistedTunnelConfig) {
    let _ = fs::create_dir_all(dir);
    let path = dir.join("tunnel-config.json");
    let tmp_path = dir.join("tunnel-config.json.tmp");
    if let Ok(json) = serde_json::to_string_pretty(cfg)
        && fs::write(&tmp_path, json.as_bytes()).is_ok()
    {
        let _ = fs::rename(&tmp_path, &path);
    }
}

pub fn load_secrets_in(dir: &Path) -> PersistedSecrets {
    let path = dir.join(".secrets.json");
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => PersistedSecrets::default(),
    }
}

pub fn save_secrets_in(dir: &Path, secrets: &PersistedSecrets) {
    let _ = fs::create_dir_all(dir);
    let path = dir.join(".secrets.json");
    let tmp_path = dir.join(".secrets.json.tmp");
    if let Ok(json) = serde_json::to_string_pretty(secrets)
        && fs::write(&tmp_path, json.as_bytes()).is_ok()
    {
        #[cfg(unix)]
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        let _ = fs::rename(&tmp_path, &path);
    }
}

pub fn load_tunnel_config() -> PersistedTunnelConfig {
    load_tunnel_config_in(&app_runtime_dir())
}

pub fn save_tunnel_config(cfg: &PersistedTunnelConfig) {
    save_tunnel_config_in(&app_runtime_dir(), cfg);
}

pub fn load_secrets() -> PersistedSecrets {
    load_secrets_in(&app_runtime_dir())
}

pub fn save_secrets(secrets: &PersistedSecrets) {
    save_secrets_in(&app_runtime_dir(), secrets);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{TempDirGuard, unique_stamp};
    use std::env;

    #[test]
    fn corrupt_and_missing_tunnel_config_fall_back_to_default() {
        let parsed: PersistedTunnelConfig = serde_json::from_str("{not valid json").unwrap_or_default();
        assert_eq!(parsed.mode, TunnelMode::External);
        assert_eq!(parsed.protocol, TunnelProtocol::Auto);
        assert!(parsed.auto_start_tunnel);
        assert!(parsed.public_tunnel_url.is_empty());

        let missing_dir = env::temp_dir().join(format!("karaocraft_tcfg_missing_{}", unique_stamp()));
        let loaded = load_tunnel_config_in(&missing_dir);
        assert_eq!(loaded.mode, TunnelMode::External);
        assert_eq!(loaded.protocol, TunnelProtocol::Auto);
        assert!(loaded.auto_start_tunnel);
    }

    #[test]
    fn round_trip_config_and_secrets_with_0600_permissions() {
        let dir = env::temp_dir().join(format!("karaocraft_tcfg_test_{}", unique_stamp()));
        fs::create_dir_all(&dir).unwrap();
        let _guard = TempDirGuard(dir.clone());

        let cfg = PersistedTunnelConfig {
            mode: TunnelMode::ManagedToken,
            protocol: TunnelProtocol::Http2,
            auto_start_tunnel: false,
            public_tunnel_url: "https://karaocraft.example.com".to_string(),
        };
        save_tunnel_config_in(&dir, &cfg);
        let loaded_cfg = load_tunnel_config_in(&dir);
        assert_eq!(loaded_cfg.mode, TunnelMode::ManagedToken);
        assert_eq!(loaded_cfg.protocol, TunnelProtocol::Http2);
        assert!(!loaded_cfg.auto_start_tunnel);
        assert_eq!(loaded_cfg.public_tunnel_url, "https://karaocraft.example.com");

        let sec = PersistedSecrets {
            cloudflare_tunnel_token: "eyJtest_token_secret_123456".to_string(),
        };
        save_secrets_in(&dir, &sec);
        let loaded_sec = load_secrets_in(&dir);
        assert_eq!(loaded_sec.cloudflare_tunnel_token, "eyJtest_token_secret_123456");

        #[cfg(unix)]
        {
            let mode = fs::metadata(dir.join(".secrets.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
    }
}
