<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { useProjectStore, showAboutModalRef } from '../stores/projectStore';
import {
  formatShortcut,
  startWindowDrag,
  toggleWindowMaximize,
} from '@/services/platform';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  FilePlus2,
  FolderOpen,
  FolderArchive,
  Save,
  ArrowLeft,
  ChevronDown,
  Check,
  AlertCircle,
  Info,
  X,
} from '@lucide/vue';

const project = useProjectStore();
const loadInputRef = ref<HTMLInputElement | null>(null);

function isInteractiveElement(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(el.closest('button, input, a, select, textarea, .titlebar-no-drag'));
}

function onTitlebarMouseDown(e: MouseEvent) {
  if (e.button !== 0 || isInteractiveElement(e.target)) return;
  if (e.detail === 1) {
    startWindowDrag();
  }
}

function onTitlebarDoubleClick(e: MouseEvent) {
  if (isInteractiveElement(e.target)) return;
  e.preventDefault();
  e.stopPropagation();
  toggleWindowMaximize();
}

function handleBackToSetup() {
  project.pauseAudio();
  project.screen = 'setup';
}

async function handleOpenClick() {
  const handledNatively = await project.openProjectFromDialog();
  if (!handledNatively) {
    loadInputRef.value?.click();
  }
}

async function onProjectFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    await project.loadProjectFile(file);
  } catch {
    // Error is already stored in project.projectFileError and displayed in the banner
  } finally {
    input.value = '';
  }
}

async function handlePrimarySave() {
  await project.saveProjectFile();
}

async function handleSaveAs() {
  await project.saveProjectFileAs();
}

async function handleSaveFolder() {
  await project.saveProjectAsFolder();
}

function handleKeyDown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    if (project.screen !== 'editor') return;
    e.preventDefault();
    if (e.shiftKey) {
      void handleSaveAs();
    } else {
      void handlePrimarySave();
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeyDown);
});
</script>

