import { ref } from 'vue';
import type {
  AlignLyricsMmsResult,
  StudioCapabilities,
  StudioProgressPayload,
  StudioTransport,
} from './platform.ts';

export const CHUNKED_UPLOAD_THRESHOLD_BYTES = 40 * 1024 * 1024;

export const webAuthRequired = ref(false);
export const webAuthenticated = ref(true);
export const webAuthError = ref<string | null>(null);
export const webSessionNotice = ref<string | null>(null);
export const webSessionAlive = ref(false);
export const webFastAudioProxy = ref(true);
export const webPreferredProxyCodec = ref<'opus' | 'aac'>('opus');

export function formatPasscodeInput(
  rawValue: string,
  prevValue: string,
  isDeletingBackward: boolean
): string {
  const cleanRaw = rawValue.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
  const cleanPrev = prevValue.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);

  if (isDeletingBackward) {
    // If previous ended with '-' (e.g. "7XMX-") and browser only deleted '-', erase the 4th char too
    if (prevValue.endsWith('-') && !rawValue.includes('-') && cleanRaw === cleanPrev && cleanRaw.length === 4) {
      return cleanRaw.slice(0, 3);
    }
    if (cleanRaw.length <= 4) {
      return cleanRaw;
    }
    return `${cleanRaw.slice(0, 4)}-${cleanRaw.slice(4)}`;
  }

  if (cleanRaw.length < 4) {
    return cleanRaw;
  }
  return `${cleanRaw.slice(0, 4)}-${cleanRaw.slice(4)}`;
}

export interface WebAssetRef {
  assetId: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export interface ImportedZipAssetItem extends WebAssetRef {
  role: string;
  trackIndex: number | null;
}

export interface SseJobEventPayload {
  eventType: 'queued' | 'progress' | 'complete' | 'error';
  stage: string;
  percent: number;
  message: string;
  result?: unknown;
  error?: string;
}

const uploadedAssetIds = new WeakMap<File, string>();
const inFlightUploads = new WeakMap<File, Promise<string>>();

export function selectUploadStrategy(sizeBytes: number): 'multipart' | 'chunked' {
  return sizeBytes > CHUNKED_UPLOAD_THRESHOLD_BYTES ? 'chunked' : 'multipart';
}

export function parseSseJobPayload(raw: string): SseJobEventPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<SseJobEventPayload>;
    if (!parsed || typeof parsed.eventType !== 'string') return null;
    return {
      eventType: parsed.eventType as SseJobEventPayload['eventType'],
      stage: typeof parsed.stage === 'string' ? parsed.stage : '',
      percent: typeof parsed.percent === 'number' ? parsed.percent : 0,
      message: typeof parsed.message === 'string' ? parsed.message : '',
      result: parsed.result,
      error: typeof parsed.error === 'string' ? parsed.error : undefined,
    };
  } catch {
    return null;
  }
}

export function registerFileAssetId(file: File, assetId: string) {
  uploadedAssetIds.set(file, assetId);
}

export function getRegisteredAssetId(file: File): string | null {
  return uploadedAssetIds.get(file) ?? null;
}

export function clearRegisteredAssetId(file: File) {
  uploadedAssetIds.delete(file);
  inFlightUploads.delete(file);
}

export function probeOpusSupport(): 'opus' | 'aac' {
  if (typeof document === 'undefined') {
    return 'opus';
  }
  try {
    const audio = document.createElement('audio');
    const support = audio.canPlayType('audio/webm; codecs="opus"');
    const codec: 'opus' | 'aac' = support === 'probably' || support === 'maybe' ? 'opus' : 'aac';
    webPreferredProxyCodec.value = codec;
    return codec;
  } catch {
    webPreferredProxyCodec.value = 'aac';
    return 'aac';
  }
}

