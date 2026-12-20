<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import {
  invokeBackend,
  listenBackend,
  type PlatformUnlisten,
} from '@/services/platform';
import {
  useProjectStore,
  showFirstRunSetupRef,
  type SystemCapabilities,
} from '../stores/projectStore';
import { CheckCircle2, Download, Loader2, AlertCircle, Sparkles } from '@lucide/vue';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

interface SetupProgressEvent {
  step: string;
  percent: number;
  message: string;
}

const project = useProjectStore();
const showModal = showFirstRunSetupRef;

const isInstalling = ref(false);
const progressPercent = ref(0);
const progressMessage = ref('');
const installError = ref<string | null>(null);
const installCompleted = ref(false);

let disposed = false;
let unlistenProgress: PlatformUnlisten | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;

const ffmpegReady = computed(
  () => project.systemCaps.ffmpegAvailable && project.systemCaps.libassAvailable
);

const allReady = computed(
  () =>
    ffmpegReady.value &&
    project.systemCaps.alignerAvailable &&
    project.systemCaps.separatorAvailable
);

onMounted(async () => {
  if (project.isTauriEnv) {
    const unlisten = await listenBackend<SetupProgressEvent>('setup-progress', (payload) => {
      progressPercent.value = payload.percent;
      progressMessage.value = payload.message;
    });
    if (disposed) {
      unlisten();
    } else {
      unlistenProgress = unlisten;
    }
  }
});

onBeforeUnmount(() => {
  disposed = true;
  unlistenProgress?.();
  if (closeTimer) clearTimeout(closeTimer);
});

async function startAutoInstall() {
  isInstalling.value = true;
  installError.value = null;
  installCompleted.value = false;
  progressPercent.value = 5;
  progressMessage.value = 'Starting one-click KaraoCraft setup...';

  try {
    const caps = await invokeBackend<SystemCapabilities>('install_runtime_dependencies');
    project.systemCaps = caps;
    progressPercent.value = 100;
    progressMessage.value = 'All AI & video engines are ready!';
    installCompleted.value = true;
    closeTimer = setTimeout(() => {
      showModal.value = false;
    }, 1200);
  } catch (err) {
    installError.value = err instanceof Error ? err.message : String(err);
  } finally {
    isInstalling.value = false;
  }
}
</script>

