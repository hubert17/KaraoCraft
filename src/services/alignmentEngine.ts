export type TrackTimingMode = 'paired' | 'independent';
export type TrackHighlightMode = 'sweep' | 'line' | 'static';

export interface TrackVisualStyle {
  activeColor: string;
  fontScale: number;
  highlightMode: TrackHighlightMode;
}

export interface ParsedWordToken {
  text: string;
  spaceAfter: boolean;
}

export interface WordSegment {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  spaceAfter?: boolean;
}

export interface AlignedLyricLine {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  stanzaBreakBefore: boolean;
  frameIndex: number;
  words: WordSegment[];
}

export interface AlignedWordInput {
  word: string;
  start: number;
  end: number;
}

interface VocalIsland {
  startSec: number;
  endSec: number;
  energySum: number;
}

const VOWELS = 'aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū';

function isVowelChar(ch: string): boolean {
  return VOWELS.includes(ch.toLowerCase());
}

function isCjkOrKana(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) || // Hiragana & Katakana
    (code >= 0x3400 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xac00 && code <= 0xd7af)    // Hangul
  );
}

/**
 * Estimates spoken/sung syllable weight for English, Romaji, European, and CJK/Kana words.
 */
export function estimateWordWeight(word: string, isLineFinal = false): number {
  const trimmed = word.trim();
  if (!trimmed) return 1;

  let syllables = 0;
  let prevVowel = false;

  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    const ch = trimmed[i];
    if (isCjkOrKana(code)) {
      syllables += 1.05;
      prevVowel = false;
    } else if (isVowelChar(ch)) {
      if (!prevVowel) {
        syllables += 1;
      }
      prevVowel = true;
    } else if (ch === '-' || ch === 'ー') {
      // Long vowel / syllable separator like "se-eta" or "supi-do"
      syllables += 0.35;
      prevVowel = false;
    } else {
      prevVowel = false;
    }
  }

  const base = Math.max(1, syllables);
  // Singers typically sustain the final word of a lyric phrase slightly longer
  return isLineFinal ? base * 1.28 : base;
}

const TAB_CHAR = String.fromCharCode(9);
const LF_CHAR = String.fromCharCode(10);
const CR_CHAR = String.fromCharCode(13);

const CJK_TRAILING_PUNCT = '，。！？、；：」』）】》…—,.!?:;';

export function tokenizeLineWithSpacing(lineText: string): ParsedWordToken[] {
  const tokens: ParsedWordToken[] = [];
  // Split into whitespace-delimited chunks first so original spaces are preserved accurately
  const chunks: { text: string; hadSpaceAfter: boolean }[] = [];
  let curChunk = '';

  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (ch === ' ' || ch === TAB_CHAR) {
      if (curChunk) {
        chunks.push({ text: curChunk, hadSpaceAfter: true });
        curChunk = '';
      }
    } else {
      curChunk += ch;
    }
  }
  if (curChunk) {
    chunks.push({ text: curChunk, hadSpaceAfter: false });
  }

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const chunk = chunks[cIdx];
    const hasFollowingChunk = cIdx < chunks.length - 1;
    const chunkEndsWithSpace = hasFollowingChunk && chunk.hadSpaceAfter;
    let hasCjk = false;
    for (let i = 0; i < chunk.text.length; i++) {
      if (isCjkOrKana(chunk.text.charCodeAt(i))) {
        hasCjk = true;
        break;
      }
    }

    if (!hasCjk) {
      tokens.push({
        text: chunk.text,
        spaceAfter: chunkEndsWithSpace,
      });
      continue;
    }

    // Mixed or pure CJK/Kana chunk: split CJK/Kana characters into individual tokens
    // with spaceAfter=false, attaching trailing CJK/closing punctuation to the previous token.
    const chunkTokens: ParsedWordToken[] = [];
    let latinRun = '';

    for (let i = 0; i < chunk.text.length; i++) {
      const ch = chunk.text[i];
      const code = chunk.text.charCodeAt(i);
      if (isCjkOrKana(code)) {
        if (latinRun) {
          chunkTokens.push({ text: latinRun, spaceAfter: false });
          latinRun = '';
        }
        chunkTokens.push({ text: ch, spaceAfter: false });
      } else if (CJK_TRAILING_PUNCT.includes(ch) && chunkTokens.length > 0 && !latinRun) {
        chunkTokens[chunkTokens.length - 1].text += ch;
      } else {
        latinRun += ch;
      }
    }
    if (latinRun) {
      chunkTokens.push({ text: latinRun, spaceAfter: false });
    }
    if (chunkTokens.length > 0 && chunkEndsWithSpace) {
      chunkTokens[chunkTokens.length - 1].spaceAfter = true;
    }
    tokens.push(...chunkTokens);
  }

  if (tokens.length > 0) {
    tokens[tokens.length - 1].spaceAfter = false;
  }
  return tokens;
}

