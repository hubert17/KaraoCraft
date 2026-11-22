export type DesktopPlatform = 'macos' | 'windows' | 'other';

export function detectDesktopPlatform(): DesktopPlatform {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    const plat = (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || '';
    const combined = `${plat} ${ua}`.toLowerCase();
    if (combined.includes('win')) return 'windows';
    if (combined.includes('mac')) return 'macos';
  }
  const nodePlatform = (globalThis as { process?: { platform?: string } }).process?.platform;
  if (nodePlatform === 'win32') return 'windows';
  if (nodePlatform === 'darwin') return 'macos';
  return 'other';
}

export const desktopPlatform: DesktopPlatform = detectDesktopPlatform();
export const isMacPlatform: boolean = desktopPlatform === 'macos';
export const isWindowsPlatform: boolean = desktopPlatform === 'windows';

export const shortcutSaveLabel: string = isMacPlatform ? '⌘S' : 'Ctrl+S';
export const shortcutSaveAsLabel: string = isMacPlatform ? '⇧⌘S' : 'Ctrl+Shift+S';
export const shortcutUndoLabel: string = isMacPlatform ? '⌘Z' : 'Ctrl+Z';
export const fileManagerRevealLabel: string = isWindowsPlatform ? 'Show in Explorer' : 'Show in Finder';
