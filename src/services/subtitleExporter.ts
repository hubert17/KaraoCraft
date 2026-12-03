import type {
  AlignedLyricLine,
  TrackHighlightMode,
  TrackTimingMode,
  TrackVisualStyle,
} from './alignmentEngine';
import {
  DEFAULT_KARAOKE_FONT,
  KARAOKE_FONTS,
  getCssFontStack,
  normalizeKaraokeFont,
} from './karaokeFonts.ts';

export { DEFAULT_KARAOKE_FONT, KARAOKE_FONTS, getCssFontStack, normalizeKaraokeFont };

export interface KaraokeVisualOptions {
  aspectRatio: '4:3' | '16:9';
  bgColor: string;
  textSize: number; // UI scale e.g. 32 (maps proportionally to 1080p PlayResY)
  activeColor: string;
  unsungColor: string;
  outlineColor: string;
  bold: boolean;
  outline: boolean;
  hCenter: boolean;
  vCenter: boolean;
  linesPerFrame: number;
  multiTrackLayout?: 'sections' | 'grouped';
  /** Normalized [0..1] bounding box controlled by the 4 corner circles */
  boxLeft: number;
  boxTop: number;
  boxWidth: number;
  boxHeight: number;
}

const BS = String.fromCharCode(92); // Backslash character
const LF = String.fromCharCode(10); // Linefeed character

export function getResolutionDimensions(
  aspectRatio: '4:3' | '16:9',
  quality: '720p' | '1080p' = '1080p'
): { width: number; height: number } {
  if (quality === '720p') {
    return aspectRatio === '4:3' ? { width: 960, height: 720 } : { width: 1280, height: 720 };
  }
  return aspectRatio === '4:3' ? { width: 1440, height: 1080 } : { width: 1920, height: 1080 };
}

/**
 * Converts #RRGGBB hex to ASS &HAABBGGRR color format (00 = opaque).
 */
