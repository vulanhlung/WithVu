'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Maximize,
  Minimize,
  PictureInPicture2,
  X,
  Monitor,
  Loader2,
} from 'lucide-react';

interface ScreenShareStageProps {
  presenterName: string;
  isOwnScreen: boolean;
  stream: MediaStream | null;
  onStopWatching: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function ScreenShareStage({
  presenterName,
  isOwnScreen,
  stream,
  onStopWatching,
  onNotify,
}: ScreenShareStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream) {
      el.srcObject = stream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [stream]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      onNotify('Trình duyệt không hỗ trợ chế độ toàn màn hình lúc này.', 'error');
    }
  };

  const handlePiP = async () => {
    const videoEl = videoRef.current;
    if (!videoEl || !stream) {
      onNotify('Luồng màn hình chưa sẵn sàng để mở cửa sổ nổi.', 'error');
      return;
    }
    if (!('pictureInPictureEnabled' in document) || !document.pictureInPictureEnabled) {
      onNotify('Trình duyệt hiện tại không hỗ trợ Picture-in-Picture.', 'error');
      return;
    }
    try {
      if (document.pictureInPictureElement === videoEl) {
        await document.exitPictureInPicture();
      } else {
        await videoEl.requestPictureInPicture();
      }
    } catch {
      onNotify('Không thể mở cửa sổ nổi (PiP) cho màn hình chia sẻ.', 'error');
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-2xl border border-[#F97316]/45 bg-black shadow-2xl"
    >
      {stream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="h-full w-full object-contain"
        />
      ) : (
        <div className="flex flex-col items-center gap-2 text-sm text-slate-300">
          <Loader2 className="h-6 w-6 animate-spin text-[#F97316]" />
          <span>Đang kết nối luồng màn hình của {presenterName}...</span>
        </div>
      )}

      {/* Top overlay bar */}
      <div className="absolute left-3 right-3 top-3 flex items-center justify-between gap-2">
        <div className="inline-flex min-w-0 items-center gap-2 rounded-xl bg-black/75 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-md">
          <Monitor className="h-4 w-4 shrink-0 text-[#F97316]" />
          <span className="truncate">
            {isOwnScreen
              ? 'Xem trước màn hình bạn đang chia sẻ'
              : `Đang xem màn hình của ${presenterName}`}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              void handlePiP();
            }}
            title="Cửa sổ nổi (Picture-in-Picture)"
            aria-label="Cửa sổ nổi Picture-in-Picture"
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-black/75 text-white backdrop-blur-md transition-colors hover:bg-[#F97316]"
          >
            <PictureInPicture2 className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              void handleFullscreen();
            }}
            title={isFullscreen ? 'Thoát toàn màn hình' : 'Xem toàn màn hình'}
            aria-label={isFullscreen ? 'Thoát toàn màn hình' : 'Xem toàn màn hình'}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-black/75 text-white backdrop-blur-md transition-colors hover:bg-[#F97316]"
          >
            {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={onStopWatching}
            title="Thu gọn luồng màn hình"
            aria-label="Đóng màn hình đang xem"
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-black/75 text-white backdrop-blur-md transition-colors hover:bg-red-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
