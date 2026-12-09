<script setup lang="ts">
import { showAboutModalRef, showFirstRunSetupRef } from '../stores/projectStore';
import { isDesktopHost, openExternalUrl } from '@/services/platform';
import { ExternalLink, Heart, Cpu, Film, Sparkles, Layers, Code2, Download, Globe } from '@lucide/vue';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

const showAboutModal = showAboutModalRef;
const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.6.0';
const REPO_URL = 'https://github.com/hubert17/KaraoCraft';

function openExternal(url: string) {
  void openExternalUrl(url);
}
</script>

<template>
  <Dialog :open="showAboutModal" @update:open="showAboutModal = $event">
    <DialogContent class="sm:max-w-xl flex flex-col max-h-[88dvh] sm:max-h-[85vh] overflow-hidden p-0 rounded-2xl bg-card border-border text-foreground shadow-2xl gap-0">
      <!-- Sticky Header -->
      <DialogHeader class="shrink-0 px-4 pt-5 pb-3.5 pr-12 sm:px-7 sm:pt-6 sm:pb-4 sm:pr-14 border-b border-border bg-card text-left gap-0">
        <div class="flex items-baseline gap-2">
          <span class="text-3xl sm:text-4xl font-serif font-bold text-foreground">𝄞</span>
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2 sm:gap-2.5">
              <DialogTitle class="text-2xl sm:text-3xl font-script italic font-bold text-foreground leading-none">
                KaraoCraft
              </DialogTitle>
              <span class="text-xs font-bold uppercase tracking-wider bg-tint-purple text-brand-ink px-2.5 py-0.5 rounded-full border border-tint-purple-border">
                v{{ appVersion }}
              </span>
            </div>
            <DialogDescription class="text-xs sm:text-sm text-muted-foreground mt-1">
              macOS Desktop &amp; Self-Hosted Web Karaoke Studio · AI Phonetic Lyrics Aligner
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <!-- Scrollable Body -->
      <div class="flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-7 sm:py-5 space-y-4 sm:space-y-5">
        <!-- Creator & GitHub Repo -->
        <div class="bg-tint-purple border border-tint-purple-border rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
          <div class="min-w-0">
            <div class="text-xs font-bold uppercase tracking-wider text-brand-ink flex items-center gap-1">
              <Heart class="w-3.5 h-3.5 fill-current" />
              <span>Created &amp; Maintained By</span>
            </div>
            <div class="text-base font-bold text-foreground mt-0.5">
              Bernard Gabon (<span class="font-mono text-sm text-ink-secondary">@hubert17</span>)
            </div>
          </div>

          <Button
            type="button"
            @click="openExternal(REPO_URL)"
            class="w-full sm:w-auto justify-center shrink-0 bg-brand-purple hover:bg-brand-purpleHover text-white text-sm font-semibold px-4 py-2 h-auto rounded-xl shadow-xs"
          >
            <span>GitHub Repository</span>
            <ExternalLink class="w-4 h-4" />
          </Button>
        </div>

        <!-- Credits: AI Models, Audio/Video Tools & Libraries -->
        <div class="space-y-3">
          <h3 class="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Powered By &amp; Open-Source Credits
          </h3>

          <div class="grid grid-cols-1 gap-2.5 text-sm">
            <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-start gap-3">
              <Cpu class="w-4 h-4 text-brand-ink shrink-0 mt-0.5" />
              <div>
                <strong class="text-foreground">AI Phonetic Forced Alignment:</strong>
                <div class="text-ink-secondary text-xs mt-0.5 leading-relaxed">
                  Meta <strong>MMS_FA</strong> (<code>torchaudio</code> CTC Viterbi forced aligner on Apple Silicon GPU/CPU with RMS vocal-sustain extension &amp; cached emissions), <strong>uroman</strong> (Universal Romanizer), <strong>pykakasi</strong> (Japanese Kanji/Kana transliteration), space-free CJK tokenization, and local vocal-waveform fallback.
                </div>
              </div>
            </div>

            <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-start gap-3">
              <Sparkles class="w-4 h-4 text-brand-ink shrink-0 mt-0.5" />
              <div>
                <strong class="text-foreground">Built-In AI Stem Separation, Melody Guide &amp; Audio Engine:</strong>
                <div class="text-ink-secondary text-xs mt-0.5 leading-relaxed">
                  <strong>FAST (<code>MDX-Net</code>)</strong> &amp; <strong>MAX (<code>BS-Roformer</code> 3-Stem)</strong> local GPU extraction (powered by <strong>audio-separator</strong>), <strong>DDSP</strong> mono Flute/Synth Melody Guide synthesis, and a sample-accurate <strong>Web Audio API</strong> multi-stem mixer with gain &amp; speed controls—inspired by the <strong>Croonify</strong> studio workflow.
                </div>
              </div>
            </div>

            <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-start gap-3">
              <Layers class="w-4 h-4 text-brand-ink shrink-0 mt-0.5" />
              <div>
                <strong class="text-foreground">Multi-Lyrics Tabs &amp; Studio Workflow:</strong>
                <div class="text-ink-secondary text-xs mt-0.5 leading-relaxed">
                  Up to <strong>3 synchronized lyrics tabs</strong> (multilingual, multi-script, or independent <strong>Duet</strong> vocal stems), Split View editor, draggable tab reordering, and <strong>Sections / Grouped</strong> layouts with interactive 4-corner stage sizing.
                </div>
              </div>
            </div>

            <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-start gap-3">
              <Film class="w-4 h-4 text-brand-ink shrink-0 mt-0.5" />
              <div>
                <strong class="text-foreground">Video Rendering &amp; Subtitles:</strong>
                <div class="text-ink-secondary text-xs mt-0.5 leading-relaxed">
                  <strong>FFmpeg</strong>, <strong>libass</strong> (multi-track <code>.ass</code> <code>\kf</code> karaoke sweep &amp; Enhanced <code>.lrc</code> export), dynamic background dimming, and <strong>Apple VideoToolbox</strong> hardware 1080p 60fps H.264 encoding.
                </div>
              </div>
            </div>

            <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-start gap-3">
              <Globe class="w-4 h-4 text-brand-ink shrink-0 mt-0.5" />
              <div>
                <strong class="text-foreground">Built-In Web Server &amp; Browser Studio:</strong>
                <div class="text-ink-secondary text-xs mt-0.5 leading-relaxed">
                  Embedded <strong>Axum</strong> HTTP/SSE server with macOS Menu Bar tray hosting, passcode &amp; magic-link auth, <strong>64 kbps Opus</strong> browser audio preview proxies, chunked uploads, 90-minute idle cache cleanup, and portable <code>.karaocraft.zip</code> project archives over LAN or reverse proxies.
                </div>
              </div>
            </div>

            <div class="bg-surface-subtle border border-border rounded-xl p-3.5 flex items-start gap-3">
              <Code2 class="w-4 h-4 text-brand-ink shrink-0 mt-0.5" />
              <div>
                <strong class="text-foreground">Application Framework &amp; UI:</strong>
                <div class="text-ink-secondary text-xs mt-0.5 leading-relaxed">
                  Built with <strong>Tauri v2</strong>, <strong>Rust</strong>, <strong>Axum</strong>, <strong>Vue 3</strong>, <strong>Pinia</strong>, <strong>TypeScript</strong>, <strong>Reka UI</strong>, <strong>shadcn-vue</strong>, <strong>Tailwind CSS v4</strong>, and <strong>Lucide Icons</strong> (MIT License).
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Sticky Footer -->
      <DialogFooter class="shrink-0 px-4 py-3.5 sm:px-7 sm:py-4 border-t border-border bg-surface-subtle flex-row flex-wrap items-center justify-between sm:justify-between gap-2.5 text-xs text-muted-foreground">
        <div class="flex flex-wrap items-center gap-3">
          <button
            type="button"
            @click="openExternal(REPO_URL)"
            class="font-mono hover:text-brand-ink hover:underline cursor-pointer"
          >
            github.com/hubert17/KaraoCraft
          </button>
          <button
            v-if="isDesktopHost()"
            type="button"
            @click="
              showAboutModal = false;
              showFirstRunSetupRef = true;
            "
            class="inline-flex items-center gap-1 text-brand-ink font-semibold hover:underline cursor-pointer"
          >
            <Download class="w-3.5 h-3.5" />
            <span>Setup / Verify Engines</span>
          </button>
        </div>
        <Button
          type="button"
          variant="secondary"
          @click="showAboutModal = false"
          class="bg-surface-well hover:bg-surface-well-hover text-foreground font-semibold text-sm px-5 py-2 h-auto rounded-xl"
        >
          Close
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