export function hexToAssColor(hex: string, alphaHex = '00'): string {
  let clean = hex.trim().replace('#', '');
  if (clean.length === 3 && /^[0-9a-fA-F]{3}$/.test(clean)) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  if (clean.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `&H${alphaHex}FFFFFF`;
  }
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H${alphaHex}${b}${g}${r}`;
}

export function formatAssTimestamp(sec: number): string {
  const safe = Number.isFinite(sec) ? sec : 0;
  const clamped = Math.max(0, safe);
  const totalCs = Math.round(clamped * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function formatLrcTimestamp(sec: number): string {
  const safe = Number.isFinite(sec) ? sec : 0;
  const clamped = Math.max(0, safe);
  const totalCs = Math.round(clamped * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export type BannerKind = 'intro' | 'break' | 'outro';

export interface FrameGroup {
  frameIndex: number;
  lines: AlignedLyricLine[];
  startSec: number;
  endSec: number;
  displayStartSec: number;
  displayEndSec: number;
  isBreak?: boolean;
  bannerKind?: BannerKind;
}

export interface BroadcastBugState {
  opacity: number;
  offsetXPercent: number;
  bannerKind: BannerKind;
}

export interface PresentationTrackInput {
  id: string;
  name: string;
  isPrimary?: boolean;
  timingMode: TrackTimingMode;
  lines: AlignedLyricLine[];
  style: TrackVisualStyle;
}

export interface ScheduledKaraokeLine {
  id: string;
  line: AlignedLyricLine;
  slotIndex: number;
  actualCount: number;
  totalSlots: number;
  displayStartSec: number;
  displayEndSec: number;
  fadeInSec: number;
  fadeOutSec: number;
  isBreak?: boolean;
  bannerKind?: BannerKind;
  trackId?: string;
  trackIndex?: number;
  layoutMode?: 'sections' | 'grouped';
  sectionIndex?: number;
  sectionCount?: number;
  sectionScales?: number[];
  subRowIndex?: number;
  subRowCount?: number;
  subRowScales?: number[];
  activeColor?: string;
  fontScale?: number;
  highlightMode?: TrackHighlightMode;
  fontFamily?: string;
}

export interface TitleCardWindow {
  startSec: number;
  endSec: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface KaraokePresentationTimeline {
  groups: FrameGroup[];
  scheduledLines: ScheduledKaraokeLine[];
  introCard: TitleCardWindow | null;
  outroCard: TitleCardWindow | null;
}

const BREAK_GAP_THRESHOLD_SEC = 8.0;
const INCOMING_LEAD_IN_SEC = 3.0;
const DEFAULT_FADE_IN_SEC = 0.25;
const DEFAULT_FADE_OUT_SEC = 0.3;
const INTRO_CARD_MAX_SEC = 11.0;
const OUTRO_CARD_MAX_SEC = 11.0;
const MIN_INTRO_BANNER_SEC = 3.5;
const MIN_OUTRO_BANNER_SEC = 3.5;
const FINAL_LYRIC_POST_HOLD_SEC = 3.2;
const OUTRO_BANNER_DELAY_SEC = 1.8;
const OUTRO_CARD_DIRECT_DELAY_SEC = 1.4;
const BROADCAST_BUG_SLIDE_IN_SEC = 1.1;
const BROADCAST_BUG_SLIDE_OUT_SEC = 1.0;
const BROADCAST_BUG_FADE_IN_SEC = 0.85;
const BROADCAST_BUG_FADE_OUT_SEC = 0.85;
const BROADCAST_BUG_MAX_OPACITY = 0.78;
const BROADCAST_BUG_SLIDE_DISTANCE_PCT = 18.0;

export function computeFadeOpacity(
  currentTimeSec: number,
  startSec: number,
  endSec: number,
  fadeInSec = DEFAULT_FADE_IN_SEC,
  fadeOutSec = DEFAULT_FADE_OUT_SEC
): number {
  if (currentTimeSec < startSec || currentTimeSec > endSec) return 0;
  let inOpacity = 1;
  let outOpacity = 1;
  if (fadeInSec > 0 && currentTimeSec < startSec + fadeInSec) {
    inOpacity = Math.max(0, Math.min(1, (currentTimeSec - startSec) / fadeInSec));
  }
  if (fadeOutSec > 0 && currentTimeSec > endSec - fadeOutSec) {
    outOpacity = Math.max(0, Math.min(1, (endSec - currentTimeSec) / fadeOutSec));
  }
  return Math.min(inOpacity, outOpacity);
}

export const OUTRO_WATERMARK_TEXT = 'github.com/hubert17/KaraoCraft';
const OUTRO_WATERMARK_LEAD_SEC = 7.0;
const OUTRO_WATERMARK_FADE_SEC = 2.0;
const OUTRO_WATERMARK_MAX_OPACITY = 0.5;

export function computeOutroWatermarkOpacity(
  currentTimeSec: number,
  outroCard: TitleCardWindow | null
): number {
  if (!outroCard) return 0;
  const wStart = Math.max(outroCard.startSec, outroCard.endSec - OUTRO_WATERMARK_LEAD_SEC);
  const wEnd = outroCard.endSec;
  if (currentTimeSec < wStart || currentTimeSec > wEnd || wEnd <= wStart) return 0;
  const span = wEnd - wStart;
  const fadeSec = Math.min(OUTRO_WATERMARK_FADE_SEC, span * 0.45);
  return Number(
    (OUTRO_WATERMARK_MAX_OPACITY * computeFadeOpacity(currentTimeSec, wStart, wEnd, fadeSec, fadeSec)).toFixed(4)
  );
}

interface BannerArtifacts {
  group: FrameGroup;
  scheduled: ScheduledKaraokeLine;
}

function createBannerLine(
  kind: BannerKind,
  bannerIdx: number,
  startSec: number,
  endSec: number
): AlignedLyricLine {
  const label = kind === 'intro' ? 'Intro' : kind === 'outro' ? 'Outro' : 'Break';
  const frameBase = kind === 'intro' ? -200 : kind === 'outro' ? -300 : -100;
  const sweepStart = startSec + 0.25;
  const sweepEnd = Math.max(sweepStart + 0.5, endSec - 0.3);
  const span = sweepEnd - sweepStart;
  const t1 = Number((sweepStart + span * 0.38).toFixed(3));
  const t2 = Number((sweepStart + span * 0.62).toFixed(3));

  return {
    id: `${kind}-line-${bannerIdx}`,
    text: `------------ ${label} ------------`,
    startSec: Number(sweepStart.toFixed(3)),
    endSec: Number(sweepEnd.toFixed(3)),
    stanzaBreakBefore: true,
    frameIndex: frameBase - bannerIdx,
    words: [
      {
        id: `${kind}-word-${bannerIdx}-0`,
        text: '------------',
        startSec: Number(sweepStart.toFixed(3)),
        endSec: t1,
      },
      {
        id: `${kind}-word-${bannerIdx}-1`,
        text: label,
        startSec: t1,
        endSec: t2,
      },
      {
        id: `${kind}-word-${bannerIdx}-2`,
        text: '------------',
        startSec: t2,
        endSec: Number(sweepEnd.toFixed(3)),
      },
    ],
  };
}

function makeBannerArtifacts(
  kind: BannerKind,
  bannerIdx: number,
  startSec: number,
  endSec: number
): BannerArtifacts {
  const line = createBannerLine(kind, bannerIdx, startSec, endSec);
  const group: FrameGroup = {
    frameIndex: line.frameIndex,
    lines: [line],
    startSec: line.startSec,
    endSec: line.endSec,
    displayStartSec: startSec,
    displayEndSec: endSec,
    isBreak: true,
    bannerKind: kind,
  };
  const scheduled: ScheduledKaraokeLine = {
    id: `${kind}-${bannerIdx}-${line.id}`,
    line,
    slotIndex: 0,
    actualCount: 1,
    totalSlots: 1,
    displayStartSec: startSec,
    displayEndSec: endSec,
    fadeInSec: DEFAULT_FADE_IN_SEC,
    fadeOutSec: DEFAULT_FADE_OUT_SEC,
    isBreak: true,
    bannerKind: kind,
  };
  return { group, scheduled };
}

function scheduleIntroSection(
  firstDisplayStart: number,
  hasMetadata: boolean
): { introCard: TitleCardWindow | null; introBanner: BannerArtifacts | null } {
  let introCard: TitleCardWindow | null = null;
  if (hasMetadata && firstDisplayStart >= 1.2) {
    const introEnd = Number(
      Math.max(1.0, Math.min(firstDisplayStart - 0.4, INTRO_CARD_MAX_SEC)).toFixed(3)
    );
    if (introEnd > 0.6) {
      introCard = {
        startSec: 0,
        endSec: introEnd,
        fadeInSec: 0,
        fadeOutSec: 0.35,
      };
    }
  }

  let introBanner: BannerArtifacts | null = null;
  const introBannerStart = Number((introCard ? introCard.endSec + 0.4 : 0.5).toFixed(3));
  const introBannerEnd = Number((firstDisplayStart - 0.35).toFixed(3));
  if (introBannerEnd - introBannerStart >= MIN_INTRO_BANNER_SEC) {
    introBanner = makeBannerArtifacts('intro', 0, introBannerStart, introBannerEnd);
  }

  return { introCard, introBanner };
}

function scheduleOutroSection(
  lastEndSec: number,
  lastDisplayEndSec: number,
  durationSec: number,
  hasMetadata: boolean
): { outroCard: TitleCardWindow | null; outroBanner: BannerArtifacts | null } {
  const outroBannerStart = Number((lastDisplayEndSec + OUTRO_BANNER_DELAY_SEC).toFixed(3));
  const reservedTailEnd = Number((durationSec - 3.1).toFixed(3));

  if (hasMetadata) {
    const splitCardStart = Number((reservedTailEnd - OUTRO_CARD_MAX_SEC).toFixed(3));
    const splitBannerEnd = Number((splitCardStart - 0.4).toFixed(3));
    if (
      splitBannerEnd - outroBannerStart >= MIN_OUTRO_BANNER_SEC &&
      reservedTailEnd > splitCardStart + 1.5
    ) {
      return {
        outroBanner: makeBannerArtifacts('outro', 0, outroBannerStart, splitBannerEnd),
        outroCard: {
          startSec: splitCardStart,
          endSec: reservedTailEnd,
          fadeInSec: 0.35,
          fadeOutSec: 0.4,
        },
      };
    }

    let outroCard: TitleCardWindow | null = null;
    if (durationSec - lastDisplayEndSec >= 2.5) {
      const directDelay =
        durationSec - lastDisplayEndSec >= 6.0 ? OUTRO_CARD_DIRECT_DELAY_SEC : 0.5;
      const outroStart = Number((lastDisplayEndSec + directDelay).toFixed(3));
      const minOutroEnd = Math.max(outroStart + 1.8, lastEndSec + 3.0);
      const rawOutroEnd =
        reservedTailEnd >= minOutroEnd
          ? reservedTailEnd
          : Math.max(outroStart + 1.5, durationSec - 0.3);
      const outroEnd = Number(Math.min(durationSec - 0.2, rawOutroEnd).toFixed(3));
      if (outroEnd > outroStart + 1.0) {
        outroCard = {
          startSec: outroStart,
          endSec: outroEnd,
          fadeInSec: 0.35,
          fadeOutSec: 0.4,
        };
      }
    }
    return { outroCard, outroBanner: null };
  }

  const outroBannerEnd = Number(Math.min(reservedTailEnd, durationSec - 0.4).toFixed(3));
  const outroBanner =
    outroBannerEnd - outroBannerStart >= MIN_OUTRO_BANNER_SEC
      ? makeBannerArtifacts('outro', 0, outroBannerStart, outroBannerEnd)
      : null;

  return { outroCard: null, outroBanner };
}

function getBroadcastBugTimings(startSec: number, endSec: number) {
  const span = Math.max(0.01, endSec - startSec);
  return {
    slideInSec: Math.min(BROADCAST_BUG_SLIDE_IN_SEC, span * 0.42),
    slideOutSec: Math.min(BROADCAST_BUG_SLIDE_OUT_SEC, span * 0.42),
    fadeInSec: Math.min(BROADCAST_BUG_FADE_IN_SEC, span * 0.42),
    fadeOutSec: Math.min(BROADCAST_BUG_FADE_OUT_SEC, span * 0.42),
  };
}

export function computeBroadcastBugState(
  currentTimeSec: number,
  timeline: KaraokePresentationTimeline
): BroadcastBugState | null {
  const active = timeline.scheduledLines.find(
    (s) => s.isBreak && currentTimeSec >= s.displayStartSec && currentTimeSec <= s.displayEndSec
  );
  if (!active) return null;

  const { slideInSec, slideOutSec, fadeInSec, fadeOutSec } = getBroadcastBugTimings(
    active.displayStartSec,
    active.displayEndSec
  );

  const elapsed = Math.max(0, currentTimeSec - active.displayStartSec);
  const remaining = Math.max(0, active.displayEndSec - currentTimeSec);

  let rawOffsetPct = 0;
  if (elapsed < slideInSec) {
    rawOffsetPct = -(1 - elapsed / slideInSec) * BROADCAST_BUG_SLIDE_DISTANCE_PCT;
  } else if (remaining < slideOutSec) {
    rawOffsetPct = (1 - remaining / slideOutSec) * BROADCAST_BUG_SLIDE_DISTANCE_PCT;
  }
  const offsetXPercent = Number(rawOffsetPct.toFixed(3));

  const opacity = Number(
    (
      BROADCAST_BUG_MAX_OPACITY *
      computeFadeOpacity(
        currentTimeSec,
        active.displayStartSec,
        active.displayEndSec,
        fadeInSec,
        fadeOutSec
      )
    ).toFixed(4)
  );

  if (opacity <= 0) return null;
  return {
    opacity,
    offsetXPercent,
    bannerKind: active.bannerKind ?? 'break',
  };
}

export function applyLyricsOffset(lines: AlignedLyricLine[], offsetSec: number): AlignedLyricLine[] {
  if (!offsetSec || Math.abs(offsetSec) < 0.0001) return lines;
  return lines.map((line) => {
    const words = line.words.map((w) => {
      const s = Number(Math.max(0, w.startSec + offsetSec).toFixed(3));
      const e = Number(Math.max(s + 0.04, w.endSec + offsetSec).toFixed(3));
      return {
        ...w,
        startSec: s,
        endSec: e,
      };
    });
    const lineStart = words.length > 0 ? words[0].startSec : Number(Math.max(0, line.startSec + offsetSec).toFixed(3));
    const lineEnd =
      words.length > 0
        ? words[words.length - 1].endSec
        : Number(Math.max(lineStart + 0.08, line.endSec + offsetSec).toFixed(3));
    return {
      ...line,
      startSec: lineStart,
      endSec: lineEnd,
      words,
    };
  });
}

export function buildFrameGroups(lines: AlignedLyricLine[], durationSec: number): FrameGroup[] {
  if (lines.length === 0) return [];

  const map = new Map<number, AlignedLyricLine[]>();
  for (const line of lines) {
    const bucket = map.get(line.frameIndex) ?? [];
    bucket.push(line);
    map.set(line.frameIndex, bucket);
  }

  const keys = Array.from(map.keys()).sort((a, b) => a - b);
  const rawGroups: FrameGroup[] = keys.map((frameIndex) => {
    const groupLines = map.get(frameIndex)!;
    const startSec = groupLines[0].startSec;
    const endSec = groupLines[groupLines.length - 1].endSec;
    return {
      frameIndex,
      lines: groupLines,
      startSec,
      endSec,
      displayStartSec: startSec,
      displayEndSec: endSec,
    };
  });

  // Compute smooth 3.0s pre-roll and extended post-hold (~2.0s on moderate gaps)
  for (let i = 0; i < rawGroups.length; i++) {
    const cur = rawGroups[i];
    const prevEnd = i > 0 ? rawGroups[i - 1].displayEndSec : 0;
    const nextStart =
      i < rawGroups.length - 1 ? rawGroups[i + 1].startSec : Math.max(durationSec, cur.endSec + 2.5);

    const idealLeadIn = Math.max(prevEnd + 0.12, cur.startSec - INCOMING_LEAD_IN_SEC);
    cur.displayStartSec = Number(Math.min(cur.startSec, idealLeadIn).toFixed(3));

    const isLastGroup = i === rawGroups.length - 1;
    const gapToNext = nextStart - cur.endSec;
    let hold: number;
    if (isLastGroup && gapToNext >= FINAL_LYRIC_POST_HOLD_SEC + 0.8) {
      // Prolong the final lyric frame linger before fading into the delayed Outro
      hold = FINAL_LYRIC_POST_HOLD_SEC;
    } else if (gapToNext >= BREAK_GAP_THRESHOLD_SEC) {
      // Hold for ~2.0s before fading out into the --- Break --- banner
      hold = 2.0;
    } else if (gapToNext >= INCOMING_LEAD_IN_SEC + 0.6) {
      // Enough room for the next group's 3.0s lead-in PLUS a post-hold on the current group (up to 2.2s)
      hold = Math.min(2.2, gapToNext - INCOMING_LEAD_IN_SEC - 0.15);
    } else if (gapToNext > 1.2) {
      // Tight gap (< 3.6s): brief post-hold while Slot 0 lookahead previews the incoming line 3.0s early
      hold = Math.min(0.65, gapToNext * 0.35);
    } else {
      hold = Math.max(0.08, gapToNext * 0.45);
    }

    cur.displayEndSec = Number(Math.min(nextStart - 0.08, cur.endSec + hold).toFixed(3));
    if (cur.displayEndSec <= cur.endSec) {
      cur.displayEndSec = Number((cur.endSec + 0.05).toFixed(3));
    }
  }

  // Insert automatic --- Break --- groups whenever gap between groups >= BREAK_GAP_THRESHOLD_SEC (8.0s)
  const finalGroups: FrameGroup[] = [];
  let breakCounter = 0;

  for (let i = 0; i < rawGroups.length; i++) {
    const cur = rawGroups[i];
    finalGroups.push(cur);

    if (i < rawGroups.length - 1) {
      const next = rawGroups[i + 1];
      const rawGap = next.startSec - cur.endSec;
      if (rawGap >= BREAK_GAP_THRESHOLD_SEC) {
        const breakStart = Number((cur.displayEndSec + 0.35).toFixed(3));
        const breakEnd = Number((next.displayStartSec - 0.35).toFixed(3));
        if (breakEnd - breakStart >= 2.0) {
          const bLine = createBannerLine('break', breakCounter, breakStart, breakEnd);
          finalGroups.push({
            frameIndex: bLine.frameIndex,
            lines: [bLine],
            startSec: bLine.startSec,
            endSec: bLine.endSec,
            displayStartSec: breakStart,
            displayEndSec: breakEnd,
            isBreak: true,
            bannerKind: 'break',
          });
          breakCounter++;
        }
      }
    }
  }

  return finalGroups;
}

export function buildKaraokePresentationTimeline(params: {
  lines: AlignedLyricLine[];
  durationSec: number;
  linesPerFrame: number;
  title?: string;
  artist?: string;
}): KaraokePresentationTimeline {
  const { lines, durationSec, linesPerFrame, title = '', artist = '' } = params;
  const groups = buildFrameGroups(lines, durationSec);
  const slotCapacity = Math.max(1, linesPerFrame);
  const hasMetadata = Boolean(title.trim() || artist.trim());

  const firstLyricGroup = groups[0];
  const lastLyricGroup = groups[groups.length - 1];

  // 1. Intro Title & Artist Card + Optional --- Intro --- Banner for long intros
  const { introCard, introBanner } = scheduleIntroSection(
    firstLyricGroup?.displayStartSec ?? 4.0,
    hasMetadata
  );

  // 2. Build per-line scheduled display windows with 3.0-Second Lookahead Rule:
  // Every incoming lyric group (or its Slot 0 lookahead line when the gap is < 3.0s) appears 3.0 seconds
  // before the start of that incoming lyric (`next.startSec - 3.0`).
  const lookaheadSwapTimeForGroup = new Map<number, number>();
  for (let i = 0; i < groups.length - 1; i++) {
    const cur = groups[i];
    const next = groups[i + 1];
    if (cur.isBreak || next.isBreak) continue;
    if (cur.lines.length < 2 || next.lines.length === 0) continue;

    const targetLookaheadSec = next.startSec - INCOMING_LEAD_IN_SEC;
    // If 3.0s before next.startSec falls while cur is still on screen, swap Slot 0 at next.startSec - 3.0s
    if (targetLookaheadSec < next.displayStartSec - 0.1) {
      const firstLineEnd = cur.lines[0].endSec;
      const swapSec = Number(Math.max(firstLineEnd + 0.35, targetLookaheadSec).toFixed(3));
      if (swapSec < cur.displayEndSec - 0.15 && swapSec < next.displayStartSec - 0.1) {
        lookaheadSwapTimeForGroup.set(i, swapSec);
      }
    }
  }

  const scheduledLines: ScheduledKaraokeLine[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const totalSlots = group.isBreak ? 1 : Math.max(slotCapacity, group.lines.length);
    const earlySwapOutSec = lookaheadSwapTimeForGroup.get(i);
    const earlySwapInSec = i > 0 ? lookaheadSwapTimeForGroup.get(i - 1) : undefined;

    group.lines.forEach((line, idxInGroup) => {
      let lineStart = group.displayStartSec;
      let lineEnd = group.displayEndSec;

      // If this is Line 0 of group i and group i-1 swapped it in early via lookahead:
      if (idxInGroup === 0 && earlySwapInSec !== undefined) {
        lineStart = earlySwapInSec;
      }

      // If this is Line 0 of group i and it swaps out early to show group i+1's first line:
      // Strictly cap at earlySwapOutSec - 0.05 so it NEVER overlaps the incoming lookahead line.
      if (idxInGroup === 0 && earlySwapOutSec !== undefined) {
        lineEnd = Number(Math.max(lineStart + 0.05, earlySwapOutSec - 0.05).toFixed(3));
      }

      scheduledLines.push({
        id: `${group.frameIndex}-${line.id}`,
        line,
        slotIndex: idxInGroup,
        actualCount: group.lines.length,
        totalSlots,
        displayStartSec: lineStart,
        displayEndSec: lineEnd,
        fadeInSec: DEFAULT_FADE_IN_SEC,
        fadeOutSec: DEFAULT_FADE_OUT_SEC,
        isBreak: group.isBreak,
        bannerKind: group.bannerKind,
      });
    });
  }

  // 3. Outro Title & Artist Card + Optional --- Outro --- Banner for long outros
  const { outroCard, outroBanner } = lastLyricGroup
    ? scheduleOutroSection(
        lastLyricGroup.endSec,
        lastLyricGroup.displayEndSec,
        durationSec,
        hasMetadata
      )
    : { outroCard: null, outroBanner: null };

  if (introBanner) {
    groups.unshift(introBanner.group);
    scheduledLines.unshift(introBanner.scheduled);
  }
  if (outroBanner) {
    groups.push(outroBanner.group);
    scheduledLines.push(outroBanner.scheduled);
  }

  return {
    groups,
    scheduledLines,
    introCard,
    outroCard,
  };
}

/**
 * Computes the vertical center [0..100%] inside the lyrics bounding box for a scheduled line,
 * supporting both single-track slots and stacked multi-track bundles (max 2 slots).
 */
export function computeScheduledLineTopPercent(
  item: Pick<
    ScheduledKaraokeLine,
    | 'isBreak'
    | 'slotIndex'
    | 'totalSlots'
    | 'layoutMode'
    | 'sectionIndex'
    | 'sectionCount'
    | 'sectionScales'
    | 'subRowIndex'
    | 'subRowCount'
    | 'subRowScales'
  >
): number {
  if (item.isBreak) return 50;
  const totalSlots = Math.max(1, item.totalSlots);
  const slotIdx = Math.max(0, Math.min(totalSlots - 1, item.slotIndex));

  // Sectioned layout (e.g. Top = Japanese, Middle = Romaji, Bottom = Tagalog)
  if (item.layoutMode === 'sections' && (item.sectionCount ?? 1) >= 2) {
    const secCount = item.sectionCount!;
    const secIdx = Math.max(0, Math.min(secCount - 1, item.sectionIndex ?? 0));

    let bandTop: number;
    let bandBottom: number;

    if (secCount === 2) {
      bandTop = secIdx === 0 ? 4 : 56;
      bandBottom = secIdx === 0 ? 44 : 96;
    } else {
      const gap = 7;
      const startTop = 2;
      const totalUsable = 94 - startTop - (secCount - 1) * gap;
      const scales =
        item.sectionScales && item.sectionScales.length === secCount
          ? item.sectionScales.map((s) => Math.max(0.5, s))
          : Array.from({ length: secCount }, () => 1);
      const totalScale = scales.reduce((acc, v) => acc + v, 0) || secCount;
      let cursor = startTop;
      for (let i = 0; i < secIdx; i++) {
        cursor += (scales[i] / totalScale) * totalUsable + gap;
      }
      bandTop = cursor;
      bandBottom = cursor + (scales[secIdx] / totalScale) * totalUsable;
    }

    if (totalSlots <= 1) {
      return bandTop + 0.5 * (bandBottom - bandTop);
    }
    if (totalSlots === 2) {
      return bandTop + (slotIdx === 0 ? 0.27 : 0.73) * (bandBottom - bandTop);
    }
    return bandTop + ((slotIdx + 0.5) / totalSlots) * (bandBottom - bandTop);
  }

  const subRowCount = item.subRowCount ?? 1;

  if (subRowCount <= 1) {
    return ((slotIdx + 0.5) / totalSlots) * 100;
  }

  const subRowIdx = Math.max(0, Math.min(subRowCount - 1, item.subRowIndex ?? 0));
  const bandTop = totalSlots <= 1 ? 12 : slotIdx === 0 ? 4 : 56;
  const bandBottom = totalSlots <= 1 ? 88 : slotIdx === 0 ? 44 : 96;
  const scales =
    item.subRowScales && item.subRowScales.length === subRowCount
      ? item.subRowScales.map((s) => Math.max(0.4, s))
      : Array.from({ length: subRowCount }, () => 1);
  const totalScale = scales.reduce((acc, v) => acc + v, 0) || subRowCount;
  let before = 0;
  for (let i = 0; i < subRowIdx; i++) {
    before += scales[i];
  }
  const relCenter = (before + scales[subRowIdx] * 0.5) / totalScale;
  return bandTop + relCenter * (bandBottom - bandTop);
}

function cloneAndAssignFrames(lines: AlignedLyricLine[], maxPerFrame: number): AlignedLyricLine[] {
  const maxLines = Math.max(1, Math.round(maxPerFrame));
  let currentFrame = 0;
  let countInFrame = 0;
  return lines.map((line, i) => {
    if (i > 0 && (line.stanzaBreakBefore || countInFrame >= maxLines)) {
      currentFrame++;
      countInFrame = 0;
    }
    countInFrame++;
    return {
      ...line,
      frameIndex: currentFrame,
    };
  });
}

function buildUnionTimelineLayout(
  activeLines: AlignedLyricLine[],
  durationSec: number,
  title: string,
  artist: string
): {
  groups: FrameGroup[];
  introCard: TitleCardWindow | null;
  outroCard: TitleCardWindow | null;
  breakScheduled: ScheduledKaraokeLine[];
} {
  const sorted = [...activeLines].sort((a, b) => a.startSec - b.startSec);
  if (sorted.length === 0) {
    return { groups: [], introCard: null, outroCard: null, breakScheduled: [] };
  }

  // Merge overlapping/adjacent lines (gap < BREAK_GAP_THRESHOLD_SEC) into activity spans for Break/Intro/Outro detection
  const spans: FrameGroup[] = [];
  let curLines: AlignedLyricLine[] = [sorted[0]];
  let curStart = sorted[0].startSec;
  let curEnd = sorted[0].endSec;

  for (let i = 1; i < sorted.length; i++) {
    const ln = sorted[i];
    if (ln.startSec - curEnd >= BREAK_GAP_THRESHOLD_SEC) {
      spans.push({
        frameIndex: spans.length,
        lines: curLines,
        startSec: curStart,
        endSec: curEnd,
        displayStartSec: Math.max(0, curStart - INCOMING_LEAD_IN_SEC),
        displayEndSec: curEnd + 2.0,
      });
      curLines = [ln];
      curStart = ln.startSec;
      curEnd = ln.endSec;
    } else {
      curLines.push(ln);
      curEnd = Math.max(curEnd, ln.endSec);
    }
  }
  spans.push({
    frameIndex: spans.length,
    lines: curLines,
    startSec: curStart,
    endSec: curEnd,
    displayStartSec: Math.max(0, curStart - INCOMING_LEAD_IN_SEC),
    displayEndSec: Number(
      Math.min(Math.max(durationSec - 0.5, curEnd + 0.5), curEnd + FINAL_LYRIC_POST_HOLD_SEC).toFixed(3)
    ),
  });

  const hasMetadata = Boolean(title.trim() || artist.trim());
  const firstDisplayStart = spans[0]?.displayStartSec ?? 4.0;
  const { introCard, introBanner } = scheduleIntroSection(firstDisplayStart, hasMetadata);

  const finalGroups: FrameGroup[] = [];
  const breakScheduled: ScheduledKaraokeLine[] = [];
  if (introBanner) {
    finalGroups.push(introBanner.group);
    breakScheduled.push(introBanner.scheduled);
  }

  for (let i = 0; i < spans.length; i++) {
    const cur = spans[i];
    finalGroups.push(cur);
    if (i < spans.length - 1) {
      const next = spans[i + 1];
      const breakStart = Number((cur.displayEndSec + 0.35).toFixed(3));
      const breakEnd = Number((next.displayStartSec - 0.35).toFixed(3));
      if (breakEnd - breakStart >= 2.0) {
        const { group, scheduled } = makeBannerArtifacts(
          'break',
          breakScheduled.filter((b) => b.bannerKind === 'break').length,
          breakStart,
          breakEnd
        );
        finalGroups.push(group);
        breakScheduled.push(scheduled);
      }
    }
  }

  const lastSpan = spans[spans.length - 1];
  const { outroCard, outroBanner } = lastSpan
    ? scheduleOutroSection(lastSpan.endSec, lastSpan.displayEndSec, durationSec, hasMetadata)
    : { outroCard: null, outroBanner: null };

  if (outroBanner) {
    finalGroups.push(outroBanner.group);
    breakScheduled.push(outroBanner.scheduled);
  }

  return { groups: finalGroups, introCard, outroCard, breakScheduled };
}

/**
 * Multi-track presentation timeline (1 to 3 lyrics tracks):
 * - Single track: delegates cleanly to buildKaraokePresentationTimeline (1–8 lines/frame).
 * - Multi-track (2–3 tracks): caps lines/frame to max 2, synchronizes paired tracks into
 *   identical slot windows (simultaneous sweep + simultaneous replacement), and schedules
 *   independent duet tracks into non-overlapping slots (overlapping parts render side-by-side in Slot 0 & Slot 1).
 */
export function buildMultiTrackPresentationTimeline(params: {
  tracks: PresentationTrackInput[];
  durationSec: number;
  linesPerFrame: number;
  multiTrackLayout?: 'sections' | 'grouped';
  title?: string;
  artist?: string;
}): KaraokePresentationTimeline {
  const {
    tracks,
    durationSec,
    linesPerFrame,
    multiTrackLayout = 'sections',
    title = '',
    artist = '',
  } = params;
  if (tracks.length === 0) {
    return { groups: [], scheduledLines: [], introCard: null, outroCard: null };
  }

  const foundPrimaryIdx = tracks.findIndex((t) => t.isPrimary);
  const primaryIdx = foundPrimaryIdx >= 0 ? foundPrimaryIdx : 0;
  const primary = tracks[primaryIdx];

  const activeOthers = tracks
    .map((t, idx) => ({ track: t, trackIndex: idx }))
    .filter(
      ({ track, trackIndex }) =>
        trackIndex !== primaryIdx &&
        track.lines.some((l) => l.text.trim().length > 0 && l.words.length > 0)
    );

  // Fast path: 1 track or no populated secondary tracks -> exact single-track timeline
  if (tracks.length <= 1 || activeOthers.length === 0) {
    const single = buildKaraokePresentationTimeline({
      lines: primary.lines,
      durationSec,
      linesPerFrame,
      title,
      artist,
    });
    return {
      ...single,
      scheduledLines: single.scheduledLines.map((item) =>
        item.isBreak
          ? item
          : {
              ...item,
              trackId: primary.id,
              trackIndex: primaryIdx,
              layoutMode: multiTrackLayout,
              sectionIndex: 0,
              sectionCount: 1,
              sectionScales: [primary.style.fontScale],
              subRowIndex: 0,
              subRowCount: 1,
              subRowScales: [primary.style.fontScale],
              activeColor: primary.style.activeColor,
              fontScale: primary.style.fontScale,
              highlightMode: primary.style.highlightMode,
              fontFamily: normalizeKaraokeFont(primary.style.fontFamily),
            }
      ),
    };
  }

  // Visual order list of all active tracks (preserves draggable tab order!)
  const activeVisualEntries = tracks
    .map((t, idx) => ({ track: t, trackIndex: idx }))
    .filter(
      ({ track, trackIndex }) =>
        trackIndex === primaryIdx ||
        track.lines.some((l) => l.text.trim().length > 0 && l.words.length > 0)
    );
  const sectionCount = activeVisualEntries.length;
  const sectionScales = activeVisualEntries.map((e) => e.track.style.fontScale);
  const trackIndexToSectionIdx = new Map<number, number>();
  activeVisualEntries.forEach((e, sIdx) => trackIndexToSectionIdx.set(e.trackIndex, sIdx));

  // Enforce max 2 lines/slots per frame whenever 2 or 3 tracks are active
  const slotCapacity = Math.min(2, Math.max(1, Math.round(linesPerFrame)));
  const independentOthers = activeOthers.filter(
    ({ track }) => track.timingMode === 'independent'
  );
  const pairedOthers = activeOthers.filter(({ track }) => track.timingMode === 'paired');

  // Case A: All active non-primary tracks are paired to Primary (e.g. Japanese + Romaji + Tagalog)
  if (independentOthers.length === 0) {
    const primaryClones = cloneAndAssignFrames(primary.lines, slotCapacity);
    const lineIdToPrimaryIdx = new Map<string, number>();
    primary.lines.forEach((l, idx) => lineIdToPrimaryIdx.set(l.id, idx));

    const baseTl = buildKaraokePresentationTimeline({
      lines: primaryClones,
      durationSec,
      linesPerFrame: slotCapacity,
      title,
      artist,
    });

    const scheduledLines: ScheduledKaraokeLine[] = [];

    for (const item of baseTl.scheduledLines) {
      if (item.isBreak) {
        scheduledLines.push(item);
        continue;
      }

      const pIdx = lineIdToPrimaryIdx.get(item.line.id) ?? -1;
      const presentEntries: {
        track: PresentationTrackInput;
        trackIndex: number;
        sectionIdx: number;
        line: AlignedLyricLine;
      }[] = [];

      for (const entry of activeVisualEntries) {
        const ln = entry.trackIndex === primaryIdx ? item.line : (pIdx >= 0 ? entry.track.lines[pIdx] : undefined);
        if (ln && ln.text.trim().length > 0 && ln.words.length > 0) {
          presentEntries.push({
            track: entry.track,
            trackIndex: entry.trackIndex,
            sectionIdx: trackIndexToSectionIdx.get(entry.trackIndex) ?? 0,
            line: ln,
          });
        }
      }

      const subRowCount = Math.max(1, presentEntries.length);
      const subRowScales = presentEntries.map((e) => e.track.style.fontScale);

      presentEntries.forEach((entry, subIdx) => {
        scheduledLines.push({
          id: `${item.id}-t${entry.trackIndex}`,
          line: entry.line,
          slotIndex: item.slotIndex,
          actualCount: item.actualCount,
          totalSlots: item.totalSlots,
          displayStartSec: item.displayStartSec,
          displayEndSec: item.displayEndSec,
          fadeInSec: item.fadeInSec,
          fadeOutSec: item.fadeOutSec,
          trackId: entry.track.id,
          trackIndex: entry.trackIndex,
          layoutMode: multiTrackLayout,
          sectionIndex: entry.sectionIdx,
          sectionCount,
          sectionScales,
          subRowIndex: subIdx,
          subRowCount,
          subRowScales,
          activeColor: entry.track.style.activeColor,
          fontScale: entry.track.style.fontScale,
          highlightMode: entry.track.style.highlightMode,
          fontFamily: normalizeKaraokeFont(entry.track.style.fontFamily),
        });
      });
    }

    return {
      ...baseTl,
      scheduledLines,
    };
  }

  // Case B: At least one Independent (Duet) track
  interface DuetEvent {
    id: string;
    trackIndex: number;
    track: PresentationTrackInput;
    line: AlignedLyricLine;
    pairedChildren: {
      trackIndex: number;
      track: PresentationTrackInput;
      line: AlignedLyricLine;
    }[];
    slotIndex: number;
    displayStartSec: number;
    displayEndSec: number;
  }

  const events: DuetEvent[] = [];
  primary.lines.forEach((pLine, pIdx) => {
    if (!pLine.text.trim() || pLine.words.length === 0) return;
    const children: DuetEvent['pairedChildren'] = [];
    for (const ps of pairedOthers) {
      const secLine = ps.track.lines[pIdx];
      if (secLine && secLine.text.trim().length > 0 && secLine.words.length > 0) {
        children.push({ trackIndex: ps.trackIndex, track: ps.track, line: secLine });
      }
    }
    events.push({
      id: `ev-${primaryIdx}-${pIdx}-${pLine.id}`,
      trackIndex: primaryIdx,
      track: primary,
      line: pLine,
      pairedChildren: children,
      slotIndex: 0,
      displayStartSec: pLine.startSec,
      displayEndSec: pLine.endSec,
    });
  });

  for (const ind of independentOthers) {
    ind.track.lines.forEach((line, idx) => {
      if (!line.text.trim() || line.words.length === 0) return;
      events.push({
        id: `ev-${ind.trackIndex}-${idx}-${line.id}`,
        trackIndex: ind.trackIndex,
        track: ind.track,
        line,
        pairedChildren: [],
        slotIndex: 1,
        displayStartSec: line.startSec,
        displayEndSec: line.endSec,
      });
    });
  }

  events.sort((a, b) => a.line.startSec - b.line.startSec || a.trackIndex - b.trackIndex);

  const hasOverlap = events.some((ev, i) => {
    for (let j = i + 1; j < events.length; j++) {
      const other = events[j];
      if (other.line.startSec >= ev.line.endSec - 0.02) break;
      if (other.trackIndex !== ev.trackIndex) return true;
    }
    return false;
  });

  const effectiveSlots = hasOverlap ? 2 : slotCapacity;

  const slotBusyUntil = [0, 0];
  let rollingSlot = 0;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    let overlapsOther = false;
    for (let j = i - 1; j >= 0; j--) {
      const other = events[j];
      if (other.line.endSec + 0.1 <= ev.line.startSec) break;
      if (other.trackIndex !== ev.trackIndex) {
        overlapsOther = true;
        break;
      }
    }
    if (!overlapsOther) {
      for (let j = i + 1; j < events.length; j++) {
        const other = events[j];
        if (other.line.startSec >= ev.line.endSec + 0.1) break;
        if (other.trackIndex !== ev.trackIndex) {
          overlapsOther = true;
          break;
        }
      }
    }

    if (effectiveSlots === 1) {
      ev.slotIndex = 0;
    } else if (overlapsOther) {
      if (ev.trackIndex === primaryIdx) {
        ev.slotIndex = 0;
      } else if (slotBusyUntil[1] <= ev.line.startSec + 0.05) {
        ev.slotIndex = 1;
      } else if (slotBusyUntil[0] <= ev.line.startSec + 0.05) {
        ev.slotIndex = 0;
      } else {
        ev.slotIndex = slotBusyUntil[1] <= slotBusyUntil[0] ? 1 : 0;
      }
    } else {
      const candidate = rollingSlot % effectiveSlots;
      const alt = (candidate + 1) % effectiveSlots;
      ev.slotIndex =
        slotBusyUntil[candidate] <= ev.line.startSec - 0.15 ||
        slotBusyUntil[candidate] <= slotBusyUntil[alt]
          ? candidate
          : alt;
      rollingSlot = ev.slotIndex + 1;
    }
    slotBusyUntil[ev.slotIndex] = Math.max(slotBusyUntil[ev.slotIndex], ev.line.endSec);
  }

  const allActiveLines = events.map((e) => e.line);
  const unionLayout = buildUnionTimelineLayout(allActiveLines, durationSec, title, artist);
  const breakWindows = unionLayout.breakScheduled.filter((b) => b.isBreak);

  for (let slot = 0; slot < effectiveSlots; slot++) {
    const slotEvents = events.filter((e) => e.slotIndex === slot);
    for (let k = 0; k < slotEvents.length; k++) {
      const cur = slotEvents[k];
      const prev = k > 0 ? slotEvents[k - 1] : null;
      const next = k < slotEvents.length - 1 ? slotEvents[k + 1] : null;

      const prevEnd = prev ? prev.displayEndSec : 0;
      const idealStart = Math.max(prevEnd + 0.08, cur.line.startSec - INCOMING_LEAD_IN_SEC);
      cur.displayStartSec = Number(Math.min(cur.line.startSec, idealStart).toFixed(3));

      const nextStart = next ? next.line.startSec : Math.max(durationSec, cur.line.endSec + 2.5);
      const nextBanner = breakWindows.find((b) => b.displayStartSec > cur.line.endSec);
      const gapToNext = nextStart - cur.line.endSec;
      const hold =
        !next && !nextBanner && gapToNext >= FINAL_LYRIC_POST_HOLD_SEC + 0.8
          ? FINAL_LYRIC_POST_HOLD_SEC
          : gapToNext >= BREAK_GAP_THRESHOLD_SEC
            ? 2.0
            : gapToNext >= INCOMING_LEAD_IN_SEC + 0.5
              ? Math.min(1.8, gapToNext - INCOMING_LEAD_IN_SEC - 0.12)
              : Math.max(0.06, Math.min(0.55, gapToNext * 0.45));
      let capEnd = nextStart - 0.08;
      if (nextBanner) {
        capEnd = Math.min(capEnd, nextBanner.displayStartSec - 0.15);
      }
      cur.displayEndSec = Number(Math.min(capEnd, cur.line.endSec + hold).toFixed(3));
      if (cur.displayEndSec <= cur.line.endSec) {
        cur.displayEndSec = Number((cur.line.endSec + 0.05).toFixed(3));
      }
    }
  }

  const scheduledLines: ScheduledKaraokeLine[] = [...unionLayout.breakScheduled];

  for (const ev of events) {
    const bundleEntries = [
      { trackIndex: ev.trackIndex, track: ev.track, line: ev.line },
      ...ev.pairedChildren,
    ].sort((a, b) => a.trackIndex - b.trackIndex);
    const subRowCount = bundleEntries.length;
    const subRowScales = bundleEntries.map((b) => b.track.style.fontScale);

    bundleEntries.forEach((b, subIdx) => {
      scheduledLines.push({
        id: `${ev.id}-t${b.trackIndex}`,
        line: b.line,
        slotIndex: ev.slotIndex,
        actualCount: effectiveSlots,
        totalSlots: effectiveSlots,
        displayStartSec: ev.displayStartSec,
        displayEndSec: ev.displayEndSec,
        fadeInSec: DEFAULT_FADE_IN_SEC,
        fadeOutSec: DEFAULT_FADE_OUT_SEC,
        trackId: b.track.id,
        trackIndex: b.trackIndex,
        layoutMode: multiTrackLayout,
        sectionIndex: trackIndexToSectionIdx.get(b.trackIndex) ?? 0,
        sectionCount,
        sectionScales,
        subRowIndex: subIdx,
        subRowCount,
        subRowScales,
        activeColor: b.track.style.activeColor,
        fontScale: b.track.style.fontScale,
        highlightMode: b.track.style.highlightMode,
        fontFamily: normalizeKaraokeFont(b.track.style.fontFamily),
      });
    });
  }

  scheduledLines.sort((a, b) => a.displayStartSec - b.displayStartSec || a.slotIndex - b.slotIndex);

  return {
    groups: unionLayout.groups,
    scheduledLines,
    introCard: unionLayout.introCard,
    outroCard: unionLayout.outroCard,
  };
}

export interface BackgroundOpacityRamp {
  startSec: number;
  endSec: number;
  fromOpacity: number;
  toOpacity: number;
}

const BG_LYRIC_OPACITY = 0.4;
const BG_FULL_OPACITY = 1.0;
const BG_RAMP_DOWN_BEFORE_LYRICS_SEC = 5.0;
const BG_RAMP_UP_BEFORE_END_SEC = 2.0;
const BG_RAMP_UP_AFTER_END_SEC = 3.0;
const BG_OUTRO_FADEOUT_SEC = 3.0;

/**
 * Builds the chronological opacity transition ramps for the optional background image:
 * - Starts at 100% (1.0) in Intro (no fade-in).
 * - 5s before first lyrics group starts sweeping -> transitions linearly to 40% (0.40), hitting exact 0.40 at firstLyricStart.
 * - For each long break (gap >= 8.0s):
 *   - 2s before last word finishes sweeping (`cur.endSec - 2.0`) -> transitions to 100% (1.0) at 3s after last word (`cur.endSec + 3.0`).
 *   - 5s before next lyrics group starts sweeping (`next.startSec - 5.0`) -> transitions back to 40% (0.40) at `next.startSec`.
 * - For Outro:
 *   - 2s before final word finishes sweeping (`last.endSec - 2.0`) -> transitions to 100% (1.0) at 3s after last word (`last.endSec + 3.0`).
 *   - Right after Outro Title/Artist card fades out (`outroCard.endSec`), fades out over 3s (`1.0 -> 0.0`).
 */
export function buildBackgroundOpacityRamps(
  timeline: KaraokePresentationTimeline,
  durationSec: number
): BackgroundOpacityRamp[] {
  const lyricGroups = timeline.groups.filter((g) => !g.isBreak);
  if (lyricGroups.length === 0) return [];

  const ramps: BackgroundOpacityRamp[] = [];

  // 1. Intro -> First Lyrics Group (100% -> 30%)
  const firstGroup = lyricGroups[0];
  const firstStart = Math.max(0, firstGroup.startSec);
  const introRampStart = Math.max(0, firstStart - BG_RAMP_DOWN_BEFORE_LYRICS_SEC);
  ramps.push({
    startSec: Number(introRampStart.toFixed(3)),
    endSec: Number(firstStart.toFixed(3)),
    fromOpacity: BG_FULL_OPACITY,
    toOpacity: BG_LYRIC_OPACITY,
  });

  // 2. Long Breaks between consecutive lyric groups (30% -> 100% -> 30%)
  for (let i = 0; i < lyricGroups.length - 1; i++) {
    const cur = lyricGroups[i];
    const next = lyricGroups[i + 1];
    const rawGap = next.startSec - cur.endSec;
    if (rawGap >= BREAK_GAP_THRESHOLD_SEC) {
      const upStart = Math.max(cur.startSec, cur.endSec - BG_RAMP_UP_BEFORE_END_SEC);
      const upEnd = cur.endSec + BG_RAMP_UP_AFTER_END_SEC;
      const downStart = Math.max(upEnd, next.startSec - BG_RAMP_DOWN_BEFORE_LYRICS_SEC);
      const downEnd = next.startSec;

      ramps.push({
        startSec: Number(upStart.toFixed(3)),
        endSec: Number(upEnd.toFixed(3)),
        fromOpacity: BG_LYRIC_OPACITY,
        toOpacity: BG_FULL_OPACITY,
      });
      ramps.push({
        startSec: Number(downStart.toFixed(3)),
        endSec: Number(downEnd.toFixed(3)),
        fromOpacity: BG_FULL_OPACITY,
        toOpacity: BG_LYRIC_OPACITY,
      });
    }
  }

  // 3. Outro (30% -> 100%, then 3s fade-out 100% -> 0% right after Outro Title/Artist fades)
  const lastGroup = lyricGroups[lyricGroups.length - 1];
  const outroUpStart = Math.max(lastGroup.startSec, lastGroup.endSec - BG_RAMP_UP_BEFORE_END_SEC);
  const outroUpEnd = lastGroup.endSec + BG_RAMP_UP_AFTER_END_SEC;
  ramps.push({
    startSec: Number(outroUpStart.toFixed(3)),
    endSec: Number(outroUpEnd.toFixed(3)),
    fromOpacity: BG_LYRIC_OPACITY,
    toOpacity: BG_FULL_OPACITY,
  });

  const fadeOutStart = timeline.outroCard
    ? Math.max(outroUpEnd, timeline.outroCard.endSec)
    : Math.max(outroUpEnd, durationSec - BG_OUTRO_FADEOUT_SEC);
  const fadeOutEnd = fadeOutStart + BG_OUTRO_FADEOUT_SEC;

  ramps.push({
    startSec: Number(fadeOutStart.toFixed(3)),
    endSec: Number(fadeOutEnd.toFixed(3)),
    fromOpacity: BG_FULL_OPACITY,
    toOpacity: 0.0,
  });

  return ramps;
}

const cachedBgRamps = new WeakMap<
  KaraokePresentationTimeline,
  { durationSec: number; ramps: BackgroundOpacityRamp[] }
>();

export function computeBackgroundImageOpacity(
  currentTimeSec: number,
  timeline: KaraokePresentationTimeline,
  durationSec: number
): number {
  let cached = cachedBgRamps.get(timeline);
  if (!cached || Math.abs(cached.durationSec - durationSec) > 0.01) {
    cached = {
      durationSec,
      ramps: buildBackgroundOpacityRamps(timeline, durationSec),
    };
    cachedBgRamps.set(timeline, cached);
  }
  const ramps = cached.ramps;
  if (ramps.length === 0) return BG_FULL_OPACITY;

  const t = Math.max(0, currentTimeSec);
  if (t < ramps[0].startSec) {
    return ramps[0].fromOpacity;
  }

  for (const r of ramps) {
    if (t < r.startSec) {
      return r.fromOpacity;
    }
    if (t >= r.startSec && t <= r.endSec) {
      if (r.endSec <= r.startSec) return r.toOpacity;
      const progress = (t - r.startSec) / (r.endSec - r.startSec);
      const val = r.fromOpacity + progress * (r.toOpacity - r.fromOpacity);
      return Number(Math.max(0, Math.min(1, val)).toFixed(4));
    }
  }

  return ramps[ramps.length - 1].toOpacity;
}

/**
 * Generates an ASS v4.00+ karaoke script matching the interactive Options preview stage
 * (aspect ratio, 4-corner bounding box position & line spacing, font size, outline, bold, and \kf sweeps).
 */
export function generateAssSubtitle(params: {
  title: string;
  artist: string;
  lines: AlignedLyricLine[];
  tracks?: PresentationTrackInput[];
  options: KaraokeVisualOptions;
  durationSec: number;
  quality?: '720p' | '1080p';
  hasBackgroundImage?: boolean;
}): string {
  const {
    title,
    artist,
    lines,
    tracks,
    options,
    durationSec,
    quality = '1080p',
    hasBackgroundImage = false,
  } = params;
  const { width: playResX, height: playResY } = getResolutionDimensions(options.aspectRatio, quality);
  const scaleFactor = playResY / 1080;

  // UI textSize 32 corresponds to ~68px at 1080p
  const fontSizePx = Math.round(options.textSize * 2.12 * scaleFactor);
  const outlinePx = options.outline ? Number((Math.max(2.5, fontSizePx * 0.075)).toFixed(1)) : 0;
  const boldFlag = options.bold ? -1 : 0;

  const primaryAss = hexToAssColor(options.activeColor, '00');
  const secondaryAss = hexToAssColor(options.unsungColor, '00');
  const outlineAss = hexToAssColor(options.outlineColor, '00');
  const backAss = hexToAssColor('#000000', '80');
  const bgSolidAss = hexToAssColor(options.bgColor, '00');

  const marginL = Math.max(20, Math.round(options.boxLeft * playResX));
  const marginR = Math.max(20, Math.round((1 - (options.boxLeft + options.boxWidth)) * playResX));

  const track0Style = tracks?.[0]?.style;
  const track0Font = normalizeKaraokeFont(track0Style?.fontFamily);
  const track0PrimaryAss = track0Style ? hexToAssColor(track0Style.activeColor, '00') : primaryAss;
  const track0SizePx = track0Style
    ? Math.max(14, Math.round(fontSizePx * track0Style.fontScale))
    : fontSizePx;
  const track0OutlinePx = options.outline
    ? Number((Math.max(2.0, track0SizePx * 0.075)).toFixed(1))
    : 0;

  const bugBrandSizePx = Math.max(20, Math.round(fontSizePx * 0.72));
  const bugClefSizePx = Math.max(18, Math.round(fontSizePx * 0.62));
  const bugOutlinePx = Math.max(1.2, Number((outlinePx * 0.4).toFixed(1)));

  const styles: string[] = [
    `Style: Karaoke,${track0Font},${track0SizePx},${track0PrimaryAss},${secondaryAss},${outlineAss},${backAss},${boldFlag},0,0,0,100,100,0,0,1,${track0OutlinePx},0,5,${marginL},${marginR},20,1`,
    `Style: Banner,${DEFAULT_KARAOKE_FONT},${fontSizePx},${primaryAss},${secondaryAss},${outlineAss},${backAss},${boldFlag},0,0,0,100,100,0,0,1,${outlinePx},0,5,${marginL},${marginR},20,1`,
    `Style: TitleCard,${DEFAULT_KARAOKE_FONT},${Math.round(fontSizePx * 1.18)},${secondaryAss},${secondaryAss},${outlineAss},${backAss},-1,0,0,0,100,100,0,0,1,${outlinePx},0,5,60,60,20,1`,
    `Style: ArtistCard,${DEFAULT_KARAOKE_FONT},${Math.round(fontSizePx * 0.78)},${primaryAss},${primaryAss},${outlineAss},${backAss},${boldFlag},0,0,0,100,100,0,0,1,${Math.max(0, Number((outlinePx * 0.8).toFixed(1)))},0,5,60,60,20,1`,
    `Style: IntroStaff,Helvetica Neue,20,&H1CFFF6EB,&H1CFFF6EB,${hexToAssColor(options.outlineColor, '40')},&H80000000,0,0,0,0,100,100,0,0,1,1.8,0,7,0,0,0,1`,
    `Style: IntroClef,Apple Symbols,${Math.round(fontSizePx * 1.85)},&H08FFF9F2,&H08FFF9F2,${hexToAssColor(options.outlineColor, '38')},&H80000000,0,0,0,0,100,100,0,0,1,${Math.max(1.8, Number((outlinePx * 0.55).toFixed(1)))},0,5,40,40,20,1`,
    `Style: IntroBrand,Snell Roundhand,${Math.round(fontSizePx * 2.15)},&H08FFF9F2,&H08FFF9F2,${hexToAssColor(options.outlineColor, '38')},&H80000000,-1,0,0,0,100,100,1.5,0,1,${Math.max(2.0, Number((outlinePx * 0.65).toFixed(1)))},0,5,40,40,20,1`,
    `Style: BroadcastBug,Snell Roundhand,${bugBrandSizePx},&H38FFFFFF,&H38FFFFFF,${hexToAssColor(options.outlineColor, '48')},&H90000000,-1,0,0,0,100,100,1.0,0,1,${bugOutlinePx},1,9,40,40,20,1`,
    `Style: CreditWatermark,Helvetica Neue,${Math.max(18, Math.round(fontSizePx * 0.56))},&H80FFFFFF,&H80FFFFFF,&HC0000000,&HC0000000,0,0,0,0,100,100,0,0,1,1.0,1,5,40,40,20,1`,
  ];

  if (tracks && tracks.length > 1) {
    for (let tIdx = 1; tIdx < tracks.length; tIdx++) {
      const tr = tracks[tIdx];
      const trFont = normalizeKaraokeFont(tr.style.fontFamily);
      const trPrimary = hexToAssColor(tr.style.activeColor, '00');
      const trSizePx = Math.max(14, Math.round(fontSizePx * tr.style.fontScale));
      const trOutlinePx = options.outline
        ? Number((Math.max(1.8, trSizePx * 0.075)).toFixed(1))
        : 0;
      styles.push(
        `Style: Karaoke${tIdx},${trFont},${trSizePx},${trPrimary},${secondaryAss},${outlineAss},${backAss},${boldFlag},0,0,0,100,100,0,0,1,${trOutlinePx},0,5,${marginL},${marginR},20,1`
      );
    }
  }

  if (hasBackgroundImage) {
    styles.push(
      `Style: BgDimmer,Helvetica Neue,20,${bgSolidAss},${bgSolidAss},${bgSolidAss},${bgSolidAss},0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`
    );
  }

  const safeInfoTitle = (title || 'Untitled Karaoke').replace(/[\r\n]+/g, ' ').trim();
  const out: string[] = [
    '[Script Info]',
    `Title: ${safeInfoTitle}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const timeline =
    tracks && tracks.length > 1
      ? buildMultiTrackPresentationTimeline({
          tracks,
          durationSec,
          linesPerFrame: options.linesPerFrame,
          multiTrackLayout: options.multiTrackLayout ?? 'sections',
          title,
          artist,
        })
      : buildKaraokePresentationTimeline({
          lines,
          durationSec,
          linesPerFrame: options.linesPerFrame,
          title,
          artist,
        });

  const fgLayer = hasBackgroundImage ? 1 : 0;

  // 0. Background Dimmer Layer (Layer 0) when a background image is active
  if (hasBackgroundImage) {
    const ramps = buildBackgroundOpacityRamps(timeline, durationSec);
    const lastRampEnd = ramps.length > 0 ? ramps[ramps.length - 1].endSec : durationSec;
    const totalSpanSec = Math.max(durationSec + 5.0, lastRampEnd + 2.0);
    const initOpacity =
      ramps.length > 0 && ramps[0].startSec <= 0 && ramps[0].endSec <= 0
        ? ramps[0].toOpacity
        : (ramps[0]?.fromOpacity ?? 1.0);
    const toAssAlphaHex = (imgOpacity: number) =>
      Math.round(Math.max(0, Math.min(1, imgOpacity)) * 255)
        .toString(16)
        .toUpperCase()
        .padStart(2, '0');

    const tOverrides = ramps
      .filter((r) => r.endSec > r.startSec)
      .map((r) => {
        const t1 = Math.round(r.startSec * 1000);
        const t2 = Math.round(r.endSec * 1000);
        return `${BS}t(${t1},${t2},${BS}1a&H${toAssAlphaHex(r.toOpacity)}&)`;
      })
      .join('');

    const rectPath = `m -2 -2 l ${playResX + 2} -2 l ${playResX + 2} ${playResY + 2} l -2 ${playResY + 2}`;
    out.push(
      `Dialogue: 0,0:00:00.00,${formatAssTimestamp(totalSpanSec)},BgDimmer,,0,0,0,,{${BS}an7${BS}pos(0,0)${BS}1a&H${toAssAlphaHex(initOpacity)}&${tOverrides}${BS}p1}${rectPath}{${BS}p0}`
    );
  }

  const centerX = Math.round(playResX * 0.5);

  const emitTitleArtistCard = (card: TitleCardWindow, isIntro: boolean) => {
    const fi = Math.round(card.fadeInSec * 1000);
    const fo = Math.round(card.fadeOutSec * 1000);
    const titleY = Math.round(playResY * (isIntro ? 0.41 : 0.44));
    const artistY = Math.round(playResY * (isIntro ? 0.52 : 0.56));
    const titleGlowBord = Math.max(4, Number((outlinePx + fontSizePx * 0.1).toFixed(1)));
    const artistGlowBord = Math.max(3, Number((outlinePx * 0.8 + fontSizePx * 0.08).toFixed(1)));
    if (title.trim()) {
      const safeTitle = escapeAssText(title.trim());
      out.push(
        `Dialogue: ${fgLayer},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},TitleCard,,0,0,0,,{${BS}an5${BS}pos(${centerX},${titleY})${BS}bord${titleGlowBord}${BS}blur5${BS}3a&H55&${BS}fad(${fi},${fo})}${safeTitle}`
      );
      out.push(
        `Dialogue: ${fgLayer + 1},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},TitleCard,,0,0,0,,{${BS}an5${BS}pos(${centerX},${titleY})${BS}fad(${fi},${fo})}${safeTitle}`
      );
    }
    if (artist.trim()) {
      const safeArtist = escapeAssText(artist.trim());
      out.push(
        `Dialogue: ${fgLayer},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},ArtistCard,,0,0,0,,{${BS}an5${BS}pos(${centerX},${artistY})${BS}bord${artistGlowBord}${BS}blur5${BS}3a&H55&${BS}fad(${fi},${fo})}${safeArtist}`
      );
      out.push(
        `Dialogue: ${fgLayer + 1},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},ArtistCard,,0,0,0,,{${BS}an5${BS}pos(${centerX},${artistY})${BS}fad(${fi},${fo})}${safeArtist}`
      );
    }

    if (isIntro) {
      // 5-Line Musical Staff (Pentagram) + Treble Clef + Glowing Script "KaraoCraft" Banner
      const staffLeft = Math.round(playResX * 0.12);
      const staffRight = Math.round(playResX * 0.88);
      const staffCenterY = Math.round(playResY * 0.72);
      const staffTotalH = Math.round(fontSizePx * 2.15);
      const staffStep = Math.max(12, Math.round(staffTotalH / 4));
      const lineHalfH = Math.max(2, Math.round(fontSizePx * 0.042));
      const staffShapes: string[] = [];
      for (let s = -2; s <= 2; s++) {
        const sy = staffCenterY + s * staffStep;
        staffShapes.push(
          `m ${staffLeft} ${sy - lineHalfH} l ${staffRight} ${sy - lineHalfH} l ${staffRight} ${sy + lineHalfH} l ${staffLeft} ${sy + lineHalfH}`
        );
      }
      out.push(
        `Dialogue: ${fgLayer},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},IntroStaff,,0,0,0,,{${BS}an7${BS}pos(0,0)${BS}blur2.2${BS}fad(${fi},${fo})${BS}p1}${staffShapes.join(' ')}{${BS}p0}`
      );

      const clefOffset = Math.round(fontSizePx * 4.1);
      const clefX = Math.max(staffLeft + 24, centerX - clefOffset);
      const brandX = Math.round(centerX + fontSizePx * 0.45);
      const brandY = staffCenterY + Math.round(playResY * 0.005);
      const glowBorder = Math.max(5, Math.round(fontSizePx * 0.14));

      // Soft outer glow halo layer (cached static glyph in libass -> zero performance cost)
      out.push(
        `Dialogue: ${fgLayer + 1},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},IntroClef,,0,0,0,,{${BS}an5${BS}pos(${clefX},${staffCenterY})${BS}bord${glowBorder}${BS}blur6${BS}3c${hexToAssColor(options.activeColor, '')}&${BS}3a&H45&${BS}fad(${fi},${fo})}𝄞`
      );
      out.push(
        `Dialogue: ${fgLayer + 1},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},IntroBrand,,0,0,0,,{${BS}an5${BS}pos(${brandX},${brandY})${BS}bord${glowBorder}${BS}blur6${BS}3c${hexToAssColor(options.activeColor, '')}&${BS}3a&H45&${BS}fad(${fi},${fo})}KaraoCraft`
      );

      // Crisp foreground core layer
      out.push(
        `Dialogue: ${fgLayer + 2},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},IntroClef,,0,0,0,,{${BS}an5${BS}pos(${clefX},${staffCenterY})${BS}blur1.2${BS}fad(${fi},${fo})}𝄞`
      );
      out.push(
        `Dialogue: ${fgLayer + 2},${formatAssTimestamp(card.startSec)},${formatAssTimestamp(card.endSec)},IntroBrand,,0,0,0,,{${BS}an5${BS}pos(${brandX},${brandY})${BS}blur1.2${BS}fad(${fi},${fo})}KaraoCraft`
      );
    }
  };

  // 1. Intro Title & Artist Card
  if (timeline.introCard) {
    emitTitleArtistCard(timeline.introCard, true);
  }

  // 2. Scheduled Karaoke Lines (including Rolling Slot Lookahead & --- Break --- banners)
  const boxCenterX = Math.round((options.boxLeft + options.boxWidth * 0.5) * playResX);
  const boxTopPx = options.boxTop * playResY;
  const boxHeightPx = options.boxHeight * playResY;

  const bugRestX = Math.round(playResX * 0.96);
  const bugStartX = Math.round(bugRestX - playResX * (BROADCAST_BUG_SLIDE_DISTANCE_PCT / 100));
  const bugExitX = Math.round(bugRestX + playResX * (BROADCAST_BUG_SLIDE_DISTANCE_PCT / 100));
  const bugY = Math.round(playResY * 0.055);

  for (const item of timeline.scheduledLines) {
    const topPct = computeScheduledLineTopPercent(item);
    const lineY = Math.round(boxTopPx + (topPct / 100) * boxHeightPx);
    const fadeInMs = Math.round(item.fadeInSec * 1000);
    const fadeOutMs = Math.round(item.fadeOutSec * 1000);
    const styleName = item.isBreak
      ? 'Banner'
      : item.trackIndex && item.trackIndex > 0
        ? `Karaoke${item.trackIndex}`
        : 'Karaoke';
    const mode = item.highlightMode ?? 'sweep';

    const chunks: string[] = [
      `{${BS}an5${BS}pos(${boxCenterX},${lineY})${BS}fad(${fadeInMs},${fadeOutMs})}`,
    ];

    if (mode === 'static' && !item.isBreak) {
      const joined = item.line.words
        .map(
          (w, wIdx) =>
            `${escapeAssText(w.text)}${wIdx < item.line.words.length - 1 && w.spaceAfter !== false ? ' ' : ''}`
        )
        .join('');
      chunks.push(`{${BS}1c${hexToAssColor(options.unsungColor, '')}&}${joined}`);
    } else if (mode === 'line' && !item.isBreak) {
      const leadSec = Math.max(0, item.line.startSec - item.displayStartSec);
      const leadCs = Math.max(0, Math.round(leadSec * 100));
      const joined = item.line.words
        .map(
          (w, wIdx) =>
            `${escapeAssText(w.text)}${wIdx < item.line.words.length - 1 && w.spaceAfter !== false ? ' ' : ''}`
        )
        .join('');
      if (leadCs > 0) {
        chunks.push(`{${BS}k${leadCs}}`);
      }
      chunks.push(`{${BS}k1}${joined}`);
    } else {
      let emittedCs = 0;
      item.line.words.forEach((word, wIdx) => {
        const targetStartCs = Math.max(
          emittedCs,
          Math.round((word.startSec - item.displayStartSec) * 100)
        );
        const gapCs = targetStartCs - emittedCs;
        if (gapCs > 0) {
          chunks.push(`{${BS}k${gapCs}}`);
          emittedCs += gapCs;
        }
        const targetEndCs = Math.max(
          emittedCs + 1,
          Math.round((word.endSec - item.displayStartSec) * 100)
        );
        const durCs = targetEndCs - emittedCs;
        const suffix =
          wIdx < item.line.words.length - 1 && word.spaceAfter !== false ? ' ' : '';
        chunks.push(`{${BS}kf${durCs}}${escapeAssText(word.text)}${suffix}`);
        emittedCs += durCs;
      });
    }

    out.push(
      `Dialogue: ${fgLayer},${formatAssTimestamp(item.displayStartSec)},${formatAssTimestamp(item.displayEndSec)},${styleName},,${marginL},${marginR},0,,${chunks.join('')}`
    );

    if (item.isBreak) {
      const { slideInSec, slideOutSec, fadeInSec, fadeOutSec } = getBroadcastBugTimings(
        item.displayStartSec,
        item.displayEndSec
      );
      const slideInMs = Math.round(slideInSec * 1000);
      const slideOutMs = Math.round(slideOutSec * 1000);
      const fadeInMs = Math.round(fadeInSec * 1000);
      const fadeOutMs = Math.round(fadeOutSec * 1000);
      const exitStartSec = Number((item.displayEndSec - slideOutSec).toFixed(3));
      const exitStartTs = formatAssTimestamp(exitStartSec);
      const bugText = `{${BS}fnApple Symbols${BS}fs${bugClefSizePx}}𝄞 {${BS}fnSnell Roundhand${BS}fs${bugBrandSizePx}}KaraoCraft`;

      out.push(
        `Dialogue: ${fgLayer + 1},${formatAssTimestamp(item.displayStartSec)},${exitStartTs},BroadcastBug,,0,0,0,,{${BS}an9${BS}move(${bugStartX},${bugY},${bugRestX},${bugY},0,${slideInMs})${BS}fad(${fadeInMs},0)${BS}blur0.8}${bugText}`
      );
      out.push(
        `Dialogue: ${fgLayer + 1},${exitStartTs},${formatAssTimestamp(item.displayEndSec)},BroadcastBug,,0,0,0,,{${BS}an9${BS}move(${bugRestX},${bugY},${bugExitX},${bugY},0,${slideOutMs})${BS}fad(0,${fadeOutMs})${BS}blur0.8}${bugText}`
      );
    }
  }

  // 3. Outro Title & Artist Card + Subtle Bottom Credit Watermark (5s before Outro fade-out, 2s in / 2s out at 50% opacity)
  if (timeline.outroCard) {
    emitTitleArtistCard(timeline.outroCard, false);
    const wStart = Number(
      Math.max(timeline.outroCard.startSec, timeline.outroCard.endSec - OUTRO_WATERMARK_LEAD_SEC).toFixed(3)
    );
    const wEnd = timeline.outroCard.endSec;
    if (wEnd > wStart + 0.4) {
      const wSpan = wEnd - wStart;
      const wFadeMs = Math.round(Math.min(OUTRO_WATERMARK_FADE_SEC, wSpan * 0.45) * 1000);
      const creditY = Math.round(playResY * 0.92);
      out.push(
        `Dialogue: ${fgLayer},${formatAssTimestamp(wStart)},${formatAssTimestamp(wEnd)},CreditWatermark,,0,0,0,,{${BS}an5${BS}pos(${centerX},${creditY})${BS}fad(${wFadeMs},${wFadeMs})}${OUTRO_WATERMARK_TEXT}`
      );
    }
  }

  return out.join(LF) + LF;
}

