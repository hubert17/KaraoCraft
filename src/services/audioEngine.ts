import { classifyAudioChannels, type AudioClassificationResult } from './audioClassifier.ts';

export interface DecodedVocalData {
  duration: number;
  sampleRate: number;
  peaksPerSecond: number;
  /** Interleaved [min, max] pairs at peaksPerSecond resolution */
  peaks: Float32Array;
  rmsHz: number;
  /** Short-time RMS energy values at rmsHz (50 Hz = 20ms frames) */
  rmsEnvelope: Float32Array;
  /** Auto-detected classification: full_mix vs isolated_vocal */
  classification: AudioClassificationResult;
}

export type AudioMixMode = 'vocal' | 'instrumental' | 'melody' | 'mix';

type TimeListener = (currentTimeSec: number, isPlaying: boolean) => void;

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

export class KaraokeAudioEngine {
  private ctx: AudioContext | null = null;
  private mixBus: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private limiterEngaged = false;

  private vocalBuffer: AudioBuffer | null = null;
  private extraVocalBuffers = new Map<string, AudioBuffer>();
  private instrumentalBuffer: AudioBuffer | null = null;
  private backingVocalBuffer: AudioBuffer | null = null;
  private melodyGuideBuffer: AudioBuffer | null = null;
  private vocalSource: AudioBufferSourceNode | null = null;
  private extraVocalSources = new Map<string, AudioBufferSourceNode>();
  private instrumentalSource: AudioBufferSourceNode | null = null;
  private backingVocalSource: AudioBufferSourceNode | null = null;
  private melodyGuideSource: AudioBufferSourceNode | null = null;
  private vocalGain: GainNode | null = null;
  private extraVocalGains = new Map<string, GainNode>();
  private instrumentalGain: GainNode | null = null;
  private backingVocalGain: GainNode | null = null;
  private melodyGuideGain: GainNode | null = null;
  private vocalMonitorTrackId: string | null = null;
  private primaryTrackId = 'track-0';

  private mixMode: AudioMixMode = 'vocal';
  private playbackRate = 1.0;
  private instrumentalGainDb = 0;
  private backingVocalGainDb = 0;
  private melodyGuideGainDb = -3;
  private rafId: number | null = null;
  private listeners = new Set<TimeListener>();
  private errorListeners = new Set<(message: string) => void>();
  private hasInstrumental = false;
  private hasBackingVocal = false;
  private hasMelodyGuide = false;

  private playing = false;
  private anchorOffsetSec = 0;
  private anchorCtxTime = 0;
  private durationSec = 0;
  private playGeneration = 0;
  private vocalLoadToken = 0;
  private instLoadToken = 0;
  private backingLoadToken = 0;
  private melodyLoadToken = 0;
  private readonly audioCtxFactory?: () => AudioContext;