export async function probeHealth(opts?: { passive?: boolean }): Promise<{
  isKaraoCraftWeb: boolean;
  authRequired: boolean;
  authenticated: boolean;
  sessionAlive: boolean;
  fastAudioProxy: boolean;
}> {
  try {
    const url = opts?.passive ? '/api/health?passive=1' : '/api/health';
    const res = await fetch(url, {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!res.ok) {
      return {
        isKaraoCraftWeb: false,
        authRequired: false,
        authenticated: false,
        sessionAlive: false,
        fastAudioProxy: true,
      };
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        isKaraoCraftWeb: false,
        authRequired: false,
        authenticated: false,
        sessionAlive: false,
        fastAudioProxy: true,
      };
    }
    const data = (await res.json()) as {
      app?: string;
      mode?: string;
      authRequired?: boolean;
      authenticated?: boolean;
      sessionAlive?: boolean;
      fastAudioProxy?: boolean;
    };
    const isWeb = data.app === 'karaocraft' && data.mode === 'web';
    if (isWeb) {
      webAuthRequired.value = Boolean(data.authRequired);
      webAuthenticated.value = Boolean(data.authenticated);
      webSessionAlive.value = Boolean(data.sessionAlive);
      webFastAudioProxy.value = data.fastAudioProxy !== false;
    }
    return {
      isKaraoCraftWeb: isWeb,
      authRequired: Boolean(data.authRequired),
      authenticated: Boolean(data.authenticated),
      sessionAlive: Boolean(data.sessionAlive),
      fastAudioProxy: data.fastAudioProxy !== false,
    };
  } catch {
    return {
      isKaraoCraftWeb: false,
      authRequired: false,
      authenticated: false,
      sessionAlive: false,
      fastAudioProxy: true,
    };
  }
}

export async function loginWebPasscode(passcode: string): Promise<boolean> {
  webAuthError.value = null;
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok) {
      webAuthError.value = data.error || 'Invalid access passcode.';
      webAuthenticated.value = false;
      webSessionAlive.value = false;
      return false;
    }
    webAuthenticated.value = true;
    webSessionAlive.value = true;
    webAuthError.value = null;
    webSessionNotice.value = null;
    return true;
  } catch (err) {
    webAuthError.value = err instanceof Error ? err.message : 'Failed to connect to host.';
    return false;
  }
}

export async function logoutWebSession(): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
  } catch {
    // Ignore
  } finally {
    if (webAuthRequired.value) {
      webAuthenticated.value = false;
    }
  }
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  if (res.status === 401) {
    webAuthenticated.value = false;
    return 'Session locked or expired. Please enter the access passcode.';
  }
  try {
    const data = (await res.json()) as { error?: string };
    if (data?.error) return data.error;
  } catch {
    // Ignore non-JSON errors
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function uploadWithXhr(
  method: 'POST' | 'PUT',
  url: string,
  body: FormData | Blob,
  headers: Record<string, string>,
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<{ ok: boolean; status: number; text: string }> {
  if (typeof XMLHttpRequest === 'undefined') {
    const res = await fetch(url, {
      method,
      credentials: 'include',
      headers,
      body,
    });
    return {
      ok: res.ok,
      status: res.status,
      text: await res.text(),
    };
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.withCredentials = true;
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress(ev.loaded, ev.total);
        }
      };
    }
    xhr.onload = () => {
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        text: xhr.responseText || '',
      });
    };
    xhr.onerror = () => reject(new Error('Network error while uploading file to host.'));
    xhr.onabort = () => reject(new Error('Upload was cancelled.'));
    xhr.send(body);
  });
}

function parseApiErrorText(status: number, text: string, fallback: string): string {
  if (status === 401) {
    webAuthenticated.value = false;
    return 'Session locked or expired. Please enter the access passcode.';
  }
  try {
    const data = JSON.parse(text) as { error?: string };
    if (data?.error) return data.error;
  } catch {
    // Ignore non-JSON
  }
  return `${fallback} (HTTP ${status})`;
}