function escapeAssText(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .split(BS)
    .join('＼')
    .split('{')
    .join('(')
    .split('}')
    .join(')');
}

function sanitizeLrcText(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\[\]<>]/g, (ch) => (ch === '[' || ch === '<' ? '(' : ')'));
}

function formatLrcLine(line: AlignedLyricLine): string {
  const lineTag = `[${formatLrcTimestamp(line.startSec)}]`;
  const wordTags = line.words
    .map((w, wIdx) => {
      const space = wIdx < line.words.length - 1 && w.spaceAfter !== false ? ' ' : '';
      return `<${formatLrcTimestamp(w.startSec)}>${sanitizeLrcText(w.text)}${space}`;
    })
    .join('');
  const lastWordEnd =
    line.words.length > 0 ? line.words[line.words.length - 1].endSec : line.endSec;
  const endTag = `<${formatLrcTimestamp(Math.max(line.startSec, lastWordEnd))}>`;
  return `${lineTag}${wordTags}${endTag}`;
}

/**
 * Generates Enhanced LRC (.lrc) with both line and word-level <mm:ss.xx> karaoke tags.
 */
export function generateEnhancedLrc(params: {
  title: string;
  artist: string;
  lines: AlignedLyricLine[];
  tracks?: PresentationTrackInput[];
}): string {
  const { title, artist, lines, tracks } = params;
  const safeTitle = sanitizeLrcText(title || 'Untitled');
  const safeArtist = sanitizeLrcText(artist || 'Unknown Artist');
  const out: string[] = [
    `[ti:${safeTitle}]`,
    `[ar:${safeArtist}]`,
    '[by:KaraoCraft]',
    '',
  ];

  const hasMulti =
    tracks &&
    tracks.length > 1 &&
    tracks.slice(1).some((t) => t.lines.some((l) => l.text.trim().length > 0 && l.words.length > 0));

  if (hasMulti && tracks) {
    const entries: { trackIndex: number; line: AlignedLyricLine }[] = [];
    tracks.forEach((tr, tIdx) => {
      tr.lines.forEach((ln) => {
        if (ln.text.trim() && ln.words.length > 0) {
          entries.push({ trackIndex: tIdx, line: ln });
        }
      });
    });
    entries.sort((a, b) => a.line.startSec - b.line.startSec || a.trackIndex - b.trackIndex);

    let lastGroupStartSec = -Infinity;
    for (const { line } of entries) {
      if (
        line.stanzaBreakBefore &&
        Math.abs(line.startSec - lastGroupStartSec) > 0.05 &&
        out[out.length - 1] !== ''
      ) {
        out.push('');
      }
      out.push(formatLrcLine(line));
      lastGroupStartSec = line.startSec;
    }
    return out.join(LF) + LF;
  }

  for (const line of lines) {
    if (!line.text.trim() || line.words.length === 0) continue;
    if (line.stanzaBreakBefore && out[out.length - 1] !== '') {
      out.push('');
    }
    out.push(formatLrcLine(line));
  }

  return out.join(LF) + LF;
}

