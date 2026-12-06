import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  invokeBackend,
  isDesktopHost,
  listenBackend,
  type PlatformUnlisten,
} from '@/services/platform';

export interface WebActivityEvent {
  id: number;
  timestampMs: number;
  level: 'info' | 'warn' | 'error' | string;
  category: string;
  clientIp: string;
  message: string;
}

export type TunnelMode = 'external' | 'managedToken' | 'quickTunnel';
export type TunnelProtocol = 'auto' | 'quic' | 'http2';
export type TunnelStatus =
  | 'disabled'
  | 'stopped'
  | 'downloading'
  | 'starting'
  | 'connected'
  | 'error';

export interface TunnelBinaryInfo {
  installed: boolean;
  path: string | null;
  version: string | null;
  source: 'managed' | 'system' | 'none' | string;
  latestVersion: string | null;
  updateAvailable: boolean;
}

export interface TunnelRuntimeSnapshot {
  mode: TunnelMode;
  protocol: TunnelProtocol;
  status: TunnelStatus;
  activeUrl: string | null;
  readyConnections: number;
  activeProtocol: string | null;
  ingressWarning: string | null;
  lastError: string | null;
  downloadProgressPct: number | null;
  binary: TunnelBinaryInfo;
}

export interface WebServerStatus {
  running: boolean;
  port: number;
  bindMode: 'localhost' | 'lan' | string;
  localUrl: string | null;
  lanUrl: string | null;
  externalUrl: string | null;
  effectiveTunnelUrl: string | null;
  orbstackOrigin: string;
  requirePasscode: boolean;
  passcode: string;
  fastAudioProxy: boolean;
  keepAwake: boolean;
  minimizeToTray: boolean;
  activeSessions: number;
  activeJobs: number;
  cacheBytes: number;
  logFilePath: string;
  logs: WebActivityEvent[];
  tunnel: TunnelRuntimeSnapshot;
  autoStartTunnel: boolean;
  hasTunnelToken: boolean;
}

const DEFAULT_TUNNEL_SNAPSHOT: TunnelRuntimeSnapshot = {
  mode: 'external',
  protocol: 'auto',
  status: 'disabled',
  activeUrl: null,
  readyConnections: 0,
  activeProtocol: null,
  ingressWarning: null,
  lastError: null,
  downloadProgressPct: null,
  binary: {
    installed: false,
    path: null,
    version: null,
    source: 'none',
    latestVersion: null,
    updateAvailable: false,
  },
};

export const showWebServerModalRef = ref(false);

const PREFS_KEY = 'karaocraft:web-server-prefs:v1';

interface SavedPrefs {
  port?: number;
  bindMode?: 'localhost' | 'lan';
  requirePasscode?: boolean;
  fastAudioProxy?: boolean;
  keepAwake?: boolean;
  minimizeToTray?: boolean;
  externalUrl?: string;
}

function loadPrefs(): SavedPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as SavedPrefs;
  } catch {
    return {};
  }
}

function savePrefs(prefs: SavedPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
}

