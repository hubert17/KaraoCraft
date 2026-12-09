import { ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';
import { fileToBase64 } from './audioEngine.ts';
import { probeHealth, probeOpusSupport, webTransport } from './webBackend.ts';

export type PlatformUnlisten = () => void;
export type PlatformMode = 'desktop' | 'web' | 'static-preview';

export type WindowFileDropEvent =
  | { type: 'enter' | 'over' | 'leave' }
  | { type: 'drop'; paths: string[] };

export interface StudioCapabilities {
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  libassAvailable: boolean;
  alignerAvailable: boolean;
  alignerEngine: string | null;
  separatorAvailable: boolean;
}

export interface StudioProgressPayload {
  stage: string;
  percent: number;
  message: string;
}

export interface SeparateStemsParams {
  audioFile: File;
  audioPath: string;
  mode: 'fast' | 'max';
  songTitle: string | null;
}

export interface SeparateStemsResult {
  vocalFile: File;
  vocalPath: string;
  instrumentalFile: File;
  instrumentalPath: string;
  backingVocalFile: File | null;
  backingVocalPath: string | null;
  modeUsed: string;
}

export interface AlignLyricsMmsParams {
  vocalFile: File;
  vocalPath: string;
  lyricWords: string[];
}

export interface AlignedWordOutput {
  word: string;
  start: number;
  end: number;
}

export interface AlignLyricsMmsResult {
  available: boolean;
  engine: string | null;
  words: AlignedWordOutput[];
}

export interface GenerateMelodyGuideParams {
  vocalFile: File;
  vocalPath: string;
  instrumentalPath: string;
  instrumentalFile: File | null;
  style: 'flute' | 'synth';
  songTitle: string | null;
}

export interface GenerateMelodyGuideResult {
  file: File;
  fileName: string;
  filePath: string;
  style: string;
  engineUsed: string;
}

export interface RenderMp4Params {
  assContent: string;
  audioFile: File;
  audioPath: string;
  audioGainDb: number;
  backingVocalFile: File | null;
  backingVocalPath: string;
  backingVocalGainDb: number;
  melodyGuideFile: File | null;
  melodyGuidePath: string;
  melodyGuideGainDb: number;
  bgColor: string;
  bgImageFile: File | null;
  bgImagePath: string;
  width: number;
  height: number;
  durationSec: number;
  outputFilename: string;
}

export interface RenderMp4Result {
  outputPath: string | null;
  downloadUrl: string | null;
  fileName: string;
  encoderUsed: string;
}

export interface StudioTransport {
  checkCapabilities(): Promise<StudioCapabilities>;
  separateStems(
    params: SeparateStemsParams,
    onProgress?: (ev: StudioProgressPayload) => void
  ): Promise<SeparateStemsResult>;
  alignLyricsMms(params: AlignLyricsMmsParams): Promise<AlignLyricsMmsResult>;
  generateMelodyGuide(params: GenerateMelodyGuideParams): Promise<GenerateMelodyGuideResult>;
  renderMp4(
    params: RenderMp4Params,
    onProgress?: (ev: StudioProgressPayload) => void
  ): Promise<RenderMp4Result>;
}

interface LocalFileMeta {
  filePath: string;
  fileName: string;
  mimeType: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const platformModeRef = ref<PlatformMode>(
  isTauriRuntime() ? 'desktop' : 'static-preview'
);
export const isDesktopHostRef = ref<boolean>(isTauriRuntime());
export const hasStudioBackendRef = ref<boolean>(isTauriRuntime());

export function isDesktopHost(): boolean {
  return isDesktopHostRef.value;
}

export function hasStudioBackend(): boolean {
  return hasStudioBackendRef.value;
}

export function getPlatformMode(): PlatformMode {
  return platformModeRef.value;
}

export async function initPlatformRuntime(): Promise<PlatformMode> {
  if (isTauriRuntime()) {
    platformModeRef.value = 'desktop';
    isDesktopHostRef.value = true;
    hasStudioBackendRef.value = true;
    return 'desktop';
  }

  const health = await probeHealth();
  if (health.isKaraoCraftWeb) {
    probeOpusSupport();
    platformModeRef.value = 'web';
    isDesktopHostRef.value = false;
    hasStudioBackendRef.value = true;
    return 'web';
  }

  platformModeRef.value = 'static-preview';
  isDesktopHostRef.value = false;
  hasStudioBackendRef.value = false;
  return 'static-preview';
}

export function isMacOS(): boolean {
  if (typeof navigator === 'undefined') return true;
  const platformHint = navigator.platform || navigator.userAgent || '';
  return /mac/i.test(platformHint);
}

export function formatShortcut(key: string, opts?: { shift?: boolean }): string {
  const upper = key.toUpperCase();
  if (isMacOS()) {
    return opts?.shift ? `⇧⌘${upper}` : `⌘${upper}`;
  }
  return opts?.shift ? `Ctrl+Shift+${upper}` : `Ctrl+${upper}`;
}

export async function invokeBackend<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error(`Backend command "${command}" requires the desktop runtime.`);
  }
  return invoke<T>(command, args);
}

