<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useProjectStore } from '../stores/projectStore';
import {
  buildMultiTrackPresentationTimeline,
  computeBackgroundImageOpacity,
  computeBroadcastBugState,
  computeFadeOpacity,
  computeOutroWatermarkOpacity,
  computeScheduledLineTopPercent,
  OUTRO_WATERMARK_TEXT,
  type ScheduledKaraokeLine,
} from '../services/subtitleExporter';
import type { AlignedLyricLine, WordSegment } from '../services/alignmentEngine';
import { DEFAULT_KARAOKE_FONT, getCssFontStack, normalizeKaraokeFont } from '../services/karaokeFonts';

const props = withDefaults(
  defineProps<{
    /** If true, displays the 4 draggable white corner circles and static/sample preview when paused */
    editableBox?: boolean;
    maxHeightPx?: number;
  }>(),
  {
    editableBox: false,
    maxHeightPx: 320,
  }
);

const project = useProjectStore();
const primaryTrackFont = computed(() => normalizeKaraokeFont(project.primaryTrack?.style.fontFamily));
const wrapRef = ref<HTMLDivElement | null>(null);
const wrapWidthPx = ref(960);
const stageRef = ref<HTMLDivElement | null>(null);
const stageWidthPx = ref(480);
const stageHeightPx = ref(360);
let activeDragCleanup: (() => void) | null = null;

let resizeObserver: ResizeObserver | null = null;

function measureStage() {
  if (wrapRef.value) {
    wrapWidthPx.value = wrapRef.value.clientWidth || 960;
  }
  if (stageRef.value) {
    stageWidthPx.value = stageRef.value.clientWidth || 480;
    stageHeightPx.value = stageRef.value.clientHeight || 360;
  }
}

const effectiveStageHeightPx = computed(() => {
  const ratio = project.options.aspectRatio === '4:3' ? 4 / 3 : 16 / 9;
  const maxByWidth = wrapWidthPx.value / ratio;
  return Math.max(110, Math.floor(Math.min(props.maxHeightPx, maxByWidth)));
});

onMounted(() => {
  measureStage();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => measureStage());
    if (wrapRef.value) resizeObserver.observe(wrapRef.value);
    if (stageRef.value) resizeObserver.observe(stageRef.value);
  }
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  activeDragCleanup?.();
});

const timeline = computed(() =>
  buildMultiTrackPresentationTimeline({
    tracks: project.shiftedTracks,
    durationSec: project.duration,
    linesPerFrame: project.options.linesPerFrame,
    multiTrackLayout: project.options.multiTrackLayout ?? 'sections',
    title: project.title,
    artist: project.artist,
  })
);

const frameGroups = computed(() => timeline.value.groups);

const bgImageOpacity = computed(() => {
  if (!project.bgImageDataUrl) return 0;
  if (props.editableBox && !project.isPlaying) {
    return 0.4;
  }
  return computeBackgroundImageOpacity(project.currentTime, timeline.value, project.duration);
});

const activeTitleCard = computed(() => {
  if (props.editableBox && !project.isPlaying) return null;
  const t = project.currentTime;
  const intro = timeline.value.introCard;
  if (intro && t >= 0 && t <= intro.endSec) {
    const opacity =
      !project.isPlaying && t < intro.startSec + intro.fadeInSec
        ? 1
        : computeFadeOpacity(
            Math.max(intro.startSec, t),
            intro.startSec,
            intro.endSec,
            intro.fadeInSec,
            intro.fadeOutSec
          );
    return { opacity, isIntro: true };
  }
  const outro = timeline.value.outroCard;
  if (outro && t >= outro.startSec && t <= outro.endSec) {
    const opacity = computeFadeOpacity(
      t,
      outro.startSec,
      outro.endSec,
      outro.fadeInSec,
      outro.fadeOutSec
    );
    return { opacity, isIntro: false };
  }
  return null;
});

const outroWatermarkOpacity = computed(() => {
  if (props.editableBox && !project.isPlaying) return 0;
  return computeOutroWatermarkOpacity(project.currentTime, timeline.value.outroCard);
});

const broadcastBug = computed(() => {
  if (props.editableBox && !project.isPlaying) return null;
  return computeBroadcastBugState(project.currentTime, timeline.value);
});

