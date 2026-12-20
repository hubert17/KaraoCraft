import { defineStore } from 'pinia';
import { ref, computed, watch, markRaw } from 'vue';
import {
  getStudioTransport,
  hasStudioBackendRef,
  initPlatformRuntime,
  invokeBackend,
  isDesktopHostRef,
} from '@/services/platform';
import {
  exportWebProjectZip,
  fetchWebAssetAsFile,
  importWebProjectZip,
  type WebZipAssetInput,
} from '@/services/webBackend';
import { audioEngine, fileToBase64, type AudioMixMode } from '../services/audioEngine';
import type { AudioSourceClassification } from '../services/audioClassifier';
import {
  alignLyricsWithWaveform,
  alignLyricsWithForcedWords,
  alignPairedTrackToPrimary,
  assignFramesToLines,
  parseRawLyrics,
  rescaleLineWordsToWindow,
  resyncWordsWithinLines,
  type AlignedLyricLine,
  type TrackTimingMode,
  type TrackVisualStyle,
} from '../services/alignmentEngine';
import {
  applyLyricsOffset,
  generateAssSubtitle,
  generateEnhancedLrc,
  getResolutionDimensions,
  parseAndValidateProjectJson,
  triggerBrowserDownload,
  type KaraokeVisualOptions,
  type PresentationTrackInput,
  type SerializedLyricsTrack,
} from '../services/subtitleExporter';
import { DEFAULT_KARAOKE_FONT, normalizeKaraokeFont } from '../services/karaokeFonts';

export interface LyricsTrack {
  id: string;
  name: string;
  isPrimary: boolean;
  timingMode: TrackTimingMode;
  rawLyrics: string;
  syncedLyricsSnapshot: string;
  vocalSyncedKey: string;
  lines: AlignedLyricLine[];
  vocalFile: File | null;
  vocalFileName: string;
  vocalFilePath: string;
  waveformPeaks: Float32Array | null;
  peaksPerSecond: number;
  rmsEnvelope: Float32Array | null;
  rmsHz: number;
  vocalDuration: number;
  detectedAudioType: AudioSourceClassification | null;
  needsStemSeparation: boolean;
  isSeparatingStems: boolean;
  audioError: string | null;
  isDecodingAudio: boolean;
  style: TrackVisualStyle;
}

export type AppScreen = 'setup' | 'editor';
export type EditorTab = 'basics' | 'options' | 'line-timings' | 'word-timings' | 'video';

export type SeparationQuality = 'fast' | 'max';
export type MelodyGuideStyle = 'none' | 'flute' | 'synth';

export interface SystemCapabilities {
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  libassAvailable: boolean;
  alignerAvailable: boolean;
  alignerEngine: string | null;
  separatorAvailable: boolean;
}

interface OpenedProjectFile {
  filePath: string;
  content: string;
  isEphemeral?: boolean;
  sourceDir?: string | null;
}

interface LocalFileMeta {
  filePath: string;
  fileName: string;
  mimeType: string;
}

interface CopiedAssetResult {
  role: string;
  trackIndex: number | null;
  fileName: string;
  relativePath: string;
  absolutePath: string;
}

interface SaveProjectFolderResponse {
  projectFilePath: string;
  folderPath: string;
  copiedAssets: CopiedAssetResult[];
}

const LF = String.fromCharCode(10);
const CR = String.fromCharCode(13);

export const showAboutModalRef = ref(false);
export const showFirstRunSetupRef = ref(false);

