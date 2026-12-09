<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import { useTheme } from '@/composables/useTheme';
import { useProjectStore } from '../stores/projectStore';
import { audioEngine } from '../services/audioEngine';
import { formatShortcut } from '@/services/platform';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Play, Pause, Minus, Plus, Undo2, Hand, Mic, Headphones } from '@lucide/vue';

const props = defineProps<{
  mode: 'line' | 'word';
}>();

const project = useProjectStore();
const { isDark } = useTheme();

const activeTimingTrack = computed(
  () => project.tracks[project.activeTimingTrackIndex] ?? project.tracks[0]
);
const activeLines = computed(() => activeTimingTrack.value.lines);
const activePeaks = computed(
  () => activeTimingTrack.value.waveformPeaks ?? project.primaryTrack.waveformPeaks ?? null
);
const activePeaksPerSecond = computed(() =>
  activeTimingTrack.value.waveformPeaks
    ? activeTimingTrack.value.peaksPerSecond
    : (project.primaryTrack.peaksPerSecond ?? 120)
);
const hasExtraVocals = computed(() =>
  project.tracks.some((t) => !t.isPrimary && Boolean(t.vocalFile))
);

function syncAudioMonitor() {
  if (project.tracks.length <= 1 || project.monitorAllVocalsInTimings) {
    audioEngine.setVocalMonitorTrack(null);
  } else {
    audioEngine.setVocalMonitorTrack(activeTimingTrack.value.id);
  }
}

function selectTimingTrack(idx: number) {
  project.activeTimingTrackIndex = idx;
  const tr = project.tracks[idx];
  if (tr) {
    if (project.selectedLineIndex >= tr.lines.length) {
      project.selectedLineIndex = Math.max(0, tr.lines.length - 1);
    }
    const selLine = tr.lines[project.selectedLineIndex];
    project.selectedWordId = selLine?.words[0]?.id ?? null;
  }
  syncAudioMonitor();
  nextTick(() => drawWaveform());
}

function getPairedSubLines(lineIdx: number): { name: string; color: string; text: string }[] {
  if (!activeTimingTrack.value.isPrimary || project.tracks.length <= 1) return [];
  const out: { name: string; color: string; text: string }[] = [];
  for (const tr of project.tracks) {
    if (tr.isPrimary || tr.timingMode !== 'paired') continue;
    const ln = tr.lines[lineIdx];
    if (ln && ln.text.trim()) {
      out.push({
        name: tr.name,
        color: tr.style.activeColor,
        text: ln.text,
      });
    }
  }
  return out;
}

const lyricScrollRef = ref<HTMLDivElement | null>(null);
const timelineWrapRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const viewportWidth = ref(900);
const canvasHeight = ref(185);

function updateCanvasHeight() {
  if (typeof window === 'undefined') return;
  canvasHeight.value = window.innerWidth < 640 || window.innerHeight < 700 ? 140 : 185;
}

// Zoom in pixels per second (Line mode defaults wider view; Word mode defaults zoomed-in)
const pixelsPerSec = ref(props.mode === 'line' ? 95 : 190);
const viewStartSec = ref(0);

// Interactive drag state
const activeDragInfo = ref<string | null>(null);
const hoverBoundaryCursor = ref(false);
let isManualPanning = false;
let activeDragCleanup: (() => void) | null = null;

interface TimelineItem {
  key: string;
  label: string;
  lineIdx: number;
  wordIdx: number; // -1 in line mode
  startSec: number;
  endSec: number;
  isSelected: boolean;
}

const viewSpanSec = computed(() => {
  return viewportWidth.value / Math.max(20, pixelsPerSec.value);
});

const viewEndSec = computed(() => {
  return viewStartSec.value + viewSpanSec.value;
});

const maxViewStartSec = computed(() => {
  const total = Math.max(10, project.duration || 180);
  return Math.max(0, total - viewSpanSec.value * 0.65);
});

function clampViewStart(sec: number): number {
  return Math.max(0, Math.min(maxViewStartSec.value, sec));
}

// Flatten items for current mode & active timing track (never depends on 60Hz currentTime)
const allItems = computed<TimelineItem[]>(() => {
  const list = activeLines.value;
  if (props.mode === 'line') {
    return list
      .map((line, lIdx) => ({
        key: `${activeTimingTrack.value.id}-${line.id}`,
        label: line.text,
        lineIdx: lIdx,
        wordIdx: -1,
        startSec: line.startSec,
        endSec: line.endSec,
        isSelected: project.selectedLineIndex === lIdx,
      }))
      .filter((it) => it.label.trim().length > 0);
  }

  const out: TimelineItem[] = [];
  list.forEach((line, lIdx) => {
    line.words.forEach((word, wIdx) => {
      out.push({
        key: `${activeTimingTrack.value.id}-${word.id}`,
        label: word.text,
        lineIdx: lIdx,
        wordIdx: wIdx,
        startSec: word.startSec,
        endSec: word.endSec,
        isSelected: project.selectedWordId === word.id,
      });
    });
  });
  return out;
});