// Sample preview lines used in Options mode so the user always sees a full frame with bounding box & colors
const optionsPreviewLines = computed(() => {
  const targetCount = project.options.linesPerFrame;
  if (project.lines.length > 0) {
    const firstNonBreak = frameGroups.value.find((g) => !g.isBreak);
    const firstFrame = firstNonBreak?.lines ?? project.lines.slice(0, targetCount);
    if (firstFrame.length >= targetCount) {
      return firstFrame.slice(0, targetCount);
    }
    // Pad from subsequent lines if first stanza has fewer lines so user can preview full frame capacity
    return project.lines.slice(0, targetCount);
  }

  const fallbackTexts = [
    'Lorem ipsum dolor sit amet,',
    'consectetur adipiscing elit,',
    'sed do eiusmod tempor incididunt',
    'ut labore et dolore magna aliqua.',
    'Ut enim ad minim veniam,',
    'quis nostrud exercitation ullamco',
    'laboris nisi ut aliquip ex ea',
    'commodo consequat duis aute.',
  ];

  return fallbackTexts.slice(0, targetCount).map((text, idx) => ({
    id: `sample-${idx}`,
    text,
    startSec: idx * 2,
    endSec: idx * 2 + 1.8,
    stanzaBreakBefore: false,
    frameIndex: 0,
    words: text.split(' ').map((w, wIdx) => ({
      id: `sw-${idx}-${wIdx}`,
      text: w,
      startSec: idx * 2 + wIdx * 0.4,
      endSec: idx * 2 + (wIdx + 1) * 0.4,
    })),
  }));
});

interface RenderedStageLine extends ScheduledKaraokeLine {
  opacity: number;
  topPercent: number;
}

function makePreviewSampleLine(id: string, text: string, slotIdx: number): AlignedLyricLine {
  const parts = text.split(' ');
  return {
    id,
    text,
    startSec: slotIdx * 2,
    endSec: slotIdx * 2 + 1.8,
    stanzaBreakBefore: false,
    frameIndex: 0,
    words: parts.map((w, wIdx) => ({
      id: `${id}-w-${wIdx}`,
      text: w,
      startSec: slotIdx * 2 + wIdx * 0.4,
      endSec: slotIdx * 2 + (wIdx + 1) * 0.4,
      spaceAfter: wIdx < parts.length - 1,
    })),
  };
}

const displayedStageLines = computed<RenderedStageLine[]>(() => {
  if (props.editableBox && !project.isPlaying) {
    if (project.tracks.length <= 1) {
      const preview = optionsPreviewLines.value;
      const totalSlots = Math.max(project.options.linesPerFrame, preview.length);
      return preview.map((line, idx) => ({
        id: `preview-${line.id}`,
        line,
        slotIndex: idx,
        actualCount: preview.length,
        totalSlots,
        displayStartSec: line.startSec,
        displayEndSec: line.endSec,
        fadeInSec: 0,
        fadeOutSec: 0,
        opacity: 1,
        topPercent: ((idx + 0.5) / totalSlots) * 100,
        trackIndex: 0,
        activeColor: project.tracks[0]?.style.activeColor ?? project.options.activeColor,
        fontScale: project.tracks[0]?.style.fontScale ?? 1,
        highlightMode: project.tracks[0]?.style.highlightMode ?? 'sweep',
        fontFamily: normalizeKaraokeFont(project.tracks[0]?.style.fontFamily),
      }));
    }

    const totalSlots = Math.min(2, Math.max(1, project.options.linesPerFrame));
    const trackCount = project.tracks.length;
    const layoutMode = project.options.multiTrackLayout ?? 'sections';
    const subRowScales = project.tracks.map((t) => t.style.fontScale);
    const out: RenderedStageLine[] = [];
    const sampleFallbackByTrack = [
      ['Primary lyrics line 1', 'Primary lyrics line 2'],
      ['Secondary lyrics line 1', 'Secondary lyrics line 2'],
      ['Third lyrics line 1', 'Third lyrics line 2'],
    ];

    for (let slotIdx = 0; slotIdx < totalSlots; slotIdx++) {
      project.tracks.forEach((tr, tIdx) => {
        const nonEmpty = tr.lines.filter((l) => l.text.trim() && l.words.length > 0);
        const line =
          nonEmpty[slotIdx] ??
          makePreviewSampleLine(
            `sample-t${tIdx}-${slotIdx}`,
            sampleFallbackByTrack[tIdx]?.[slotIdx] ?? `${tr.name} line ${slotIdx + 1}`,
            slotIdx
          );
        const item: RenderedStageLine = {
          id: `preview-t${tIdx}-${slotIdx}-${line.id}`,
          line,
          slotIndex: slotIdx,
          actualCount: totalSlots,
          totalSlots,
          displayStartSec: line.startSec,
          displayEndSec: line.endSec,
          fadeInSec: 0,
          fadeOutSec: 0,
          opacity: 1,
          topPercent: 50,
          trackId: tr.id,
          trackIndex: tIdx,
          layoutMode,
          sectionIndex: tIdx,
          sectionCount: trackCount,
          sectionScales: subRowScales,
          subRowIndex: tIdx,
          subRowCount: trackCount,
          subRowScales,
          activeColor: tr.style.activeColor,
          fontScale: tr.style.fontScale,
          highlightMode: tr.style.highlightMode,
          fontFamily: normalizeKaraokeFont(tr.style.fontFamily),
        };
        item.topPercent = computeScheduledLineTopPercent(item);
        out.push(item);
      });
    }
    return out;
  }

  const t = project.currentTime;
  const active: RenderedStageLine[] = [];
  for (const item of timeline.value.scheduledLines) {
    if (t >= item.displayStartSec && t <= item.displayEndSec) {
      const topPercent = computeScheduledLineTopPercent(item);
      const opacity = computeFadeOpacity(
        t,
        item.displayStartSec,
        item.displayEndSec,
        item.fadeInSec,
        item.fadeOutSec
      );
      active.push({
        ...item,
        opacity,
        topPercent,
      });
    }
  }
  return active;
});

