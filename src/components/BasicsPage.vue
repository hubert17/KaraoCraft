<script setup lang="ts">
import { ref, computed, nextTick, onUnmounted } from 'vue';
import { useProjectStore } from '../stores/projectStore';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  RefreshCw,
  Eraser,
  Upload,
  CaseSensitive,
  CaseUpper,
  Plus,
  X,
  Columns2,
  Square,
  Pencil,
  Link2,
  GripVertical,
  Check,
  Loader2,
  Sparkles,
} from '@lucide/vue';

const project = useProjectStore();

const fileInputRefs = ref<(HTMLInputElement | null)[]>([]);
const splitTextareaRefs = ref<(HTMLTextAreaElement | null)[]>([]);
const splitGutterRefs = ref<(HTMLDivElement | null)[]>([]);
const editingTabIdx = ref<number | null>(null);
const editingTabName = ref('');
const renameInputRef = ref<HTMLInputElement | null>(null);

const tabPillRefs = ref<(HTMLElement | null)[]>([]);
const pointerDragFromIdx = ref<number | null>(null);
const isPointerDragging = ref(false);
const dropInsertIndex = ref<number | null>(null);
const dragGhostPos = ref<{ x: number; y: number } | null>(null);
let suppressNextTabClick = false;
let activeDragCleanup: (() => void) | null = null;

onUnmounted(() => {
  activeDragCleanup?.();
});

let isSyncingScroll = false;

const activeTrack = computed(
  () => project.tracks[project.activeLyricsTabIndex] ?? project.tracks[0]
);

const isSplitActive = computed(
  () => project.tracks.length >= 2 && project.lyricsViewMode === 'split'
);

function getSectionLabel(idx: number): string {
  const total = project.tracks.length;
  if (total <= 1) return '';
  if (total === 2) return idx === 0 ? 'Top' : 'Bottom';
  if (idx === 0) return 'Top';
  if (idx === 1) return 'Middle';
  return 'Bottom';
}

function countNonEmptyLines(raw: string): number {
  return raw
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0).length;
}

function getAllLineNumbers(raw: string): number[] {
  const count = Math.max(1, raw.split(/\r\n|\r|\n/).length);
  return Array.from({ length: count }, (_, i) => i + 1);
}

const primaryLineCount = computed(() => countNonEmptyLines(project.primaryTrack.rawLyrics ?? ''));

function getLineMatchStatus(trackIdx: number): { count: number; matches: boolean } {
  const count = countNonEmptyLines(project.tracks[trackIdx]?.rawLyrics ?? '');
  return {
    count,
    matches: count === primaryLineCount.value,
  };
}

async function handleBrowseTrackVocal(trackIdx: number) {
  const handledNatively = await project.browseTrackVocalFile(trackIdx);
  if (!handledNatively) {
    fileInputRefs.value[trackIdx]?.click();
  }
}

async function onTrackVocalChange(trackIdx: number, e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    await project.selectTrackVocalFile(trackIdx, file);
  }
  input.value = '';
}

function startRenameTab(idx: number) {
  const tr = project.tracks[idx];
  if (!tr) return;
  editingTabIdx.value = idx;
  editingTabName.value = tr.name;
  nextTick(() => {
    renameInputRef.value?.focus();
    renameInputRef.value?.select();
  });
}

function commitRenameTab() {
  if (editingTabIdx.value !== null) {
    project.renameLyricsTrack(editingTabIdx.value, editingTabName.value);
    editingTabIdx.value = null;
  }
}

function onTabClick(idx: number) {
  if (suppressNextTabClick) {
    suppressNextTabClick = false;
    return;
  }
  project.activeLyricsTabIndex = idx;
}

function showInsertionBarAt(pos: number): boolean {
  if (!isPointerDragging.value || dropInsertIndex.value !== pos || pointerDragFromIdx.value === null) {
    return false;
  }
  // Hide no-op positions directly adjacent to the dragged tab itself
  return pos !== pointerDragFromIdx.value && pos !== pointerDragFromIdx.value + 1;
}

