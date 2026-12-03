export const DEFAULT_KARAOKE_FONT = 'Helvetica Neue';

export interface KaraokeFontOption {
  value: string;
  label: string;
  tag: string;
  cssStack: string;
}

export const KARAOKE_FONTS: readonly KaraokeFontOption[] = [
  {
    value: 'Helvetica Neue',
    label: 'Helvetica Neue',
    tag: 'Clean Broadcast',
    cssStack: "'Helvetica Neue', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  {
    value: 'Arial Rounded MT Bold',
    label: 'Arial Rounded',
    tag: 'KTV Rounded',
    cssStack: "'Arial Rounded MT Bold', 'Helvetica Neue', sans-serif",
  },
  {
    value: 'Avenir Next',
    label: 'Avenir Next',
    tag: 'Modern Pop',
    cssStack: "'Avenir Next', 'Helvetica Neue', sans-serif",
  },
  {
    value: 'Futura',
    label: 'Futura',
    tag: 'Geometric Stage',
    cssStack: "'Futura', 'Helvetica Neue', sans-serif",
  },
  {
    value: 'Georgia',
    label: 'Georgia',
    tag: 'Ballad Serif',
    cssStack: "'Georgia', serif",
  },
  {
    value: 'Hiragino Maru Gothic ProN',
    label: 'Hiragino Maru',
    tag: 'JP Rounded',
    cssStack: "'Hiragino Maru Gothic ProN', 'Hiragino Sans', sans-serif",
  },
  {
    value: 'Hiragino Sans',
    label: 'Hiragino Sans',
    tag: 'JP Clean',
    cssStack: "'Hiragino Sans', 'Hiragino Kaku Gothic ProN', sans-serif",
  },
  {
    value: 'Hiragino Sans GB',
    label: 'Hiragino Sans GB',
    tag: 'CN Clean',
    cssStack: "'Hiragino Sans GB', 'Heiti SC', sans-serif",
  },
  {
    value: 'Songti SC',
    label: 'Songti SC',
    tag: 'CN Ballad',
    cssStack: "'Songti SC', 'Georgia', serif",
  },
  {
    value: 'Apple SD Gothic Neo',
    label: 'Apple SD Gothic',
    tag: 'KR Clean',
    cssStack: "'Apple SD Gothic Neo', 'Helvetica Neue', sans-serif",
  },
] as const;

const FONT_LOOKUP = new Map<string, KaraokeFontOption>(
  KARAOKE_FONTS.map((font) => [font.value, font])
);

/**
 * Normalizes a persisted or user-selected font name against the curated karaoke roster.
 * Prevents arbitrary, messy, or ASS-breaking font names from entering stylesheets.
 */
export function normalizeKaraokeFont(font?: string | null): string {
  const trimmed = typeof font === 'string' ? font.trim() : '';
  return FONT_LOOKUP.has(trimmed) ? trimmed : DEFAULT_KARAOKE_FONT;
}

/**
 * Returns the CSS font-family stack matching a curated karaoke font name.
 */
export function getCssFontStack(font?: string | null): string {
  const normalized = normalizeKaraokeFont(font);
  return FONT_LOOKUP.get(normalized)?.cssStack ?? KARAOKE_FONTS[0].cssStack;
}