export const useProjectStore = defineStore('project', () => {
  // Navigation & Modals
  const screen = ref<AppScreen>('setup');
  const activeTab = ref<EditorTab>('line-timings');
  const showResyncModal = ref(false);
  const showAboutModal = showAboutModalRef;
  const showFirstRunSetupModal = showFirstRunSetupRef;

  // System Capabilities (Desktop Tauri or Embedded Web Server)
  const isDesktopEnv = isDesktopHostRef;
  const isTauriEnv = isDesktopHostRef;
  const hasBackendEnv = hasStudioBackendRef;
  const systemCaps = ref<SystemCapabilities>({
    ffmpegAvailable: false,
    ffmpegPath: null,
    libassAvailable: false,
    alignerAvailable: false,
    alignerEngine: null,
    separatorAvailable: false,
  });

  const DEFAULT_TRACK_STYLES: TrackVisualStyle[] = [
    { activeColor: '#3dbeff', fontScale: 1.0, highlightMode: 'sweep', fontFamily: DEFAULT_KARAOKE_FONT },
    { activeColor: '#facc15', fontScale: 0.8, highlightMode: 'sweep', fontFamily: DEFAULT_KARAOKE_FONT },
    { activeColor: '#34d399', fontScale: 0.8, highlightMode: 'sweep', fontFamily: DEFAULT_KARAOKE_FONT },
  ];

  function createDefaultTrack(index: number): LyricsTrack {
    const style = DEFAULT_TRACK_STYLES[index] ?? DEFAULT_TRACK_STYLES[1];
    return {
      id: `track-${index}`,
      name: index === 0 ? 'Lyrics' : `Lyrics ${index + 1}`,
      isPrimary: index === 0,
      timingMode: 'paired',
      rawLyrics: '',
      syncedLyricsSnapshot: '',
      vocalSyncedKey: '',
      lines: [],
      vocalFile: null,
      vocalFileName: '',
      vocalFilePath: '',
      waveformPeaks: null,
      peaksPerSecond: 120,
      rmsEnvelope: null,
      rmsHz: 50,
      vocalDuration: 0,
      detectedAudioType: null,
      needsStemSeparation: false,
      isSeparatingStems: false,
      audioError: null,
      isDecodingAudio: false,
      style: { ...style },
    };
  }

  function getTrackVocalKey(tr: LyricsTrack): string {
    if (!tr.vocalFile && !tr.vocalFileName) return '';
    return `${tr.vocalFilePath || tr.vocalFileName}:${tr.vocalFile?.size ?? 0}`;
  }

  // Multi-Lyrics Tracks (1 to 3 tabs) & UI View State
  const tracks = ref<LyricsTrack[]>([createDefaultTrack(0)]);
  const activeLyricsTabIndex = ref(0);
  const lyricsViewMode = ref<'full' | 'split'>('full');
  const syncSplitScroll = ref(true);
  const activeTimingTrackIndex = ref(0);
  const monitorAllVocalsInTimings = ref(false);

  const primaryTrackIndex = computed(() => {
    const idx = tracks.value.findIndex((t) => t.isPrimary);
    return idx >= 0 ? idx : 0;
  });
  const primaryTrack = computed(() => tracks.value[primaryTrackIndex.value] ?? tracks.value[0]);

  // Backward-compatible Primary Track reactive aliases (stable across tab reordering!)
  const vocalFile = computed({
    get: () => primaryTrack.value.vocalFile,
    set: (v) => {
      primaryTrack.value.vocalFile = v;
    },
  });
  const vocalFileName = computed({
    get: () => primaryTrack.value.vocalFileName,
    set: (v) => {
      primaryTrack.value.vocalFileName = v;
    },
  });
  const vocalFilePath = computed({
    get: () => primaryTrack.value.vocalFilePath,
    set: (v) => {
      primaryTrack.value.vocalFilePath = v;
    },
  });
  const isDecodingAudio = computed({
    get: () => primaryTrack.value.isDecodingAudio,
    set: (v) => {
      primaryTrack.value.isDecodingAudio = v;
    },
  });
  const audioError = computed({
    get: () => primaryTrack.value.audioError,
    set: (v) => {
      primaryTrack.value.audioError = v;
    },
  });

  // Auto-Detection & Built-In AI Stem Separation State
  const detectedAudioType = computed({
    get: () => primaryTrack.value.detectedAudioType,
    set: (v) => {
      primaryTrack.value.detectedAudioType = v;
    },
  });
  const detectionConfidence = ref(0);
  const needsStemSeparation = computed({
    get: () => primaryTrack.value.needsStemSeparation,
    set: (v) => {
      primaryTrack.value.needsStemSeparation = v;
    },
  });
  const separationQuality = ref<SeparationQuality>('fast');
  const isSeparatingStems = ref(false);
  const separationError = ref<string | null>(null);
  const submitProgress = ref(0);
  const submitStatusMessage = ref('');
  const lastSeparatedKey = ref('');

  const instrumentalFile = ref<File | null>(null);
  const instrumentalFileName = ref('');
  const instrumentalFilePath = ref('');
  const backingVocalFile = ref<File | null>(null);
  const backingVocalFileName = ref('');
  const backingVocalFilePath = ref('');
  const backingVocalAutoDetected = ref(false);
  const instrumentalGainDb = ref(0);
  const backingVocalGainDb = ref(0);

  // DDSP Instrumental Guide Melody (Flute / Karaoke Synth)
  const melodyGuideStyle = ref<MelodyGuideStyle>('none');
  const melodyGuideFile = ref<File | null>(null);
  const melodyGuideFileName = ref('');
  const melodyGuideFilePath = ref('');
  const melodyGuideGainDb = ref(-3); // Barely audible default (-9 dB to +3 dB)
  const isGeneratingMelodyGuide = ref(false);
  const melodyGuideError = ref<string | null>(null);
  const melodyGuideCache = new Map<string, { file: File; filePath: string; fileName: string }>();

  const bgImageFile = ref<File | null>(null);
  const bgImageFileName = ref('');
  const bgImageFilePath = ref('');
  const bgImageDataUrl = ref('');

  // Project File Persistence State
  const projectFilePath = ref<string | null>(null);
  const projectSaveStatus = ref<string | null>(null);
  const projectFileError = ref<string | null>(null);
  const isOpeningProject = ref(false);
  const projectOpenProgress = ref(0);
  const projectOpenMessage = ref('');
  let saveStatusTimer: ReturnType<typeof setTimeout> | null = null;

  const LAST_AUDIO_DIR_KEY = 'karaocraft:lastAudioDir';
  const LAST_PROJECT_DIR_KEY = 'karaocraft:lastProjectDir';
  const LAST_IMAGE_DIR_KEY = 'karaocraft:lastImageDir';

  const lastAudioDir = ref<string>(
    typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_AUDIO_DIR_KEY) || '' : ''
  );
  const lastProjectDir = ref<string>(
    typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_PROJECT_DIR_KEY) || '' : ''
  );
  const lastImageDir = ref<string>(
    typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_IMAGE_DIR_KEY) || '' : ''
  );

  function extractParentDir(filePath: string): string {
    const trimmed = filePath.trim();
    const slashIdx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf(String.fromCharCode(92)));
    return slashIdx > 0 ? trimmed.slice(0, slashIdx) : '';
  }

  function rememberAudioPath(filePath: string) {
    const dir = extractParentDir(filePath);
    if (!dir) return;
    lastAudioDir.value = dir;
    try {
      localStorage.setItem(LAST_AUDIO_DIR_KEY, dir);
    } catch {
      // Ignore storage errors
    }
  }

  function rememberProjectPath(filePath: string) {
    const dir = extractParentDir(filePath);
    if (!dir) return;
    lastProjectDir.value = dir;
    try {
      localStorage.setItem(LAST_PROJECT_DIR_KEY, dir);
    } catch {
      // Ignore storage errors
    }
  }

  function rememberImagePath(filePath: string) {
    const dir = extractParentDir(filePath);
    if (!dir) return;
    lastImageDir.value = dir;
    try {
      localStorage.setItem(LAST_IMAGE_DIR_KEY, dir);
    } catch {
      // Ignore storage errors
    }
  }

  const duration = ref(0);
  const waveformPeaks = computed({
    get: () => primaryTrack.value.waveformPeaks,
    set: (v) => {
      primaryTrack.value.waveformPeaks = v;
    },
  });
  const peaksPerSecond = computed({
    get: () => primaryTrack.value.peaksPerSecond,
    set: (v) => {
      primaryTrack.value.peaksPerSecond = v;
    },
  });
  const rmsEnvelope = computed({
    get: () => primaryTrack.value.rmsEnvelope,
    set: (v) => {
      primaryTrack.value.rmsEnvelope = v;
    },
  });
  const rmsHz = computed({
    get: () => primaryTrack.value.rmsHz,
    set: (v) => {
      primaryTrack.value.rmsHz = v;
    },
  });

  // Transport State
  const currentTime = ref(0);
  const isPlaying = ref(false);
  const playbackRate = ref(1.0);
  const mixMode = ref<AudioMixMode>('vocal');

  // Song Metadata & Lyrics
  const title = ref('');
  const artist = ref('');
  const rawLyrics = computed({
    get: () => primaryTrack.value.rawLyrics,
    set: (v) => {
      primaryTrack.value.rawLyrics = v;
    },
  });
  const syncedLyricsSnapshot = computed({
    get: () => primaryTrack.value.syncedLyricsSnapshot,
    set: (v) => {
      primaryTrack.value.syncedLyricsSnapshot = v;
    },
  });

  // Alignment & Timing State
  const lines = computed({
    get: () => primaryTrack.value.lines,
    set: (v) => {
      primaryTrack.value.lines = v;
    },
  });
  const lyricsOffsetSec = ref<number>(0);
  const shiftedLines = computed(() => applyLyricsOffset(lines.value, lyricsOffsetSec.value));
  const shiftedTracks = computed<PresentationTrackInput[]>(() =>
    tracks.value.map((t) => ({
      id: t.id,
      name: t.name,
      isPrimary: t.isPrimary,
      timingMode: t.timingMode,
      lines: applyLyricsOffset(t.lines, lyricsOffsetSec.value),
      style: { ...t.style },
    }))
  );
  const selectedLineIndex = ref(0);
  const selectedWordId = ref<string | null>(null);
  const isAligning = ref(false);
  const alignmentMessage = ref('');
  const alignmentSource = ref<'mms_fa' | 'waveform' | 'manual'>('waveform');

  // Undo / Redo History (JSON snapshots of lines)
  const undoStack = ref<string[]>([]);
  const redoStack = ref<string[]>([]);
  const canUndo = computed(() => undoStack.value.length > 0);
  const canRedo = computed(() => redoStack.value.length > 0);

  // Export State
  const isRenderingMp4 = ref(false);
  const renderProgress = ref(0);
  const renderStatusMessage = ref('');
  const lastExportedMp4Path = ref<string | null>(null);
  const lastExportedMp4DownloadUrl = ref<string | null>(null);
  const lastExportedMp4FileName = ref<string>('');
  const lastEncoderUsed = ref<string | null>(null);
  const exportError = ref<string | null>(null);

  // Unified Visual Options (Slides 3, 4, 5)
  const options = ref<KaraokeVisualOptions>({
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
    multiTrackLayout: 'sections',
    boxLeft: 0.07,
    boxTop: 0.21,
    boxWidth: 0.86,
    boxHeight: 0.58,
  });

  // Sync Primary Track activeColor <-> options.activeColor
  watch(
    () => options.value.activeColor,
    (color) => {
      if (primaryTrack.value) {
        primaryTrack.value.style.activeColor = color;
      }
    }
  );

  watch(
    primaryTrack,
    (tr) => {
      if (tr) audioEngine.setPrimaryTrackId(tr.id);
    },
    { immediate: true }
  );

  // Bind audioEngine time listener once
  audioEngine.subscribe((t, playing) => {
    currentTime.value = t;
    isPlaying.value = playing;
  });

  async function loadBinaryMetaAsFile(meta: LocalFileMeta, kind: 'audio' | 'image'): Promise<File> {
    const bytes = await invokeBackend<ArrayBuffer>('read_local_binary_file', {
      filePath: meta.filePath,
      kind,
    });
    return new File([bytes], meta.fileName, { type: meta.mimeType });
  }

  function revokeBgBlobUrl() {
    if (bgImageDataUrl.value && bgImageDataUrl.value.startsWith('blob:')) {
      URL.revokeObjectURL(bgImageDataUrl.value);
    }
  }

  const maxLinesPerFrame = computed(() => (tracks.value.length > 1 ? 2 : 8));

  const canSubmit = computed(() => {
    return Boolean(vocalFile.value && !isDecodingAudio.value && rawLyrics.value.trim().length > 0);
  });

  const isBusySubmitting = computed(() => {
    return isSeparatingStems.value || isAligning.value;
  });

  const anyTrackNeedsStemSeparation = computed(() =>
    tracks.value.some((t) => t.needsStemSeparation && Boolean(t.vocalFile))
  );

  const lyricsModifiedSinceSync = computed(() => {
    const primarySynced = primaryTrack.value.lines.length > 0;
    return tracks.value.some((t) => {
      if (t.needsStemSeparation && t.vocalFile) return true;
      const curVocalKey = getTrackVocalKey(t);
      if (t.vocalSyncedKey !== '' && curVocalKey !== t.vocalSyncedKey) return true;
      if (!t.isPrimary && t.vocalSyncedKey === '' && curVocalKey !== '' && primarySynced) {
        return true;
      }
      if (t.isPrimary) {
        return t.syncedLyricsSnapshot !== '' && t.rawLyrics.trim() !== t.syncedLyricsSnapshot.trim();
      }
      if (t.syncedLyricsSnapshot !== '') {
        return t.rawLyrics.trim() !== t.syncedLyricsSnapshot.trim();
      }
      return primarySynced && t.rawLyrics.trim().length > 0;
    });
  });

  const totalWordsCount = computed(() => {
    return lines.value.reduce((acc, l) => acc + l.words.length, 0);
  });

  const totalFramesCount = computed(() => {
    if (lines.value.length === 0) return 1;
    return (lines.value[lines.value.length - 1]?.frameIndex ?? 0) + 1;
  });

  const activeLineIndexAtPlayhead = computed(() => {
    const t = currentTime.value;
    const targetLines = tracks.value[activeTimingTrackIndex.value]?.lines ?? lines.value;
    let lo = 0;
    let hi = targetLines.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const l = targetLines[mid];
      if (t < l.startSec) {
        hi = mid - 1;
      } else if (t > l.endSec) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  });

  function recomputeProjectDuration() {
    let maxDur = tracks.value.reduce((acc, t) => Math.max(acc, t.vocalDuration || 0), 0);
    if (maxDur > 0) {
      duration.value = maxDur;
    }
  }

  async function detectSystemCapabilities(promptIfMissing = false) {
    await initPlatformRuntime();
    if (!hasBackendEnv.value) return;
    try {
      const caps = await getStudioTransport().checkCapabilities();
      systemCaps.value = caps;
      if (
        promptIfMissing &&
        isDesktopEnv.value &&
        (!caps.ffmpegAvailable ||
          !caps.libassAvailable ||
          !caps.alignerAvailable ||
          !caps.separatorAvailable)
      ) {
        showFirstRunSetupRef.value = true;
      }
    } catch {
      // Unauthenticated web gate or static preview mode
    }
  }

  function inferMetadataFromFilename(fileName: string) {
    const dotIdx = fileName.lastIndexOf('.');
    const base = (dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName)
      .replace(/[_]+/g, ' ')
      .replace(/\(vocals?\)|\[vocals?\]|-?\s*vocals?\s*stem|-?\s*isolated\s*vocals?/gi, '')
      .trim();

    if (!base) return;
    const parts = base.split(' - ').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      if (!artist.value.trim()) artist.value = parts[0];
      if (!title.value.trim()) title.value = parts.slice(1).join(' - ');
    } else if (!title.value.trim()) {
      title.value = base;
    }
  }

  async function selectVocalFile(
    file: File,
    explicitPath?: string,
    opts?: { skipClassify?: boolean }
  ) {
    audioError.value = null;
    separationError.value = null;
    isDecodingAudio.value = true;
    vocalFile.value = file;
    vocalFileName.value = file.name;
    if (!opts?.skipClassify) {
      inferMetadataFromFilename(file.name);
      lastSeparatedKey.value = '';
      clearMelodyGuide(true);
    }

    if (explicitPath) {
      vocalFilePath.value = explicitPath;
      rememberAudioPath(explicitPath);
    } else if (isTauriEnv.value) {
      try {
        const resolved = await invokeBackend<string | null>('resolve_local_audio_path', {
          fileName: file.name,
          fileSize: file.size,
        });
        vocalFilePath.value = resolved || '';
        if (resolved) rememberAudioPath(resolved);
      } catch {
        vocalFilePath.value = '';
      }
    }

    try {
      const decoded = await audioEngine.loadVocalFile(file);
      primaryTrack.value.vocalDuration = decoded.duration;
      recomputeProjectDuration();
      waveformPeaks.value = markRaw(decoded.peaks);
      peaksPerSecond.value = decoded.peaksPerSecond;
      rmsEnvelope.value = markRaw(decoded.rmsEnvelope);
      rmsHz.value = decoded.rmsHz;
      currentTime.value = 0;

      if (opts?.skipClassify) {
        detectedAudioType.value = 'isolated_vocal';
        detectionConfidence.value = 0.99;
        needsStemSeparation.value = false;
      } else {
        detectedAudioType.value = decoded.classification.classification;
        detectionConfidence.value = decoded.classification.confidence;
        needsStemSeparation.value = decoded.classification.classification === 'full_mix';
      }
    } catch (err) {
      audioError.value =
        err instanceof Error
          ? `Could not decode audio file: ${err.message}`
          : 'Could not decode this audio format. Try MP3, WAV, M4A, or FLAC.';
      vocalFile.value = null;
      vocalFileName.value = '';
      vocalFilePath.value = '';
      detectedAudioType.value = null;
      detectionConfidence.value = 0;
      needsStemSeparation.value = false;
    } finally {
      isDecodingAudio.value = false;
    }
  }

  async function selectTrackVocalFile(
    trackIndex: number,
    file: File,
    explicitPath?: string,
    opts?: { skipClassify?: boolean }
  ) {
    const track = tracks.value[trackIndex];
    if (!track) return;
    if (track.isPrimary) {
      await selectVocalFile(file, explicitPath, opts);
      return;
    }

    track.audioError = null;
    separationError.value = null;
    track.isDecodingAudio = true;
    track.vocalFile = file;
    track.vocalFileName = file.name;

    if (explicitPath) {
      track.vocalFilePath = explicitPath;
      rememberAudioPath(explicitPath);
    } else if (isTauriEnv.value) {
      try {
        const resolved = await invokeBackend<string | null>('resolve_local_audio_path', {
          fileName: file.name,
          fileSize: file.size,
        });
        track.vocalFilePath = resolved || '';
        if (resolved) rememberAudioPath(resolved);
      } catch {
        track.vocalFilePath = '';
      }
    }

    try {
      const { buffer, decoded } = await audioEngine.decodeVocalTrack(file);
      track.waveformPeaks = markRaw(decoded.peaks);
      track.peaksPerSecond = decoded.peaksPerSecond;
      track.rmsEnvelope = markRaw(decoded.rmsEnvelope);
      track.rmsHz = decoded.rmsHz;
      track.vocalDuration = decoded.duration;
      if (opts?.skipClassify) {
        track.detectedAudioType = 'isolated_vocal';
        track.needsStemSeparation = false;
      } else {
        track.detectedAudioType = decoded.classification.classification;
        track.needsStemSeparation = decoded.classification.classification === 'full_mix';
      }
      audioEngine.setExtraVocalBuffer(track.id, buffer);
      recomputeProjectDuration();
    } catch (err) {
      track.audioError =
        err instanceof Error
          ? `Could not decode audio file: ${err.message}`
          : 'Could not decode this audio format. Try MP3, WAV, M4A, or FLAC.';
      track.vocalFile = null;
      track.vocalFileName = '';
      track.vocalFilePath = '';
      track.waveformPeaks = null;
      track.rmsEnvelope = null;
      track.vocalDuration = 0;
      track.detectedAudioType = null;
      track.needsStemSeparation = false;
      audioEngine.setExtraVocalBuffer(track.id, null);
    } finally {
      track.isDecodingAudio = false;
    }
  }

  async function browseTrackVocalFile(trackIndex: number): Promise<boolean> {
    const track = tracks.value[trackIndex];
    if (!track) return false;
    if (track.isPrimary) return browseVocalFile();
    if (!isTauriEnv.value) return false;
    try {
      const meta = await invokeBackend<LocalFileMeta | null>('open_audio_dialog', {
        prompt: `Select Vocal Stem for ${track.name}`,
        initialDir: track.vocalFilePath || vocalFilePath.value || lastAudioDir.value || null,
      });
      if (!meta) return true;
      const fileObj = await loadBinaryMetaAsFile(meta, 'audio');
      await selectTrackVocalFile(trackIndex, fileObj, meta.filePath);
      return true;
    } catch {
      return false;
    }
  }

  function clearTrackVocalFile(trackIndex: number) {
    const track = tracks.value[trackIndex];
    if (!track || track.isPrimary) return;
    track.vocalFile = null;
    track.vocalFileName = '';
    track.vocalFilePath = '';
    track.waveformPeaks = null;
    track.rmsEnvelope = null;
    track.vocalDuration = 0;
    track.detectedAudioType = null;
    track.needsStemSeparation = false;
    track.audioError = null;
    audioEngine.setExtraVocalBuffer(track.id, null);
    recomputeProjectDuration();
  }

  function addLyricsTrack() {
    if (tracks.value.length >= 3) return;
    const idx = tracks.value.length;
    const newTrack = createDefaultTrack(idx);
    newTrack.id = `track-${Date.now()}-${idx}`;
    newTrack.isPrimary = false;
    tracks.value.push(newTrack);
    activeLyricsTabIndex.value = idx;
    if (options.value.linesPerFrame > 2) {
      setLinesPerFrame(2);
    }
  }

  function removeLyricsTrack(index: number) {
    const target = tracks.value[index];
    if (!target || target.isPrimary || tracks.value.length <= 1) return;
    const [removed] = tracks.value.splice(index, 1);
    if (removed) {
      audioEngine.setExtraVocalBuffer(removed.id, null);
    }
    if (activeLyricsTabIndex.value >= tracks.value.length) {
      activeLyricsTabIndex.value = tracks.value.length - 1;
    }
    if (activeTimingTrackIndex.value >= tracks.value.length) {
      activeTimingTrackIndex.value = tracks.value.length - 1;
    }
    if (tracks.value.length <= 1) {
      lyricsViewMode.value = 'full';
    }
    recomputeProjectDuration();
  }

  function reorderLyricsTracks(fromIndex: number, toIndex: number) {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= tracks.value.length ||
      toIndex >= tracks.value.length
    ) {
      return;
    }
    const activeTabId = tracks.value[activeLyricsTabIndex.value]?.id;
    const activeTimingId = tracks.value[activeTimingTrackIndex.value]?.id;

    const next = [...tracks.value];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    tracks.value = next;

    if (activeTabId) {
      const nextIdx = tracks.value.findIndex((t) => t.id === activeTabId);
      if (nextIdx >= 0) activeLyricsTabIndex.value = nextIdx;
    }
    if (activeTimingId) {
      const nextTimingIdx = tracks.value.findIndex((t) => t.id === activeTimingId);
      if (nextTimingIdx >= 0) activeTimingTrackIndex.value = nextTimingIdx;
    }
  }

  function renameLyricsTrack(index: number, name: string) {
    const track = tracks.value[index];
    if (!track) return;
    const trimmed = name.trim();
    if (trimmed) {
      track.name = trimmed.slice(0, 28);
    }
  }

  function setTrackTimingMode(index: number, mode: TrackTimingMode) {
    const track = tracks.value[index];
    if (!track || track.isPrimary || track.timingMode === mode) return;
    track.timingMode = mode;

    // Apply helpful Duet vs Multilingual defaults if user hasn't customized color yet
    if (
      mode === 'independent' &&
      (track.style.activeColor === '#facc15' || track.style.activeColor === '#34d399') &&
      Math.abs(track.style.fontScale - 0.8) < 0.01
    ) {
      track.style.activeColor = '#f472b6';
    } else if (
      mode === 'paired' &&
      track.style.activeColor === '#f472b6'
    ) {
      track.style.activeColor = '#facc15';
      track.style.fontScale = 0.8;
    }
  }

  function setTrackStyle(index: number, patch: Partial<TrackVisualStyle>) {
    const track = tracks.value[index];
    if (!track) return;
    const nextPatch: Partial<TrackVisualStyle> = { ...patch };
    if (nextPatch.fontFamily !== undefined) {
      nextPatch.fontFamily = normalizeKaraokeFont(nextPatch.fontFamily);
    }
    track.style = { ...track.style, ...nextPatch };
    if (track.isPrimary && patch.activeColor) {
      options.value.activeColor = patch.activeColor;
    }
  }

  function setInstrumentalGainDb(db: number) {
    const clamped = Math.round(Math.max(-6, Math.min(6, db)) * 10) / 10;
    instrumentalGainDb.value = clamped;
    audioEngine.setInstrumentalGainDb(clamped);
  }

  function setBackingVocalGainDb(db: number) {
    const clamped = Math.round(Math.max(-12, Math.min(6, db)) * 10) / 10;
    backingVocalGainDb.value = clamped;
    audioEngine.setBackingVocalGainDb(clamped);
  }

  function setMelodyGuideGainDb(db: number) {
    const clamped = Math.round(Math.max(-9, Math.min(3, db)) * 10) / 10;
    melodyGuideGainDb.value = clamped;
    audioEngine.setMelodyGuideGainDb(clamped);
  }

  function clearMelodyGuide(resetCache = false) {
    melodyGuideStyle.value = 'none';
    melodyGuideFile.value = null;
    melodyGuideFileName.value = '';
    melodyGuideFilePath.value = '';
    melodyGuideError.value = null;
    if (resetCache) {
      melodyGuideCache.clear();
    }
    audioEngine.loadMelodyGuideFile(null);
    mixMode.value = audioEngine.getMixMode();
  }

  async function setMelodyGuideStyle(style: MelodyGuideStyle) {
    melodyGuideError.value = null;
    if (style === 'none') {
      clearMelodyGuide(false);
      return;
    }

    if (!vocalFile.value) {
      melodyGuideStyle.value = 'none';
      melodyGuideError.value = 'Load a vocal stem first to generate a Melody Guide.';
      return;
    }

    const cacheKey = `${vocalFilePath.value || vocalFileName.value}:${vocalFile.value.size}:${style}`;
    const cached = melodyGuideCache.get(cacheKey);
    if (cached) {
      melodyGuideStyle.value = style;
      melodyGuideFile.value = cached.file;
      melodyGuideFileName.value = cached.fileName;
      melodyGuideFilePath.value = cached.filePath;
      audioEngine.loadMelodyGuideFile(cached.file);
      audioEngine.setMelodyGuideGainDb(melodyGuideGainDb.value);
      if (instrumentalFile.value) {
        setMixMode('melody');
      }
      return;
    }

    if (!hasBackendEnv.value) {
      melodyGuideStyle.value = 'none';
      melodyGuideError.value =
        'DDSP Melody Guide synthesis requires the KaraoCraft desktop app or web server.';
      return;
    }

    const prevStyle = melodyGuideStyle.value;
    melodyGuideStyle.value = style;
    isGeneratingMelodyGuide.value = true;

    try {
      const songTitleHint =
        [artist.value.trim(), title.value.trim()].filter(Boolean).join(' - ') ||
        title.value.trim() ||
        null;

      const res = await getStudioTransport().generateMelodyGuide({
        vocalFile: vocalFile.value,
        vocalPath: vocalFilePath.value || '',
        instrumentalPath: instrumentalFilePath.value || '',
        instrumentalFile: instrumentalFile.value,
        style,
        songTitle: songTitleHint,
      });

      melodyGuideCache.set(cacheKey, {
        file: res.file,
        filePath: res.filePath,
        fileName: res.fileName,
      });
      melodyGuideFile.value = res.file;
      melodyGuideFileName.value = res.fileName;
      melodyGuideFilePath.value = res.filePath;
      audioEngine.loadMelodyGuideFile(res.file);
      audioEngine.setMelodyGuideGainDb(melodyGuideGainDb.value);
      if (instrumentalFile.value) {
        setMixMode('melody');
      }
    } catch (err) {
      melodyGuideStyle.value = prevStyle;
      melodyGuideError.value = err instanceof Error ? err.message : String(err);
    } finally {
      isGeneratingMelodyGuide.value = false;
    }
  }

  async function selectBackingVocalFile(
    file: File | null,
    explicitPath?: string,
    autoDetected = false
  ) {
    backingVocalFile.value = file;
    backingVocalFileName.value = file ? file.name : '';
    backingVocalAutoDetected.value = Boolean(file && autoDetected);
    if (!file) {
      backingVocalFilePath.value = '';
    } else if (explicitPath) {
      backingVocalFilePath.value = explicitPath;
      rememberAudioPath(explicitPath);
    } else if (isTauriEnv.value) {
      try {
        const resolved = await invokeBackend<string | null>('resolve_local_audio_path', {
          fileName: file.name,
          fileSize: file.size,
        });
        backingVocalFilePath.value = resolved || '';
        if (resolved) rememberAudioPath(resolved);
      } catch {
        backingVocalFilePath.value = '';
      }
    }
    audioEngine.loadBackingVocalFile(file);
  }

  async function selectInstrumentalFile(
    file: File | null,
    explicitPath?: string,
    opts?: { skipAutoDetectBacking?: boolean }
  ) {
    instrumentalFile.value = file;
    instrumentalFileName.value = file ? file.name : '';
    if (!file) {
      instrumentalFilePath.value = '';
      // Backing vocals are part of the instrumental track; clear them when instrumental is removed
      await selectBackingVocalFile(null);
    } else if (explicitPath) {
      instrumentalFilePath.value = explicitPath;
      rememberAudioPath(explicitPath);
    } else if (isTauriEnv.value) {
      try {
        const resolved = await invokeBackend<string | null>('resolve_local_audio_path', {
          fileName: file.name,
          fileSize: file.size,
        });
        instrumentalFilePath.value = resolved || '';
        if (resolved) rememberAudioPath(resolved);
      } catch {
        instrumentalFilePath.value = '';
      }
    }
    audioEngine.loadInstrumentalFile(file);
    if (file) {
      setMixMode('instrumental');
      // Auto-detect sibling *_vocals_backing.* in the same folder when available
      if (
        isTauriEnv.value &&
        instrumentalFilePath.value &&
        !backingVocalFile.value &&
        !opts?.skipAutoDetectBacking
      ) {
        try {
          const sibling = await invokeBackend<LocalFileMeta | null>(
            'find_sibling_backing_vocal',
            {
              instrumentalPath: instrumentalFilePath.value,
            }
          );
          if (sibling) {
            const bvFile = await loadBinaryMetaAsFile(sibling, 'audio');
            await selectBackingVocalFile(bvFile, sibling.filePath, true);
          }
        } catch {
          // Non-fatal if sibling lookup fails
        }
      }
    } else {
      setMixMode('vocal');
    }
  }

  async function browseVocalFile(): Promise<boolean> {
    if (!isTauriEnv.value) return false;
    try {
      const meta = await invokeBackend<LocalFileMeta | null>('open_audio_dialog', {
        prompt: 'Select Song or Vocal Audio File',
        initialDir: vocalFilePath.value || lastAudioDir.value || null,
      });
      if (!meta) return true; // User cancelled dialog
      const fileObj = await loadBinaryMetaAsFile(meta, 'audio');
      await selectVocalFile(fileObj, meta.filePath);
      return true;
    } catch {
      return false;
    }
  }

  async function loadVocalFromPath(filePath: string): Promise<boolean> {
    if (!isTauriEnv.value || !filePath.trim()) return false;
    audioError.value = null;
    try {
      const meta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
        filePath: filePath.trim(),
        fileName: null,
        projectDir: null,
      });
      const fileObj = await loadBinaryMetaAsFile(meta, 'audio');
      await selectVocalFile(fileObj, meta.filePath);
      return true;
    } catch (err) {
      audioError.value =
        err instanceof Error ? err.message : 'Could not load dropped audio file.';
      return false;
    }
  }

  async function browseInstrumentalFile(): Promise<boolean> {
    if (!isTauriEnv.value) return false;
    try {
      const meta = await invokeBackend<LocalFileMeta | null>('open_audio_dialog', {
        prompt: 'Select Instrumental Backing Track',
        initialDir: instrumentalFilePath.value || vocalFilePath.value || lastAudioDir.value || null,
      });
      if (!meta) return true; // User cancelled dialog
      const fileObj = await loadBinaryMetaAsFile(meta, 'audio');
      await selectInstrumentalFile(fileObj, meta.filePath);
      return true;
    } catch {
      return false;
    }
  }

  async function browseBackingVocalFile(): Promise<boolean> {
    if (!isTauriEnv.value) return false;
    try {
      const meta = await invokeBackend<LocalFileMeta | null>('open_audio_dialog', {
        prompt: 'Select Backing Vocals Stem (Optional)',
        initialDir:
          backingVocalFilePath.value ||
          instrumentalFilePath.value ||
          vocalFilePath.value ||
          lastAudioDir.value ||
          null,
      });
      if (!meta) return true; // User cancelled dialog
      const fileObj = await loadBinaryMetaAsFile(meta, 'audio');
      await selectBackingVocalFile(fileObj, meta.filePath, false);
      return true;
    } catch {
      return false;
    }
  }

  async function selectBgImageFile(file: File | null, explicitPath?: string) {
    revokeBgBlobUrl();
    bgImageFile.value = file;
    bgImageFileName.value = file ? file.name : '';
    if (!file) {
      bgImageFilePath.value = '';
      bgImageDataUrl.value = '';
      return;
    }

    if (explicitPath) {
      bgImageFilePath.value = explicitPath;
      rememberImagePath(explicitPath);
    } else if (isTauriEnv.value) {
      try {
        const resolved = await invokeBackend<string | null>('resolve_local_audio_path', {
          fileName: file.name,
          fileSize: file.size,
        });
        bgImageFilePath.value = resolved || '';
        if (resolved) rememberImagePath(resolved);
      } catch {
        bgImageFilePath.value = '';
      }
    }

    bgImageDataUrl.value = URL.createObjectURL(file);
  }

  async function browseBgImageFile(): Promise<boolean> {
    if (!isTauriEnv.value) return false;
    try {
      const meta = await invokeBackend<LocalFileMeta | null>('open_image_dialog', {
        prompt: 'Select Background Image',
        initialDir: bgImageFilePath.value || lastImageDir.value || null,
      });
      if (!meta) return true; // User cancelled dialog
      const fileObj = await loadBinaryMetaAsFile(meta, 'image');
      await selectBgImageFile(fileObj, meta.filePath);
      return true;
    } catch {
      return false;
    }
  }

  function setMixMode(mode: AudioMixMode) {
    audioEngine.setMixMode(mode);
    mixMode.value = audioEngine.getMixMode();
  }

  function setPlaybackRate(rate: number) {
    audioEngine.setPlaybackRate(rate);
    playbackRate.value = audioEngine.getPlaybackRate();
  }

  async function togglePlay() {
    await audioEngine.togglePlay();
  }

  function pauseAudio() {
    audioEngine.pause();
  }

  function seekAudio(sec: number) {
    audioEngine.seek(sec);
  }

  function captureLinesSnapshot(): string {
    return JSON.stringify(tracks.value.map((t) => ({ id: t.id, lines: t.lines })));
  }

  function applyLinesSnapshot(snapJson: string) {
    const parsed = JSON.parse(snapJson) as
      | AlignedLyricLine[]
      | { id: string; lines: AlignedLyricLine[] }[];
    if (Array.isArray(parsed) && parsed.length > 0 && 'words' in parsed[0]) {
      primaryTrack.value.lines = parsed as AlignedLyricLine[];
    } else if (Array.isArray(parsed)) {
      const snapList = parsed as { id: string; lines: AlignedLyricLine[] }[];
      snapList.forEach((entry, idx) => {
        const target = tracks.value.find((t) => t.id === entry.id) ?? tracks.value[idx];
        if (target) {
          target.lines = entry.lines;
        }
      });
    }
  }

  function pushUndoSnapshot() {
    const snap = captureLinesSnapshot();
    if (undoStack.value.length > 0 && undoStack.value[undoStack.value.length - 1] === snap) {
      return;
    }
    undoStack.value.push(snap);
    if (undoStack.value.length > 35) {
      undoStack.value.shift();
    }
    redoStack.value = [];
  }

  function undo() {
    const prev = undoStack.value.pop();
    if (!prev) return;
    try {
      const cur = captureLinesSnapshot();
      redoStack.value.push(cur);
      if (redoStack.value.length > 35) {
        redoStack.value.shift();
      }
      applyLinesSnapshot(prev);
    } catch {
      // Ignore malformed snapshot
    }
  }

  function redo() {
    const next = redoStack.value.pop();
    if (!next) return;
    try {
      const cur = captureLinesSnapshot();
      undoStack.value.push(cur);
      if (undoStack.value.length > 35) {
        undoStack.value.shift();
      }
      applyLinesSnapshot(next);
    } catch {
      // Ignore malformed snapshot
    }
  }

  function syncCaseToAlignedLinesIfMatching(trackIndex = 0) {
    const track = tracks.value[trackIndex];
    if (!track || track.lines.length === 0) return;
    const parsed = parseRawLyrics(track.rawLyrics);
    if (parsed.length !== track.lines.length) return;
    for (let i = 0; i < parsed.length; i++) {
      if (parsed[i].words.length !== track.lines[i].words.length) return;
    }
    pushUndoSnapshot();
    track.lines = track.lines.map((line, lIdx) => ({
      ...line,
      text: parsed[lIdx].text,
      words: line.words.map((w, wIdx) => ({
        ...w,
        text: parsed[lIdx].words[wIdx],
      })),
    }));
    track.syncedLyricsSnapshot = track.rawLyrics.trim();
  }

  function toSentenceCaseLine(line: string): string {
    const lower = line.toLowerCase();
    for (let i = 0; i < lower.length; i++) {
      const ch = lower[i];
      if (ch.toUpperCase() !== ch.toLowerCase()) {
        return lower.slice(0, i) + ch.toUpperCase() + lower.slice(i + 1);
      }
    }
    return lower;
  }

  function toSentenceCaseLyrics(trackIndex = activeLyricsTabIndex.value) {
    const track = tracks.value[trackIndex];
    if (!track || !track.rawLyrics.trim()) return;
    const normalized = track.rawLyrics
      .split(CR + LF)
      .join(LF)
      .split(CR)
      .join(LF);
    track.rawLyrics = normalized
      .split(LF)
      .map((line) => toSentenceCaseLine(line))
      .join(LF);
    syncCaseToAlignedLinesIfMatching(trackIndex);
  }

  function toUpperCaseLyrics(trackIndex = activeLyricsTabIndex.value) {
    const track = tracks.value[trackIndex];
    if (!track || !track.rawLyrics.trim()) return;
    track.rawLyrics = track.rawLyrics.toUpperCase();
    syncCaseToAlignedLinesIfMatching(trackIndex);
  }

  function stripSectionHeaders(trackIndex = activeLyricsTabIndex.value) {
    const track = tracks.value[trackIndex];
    if (!track) return;
    const normalized = track.rawLyrics
      .split(CR + LF)
      .join(LF)
      .split(CR)
      .join(LF);
    const cleaned = normalized
      .split(LF)
      .filter((line) => {
        const t = line.trim();
        if (!t) return true;
        // Remove [Verse 1], [Chorus], (Instrumental), etc.
        if (t.startsWith('[') && t.endsWith(']') && t.length <= 40) return false;
        return true;
      })
      .join(LF);
    track.rawLyrics = cleaned.trim();
  }

  async function alignTrackWithVocalAudio(
    track: LyricsTrack,
    effectiveLinesPerFrame: number
  ): Promise<{ aligned: AlignedLyricLine[]; source: 'mms_fa' | 'waveform' }> {
    const targetVocal = track.vocalFile;
    const targetEnv = track.rmsEnvelope;
    const targetHz = track.rmsHz;
    const targetDur = track.vocalDuration || duration.value;

    if (hasBackendEnv.value && systemCaps.value.alignerAvailable && targetVocal) {
      try {
        const lyricWords = parseRawLyrics(track.rawLyrics).flatMap((l) => l.words);
        const resp = await getStudioTransport().alignLyricsMms({
          vocalFile: targetVocal,
          vocalPath: track.vocalFilePath || '',
          lyricWords,
        });
        if (resp.available && resp.words.length > 0) {
          return {
            aligned: alignLyricsWithForcedWords(
              track.rawLyrics,
              resp.words,
              targetDur,
              targetEnv,
              targetHz,
              effectiveLinesPerFrame
            ),
            source: 'mms_fa',
          };
        }
      } catch {
        // Fall back gracefully to vocal envelope aligner
      }
    }

    return {
      aligned: alignLyricsWithWaveform(
        track.rawLyrics,
        targetDur,
        targetEnv,
        targetHz,
        effectiveLinesPerFrame
      ),
      source: 'waveform',
    };
  }

  async function runFullAlignment(progressStart = 12) {
    if (!rawLyrics.value.trim()) return;
    isAligning.value = true;
    alignmentMessage.value = 'Syncing lyrics…';
    submitStatusMessage.value = 'Syncing lyrics…';
    submitProgress.value = Math.max(submitProgress.value, progressStart);

    const tickTarget = 95;
    const progressTimer = setInterval(() => {
      if (submitProgress.value < tickTarget) {
        const remaining = tickTarget - submitProgress.value;
        const step = Math.max(0.8, remaining * 0.14);
        submitProgress.value = Math.min(tickTarget, Math.round((submitProgress.value + step) * 10) / 10);
      }
    }, 280);

    try {
      if (hasBackendEnv.value && !systemCaps.value.alignerAvailable) {
        await detectSystemCapabilities();
      }

      const effectiveLinesPerFrame =
        tracks.value.length > 1
          ? Math.min(2, Math.max(1, options.value.linesPerFrame))
          : options.value.linesPerFrame;
      if (tracks.value.length > 1 && options.value.linesPerFrame > 2) {
        options.value.linesPerFrame = 2;
      }

      // 1. Align Primary Track (anchored via isPrimary, regardless of visual tab order)
      const primary = primaryTrack.value;
      const primaryRes = await alignTrackWithVocalAudio(primary, effectiveLinesPerFrame);
      primary.lines = primaryRes.aligned;
      primary.syncedLyricsSnapshot = primary.rawLyrics.trim();
      primary.vocalSyncedKey = getTrackVocalKey(primary);
      alignmentSource.value = primaryRes.source;

      // 2. Align Non-Primary Tracks
      for (const tr of tracks.value) {
        if (tr.isPrimary) continue;
        if (!tr.rawLyrics.trim()) {
          tr.lines = [];
          tr.syncedLyricsSnapshot = '';
          tr.vocalSyncedKey = getTrackVocalKey(tr);
          continue;
        }
        if (tr.vocalFile) {
          const secRes = await alignTrackWithVocalAudio(tr, effectiveLinesPerFrame);
          tr.lines = secRes.aligned;
        } else if (tr.timingMode === 'paired') {
          tr.lines = alignPairedTrackToPrimary(
            tr.rawLyrics,
            primary.lines,
            primary.rmsEnvelope,
            primary.rmsHz,
            effectiveLinesPerFrame
          );
        } else {
          tr.lines = alignLyricsWithWaveform(
            tr.rawLyrics,
            duration.value,
            primary.rmsEnvelope,
            primary.rmsHz,
            effectiveLinesPerFrame
          );
        }
        tr.syncedLyricsSnapshot = tr.rawLyrics.trim();
        tr.vocalSyncedKey = getTrackVocalKey(tr);
      }

      selectedLineIndex.value = 0;
      const activeTrackLines =
        tracks.value[activeTimingTrackIndex.value]?.lines ?? primary.lines;
      selectedWordId.value = activeTrackLines[0]?.words[0]?.id ?? null;
      undoStack.value = [];
      redoStack.value = [];
      submitProgress.value = 100;
      submitStatusMessage.value = 'Ready!';
    } finally {
      clearInterval(progressTimer);
      isAligning.value = false;
      alignmentMessage.value = '';
    }
  }

  async function runStemSeparationForTrack(trackIndex: number): Promise<boolean> {
    const tr = tracks.value[trackIndex];
    if (!tr || !tr.vocalFile) return true;
    const sourceKey = `${tr.vocalFilePath || tr.vocalFileName}:${tr.vocalFile.size}:${separationQuality.value}`;
    if (!tr.needsStemSeparation) return true;
    if (tr.isPrimary && lastSeparatedKey.value === sourceKey) return true;

    if (!hasBackendEnv.value) {
      separationError.value =
        'Built-in AI stem extraction runs in the macOS desktop app or active web host. Continuing with lyrics sync in browser preview mode.';
      return true;
    }

    if (!systemCaps.value.separatorAvailable) {
      await detectSystemCapabilities();
    }
    if (!systemCaps.value.separatorAvailable) {
      separationError.value = isDesktopEnv.value
        ? 'AI Stem Separator is not installed yet. Click "Download & Install Automatically" in Studio Setup, or click "Skip" next to the vocal file.'
        : 'AI Stem Separator is not installed on the host Mac yet. Please run Studio Setup on the host Mac, or click "Skip".';
      if (isDesktopEnv.value) {
        showFirstRunSetupRef.value = true;
      }
      return false;
    }

    isSeparatingStems.value = true;
    tr.isSeparatingStems = true;
    submitProgress.value = 3;
    submitStatusMessage.value = `Extracting vocals (${tr.name})…`;

    try {
      const songTitleHint =
        [artist.value.trim(), title.value.trim()].filter(Boolean).join(' - ') ||
        title.value.trim() ||
        null;

      const res = await getStudioTransport().separateStems(
        {
          audioFile: tr.vocalFile,
          audioPath: tr.vocalFilePath || '',
          mode: separationQuality.value,
          songTitle: songTitleHint,
        },
        (payload) => {
          const pct = Math.max(0, Math.min(84, payload.percent));
          if (pct > submitProgress.value) {
            submitProgress.value = pct;
          }
          if (payload.message) {
            submitStatusMessage.value = payload.message;
          }
        }
      );

      submitProgress.value = Math.max(submitProgress.value, 84);
      submitStatusMessage.value = 'Loading stems…';

      if (tr.isPrimary) {
        await selectVocalFile(res.vocalFile, res.vocalPath || undefined, { skipClassify: true });
        await selectInstrumentalFile(res.instrumentalFile, res.instrumentalPath || undefined, {
          skipAutoDetectBacking: true,
        });

        if (res.backingVocalFile) {
          await selectBackingVocalFile(
            res.backingVocalFile,
            res.backingVocalPath || undefined,
            true
          );
        } else {
          await selectBackingVocalFile(null);
        }

        lastSeparatedKey.value = sourceKey;
      } else {
        // Non-primary track: load ONLY its extracted vocal stem without replacing the main instrumental
        await selectTrackVocalFile(trackIndex, res.vocalFile, res.vocalPath || undefined, {
          skipClassify: true,
        });
      }

      submitProgress.value = 88;
      return true;
    } catch (err) {
      separationError.value = err instanceof Error ? err.message : String(err);
      submitProgress.value = 0;
      submitStatusMessage.value = '';
      return false;
    } finally {
      tr.isSeparatingStems = false;
      isSeparatingStems.value = false;
    }
  }

  async function applyBasicsChangesAndResync() {
    if (isBusySubmitting.value) return;
    separationError.value = null;
    submitProgress.value = 0;
    submitStatusMessage.value = '';

    let separatedAny = false;
    for (let i = 0; i < tracks.value.length; i++) {
      if (tracks.value[i].needsStemSeparation && tracks.value[i].vocalFile) {
        const ok = await runStemSeparationForTrack(i);
        if (!ok) return;
        separatedAny = true;
      }
    }

    await runFullAlignment(separatedAny ? 88 : 14);
    submitProgress.value = 0;
    submitStatusMessage.value = '';
  }

  async function submitSetup() {
    if (!canSubmit.value || isBusySubmitting.value) return;
    separationError.value = null;
    submitProgress.value = 0;
    submitStatusMessage.value = '';

    const pIdx = primaryTrackIndex.value;
    const pTrack = primaryTrack.value;
    const sourceKey = `${pTrack.vocalFilePath || pTrack.vocalFileName}:${pTrack.vocalFile?.size ?? 0}:${separationQuality.value}`;
    const shouldSeparate =
      pTrack.needsStemSeparation &&
      Boolean(pTrack.vocalFile) &&
      lastSeparatedKey.value !== sourceKey;

    if (shouldSeparate) {
      const ok = await runStemSeparationForTrack(pIdx);
      if (!ok) return;
    }

    await runFullAlignment(shouldSeparate ? 88 : 14);
    await new Promise((r) => setTimeout(r, 180));
    submitProgress.value = 0;
    submitStatusMessage.value = '';
    screen.value = 'editor';
    activeTab.value = 'line-timings';
  }

  async function resyncWordsFromCurrentLines() {
    if (lines.value.length === 0) return;
    pushUndoSnapshot();
    const pEnv = primaryTrack.value.rmsEnvelope;
    const pHz = primaryTrack.value.rmsHz;
    tracks.value.forEach((tr) => {
      if (tr.lines.length === 0) return;
      const env = tr.rmsEnvelope ?? pEnv;
      const hz = tr.rmsEnvelope ? tr.rmsHz : pHz;
      tr.lines = resyncWordsWithinLines(tr.lines, env, hz);
    });
    showResyncModal.value = false;
  }

  async function resetAndResyncAll() {
    pushUndoSnapshot();
    await runFullAlignment();
    showResyncModal.value = false;
  }

  function setLinesPerFrame(newCount: number) {
    const cap = tracks.value.length > 1 ? 2 : 8;
    const clamped = Math.max(1, Math.min(cap, Math.round(newCount)));
    options.value.linesPerFrame = clamped;
    tracks.value.forEach((tr) => {
      assignFramesToLines(tr.lines, clamped);
    });
  }

  function updateBoundingBox(patch: Partial<Pick<KaraokeVisualOptions, 'boxLeft' | 'boxTop' | 'boxWidth' | 'boxHeight'>>) {
    let left = patch.boxLeft ?? options.value.boxLeft;
    let top = patch.boxTop ?? options.value.boxTop;
    let width = patch.boxWidth ?? options.value.boxWidth;
    let height = patch.boxHeight ?? options.value.boxHeight;

    width = Math.max(0.25, Math.min(0.96, width));
    height = Math.max(0.16, Math.min(0.92, height));

    if (options.value.hCenter) {
      left = (1 - width) * 0.5;
    } else {
      left = Math.max(0.02, Math.min(0.98 - width, left));
    }

    if (options.value.vCenter) {
      top = (1 - height) * 0.5;
    } else {
      top = Math.max(0.03, Math.min(0.97 - height, top));
    }

    options.value.boxLeft = Number(left.toFixed(4));
    options.value.boxTop = Number(top.toFixed(4));
    options.value.boxWidth = Number(width.toFixed(4));
    options.value.boxHeight = Number(height.toFixed(4));
  }

  function toggleHCenter(enabled: boolean) {
    options.value.hCenter = enabled;
    if (enabled) {
      options.value.boxLeft = Number(((1 - options.value.boxWidth) * 0.5).toFixed(4));
    }
  }

  function toggleVCenter(enabled: boolean) {
    options.value.vCenter = enabled;
    if (enabled) {
      options.value.boxTop = Number(((1 - options.value.boxHeight) * 0.5).toFixed(4));
    }
  }

  /**
   * Updates a line's [startSec, endSec] while clamping cleanly against adjacent lines
   * and scaling its child words proportionally.
   * When editing Track 0, automatically rescales linked 'paired' lines in Tracks 1..2.
   */
  function updateLineTiming(
    lineIdx: number,
    rawStart: number,
    rawEnd: number,
    trackIndex = activeTimingTrackIndex.value
  ) {
    const targetTrack = tracks.value[trackIndex] ?? tracks.value[0];
    const targetLines = targetTrack.lines;
    const line = targetLines[lineIdx];
    if (!line) return;

    const minAllowed = lineIdx > 0 ? targetLines[lineIdx - 1].endSec + 0.01 : 0;
    const maxAllowed =
      lineIdx < targetLines.length - 1
        ? targetLines[lineIdx + 1].startSec - 0.01
        : Math.max(duration.value, line.endSec + 5);

    const minDur = Math.max(0.12, line.words.length * 0.04);
    if (maxAllowed - minAllowed < minDur) return;

    const nextStart = Math.max(minAllowed, Math.min(maxAllowed - minDur, rawStart));
    const nextEnd = Math.max(nextStart + minDur, Math.min(maxAllowed, rawEnd));

    const oldStart = line.startSec;
    const oldSpan = Math.max(0.001, line.endSec - oldStart);
    const newSpan = nextEnd - nextStart;

    line.words.forEach((w) => {
      const relS = (w.startSec - oldStart) / oldSpan;
      const relE = (w.endSec - oldStart) / oldSpan;
      w.startSec = Number((nextStart + relS * newSpan).toFixed(3));
      w.endSec = Number((nextStart + relE * newSpan).toFixed(3));
    });

    line.startSec = Number(nextStart.toFixed(3));
    line.endSec = Number(nextEnd.toFixed(3));
    alignmentSource.value = 'manual';

    if (targetTrack.isPrimary) {
      for (const sec of tracks.value) {
        if (!sec.isPrimary && sec.timingMode === 'paired' && !sec.vocalFile && sec.lines[lineIdx]) {
          sec.lines[lineIdx] = rescaleLineWordsToWindow(
            sec.lines[lineIdx],
            line.startSec,
            line.endSec
          );
        }
      }
    }
  }

  /**
   * Updates an individual word's [startSec, endSec] in Word Timings view,
   * clamping cleanly against neighboring words and syncing parent line bounds.
   */
  function updateWordTiming(
    lineIdx: number,
    wordIdx: number,
    rawStart: number,
    rawEnd: number,
    trackIndex = activeTimingTrackIndex.value
  ) {
    const targetTrack = tracks.value[trackIndex] ?? tracks.value[0];
    const targetLines = targetTrack.lines;
    const line = targetLines[lineIdx];
    if (!line) return;
    const word = line.words[wordIdx];
    if (!word) return;

    let minAllowed = 0;
    if (wordIdx > 0) {
      minAllowed = line.words[wordIdx - 1].endSec + 0.005;
    } else if (lineIdx > 0) {
      minAllowed = targetLines[lineIdx - 1].endSec + 0.01;
    }

    let maxAllowed = Math.max(duration.value, line.endSec + 5);
    if (wordIdx < line.words.length - 1) {
      maxAllowed = line.words[wordIdx + 1].startSec - 0.005;
    } else if (lineIdx < targetLines.length - 1) {
      maxAllowed = targetLines[lineIdx + 1].startSec - 0.01;
    }

    const minDur = 0.04;
    if (maxAllowed - minAllowed < minDur) return;

    const nextStart = Math.max(minAllowed, Math.min(maxAllowed - minDur, rawStart));
    const nextEnd = Math.max(nextStart + minDur, Math.min(maxAllowed, rawEnd));

    const oldLineStart = line.startSec;
    const oldLineEnd = line.endSec;

    word.startSec = Number(nextStart.toFixed(3));
    word.endSec = Number(nextEnd.toFixed(3));

    line.startSec = line.words[0].startSec;
    line.endSec = line.words[line.words.length - 1].endSec;
    alignmentSource.value = 'manual';

    if (targetTrack.isPrimary && (line.startSec !== oldLineStart || line.endSec !== oldLineEnd)) {
      for (const sec of tracks.value) {
        if (!sec.isPrimary && sec.timingMode === 'paired' && !sec.vocalFile && sec.lines[lineIdx]) {
          sec.lines[lineIdx] = rescaleLineWordsToWindow(
            sec.lines[lineIdx],
            line.startSec,
            line.endSec
          );
        }
      }
    }
  }

  /**
   * Live Tap-Sync helper: stamps the selected line's start to currentTime and advances selection!
   */
  function tapSyncCurrentLine(trackIndex = activeTimingTrackIndex.value) {
    const targetTrack = tracks.value[trackIndex] ?? tracks.value[0];
    const targetLines = targetTrack.lines;
    if (targetLines.length === 0) return;
    pushUndoSnapshot();
    const idx = Math.max(0, Math.min(targetLines.length - 1, selectedLineIndex.value));
    const t = Number(currentTime.value.toFixed(3));
    const curLine = targetLines[idx];

    // Trim previous line's end if it overlaps currentTime
    if (idx > 0 && targetLines[idx - 1].endSec > t - 0.02) {
      const prev = targetLines[idx - 1];
      const trimmedEnd = Math.max(prev.startSec + 0.12, t - 0.02);
      updateLineTiming(idx - 1, prev.startSec, trimmedEnd, trackIndex);
    }

    const curDur = Math.max(0.8, curLine.endSec - curLine.startSec);
    const maxNext = idx < targetLines.length - 1 ? targetLines[idx + 1].endSec - 0.15 : duration.value;
    // Also push next line's start forward if needed so curLine has room
    if (idx < targetLines.length - 1 && targetLines[idx + 1].startSec < t + 0.4) {
      const next = targetLines[idx + 1];
      const shiftedStart = Math.min(next.endSec - 0.12, t + Math.min(curDur, 1.5));
      if (shiftedStart > next.startSec) {
        updateLineTiming(idx + 1, shiftedStart, Math.max(shiftedStart + 0.3, next.endSec), trackIndex);
      }
    }

    updateLineTiming(idx, t, Math.min(maxNext, t + curDur), trackIndex);
    if (idx < targetLines.length - 1) {
      selectedLineIndex.value = idx + 1;
    }
  }

  function sanitizeFileBase(raw: string, fallback: string): string {
    const trimmed = raw.trim() || fallback;
    const bs = String.fromCharCode(92);
    return trimmed
      .split('')
      .map((c) => ('/:*?"<>|'.includes(c) || c === bs ? '-' : c))
      .join('');
  }

  function exportAssFile() {
    const content = generateAssSubtitle({
      title: title.value,
      artist: artist.value,
      lines: shiftedLines.value,
      tracks: shiftedTracks.value,
      options: options.value,
      durationSec: duration.value,
      quality: '1080p',
      hasBackgroundImage: Boolean(bgImageFile.value || bgImageDataUrl.value),
    });
    const safeName = sanitizeFileBase(title.value, 'KaraoCraft_Lyrics');
    triggerBrowserDownload(`${safeName}.ass`, content, 'text/plain;charset=utf-8');
  }

  function exportLrcFile() {
    const content = generateEnhancedLrc({
      title: title.value,
      artist: artist.value,
      lines: shiftedLines.value,
      tracks: shiftedTracks.value,
    });
    const safeName = sanitizeFileBase(title.value, 'KaraoCraft_Lyrics');
    triggerBrowserDownload(`${safeName}.lrc`, content, 'text/plain;charset=utf-8');
  }

  function showSaveConfirmation(label: string) {
    projectSaveStatus.value = label;
    if (saveStatusTimer) clearTimeout(saveStatusTimer);
    saveStatusTimer = setTimeout(() => {
      projectSaveStatus.value = null;
    }, 2800);
  }

  function toPortableAssetPath(assetPath: string, assetName: string, targetProjectDir: string): string {
    if (!assetPath) return '';
    if (targetProjectDir && extractParentDir(assetPath) === targetProjectDir) {
      const nameOnly = assetName || assetPath.slice(Math.max(assetPath.lastIndexOf('/'), assetPath.lastIndexOf(String.fromCharCode(92))) + 1);
      return `./${nameOnly}`;
    }
    return assetPath;
  }

  function serializeProjectJson(targetProjectPath?: string | null): string {
    const projectDir = targetProjectPath ? extractParentDir(targetProjectPath) : '';

    const serializedTracks: SerializedLyricsTrack[] = tracks.value.map((t) => ({
      id: t.id,
      name: t.name,
      isPrimary: t.isPrimary,
      timingMode: t.timingMode,
      rawLyrics: t.rawLyrics,
      vocalFileName: t.vocalFileName,
      vocalFilePath: toPortableAssetPath(t.vocalFilePath, t.vocalFileName, projectDir),
      style: { ...t.style },
      lines: t.lines,
    }));

    const payload = {
      app: 'KaraoCraft',
      version: 3,
      savedAt: new Date().toISOString(),
      title: title.value,
      artist: artist.value,
      rawLyrics: rawLyrics.value,
      vocalFileName: vocalFileName.value,
      vocalFilePath: toPortableAssetPath(vocalFilePath.value, vocalFileName.value, projectDir),
      instrumentalFileName: instrumentalFileName.value,
      instrumentalFilePath: toPortableAssetPath(instrumentalFilePath.value, instrumentalFileName.value, projectDir),
      backingVocalFileName: backingVocalFileName.value,
      backingVocalFilePath: toPortableAssetPath(backingVocalFilePath.value, backingVocalFileName.value, projectDir),
      instrumentalGainDb: instrumentalGainDb.value,
      backingVocalGainDb: backingVocalGainDb.value,
      melodyGuideStyle: melodyGuideStyle.value,
      melodyGuideFileName: melodyGuideFileName.value,
      melodyGuideFilePath: toPortableAssetPath(melodyGuideFilePath.value, melodyGuideFileName.value, projectDir),
      melodyGuideGainDb: melodyGuideGainDb.value,
      bgImageFileName: bgImageFileName.value,
      bgImageFilePath: toPortableAssetPath(bgImageFilePath.value, bgImageFileName.value, projectDir),
      lyricsOffsetSec: lyricsOffsetSec.value,
      duration: duration.value,
      options: options.value,
      lines: lines.value,
      tracks: serializedTracks,
    };
    return JSON.stringify(payload, null, 2);
  }

  function triggerUrlDownload(url: string, fileName: string) {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function collectWebZipAssets(): WebZipAssetInput[] {
    const assets: WebZipAssetInput[] = [];
    const extOf = (f: File, fallback: string) => {
      const idx = f.name.lastIndexOf('.');
      return idx >= 0 ? f.name.slice(idx + 1) || fallback : fallback;
    };

    if (primaryTrack.value.vocalFile) {
      assets.push({
        role: 'vocal_main',
        trackIndex: primaryTrackIndex.value,
        file: primaryTrack.value.vocalFile,
        ext: extOf(primaryTrack.value.vocalFile, 'flac'),
      });
    }
    let extraTrackNum = 2;
    for (let i = 0; i < tracks.value.length; i++) {
      const tr = tracks.value[i];
      if (tr.isPrimary || !tr.vocalFile) continue;
      assets.push({
        role: `vocal_track${extraTrackNum++}`,
        trackIndex: i,
        file: tr.vocalFile,
        ext: extOf(tr.vocalFile, 'flac'),
      });
    }
    if (instrumentalFile.value) {
      assets.push({
        role: 'instrumental',
        trackIndex: null,
        file: instrumentalFile.value,
        ext: extOf(instrumentalFile.value, 'flac'),
      });
    }
    if (backingVocalFile.value) {
      assets.push({
        role: 'backing_vocals',
        trackIndex: null,
        file: backingVocalFile.value,
        ext: extOf(backingVocalFile.value, 'flac'),
      });
    }
    if (melodyGuideStyle.value !== 'none' && melodyGuideFile.value) {
      assets.push({
        role: `melody_guide_${melodyGuideStyle.value}`,
        trackIndex: null,
        file: melodyGuideFile.value,
        ext: extOf(melodyGuideFile.value, 'flac'),
      });
    }
    if (bgImageFile.value) {
      assets.push({
        role: 'background',
        trackIndex: null,
        file: bgImageFile.value,
        ext: extOf(bgImageFile.value, 'png'),
      });
    }
    return assets;
  }

  async function saveWebProjectArchive() {
    const safeName = sanitizeFileBase(title.value, 'KaraoCraft_Project');
    const projectJson = JSON.parse(serializeProjectJson(null)) as Record<string, unknown>;
    const assets = collectWebZipAssets();
    projectSaveStatus.value = 'Packing ZIP…';
    try {
      const res = await exportWebProjectZip(safeName, projectJson, assets);
      triggerUrlDownload(res.downloadUrl, res.fileName);
      showSaveConfirmation('Saved');
    } catch (err) {
      projectSaveStatus.value = null;
      projectFileError.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function saveProjectFile() {
    projectFileError.value = null;
    const content = serializeProjectJson(projectFilePath.value);

    if (isDesktopEnv.value) {
      if (projectFilePath.value) {
        try {
          const savedPath = await invokeBackend<string>('write_project_file', {
            filePath: projectFilePath.value,
            content,
          });
          projectFilePath.value = savedPath;
          rememberProjectPath(savedPath);
          showSaveConfirmation('Saved');
          return;
        } catch (err) {
          projectFileError.value = err instanceof Error ? err.message : String(err);
          return;
        }
      }
      await saveProjectFileAs();
      return;
    }

    if (hasBackendEnv.value) {
      await saveWebProjectArchive();
      return;
    }

    const safeName = sanitizeFileBase(title.value, 'KaraoCraft_Project');
    triggerBrowserDownload(`${safeName}.karaocraft.json`, content, 'application/json;charset=utf-8');
    showSaveConfirmation('Saved');
  }

  async function saveProjectFileAs() {
    projectFileError.value = null;
    const content = serializeProjectJson(null);
    const safeName = sanitizeFileBase(title.value, 'KaraoCraft_Project');
    const defaultName = `${safeName}.karaocraft.json`;

    if (isDesktopEnv.value) {
      try {
        const chosenPath = await invokeBackend<string | null>('save_project_dialog', {
          defaultName,
          currentPath: projectFilePath.value,
          initialDir: lastProjectDir.value || null,
          content,
        });
        if (chosenPath) {
          projectFilePath.value = chosenPath;
          rememberProjectPath(chosenPath);
          showSaveConfirmation('Saved');
        }
      } catch (err) {
        projectFileError.value = err instanceof Error ? err.message : String(err);
      }
      return;
    }

    if (hasBackendEnv.value) {
      await saveWebProjectArchive();
      return;
    }

    triggerBrowserDownload(defaultName, content, 'application/json;charset=utf-8');
    showSaveConfirmation('Saved');
  }

  async function saveProjectAsFolder() {
    projectFileError.value = null;
    if (!isTauriEnv.value) {
      await saveProjectFileAs();
      return;
    }

    try {
      const safeName = sanitizeFileBase(title.value, 'KaraoCraft_Project');
      const defaultName = `${safeName}.karaocraft.json`;

      interface AssetSpec {
        role: string;
        trackIndex: number | null;
        sourcePath: string | null;
        fallbackBase64: string | null;
        ext: string;
      }
      const assets: AssetSpec[] = [];

      const pushAsset = async (
        role: string,
        trackIndex: number | null,
        file: File | null,
        filePath: string,
        fileName: string,
        fallbackExt: string
      ) => {
        if (!file && !filePath) return;
        const extSource = fileName || file?.name || filePath;
        const dotIdx = extSource.lastIndexOf('.');
        const ext = dotIdx >= 0 ? extSource.slice(dotIdx + 1) : fallbackExt;
        const sourcePath = filePath || null;
        const fallbackBase64 = !sourcePath && file ? await fileToBase64(file) : null;
        assets.push({
          role,
          trackIndex,
          sourcePath,
          fallbackBase64,
          ext: ext || fallbackExt,
        });
      };

      await pushAsset(
        'vocal_main',
        primaryTrackIndex.value,
        primaryTrack.value.vocalFile,
        primaryTrack.value.vocalFilePath,
        primaryTrack.value.vocalFileName,
        'flac'
      );

      let extraTrackNum = 2;
      for (let i = 0; i < tracks.value.length; i++) {
        const tr = tracks.value[i];
        if (tr.isPrimary) continue;
        if (tr.vocalFile || tr.vocalFilePath) {
          await pushAsset(
            `vocal_track${extraTrackNum++}`,
            i,
            tr.vocalFile,
            tr.vocalFilePath,
            tr.vocalFileName,
            'flac'
          );
        }
      }

      await pushAsset(
        'instrumental',
        null,
        instrumentalFile.value,
        instrumentalFilePath.value,
        instrumentalFileName.value,
        'flac'
      );
      await pushAsset(
        'backing_vocals',
        null,
        backingVocalFile.value,
        backingVocalFilePath.value,
        backingVocalFileName.value,
        'flac'
      );
      if (melodyGuideStyle.value !== 'none' && (melodyGuideFile.value || melodyGuideFilePath.value)) {
        await pushAsset(
          `melody_guide_${melodyGuideStyle.value}`,
          null,
          melodyGuideFile.value,
          melodyGuideFilePath.value,
          melodyGuideFileName.value,
          'flac'
        );
      }
      await pushAsset(
        'background',
        null,
        bgImageFile.value,
        bgImageFilePath.value,
        bgImageFileName.value,
        'png'
      );

      const projectJson = JSON.parse(serializeProjectJson(null)) as Record<string, unknown>;

      const res = await invokeBackend<SaveProjectFolderResponse | null>(
        'save_project_folder_dialog',
        {
          request: {
            defaultName,
            currentPath: projectFilePath.value,
            initialDir: lastProjectDir.value || null,
            projectJson,
            assets,
          },
        }
      );

      if (!res) return;

      projectFilePath.value = res.projectFilePath;
      rememberProjectPath(res.projectFilePath);

      for (const copied of res.copiedAssets) {
        if (copied.role === 'vocal_main') {
          primaryTrack.value.vocalFilePath = copied.absolutePath;
          primaryTrack.value.vocalFileName = copied.fileName;
          primaryTrack.value.vocalSyncedKey = getTrackVocalKey(primaryTrack.value);
          rememberAudioPath(copied.absolutePath);
        } else if (copied.role.startsWith('vocal_track') && copied.trackIndex !== null) {
          const tr = tracks.value[copied.trackIndex];
          if (tr) {
            tr.vocalFilePath = copied.absolutePath;
            tr.vocalFileName = copied.fileName;
            tr.vocalSyncedKey = getTrackVocalKey(tr);
          }
        } else if (copied.role === 'instrumental') {
          instrumentalFilePath.value = copied.absolutePath;
          instrumentalFileName.value = copied.fileName;
        } else if (copied.role === 'backing_vocals') {
          backingVocalFilePath.value = copied.absolutePath;
          backingVocalFileName.value = copied.fileName;
        } else if (copied.role.startsWith('melody_guide')) {
          melodyGuideFilePath.value = copied.absolutePath;
          melodyGuideFileName.value = copied.fileName;
        } else if (copied.role === 'background') {
          bgImageFilePath.value = copied.absolutePath;
          bgImageFileName.value = copied.fileName;
          rememberImagePath(copied.absolutePath);
        }
      }

      showSaveConfirmation('Saved Folder');
    } catch (err) {
      projectFileError.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function applyValidatedProjectJson(
    rawText: string,
    sourceFilePath?: string,
    opts?: { ephemeralSource?: boolean; sourceDir?: string | null }
  ) {
    projectFileError.value = null;
    const data = parseAndValidateProjectJson(rawText);

    // Reset any previously loaded extra vocal buffers & blob URLs
    audioEngine.reset();
    revokeBgBlobUrl();
    undoStack.value = [];
    redoStack.value = [];

    if (typeof data.title === 'string') title.value = data.title;
    if (typeof data.artist === 'string') artist.value = data.artist;

    if (data.options && typeof data.options === 'object') {
      options.value = { ...options.value, ...data.options };
    }

    if (Array.isArray(data.tracks) && data.tracks.length > 0) {
      const hasExplicitPrimary = data.tracks.some((st) => st.isPrimary === true);
      tracks.value = data.tracks.slice(0, 3).map((st, idx) => {
        const isPrimary = hasExplicitPrimary ? Boolean(st.isPrimary) : idx === 0;
        const base = createDefaultTrack(idx);
        const mode: TrackTimingMode =
          st.timingMode === 'independent' ? 'independent' : 'paired';
        const mergedStyle: TrackVisualStyle = {
          activeColor:
            st.style?.activeColor ||
            (isPrimary ? options.value.activeColor : base.style.activeColor),
          fontScale:
            typeof st.style?.fontScale === 'number' ? st.style.fontScale : base.style.fontScale,
          highlightMode:
            st.style?.highlightMode === 'line' || st.style?.highlightMode === 'static'
              ? st.style.highlightMode
              : 'sweep',
          fontFamily: normalizeKaraokeFont(st.style?.fontFamily),
        };
        const tr: LyricsTrack = {
          ...base,
          id: st.id || base.id,
          name: st.name || base.name,
          isPrimary,
          timingMode: isPrimary ? 'paired' : mode,
          rawLyrics: st.rawLyrics,
          syncedLyricsSnapshot: st.rawLyrics.trim(),
          vocalSyncedKey: '',
          lines: st.lines,
          vocalFileName: typeof st.vocalFileName === 'string' ? st.vocalFileName : '',
          vocalFilePath: typeof st.vocalFilePath === 'string' ? st.vocalFilePath : '',
          style: mergedStyle,
        };
        return tr;
      });
      options.value.activeColor = primaryTrack.value.style.activeColor;
    } else {
      const primary = createDefaultTrack(0);
      primary.rawLyrics = data.rawLyrics;
      primary.syncedLyricsSnapshot = data.rawLyrics.trim();
      primary.lines = data.lines;
      primary.vocalFileName = typeof data.vocalFileName === 'string' ? data.vocalFileName : '';
      primary.vocalFilePath = typeof data.vocalFilePath === 'string' ? data.vocalFilePath : '';
      primary.style.activeColor = options.value.activeColor;
      primary.style.fontFamily = DEFAULT_KARAOKE_FONT;
      tracks.value = [primary];
    }

    if (!options.value.multiTrackLayout) {
      options.value.multiTrackLayout = 'sections';
    }

    activeLyricsTabIndex.value = 0;
    activeTimingTrackIndex.value = 0;
    lyricsViewMode.value = 'full';

    if (tracks.value.length > 1 && options.value.linesPerFrame > 2) {
      options.value.linesPerFrame = 2;
    }

    lyricsOffsetSec.value = typeof data.lyricsOffsetSec === 'number' ? data.lyricsOffsetSec : 0;
    tracks.value.forEach((tr) => {
      assignFramesToLines(tr.lines, options.value.linesPerFrame);
    });
    if (typeof data.duration === 'number' && data.duration > 0) {
      duration.value = data.duration;
    }

    if (typeof data.vocalFileName === 'string' && !vocalFileName.value) {
      vocalFileName.value = data.vocalFileName;
    }
    if (typeof data.vocalFilePath === 'string' && !vocalFilePath.value) {
      vocalFilePath.value = data.vocalFilePath;
    }
    if (typeof data.instrumentalFileName === 'string') instrumentalFileName.value = data.instrumentalFileName;
    if (typeof data.instrumentalFilePath === 'string') instrumentalFilePath.value = data.instrumentalFilePath;
    backingVocalFile.value = null;
    backingVocalAutoDetected.value = false;
    backingVocalFileName.value =
      typeof data.backingVocalFileName === 'string' ? data.backingVocalFileName : '';
    backingVocalFilePath.value =
      typeof data.backingVocalFilePath === 'string' ? data.backingVocalFilePath : '';
    setInstrumentalGainDb(typeof data.instrumentalGainDb === 'number' ? data.instrumentalGainDb : 0);
    setBackingVocalGainDb(typeof data.backingVocalGainDb === 'number' ? data.backingVocalGainDb : 0);
    melodyGuideCache.clear();
    melodyGuideFile.value = null;
    melodyGuideError.value = null;
    melodyGuideStyle.value =
      data.melodyGuideStyle === 'flute' || data.melodyGuideStyle === 'synth'
        ? data.melodyGuideStyle
        : 'none';
    melodyGuideFileName.value =
      typeof data.melodyGuideFileName === 'string' ? data.melodyGuideFileName : '';
    melodyGuideFilePath.value =
      typeof data.melodyGuideFilePath === 'string' ? data.melodyGuideFilePath : '';
    setMelodyGuideGainDb(typeof data.melodyGuideGainDb === 'number' ? data.melodyGuideGainDb : -3);
    audioEngine.loadMelodyGuideFile(null);
    bgImageFile.value = null;
    bgImageDataUrl.value = '';
    bgImageFileName.value = typeof data.bgImageFileName === 'string' ? data.bgImageFileName : '';
    bgImageFilePath.value = typeof data.bgImageFilePath === 'string' ? data.bgImageFilePath : '';

    if (opts?.ephemeralSource) {
      projectFilePath.value = null;
      if (opts.sourceDir) {
        rememberProjectPath(`${opts.sourceDir}/placeholder`);
      }
    } else if (sourceFilePath) {
      projectFilePath.value = sourceFilePath;
      rememberProjectPath(sourceFilePath);
    }

    screen.value = 'editor';
    activeTab.value = 'line-timings';
    selectedLineIndex.value = 0;
    selectedWordId.value = lines.value[0]?.words[0]?.id ?? null;

    if (!isTauriEnv.value) return;
    const projectDir = sourceFilePath ? extractParentDir(sourceFilePath) || null : null;

    // Reload all project assets concurrently (resolving relative ./ paths against projectDir)
    const reloadTasks: Promise<void>[] = [];

    if (vocalFilePath.value || vocalFileName.value) {
      reloadTasks.push(
        (async () => {
          try {
            const meta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
              filePath: vocalFilePath.value || null,
              fileName: vocalFileName.value || null,
              projectDir,
            });
            const fileObj = await loadBinaryMetaAsFile(meta, 'audio');
            await selectVocalFile(fileObj, meta.filePath, { skipClassify: true });
            primaryTrack.value.vocalSyncedKey = getTrackVocalKey(primaryTrack.value);
          } catch {
            audioError.value = `Vocal audio file not found at saved path (${vocalFilePath.value || vocalFileName.value}). You can re-select it in the Basics tab.`;
          }
        })()
      );
    }

    for (let tIdx = 0; tIdx < tracks.value.length; tIdx++) {
      const tr = tracks.value[tIdx];
      if (tr.isPrimary || (!tr.vocalFilePath && !tr.vocalFileName)) continue;
      reloadTasks.push(
        (async () => {
          try {
            const meta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
              filePath: tr.vocalFilePath || null,
              fileName: tr.vocalFileName || null,
              projectDir,
            });
            const fileObj = await loadBinaryMetaAsFile(meta, 'audio');
            await selectTrackVocalFile(tIdx, fileObj, meta.filePath, { skipClassify: true });
            tr.vocalSyncedKey = getTrackVocalKey(tr);
          } catch {
            tr.audioError = `Vocal audio file not found (${tr.vocalFilePath || tr.vocalFileName}).`;
          }
        })()
      );
    }

    if (data.instrumentalFilePath || data.instrumentalFileName) {
      reloadTasks.push(
        (async () => {
          try {
            const meta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
              filePath: data.instrumentalFilePath || null,
              fileName: data.instrumentalFileName || null,
              projectDir,
            });
            const instObj = await loadBinaryMetaAsFile(meta, 'audio');
            await selectInstrumentalFile(instObj, meta.filePath, { skipAutoDetectBacking: true });
          } catch {
            // Non-fatal if optional instrumental stem was moved
          }
        })()
      );
    }

    if (data.backingVocalFilePath || data.backingVocalFileName) {
      reloadTasks.push(
        (async () => {
          try {
            const meta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
              filePath: data.backingVocalFilePath || null,
              fileName: data.backingVocalFileName || null,
              projectDir,
            });
            const bvObj = await loadBinaryMetaAsFile(meta, 'audio');
            await selectBackingVocalFile(bvObj, meta.filePath, false);
          } catch {
            // Non-fatal if optional backing vocal stem was moved
          }
        })()
      );
    }

    if (
      melodyGuideStyle.value !== 'none' &&
      (data.melodyGuideFilePath || data.melodyGuideFileName)
    ) {
      reloadTasks.push(
        (async () => {
          try {
            const meta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
              filePath: data.melodyGuideFilePath || null,
              fileName: data.melodyGuideFileName || null,
              projectDir,
            });
            const mgObj = await loadBinaryMetaAsFile(meta, 'audio');
            melodyGuideFile.value = mgObj;
            melodyGuideFileName.value = meta.fileName;
            melodyGuideFilePath.value = meta.filePath;
            audioEngine.loadMelodyGuideFile(mgObj);
            audioEngine.setMelodyGuideGainDb(melodyGuideGainDb.value);
          } catch {
            melodyGuideStyle.value = 'none';
          }
        })()
      );
    }

    if (data.bgImageFilePath || data.bgImageFileName) {
      reloadTasks.push(
        (async () => {
          try {
            const meta = await invokeBackend<LocalFileMeta>('read_local_image_file', {
              filePath: data.bgImageFilePath || null,
              fileName: data.bgImageFileName || null,
              projectDir,
            });
            const imgObj = await loadBinaryMetaAsFile(meta, 'image');
            await selectBgImageFile(imgObj, meta.filePath);
          } catch {
            // Non-fatal if optional background image was moved
          }
        })()
      );
    }

    await Promise.allSettled(reloadTasks);
  }

  async function openProjectFromDialog() {
    projectFileError.value = null;
    if (!isDesktopEnv.value) return false;
    isOpeningProject.value = true;
    projectOpenProgress.value = 25;
    projectOpenMessage.value = 'Opening project…';
    try {
      const opened = await invokeBackend<OpenedProjectFile | null>('open_project_dialog', {
        initialDir: projectFilePath.value || lastProjectDir.value || null,
      });
      if (!opened) return true; // User cancelled dialog
      projectOpenProgress.value = 70;
      projectOpenMessage.value = opened.isEphemeral
        ? 'Validating extracted project & loading assets…'
        : 'Loading project assets…';
      await applyValidatedProjectJson(opened.content, opened.filePath, {
        ephemeralSource: Boolean(opened.isEphemeral),
        sourceDir: opened.sourceDir,
      });
      projectOpenProgress.value = 100;
      return true;
    } catch (err) {
      projectFileError.value =
        err instanceof Error
          ? err.message
          : 'Invalid KaraoCraft project file: this file is not a valid KaraoCraft project.';
      return true;
    } finally {
      isOpeningProject.value = false;
      projectOpenProgress.value = 0;
      projectOpenMessage.value = '';
    }
  }

  async function openProjectFromPath(filePath: string) {
    projectFileError.value = null;
    if (!isDesktopEnv.value) return;
    const isZip = filePath.trim().toLowerCase().endsWith('.zip');
    isOpeningProject.value = true;
    projectOpenProgress.value = 25;
    projectOpenMessage.value = isZip ? 'Extracting project ZIP…' : 'Opening project…';
    try {
      const opened = await invokeBackend<OpenedProjectFile>('open_project_path', { filePath });
      projectOpenProgress.value = 70;
      projectOpenMessage.value = 'Validating project & loading assets…';
      await applyValidatedProjectJson(opened.content, opened.filePath, {
        ephemeralSource: Boolean(opened.isEphemeral),
        sourceDir: opened.sourceDir,
      });
      projectOpenProgress.value = 100;
    } catch (err) {
      projectFileError.value =
        err instanceof Error
          ? err.message
          : 'Invalid KaraoCraft project file: this file is not a valid KaraoCraft project.';
    } finally {
      isOpeningProject.value = false;
      projectOpenProgress.value = 0;
      projectOpenMessage.value = '';
    }
  }

  function newProject() {
    audioEngine.reset();
    revokeBgBlobUrl();
    tracks.value = [createDefaultTrack(0)];
    activeLyricsTabIndex.value = 0;
    lyricsViewMode.value = 'full';
    syncSplitScroll.value = true;
    activeTimingTrackIndex.value = 0;
    monitorAllVocalsInTimings.value = false;
    options.value.activeColor = '#3dbeff';
    instrumentalFile.value = null;
    instrumentalFileName.value = '';
    instrumentalFilePath.value = '';
    backingVocalFile.value = null;
    backingVocalFileName.value = '';
    backingVocalFilePath.value = '';
    backingVocalAutoDetected.value = false;
    instrumentalGainDb.value = 0;
    backingVocalGainDb.value = 0;
    melodyGuideStyle.value = 'none';
    melodyGuideFile.value = null;
    melodyGuideFileName.value = '';
    melodyGuideFilePath.value = '';
    melodyGuideGainDb.value = -3;
    isGeneratingMelodyGuide.value = false;
    melodyGuideError.value = null;
    melodyGuideCache.clear();
    bgImageFile.value = null;
    bgImageFileName.value = '';
    bgImageFilePath.value = '';
    bgImageDataUrl.value = '';
    duration.value = 0;
    currentTime.value = 0;
    isPlaying.value = false;
    playbackRate.value = 1.0;
    mixMode.value = 'vocal';
    title.value = '';
    artist.value = '';
    lyricsOffsetSec.value = 0;
    selectedLineIndex.value = 0;
    selectedWordId.value = null;
    undoStack.value = [];
    redoStack.value = [];
    projectFilePath.value = null;
    projectSaveStatus.value = null;
    projectFileError.value = null;
    audioError.value = null;
    detectedAudioType.value = null;
    detectionConfidence.value = 0;
    needsStemSeparation.value = false;
    separationQuality.value = 'fast';
    isSeparatingStems.value = false;
    separationError.value = null;
    submitProgress.value = 0;
    submitStatusMessage.value = '';
    lastSeparatedKey.value = '';
    lastExportedMp4Path.value = null;
    lastExportedMp4DownloadUrl.value = null;
    lastExportedMp4FileName.value = '';
    lastEncoderUsed.value = null;
    exportError.value = null;
    screen.value = 'setup';
    activeTab.value = 'line-timings';
  }

  async function loadProjectFile(file: File) {
    projectFileError.value = null;
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.zip')) {
        if (!hasBackendEnv.value || isDesktopEnv.value) {
          throw new Error(
            isDesktopEnv.value
              ? 'Use the Open button or drag the .zip file directly onto the window to extract and open it.'
              : 'Opening .zip project archives requires an active KaraoCraft web host.'
          );
        }
        isOpeningProject.value = true;
        projectOpenProgress.value = 2;
        projectOpenMessage.value = 'Uploading project ZIP…';
        try {
          const imported = await importWebProjectZip(file, (uploadPct) => {
            projectOpenProgress.value = Math.max(2, Math.round(uploadPct * 0.72));
            projectOpenMessage.value =
              uploadPct < 100
                ? `Uploading project ZIP (${uploadPct}%)…`
                : 'Extracting & validating project…';
          });
          projectOpenProgress.value = 76;
          projectOpenMessage.value = 'Validating project & loading stems…';
          await applyValidatedProjectJson(imported.projectJsonText);

          const totalAssets = imported.assets.length;
          let loadedAssets = 0;
          await Promise.allSettled(
            imported.assets.map(async (asset) => {
              const isImage = asset.role === 'background';
              const fileObj = await fetchWebAssetAsFile(asset, { preview: !isImage });
              if (asset.role === 'vocal_main') {
                await selectVocalFile(fileObj, undefined, { skipClassify: true });
                primaryTrack.value.vocalSyncedKey = getTrackVocalKey(primaryTrack.value);
              } else if (asset.role.startsWith('vocal_track') && asset.trackIndex !== null) {
                await selectTrackVocalFile(asset.trackIndex, fileObj, undefined, {
                  skipClassify: true,
                });
                const tr = tracks.value[asset.trackIndex];
                if (tr) tr.vocalSyncedKey = getTrackVocalKey(tr);
              } else if (asset.role === 'instrumental') {
                await selectInstrumentalFile(fileObj, undefined, { skipAutoDetectBacking: true });
              } else if (asset.role === 'backing_vocals') {
                await selectBackingVocalFile(fileObj, undefined, false);
              } else if (asset.role.startsWith('melody_guide')) {
                melodyGuideFile.value = fileObj;
                melodyGuideFileName.value = asset.fileName;
                melodyGuideFilePath.value = '';
                audioEngine.loadMelodyGuideFile(fileObj);
                audioEngine.setMelodyGuideGainDb(melodyGuideGainDb.value);
              } else if (asset.role === 'background') {
                await selectBgImageFile(fileObj);
              }
              loadedAssets++;
              if (totalAssets > 0) {
                projectOpenProgress.value =
                  76 + Math.round((loadedAssets / totalAssets) * 24);
                projectOpenMessage.value = `Loading studio assets (${loadedAssets}/${totalAssets})…`;
              }
            })
          );
          projectOpenProgress.value = 100;
          return;
        } finally {
          isOpeningProject.value = false;
          projectOpenProgress.value = 0;
          projectOpenMessage.value = '';
        }
      }

      if (!lower.endsWith('.json')) {
        throw new Error('Only .zip or .json KaraoCraft project files can be opened.');
      }
      const text = await file.text();
      await applyValidatedProjectJson(text);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Invalid KaraoCraft project file: this file is not a valid KaraoCraft project.';
      projectFileError.value = msg;
      throw new Error(msg);
    }
  }

  async function renderMp4Video(
    quality: '720p' | '1080p',
    audioChoice: 'instrumental' | 'melody' | 'vocal'
  ) {
    const useInstrumental =
      (audioChoice === 'instrumental' || audioChoice === 'melody') && Boolean(instrumentalFile.value);
    const includeMelody =
      audioChoice === 'melody' &&
      useInstrumental &&
      melodyGuideStyle.value !== 'none' &&
      Boolean(melodyGuideFile.value);
    const sourceFile = useInstrumental ? instrumentalFile.value : vocalFile.value;

    if (!sourceFile) {
      exportError.value = 'Please select an audio file before exporting video.';
      return;
    }

    isRenderingMp4.value = true;
    renderProgress.value = 2;
    renderStatusMessage.value = 'Preparing video...';
    exportError.value = null;
    lastExportedMp4Path.value = null;
    lastExportedMp4DownloadUrl.value = null;
    lastExportedMp4FileName.value = '';

    try {
      const hasBgImage = Boolean(bgImageFile.value);
      const assContent = generateAssSubtitle({
        title: title.value,
        artist: artist.value,
        lines: shiftedLines.value,
        tracks: shiftedTracks.value,
        options: options.value,
        durationSec: duration.value,
        quality,
        hasBackgroundImage: hasBgImage,
      });

      const { width, height } = getResolutionDimensions(options.value.aspectRatio, quality);
      const baseTitle =
        [artist.value.trim(), title.value.trim()].filter(Boolean).join(' - ') || 'KaraoCraft';
      const outputFilename = `${baseTitle} (Karaoke ${quality}).mp4`;

      if (hasBackendEnv.value) {
        const res = await getStudioTransport().renderMp4(
          {
            assContent,
            audioFile: sourceFile,
            audioPath: useInstrumental
              ? instrumentalFilePath.value || ''
              : vocalFilePath.value || '',
            audioGainDb: useInstrumental ? instrumentalGainDb.value : 0,
            backingVocalFile: useInstrumental ? backingVocalFile.value : null,
            backingVocalPath: useInstrumental ? backingVocalFilePath.value || '' : '',
            backingVocalGainDb:
              useInstrumental && backingVocalFile.value ? backingVocalGainDb.value : 0,
            melodyGuideFile: includeMelody ? melodyGuideFile.value : null,
            melodyGuidePath: includeMelody ? melodyGuideFilePath.value || '' : '',
            melodyGuideGainDb: includeMelody ? melodyGuideGainDb.value : -3,
            bgColor: options.value.bgColor,
            bgImageFile: bgImageFile.value,
            bgImagePath: bgImageFilePath.value || '',
            width,
            height,
            durationSec: duration.value || 180,
            outputFilename,
          },
          (ev) => {
            renderProgress.value = Math.max(0, Math.min(100, ev.percent));
            if (ev.message) {
              renderStatusMessage.value = ev.message;
            }
          }
        );
        lastExportedMp4Path.value = res.outputPath;
        lastExportedMp4DownloadUrl.value = res.downloadUrl;
        lastExportedMp4FileName.value = res.fileName;
        lastEncoderUsed.value = res.encoderUsed;
        if (res.downloadUrl) {
          triggerUrlDownload(res.downloadUrl, res.fileName);
        }
      } else {
        exportError.value =
          'MP4 rendering requires the KaraoCraft desktop app or an active web host. In static preview mode, you can download the exact .ASS or .LRC karaoke files right below!';
      }
    } catch (err) {
      exportError.value = err instanceof Error ? err.message : String(err);
    } finally {
      isRenderingMp4.value = false;
      renderProgress.value = 0;
      renderStatusMessage.value = '';
    }
  }

  function downloadLastMp4() {
    if (!lastExportedMp4DownloadUrl.value) return;
    triggerUrlDownload(
      lastExportedMp4DownloadUrl.value,
      lastExportedMp4FileName.value || 'KaraoCraft_Video.mp4'
    );
  }

  async function revealLastMp4InFinder() {
    if (!lastExportedMp4Path.value || !isDesktopEnv.value) return;
    try {
      await invokeBackend('reveal_in_finder', { path: lastExportedMp4Path.value });
    } catch {
      // Ignore
    }
  }

  return {
    screen,
    activeTab,
    showResyncModal,
    showAboutModal,
    showFirstRunSetupModal,
    isDesktopEnv,
    isTauriEnv,
    hasBackendEnv,
    systemCaps,
    vocalFile,
    vocalFileName,
    vocalFilePath,
    isDecodingAudio,
    audioError,
    detectedAudioType,
    detectionConfidence,
    needsStemSeparation,
    separationQuality,
    isSeparatingStems,
    separationError,
    submitProgress,
    submitStatusMessage,
    isBusySubmitting,
    instrumentalFile,
    instrumentalFileName,
    instrumentalFilePath,
    backingVocalFile,
    backingVocalFileName,
    backingVocalFilePath,
    backingVocalAutoDetected,
    instrumentalGainDb,
    backingVocalGainDb,
    melodyGuideStyle,
    melodyGuideFile,
    melodyGuideFileName,
    melodyGuideFilePath,
    melodyGuideGainDb,
    isGeneratingMelodyGuide,
    melodyGuideError,
    bgImageFile,
    bgImageFileName,
    bgImageFilePath,
    bgImageDataUrl,
    projectFilePath,
    projectSaveStatus,
    projectFileError,
    isOpeningProject,
    projectOpenProgress,
    projectOpenMessage,
    duration,
    waveformPeaks,
    peaksPerSecond,
    rmsEnvelope,
    rmsHz,
    currentTime,
    isPlaying,
    playbackRate,
    mixMode,
    title,
    artist,
    rawLyrics,
    syncedLyricsSnapshot,
    lines,
    tracks,
    primaryTrackIndex,
    primaryTrack,
    activeLyricsTabIndex,
    lyricsViewMode,
    syncSplitScroll,
    activeTimingTrackIndex,
    monitorAllVocalsInTimings,
    maxLinesPerFrame,
    anyTrackNeedsStemSeparation,
    lyricsOffsetSec,
    shiftedLines,
    shiftedTracks,
    selectedLineIndex,
    selectedWordId,
    isAligning,
    alignmentMessage,
    alignmentSource,
    undoStack,
    redoStack,
    canUndo,
    canRedo,
    isRenderingMp4,
    renderProgress,
    renderStatusMessage,
    lastExportedMp4Path,
    lastExportedMp4DownloadUrl,
    lastExportedMp4FileName,
    lastEncoderUsed,
    exportError,
    options,
    canSubmit,
    lyricsModifiedSinceSync,
    totalWordsCount,
    totalFramesCount,
    activeLineIndexAtPlayhead,
    detectSystemCapabilities,
    selectVocalFile,
    selectTrackVocalFile,
    browseTrackVocalFile,
    clearTrackVocalFile,
    addLyricsTrack,
    removeLyricsTrack,
    reorderLyricsTracks,
    renameLyricsTrack,
    setTrackTimingMode,
    setTrackStyle,
    applyBasicsChangesAndResync,
    selectInstrumentalFile,
    selectBackingVocalFile,
    selectBgImageFile,
    browseVocalFile,
    loadVocalFromPath,
    browseInstrumentalFile,
    browseBackingVocalFile,
    browseBgImageFile,
    setInstrumentalGainDb,
    setBackingVocalGainDb,
    setMelodyGuideGainDb,
    setMelodyGuideStyle,
    setMixMode,
    setPlaybackRate,
    togglePlay,
    pauseAudio,
    seekAudio,
    pushUndoSnapshot,
    undo,
    redo,
    toSentenceCaseLyrics,
    toUpperCaseLyrics,
    stripSectionHeaders,
    runFullAlignment,
    submitSetup,
    resyncWordsFromCurrentLines,
    resetAndResyncAll,
    setLinesPerFrame,
    updateBoundingBox,
    toggleHCenter,
    toggleVCenter,
    updateLineTiming,
    updateWordTiming,
    tapSyncCurrentLine,
    exportAssFile,
    exportLrcFile,
    saveProjectFile,
    saveProjectFileAs,
    saveProjectAsFolder,
    openProjectFromDialog,
    openProjectFromPath,
    loadProjectFile,
    newProject,
    renderMp4Video,
    downloadLastMp4,
    revealLastMp4InFinder,
  };
});