// O(log N) line lookup for active track + O(words-in-line) active word check at 60Hz
const playingLineIdx = computed(() => {
  if (activeTimingTrack.value.id === project.primaryTrack.id) {
    return project.activeLineIndexAtPlayhead;
  }
  const t = project.currentTime;
  const list = activeLines.value;
  let lo = 0;
  let hi = list.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid].startSec <= t) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (candidate >= 0 && t <= list[candidate].endSec) return candidate;
  for (let i = Math.max(0, candidate - 1); i >= 0; i--) {
    if (t >= list[i].startSec && t <= list[i].endSec) return i;
    if (t - list[i].startSec > 20) break;
  }
  return -1;
});

const playingWordId = computed<string | null>(() => {
  if (props.mode !== 'word') return null;
  const t = project.currentTime;
  const lIdx = playingLineIdx.value;
  if (lIdx >= 0) {
    const words = activeLines.value[lIdx]?.words ?? [];
    for (const w of words) {
      if (t >= w.startSec && t <= w.endSec) return w.id;
    }
  }
  // Fallback in case word timing slightly overhangs line boundary across visible items
  for (const it of visibleItems.value) {
    if (t >= it.startSec && t <= it.endSec) {
      return activeLines.value[it.lineIdx]?.words[it.wordIdx]?.id ?? null;
    }
  }
  return null;
});

function isItemPlaying(item: TimelineItem): boolean {
  const t = project.currentTime;
  return t >= item.startSec && t <= item.endSec;
}

const playheadX = computed(() => timeToX(project.currentTime));

// Only render capsules overlapping [viewStartSec, viewEndSec] for 60fps DOM performance
const visibleItems = computed(() => {
  const left = viewStartSec.value - 2;
  const right = viewEndSec.value + 2;
  return allItems.value.filter((it) => it.endSec >= left && it.startSec <= right);
});

const canvasItemsRevision = computed(() =>
  `${activeLines.value.length}|` +
  visibleItems.value
    .map((it) => `${it.key}:${it.startSec.toFixed(3)}:${it.endSec.toFixed(3)}:${it.isSelected ? 1 : 0}`)
    .join(',')
);

function timeToX(sec: number): number {
  return (sec - viewStartSec.value) * pixelsPerSec.value;
}

function xToTime(x: number): number {
  return viewStartSec.value + x / pixelsPerSec.value;
}

function formatClock(sec: number): string {
  const clamped = Math.max(0, sec || 0);
  const m = Math.floor(clamped / 60);
  const s = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped % 1) * 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

function centerViewportAround(targetSec: number) {
  viewStartSec.value = clampViewStart(targetSec - viewSpanSec.value * 0.32);
}

// Keep zoom crisp when switching between Line Timings and Word Timings
watch(
  () => props.mode,
  (newMode) => {
    const anchorTime = project.currentTime > 0.1
      ? project.currentTime
      : activeLines.value[project.selectedLineIndex]?.startSec ?? 0;
    pixelsPerSec.value = newMode === 'line' ? 95 : 195;
    nextTick(() => {
      centerViewportAround(anchorTime);
      drawWaveform();
    });
  }
);

watch(
  () => [project.activeTimingTrackIndex, project.monitorAllVocalsInTimings],
  () => {
    syncAudioMonitor();
    nextTick(() => drawWaveform());
  }
);

// Auto-follow playhead while audio is playing (viewport pan only; playhead overlay is GPU-accelerated)
watch(
  () => project.currentTime,
  (t) => {
    if (project.isPlaying && !isManualPanning && !activeDragInfo.value) {
      const px = timeToX(t);
      if (px > viewportWidth.value * 0.82 || px < 0) {
        viewStartSec.value = clampViewStart(t - viewSpanSec.value * 0.18);
      }
    }
  }
);

// Only smooth-scroll the lyric list when the active line actually changes
watch(playingLineIdx, (activeIdx) => {
  if (project.isPlaying && !isManualPanning && !activeDragInfo.value && activeIdx >= 0) {
    scrollLyricRowIntoView(activeIdx);
  }
});

watch([viewStartSec, pixelsPerSec, viewportWidth, canvasHeight, canvasItemsRevision, activePeaks, isDark], () => {
  drawWaveform();
});

function scrollLyricRowIntoView(lineIdx: number) {
  if (!lyricScrollRef.value) return;
  const rowEl = lyricScrollRef.value.querySelector(`[data-line-row="${lineIdx}"]`) as HTMLElement | null;
  if (!rowEl) return;
  const container = lyricScrollRef.value;
  const rowTop = rowEl.offsetTop;
  const rowBottom = rowTop + rowEl.offsetHeight;
  if (rowTop < container.scrollTop + 24 || rowBottom > container.scrollTop + container.clientHeight - 24) {
    container.scrollTo({
      top: Math.max(0, rowTop - container.clientHeight * 0.38),
      behavior: 'smooth',
    });
  }
}

function focusLineInWaveform(lineIdx: number) {
  project.selectedLineIndex = lineIdx;
  const line = activeLines.value[lineIdx];
  if (!line) return;
  if (line.words[0]) {
    project.selectedWordId = line.words[0].id;
  }
  project.seekAudio(line.startSec);
  viewStartSec.value = clampViewStart(line.startSec - viewSpanSec.value * 0.18);
  drawWaveform();
}

function selectLineFromList(lineIdx: number) {
  focusLineInWaveform(lineIdx);
}

function selectWordFromList(lineIdx: number, wordIdx: number) {
  project.selectedLineIndex = lineIdx;
  const word = activeLines.value[lineIdx]?.words[wordIdx];
  if (!word) return;
  project.selectedWordId = word.id;
  project.seekAudio(word.startSec);
  centerViewportAround(word.startSec);
}

