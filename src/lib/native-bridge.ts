'use client';

export interface WithVuNativeBridge {
  isNativeApp?: () => boolean;
  getVersion?: () => string;
  startCallService?: (roomName?: string) => void;
  stopCallService?: () => void;
  openExternalAuth?: (url: string) => void;
}

declare global {
  interface Window {
    WithVuNative?: WithVuNativeBridge;
  }
}

export function isWithVuNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.WithVuNative?.isNativeApp?.());
  } catch {
    return false;
  }
}

export function startNativeCallService(roomName = 'Phòng gọi'): void {
  if (typeof window === 'undefined') return;
  try {
    window.WithVuNative?.startCallService?.(roomName);
  } catch {
    // Ignore when running on regular web/PWA
  }
}

export function stopNativeCallService(): void {
  if (typeof window === 'undefined') return;
  try {
    window.WithVuNative?.stopCallService?.();
  } catch {
    // Ignore when running on regular web/PWA
  }
}

export function openNativeExternalAuth(url: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.WithVuNative?.openExternalAuth) {
      window.WithVuNative.openExternalAuth(url);
      return true;
    }
  } catch {
    // Fall back to standard browser navigation
  }
  return false;
}