function onTabPointerDown(idx: number, e: PointerEvent) {
  if (e.button !== 0 || project.tracks.length <= 1 || editingTabIdx.value !== null) {
    return;
  }
  const targetEl = e.target as HTMLElement | null;
  if (targetEl?.closest('button, input')) {
    return;
  }

  activeDragCleanup?.();

  const startX = e.clientX;
  const startY = e.clientY;
  let dragging = false;

  const computeInsertPos = (clientX: number): number => {
    const count = project.tracks.length;
    for (let i = 0; i < count; i++) {
      const el = tabPillRefs.value[i];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const midX = rect.left + rect.width * 0.5;
      if (clientX < midX) {
        return i;
      }
    }
    return count;
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    document.body.style.cursor = '';
    activeDragCleanup = null;
  };

  const onMove = (ev: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) {
        return;
      }
      dragging = true;
      isPointerDragging.value = true;
      pointerDragFromIdx.value = idx;
      document.body.style.cursor = 'grabbing';
    }
    dragGhostPos.value = { x: ev.clientX, y: ev.clientY };
    dropInsertIndex.value = computeInsertPos(ev.clientX);
  };

  const finishDrag = (commit: boolean) => {
    cleanup();
    if (dragging) {
      const ins = dropInsertIndex.value;
      if (commit && ins !== null && ins !== idx && ins !== idx + 1) {
        const targetIdx = ins > idx ? ins - 1 : ins;
        project.reorderLyricsTracks(idx, targetIdx);
      }
      suppressNextTabClick = true;
      setTimeout(() => {
        suppressNextTabClick = false;
      }, 60);
    }
    isPointerDragging.value = false;
    pointerDragFromIdx.value = null;
    dropInsertIndex.value = null;
    dragGhostPos.value = null;
  };

  const onUp = () => finishDrag(true);
  const onCancel = () => finishDrag(false);

  activeDragCleanup = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}

function onSplitScroll(sourceIdx: number) {
  const srcTa = splitTextareaRefs.value[sourceIdx];
  if (!srcTa) return;

  const srcGutter = splitGutterRefs.value[sourceIdx];
  if (srcGutter) {
    srcGutter.scrollTop = srcTa.scrollTop;
  }

  if (!project.syncSplitScroll || isSyncingScroll) return;
  isSyncingScroll = true;
  const top = srcTa.scrollTop;
  splitTextareaRefs.value.forEach((ta, idx) => {
    if (ta && idx !== sourceIdx) {
      ta.scrollTop = top;
      const g = splitGutterRefs.value[idx];
      if (g) g.scrollTop = top;
    }
  });
  requestAnimationFrame(() => {
    isSyncingScroll = false;
  });
}
</script>