function zoomBy(factor: number) {
  const centerTime = xToTime(viewportWidth.value * 0.45);
  const nextPps = Math.max(35, Math.min(480, Math.round(pixelsPerSec.value * factor)));
  pixelsPerSec.value = nextPps;
  viewStartSec.value = clampViewStart(centerTime - (viewportWidth.value * 0.45) / nextPps);
}

// Capsule Dragging (Left Edge, Right Edge, or Move Whole Capsule)
function startItemDrag(
  item: TimelineItem,
  dragKind: 'start' | 'end' | 'move',
  e: PointerEvent
) {
  e.preventDefault();
  e.stopPropagation();

  project.selectedLineIndex = item.lineIdx;
  if (item.wordIdx >= 0) {
    project.selectedWordId = activeLines.value[item.lineIdx]?.words[item.wordIdx]?.id ?? null;
  }

  activeDragCleanup?.();

  const startX = e.clientX;
  const origStart = item.startSec;
  const origEnd = item.endSec;
  let moved = false;

  const updateReadout = (s: number, end: number) => {
    activeDragInfo.value = `${item.label}: ${s.toFixed(2)}s → ${end.toFixed(2)}s`;
  };
  updateReadout(origStart, origEnd);

  const onMove = (ev: PointerEvent) => {
    const dx = ev.clientX - startX;
    if (!moved && Math.abs(dx) > 2) {
      moved = true;
      project.pushUndoSnapshot();
    }
    const dt = dx / pixelsPerSec.value;

    let nextS = origStart;
    let nextE = origEnd;

    if (dragKind === 'start') {
      nextS = origStart + dt;
    } else if (dragKind === 'end') {
      nextE = origEnd + dt;
    } else {
      nextS = origStart + dt;
      nextE = origEnd + dt;
    }

    if (props.mode === 'line') {
      project.updateLineTiming(item.lineIdx, nextS, nextE, project.activeTimingTrackIndex);
      const updated = activeLines.value[item.lineIdx];
      if (updated) updateReadout(updated.startSec, updated.endSec);
    } else {
      project.updateWordTiming(item.lineIdx, item.wordIdx, nextS, nextE, project.activeTimingTrackIndex);
      const updated = activeLines.value[item.lineIdx]?.words[item.wordIdx];
      if (updated) updateReadout(updated.startSec, updated.endSec);
    }
  };

  const cleanup = () => {
    activeDragInfo.value = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    if (activeDragCleanup === cleanup) {
      activeDragCleanup = null;
    }
  };

  const onUp = () => {
    cleanup();
    if (!moved) {
      // Simple click on capsule seeks to its start!
      project.seekAudio(origStart);
    }
  };

  const onCancel = () => {
    cleanup();
  };

  activeDragCleanup = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}

// Find if pointer on waveform is hovering near an item's start/end boundary line (±6px mouse, ±16px touch), choosing nearest edge
function findBoundaryHitAtX(
  localX: number,
  pointerType?: string
): { item: TimelineItem; edge: 'start' | 'end' } | null {
  const tolerancePx = pointerType === 'touch' ? 16 : 6;
  let bestHit: { item: TimelineItem; edge: 'start' | 'end' } | null = null;
  let bestDist = Infinity;
  for (const it of visibleItems.value) {
    const sx = timeToX(it.startSec);
    const sDist = Math.abs(localX - sx);
    if (sDist <= tolerancePx && sDist < bestDist) {
      bestDist = sDist;
      bestHit = { item: it, edge: 'start' };
    }
    const ex = timeToX(it.endSec);
    const eDist = Math.abs(localX - ex);
    if (eDist <= tolerancePx && eDist < bestDist) {
      bestDist = eDist;
      bestHit = { item: it, edge: 'end' };
    }
  }
  return bestHit;
}

const canvasPointers = new Map<number, { x: number; y: number }>();
let isPinching = false;
let pinchInitDist = 1;
let pinchInitPps = 95;
let pinchAnchorSec = 0;
let suppressNextSeek = false;
let pinchListenersAttached = false;

function onPinchPointerMove(ev: PointerEvent) {
  if (!canvasPointers.has(ev.pointerId)) return;
  canvasPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

  if (isPinching && canvasPointers.size >= 2 && canvasRef.value) {
    const pts = Array.from(canvasPointers.values());
    const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
    const scale = dist / pinchInitDist;
    const nextPps = Math.max(35, Math.min(480, Math.round(pinchInitPps * scale)));
    const rect = canvasRef.value.getBoundingClientRect();
    const midX = (pts[0].x + pts[1].x) * 0.5 - rect.left;
    pixelsPerSec.value = nextPps;
    viewStartSec.value = clampViewStart(pinchAnchorSec - midX / nextPps);
  }
}

function onPinchPointerUp(ev: PointerEvent) {
  canvasPointers.delete(ev.pointerId);
  if (canvasPointers.size < 2) {
    isPinching = false;
  }
  if (canvasPointers.size === 0) {
    detachPinchListeners();
    setTimeout(() => {
      suppressNextSeek = false;
    }, 0);
  }
}

function attachPinchListeners() {
  if (pinchListenersAttached) return;
  pinchListenersAttached = true;
  window.addEventListener('pointermove', onPinchPointerMove);
  window.addEventListener('pointerup', onPinchPointerUp);
  window.addEventListener('pointercancel', onPinchPointerUp);
}

