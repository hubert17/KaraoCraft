<script setup lang="ts">
import { ref, watch, nextTick } from 'vue';
import { useProjectStore, showAboutModalRef, type EditorTab } from '../stores/projectStore';
import { Info } from '@lucide/vue';

const project = useProjectStore();
const mobileTabRefs = ref<Partial<Record<EditorTab, HTMLButtonElement | null>>>({});

function selectTab(tab: EditorTab) {
  project.activeTab = tab;
}

watch(
  () => project.activeTab,
  (tab) => {
    void nextTick(() => {
      const el = mobileTabRefs.value[tab];
      el?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    });
  }
);
</script>

<template>
  <!-- Mobile / Tablet Horizontal Scrollable Croonify Pill Bar (< lg) -->
  <nav
    aria-label="Editor sections"
    class="lg:hidden w-full shrink-0 bg-white border-b border-slate-200 px-3 py-2 overflow-x-auto no-scrollbar select-none"
  >
    <div class="flex items-center gap-2 min-w-max">
      <button
        :ref="(el) => { mobileTabRefs.basics = el as HTMLButtonElement | null; }"
        type="button"
        @click="selectTab('basics')"
        class="shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-xl text-sm font-semibold transition-all shadow-xs cursor-pointer inline-flex items-center gap-1.5"
        :class="
          project.activeTab === 'basics'
            ? 'bg-[#3dbeff] text-slate-950 shadow-pill'
            : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
        "
      >
        <span>Basics</span>
        <span
          v-if="project.lyricsModifiedSinceSync"
          class="w-2 h-2 rounded-full bg-amber-500"
          title="Lyrics edited since last sync"
        ></span>
      </button>

      <button
        :ref="(el) => { mobileTabRefs.options = el as HTMLButtonElement | null; }"
        type="button"
        @click="selectTab('options')"
        class="shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-xl text-sm font-semibold transition-all shadow-xs cursor-pointer"
        :class="
          project.activeTab === 'options'
            ? 'bg-[#00dddd] text-slate-950 shadow-pill'
            : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
        "
      >
        Options
      </button>

      <button
        :ref="(el) => { mobileTabRefs['line-timings'] = el as HTMLButtonElement | null; }"
        type="button"
        @click="selectTab('line-timings')"
        class="shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-xl text-sm font-semibold transition-all shadow-xs cursor-pointer"
        :class="
          project.activeTab === 'line-timings'
            ? 'bg-[#ff9494] text-slate-950 shadow-pill'
            : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
        "
      >
        Line Timings
      </button>

      <button
        type="button"
        @click="project.showResyncModal = true"
        class="shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-xl text-sm font-semibold transition-all shadow-xs cursor-pointer bg-[#e8eaed] hover:bg-[#d8d4fe] active:bg-[#c4b5fd] text-slate-900"
      >
        Resync
      </button>

      <button
        :ref="(el) => { mobileTabRefs['word-timings'] = el as HTMLButtonElement | null; }"
        type="button"
        @click="selectTab('word-timings')"
        class="shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-xl text-sm font-semibold transition-all shadow-xs cursor-pointer"
        :class="
          project.activeTab === 'word-timings'
            ? 'bg-[#ff4d4f] text-white shadow-pill'
            : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
        "
      >
        Word Timings
      </button>

      <button
        :ref="(el) => { mobileTabRefs.video = el as HTMLButtonElement | null; }"
        type="button"
        @click="selectTab('video')"
        class="shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-xl text-sm font-semibold transition-all shadow-xs cursor-pointer"
        :class="
          project.activeTab === 'video'
            ? 'bg-brand-purple text-white shadow-pill'
            : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
        "
      >
        Video
      </button>
    </div>
  </nav>

  <!-- Desktop Left Sidebar (100% preserved at lg+) -->
  <aside class="hidden lg:flex w-56 shrink-0 bg-white border-r border-slate-200 py-5 px-4 flex-col gap-3 select-none">
    <!-- 1. Basics (Croonify Sky Blue) -->
    <button
      type="button"
      @click="selectTab('basics')"
      class="w-full text-left px-4 py-3 rounded-xl text-[17px] font-semibold transition-all shadow-xs"
      :class="
        project.activeTab === 'basics'
          ? 'bg-[#3dbeff] text-slate-950 shadow-pill'
          : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
      "
    >
      <div class="flex items-center justify-between">
        <span>Basics</span>
        <span
          v-if="project.lyricsModifiedSinceSync"
          class="w-2.5 h-2.5 rounded-full bg-amber-500"
          title="Lyrics edited since last sync"
        ></span>
      </div>
    </button>

    <!-- 2. Options (Croonify Cyan) -->
    <button
      type="button"
      @click="selectTab('options')"
      class="w-full text-left px-4 py-3 rounded-xl text-[17px] font-semibold transition-all shadow-xs"
      :class="
        project.activeTab === 'options'
          ? 'bg-[#00dddd] text-slate-950 shadow-pill'
          : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
      "
    >
      Options
    </button>

    <!-- 3. Line Timings (Croonify Coral Pink) -->
    <button
      type="button"
      @click="selectTab('line-timings')"
      class="w-full text-left px-4 py-3 rounded-xl text-[17px] font-semibold transition-all shadow-xs"
      :class="
        project.activeTab === 'line-timings'
          ? 'bg-[#ff9494] text-slate-950 shadow-pill'
          : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
      "
    >
      Line Timings
    </button>

    <!-- 4. Resync (Croonify Lavender Trigger) -->
    <button
      type="button"
      @click="project.showResyncModal = true"
      class="w-full text-left px-4 py-3 rounded-xl text-[17px] font-semibold transition-all shadow-xs bg-[#e8eaed] hover:bg-[#d8d4fe] active:bg-[#c4b5fd] text-slate-900"
    >
      Resync
    </button>

    <!-- 5. Word Timings (Croonify Coral Red) -->
    <button
      type="button"
      @click="selectTab('word-timings')"
      class="w-full text-left px-4 py-3 rounded-xl text-[17px] font-semibold transition-all shadow-xs"
      :class="
        project.activeTab === 'word-timings'
          ? 'bg-[#ff4d4f] text-white shadow-pill'
          : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
      "
    >
      Word Timings
    </button>

    <!-- 6. Video / Export (Croonify Royal Purple) -->
    <button
      type="button"
      @click="selectTab('video')"
      class="w-full text-left px-4 py-3 rounded-xl text-[17px] font-semibold transition-all shadow-xs"
      :class="
        project.activeTab === 'video'
          ? 'bg-brand-purple text-white shadow-pill'
          : 'bg-[#e8eaed] hover:bg-[#dcdfe4] text-slate-900'
      "
    >
      Video
    </button>

    <div class="mt-auto pt-4 border-t border-slate-200 px-1 space-y-1.5 text-sm text-slate-500">
      <div class="flex justify-between">
        <span>Lines</span>
        <span class="font-semibold text-slate-800">{{ project.lines.length }}</span>
      </div>
      <div class="flex justify-between">
        <span>Words</span>
        <span class="font-semibold text-slate-800">{{ project.totalWordsCount }}</span>
      </div>
      <div class="flex justify-between">
        <span>Frames</span>
        <span class="font-semibold text-slate-800">{{ project.totalFramesCount }}</span>
      </div>
      <div v-if="project.tracks.length > 1" class="flex justify-between">
        <span>Lyrics Tabs</span>
        <span class="font-semibold text-brand-purple">{{ project.tracks.length }} / 3</span>
      </div>
      <button
        type="button"
        @click="showAboutModalRef = true"
        class="mt-2 w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-brand-purple bg-slate-50 hover:bg-purple-50 border border-slate-200/80 rounded-lg py-1.5 transition-colors"
      >
        <Info class="w-3.5 h-3.5" />
        <span>About KaraoCraft</span>
      </button>
    </div>
  </aside>
</template>
