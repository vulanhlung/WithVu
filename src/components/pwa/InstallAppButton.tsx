'use client';

import { useEffect, useState } from 'react';
import { Download, Share, PlusSquare, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface InstallAppButtonProps {
  onInstalled?: (msg: string) => void;
}

/**
 * 1-click PWA Install button:
 * - Automatically hides when already running as an installed standalone app.
 * - Triggers the native install dialog on Android Chrome, Windows Chrome/Edge, macOS Chrome.
 * - Shows a crisp 2-step "Add to Home Screen" guide on iPhone/iPad Safari.
 */
export function InstallAppButton({ onInstalled }: InstallAppButtonProps) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(true);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
    setIsStandalone(standalone);

    const ua = window.navigator.userAgent;
    const isIos = /iPhone|iPad|iPod/i.test(ua);
    const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
    setIsIosSafari(isIos && isSafari);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
      onInstalled?.('Đã cài đặt ứng dụng With Vu thành công!');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [onInstalled]);

  if (isStandalone) return null;
  if (!deferredPrompt && !isIosSafari) return null;

  const handleClick = async () => {
    if (deferredPrompt) {
      setInstalling(true);
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          setDeferredPrompt(null);
        }
      } finally {
        setInstalling(false);
      }
      return;
    }

    if (isIosSafari) {
      setShowIosGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          void handleClick();
        }}
        disabled={installing}
        title="Cài ứng dụng With Vu lên màn hình chính"
        aria-label="Cài ứng dụng With Vu"
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#F97316]/45 bg-[#F97316]/10 px-3 text-xs font-semibold text-[#F97316] transition-colors hover:bg-[#F97316] hover:text-white disabled:opacity-60"
      >
        <Download className="h-4 w-4" />
        <span className="hidden sm:inline">{installing ? 'Đang cài...' : 'Cài App'}</span>
      </button>

      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/icons/icon-192.png"
                  alt="With Vu"
                  className="h-10 w-10 rounded-xl"
                />
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Cài With Vu lên iPhone / iPad
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Mở toàn màn hình như ứng dụng thật
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                aria-label="Đóng hướng dẫn"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <ol className="space-y-2.5 text-sm text-[var(--text-primary)]">
              <li className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-primary)] p-3">
                <Share className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
                <span>
                  <strong>Bước 1:</strong> Bấm nút <strong>Chia sẻ (Share)</strong> ở thanh dưới
                  cùng của Safari.
                </span>
              </li>
              <li className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-primary)] p-3">
                <PlusSquare className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
                <span>
                  <strong>Bước 2:</strong> Cuộn xuống chọn{' '}
                  <strong>Thêm vào MH chính (Add to Home Screen)</strong> rồi bấm{' '}
                  <strong>Thêm</strong>.
                </span>
              </li>
            </ol>

            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="mt-4 flex min-h-[42px] w-full items-center justify-center rounded-xl bg-[#F97316] text-sm font-semibold text-white hover:bg-[#EA580C]"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}
    </>
  );
}
