export const THEME_STORAGE_KEY = 'karaocraft_theme';

export type ThemePreference = 'system' | 'light' | 'dark';

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  if (raw === 'light' || raw === 'dark') return raw;
  return 'system';
}

export function resolveIsDark(pref: ThemePreference, systemIsDark: boolean): boolean {
  if (pref === 'dark') return true;
  if (pref === 'light') return false;
  return systemIsDark;
}

export function resolveColorSchemeMeta(pref: ThemePreference): 'light' | 'dark' | 'light dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  return 'light dark';
}

export function resolveThemeColorMeta(isDark: boolean): string {
  return isDark ? '#181a1b' : '#7c3aed';
}
