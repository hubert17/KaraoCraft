<script setup lang="ts">
import { openUrl } from '@tauri-apps/plugin-opener';
import { useProjectStore, showAboutModalRef, showFirstRunSetupRef } from '../stores/projectStore';
import { ExternalLink, Heart, Cpu, Film, Sparkles, Layers, Code2, Download } from '@lucide/vue';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

const project = useProjectStore();
const showAboutModal = showAboutModalRef;
const REPO_URL = 'https://github.com/hubert17/KaraoCraft';

async function openExternal(url: string) {
  if (project.isTauriEnv) {
    try {
      await openUrl(url);
      return;
    } catch {
      // Fall back to window.open
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
</script>

<template>
  <Dialog :open="showAboutModal" @update:open="showAboutModal = $event">
    <DialogContent class="sm:max-w-xl flex flex-col max-h-[85vh] overflow-hidden p-0 rounded-2xl bg-white border-slate-200 text-slate-900 shadow-2xl gap-0">
      <!-- Sticky Header -->
      <DialogHeader class="shrink-0 px-7 pt-6 pb-4 pr-14 border-b border-slate-200 bg-white text-left gap-0">
        <div class="flex items-baseline gap-2">
          <span class="text-4xl font-serif font-bold text-slate-900">𝄞</span>
          <div>
            <div class="flex items-center gap-2.5">
              <DialogTitle class="text-3xl font-script italic font-bold text-slate-900 leading-none">
                KaraoCraft
              </DialogTitle>
              <span class="text-xs font-bold uppercase tracking-wider bg-purple-100 text-brand-purple px-2.5 py-0.5 rounded-full">
                v0.5.0
              </span>
            </div>
            <DialogDescription class="text-sm text-slate-500 mt-1">
              Studio-Grade macOS Karaoke Video Creator &amp; AI Phonetic Lyrics Aligner
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <!-- Scrollable Body -->
      <div class="flex-1 min-h-0 overflow-y-auto px-7 py-5 space-y-5">
        <!-- Creator & GitHub Repo -->
        <div class="bg-purple-50/70 border border-purple-200/80 rounded-xl p-4 flex items-center justify-between gap-4">
          <div>
            <div class="text-xs font-bold uppercase tracking-wider text-brand-purple flex items-center gap-1">
              <Heart class="w-3.5 h-3.5 fill-current" />
              <span>Created &amp; Maintained By</span>
            </div>
            <div class="text-base font-bold text-slate-900 mt-0.5">
              Bernard Gabon (<span class="font-mono text-sm text-slate-700">@hubert17</span>)
            </div>
          </div>

          <Button
            type="button"
            @click="openExternal(REPO_URL)"
            class="shrink-0 bg-brand-purple hover:bg-brand-purpleHover text-white text-sm font-semibold px-4 py-2 h-auto rounded-xl shadow-xs"
          >
            <span>GitHub Repository</span>
            <ExternalLink class="w-4 h-4" />
          </Button>
        </div>

        <!-- Credits: AI Models, Audio/Video Tools & Libraries -->
        <div class="space-y-3">
          <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500">
            Powered By &amp; Open-Source Credits
          </h3>

          <div class="grid grid-cols-1 gap-2.5 text-sm">
            <div class="bg-slate-50 border border-slate-200/90 rounded-xl p-3.5 flex items-start gap-3">
              <Cpu class="w-4 h-4 text-brand-purple shrink-0 mt-0.5" />
              <div>
                <strong class="text-slate-900">AI Phonetic Forced Alignment:</strong>
                <div class="text-slate-600 text-xs mt-0.5 leading-relaxed">
                  Meta <strong>MMS_FA</strong> (<code>torchaudio</code> CTC Viterbi forced aligner on Apple Silicon GPU/CPU with RMS vocal-sustain extension &amp; cached emissions), <strong>uroman</strong> (Universal Romanizer), <strong>pykakasi</strong> (Japanese Kanji/Kana transliteration), space-free CJK tokenization, and local vocal-waveform fallback.
                </div>
              </div>
            </div>

            <div class="bg-slate-50 border border-slate-200/90 rounded-xl p-3.5 flex items-start gap-3">
              <Sparkles class="w-4 h-4 text-brand-purple shrink-0 mt-0.5" />
              <div>
                <strong class="text-slate-900">Built-In AI Stem Separation, Melody Guide &amp; Audio Engine:</strong>
                <div class="text-slate-600 text-xs mt-0.5 leading-relaxed">
                  <strong>FAST (<code>MDX-Net</code>)</strong> &amp; <strong>MAX (<code>BS-Roformer</code> 3-Stem)</strong> local GPU extraction (powered by <strong>audio-separator</strong>), <strong>DDSP</strong> mono Flute/Synth Melody Guide synthesis, and a sample-accurate <strong>Web Audio API</strong> multi-stem mixer with gain &amp; speed controls—inspired by the <strong>Croonify</strong> studio workflow.
                </div>
              </div>
            </div>

            <div class="bg-slate-50 border border-slate-200/90 rounded-xl p-3.5 flex items-start gap-3">
              <Layers class="w-4 h-4 text-brand-purple shrink-0 mt-0.5" />
              <div>
                <strong class="text-slate-900">Multi-Lyrics Tabs &amp; Studio Workflow:</strong>
                <div class="text-slate-600 text-xs mt-0.5 leading-relaxed">
                  Up to <strong>3 synchronized lyrics tabs</strong> (multilingual, multi-script, or independent <strong>Duet</strong> vocal stems), Split View editor, draggable tab reordering, and <strong>Sections / Grouped</strong> layouts with interactive 4-corner stage sizing.
                </div>
              </div>
            </div>

            <div class="bg-slate-50 border border-slate-200/90 rounded-xl p-3.5 flex items-start gap-3">
              <Film class="w-4 h-4 text-brand-purple shrink-0 mt-0.5" />
              <div>
                <strong class="text-slate-900">Video Rendering &amp; Subtitles:</strong>
                <div class="text-slate-600 text-xs mt-0.5 leading-relaxed">
                  <strong>FFmpeg</strong>, <strong>libass</strong> (multi-track <code>.ass</code> <code>\kf</code> karaoke sweep &amp; Enhanced <code>.lrc</code> export), dynamic background dimming, and <strong>Apple VideoToolbox</strong> hardware 1080p 60fps H.264 encoding.
                </div>
              </div>
            </div>

            <div class="bg-slate-50 border border-slate-200/90 rounded-xl p-3.5 flex items-start gap-3">
              <Code2 class="w-4 h-4 text-brand-purple shrink-0 mt-0.5" />
              <div>
                <strong class="text-slate-900">Application Framework &amp; UI:</strong>
                <div class="text-slate-600 text-xs mt-0.5 leading-relaxed">
                  Built with <strong>Tauri v2</strong>, <strong>Rust</strong>, <strong>Vue 3</strong>, <strong>Pinia</strong>, <strong>TypeScript</strong>, <strong>Reka UI</strong>, <strong>shadcn-vue</strong>, <strong>Tailwind CSS v4</strong>, and <strong>Lucide Icons</strong> (MIT License).
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Sticky Footer -->
      <DialogFooter class="shrink-0 px-7 py-4 border-t border-slate-200 bg-slate-50/70 flex-row items-center justify-between sm:justify-between text-xs text-slate-500">
        <div class="flex items-center gap-3">
          <button
            type="button"
            @click="openExternal(REPO_URL)"
            class="font-mono hover:text-brand-purple hover:underline cursor-pointer"
          >
            github.com/hubert17/KaraoCraft
          </button>
          <button
            type="button"
            @click="
              showAboutModal = false;
              showFirstRunSetupRef = true;
            "
            class="inline-flex items-center gap-1 text-brand-purple font-semibold hover:underline cursor-pointer"
          >
            <Download class="w-3.5 h-3.5" />
            <span>Setup / Verify Engines</span>
          </button>
        </div>
        <Button
          type="button"
          variant="secondary"
          @click="showAboutModal = false"
          class="bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm px-5 py-2 h-auto rounded-xl"
        >
          Close
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
