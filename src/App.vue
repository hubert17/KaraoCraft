<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { useTheme } from './composables/useTheme';
import { useProjectStore } from './stores/projectStore';
import { useWebServerStore } from './stores/webServerStore';
import { initPlatformRuntime, platformModeRef } from '@/services/platform';
import {
  probeHealth,
  webAuthRequired,
  webAuthenticated,
  webSessionAlive,
  webSessionNotice,
} from '@/services/webBackend';
import HeaderBar from './components/HeaderBar.vue';
import SetupScreen from './components/SetupScreen.vue';
import EditorSidebar from './components/EditorSidebar.vue';
import BasicsPage from './components/BasicsPage.vue';
import OptionsPage from './components/OptionsPage.vue';
import TimingsEditor from './components/TimingsEditor.vue';
import VideoExportPage from './components/VideoExportPage.vue';
import ResyncModal from './components/ResyncModal.vue';
import AboutModal from './components/AboutModal.vue';
import FirstRunSetupModal from './components/FirstRunSetupModal.vue';
import WebServerModal from './components/WebServerModal.vue';
import WebAuthGate from './components/WebAuthGate.vue';
import { TooltipProvider } from '@/components/ui/tooltip';

const { initTheme } = useTheme();
initTheme();

const project = useProjectStore();
const webServer = useWebServerStore();

let sessionPollTimer: ReturnType<typeof setInterval> | null = null;
let hadValidWebSession = false;
let checkingSession = false;

const showWebAuthGate = computed(
  () =>
    platformModeRef.value === 'web' &&
    webAuthRequired.value &&
    !webAuthenticated.value
);

async function checkPassiveWebSession() {
  if (platformModeRef.value !== 'web' || checkingSession || !hadValidWebSession) return;
  checkingSession = true;
  try {
    const res = await probeHealth({ passive: true });
    if (!res.isKaraoCraftWeb) return;
    if (!res.sessionAlive) {
      hadValidWebSession = false;
      project.newProject();
      if (res.authRequired) {
        webAuthenticated.value = false;
        webSessionNotice.value =
          'Session expired after 90 minutes of inactivity or host cache clear. Enter the passcode to continue.';
      } else {
        const fresh = await probeHealth({ passive: false });
        if (fresh.sessionAlive) {
          hadValidWebSession = true;
          await project.detectSystemCapabilities(false);
        }
      }
    }
  } finally {
    checkingSession = false;
  }
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') {
    void checkPassiveWebSession();
  }
}

async function onWebUnlocked() {
  hadValidWebSession = true;
  await project.detectSystemCapabilities(false);
}

watch(webAuthenticated, (authed, prev) => {
  if (platformModeRef.value !== 'web') return;
  if (authed) {
    hadValidWebSession = true;
    void project.detectSystemCapabilities(false);
  } else if (prev && !authed) {
    hadValidWebSession = false;
    project.newProject();
  }
});

onMounted(async () => {
  await initPlatformRuntime();
  if (project.isDesktopEnv) {
    void webServer.init();
    await project.detectSystemCapabilities(true);
  } else if (platformModeRef.value === 'web') {
    if (webSessionAlive.value || (!webAuthRequired.value && webAuthenticated.value)) {
      hadValidWebSession = true;
    }
    if (!showWebAuthGate.value) {
      await project.detectSystemCapabilities(false);
    }
    sessionPollTimer = setInterval(() => {
      void checkPassiveWebSession();
    }, 60_000);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
});

onBeforeUnmount(() => {
  if (sessionPollTimer) {
    clearInterval(sessionPollTimer);
    sessionPollTimer = null;
  }
  document.removeEventListener('visibilitychange', onVisibilityChange);
});
</script>

<template>
  <TooltipProvider :delay-duration="300">
    <WebAuthGate v-if="showWebAuthGate" @unlocked="onWebUnlocked" />

    <div v-else class="h-dvh w-full flex flex-col bg-background text-foreground overflow-hidden">
      <!-- Top Musical Staff Header -->
      <HeaderBar />

      <!-- Screen 0: Initial Song & Lyrics Setup (Slide 1) -->
      <SetupScreen v-if="project.screen === 'setup'" />

      <!-- Screen 1: Croonify-Inspired 6-Tab Editor Workspace (Slides 2–7) -->
      <div v-else class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        <EditorSidebar />

        <main class="flex-1 min-w-0 min-h-0 overflow-hidden bg-background">
          <BasicsPage v-if="project.activeTab === 'basics'" />
          <OptionsPage v-else-if="project.activeTab === 'options'" />
          <TimingsEditor v-else-if="project.activeTab === 'line-timings'" mode="line" />
          <TimingsEditor v-else-if="project.activeTab === 'word-timings'" mode="word" />
          <VideoExportPage v-else-if="project.activeTab === 'video'" />
        </main>
      </div>

      <!-- Modals -->
      <ResyncModal />
      <AboutModal />
      <FirstRunSetupModal />
      <WebServerModal v-if="project.isDesktopEnv" />
    </div>
  </TooltipProvider>
</template>