async function uploadMultipart(
  file: File,
  kind: 'audio' | 'image' | 'zip',
  onProgress?: (pct: number) => void
): Promise<string> {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', file, file.name);
  const res = await uploadWithXhr(
    'POST',
    '/api/assets',
    form,
    {},
    onProgress
      ? (loaded, total) => {
          onProgress(Math.min(99, Math.round((loaded / total) * 100)));
        }
      : undefined
  );
  if (!res.ok) {
    throw new Error(parseApiErrorText(res.status, res.text, `Failed to upload ${file.name}`));
  }
  const data = JSON.parse(res.text) as WebAssetRef;
  onProgress?.(100);
  return data.assetId;
}

async function uploadChunked(
  file: File,
  kind: 'audio' | 'image' | 'zip',
  onProgress?: (pct: number) => void
): Promise<string> {
  const initRes = await fetch('/api/uploads/init', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      totalSize: file.size,
      kind,
    }),
  });
  if (!initRes.ok) {
    throw new Error(await readApiError(initRes, `Failed to initialize upload for ${file.name}`));
  }
  const { uploadId, chunkSize } = (await initRes.json()) as {
    uploadId: string;
    chunkSize: number;
  };

  let offset = 0;
  while (offset < file.size) {
    const end = Math.min(file.size, offset + chunkSize);
    const slice = file.slice(offset, end);
    const putRes = await uploadWithXhr(
      'PUT',
      `/api/uploads/${encodeURIComponent(uploadId)}/chunk?offset=${offset}`,
      slice,
      { 'Content-Type': 'application/octet-stream' },
      onProgress
        ? (loaded) => {
            const totalUploaded = Math.min(file.size, offset + loaded);
            onProgress(Math.min(99, Math.round((totalUploaded / file.size) * 100)));
          }
        : undefined
    );
    if (!putRes.ok) {
      throw new Error(
        parseApiErrorText(putRes.status, putRes.text, `Failed uploading chunk for ${file.name}`)
      );
    }
    offset = end;
    onProgress?.(Math.min(99, Math.round((offset / file.size) * 100)));
  }

  const completeRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
    method: 'POST',
    credentials: 'include',
  });
  if (!completeRes.ok) {
    throw new Error(await readApiError(completeRes, `Failed completing upload for ${file.name}`));
  }
  const asset = (await completeRes.json()) as WebAssetRef;
  onProgress?.(100);
  return asset.assetId;
}

export async function ensureFileUploaded(
  file: File,
  kind: 'audio' | 'image' | 'zip',
  onProgress?: (pct: number) => void
): Promise<string> {
  const existing = uploadedAssetIds.get(file);
  if (existing) return existing;

  const pending = inFlightUploads.get(file);
  if (pending) return pending;

  const promise = (async () => {
    const strategy = selectUploadStrategy(file.size);
    const id =
      strategy === 'chunked'
        ? await uploadChunked(file, kind, onProgress)
        : await uploadMultipart(file, kind, onProgress);
    uploadedAssetIds.set(file, id);
    return id;
  })();

  inFlightUploads.set(file, promise);
  try {
    return await promise;
  } finally {
    inFlightUploads.delete(file);
  }
}