export function triggerBrowserDownload(filename: string, content: string | Blob, mimeType = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface SerializedLyricsTrack {
  id: string;
  name: string;
  isPrimary?: boolean;
  timingMode: TrackTimingMode;
  rawLyrics: string;
  vocalFileName?: string;
  vocalFilePath?: string;
  style?: Partial<TrackVisualStyle>;
  lines: AlignedLyricLine[];
}

export interface KaraoCraftProjectData {
  app?: string;
  version: number;
  savedAt?: string;
  title?: string;
  artist?: string;
  rawLyrics: string;
  vocalFileName?: string;
  vocalFilePath?: string;
  instrumentalFileName?: string;
  instrumentalFilePath?: string;
  backingVocalFileName?: string;
  backingVocalFilePath?: string;
  instrumentalGainDb?: number;
  backingVocalGainDb?: number;
  melodyGuideStyle?: 'none' | 'flute' | 'synth';
  melodyGuideFileName?: string;
  melodyGuideFilePath?: string;
  melodyGuideGainDb?: number;
  bgImageFileName?: string;
  bgImageFilePath?: string;
  lyricsOffsetSec?: number;
  duration?: number;
  options?: Partial<KaraokeVisualOptions>;
  lines: AlignedLyricLine[];
  tracks?: SerializedLyricsTrack[];
}

function validateLineArray(arr: unknown[], allowEmpty = false) {
  if (!allowEmpty && arr.length === 0) {
    throw new Error('Invalid KaraoCraft project file: lyric lines array cannot be empty.');
  }
  for (let lIdx = 0; lIdx < arr.length; lIdx++) {
    const item = arr[lIdx];
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid KaraoCraft project file: malformed lyric line entry.');
    }
    const line = item as Record<string, unknown>;
    if (
      typeof line.text !== 'string' ||
      typeof line.startSec !== 'number' ||
      !Number.isFinite(line.startSec) ||
      typeof line.endSec !== 'number' ||
      !Number.isFinite(line.endSec) ||
      line.endSec < line.startSec ||
      !Array.isArray(line.words)
    ) {
      throw new Error('Invalid KaraoCraft project file: lyric lines are missing valid timing or word data.');
    }
    if (typeof line.id !== 'string' || !line.id) {
      line.id = `line-${lIdx}`;
    }
    if (typeof line.stanzaBreakBefore !== 'boolean') {
      line.stanzaBreakBefore = false;
    }
    if (typeof line.frameIndex !== 'number' || !Number.isFinite(line.frameIndex)) {
      line.frameIndex = 0;
    }
    for (let wIdx = 0; wIdx < line.words.length; wIdx++) {
      const wRaw = line.words[wIdx];
      if (!wRaw || typeof wRaw !== 'object') {
        throw new Error('Invalid KaraoCraft project file: malformed word entry inside lyric line.');
      }
      const w = wRaw as Record<string, unknown>;
      if (
        typeof w.text !== 'string' ||
        typeof w.startSec !== 'number' ||
        !Number.isFinite(w.startSec) ||
        typeof w.endSec !== 'number' ||
        !Number.isFinite(w.endSec) ||
        w.endSec < w.startSec
      ) {
        throw new Error('Invalid KaraoCraft project file: word segment has invalid timing or text.');
      }
      if (typeof w.id !== 'string' || !w.id) {
        w.id = `word-${lIdx}-${wIdx}`;
      }
    }
  }
}

