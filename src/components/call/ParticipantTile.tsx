'use client';

import { useEffect, useRef } from 'react';
import {
  MicOff,
  Headphones,
  WifiOff,
  Pin,
  PinOff,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Monitor,
  RefreshCw,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import type { ConnectionStatus } from '@/types/database';

interface ParticipantTileProps {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  isLocal: boolean;
  isSpeaking: boolean;
  micEnabled: boolean;
  deafened: boolean;
  cameraEnabled: boolean;
  screenSharing: boolean;
  isWatchingThisScreen: boolean;
  cameraStream: MediaStream | null;
  connectionStatus: ConnectionStatus;
  webrtcState?: RTCPeerConnectionState;
  iceState?: RTCIceConnectionState;
  hasTurn?: boolean;
  isPinned: boolean;
  isZoomed: boolean;
  compact?: boolean;
  onTogglePin: (userId: string) => void;
  onToggleZoom: (userId: string) => void;
  onWatchScreen: (userId: string) => void;
  onReconnectPeer?: (userId: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function ParticipantTile({
  userId,
  displayName,
  avatarUrl,
  isLocal,
  isSpeaking,
  micEnabled,
  deafened,
  cameraEnabled,
  screenSharing,
  isWatchingThisScreen,
  cameraStream,
  connectionStatus,
  webrtcState,
  iceState,
  hasTurn = false,
  isPinned,
  isZoomed,
  compact = false,
  onTogglePin,
  onToggleZoom,
  onWatchScreen,
  onReconnectPeer,
  onNotify,
}: ParticipantTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (cameraEnabled && cameraStream) {
      el.srcObject = cameraStream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [cameraEnabled, cameraStream]);

  const handlePiP = async () => {
    const videoEl = videoRef.current;
    if (!videoEl || !cameraEnabled || !cameraStream) {
      onNotify('Thành viên này hiện đang tắt camera nên chưa mở được cửa sổ nổi.', 'error');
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
      onNotify('Không thể mở cửa sổ nổi (PiP) lúc này.', 'error');
    }
  };

  const showVideo = cameraEnabled && Boolean(cameraStream);
  const speakingRing = isSpeaking
    ? 'border-[#F97316] ring-2 ring-[#F97316]/60 shadow-lg shadow-[#F97316]/15'
    : isPinned || isZoomed
      ? 'border-[#F97316]/70'
      : 'border-[var(--border-subtle)]';

  return (
    <div
      className={`group relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-2xl border bg-[var(--bg-surface)] transition-all duration-150 ${speakingRing} ${
        compact ? 'min-w-[168px] max-w-[220px] shrink-0' : ''
      }`}
    >
      {showVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover ${isLocal ? '-scale-x-100' : ''}`}
        />
      ) : (
        <div className="flex flex-col items-center justify-center p-3">
          <Avatar
            src={avatarUrl}
            name={displayName}
            size={compact ? 'lg' : 'xl'}
            speaking={isSpeaking}
          />
        </div>
      )}

      {/* Top-left screen-share indicator button (REQ-040) */}
      {screenSharing && (
        <button
          type="button"
          onClick={() => onWatchScreen(userId)}
          title={isWatchingThisScreen ? 'Đang xem màn hình này' : 'Bấm để xem màn hình đang phát'}
          className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold shadow-md transition-colors ${
            isWatchingThisScreen
              ? 'bg-[#F97316] text-white'
              : 'bg-black/70 text-[#F97316] hover:bg-[#F97316] hover:text-white'
          }`}
        >
          <Monitor className="h-3.5 w-3.5" />
          <span>{isWatchingThisScreen ? 'Đang xem' : 'Xem màn hình'}</span>
        </button>
      )}

      {/* Top-right personal layout controls: Pin, Zoom, PiP (REQ-042, 058, 059) */}
      <div className="absolute right-2 top-2 flex items-center gap-1 opacity-100 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100">
        {showVideo && (
          <button
            type="button"
            onClick={() => {
              void handlePiP();
            }}
            title="Cửa sổ nổi (Picture-in-Picture)"
            aria-label="Cửa sổ nổi Picture-in-Picture"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-black/65 text-white backdrop-blur-sm transition-colors hover:bg-[#F97316]"
          >
            <PictureInPicture2 className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => onTogglePin(userId)}
          title={isPinned ? 'Bỏ ghim thành viên' : 'Ghim thành viên này'}
          aria-label={isPinned ? 'Bỏ ghim' : 'Ghim thành viên'}
          className={`flex h-8 w-8 items-center justify-center rounded-lg backdrop-blur-sm transition-colors ${
            isPinned
              ? 'bg-[#F97316] text-white'
              : 'bg-black/65 text-white hover:bg-[#F97316]'
          }`}
        >
          {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => onToggleZoom(userId)}
          title={isZoomed ? 'Thu nhỏ về lưới' : 'Phóng to camera'}
          aria-label={isZoomed ? 'Thu nhỏ' : 'Phóng to'}
          className={`flex h-8 w-8 items-center justify-center rounded-lg backdrop-blur-sm transition-colors ${
            isZoomed
              ? 'bg-[#F97316] text-white'
              : 'bg-black/65 text-white hover:bg-[#F97316]'
          }`}
        >
          {isZoomed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Reconnecting banner (30s grace period - REQ-122) */}
      {connectionStatus === 'reconnecting' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/65 backdrop-blur-xs">
          <WifiOff className="mb-1 h-5 w-5 text-amber-400" />
          <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
            Đang kết nối lại (30s)...
          </span>
        </div>
      )}

      {/* WebRTC ICE/NAT failure helper with 1-click reconnect */}
      {!isLocal &&
        connectionStatus !== 'reconnecting' &&
        (iceState === 'failed' || webrtcState === 'failed') && (
          <div className="absolute inset-x-2 top-11 z-10 flex flex-col items-center gap-1.5 rounded-xl border border-amber-500/40 bg-black/80 px-3 py-2 text-center backdrop-blur-sm">
            <span className="text-[11px] font-medium text-amber-300">
              {hasTurn
                ? 'Đường truyền bị gián đoạn'
                : 'Mạng chặn kết nối P2P trực tiếp (NAT/4G)'}
            </span>
            {onReconnectPeer && (
              <button
                type="button"
                onClick={() => onReconnectPeer(userId)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#F97316] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#EA580C]"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Kết nối lại</span>
              </button>
            )}
          </div>
        )}

      {/* Bottom overlay: Name + Mic/Deafen badges */}
      <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 rounded-lg bg-black/65 px-2 py-1 text-xs font-medium text-white backdrop-blur-sm">
          {isPinned && <Pin className="h-3 w-3 shrink-0 text-[#F97316]" />}
          <span className="truncate">{displayName}</span>
          {isLocal && <span className="shrink-0 text-white/70">(Bạn)</span>}
        </div>

        <div className="flex items-center gap-1">
          {deafened && (
            <span
              title="Đang tắt nghe (Deafen)"
              className="flex h-6 w-6 items-center justify-center rounded-md bg-red-600/90 text-white"
            >
              <Headphones className="h-3 w-3" />
            </span>
          )}
          {!micEnabled && (
            <span
              title="Đang tắt micro"
              className="flex h-6 w-6 items-center justify-center rounded-md bg-red-600/90 text-white"
            >
              <MicOff className="h-3 w-3" />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
