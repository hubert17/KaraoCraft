import { computed, ref } from 'vue';
import { syncDesktopWindowTheme } from '@/services/platform';
import {
  THEME_STORAGE_KEY,
  parseThemePreference,
  resolveColorSchemeMeta,
  resolveIsDark,
  resolveThemeColorMeta,
  type ThemePreference,
} from '@/utils/theme';

const preference = ref<ThemePreference>('system');
const systemIsDark = ref<boolean>(false);
const isDark = computed(() => resolveIsDark(preference.value, systemIsDark.value));

let initialized = false;
let mediaQuery: MediaQueryList | null = null;

function readStoredPreference(): ThemePreference {
  if (typeof localStorage === 'undefined') return 'system';
  try {
    return parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

function applyThemeToDocument(): void {
  if (typeof document !== 'undefined') {
    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.setAttribute('content', resolveColorSchemeMeta(preference.value));
    }

    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', resolveThemeColorMeta(isDark.value));
    }

    document.documentElement.classList.toggle('dark', isDark.value);
    document.documentElement.classList.toggle('light', preference.value === 'light');
  }

  void syncDesktopWindowTheme(preference.value);
}

function onMediaChange(e: MediaQueryListEvent): void {
  systemIsDark.value = e.matches;
  applyThemeToDocument();
}

function onStorageChange(e: StorageEvent): void {
  if (e.key !== null && e.key !== THEME_STORAGE_KEY) return;
  preference.value = parseThemePreference(e.newValue);
  applyThemeToDocument();
}

export function initTheme(): void {
  if (initialized) {
    applyThemeToDocument();
    return;
  }
  initialized = true;

  preference.value = readStoredPreference();

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    systemIsDark.value = mediaQuery.matches;
    mediaQuery.addEventListener('change', onMediaChange);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorageChange);
  }

  applyThemeToDocument();
}

export function setTheme(next: ThemePreference): void {
  preference.value = next;
  if (typeof localStorage !== 'undefined') {
    try {
      if (next === 'system') {
        localStorage.removeItem(THEME_STORAGE_KEY);
      } else {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      }
    } catch {
      // Theme still applies to current session even if storage is blocked
    }
  }
  applyThemeToDocument();
}

export function useTheme() {
  return {
    preference,
    systemIsDark,
    isDark,
    setTheme,
    initTheme,
  };
}
