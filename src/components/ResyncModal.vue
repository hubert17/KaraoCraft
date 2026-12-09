<script setup lang="ts">
import { useProjectStore } from '../stores/projectStore';
import { formatShortcut } from '@/services/platform';
import { RefreshCw, RotateCcw } from '@lucide/vue';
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
</script>

<template>
  <Dialog :open="project.showResyncModal" @update:open="project.showResyncModal = $event">
    <DialogContent class="sm:max-w-lg flex flex-col max-h-[88dvh] sm:max-h-[85vh] overflow-hidden p-0 rounded-2xl bg-card border-border text-foreground shadow-2xl gap-0">
      <!-- Sticky Header -->
      <DialogHeader class="shrink-0 px-4 pt-5 pb-3.5 pr-12 sm:px-7 sm:pt-6 sm:pb-4 sm:pr-14 border-b border-border bg-card text-left gap-1">
        <DialogTitle class="text-xl sm:text-2xl font-bold text-foreground">
          Resynchronize Timings
        </DialogTitle>
        <DialogDescription class="text-sm text-muted-foreground">
          Choose how you would like KaraoCraft to recalculate timings:
        </DialogDescription>
      </DialogHeader>

      <!-- Scrollable Body -->
      <div class="flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-7 sm:py-5 space-y-3.5">
        <button
          type="button"
          @click="project.resyncWordsFromCurrentLines()"
          class="w-full text-left p-4 rounded-xl border-2 border-tint-purple-border bg-tint-purple/70 hover:bg-tint-purple hover:border-brand-purple transition-all group cursor-pointer"
        >
          <div class="flex items-center gap-2.5 font-bold text-base sm:text-lg text-foreground group-hover:text-brand-ink">
            <RefreshCw class="w-5 h-5 text-brand-ink shrink-0" />
            <span>Resync Words Inside My Line Timings (Recommended)</span>
          </div>
          <p class="mt-1 text-sm text-ink-secondary leading-relaxed pl-0 sm:pl-7">
            Keeps your custom Line Start &amp; End positions intact across all lyrics tabs and re-distributes words inside each line to match the vocal waveform.
          </p>
        </button>

        <button
          type="button"
          @click="project.resetAndResyncAll()"
          class="w-full text-left p-4 rounded-xl border border-border bg-card hover:bg-surface-hover hover:border-input transition-all cursor-pointer"
        >
          <div class="flex items-center gap-2.5 font-bold text-base sm:text-lg text-foreground">
            <RotateCcw class="w-5 h-5 text-ink-secondary shrink-0" />
            <span>Reset Everything &amp; Re-Align Entire Song</span>
          </div>
          <p class="mt-1 text-sm text-ink-secondary leading-relaxed pl-0 sm:pl-7">
            Rebuilds Line Timings and Word Timings from scratch across all lyrics tabs using your current lyrics in Basics. (Undoable with {{ formatShortcut('z') }})
          </p>
        </button>
      </div>

      <!-- Sticky Footer -->
      <DialogFooter class="shrink-0 px-4 py-3.5 sm:px-7 sm:py-4 border-t border-border bg-surface-subtle">
        <Button
          type="button"
          variant="outline"
          @click="project.showResyncModal = false"
          class="px-5 py-2.5 h-auto rounded-xl border-input text-ink-secondary hover:bg-surface-hover font-semibold text-base"
        >
          Cancel
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
