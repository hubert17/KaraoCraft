<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { useProjectStore } from '../stores/projectStore';
import KaraokeRenderer from './KaraokeRenderer.vue';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { KARAOKE_FONTS, normalizeKaraokeFont } from '../services/karaokeFonts';
import { Minus, Plus } from '@lucide/vue';

const project = useProjectStore();

const pageRef = ref<HTMLDivElement | null>(null);
const belowVideoRef = ref<HTMLDivElement | null>(null);
const previewMaxHeightPx = ref(270);
const selectedColorTabIdx = ref(0);
let resizeObserver: ResizeObserver | null = null;

function recalcPreviewHeight() {
  if (!pageRef.value || !belowVideoRef.value) return;
  const pageH = pageRef.value.clientHeight;
  if (window.innerWidth < 1024) {
    previewMaxHeightPx.value = Math.min(260, Math.max(165, Math.floor(pageH * 0.36)));
    return;
  }
  const belowH = belowVideoRef.value.offsetHeight;
  // Account for vertical padding (py-5 -> 40px) + gap between preview & bottom controls (20px)
  const available = pageH - belowH - 60;
  previewMaxHeightPx.value = Math.max(190, Math.floor(available));
}

onMounted(() => {
  recalcPreviewHeight();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => recalcPreviewHeight());
    if (pageRef.value) resizeObserver.observe(pageRef.value);
    if (belowVideoRef.value) resizeObserver.observe(belowVideoRef.value);
  }
});

onUnmounted(() => {
  resizeObserver?.disconnect();
});

function setAspectRatio(ratio: '4:3' | '16:9') {
  project.options.aspectRatio = ratio;
  project.options.textSize = ratio === '16:9' ? 40 : 32;
}

function adjustTextSize(delta: number) {
  const next = Math.max(16, Math.min(64, project.options.textSize + delta));
  project.options.textSize = next;
}

function adjustTrackFontScale(trackIdx: number, delta: number) {
  const tr = project.tracks[trackIdx];
  if (!tr) return;
  const next = Math.round(Math.max(0.6, Math.min(1.1, tr.style.fontScale + delta)) * 100) / 100;
  project.setTrackStyle(trackIdx, { fontScale: next });
}

function getSafeColorTabIdx(): number {
  return selectedColorTabIdx.value < project.tracks.length ? selectedColorTabIdx.value : 0;
}

function getSectionLabel(idx: number): string {
  const total = project.tracks.length;
  if (total <= 1) return '';
  if (total === 2) return idx === 0 ? 'Top' : 'Bottom';
  if (idx === 0) return 'Top';
  if (idx === 1) return 'Mid';
  return 'Bot';
}

function applyPreset(preset: 'croonify' | 'gold' | 'magenta' | 'emerald' | 'crimson') {
  if (preset === 'croonify') {
    project.options.bgColor = '#000000';
    project.options.activeColor = '#3dbeff';
    project.options.unsungColor = '#ffffff';
    project.options.outlineColor = '#004bfa';
  } else if (preset === 'gold') {
    project.options.bgColor = '#090d16';
    project.options.activeColor = '#facc15';
    project.options.unsungColor = '#ffffff';
    project.options.outlineColor = '#1e293b';
  } else if (preset === 'magenta') {
    project.options.bgColor = '#0f0720';
    project.options.activeColor = '#f472b6';
    project.options.unsungColor = '#ffffff';
    project.options.outlineColor = '#6d28d9';
  } else if (preset === 'emerald') {
    project.options.bgColor = '#04130e';
    project.options.activeColor = '#34d399';
    project.options.unsungColor = '#ffffff';
    project.options.outlineColor = '#065f46';
  } else if (preset === 'crimson') {
    project.options.bgColor = '#120608';
    project.options.activeColor = '#ff4d4f';
    project.options.unsungColor = '#ffffff';
    project.options.outlineColor = '#991b1b';
  }
  if (project.primaryTrack) {
    project.setTrackStyle(project.primaryTrackIndex, { activeColor: project.options.activeColor });
  }
}
</script>