export async function listenBackend<T>(
  event: string,
  handler: (payload: T) => void
): Promise<PlatformUnlisten> {
  if (!isTauriRuntime()) return () => {};
  try {
    return await listen<T>(event, (ev) => handler(ev.payload));
  } catch {
    return () => {};
  }
}

export async function listenWindowFileDrop(
  handler: (event: WindowFileDropEvent) => void | Promise<void>
): Promise<PlatformUnlisten> {
  if (!isTauriRuntime()) return () => {};
  try {
    return await getCurrentWebview().onDragDropEvent(async (event) => {
      const { type } = event.payload;
      if (type === 'drop') {
        await handler({ type: 'drop', paths: event.payload.paths ?? [] });
      } else if (type === 'enter' || type === 'over' || type === 'leave') {
        await handler({ type });
      }
    });
  } catch {
    return () => {};
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await openUrl(url);
      return;
    } catch {
      // Fall back to browser window.open
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function startWindowDrag(): void {
  if (!isTauriRuntime()) return;
  void invoke('start_window_drag').catch(() => undefined);
}

export function toggleWindowMaximize(): void {
  if (!isTauriRuntime()) return;
  void invoke('toggle_window_maximize').catch(() => undefined);
}

export async function syncDesktopWindowTheme(pref: 'system' | 'light' | 'dark'): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setTheme(pref === 'system' ? null : pref);
  } catch {
    // Ignore if window theme API unavailable
  }
}

async function loadDesktopBinaryAsFile(meta: LocalFileMeta, kind: 'audio' | 'image'): Promise<File> {
  const bytes = await invokeBackend<ArrayBuffer>('read_local_binary_file', {
    filePath: meta.filePath,
    kind,
  });
  return new File([bytes], meta.fileName, { type: meta.mimeType });
}