// Font size scaled proportionally to stageHeightPx (matching 1080p PlayResY in ASS)
const scaledFontSizePx = computed(() => {
  const scale = stageHeightPx.value / 1080;
  return Math.max(11, project.options.textSize * 2.12 * scale);
});

function getLineStrokeStyle(fontScale = 1) {
  if (!project.options.outline) return {};
  const strokePx = Math.max(1.0, scaledFontSizePx.value * fontScale * 0.12);
  const c = project.options.outlineColor;
  return {
    WebkitTextStroke: `${strokePx.toFixed(1)}px ${c}`,
    paintOrder: 'stroke fill',
  };
}

// Soft luminous glow reserved for Intro & Outro Title / Artist / Branding cards
const titleGlowStyle = computed(() => {
  const strokePx = project.options.outline ? Math.max(1.2, scaledFontSizePx.value * 0.12) : 0;
  const glowColor = project.options.outline ? project.options.outlineColor : project.options.activeColor;
  const glowSpread = Math.max(4, scaledFontSizePx.value * 0.24);
  return {
    ...(project.options.outline
      ? {
          WebkitTextStroke: `${strokePx.toFixed(1)}px ${project.options.outlineColor}`,
          paintOrder: 'stroke fill',
        }
      : {}),
    textShadow: `0 0 ${(glowSpread * 0.7).toFixed(1)}px ${glowColor}, 0 0 ${(glowSpread * 1.4).toFixed(1)}px ${glowColor}`,
  };
});

function getWordFillPercent(
  item: RenderedStageLine,
  word: WordSegment,
  wordIdx: number
): number {
  const mode = item.isBreak ? 'sweep' : (item.highlightMode ?? 'sweep');
  if (mode === 'static') return 0;

  // In static Options preview, show Slot 0 partially swept simultaneously across all tracks!
  if (props.editableBox && !project.isPlaying) {
    if (item.slotIndex === 0) {
      if (mode === 'line') return 100;
      if (wordIdx === 0) return 100;
      if (wordIdx === 1) return 55;
      if (item.line.words.length === 1) return 55;
    }
    return 0;
  }

  const t = project.currentTime;
  if (mode === 'line') {
    return t >= item.line.startSec && t <= item.displayEndSec ? 100 : 0;
  }

  if (t <= word.startSec) return 0;
  if (t >= word.endSec) return 100;
  const dur = Math.max(0.01, word.endSec - word.startSec);
  return Math.min(100, Math.max(0, ((t - word.startSec) / dur) * 100));
}

