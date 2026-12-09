<script setup lang="ts">
import { useProjectStore } from '../stores/projectStore';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Play, Pause } from '@lucide/vue';

const project = useProjectStore();

function formatClock(sec: number): string {
  const clamped = Math.max(0, sec || 0);
  const m = Math.floor(clamped / 60);
  const s = Math.floor(clamped % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
</script>

<template>
  <div class="flex items-center gap-2 sm:gap-3">
    <Tooltip>
      <TooltipTrigger as-child>
        <button
          type="button"
          @click="project.togglePlay()"
          aria-label="Play / Pause Preview"
          class="w-11 h-10 rounded-xl bg-brand-purple hover:bg-brand-purpleHover text-white flex items-center justify-center shadow-sm transition-colors cursor-pointer shrink-0"
        >
          <Pause v-if="project.isPlaying" class="w-5 h-5 fill-current" />
          <Play v-else class="w-5 h-5 fill-current ml-0.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent>Play / Pause Preview</TooltipContent>
    </Tooltip>

    <input
      type="range"
      aria-label="Playback position"
      min="0"
      :max="Math.max(1, project.duration)"
      step="0.05"
      :value="project.currentTime"
      @input="project.seekAudio(Number(($event.target as HTMLInputElement).value))"
      class="flex-1 min-w-0 h-2 rounded-lg accent-brand-purple cursor-pointer"
    />

    <span class="font-mono text-xs sm:text-base font-semibold text-ink-secondary min-w-[78px] sm:min-w-[100px] text-right tabular-nums shrink-0">
      {{ formatClock(project.currentTime) }} / {{ formatClock(project.duration) }}
    </span>
  </div>
</template>