function detachPinchListeners() {
  if (!pinchListenersAttached) return;
  pinchListenersAttached = false;
  window.removeEventListener('pointermove', onPinchPointerMove);
  window.removeEventListener('pointerup', onPinchPointerUp);
  window.removeEventListener('pointercancel', onPinchPointerUp);
}

function onCanvasPointerMove(e: PointerEvent) {
  if (!canvasRef.value || activeDragInfo.value || isManualPanning || isPinching) return;
  const rect = canvasRef.value.getBoundingClientRect();
  const localX = e.clientX - rect.left;
  hoverBoundaryCursor.value = Boolean(findBoundaryHitAtX(localX, e.pointerType));
}

function onCanvasPointerDown(e: PointerEvent) {
  if (!canvasRef.value) return;
  canvasPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  attachPinchListeners();

  // Two-finger pinch-to-zoom on waveform
  if (canvasPointers.size === 2) {
    e.preventDefault();
    activeDragCleanup?.();
    isManualPanning = false;
    const pts = Array.from(canvasPointers.values());
    const rect = canvasRef.value.getBoundingClientRect();
    const midX = (pts[0].x + pts[1].x) * 0.5 - rect.left;
    isPinching = true;
    pinchInitDist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
    pinchInitPps = pixelsPerSec.value;
    pinchAnchorSec = xToTime(midX);
    suppressNextSeek = true;
    return;
  }

  if (isPinching || canvasPointers.size > 2) return;

  const rect = canvasRef.value.getBoundingClientRect();
  const localX = e.clientX - rect.left;

  // 1. Check if grabbing a segment boundary directly on the waveform
  const hit = findBoundaryHitAtX(localX, e.pointerType);
  if (hit) {
    startItemDrag(hit.item, hit.edge, e);
    return;
  }

  // 2. Otherwise click-to-seek OR drag-to-pan the waveform
  e.preventDefault();
  activeDragCleanup?.();
  isManualPanning = true;
  const downX = e.clientX;
  const initViewStart = viewStartSec.value;
  let dragged = false;

  const onMove = (ev: PointerEvent) => {
    if (isPinching) return;
    const dx = ev.clientX - downX;
    if (Math.abs(dx) > 4) {
      dragged = true;
      viewStartSec.value = clampViewStart(initViewStart - dx / pixelsPerSec.value);
    }
  };

  const cleanup = () => {
    isManualPanning = false;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    if (activeDragCleanup === cleanup) {
      activeDragCleanup = null;
    }
  };

  const onUp = (ev: PointerEvent) => {
    cleanup();
    if (!dragged && !suppressNextSeek) {
      const clickX = ev.clientX - rect.left;
      const targetSec = Math.max(0, Math.min(project.duration || 0, xToTime(clickX)));
      project.seekAudio(targetSec);
    }
  };

  const onCancel = () => {
    cleanup();
  };

  activeDragCleanup = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}

function onTimelineWheel(e: WheelEvent) {
  if (e.ctrlKey || e.metaKey || e.altKey) {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.15 : 0.87);
    return;
  }
  // Support natural two-finger trackpad horizontal scroll (or vertical wheel pan)
  const deltaPx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (Math.abs(deltaPx) > 0.5) {
    e.preventDefault();
    viewStartSec.value = clampViewStart(viewStartSec.value + deltaPx / pixelsPerSec.value);
  }
}

function onMinimapPointerDown(e: PointerEvent) {
  activeDragCleanup?.();
  const bar = e.currentTarget as HTMLElement;
  const rect = bar.getBoundingClientRect();
  const updateFromEvent = (ev: PointerEvent) => {
    const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const target = ratio * Math.max(1, project.duration);
    viewStartSec.value = clampViewStart(target - viewSpanSec.value * 0.5);
  };
  updateFromEvent(e);
  const cleanup = () => {
    window.removeEventListener('pointermove', updateFromEvent);
    window.removeEventListener('pointerup', cleanup);
    window.removeEventListener('pointercancel', cleanup);
    if (activeDragCleanup === cleanup) {
      activeDragCleanup = null;
    }
  };
  activeDragCleanup = cleanup;
  window.addEventListener('pointermove', updateFromEvent);
  window.addEventListener('pointerup', cleanup);
  window.addEventListener('pointercancel', cleanup);
}

