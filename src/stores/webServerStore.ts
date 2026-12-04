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

export interface WebServerStatus {
  running: boolean;
  port: number;
  bindMode: 'localhost' | 'lan' | string;
  localUrl: string | null;
  lanUrl: string | null;
  externalUrl: string | null;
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
}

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
        config: {
          port: Number(port.value) || 48210,
          bindMode: bindMode.value,
          requirePasscode: requirePasscode.value,
          passcode: passcode.value || null,
          fastAudioProxy: fastAudioProxy.value,
          keepAwake: keepAwake.value,
          externalUrl: externalUrl.value.trim() || null,
        },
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
    regeneratePasscode,
    clearLogs,
    clearCacheNow,
    updateMinimizeToTray,
    minimizeToTrayNow,
    revealLogFileInFinder,
    dispose,
  };
});