const desktopTransport: StudioTransport = {
  async checkCapabilities() {
    return invokeBackend<StudioCapabilities>('check_system_capabilities');
  },

  async separateStems(params, onProgress) {
    let unlisten: PlatformUnlisten | null = null;
    try {
      if (onProgress) {
        unlisten = await listenBackend<StudioProgressPayload>('separation-progress', onProgress);
      }
      const ext = params.audioFile.name.split('.').pop() || 'mp3';
      const directPath = params.audioPath || null;
      const b64 = directPath ? '' : await fileToBase64(params.audioFile);

      const res = await invokeBackend<{
        vocalPath: string;
        instrumentalPath: string;
        backingVocalPath: string | null;
        modeUsed: string;
      }>('separate_audio_stems', {
        request: {
          audioPath: directPath,
          audioBase64: b64,
          audioExt: ext,
          mode: params.mode,
          songTitle: params.songTitle,
        },
      });

      const vocalMeta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
        filePath: res.vocalPath,
        fileName: null,
        projectDir: null,
      });
      const vocalFile = await loadDesktopBinaryAsFile(vocalMeta, 'audio');

      const instMeta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
        filePath: res.instrumentalPath,
        fileName: null,
        projectDir: null,
      });
      const instrumentalFile = await loadDesktopBinaryAsFile(instMeta, 'audio');

      let backingVocalFile: File | null = null;
      let backingVocalPath: string | null = null;
      if (res.backingVocalPath) {
        const bvMeta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
          filePath: res.backingVocalPath,
          fileName: null,
          projectDir: null,
        });
        backingVocalFile = await loadDesktopBinaryAsFile(bvMeta, 'audio');
        backingVocalPath = bvMeta.filePath;
      }

      return {
        vocalFile,
        vocalPath: vocalMeta.filePath,
        instrumentalFile,
        instrumentalPath: instMeta.filePath,
        backingVocalFile,
        backingVocalPath,
        modeUsed: res.modeUsed,
      };
    } finally {
      unlisten?.();
    }
  },

  async alignLyricsMms(params) {
    const ext = params.vocalFile.name.split('.').pop() || 'mp3';
    const directPath = params.vocalPath || null;
    const b64 = directPath ? null : await fileToBase64(params.vocalFile);
    return invokeBackend<AlignLyricsMmsResult>('align_lyrics_mms', {
      audioPath: directPath,
      audioBase64: b64,
      audioExt: ext,
      lyricWords: params.lyricWords,
    });
  },

  async generateMelodyGuide(params) {
    const ext = params.vocalFile.name.split('.').pop() || 'flac';
    const directVocalPath = params.vocalPath || null;
    const vocalBase64 = directVocalPath ? '' : await fileToBase64(params.vocalFile);

    const res = await invokeBackend<{
      filePath: string;
      fileName: string;
      style: string;
      engineUsed: string;
    }>('generate_melody_guide', {
      request: {
        vocalPath: directVocalPath,
        vocalBase64,
        vocalExt: ext,
        instrumentalPath: params.instrumentalPath || null,
        style: params.style,
        songTitle: params.songTitle,
      },
    });

    const meta = await invokeBackend<LocalFileMeta>('read_local_audio_file', {
      filePath: res.filePath,
      fileName: null,
      projectDir: null,
    });
    const file = await loadDesktopBinaryAsFile(meta, 'audio');

    return {
      file,
      fileName: meta.fileName,
      filePath: meta.filePath,
      style: res.style,
      engineUsed: res.engineUsed,
    };
  },

  async renderMp4(params, onProgress) {
    let unlisten: PlatformUnlisten | null = null;
    try {
      if (onProgress) {
        unlisten = await listenBackend<StudioProgressPayload>('render-progress', onProgress);
      }

      const ext = params.audioFile.name.split('.').pop() || 'mp3';
      const directAudioPath = params.audioPath || null;
      const audioBase64 = directAudioPath ? '' : await fileToBase64(params.audioFile);

      const directBackingPath = params.backingVocalPath || null;
      const backingVocalBase64 =
        params.backingVocalFile && !directBackingPath
          ? await fileToBase64(params.backingVocalFile)
          : null;
      const backingVocalExt = params.backingVocalFile
        ? params.backingVocalFile.name.split('.').pop() || 'flac'
        : null;

      const directMelodyPath = params.melodyGuidePath || null;
      const melodyGuideBase64 =
        params.melodyGuideFile && !directMelodyPath
          ? await fileToBase64(params.melodyGuideFile)
          : null;
      const melodyGuideExt = params.melodyGuideFile
        ? params.melodyGuideFile.name.split('.').pop() || 'flac'
        : null;

      const directBgPath = params.bgImagePath || null;
      const bgImageBase64 =
        params.bgImageFile && !directBgPath ? await fileToBase64(params.bgImageFile) : null;
      const bgImageExt = params.bgImageFile
        ? params.bgImageFile.name.split('.').pop() || 'png'
        : null;

      const res = await invokeBackend<{ outputPath: string; encoderUsed: string }>(
        'render_karaoke_mp4',
        {
          request: {
            assContent: params.assContent,
            audioPath: directAudioPath,
            audioBase64,
            audioExt: ext,
            audioGainDb: params.audioGainDb,
            backingVocalPath: directBackingPath,
            backingVocalBase64,
            backingVocalExt,
            backingVocalGainDb: params.backingVocalGainDb,
            melodyGuidePath: directMelodyPath,
            melodyGuideBase64,
            melodyGuideExt,
            melodyGuideGainDb: params.melodyGuideGainDb,
            bgColor: params.bgColor,
            bgImagePath: directBgPath,
            bgImageBase64,
            bgImageExt,
            width: params.width,
            height: params.height,
            durationSec: params.durationSec,
            outputFilename: params.outputFilename,
          },
        }
      );

      return {
        outputPath: res.outputPath,
        downloadUrl: null,
        fileName: params.outputFilename,
        encoderUsed: res.encoderUsed,
      };
    } finally {
      unlisten?.();
    }
  },
};

export function getStudioTransport(): StudioTransport {
  if (isTauriRuntime()) {
    return desktopTransport;
  }
  if (platformModeRef.value === 'web') {
    return webTransport;
  }
  throw new Error('Studio backend requires either the KaraoCraft desktop app or an active web host.');
}
