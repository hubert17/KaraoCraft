<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { encode as encodeQr } from 'uqr';
import {
  useWebServerStore,
  showWebServerModalRef,
  type TunnelMode,
  type TunnelProtocol,
} from '@/stores/webServerStore';
import { openExternalUrl } from '@/services/platform';
import { extractCloudflareTunnelToken } from '@/utils/tunnelToken';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import {
  Globe,
  Power,
  Copy,
  Check,
  RefreshCw,
  ExternalLink,
  KeyRound,
  Eye,
  EyeOff,
  Trash2,
  Minimize2,
  Activity,
  Server,
  HardDrive,
  Loader2,
  Wifi,
  Laptop,
  AlertCircle,
  AlertTriangle,
  Download,
  Play,
  Square,
  FolderOpen,
  X,
} from '@lucide/vue';

const webServer = useWebServerStore();
const showModal = showWebServerModalRef;
const activeTab = ref<'server' | 'logs'>('server');
const showPasscode = ref(true);
const copiedKey = ref<string | null>(null);

const draftMode = ref<TunnelMode>('external');
const draftProtocol = ref<TunnelProtocol>('auto');
const draftAutoStartTunnel = ref(true);
const draftExternalUrl = ref('');
const tokenInput = ref('');
const clearSavedToken = ref(false);
const showToken = ref(false);
const tokenExtractedNotice = ref(false);
const tunnelSavedNotice = ref(false);
const tunnelLocalError = ref<string | null>(null);
let tokenExtractedTimer = 0;

onMounted(() => {
  void webServer.init();
});

onBeforeUnmount(() => {
  clearTimeout(tokenExtractedTimer);
});

watch(showModal, async (open) => {
  if (open) {
    tunnelLocalError.value = null;
    tokenInput.value = '';
    clearSavedToken.value = false;
    showToken.value = false;
    tokenExtractedNotice.value = false;
    await webServer.refreshStatus();
    draftMode.value = webServer.tunnelMode;
    draftProtocol.value = webServer.tunnelProtocol;
    draftAutoStartTunnel.value = webServer.autoStartTunnel;
    draftExternalUrl.value = webServer.externalUrl;
    if (draftMode.value !== 'external') {
      void webServer.checkCloudflaredUpdate();
    }
  }
});

watch(draftMode, (mode) => {
  if (showModal.value && mode !== 'external') {
    void webServer.checkCloudflaredUpdate();
  }
});

const isTunnelRunningOrBusy = computed(() => {
  const s = webServer.tunnel.status;
  return s === 'downloading' || s === 'starting' || s === 'connected';
});

const tunnelBadge = computed(() => {
  const t = webServer.tunnel;
  switch (t.status) {
    case 'connected': {
      const parts = ['Connected'];
      if (t.readyConnections > 0) parts.push(`${t.readyConnections} conns`);
      if (t.activeProtocol) parts.push(t.activeProtocol);
      return {
        label: parts.join(' · '),
        cls: 'border-tint-emerald-border bg-tint-emerald text-tint-emerald-fg',
        dot: 'bg-emerald-500',
      };
    }
    case 'downloading':
      return {
        label:
          t.downloadProgressPct !== null
            ? `Downloading ${t.downloadProgressPct}%...`
            : 'Downloading cloudflared...',
        cls: 'border-tint-amber-border bg-tint-amber text-tint-amber-fg',
        dot: 'bg-amber-500 animate-pulse',
      };
    case 'starting':
      return {
        label: 'Connecting...',
        cls: 'border-tint-amber-border bg-tint-amber text-tint-amber-fg',
        dot: 'bg-amber-500 animate-pulse',
      };
    case 'error':
      return {
        label: 'Error',
        cls: 'border-tint-red-border bg-tint-red text-tint-red-fg',
        dot: 'bg-red-500',
      };
    case 'disabled':
    case 'stopped':
    default:
      return {
        label: 'Stopped',
        cls: 'border-border bg-surface-well text-muted-foreground',
        dot: 'bg-slate-400',
      };
  }
});

const binaryLabel = computed(() => {
  const bin = webServer.tunnel.binary;
  if (!bin?.installed) {
    return bin?.latestVersion
      ? `Not installed (latest v${bin.latestVersion}) — auto-downloads on start`
      : 'Not installed — auto-downloads on start';
  }
  const ver = bin.version ? `v${bin.version}` : 'installed';
  const src = bin.source === 'system' ? 'system PATH' : 'managed';
  return `${ver} · ${src}`;
});

const externalOriginDocker = computed(() => {
  const p = Number(webServer.port) || 48210;
  return `http://host.docker.internal:${p}`;
});

const externalOriginNative = computed(() => {
  const p = Number(webServer.port) || 48210;
  return `http://127.0.0.1:${p}`;
});

const displayedTunnelError = computed(() => {
  if (tunnelLocalError.value) return tunnelLocalError.value;
  if (draftMode.value !== 'external' && webServer.tunnel.lastError) {
    return webServer.tunnel.lastError;
  }
  return null;
});

function markTokenExtracted() {
  tokenExtractedNotice.value = true;
  clearTimeout(tokenExtractedTimer);
  tokenExtractedTimer = window.setTimeout(() => {
    tokenExtractedNotice.value = false;
  }, 4000);
}

function handleTokenPaste(e: ClipboardEvent) {
  const raw = e.clipboardData?.getData('text');
  if (!raw) return;
  const res = extractCloudflareTunnelToken(raw);
  if (res) {
    e.preventDefault();
    tokenInput.value = res.token;
    clearSavedToken.value = false;
    if (res.extractedFromCommand) {
      markTokenExtracted();
    } else {
      tokenExtractedNotice.value = false;
    }
  }
}