export function splitLineIntoWords(lineText: string): string[] {
  return tokenizeLineWithSpacing(lineText).map((t) => t.text);
}

export interface ParsedRawLine {
  text: string;
  words: string[];
  wordTokens: ParsedWordToken[];
  stanzaBreakBefore: boolean;
  weight: number;
}

export function parseRawLyrics(rawLyrics: string): ParsedRawLine[] {
  const normalized = rawLyrics
    .split(CR_CHAR + LF_CHAR)
    .join(LF_CHAR)
    .split(CR_CHAR)
    .join(LF_CHAR);
  const rawLines = normalized.split(LF_CHAR);

  const parsed: ParsedRawLine[] = [];
  let sawBlankSinceLast = false;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (parsed.length > 0) {
        sawBlankSinceLast = true;
      }
      continue;
    }
    const wordTokens = tokenizeLineWithSpacing(trimmed);
    const words = wordTokens.map((t) => t.text);
    if (words.length === 0) continue;

    let lineWeight = 0;
    words.forEach((w, idx) => {
      lineWeight += estimateWordWeight(w, idx === words.length - 1);
    });

    parsed.push({
      text: trimmed,
      words,
      wordTokens,
      stanzaBreakBefore: sawBlankSinceLast,
      weight: Math.max(1, lineWeight),
    });
    sawBlankSinceLast = false;
  }

  return parsed;
}

function detectVocalIslands(
  rmsEnvelope: Float32Array,
  rmsHz: number,
  durationSec: number
): VocalIsland[] {
  if (rmsEnvelope.length === 0 || durationSec <= 0) {
    return [{ startSec: 0, endSec: Math.max(1, durationSec), energySum: 1 }];
  }

  // Smooth envelope over ~60ms (3 frames at 50 Hz)
  const n = rmsEnvelope.length;
  const smooth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = rmsEnvelope[Math.max(0, i - 1)];
    const b = rmsEnvelope[i];
    const c = rmsEnvelope[Math.min(n - 1, i + 1)];
    smooth[i] = (a + 2 * b + c) * 0.25;
  }

  // Compute adaptive noise floor and vocal peak percentiles
  const sorted = Array.from(smooth).sort((x, y) => x - y);
  const p20 = sorted[Math.floor(sorted.length * 0.2)] ?? 0;
  const p85 = sorted[Math.floor(sorted.length * 0.85)] ?? 0.5;
  const threshold = Math.max(0.035, p20 + (p85 - p20) * 0.16);

  // Extract raw active segments
  const rawIslands: { startFrame: number; endFrame: number }[] = [];
  let inActive = false;
  let startF = 0;

  for (let i = 0; i < n; i++) {
    if (smooth[i] >= threshold) {
      if (!inActive) {
        inActive = true;
        startF = i;
      }
    } else if (inActive) {
      inActive = false;
      rawIslands.push({ startFrame: startF, endFrame: i });
    }
  }
  if (inActive) {
    rawIslands.push({ startFrame: startF, endFrame: n });
  }

  if (rawIslands.length === 0) {
    return [
      {
        startSec: Math.min(1.0, durationSec * 0.05),
        endSec: Math.max(1.5, durationSec * 0.95),
        energySum: 1,
      },
    ];
  }

  // Merge micro-gaps (< 240ms = 12 frames) inside continuous singing
  const mergeGapFrames = Math.round(0.24 * rmsHz);
  const minIslandFrames = Math.round(0.14 * rmsHz);

  const merged: { startFrame: number; endFrame: number }[] = [];
  for (const seg of rawIslands) {
    if (merged.length === 0) {
      merged.push({ ...seg });
    } else {
      const prev = merged[merged.length - 1];
      if (seg.startFrame - prev.endFrame <= mergeGapFrames) {
        prev.endFrame = seg.endFrame;
      } else {
        merged.push({ ...seg });
      }
    }
  }

  const filtered = merged.filter((m) => m.endFrame - m.startFrame >= minIslandFrames);
  const source = filtered.length > 0 ? filtered : merged;

  return source.map((seg) => {
    let eSum = 0;
    for (let f = seg.startFrame; f < seg.endFrame; f++) {
      eSum += smooth[f] + 0.05;
    }
    // Pad onset slightly (-40ms) and release (+80ms) for natural karaoke reading
    const startSec = Math.max(0, seg.startFrame / rmsHz - 0.04);
    const endSec = Math.min(durationSec, seg.endFrame / rmsHz + 0.08);
    return {
      startSec,
      endSec: Math.max(startSec + 0.15, endSec),
      energySum: Math.max(0.05, eSum),
    };
  });
}