<template>
  <div class="h-full overflow-y-auto lg:overflow-hidden bg-white px-4 py-4 sm:px-6 lg:px-8 lg:py-5 flex flex-col">
    <div
      class="w-full min-h-full lg:h-full lg:flex-1 lg:min-h-0 flex flex-col gap-3.5 transition-all"
      :class="isSplitActive ? 'max-w-full' : 'max-w-4xl'"
    >
      <!-- Lyrics / Vocal Changed Banner -->
      <div
        v-if="project.lyricsModifiedSinceSync || project.isBusySubmitting"
        class="shrink-0 bg-amber-50 border border-amber-300 rounded-2xl px-3.5 py-2.5 sm:px-5 sm:py-3 flex flex-wrap items-center justify-between gap-3 sm:gap-4"
      >
        <div class="text-sm sm:text-base text-amber-950">
          <template v-if="project.anyTrackNeedsStemSeparation">
            <strong>Full song detected on vocal stem.</strong> Extract clean vocals &amp; re-sync timings before editing.
          </template>
          <template v-else>
            <strong>Lyrics or vocal stem updated.</strong> Re-align timings so Line &amp; Word Timings match.
          </template>
          <div v-if="project.separationError" class="text-xs font-medium text-red-700 mt-1">
            {{ project.separationError }}
          </div>
        </div>
        <button
          type="button"
          :disabled="project.isBusySubmitting"
          @click="project.applyBasicsChangesAndResync()"
          class="inline-flex items-center gap-2 bg-brand-purple hover:bg-brand-purpleHover disabled:opacity-65 text-white font-semibold text-sm sm:text-base px-4 py-2 rounded-xl shadow-sm transition-colors cursor-pointer disabled:cursor-wait"
        >
          <Loader2 v-if="project.isBusySubmitting" class="w-4 h-4 animate-spin" />
          <Sparkles v-else-if="project.anyTrackNeedsStemSeparation" class="w-4 h-4" />
          <RefreshCw v-else class="w-4 h-4" />
          <span>
            {{
              project.isBusySubmitting
                ? `${project.submitStatusMessage || 'Syncing…'} ${Math.round(project.submitProgress)}%`
                : project.anyTrackNeedsStemSeparation
                  ? 'Extract Vocals & Re-Sync'
                  : 'Apply & Re-Sync Lyrics'
            }}
          </span>
        </button>
      </div>

      <!-- Title & Artist Row -->
      <div :class="isSplitActive ? 'shrink-0 grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4' : 'shrink-0 flex flex-col gap-3'">
        <div>
          <label
            for="basics-title"
            class="block font-bold text-slate-800 mb-1"
            :class="isSplitActive ? 'text-sm' : 'text-lg'"
          >
            Title
          </label>
          <input
            id="basics-title"
            v-model="project.title"
            type="text"
            placeholder="Song Title"
            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-purple focus:border-brand-purple"
          />
        </div>

        <div>
          <label
            for="basics-artist"
            class="block font-bold text-slate-800 mb-1"
            :class="isSplitActive ? 'text-sm' : 'text-lg'"
          >
            Artist
          </label>
          <input
            id="basics-artist"
            v-model="project.artist"
            type="text"
            placeholder="Artist Name"
            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-purple focus:border-brand-purple"
          />
        </div>
      </div>

      <!-- Hidden file inputs for each track (0..2) -->
      <input
        v-for="(tr, idx) in project.tracks"
        :key="`input-${tr.id}`"
        :ref="(el) => { fileInputRefs[idx] = el as HTMLInputElement | null; }"
        type="file"
        accept="audio/*,video/*,.mp3,.wav,.m4a,.flac,.aac,.ogg,.mp4"
        class="hidden"
        @change="onTrackVocalChange(idx, $event)"
      />

      <!-- Lyrics Tabs Header (Pointer-draggable to reorder Top / Middle / Bottom) + View Switcher -->
      <div class="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
        <div class="flex flex-wrap items-center gap-1.5">
          <div
            v-for="(tr, idx) in project.tracks"
            :key="tr.id"
            class="relative flex items-center"
          >
            <!-- Vertical black cursor-like insertion bar before tab idx -->
            <div
              v-if="showInsertionBarAt(idx)"
              class="absolute -left-[5px] top-1/2 -translate-y-1/2 w-[2.5px] h-7 bg-slate-950 rounded-full pointer-events-none z-30 shadow-xs"
            ></div>

            <div
              :ref="(el) => { tabPillRefs[idx] = el as HTMLElement | null; }"
              @pointerdown="onTabPointerDown(idx, $event)"
              @click="onTabClick(idx)"
              @dblclick="startRenameTab(idx)"
              class="group inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-bold border transition-all select-none"
              :class="[
                project.tracks.length > 1 && editingTabIdx !== idx ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
                isSplitActive || project.activeLyricsTabIndex === idx
                  ? 'bg-white border-slate-300 text-slate-900 shadow-2xs ring-1 ring-slate-200'
                  : 'bg-slate-100/80 border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                isPointerDragging && pointerDragFromIdx === idx ? 'opacity-40' : '',
              ]"
              :title="
                project.tracks.length > 1
                  ? `Drag to reorder screen section (${getSectionLabel(idx)}) • Double-click to rename`
                  : 'Double-click to rename'
              "
            >
              <GripVertical
                v-if="project.tracks.length > 1 && editingTabIdx !== idx"
                class="w-3.5 h-3.5 text-slate-400 shrink-0 -ml-1 touch-none"
              />
              <span
                class="w-2.5 h-2.5 rounded-full shrink-0"
                :style="{ backgroundColor: tr.style.activeColor }"
              ></span>

              <template v-if="editingTabIdx === idx">
                <input
                  ref="renameInputRef"
                  v-model="editingTabName"
                  type="text"
                  maxlength="28"
                  @click.stop
                  @blur="commitRenameTab"
                  @keydown.enter.prevent="commitRenameTab"
                  @keydown.escape.prevent="editingTabIdx = null"
                  class="w-24 px-1.5 py-0 text-sm font-bold text-slate-900 bg-slate-50 border border-brand-purple rounded outline-none"
                />
                <button
                  type="button"
                  @mousedown.prevent="commitRenameTab"
                  class="text-emerald-600 hover:text-emerald-700 cursor-pointer"
                  title="Save tab name"
                >
                  <Check class="w-3.5 h-3.5" />
                </button>
              </template>

              <template v-else>
                <span>{{ tr.name }}</span>

                <span
                  v-if="project.tracks.length > 1"
                  class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500"
                >
                  {{ getSectionLabel(idx) }}
                </span>

                <button
                  type="button"
                  @click.stop="startRenameTab(idx)"
                  class="text-slate-400 hover:text-slate-700 transition-opacity cursor-pointer"
                  :class="
                    isSplitActive || project.activeLyricsTabIndex === idx
                      ? 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100'
                      : 'opacity-0 group-hover:opacity-100'
                  "
                  title="Rename tab"
                >
                  <Pencil class="w-3 h-3" />
                </button>

                <!-- Close button hidden while editing tab name and disabled for Main track -->
                <button
                  v-if="!tr.isPrimary"
                  type="button"
                  @click.stop="project.removeLyricsTrack(idx)"
                  class="text-slate-400 hover:text-red-600 transition-colors cursor-pointer"
                  title="Remove lyrics tab"
                >
                  <X class="w-3.5 h-3.5" />
                </button>
              </template>
            </div>

            <!-- Vertical black cursor-like insertion bar after the last tab -->
            <div
              v-if="idx === project.tracks.length - 1 && showInsertionBarAt(project.tracks.length)"
              class="absolute -right-[5px] top-1/2 -translate-y-1/2 w-[2.5px] h-7 bg-slate-950 rounded-full pointer-events-none z-30 shadow-xs"
            ></div>
          </div>

          <!-- + Lyrics button (Max 3 tabs) -->
          <button
            v-if="project.tracks.length < 3"
            type="button"
            @click="project.addLyricsTrack()"
            class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-sm font-semibold text-brand-purple bg-purple-50/70 hover:bg-purple-100/80 border border-purple-200 transition-colors cursor-pointer"
            title="Add additional lyrics tab (max 3)"
          >
            <Plus class="w-3.5 h-3.5" />
            <span>Lyrics</span>
          </button>
        </div>

        <!-- Full View vs Split View + Sync Scroll -->
        <div v-if="project.tracks.length >= 2" class="flex items-center gap-2">
          <button
            v-if="isSplitActive"
            type="button"
            @click="project.syncSplitScroll = !project.syncSplitScroll"
            class="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer"
            :class="
              project.syncSplitScroll
                ? 'bg-sky-50 border-sky-300 text-sky-900'
                : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
            "
            title="Synchronize vertical scrolling across split columns"
          >
            <Link2 class="w-3.5 h-3.5" />
            <span>Sync Scroll</span>
          </button>

          <div class="inline-flex rounded-xl bg-slate-200/80 p-0.5">
            <button
              type="button"
              @click="project.lyricsViewMode = 'full'"
              class="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer"
              :class="
                project.lyricsViewMode === 'full'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              "
            >
              <Square class="w-3.5 h-3.5" />
              <span>Full View</span>
            </button>
            <button
              type="button"
              @click="project.lyricsViewMode = 'split'"
              class="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer"
              :class="
                project.lyricsViewMode === 'split'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              "
            >
              <Columns2 class="w-3.5 h-3.5" />
              <span>Split View</span>
            </button>
          </div>
        </div>
      </div>

      <!-- FULL VIEW (Single active tab) -->
      <div v-if="!isSplitActive" class="flex-1 min-h-0 flex flex-col gap-3">
        <!-- Vocal Stem Row INSIDE the tab, just above the lyrics box -->
        <div class="shrink-0 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 sm:px-4 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
          <div class="text-sm sm:text-base text-slate-700 min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold text-slate-900">Vocal Stem:</span>
              <span v-if="activeTrack.isDecodingAudio" class="text-xs font-semibold text-brand-purple">
                Analyzing audio…
              </span>
              <span v-else-if="activeTrack.vocalFileName" class="truncate font-medium">
                {{ activeTrack.vocalFileName }}
              </span>
              <span v-else-if="activeTrack.isPrimary" class="text-slate-500">
                No audio file loaded
              </span>
              <span v-else class="text-slate-500 text-sm">
                {{
                  activeTrack.timingMode === 'paired'
                    ? `Inherits timing from ${project.primaryTrack.name} (optional separate vocal)`
                    : `Shares ${project.primaryTrack.name} waveform (or attach separate stem)`
                }}
              </span>

              <!-- Full-song detection badge + Skip option -->
              <span
                v-if="activeTrack.needsStemSeparation && activeTrack.vocalFile"
                class="inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full bg-purple-100 text-brand-purple"
              >
                <Sparkles class="w-3 h-3" />
                <span>Full song · Needs stem extract</span>
                <button
                  type="button"
                  @click="activeTrack.needsStemSeparation = false"
                  class="underline underline-offset-2 text-slate-600 hover:text-slate-900 ml-0.5 cursor-pointer"
                >
                  Skip
                </button>
              </span>
            </div>
            <div
              v-if="activeTrack.vocalFilePath"
              class="text-xs text-slate-500 font-mono truncate mt-0.5"
              :title="activeTrack.vocalFilePath"
            >
              Path: {{ activeTrack.vocalFilePath }}
            </div>
            <div v-if="activeTrack.audioError" class="text-xs font-medium text-red-600 mt-1">
              {{ activeTrack.audioError }}
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
            <!-- Paired vs Duet Mode Pill (Non-primary tabs) -->
            <div
              v-if="!activeTrack.isPrimary"
              class="inline-flex rounded-lg bg-slate-200/80 p-0.5"
              title="Paired: stacks 1-to-1 with Main lyrics (multilingual/romanization). Duet: independent singer timing."
            >
              <button
                type="button"
                @click="project.setTrackTimingMode(project.activeLyricsTabIndex, 'paired')"
                class="px-2.5 py-1 rounded-md text-xs font-bold transition-all cursor-pointer"
                :class="
                  activeTrack.timingMode === 'paired'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                "
              >
                Paired
              </button>
              <button
                type="button"
                @click="project.setTrackTimingMode(project.activeLyricsTabIndex, 'independent')"
                class="px-2.5 py-1 rounded-md text-xs font-bold transition-all cursor-pointer"
                :class="
                  activeTrack.timingMode === 'independent'
                    ? 'bg-brand-purple text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                "
              >
                Duet
              </button>
            </div>

            <button
              type="button"
              @click="handleBrowseTrackVocal(project.activeLyricsTabIndex)"
              class="inline-flex items-center justify-center flex-1 sm:flex-initial gap-1.5 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 font-semibold text-sm px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer"
            >
              <Upload class="w-4 h-4" />
              <span>
                {{
                  activeTrack.isPrimary
                    ? 'Replace Vocal File'
                    : activeTrack.vocalFile
                      ? 'Replace Vocal'
                      : 'Attach Vocal File'
                }}
              </span>
            </button>

            <button
              v-if="!activeTrack.isPrimary && activeTrack.vocalFile"
              type="button"
              @click="project.clearTrackVocalFile(project.activeLyricsTabIndex)"
              class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-red-600 hover:bg-red-50 border border-slate-200 transition-colors cursor-pointer"
              title="Remove separate vocal stem and use Main timing"
            >
              <X class="w-3.5 h-3.5" />
              <span>Use {{ project.primaryTrack.name }}</span>
            </button>
          </div>
        </div>

        <!-- Lyrics Label + Line Match Badge + Per-Tab Utilities -->
        <div class="flex-1 min-h-0 flex flex-col">
          <div class="shrink-0 flex items-center justify-between mb-1.5 gap-2">
            <div class="flex items-center gap-2.5">
              <label for="basics-lyrics" class="text-lg font-bold text-slate-800">
                {{ activeTrack.name }}
              </label>
              <span
                v-if="activeTrack.isPrimary && project.tracks.length > 1"
                class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200"
              >
                Main · {{ primaryLineCount }} lines
              </span>
              <span
                v-else-if="!activeTrack.isPrimary && activeTrack.timingMode === 'paired'"
                class="text-xs font-semibold px-2 py-0.5 rounded-full"
                :class="
                  getLineMatchStatus(project.activeLyricsTabIndex).matches
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                "
              >
                {{ getLineMatchStatus(project.activeLyricsTabIndex).count }} / {{ primaryLineCount }} lines
                {{ getLineMatchStatus(project.activeLyricsTabIndex).matches ? '✓' : '⚠' }}
              </span>
            </div>

            <div class="flex items-center gap-1.5">
              <!-- Sentence case -->
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    @click="project.toSentenceCaseLyrics(project.activeLyricsTabIndex)"
                    aria-label="Sentence case"
                    class="inline-flex items-center justify-center text-slate-600 hover:text-brand-purple bg-slate-100 hover:bg-purple-50 border border-slate-200/80 hover:border-purple-200 p-1.5 rounded-lg transition-colors cursor-pointer"
                  >
                    <CaseSensitive class="w-4 h-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Sentence case</TooltipContent>
              </Tooltip>

              <!-- Uppercase -->
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    @click="project.toUpperCaseLyrics(project.activeLyricsTabIndex)"
                    aria-label="Uppercase"
                    class="inline-flex items-center justify-center text-slate-600 hover:text-brand-purple bg-slate-100 hover:bg-purple-50 border border-slate-200/80 hover:border-purple-200 p-1.5 rounded-lg transition-colors cursor-pointer"
                  >
                    <CaseUpper class="w-4 h-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Uppercase</TooltipContent>
              </Tooltip>

              <!-- Remove [Tags] -->
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    @click="project.stripSectionHeaders(project.activeLyricsTabIndex)"
                    aria-label="Remove [Tags]"
                    class="inline-flex items-center justify-center text-slate-600 hover:text-brand-purple bg-slate-100 hover:bg-purple-50 border border-slate-200/80 hover:border-purple-200 p-1.5 rounded-lg transition-colors cursor-pointer"
                  >
                    <Eraser class="w-4 h-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Remove [Tags]</TooltipContent>
              </Tooltip>
            </div>
          </div>

          <textarea
            id="basics-lyrics"
            v-model="activeTrack.rawLyrics"
            :placeholder="
              activeTrack.isPrimary
                ? 'Enter song lyrics (blank line between screen stanzas)...'
                : activeTrack.timingMode === 'paired'
                  ? 'Enter matching lyrics line-by-line (use - on a line to leave a slot blank)...'
                  : 'Enter duet lyrics for this singer...'
            "
            class="flex-1 min-h-[260px] lg:min-h-[120px] w-full rounded-xl border border-slate-400 bg-white p-3 sm:p-4 text-base lg:text-lg font-mono leading-relaxed text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-purple focus:border-brand-purple resize-none"
          ></textarea>
        </div>
      </div>

      <!-- SPLIT VIEW (Side-by-side 2 or 3 columns in exact dragged order) -->
      <div
        v-else
        class="md:flex-1 md:min-h-0 grid gap-3 pb-4 lg:pb-0"
        :class="project.tracks.length === 2 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1 md:grid-cols-3'"
      >
        <div
          v-for="(tr, idx) in project.tracks"
          :key="`split-${tr.id}`"
          class="h-[280px] sm:h-[320px] md:h-auto md:min-h-0 flex flex-col border border-slate-300 rounded-2xl bg-white overflow-hidden shadow-2xs"
        >
          <!-- Column Header -->
          <div class="shrink-0 bg-slate-50 border-b border-slate-200 px-3 py-2 flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span
                class="w-2.5 h-2.5 rounded-full shrink-0"
                :style="{ backgroundColor: tr.style.activeColor }"
              ></span>
              <span class="font-bold text-sm text-slate-900 truncate">{{ tr.name }}</span>
              <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600 shrink-0">
                {{ getSectionLabel(idx) }}
              </span>
              <span
                v-if="tr.isPrimary"
                class="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200 shrink-0"
              >
                Main · {{ primaryLineCount }}
              </span>
              <span
                v-else-if="tr.timingMode === 'paired'"
                class="text-[11px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                :class="
                  getLineMatchStatus(idx).matches
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                "
              >
                {{ getLineMatchStatus(idx).count }}/{{ primaryLineCount }}
                {{ getLineMatchStatus(idx).matches ? '✓' : '⚠' }}
              </span>
            </div>

            <div v-if="!tr.isPrimary" class="inline-flex rounded-lg bg-slate-200/80 p-0.5 shrink-0">
              <button
                type="button"
                @click="project.setTrackTimingMode(idx, 'paired')"
                class="px-2 py-0.5 rounded-md text-[11px] font-bold transition-all cursor-pointer"
                :class="
                  tr.timingMode === 'paired'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600'
                "
              >
                Paired
              </button>
              <button
                type="button"
                @click="project.setTrackTimingMode(idx, 'independent')"
                class="px-2 py-0.5 rounded-md text-[11px] font-bold transition-all cursor-pointer"
                :class="
                  tr.timingMode === 'independent'
                    ? 'bg-brand-purple text-white shadow-2xs'
                    : 'text-slate-600'
                "
              >
                Duet
              </button>
            </div>
          </div>

          <!-- Compact Vocal Stem Strip + Per-Tab Utilities -->
          <div class="shrink-0 px-3 py-1.5 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                @click="handleBrowseTrackVocal(idx)"
                class="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-800 shrink-0 cursor-pointer"
                :title="tr.vocalFilePath || tr.vocalFileName || 'Attach vocal audio file'"
              >
                <Upload class="w-3 h-3" />
                <span>{{ tr.isPrimary ? 'Vocal' : tr.vocalFile ? 'Replace' : 'Attach Vocal' }}</span>
              </button>
              <span
                class="text-[11px] text-slate-500 truncate"
                :title="tr.vocalFilePath || tr.vocalFileName"
              >
                {{
                  tr.isDecodingAudio
                    ? 'Analyzing…'
                    : tr.vocalFileName || (tr.isPrimary ? 'None' : `Uses ${project.primaryTrack.name}`)
                }}
              </span>
              <span
                v-if="tr.needsStemSeparation && tr.vocalFile"
                class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-brand-purple shrink-0"
                title="Full song detected — click Extract Vocals & Re-Sync above"
              >
                Full
              </span>
              <button
                v-if="!tr.isPrimary && tr.vocalFile"
                type="button"
                @click="project.clearTrackVocalFile(idx)"
                class="text-slate-400 hover:text-red-600 shrink-0 cursor-pointer"
                title="Clear vocal file"
              >
                <X class="w-3 h-3" />
              </button>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    @click="project.toSentenceCaseLyrics(idx)"
                    aria-label="Sentence case"
                    class="p-1 rounded-md text-slate-600 hover:text-brand-purple bg-slate-100 hover:bg-purple-50 transition-colors cursor-pointer"
                  >
                    <CaseSensitive class="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Sentence case</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    @click="project.toUpperCaseLyrics(idx)"
                    aria-label="Uppercase"
                    class="p-1 rounded-md text-slate-600 hover:text-brand-purple bg-slate-100 hover:bg-purple-50 transition-colors cursor-pointer"
                  >
                    <CaseUpper class="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Uppercase</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    @click="project.stripSectionHeaders(idx)"
                    aria-label="Remove [Tags]"
                    class="p-1 rounded-md text-slate-600 hover:text-brand-purple bg-slate-100 hover:bg-purple-50 transition-colors cursor-pointer"
                  >
                    <Eraser class="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Remove [Tags]</TooltipContent>
              </Tooltip>
            </div>
          </div>

          <!-- Line-Numbered Scroll-Synced Textarea -->
          <div class="flex-1 min-h-0 flex overflow-hidden bg-white">
            <div
              :ref="(el) => { splitGutterRefs[idx] = el as HTMLDivElement | null; }"
              class="w-9 shrink-0 overflow-hidden bg-slate-50/80 border-r border-slate-200 py-3 px-1 text-right font-mono text-xs leading-[1.625rem] text-slate-400 select-none"
              aria-hidden="true"
            >
              <div v-for="ln in getAllLineNumbers(tr.rawLyrics)" :key="ln">
                {{ ln }}
              </div>
            </div>
            <textarea
              :ref="(el) => { splitTextareaRefs[idx] = el as HTMLTextAreaElement | null; }"
              v-model="tr.rawLyrics"
              wrap="off"
              @scroll="onSplitScroll(idx)"
              :placeholder="
                tr.isPrimary
                  ? 'Main lyrics...'
                  : tr.timingMode === 'paired'
                    ? 'Matching line-by-line lyrics...'
                    : 'Duet part lyrics...'
              "
              class="flex-1 min-w-0 h-full px-3 py-3 text-sm font-mono leading-[1.625rem] text-slate-900 bg-white focus:outline-none resize-none overflow-auto whitespace-pre"
            ></textarea>
          </div>
        </div>
      </div>
    </div>

    <!-- Floating dragged tab ghost under cursor -->
    <div
      v-if="isPointerDragging && pointerDragFromIdx !== null && dragGhostPos"
      class="fixed pointer-events-none z-50 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-bold bg-white border border-slate-300 text-slate-900 shadow-lg opacity-90 -translate-x-1/2 -translate-y-1/2"
      :style="{ left: `${dragGhostPos.x}px`, top: `${dragGhostPos.y}px` }"
    >
      <span
        class="w-2.5 h-2.5 rounded-full shrink-0"
        :style="{ backgroundColor: project.tracks[pointerDragFromIdx]?.style.activeColor }"
      ></span>
      <span>{{ project.tracks[pointerDragFromIdx]?.name }}</span>
    </div>
  </div>
</template>
