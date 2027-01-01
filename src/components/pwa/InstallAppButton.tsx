'use client';

import { useEffect, useState } from 'react';
import { Download, Share, PlusSquare, ExternalLink, MoreVertical, Copy, Check, X } from 'lucide-react';
import { isWithVuNativeApp } from '@/lib/native-bridge';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type GuideMode = 'ios' | 'in-app' | 'browser-menu' | null;

interface InstallAppButtonProps {
  onInstalled?: (msg: string) => void;
}

/**
 * Universal PWA Install button:
 * - Automatically hides when already running as an installed standalone app.
 * - 1-click native install dialog when browser provides `beforeinstallprompt`.
 * - Smart Vietnamese instructions when opened inside Messenger/Zalo in-app browsers,
 *   iPhone Safari, or browsers where the prompt hasn't fired yet.
 */
export function InstallAppButton({ onInstalled }: InstallAppButtonProps) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(true);
  const [platformKind, setPlatformKind] = useState<'ios' | 'in-app' | 'other'>('other');
  const [guideMode, setGuideMode] = useState<GuideMode>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const standalone =
      isWithVuNativeApp() ||
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
    setIsStandalone(standalone);

    const ua = window.navigator.userAgent;
    const isInAppBrowser = /FBAN|FBAV|Messenger|Zalo|Instagram|Line\/|Musical_ly|TikTok|wv\)/i.test(
      ua
    );
    const isIos = /iPhone|iPad|iPod/i.test(ua);

    if (isInAppBrowser) {
      setPlatformKind('in-app');
    } else if (isIos) {
      setPlatformKind('ios');
    } else {
      setPlatformKind('other');
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
      setGuideMode(null);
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

    if (platformKind === 'in-app') {
      setGuideMode('in-app');
    } else if (platformKind === 'ios') {
      setGuideMode('ios');
    } else {
      setGuideMode('browser-menu');
    }
  };

  const handleCopyCurrentUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard failure in restricted webviews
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
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#F97316]/45 bg-[#F97316]/10 px-2.5 text-xs font-semibold text-[#F97316] transition-colors hover:bg-[#F97316] hover:text-white disabled:opacity-60 sm:px-3"
      >
        <Download className="h-4 w-4" />
        <span className="hidden sm:inline">{installing ? 'Đang cài...' : 'Cài App'}</span>
      </button>

      {guideMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setGuideMode(null)}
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
                    Cài đặt ứng dụng With Vu
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Mở toàn màn hình gọn đẹp như app thật
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGuideMode(null)}
                aria-label="Đóng hướng dẫn"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {guideMode === 'in-app' && (
              <div className="space-y-2.5 text-sm text-[var(--text-primary)]">
                <p className="text-xs text-amber-400">
                  Bạn đang mở link bên trong Messenger / Zalo nên chưa cài App trực tiếp được.
                </p>
                <ol className="space-y-2">
                  <li className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-primary)] p-3">
                    <ExternalLink className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
                    <span>
                      <strong>Bước 1:</strong> Bấm dấu <strong>•••</strong> ở góc trên bên phải →
                      chọn <strong>Mở trong trình duyệt bên ngoài (Chrome / Safari)</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-primary)] p-3">
                    <Download className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
                    <span>
                      <strong>Bước 2:</strong> Trong Chrome / Safari, bấm lại nút{' '}
                      <strong>Cài App</strong> là cài xong ngay!
                    </span>
                  </li>
                </ol>
                <button
                  type="button"
                  onClick={() => {
                    void handleCopyCurrentUrl();
                  }}
                  className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-xs font-medium text-[var(--text-primary)] hover:border-[#F97316]"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Đã sao chép đường link web</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-[#F97316]" />
                      <span>Sao chép link để dán vào Chrome / Safari</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {guideMode === 'ios' && (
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
            )}

            {guideMode === 'browser-menu' && (
              <ol className="space-y-2.5 text-sm text-[var(--text-primary)]">
                <li className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-primary)] p-3">
                  <MoreVertical className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
                  <span>
                    <strong>Bước 1:</strong> Bấm nút menu <strong>⋮</strong> ở góc trên bên phải
                    trình duyệt (Chrome / Edge).
                  </span>
                </li>
                <li className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-primary)] p-3">
                  <Download className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
                  <span>
                    <strong>Bước 2:</strong> Chọn <strong>Cài đặt ứng dụng</strong> (hoặc{' '}
                    <strong>Thêm vào màn hình chính</strong>) → xác nhận <strong>Cài đặt</strong>.
                  </span>
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setGuideMode(null)}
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