// 4-Corner Bounding Box Drag Interaction (Slide 3)
function startCornerDrag(corner: 'tl' | 'tr' | 'bl' | 'br' | 'move', e: PointerEvent) {
  if (!props.editableBox || !stageRef.value) return;
  e.preventDefault();
  e.stopPropagation();

  activeDragCleanup?.();
  const rect = stageRef.value.getBoundingClientRect();
  const initLeft = project.options.boxLeft;
  const initTop = project.options.boxTop;
  const initWidth = project.options.boxWidth;
  const initHeight = project.options.boxHeight;
  const startX = e.clientX;
  const startY = e.clientY;

  const onMove = (ev: PointerEvent) => {
    const mx = Math.max(0.01, Math.min(0.99, (ev.clientX - rect.left) / rect.width));
    const my = Math.max(0.02, Math.min(0.98, (ev.clientY - rect.top) / rect.height));

    if (corner === 'move') {
      const dx = (ev.clientX - startX) / rect.width;
      const dy = (ev.clientY - startY) / rect.height;
      project.updateBoundingBox({
        boxLeft: project.options.hCenter ? initLeft : initLeft + dx,
        boxTop: project.options.vCenter ? initTop : initTop + dy,
      });
      return;
    }

    let nextLeft = initLeft;
    let nextWidth = initWidth;
    let nextTop = initTop;
    let nextHeight = initHeight;

    // Horizontal calculation
    if (project.options.hCenter) {
      nextWidth = Math.abs(mx - 0.5) * 2;
      nextLeft = (1 - nextWidth) * 0.5;
    } else if (corner === 'tl' || corner === 'bl') {
      const rightEdge = initLeft + initWidth;
      nextLeft = Math.min(rightEdge - 0.25, mx);
      nextWidth = rightEdge - nextLeft;
    } else {
      nextWidth = Math.max(0.25, mx - initLeft);
    }

    // Vertical calculation (controls line spacing!)
    if (project.options.vCenter) {
      nextHeight = Math.abs(my - 0.5) * 2;
      nextTop = (1 - nextHeight) * 0.5;
    } else if (corner === 'tl' || corner === 'tr') {
      const bottomEdge = initTop + initHeight;
      nextTop = Math.min(bottomEdge - 0.16, my);
      nextHeight = bottomEdge - nextTop;
    } else {
      nextHeight = Math.max(0.16, my - initTop);
    }

    project.updateBoundingBox({
      boxLeft: nextLeft,
      boxTop: nextTop,
      boxWidth: nextWidth,
      boxHeight: nextHeight,
    });
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', cleanup);
    window.removeEventListener('pointercancel', cleanup);
    activeDragCleanup = null;
  };

  activeDragCleanup = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', cleanup);
  window.addEventListener('pointercancel', cleanup);
}
</script>