<template>
  <Dialog
    :open="showModal"
    @update:open="(val) => { if (!isInstalling) showModal = val; }"
  >
    <DialogContent
      :show-close-button="!isInstalling"
      class="sm:max-w-lg flex flex-col max-h-[85vh] overflow-hidden p-0 rounded-2xl bg-card border-border text-foreground shadow-2xl gap-0"
      @interact-outside="(e) => { if (isInstalling) e.preventDefault(); }"
      @escape-key-down="(e) => { if (isInstalling) e.preventDefault(); }"
    >
      <!-- Sticky Header -->
      <DialogHeader class="shrink-0 px-7 pt-6 pb-4 pr-14 border-b border-border bg-card text-left gap-0">
        <div class="inline-flex items-center gap-1.5 text-brand-ink font-bold text-xs uppercase tracking-wider mb-1">
          <Sparkles class="w-4 h-4" />
          <span>First-Run Studio Setup</span>
        </div>
        <DialogTitle class="text-2xl font-bold text-foreground">
          Install AI Sync &amp; Video Engines
        </DialogTitle>
      </DialogHeader>

      <!-- Scrollable Body -->
      <div class="flex-1 min-h-0 overflow-y-auto px-7 py-5 space-y-4 text-sm text-ink-secondary leading-relaxed">
        <DialogDescription class="text-sm text-ink-secondary leading-relaxed">
          To automatically extract vocals &amp; instrumentals, synchronize lyrics, and export 1080p MP4 karaoke videos, KaraoCraft can download and configure its local AI engines in the background (one-time setup):
        </DialogDescription>

        <!-- Status Checklist -->
        <div class="space-y-2.5">
          <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-center justify-between gap-3">
            <div>
              <div class="font-bold text-foreground">1. FFmpeg Video Engine</div>
              <div class="text-xs text-muted-foreground">MP4 video rendering &amp; libass subtitle burn-in</div>
            </div>
            <span
              class="text-xs font-bold px-2.5 py-1 rounded-full shrink-0"
              :class="
                ffmpegReady
                  ? 'bg-tint-emerald text-tint-emerald-fg'
                  : 'bg-tint-amber text-tint-amber-fg'
              "
            >
              {{
                ffmpegReady
                  ? 'Ready'
                  : project.systemCaps.ffmpegAvailable
                    ? 'Missing libass'
                    : 'Will Install'
              }}
            </span>
          </div>

          <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-center justify-between gap-3">
            <div>
              <div class="font-bold text-foreground">2. AI Phonetic Aligner (MMS_FA)</div>
              <div class="text-xs text-muted-foreground">Python 3.12 runtime, PyTorch Audio, uroman &amp; pykakasi</div>
            </div>
            <span
              class="text-xs font-bold px-2.5 py-1 rounded-full shrink-0"
              :class="
                project.systemCaps.alignerAvailable
                  ? 'bg-tint-emerald text-tint-emerald-fg'
                  : 'bg-tint-amber text-tint-amber-fg'
              "
            >
              {{ project.systemCaps.alignerAvailable ? 'Ready' : 'Will Install' }}
            </span>
          </div>

          <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-center justify-between gap-3">
            <div>
              <div class="font-bold text-foreground">3. AI Stem Separator (BS-Roformer)</div>
              <div class="text-xs text-muted-foreground">Built-in vocal, instrumental &amp; backing vocal extraction on Apple GPU</div>
            </div>
            <span
              class="text-xs font-bold px-2.5 py-1 rounded-full shrink-0"
              :class="
                project.systemCaps.separatorAvailable
                  ? 'bg-tint-emerald text-tint-emerald-fg'
                  : 'bg-tint-amber text-tint-amber-fg'
              "
            >
              {{ project.systemCaps.separatorAvailable ? 'Ready' : 'Will Install' }}
            </span>
          </div>
        </div>

        <!-- Live Progress Bar -->
        <div v-if="isInstalling || installCompleted" class="bg-tint-purple border border-tint-purple-border rounded-xl p-4 space-y-2">
          <div class="flex items-center justify-between text-xs font-semibold text-brand-ink">
            <span class="flex items-center gap-2">
              <Loader2 v-if="isInstalling" class="w-4 h-4 animate-spin" />
              <CheckCircle2 v-else class="w-4 h-4 text-tint-emerald-icon" />
              <span>{{ progressMessage }}</span>
            </span>
            <span>{{ progressPercent }}%</span>
          </div>
          <Progress :model-value="progressPercent" class="h-2 bg-tint-purple-border/60" />
        </div>

        <!-- Error Banner -->
        <div
          v-if="installError"
          class="bg-tint-red border border-tint-red-border rounded-xl p-3.5 flex items-start gap-2.5 text-xs text-tint-red-fg select-text"
        >
          <AlertCircle class="w-4 h-4 text-tint-red-icon shrink-0 mt-0.5" />
          <div>{{ installError }}</div>
        </div>
      </div>

      <!-- Sticky Footer -->
      <DialogFooter class="shrink-0 px-7 py-4 border-t border-border bg-surface-subtle flex-row items-center justify-between sm:justify-between gap-3">
        <Button
          type="button"
          variant="ghost"
          :disabled="isInstalling"
          @click="showModal = false"
          class="text-sm font-semibold text-muted-foreground hover:text-foreground px-3 py-2 h-auto rounded-xl"
        >
          Skip for Now
        </Button>

        <Button
          type="button"
          :disabled="isInstalling"
          @click="startAutoInstall"
          class="bg-brand-purple hover:bg-brand-purpleHover text-white font-semibold text-sm px-5 py-2.5 h-auto rounded-xl shadow-sm"
        >
          <Loader2 v-if="isInstalling" class="w-4 h-4 animate-spin" />
          <Download v-else class="w-4 h-4" />
          <span>
            {{
              isInstalling
                ? 'Installing...'
                : allReady
                  ? 'Re-Verify / Repair Engines'
                  : 'Download & Install Automatically'
            }}
          </span>
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