export async function fetchWebAssetAsFile(
  asset: { assetId: string; fileName: string; mimeType: string },
  opts?: { preview?: boolean; codecOverride?: 'opus' | 'aac' }
): Promise<File> {
  const wantPreview = Boolean(opts?.preview && webFastAudioProxy.value);
  const codec = opts?.codecOverride ?? webPreferredProxyCodec.value;
  const query = wantPreview ? `?preview=${encodeURIComponent(codec)}` : '';
  const res = await fetch(`/api/assets/${encodeURIComponent(asset.assetId)}${query}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(await readApiError(res, `Failed loading ${asset.fileName}`));
  }
  const blob = await res.blob();
  const actualType = res.headers.get('content-type') || asset.mimeType || blob.type;
  const file = new File([blob], asset.fileName, { type: actualType });
  // Map preview proxy File back to its lossless master assetId on the Mac host
  registerFileAssetId(file, asset.assetId);
  return file;
}

async function runWebJob<TResult>(
  endpoint: string,
  body: Record<string, unknown>,
  onProgress?: (ev: StudioProgressPayload) => void
): Promise<TResult> {
  const startRes = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!startRes.ok) {
    const err = new Error(await readApiError(startRes, 'Failed starting studio job'));
    (err as Error & { status?: number }).status = startRes.status;
    throw err;
  }
  const { jobId } = (await startRes.json()) as { jobId: string };

  return new Promise<TResult>((resolve, reject) => {
    const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`, {
      withCredentials: true,
    });
    let settled = false;

    const finishOk = (result: TResult) => {
      if (settled) return;
      settled = true;
      es.close();
      resolve(result);
    };

    const finishErr = (msg: string) => {
      if (settled) return;
      settled = true;
      es.close();
      reject(new Error(msg));
    };

    const handleMsg = (ev: MessageEvent<string>) => {
      const parsed = parseSseJobPayload(ev.data);
      if (!parsed) return;
      if (parsed.eventType === 'queued' || parsed.eventType === 'progress') {
        onProgress?.({
          stage: parsed.stage,
          percent: parsed.percent,
          message: parsed.message,
        });
      } else if (parsed.eventType === 'complete') {
        finishOk(parsed.result as TResult);
      } else if (parsed.eventType === 'error') {
        finishErr(parsed.error || parsed.message || 'Job failed.');
      }
    };

    es.addEventListener('queued', handleMsg as EventListener);
    es.addEventListener('progress', handleMsg as EventListener);
    es.addEventListener('complete', handleMsg as EventListener);
    es.addEventListener('error', (ev) => {
      if (ev instanceof MessageEvent && typeof ev.data === 'string') {
        handleMsg(ev);
        return;
      }
      if (!settled) {
        finishErr('Lost connection to KaraoCraft host while running job.');
      }
    });
  });
}

async function withAssetExpiryRetry<T>(files: Array<File | null | undefined>, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const status = (err as Error & { status?: number })?.status;
    if (status === 404) {
      files.forEach((f) => {
        if (f) clearRegisteredAssetId(f);
      });
      return fn();
    }
    throw err;
  }
}

export interface WebZipAssetInput {
  role: string;
  trackIndex: number | null;
  file: File;
  ext: string;
}

export async function exportWebProjectZip(
  defaultName: string,
  projectJson: Record<string, unknown>,
  assets: WebZipAssetInput[]
): Promise<{ assetId: string; fileName: string; downloadUrl: string }> {
  const uploadedSpecs = await Promise.all(
    assets.map(async (item) => {
      const kind = item.role === 'background' ? 'image' : 'audio';
      const assetId = await ensureFileUploaded(item.file, kind);
      return {
        role: item.role,
        trackIndex: item.trackIndex,
        assetId,
        ext: item.ext,
      };
    })
  );

  const res = await fetch('/api/project/export-zip', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      defaultName,
      projectJson,
      assets: uploadedSpecs,
    }),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res, 'Failed packing project ZIP'));
  }
  return (await res.json()) as { assetId: string; fileName: string; downloadUrl: string };
}

export async function importWebProjectZip(
  zipFile: File,
  onUploadProgress?: (pct: number) => void
): Promise<{ projectJsonText: string; assets: ImportedZipAssetItem[] }> {
  const zipAssetId = await ensureFileUploaded(zipFile, 'zip', onUploadProgress);
  const res = await fetch('/api/project/import-zip', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assetId: zipAssetId }),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res, 'Failed opening project ZIP'));
  }
  return (await res.json()) as { projectJsonText: string; assets: ImportedZipAssetItem[] };
}

