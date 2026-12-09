<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { useProjectStore, showAboutModalRef } from '../stores/projectStore';
import { useWebServerStore, showWebServerModalRef } from '../stores/webServerStore';
import { useTheme } from '@/composables/useTheme';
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
  Globe,
  Loader2,
  MoreHorizontal,
  X,
  Sun,
  Moon,
  Monitor,
} from '@lucide/vue';

const project = useProjectStore();
const webServer = useWebServerStore();
const { preference, systemIsDark, isDark, setTheme } = useTheme();
const loadInputRef = ref<HTMLInputElement | null>(null);

function isInteractiveElement(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(el.closest('button, input, a, select, textarea, .titlebar-no-drag'));
}

function onTitlebarMouseDown(e: MouseEvent) {
  if (!project.isDesktopEnv) return;
  if (e.button !== 0 || isInteractiveElement(e.target)) return;
  if (e.detail === 1) {
    startWindowDrag();
  }
}

function onTitlebarDoubleClick(e: MouseEvent) {
  if (!project.isDesktopEnv) return;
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
    class="w-full bg-background border-b border-border select-none shrink-0 relative cursor-default"
    :class="
      project.isDesktopEnv
        ? project.screen === 'setup'
          ? 'pt-7 pb-3 px-8'
          : 'pt-6 pb-2.5 px-6'
        : 'py-2 px-3 sm:py-2.5 sm:px-5 lg:py-3 lg:px-6'
    "
  >
    <input
      ref="loadInputRef"
      type="file"
      accept=".zip,.json,application/zip,application/json"
      class="hidden"
      @change="onProjectFileChange"
    />

    <!-- Setup Screen Header: Centered Musical Staff Banner (Slide 1 style) -->
    <div v-if="project.screen === 'setup'" class="max-w-6xl mx-auto relative flex items-center justify-center">
      <div class="w-full musical-staff-bg py-1.5 md:py-2 flex items-center justify-between md:justify-center gap-2">
        <div class="bg-background/95 md:bg-background/90 px-2.5 sm:px-4 md:px-6 rounded-full flex items-baseline gap-1 min-w-0">
          <span class="text-2xl sm:text-3xl md:text-5xl font-serif font-bold tracking-tight text-foreground">𝄞</span>
          <span class="text-2xl sm:text-3xl md:text-5xl font-script italic font-bold tracking-wide text-foreground">
            KaraoCraft
          </span>
        </div>

        <div class="flex items-center gap-1.5 sm:gap-2 md:gap-2.5 bg-background/95 md:bg-transparent p-1 md:p-0 rounded-xl shrink-0 md:absolute md:right-0 md:top-1/2 md:-translate-y-1/2 titlebar-no-drag">
          <Tooltip>
            <TooltipTrigger as-child>
              <button
                type="button"
                @click="project.newProject()"
                aria-label="New Project"
                class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-xl p-2 shadow-sm transition-colors cursor-pointer"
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
                :disabled="project.isOpeningProject"
                @click="handleOpenClick"
                aria-label="Open Project"
                class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-xl p-2 shadow-sm transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
              >
                <Loader2 v-if="project.isOpeningProject" class="w-4 h-4 animate-spin text-brand-ink" />
                <FolderOpen v-else class="w-4 h-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>Open Project (.json / .zip)</TooltipContent>
          </Tooltip>

          <Tooltip v-if="project.isDesktopEnv">
            <TooltipTrigger as-child>
              <button
                type="button"
                @click="showWebServerModalRef = true"
                aria-label="Web Server & LAN Access"
                class="relative inline-flex items-center justify-center border rounded-xl p-2 shadow-sm transition-colors cursor-pointer"
                :class="
                  webServer.running
                    ? 'bg-tint-emerald hover:bg-tint-emerald-hover text-tint-emerald-fg border-tint-emerald-border'
                    : 'bg-card hover:bg-surface-hover text-ink-secondary border-input'
                "
              >
                <Globe class="w-4 h-4" />
                <span
                  v-if="webServer.running || webServer.tunnel.status === 'downloading' || webServer.tunnel.status === 'starting'"
                  class="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border-2 border-background animate-pulse"
                  :class="
                    webServer.tunnel.status === 'downloading' || webServer.tunnel.status === 'starting'
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                  "
                ></span>
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {{
                webServer.tunnel.status === 'connected' && webServer.effectiveTunnelUrl
                  ? `Web Server Live (:${webServer.port}) · Tunnel: ${webServer.effectiveTunnelUrl}`
                  : webServer.tunnel.status === 'downloading'
                    ? 'Downloading cloudflared...'
                    : webServer.tunnel.status === 'starting'
                      ? `Web Server Live (:${webServer.port}) · Connecting Tunnel...`
                      : webServer.running
                        ? `Web Server Live (:${webServer.port})`
                        : 'Web Server & Cloudflare Tunnel'
              }}
            </TooltipContent>
          </Tooltip>

          <!-- Appearance Theme Switcher -->
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger as-child>
                <DropdownMenuTrigger as-child>
                  <button
                    type="button"
                    aria-label="Appearance"
                    class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-xl p-2 shadow-sm transition-colors cursor-pointer"
                  >
                    <Moon v-if="isDark" class="w-4 h-4" />
                    <Sun v-else class="w-4 h-4" />
                  </button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Appearance (System / Light / Dark)</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" class="w-52 rounded-xl p-1.5 bg-popover border-border shadow-lg">
              <DropdownMenuItem
                @select="setTheme('system')"
                class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
              >
                <Monitor class="w-4 h-4 text-muted-foreground" />
                <span>System</span>
                <span class="ml-auto flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                  <span>({{ systemIsDark ? 'Dark' : 'Light' }})</span>
                  <Check v-if="preference === 'system'" class="w-3.5 h-3.5 text-brand-ink" />
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                @select="setTheme('light')"
                class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
              >
                <Sun class="w-4 h-4 text-muted-foreground" />
                <span>Light</span>
                <Check v-if="preference === 'light'" class="ml-auto w-3.5 h-3.5 text-brand-ink" />
              </DropdownMenuItem>
              <DropdownMenuItem
                @select="setTheme('dark')"
                class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
              >
                <Moon class="w-4 h-4 text-muted-foreground" />
                <span>Dark</span>
                <Check v-if="preference === 'dark'" class="ml-auto w-3.5 h-3.5 text-brand-ink" />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Tooltip>
            <TooltipTrigger as-child>
              <button
                type="button"
                @click="showAboutModalRef = true"
                aria-label="About KaraoCraft"
                class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-xl p-2 shadow-sm transition-colors cursor-pointer"
              >
                <Info class="w-4 h-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>About KaraoCraft</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>

    <!-- Editor Screen Header: Left Brand on Musical Staff + Song Badge + Actions (Slide 2 style) -->
    <div
      v-else
      class="w-full musical-staff-bg py-1 flex items-center justify-between gap-2 lg:gap-4"
      :class="project.isDesktopEnv ? 'pl-14' : ''"
    >
      <div class="flex items-center gap-2 lg:gap-4 min-w-0">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="handleBackToSetup"
              class="bg-background/95 hover:bg-surface-hover px-2 py-1 lg:px-3 lg:py-1 rounded-xl border border-transparent hover:border-border flex items-center gap-1 sm:gap-1.5 lg:gap-2 transition-all group titlebar-no-drag cursor-pointer shrink-0"
              aria-label="Back to Song Setup"
            >
              <ArrowLeft class="w-4 h-4 text-ink-subtle group-hover:text-foreground transition-colors" />
              <span class="text-lg sm:text-xl lg:text-2xl font-serif font-bold text-foreground">𝄞</span>
              <span class="text-xl sm:text-2xl lg:text-3xl font-script italic font-bold text-foreground leading-none">
                KaraoCraft
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>Back to Song Setup</TooltipContent>
        </Tooltip>

        <div
          v-if="project.title || project.artist"
          class="hidden sm:block bg-background/95 border border-border rounded-full px-3 lg:px-4 py-1 text-sm lg:text-base text-ink-secondary shadow-sm truncate max-w-[180px] md:max-w-xs lg:max-w-md"
        >
          <span class="font-semibold text-foreground">{{ project.title || 'Untitled Song' }}</span>
          <span v-if="project.artist" class="text-muted-foreground"> — {{ project.artist }}</span>
        </div>
      </div>

      <!-- Desktop Right Cluster (100% preserved at lg+) -->
      <div class="hidden lg:flex items-center gap-2.5 bg-background/95 px-2 py-0.5 rounded-xl titlebar-no-drag">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="project.newProject()"
              aria-label="New Project"
              class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-lg p-1.5 transition-colors cursor-pointer"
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
              :disabled="project.isOpeningProject"
              @click="handleOpenClick"
              aria-label="Open Project"
              class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-lg p-1.5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
            >
              <Loader2 v-if="project.isOpeningProject" class="w-4 h-4 animate-spin text-brand-ink" />
              <FolderOpen v-else class="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Open Project (.json / .zip)</TooltipContent>
        </Tooltip>

        <Tooltip v-if="project.isDesktopEnv">
          <TooltipTrigger as-child>
            <button
              type="button"
              @click="showWebServerModalRef = true"
              aria-label="Web Server & LAN Access"
              class="relative inline-flex items-center justify-center border rounded-lg p-1.5 transition-colors cursor-pointer"
              :class="
                webServer.running
                  ? 'bg-tint-emerald hover:bg-tint-emerald-hover text-tint-emerald-fg border-tint-emerald-border'
                  : 'bg-card hover:bg-surface-hover text-ink-secondary border-input'
              "
            >
              <Globe class="w-4 h-4" />
              <span
                v-if="webServer.running || webServer.tunnel.status === 'downloading' || webServer.tunnel.status === 'starting'"
                class="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border-2 border-background animate-pulse"
                :class="
                  webServer.tunnel.status === 'downloading' || webServer.tunnel.status === 'starting'
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
                "
              ></span>
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {{
              webServer.tunnel.status === 'connected' && webServer.effectiveTunnelUrl
                ? `Web Server Live (:${webServer.port}) · Tunnel: ${webServer.effectiveTunnelUrl}`
                : webServer.tunnel.status === 'downloading'
                  ? 'Downloading cloudflared...'
                  : webServer.tunnel.status === 'starting'
                    ? `Web Server Live (:${webServer.port}) · Connecting Tunnel...`
                    : webServer.running
                      ? `Web Server Live (:${webServer.port})`
                      : 'Web Server & Cloudflare Tunnel'
            }}
          </TooltipContent>
        </Tooltip>

        <!-- Appearance Theme Switcher -->
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger as-child>
              <DropdownMenuTrigger as-child>
                <button
                  type="button"
                  aria-label="Appearance"
                  class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-lg p-1.5 transition-colors cursor-pointer"
                >
                  <Moon v-if="isDark" class="w-4 h-4" />
                  <Sun v-else class="w-4 h-4" />
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Appearance (System / Light / Dark)</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" class="w-52 rounded-xl p-1.5 bg-popover border-border shadow-lg">
            <DropdownMenuItem
              @select="setTheme('system')"
              class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
            >
              <Monitor class="w-4 h-4 text-muted-foreground" />
              <span>System</span>
              <span class="ml-auto flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                <span>({{ systemIsDark ? 'Dark' : 'Light' }})</span>
                <Check v-if="preference === 'system'" class="w-3.5 h-3.5 text-brand-ink" />
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              @select="setTheme('light')"
              class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
            >
              <Sun class="w-4 h-4 text-muted-foreground" />
              <span>Light</span>
              <Check v-if="preference === 'light'" class="ml-auto w-3.5 h-3.5 text-brand-ink" />
            </DropdownMenuItem>
            <DropdownMenuItem
              @select="setTheme('dark')"
              class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
            >
              <Moon class="w-4 h-4 text-muted-foreground" />
              <span>Dark</span>
              <Check v-if="preference === 'dark'" class="ml-auto w-3.5 h-3.5 text-brand-ink" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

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
                !project.isDesktopEnv && project.hasBackendEnv
                  ? 'Save Project (.karaocraft.zip)'
                  : project.projectFilePath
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
            <DropdownMenuContent align="end" class="w-64 rounded-xl p-1.5 bg-popover border-border shadow-lg">
              <DropdownMenuItem
                @select="handleSaveAs"
                class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
              >
                <FolderOpen class="w-4 h-4 text-muted-foreground" />
                <span>Save As…</span>
                <DropdownMenuShortcut class="font-mono text-xs text-ink-subtle">
                  {{ formatShortcut('s', { shift: true }) }}
                </DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                v-if="project.isDesktopEnv"
                @select="handleSaveFolder"
                class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
              >
                <FolderArchive class="w-4 h-4 text-muted-foreground shrink-0" />
                <div class="flex flex-col leading-tight">
                  <span>Save As Project Folder…</span>
                  <span class="text-[11px] font-normal text-ink-subtle">
                    Copy assets into folder
                  </span>
                </div>
              </DropdownMenuItem>
              <template v-if="project.projectFilePath">
                <DropdownMenuSeparator />
                <div
                  class="px-2.5 py-1.5 text-[11px] text-ink-subtle truncate"
                  :title="project.projectFilePath"
                >
                  Path: {{ project.projectFilePath }}
                </div>
              </template>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <!-- Mobile / Tablet Right Cluster (< lg) -->
      <div class="flex lg:hidden items-center gap-1.5 bg-background/95 px-1.5 py-0.5 rounded-xl titlebar-no-drag shrink-0">
        <button
          type="button"
          @click="handlePrimarySave"
          class="inline-flex items-center gap-1 bg-brand-purple hover:bg-brand-purpleHover text-white rounded-lg px-2.5 py-1.5 text-xs sm:text-sm font-semibold shadow-sm transition-colors cursor-pointer"
        >
          <Check v-if="project.projectSaveStatus" class="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-300" />
          <Save v-else class="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          <span>{{ project.projectSaveStatus || 'Save' }}</span>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              aria-label="More actions"
              class="inline-flex items-center justify-center bg-card hover:bg-surface-hover text-ink-secondary border border-input rounded-lg p-1.5 transition-colors cursor-pointer"
            >
              <MoreHorizontal class="w-4 h-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-64 rounded-xl p-1.5 bg-popover border-border shadow-lg">
            <div v-if="project.title || project.artist" class="px-2.5 py-1.5">
              <div class="text-sm font-bold text-foreground truncate">
                {{ project.title || 'Untitled Song' }}
              </div>
              <div v-if="project.artist" class="text-xs text-muted-foreground truncate">
                {{ project.artist }}
              </div>
            </div>

            <div class="px-2.5 py-2 my-0.5 bg-surface-subtle border border-border rounded-lg text-xs text-muted-foreground space-y-1">
              <div class="grid grid-cols-3 gap-1 text-center">
                <div>
                  <div class="font-bold text-foreground tabular-nums">{{ project.lines.length }}</div>
                  <div class="text-[11px]">Lines</div>
                </div>
                <div>
                  <div class="font-bold text-foreground tabular-nums">{{ project.totalWordsCount }}</div>
                  <div class="text-[11px]">Words</div>
                </div>
                <div>
                  <div class="font-bold text-foreground tabular-nums">{{ project.totalFramesCount }}</div>
                  <div class="text-[11px]">Frames</div>
                </div>
              </div>
              <div
                v-if="project.tracks.length > 1"
                class="pt-1 border-t border-border flex items-center justify-between text-[11px]"
              >
                <span>Lyrics Tabs</span>
                <span class="font-bold text-brand-ink">{{ project.tracks.length }} / 3</span>
              </div>
            </div>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              @select="handleSaveAs"
              class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
            >
              <Save class="w-4 h-4 text-muted-foreground" />
              <span>Save As…</span>
            </DropdownMenuItem>

            <DropdownMenuItem
              :disabled="project.isOpeningProject"
              @select="handleOpenClick"
              class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
            >
              <Loader2 v-if="project.isOpeningProject" class="w-4 h-4 animate-spin text-brand-ink" />
              <FolderOpen v-else class="w-4 h-4 text-muted-foreground" />
              <span>Open Project (.json / .zip)</span>
            </DropdownMenuItem>

            <DropdownMenuItem
              @select="project.newProject()"
              class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
            >
              <FilePlus2 class="w-4 h-4 text-muted-foreground" />
              <span>New Project</span>
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <!-- Mobile Appearance Selector -->
            <div class="px-2 py-1.5">
              <div class="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                Appearance
              </div>
              <div class="grid grid-cols-3 gap-1 rounded-lg bg-surface-well p-0.5">
                <button
                  type="button"
                  @click="setTheme('system')"
                  class="inline-flex items-center justify-center gap-1 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer"
                  :class="
                    preference === 'system'
                      ? 'bg-card text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  "
                >
                  <Monitor class="w-3 h-3" />
                  <span>Auto</span>
                </button>
                <button
                  type="button"
                  @click="setTheme('light')"
                  class="inline-flex items-center justify-center gap-1 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer"
                  :class="
                    preference === 'light'
                      ? 'bg-card text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  "
                >
                  <Sun class="w-3 h-3" />
                  <span>Light</span>
                </button>
                <button
                  type="button"
                  @click="setTheme('dark')"
                  class="inline-flex items-center justify-center gap-1 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer"
                  :class="
                    preference === 'dark'
                      ? 'bg-card text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  "
                >
                  <Moon class="w-3 h-3" />
                  <span>Dark</span>
                </button>
              </div>
            </div>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              @select="showAboutModalRef = true"
              class="cursor-pointer rounded-lg px-2.5 py-2 text-sm font-semibold text-ink-secondary focus:bg-tint-purple focus:text-brand-ink"
            >
              <Info class="w-4 h-4 text-muted-foreground" />
              <span>About KaraoCraft</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>

    <!-- Project Open / Upload Progress Banner -->
    <div
      v-if="project.isOpeningProject"
      class="mt-2.5 max-w-4xl mx-auto relative overflow-hidden bg-tint-purple border border-tint-purple-border rounded-xl px-3 py-2 sm:px-4 sm:py-2.5 flex items-center justify-between gap-3 text-xs sm:text-sm text-tint-purple-fg titlebar-no-drag"
    >
      <div
        class="absolute inset-y-0 left-0 bg-brand-purple/15 transition-[width] duration-200 ease-out"
        :style="{ width: `${Math.max(4, Math.min(100, project.projectOpenProgress))}%` }"
      ></div>
      <div class="relative z-10 flex items-center gap-2 font-semibold min-w-0">
        <Loader2 class="w-4 h-4 text-brand-ink animate-spin shrink-0" />
        <span class="truncate">{{ project.projectOpenMessage || 'Opening project…' }}</span>
      </div>
      <span class="relative z-10 font-mono text-xs font-bold text-brand-ink tabular-nums shrink-0">
        {{ Math.round(project.projectOpenProgress) }}%
      </span>
    </div>

    <!-- Invalid Project File Error Banner -->
    <div
      v-if="project.projectFileError"
      class="mt-2.5 max-w-4xl mx-auto bg-tint-red border border-tint-red-border rounded-xl px-3 py-2 sm:px-4 sm:py-2.5 flex items-center justify-between gap-3 text-xs sm:text-sm text-tint-red-fg titlebar-no-drag"
    >
      <div class="flex items-center gap-2 font-medium select-text min-w-0">
        <AlertCircle class="w-4 h-4 text-tint-red-icon shrink-0" />
        <span class="break-words">{{ project.projectFileError }}</span>
      </div>
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            @click="project.projectFileError = null"
            aria-label="Dismiss"
            class="text-tint-red-icon hover:text-tint-red-fg p-1 rounded-lg transition-colors cursor-pointer"
          >
            <X class="w-4 h-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent>Dismiss</TooltipContent>
      </Tooltip>
    </div>
  </header>
</template>