function sanitizeProjectOptions(rawOpts: Record<string, unknown>): Partial<KaraokeVisualOptions> {
  const safe: Partial<KaraokeVisualOptions> = {};
  if (rawOpts.aspectRatio === '4:3' || rawOpts.aspectRatio === '16:9') {
    safe.aspectRatio = rawOpts.aspectRatio;
  }
  if (typeof rawOpts.bgColor === 'string') safe.bgColor = rawOpts.bgColor;
  if (typeof rawOpts.activeColor === 'string') safe.activeColor = rawOpts.activeColor;
  if (typeof rawOpts.unsungColor === 'string') safe.unsungColor = rawOpts.unsungColor;
  if (typeof rawOpts.outlineColor === 'string') safe.outlineColor = rawOpts.outlineColor;
  if (typeof rawOpts.textSize === 'number' && Number.isFinite(rawOpts.textSize)) {
    safe.textSize = Math.max(16, Math.min(64, Math.round(rawOpts.textSize)));
  }
  if (typeof rawOpts.bold === 'boolean') safe.bold = rawOpts.bold;
  if (typeof rawOpts.outline === 'boolean') safe.outline = rawOpts.outline;
  if (typeof rawOpts.hCenter === 'boolean') safe.hCenter = rawOpts.hCenter;
  if (typeof rawOpts.vCenter === 'boolean') safe.vCenter = rawOpts.vCenter;
  if (typeof rawOpts.linesPerFrame === 'number' && Number.isFinite(rawOpts.linesPerFrame)) {
    safe.linesPerFrame = Math.max(1, Math.min(8, Math.round(rawOpts.linesPerFrame)));
  }
  if (rawOpts.multiTrackLayout === 'sections' || rawOpts.multiTrackLayout === 'grouped') {
    safe.multiTrackLayout = rawOpts.multiTrackLayout;
  }
  if (typeof rawOpts.boxLeft === 'number' && Number.isFinite(rawOpts.boxLeft)) {
    safe.boxLeft = Math.max(0.02, Math.min(0.95, rawOpts.boxLeft));
  }
  if (typeof rawOpts.boxTop === 'number' && Number.isFinite(rawOpts.boxTop)) {
    safe.boxTop = Math.max(0.02, Math.min(0.95, rawOpts.boxTop));
  }
  if (typeof rawOpts.boxWidth === 'number' && Number.isFinite(rawOpts.boxWidth)) {
    safe.boxWidth = Math.max(0.25, Math.min(0.96, rawOpts.boxWidth));
  }
  if (typeof rawOpts.boxHeight === 'number' && Number.isFinite(rawOpts.boxHeight)) {
    safe.boxHeight = Math.max(0.16, Math.min(0.92, rawOpts.boxHeight));
  }
  return safe;
}

