import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  classifyAudioChannels,
  detectVocalFilenameHint,
} from '../src/services/audioClassifier.ts';
import {
  alignLyricsWithWaveform,
  alignLyricsWithForcedWords,
  alignPairedTrackToPrimary,
  estimateWordWeight,
  resyncWordsWithinLines,
  parseRawLyrics,
  tokenizeLineWithSpacing,
} from '../src/services/alignmentEngine.ts';
import {
  applyLyricsOffset,
  buildKaraokePresentationTimeline,
  buildMultiTrackPresentationTimeline,
  computeBackgroundImageOpacity,
  computeBroadcastBugState,
  computeFadeOpacity,
  computeOutroWatermarkOpacity,
  computeScheduledLineTopPercent,
  generateAssSubtitle,
  generateEnhancedLrc,
  hexToAssColor,
  OUTRO_WATERMARK_TEXT,
  parseAndValidateProjectJson,
} from '../src/services/subtitleExporter.ts';
import { KaraokeAudioEngine } from '../src/services/audioEngine.ts';
import {
  DEFAULT_KARAOKE_FONT,
  KARAOKE_FONTS,
  normalizeKaraokeFont,
} from '../src/services/karaokeFonts.ts';

const LF = String.fromCharCode(10);

function ffmpegSupportsAss(bin: string): boolean {
  try {
    const out = execFileSync(bin, ['-filters'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[1] === 'ass');
  } catch {
    return false;
  }
}

function resolveFfmpegBinary(): string | null {
  const candidates: string[] = [];
  const pushUnique = (p: string | null | undefined) => {
    if (p && !candidates.includes(p)) {
      candidates.push(p);
    }
  };

  pushUnique(path.join(os.homedir(), 'Library/Application Support/com.karaocraft.app/bin/ffmpeg'));
  pushUnique('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg');
  pushUnique('/usr/local/opt/ffmpeg-full/bin/ffmpeg');

  try {
    const resolved = execFileSync('which', ['ffmpeg'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    pushUnique(resolved);
  } catch {
    // Ignore PATH lookup failure
  }

  pushUnique('/opt/homebrew/bin/ffmpeg');
  pushUnique('/usr/local/bin/ffmpeg');
  pushUnique('/usr/bin/ffmpeg');

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && ffmpegSupportsAss(candidate)) {
      return candidate;
    }
  }
  return null;
}

describe('KaraoCraft Alignment & Subtitle Engine', () => {
  it('parses stanzas and preserves blank-line frame breaks', () => {
    const raw = [
      'Koi mo nidome nara',
      'Sukoshi wa jouzu ni',
      '',
      'Anata no se-eta',
      'Sodeguchi tsumande',
    ].join(LF);

    const parsed = parseRawLyrics(raw);
    assert.equal(parsed.length, 4);
    assert.equal(parsed[0].stanzaBreakBefore, false);
    assert.equal(parsed[1].stanzaBreakBefore, false);
    assert.equal(parsed[2].stanzaBreakBefore, true);
    assert.equal(parsed[3].stanzaBreakBefore, false);
  });

  it('skips silent intro/interlude islands when aligning vocal RMS envelope', () => {
    // 20-second track at 50 Hz = 1000 frames
    // Silence 0..4s, Singing Island 1: 4..9s, Silence 9..13s, Singing Island 2: 13..18s, Silence 18..20s
    const rmsHz = 50;
    const durationSec = 20;
    const env = new Float32Array(durationSec * rmsHz);
    for (let f = 200; f < 450; f++) env[f] = 0.75; // 4.0s .. 9.0s
    for (let f = 650; f < 900; f++) env[f] = 0.80; // 13.0s .. 18.0s

    const raw = [
      'First phrase in verse one',
      'Second phrase in verse one',
      '',
      'Third phrase after break',
      'Fourth phrase at the end',
    ].join(LF);

    const aligned = alignLyricsWithWaveform(raw, durationSec, env, rmsHz, 4);
    assert.equal(aligned.length, 4);

    // First line should start near the 4s vocal onset (not at 0s silence!)
    assert.ok(aligned[0].startSec >= 3.8 && aligned[0].startSec <= 4.5, `Expected ~4.0s, got ${aligned[0].startSec}`);
    // Stanza break assigns Frame 0 to first two lines and Frame 1 to last two lines
    assert.equal(aligned[0].frameIndex, 0);
    assert.equal(aligned[1].frameIndex, 0);
    assert.equal(aligned[2].frameIndex, 1);
    assert.equal(aligned[3].frameIndex, 1);

    // Ensure strict monotonic word progression
    for (const line of aligned) {
      assert.ok(line.endSec > line.startSec);
      for (let i = 0; i < line.words.length; i++) {
        const w = line.words[i];
        assert.ok(w.endSec > w.startSec);
        if (i > 0) {
          assert.ok(w.startSec >= line.words[i - 1].endSec - 0.001);
        }
      }
    }
  });

  it('resyncs words strictly inside customized line start/end bounds', () => {
    const rmsHz = 50;
    const env = new Float32Array(500).fill(0.5);
    const initial = alignLyricsWithWaveform('Hello world karaoke studio', 10, env, rmsHz, 4);
    initial[0].startSec = 2.5;
    initial[0].endSec = 6.5;

    const resynced = resyncWordsWithinLines(initial, env, rmsHz);
    assert.equal(resynced[0].startSec, 2.5);
    assert.equal(resynced[0].endSec, 6.5);
    assert.equal(resynced[0].words[0].startSec, 2.5);
    assert.equal(resynced[0].words[resynced[0].words.length - 1].endSec, 6.5);
  });

  it('falls back to vocal waveform alignment when MMS_FA word count does not match lyrics', () => {
    const raw = ['Koi mo nidome', 'Sukoshi wa jouzu'].join(LF);
    const mismatched = [
      { word: 'Koi', start: 1.2, end: 1.6 },
      { word: 'mo', start: 1.65, end: 1.9 },
    ];

    const aligned = alignLyricsWithForcedWords(raw, mismatched, 8, null, 50, 4);
    assert.equal(aligned.length, 2);
    assert.equal(aligned[0].words.length, 3);
    assert.equal(aligned[1].words.length, 3);
  });

  it('maps 1-to-1 MMS_FA phonetic forced alignment timestamps directly without string-match loss', () => {
    const raw = ['Koi mo nidome nara', 'Sukoshi wa jouzu ni'].join(LF);
    const mmsWords = [
      { word: 'Koi', start: 15.12, end: 15.58 },
      { word: 'mo', start: 15.62, end: 15.82 },
      { word: 'nidome', start: 15.86, end: 17.26 },
      { word: 'nara', start: 17.3, end: 17.96 },
      { word: 'Sukoshi', start: 19.08, end: 19.7 },
      { word: 'wa', start: 19.74, end: 20.16 },
      { word: 'jouzu', start: 20.2, end: 21.36 },
      { word: 'ni', start: 21.4, end: 22.04 },
    ];

    const aligned = alignLyricsWithForcedWords(raw, mmsWords, 240.5, null, 50, 4);
    assert.equal(aligned.length, 2);
    assert.equal(aligned[0].startSec, 15.12);
    assert.equal(aligned[0].endSec, 17.96);
    assert.equal(aligned[0].words[0].startSec, 15.12);
    assert.equal(aligned[1].startSec, 19.08);
    assert.equal(aligned[1].endSec, 22.04);
  });

  it('validates KaraoCraft project JSON and rejects non-KaraoCraft JSON files', () => {
    const validJson = JSON.stringify({
      app: 'KaraoCraft',
      version: 2,
      title: 'Second Love',
      artist: 'Takao Kisugi',
      rawLyrics: 'Koi mo nidome nara',
      vocalFileName: 'vocals.wav',
      vocalFilePath: '/Volumes/GABSMAC4/Media/UVR/vocals.wav',
      options: { aspectRatio: '4:3' },
      lines: [
        {
          id: 'line-0',
          text: 'Koi mo nidome nara',
          startSec: 15.12,
          endSec: 17.96,
          stanzaBreakBefore: false,
          frameIndex: 0,
          words: [{ id: 'word-0-0', text: 'Koi', startSec: 15.12, endSec: 15.58 }],
        },
      ],
    });

    const parsed = parseAndValidateProjectJson(validJson);
    assert.equal(parsed.title, 'Second Love');
    assert.equal(parsed.vocalFilePath, '/Volumes/GABSMAC4/Media/UVR/vocals.wav');

    // Reject arbitrary package.json or unrelated JSON
    assert.throws(
      () => parseAndValidateProjectJson(JSON.stringify({ name: 'some-app', version: '1.0.0' })),
      /not a valid KaraoCraft project/
    );

    // Reject malformed JSON syntax
    assert.throws(() => parseAndValidateProjectJson('{bad json'), /Invalid JSON file/);
  });

  it('schedules Intro/Outro cards, Rolling Slot Lookahead, 2s moderate-gap hold, and --- Break --- banners', () => {
    const lines = [
      {
        id: 'line-0',
        text: 'anata no se-eta',
        startSec: 32.6,
        endSec: 35.3,
        stanzaBreakBefore: false,
        frameIndex: 0,
        words: [{ id: 'w-0', text: 'anata no se-eta', startSec: 32.6, endSec: 35.3 }],
      },
      {
        id: 'line-1',
        text: 'sodeguchi tsumande',
        startSec: 36.3,
        endSec: 39.2,
        stanzaBreakBefore: false,
        frameIndex: 0,
        words: [{ id: 'w-1', text: 'sodeguchi tsumande', startSec: 36.3, endSec: 39.2 }],
      },
      {
        id: 'line-2',
        text: 'utsumuku dake nante',
        startSec: 39.8,
        endSec: 43.8,
        stanzaBreakBefore: false,
        frameIndex: 0,
        words: [
          { id: 'w-2a', text: 'utsumuku', startSec: 39.8, endSec: 41.5 },
          { id: 'w-2b', text: 'dake', startSec: 41.6, endSec: 42.1 },
          { id: 'w-2c', text: 'nante', startSec: 42.25, endSec: 43.8 },
        ],
      },
      // Next stanza follows after 1.9s gap -> triggers Rolling Slot Lookahead ONLY at last word 'nante' (42.25s)!
      {
        id: 'line-3',
        text: 'kaeritaku nai',
        startSec: 45.7,
        endSec: 48.9,
        stanzaBreakBefore: true,
        frameIndex: 1,
        words: [{ id: 'w-3', text: 'kaeritaku nai', startSec: 45.7, endSec: 48.9 }],
      },
      {
        id: 'line-4',
        text: 'soba ni itai no',
        startSec: 49.5,
        endSec: 52.7,
        stanzaBreakBefore: false,
        frameIndex: 1,
        words: [{ id: 'w-4', text: 'soba ni itai no', startSec: 49.5, endSec: 52.7 }],
      },
      // Next stanza after a 15-second instrumental break (52.7s -> 68.0s) -> triggers --- Break --- banner!
      {
        id: 'line-5',
        text: 'dakiagete tsuretette',
        startSec: 68.0,
        endSec: 72.0,
        stanzaBreakBefore: true,
        frameIndex: 2,
        words: [{ id: 'w-5', text: 'dakiagete tsuretette', startSec: 68.0, endSec: 72.0 }],
      },
    ];

    const tl = buildKaraokePresentationTimeline({
      lines,
      durationSec: 85.0,
      linesPerFrame: 4,
      title: 'Second Love',
      artist: 'Takao Kisugi',
    });

    // 1. Intro & Outro Title/Artist cards + Intro Banner (for 32.6s intro) should be scheduled
    assert.ok(tl.introCard, 'Expected Intro Title/Artist card before 32.6s');
    assert.equal(tl.introCard.endSec, 11.0);
    const introBanner = tl.scheduledLines.find((s) => s.bannerKind === 'intro');
    assert.ok(introBanner, 'Expected automatic --- Intro --- banner after 11s title card');
    assert.equal(introBanner.line.text, '------------ Intro ------------');
    assert.equal(introBanner.displayStartSec, 11.4);
    assert.equal(introBanner.displayEndSec, 29.25);

    const lastLyricItem = tl.scheduledLines.find((s) => s.line.id === 'line-5');
    assert.ok(lastLyricItem && lastLyricItem.displayEndSec === 75.2, 'Final lyric should prolong to 75.2s (72.0 + 3.2)');
    assert.ok(tl.outroCard, 'Expected Outro Title/Artist card after 72.0s');
    assert.equal(tl.outroCard.startSec, 76.6, 'Outro card should be delayed after prolonged last lyric');
    assert.equal(
      tl.scheduledLines.find((s) => s.bannerKind === 'outro'),
      undefined,
      'Short 13s outro should not emit --- Outro --- banner'
    );

    // 1b. Retro TV-Broadcast Sliding Bug (only active during Intro, Break & Outro banners)
    assert.equal(computeBroadcastBugState(5.0, tl), null, 'Bug must NOT show during Intro Title Card');
    assert.equal(computeBroadcastBugState(11.4, tl), null, 'Bug starts faded out at exact t=0 of banner');
    const bugSlidingIn = computeBroadcastBugState(11.47, tl);
    assert.ok(bugSlidingIn, 'Bug should be sliding in right after Intro banner starts');
    assert.equal(bugSlidingIn.bannerKind, 'intro');
    assert.ok(bugSlidingIn.offsetXPercent < 0 && bugSlidingIn.offsetXPercent > -18);
    assert.ok(bugSlidingIn.opacity > 0 && bugSlidingIn.opacity < 0.78);
    const bugAfterSlide = computeBroadcastBugState(12.6, tl);
    assert.ok(bugAfterSlide && bugAfterSlide.offsetXPercent === 0 && bugAfterSlide.opacity > 0.7);
    const bugSlidingOut = computeBroadcastBugState(introBanner.displayEndSec - 0.35, tl);
    assert.ok(
      bugSlidingOut &&
        bugSlidingOut.offsetXPercent > 0 &&
        bugSlidingOut.offsetXPercent < 18 &&
        bugSlidingOut.opacity > 0 &&
        bugSlidingOut.opacity < 0.78,
      'Bug should slide out to the right while fading out at banner end'
    );
    assert.equal(computeBroadcastBugState(34.0, tl), null, 'Bug must NOT show during active lyrics');

    // 2a. More than 3.0s before 'kaeritaku nai' (45.7s - 3.0s = 42.7s), e.g. at t=41.0s,
    // original Slot 0 ('anata no se-eta') is still intact and 'kaeritaku nai' has not appeared yet!
    const visibleAt41 = tl.scheduledLines.filter(
      (s) => 41.0 >= s.displayStartSec && 41.0 <= s.displayEndSec
    );
    const textsAt41 = visibleAt41.map((s) => s.line.text);
    assert.ok(textsAt41.includes('anata no se-eta'), 'First line should still be shown >3.0s before next stanza');
    assert.ok(!textsAt41.includes('kaeritaku nai'), 'Lookahead line should NOT appear >3.0s before next stanza');

    // 2b. Within 3.0s before 'kaeritaku nai' (at t=43.0s, since 45.7s - 3.0s = 42.7s),
    // Slot 0 swaps to 'kaeritaku nai' with zero slot collision!
    const visibleAt43 = tl.scheduledLines.filter(
      (s) => 43.0 >= s.displayStartSec && 43.0 <= s.displayEndSec
    );
    const textsAt43 = visibleAt43.map((s) => s.line.text);
    assert.ok(!textsAt43.includes('anata no se-eta'), 'First line should have swapped out at 42.7s (45.7s - 3.0s)');
    assert.ok(
      textsAt43.includes('kaeritaku nai'),
      'Next stanza first line (kaeritaku nai) should be visible in Slot 0 at 45.7s - 3.0s'
    );
    assert.ok(textsAt43.includes('utsumuku dake nante'));
    const slotsAt43 = new Set(visibleAt43.map((s) => s.slotIndex));
    assert.equal(slotsAt43.size, visibleAt43.length, 'No two visible lines may share the same slotIndex');

    // 3. Long gap (52.7s -> 68.0s): Frame 1 holds for ~2.0s (until 54.7s), then --- Break --- appears!
    const breakScheduled = tl.scheduledLines.find((s) => s.bannerKind === 'break');
    assert.ok(breakScheduled, 'Expected automatic --- Break --- line in 15.3s instrumental gap');
    assert.equal(breakScheduled.line.text, '------------ Break ------------');
    assert.ok(breakScheduled.displayStartSec >= 54.9 && breakScheduled.displayEndSec <= 66.8);
    const bugDuringBreak = computeBroadcastBugState(breakScheduled.displayStartSec + 1.2, tl);
    assert.ok(bugDuringBreak && bugDuringBreak.bannerKind === 'break' && bugDuringBreak.offsetXPercent === 0);

    // 4. Background Image Opacity Curve Verification:
    // - Intro (0s .. 27.6s): 1.0 (no fade-in)
    assert.equal(computeBackgroundImageOpacity(0.0, tl, 85.0), 1.0);
    assert.equal(computeBackgroundImageOpacity(15.0, tl, 85.0), 1.0);
    assert.equal(computeBackgroundImageOpacity(27.6, tl, 85.0), 1.0);
    // - Midpoint of 5s pre-lyric ramp (30.1s, halfway between 27.6s and 32.6s): 0.70
    assert.equal(computeBackgroundImageOpacity(30.1, tl, 85.0), 0.7);
    // - Exact moment first lyrics group starts sweeping (32.6s): exact 0.40
    assert.equal(computeBackgroundImageOpacity(32.6, tl, 85.0), 0.4);
    // - During lyrics and across short gap (32.6s .. 50.7s): 0.40
    assert.equal(computeBackgroundImageOpacity(40.0, tl, 85.0), 0.4);
    assert.equal(computeBackgroundImageOpacity(45.7, tl, 85.0), 0.4);
    assert.equal(computeBackgroundImageOpacity(50.7, tl, 85.0), 0.4);
    // - Long Break: starts ramping up 2s before last word of Frame 1 ends (52.7s - 2.0s = 50.7s)
    //   and hits full 1.0 at 3s after last word ends (52.7s + 3.0s = 55.7s)
    assert.equal(computeBackgroundImageOpacity(53.2, tl, 85.0), 0.7);
    assert.equal(computeBackgroundImageOpacity(55.7, tl, 85.0), 1.0);
    assert.equal(computeBackgroundImageOpacity(60.0, tl, 85.0), 1.0);
    // - Long Break -> Next Lyrics Group (68.0s): starts ramping down at 63.0s (68.0s - 5.0s) and hits exact 0.40 at 68.0s
    assert.equal(computeBackgroundImageOpacity(63.0, tl, 85.0), 1.0);
    assert.equal(computeBackgroundImageOpacity(65.5, tl, 85.0), 0.7);
    assert.equal(computeBackgroundImageOpacity(68.0, tl, 85.0), 0.4);
    // - Outro: last word ends at 72.0s -> ramps up from 70.0s (72.0 - 2.0) to 1.0 at 75.0s (72.0 + 3.0)
    assert.equal(computeBackgroundImageOpacity(70.0, tl, 85.0), 0.4);
    assert.equal(computeBackgroundImageOpacity(72.5, tl, 85.0), 0.7);
    assert.equal(computeBackgroundImageOpacity(75.0, tl, 85.0), 1.0);
    // - Right after Outro Title/Artist card fades out (tl.outroCard.endSec), 3s fade-out to 0.0
    const outroEnd = tl.outroCard!.endSec;
    assert.equal(computeBackgroundImageOpacity(outroEnd, tl, 85.0), 1.0);
    assert.equal(computeBackgroundImageOpacity(outroEnd + 1.5, tl, 85.0), 0.5);
    assert.equal(computeBackgroundImageOpacity(outroEnd + 3.0, tl, 85.0), 0.0);

    // 5. Global Lyrics Offset (-2.0s to +2.0s in 0.5s increments, non-destructive)
    const delayed = applyLyricsOffset(lines, 1.5);
    assert.equal(delayed[0].startSec, 34.1);
    assert.equal(delayed[0].endSec, 36.8);
    assert.equal(delayed[0].words[0].startSec, 34.1);
    assert.equal(lines[0].startSec, 32.6, 'Original lines must remain untouched');

    const earlier = applyLyricsOffset(lines, -2.0);
    assert.equal(earlier[0].startSec, 30.6);
    assert.equal(earlier[0].endSec, 33.3);

    // 6. Outro Watermark on shorter 5.3s Outro Card (auto-clamped fade inside [76.6, 81.9])
    assert.equal(computeOutroWatermarkOpacity(10.0, tl.outroCard), 0);
    assert.equal(computeOutroWatermarkOpacity(tl.outroCard!.startSec, tl.outroCard), 0);
    assert.equal(computeOutroWatermarkOpacity((tl.outroCard!.startSec + outroEnd) / 2, tl.outroCard), 0.5);
    assert.equal(computeOutroWatermarkOpacity(outroEnd, tl.outroCard), 0);
  });

  it('schedules --- Intro --- only for long intros, --- Outro --- + 11s Outro Card for long outros, and renders BroadcastBug in ASS', () => {
    // A. Short intro (first word at 12.0s -> displayStart 9.0s) => Intro card only, NO --- Intro --- banner
    const shortIntroLines = [
      {
        id: 's-0',
        text: 'Short intro line',
        startSec: 12.0,
        endSec: 15.0,
        stanzaBreakBefore: true,
        frameIndex: 0,
        words: [{ id: 'sw-0', text: 'Short intro line', startSec: 12.0, endSec: 15.0 }],
      },
    ];
    const shortTl = buildKaraokePresentationTimeline({
      lines: shortIntroLines,
      durationSec: 25.0,
      linesPerFrame: 4,
      title: 'Short Intro',
      artist: 'Artist',
    });
    assert.ok(shortTl.introCard);
    assert.equal(shortTl.scheduledLines.find((s) => s.bannerKind === 'intro'), undefined);

    // B. Long intro (30.0s) & Long outro (72.0s -> 110.0s)
    const longLines = [
      {
        id: 'l-0',
        text: 'Long intro phrase',
        startSec: 30.0,
        endSec: 34.0,
        stanzaBreakBefore: true,
        frameIndex: 0,
        words: [{ id: 'lw-0', text: 'Long intro phrase', startSec: 30.0, endSec: 34.0 }],
      },
      {
        id: 'l-1',
        text: 'Final lyric phrase',
        startSec: 70.0,
        endSec: 72.0,
        stanzaBreakBefore: true,
        frameIndex: 1,
        words: [{ id: 'lw-1', text: 'Final lyric phrase', startSec: 70.0, endSec: 72.0 }],
      },
    ];
    const longTl = buildKaraokePresentationTimeline({
      lines: longLines,
      durationSec: 110.0,
      linesPerFrame: 4,
      title: 'Goodbye Day',
      artist: 'Takao Kisugi',
    });

    const lastLongLyric = longTl.scheduledLines.find((s) => s.line.id === 'l-1');
    assert.ok(lastLongLyric && lastLongLyric.displayEndSec === 75.2, 'Final lyric should hold for 3.2s until 75.2s');

    const outroBanner = longTl.scheduledLines.find((s) => s.bannerKind === 'outro');
    assert.ok(outroBanner, 'Expected --- Outro --- banner for 38s instrumental outro');
    assert.equal(outroBanner.line.text, '------------ Outro ------------');
    assert.equal(outroBanner.displayStartSec, 77.0, 'Outro banner should wait 1.8s after prolonged final lyric');
    assert.ok(longTl.outroCard, 'Expected capped 11s Outro Title/Artist card after --- Outro ---');
    assert.equal(longTl.outroCard.startSec, 95.9);
    assert.equal(longTl.outroCard.endSec, 106.9);
    assert.ok(outroBanner.displayEndSec < longTl.outroCard.startSec);

    // Full 7s Outro Watermark curve on 11s Outro Card (7s lead, 2s fade-in, 3s hold at 50%, 2s fade-out)
    const longOutroEnd = longTl.outroCard.endSec;
    assert.equal(computeOutroWatermarkOpacity(longOutroEnd - 7.0, longTl.outroCard), 0);
    assert.equal(computeOutroWatermarkOpacity(longOutroEnd - 6.0, longTl.outroCard), 0.25);
    assert.equal(computeOutroWatermarkOpacity(longOutroEnd - 3.5, longTl.outroCard), 0.5);
    assert.equal(computeOutroWatermarkOpacity(longOutroEnd - 1.0, longTl.outroCard), 0.25);
    assert.equal(computeOutroWatermarkOpacity(longOutroEnd, longTl.outroCard), 0);

    const bugAtOutro = computeBroadcastBugState(outroBanner.displayStartSec + 1.2, longTl);
    assert.ok(bugAtOutro && bugAtOutro.bannerKind === 'outro' && bugAtOutro.offsetXPercent === 0);
    assert.equal(computeBroadcastBugState(longTl.outroCard.startSec + 1.0, longTl), null);

    // C. Multi-track parity (2 tracks with long intro & long outro)
    const multiTl = buildMultiTrackPresentationTimeline({
      tracks: [
        {
          id: 't0',
          name: 'Main',
          isPrimary: true,
          timingMode: 'paired',
          lines: longLines,
          style: { activeColor: '#3dbeff', fontScale: 1.0, highlightMode: 'sweep' },
        },
        {
          id: 't1',
          name: 'Translation',
          timingMode: 'paired',
          lines: longLines,
          style: { activeColor: '#facc15', fontScale: 0.8, highlightMode: 'sweep' },
        },
      ],
      durationSec: 110.0,
      linesPerFrame: 2,
      title: 'Goodbye Day',
      artist: 'Takao Kisugi',
    });
    assert.ok(multiTl.scheduledLines.find((s) => s.bannerKind === 'intro'));
    assert.ok(multiTl.scheduledLines.find((s) => s.bannerKind === 'outro'));

    // D. ASS generation contains Intro/Outro banners and BroadcastBug \move(...)
    const assLong = generateAssSubtitle({
      title: 'Goodbye Day',
      artist: 'Takao Kisugi',
      lines: longLines,
      options: {
        aspectRatio: '16:9',
        bgColor: '#000000',
        textSize: 32,
        activeColor: '#3dbeff',
        unsungColor: '#ffffff',
        outlineColor: '#004bfa',
        bold: true,
        outline: true,
        hCenter: true,
        vCenter: true,
        linesPerFrame: 4,
        boxLeft: 0.07,
        boxTop: 0.21,
        boxWidth: 0.86,
        boxHeight: 0.58,
      },
      durationSec: 110.0,
      quality: '720p',
    });
    const bs = String.fromCharCode(92);
    assert.ok(assLong.includes('Style: BroadcastBug'));
    assert.ok(assLong.includes(`${bs}move(`));
    assert.ok(assLong.includes(`${bs}fad(850,0)`));
    assert.ok(assLong.includes(`${bs}fad(0,850)`));
    assert.ok(assLong.includes('Intro'));
    assert.ok(assLong.includes('Outro'));

    const ffmpegBin = resolveFfmpegBinary();
    if (ffmpegBin) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaocraft-bug-test-'));
      try {
        const assFile = path.join(tmpDir, 'karaoke.ass');
        const mp4File = path.join(tmpDir, 'out.mp4');
        fs.writeFileSync(assFile, assLong, 'utf8');
        execFileSync(
          ffmpegBin,
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'color=c=0x000000:s=1280x720:r=24:d=1.0',
            '-f',
            'lavfi',
            '-i',
            'anullsrc=r=44100:cl=stereo:d=1.0',
            '-vf',
            'ass=karaoke.ass',
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-shortest',
            mp4File,
          ],
          { cwd: tmpDir, stdio: 'pipe' }
        );
        assert.ok(fs.statSync(mp4File).size > 1000);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });

  it('generates valid ASS karaoke script and renders cleanly through FFmpeg libass', () => {
    assert.equal(hexToAssColor('#004bfa', '00'), '&H00FA4B00');

    const aligned = alignLyricsWithWaveform(
      ['Koi mo nidome nara', 'Sukoshi wa jouzu ni'].join(LF),
      4,
      null,
      50,
      4
    );

    const ass = generateAssSubtitle({
      title: 'Second Love',
      artist: 'Takao Kisugi',
      lines: aligned,
      options: {
        aspectRatio: '4:3',
        bgColor: '#000000',
        textSize: 32,
        activeColor: '#3dbeff',
        unsungColor: '#ffffff',
        outlineColor: '#004bfa',
        bold: true,
        outline: true,
        hCenter: true,
        vCenter: true,
        linesPerFrame: 4,
        boxLeft: 0.07,
        boxTop: 0.21,
        boxWidth: 0.86,
        boxHeight: 0.58,
      },
      durationSec: 4,
      quality: '720p',
    });

    const bs = String.fromCharCode(92);
    assert.ok(ass.includes(`${bs}kf`), 'ASS output must contain \kf karaoke sweep tags');
    assert.ok(ass.includes(`${bs}pos(`), 'ASS output must contain \pos positioning tags');

    const assWithBg = generateAssSubtitle({
      title: 'Second Love',
      artist: 'Takao Kisugi',
      lines: aligned,
      options: {
        aspectRatio: '4:3',
        bgColor: '#000000',
        textSize: 32,
        activeColor: '#3dbeff',
        unsungColor: '#ffffff',
        outlineColor: '#004bfa',
        bold: true,
        outline: true,
        hCenter: true,
        vCenter: true,
        linesPerFrame: 4,
        boxLeft: 0.07,
        boxTop: 0.21,
        boxWidth: 0.86,
        boxHeight: 0.58,
      },
      durationSec: 4,
      quality: '720p',
      hasBackgroundImage: true,
    });
    assert.ok(assWithBg.includes('Style: BgDimmer'), 'ASS with background image must define BgDimmer style');
    assert.ok(assWithBg.includes('Style: CreditWatermark'), 'ASS must define CreditWatermark style');
    assert.ok(assWithBg.includes('Dialogue: 0,0:00:00.00'), 'ASS with background image must emit Layer 0 BgDimmer');
    assert.ok(assWithBg.includes('Dialogue: 1,'), 'ASS with background image must place lyrics on Layer 1');
    assert.ok(!assWithBg.includes(`${OUTRO_WATERMARK_TEXT}`), 'Short 4s test clip has no Outro card, so no watermark');

    const lrc = generateEnhancedLrc({
      title: 'Second Love',
      artist: 'Takao Kisugi',
      lines: aligned,
    });
    assert.ok(lrc.includes('[ti:Second Love]'));
    assert.ok(lrc.includes('<00:'));

    // End-to-end FFmpeg + libass verification if local ffmpeg is installed
    const ffmpegBin = resolveFfmpegBinary();
    if (ffmpegBin) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaocraft-test-'));
      try {
        const assFile = path.join(tmpDir, 'karaoke.ass');
        const mp4File = path.join(tmpDir, 'out.mp4');
        fs.writeFileSync(assFile, ass, 'utf8');

        execFileSync(
          ffmpegBin,
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'color=c=0x000000:s=960x720:r=24:d=1.5',
            '-f',
            'lavfi',
            '-i',
            'anullsrc=r=44100:cl=stereo:d=1.5',
            '-vf',
            'ass=karaoke.ass',
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-shortest',
            mp4File,
          ],
          { cwd: tmpDir, stdio: 'pipe' }
        );

        const stat = fs.statSync(mp4File);
        assert.ok(stat.size > 1000, 'Rendered MP4 file should be non-empty');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });

  it('auto-detects isolated vocal stems vs full song mixes via DSP + filename hints', () => {
    const sr = 22050;
    const durSec = 8;
    const len = sr * durSec;

    // 1. Synthetic isolated vocal: mono centered 440Hz+880Hz phrases with ~45% digital silence
    const vocL = new Float32Array(len);
    const vocR = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const inPhrase = (t >= 1.5 && t <= 3.5) || (t >= 5.0 && t <= 7.2);
      if (inPhrase) {
        const s = 0.35 * Math.sin(2 * Math.PI * 440 * t) + 0.2 * Math.sin(2 * Math.PI * 880 * t);
        vocL[i] = s;
        vocR[i] = s;
      }
    }
    const vocRes = classifyAudioChannels(vocL, vocR, sr, 'My Song.wav');
    assert.equal(vocRes.classification, 'isolated_vocal', `Expected isolated_vocal, got ${JSON.stringify(vocRes)}`);
    assert.ok(vocRes.metrics.subBassRatio < 0.05);
    assert.ok(vocRes.metrics.silenceRatio > 0.35);

    // 2. Synthetic full mix: continuous 60Hz sub-bass + wide stereo instruments (no silent gaps)
    const mixL = new Float32Array(len);
    const mixR = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const bass = 0.55 * Math.sin(2 * Math.PI * 60 * t);
      const guitarL = 0.3 * Math.sin(2 * Math.PI * 330 * t);
      const synthR = 0.3 * Math.sin(2 * Math.PI * 523 * t + 0.9);
      mixL[i] = bass + guitarL;
      mixR[i] = bass + synthR;
    }
    const mixRes = classifyAudioChannels(mixL, mixR, sr, 'Artist - Hit Song.mp3');
    assert.equal(mixRes.classification, 'full_mix', `Expected full_mix, got ${JSON.stringify(mixRes)}`);
    assert.ok(mixRes.metrics.subBassRatio > 0.14);
    assert.ok(mixRes.metrics.silenceRatio < 0.05);

    // 3. Filename hint helper distinguishes vocal tags from backing/instrumental/normal names
    assert.equal(detectVocalFilenameHint('Song (Vocals).wav'), 'vocal');
    assert.equal(detectVocalFilenameHint('Track_vocals.flac'), 'vocal');
    assert.equal(detectVocalFilenameHint('Track_vocals_backing.flac'), 'none');
    assert.equal(detectVocalFilenameHint('Vocaloid - World Is Mine.mp3'), 'none');
    assert.equal(detectVocalFilenameHint('Artist - Song_instrumental.flac'), 'none');

    // 4. Strong full-mix DSP still overrides an accidental vocal filename tag
    const overrideRes = classifyAudioChannels(mixL, mixR, sr, 'Song (Vocals).mp3');
    assert.equal(overrideRes.classification, 'full_mix');
  });

  it('tokenizes unspaced CJK without artificial spaces and aligns paired tracks 1-to-1 and proportionally', () => {
    const cjkTokens = tokenizeLineWithSpacing('我們今生有緣');
    assert.equal(cjkTokens.length, 6);
    assert.ok(cjkTokens.every((t) => t.spaceAfter === false), 'CJK chars must have spaceAfter=false');

    const mixedTokens = tokenizeLineWithSpacing('Goodbye Day さよなら');
    assert.equal(mixedTokens[0].text, 'Goodbye');
    assert.equal(mixedTokens[0].spaceAfter, true);
    assert.equal(mixedTokens[1].text, 'Day');
    assert.equal(mixedTokens[1].spaceAfter, true);
    assert.equal(mixedTokens[2].text, 'さ');
    assert.equal(mixedTokens[2].spaceAfter, false);

    // 1-to-1 syllable-to-character paired alignment (6 Pinyin syllables <-> 6 Hanzi chars)
    const primary = alignLyricsWithWaveform(
      ['Wo men jin sheng you yuan', 'Peng you a'].join(LF),
      10,
      null,
      50,
      2
    );
    const pairedHanzi = alignPairedTrackToPrimary(
      ['我們今生有緣', '朋友啊'].join(LF),
      primary,
      null,
      50,
      2
    );

    assert.equal(pairedHanzi.length, 2);
    assert.equal(pairedHanzi[0].words.length, 6);
    assert.equal(pairedHanzi[0].words[0].startSec, primary[0].words[0].startSec);
    assert.equal(pairedHanzi[0].words[5].endSec, primary[0].words[5].endSec);
    assert.ok(pairedHanzi[0].words.every((w) => w.spaceAfter === false));

    // Proportional paired alignment + silent placeholder '-'
    const pairedTagalog = alignPairedTrackToPrimary(
      ['Nais ko sanang malaman mo', '-'].join(LF),
      primary,
      null,
      50,
      2
    );
    assert.equal(pairedTagalog.length, 2);
    assert.equal(pairedTagalog[0].startSec, primary[0].startSec);
    assert.equal(pairedTagalog[0].endSec, primary[0].endSec);
    assert.equal(pairedTagalog[1].text, '');
    assert.equal(pairedTagalog[1].words.length, 0);
  });

  it('schedules 2-3 paired and independent duet tracks with max 2 slots, simultaneous lookahead, and multi-style ASS', () => {
    const primaryLines = [
      {
        id: 'p-0',
        text: 'Wo men jin sheng',
        startSec: 10.0,
        endSec: 13.0,
        stanzaBreakBefore: false,
        frameIndex: 0,
        words: [
          { id: 'pw-0', text: 'Wo', startSec: 10.0, endSec: 10.8, spaceAfter: true },
          { id: 'pw-1', text: 'men', startSec: 10.8, endSec: 11.5, spaceAfter: true },
          { id: 'pw-2', text: 'jin', startSec: 11.5, endSec: 12.2, spaceAfter: true },
          { id: 'pw-3', text: 'sheng', startSec: 12.2, endSec: 13.0, spaceAfter: true },
        ],
      },
      {
        id: 'p-1',
        text: 'Zhi yao bi ci',
        startSec: 13.5,
        endSec: 16.5,
        stanzaBreakBefore: false,
        frameIndex: 0,
        words: [
          { id: 'pw-4', text: 'Zhi', startSec: 13.5, endSec: 14.3, spaceAfter: true },
          { id: 'pw-5', text: 'yao', startSec: 14.3, endSec: 15.0, spaceAfter: true },
          { id: 'pw-6', text: 'bi', startSec: 15.0, endSec: 15.7, spaceAfter: true },
          { id: 'pw-7', text: 'ci', startSec: 15.7, endSec: 16.5, spaceAfter: false },
        ],
      },
      {
        id: 'p-2',
        text: 'Peng you a',
        startSec: 18.0,
        endSec: 21.0,
        stanzaBreakBefore: true,
        frameIndex: 1,
        words: [{ id: 'pw-8', text: 'Peng you a', startSec: 18.0, endSec: 21.0, spaceAfter: false }],
      },
    ];

    const hanziLines = alignPairedTrackToPrimary(
      ['我們今生', '只要彼此', '朋友啊'].join(LF),
      primaryLines,
      null,
      50,
      2
    );
    const transLines = alignPairedTrackToPrimary(
      ['Our fate in this life', 'As long as we stay true', 'My dear friend'].join(LF),
      primaryLines,
      null,
      50,
      2
    );

    const tracks = [
      {
        id: 'track-0',
        name: 'Pinyin',
        timingMode: 'paired' as const,
        lines: primaryLines,
        style: { activeColor: '#3dbeff', fontScale: 1.0, highlightMode: 'sweep' as const },
      },
      {
        id: 'track-1',
        name: '中文',
        timingMode: 'paired' as const,
        lines: hanziLines,
        style: { activeColor: '#facc15', fontScale: 0.8, highlightMode: 'sweep' as const },
      },
      {
        id: 'track-2',
        name: 'English',
        timingMode: 'paired' as const,
        lines: transLines,
        style: { activeColor: '#34d399', fontScale: 0.72, highlightMode: 'line' as const },
      },
    ];

    // 1. Default Sectioned Layout (Top = Track 0 lines 1-2, Middle = Track 1 lines 1-2, Bottom = Track 2 lines 1-2)
    const multiTl = buildMultiTrackPresentationTimeline({
      tracks,
      durationSec: 30,
      linesPerFrame: 4,
      title: 'Jin Sheng Yuan',
      artist: 'Chuan Zi',
    });

    const at11 = multiTl.scheduledLines.filter(
      (s) => 11.0 >= s.displayStartSec && 11.0 <= s.displayEndSec
    );
    // 2 slots * 3 tracks = 6 visible lines simultaneously
    assert.equal(at11.length, 6);
    assert.ok(at11.every((s) => s.totalSlots <= 2));
    assert.ok(at11.every((s) => s.layoutMode === 'sections'));

    // All 3 tracks in Slot 0 share identical displayStartSec / displayEndSec
    const slot0At11 = at11.filter((s) => s.slotIndex === 0);
    assert.equal(slot0At11.length, 3);
    assert.equal(slot0At11[0].displayStartSec, slot0At11[1].displayStartSec);
    assert.equal(slot0At11[0].displayEndSec, slot0At11[2].displayEndSec);

    // Verify Top section (line 0, line 1) < Middle section (line 0, line 1) < Bottom section (line 0, line 1)
    const yByTrackAndSlot = (tIdx: number, sIdx: number) => {
      const item = at11.find((s) => s.trackIndex === tIdx && s.slotIndex === sIdx)!;
      return computeScheduledLineTopPercent(item);
    };
    const topL0 = yByTrackAndSlot(0, 0);
    const topL1 = yByTrackAndSlot(0, 1);
    const midL0 = yByTrackAndSlot(1, 0);
    const midL1 = yByTrackAndSlot(1, 1);
    const botL0 = yByTrackAndSlot(2, 0);
    const botL1 = yByTrackAndSlot(2, 1);
    assert.ok(topL0 < topL1 && topL1 < midL0 && midL0 < midL1 && midL1 < botL0 && botL0 < botL1);
    assert.ok(midL0 - topL1 > topL1 - topL0, 'Gap between Top & Middle sections must exceed intra-section spacing');
    assert.ok(botL0 - midL1 > midL1 - midL0, 'Gap between Middle & Bottom sections must exceed intra-section spacing');

    // Reordered tabs: move primary track to Middle (index 1), e.g. [Japanese, Romaji(Main), Tagalog]
    const reorderedTracks = [
      { ...tracks[1], isPrimary: false },
      { ...tracks[0], isPrimary: true },
      { ...tracks[2], isPrimary: false },
    ];
    const reorderedTl = buildMultiTrackPresentationTimeline({
      tracks: reorderedTracks,
      durationSec: 30,
      linesPerFrame: 2,
      multiTrackLayout: 'sections',
    });
    const reorderedAt11 = reorderedTl.scheduledLines.filter(
      (s) => 11.0 >= s.displayStartSec && 11.0 <= s.displayEndSec
    );
    const reorderedByY = [...reorderedAt11].sort(
      (a, b) => computeScheduledLineTopPercent(a) - computeScheduledLineTopPercent(b)
    );
    assert.deepEqual(
      reorderedByY.map((s) => s.trackId),
      ['track-1', 'track-1', 'track-0', 'track-0', 'track-2', 'track-2'],
      'Reordered tabs must render Top=track-1, Middle=track-0(Main), Bottom=track-2'
    );

    // 2. Grouped Layout (multiTrackLayout: 'grouped'): Slot 0 subRows < Slot 1 subRows
    const groupedTl = buildMultiTrackPresentationTimeline({
      tracks,
      durationSec: 30,
      linesPerFrame: 4,
      multiTrackLayout: 'grouped',
    });
    const groupedAt11 = groupedTl.scheduledLines.filter(
      (s) => 11.0 >= s.displayStartSec && 11.0 <= s.displayEndSec
    );
    const slot0Tops = groupedAt11
      .filter((s) => s.slotIndex === 0)
      .sort((a, b) => (a.subRowIndex ?? 0) - (b.subRowIndex ?? 0))
      .map((s) => computeScheduledLineTopPercent(s));
    const slot1Tops = groupedAt11
      .filter((s) => s.slotIndex === 1)
      .sort((a, b) => (a.subRowIndex ?? 0) - (b.subRowIndex ?? 0))
      .map((s) => computeScheduledLineTopPercent(s));
    assert.ok(slot0Tops[0] < slot0Tops[1] && slot0Tops[1] < slot0Tops[2]);
    assert.ok(slot0Tops[2] + 8 < slot1Tops[0], 'Expected clear gap between Slot 0 bundle and Slot 1 bundle');

    // Lookahead at 15.5s (3s before p-2 at 18.0s = 15.0s): all 3 tracks of p-2 swap simultaneously into Slot 0!
    const slot0At15_5 = multiTl.scheduledLines.filter(
      (s) => s.slotIndex === 0 && 15.5 >= s.displayStartSec && 15.5 <= s.displayEndSec
    );
    assert.equal(slot0At15_5.length, 3);
    assert.deepEqual(
      slot0At15_5.map((s) => s.line.text),
      ['Peng you a', '朋友啊', 'My dear friend']
    );

    // Independent Duet test: overlapping parts render simultaneously in Slot 0 and Slot 1
    const duetTracks = [
      tracks[0],
      {
        id: 'track-1',
        name: 'Female',
        timingMode: 'independent' as const,
        lines: [
          {
            id: 'f-0',
            text: 'Female harmony',
            startSec: 10.5,
            endSec: 12.8,
            stanzaBreakBefore: false,
            frameIndex: 0,
            words: [
              { id: 'fw-0', text: 'Female', startSec: 10.5, endSec: 11.4, spaceAfter: true },
              { id: 'fw-1', text: 'harmony', startSec: 11.4, endSec: 12.8, spaceAfter: false },
            ],
          },
        ],
        style: { activeColor: '#f472b6', fontScale: 1.0, highlightMode: 'sweep' as const },
      },
    ];
    const duetTl = buildMultiTrackPresentationTimeline({
      tracks: duetTracks,
      durationSec: 30,
      linesPerFrame: 2,
    });
    const duetAt11 = duetTl.scheduledLines.filter(
      (s) => 11.0 >= s.displayStartSec && 11.0 <= s.displayEndSec
    );
    assert.ok(duetAt11.some((s) => s.trackIndex === 0 && s.slotIndex === 0));
    assert.ok(duetAt11.some((s) => s.trackIndex === 1 && s.slotIndex === 1));

    // ASS generation & FFmpeg render check
    const multiAss = generateAssSubtitle({
      title: 'Jin Sheng Yuan',
      artist: 'Chuan Zi',
      lines: primaryLines,
      tracks,
      options: {
        aspectRatio: '16:9',
        bgColor: '#000000',
        textSize: 40,
        activeColor: '#3dbeff',
        unsungColor: '#ffffff',
        outlineColor: '#004bfa',
        bold: true,
        outline: true,
        hCenter: true,
        vCenter: true,
        linesPerFrame: 2,
        boxLeft: 0.07,
        boxTop: 0.21,
        boxWidth: 0.86,
        boxHeight: 0.58,
      },
      durationSec: 30,
      quality: '720p',
    });

    assert.ok(multiAss.includes('Style: Karaoke,'));
    assert.ok(multiAss.includes('Style: Karaoke1,'));
    assert.ok(multiAss.includes('Style: Karaoke2,'));
    // CJK characters in ASS must NOT have artificial spaces between them
    const bs = String.fromCharCode(92);
    assert.ok(!multiAss.includes(`我 ${bs}kf`), 'CJK characters must not have spaces inserted between tokens');

    // v3 Project JSON validation round-trip
    const v3Json = JSON.stringify({
      app: 'KaraoCraft',
      version: 3,
      title: 'Jin Sheng Yuan',
      rawLyrics: 'Wo men jin sheng',
      options: { aspectRatio: '16:9', linesPerFrame: 2 },
      lines: primaryLines,
      tracks: tracks.map((t) => ({
        id: t.id,
        name: t.name,
        timingMode: t.timingMode,
        rawLyrics: 'test',
        style: t.style,
        lines: t.lines,
      })),
    });
    const parsedV3 = parseAndValidateProjectJson(v3Json);
    assert.equal(parsedV3.tracks?.length, 3);
  });

  const BASE_OPTIONS = {
    aspectRatio: '16:9' as const,
    bgColor: '#000000',
    textSize: 32,
    activeColor: '#3dbeff',
    unsungColor: '#ffffff',
    outlineColor: '#004bfa',
    bold: true,
    outline: true,
    hCenter: true,
    vCenter: true,
    linesPerFrame: 2,
    boxLeft: 0.07,
    boxTop: 0.21,
    boxWidth: 0.86,
    boxHeight: 0.58,
  };

  function parseAssTimeToCs(ts: string): number {
    const [h, m, s] = ts.split(':');
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 100);
  }

  it('prevents cumulative \\kf drift across sub-10ms gaps in ASS export', () => {
    const lineStart = 1.0;
    const words = Array.from({ length: 12 }, (_, idx) => ({
      id: `w-${idx}`,
      text: `la${idx}`,
      // Fractional millisecond timestamps with tiny 3ms gaps that used to accumulate drift
      startSec: lineStart + idx * 0.254 + (idx > 0 ? 0.003 : 0),
      endSec: lineStart + (idx + 1) * 0.254,
    }));
    const ass = generateAssSubtitle({
      title: 'Drift Test',
      artist: 'Test Artist',
      options: BASE_OPTIONS,
      durationSec: 20.0,
      lines: [
        {
          id: 'l-0',
          frameIndex: 0,
          text: words.map((w) => w.text).join(' '),
          startSec: words[0].startSec,
          endSec: words[words.length - 1].endSec,
          words,
        },
      ],
    });

    const dialogueLine = ass.split('\n').find((l) => l.startsWith('Dialogue:') && l.includes('\\kf'));
    assert.ok(dialogueLine, 'Expected a Dialogue line with \\kf tags');
    const parts = dialogueLine.split(',');
    const dialogueStartCs = parseAssTimeToCs(parts[1]);
    const kfMatches = [...dialogueLine.matchAll(/\\k[fo]?(\d+)/g)];
    assert.ok(kfMatches.length >= words.length);
    const totalEmittedCs = kfMatches.reduce((sum, m) => sum + Number(m[1]), 0);
    const wordEndCs = Math.round(words[words.length - 1].endSec * 100);
    assert.equal(
      totalEmittedCs,
      wordEndCs - dialogueStartCs,
      `Total emitted \\kf centiseconds (${totalEmittedCs}) must match line end minus dialogue start (${wordEndCs - dialogueStartCs})`
    );
  });

  it('applies static \\1c BGR conversion, Intro glow \\3c, escapes ASS text, and clamps short fades', () => {
    assert.equal(hexToAssColor('#ff3366'), '&H006633FF');
    assert.equal(hexToAssColor('#abc'), '&H00CCBBAA');
    assert.equal(hexToAssColor('#12ab34', ''), '&H34AB12');
    assert.equal(computeFadeOpacity(0.5, 0.2, 0.8, 0.25, 0.25), 1.0);
    assert.ok(Math.abs(computeFadeOpacity(0.5, 0.2, 0.8, 0.5, 0.5) - 0.6) < 1e-6);
    assert.ok(computeFadeOpacity(0.5, 0.0, 1.0, 0.85, 0.85) <= 1.0);
    // Midpoint of symmetric overlapping fade (in=0.85, out=0.85 over 1.0s) uses min(0.5/0.85, 0.5/0.85) < 1
    assert.ok(computeFadeOpacity(0.5, 0.0, 1.0, 0.85, 0.85) < 0.65);

    const staticLines = [
      {
        id: 'l-0',
        frameIndex: 0,
        text: 'Path C:\\foo\nbar',
        startSec: 15.0,
        endSec: 18.0,
        words: [
          { id: 'w-0', text: 'Path', startSec: 15.0, endSec: 16.0 },
          { id: 'w-1', text: 'C:\\foo\nbar', startSec: 16.0, endSec: 18.0 },
        ],
      },
    ];
    const sweepLines = [
      {
        id: 'l-1',
        frameIndex: 0,
        text: 'Harmonies',
        startSec: 19.0,
        endSec: 21.0,
        words: [{ id: 'w-2', text: 'Harmonies', startSec: 19.0, endSec: 21.0 }],
      },
    ];

    const ass = generateAssSubtitle({
      title: 'Edge & Glow \\ {test}\nNext',
      artist: 'Someone',
      options: {
        ...BASE_OPTIONS,
        activeColor: '#ff00aa',
        unsungColor: '#12ab34',
        outlineColor: '#000000',
      },
      durationSec: 40.0,
      lines: staticLines,
      tracks: [
        {
          id: 't-static',
          name: 'Main Static',
          isPrimary: true,
          timingMode: 'duet',
          style: { activeColor: '#ff00aa', fontScale: 1.0, highlightMode: 'static' },
          lines: staticLines,
        },
        {
          id: 't-sweep',
          name: 'Backing Sweep',
          timingMode: 'duet',
          style: { activeColor: '#3dbeff', fontScale: 0.9, highlightMode: 'sweep' },
          lines: sweepLines,
        },
      ],
    });

    const bs = String.fromCharCode(92);
    assert.ok(ass.includes(`${bs}1c&H34AB12&`), 'Static fillStyle must convert #12ab34 -> &H34AB12&');
    const staticDialogue = ass.split('\n').find((l) => l.includes('Path C:'));
    assert.ok(staticDialogue, 'Expected static dialogue line in ASS output');
    assert.ok(!staticDialogue.includes(`${bs}kf`), 'Static dialogue line must not emit \\kf sweep tags');
    assert.ok(ass.includes(`${bs}3c&HAA00FF&`), 'Intro title glow must convert #ff00aa -> &HAA00FF&');
    assert.ok(!staticDialogue.includes('bar\n'), 'Newlines inside Dialogue text must be escaped');
    assert.ok(!staticDialogue.includes('{test}'), 'Unescaped braces inside Dialogue text must be neutralized');
  });

  it('keeps Banner ASS style intact when primaryTrackIndex > 0', () => {
    const makeLines = (prefix: string) => [
      {
        id: `${prefix}-0`,
        frameIndex: 0,
        text: `${prefix} line`,
        startSec: 25.0,
        endSec: 28.0,
        words: [{ id: `${prefix}-w0`, text: prefix, startSec: 25.0, endSec: 28.0 }],
      },
    ];
    const primaryLines = makeLines('MainTrack');
    const ass = generateAssSubtitle({
      title: 'Reordered Main',
      artist: 'Duet Duo',
      options: BASE_OPTIONS,
      durationSec: 60.0,
      lines: primaryLines,
      tracks: [
        {
          id: 't-sec',
          name: 'Secondary',
          isPrimary: false,
          timingMode: 'duet',
          style: { activeColor: '#ff70e2', fontScale: 0.9, highlightMode: 'sweep' },
          lines: makeLines('Secondary'),
        },
        {
          id: 't-main',
          name: 'Main',
          isPrimary: true,
          timingMode: 'independent',
          style: { activeColor: '#3dbeff', fontScale: 1.0, highlightMode: 'sweep' },
          lines: primaryLines,
        },
      ],
    });

    assert.ok(ass.includes('Style: Banner,'), 'Separate Banner style must always exist');
    const introBannerDialogue = ass
      .split('\n')
      .find((l) => l.startsWith('Dialogue:') && l.includes('Intro') && l.includes(',Banner,'));
    assert.ok(
      introBannerDialogue,
      'Expected Intro banner Dialogue line using Banner style regardless of primary track index'
    );
  });

  it('deduplicates adjacent blank lines and emits closing <end> timestamps in multi-track LRC', () => {
    const lrc = generateEnhancedLrc({
      title: 'LRC Multi',
      artist: 'Artist',
      lines: [],
      tracks: [
        {
          id: 't0',
          name: 'Singer A',
          timingMode: 'duet',
          rawLyrics: 'Hello',
          style: {
            activeColor: '#3dbeff',
            inactiveColor: '#ffffff',
            fontName: 'Helvetica Neue',
            outlineWidth: 4,
            fillStyle: 'wipe',
          },
          lines: [
            {
              id: 'a0',
              frameIndex: 0,
              text: 'Hello',
              startSec: 1.0,
              endSec: 2.0,
              words: [{ id: 'aw0', text: 'Hello', startSec: 1.0, endSec: 2.0 }],
            },
            {
              id: 'a1',
              frameIndex: 1,
              text: 'World',
              startSec: 2.5,
              endSec: 4.0,
              words: [{ id: 'aw1', text: 'World', startSec: 2.5, endSec: 4.0 }],
            },
          ],
        },
        {
          id: 't1',
          name: 'Singer B',
          timingMode: 'duet',
          rawLyrics: 'Echo',
          style: {
            activeColor: '#ff70e2',
            inactiveColor: '#ffffff',
            fontName: 'Helvetica Neue',
            outlineWidth: 4,
            fillStyle: 'wipe',
          },
          lines: [
            {
              id: 'b0',
              frameIndex: 2,
              text: 'Echo',
              startSec: 6.0,
              endSec: 7.5,
              words: [{ id: 'bw0', text: 'Echo', startSec: 6.0, endSec: 7.5 }],
            },
          ],
        },
      ],
    });

    const lines = lrc.split('\n');
    for (let i = 1; i < lines.length; i++) {
      assert.ok(!(lines[i] === '' && lines[i - 1] === ''), 'LRC must not contain consecutive blank lines');
    }
    assert.ok(lrc.includes('<00:02.00>'), 'Expected closing timestamp <00:02.00> for Hello');
    assert.ok(lrc.includes('<00:07.50>'), 'Expected closing timestamp <00:07.50> for Echo');
  });

  it('weights Japanese prolonged marks/small kana and preserves opening CJK brackets & U+3000 spacing', () => {
    assert.ok(estimateWordWeight('ー') < estimateWordWeight('あ'), 'ー must weigh less than a full kana');
    const spaced = tokenizeLineWithSpacing('「愛」\u3000コーヒー\u3000ちょっと');
    const texts = spaced.map((t) => t.text);
    assert.ok(texts.includes('「愛」'), `Expected 「愛」 kept together, got ${JSON.stringify(texts)}`);
    assert.ok(texts.includes('コー'), `Expected コー grouped together, got ${JSON.stringify(texts)}`);
    assert.ok(texts.includes('ちょっ'), `Expected ちょっ grouped together, got ${JSON.stringify(texts)}`);
    const lastToken = spaced[spaced.length - 1];
    assert.equal(lastToken.spaceAfter, false);
    assert.equal(spaced[0].spaceAfter, true, 'Ideographic space U+3000 must count as trailing space');
  });

  it('uses DP alignment to recover from skipped/extra forced words and clamps short waveforms cleanly', () => {
    const raw = 'First line words\nSecond line words';
    // Simulate aligner skipping "line" in the first line and inserting an extra "um" noise token
    const aligned = alignLyricsWithForcedWords(raw, [
      { text: 'First', start: 1.0, end: 1.4 },
      { text: 'um', start: 1.4, end: 1.5 },
      { text: 'words', start: 1.6, end: 2.0 },
      { text: 'Second', start: 3.0, end: 3.5 },
      { text: 'line', start: 3.5, end: 4.0 },
      { text: 'words', start: 4.0, end: 4.5 },
    ]);

    assert.equal(aligned.length, 2);
    assert.deepEqual(
      aligned[0].words.map((w) => w.text),
      ['First', 'line', 'words']
    );
    // "Second" must remain aligned near 3.0s rather than shifting left after the mismatch
    assert.ok(Math.abs(aligned[1].words[0].startSec - 3.0) < 0.15);
    assert.ok(aligned[0].words.every((w) => Number.isFinite(w.startSec) && w.endSec > w.startSec));

    // Short 2-second waveform must not invert or overflow duration
    const shortEnv = new Float32Array(100).fill(0.5);
    const shortAligned = alignLyricsWithWaveform('One two\nThree four', 2.0, shortEnv, 50);
    for (const ln of shortAligned) {
      assert.ok(ln.startSec >= 0 && ln.endSec <= 2.0 + 1e-6);
      assert.ok(ln.startSec < ln.endSec);
    }
  });

  it('recognizes vocals.wav stem hint and falls back cleanly on near-silent tracks', () => {
    const mono = new Float32Array(44100 * 2); // silent 2s buffer
    const stemHint = detectVocalFilenameHint('song_(Vocals)_htdemucs.wav');
    const plainVocals = detectVocalFilenameHint('vocals.wav');
    assert.equal(stemHint, 'vocal');
    assert.equal(plainVocals, 'vocal');

    const silentResult = classifyAudioChannels(mono, null, 44100, 'quiet.wav');
    assert.equal(silentResult.classification, 'isolated_vocal');
  });

  it('validates deep project JSON word timings and relative project folder paths', () => {
    const validRelativeJson = JSON.stringify({
      app: 'KaraoCraft',
      version: 3,
      title: 'Portable Project',
      vocalPath: './vocal_main.flac',
      rawLyrics: 'Hello world',
      options: { aspectRatio: '16:9', linesPerFrame: 2 },
      lines: [
        {
          id: 'l0',
          frameIndex: 0,
          text: 'Hello world',
          startSec: 1.0,
          endSec: 2.5,
          words: [
            { id: 'w0', text: 'Hello', startSec: 1.0, endSec: 1.7 },
            { id: 'w1', text: 'world', startSec: 1.7, endSec: 2.5 },
          ],
        },
      ],
    });
    const parsed = parseAndValidateProjectJson(validRelativeJson);
    assert.equal(parsed.vocalPath, './vocal_main.flac');

    const badWordsJson = JSON.stringify({
      app: 'KaraoCraft',
      version: 2,
      lines: [
        {
          id: 'l0',
          frameIndex: 0,
          text: 'Broken',
          startSec: 1.0,
          endSec: 2.0,
          words: [{ id: 'w0', text: 'Broken', startSec: 'NaN', endSec: 2.0 }],
        },
      ],
    });
    assert.throws(() => parseAndValidateProjectJson(badWordsJson));
  });

  it('manages KaraokeAudioEngine mixer state, limiter routing, primaryTrackId, and reset lifecycle', async () => {
    const makeMockParam = (v: number) => ({
      value: v,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      setTargetAtTime() {},
      cancelScheduledValues() {},
    });
    let suspended = false;
    const mockCtx = {
      state: 'running',
      currentTime: 0,
      destination: {},
      suspend: async () => {
        suspended = true;
      },
      resume: async () => {
        suspended = false;
      },
      createGain: () => ({
        gain: makeMockParam(1),
        connect() {},
        disconnect() {},
      }),
      createDynamicsCompressor: () => ({
        threshold: makeMockParam(-1.5),
        knee: makeMockParam(4),
        ratio: makeMockParam(12),
        attack: makeMockParam(0.002),
        release: makeMockParam(0.08),
        connect() {},
        disconnect() {},
      }),
      createBufferSource: () => ({
        buffer: null,
        playbackRate: makeMockParam(1),
        onended: null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      }),
      decodeAudioData: async () => ({
        duration: 12.0,
        sampleRate: 44100,
        numberOfChannels: 1,
        length: 44100 * 12,
        getChannelData: () => new Float32Array(44100),
      }),
    } as unknown as AudioContext;

    const engine = new KaraokeAudioEngine(() => mockCtx);
    assert.equal(engine.shouldEngageLimiter(), false);
    engine.setPrimaryTrackId('track-custom');
    assert.equal(engine.isPlaying(), false);

    // Loading vocal decodes without cloning huge buffers or throwing
    const fakeWav = {
      name: 'vocals.wav',
      arrayBuffer: async () => new ArrayBuffer(16),
    } as unknown as File;
    const decoded = await engine.loadVocalFile(fakeWav);
    assert.equal(decoded.duration, 12.0);
    assert.equal(decoded.classification.classification, 'isolated_vocal');

    engine.reset();
    assert.equal(suspended, true);
    assert.equal(engine.getCurrentTime(), 0);
  });

  it('normalizes curated karaoke fonts, keeps banners and title/artist in Helvetica Neue, and renders cleanly via libass', () => {
    assert.equal(DEFAULT_KARAOKE_FONT, 'Helvetica Neue');
    assert.ok(KARAOKE_FONTS.length >= 10);
    assert.equal(normalizeKaraokeFont('Arial Rounded MT Bold'), 'Arial Rounded MT Bold');
    assert.equal(normalizeKaraokeFont('Hiragino Maru Gothic ProN'), 'Hiragino Maru Gothic ProN');
    assert.equal(normalizeKaraokeFont('Songti SC'), 'Songti SC');
    assert.equal(normalizeKaraokeFont('Comic Sans MS'), DEFAULT_KARAOKE_FONT);
    assert.equal(normalizeKaraokeFont('Bad,Font\nInject'), DEFAULT_KARAOKE_FONT);
    assert.equal(normalizeKaraokeFont(''), DEFAULT_KARAOKE_FONT);

    const makeLines = (idPrefix: string, text: string) => [
      {
        id: `${idPrefix}-l0`,
        frameIndex: 0,
        text,
        startSec: 16.0,
        endSec: 19.0,
        words: [{ id: `${idPrefix}-w0`, text, startSec: 16.0, endSec: 19.0 }],
      },
    ];

    const primaryLines = makeLines('main', 'さくら');
    const ass = generateAssSubtitle({
      title: 'Sakura Duet',
      artist: 'DUO',
      options: BASE_OPTIONS,
      durationSec: 45.0,
      lines: primaryLines,
      tracks: [
        {
          id: 't-sub',
          name: 'Romaji',
          isPrimary: false,
          timingMode: 'duet',
          style: {
            activeColor: '#facc15',
            fontScale: 0.85,
            highlightMode: 'sweep',
            fontFamily: 'Arial Rounded MT Bold',
          },
          lines: makeLines('sub', 'Sa ku ra'),
        },
        {
          id: 't-main',
          name: 'Lyrics',
          isPrimary: true,
          timingMode: 'paired',
          style: {
            activeColor: '#3dbeff',
            fontScale: 1.0,
            highlightMode: 'sweep',
            fontFamily: 'Hiragino Maru Gothic ProN',
          },
          lines: primaryLines,
        },
      ],
    });

    assert.ok(ass.includes('Style: Karaoke,Arial Rounded MT Bold,'));
    assert.ok(ass.includes('Style: Karaoke1,Hiragino Maru Gothic ProN,'));
    assert.ok(ass.includes('Style: Banner,Helvetica Neue,'));
    assert.ok(ass.includes('Style: TitleCard,Helvetica Neue,'));
    assert.ok(ass.includes('Style: ArtistCard,Helvetica Neue,'));
    assert.ok(ass.includes('Style: IntroBrand,Snell Roundhand,'));
    assert.ok(ass.includes('Style: BroadcastBug,Snell Roundhand,'));

    const ffmpegBin = resolveFfmpegBinary();
    if (ffmpegBin) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaocraft-font-test-'));
      try {
        const assFile = path.join(tmpDir, 'fonts.ass');
        const mp4File = path.join(tmpDir, 'fonts.mp4');
        fs.writeFileSync(assFile, ass, 'utf8');
        execFileSync(
          ffmpegBin,
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'color=c=black:s=640x360:d=2:r=24',
            '-vf',
            `ass=${assFile.replace(/:/g, '\\:')}`,
            '-c:v',
            'libx264',
            '-t',
            '2',
            mp4File,
          ],
          { stdio: 'pipe' }
        );
        assert.ok(fs.existsSync(mp4File) && fs.statSync(mp4File).size > 1024);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });
});