function handleTokenInput() {
  clearSavedToken.value = false;
  if (/\s/.test(tokenInput.value)) {
    const res = extractCloudflareTunnelToken(tokenInput.value);
    if (res && res.extractedFromCommand) {
      tokenInput.value = res.token;
      markTokenExtracted();
      return;
    }
  }
  tokenExtractedNotice.value = false;
}

function clearTokenField() {
  tokenInput.value = '';
  clearSavedToken.value = true;
  tokenExtractedNotice.value = false;
}

function useDetectedUrl(url: string) {
  draftExternalUrl.value = url;
}

async function applyTunnelSettings(): Promise<boolean> {
  tunnelLocalError.value = null;
  const ok = await webServer.updateTunnelSettings({
    mode: draftMode.value,
    protocol: draftProtocol.value,
    autoStartTunnel: draftAutoStartTunnel.value,
    publicTunnelUrl: draftExternalUrl.value,
    tunnelToken: tokenInput.value.trim() ? tokenInput.value : undefined,
    clearTunnelToken: clearSavedToken.value,
  });
  if (!ok) {
    tunnelLocalError.value = webServer.error ?? 'Failed saving tunnel settings.';
    return false;
  }
  tokenInput.value = '';
  clearSavedToken.value = false;
  return true;
}

async function saveTunnelSettings() {
  const ok = await applyTunnelSettings();
  if (ok) {
    tunnelSavedNotice.value = true;
    window.setTimeout(() => {
      tunnelSavedNotice.value = false;
    }, 1800);
  }
}

async function toggleTunnel() {
  tunnelLocalError.value = null;
  if (isTunnelRunningOrBusy.value) {
    await webServer.stopTunnel();
    return;
  }
  const saved = await applyTunnelSettings();
  if (!saved) return;
  const started = await webServer.startTunnel();
  if (!started) {
    tunnelLocalError.value = webServer.error ?? 'Failed starting Cloudflare tunnel.';
  }
}

async function handleInstallOrUpdateCloudflared() {
  tunnelLocalError.value = null;
  const ok = await webServer.installOrUpdateCloudflared();
  if (!ok) {
    tunnelLocalError.value = webServer.error ?? 'Failed downloading cloudflared.';
  }
}

const formattedCacheSize = computed(() => {
  const bytes = webServer.cacheBytes;
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
});

const preferredShareUrl = computed(() => {
  const ext = (webServer.effectiveTunnelUrl ?? '').trim().replace(/\/+$/, '');
  if (ext) return ext;
  if (webServer.lanUrl) return webServer.lanUrl;
  return webServer.localUrl || '';
});

const magicInviteUrl = computed(() => {
  const base = preferredShareUrl.value;
  if (!base) return '';
  if (!webServer.requirePasscode || !webServer.passcode) return base;
  return `${base}/?token=${encodeURIComponent(webServer.passcode)}`;
});

const qrData = computed(() => {
  const target = magicInviteUrl.value || preferredShareUrl.value;
  if (!target || !webServer.running) return null;
  try {
    const encoded = encodeQr(target, { border: 1, ecc: 'M' });
    const parts: string[] = [];
    for (let y = 0; y < encoded.size; y++) {
      for (let x = 0; x < encoded.size; x++) {
        if (encoded.data[y]?.[x]) {
          parts.push(`M${x} ${y}h1v1h-1z`);
        }
      }
    }
    return {
      size: encoded.size,
      path: parts.join(''),
    };
  } catch {
    return null;
  }
});

const reversedLogs = computed(() => [...webServer.logs].reverse());

async function copyText(key: string, value: string) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    copiedKey.value = key;
    setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null;
    }, 1800);
  } catch {
    // Fallback ignored
  }
}

function formatLogTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function categoryBadgeClass(cat: string): string {
  switch (cat) {
    case 'auth':
      return 'bg-amber-500/20 text-amber-300 border-amber-400/30';
    case 'tunnel':
      return 'bg-orange-500/20 text-orange-300 border-orange-400/30';
    case 'upload':
      return 'bg-sky-500/20 text-sky-300 border-sky-400/30';
    case 'job':
      return 'bg-purple-500/20 text-purple-300 border-purple-400/30';
    case 'zip':
      return 'bg-indigo-500/20 text-indigo-300 border-indigo-400/30';
    case 'export':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-400/30';
    case 'cache':
      return 'bg-teal-500/20 text-teal-300 border-teal-400/30';
    default:
      return 'bg-slate-600/40 text-slate-200 border-slate-500/40';
  }
}
</script>

