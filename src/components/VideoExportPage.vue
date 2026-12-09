<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useProjectStore, type MelodyGuideStyle } from '../stores/projectStore';
import KaraokeRenderer from './KaraokeRenderer.vue';
import VideoPreviewTransport from './VideoPreviewTransport.vue';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Film,
  Music,
  AudioLines,
  Headphones,
  Mic,
  ImagePlus,
  FileCode,
  FileText,
  FolderOpen,
  Loader2,
  CheckCircle2,
  X,
  Upload,
  SlidersHorizontal,
  Download,
} from '@lucide/vue';

const project = useProjectStore();

const pageRef = ref<HTMLDivElement | null>(null);
const transportControlsRef = ref<HTMLDivElement | null>(null);
const bottomCardsRef = ref<HTMLDivElement | null>(null);
const previewMaxHeightPx = ref(300);
let resizeObserver: ResizeObserver | null = null;

function recalcPreviewHeight() {
  if (!pageRef.value || !transportControlsRef.value || !bottomCardsRef.value) return;
  const pageH = pageRef.value.clientHeight;
  if (window.innerWidth < 1024) {
    previewMaxHeightPx.value = Math.min(260, Math.max(165, Math.floor(pageH * 0.34)));
    return;
  }
  const transportH = transportControlsRef.value.offsetHeight;
  const bottomH = bottomCardsRef.value.offsetHeight;
  // Account for py-5 (40px), gap (16px), player box padding/border (34px), and transport mt-3 (12px)
  const available = pageH - transportH - bottomH - 102;
  previewMaxHeightPx.value = Math.max(185, Math.floor(available));
}

onMounted(() => {
  recalcPreviewHeight();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => recalcPreviewHeight());
    if (pageRef.value) resizeObserver.observe(pageRef.value);
    if (transportControlsRef.value) resizeObserver.observe(transportControlsRef.value);
    if (bottomCardsRef.value) resizeObserver.observe(bottomCardsRef.value);
  }
});

onUnmounted(() => {
  resizeObserver?.disconnect();
});

const instInputRef = ref<HTMLInputElement | null>(null);
const backingVocalInputRef = ref<HTMLInputElement | null>(null);
const bgImageInputRef = ref<HTMLInputElement | null>(null);
const renderQuality = ref<'1080p' | '720p'>('1080p');
const backingPanelMode = ref<'files' | 'gain'>('files');

const INST_SNAP_STOPS = [-6, -3, -1, 0, 1, 3, 6];
const BACKING_SNAP_STOPS = [-12, -6, -3, -1, 0, 1, 3, 6];
const MELODY_SNAP_STOPS = [-9, -6, -3, 0, 3];

function applyMagneticSnap(raw: number, stops: number[], threshold = 0.3): number {
  for (const stop of stops) {
    if (Math.abs(raw - stop) <= threshold) {
      return stop;
    }
  }
  return Math.round(raw * 10) / 10;
}

function formatDb(db: number): string {
  const rounded = Math.round(db * 10) / 10;
  if (Math.abs(rounded) < 0.05) return '0 dB';
  const sign = rounded > 0 ? '+' : '';
  return Number.isInteger(rounded) ? `${sign}${rounded} dB` : `${sign}${rounded.toFixed(1)} dB`;
}

function onInstrumentalGainChange(raw: number) {
  project.setInstrumentalGainDb(applyMagneticSnap(raw, INST_SNAP_STOPS, 0.3));
}

function onBackingGainChange(raw: number) {
  project.setBackingVocalGainDb(applyMagneticSnap(raw, BACKING_SNAP_STOPS, 0.35));
}

function onMelodyGainChange(raw: number) {
  project.setMelodyGuideGainDb(applyMagneticSnap(raw, MELODY_SNAP_STOPS, 0.3));
}

const melodyStyleLabel = computed(() =>
  project.melodyGuideStyle === 'flute'
    ? 'Flute'
    : project.melodyGuideStyle === 'synth'
      ? 'Synth'
      : ''
);

const hasActiveGain = computed(
  () =>
    Math.abs(project.instrumentalGainDb) >= 0.05 ||
    (Boolean(project.backingVocalFile) && Math.abs(project.backingVocalGainDb) >= 0.05) ||
    (Boolean(project.melodyGuideFile) && Math.abs(project.melodyGuideGainDb - -3) >= 0.05)
);

