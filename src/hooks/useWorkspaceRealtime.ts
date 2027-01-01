'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';

export interface ProfileBroadcastPayload {
  userId: string;
  display_name: string;
  avatar_url: string | null;
}

interface UseWorkspaceRealtimeOptions {
  currentUserId: string;
  currentRoomId: string | null;
  onRoomsChanged: () => void;
  onMembersChanged: () => void;
  onRemoteProfileUpdated: (payload: ProfileBroadcastPayload) => void;
  onForceKick: (reason: string) => void;
  onForceLogout: (reason: string) => void;
}

export function useWorkspaceRealtime({
  currentUserId,
  currentRoomId,
  onRoomsChanged,
  onMembersChanged,
  onRemoteProfileUpdated,
  onForceKick,
  onForceLogout,
}: UseWorkspaceRealtimeOptions) {
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(() => new Set([currentUserId]));
  const channelRef = useRef<RealtimeChannel | null>(null);

  const handlersRef = useRef({
    onRoomsChanged,
    onMembersChanged,
    onRemoteProfileUpdated,
    onForceKick,
    onForceLogout,
  });
  handlersRef.current = {
    onRoomsChanged,
    onMembersChanged,
    onRemoteProfileUpdated,
    onForceKick,
    onForceLogout,
  };

  const roomIdRef = useRef(currentRoomId);
  roomIdRef.current = currentRoomId;

  const broadcastProfileUpdate = useCallback((payload: ProfileBroadcastPayload) => {
    if (!channelRef.current) return;
    void channelRef.current.send({
      type: 'broadcast',
      event: 'profile-updated',
      payload,
    });
  }, []);

  const broadcastRoomsChanged = useCallback(() => {
    if (!channelRef.current) return;
    void channelRef.current.send({
      type: 'broadcast',
      event: 'rooms-updated',
      payload: { actorId: currentUserId },
    });
  }, [currentUserId]);

  useEffect(() => {
    const supabase = createClient();

    let roomsDebounce: number | null = null;
    let membersDebounce: number | null = null;

    const scheduleRoomsRefresh = () => {
      if (roomsDebounce !== null) window.clearTimeout(roomsDebounce);
      roomsDebounce = window.setTimeout(() => {
        roomsDebounce = null;
        handlersRef.current.onRoomsChanged();
      }, 140);
    };

    const scheduleMembersRefresh = () => {
      if (membersDebounce !== null) window.clearTimeout(membersDebounce);
      membersDebounce = window.setTimeout(() => {
        membersDebounce = null;
        handlersRef.current.onMembersChanged();
      }, 140);
    };

    const channel = supabase.channel('workspace:presence', {
      config: {
        presence: { key: currentUserId },
        broadcast: { self: false },
      },
    });
    channelRef.current = channel;

    channel
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        const ids = new Set<string>(Object.keys(state));
        ids.add(currentUserId);
        setOnlineUserIds(ids);
      })
      .on('presence', { event: 'leave' }, () => {
        // When another user's tab closes and drops off Presence, refresh room seats
        // shortly after so closed tabs vanish immediately without stale ghost avatars.
        window.setTimeout(() => {
          scheduleRoomsRefresh();
          scheduleMembersRefresh();
        }, 1200);
      })
      .on('broadcast', { event: 'profile-updated' }, ({ payload }) => {
        if (payload?.userId && typeof payload.display_name === 'string') {
          handlersRef.current.onRemoteProfileUpdated({
            userId: payload.userId,
            display_name: payload.display_name,
            avatar_url: payload.avatar_url ?? null,
          });
        }
      })
      .on('broadcast', { event: 'rooms-updated' }, ({ payload }) => {
        if (payload?.actorId === currentUserId) return;
        scheduleRoomsRefresh();
        scheduleMembersRefresh();
      })
      .on('broadcast', { event: 'users-updated' }, ({ payload }) => {
        if (payload?.actorId === currentUserId) return;
        scheduleMembersRefresh();
        scheduleRoomsRefresh();
      })
      .on('broadcast', { event: 'force-kick' }, ({ payload }) => {
        if (payload?.targetUserId === currentUserId) {
          handlersRef.current.onForceKick(
            typeof payload.reason === 'string'
              ? payload.reason
              : 'Bạn đã được mời ra khỏi phòng.'
          );
        }
        scheduleRoomsRefresh();
      })
      .on('broadcast', { event: 'force-logout' }, ({ payload }) => {
        if (payload?.targetUserId === currentUserId) {
          handlersRef.current.onForceLogout(
            typeof payload.reason === 'string'
              ? payload.reason
              : 'Tài khoản của bạn đã bị khóa.'
          );
        }
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await channel.track({
            user_id: currentUserId,
            online_at: new Date().toISOString(),
          });
        }
      });

    return () => {
      if (roomsDebounce !== null) window.clearTimeout(roomsDebounce);
      if (membersDebounce !== null) window.clearTimeout(membersDebounce);
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [currentUserId]);

  useEffect(() => {
    if (!currentRoomId) return;

    const sendHeartbeat = (action: 'ping' | 'reconnecting', keepalive = false) => {
      void fetch(`/api/rooms/${currentRoomId}/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
        ...(keepalive ? { keepalive: true } : {}),
      }).catch(() => {});
    };

    const interval = window.setInterval(() => {
      if (navigator.onLine) {
        sendHeartbeat('ping');
      }
    }, 15_000);

    const handleOffline = () => {
      sendHeartbeat('reconnecting');
    };

    const handleOnline = () => {
      sendHeartbeat('ping');
      handlersRef.current.onRoomsChanged();
    };

    const isMobileDevice =
      typeof navigator !== 'undefined' &&
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

    const handleVisibilityChange = () => {
      if (!navigator.onLine) return;
      if (document.visibilityState === 'visible') {
        sendHeartbeat('ping');
        handlersRef.current.onRoomsChanged();
      } else if (document.visibilityState === 'hidden') {
        // Stamp a fresh liveness ping right as the tab moves to background so the
        // 3-minute mobile grace window starts clean before Android throttles timers.
        sendHeartbeat('ping', true);
      }
    };

    const handlePageHide = (event: PageTransitionEvent) => {
      // On mobile (Android/iOS), switching apps fires `pagehide` — NEVER kick the user out!
      // Keep the room slot alive for background voice calls; true force-close is swept after 60s.
      if (isMobileDevice || event.persisted) return;
      const rid = roomIdRef.current;
      if (!rid) return;

      // Broadcast immediately over open WebSocket + send reliable keepalive leave request
      if (channelRef.current) {
        void channelRef.current.send({
          type: 'broadcast',
          event: 'rooms-updated',
          payload: { actorId: currentUserId },
        });
      }

      try {
        void fetch(`/api/rooms/${rid}/leave`, {
          method: 'POST',
          keepalive: true,
          credentials: 'same-origin',
        });
      } catch {
        if (navigator.sendBeacon) {
          navigator.sendBeacon(`/api/rooms/${rid}/leave`);
        }
      }
    };

    // Send an immediate ping on join so liveness timestamp is stamped right away
    if (navigator.onLine) {
      sendHeartbeat('ping');
    }

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentRoomId, currentUserId]);

  return { onlineUserIds, broadcastProfileUpdate, broadcastRoomsChanged };
}