// High-DPI Croonify-Style Blue Waveform & Shaded Region Canvas Renderer
function drawWaveform() {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const w = Math.max(100, viewportWidth.value);
  const h = canvasHeight.value;
  const dpr = window.devicePixelRatio || 1;

  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  const dark = isDark.value;
  const palette = dark
    ? {
        bg: '#14171a',
        region: '#182c3d',
        selected: '#1f3f58',
        boundary: '#2c4b66',
        selectedBoundary: '#38bdf8',
        zeroLine: '#2c4459',
        wave: '#38a8f0',
        ruler: '#8b95a5',
      }
    : {
        bg: '#e5e9ee',
        region: '#d6eaf8',
        selected: '#bfe3fb',
        boundary: '#ffffff',
        selectedBoundary: '#0284c7',
        zeroLine: '#94b8d0',
        wave: '#1f82c4',
        ruler: '#475569',
      };

  // 1. Neutral background (unassigned/gap regions)
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);

  // 2. Active timed regions shaded in sky blue
  for (const it of visibleItems.value) {
    const x1 = Math.max(0, timeToX(it.startSec));
    const x2 = Math.min(w, timeToX(it.endSec));
    if (x2 > x1) {
      ctx.fillStyle = it.isSelected ? palette.selected : palette.region;
      ctx.fillRect(x1, 0, x2 - x1, h);

      // Crisp boundary lines
      ctx.strokeStyle = it.isSelected ? palette.selectedBoundary : palette.boundary;
      ctx.lineWidth = it.isSelected ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, h);
      ctx.moveTo(x2, 0);
      ctx.lineTo(x2, h);
      ctx.stroke();
    }
  }

  // 3. Center zero-crossing reference line
  const midY = h * 0.5;
  ctx.strokeStyle = palette.zeroLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(w, midY);
  ctx.stroke();

  // 4. Real Vocal Stem Waveform
  const peaks = activePeaks.value;
  const pps = activePeaksPerSecond.value || 120;

  if (peaks && peaks.length > 0) {
    const totalBuckets = peaks.length / 2;
    const ampRadius = h * 0.44;
    ctx.fillStyle = palette.wave;

    for (let px = 0; px < w; px++) {
      const t0 = xToTime(px);
      const t1 = xToTime(px + 1);
      if (t1 < 0) continue;

      const b0 = Math.max(0, Math.floor(t0 * pps));
      const b1 = Math.min(totalBuckets - 1, Math.ceil(t1 * pps));
      if (b0 >= totalBuckets) break;

      let minV = 0;
      let maxV = 0;
      if (b1 <= b0) {
        minV = peaks[b0 * 2] ?? 0;
        maxV = peaks[b0 * 2 + 1] ?? 0;
      } else {
        for (let b = b0; b <= b1; b++) {
          const mn = peaks[b * 2];
          const mx = peaks[b * 2 + 1];
          if (mn < minV) minV = mn;
          if (mx > maxV) maxV = mx;
        }
      }

      const topY = midY - maxV * ampRadius;
      const botY = midY - minV * ampRadius;
      const barH = Math.max(1.2, botY - topY);
      ctx.fillRect(px, topY, 1, barH);
    }
  }

  // 5. Subtle time ruler ticks along bottom edge
  const span = viewSpanSec.value;
  const tickStep = span > 25 ? 5 : span > 10 ? 2 : 1;
  const firstTick = Math.ceil(viewStartSec.value / tickStep) * tickStep;
  ctx.fillStyle = palette.ruler;
  ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
  for (let sec = firstTick; sec <= viewEndSec.value; sec += tickStep) {
    const tx = timeToX(sec);
    ctx.fillRect(tx, h - 8, 1, 8);
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    ctx.fillText(`${m}:${String(s).padStart(2, '0')}`, tx + 4, h - 4);
  }

  ctx.restore();
}

function isFirstLineOfFrame(lineIdx: number): boolean {
  if (lineIdx === 0) return true;
  return activeLines.value[lineIdx].frameIndex !== activeLines.value[lineIdx - 1].frameIndex;
}

// Keyboard Shortcuts (Space = Play/Pause, Cmd+Z = Undo, Shift+Cmd+Z = Redo, T = Tap Sync in Line Mode)
function onKeyDown(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    return;
  }
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) {
      project.redo();
    } else {
      project.undo();
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    project.redo();
    return;
  }

  if (e.code === 'Space') {
    e.preventDefault();
    void project.togglePlay();
    return;
  }

  if (props.mode === 'line' && e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    project.tapSyncCurrentLine();
  }
}

let resizeObserver: ResizeObserver | null = null;

onMounted(() => {
  updateCanvasHeight();
  if (timelineWrapRef.value) {
    viewportWidth.value = timelineWrapRef.value.clientWidth || 900;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        updateCanvasHeight();
        if (timelineWrapRef.value) {
          viewportWidth.value = timelineWrapRef.value.clientWidth || 900;
        }
      });
      resizeObserver.observe(timelineWrapRef.value);
    }
  }
  window.addEventListener('resize', updateCanvasHeight);
  const initialTarget = activeLines.value[project.selectedLineIndex]?.startSec ?? 0;
  centerViewportAround(initialTarget);
  syncAudioMonitor();
  drawWaveform();
  window.addEventListener('keydown', onKeyDown);
});

onUnmounted(() => {
  activeDragCleanup?.();
  detachPinchListeners();
  canvasPointers.clear();
  resizeObserver?.disconnect();
  window.removeEventListener('resize', updateCanvasHeight);
  window.removeEventListener('keydown', onKeyDown);
  audioEngine.setVocalMonitorTrack(null);
});
</script>