const offsetOptions = [
  { value: -2, label: '-2.0s (Earlier)', shortLabel: '-2.0s' },
  { value: -1.5, label: '-1.5s', shortLabel: '-1.5s' },
  { value: -1, label: '-1.0s', shortLabel: '-1.0s' },
  { value: -0.5, label: '-0.5s', shortLabel: '-0.5s' },
  { value: 0, label: '0s (Default)', shortLabel: '0s' },
  { value: 0.5, label: '+0.5s', shortLabel: '+0.5s' },
  { value: 1, label: '+1.0s', shortLabel: '+1.0s' },
  { value: 1.5, label: '+1.5s', shortLabel: '+1.5s' },
  { value: 2, label: '+2.0s (Later)', shortLabel: '+2.0s' },
];
const compactOffsetLabel = computed(
  () => offsetOptions.find((o) => o.value === project.lyricsOffsetSec)?.shortLabel ?? `${project.lyricsOffsetSec}s`
);
const exportAudioChoice = ref<'instrumental' | 'melody' | 'vocal'>(
  project.instrumentalFile
    ? project.melodyGuideFile && project.melodyGuideStyle !== 'none'
      ? 'melody'
      : 'instrumental'
    : 'vocal'
);

watch(
  () => project.instrumentalFile,
  (file) => {
    exportAudioChoice.value = file
      ? project.melodyGuideFile && project.melodyGuideStyle !== 'none'
        ? 'melody'
        : 'instrumental'
      : 'vocal';
    if (!file) {
      backingPanelMode.value = 'files';
    }
  }
);

watch(
  () => [project.melodyGuideStyle, project.melodyGuideFile] as const,
  ([style, file]) => {
    if (project.instrumentalFile && style !== 'none' && file) {
      exportAudioChoice.value = 'melody';
    } else if (exportAudioChoice.value === 'melody') {
      exportAudioChoice.value = project.instrumentalFile ? 'instrumental' : 'vocal';
    }
  }
);

async function handleBrowseInstrumental() {
  const handledNatively = await project.browseInstrumentalFile();
  if (!handledNatively) {
    instInputRef.value?.click();
  }
}

function onInstSelect(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    project.selectInstrumentalFile(file);
  }
  input.value = '';
}

async function handleBrowseBackingVocal() {
  const handledNatively = await project.browseBackingVocalFile();
  if (!handledNatively) {
    backingVocalInputRef.value?.click();
  }
}

function onBackingVocalSelect(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    project.selectBackingVocalFile(file, undefined, false);
  }
  input.value = '';
}

async function handleBrowseBgImage() {
  const handledNatively = await project.browseBgImageFile();
  if (!handledNatively) {
    bgImageInputRef.value?.click();
  }
}

function onBgImageSelect(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    project.selectBgImageFile(file);
  }
  input.value = '';
}
</script>

