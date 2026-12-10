import { nextTick, onBeforeUnmount, onMounted, watch, type Ref } from 'vue';

export interface MobileAutoGrowOptions {
  minHeightPx?: number;
  maxViewportFraction?: number;
}

/**
 * Progressive-enhancement auto-grow fallback for mobile (< 1024px) textareas
 * in browsers without native CSS `field-sizing: content` support.
 */
export function useMobileAutoGrow(
  textareaRef: Ref<HTMLTextAreaElement | null>,
  source: () => string,
  options: MobileAutoGrowOptions = {}
): void {
  const minHeightPx = options.minHeightPx ?? 160;
  const maxViewportFraction = options.maxViewportFraction ?? 0.62;

  const hasNativeFieldSizing =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('field-sizing', 'content');

  if (hasNativeFieldSizing) return;

  function syncHeight() {
    const el = textareaRef.value;
    if (!el || typeof window === 'undefined') return;
    if (window.innerWidth >= 1024) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    const maxPx = Math.max(minHeightPx, Math.floor(window.innerHeight * maxViewportFraction));
    const targetPx = Math.min(Math.max(el.scrollHeight + 2, minHeightPx), maxPx);
    el.style.height = `${targetPx}px`;
  }

  onMounted(() => {
    syncHeight();
    window.addEventListener('resize', syncHeight);
  });

  onBeforeUnmount(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', syncHeight);
    }
  });

  watch(source, () => {
    void nextTick(syncHeight);
  });
}
