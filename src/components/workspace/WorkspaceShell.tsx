'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Video,
  Volume2,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Users,
  MessageSquare,
  Shield,
  LogOut,
  Settings,
  X,
  Loader2,
  Monitor,
  Plus,
  Copy,
  Check,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { InstallAppButton } from '@/components/pwa/InstallAppButton';
import { ProfileModal } from '@/components/profile/ProfileModal';
import { MemberList } from '@/components/workspace/MemberList';
import { AdminModal } from '@/components/admin/AdminModal';
import { CallStage } from '@/components/call/CallStage';
import { ControlBar } from '@/components/call/ControlBar';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { CreateTempRoomModal } from '@/components/rooms/CreateTempRoomModal';
import { SecretCodeModal } from '@/components/rooms/SecretCodeModal';
import { useWorkspaceRealtime } from '@/hooks/useWorkspaceRealtime';
import { useRoomCall } from '@/hooks/useRoomCall';
import { useRoomChat } from '@/hooks/useRoomChat';
import { useLiveCaptions } from '@/hooks/useLiveCaptions';
import { useRollingAudioBuffer } from '@/hooks/useRollingAudioBuffer';
import { soundEffects } from '@/lib/sound/sound-effects';
import { createClient } from '@/lib/supabase/client';
import type {
  ApprovedMemberSummary,
  RoomWithParticipants,
  UserProfile,
} from '@/types/database';

interface WorkspaceShellProps {
  initialProfile: UserProfile;
  initialRooms: RoomWithParticipants[];
  initialCurrentRoomId: string | null;
  initialMembers: ApprovedMemberSummary[];
}

interface ToastState {
  message: string;
  tone: 'info' | 'error';
}