<template>
  <div ref="pageRef" class="h-full overflow-y-auto bg-background px-4 py-4 sm:px-6 lg:px-8 lg:py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
    <div class="max-w-5xl mx-auto space-y-4">
      <!-- 1. Live Synchronized Karaoke Video Player -->
      <div class="bg-surface-subtle border border-border rounded-2xl p-3 sm:p-4 flex flex-col items-center">
        <KaraokeRenderer :editable-box="false" :max-height-px="previewMaxHeightPx" />

        <!-- Player Scrubber & Transport Controls (isolated from form to avoid 60Hz re-renders) -->
        <div ref="transportControlsRef" class="w-full max-w-2xl mt-3 space-y-2.5">
          <VideoPreviewTransport />

          <!-- Lyrics Offset + Audio Monitoring Switcher (Icon-Only) + Image Background Button -->
          <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
            <!-- Full Lyrics Time Offset (-2.0s to +2.0s in 0.5s steps) -->
            <div class="flex items-center gap-1.5">
              <label for="lyrics-offset-select" class="text-sm font-semibold text-ink-secondary">
                Lyrics Offset:
              </label>
              <Tooltip>
                <TooltipTrigger as-child>
                  <div class="inline-flex">
                    <Select
                      :model-value="String(project.lyricsOffsetSec)"
                      @update:model-value="(v) => { if (v != null) project.lyricsOffsetSec = Number(v); }"
                    >
                      <SelectTrigger
                        id="lyrics-offset-select"
                        class="h-9 w-[88px] rounded-lg border-input bg-surface-input px-2.5 text-sm font-semibold text-foreground hover:border-muted-foreground cursor-pointer"
                      >
                        <SelectValue>{{ compactOffsetLabel }}</SelectValue>
                      </SelectTrigger>
                      <SelectContent class="rounded-xl">
                        <SelectItem
                          v-for="opt in offsetOptions"
                          :key="opt.value"
                          :value="String(opt.value)"
                          class="cursor-pointer"
                        >
                          {{ opt.label }}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </TooltipTrigger>
                <TooltipContent>Shift all lyrics timings earlier (-) or later (+)</TooltipContent>
              </Tooltip>
            </div>

            <div class="hidden sm:block h-5 w-px bg-input mx-1.5"></div>

            <span class="text-xs sm:text-sm font-semibold text-ink-secondary mr-1">Preview Audio:</span>

            <!-- Instrumental Only -->
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="inline-flex">
                  <button
                    type="button"
                    :disabled="!project.instrumentalFile"
                    @click="project.setMixMode('instrumental')"
                    class="w-10 h-10 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    :class="
                      project.mixMode === 'instrumental' && project.instrumentalFile
                        ? 'bg-brand-purple text-white shadow-sm'
                        : 'bg-card border border-input text-ink-secondary hover:bg-surface-hover'
                    "
                    aria-label="Instrumental Only"
                  >
                    <Music class="w-4 h-4" />
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {{
                  project.instrumentalFile
                    ? project.backingVocalFile
                      ? 'Instrumental + Backing Vocals'
                      : 'Instrumental Only'
                    : 'Instrumental Only (attach track below)'
                }}
              </TooltipContent>
            </Tooltip>

            <!-- Melody Guide Mix (Instrumental + Melody Guide) -->
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="inline-flex">
                  <button
                    type="button"
                    :disabled="
                      !project.instrumentalFile ||
                      !project.melodyGuideFile ||
                      project.isGeneratingMelodyGuide
                    "
                    @click="project.setMixMode('melody')"
                    class="w-10 h-10 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    :class="
                      project.mixMode === 'melody' && project.instrumentalFile && project.melodyGuideFile
                        ? 'bg-brand-purple text-white shadow-sm'
                        : 'bg-card border border-input text-ink-secondary hover:bg-surface-hover'
                    "
                    aria-label="Melody Guide Mix"
                  >
                    <Loader2 v-if="project.isGeneratingMelodyGuide" class="w-4 h-4 animate-spin" />
                    <AudioLines v-else class="w-4 h-4" />
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {{
                  project.isGeneratingMelodyGuide
                    ? 'Generating Melody Guide…'
                    : !project.instrumentalFile
                      ? 'Melody Guide Mix (attach instrumental below)'
                      : project.melodyGuideFile && melodyStyleLabel
                        ? `Melody Guide Mix (${melodyStyleLabel})`
                        : 'Melody Guide Mix (select Flute or Synth below)'
                }}
              </TooltipContent>
            </Tooltip>

            <!-- Guide Mix (Both) -->
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="inline-flex">
                  <button
                    type="button"
                    :disabled="!project.instrumentalFile"
                    @click="project.setMixMode('mix')"
                    class="w-10 h-10 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    :class="
                      project.mixMode === 'mix' && project.instrumentalFile
                        ? 'bg-brand-purple text-white shadow-sm'
                        : 'bg-card border border-input text-ink-secondary hover:bg-surface-hover'
                    "
                    aria-label="Guide Mix (Both)"
                  >
                    <Headphones class="w-4 h-4" />
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {{
                  project.instrumentalFile
                    ? 'Guide Mix (Both)'
                    : 'Guide Mix (attach track below)'
                }}
              </TooltipContent>
            </Tooltip>

            <!-- Vocal Stem Only -->
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  type="button"
                  @click="project.setMixMode('vocal')"
                  class="w-10 h-10 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
                  :class="
                    project.mixMode === 'vocal' || !project.instrumentalFile
                      ? 'bg-brand-purple text-white shadow-sm'
                      : 'bg-card border border-input text-ink-secondary hover:bg-surface-hover'
                  "
                  aria-label="Vocal Stem Only"
                >
                  <Mic class="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Vocal Stem Only</TooltipContent>
            </Tooltip>

            <div class="hidden sm:block h-5 w-px bg-input mx-1.5"></div>

            <!-- Hidden file input fallback for browser mode -->
            <input
              ref="bgImageInputRef"
              type="file"
              accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp"
              class="hidden"
              @change="onBgImageSelect"
            />

            <!-- Add / Change Image Background Button -->
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  type="button"
                  @click="handleBrowseBgImage"
                  class="w-10 h-10 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
                  :class="
                    project.bgImageDataUrl
                      ? 'bg-brand-purple text-white shadow-sm'
                      : 'bg-card border border-input text-ink-secondary hover:bg-surface-hover'
                  "
                  aria-label="Add Image Background"
                >
                  <ImagePlus class="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {{
                  project.bgImageFileName
                    ? `Background: ${project.bgImageFileName} (Click to change)`
                    : 'Add Image Background'
                }}
              </TooltipContent>
            </Tooltip>

            <!-- Clear Image Background Button (when active) -->
            <Tooltip v-if="project.bgImageDataUrl">
              <TooltipTrigger as-child>
                <button
                  type="button"
                  @click="project.selectBgImageFile(null)"
                  class="w-10 h-10 sm:w-9 sm:h-9 rounded-lg bg-card border border-input text-muted-foreground hover:text-tint-red-icon hover:border-tint-red-border hover:bg-tint-red flex items-center justify-center transition-colors cursor-pointer"
                  aria-label="Remove Image Background"
                >
                  <X class="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Remove Image Background</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>

      <!-- 2. Backing Track & Export Cards -->
      <div ref="bottomCardsRef" class="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5">
        <!-- Attach Instrumental, Backing Vocals & Melody Guide + Gain Panel -->
        <div class="lg:col-span-5 bg-card rounded-2xl shadow-card border border-border p-4 sm:p-5 flex flex-col justify-start gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 text-lg font-bold text-foreground">
              <Music class="w-5 h-5 text-brand-ink" />
              <h3>Karaoke Backing Track</h3>
            </div>

            <!-- Slick [Gain] Toggle (switches card body between Files and Gain sliders) -->
            <button
              v-if="project.instrumentalFile"
              type="button"
              @click="backingPanelMode = backingPanelMode === 'gain' ? 'files' : 'gain'"
              class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0"
              :class="
                backingPanelMode === 'gain'
                  ? 'bg-brand-purple text-white shadow-sm'
                  : hasActiveGain
                    ? 'bg-tint-purple text-brand-ink border border-tint-purple-border hover:bg-tint-purple-hover'
                    : 'bg-surface-well text-ink-secondary border border-border hover:bg-surface-well-hover'
              "
              :title="
                backingPanelMode === 'gain'
                  ? 'Back to backing track files'
                  : 'Adjust Instrumental, Backing & Melody Guide gain (dB)'
              "
            >
              <SlidersHorizontal class="w-3.5 h-3.5" />
              <span>Gain</span>
              <span
                v-if="hasActiveGain && backingPanelMode !== 'gain'"
                class="w-1.5 h-1.5 rounded-full bg-brand-ink"
              ></span>
            </button>
          </div>

          <input
            ref="instInputRef"
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.flac,.aac,.ogg,.opus"
            class="hidden"
            @change="onInstSelect"
          />
          <input
            ref="backingVocalInputRef"
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.flac,.aac,.ogg,.opus"
            class="hidden"
            @change="onBackingVocalSelect"
          />

          <!-- PANEL A: Files View -->
          <template v-if="!project.instrumentalFile || backingPanelMode === 'files'">
            <div class="space-y-2.5">
              <!-- Attached Instrumental + Optional Backing Vocals -->
              <template v-if="project.instrumentalFile">
                <!-- Instrumental Stem Pill -->
                <div
                  class="bg-tint-emerald border border-tint-emerald-border rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"
                >
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-[11px] font-bold uppercase tracking-wider text-tint-emerald-fg">
                        Instrumental
                      </span>
                      <span
                        v-if="Math.abs(project.instrumentalGainDb) >= 0.05"
                        class="text-[11px] font-mono font-bold px-1.5 py-0.5 rounded bg-tint-emerald-hover text-tint-emerald-strong"
                      >
                        {{ formatDb(project.instrumentalGainDb) }}
                      </span>
                    </div>
                    <div
                      class="text-sm font-semibold text-foreground truncate"
                      :title="project.instrumentalFilePath || project.instrumentalFileName"
                    >
                      {{ project.instrumentalFileName }}
                    </div>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      @click="handleBrowseInstrumental"
                      class="px-2 py-1 rounded-md text-xs font-semibold text-tint-emerald-fg hover:bg-tint-emerald-hover transition-colors cursor-pointer"
                      title="Change Instrumental Track"
                    >
                      Change
                    </button>
                    <button
                      type="button"
                      @click="project.selectInstrumentalFile(null)"
                      class="p-1 rounded-lg text-muted-foreground hover:text-tint-red-icon hover:bg-tint-red transition-colors cursor-pointer"
                      title="Remove Instrumental Track"
                    >
                      <X class="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <!-- Optional Backing Vocals Pill -->
                <div
                  v-if="project.backingVocalFile"
                  class="bg-tint-purple border border-tint-purple-border rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"
                >
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-[11px] font-bold uppercase tracking-wider text-brand-ink">
                        Backing Vocals
                      </span>
                      <span
                        v-if="project.backingVocalAutoDetected"
                        class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-tint-purple-hover text-tint-purple-fg"
                      >
                        Auto
                      </span>
                      <span
                        v-if="Math.abs(project.backingVocalGainDb) >= 0.05"
                        class="text-[11px] font-mono font-bold px-1.5 py-0.5 rounded bg-tint-purple-hover text-tint-purple-fg"
                      >
                        {{ formatDb(project.backingVocalGainDb) }}
                      </span>
                    </div>
                    <div
                      class="text-sm font-semibold text-foreground truncate"
                      :title="project.backingVocalFilePath || project.backingVocalFileName"
                    >
                      {{ project.backingVocalFileName }}
                    </div>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      @click="handleBrowseBackingVocal"
                      class="px-2 py-1 rounded-md text-xs font-semibold text-brand-ink hover:bg-tint-purple-hover transition-colors cursor-pointer"
                      title="Change Backing Vocals Stem"
                    >
                      Change
                    </button>
                    <button
                      type="button"
                      @click="project.selectBackingVocalFile(null)"
                      class="p-1 rounded-lg text-muted-foreground hover:text-tint-red-icon hover:bg-tint-red transition-colors cursor-pointer"
                      title="Remove Backing Vocals Stem"
                    >
                      <X class="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <!-- Compact Add Optional Backing Vocals button -->
                <button
                  v-else
                  type="button"
                  @click="handleBrowseBackingVocal"
                  class="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-input bg-surface-subtle hover:bg-tint-purple/60 hover:border-tint-purple-border text-ink-secondary hover:text-brand-ink font-semibold text-sm py-2 px-3 transition-colors cursor-pointer"
                >
                  <Upload class="w-4 h-4" />
                  <span>+ Attach Backing Vocals (Optional)</span>
                </button>
              </template>

              <!-- Initial Attach Instrumental CTA (when no instrumental attached yet) -->
              <button
                v-else
                type="button"
                @click="handleBrowseInstrumental"
                class="w-full inline-flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-tint-purple-border bg-tint-purple/60 hover:bg-tint-purple text-brand-ink font-semibold text-base py-3 px-4 transition-colors cursor-pointer"
              >
                <Upload class="w-5 h-5" />
                <span>+ Attach Instrumental Track</span>
              </button>

              <!-- Melody Guide Selector stacked cleanly right below Backing Vocals -->
              <div class="space-y-1.5">
                <div class="flex items-center gap-2">
                  <div class="flex-1 min-w-0">
                    <Select
                      :model-value="project.melodyGuideStyle"
                      :disabled="project.isGeneratingMelodyGuide || !project.vocalFile"
                      @update:model-value="(v) => { if (v) void project.setMelodyGuideStyle(String(v) as MelodyGuideStyle); }"
                    >
                      <SelectTrigger
                        aria-label="Melody Guide Instrument"
                        class="w-full h-9 rounded-xl border-input bg-surface-input px-3 text-sm font-semibold text-foreground hover:border-tint-purple-border cursor-pointer"
                      >
                        <div class="flex items-center gap-2 min-w-0">
                          <AudioLines class="w-4 h-4 text-brand-ink shrink-0" />
                          <SelectValue />
                        </div>
                      </SelectTrigger>
                      <SelectContent class="rounded-xl">
                        <SelectItem value="none" class="cursor-pointer">No Melody Guide</SelectItem>
                        <SelectItem value="flute" class="cursor-pointer">Flute Melody Guide</SelectItem>
                        <SelectItem value="synth" class="cursor-pointer">Synth Melody Guide</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <span
                    v-if="project.isGeneratingMelodyGuide"
                    class="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-ink shrink-0"
                  >
                    <Loader2 class="w-3.5 h-3.5 animate-spin" />
                    <span>Generating…</span>
                  </span>
                  <Tooltip v-else-if="project.melodyGuideFile && project.melodyGuideStyle !== 'none'">
                    <TooltipTrigger as-child>
                      <span
                        class="text-[11px] font-mono font-bold px-2 py-1 rounded-lg bg-tint-purple text-brand-ink shrink-0 cursor-default"
                      >
                        {{ formatDb(project.melodyGuideGainDb) }}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>Melody Guide Gain (adjust in Gain tab)</TooltipContent>
                  </Tooltip>
                </div>

                <div
                  v-if="project.melodyGuideError"
                  class="bg-tint-amber border border-tint-amber-border rounded-lg px-2.5 py-1.5 text-xs text-tint-amber-fg"
                >
                  {{ project.melodyGuideError }}
                </div>
              </div>
            </div>
          </template>

          <!-- PANEL B: Gain Sliders View -->
          <div v-else class="space-y-2.5">
            <!-- Instrumental Gain Slider (-6 dB to +6 dB) -->
            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <label class="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                  Instrumental Gain
                </label>
                <Tooltip>
                  <TooltipTrigger as-child>
                    <button
                      type="button"
                      @click="project.setInstrumentalGainDb(0)"
                      class="font-mono text-xs font-bold px-2 py-0.5 rounded-md transition-colors cursor-pointer"
                      :class="
                        project.instrumentalGainDb >= 3
                          ? 'bg-tint-amber text-tint-amber-fg hover:bg-tint-amber-hover'
                          : Math.abs(project.instrumentalGainDb) >= 0.05
                            ? 'bg-tint-purple text-brand-ink hover:bg-tint-purple-hover'
                            : 'bg-surface-well text-muted-foreground hover:bg-surface-well-hover'
                      "
                    >
                      {{ formatDb(project.instrumentalGainDb) }}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {{
                      project.instrumentalGainDb >= 3
                        ? 'Clipping protection active (≥ +3 dB) · Click to reset to 0 dB'
                        : 'Click to reset to 0 dB'
                    }}
                  </TooltipContent>
                </Tooltip>
              </div>
              <Slider
                :model-value="[project.instrumentalGainDb]"
                :min="-6"
                :max="6"
                :step="0.1"
                aria-label="Instrumental Gain"
                @update:model-value="(vals) => { if (vals && vals.length > 0) onInstrumentalGainChange(vals[0]); }"
              />
              <div class="flex items-center justify-between text-[11px] font-mono text-ink-subtle">
                <button
                  v-for="stop in [-6, -3, 0, 1, 3, 6]"
                  :key="stop"
                  type="button"
                  @click="project.setInstrumentalGainDb(stop)"
                  class="px-1 rounded hover:text-brand-ink transition-colors cursor-pointer"
                  :class="
                    Math.abs(project.instrumentalGainDb - stop) < 0.05
                      ? stop >= 3
                        ? 'text-tint-amber-icon font-bold'
                        : 'text-brand-ink font-bold'
                      : ''
                  "
                >
                  {{ stop > 0 ? `+${stop}` : stop }}
                </button>
              </div>
            </div>

            <!-- Backing Vocals Gain Slider (-12 dB to +6 dB) -->
            <div class="space-y-1.5" :class="{ 'opacity-45': !project.backingVocalFile }">
              <div class="flex items-center justify-between">
                <label class="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                  Backing Vocals Gain
                </label>
                <Tooltip v-if="project.backingVocalFile">
                  <TooltipTrigger as-child>
                    <button
                      type="button"
                      @click="project.setBackingVocalGainDb(0)"
                      class="font-mono text-xs font-bold px-2 py-0.5 rounded-md transition-colors cursor-pointer"
                      :class="
                        project.backingVocalGainDb >= 3
                          ? 'bg-tint-amber text-tint-amber-fg hover:bg-tint-amber-hover'
                          : Math.abs(project.backingVocalGainDb) >= 0.05
                            ? 'bg-tint-purple text-brand-ink hover:bg-tint-purple-hover'
                            : 'bg-surface-well text-muted-foreground hover:bg-surface-well-hover'
                      "
                    >
                      {{ formatDb(project.backingVocalGainDb) }}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {{
                      project.backingVocalGainDb >= 3
                        ? 'Clipping protection active (≥ +3 dB) · Click to reset to 0 dB'
                        : 'Click to reset to 0 dB'
                    }}
                  </TooltipContent>
                </Tooltip>
                <span v-else class="text-[11px] font-medium text-ink-subtle">Not attached</span>
              </div>
              <Slider
                :model-value="[project.backingVocalGainDb]"
                :min="-12"
                :max="6"
                :step="0.1"
                :disabled="!project.backingVocalFile"
                aria-label="Backing Vocals Gain"
                @update:model-value="(vals) => { if (vals && vals.length > 0) onBackingGainChange(vals[0]); }"
              />
              <div class="flex items-center justify-between text-[11px] font-mono text-ink-subtle">
                <button
                  v-for="stop in [-12, -6, -3, 0, 3, 6]"
                  :key="stop"
                  type="button"
                  :disabled="!project.backingVocalFile"
                  @click="project.setBackingVocalGainDb(stop)"
                  class="px-1 rounded hover:text-brand-ink transition-colors cursor-pointer disabled:cursor-not-allowed"
                  :class="
                    project.backingVocalFile && Math.abs(project.backingVocalGainDb - stop) < 0.05
                      ? stop >= 3
                        ? 'text-tint-amber-icon font-bold'
                        : 'text-brand-ink font-bold'
                      : ''
                  "
                >
                  {{ stop > 0 ? `+${stop}` : stop }}
                </button>
              </div>
            </div>

            <!-- Melody Guide Gain Slider (-9 dB to +3 dB, default -3 dB = barely audible) -->
            <div
              class="space-y-1.5"
              :class="{
                'opacity-45': !project.melodyGuideFile || project.melodyGuideStyle === 'none',
              }"
            >
              <div class="flex items-center justify-between">
                <label class="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                  Melody Guide Gain
                </label>
                <Tooltip v-if="project.melodyGuideFile && project.melodyGuideStyle !== 'none'">
                  <TooltipTrigger as-child>
                    <button
                      type="button"
                      @click="project.setMelodyGuideGainDb(-3)"
                      class="font-mono text-xs font-bold px-2 py-0.5 rounded-md transition-colors cursor-pointer"
                      :class="
                        project.melodyGuideGainDb >= 3
                          ? 'bg-tint-amber text-tint-amber-fg hover:bg-tint-amber-hover'
                          : Math.abs(project.melodyGuideGainDb - -3) >= 0.05
                            ? 'bg-tint-purple text-brand-ink hover:bg-tint-purple-hover'
                            : 'bg-surface-well text-muted-foreground hover:bg-surface-well-hover'
                      "
                    >
                      {{ formatDb(project.melodyGuideGainDb) }}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Default subtle guide (-3 dB) · Click to reset</TooltipContent>
                </Tooltip>
                <span v-else class="text-[11px] font-medium text-ink-subtle">Off</span>
              </div>
              <Slider
                :model-value="[project.melodyGuideGainDb]"
                :min="-9"
                :max="3"
                :step="0.1"
                :disabled="!project.melodyGuideFile || project.melodyGuideStyle === 'none'"
                aria-label="Melody Guide Gain"
                @update:model-value="(vals) => { if (vals && vals.length > 0) onMelodyGainChange(vals[0]); }"
              />
              <div class="flex items-center justify-between text-[11px] font-mono text-ink-subtle">
                <button
                  v-for="stop in [-9, -6, -3, 0, 3]"
                  :key="stop"
                  type="button"
                  :disabled="!project.melodyGuideFile || project.melodyGuideStyle === 'none'"
                  @click="project.setMelodyGuideGainDb(stop)"
                  class="px-1 rounded hover:text-brand-ink transition-colors cursor-pointer disabled:cursor-not-allowed"
                  :class="
                    project.melodyGuideFile &&
                    project.melodyGuideStyle !== 'none' &&
                    Math.abs(project.melodyGuideGainDb - stop) < 0.05
                      ? stop >= 3
                        ? 'text-tint-amber-icon font-bold'
                        : 'text-brand-ink font-bold'
                      : ''
                  "
                >
                  {{ stop > 0 ? `+${stop}` : stop }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Render MP4 & Download Subtitles -->
        <div class="lg:col-span-7 bg-card rounded-2xl shadow-card border border-border p-4 sm:p-5 space-y-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2 text-lg font-bold text-foreground">
              <Film class="w-5 h-5 text-brand-ink" />
              <h3>Generate Karaoke Video (.MP4)</h3>
            </div>
            <span class="text-sm font-medium text-muted-foreground">
              Aspect {{ project.options.aspectRatio }}
            </span>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <!-- Resolution -->
            <div>
              <label class="block text-sm font-semibold text-ink-secondary mb-1.5">Resolution</label>
              <Select v-model="renderQuality">
                <SelectTrigger class="w-full h-11 rounded-xl border-input bg-surface-input px-3.5 text-base font-medium text-foreground cursor-pointer">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent class="rounded-xl">
                  <SelectItem value="1080p" class="cursor-pointer">1080p Full HD (Recommended)</SelectItem>
                  <SelectItem value="720p" class="cursor-pointer">720p Fast Render</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <!-- Export Audio Source -->
            <div>
              <label class="block text-sm font-semibold text-ink-secondary mb-1.5">Audio Track in Video</label>
              <Select v-model="exportAudioChoice">
                <SelectTrigger class="w-full h-11 rounded-xl border-input bg-surface-input px-3.5 text-base font-medium text-foreground cursor-pointer">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent class="rounded-xl">
                  <SelectItem
                    v-if="project.instrumentalFile && project.melodyGuideFile && melodyStyleLabel"
                    value="melody"
                    class="cursor-pointer"
                  >
                    {{
                      project.backingVocalFile
                        ? `Instrumental + Backing + ${melodyStyleLabel} Guide`
                        : `Instrumental + ${melodyStyleLabel} Guide (Karaoke)`
                    }}
                  </SelectItem>
                  <SelectItem
                    v-if="project.instrumentalFile"
                    value="instrumental"
                    class="cursor-pointer"
                  >
                    {{
                      project.backingVocalFile
                        ? 'Instrumental + Backing Vocals (Karaoke)'
                        : 'Instrumental Stem (Pure Karaoke)'
                    }}
                  </SelectItem>
                  <SelectItem value="vocal" class="cursor-pointer">
                    {{
                      project.isDesktopEnv
                        ? `Vocal Stem (${project.vocalFileName || 'Current Track'})`
                        : 'Vocal Stem'
                    }}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <!-- Render CTA with subtle faded-purple linear progress bar -->
          <button
            type="button"
            :disabled="project.isRenderingMp4 || project.lines.length === 0"
            @click="project.renderMp4Video(renderQuality, exportAudioChoice)"
            class="relative overflow-hidden w-full rounded-xl py-3 sm:py-3.5 px-4 sm:px-6 font-bold text-base sm:text-lg shadow-sm transition-all flex items-center justify-center gap-2.5"
            :class="
              project.isRenderingMp4
                ? 'bg-tint-purple border border-tint-purple-border text-tint-purple-fg cursor-wait shadow-none'
                : project.lines.length === 0
                  ? 'bg-surface-well text-muted-foreground cursor-not-allowed shadow-none'
                  : 'bg-brand-purple hover:bg-brand-purpleHover text-white cursor-pointer'
            "
          >
            <div
              v-if="project.isRenderingMp4"
              class="absolute inset-y-0 left-0 bg-brand-purple/20 transition-[width] duration-300 ease-out"
              :style="{ width: `${Math.max(4, Math.min(100, project.renderProgress))}%` }"
            ></div>

            <span class="relative z-10 flex items-center justify-center gap-2.5">
              <Loader2
                v-if="project.isRenderingMp4"
                class="w-5 h-5 animate-spin text-brand-ink shrink-0"
              />
              <Film v-else class="w-5 h-5 shrink-0" />
              <span>
                {{
                  project.isRenderingMp4
                    ? project.renderStatusMessage || 'Rendering video...'
                    : `Render ${renderQuality} Karaoke MP4`
                }}
              </span>
              <span
                v-if="project.isRenderingMp4 && project.renderProgress > 0"
                class="tabular-nums text-brand-ink font-bold"
              >
                {{ Math.round(project.renderProgress) }}%
              </span>
            </span>
          </button>

          <!-- Render Success Banner (Desktop) -->
          <div
            v-if="project.lastExportedMp4Path"
            class="bg-tint-emerald border border-tint-emerald-border rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
          >
            <div class="flex items-start gap-2.5 min-w-0 flex-1">
              <CheckCircle2 class="w-5 h-5 text-tint-emerald-icon shrink-0 mt-0.5" />
              <div class="min-w-0">
                <div class="font-bold text-base text-tint-emerald-strong">Video Saved to Downloads!</div>
                <div class="text-sm font-mono text-tint-emerald-fg break-all mt-0.5 select-text">
                  {{ project.lastExportedMp4Path }}
                </div>
              </div>
            </div>
            <button
              type="button"
              @click="project.revealLastMp4InFinder()"
              class="inline-flex items-center gap-1.5 bg-card hover:bg-tint-emerald-hover text-tint-emerald-strong border border-tint-emerald-border font-semibold text-sm px-3.5 py-2 rounded-lg transition-colors cursor-pointer"
            >
              <FolderOpen class="w-4 h-4" />
              <span>Show in Finder</span>
            </button>
          </div>

          <!-- Render Success Banner (Web Download) -->
          <div
            v-else-if="project.lastExportedMp4DownloadUrl"
            class="bg-tint-emerald border border-tint-emerald-border rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
          >
            <div class="flex items-start gap-2.5 min-w-0 flex-1">
              <CheckCircle2 class="w-5 h-5 text-tint-emerald-icon shrink-0 mt-0.5" />
              <div class="min-w-0">
                <div class="font-bold text-base text-tint-emerald-strong">Video Ready for Download!</div>
                <div class="text-sm font-mono text-tint-emerald-fg break-all mt-0.5 select-text">
                  {{ project.lastExportedMp4FileName }}
                </div>
              </div>
            </div>
            <button
              type="button"
              @click="project.downloadLastMp4()"
              class="inline-flex items-center gap-1.5 bg-brand-purple hover:bg-brand-purpleHover text-white font-semibold text-sm px-4 py-2 rounded-lg transition-colors cursor-pointer"
            >
              <Download class="w-4 h-4" />
              <span>Download MP4</span>
            </button>
          </div>

          <!-- Render Error / Info -->
          <div
            v-if="project.exportError"
            class="bg-tint-amber border border-tint-amber-border rounded-xl p-4 text-sm text-tint-amber-strong whitespace-pre-line select-text"
          >
            {{ project.exportError }}
          </div>

          <!-- Subtitle Exports -->
          <div class="pt-3 border-t border-border grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
            <button
              type="button"
              @click="project.exportAssFile()"
              class="w-full inline-flex items-center justify-center gap-2 bg-surface-well hover:bg-surface-well-hover text-foreground font-semibold text-sm sm:text-base py-2.5 px-4 rounded-xl transition-colors cursor-pointer"
            >
              <FileCode class="w-4 h-4 text-brand-ink" />
              <span>Export .ASS Karaoke</span>
            </button>
            <button
              type="button"
              @click="project.exportLrcFile()"
              class="w-full inline-flex items-center justify-center gap-2 bg-surface-well hover:bg-surface-well-hover text-foreground font-semibold text-sm sm:text-base py-2.5 px-4 rounded-xl transition-colors cursor-pointer"
            >
              <FileText class="w-4 h-4 text-tint-sky-icon" />
              <span>Export .LRC Lyrics</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