<template>
  <div ref="pageRef" class="h-full overflow-y-auto bg-background px-4 py-4 sm:px-6 lg:px-8 lg:py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
    <div class="max-w-5xl mx-auto flex flex-col gap-4 lg:gap-5">
      <!-- Top Interactive Preview Stage (scales proportionally with available window height) -->
      <div class="flex flex-col items-center">
        <KaraokeRenderer :editable-box="true" :max-height-px="previewMaxHeightPx" />
      </div>

      <!-- Controls & Options Cards (kept visible below the dynamically resized video panel) -->
      <div ref="belowVideoRef" class="space-y-4">
        <!-- H-Center & V-Center Checkboxes (Slides 3, 4, 5) -->
        <div class="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm sm:text-base font-semibold text-foreground">
          <label class="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              :checked="project.options.hCenter"
              @change="project.toggleHCenter(($event.target as HTMLInputElement).checked)"
              class="w-4 h-4 rounded accent-brand-purple cursor-pointer"
            />
            <span>H-Center</span>
          </label>

          <label class="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              :checked="project.options.vCenter"
              @change="project.toggleVCenter(($event.target as HTMLInputElement).checked)"
              class="w-4 h-4 rounded accent-brand-purple cursor-pointer"
            />
            <span>V-Center</span>
          </label>

          <span class="text-xs sm:text-sm font-normal text-muted-foreground text-center">
            Drag the 4 white circles on the preview screen to adjust lyrics width & line spacing
          </span>
        </div>

        <!-- Streamlined Single-View Options Cards (Combining Video, Text & Frames!) -->
        <div class="border border-border rounded-2xl bg-surface-subtle p-3.5 sm:p-5">
          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 lg:gap-5">
            <!-- Card 1: Screen & Frame Layout -->
            <div class="bg-card rounded-2xl shadow-card border border-border p-4 lg:p-5 space-y-4 lg:space-y-5">
              <h3 class="text-lg font-bold text-foreground border-b border-border-subtle pb-2">
                Screen & Frames
              </h3>

              <!-- Aspect Ratio -->
              <div class="flex items-center justify-between gap-3">
                <span class="text-base font-medium text-ink-secondary">Aspect</span>
                <div class="inline-flex rounded-xl bg-surface-well p-1">
                  <button
                    type="button"
                    @click="setAspectRatio('4:3')"
                    class="px-4 py-1.5 rounded-lg text-base font-semibold transition-all cursor-pointer"
                    :class="
                      project.options.aspectRatio === '4:3'
                        ? 'bg-brand-purple text-white shadow-xs'
                        : 'text-ink-secondary hover:text-foreground'
                    "
                  >
                    4:3
                  </button>
                  <button
                    type="button"
                    @click="setAspectRatio('16:9')"
                    class="px-4 py-1.5 rounded-lg text-base font-semibold transition-all cursor-pointer"
                    :class="
                      project.options.aspectRatio === '16:9'
                        ? 'bg-brand-purple text-white shadow-xs'
                        : 'text-ink-secondary hover:text-foreground'
                    "
                  >
                    16:9
                  </button>
                </div>
              </div>

            <!-- Lines per Frame -->
            <div class="flex items-center justify-between gap-3">
              <div>
                <div class="text-base font-medium text-ink-secondary">Lines / Frame</div>
                <div class="text-xs text-muted-foreground">
                  {{ project.totalFramesCount }} frames
                  <span v-if="project.tracks.length > 1" class="text-brand-ink font-semibold">
                    · Max 2 (multi-lyrics)
                  </span>
                </div>
              </div>
              <div class="inline-flex items-center rounded-xl border border-input bg-surface-input overflow-hidden">
                <button
                  type="button"
                  :disabled="project.options.linesPerFrame <= 1"
                  @click="project.setLinesPerFrame(project.options.linesPerFrame - 1)"
                  class="w-10 h-10 flex items-center justify-center bg-surface-well hover:bg-surface-well-hover disabled:opacity-40 text-foreground transition-colors cursor-pointer"
                >
                  <Minus class="w-4 h-4" />
                </button>
                <span class="w-12 text-center text-lg font-bold text-foreground select-none">
                  {{ project.options.linesPerFrame }}
                </span>
                <button
                  type="button"
                  :disabled="project.options.linesPerFrame >= project.maxLinesPerFrame"
                  @click="project.setLinesPerFrame(project.options.linesPerFrame + 1)"
                  class="w-10 h-10 flex items-center justify-center bg-surface-well hover:bg-surface-well-hover disabled:opacity-40 text-foreground transition-colors cursor-pointer"
                >
                  <Plus class="w-4 h-4" />
                </button>
              </div>
            </div>

            <!-- Background Color -->
            <div class="flex items-center justify-between gap-3">
              <label for="opt-bg-color" class="text-base font-medium text-ink-secondary">
                Background
              </label>
              <input
                id="opt-bg-color"
                v-model="project.options.bgColor"
                type="color"
                class="clean-swatch w-24 sm:w-28 h-10"
              />
            </div>
          </div>

          <!-- Card 2: Text Size & Typography -->
          <div
            class="bg-card rounded-2xl shadow-card border border-border p-4 lg:p-5"
            :class="project.tracks.length <= 1 ? 'space-y-3.5' : 'space-y-4 lg:space-y-5'"
          >
            <h3 class="text-lg font-bold text-foreground border-b border-border-subtle pb-2">
              Typography
            </h3>

            <!-- Text Size -->
            <div class="flex items-center justify-between gap-3">
              <span class="text-base font-medium text-ink-secondary">Text Size</span>
              <div class="inline-flex items-center rounded-xl border border-input bg-surface-input overflow-hidden">
                <button
                  type="button"
                  @click="adjustTextSize(-2)"
                  class="w-10 h-10 flex items-center justify-center bg-surface-well hover:bg-surface-well-hover text-foreground transition-colors cursor-pointer"
                >
                  <Minus class="w-4 h-4" />
                </button>
                <span class="w-14 text-center text-lg font-bold text-foreground select-none">
                  {{ project.options.textSize }}
                </span>
                <button
                  type="button"
                  @click="adjustTextSize(2)"
                  class="w-10 h-10 flex items-center justify-center bg-surface-well hover:bg-surface-well-hover text-foreground transition-colors cursor-pointer"
                >
                  <Plus class="w-4 h-4" />
                </button>
              </div>
            </div>

            <!-- Bold -->
            <div class="flex items-center justify-between gap-3">
              <span class="text-base font-medium text-ink-secondary">Bold</span>
              <div class="inline-flex rounded-xl bg-surface-well p-1">
                <button
                  type="button"
                  @click="project.options.bold = false"
                  class="px-4 py-1.5 rounded-lg text-base font-semibold transition-all cursor-pointer"
                  :class="
                    !project.options.bold
                      ? 'bg-brand-purple text-white shadow-xs'
                      : 'text-ink-secondary hover:text-foreground'
                  "
                >
                  Reg
                </button>
                <button
                  type="button"
                  @click="project.options.bold = true"
                  class="px-4 py-1.5 rounded-lg text-base font-semibold transition-all cursor-pointer"
                  :class="
                    project.options.bold
                      ? 'bg-brand-purple text-white shadow-xs'
                      : 'text-ink-secondary hover:text-foreground'
                  "
                >
                  Bold
                </button>
              </div>
            </div>

            <!-- Outline Toggle -->
            <div class="flex items-center justify-between gap-3">
              <span class="text-base font-medium text-ink-secondary">Outline</span>
              <div class="inline-flex rounded-xl bg-surface-well p-1">
                <button
                  type="button"
                  @click="project.options.outline = false"
                  class="px-4 py-1.5 rounded-lg text-base font-semibold transition-all cursor-pointer"
                  :class="
                    !project.options.outline
                      ? 'bg-brand-purple text-white shadow-xs'
                      : 'text-ink-secondary hover:text-foreground'
                  "
                >
                  Off
                </button>
                <button
                  type="button"
                  @click="project.options.outline = true"
                  class="px-4 py-1.5 rounded-lg text-base font-semibold transition-all cursor-pointer"
                  :class="
                    project.options.outline
                      ? 'bg-brand-purple text-white shadow-xs'
                      : 'text-ink-secondary hover:text-foreground'
                  "
                >
                  On
                </button>
              </div>
            </div>

            <!-- Adaptive Font Selector (single-track mode) -->
            <div v-if="project.tracks.length <= 1" class="flex items-center justify-between gap-3">
              <span class="text-base font-medium text-ink-secondary">Font</span>
              <Select
                :model-value="normalizeKaraokeFont(project.tracks[0]?.style.fontFamily)"
                @update:model-value="
                  (v) => {
                    if (v != null) project.setTrackStyle(0, { fontFamily: String(v) });
                  }
                "
              >
                <SelectTrigger
                  aria-label="Karaoke Font"
                  class="h-10 w-[160px] sm:w-[180px] rounded-xl border-input bg-surface-input px-3 text-sm font-semibold text-foreground cursor-pointer"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent class="rounded-xl">
                  <SelectItem
                    v-for="font in KARAOKE_FONTS"
                    :key="font.value"
                    :value="font.value"
                    class="cursor-pointer"
                  >
                    <span :style="{ fontFamily: font.cssStack }">{{ font.label }}</span>
                    <span class="ml-2 text-[11px] font-normal text-muted-foreground">{{ font.tag }}</span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <!-- Card 3: Karaoke Colors & Presets -->
          <div class="bg-card rounded-2xl shadow-card border border-border p-4 lg:p-5 space-y-4 md:col-span-2 lg:col-span-1">
            <div class="flex items-center justify-between border-b border-border-subtle pb-2">
              <h3 class="text-lg font-bold text-foreground">Colors</h3>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  @click="applyPreset('croonify')"
                  class="w-5 h-5 rounded-full bg-[#004bfa] border border-input hover:scale-110 transition-transform cursor-pointer"
                  title="Classic Croonify Blue"
                ></button>
                <button
                  type="button"
                  @click="applyPreset('gold')"
                  class="w-5 h-5 rounded-full bg-[#facc15] border border-input hover:scale-110 transition-transform cursor-pointer"
                  title="Classic Gold Karaoke"
                ></button>
                <button
                  type="button"
                  @click="applyPreset('magenta')"
                  class="w-5 h-5 rounded-full bg-[#f472b6] border border-input hover:scale-110 transition-transform cursor-pointer"
                  title="Pop Magenta"
                ></button>
                <button
                  type="button"
                  @click="applyPreset('emerald')"
                  class="w-5 h-5 rounded-full bg-[#10b981] border border-input hover:scale-110 transition-transform cursor-pointer"
                  title="KTV Emerald Mint"
                ></button>
                <button
                  type="button"
                  @click="applyPreset('crimson')"
                  class="w-5 h-5 rounded-full bg-[#ef4444] border border-input hover:scale-110 transition-transform cursor-pointer"
                  title="Stage Ruby Red"
                ></button>
              </div>
            </div>

            <div class="flex items-center justify-between gap-3">
              <label for="opt-active-color" class="text-base font-medium text-ink-secondary">
                Sung Sweep
              </label>
              <input
                v-if="project.tracks.length <= 1"
                id="opt-active-color"
                v-model="project.options.activeColor"
                type="color"
                class="clean-swatch w-24 sm:w-28 h-9"
              />
              <input
                v-else
                id="opt-active-color"
                :value="project.tracks[getSafeColorTabIdx()].style.activeColor"
                @input="
                  project.setTrackStyle(getSafeColorTabIdx(), {
                    activeColor: ($event.target as HTMLInputElement).value,
                  })
                "
                type="color"
                class="clean-swatch w-24 sm:w-28 h-9"
              />
            </div>

            <div class="flex items-center justify-between gap-3">
              <label for="opt-base-color" class="text-base font-medium text-ink-secondary">
                Base Text
              </label>
              <input
                id="opt-base-color"
                v-model="project.options.unsungColor"
                type="color"
                class="clean-swatch w-24 sm:w-28 h-9"
              />
            </div>

            <div class="flex items-center justify-between gap-3">
              <label for="opt-outline-color" class="text-base font-medium text-ink-secondary">
                Outline Color
              </label>
              <input
                id="opt-outline-color"
                v-model="project.options.outlineColor"
                type="color"
                class="clean-swatch w-24 sm:w-28 h-9"
              />
            </div>
          </div>
        </div>

        <!-- Per-Track Styling Bar (visible when 2 or 3 lyrics tabs exist) -->
        <div
          v-if="project.tracks.length > 1"
          class="mt-4 bg-card rounded-2xl shadow-card border border-border px-3 py-3 sm:px-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs font-bold uppercase tracking-wider text-muted-foreground mr-1">
              Track Style:
            </span>
            <button
              v-for="(tr, idx) in project.tracks"
              :key="`opt-tr-${tr.id}`"
              type="button"
              @click="selectedColorTabIdx = idx"
              class="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer"
              :class="
                getSafeColorTabIdx() === idx
                  ? 'bg-foreground text-background border-foreground'
                  : 'bg-surface-well text-ink-secondary border-border hover:bg-surface-well-hover'
              "
            >
              <span
                class="w-2.5 h-2.5 rounded-full border border-white/60"
                :style="{ backgroundColor: tr.style.activeColor }"
              ></span>
              <span>{{ tr.name }}</span>
              <span
                class="text-[10px] font-semibold px-1 rounded"
                :class="
                  getSafeColorTabIdx() === idx
                    ? 'bg-background/20 text-background'
                    : 'bg-surface-hover text-muted-foreground'
                "
              >
                {{ getSectionLabel(idx) }}
              </span>
            </button>

            <!-- Track Font Selector next to Lyrics pills -->
            <div class="sm:ml-2 sm:pl-2.5 sm:border-l sm:border-border flex items-center gap-2">
              <span class="text-xs font-semibold text-muted-foreground">Font:</span>
              <Select
                :model-value="normalizeKaraokeFont(project.tracks[getSafeColorTabIdx()]?.style.fontFamily)"
                @update:model-value="
                  (v) => {
                    if (v != null) project.setTrackStyle(getSafeColorTabIdx(), { fontFamily: String(v) });
                  }
                "
              >
                <SelectTrigger
                  aria-label="Track Karaoke Font"
                  class="h-8 min-w-[155px] sm:min-w-[175px] rounded-lg border-input bg-surface-input px-2.5 text-xs font-semibold text-foreground cursor-pointer"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent class="rounded-xl">
                  <SelectItem
                    v-for="font in KARAOKE_FONTS"
                    :key="font.value"
                    :value="font.value"
                    class="cursor-pointer"
                  >
                    <span :style="{ fontFamily: font.cssStack }">{{ font.label }}</span>
                    <span class="ml-2 text-[11px] font-normal text-muted-foreground">{{ font.tag }}</span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-4">
            <!-- Sections vs Grouped Layout Toggle -->
            <div class="flex items-center gap-2">
              <span class="text-xs font-semibold text-muted-foreground">Layout:</span>
              <div class="inline-flex rounded-lg bg-surface-well p-0.5">
                <button
                  type="button"
                  @click="project.options.multiTrackLayout = 'sections'"
                  class="px-2.5 py-1 rounded-md text-xs font-bold transition-all cursor-pointer"
                  :class="
                    (project.options.multiTrackLayout ?? 'sections') === 'sections'
                      ? 'bg-brand-purple text-white shadow-2xs'
                      : 'text-ink-secondary hover:text-foreground'
                  "
                  title="Separate Top / Middle / Bottom zones for each lyrics tab"
                >
                  Sections
                </button>
                <button
                  type="button"
                  @click="project.options.multiTrackLayout = 'grouped'"
                  class="px-2.5 py-1 rounded-md text-xs font-bold transition-all cursor-pointer"
                  :class="
                    project.options.multiTrackLayout === 'grouped'
                      ? 'bg-brand-purple text-white shadow-2xs'
                      : 'text-ink-secondary hover:text-foreground'
                  "
                  title="Group matching lines together per phrase"
                >
                  Grouped
                </button>
              </div>
            </div>
            <!-- Relative Font Scale -->
            <div class="flex items-center gap-2">
              <span class="text-xs font-semibold text-muted-foreground">Scale:</span>
              <div class="inline-flex items-center rounded-lg border border-input bg-surface-input overflow-hidden">
                <button
                  type="button"
                  :disabled="project.tracks[getSafeColorTabIdx()].style.fontScale <= 0.6"
                  @click="adjustTrackFontScale(getSafeColorTabIdx(), -0.05)"
                  class="w-7 h-7 flex items-center justify-center bg-surface-well hover:bg-surface-well-hover disabled:opacity-40 text-foreground cursor-pointer"
                >
                  <Minus class="w-3.5 h-3.5" />
                </button>
                <span class="w-11 text-center text-xs font-bold text-foreground tabular-nums select-none">
                  {{ Math.round(project.tracks[getSafeColorTabIdx()].style.fontScale * 100) }}%
                </span>
                <button
                  type="button"
                  :disabled="project.tracks[getSafeColorTabIdx()].style.fontScale >= 1.1"
                  @click="adjustTrackFontScale(getSafeColorTabIdx(), 0.05)"
                  class="w-7 h-7 flex items-center justify-center bg-surface-well hover:bg-surface-well-hover disabled:opacity-40 text-foreground cursor-pointer"
                >
                  <Plus class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <!-- Highlight Mode -->
            <div class="flex items-center gap-2">
              <span class="text-xs font-semibold text-muted-foreground">Highlight:</span>
              <div class="inline-flex rounded-lg bg-surface-well p-0.5">
                <button
                  v-for="mode in (['sweep', 'line', 'static'] as const)"
                  :key="mode"
                  type="button"
                  @click="project.setTrackStyle(getSafeColorTabIdx(), { highlightMode: mode })"
                  class="px-2.5 py-1 rounded-md text-xs font-bold capitalize transition-all cursor-pointer"
                  :class="
                    project.tracks[getSafeColorTabIdx()].style.highlightMode === mode
                      ? 'bg-brand-purple text-white shadow-2xs'
                      : 'text-ink-secondary hover:text-foreground'
                  "
                >
                  {{ mode }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  </div>
</template>