<template>
  <div class="h-full flex flex-col bg-background px-3 py-2.5 sm:px-5 sm:py-3 lg:px-6 lg:py-4 gap-2 sm:gap-3 lg:gap-3.5 overflow-hidden select-none pb-safe">
    <!-- MULTI-LYRICS TRACK SWITCHER BAR (visible when 2 or 3 tabs exist) -->
    <div
      v-if="project.tracks.length > 1"
      class="shrink-0 flex flex-wrap items-center justify-between gap-2 bg-surface-subtle border border-border rounded-xl px-2.5 py-1.5 sm:px-3 sm:py-2"
    >
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="(tr, idx) in project.tracks"
          :key="`timing-tab-${tr.id}`"
          type="button"
          @click="selectTimingTrack(idx)"
          class="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer"
          :class="
            project.activeTimingTrackIndex === idx
              ? 'bg-card text-foreground border-input shadow-2xs ring-1 ring-border'
              : 'bg-transparent text-muted-foreground border-transparent hover:bg-surface-hover hover:text-foreground'
          "
        >
          <span
            class="w-2.5 h-2.5 rounded-full shrink-0"
            :style="{ backgroundColor: tr.style.activeColor }"
          ></span>
          <span>{{ tr.name }}</span>
          <Mic
            v-if="tr.vocalFile"
            class="w-3 h-3 text-tint-emerald-icon shrink-0"
            :title="`Dedicated vocal: ${tr.vocalFileName}`"
          />
          <span
            v-if="tr.isPrimary"
            class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-tint-sky text-tint-sky-fg border border-tint-sky-border"
          >
            Main
          </span>
          <span
            v-else
            class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-surface-well text-ink-secondary"
          >
            {{ tr.timingMode === 'paired' ? 'Paired' : 'Duet' }}
          </span>
        </button>
      </div>

      <div class="flex items-center gap-2">
        <span
          v-if="activeTimingTrack.vocalFileName"
          class="hidden sm:inline text-[11px] font-mono text-muted-foreground truncate max-w-[200px]"
          :title="activeTimingTrack.vocalFileName"
        >
          {{ activeTimingTrack.vocalFileName }}
        </span>
        <button
          v-if="hasExtraVocals"
          type="button"
          @click="project.monitorAllVocalsInTimings = !project.monitorAllVocalsInTimings"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer"
          :class="
            project.monitorAllVocalsInTimings
              ? 'bg-brand-purple text-white border-brand-purple shadow-2xs'
              : 'bg-card text-ink-secondary border-input hover:bg-surface-hover'
          "
          title="Hear all vocal stems mixed together while editing timings"
        >
          <Headphones class="w-3.5 h-3.5" />
          <span>Hear All Vocals</span>
        </button>
      </div>
    </div>

    <!-- TOP HALF: Centered Scrollable Lyric List (Slides 6 & 7) -->
    <div
      ref="lyricScrollRef"
      class="flex-1 min-h-[120px] sm:min-h-[160px] lg:min-h-[190px] overflow-y-auto border border-input rounded-xl bg-card px-2.5 sm:px-4 lg:px-5 py-2 lg:py-3 shadow-2xs"
    >
      <div v-if="activeLines.length === 0" class="h-full flex items-center justify-center text-center text-sm sm:text-lg text-ink-subtle px-3">
        No lyrics synced yet for {{ activeTimingTrack.name }}. Paste lyrics on Basics and click Apply &amp; Re-Sync.
      </div>

      <template v-for="(line, lIdx) in activeLines" :key="`${activeTimingTrack.id}-${line.id}`">
        <!-- Blank Stanza Separator Row (matches Croonify's empty rule row between stanzas!) -->
        <div
          v-if="line.stanzaBreakBefore"
          class="h-8 border-b border-border"
        ></div>

        <!-- Lyric Row -->
        <div
          :data-line-row="lIdx"
          class="relative py-2.5 border-b border-border flex items-center justify-center text-center transition-colors"
          :class="
            mode === 'line'
              ? 'cursor-pointer hover:bg-surface-hover/70'
              : 'hover:bg-surface-hover/50'
          "
          @click="mode === 'line' ? selectLineFromList(lIdx) : undefined"
          @dblclick="focusLineInWaveform(lIdx)"
        >
          <!-- Left Frame Number Badge (1, 2, 3...) -->
          <div
            v-if="isFirstLineOfFrame(lIdx)"
            class="absolute left-1.5 sm:left-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1.5"
          >
            <span
              class="min-w-[22px] sm:min-w-[26px] px-1.5 sm:px-2 py-0.5 rounded-md bg-surface-well text-foreground text-xs sm:text-sm font-bold text-center"
              :title="`Screen Frame ${line.frameIndex + 1}`"
            >
              {{ line.frameIndex + 1 }}
            </span>
          </div>

          <!-- LINE TIMINGS MODE TEXT (+ Paired Sub-lines preview when viewing Tab 0) -->
          <div v-if="mode === 'line'" class="flex flex-col items-center gap-0.5 px-10 sm:px-14">
            <span
              v-if="line.text.trim()"
              class="text-base sm:text-[19px] leading-snug px-2.5 sm:px-3 py-0.5 rounded-md transition-colors"
              :class="
                project.activeLineIndexAtPlayhead === lIdx || project.selectedLineIndex === lIdx
                  ? 'bg-croonify-sky text-slate-950 font-semibold'
                  : 'text-foreground font-medium'
              "
            >
              {{ line.text }}
            </span>
            <span v-else class="text-sm italic text-ink-subtle px-3 py-0.5">
              (Silent / blank slot)
            </span>

            <div
              v-for="sub in getPairedSubLines(lIdx)"
              :key="`${line.id}-${sub.name}`"
              class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <span
                class="w-1.5 h-1.5 rounded-full shrink-0"
                :style="{ backgroundColor: sub.color }"
              ></span>
              <span>{{ sub.text }}</span>
            </div>
          </div>

          <!-- WORD TIMINGS MODE TOKENS -->
          <div v-else class="flex flex-wrap items-center justify-center gap-1 sm:gap-1.5 px-10 sm:px-14">
            <span v-if="line.words.length === 0" class="text-sm italic text-ink-subtle">
              (Silent / blank slot)
            </span>
            <button
              v-for="(word, wIdx) in line.words"
              :key="word.id"
              type="button"
              @click.stop="selectWordFromList(lIdx, wIdx)"
              class="text-base sm:text-[19px] leading-snug px-2 py-0.5 rounded-md transition-colors cursor-pointer"
              :class="
                playingWordId === word.id ||
                project.selectedWordId === word.id
                  ? 'bg-croonify-sky text-slate-950 font-semibold'
                  : 'text-foreground font-medium hover:bg-surface-hover'
              "
            >
              {{ word.text }}
            </button>
          </div>

          <!-- Right Subtle Timestamp Jump Button -->
          <button
            type="button"
            @click.stop="focusLineInWaveform(lIdx)"
            title="Jump waveform to line start"
            aria-label="Jump waveform to line start"
            class="absolute right-1.5 sm:right-2 top-1/2 -translate-y-1/2 text-[11px] sm:text-xs font-mono text-ink-subtle hover:text-brand-ink hover:bg-tint-purple px-1.5 py-0.5 rounded-md transition-colors cursor-pointer"
          >
            {{ formatClock(line.startSec) }}
          </button>
        </div>
      </template>
    </div>

    <!-- BOTTOM HALF: Pill Capsule Track + Real Blue Waveform Viewport (Slides 6 & 7) -->
    <div
      ref="timelineWrapRef"
      class="shrink-0 flex flex-col gap-1"
      @wheel="onTimelineWheel"
    >
      <!-- Live Drag Readout Pill -->
      <div class="min-h-5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 text-[11px] sm:text-xs text-muted-foreground">
        <span class="sm:hidden">
          {{
            mode === 'line'
              ? 'Drag pills/edges • Pinch waveform to zoom'
              : 'Drag word edges • Pinch waveform to zoom'
          }}
        </span>
        <span class="hidden sm:inline">
          {{
            mode === 'line'
              ? 'Drag pill edges or blue shading lines to adjust line start/end • Click waveform to scrub'
              : 'Drag word capsules or edges to fine-tune syllable timing • Scroll horizontally to pan'
          }}
        </span>
        <span v-if="activeDragInfo" class="font-mono font-semibold text-brand-ink bg-tint-purple px-2.5 py-0.5 rounded-full">
          {{ activeDragInfo }}
        </span>
      </div>

      <!-- 1. Draggable Pill Capsule Track (Directly above Waveform!) -->
      <div class="relative w-full h-10 overflow-hidden touch-none">
        <div
          v-for="item in visibleItems"
          :key="item.key"
          class="absolute top-1 h-8 rounded-full border flex items-center justify-center overflow-hidden shadow-2xs transition-colors group touch-none"
          :class="
            isItemPlaying(item) || item.isSelected
              ? 'bg-croonify-sky border-[var(--croonify-sky-border)] text-slate-950 font-semibold z-10'
              : 'bg-surface-well hover:bg-surface-well-hover border-input text-foreground font-medium'
          "
          :style="{
            left: `${timeToX(item.startSec)}px`,
            width: `${Math.max(18, (item.endSec - item.startSec) * pixelsPerSec)}px`,
          }"
          @pointerdown="startItemDrag(item, 'move', $event)"
        >
          <!-- Left Resize Handle -->
          <div
            @pointerdown.stop="startItemDrag(item, 'start', $event)"
            class="absolute left-0 top-0 bottom-0 w-4 sm:w-2.5 cursor-ew-resize hover:bg-foreground/15 z-20 touch-none"
            title="Drag start time"
          ></div>

          <!-- Capsule Label -->
          <span class="px-2.5 text-sm sm:text-[15px] truncate pointer-events-none">
            {{ item.label }}
          </span>

          <!-- Right Resize Handle -->
          <div
            @pointerdown.stop="startItemDrag(item, 'end', $event)"
            class="absolute right-0 top-0 bottom-0 w-4 sm:w-2.5 cursor-ew-resize hover:bg-foreground/15 z-20 touch-none"
            title="Drag end time"
          ></div>
        </div>
      </div>

      <!-- 2. High-DPI Blue Vocal Waveform Canvas + GPU Playhead Overlay -->
      <div class="relative w-full rounded-lg overflow-hidden border border-input">
        <canvas
          ref="canvasRef"
          class="block w-full touch-none"
          :class="hoverBoundaryCursor ? 'cursor-ew-resize' : 'cursor-pointer'"
          :style="{ height: `${canvasHeight}px` }"
          @pointermove="onCanvasPointerMove"
          @pointerdown="onCanvasPointerDown"
        ></canvas>
        <div
          v-if="playheadX >= -2 && playheadX <= viewportWidth + 2"
          class="pointer-events-none absolute top-0 bottom-0 left-0 w-[2px] bg-[#dc2626] dark:bg-[#f87171] will-change-transform"
          :style="{ transform: `translate3d(${playheadX - 1}px, 0, 0)` }"
        ></div>
      </div>

      <!-- 3. Song Minimap / Horizontal Overview Scrubber -->
      <div
        v-if="project.duration > 0"
        class="py-1.5 sm:py-0 cursor-pointer touch-none mt-0.5"
        title="Click or drag to jump anywhere in the song"
        @pointerdown="onMinimapPointerDown"
      >
        <div
          class="relative w-full h-4 sm:h-3.5 bg-surface-well hover:bg-surface-well-hover rounded-full border border-border overflow-hidden"
        >
          <!-- Viewport Window Thumb -->
          <div
            class="absolute top-0 bottom-0 bg-sky-300/70 border-x border-sky-500 dark:bg-sky-400/35 dark:border-sky-400/80 rounded-full"
            :style="{
              left: `${(viewStartSec / project.duration) * 100}%`,
              width: `${Math.min(100, (viewSpanSec / project.duration) * 100)}%`,
            }"
          ></div>
          <!-- Playhead Dot on Minimap -->
          <div
            class="absolute top-0 bottom-0 w-0.5 bg-[#dc2626] dark:bg-[#f87171]"
            :style="{ left: `${(project.currentTime / project.duration) * 100}%` }"
          ></div>
        </div>
      </div>
    </div>

    <!-- TRANSPORT & TOOLS BAR (Bottom Row: 2 compact rows < lg, 1 row matching Slides 6 & 7 at lg+) -->
    <div class="shrink-0 pt-1 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-4">
      <!-- Left Helpers: Undo + Tap Sync + Speed -->
      <div class="order-2 lg:order-1 flex items-center gap-1.5 sm:gap-2 w-full lg:w-auto justify-between lg:justify-start">
        <Tooltip>
          <TooltipTrigger as-child>
            <span class="inline-flex">
              <button
                type="button"
                :disabled="project.undoStack.length === 0"
                @click="project.undo()"
                class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-input bg-card hover:bg-surface-hover disabled:opacity-40 text-xs sm:text-sm font-semibold text-foreground transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <Undo2 class="w-4 h-4" />
                <span>Undo</span>
              </button>
            </span>
          </TooltipTrigger>
          <TooltipContent>Undo timing adjustment ({{ formatShortcut('z') }})</TooltipContent>
        </Tooltip>

        <Tooltip v-if="mode === 'line'">
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="project.tapSyncCurrentLine()"
              class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-tint-sky-border bg-tint-sky hover:bg-tint-sky-hover text-xs sm:text-sm font-semibold text-tint-sky-fg transition-colors cursor-pointer"
            >
              <Hand class="w-4 h-4 text-tint-sky-icon" />
              <span>Tap Start (T)</span>
            </button>
          </TooltipTrigger>
          <TooltipContent>Press T while audio plays to stamp the selected line's start time</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger as-child>
            <div class="inline-flex">
              <Select
                :model-value="String(project.playbackRate)"
                @update:model-value="(v) => { if (v != null) project.setPlaybackRate(Number(v)); }"
              >
                <SelectTrigger
                  aria-label="Playback Speed"
                  class="h-8.5 w-[112px] sm:w-[130px] rounded-lg border-input bg-surface-input px-2 sm:px-2.5 text-xs sm:text-sm font-semibold text-foreground cursor-pointer"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent class="rounded-xl">
                  <SelectItem value="1" class="cursor-pointer">1.0× Speed</SelectItem>
                  <SelectItem value="0.75" class="cursor-pointer">0.75× Slow</SelectItem>
                  <SelectItem value="0.5" class="cursor-pointer">0.5× Half</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </TooltipTrigger>
          <TooltipContent>Playback Speed</TooltipContent>
        </Tooltip>
      </div>

      <!-- Center Play/Pause + Clock -->
      <div class="order-1 lg:order-2 flex items-center gap-2 sm:gap-3">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="project.togglePlay()"
              aria-label="Play / Pause"
              class="w-11 h-9 rounded-lg border border-input bg-card hover:bg-surface-hover flex items-center justify-center text-foreground shadow-2xs transition-colors cursor-pointer"
            >
              <Pause v-if="project.isPlaying" class="w-5 h-5 fill-current" />
              <Play v-else class="w-5 h-5 fill-current ml-0.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Play / Pause (Spacebar)</TooltipContent>
        </Tooltip>

        <span class="font-mono text-sm sm:text-base font-semibold text-ink-secondary min-w-0 lg:min-w-[140px] tabular-nums">
          {{ formatClock(project.currentTime) }}
          <span class="text-ink-subtle font-normal">/ {{ formatClock(project.duration) }}</span>
        </span>
      </div>

      <!-- Right Zoom - / + Buttons (Slides 6 & 7) -->
      <div class="order-1 lg:order-3 inline-flex items-center rounded-lg border border-input bg-card overflow-hidden shadow-2xs shrink-0">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="zoomBy(0.75)"
              aria-label="Zoom Out Waveform"
              class="w-9 h-9 flex items-center justify-center hover:bg-surface-hover text-foreground border-r border-input transition-colors cursor-pointer"
            >
              <Minus class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Zoom Out Waveform</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="zoomBy(1.33)"
              aria-label="Zoom In Waveform"
              class="w-9 h-9 flex items-center justify-center hover:bg-surface-hover text-foreground transition-colors cursor-pointer"
            >
              <Plus class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Zoom In Waveform</TooltipContent>
        </Tooltip>
      </div>
    </div>
  </div>
</template>
