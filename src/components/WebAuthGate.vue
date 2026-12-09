<script setup lang="ts">
import { ref } from 'vue';
import {
  formatPasscodeInput,
  loginWebPasscode,
  webAuthError,
  webSessionNotice,
} from '@/services/webBackend';
import { Loader2, AlertCircle, Lock, Clock } from '@lucide/vue';

const emit = defineEmits<{
  (e: 'unlocked'): void;
}>();

const passcode = ref('');
const isSubmitting = ref(false);

function onPasscodeInput(e: Event) {
  const inputEl = e.target as HTMLInputElement;
  const inputEv = e as InputEvent;
  const isDeletingBackward = inputEv.inputType === 'deleteContentBackward';
  const formatted = formatPasscodeInput(inputEl.value, passcode.value, isDeletingBackward);
  passcode.value = formatted;
  if (inputEl.value !== formatted) {
    inputEl.value = formatted;
  }
}

async function handleUnlock() {
  const clean = passcode.value.trim();
  if (!clean || isSubmitting.value) return;
  isSubmitting.value = true;
  const ok = await loginWebPasscode(clean);
  isSubmitting.value = false;
  if (ok) {
    passcode.value = '';
    emit('unlocked');
  }
}
</script>

<template>
  <div class="min-h-dvh w-full bg-surface-subtle flex flex-col items-center justify-center p-4 sm:p-6">
    <div class="w-full max-w-lg bg-card rounded-3xl border border-border shadow-card overflow-hidden">
      <div class="musical-staff-bg py-5 px-6 border-b border-border flex items-center justify-center">
        <div class="bg-card/95 px-6 py-1 rounded-full flex items-baseline gap-1.5 shadow-xs">
          <span class="text-3xl sm:text-4xl font-serif font-bold text-foreground">𝄞</span>
          <span class="text-3xl sm:text-4xl font-script italic font-bold text-foreground">KaraoCraft</span>
        </div>
      </div>

      <form @submit.prevent="handleUnlock" class="px-5 py-6 sm:px-8 sm:py-7 space-y-5 text-center">
        <div class="space-y-1.5 flex flex-col items-center">
          <div class="inline-flex items-center justify-center w-11 h-11 rounded-full bg-tint-purple text-brand-ink mb-0.5">
            <Lock class="w-5 h-5" />
          </div>
          <h1 class="text-2xl font-bold text-foreground">Studio Access Locked</h1>
          <p class="text-sm text-muted-foreground">
            Enter the access passcode shown in KaraoCraft on the host Mac.
          </p>
        </div>

        <div
          v-if="webSessionNotice"
          class="bg-tint-amber border border-tint-amber-border rounded-xl px-4 py-2.5 text-xs font-medium text-tint-amber-fg flex items-center justify-center gap-2 text-center"
        >
          <Clock class="w-4 h-4 text-tint-amber-icon shrink-0" />
          <span>{{ webSessionNotice }}</span>
        </div>

        <div class="space-y-2">
          <label
            for="web-passcode-input"
            class="block text-xs font-bold uppercase tracking-widest text-muted-foreground text-center"
          >
            Access Passcode
          </label>
          <input
            id="web-passcode-input"
            :value="passcode"
            @input="onPasscodeInput"
            type="text"
            inputmode="text"
            autocapitalize="characters"
            autocomplete="one-time-code"
            spellcheck="false"
            maxlength="9"
            placeholder="XXXX-XXXX"
            autofocus
            class="w-full h-12 px-4 rounded-xl border-2 border-input bg-surface-input text-center font-mono font-bold text-lg tracking-[0.25em] uppercase text-foreground placeholder:text-ink-subtle placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-brand-purple/30 focus:border-brand-purple transition-colors"
          />
        </div>

        <div
          v-if="webAuthError"
          class="bg-tint-red border border-tint-red-border rounded-xl px-4 py-2.5 text-xs font-medium text-tint-red-fg flex items-center justify-center gap-2 text-center"
        >
          <AlertCircle class="w-4 h-4 text-tint-red-icon shrink-0" />
          <span>{{ webAuthError }}</span>
        </div>

        <button
          type="submit"
          :disabled="isSubmitting || !passcode.trim()"
          class="w-full h-11 rounded-xl bg-brand-purple hover:bg-brand-purpleHover disabled:bg-surface-well disabled:text-muted-foreground text-white font-bold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
        >
          <Loader2 v-if="isSubmitting" class="w-4 h-4 animate-spin" />
          <span>{{ isSubmitting ? 'Unlocking…' : 'Unlock Studio' }}</span>
        </button>
      </form>
    </div>
  </div>
</template>
