import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  THEME_STORAGE_KEY,
  parseThemePreference,
  resolveColorSchemeMeta,
  resolveIsDark,
  resolveThemeColorMeta,
} from '../src/utils/theme.ts';

describe('Theme preference helpers', () => {
  it('parses stored theme preference with safe fallback to system', () => {
    assert.equal(THEME_STORAGE_KEY, 'karaocraft_theme');
    assert.equal(parseThemePreference('light'), 'light');
    assert.equal(parseThemePreference('dark'), 'dark');
    assert.equal(parseThemePreference('system'), 'system');
    assert.equal(parseThemePreference(null), 'system');
    assert.equal(parseThemePreference(undefined), 'system');
    assert.equal(parseThemePreference('sepia'), 'system');
  });

  it('resolves effective dark state from preference and OS setting', () => {
    assert.equal(resolveIsDark('system', false), false);
    assert.equal(resolveIsDark('system', true), true);
    assert.equal(resolveIsDark('light', true), false);
    assert.equal(resolveIsDark('light', false), false);
    assert.equal(resolveIsDark('dark', false), true);
    assert.equal(resolveIsDark('dark', true), true);
  });

  it('resolves color-scheme and theme-color metadata values', () => {
    assert.equal(resolveColorSchemeMeta('system'), 'light dark');
    assert.equal(resolveColorSchemeMeta('light'), 'light');
    assert.equal(resolveColorSchemeMeta('dark'), 'dark');

    assert.equal(resolveThemeColorMeta(false), '#7c3aed');
    assert.equal(resolveThemeColorMeta(true), '#181a1b');
  });
});
