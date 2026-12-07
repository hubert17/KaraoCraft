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
  <div class="min-h-dvh w-full bg-slate-50 flex flex-col items-center justify-center p-4 sm:p-6">
    <div class="w-full max-w-lg bg-white rounded-3xl border border-slate-200 shadow-card overflow-hidden">
      <div class="musical-staff-bg py-5 px-6 border-b border-slate-200 flex items-center justify-center">
        <div class="bg-white/95 px-6 py-1 rounded-full flex items-baseline gap-1.5 shadow-xs">
          <span class="text-3xl sm:text-4xl font-serif font-bold text-slate-900">𝄞</span>
          <span class="text-3xl sm:text-4xl font-script italic font-bold text-slate-900">KaraoCraft</span>
        </div>
      </div>

      <form @submit.prevent="handleUnlock" class="px-5 py-6 sm:px-8 sm:py-7 space-y-5 text-center">
        <div class="space-y-1.5 flex flex-col items-center">
          <div class="inline-flex items-center justify-center w-11 h-11 rounded-full bg-purple-50 text-brand-purple mb-0.5">
            <Lock class="w-5 h-5" />
          </div>
          <h1 class="text-2xl font-bold text-slate-900">Studio Access Locked</h1>
          <p class="text-sm text-slate-500">
            Enter the access passcode shown in KaraoCraft on the host Mac.
          </p>
        </div>

        <div
          v-if="webSessionNotice"
          class="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 text-xs font-medium text-amber-900 flex items-center justify-center gap-2 text-center"
        >
          <Clock class="w-4 h-4 text-amber-600 shrink-0" />
          <span>{{ webSessionNotice }}</span>
        </div>

        <div class="space-y-2">
          <label
            for="web-passcode-input"
            class="block text-xs font-bold uppercase tracking-widest text-slate-500 text-center"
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
            class="w-full h-12 px-4 rounded-xl border-2 border-slate-300 bg-white text-center font-mono font-bold text-lg tracking-[0.25em] uppercase text-slate-900 placeholder:text-slate-300 placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-brand-purple/30 focus:border-brand-purple transition-colors"
          />
        </div>

        <div
          v-if="webAuthError"
          class="bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 text-xs font-medium text-red-800 flex items-center justify-center gap-2 text-center"
        >
          <AlertCircle class="w-4 h-4 text-red-600 shrink-0" />
          <span>{{ webAuthError }}</span>
        </div>

        <button
          type="submit"
          :disabled="isSubmitting || !passcode.trim()"
          class="w-full h-11 rounded-xl bg-brand-purple hover:bg-brand-purpleHover disabled:bg-slate-300 text-white font-bold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
        >
          <Loader2 v-if="isSubmitting" class="w-4 h-4 animate-spin" />
          <span>{{ isSubmitting ? 'Unlocking…' : 'Unlock Studio' }}</span>
        </button>
      </form>
    </div>
  </div>
</template>