<template>
  <Dialog :open="showModal" @update:open="showModal = $event">
    <DialogContent
      :show-close-button="false"
      class="sm:max-w-3xl flex flex-col max-h-[88vh] overflow-hidden p-0 rounded-2xl bg-card border-border text-foreground shadow-2xl gap-0"
    >
      <!-- Top-Right Minimize to Tray & Close Buttons -->
      <div class="absolute top-5 right-5 z-20 flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="webServer.minimizeToTrayNow()"
              aria-label="Hide to Menu Bar (Minimize to Tray)"
              class="cursor-pointer rounded-xl p-1.5 text-muted-foreground opacity-80 transition-colors hover:bg-surface-hover hover:text-foreground hover:opacity-100 focus:ring-2 focus:ring-ring focus:outline-hidden"
            >
              <Minimize2 class="w-5 h-5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Hide to Menu Bar (Minimize to Tray)</TooltipContent>
        </Tooltip>

        <DialogClose
          data-slot="dialog-close"
          class="cursor-pointer rounded-xl p-1.5 text-muted-foreground opacity-80 transition-colors hover:bg-surface-hover hover:text-foreground hover:opacity-100 focus:ring-2 focus:ring-ring focus:outline-hidden"
        >
          <X class="w-5 h-5" />
          <span class="sr-only">Close</span>
        </DialogClose>
      </div>

      <!-- Sticky Header -->
      <DialogHeader class="shrink-0 px-6 pt-5 pb-4 pr-24 border-b border-border bg-card text-left gap-0">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div
              class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border"
              :class="
                webServer.running
                  ? 'bg-tint-emerald border-tint-emerald-border text-tint-emerald-icon'
                  : 'bg-surface-well border-border text-muted-foreground'
              "
            >
              <Globe class="w-5 h-5" />
            </div>
            <div>
              <div class="flex items-center gap-2">
                <DialogTitle class="text-xl font-bold text-foreground leading-none">
                  Web Server &amp; Cloudflare Tunnel
                </DialogTitle>
                <span
                  class="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border"
                  :class="
                    webServer.running
                      ? 'bg-tint-emerald text-tint-emerald-fg border-tint-emerald-border'
                      : 'bg-surface-well text-muted-foreground border-border'
                  "
                >
                  <span
                    class="w-1.5 h-1.5 rounded-full"
                    :class="webServer.running ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'"
                  ></span>
                  {{ webServer.running ? `Live :${webServer.port}` : 'Stopped' }}
                </span>
              </div>
              <DialogDescription class="text-xs text-muted-foreground mt-1">
                Serve KaraoCraft directly from this Mac to LAN browsers or your cloudflared tunnel.
              </DialogDescription>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              :disabled="webServer.isToggling"
              @click="webServer.toggleServer()"
              class="h-9 rounded-xl text-xs font-bold px-4 shadow-xs cursor-pointer"
              :class="
                webServer.running
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'bg-brand-purple hover:bg-brand-purpleHover text-white'
              "
            >
              <Loader2 v-if="webServer.isToggling" class="w-3.5 h-3.5 animate-spin" />
              <Power v-else class="w-3.5 h-3.5" />
              <span>{{ webServer.running ? 'Stop Server' : 'Start Server' }}</span>
            </Button>
          </div>
        </div>

        <!-- Live Telemetry Pills -->
        <div class="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span class="inline-flex items-center gap-1.5 bg-surface-well text-ink-secondary px-2.5 py-1 rounded-lg font-medium">
            <Laptop class="w-3.5 h-3.5 text-muted-foreground" />
            <span>{{ webServer.activeSessions }} active session{{ webServer.activeSessions === 1 ? '' : 's' }}</span>
          </span>
          <span class="inline-flex items-center gap-1.5 bg-surface-well text-ink-secondary px-2.5 py-1 rounded-lg font-medium">
            <Server class="w-3.5 h-3.5 text-brand-ink" />
            <span>{{ webServer.activeJobs }} running job{{ webServer.activeJobs === 1 ? '' : 's' }}</span>
          </span>
          <span class="inline-flex items-center gap-1.5 bg-surface-well text-ink-secondary px-2.5 py-1 rounded-lg font-medium">
            <HardDrive class="w-3.5 h-3.5 text-tint-sky-icon" />
            <span>Cache: {{ formattedCacheSize }} (90m idle TTL)</span>
          </span>
        </div>
      </DialogHeader>

      <!-- Tabs Body -->
      <Tabs
        v-model="activeTab"
        class="flex-1 min-h-0 flex flex-col overflow-hidden"
      >
        <div class="shrink-0 px-6 pt-3 pb-2 border-b border-border bg-surface-subtle">
          <TabsList class="grid w-full max-w-sm grid-cols-2 rounded-xl bg-surface-well p-1">
            <TabsTrigger
              value="server"
              class="rounded-lg text-xs font-bold cursor-pointer data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs"
            >
              <Globe class="w-3.5 h-3.5 mr-1.5" />
              Server &amp; Access
            </TabsTrigger>
            <TabsTrigger
              value="logs"
              class="rounded-lg text-xs font-bold cursor-pointer data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs"
            >
              <Activity class="w-3.5 h-3.5 mr-1.5" />
              Activity Log
              <span
                v-if="webServer.logs.length > 0"
                class="ml-1.5 px-1.5 py-0.2 rounded-full bg-foreground text-background text-[10px] font-mono"
              >
                {{ webServer.logs.length }}
              </span>
            </TabsTrigger>
          </TabsList>
        </div>

        <!-- Tab 1: Server & Access -->
        <TabsContent
          value="server"
          class="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4 mt-0"
        >
          <div
            v-if="webServer.error"
            class="bg-tint-red border border-tint-red-border rounded-xl px-4 py-2.5 text-xs font-medium text-tint-red-fg flex items-center gap-2 select-text"
          >
            <AlertCircle class="w-4 h-4 text-tint-red-icon shrink-0" />
            <span>{{ webServer.error }}</span>
          </div>

          <!-- Network & Binding Settings -->
          <div class="bg-surface-subtle border border-border rounded-2xl p-4 space-y-3">
            <div class="flex items-center justify-between">
              <h4 class="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Network &amp; Tunnel Origin
              </h4>
              <span v-if="webServer.running" class="text-[11px] font-medium text-tint-amber-fg">
                Stop server to change port or bind scope
              </span>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label class="block text-xs font-semibold text-ink-secondary mb-1">Port</label>
                <input
                  v-model.number="webServer.port"
                  :disabled="webServer.running"
                  type="number"
                  min="1024"
                  max="65535"
                  @change="webServer.persistCurrentPrefs()"
                  class="w-full h-9 rounded-lg border border-input bg-surface-input px-3 text-sm font-mono text-foreground disabled:bg-surface-well disabled:text-muted-foreground"
                />
              </div>

              <div class="sm:col-span-2">
                <label class="block text-xs font-semibold text-ink-secondary mb-1">
                  Bind Scope
                </label>
              <div class="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  :disabled="webServer.running"
                  @click="webServer.bindMode = 'localhost'; webServer.persistCurrentPrefs()"
                  class="h-9 rounded-lg border text-xs font-semibold px-3 flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  :class="
                    webServer.bindMode === 'localhost'
                      ? 'bg-brand-purple text-white border-brand-purple'
                      : 'bg-card text-ink-secondary border-input hover:bg-surface-hover'
                  "
                >
                  <Laptop class="w-3.5 h-3.5" />
                  <span>Localhost (127.0.0.1)</span>
                </button>
                <button
                  type="button"
                  :disabled="webServer.running"
                  @click="webServer.bindMode = 'lan'; webServer.persistCurrentPrefs()"
                  class="h-9 rounded-lg border text-xs font-semibold px-3 flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  :class="
                    webServer.bindMode === 'lan'
                      ? 'bg-brand-purple text-white border-brand-purple'
                      : 'bg-card text-ink-secondary border-input hover:bg-surface-hover'
                  "
                >
                  <Wifi class="w-3.5 h-3.5" />
                  <span>LAN + External (0.0.0.0)</span>
                </button>
              </div>
            </div>
          </div>
          </div>

          <!-- Managed Cloudflare Tunnel (3 Modes) -->
          <div class="bg-surface-subtle border border-border rounded-2xl p-4 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 class="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Cloudflare Tunnel (HTTPS)
                </h4>
                <p class="text-[11px] text-muted-foreground mt-0.5">
                  Run the managed <code class="text-brand-ink font-semibold">cloudflared</code> sidecar inside KaraoCraft or use an external tunnel.
                </p>
              </div>
              <span
                v-if="draftMode !== 'external'"
                class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
                :class="tunnelBadge.cls"
              >
                <span class="h-1.5 w-1.5 rounded-full" :class="tunnelBadge.dot" />
                <span>{{ tunnelBadge.label }}</span>
              </span>
            </div>

            <!-- 3-Mode Segmented Control -->
            <div class="grid grid-cols-3 gap-1.5 rounded-xl border border-border bg-surface-well p-1">
              <button
                type="button"
                @click="draftMode = 'managedToken'"
                class="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer"
                :class="
                  draftMode === 'managedToken'
                    ? 'bg-card text-brand-ink shadow-xs border border-border'
                    : 'text-muted-foreground hover:text-foreground'
                "
              >
                Built-in Token
              </button>
              <button
                type="button"
                @click="draftMode = 'quickTunnel'"
                class="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer"
                :class="
                  draftMode === 'quickTunnel'
                    ? 'bg-card text-brand-ink shadow-xs border border-border'
                    : 'text-muted-foreground hover:text-foreground'
                "
              >
                Quick Tunnel
              </button>
              <button
                type="button"
                @click="draftMode = 'external'"
                class="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer"
                :class="
                  draftMode === 'external'
                    ? 'bg-card text-brand-ink shadow-xs border border-border'
                    : 'text-muted-foreground hover:text-foreground'
                "
              >
                External
              </button>
            </div>

            <!-- External Mode -->
            <template v-if="draftMode === 'external'">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div class="rounded-xl border border-border bg-card px-3 py-2 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-[10px] font-bold uppercase tracking-wider text-ink-subtle">
                      OrbStack / Docker Origin
                    </div>
                    <code class="text-xs font-mono text-tint-sky-fg truncate block">{{ externalOriginDocker }}</code>
                  </div>
                  <button
                    type="button"
                    @click="copyText('docker-origin', externalOriginDocker)"
                    class="p-1.5 rounded-lg hover:bg-surface-hover text-muted-foreground cursor-pointer shrink-0"
                    title="Copy Docker/OrbStack origin"
                  >
                    <Check v-if="copiedKey === 'docker-origin'" class="w-3.5 h-3.5 text-tint-emerald-icon" />
                    <Copy v-else class="w-3.5 h-3.5" />
                  </button>
                </div>

                <div class="rounded-xl border border-border bg-card px-3 py-2 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-[10px] font-bold uppercase tracking-wider text-ink-subtle">
                      System cloudflared Origin
                    </div>
                    <code class="text-xs font-mono text-ink-secondary truncate block">{{ externalOriginNative }}</code>
                  </div>
                  <button
                    type="button"
                    @click="copyText('native-origin', externalOriginNative)"
                    class="p-1.5 rounded-lg hover:bg-surface-hover text-muted-foreground cursor-pointer shrink-0"
                    title="Copy native origin"
                  >
                    <Check v-if="copiedKey === 'native-origin'" class="w-3.5 h-3.5 text-tint-emerald-icon" />
                    <Copy v-else class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div class="flex flex-wrap items-end gap-2">
                <div class="flex-1 min-w-[220px]">
                  <label class="block text-xs font-semibold text-ink-secondary mb-1">
                    External Tunnel URL <span class="font-normal text-ink-subtle">(optional — double-click to fill default)</span>
                  </label>
                  <input
                    v-model="draftExternalUrl"
                    type="url"
                    placeholder="https://karaocraft.bernardgabon.com"
                    @dblclick="draftExternalUrl = 'https://karaocraft.bernardgabon.com'"
                    class="w-full h-9 rounded-lg border border-input bg-surface-input px-3 text-sm font-mono text-foreground placeholder:text-ink-subtle"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  @click="saveTunnelSettings()"
                  class="h-9 rounded-lg border-input bg-card text-xs font-semibold cursor-pointer"
                >
                  <Check v-if="tunnelSavedNotice" class="w-3.5 h-3.5 text-tint-emerald-icon" />
                  <span>{{ tunnelSavedNotice ? 'Applied' : 'Apply' }}</span>
                </Button>
              </div>
            </template>

            <!-- Managed Sidecar Modes (Built-in Token or Quick Tunnel) -->
            <template v-else>
              <!-- Built-in Token Fields -->
              <template v-if="draftMode === 'managedToken'">
                <div>
                  <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <span class="text-xs font-semibold text-ink-secondary">
                      Cloudflare Tunnel Token
                      <span
                        v-if="webServer.hasTunnelToken && !clearSavedToken"
                        class="ml-1 text-tint-emerald-icon font-semibold"
                      >
                        (saved)
                      </span>
                      <span
                        v-if="tokenExtractedNotice"
                        class="ml-1.5 rounded bg-tint-emerald border border-tint-emerald-border px-1.5 py-0.5 text-[10px] font-semibold text-tint-emerald-fg"
                      >
                        Token extracted
                      </span>
                    </span>
                    <button
                      v-if="webServer.hasTunnelToken && !clearSavedToken"
                      type="button"
                      class="text-[11px] font-medium text-muted-foreground hover:text-tint-red-icon cursor-pointer"
                      @click="clearTokenField"
                    >
                      Clear saved token
                    </button>
                  </div>
                  <div class="relative">
                    <input
                      v-model="tokenInput"
                      :type="showToken ? 'text' : 'password'"
                      autocomplete="off"
                      spellcheck="false"
                      :placeholder="
                        webServer.hasTunnelToken && !clearSavedToken
                          ? '•••••••• (saved — paste command or new token to replace)'
                          : 'Paste any cloudflared command or tunnel token'
                      "
                      class="w-full h-9 rounded-lg border border-input bg-surface-input pl-3 pr-9 font-mono text-xs text-foreground placeholder:text-ink-subtle"
                      @paste="handleTokenPaste"
                      @input="handleTokenInput"
                    />
                    <button
                      type="button"
                      :aria-label="showToken ? 'Hide token' : 'Show token'"
                      :title="showToken ? 'Hide token' : 'Show token'"
                      class="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-subtle hover:bg-surface-hover hover:text-foreground cursor-pointer"
                      @click="showToken = !showToken"
                    >
                      <component :is="showToken ? EyeOff : Eye" class="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p class="mt-1 text-[11px] text-muted-foreground">
                    Paste any Cloudflare Zero Trust command (macOS, Windows, Debian/Red Hat, Docker <code class="text-ink-secondary">--token</code>) or raw token — stored in <code class="text-ink-secondary">.secrets.json</code> (0600) and passed via <code class="text-ink-secondary">TUNNEL_TOKEN</code> env var.
                  </p>
                </div>

                <!-- Ingress warning banner -->
                <div
                  v-if="webServer.tunnel.ingressWarning"
                  class="flex items-start gap-2 rounded-xl border border-tint-amber-border bg-tint-amber px-3 py-2 text-xs text-tint-amber-fg"
                >
                  <AlertTriangle class="mt-0.5 w-4 h-4 shrink-0 text-tint-amber-icon" />
                  <span>{{ webServer.tunnel.ingressWarning }}</span>
                </div>

                <div>
                  <div class="flex items-center justify-between gap-2 mb-1">
                    <span class="text-xs font-semibold text-ink-secondary">
                      Public Tunnel URL <span class="font-normal text-ink-subtle">(optional override)</span>
                    </span>
                    <button
                      v-if="
                        webServer.tunnel.mode === 'managedToken' &&
                        webServer.tunnel.activeUrl &&
                        draftExternalUrl.trim() !== webServer.tunnel.activeUrl
                      "
                      type="button"
                      class="rounded-md border border-tint-sky-border bg-tint-sky px-2 py-0.5 text-[11px] font-medium text-tint-sky-fg hover:bg-tint-sky-hover cursor-pointer"
                      @click="useDetectedUrl(webServer.tunnel.activeUrl!)"
                    >
                      Use detected: {{ webServer.tunnel.activeUrl }}
                    </button>
                  </div>
                  <input
                    v-model="draftExternalUrl"
                    type="url"
                    :placeholder="
                      webServer.tunnel.mode === 'managedToken' && webServer.tunnel.activeUrl
                        ? `${webServer.tunnel.activeUrl} (auto-detected)`
                        : 'https://karaocraft.yourdomain.com (auto-detected on connect)'
                    "
                    class="w-full h-9 rounded-lg border border-input bg-surface-input px-3 text-sm font-mono text-foreground placeholder:text-ink-subtle"
                  />
                </div>
              </template>

              <!-- Quick Tunnel Info -->
              <template v-else>
                <div class="rounded-xl border border-border bg-card p-3 text-xs space-y-2">
                  <p class="text-ink-secondary">
                    1-click zero-account instant HTTPS tunnel (<code class="text-tint-sky-fg font-semibold">*.trycloudflare.com</code>). The temporary URL rotates each time the tunnel restarts.
                  </p>
                  <div
                    v-if="webServer.tunnel.mode === 'quickTunnel' && webServer.tunnel.activeUrl"
                    class="flex items-center justify-between gap-2 rounded-lg border border-tint-emerald-border bg-tint-emerald px-2.5 py-1.5"
                  >
                    <code class="truncate font-mono text-xs text-tint-emerald-fg select-all">
                      {{ webServer.tunnel.activeUrl }}
                    </code>
                    <button
                      type="button"
                      class="inline-flex shrink-0 items-center gap-1 rounded-md border border-tint-emerald-border bg-card px-2 py-1 text-[11px] font-medium text-tint-emerald-fg hover:bg-tint-emerald-hover cursor-pointer"
                      @click="copyText('quick-tunnel', webServer.tunnel.activeUrl!)"
                    >
                      <component :is="copiedKey === 'quick-tunnel' ? Check : Copy" class="w-3 h-3" />
                      <span>{{ copiedKey === 'quick-tunnel' ? 'Copied' : 'Copy' }}</span>
                    </button>
                  </div>
                </div>
              </template>

              <!-- Protocol, Auto-start & Start/Stop Controls -->
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <div>
                  <label class="block text-xs font-semibold text-ink-secondary mb-1">Transport Protocol</label>
                  <select
                    v-model="draftProtocol"
                    class="w-full h-9 rounded-lg border border-input bg-surface-input px-3 text-xs text-foreground"
                  >
                    <option value="auto">Auto (QUIC + HTTP/2 fallback)</option>
                    <option value="http2">HTTP/2 (TCP 443 · strict firewalls)</option>
                    <option value="quic">QUIC (UDP 7844)</option>
                  </select>
                </div>

                <label class="flex items-center gap-2 h-9 text-xs font-medium text-ink-secondary cursor-pointer">
                  <input
                    v-model="draftAutoStartTunnel"
                    type="checkbox"
                    class="rounded border-input accent-brand-purple"
                  />
                  <span>Auto-start tunnel with server</span>
                </label>
              </div>

              <!-- Binary Status + Actions -->
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs">
                <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span class="font-semibold text-ink-secondary">cloudflared:</span>
                  <span class="text-muted-foreground">{{ binaryLabel }}</span>
                  <span
                    v-if="webServer.checkingCloudflaredUpdate"
                    class="text-[11px] text-ink-subtle"
                  >
                    Checking...
                  </span>
                  <span
                    v-else-if="webServer.tunnel.binary.updateAvailable && webServer.tunnel.binary.latestVersion"
                    class="rounded bg-tint-amber border border-tint-amber-border px-1.5 py-0.5 text-[10px] font-semibold text-tint-amber-fg"
                  >
                    Update v{{ webServer.tunnel.binary.latestVersion }}
                  </span>
                  <span
                    v-else-if="
                      webServer.tunnel.binary.installed &&
                      webServer.tunnel.binary.latestVersion &&
                      !webServer.tunnel.binary.updateAvailable
                    "
                    class="rounded bg-tint-emerald border border-tint-emerald-border px-1.5 py-0.5 text-[10px] font-semibold text-tint-emerald-fg"
                  >
                    Up to date
                  </span>
                </div>

                <div class="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="webServer.isTunnelBusy"
                    @click="handleInstallOrUpdateCloudflared"
                    class="h-8 rounded-lg border-input bg-card text-[11px] font-semibold cursor-pointer"
                  >
                    <Download class="w-3 h-3" />
                    <span>
                      {{
                        webServer.tunnel.binary.updateAvailable && webServer.tunnel.binary.latestVersion
                          ? `Update v${webServer.tunnel.binary.latestVersion}`
                          : webServer.tunnel.binary.installed
                            ? 'Update'
                            : 'Download'
                      }}
                    </span>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="webServer.isTunnelBusy"
                    @click="saveTunnelSettings"
                    class="h-8 rounded-lg border-input bg-card text-[11px] font-semibold cursor-pointer"
                  >
                    <Check v-if="tunnelSavedNotice" class="w-3 h-3 text-tint-emerald-icon" />
                    <span>{{ tunnelSavedNotice ? 'Saved' : 'Save' }}</span>
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    :disabled="webServer.isTunnelBusy"
                    @click="toggleTunnel"
                    class="h-8 rounded-lg text-xs font-bold px-3 cursor-pointer"
                    :class="
                      isTunnelRunningOrBusy
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    "
                  >
                    <Loader2 v-if="webServer.tunnel.status === 'downloading'" class="w-3.5 h-3.5 animate-spin" />
                    <Square v-else-if="isTunnelRunningOrBusy" class="w-3 h-3" />
                    <Play v-else class="w-3 h-3" />
                    <span>
                      {{
                        isTunnelRunningOrBusy
                          ? webServer.tunnel.mode !== draftMode
                            ? 'Stop Active Tunnel'
                            : 'Stop Tunnel'
                          : draftMode === 'quickTunnel'
                            ? 'Start Quick Tunnel'
                            : 'Start Tunnel'
                      }}
                    </span>
                  </Button>
                </div>
              </div>
            </template>

            <div
              v-if="displayedTunnelError"
              class="bg-tint-red border border-tint-red-border rounded-xl px-3 py-2 text-xs font-medium text-tint-red-fg flex items-center gap-2 select-text"
            >
              <AlertCircle class="w-4 h-4 text-tint-red-icon shrink-0" />
              <span>{{ displayedTunnelError }}</span>
            </div>
          </div>

          <!-- Active URLs & QR Code (when running) -->
          <div
            v-if="webServer.running"
            class="bg-tint-emerald/60 border border-tint-emerald-border rounded-2xl p-4 flex flex-col sm:flex-row gap-4 items-center"
          >
            <div class="flex-1 min-w-0 w-full space-y-2.5">
              <div
                v-if="webServer.effectiveTunnelUrl"
                class="flex items-center justify-between gap-2 bg-card border border-tint-emerald-border rounded-xl px-3 py-2"
              >
                <div class="min-w-0">
                  <div class="text-[10px] font-bold uppercase tracking-wider text-tint-emerald-icon">
                    Public Tunnel URL
                  </div>
                  <div class="text-xs font-mono text-tint-emerald-strong truncate select-all">
                    {{ webServer.effectiveTunnelUrl }}
                  </div>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    @click="copyText('tunnel-url', webServer.effectiveTunnelUrl!)"
                    class="p-1.5 rounded-lg hover:bg-surface-hover text-muted-foreground cursor-pointer"
                    title="Copy Public Tunnel URL"
                  >
                    <Check v-if="copiedKey === 'tunnel-url'" class="w-3.5 h-3.5 text-tint-emerald-icon" />
                    <Copy v-else class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    @click="openExternalUrl(magicInviteUrl || webServer.effectiveTunnelUrl!)"
                    class="p-1.5 rounded-lg hover:bg-surface-hover text-muted-foreground cursor-pointer"
                    title="Open Public Tunnel in Browser"
                  >
                    <ExternalLink class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div v-if="webServer.localUrl" class="flex items-center justify-between gap-2 bg-card border border-tint-emerald-border/70 rounded-xl px-3 py-2">
                <div class="min-w-0">
                  <div class="text-[10px] font-bold uppercase tracking-wider text-ink-subtle">Local URL (Point cloudflared here)</div>
                  <div class="text-xs font-mono text-foreground truncate select-all">{{ webServer.localUrl }}</div>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    @click="copyText('local', webServer.localUrl!)"
                    class="p-1.5 rounded-lg hover:bg-surface-hover text-muted-foreground cursor-pointer"
                    title="Copy Local URL"
                  >
                    <Check v-if="copiedKey === 'local'" class="w-3.5 h-3.5 text-tint-emerald-icon" />
                    <Copy v-else class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    @click="openExternalUrl(magicInviteUrl || webServer.localUrl!)"
                    class="p-1.5 rounded-lg hover:bg-surface-hover text-muted-foreground cursor-pointer"
                    title="Open in Browser"
                  >
                    <ExternalLink class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div v-if="webServer.lanUrl" class="flex items-center justify-between gap-2 bg-card border border-tint-emerald-border/70 rounded-xl px-3 py-2">
                <div class="min-w-0">
                  <div class="text-[10px] font-bold uppercase tracking-wider text-ink-subtle">LAN Wi-Fi URL</div>
                  <div class="text-xs font-mono text-foreground truncate select-all">{{ webServer.lanUrl }}</div>
                </div>
                <button
                  type="button"
                  @click="copyText('lan', webServer.lanUrl!)"
                  class="p-1.5 rounded-lg hover:bg-surface-hover text-muted-foreground cursor-pointer shrink-0"
                  title="Copy LAN URL"
                >
                  <Check v-if="copiedKey === 'lan'" class="w-3.5 h-3.5 text-tint-emerald-icon" />
                  <Copy v-else class="w-3.5 h-3.5" />
                </button>
              </div>

              <div class="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  @click="copyText('magic', magicInviteUrl)"
                  class="h-8 rounded-lg bg-card border-tint-emerald-border text-tint-emerald-strong hover:bg-tint-emerald-hover text-xs font-semibold cursor-pointer"
                >
                  <Check v-if="copiedKey === 'magic'" class="w-3.5 h-3.5 text-tint-emerald-icon" />
                  <Copy v-else class="w-3.5 h-3.5" />
                  <span>{{ copiedKey === 'magic' ? 'Copied Magic Link!' : 'Copy Magic Invite Link' }}</span>
                </Button>
              </div>
            </div>

            <!-- Inline SVG QR Code (Protected white quiet-zone for camera scanning) -->
            <div
              v-if="qrData"
              class="shrink-0 bg-white p-2 rounded-xl border border-border shadow-xs flex flex-col items-center"
            >
              <svg
                :viewBox="`0 0 ${qrData.size} ${qrData.size}`"
                class="w-24 h-24 text-slate-900"
                shape-rendering="crispEdges"
              >
                <rect width="100%" height="100%" fill="white" />
                <path :d="qrData.path" fill="currentColor" />
              </svg>
              <span class="text-[10px] font-medium text-slate-600 mt-1">Scan to open</span>
            </div>
          </div>

          <!-- Access Passcode Card -->
          <div class="bg-surface-subtle border border-border rounded-2xl p-4 space-y-3">
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <KeyRound class="w-4 h-4 text-brand-ink" />
                <span class="text-sm font-bold text-foreground">Access Passcode</span>
              </div>
              <label class="inline-flex items-center gap-2 text-xs font-semibold text-ink-secondary cursor-pointer">
                <input
                  v-model="webServer.requirePasscode"
                  :disabled="webServer.running"
                  type="checkbox"
                  @change="webServer.persistCurrentPrefs()"
                  class="rounded border-input accent-brand-purple"
                />
                <span>Require Passcode</span>
              </label>
            </div>

            <div v-if="webServer.requirePasscode" class="flex flex-wrap items-center gap-2">
              <div class="flex-1 min-w-[160px] flex items-center justify-between bg-surface-input border border-input rounded-xl px-3 py-2">
                <span class="font-mono font-bold text-base tracking-widest text-foreground select-all">
                  {{ showPasscode ? (webServer.passcode || 'Auto-generated') : '••••-••••' }}
                </span>
                <button
                  type="button"
                  @click="showPasscode = !showPasscode"
                  class="text-ink-subtle hover:text-foreground p-1 cursor-pointer"
                  :aria-label="showPasscode ? 'Hide Passcode' : 'Show Passcode'"
                >
                  <EyeOff v-if="showPasscode" class="w-4 h-4" />
                  <Eye v-else class="w-4 h-4" />
                </button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                @click="copyText('passcode', webServer.passcode)"
                class="h-10 rounded-xl border-input bg-card cursor-pointer"
              >
                <Check v-if="copiedKey === 'passcode'" class="w-4 h-4 text-tint-emerald-icon" />
                <Copy v-else class="w-4 h-4" />
                <span>Copy</span>
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                @click="webServer.regeneratePasscode()"
                class="h-10 rounded-xl border-input bg-card cursor-pointer"
              >
                <RefreshCw class="w-4 h-4" />
                <span>Regenerate</span>
              </Button>
            </div>
          </div>

          <!-- Studio Host Options & Cache -->
          <div class="bg-surface-subtle border border-border rounded-2xl p-4 space-y-2.5">
            <div class="flex items-center justify-between">
              <h4 class="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Performance &amp; Cache
              </h4>
              <button
                type="button"
                @click="webServer.clearCacheNow()"
                class="inline-flex items-center gap-1 text-xs font-semibold text-brand-ink hover:underline cursor-pointer"
              >
                <Trash2 class="w-3.5 h-3.5" />
                <span>Clear Asset Cache Now</span>
              </button>
            </div>

            <label class="flex items-start gap-2.5 text-xs text-ink-secondary cursor-pointer">
              <input
                v-model="webServer.fastAudioProxy"
                :disabled="webServer.running"
                type="checkbox"
                @change="webServer.persistCurrentPrefs()"
                class="mt-0.5 rounded border-input accent-brand-purple"
              />
              <span>
                <strong class="text-foreground">Fast Web Audio Proxy (Opus 64 kbps)</strong> — streams ~1.9 MB Opus previews to browsers while keeping lossless masters on your Mac for AI alignment, MP4 export, and <code>.karaocraft.zip</code> saves.
              </span>
            </label>

            <label class="flex items-start gap-2.5 text-xs text-ink-secondary cursor-pointer">
              <input
                v-model="webServer.keepAwake"
                :disabled="webServer.running"
                type="checkbox"
                @change="webServer.persistCurrentPrefs()"
                class="mt-0.5 rounded border-input accent-brand-purple"
              />
              <span>
                <strong class="text-foreground">Keep Mac Awake while hosting</strong> — prevents macOS idle sleep during remote renders.
              </span>
            </label>
          </div>
        </TabsContent>

        <!-- Tab 2: Activity Log -->
        <TabsContent
          value="logs"
          class="flex-1 min-h-0 flex flex-col px-6 py-4 space-y-3 mt-0 overflow-hidden"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div class="min-w-0 flex-1">
              <div class="text-xs font-medium text-ink-secondary">
                Persisted in temp log file (manual delete only; up to 200 entries shown).
              </div>
              <div
                v-if="webServer.logFilePath"
                class="text-[11px] font-mono text-ink-subtle truncate select-all mt-0.5"
                :title="webServer.logFilePath"
              >
                {{ webServer.logFilePath }}
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <Button
                v-if="webServer.logFilePath"
                type="button"
                variant="outline"
                size="sm"
                :disabled="webServer.logs.length === 0"
                @click="webServer.revealLogFileInFinder()"
                class="h-8 rounded-lg text-xs cursor-pointer"
              >
                <FolderOpen class="w-3.5 h-3.5" />
                <span>Reveal File</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                @click="webServer.clearLogs()"
                class="h-8 rounded-lg text-xs cursor-pointer"
              >
                <Trash2 class="w-3.5 h-3.5" />
                <span>Clear Logs</span>
              </Button>
            </div>
          </div>

          <div class="flex-1 min-h-[280px] overflow-y-auto rounded-xl bg-slate-950 text-slate-100 p-3 font-mono text-xs space-y-1.5 border border-border">
            <div
              v-if="reversedLogs.length === 0"
              class="h-full flex items-center justify-center text-slate-500 py-12"
            >
              No activity recorded yet. Start the web server to monitor connections and jobs.
            </div>
            <div
              v-for="ev in reversedLogs"
              :key="ev.id"
              class="flex items-start gap-2 leading-relaxed border-b border-slate-800/60 pb-1 last:border-b-0"
            >
              <span class="text-slate-500 shrink-0">{{ formatLogTime(ev.timestampMs) }}</span>
              <span
                class="uppercase text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0"
                :class="categoryBadgeClass(ev.category)"
              >
                {{ ev.category }}
              </span>
              <span class="text-slate-400 shrink-0 max-w-[120px] truncate" :title="ev.clientIp">
                {{ ev.clientIp }}
              </span>
              <span
                class="break-words select-text"
                :class="
                  ev.level === 'error'
                    ? 'text-red-300'
                    : ev.level === 'warn'
                      ? 'text-amber-300'
                      : 'text-slate-100'
                "
              >
                {{ ev.message }}
              </span>
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </DialogContent>
  </Dialog>
</template>
