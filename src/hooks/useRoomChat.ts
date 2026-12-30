'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { soundEffects } from '@/lib/sound/sound-effects';
import type { ChatMessageItem, MessageReactionSummary } from '@/types/database';

export type ChatDeltaEvent =
  | { type: 'created'; messageId: string; senderId: string; message: ChatMessageItem }
  | { type: 'edited'; messageId: string; senderId: string; content: string }
  | { type: 'revoked'; messageId: string; senderId: string }
  | {
      type: 'reaction';
      messageId: string;
      senderId: string;
      reactions: MessageReactionSummary[];
    }
  | { type: 'ai-thinking'; active: boolean; askerName?: string };

interface UseRoomChatOptions {
  roomId: string | null;
  selfUserId: string;
  chatOpen: boolean;
  deafened: boolean;
}

function normalizeReactionsForViewer(
  reactions: MessageReactionSummary[],
  viewerUserId: string
): MessageReactionSummary[] {
  return reactions.map((r) => ({
    ...r,
    reacted_by_me: r.users.some((u) => u.id === viewerUserId),
  }));
}

export function useRoomChat({
  roomId,
  selfUserId,
  chatOpen,
  deafened,
}: UseRoomChatOptions) {
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [aiThinkingBy, setAiThinkingBy] = useState<string | null>(null);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const chatOpenRef = useRef(chatOpen);
  const deafenedRef = useRef(deafened);
  chatOpenRef.current = chatOpen;
  deafenedRef.current = deafened;

  const refreshMessages = useCallback(async (targetRoomId: string) => {
    try {
      const res = await fetch(`/api/rooms/${targetRoomId}/messages`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setMessages(data.messages ?? []);
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  // Broadcast delta directly on the open client WebSocket channel for <80ms peer delivery
  const broadcastChatDelta = useCallback((delta: ChatDeltaEvent) => {
    if (!channelRef.current) return;
    void channelRef.current.send({
      type: 'broadcast',
      event: 'chat-updated',
      payload: delta,
    });
  }, []);

  useEffect(() => {
    if (chatOpen) {
      setUnreadCount(0);
    }
  }, [chatOpen]);

  useEffect(() => {
    if (!roomId) {
      setMessages([]);
      setUnreadCount(0);
      setAiThinkingBy(null);
      channelRef.current = null;
      return;
    }

    let cancelled = false;
    setLoading(true);
    setUnreadCount(0);
    setAiThinkingBy(null);

    void refreshMessages(roomId).finally(() => {
      if (!cancelled) setLoading(false);
    });

    const supabase = createClient();
    const channel = supabase.channel(`room:${roomId}:chat`, {
      config: { broadcast: { self: false } },
    });
    channelRef.current = channel;

    channel
      .on('broadcast', { event: 'chat-updated' }, ({ payload }) => {
        if (cancelled || !payload || typeof payload !== 'object') return;
        const delta = payload as Partial<ChatDeltaEvent>;

        if (delta.type === 'ai-thinking') {
          setAiThinkingBy(delta.active ? (delta.askerName || 'Thành viên') : null);
          return;
        }

        if (delta.type === 'created' && delta.message) {
          const incoming = delta.message;
          if (incoming.is_ai) {
            setAiThinkingBy(null);
          }
          setMessages((prev) => {
            if (prev.some((m) => m.id === incoming.id)) return prev;
            return [...prev, incoming];
          });

          if (delta.senderId !== selfUserId && !chatOpenRef.current) {
            setUnreadCount((prev) => prev + 1);
            soundEffects.playMessageReceived(deafenedRef.current);
          }
          return;
        }

        if (delta.type === 'reaction' && delta.messageId && Array.isArray(delta.reactions)) {
          const nextReactions = normalizeReactionsForViewer(delta.reactions, selfUserId);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === delta.messageId ? { ...m, reactions: nextReactions } : m
            )
          );
          return;
        }

        if (delta.type === 'edited' && delta.messageId && typeof delta.content === 'string') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === delta.messageId
                ? { ...m, content: delta.content ?? m.content, is_edited: true }
                : m
            )
          );
          return;
        }

        if (delta.type === 'revoked' && delta.messageId) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === delta.messageId
                ? { ...m, content: null, image_url: null, is_revoked: true, reactions: [] }
                : m
            )
          );
          return;
        }

        // Fallback full refresh for any event without inline payload
        void refreshMessages(roomId);
      })
      .subscribe();

    return () => {
      cancelled = true;
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [refreshMessages, roomId, selfUserId]);

  return {
    messages,
    setMessages,
    loading,
    unreadCount,
    aiThinkingBy,
    setAiThinkingBy,
    broadcastChatDelta,
    refreshMessages: () => {
      if (roomId) void refreshMessages(roomId);
    },
  };
}
