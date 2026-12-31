'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutGrid,
  Sparkles,
  Monitor,
  Maximize,
  Minimize,
  RotateCcw,
  Download,
  Mic,
  AlertTriangle,
  X,
} from 'lucide-react';
import { ParticipantTile } from '@/components/call/ParticipantTile';
import { ScreenShareStage } from '@/components/call/ScreenShareStage';
import { RemoteAudioPlayer } from '@/components/call/RemoteAudioPlayer';
import { LiveCaptionsOverlay } from '@/components/call/LiveCaptionsOverlay';
import type { RoomParticipantSummary } from '@/types/database';
import type { RemotePeerSnapshot } from '@/lib/webrtc/peer-manager';
import {
  isStandalonePwa,
  type MediaPermissionState,
  type ScreenSharePreset,
} from '@/lib/webrtc/media-controller';
import type {
  CaptionEngine,
  CaptionLanguage,
  CaptionStatus,
  LiveCaptionLine,
} from '@/hooks/useLiveCaptions';

type LayoutMode = 'grid' | 'speaker';

interface CallStageProps {
  selfUserId: string;
  participants: RoomParticipantSummary[];
  micEnabled: boolean;
  deafened: boolean;
  cameraEnabled: boolean;
  screenSharing: boolean;
  localSpeaking: boolean;
  localCameraStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  watchingScreenUserId: string | null;
  remotePeers: Map<string, RemotePeerSnapshot>;
  hasTurn: boolean;
  micPermissionState: MediaPermissionState;
  onRequestMicAccess: () => void;
  screenSharePreset: ScreenSharePreset;
  onChangeScreenPreset: (preset: ScreenSharePreset) => void;
  captionsVisible: boolean;
  aiMemoryEnabled: boolean;
  captionsLanguage: CaptionLanguage;
  captionsEngine: CaptionEngine;
  captionsStatus: CaptionStatus;
  captionLines: LiveCaptionLine[];
  captionTranscriptCount: number;
  onChangeCaptionsLanguage: (lang: CaptionLanguage) => void;
  onDownloadTranscript: () => void;
  onCloseCaptions: () => void;
  onToggleAiMemory: () => void;
  onWatchScreen: (userId: string | null) => void;
  onReconnectPeer: (userId: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

function getGridClass(count: number): string {
  if (count <= 1) return 'grid-cols-1 max-w-3xl';
  if (count === 2) return 'grid-cols-1 sm:grid-cols-2 max-w-5xl';
  if (count <= 4) return 'grid-cols-1 sm:grid-cols-2 max-w-5xl';
  return 'grid-cols-2 lg:grid-cols-3 max-w-6xl';
}

export function CallStage({
  selfUserId,
  participants,
  micEnabled,
  deafened,
  cameraEnabled,
  screenSharing,
  localSpeaking,
  localCameraStream,
  localScreenStream,
  watchingScreenUserId,
  remotePeers,
  hasTurn,
  micPermissionState,
  onRequestMicAccess,
  screenSharePreset,
  onChangeScreenPreset,
  captionsVisible,
  aiMemoryEnabled,
  captionsLanguage,
  captionsEngine,
  captionsStatus,
  captionLines,
  captionTranscriptCount,
  onChangeCaptionsLanguage,
  onDownloadTranscript,
  onCloseCaptions,
  onToggleAiMemory,
  onWatchScreen,
  onReconnectPeer,
  onNotify,
}: CallStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('grid');
  const [pinnedUserId, setPinnedUserId] = useState<string | null>(null);
  const [zoomedUserId, setZoomedUserId] = useState<string | null>(null);
  const [lastSpeakerId, setLastSpeakerId] = useState<string>(selfUserId);
  const [stageFullscreen, setStageFullscreen] = useState(false);
  const [dismissedMicBanner, setDismissedMicBanner] = useState(false);
  const [runningAsPwa, setRunningAsPwa] = useState(false);

  useEffect(() => {
    setRunningAsPwa(isStandalonePwa());
  }, []);

  useEffect(() => {
    if (micPermissionState === 'granted' || micEnabled) {
      setDismissedMicBanner(false);
    }
  }, [micEnabled, micPermissionState]);

  // Track the most recent active speaker for Speaker Spotlight mode (REQ-057)
  useEffect(() => {
    if (localSpeaking) {
      setLastSpeakerId(selfUserId);
      return;
    }
    for (const p of participants) {
      if (p.user_id !== selfUserId && remotePeers.get(p.user_id)?.flags.speaking) {
        setLastSpeakerId(p.user_id);
        return;
      }
    }
  }, [localSpeaking, participants, remotePeers, selfUserId]);

  // Clear pin/zoom if that participant left the room
  useEffect(() => {
    const ids = new Set(participants.map((p) => p.user_id));
    if (pinnedUserId && !ids.has(pinnedUserId)) setPinnedUserId(null);
    if (zoomedUserId && !ids.has(zoomedUserId)) setZoomedUserId(null);
  }, [participants, pinnedUserId, zoomedUserId]);

  useEffect(() => {
    const onFs = () => setStageFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Build list of everyone currently sharing their screen (REQ-043: multiple sharers supported)
  const activeSharers = useMemo(() => {
    return participants.filter((p) => {
      if (p.user_id === selfUserId) return screenSharing;
      return Boolean(remotePeers.get(p.user_id)?.flags.screenSharing || p.is_screen_sharing);
    });
  }, [participants, remotePeers, screenSharing, selfUserId]);

  const watchedPresenter = watchingScreenUserId
    ? participants.find((p) => p.user_id === watchingScreenUserId) ?? null
    : null;

  const watchedScreenStream = useMemo(() => {
    if (!watchingScreenUserId) return null;
    if (watchingScreenUserId === selfUserId) return localScreenStream;
    return remotePeers.get(watchingScreenUserId)?.screenStream ?? null;
  }, [localScreenStream, remotePeers, selfUserId, watchingScreenUserId]);

  const handleTogglePin = (userId: string) => {
    setZoomedUserId(null);
    setPinnedUserId((prev) => (prev === userId ? null : userId));
  };

  const handleToggleZoom = (userId: string) => {
    setPinnedUserId(null);
    setZoomedUserId((prev) => (prev === userId ? null : userId));
  };

  const handleToggleStageFullscreen = async () => {
    const el = stageRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      onNotify('Trình duyệt không hỗ trợ toàn màn hình lúc này.', 'error');
    }
  };

  const renderTile = (p: RoomParticipantSummary, compact = false) => {
    const isLocal = p.user_id === selfUserId;
    const remote = isLocal ? null : remotePeers.get(p.user_id) ?? null;
    const isSharer = isLocal
      ? screenSharing
      : Boolean(remote?.flags.screenSharing || p.is_screen_sharing);

    return (
      <ParticipantTile
        key={p.user_id}
        userId={p.user_id}
        displayName={p.display_name}
        avatarUrl={p.avatar_url}
        isLocal={isLocal}
        isSpeaking={isLocal ? localSpeaking : Boolean(remote?.flags.speaking)}
        micEnabled={isLocal ? micEnabled : Boolean(remote?.flags.micEnabled)}
        deafened={isLocal ? deafened : Boolean(remote?.flags.deafened)}
        cameraEnabled={isLocal ? cameraEnabled : Boolean(remote?.flags.cameraEnabled)}
        screenSharing={isSharer}
        isWatchingThisScreen={watchingScreenUserId === p.user_id}
        cameraStream={isLocal ? localCameraStream : (remote?.cameraStream ?? null)}
        connectionStatus={p.connection_status}
        webrtcState={remote?.connectionState}
        iceState={remote?.iceConnectionState}
        hasTurn={hasTurn}
        isPinned={pinnedUserId === p.user_id}
        isZoomed={zoomedUserId === p.user_id}
        compact={compact}
        onTogglePin={handleTogglePin}
        onToggleZoom={handleToggleZoom}
        onWatchScreen={(uid) =>
          onWatchScreen(watchingScreenUserId === uid ? null : uid)
        }
        onReconnectPeer={onReconnectPeer}
        onNotify={onNotify}
      />
    );
  };

  // Determine active spotlight participant when NOT watching a screen share
  const spotlightUserId = zoomedUserId ?? pinnedUserId ?? (layoutMode === 'speaker' ? lastSpeakerId : null);
  const spotlightParticipant = spotlightUserId
    ? participants.find((p) => p.user_id === spotlightUserId) ?? participants[0] ?? null
    : null;
  const otherParticipants = spotlightParticipant
    ? participants.filter((p) => p.user_id !== spotlightParticipant.user_id)
    : [];

  return (
    <div
      ref={stageRef}
      className="relative flex min-h-0 flex-1 flex-col bg-[var(--bg-primary)] px-3 pb-24 pt-2.5 sm:px-5 sm:pb-28"
    >
      {/* Persistent room-level audio playback for all remote peers */}
      <RemoteAudioPlayer remotePeers={remotePeers} localDeafened={deafened} />

      {/* Gesture-safe Microphone permission banner (especially helpful on Mobile PWA) */}
      {!micEnabled &&
        !dismissedMicBanner &&
        (micPermissionState === 'prompt' || micPermissionState === 'denied') && (
          <div
            className={`mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
              micPermissionState === 'denied'
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                : 'border-[#F97316]/45 bg-[#F97316]/10 text-[var(--text-primary)]'
            }`}
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {micPermissionState === 'denied' ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              ) : (
                <Mic className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
              )}
              <div className="min-w-0 leading-relaxed">
                {micPermissionState === 'prompt' ? (
                  <span>
                    <strong>Cấp quyền Micro để nói chuyện:</strong> Bấm nút bên cạnh để mở hộp thoại
                    cho phép Micro ngay trong ứng dụng.
                  </span>
                ) : runningAsPwa ? (
                  <span>
                    <strong>App đang bị chặn Micro:</strong> Mở <strong>Chrome</strong> → vào{' '}
                    <span className="font-mono text-amber-300">with-vu-rc43.vercel.app</span> → bấm
                    biểu tượng cài đặt cạnh địa chỉ web → <strong>Quyền</strong> → bật{' '}
                    <strong>Micro</strong> (hoặc giữ icon App → Thông tin ứng dụng → Quyền).
                  </span>
                ) : (
                  <span>
                    <strong>Trình duyệt đang chặn Micro:</strong> Bấm biểu tượng ổ khóa / cài đặt
                    ngay bên trái thanh địa chỉ → chọn <strong>Quyền</strong> → bật{' '}
                    <strong>Micro</strong> rồi bấm Thử lại.
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={onRequestMicAccess}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-[#F97316] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#EA580C]"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>{micPermissionState === 'denied' ? 'Thử lại' : 'Cho phép Micro'}</span>
              </button>
              <button
                type="button"
                onClick={() => setDismissedMicBanner(true)}
                aria-label="Ẩn thông báo quyền micro"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-black/20 hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Top personal layout & screen-share selector bar (REQ-040, 043, 044, 056–062) */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setLayoutMode('grid');
              setPinnedUserId(null);
              setZoomedUserId(null);
            }}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors ${
              layoutMode === 'grid' && !pinnedUserId && !zoomedUserId && !watchedPresenter
                ? 'border-[#F97316] bg-[#F97316]/15 text-[#F97316]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>Lưới</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setLayoutMode('speaker');
              setPinnedUserId(null);
              setZoomedUserId(null);
              if (watchingScreenUserId) onWatchScreen(null);
            }}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors ${
              layoutMode === 'speaker' && !pinnedUserId && !zoomedUserId && !watchedPresenter
                ? 'border-[#F97316] bg-[#F97316]/15 text-[#F97316]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Người đang nói</span>
          </button>

          {(pinnedUserId || zoomedUserId) && !watchedPresenter && (
            <button
              type="button"
              onClick={() => {
                setPinnedUserId(null);
                setZoomedUserId(null);
              }}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-[#F97316]/40 bg-[#F97316]/10 px-2.5 text-xs font-medium text-[#F97316]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Bỏ ghim / phóng to</span>
            </button>
          )}
        </div>

        {/* Active screen shares switcher + silent AI memory pill + Fullscreen */}
        <div className="flex flex-wrap items-center gap-1.5">
          {aiMemoryEnabled && !captionsVisible && (
            <div className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[#F97316]/45 bg-[#F97316]/10 px-2.5 text-xs text-[#F97316]">
              <span
                className={`h-2 w-2 rounded-full ${
                  captionsStatus === 'listening'
                    ? 'animate-pulse bg-emerald-400'
                    : captionsStatus === 'sleeping'
                      ? 'bg-amber-400'
                      : 'bg-slate-400'
                }`}
              />
              <span className="font-semibold">
                {captionsStatus === 'sleeping'
                  ? 'AI ghi nhớ (nghỉ • 0đ)'
                  : 'AI đang ghi nhớ buổi gọi'}
              </span>
              {captionTranscriptCount > 0 && (
                <button
                  type="button"
                  onClick={onDownloadTranscript}
                  title={`Tải bản ghi (${captionTranscriptCount} câu)`}
                  className="inline-flex items-center gap-1 rounded-md bg-[#F97316]/20 px-1.5 py-0.5 text-[10px] font-semibold hover:bg-[#F97316] hover:text-white"
                >
                  <Download className="h-3 w-3" />
                  <span>{captionTranscriptCount}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onToggleAiMemory}
                title="Tắt AI ghi nhớ toàn buổi"
                className="ml-0.5 rounded px-1 text-[10px] hover:bg-[#F97316]/25"
              >
                Tắt
              </button>
            </div>
          )}
          {screenSharing && (
            <div
              title="Chế độ chất lượng màn hình bạn đang phát"
              className="inline-flex min-h-[36px] items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]"
            >
              <button
                type="button"
                onClick={() => onChangeScreenPreset('detail')}
                className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${
                  screenSharePreset === 'detail'
                    ? 'bg-[#F97316] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Sắc nét (Chữ)
              </button>
              <button
                type="button"
                onClick={() => onChangeScreenPreset('motion')}
                className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${
                  screenSharePreset === 'motion'
                    ? 'bg-[#F97316] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Mượt (60fps)
              </button>
            </div>
          )}
          {activeSharers.map((sharer) => {
            const isWatching = watchingScreenUserId === sharer.user_id;
            return (
              <button
                key={sharer.user_id}
                type="button"
                onClick={() => onWatchScreen(isWatching ? null : sharer.user_id)}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                  isWatching
                    ? 'border-[#F97316] bg-[#F97316] text-white'
                    : 'border-[#F97316]/50 bg-[#F97316]/10 text-[#F97316] hover:bg-[#F97316]/20'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                <span>
                  {isWatching
                    ? `Đang xem: ${sharer.display_name}`
                    : `Xem màn hình: ${sharer.display_name}`}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              void handleToggleStageFullscreen();
            }}
            title={stageFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình khu vực video'}
            aria-label={stageFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[#F97316]/60 hover:text-[var(--text-primary)]"
          >
            {stageFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mode 1: Watching Screen Share Large + Compact Camera Strip (REQ-060) */}
      {watchedPresenter ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <ScreenShareStage
            presenterName={watchedPresenter.display_name}
            isOwnScreen={watchedPresenter.user_id === selfUserId}
            stream={watchedScreenStream}
            screenSharePreset={screenSharePreset}
            onChangeScreenPreset={onChangeScreenPreset}
            onStopWatching={() => onWatchScreen(null)}
            onNotify={onNotify}
          />
          <div className="flex shrink-0 items-center gap-2.5 overflow-x-auto pb-1">
            {participants.map((p) => renderTile(p, true))}
          </div>
        </div>
      ) : spotlightParticipant && (pinnedUserId || zoomedUserId || layoutMode === 'speaker') ? (
        /* Mode 2: Pinned / Zoomed / Active Speaker Spotlight + Thumbnail Strip */
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
          <div className="flex w-full max-w-5xl flex-1 items-center justify-center">
            {renderTile(spotlightParticipant, false)}
          </div>
          {otherParticipants.length > 0 && (
            <div className="flex w-full shrink-0 items-center justify-start gap-2.5 overflow-x-auto pb-1 sm:justify-center">
              {otherParticipants.map((p) => renderTile(p, true))}
            </div>
          )}
        </div>
      ) : (
        /* Mode 3: Default Adaptive 1-6 Grid (REQ-056, REQ-061) */
        <div className="flex flex-1 items-center justify-center overflow-y-auto">
          <div className={`grid w-full gap-3 sm:gap-4 ${getGridClass(participants.length)}`}>
            {participants.map((p) => renderTile(p, false))}
          </div>
        </div>
      )}
      {/* Live Captions floating subtitle overlay (shown ONLY when CC overlay is toggled on) */}
      <LiveCaptionsOverlay
        enabled={captionsVisible}
        language={captionsLanguage}
        engine={captionsEngine}
        status={captionsStatus}
        lines={captionLines}
        transcriptCount={captionTranscriptCount}
        onChangeLanguage={onChangeCaptionsLanguage}
        onDownloadTranscript={onDownloadTranscript}
        onClose={onCloseCaptions}
      />
    </div>
  );
}