export function parseAndValidateProjectJson(rawText: string): KaraoCraftProjectData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON file: could not parse JSON syntax.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid KaraoCraft project file: root JSON value must be an object.');
  }

  const data = parsed as Record<string, unknown>;
  const hasValidVersion = typeof data.version === 'number' && Number.isFinite(data.version) && data.version >= 1 && data.version <= 10;
  const hasValidApp = data.app === undefined || data.app === 'KaraoCraft';
  const hasRawLyrics = typeof data.rawLyrics === 'string';
  const hasLines = Array.isArray(data.lines) && data.lines.length > 0;
  const hasTracks = Array.isArray(data.tracks) && data.tracks.length > 0 && data.tracks.length <= 3;
  const hasOptions = data.options !== null && typeof data.options === 'object' && !Array.isArray(data.options);

  if (!hasValidVersion || !hasValidApp || !hasRawLyrics || (!hasLines && !hasTracks) || !hasOptions) {
    throw new Error(
      'Invalid KaraoCraft project file: this JSON file is not a valid KaraoCraft project.'
    );
  }

  if (Array.isArray(data.lines)) {
    validateLineArray(data.lines as unknown[], hasTracks);
  } else {
    data.lines = [];
  }

  if (data.tracks !== undefined) {
    if (!Array.isArray(data.tracks) || data.tracks.length === 0 || data.tracks.length > 3) {
      throw new Error('Invalid KaraoCraft project file: tracks must be an array of 1 to 3 tracks.');
    }
    let sawPrimary = false;
    for (let idx = 0; idx < data.tracks.length; idx++) {
      const tr = data.tracks[idx];
      if (!tr || typeof tr !== 'object') {
        throw new Error('Invalid KaraoCraft project file: malformed track entry.');
      }
      const track = tr as Record<string, unknown>;
      if (typeof track.rawLyrics !== 'string' || !Array.isArray(track.lines)) {
        throw new Error('Invalid KaraoCraft project file: track is missing rawLyrics or lines.');
      }
      validateLineArray(track.lines as unknown[], true);
      if (track.isPrimary === true) {
        if (sawPrimary) {
          track.isPrimary = false;
        } else {
          sawPrimary = true;
        }
      }
    }
    if (!sawPrimary) {
      (data.tracks[0] as Record<string, unknown>).isPrimary = true;
    }
    const primaryTr = (data.tracks as Record<string, unknown>[]).find((t) => t.isPrimary === true);
    if ((data.lines as unknown[]).length === 0 && primaryTr && Array.isArray(primaryTr.lines)) {
      data.lines = primaryTr.lines;
    }
  }

  data.options = sanitizeProjectOptions(data.options as Record<string, unknown>);
  return data as unknown as KaraoCraftProjectData;
}