export function WorkspaceShell({
  initialProfile,
  initialRooms,
  initialCurrentRoomId,
  initialMembers,
}: WorkspaceShellProps) {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile>(initialProfile);
  const [rooms, setRooms] = useState<RoomWithParticipants[]>(initialRooms);
  const [currentRoomId, setCurrentRoomId] = useState<string | null>(initialCurrentRoomId);
  const [members, setMembers] = useState<ApprovedMemberSummary[]>(initialMembers);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // Start closed on mobile so main video/stage is immediately visible; users toggle via top bar
  const [rightPanel, setRightPanel] = useState<'members' | 'chat' | null>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [createTempModalOpen, setCreateTempModalOpen] = useState(false);
  const [secretTargetRoom, setSecretTargetRoom] = useState<RoomWithParticipants | null>(null);

  const [activeTempSecret, setActiveTempSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [joiningRoomId, setJoiningRoomId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const isAdmin = profile.role === 'admin';
  const activeRoom = rooms.find((r) => r.id === currentRoomId) ?? null;

  const activeParticipantIds = useMemo(
    () => (activeRoom ? activeRoom.participants.map((p) => p.user_id) : []),
    [activeRoom]
  );

  const showToast = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setToast({ message, tone });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4000);
  }, []);

  const refreshRooms = useCallback(async () => {
    try {
      const res = await fetch('/api/rooms', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setRooms(data.rooms ?? []);
        setCurrentRoomId(data.currentRoomId ?? null);
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  const refreshMembers = useCallback(async () => {
    try {
      const res = await fetch('/api/members', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setMembers(data.members ?? []);
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  // Load decrypted secret code for Admin when inside a temporary room (REQ-134)
  useEffect(() => {
    if (!isAdmin || !activeRoom?.is_temporary) {
      setActiveTempSecret(null);
      return;
    }

    let cancelled = false;
    void fetch(`/api/admin/rooms/${activeRoom.id}/secret`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.secretCode) {
          setActiveTempSecret(data.secretCode);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeRoom?.id, activeRoom?.is_temporary, isAdmin]);

  const handleForceKick = useCallback(
    (reason: string) => {
      setCurrentRoomId(null);
      setActiveTempSecret(null);
      soundEffects.playLeaveRoom(false);
      showToast(reason, 'error');
      void refreshRooms();
      void refreshMembers();
    },
    [refreshMembers, refreshRooms, showToast]
  );

  const handleForceLogout = useCallback(
    async (reason: string) => {
      showToast(reason, 'error');
      const supabase = createClient();
      await supabase.auth.signOut();
      router.push('/waiting');
      router.refresh();
    },
    [router, showToast]
  );

  const handleRemoteProfileUpdated = useCallback(
    (payload: { userId: string; display_name: string; avatar_url: string | null }) => {
      setRooms((current) =>
        current.map((r) => ({
          ...r,
          participants: r.participants.map((p) =>
            p.user_id === payload.userId
              ? { ...p, display_name: payload.display_name, avatar_url: payload.avatar_url }
              : p
          ),
        }))
      );
      setMembers((current) =>
        current.map((m) =>
          m.id === payload.userId
            ? { ...m, display_name: payload.display_name, avatar_url: payload.avatar_url }
            : m
        )
      );
    },
    []
  );

  const { onlineUserIds, broadcastProfileUpdate, broadcastRoomsChanged } = useWorkspaceRealtime({
    currentUserId: profile.id,
    currentRoomId,
    onRoomsChanged: () => {
      void refreshRooms();
    },
    onMembersChanged: () => {
      void refreshMembers();
    },
    onRemoteProfileUpdated: handleRemoteProfileUpdated,
    onForceKick: handleForceKick,
    onForceLogout: (reason) => {
      void handleForceLogout(reason);
    },
  });

  // Live WebRTC P2P Mesh call + On-Demand 720p60 Screen Share engine (Sprint 3 & 4)
  const call = useRoomCall({
    roomId: currentRoomId,
    selfUserId: profile.id,
    participantIds: activeParticipantIds,
    onNotify: showToast,
  });

  // Live ephemeral chat + unread count + sound alerts (Sprint 5 & AI-3 @AI)
  const chat = useRoomChat({
    roomId: currentRoomId,
    selfUserId: profile.id,
    chatOpen: rightPanel === 'chat',
    deafened: call.deafened,
  });

  // Solution 2: Background Full-Session AI Memory + CC overlay (Deepgram Nova-3 + Web Speech fallback)
  const captions = useLiveCaptions({
    roomId: currentRoomId,
    roomName: activeRoom?.name ?? null,
    selfUserId: profile.id,
    selfDisplayName: profile.display_name,
    micEnabled: call.micEnabled,
    deafened: call.deafened,
    localAudioTrack: call.localAudioTrack,
    onNotify: showToast,
  });

  // Solution 1 (Default): Local RAM rolling buffer of last 3–4 min call audio (0 VND, 0 Deepgram)
  const rollingAudio = useRollingAudioBuffer({
    roomId: currentRoomId,
    localAudioTrack: call.localAudioTrack,
    remotePeers: call.remotePeers,
  });

  const handleJoinRoom = async (room: RoomWithParticipants) => {
    if (joiningRoomId || room.id === currentRoomId) return;

    soundEffects.unlock();

    if (room.participant_count >= room.max_participants) {
      showToast(
        `Phòng "${room.name}" đã đầy (${room.max_participants}/${room.max_participants}).`,
        'error'
      );
      return;
    }

    // CR-01 (REQ-137): Members must enter the secret code every time they join a temporary room
    if (room.is_temporary && !isAdmin) {
      setSecretTargetRoom(room);
      return;
    }

    // Optimistic UI update so clicking a room feels instant (<16ms)
    const prevRooms = rooms;
    const prevRoomId = currentRoomId;
    setJoiningRoomId(room.id);
    setMobileMenuOpen(false);
    setCurrentRoomId(room.id);
    setRooms((current) =>
      current.map((r) => {
        const withoutMe = r.participants.filter((p) => p.user_id !== profile.id);
        const removed = withoutMe.length !== r.participants.length;
        if (r.id === room.id) {
          const nextParticipants = [
            ...withoutMe,
            {
              user_id: profile.id,
              display_name: profile.display_name,
              avatar_url: profile.avatar_url,
              role: profile.role,
              connection_status: 'connected' as const,
              is_screen_sharing: false,
              joined_at: new Date().toISOString(),
            },
          ];
          return {
            ...r,
            participants: nextParticipants,
            participant_count: nextParticipants.length,
          };
        }
        return removed
          ? {
              ...r,
              participants: withoutMe,
              participant_count: Math.max(0, r.participant_count - 1),
            }
          : r;
      })
    );

    try {
      const res = await fetch(`/api/rooms/${room.id}/join`, { method: 'POST' });
      const data = await res.json();

      if (!res.ok) {
        // Roll back optimistic state on rejection (e.g. 409 Room Full race)
        setRooms(prevRooms);
        setCurrentRoomId(prevRoomId);
        showToast(data.error || 'Không thể tham gia phòng lúc này.', 'error');
        return;
      }

      setRooms(data.rooms ?? []);
      setCurrentRoomId(data.joined_room_id ?? room.id);
      broadcastRoomsChanged();
      void refreshMembers();
    } catch {
      setRooms(prevRooms);
      setCurrentRoomId(prevRoomId);
      showToast('Không thể kết nối máy chủ để vào phòng.', 'error');
    } finally {
      setJoiningRoomId(null);
    }
  };

  const handleLeaveRoom = async () => {
    if (!currentRoomId || leaving) return;
    const leavingRoomId = currentRoomId;

    // Optimistic leave: instantly disconnect UI & local devices for snappy feel
    setLeaving(true);
    soundEffects.playLeaveRoom(call.deafened);
    setCurrentRoomId(null);
    setActiveTempSecret(null);
    setRooms((current) =>
      current
        .map((r) => {
          if (r.id !== leavingRoomId) return r;
          const nextParticipants = r.participants.filter((p) => p.user_id !== profile.id);
          return {
            ...r,
            participants: nextParticipants,
            participant_count: Math.max(0, r.participant_count - 1),
          };
        })
        .filter((r) => !(r.id === leavingRoomId && r.is_temporary && r.participant_count === 0))
    );

    try {
      const res = await fetch(`/api/rooms/${leavingRoomId}/leave`, { method: 'POST' });
      const data = await res.json();
      if (res.ok && Array.isArray(data.rooms)) {
        setRooms(data.rooms);
        broadcastRoomsChanged();
        void refreshMembers();
      }
    } finally {
      setLeaving(false);
    }
  };

  const handleCopyActiveSecret = async () => {
    if (!activeTempSecret) return;
    try {
      await navigator.clipboard.writeText(activeTempSecret);
      setCopiedSecret(true);
      showToast(`Đã sao chép mã bí mật: ${activeTempSecret}`);
      setTimeout(() => setCopiedSecret(false), 1800);
    } catch {
      showToast('Không thể sao chép mã bí mật.', 'error');
    }
  };

  const handleSignOut = async () => {
    if (currentRoomId) {
      await fetch(`/api/rooms/${currentRoomId}/leave`, { method: 'POST' }).catch(() => {});
    }
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[var(--bg-surface)]">
      {/* Brand header */}
      <div className="flex h-16 items-center justify-between border-b border-[var(--border-subtle)] px-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#F97316] text-white">
            <Video className="h-5 w-5" />
          </div>
          <span className="text-base font-bold tracking-tight text-[var(--text-primary)]">
            With Vu
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setSidebarOpen(false);
            setMobileMenuOpen(false);
          }}
          title="Thu gọn danh sách phòng"
          aria-label="Thu gọn danh sách phòng"
          className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <PanelLeftClose className="hidden h-5 w-5 lg:block" />
          <X className="h-5 w-5 lg:hidden" />
        </button>
      </div>

      {/* Room list with nested participants */}
      <div className="flex-1 overflow-y-auto px-3 py-4">
        <div className="mb-2 flex items-center justify-between px-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Phòng thoại
          </span>
          <span className="text-xs text-[var(--text-secondary)]">{rooms.length} phòng</span>
        </div>

        <div className="space-y-1.5">
          {rooms.map((room) => {
            const isActive = room.id === currentRoomId;
            const isFull = room.participant_count >= room.max_participants;
            const isJoining = joiningRoomId === room.id;

            return (
              <div key={room.id} className="rounded-xl">
                <button
                  type="button"
                  onClick={() => handleJoinRoom(room)}
                  disabled={isJoining}
                  className={`group flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left transition-colors duration-150 ${
                    isActive
                      ? 'bg-[#F97316]/15 text-[#F97316] ring-1 ring-[#F97316]/40'
                      : 'hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {isJoining ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#F97316]" />
                    ) : room.is_temporary ? (
                      <Lock className="h-4 w-4 shrink-0 text-[#F97316]" />
                    ) : (
                      <Volume2
                        className={`h-4 w-4 shrink-0 ${
                          isActive
                            ? 'text-[#F97316]'
                            : 'text-[var(--text-secondary)] group-hover:text-[#F97316]'
                        }`}
                      />
                    )}
                    <span
                      className={`truncate text-sm font-medium ${
                        isActive ? 'text-[#F97316]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {room.name}
                    </span>
                  </div>

                  <span
                    className={`ml-2 shrink-0 rounded-md px-2 py-0.5 text-xs font-medium ${
                      isFull
                        ? 'bg-red-500/15 text-red-400'
                        : isActive
                          ? 'bg-[#F97316]/20 text-[#F97316]'
                          : 'bg-[var(--bg-primary)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {room.participant_count}/{room.max_participants}
                  </span>
                </button>

                {room.participants.length > 0 && (
                  <div className="mt-1 space-y-1 pl-6 pr-2">
                    {room.participants.map((p) => {
                      const isSpeakingInSidebar =
                        isActive &&
                        (p.user_id === profile.id
                          ? call.localSpeaking
                          : Boolean(call.remotePeers.get(p.user_id)?.flags.speaking));

                      return (
                        <div
                          key={p.user_id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)]"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <Avatar
                              src={p.avatar_url}
                              name={p.display_name}
                              size="sm"
                              speaking={isSpeakingInSidebar}
                              className="h-6 w-6 text-[10px]"
                            />
                            <span className="truncate text-[var(--text-primary)]">
                              {p.display_name}
                            </span>
                          </div>
                          {p.is_screen_sharing && (
                            <span title="Đang phát màn hình">
                              <Monitor className="h-3.5 w-3.5 shrink-0 text-[#F97316]" />
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {room.participants_hidden && room.participant_count > 0 && (
                  <p className="mt-1 pl-9 text-[11px] italic text-[var(--text-secondary)]">
                    Phòng riêng tư • Bấm để nhập mã
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {/* Admin controls: Create Temporary Room (CR-01) & Management (REQ-017) */}
        {isAdmin && (
          <div className="mt-6 space-y-2 border-t border-[var(--border-subtle)] pt-4">
            <button
              type="button"
              onClick={() => {
                soundEffects.unlock();
                setCreateTempModalOpen(true);
                setMobileMenuOpen(false);
              }}
              className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl bg-[#F97316] px-3 text-sm font-semibold text-white transition-colors hover:bg-[#EA580C]"
            >
              <Plus className="h-4 w-4" />
              <span>Tạo phòng tạm thời</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setAdminModalOpen(true);
                setMobileMenuOpen(false);
              }}
              className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl border border-[#F97316]/35 bg-[#F97316]/10 px-3 text-sm font-semibold text-[#F97316] transition-colors hover:bg-[#F97316]/20"
            >
              <Shield className="h-4 w-4" />
              <span>Quản lý</span>
            </button>
          </div>
        )}
      </div>

      {/* User profile bar at bottom */}
      <div className="border-t border-[var(--border-subtle)] p-3">
        <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-primary)] p-2">
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1 text-left transition-colors hover:bg-[var(--bg-elevated)]"
          >
            <Avatar
              src={profile.avatar_url}
              name={profile.display_name}
              size="sm"
              speaking={call.localSpeaking}
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                {profile.display_name}
              </p>
              <p className="truncate text-xs text-emerald-500">
                {activeRoom
                  ? `Đang gọi • ${activeRoom.name}`
                  : isAdmin
                    ? 'Quản trị viên • Trực tuyến'
                    : 'Trực tuyến'}
              </p>
            </div>
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setProfileModalOpen(true)}
              title="Cài đặt hồ sơ"
              aria-label="Cài đặt hồ sơ"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              title="Đăng xuất"
              aria-label="Đăng xuất"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-red-500/15 hover:text-red-400"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-[100dvh] w-screen overflow-hidden bg-[var(--bg-primary)]">
      {/* Toast banner */}
      {toast && (
        <div
          role="status"
          className={`fixed left-1/2 top-4 z-50 -translate-x-1/2 rounded-xl border px-4 py-2.5 text-sm font-medium shadow-xl backdrop-blur-md transition-all ${
            toast.tone === 'error'
              ? 'border-red-500/40 bg-red-950/90 text-red-200'
              : 'border-[#F97316]/40 bg-[var(--bg-surface)]/95 text-[var(--text-primary)]'
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Desktop collapsible sidebar */}
      <aside
        className={`hidden shrink-0 border-r border-[var(--border-subtle)] transition-all duration-200 lg:block ${
          sidebarOpen ? 'w-[260px]' : 'w-0 overflow-hidden border-r-0'
        }`}
      >
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="w-[280px] max-w-[85vw] border-r border-[var(--border-subtle)] shadow-2xl">
            {sidebarContent}
          </div>
          <div
            className="flex-1 bg-black/60 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main center stage (Video area priority - REQ-099, 104) */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4">
          <div className="flex min-w-0 items-center gap-2">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                title="Mở danh sách phòng"
                aria-label="Mở danh sách phòng"
                className="hidden min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] transition-colors hover:border-[#F97316]/60 lg:inline-flex"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Mở danh sách phòng"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] lg:hidden"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-2">
              {activeRoom?.is_temporary && <Lock className="h-4 w-4 shrink-0 text-[#F97316]" />}
              <h1 className="truncate text-sm font-semibold text-[var(--text-primary)] sm:text-base">
                {activeRoom ? activeRoom.name : 'Không gian chung'}
              </h1>
              {activeRoom && (
                <span className="shrink-0 rounded-md bg-[#F97316]/15 px-2 py-0.5 text-xs font-medium text-[#F97316]">
                  {activeRoom.participant_count}/{activeRoom.max_participants}
                </span>
              )}
            </div>

            {/* Admin-only quick copy secret code pill when inside a temporary room (REQ-134) */}
            {isAdmin && activeRoom?.is_temporary && activeTempSecret && (
              <button
                type="button"
                onClick={() => {
                  void handleCopyActiveSecret();
                }}
                title="Bấm để sao chép mã bí mật gửi cho bạn bè"
                className="ml-1 inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl border border-[#F97316]/45 bg-[#F97316]/10 px-2.5 text-xs font-semibold text-[#F97316] transition-colors hover:bg-[#F97316]/20"
              >
                <span className="hidden sm:inline">Mã:</span>
                <span className="font-mono tracking-wider">{activeTempSecret}</span>
                {copiedSecret ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <InstallAppButton onInstalled={showToast} />
            <ThemeToggle compact />
            <button
              type="button"
              onClick={() => setRightPanel(rightPanel === 'members' ? null : 'members')}
              title="Danh sách thành viên"
              aria-label="Danh sách thành viên"
              className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border transition-colors ${
                rightPanel === 'members'
                  ? 'border-[#F97316] bg-[#F97316]/15 text-[#F97316]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[#F97316]/60'
              }`}
            >
              <Users className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setRightPanel(rightPanel === 'chat' ? null : 'chat')}
              title="Khung trò chuyện"
              aria-label="Khung trò chuyện"
              className={`relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border transition-colors ${
                rightPanel === 'chat'
                  ? 'border-[#F97316] bg-[#F97316]/15 text-[#F97316]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[#F97316]/60'
              }`}
            >
              <MessageSquare className="h-4 w-4" />
              {chat.unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#F97316] px-1 text-[10px] font-bold text-white shadow">
                  {chat.unreadCount > 99 ? '99+' : chat.unreadCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Center stage content */}
        {activeRoom ? (
          <>
            <CallStage
              selfUserId={profile.id}
              participants={activeRoom.participants}
              micEnabled={call.micEnabled}
              deafened={call.deafened}
              cameraEnabled={call.cameraEnabled}
              screenSharing={call.screenSharing}
              localSpeaking={call.localSpeaking}
              localCameraStream={call.localCameraStream}
              localScreenStream={call.localScreenStream}
              watchingScreenUserId={call.watchingScreenUserId}
              remotePeers={call.remotePeers}
              hasTurn={call.hasTurn}
              micPermissionState={call.micPermissionState}
              onRequestMicAccess={() => {
                void call.toggleMic();
              }}
              screenSharePreset={call.screenSharePreset}
              onChangeScreenPreset={(preset) => {
                void call.setScreenSharePreset(preset);
              }}
              captionsVisible={captions.captionsVisible}
              aiMemoryEnabled={captions.aiMemoryEnabled}
              captionsLanguage={captions.language}
              captionsEngine={captions.engine}
              captionsStatus={captions.status}
              captionLines={captions.activeLines}
              captionTranscriptCount={captions.transcriptCount}
              onChangeCaptionsLanguage={captions.setLanguage}
              onDownloadTranscript={captions.downloadTranscript}
              onCloseCaptions={captions.toggleCaptions}
              onToggleAiMemory={captions.toggleAiMemory}
              onWatchScreen={call.watchScreen}
              onReconnectPeer={call.reconnectPeer}
              onNotify={showToast}
            />

            <ControlBar
              micEnabled={call.micEnabled}
              deafened={call.deafened}
              cameraEnabled={call.cameraEnabled}
              cameraBusy={call.cameraBusy}
              screenSharing={call.screenSharing}
              screenBusy={call.screenBusy}
              captionsVisible={captions.captionsVisible}
              aiMemoryEnabled={captions.aiMemoryEnabled}
              leaving={leaving}
              connectionQuality={call.connectionQuality}
              onToggleMic={() => {
                void call.toggleMic();
              }}
              onToggleDeafen={call.toggleDeafen}
              onToggleCamera={() => {
                void call.toggleCamera();
              }}
              onToggleScreenShare={() => {
                void call.toggleScreenShare();
              }}
              onToggleCaptions={captions.toggleCaptions}
              onToggleAiMemory={captions.toggleAiMemory}
              onLeave={() => {
                void handleLeaveRoom();
              }}
            />
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#F97316]/15 text-[#F97316]">
              <Video className="h-8 w-8" />
            </div>
            <h2 className="text-xl font-semibold text-[var(--text-primary)]">
              Chọn một phòng để bắt đầu gọi
            </h2>
            <p className="mt-2 max-w-md text-sm text-[var(--text-secondary)]">
              Khi vừa vào phòng, camera sẽ tắt sẵn và micro tự bật nếu đã cấp quyền. Bấm phòng khác
              để chuyển ngay (tối đa 6 người/phòng).
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              {rooms.slice(0, 3).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => handleJoinRoom(r)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[#F97316] hover:text-[#F97316]"
                >
                  {r.is_temporary ? (
                    <Lock className="h-4 w-4 text-[#F97316]" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-[#F97316]" />
                  )}
                  <span>{r.name}</span>
                  <span className="text-xs text-[var(--text-secondary)]">
                    ({r.participant_count}/{r.max_participants})
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* Right collapsible panel (Members / Ephemeral Chat) */}
      {rightPanel && (
        <aside className="fixed inset-y-0 right-0 z-30 flex w-full max-w-[340px] flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl lg:static lg:shadow-none">
          <div className="flex h-16 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              {rightPanel === 'members'
                ? `Thành viên (${members.length})`
                : 'Trò chuyện trong phòng'}
            </span>
            <button
              type="button"
              onClick={() => setRightPanel(null)}
              aria-label="Đóng bảng"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {rightPanel === 'members' ? (
            <MemberList members={members} onlineUserIds={onlineUserIds} />
          ) : activeRoom ? (
            <ChatPanel
              roomId={activeRoom.id}
              roomName={activeRoom.name}
              selfUserId={profile.id}
              selfDisplayName={profile.display_name}
              selfAvatarUrl={profile.avatar_url}
              participants={activeRoom.participants}
              messages={chat.messages}
              spokenTranscript={captions.combinedTranscript}
              aiMemoryEnabled={captions.aiMemoryEnabled}
              rollingAudioReady={rollingAudio.ready}
              rollingAudioSeconds={rollingAudio.bufferedSeconds}
              onCaptureRecentAudio={rollingAudio.captureRecentAudioClips}
              loading={chat.loading}
              aiThinkingBy={chat.aiThinkingBy}
              onAiThinkingChange={chat.setAiThinkingBy}
              onMessagesChange={chat.setMessages}
              onBroadcastDelta={chat.broadcastChatDelta}
              onRefresh={chat.refreshMessages}
              onNotify={showToast}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-[var(--text-secondary)]">
              Vào một phòng thoại để bắt đầu trò chuyện tạm thời.
            </div>
          )}
        </aside>
      )}

      <ProfileModal
        profile={profile}
        open={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        onUpdated={(next) => {
          // Immediately sync avatar & display_name across ALL local UI views in 0ms
          setProfile(next);
          setRooms((current) =>
            current.map((r) => ({
              ...r,
              participants: r.participants.map((p) =>
                p.user_id === next.id
                  ? { ...p, display_name: next.display_name, avatar_url: next.avatar_url }
                  : p
              ),
            }))
          );
          setMembers((current) =>
            current.map((m) =>
              m.id === next.id
                ? { ...m, display_name: next.display_name, avatar_url: next.avatar_url }
                : m
            )
          );
          // Push directly over open WebSocket so ALL other peers see the new avatar in <80ms!
          chat.setMessages((prev) =>
            prev.map((msg) =>
              msg.sender_id === next.id
                ? { ...msg, sender_name: next.display_name, sender_avatar_url: next.avatar_url }
                : msg
            )
          );
          broadcastProfileUpdate({
            userId: next.id,
            display_name: next.display_name,
            avatar_url: next.avatar_url,
          });
          showToast('Đã cập nhật hồ sơ cá nhân.');
        }}
      />

      {isAdmin && (
        <>
          <AdminModal
            open={adminModalOpen}
            onClose={() => setAdminModalOpen(false)}
            onNotify={showToast}
            onRoomsMutated={() => {
              void refreshRooms();
              void refreshMembers();
            }}
          />

          <CreateTempRoomModal
            open={createTempModalOpen}
            onClose={() => setCreateTempModalOpen(false)}
            onCreated={({ roomId, roomName, secretCode, rooms: nextRooms }) => {
              setRooms(nextRooms);
              setCurrentRoomId(roomId);
              setActiveTempSecret(secretCode);
              showToast(`Đã tạo phòng "${roomName}" • Mã bí mật: ${secretCode}`);
              void refreshMembers();
            }}
          />
        </>
      )}

      <SecretCodeModal
        room={secretTargetRoom}
        onClose={() => setSecretTargetRoom(null)}
        onJoined={({ roomId, roomName, rooms: nextRooms }) => {
          setRooms(nextRooms);
          setCurrentRoomId(roomId);
          setMobileMenuOpen(false);
          showToast(`Đã vào phòng tạm thời "${roomName}".`);
          void refreshMembers();
        }}
      />
    </div>
  );
}
