'use client';

import { useEffect } from 'react';

/**
 * Registers the With Vu PWA Service Worker (`/sw.js`) so Chrome, Edge, Android,
 * and iOS Safari treat the site as an installable standalone app.
 */
export function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    const register = () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .catch(() => {
          // Ignore registration errors in restricted/incognito environments
        });
    };

    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
      return () => window.removeEventListener('load', register);
    }
  }, []);

  return null;
}