export const useWebServerStore = defineStore('webServer', () => {
  const saved = loadPrefs();

  const running = ref(false);
  const isToggling = ref(false);
  const port = ref<number>(saved.port && saved.port > 0 ? saved.port : 48210);
  const bindMode = ref<'localhost' | 'lan'>(saved.bindMode === 'lan' ? 'lan' : 'localhost');
  const localUrl = ref<string | null>(null);
  const lanUrl = ref<string | null>(null);
  const externalUrl = ref<string>(saved.externalUrl ?? '');
  const effectiveTunnelUrl = ref<string | null>(null);
  const orbstackOrigin = ref<string>(`http://host.docker.internal:${port.value}`);
  const tunnel = ref<TunnelRuntimeSnapshot>({
    ...DEFAULT_TUNNEL_SNAPSHOT,
    binary: { ...DEFAULT_TUNNEL_SNAPSHOT.binary },
  });
  const tunnelMode = ref<TunnelMode>('external');
  const tunnelProtocol = ref<TunnelProtocol>('auto');
  const autoStartTunnel = ref<boolean>(true);
  const hasTunnelToken = ref<boolean>(false);
  const isTunnelBusy = ref<boolean>(false);
  const checkingCloudflaredUpdate = ref<boolean>(false);
  const requirePasscode = ref<boolean>(saved.requirePasscode ?? true);
  const passcode = ref<string>('');
  const fastAudioProxy = ref<boolean>(saved.fastAudioProxy ?? true);
  const keepAwake = ref<boolean>(saved.keepAwake ?? true);
  const minimizeToTray = ref<boolean>(saved.minimizeToTray ?? true);
  const activeSessions = ref<number>(0);
  const activeJobs = ref<number>(0);
  const cacheBytes = ref<number>(0);
  const logFilePath = ref<string>('');
  const logs = ref<WebActivityEvent[]>([]);
  const error = ref<string | null>(null);

  let initialized = false;
  let unlistenStatus: PlatformUnlisten | null = null;
  let unlistenLog: PlatformUnlisten | null = null;

  function persistCurrentPrefs() {
    savePrefs({
      port: port.value,
      bindMode: bindMode.value,
      requirePasscode: requirePasscode.value,
      fastAudioProxy: fastAudioProxy.value,
      keepAwake: keepAwake.value,
      minimizeToTray: minimizeToTray.value,
      externalUrl: externalUrl.value,
    });
  }

  function applyStatus(status: WebServerStatus) {
    running.value = status.running;
    if (status.port > 0) port.value = status.port;
    bindMode.value = status.bindMode === 'lan' ? 'lan' : 'localhost';
    localUrl.value = status.localUrl;
    lanUrl.value = status.lanUrl;
    if (status.externalUrl !== null && status.externalUrl !== undefined) {
      externalUrl.value = status.externalUrl;
    } else if (status.tunnel && status.tunnel.mode === 'external') {
      externalUrl.value = '';
    }
    effectiveTunnelUrl.value = status.effectiveTunnelUrl ?? null;
    if (status.orbstackOrigin) {
      orbstackOrigin.value = status.orbstackOrigin;
    }
    if (status.tunnel) {
      tunnel.value = status.tunnel;
      tunnelMode.value = status.tunnel.mode;
      tunnelProtocol.value = status.tunnel.protocol;
    }
    if (typeof status.autoStartTunnel === 'boolean') {
      autoStartTunnel.value = status.autoStartTunnel;
    }
    if (typeof status.hasTunnelToken === 'boolean') {
      hasTunnelToken.value = status.hasTunnelToken;
    }
    requirePasscode.value = status.requirePasscode;
    passcode.value = status.passcode;
    fastAudioProxy.value = status.fastAudioProxy;
    keepAwake.value = status.keepAwake;
    minimizeToTray.value = status.minimizeToTray;
    activeSessions.value = status.activeSessions;
    activeJobs.value = status.activeJobs;
    cacheBytes.value = status.cacheBytes;
    if (status.logFilePath) logFilePath.value = status.logFilePath;
    logs.value = status.logs;
  }

  function buildServerConfigPayload() {
    return {
      port: Number(port.value) || 48210,
      bindMode: bindMode.value,
      requirePasscode: requirePasscode.value,
      passcode: passcode.value || null,
      fastAudioProxy: fastAudioProxy.value,
      keepAwake: keepAwake.value,
      externalUrl: externalUrl.value.trim() || null,
    };
  }

  async function init() {
    if (!isDesktopHost() || initialized) return;
    initialized = true;

    unlistenStatus = await listenBackend<WebServerStatus>('web-server-status', (payload) => {
      applyStatus(payload);
    });
    unlistenLog = await listenBackend<WebActivityEvent>('web-server-log', (ev) => {
      const next = [...logs.value, ev];
      logs.value = next.length > 200 ? next.slice(next.length - 200) : next;
    });

    await invokeBackend<boolean>('set_minimize_to_tray', {
      enabled: minimizeToTray.value,
    }).catch(() => undefined);
    await refreshStatus();
  }

  async function refreshStatus() {
    if (!isDesktopHost()) return;
    try {
      const status = await invokeBackend<WebServerStatus>('get_web_server_status');
      applyStatus(status);
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function startServer() {
    if (!isDesktopHost()) return;
    isToggling.value = true;
    error.value = null;
    persistCurrentPrefs();
    try {
      const status = await invokeBackend<WebServerStatus>('start_web_server', {
        config: buildServerConfigPayload(),
      });
      applyStatus(status);
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      isToggling.value = false;
    }
  }

  async function stopServer() {
    if (!isDesktopHost()) return;
    isToggling.value = true;
    error.value = null;
    try {
      const status = await invokeBackend<WebServerStatus>('stop_web_server');
      applyStatus(status);
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      isToggling.value = false;
    }
  }

  async function toggleServer() {
    if (running.value) {
      await stopServer();
    } else {
      await startServer();
    }
  }

  async function updateTunnelSettings(params: {
    mode: TunnelMode;
    protocol: TunnelProtocol;
    autoStartTunnel: boolean;
    publicTunnelUrl?: string;
    tunnelToken?: string;
    clearTunnelToken?: boolean;
  }): Promise<boolean> {
    if (!isDesktopHost()) return false;
    error.value = null;
    if (params.publicTunnelUrl !== undefined) {
      externalUrl.value = params.publicTunnelUrl.trim();
      persistCurrentPrefs();
    }
    try {
      const status = await invokeBackend<WebServerStatus>('update_tunnel_settings', {
        mode: params.mode,
        protocol: params.protocol,
        autoStartTunnel: params.autoStartTunnel,
        publicTunnelUrl: params.publicTunnelUrl ?? null,
        tunnelToken: params.tunnelToken ?? null,
        clearTunnelToken: params.clearTunnelToken ?? false,
      });
      applyStatus(status);
      return true;
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  async function startTunnel(): Promise<boolean> {
    if (!isDesktopHost()) return false;
    isTunnelBusy.value = true;
    error.value = null;
    persistCurrentPrefs();
    try {
      const status = await invokeBackend<WebServerStatus>('start_tunnel', {
        serverConfig: buildServerConfigPayload(),
      });
      applyStatus(status);
      return true;
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      isTunnelBusy.value = false;
    }
  }

  async function stopTunnel(): Promise<void> {
    if (!isDesktopHost()) return;
    isTunnelBusy.value = true;
    error.value = null;
    try {
      const status = await invokeBackend<WebServerStatus>('stop_tunnel');
      applyStatus(status);
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      isTunnelBusy.value = false;
    }
  }

  async function installOrUpdateCloudflared(): Promise<boolean> {
    if (!isDesktopHost()) return false;
    isTunnelBusy.value = true;
    error.value = null;
    try {
      const status = await invokeBackend<WebServerStatus>('install_or_update_cloudflared');
      applyStatus(status);
      return true;
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      isTunnelBusy.value = false;
    }
  }

  async function checkCloudflaredUpdate(force = false): Promise<void> {
    if (!isDesktopHost() || checkingCloudflaredUpdate.value) return;
    checkingCloudflaredUpdate.value = true;
    try {
      const status = await invokeBackend<WebServerStatus>('check_cloudflared_update', { force });
      applyStatus(status);
    } catch {
      // Silently ignore offline or rate-limited release checks
    } finally {
      checkingCloudflaredUpdate.value = false;
    }
  }

  async function regeneratePasscode() {
    if (!isDesktopHost()) return;
    error.value = null;
    try {
      const status = await invokeBackend<WebServerStatus>('regenerate_web_passcode');
      applyStatus(status);
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function clearLogs() {
    if (!isDesktopHost()) return;
    try {
      const status = await invokeBackend<WebServerStatus>('clear_web_activity_logs');
      applyStatus(status);
    } catch {
      // Ignore
    }
  }

  async function clearCacheNow() {
    if (!isDesktopHost()) return;
    try {
      const status = await invokeBackend<WebServerStatus>('clear_web_cache_now');
      applyStatus(status);
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function updateMinimizeToTray(enabled: boolean) {
    minimizeToTray.value = enabled;
    persistCurrentPrefs();
    if (!isDesktopHost()) return;
    try {
      await invokeBackend<boolean>('set_minimize_to_tray', { enabled });
    } catch {
      // Ignore
    }
  }

  async function minimizeToTrayNow() {
    if (!isDesktopHost()) return;
    showWebServerModalRef.value = false;
    await invokeBackend('minimize_to_tray').catch(() => undefined);
  }

  async function revealLogFileInFinder() {
    if (!isDesktopHost() || !logFilePath.value) return;
    await invokeBackend('reveal_in_finder', { path: logFilePath.value }).catch(() => undefined);
  }

  function dispose() {
    unlistenStatus?.();
    unlistenLog?.();
    unlistenStatus = null;
    unlistenLog = null;
    initialized = false;
  }

  return {
    running,
    isToggling,
    port,
    bindMode,
    localUrl,
    lanUrl,
    externalUrl,
    effectiveTunnelUrl,
    orbstackOrigin,
    tunnel,
    tunnelMode,
    tunnelProtocol,
    autoStartTunnel,
    hasTunnelToken,
    isTunnelBusy,
    checkingCloudflaredUpdate,
    requirePasscode,
    passcode,
    fastAudioProxy,
    keepAwake,
    minimizeToTray,
    activeSessions,
    activeJobs,
    cacheBytes,
    logFilePath,
    logs,
    error,
    persistCurrentPrefs,
    init,
    refreshStatus,
    startServer,
    stopServer,
    toggleServer,
    updateTunnelSettings,
    startTunnel,
    stopTunnel,
    installOrUpdateCloudflared,
    checkCloudflaredUpdate,
    regeneratePasscode,
    clearLogs,
    clearCacheNow,
    updateMinimizeToTray,
    minimizeToTrayNow,
    revealLogFileInFinder,
    dispose,
  };
});
