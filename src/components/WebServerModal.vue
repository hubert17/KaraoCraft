<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { encode as encodeQr } from 'uqr';
import {
  useWebServerStore,
  showWebServerModalRef,
} from '@/stores/webServerStore';
import { openExternalUrl } from '@/services/platform';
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
  FolderOpen,
  X,
} from '@lucide/vue';

const webServer = useWebServerStore();
const showModal = showWebServerModalRef;
const activeTab = ref<'server' | 'logs'>('server');
const showPasscode = ref(true);
const copiedKey = ref<string | null>(null);

onMounted(() => {
  void webServer.init();
});

watch(showModal, (open) => {
  if (open) {
    void webServer.refreshStatus();
  }
});

const formattedCacheSize = computed(() => {
  const bytes = webServer.cacheBytes;
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
});

const preferredShareUrl = computed(() => {
  const ext = webServer.externalUrl.trim().replace(/\/+$/, '');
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
      class="sm:max-w-3xl flex flex-col max-h-[88vh] overflow-hidden p-0 rounded-2xl bg-white border-slate-200 text-slate-900 shadow-2xl gap-0"
    >
      <!-- Top-Right Minimize to Tray & Close Buttons -->
      <div class="absolute top-5 right-5 z-20 flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="webServer.minimizeToTrayNow()"
              aria-label="Hide to Menu Bar (Minimize to Tray)"
              class="cursor-pointer rounded-xl p-1.5 text-slate-500 opacity-80 transition-colors hover:bg-slate-100 hover:text-slate-900 hover:opacity-100 focus:ring-2 focus:ring-slate-300 focus:outline-hidden"
            >
              <Minimize2 class="w-5 h-5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Hide to Menu Bar (Minimize to Tray)</TooltipContent>
        </Tooltip>

        <DialogClose
          data-slot="dialog-close"
          class="cursor-pointer rounded-xl p-1.5 text-slate-500 opacity-80 transition-colors hover:bg-slate-100 hover:text-slate-900 hover:opacity-100 focus:ring-2 focus:ring-slate-300 focus:outline-hidden"
        >
          <X class="w-5 h-5" />
          <span class="sr-only">Close</span>
        </DialogClose>
      </div>

      <!-- Sticky Header -->
      <DialogHeader class="shrink-0 px-6 pt-5 pb-4 pr-24 border-b border-slate-200 bg-white text-left gap-0">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div
              class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border"
              :class="
                webServer.running
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-600'
                  : 'bg-slate-100 border-slate-200 text-slate-500'
              "
            >
              <Globe class="w-5 h-5" />
            </div>
            <div>
              <div class="flex items-center gap-2">
                <DialogTitle class="text-xl font-bold text-slate-900 leading-none">
                  Web Server &amp; LAN Access
                </DialogTitle>
                <span
                  class="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border"
                  :class="
                    webServer.running
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-slate-100 text-slate-500 border-slate-200'
                  "
                >
                  <span
                    class="w-1.5 h-1.5 rounded-full"
                    :class="webServer.running ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'"
                  ></span>
                  {{ webServer.running ? `Live :${webServer.port}` : 'Stopped' }}
                </span>
              </div>
              <DialogDescription class="text-xs text-slate-500 mt-1">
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
          <span class="inline-flex items-center gap-1.5 bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg font-medium">
            <Laptop class="w-3.5 h-3.5 text-slate-500" />
            <span>{{ webServer.activeSessions }} active session{{ webServer.activeSessions === 1 ? '' : 's' }}</span>
          </span>
          <span class="inline-flex items-center gap-1.5 bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg font-medium">
            <Server class="w-3.5 h-3.5 text-brand-purple" />
            <span>{{ webServer.activeJobs }} running job{{ webServer.activeJobs === 1 ? '' : 's' }}</span>
          </span>
          <span class="inline-flex items-center gap-1.5 bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg font-medium">
            <HardDrive class="w-3.5 h-3.5 text-sky-600" />
            <span>Cache: {{ formattedCacheSize }} (90m idle TTL)</span>
          </span>
        </div>
      </DialogHeader>

      <!-- Tabs Body -->
      <Tabs
        v-model="activeTab"
        class="flex-1 min-h-0 flex flex-col overflow-hidden"
      >
        <div class="shrink-0 px-6 pt-3 pb-2 border-b border-slate-100 bg-slate-50/70">
          <TabsList class="grid w-full max-w-sm grid-cols-2 rounded-xl bg-slate-200/70 p-1">
            <TabsTrigger
              value="server"
              class="rounded-lg text-xs font-bold cursor-pointer data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-xs"
            >
              <Globe class="w-3.5 h-3.5 mr-1.5" />
              Server &amp; Access
            </TabsTrigger>
            <TabsTrigger
              value="logs"
              class="rounded-lg text-xs font-bold cursor-pointer data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-xs"
            >
              <Activity class="w-3.5 h-3.5 mr-1.5" />
              Activity Log
              <span
                v-if="webServer.logs.length > 0"
                class="ml-1.5 px-1.5 py-0.2 rounded-full bg-slate-700 text-white text-[10px] font-mono"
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
            class="bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 text-xs font-medium text-red-800 flex items-center gap-2 select-text"
          >
            <AlertCircle class="w-4 h-4 text-red-600 shrink-0" />
            <span>{{ webServer.error }}</span>
          </div>

          <!-- Network & Binding Settings -->
          <div class="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
            <div class="flex items-center justify-between">
              <h4 class="text-xs font-bold uppercase tracking-wider text-slate-500">
                Network &amp; Tunnel Origin
              </h4>
              <span v-if="webServer.running" class="text-[11px] font-medium text-amber-700">
                Stop server to change port or bind scope
              </span>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Port</label>
                <input
                  v-model.number="webServer.port"
                  :disabled="webServer.running"
                  type="number"
                  min="1024"
                  max="65535"
                  @change="webServer.persistCurrentPrefs()"
                  class="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
                />
              </div>

              <div class="sm:col-span-2">
                <label class="block text-xs font-semibold text-slate-700 mb-1">Bind Scope</label>
                <div class="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    :disabled="webServer.running"
                    @click="webServer.bindMode = 'localhost'; webServer.persistCurrentPrefs()"
                    class="h-9 rounded-lg border text-xs font-semibold px-3 flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                    :class="
                      webServer.bindMode === 'localhost'
                        ? 'bg-brand-purple text-white border-brand-purple'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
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
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    "
                  >
                    <Wifi class="w-3.5 h-3.5" />
                    <span>LAN + External (0.0.0.0)</span>
                  </button>
                </div>
              </div>
            </div>

            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">
                External Tunnel URL <span class="font-normal text-slate-400">(optional — double-click to fill default tunnel URL)</span>
              </label>
              <input
                v-model="webServer.externalUrl"
                type="url"
                placeholder="https://karaocraft.bernardgabon.com"
                @dblclick="webServer.externalUrl = 'https://karaocraft.bernardgabon.com'; webServer.persistCurrentPrefs()"
                @change="webServer.persistCurrentPrefs()"
                class="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono text-slate-900 placeholder:text-slate-400"
              />
            </div>
          </div>

          <!-- Active URLs & QR Code (when running) -->
          <div
            v-if="webServer.running"
            class="bg-emerald-50/60 border border-emerald-200 rounded-2xl p-4 flex flex-col sm:flex-row gap-4 items-center"
          >
            <div class="flex-1 min-w-0 w-full space-y-2.5">
              <div v-if="webServer.localUrl" class="flex items-center justify-between gap-2 bg-white border border-emerald-200 rounded-xl px-3 py-2">
                <div class="min-w-0">
                  <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Local URL (Point cloudflared here)</div>
                  <div class="text-xs font-mono text-slate-800 truncate select-all">{{ webServer.localUrl }}</div>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    @click="copyText('local', webServer.localUrl!)"
                    class="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                    title="Copy Local URL"
                  >
                    <Check v-if="copiedKey === 'local'" class="w-3.5 h-3.5 text-emerald-600" />
                    <Copy v-else class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    @click="openExternalUrl(magicInviteUrl || webServer.localUrl!)"
                    class="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                    title="Open in Browser"
                  >
                    <ExternalLink class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div v-if="webServer.lanUrl" class="flex items-center justify-between gap-2 bg-white border border-emerald-200 rounded-xl px-3 py-2">
                <div class="min-w-0">
                  <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">LAN Wi-Fi URL</div>
                  <div class="text-xs font-mono text-slate-800 truncate select-all">{{ webServer.lanUrl }}</div>
                </div>
                <button
                  type="button"
                  @click="copyText('lan', webServer.lanUrl!)"
                  class="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer shrink-0"
                  title="Copy LAN URL"
                >
                  <Check v-if="copiedKey === 'lan'" class="w-3.5 h-3.5 text-emerald-600" />
                  <Copy v-else class="w-3.5 h-3.5" />
                </button>
              </div>

              <div class="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  @click="copyText('magic', magicInviteUrl)"
                  class="h-8 rounded-lg bg-white border-emerald-300 text-emerald-900 hover:bg-emerald-100 text-xs font-semibold cursor-pointer"
                >
                  <Check v-if="copiedKey === 'magic'" class="w-3.5 h-3.5 text-emerald-600" />
                  <Copy v-else class="w-3.5 h-3.5" />
                  <span>{{ copiedKey === 'magic' ? 'Copied Magic Link!' : 'Copy Magic Invite Link' }}</span>
                </Button>
              </div>
            </div>

            <!-- Inline SVG QR Code -->
            <div
              v-if="qrData"
              class="shrink-0 bg-white p-2 rounded-xl border border-emerald-200 shadow-xs flex flex-col items-center"
            >
              <svg
                :viewBox="`0 0 ${qrData.size} ${qrData.size}`"
                class="w-24 h-24 text-slate-900"
                shape-rendering="crispEdges"
              >
                <rect width="100%" height="100%" fill="white" />
                <path :d="qrData.path" fill="currentColor" />
              </svg>
              <span class="text-[10px] font-medium text-slate-500 mt-1">Scan to open</span>
            </div>
          </div>

          <!-- Access Passcode Card -->
          <div class="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <KeyRound class="w-4 h-4 text-brand-purple" />
                <span class="text-sm font-bold text-slate-900">Access Passcode</span>
              </div>
              <label class="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  v-model="webServer.requirePasscode"
                  :disabled="webServer.running"
                  type="checkbox"
                  @change="webServer.persistCurrentPrefs()"
                  class="rounded border-slate-300 text-brand-purple focus:ring-brand-purple"
                />
                <span>Require Passcode</span>
              </label>
            </div>

            <div v-if="webServer.requirePasscode" class="flex flex-wrap items-center gap-2">
              <div class="flex-1 min-w-[160px] flex items-center justify-between bg-white border border-slate-300 rounded-xl px-3 py-2">
                <span class="font-mono font-bold text-base tracking-widest text-slate-900 select-all">
                  {{ showPasscode ? (webServer.passcode || 'Auto-generated') : '••••-••••' }}
                </span>
                <button
                  type="button"
                  @click="showPasscode = !showPasscode"
                  class="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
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
                class="h-10 rounded-xl border-slate-300 bg-white cursor-pointer"
              >
                <Check v-if="copiedKey === 'passcode'" class="w-4 h-4 text-emerald-600" />
                <Copy v-else class="w-4 h-4" />
                <span>Copy</span>
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                @click="webServer.regeneratePasscode()"
                class="h-10 rounded-xl border-slate-300 bg-white cursor-pointer"
              >
                <RefreshCw class="w-4 h-4" />
                <span>Regenerate</span>
              </Button>
            </div>
          </div>

          <!-- Studio Host Options & Cache -->
          <div class="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5">
            <div class="flex items-center justify-between">
              <h4 class="text-xs font-bold uppercase tracking-wider text-slate-500">
                Performance &amp; Cache
              </h4>
              <button
                type="button"
                @click="webServer.clearCacheNow()"
                class="inline-flex items-center gap-1 text-xs font-semibold text-brand-purple hover:underline cursor-pointer"
              >
                <Trash2 class="w-3.5 h-3.5" />
                <span>Clear Asset Cache Now</span>
              </button>
            </div>

            <label class="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                v-model="webServer.fastAudioProxy"
                :disabled="webServer.running"
                type="checkbox"
                @change="webServer.persistCurrentPrefs()"
                class="mt-0.5 rounded border-slate-300 text-brand-purple focus:ring-brand-purple"
              />
              <span>
                <strong class="text-slate-900">Fast Web Audio Proxy (Opus 64 kbps)</strong> — streams ~1.9 MB Opus previews to browsers while keeping lossless masters on your Mac for AI alignment, MP4 export, and <code>.karaocraft.zip</code> saves.
              </span>
            </label>

            <label class="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                v-model="webServer.keepAwake"
                :disabled="webServer.running"
                type="checkbox"
                @change="webServer.persistCurrentPrefs()"
                class="mt-0.5 rounded border-slate-300 text-brand-purple focus:ring-brand-purple"
              />
              <span>
                <strong class="text-slate-900">Keep Mac Awake while hosting</strong> — prevents macOS idle sleep during remote renders.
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
              <div class="text-xs font-medium text-slate-600">
                Persisted in temp log file (manual delete only; up to 200 entries shown).
              </div>
              <div
                v-if="webServer.logFilePath"
                class="text-[11px] font-mono text-slate-400 truncate select-all mt-0.5"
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

          <div class="flex-1 min-h-[280px] overflow-y-auto rounded-xl bg-slate-950 text-slate-100 p-3 font-mono text-xs space-y-1.5 border border-slate-800">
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
