<script setup lang="ts">
import { useProjectStore } from '../stores/projectStore';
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
    <DialogContent class="sm:max-w-lg p-7 rounded-2xl bg-white border-slate-200 text-slate-900 shadow-2xl gap-0">
      <DialogHeader class="pb-4 border-b border-slate-200 text-left pr-8 gap-0">
        <DialogTitle class="text-2xl font-bold text-slate-900">
          Resynchronize Timings
        </DialogTitle>
      </DialogHeader>

      <DialogDescription class="mt-4 text-base text-slate-700 leading-relaxed">
        Choose how you would like KaraoCraft to recalculate timings:
      </DialogDescription>

      <div class="mt-5 space-y-3.5">
        <button
          type="button"
          @click="project.resyncWordsFromCurrentLines()"
          class="w-full text-left p-4 rounded-xl border-2 border-purple-200 bg-purple-50/60 hover:bg-purple-50 hover:border-brand-purple transition-all group cursor-pointer"
        >
          <div class="flex items-center gap-2.5 font-bold text-lg text-slate-900 group-hover:text-brand-purple">
            <RefreshCw class="w-5 h-5 text-brand-purple" />
            <span>Resync Words Inside My Line Timings (Recommended)</span>
          </div>
          <p class="mt-1 text-sm text-slate-600 leading-relaxed pl-7">
            Keeps your custom Line Start &amp; End positions intact across all lyrics tabs and re-distributes words inside each line to match the vocal waveform.
          </p>
        </button>

        <button
          type="button"
          @click="project.resetAndResyncAll()"
          class="w-full text-left p-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 transition-all cursor-pointer"
        >
          <div class="flex items-center gap-2.5 font-bold text-lg text-slate-900">
            <RotateCcw class="w-5 h-5 text-slate-600" />
            <span>Reset Everything &amp; Re-Align Entire Song</span>
          </div>
          <p class="mt-1 text-sm text-slate-600 leading-relaxed pl-7">
            Rebuilds Line Timings and Word Timings from scratch across all lyrics tabs using your current lyrics in Basics. (Undoable with ⌘Z)
          </p>
        </button>
      </div>

      <DialogFooter class="mt-6">
        <Button
          type="button"
          variant="outline"
          @click="project.showResyncModal = false"
          class="px-5 py-2.5 h-auto rounded-xl border-slate-300 text-slate-700 hover:bg-slate-100 font-semibold text-base"
        >
          Cancel
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