<template>
  <div ref="wrapRef" class="w-full flex flex-col items-center">
    <div
      ref="stageRef"
      class="relative overflow-hidden rounded-xl shadow-lg border border-slate-300 select-none"
      :style="{
        backgroundColor: project.options.bgColor,
        aspectRatio: project.options.aspectRatio === '4:3' ? '4 / 3' : '16 / 9',
        height: `${effectiveStageHeightPx}px`,
        width: `${Math.round(effectiveStageHeightPx * (project.options.aspectRatio === '4:3' ? 4 / 3 : 16 / 9))}px`,
        maxWidth: '100%',
      }"
    >
      <!-- Optional Aspect-Fill Background Image Layer (blends over bgColor via dynamic opacity) -->
      <img
        v-if="project.bgImageDataUrl"
        :src="project.bgImageDataUrl"
        alt="Background"
        class="absolute inset-0 w-full h-full object-cover pointer-events-none select-none"
        :style="{ opacity: bgImageOpacity }"
      />

      <!-- Intro & Outro Song Title & Artist Card (with Fade In/Out) -->
      <div
        v-if="activeTitleCard"
        class="absolute inset-0 flex flex-col items-center justify-center px-6 text-center pointer-events-none"
        :style="{ opacity: activeTitleCard.opacity }"
      >
        <div
          class="font-bold tracking-tight leading-tight"
          :class="activeTitleCard.isIntro ? '-mt-6' : ''"
          :style="{
            fontFamily: getCssFontStack(DEFAULT_KARAOKE_FONT),
            fontSize: `${scaledFontSizePx * 1.18}px`,
            color: project.options.unsungColor,
            ...titleGlowStyle,
          }"
        >
          {{ project.title }}
        </div>
        <div
          v-if="project.artist"
          class="mt-2 font-semibold"
          :style="{
            fontFamily: getCssFontStack(DEFAULT_KARAOKE_FONT),
            fontSize: `${scaledFontSizePx * 0.78}px`,
            color: project.options.activeColor,
            ...titleGlowStyle,
          }"
        >
          {{ project.artist }}
        </div>

        <!-- Intro 5-Line Musical Staff (Pentagram) + Treble Clef + Script "KaraoCraft" Banner -->
        <div
          v-if="activeTitleCard.isIntro"
          class="relative flex items-center justify-center"
          :style="{
            width: '76%',
            height: `${Math.max(38, scaledFontSizePx * 2.15)}px`,
            marginTop: `${Math.max(12, scaledFontSizePx * 0.65)}px`,
          }"
        >
          <!-- 5 Horizontal Musical Staff Lines (Pentagram) Behind KaraoCraft -->
          <div
            v-for="idx in 5"
            :key="idx"
            class="absolute left-0 right-0 pointer-events-none"
            :style="{
              top: `${((idx - 1) / 4) * 100}%`,
              height: `${Math.max(1.8, scaledFontSizePx * 0.085)}px`,
              transform: 'translateY(-50%)',
              backgroundColor: 'rgba(235, 246, 255, 0.88)',
              boxShadow: `0 0 ${Math.max(4, scaledFontSizePx * 0.22)}px ${project.options.outlineColor}, 0 1px 2px rgba(0, 0, 0, 0.55)`,
              borderRadius: '2px',
            }"
          ></div>

          <!-- Treble Clef + Glowing Script KaraoCraft Overlaid on Staff -->
          <div class="relative z-10 flex items-center justify-center gap-2 leading-none">
            <span
              :style="{
                fontFamily: `'Apple Symbols', serif`,
                fontSize: `${scaledFontSizePx * 1.85}px`,
                color: '#ffffff',
                WebkitTextStroke: `${Math.max(0.6, scaledFontSizePx * 0.035)}px rgba(147, 197, 253, 0.7)`,
                textShadow: `0 0 ${Math.max(4, scaledFontSizePx * 0.18)}px #ffffff, 0 0 ${Math.max(10, scaledFontSizePx * 0.45)}px ${project.options.activeColor}, 0 0 ${Math.max(18, scaledFontSizePx * 0.8)}px ${project.options.outlineColor}, 0 1px 4px rgba(0,0,0,0.75)`,
              }"
            >
              𝄞
            </span>
            <span
              class="font-bold tracking-wide"
              :style="{
                fontFamily: `'Snell Roundhand', 'Brush Script MT', cursive`,
                fontSize: `${scaledFontSizePx * 2.15}px`,
                color: '#ffffff',
                WebkitTextStroke: `${Math.max(0.6, scaledFontSizePx * 0.035)}px rgba(147, 197, 253, 0.7)`,
                textShadow: `0 0 ${Math.max(4, scaledFontSizePx * 0.18)}px #ffffff, 0 0 ${Math.max(11, scaledFontSizePx * 0.48)}px ${project.options.activeColor}, 0 0 ${Math.max(20, scaledFontSizePx * 0.85)}px ${project.options.outlineColor}, 0 1px 6px rgba(0,0,0,0.8)`,
              }"
            >
              KaraoCraft
            </span>
          </div>
        </div>
      </div>

      <!-- Lyrics Bounding Box (with optional 4-corner handles in Options mode) -->
      <div
        v-else
        class="absolute"
        :class="[
          editableBox ? 'border border-dashed border-white/35 hover:border-white/65 transition-colors' : '',
          editableBox && (!project.options.hCenter || !project.options.vCenter) ? 'cursor-move touch-none' : '',
        ]"
        :style="{
          left: `${project.options.boxLeft * 100}%`,
          top: `${project.options.boxTop * 100}%`,
          width: `${project.options.boxWidth * 100}%`,
          height: `${project.options.boxHeight * 100}%`,
        }"
        @pointerdown="
          editableBox && (!project.options.hCenter || !project.options.vCenter)
            ? startCornerDrag('move', $event)
            : undefined
        "
      >
        <!-- Rendered Scheduled Lines (with Rolling Slot Lookahead, --- Break ---, and Multi-Track Bundles) -->
        <div
          v-for="item in displayedStageLines"
          :key="item.id"
          class="absolute left-0 right-0 -translate-y-1/2 text-center whitespace-normal leading-tight px-2 pointer-events-none"
          :style="{
            top: `${item.topPercent}%`,
            opacity: item.opacity,
            fontFamily: getCssFontStack(item.isBreak ? DEFAULT_KARAOKE_FONT : (item.fontFamily ?? primaryTrackFont)),
            fontSize: `${scaledFontSizePx * (item.fontScale ?? 1)}px`,
            fontWeight: project.options.bold ? 700 : 400,
          }"
        >
          <span
            v-for="(word, wIdx) in item.line.words"
            :key="word.id"
            class="relative inline-block"
            :class="
              wIdx < item.line.words.length - 1 && word.spaceAfter !== false
                ? 'mr-[0.28em]'
                : ''
            "
          >
            <!-- Base Unsung Layer -->
            <span
              :style="{
                color: project.options.unsungColor,
                ...getLineStrokeStyle(item.fontScale ?? 1),
              }"
            >
              {{ word.text }}
            </span>

            <!-- Active Karaoke Sweep Wipe Layer (GPU-composited clip-path) -->
            <span
              class="absolute left-0 top-0 whitespace-nowrap pointer-events-none"
              :style="{
                clipPath: `inset(0 ${(100 - getWordFillPercent(item, word, wIdx)).toFixed(2)}% 0 0)`,
                color: item.isBreak
                  ? project.options.activeColor
                  : (item.activeColor ?? project.options.activeColor),
                ...getLineStrokeStyle(item.fontScale ?? 1),
              }"
            >
              {{ word.text }}
            </span>
          </span>
        </div>

        <!-- 4 Draggable White Corner Circles (Slide 3) -->
        <template v-if="editableBox">
          <div
            @pointerdown="startCornerDrag('tl', $event)"
            class="absolute -left-2 -top-2 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow-md cursor-nwse-resize hover:scale-125 transition-transform z-20 touch-none touch-hit-expand"
            title="Drag to resize lyrics width & line spacing"
          ></div>
          <div
            @pointerdown="startCornerDrag('tr', $event)"
            class="absolute -right-2 -top-2 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow-md cursor-nesw-resize hover:scale-125 transition-transform z-20 touch-none touch-hit-expand"
            title="Drag to resize lyrics width & line spacing"
          ></div>
          <div
            @pointerdown="startCornerDrag('bl', $event)"
            class="absolute -left-2 -bottom-2 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow-md cursor-nesw-resize hover:scale-125 transition-transform z-20 touch-none touch-hit-expand"
            title="Drag to resize lyrics width & line spacing"
          ></div>
          <div
            @pointerdown="startCornerDrag('br', $event)"
            class="absolute -right-2 -bottom-2 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow-md cursor-nwse-resize hover:scale-125 transition-transform z-20 touch-none touch-hit-expand"
            title="Drag to resize lyrics width & line spacing"
          ></div>
        </template>
      </div>

      <!-- Retro TV-Broadcast Sliding Bug (Top-Right during Intro, Break & Outro banners) -->
      <div
        v-if="broadcastBug"
        class="absolute flex items-center gap-1.5 leading-none whitespace-nowrap pointer-events-none select-none z-10"
        :style="{
          top: '5.5%',
          right: '4%',
          transform: `translate3d(${broadcastBug.offsetXPercent}%, 0, 0)`,
          opacity: broadcastBug.opacity,
        }"
      >
        <span
          :style="{
            fontFamily: `'Apple Symbols', serif`,
            fontSize: `${Math.max(12, scaledFontSizePx * 0.62)}px`,
            color: '#ffffff',
            textShadow: `0 0 ${Math.max(3, scaledFontSizePx * 0.14)}px ${project.options.activeColor}, 0 1px 4px rgba(0, 0, 0, 0.85)`,
          }"
        >
          𝄞
        </span>
        <span
          class="font-bold tracking-wide"
          :style="{
            fontFamily: `'Snell Roundhand', 'Brush Script MT', cursive`,
            fontSize: `${Math.max(14, scaledFontSizePx * 0.72)}px`,
            color: '#ffffff',
            textShadow: `0 0 ${Math.max(4, scaledFontSizePx * 0.16)}px ${project.options.activeColor}, 0 1px 5px rgba(0, 0, 0, 0.85)`,
          }"
        >
          KaraoCraft
        </span>
      </div>

      <!-- Subtle Outro Credit Watermark (7s before Outro Title/Artist fade-out, 2s in / 2s out at 50% opacity) -->
      <div
        v-if="outroWatermarkOpacity > 0"
        class="absolute inset-x-0 bottom-[6%] flex justify-center px-4 text-center pointer-events-none select-none z-10"
        :style="{
          opacity: outroWatermarkOpacity,
          fontSize: `${Math.max(12, scaledFontSizePx * 0.56)}px`,
          color: '#ffffff',
          textShadow: '0 1px 4px rgba(0, 0, 0, 0.75)',
        }"
      >
        {{ OUTRO_WATERMARK_TEXT }}
      </div>
    </div>
  </div>
</template>
