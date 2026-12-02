import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { openUrl } from '@tauri-apps/plugin-opener';

export type PlatformUnlisten = () => void;

export type WindowFileDropEvent =
  | { type: 'enter' | 'over' | 'leave' }
  | { type: 'drop'; paths: string[] };

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isMacOS(): boolean {
  if (typeof navigator === 'undefined') return true;
  const platformHint = navigator.platform || navigator.userAgent || '';
  return /mac/i.test(platformHint);
}

export function formatShortcut(key: string, opts?: { shift?: boolean }): string {
  const upper = key.toUpperCase();
  if (isMacOS()) {
    return opts?.shift ? `⇧⌘${upper}` : `⌘${upper}`;
  }
  return opts?.shift ? `Ctrl+Shift+${upper}` : `Ctrl+${upper}`;
}

export async function invokeBackend<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error(`Backend command "${command}" requires the desktop runtime.`);
  }
  return invoke<T>(command, args);
}

export async function listenBackend<T>(
  event: string,
  handler: (payload: T) => void
): Promise<PlatformUnlisten> {
  if (!isTauriRuntime()) return () => {};
  try {
    return await listen<T>(event, (ev) => handler(ev.payload));
  } catch {
    return () => {};
  }
}

export async function listenWindowFileDrop(
  handler: (event: WindowFileDropEvent) => void | Promise<void>
): Promise<PlatformUnlisten> {
  if (!isTauriRuntime()) return () => {};
  try {
    return await getCurrentWebview().onDragDropEvent(async (event) => {
      const { type } = event.payload;
      if (type === 'drop') {
        await handler({ type: 'drop', paths: event.payload.paths ?? [] });
      } else if (type === 'enter' || type === 'over' || type === 'leave') {
        await handler({ type });
      }
    });
  } catch {
    return () => {};
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await openUrl(url);
      return;
    } catch {
      // Fall back to browser window.open
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function startWindowDrag(): void {
  if (!isTauriRuntime()) return;
  void invoke('start_window_drag').catch(() => undefined);
}

export function toggleWindowMaximize(): void {
  if (!isTauriRuntime()) return;
  void invoke('toggle_window_maximize').catch(() => undefined);
}