/**
 * Distributes words inside a single line [lineStart, lineEnd] by blending
 * syllable weights with actual vocal onset/dip contours inside that slice.
 */
export function distributeWordsInLine(
  lineIndex: number,
  words: (string | ParsedWordToken)[],
  lineStart: number,
  lineEnd: number,
  rmsEnvelope: Float32Array | null,
  rmsHz: number
): WordSegment[] {
  const safeStart = Math.max(0, lineStart);
  const safeEnd = Math.max(safeStart + 0.12, lineEnd);
  const span = safeEnd - safeStart;

  if (words.length === 0) return [];
  const normalized: ParsedWordToken[] = words.map((w, idx) =>
    typeof w === 'string'
      ? { text: w, spaceAfter: idx < words.length - 1 }
      : w
  );

  if (normalized.length === 1) {
    return [
      {
        id: `word-${lineIndex}-0`,
        text: normalized[0].text,
        startSec: Number(safeStart.toFixed(3)),
        endSec: Number(safeEnd.toFixed(3)),
        spaceAfter: normalized[0].spaceAfter,
      },
    ];
  }

  const weights = normalized.map((w, idx) =>
    estimateWordWeight(w.text, idx === normalized.length - 1)
  );
  const totalWeight = weights.reduce((acc, v) => acc + v, 0) || 1;

  // Compute ideal cumulative fractions [0..1]
  const boundaries: number[] = [safeStart];
  let cumulative = 0;

  for (let i = 0; i < normalized.length - 1; i++) {
    cumulative += weights[i] / totalWeight;
    const expectedTime = safeStart + span * cumulative;

    // Snap boundary toward nearest local energy valley within ±12% of line span (max ±0.22s)
    let snappedTime = expectedTime;
    if (rmsEnvelope && rmsEnvelope.length > 0 && rmsHz > 0) {
      const searchRadius = Math.min(0.22, (span / normalized.length) * 0.38);
      const minF = Math.max(0, Math.floor((expectedTime - searchRadius) * rmsHz));
      const maxF = Math.min(rmsEnvelope.length - 1, Math.ceil((expectedTime + searchRadius) * rmsHz));
      let bestScore = Infinity;
      for (let f = minF; f <= maxF; f++) {
        const t = f / rmsHz;
        const distPenalty = Math.abs(t - expectedTime) / Math.max(0.05, searchRadius) * 0.18;
        const score = rmsEnvelope[f] + distPenalty;
        if (score < bestScore) {
          bestScore = score;
          snappedTime = t;
        }
      }
    }

    // Ensure monotonic minimum word width (at least 60ms per word when possible)
    const minWordDur = Math.min(0.06, span / (normalized.length * 2));
    const prevBoundary = boundaries[boundaries.length - 1];
    const maxAllowed = safeEnd - minWordDur * (normalized.length - 1 - i);
    const clamped = Math.max(prevBoundary + minWordDur, Math.min(maxAllowed, snappedTime));
    boundaries.push(clamped);
  }
  boundaries.push(safeEnd);

  return normalized.map((tok, idx) => ({
    id: `word-${lineIndex}-${idx}`,
    text: tok.text,
    startSec: Number(boundaries[idx].toFixed(3)),
    endSec: Number(boundaries[idx + 1].toFixed(3)),
    spaceAfter: tok.spaceAfter,
  }));
}

/**
 * Assigns frame numbers (1-based index stored as 0-based frameIndex) using linesPerFrame
 * and stanza breaks, matching Croonify's screen frame pagination.
 */