export const webTransport: StudioTransport = {
  async checkCapabilities(): Promise<StudioCapabilities> {
    const res = await fetch('/api/capabilities', { credentials: 'include' });
    if (!res.ok) {
      throw new Error(await readApiError(res, 'Failed checking host studio capabilities'));
    }
    return (await res.json()) as StudioCapabilities;
  },

  async separateStems(params, onProgress) {
    return withAssetExpiryRetry([params.audioFile], async () => {
      const assetId = await ensureFileUploaded(params.audioFile, 'audio');
      const res = await runWebJob<{
        vocalAsset: WebAssetRef;
        instrumentalAsset: WebAssetRef;
        backingVocalAsset: WebAssetRef | null;
        modeUsed: string;
      }>(
        '/api/jobs/separate',
        {
          assetId,
          mode: params.mode,
          songTitle: params.songTitle,
        },
        onProgress
      );

      const [vocalFile, instrumentalFile, backingVocalFile] = await Promise.all([
        fetchWebAssetAsFile(res.vocalAsset, { preview: true }),
        fetchWebAssetAsFile(res.instrumentalAsset, { preview: true }),
        res.backingVocalAsset
          ? fetchWebAssetAsFile(res.backingVocalAsset, { preview: true })
          : Promise.resolve(null),
      ]);

      return {
        vocalFile,
        vocalPath: '',
        instrumentalFile,
        instrumentalPath: '',
        backingVocalFile,
        backingVocalPath: null,
        modeUsed: res.modeUsed,
      };
    });
  },

  async alignLyricsMms(params) {
    return withAssetExpiryRetry([params.vocalFile], async () => {
      const assetId = await ensureFileUploaded(params.vocalFile, 'audio');
      return runWebJob<AlignLyricsMmsResult>('/api/jobs/align', {
        assetId,
        lyricWords: params.lyricWords,
      });
    });
  },

  async generateMelodyGuide(params) {
    return withAssetExpiryRetry([params.vocalFile, params.instrumentalFile], async () => {
      const vocalAssetId = await ensureFileUploaded(params.vocalFile, 'audio');
      const instrumentalAssetId = params.instrumentalFile
        ? await ensureFileUploaded(params.instrumentalFile, 'audio')
        : null;

      const res = await runWebJob<{
        asset: WebAssetRef;
        style: string;
        engineUsed: string;
      }>('/api/jobs/melody', {
        vocalAssetId,
        instrumentalAssetId,
        style: params.style,
        songTitle: params.songTitle,
      });

      const file = await fetchWebAssetAsFile(res.asset, { preview: true });
      return {
        file,
        fileName: res.asset.fileName,
        filePath: '',
        style: res.style,
        engineUsed: res.engineUsed,
      };
    });
  },

  async renderMp4(params, onProgress) {
    return withAssetExpiryRetry(
      [params.audioFile, params.backingVocalFile, params.melodyGuideFile, params.bgImageFile],
      async () => {
        const [audioAssetId, backingVocalAssetId, melodyGuideAssetId, bgImageAssetId] =
          await Promise.all([
            ensureFileUploaded(params.audioFile, 'audio'),
            params.backingVocalFile
              ? ensureFileUploaded(params.backingVocalFile, 'audio')
              : Promise.resolve(null),
            params.melodyGuideFile
              ? ensureFileUploaded(params.melodyGuideFile, 'audio')
              : Promise.resolve(null),
            params.bgImageFile
              ? ensureFileUploaded(params.bgImageFile, 'image')
              : Promise.resolve(null),
          ]);

        const res = await runWebJob<{
          assetId: string;
          fileName: string;
          downloadUrl: string;
          encoderUsed: string;
        }>(
          '/api/jobs/render',
          {
            assContent: params.assContent,
            audioAssetId,
            audioGainDb: params.audioGainDb,
            backingVocalAssetId,
            backingVocalGainDb: params.backingVocalGainDb,
            melodyGuideAssetId,
            melodyGuideGainDb: params.melodyGuideGainDb,
            bgColor: params.bgColor,
            bgImageAssetId,
            width: params.width,
            height: params.height,
            durationSec: params.durationSec,
            outputFilename: params.outputFilename,
          },
          onProgress
        );

        return {
          outputPath: null,
          downloadUrl: res.downloadUrl,
          fileName: res.fileName,
          encoderUsed: res.encoderUsed,
        };
      }
    );
  },
};