<template>
  <header
    @mousedown="onTitlebarMouseDown"
    @dblclick="onTitlebarDoubleClick"
    class="w-full bg-white border-b border-slate-200 select-none shrink-0 relative cursor-default"
    :class="project.screen === 'setup' ? 'pt-7 pb-3 px-8' : 'pt-6 pb-2.5 px-6'"
  >
    <input
      ref="loadInputRef"
      type="file"
      accept=".json,application/json"
      class="hidden"
      @change="onProjectFileChange"
    />

    <!-- Setup Screen Header: Centered Musical Staff Banner (Slide 1 style) -->
    <div v-if="project.screen === 'setup'" class="max-w-6xl mx-auto relative flex items-center justify-center">
      <div class="w-full musical-staff-bg py-2 flex items-center justify-center">
        <div class="bg-white/90 px-6 rounded-full flex items-baseline gap-1">
          <span class="text-5xl font-serif font-bold tracking-tight text-slate-900">𝄞</span>
          <span class="text-5xl font-script italic font-bold tracking-wide text-slate-900">
            KaraoCraft
          </span>
        </div>
      </div>

      <div class="absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-2.5 titlebar-no-drag">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="project.newProject()"
              aria-label="New Project"
              class="inline-flex items-center justify-center bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-xl p-2 shadow-sm transition-colors cursor-pointer"
            >
              <FilePlus2 class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>New Project (Clear Everything)</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="handleOpenClick"
              aria-label="Open Project"
              class="inline-flex items-center justify-center bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-xl p-2 shadow-sm transition-colors cursor-pointer"
            >
              <FolderOpen class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Open Project (.json)</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="showAboutModalRef = true"
              aria-label="About KaraoCraft"
              class="inline-flex items-center justify-center bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-xl p-2 shadow-sm transition-colors cursor-pointer"
            >
              <Info class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>About KaraoCraft</TooltipContent>
        </Tooltip>
      </div>
    </div>

    <!-- Editor Screen Header: Left Brand on Musical Staff + Song Badge + Actions (Slide 2 style) -->
    <div v-else class="w-full musical-staff-bg py-1 flex items-center justify-between gap-4 pl-14">
      <div class="flex items-center gap-4">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="handleBackToSetup"
              class="bg-white/95 hover:bg-slate-50 px-3 py-1 rounded-xl border border-transparent hover:border-slate-200 flex items-center gap-2 transition-all group titlebar-no-drag cursor-pointer"
              aria-label="Back to Song Setup"
            >
              <ArrowLeft class="w-4 h-4 text-slate-400 group-hover:text-slate-800 transition-colors" />
              <span class="text-2xl font-serif font-bold text-slate-900">𝄞</span>
              <span class="text-3xl font-script italic font-bold text-slate-900 leading-none">
                KaraoCraft
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>Back to Song Setup</TooltipContent>
        </Tooltip>

        <div
          v-if="project.title || project.artist"
          class="bg-white/95 border border-slate-200 rounded-full px-4 py-1 text-base text-slate-700 shadow-sm truncate max-w-md"
        >
          <span class="font-semibold text-slate-900">{{ project.title || 'Untitled Song' }}</span>
          <span v-if="project.artist" class="text-slate-500"> — {{ project.artist }}</span>
        </div>
      </div>

      <div class="flex items-center gap-2.5 bg-white/95 px-2 py-0.5 rounded-xl titlebar-no-drag">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="project.newProject()"
              aria-label="New Project"
              class="inline-flex items-center justify-center bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg p-1.5 transition-colors cursor-pointer"
            >
              <FilePlus2 class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>New Project (Clear Everything)</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="handleOpenClick"
              aria-label="Open Project"
              class="inline-flex items-center justify-center bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg p-1.5 transition-colors cursor-pointer"
            >
              <FolderOpen class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Open Project (.json)</TooltipContent>
        </Tooltip>

        <!-- Split Save / Save As Button -->
        <div class="relative inline-flex items-stretch shadow-sm rounded-lg">
          <Tooltip>
            <TooltipTrigger as-child>
              <button
                type="button"
                @click="handlePrimarySave"
                class="inline-flex items-center gap-1.5 bg-brand-purple hover:bg-brand-purpleHover text-white rounded-l-lg pl-3.5 pr-2.5 py-1.5 text-sm font-semibold transition-colors cursor-pointer"
              >
                <Check v-if="project.projectSaveStatus" class="w-4 h-4 text-emerald-300" />
                <Save v-else class="w-4 h-4" />
                <span>{{ project.projectSaveStatus || 'Save Project' }}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {{
                project.projectFilePath
                  ? `Save to ${project.projectFilePath} (${formatShortcut('s')})`
                  : `Save Project (${formatShortcut('s')})`
              }}
            </TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                aria-label="More Save Options"
                class="inline-flex items-center justify-center bg-brand-purple hover:bg-brand-purpleHover text-white border-l border-white/25 rounded-r-lg px-2 py-1.5 text-sm font-semibold transition-colors cursor-pointer"
              >
                <ChevronDown class="w-4 h-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-64 rounded-xl p-1.5 bg-white border-slate-200 shadow-lg">
              <DropdownMenuItem
                @select="handleSaveAs"
                class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-slate-700 focus:bg-purple-50 focus:text-brand-purple"
              >
                <FolderOpen class="w-4 h-4 text-slate-500" />
                <span>Save As…</span>
                <DropdownMenuShortcut class="font-mono text-xs text-slate-400">
                  {{ formatShortcut('s', { shift: true }) }}
                </DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                @select="handleSaveFolder"
                class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-slate-700 focus:bg-purple-50 focus:text-brand-purple"
              >
                <FolderArchive class="w-4 h-4 text-slate-500 shrink-0" />
                <div class="flex flex-col leading-tight">
                  <span>Save As Project Folder…</span>
                  <span class="text-[11px] font-normal text-slate-400">
                    Copy assets into folder
                  </span>
                </div>
              </DropdownMenuItem>
              <template v-if="project.projectFilePath">
                <DropdownMenuSeparator />
                <div
                  class="px-2.5 py-1.5 text-[11px] text-slate-400 truncate"
                  :title="project.projectFilePath"
                >
                  Path: {{ project.projectFilePath }}
                </div>
              </template>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>

    <!-- Invalid Project File Error Banner -->
    <div
      v-if="project.projectFileError"
      class="mt-2.5 max-w-4xl mx-auto bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 text-sm text-red-800 titlebar-no-drag"
    >
      <div class="flex items-center gap-2 font-medium select-text">
        <AlertCircle class="w-4 h-4 text-red-600 shrink-0" />
        <span>{{ project.projectFileError }}</span>
      </div>
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            @click="project.projectFileError = null"
            aria-label="Dismiss"
            class="text-red-500 hover:text-red-800 p-1 rounded-lg transition-colors cursor-pointer"
          >
            <X class="w-4 h-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent>Dismiss</TooltipContent>
      </Tooltip>
    </div>
  </header>
</template>