export function assignFramesToLines(lines: AlignedLyricLine[], linesPerFrame: number): void {
  const maxLines = Math.max(1, Math.round(linesPerFrame));
  let currentFrame = 0;
  let countInFrame = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i > 0 && (line.stanzaBreakBefore || countInFrame >= maxLines)) {
      currentFrame++;
      countInFrame = 0;
    }
    line.frameIndex = currentFrame;
    countInFrame++;
  }
}

/**
 * Built-in Vocal Envelope & Phrase Island Alignment.
 * Maps lyric stanzas and lines onto real non-silent vocal phrases in the decoded stem.
 */
export function alignLyricsWithWaveform(
  rawLyrics: string,
  durationSec: number,
  rmsEnvelope: Float32Array | null,
  rmsHz: number,
  linesPerFrame = 4
): AlignedLyricLine[] {
  const parsedLines = parseRawLyrics(rawLyrics);
  if (parsedLines.length === 0) return [];

  const safeDuration = Math.max(2.0, durationSec || 180);

  if (!rmsEnvelope || rmsEnvelope.length === 0) {
    // Fallback when no buffer is available yet
    const startPad = Math.min(2.0, safeDuration * 0.05);
    const endPad = Math.min(2.0, safeDuration * 0.04);
    const usable = Math.max(1.0, safeDuration - startPad - endPad);
    const totalW = parsedLines.reduce((s, l) => s + l.weight + (l.stanzaBreakBefore ? 1.5 : 0.3), 0);

    let cursor = startPad;
    const result: AlignedLyricLine[] = parsedLines.map((pl, idx) => {
      if (pl.stanzaBreakBefore) {
        cursor += (1.2 / totalW) * usable;
      }
      const lineDur = Math.max(0.4, (pl.weight / totalW) * usable);
      const lineStart = cursor;
      const lineEnd = Math.min(safeDuration, lineStart + lineDur);
      cursor = lineEnd + (0.3 / totalW) * usable;

      return {
        id: `line-${idx}`,
        text: pl.text,
        startSec: Number(lineStart.toFixed(3)),
        endSec: Number(lineEnd.toFixed(3)),
        stanzaBreakBefore: pl.stanzaBreakBefore,
        frameIndex: 0,
        words: distributeWordsInLine(idx, pl.wordTokens, lineStart, lineEnd, null, rmsHz),
      };
    });

    assignFramesToLines(result, linesPerFrame);
    return result;
  }

  const islands = detectVocalIslands(rmsEnvelope, rmsHz, safeDuration);

  // Build cumulative vocal-time mapping across all detected vocal islands
  // so silence gaps (intro, instrumental breaks, outro) are naturally skipped!
  const totalIslandDuration = islands.reduce((acc, isl) => acc + (isl.endSec - isl.startSec), 0);
  const totalLyricWeight = parsedLines.reduce(
    (acc, pl, idx) => acc + pl.weight + (idx > 0 ? (pl.stanzaBreakBefore ? 1.1 : 0.22) : 0),
    0
  );

  // Convert virtual active-singing cursor [0 .. totalIslandDuration] -> real audio timestamp
  const mapActiveTimeToAudio = (activePos: number): number => {
    const clampedPos = Math.max(0, Math.min(totalIslandDuration, activePos));
    let rem = clampedPos;
    for (const isl of islands) {
      const len = isl.endSec - isl.startSec;
      if (rem <= len + 1e-6) {
        return isl.startSec + Math.min(len, rem);
      }
      rem -= len;
    }
    return islands[islands.length - 1].endSec;
  };

  let activeCursor = 0;
  const aligned: AlignedLyricLine[] = [];

  for (let i = 0; i < parsedLines.length; i++) {
    const pl = parsedLines[i];
    if (i > 0) {
      const gapWeight = pl.stanzaBreakBefore ? 1.1 : 0.22;
      activeCursor += (gapWeight / totalLyricWeight) * totalIslandDuration;
    }

    const activeSpan = (pl.weight / totalLyricWeight) * totalIslandDuration;
    let rawStart = mapActiveTimeToAudio(activeCursor);
    let rawEnd = mapActiveTimeToAudio(activeCursor + activeSpan);
    activeCursor += activeSpan;

    // Snap line start forward if rawStart lands inside a silence gap right before an island
    for (const isl of islands) {
      if (rawStart < isl.startSec && rawEnd > isl.startSec + 0.12) {
        // Don't span across a big instrumental break inside a single lyric line
        if (isl.startSec - rawStart > 0.65) {
          rawStart = isl.startSec;
        }
        break;
      }
    }

    // Refine line end so it doesn't trail across a >0.7s silence gap into the next phrase
    for (const isl of islands) {
      if (rawStart >= isl.startSec - 0.05 && rawStart < isl.endSec && rawEnd > isl.endSec + 0.65) {
        rawEnd = isl.endSec;
        break;
      }
    }

    if (aligned.length > 0) {
      const prev = aligned[aligned.length - 1];
      if (rawStart < prev.endSec + 0.02) {
        rawStart = prev.endSec + 0.02;
      }
    }
    rawEnd = Math.max(rawStart + Math.max(0.25, pl.words.length * 0.08), Math.min(safeDuration, rawEnd));

    aligned.push({
      id: `line-${i}`,
      text: pl.text,
      startSec: Number(rawStart.toFixed(3)),
      endSec: Number(rawEnd.toFixed(3)),
      stanzaBreakBefore: pl.stanzaBreakBefore,
      frameIndex: 0,
      words: distributeWordsInLine(i, pl.wordTokens, rawStart, rawEnd, rmsEnvelope, rmsHz),
    });
  }

  assignFramesToLines(aligned, linesPerFrame);
  return aligned;
}