  constructor(audioCtxFactory?: () => AudioContext) {
    this.audioCtxFactory = audioCtxFactory;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      if (this.audioCtxFactory) {
        this.ctx = this.audioCtxFactory();
      } else {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.ctx = new AudioCtx();
      }
    }
    if (!this.mixBus) {
      this.mixBus = this.ctx.createGain();
      this.masterLimiter = this.ctx.createDynamicsCompressor();
      this.masterLimiter.threshold.value = -0.8;
      this.masterLimiter.knee.value = 2.0;
      this.masterLimiter.ratio.value = 20.0;
      this.masterLimiter.attack.value = 0.003;
      this.masterLimiter.release.value = 0.08;
      this.masterLimiter.connect(this.ctx.destination);
      // Keep mixBus permanently routed through transparent peak-limiter to avoid live disconnect clicks
      this.mixBus.connect(this.masterLimiter);
      this.limiterEngaged = true;
    }
    return this.ctx;
  }

  shouldEngageLimiter(): boolean {
    if (this.mixMode === 'vocal' || !this.hasInstrumental) return false;
    const multiStemSum =
      this.mixMode === 'mix' ||
      this.hasBackingVocal ||
      (this.mixMode === 'melody' && this.hasMelodyGuide);
    return (
      multiStemSum ||
      this.instrumentalGainDb >= 3.0 ||
      (this.hasBackingVocal && this.backingVocalGainDb >= 3.0) ||
      (this.mixMode === 'melody' && this.hasMelodyGuide && this.melodyGuideGainDb >= 3.0)
    );
  }

  private updateLimiterRouting() {
    if (!this.ctx || !this.mixBus || !this.masterLimiter) return;
    this.limiterEngaged = this.shouldEngageLimiter();
    if (typeof this.masterLimiter.threshold?.setValueAtTime === 'function') {
      // Transparently bypass compression when single-stem unity gain is safe, without disconnecting nodes
      const targetThresh = this.limiterEngaged ? -0.8 : 0.0;
      this.masterLimiter.threshold.setValueAtTime(targetThresh, this.ctx.currentTime);
    }
  }

  onError(listener: (message: string) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  private emitError(message: string) {
    for (const listener of this.errorListeners) {
      listener(message);
    }
  }

  subscribe(listener: TimeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const t = this.getCurrentTime();
    for (const listener of this.listeners) {
      listener(t, this.playing);
    }
  }

  private startSyncLoop() {
    this.stopSyncLoop();
    const tick = () => {
      const cur = this.getCurrentTime();
      if (this.durationSec > 0 && cur >= this.durationSec) {
        this.pause();
        this.anchorOffsetSec = this.durationSec;
        this.emit();
        return;
      }
      this.emit();
      if (this.playing) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopSyncLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private disconnectGain(gain: GainNode | null) {
    if (!gain) return;
    try {
      gain.disconnect();
    } catch {
      // Ignore already disconnected
    }
  }

  private stopSources() {
    if (this.vocalSource) {
      try {
        this.vocalSource.onended = null;
        this.vocalSource.stop();
        this.vocalSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.vocalSource = null;
    }
    this.disconnectGain(this.vocalGain);
    this.vocalGain = null;

    for (const src of this.extraVocalSources.values()) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already stopped
      }
    }
    this.extraVocalSources.clear();
    for (const g of this.extraVocalGains.values()) {
      this.disconnectGain(g);
    }
    this.extraVocalGains.clear();

    if (this.instrumentalSource) {
      try {
        this.instrumentalSource.onended = null;
        this.instrumentalSource.stop();
        this.instrumentalSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.instrumentalSource = null;
    }
    this.disconnectGain(this.instrumentalGain);
    this.instrumentalGain = null;

    if (this.backingVocalSource) {
      try {
        this.backingVocalSource.onended = null;
        this.backingVocalSource.stop();
        this.backingVocalSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.backingVocalSource = null;
    }
    this.disconnectGain(this.backingVocalGain);
    this.backingVocalGain = null;

    if (this.melodyGuideSource) {
      try {
        this.melodyGuideSource.onended = null;
        this.melodyGuideSource.stop();
        this.melodyGuideSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.melodyGuideSource = null;
    }
    this.disconnectGain(this.melodyGuideGain);
    this.melodyGuideGain = null;
  }

  async loadVocalFile(file: File): Promise<DecodedVocalData> {
    this.pause();
    this.anchorOffsetSec = 0;
    this.vocalLoadToken++;
    const token = this.vocalLoadToken;

    const arrayBuffer = await file.arrayBuffer();
    const ctx = this.ensureContext();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    if (token !== this.vocalLoadToken) {
      throw new Error('Superseded by newer vocal load.');
    }
    this.vocalBuffer = audioBuffer;
    this.recomputeDurationSec();
    this.emit();
    return this.extractWaveformAndEnvelope(audioBuffer, file.name);
  }

  async decodeVocalTrack(file: File): Promise<{ buffer: AudioBuffer; decoded: DecodedVocalData }> {
    const arrayBuffer = await file.arrayBuffer();
    const ctx = this.ensureContext();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const decoded = this.extractWaveformAndEnvelope(audioBuffer, file.name);
    return { buffer: audioBuffer, decoded };
  }

  private recomputeDurationSec() {
    let maxDur = this.vocalBuffer?.duration ?? 0;
    maxDur = Math.max(maxDur, this.instrumentalBuffer?.duration ?? 0);
    maxDur = Math.max(maxDur, this.backingVocalBuffer?.duration ?? 0);
    maxDur = Math.max(maxDur, this.melodyGuideBuffer?.duration ?? 0);
    for (const buf of this.extraVocalBuffers.values()) {
      maxDur = Math.max(maxDur, buf.duration);
    }
    this.durationSec = maxDur;
  }

  setExtraVocalBuffer(trackId: string, buffer: AudioBuffer | null) {
    const wasPlaying = this.playing;
    const currentT = this.getCurrentTime();
    if (wasPlaying) {
      this.pause();
    }
    if (buffer) {
      this.extraVocalBuffers.set(trackId, buffer);
    } else {
      this.extraVocalBuffers.delete(trackId);
      if (this.vocalMonitorTrackId === trackId) {
        this.vocalMonitorTrackId = null;
      }
    }
    this.recomputeDurationSec();
    this.applyVolumes();
    this.emit();
    if (wasPlaying) {
      this.anchorOffsetSec = currentT;
      void this.play();
    }
  }

  setPrimaryTrackId(trackId: string) {
    this.primaryTrackId = trackId || 'track-0';
  }

  setVocalMonitorTrack(trackId: string | null) {
    this.vocalMonitorTrackId = trackId;
    this.applyVolumes();
  }

  loadInstrumentalFile(file: File | null) {
    const wasPlaying = this.playing;
    const currentT = this.getCurrentTime();
    if (wasPlaying) {
      this.pause();
    }
    this.instLoadToken++;
    const token = this.instLoadToken;

    if (!file) {
      this.hasInstrumental = false;
      this.instrumentalBuffer = null;
      if (this.mixMode !== 'vocal') {
        this.mixMode = 'vocal';
      }
      this.recomputeDurationSec();
      this.applyVolumes();
      this.emit();
      return;
    }

    this.hasInstrumental = true;
    const ctx = this.ensureContext();
    void file
      .arrayBuffer()
      .then((buf) => ctx.decodeAudioData(buf))
      .then((decoded) => {
        if (token !== this.instLoadToken) return;
        this.instrumentalBuffer = decoded;
        this.recomputeDurationSec();
        this.applyVolumes();
        if (wasPlaying && !this.playing) {
          this.anchorOffsetSec = currentT;
          void this.play();
        }
      })
      .catch((err) => {
        if (token !== this.instLoadToken) return;
        this.hasInstrumental = false;
        this.instrumentalBuffer = null;
        if (this.mixMode !== 'vocal') {
          this.mixMode = 'vocal';
        }
        this.recomputeDurationSec();
        this.emitError(
          `Could not decode instrumental audio: ${err instanceof Error ? err.message : String(err)}`
        );
        this.emit();
      });
  }

  loadBackingVocalFile(file: File | null) {
    const wasPlaying = this.playing;
    const currentT = this.getCurrentTime();
    if (wasPlaying) {
      this.pause();
    }
    this.backingLoadToken++;
    const token = this.backingLoadToken;

    if (!file) {
      this.hasBackingVocal = false;
      this.backingVocalBuffer = null;
      this.recomputeDurationSec();
      this.applyVolumes();
      this.emit();
      return;
    }

    this.hasBackingVocal = true;
    const ctx = this.ensureContext();
    void file
      .arrayBuffer()
      .then((buf) => ctx.decodeAudioData(buf))
      .then((decoded) => {
        if (token !== this.backingLoadToken) return;
        this.backingVocalBuffer = decoded;
        this.recomputeDurationSec();
        this.applyVolumes();
        if (wasPlaying && !this.playing) {
          this.anchorOffsetSec = currentT;
          void this.play();
        }
      })
      .catch((err) => {
        if (token !== this.backingLoadToken) return;
        this.hasBackingVocal = false;
        this.backingVocalBuffer = null;
        this.recomputeDurationSec();
        this.emitError(
          `Could not decode backing vocals: ${err instanceof Error ? err.message : String(err)}`
        );
        this.emit();
      });
  }

  loadMelodyGuideFile(file: File | null) {
    const wasPlaying = this.playing;
    const currentT = this.getCurrentTime();
    if (wasPlaying) {
      this.pause();
    }
    this.melodyLoadToken++;
    const token = this.melodyLoadToken;

    if (!file) {
      this.hasMelodyGuide = false;
      this.melodyGuideBuffer = null;
      if (this.mixMode === 'melody') {
        this.mixMode = this.hasInstrumental ? 'instrumental' : 'vocal';
      }
      this.recomputeDurationSec();
      this.applyVolumes();
      this.emit();
      return;
    }

    this.hasMelodyGuide = true;
    const ctx = this.ensureContext();
    void file
      .arrayBuffer()
      .then((buf) => ctx.decodeAudioData(buf))
      .then((decoded) => {
        if (token !== this.melodyLoadToken) return;
        this.melodyGuideBuffer = decoded;
        this.recomputeDurationSec();
        this.applyVolumes();
        if (wasPlaying && !this.playing) {
          this.anchorOffsetSec = currentT;
          void this.play();
        }
      })
      .catch((err) => {
        if (token !== this.melodyLoadToken) return;
        this.hasMelodyGuide = false;
        this.melodyGuideBuffer = null;
        if (this.mixMode === 'melody') {
          this.mixMode = this.hasInstrumental ? 'instrumental' : 'vocal';
        }
        this.recomputeDurationSec();
        this.emitError(
          `Could not decode melody guide audio: ${err instanceof Error ? err.message : String(err)}`
        );
        this.emit();
      });
  }

  reset() {
    this.pause();
    this.vocalLoadToken++;
    this.instLoadToken++;
    this.backingLoadToken++;
    this.melodyLoadToken++;
    this.vocalBuffer = null;
    this.extraVocalBuffers.clear();
    this.vocalMonitorTrackId = null;
    this.primaryTrackId = 'track-0';
    this.instrumentalBuffer = null;
    this.backingVocalBuffer = null;
    this.melodyGuideBuffer = null;
    this.hasInstrumental = false;
    this.hasBackingVocal = false;
    this.hasMelodyGuide = false;
    this.instrumentalGainDb = 0;
    this.backingVocalGainDb = 0;
    this.melodyGuideGainDb = -3;
    this.mixMode = 'vocal';
    this.playbackRate = 1.0;
    this.anchorOffsetSec = 0;
    this.durationSec = 0;
    this.updateLimiterRouting();
    if (this.ctx && this.ctx.state === 'running' && typeof this.ctx.suspend === 'function') {
      void this.ctx.suspend().catch(() => undefined);
    }
    this.emit();
  }

  private getGainTargets(): {
    vocal: number;
    instrumental: number;
    backingVocal: number;
    melodyGuide: number;
  } {
    if (!this.hasInstrumental || !this.instrumentalBuffer || this.mixMode === 'vocal') {
      return { vocal: 1.0, instrumental: 0.0, backingVocal: 0.0, melodyGuide: 0.0 };
    }
    const instLinear = dbToLinear(this.instrumentalGainDb);
    const backingLinear =
      this.hasBackingVocal && this.backingVocalBuffer
        ? dbToLinear(this.backingVocalGainDb)
        : 0.0;
    const melodyLinear =
      this.hasMelodyGuide && this.melodyGuideBuffer
        ? dbToLinear(this.melodyGuideGainDb)
        : 0.0;
    if (this.mixMode === 'instrumental') {
      return { vocal: 0.0, instrumental: instLinear, backingVocal: backingLinear, melodyGuide: 0.0 };
    }
    if (this.mixMode === 'melody') {
      return {
        vocal: 0.0,
        instrumental: instLinear,
        backingVocal: backingLinear,
        melodyGuide: melodyLinear,
      };
    }
    // Guide mix: full instrumental + backing vocals + softer guide vocal
    return { vocal: 0.45, instrumental: instLinear, backingVocal: backingLinear, melodyGuide: 0.0 };
  }

  private getVocalChannelGains(baseVocalGain: number): {
    primaryVocal: number;
    extraVocals: Map<string, number>;
  } {
    const extraVocals = new Map<string, number>();
    if (baseVocalGain <= 0) {
      for (const id of this.extraVocalBuffers.keys()) {
        extraVocals.set(id, 0);
      }
      return { primaryVocal: 0, extraVocals };
    }

    const monitorId = this.vocalMonitorTrackId;
    // Solo a specific extra vocal stem if requested and present
    if (monitorId && monitorId !== this.primaryTrackId && this.extraVocalBuffers.has(monitorId)) {
      for (const id of this.extraVocalBuffers.keys()) {
        extraVocals.set(id, id === monitorId ? baseVocalGain : 0);
      }
      return { primaryVocal: 0, extraVocals };
    }

    // Solo primary vocal if specifically monitoring primaryTrackId (or a track without its own vocal stem)
    if (monitorId !== null) {
      for (const id of this.extraVocalBuffers.keys()) {
        extraVocals.set(id, 0);
      }
      return { primaryVocal: baseVocalGain, extraVocals };
    }

    // Mix all loaded vocal stems together (e.g. Video Preview)
    const totalActiveVocals = (this.vocalBuffer ? 1 : 0) + this.extraVocalBuffers.size;
    const scale = totalActiveVocals > 1 ? 1 / Math.sqrt(totalActiveVocals) : 1;
    const scaled = baseVocalGain * scale;
    for (const id of this.extraVocalBuffers.keys()) {
      extraVocals.set(id, scaled);
    }
    return { primaryVocal: this.vocalBuffer ? scaled : 0, extraVocals };
  }

  private setGainSmooth(gainNode: GainNode | null, value: number) {
    if (!gainNode) return;
    if (this.ctx && typeof gainNode.gain.setTargetAtTime === 'function') {
      gainNode.gain.setTargetAtTime(value, this.ctx.currentTime, 0.005);
    } else {
      gainNode.gain.value = value;
    }
  }

  private applyVolumes() {
    const { vocal, instrumental, backingVocal, melodyGuide } = this.getGainTargets();
    const { primaryVocal, extraVocals } = this.getVocalChannelGains(vocal);
    this.setGainSmooth(this.vocalGain, primaryVocal);
    for (const [trackId, gNode] of this.extraVocalGains.entries()) {
      this.setGainSmooth(gNode, extraVocals.get(trackId) ?? 0);
    }
    this.setGainSmooth(this.instrumentalGain, instrumental);
    this.setGainSmooth(this.backingVocalGain, backingVocal);
    this.setGainSmooth(this.melodyGuideGain, melodyGuide);
    this.updateLimiterRouting();
  }

  setInstrumentalGainDb(db: number) {
    this.instrumentalGainDb = Math.max(-6, Math.min(6, db));
    this.applyVolumes();
  }

  setBackingVocalGainDb(db: number) {
    this.backingVocalGainDb = Math.max(-12, Math.min(6, db));
    this.applyVolumes();
  }

  setMelodyGuideGainDb(db: number) {
    this.melodyGuideGainDb = Math.max(-9, Math.min(3, db));
    this.applyVolumes();
  }

  setMixMode(mode: AudioMixMode) {
    if (!this.hasInstrumental) {
      this.mixMode = 'vocal';
    } else if (mode === 'melody' && !this.hasMelodyGuide) {
      this.mixMode = 'instrumental';
    } else {
      this.mixMode = mode;
    }
    this.applyVolumes();
  }

  getMixMode(): AudioMixMode {
    return this.mixMode;
  }

  setPlaybackRate(rate: number) {
    const clamped = Math.max(0.5, Math.min(1.5, rate));
    if (this.playing) {
      this.anchorOffsetSec = this.getCurrentTime();
      this.anchorCtxTime = this.ensureContext().currentTime;
    }
    this.playbackRate = clamped;
    if (this.vocalSource) {
      this.vocalSource.playbackRate.value = clamped;
    }
    for (const src of this.extraVocalSources.values()) {
      src.playbackRate.value = clamped;
    }
    if (this.instrumentalSource) {
      this.instrumentalSource.playbackRate.value = clamped;
    }
    if (this.backingVocalSource) {
      this.backingVocalSource.playbackRate.value = clamped;
    }
    if (this.melodyGuideSource) {
      this.melodyGuideSource.playbackRate.value = clamped;
    }
  }

  getPlaybackRate(): number {
    return this.playbackRate;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getCurrentTime(): number {
    if (!this.playing || !this.ctx) {
      return this.anchorOffsetSec;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.anchorCtxTime) * this.playbackRate;
    const t = this.anchorOffsetSec + elapsed;
    return this.durationSec > 0 ? Math.min(this.durationSec, Math.max(0, t)) : Math.max(0, t);
  }

  async play() {
    if (!this.vocalBuffer && this.extraVocalBuffers.size === 0 && !this.instrumentalBuffer) return;
    const gen = ++this.playGeneration;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (gen !== this.playGeneration) return;

    this.stopSources();

    if (this.durationSec > 0 && this.anchorOffsetSec >= this.durationSec - 0.02) {
      this.anchorOffsetSec = 0;
    }

    const offset = Math.max(0, this.anchorOffsetSec);
    const { vocal, instrumental, backingVocal, melodyGuide } = this.getGainTargets();
    const { primaryVocal, extraVocals } = this.getVocalChannelGains(vocal);
    this.updateLimiterRouting();
    const destinationNode = this.mixBus || ctx.destination;
    const startWhen = ctx.currentTime + 0.005;

    const connectStem = (
      buf: AudioBuffer,
      targetGain: number
    ): { gain: GainNode; src: AudioBufferSourceNode } => {
      const gainNode = ctx.createGain();
      if (typeof gainNode.gain.setValueAtTime === 'function' && typeof gainNode.gain.linearRampToValueAtTime === 'function') {
        gainNode.gain.setValueAtTime(0, startWhen);
        gainNode.gain.linearRampToValueAtTime(targetGain, startWhen + 0.004);
      } else {
        gainNode.gain.value = targetGain;
      }
      gainNode.connect(destinationNode);

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = this.playbackRate;
      src.connect(gainNode);
      src.start(startWhen, offset);
      return { gain: gainNode, src };
    };

    if (this.vocalBuffer && offset < this.vocalBuffer.duration) {
      const { gain, src } = connectStem(this.vocalBuffer, primaryVocal);
      this.vocalGain = gain;
      this.vocalSource = src;
    }

    for (const [trackId, buf] of this.extraVocalBuffers.entries()) {
      if (offset < buf.duration) {
        const { gain, src } = connectStem(buf, extraVocals.get(trackId) ?? 0);
        this.extraVocalGains.set(trackId, gain);
        this.extraVocalSources.set(trackId, src);
      }
    }

    if (this.instrumentalBuffer && offset < this.instrumentalBuffer.duration) {
      const { gain, src } = connectStem(this.instrumentalBuffer, instrumental);
      this.instrumentalGain = gain;
      this.instrumentalSource = src;
    }

    if (this.backingVocalBuffer && offset < this.backingVocalBuffer.duration) {
      const { gain, src } = connectStem(this.backingVocalBuffer, backingVocal);
      this.backingVocalGain = gain;
      this.backingVocalSource = src;
    }

    if (this.melodyGuideBuffer && offset < this.melodyGuideBuffer.duration) {
      const { gain, src } = connectStem(this.melodyGuideBuffer, melodyGuide);
      this.melodyGuideGain = gain;
      this.melodyGuideSource = src;
    }

    this.anchorCtxTime = startWhen;
    this.playing = true;
    this.startSyncLoop();
    this.emit();
  }

  pause() {
    this.playGeneration++;
    if (this.playing) {
      this.anchorOffsetSec = this.getCurrentTime();
    }
    this.playing = false;
    this.stopSources();
    this.stopSyncLoop();
    this.emit();
  }

  async togglePlay() {
    if (this.isPlaying()) {
      this.pause();
    } else {
      await this.play();
    }
  }

  seek(timeSec: number) {
    const duration = this.durationSec || 0;
    const clamped = Math.max(0, duration > 0 ? Math.min(duration, timeSec) : timeSec);
    const wasPlaying = this.playing;
    if (wasPlaying) {
      this.stopSources();
    }
    this.anchorOffsetSec = clamped;
    this.anchorCtxTime = this.ctx?.currentTime ?? 0;
    if (wasPlaying) {
      void this.play();
    } else {
      this.emit();
    }
  }

  private extractWaveformAndEnvelope(buffer: AudioBuffer, fileName = ''): DecodedVocalData {
    const duration = buffer.duration;
    const sampleRate = buffer.sampleRate;
    const numChannels = buffer.numberOfChannels;
    const length = buffer.length;

    const ch0 = buffer.getChannelData(0);
    const ch1 = numChannels > 1 ? buffer.getChannelData(1) : null;
    const classification = classifyAudioChannels(ch0, ch1, sampleRate, fileName);

    // 1. Extract high-resolution waveform min/max peaks (100 buckets/sec)
    const peaksPerSecond = 120;
    const totalPeakBuckets = Math.max(1, Math.ceil(duration * peaksPerSecond));
    const samplesPerBucket = length / totalPeakBuckets;
    const peaks = new Float32Array(totalPeakBuckets * 2);

    let maxAbsPeak = 0.001;
    for (let b = 0; b < totalPeakBuckets; b++) {
      const startIdx = Math.floor(b * samplesPerBucket);
      const endIdx = Math.min(length, Math.floor((b + 1) * samplesPerBucket));
      let minVal = 0;
      let maxVal = 0;
      // Stride slightly on huge buffers to keep decode < 50ms
      const step = Math.max(1, Math.floor((endIdx - startIdx) / 64));
      for (let i = startIdx; i < endIdx; i += step) {
        const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
        if (s < minVal) minVal = s;
        if (s > maxVal) maxVal = s;
      }
      peaks[b * 2] = minVal;
      peaks[b * 2 + 1] = maxVal;
      const localMax = Math.max(Math.abs(minVal), Math.abs(maxVal));
      if (localMax > maxAbsPeak) maxAbsPeak = localMax;
    }

    // Normalize peaks nicely to [-1, 1] for crisp visual rendering even on quiet stems
    const normScale = maxAbsPeak > 0.01 ? 0.95 / maxAbsPeak : 1.0;
    for (let i = 0; i < peaks.length; i++) {
      peaks[i] = Math.max(-1, Math.min(1, peaks[i] * normScale));
    }

    // 2. Extract 50 Hz (20ms) RMS vocal energy envelope with mild first-difference vocal emphasis
    const rmsHz = 50;
    const totalRmsFrames = Math.max(1, Math.ceil(duration * rmsHz));
    const samplesPerFrame = length / totalRmsFrames;
    const rmsEnvelope = new Float32Array(totalRmsFrames);

    let maxRms = 0.0001;
    for (let f = 0; f < totalRmsFrames; f++) {
      const startIdx = Math.floor(f * samplesPerFrame);
      const endIdx = Math.min(length, Math.floor((f + 1) * samplesPerFrame));
      let sumSq = 0;
      let count = 0;
      const step = Math.max(1, Math.floor((endIdx - startIdx) / 128));
      for (let i = startIdx; i < endIdx; i += step) {
        const cur = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
        const prev = i > 0 ? (ch1 ? (ch0[i - 1] + ch1[i - 1]) * 0.5 : ch0[i - 1]) : cur;
        // Pre-emphasis suppresses sub-bass rumble and accentuates vocal formants/consonants
        const emphasized = cur - 0.85 * prev;
        const blended = 0.65 * cur + 0.35 * emphasized;
        sumSq += blended * blended;
        count++;
      }
      const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
      rmsEnvelope[f] = rms;
      if (rms > maxRms) maxRms = rms;
    }

    for (let f = 0; f < totalRmsFrames; f++) {
      rmsEnvelope[f] = rmsEnvelope[f] / maxRms;
    }

    return {
      duration,
      sampleRate,
      peaksPerSecond,
      peaks,
      rmsHz,
      rmsEnvelope,
      classification,
    };
  }
}

export const audioEngine = new KaraokeAudioEngine();

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read audio file'));
    reader.readAsDataURL(file);
  });
}

export function base64ToFile(base64: string, fileName: string, mimeType = 'audio/wav'): File {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], fileName, { type: mimeType });
}
