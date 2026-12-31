'use client';

import { useState } from 'react';
import {
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  Video,
  VideoOff,
  MonitorUp,
  MonitorOff,
  Captions,
  Sparkles,
  PhoneOff,
  Loader2,
  SignalHigh,
  SignalMedium,
  SignalLow,
} from 'lucide-react';
import type { ConnectionQualitySnapshot } from '@/lib/webrtc/stats-monitor';

interface ControlBarProps {
  micEnabled: boolean;
  deafened: boolean;
  cameraEnabled: boolean;
  cameraBusy: boolean;
  screenSharing: boolean;
  screenBusy: boolean;
  captionsVisible: boolean;
  aiMemoryEnabled: boolean;
  leaving: boolean;
  connectionQuality: ConnectionQualitySnapshot;
  onToggleMic: () => void;
  onToggleDeafen: () => void;
  onToggleCamera: () => void;
  onToggleScreenShare: () => void;
  onToggleCaptions: () => void;
  onToggleAiMemory: () => void;
  onLeave: () => void;
}

export function ControlBar({
  micEnabled,
  deafened,
  cameraEnabled,
  cameraBusy,
  screenSharing,
  screenBusy,
  captionsVisible,
  aiMemoryEnabled,
  leaving,
  connectionQuality,
  onToggleMic,
  onToggleDeafen,
  onToggleCamera,
  onToggleScreenShare,
  onToggleCaptions,
  onToggleAiMemory,
  onLeave,
}: ControlBarProps) {
  const [showStatsPopover, setShowStatsPopover] = useState(false);

  const qualityMeta =
    connectionQuality.level === 'poor'
      ? { label: 'Kết nối yếu', color: 'text-red-400', Icon: SignalLow }
      : connectionQuality.level === 'fair'
        ? { label: 'Trung bình', color: 'text-amber-400', Icon: SignalMedium }
        : { label: 'Kết nối tốt', color: 'text-emerald-400', Icon: SignalHigh };

  const QualityIcon = qualityMeta.Icon;
  const routeLabel =
    connectionQuality.routeType === 'direct'
      ? `P2P trực tiếp (${connectionQuality.protocol.toUpperCase()})`
      : connectionQuality.routeType === 'relay'
        ? `Trạm TURN (${connectionQuality.protocol.toUpperCase()})`
        : 'Đang đo đường truyền';
  const qualityTitle =
    connectionQuality.peerCount === 0
      ? 'Đang chờ thành viên khác tham gia phòng'
      : `${qualityMeta.label} • ${routeLabel} • RTT: ${connectionQuality.rttMs ?? '--'} ms • Mất gói: ${connectionQuality.packetLossPct ?? 0}%`;

  return (
    <div
      style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
      className="fixed bottom-3 left-1/2 z-20 flex max-w-[96vw] -translate-x-1/2 items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 pt-2 shadow-2xl backdrop-blur-md sm:bottom-4 sm:gap-2.5 sm:px-4 sm:py-2.5"
    >
      {/* Clickable connection quality indicator (shows live P2P/TURN, UDP/TCP & relay host on tap) */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setShowStatsPopover((prev) => !prev)}
          title={qualityTitle}
          aria-label="Xem thông số đường truyền cuộc gọi"
          className="flex h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 text-xs font-medium transition-colors hover:border-[#F97316]"
        >
          <QualityIcon className={`h-4 w-4 ${qualityMeta.color}`} />
          <span className="hidden text-[var(--text-secondary)] sm:inline">
            {connectionQuality.peerCount === 0
              ? 'Sẵn sàng'
              : connectionQuality.rttMs !== null
                ? `${connectionQuality.rttMs}ms`
                : qualityMeta.label}
          </span>
        </button>

        {showStatsPopover && (
          <div className="absolute bottom-full left-0 mb-2 w-64 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs shadow-2xl">
            <div className="mb-1.5 flex items-center justify-between border-b border-[var(--border-subtle)] pb-1.5">
              <span className="font-semibold text-[var(--text-primary)]">
                Thông số đường truyền
              </span>
              <span className={`font-semibold ${qualityMeta.color}`}>{qualityMeta.label}</span>
            </div>
            {connectionQuality.peerCount === 0 ? (
              <p className="text-[var(--text-secondary)]">
                Chưa có người khác trong phòng để đo ping.
              </p>
            ) : (
              <div className="space-y-1 text-[var(--text-secondary)]">
                <div className="flex justify-between gap-2">
                  <span>Độ trễ (Ping):</span>
                  <strong className="font-mono text-[var(--text-primary)]">
                    {connectionQuality.rttMs !== null ? `${connectionQuality.rttMs} ms` : '--'}
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Tuyến kết nối:</span>
                  <strong className="text-[var(--text-primary)]">{routeLabel}</strong>
                </div>
                {connectionQuality.relayHost && (
                  <div className="flex justify-between gap-2">
                    <span>Trạm trung chuyển:</span>
                    <strong className="truncate font-mono text-[11px] text-[#F97316]">
                      {connectionQuality.relayHost}
                    </strong>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span>Mất gói tin:</span>
                  <strong className="font-mono text-[var(--text-primary)]">
                    {connectionQuality.packetLossPct ?? 0}%
                  </strong>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mic toggle (REQ-030) */}
      <button
        type="button"
        onClick={onToggleMic}
        title={micEnabled ? 'Tắt micro' : 'Bật micro'}
        aria-label={micEnabled ? 'Tắt micro' : 'Bật micro'}
        className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-all duration-150 ${
          micEnabled
            ? 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]'
            : 'border-red-500/40 bg-red-500/15 text-red-400 hover:bg-red-500/25'
        }`}
      >
        {micEnabled ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
      </button>

      {/* Deafen toggle (REQ-031, REQ-121) */}
      <button
        type="button"
        onClick={onToggleDeafen}
        title={deafened ? 'Bật nghe lại (giữ micro tắt)' : 'Tắt nghe & tắt micro (Deafen)'}
        aria-label={deafened ? 'Bật nghe lại' : 'Tắt nghe'}
        className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-all duration-150 ${
          deafened
            ? 'border-red-500/40 bg-red-500/15 text-red-400 hover:bg-red-500/25'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]'
        }`}
      >
        {deafened ? <HeadphoneOff className="h-5 w-5" /> : <Headphones className="h-5 w-5" />}
      </button>

      {/* Camera toggle 720p@30fps (REQ-032, REQ-050, REQ-054) */}
      <button
        type="button"
        onClick={onToggleCamera}
        disabled={cameraBusy}
        title={cameraEnabled ? 'Tắt camera' : 'Bật camera (720p)'}
        aria-label={cameraEnabled ? 'Tắt camera' : 'Bật camera'}
        className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-all duration-150 disabled:opacity-60 ${
          cameraEnabled
            ? 'border-[#F97316] bg-[#F97316] text-white hover:bg-[#EA580C]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]'
        }`}
      >
        {cameraBusy ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : cameraEnabled ? (
          <Video className="h-5 w-5" />
        ) : (
          <VideoOff className="h-5 w-5" />
        )}
      </button>

      {/* Screen share toggle 720p@60fps On-Demand (REQ-033, 043, 045, 054) */}
      <button
        type="button"
        onClick={onToggleScreenShare}
        disabled={screenBusy}
        title={screenSharing ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình (720p 60fps)'}
        aria-label={screenSharing ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình'}
        className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-all duration-150 disabled:opacity-60 ${
          screenSharing
            ? 'border-[#F97316] bg-[#F97316] text-white hover:bg-[#EA580C]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]'
        }`}
      >
        {screenBusy ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : screenSharing ? (
          <MonitorOff className="h-5 w-5" />
        ) : (
          <MonitorUp className="h-5 w-5" />
        )}
      </button>

      {/* Full-Session Background AI Memory toggle (Solution 2 — runs silently without subtitle bar) */}
      <button
        type="button"
        onClick={onToggleAiMemory}
        title={
          aiMemoryEnabled
            ? 'Đang bật AI ghi nhớ toàn buổi gọi (bấm để tắt)'
            : 'Bật AI ghi nhớ toàn buổi gọi (chạy ngầm không hiện phụ đề)'
        }
        aria-label={aiMemoryEnabled ? 'Tắt AI ghi nhớ toàn buổi' : 'Bật AI ghi nhớ toàn buổi'}
        className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-all duration-150 ${
          aiMemoryEnabled
            ? 'border-[#F97316] bg-[#F97316] text-white hover:bg-[#EA580C]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]'
        }`}
      >
        <Sparkles className="h-5 w-5" />
      </button>

      {/* Live Captions display toggle (CC overlay) */}
      <button
        type="button"
        onClick={onToggleCaptions}
        title={captionsVisible ? 'Ẩn thanh phụ đề trực tiếp (CC)' : 'Hiện thanh phụ đề trực tiếp (CC)'}
        aria-label={captionsVisible ? 'Ẩn phụ đề trực tiếp' : 'Hiện phụ đề trực tiếp'}
        className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-all duration-150 ${
          captionsVisible
            ? 'border-[#F97316] bg-[#F97316] text-white hover:bg-[#EA580C]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]'
        }`}
      >
        <Captions className="h-5 w-5" />
      </button>

      <div className="mx-0.5 h-7 w-px bg-[var(--border-subtle)]" />

      {/* Leave call button (REQ-034) */}
      <button
        type="button"
        onClick={onLeave}
        disabled={leaving}
        title="Rời cuộc gọi"
        aria-label="Rời cuộc gọi"
        className="inline-flex h-11 items-center gap-2 rounded-xl bg-red-600 px-3.5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-red-500 disabled:opacity-60 sm:px-4"
      >
        {leaving ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <PhoneOff className="h-4 w-4" />
        )}
        <span className="hidden sm:inline">Rời cuộc gọi</span>
      </button>
    </div>
  );
}