/**
 * Maps 1-to-1 MMS_FA phonetic forced-alignment word timestamps directly onto parsed lyrics,
 * falling back to the vocal-envelope waveform aligner if counts do not match.
 */
export function alignLyricsWithForcedWords(
  rawLyrics: string,
  alignedWords: AlignedWordInput[],
  durationSec: number,
  rmsEnvelope: Float32Array | null,
  rmsHz: number,
  linesPerFrame = 4
): AlignedLyricLine[] {
  const parsedLines = parseRawLyrics(rawLyrics);
  if (parsedLines.length === 0) return [];

  const totalWords = parsedLines.reduce((sum, pl) => sum + pl.words.length, 0);
  if (totalWords === 0 || alignedWords.length !== totalWords) {
    return alignLyricsWithWaveform(rawLyrics, durationSec, rmsEnvelope, rmsHz, linesPerFrame);
  }

  let cursor = 0;
  const aligned: AlignedLyricLine[] = parsedLines.map((pl, lIdx) => {
    const count = pl.words.length;
    const words: WordSegment[] = [];
    for (let w = 0; w < count; w++) {
      const aw = alignedWords[cursor + w];
      const s = Math.max(0, aw.start);
      const e = Math.max(s + 0.08, aw.end);
      words.push({
        id: `word-${lIdx}-${w}`,
        text: pl.words[w],
        startSec: Number(s.toFixed(3)),
        endSec: Number(e.toFixed(3)),
        spaceAfter: pl.wordTokens[w]?.spaceAfter ?? w < count - 1,
      });
    }
    cursor += count;
    const lineStart = words[0]?.startSec ?? 0;
    const lineEnd = words[words.length - 1]?.endSec ?? lineStart + 1;

    return {
      id: `line-${lIdx}`,
      text: pl.text,
      startSec: lineStart,
      endSec: lineEnd,
      stanzaBreakBefore: pl.stanzaBreakBefore,
      frameIndex: 0,
      words,
    };
  });

  assignFramesToLines(aligned, linesPerFrame);
  return aligned;
}

/**
 * Re-synchronizes word timings strictly inside each line's customized [startSec, endSec] window.
 */
export function resyncWordsWithinLines(
  lines: AlignedLyricLine[],
  rmsEnvelope: Float32Array | null,
  rmsHz: number
): AlignedLyricLine[] {
  return lines.map((line, lIdx) => {
    if (!line.text.trim() && line.words.length === 0) {
      return line;
    }
    const rawTokens: ParsedWordToken[] =
      line.words.length > 0
        ? line.words.map((w, idx) => ({
            text: w.text,
            spaceAfter: w.spaceAfter ?? idx < line.words.length - 1,
          }))
        : tokenizeLineWithSpacing(line.text);
    return {
      ...line,
      words: distributeWordsInLine(lIdx, rawTokens, line.startSec, line.endSec, rmsEnvelope, rmsHz),
    };
  });
}

function isPlaceholderLine(text: string): boolean {
  const t = text.trim();
  return t === '-' || t === '—' || t === '_';
}

/**
 * Rescales an existing aligned line's words proportionally into a new [newStartSec, newEndSec] window.
 */
export function rescaleLineWordsToWindow(
  line: AlignedLyricLine,
  newStartSec: number,
  newEndSec: number
): AlignedLyricLine {
  const nextStart = Number(newStartSec.toFixed(3));
  const nextEnd = Number(Math.max(nextStart + 0.08, newEndSec).toFixed(3));

  if (line.words.length === 0) {
    return {
      ...line,
      startSec: nextStart,
      endSec: nextEnd,
    };
  }

  const oldStart = line.startSec;
  const oldSpan = Math.max(0.001, line.endSec - oldStart);
  const newSpan = nextEnd - nextStart;

  return {
    ...line,
    startSec: nextStart,
    endSec: nextEnd,
    words: line.words.map((w) => {
      const relS = (w.startSec - oldStart) / oldSpan;
      const relE = (w.endSec - oldStart) / oldSpan;
      return {
        ...w,
        startSec: Number((nextStart + relS * newSpan).toFixed(3)),
        endSec: Number((nextStart + relE * newSpan).toFixed(3)),
      };
    }),
  };
}

/**
 * Aligns a secondary/paired lyrics track 1-to-1 against Track 0's aligned lines.
 * - Standalone '-', '—', '_' lines act as intentional silent slots (keeps line indices aligned).
 * - When secondary word/char count matches primary word count, inherits exact per-word timings.
 * - Otherwise distributes secondary tokens smoothly inside primary[i]'s [startSec, endSec].
 */
export function alignPairedTrackToPrimary(
  rawLyrics: string,
  primaryLines: AlignedLyricLine[],
  rmsEnvelope: Float32Array | null,
  rmsHz: number,
  linesPerFrame = 2
): AlignedLyricLine[] {
  const parsedLines = parseRawLyrics(rawLyrics);
  if (parsedLines.length === 0 || primaryLines.length === 0) return [];

  const aligned: AlignedLyricLine[] = [];

  for (let i = 0; i < primaryLines.length; i++) {
    const p = primaryLines[i];
    const sec = parsedLines[i];

    if (!sec || isPlaceholderLine(sec.text)) {
      aligned.push({
        id: `line-${i}`,
        text: '',
        startSec: p.startSec,
        endSec: p.endSec,
        stanzaBreakBefore: p.stanzaBreakBefore,
        frameIndex: p.frameIndex,
        words: [],
      });
      continue;
    }

    let words: WordSegment[];
    if (sec.wordTokens.length === p.words.length && p.words.length > 0) {
      words = sec.wordTokens.map((tok, wIdx) => ({
        id: `word-${i}-${wIdx}`,
        text: tok.text,
        startSec: p.words[wIdx].startSec,
        endSec: p.words[wIdx].endSec,
        spaceAfter: tok.spaceAfter,
      }));
    } else {
      words = distributeWordsInLine(
        i,
        sec.wordTokens,
        p.startSec,
        p.endSec,
        rmsEnvelope,
        rmsHz
      );
    }

    aligned.push({
      id: `line-${i}`,
      text: sec.text,
      startSec: p.startSec,
      endSec: p.endSec,
      stanzaBreakBefore: p.stanzaBreakBefore,
      frameIndex: p.frameIndex,
      words,
    });
  }

  // If secondary lyrics have extra lines beyond primaryLines, append them cleanly after last line
  if (parsedLines.length > primaryLines.length) {
    let cursor = primaryLines[primaryLines.length - 1].endSec + 0.3;
    for (let i = primaryLines.length; i < parsedLines.length; i++) {
      const sec = parsedLines[i];
      if (isPlaceholderLine(sec.text)) continue;
      const lineDur = Math.max(0.8, sec.wordTokens.length * 0.35);
      const startSec = Number(cursor.toFixed(3));
      const endSec = Number((cursor + lineDur).toFixed(3));
      cursor = endSec + 0.25;
      aligned.push({
        id: `line-${i}`,
        text: sec.text,
        startSec,
        endSec,
        stanzaBreakBefore: sec.stanzaBreakBefore,
        frameIndex: 0,
        words: distributeWordsInLine(i, sec.wordTokens, startSec, endSec, rmsEnvelope, rmsHz),
      });
    }
  }

  assignFramesToLines(aligned, linesPerFrame);
  return aligned;
}
