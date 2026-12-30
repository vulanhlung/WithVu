'use client';

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from 'react';
import {
  Send,
  ImagePlus,
  Smile,
  Reply,
  Copy,
  Pencil,
  Trash2,
  X,
  Loader2,
  Check,
  Sparkles,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { ImageLightbox } from '@/components/chat/ImageLightbox';
import type { ChatDeltaEvent } from '@/hooks/useRoomChat';
import type { LiveCaptionLine } from '@/hooks/useLiveCaptions';
import type { CapturedAudioClip } from '@/hooks/useRollingAudioBuffer';
import type {
  ChatMessageItem,
  MessageReactionSummary,
  RoomParticipantSummary,
} from '@/types/database';

interface ChatPanelProps {
  roomId: string;
  roomName: string;
  selfUserId: string;
  selfDisplayName: string;
  selfAvatarUrl: string | null;
  participants: RoomParticipantSummary[];
  messages: ChatMessageItem[];
  spokenTranscript: LiveCaptionLine[];
  aiMemoryEnabled: boolean;
  rollingAudioReady: boolean;
  rollingAudioSeconds: number;
  onCaptureRecentAudio: () => Promise<CapturedAudioClip[]>;
  loading: boolean;
  aiThinkingBy: string | null;
  onAiThinkingChange: (askerName: string | null) => void;
  onMessagesChange: Dispatch<SetStateAction<ChatMessageItem[]>>;
  onBroadcastDelta: (delta: ChatDeltaEvent) => void;
  onRefresh: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const HAS_AI_MENTION = /(^|\s)@ai\b/i;

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '🔥', '🎉', '👏', '😎', '🙏', '💯', '🤝', '⚡'];
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '🔥', '🎉'];
const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Safe text renderer (never uses raw HTML injection - NFR-04):
 * - Renders fenced ```code``` blocks cleanly for @AI programming help
 * - Renders inline `code`, safe http(s) links with rel="noopener noreferrer", and @mentions
 */
function renderSafeInlineTokens(text: string, keyPrefix: string): ReactNode[] {
  const tokenRegex = /(`[^`\n]+`|https?:\/\/[^\s<>"']+|@[\p{L}\p{N}_.-]+)/gu;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      parts.push(
        <code
          key={`${keyPrefix}-${match.index}`}
          className="rounded bg-[var(--bg-primary)] px-1.5 py-0.5 font-mono text-[12px] text-[#F97316]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      parts.push(
        <a
          key={`${keyPrefix}-${match.index}`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-[#F97316] underline decoration-[#F97316]/50 underline-offset-2 hover:text-[#EA580C]"
        >
          {token}
        </a>
      );
    } else if (token.startsWith('@')) {
      const isAiTag = token.toLowerCase() === '@ai';
      parts.push(
        <span
          key={`${keyPrefix}-${match.index}`}
          className={`rounded px-1 font-semibold ${
            isAiTag
              ? 'bg-[#F97316] text-white'
              : 'bg-[#F97316]/15 text-[#F97316]'
          }`}
        >
          {token}
        </span>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function renderSafeMessageContent(text: string): ReactNode[] {
  const fenceRegex = /```(?:[a-zA-Z0-9_+-]+)?\n?([\s\S]*?)```/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let blockIdx = 0;

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(...renderSafeInlineTokens(text.slice(lastIndex, match.index), `t${blockIdx}`));
    }
    const codeBody = (match[1] ?? '').replace(/\n$/, '');
    nodes.push(
      <pre
        key={`code-${blockIdx}`}
        className="my-1.5 overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-2.5 font-mono text-[12px] leading-relaxed text-[var(--text-primary)]"
      >
        <code>{codeBody}</code>
      </pre>
    );
    lastIndex = match.index + match[0].length;
    blockIdx += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderSafeInlineTokens(text.slice(lastIndex), `t${blockIdx}`));
  }

  return nodes;
}

export function ChatPanel({
  roomId,
  roomName,
  selfUserId,
  selfDisplayName,
  selfAvatarUrl,
  participants,
  messages,
  spokenTranscript,
  aiMemoryEnabled,
  rollingAudioReady,
  rollingAudioSeconds,
  onCaptureRecentAudio,
  loading,
  aiThinkingBy,
  onAiThinkingChange,
  onMessagesChange,
  onBroadcastDelta,
  onRefresh,
  onNotify,
}: ChatPanelProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const [input, setInput] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessageItem | null>(null);
  const [pendingImage, setPendingImage] = useState<File | null>(null);
  const [pendingImageUrl, setPendingImageUrl] = useState<string | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, aiThinkingBy]);

  // Auto-expand chat textarea vertically (1 line -> up to ~6 lines) so long text stays fully visible
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [input]);

  useEffect(() => {
    return () => {
      if (pendingImageUrl) URL.revokeObjectURL(pendingImageUrl);
    };
  }, [pendingImageUrl]);

  const mentionMatch = input.match(/(?:^|\s)@([^\s@]*)$/);
  const mentionQuery = mentionMatch ? mentionMatch[1].toLowerCase() : null;
  const showAiSuggestion =
    mentionQuery !== null && ('ai'.startsWith(mentionQuery) || 'troly'.startsWith(mentionQuery));
  const mentionSuggestions =
    mentionQuery !== null
      ? participants.filter((p) => p.display_name.toLowerCase().includes(mentionQuery))
      : [];

  const invokeRoomAi = async (messageId: string, promptText: string) => {
    onAiThinkingChange(selfDisplayName);
    onBroadcastDelta({ type: 'ai-thinking', active: true, askerName: selfDisplayName });
    try {
      const recentSpoken = spokenTranscript.slice(-40).map((line) => ({
        speaker: line.displayName,
        text: line.text.slice(0, 400),
        time: formatTime(new Date(line.updatedAt).toISOString()),
      }));

      // Hybrid Solution 1 + 2:
      // - Always send any captured transcript (final + live interim).
      // - Also attach the last 3–4 min of RAM audio whenever transcript is empty OR
      //   no new transcript line arrived in the last 12 seconds (guarantees Gemini NEVER misses speech!).
      const lastTranscriptAt =
        spokenTranscript.length > 0
          ? spokenTranscript[spokenTranscript.length - 1].updatedAt
          : 0;
      const hasVeryFreshTranscript =
        spokenTranscript.length > 0 && Date.now() - lastTranscriptAt <= 12_000;

      let audioClips: CapturedAudioClip[] = [];
      if (!hasVeryFreshTranscript && rollingAudioReady) {
        audioClips = await onCaptureRecentAudio().catch(() => []);
      }

      const res = await fetch(`/api/rooms/${roomId}/ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messageId,
          prompt: promptText,
          spokenTranscript: recentSpoken,
          audioClips,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.message) {
        onNotify(data.error || 'Trợ lý AI hiện chưa phản hồi được.', 'error');
        return;
      }

      const aiMsg: ChatMessageItem = data.message;
      onMessagesChange((prev) =>
        prev.some((m) => m.id === aiMsg.id) ? prev : [...prev, aiMsg]
      );
      onBroadcastDelta({
        type: 'created',
        messageId: aiMsg.id,
        senderId: 'withvu-ai',
        message: aiMsg,
      });
    } catch {
      onNotify('Không thể kết nối Trợ lý AI lúc này.', 'error');
    } finally {
      onAiThinkingChange(null);
      onBroadcastDelta({ type: 'ai-thinking', active: false });
    }
  };

  const handleQuickAiPrefix = () => {
    setInput((prev) => {
      if (HAS_AI_MENTION.test(prev)) return prev;
      return prev.trim().length > 0 ? `@AI ${prev}` : '@AI ';
    });
    inputRef.current?.focus();
  };

  const selectImageFile = (file: File) => {
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      onNotify('Chỉ hỗ trợ ảnh định dạng PNG, JPG hoặc WebP.', 'error');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      onNotify('Dung lượng ảnh tối đa là 5 MB.', 'error');
      return;
    }
    if (pendingImageUrl) URL.revokeObjectURL(pendingImageUrl);
    setPendingImage(file);
    setPendingImageUrl(URL.createObjectURL(file));
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          selectImageFile(file);
          return;
        }
      }
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) selectImageFile(file);
    e.target.value = '';
  };

  const clearPendingImage = () => {
    if (pendingImageUrl) URL.revokeObjectURL(pendingImageUrl);
    setPendingImage(null);
    setPendingImageUrl(null);
  };

  const handleInsertMention = (displayName: string) => {
    const safeTag = `@${displayName.replace(/\s+/g, '_')} `;
    setInput((prev) => prev.replace(/@([^\s@]*)$/, safeTag));
  };

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    const currentImage = pendingImage;
    const currentReply = replyTo;

    if (!trimmed && !currentImage) return;
    if (currentImage && uploadingImage) return;

    // 0ms instant non-blocking send for text-only messages!
    if (!currentImage && trimmed) {
      const tempId = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const optimisticMsg: ChatMessageItem = {
        id: tempId,
        room_id: roomId,
        sender_id: selfUserId,
        sender_name: selfDisplayName,
        sender_avatar_url: selfAvatarUrl,
        reply_to_id: currentReply?.id ?? null,
        reply_preview: currentReply
          ? {
              id: currentReply.id,
              sender_name: currentReply.sender_name,
              content: currentReply.content,
              has_image: Boolean(currentReply.image_url),
              is_revoked: currentReply.is_revoked,
            }
          : null,
        content: trimmed,
        image_url: null,
        is_edited: false,
        is_revoked: false,
        reactions: [],
        created_at: new Date().toISOString(),
      };

      onMessagesChange((prev) => [...prev, optimisticMsg]);
      setInput('');
      setReplyTo(null);
      setShowEmojiPicker(false);

      try {
        const res = await fetch(`/api/rooms/${roomId}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: trimmed,
            replyToId: currentReply?.id && !currentReply.id.startsWith('optimistic-')
              ? currentReply.id
              : null,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.message) {
          onMessagesChange((prev) => prev.filter((m) => m.id !== tempId));
          onNotify(data.error || 'Không thể gửi tin nhắn.', 'error');
          return;
        }

        const saved: ChatMessageItem = data.message;
        onMessagesChange((prev) => prev.map((m) => (m.id === tempId ? saved : m)));
        onBroadcastDelta({
          type: 'created',
          messageId: saved.id,
          senderId: selfUserId,
          message: saved,
        });

        if (HAS_AI_MENTION.test(trimmed)) {
          void invokeRoomAi(saved.id, trimmed);
        }
      } catch {
        onMessagesChange((prev) => prev.filter((m) => m.id !== tempId));
        onNotify('Không thể kết nối máy chủ để gửi tin nhắn.', 'error');
      }
      return;
    }

    // Image upload path (shows spinner only while uploading image binary)
    if (currentImage) {
      setUploadingImage(true);
      try {
        const form = new FormData();
        if (trimmed) form.append('content', trimmed);
        if (currentReply && !currentReply.id.startsWith('optimistic-')) {
          form.append('replyToId', currentReply.id);
        }
        form.append('image', currentImage);

        const res = await fetch(`/api/rooms/${roomId}/messages`, {
          method: 'POST',
          body: form,
        });
        const data = await res.json();
        if (!res.ok || !data.message) {
          onNotify(data.error || 'Không thể tải ảnh lên.', 'error');
          return;
        }

        const saved: ChatMessageItem = data.message;
        onMessagesChange((prev) =>
          prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]
        );
        onBroadcastDelta({
          type: 'created',
          messageId: saved.id,
          senderId: selfUserId,
          message: saved,
        });

        setInput('');
        setReplyTo(null);
        clearPendingImage();
        setShowEmojiPicker(false);

        if (trimmed && HAS_AI_MENTION.test(trimmed)) {
          void invokeRoomAi(saved.id, trimmed);
        }
      } catch {
        onNotify('Không thể kết nối máy chủ để gửi ảnh.', 'error');
      } finally {
        setUploadingImage(false);
      }
    }
  };

  const handleSaveEdit = async (messageId: string) => {
    const trimmed = editValue.trim();
    if (!trimmed || messageId.startsWith('optimistic-')) return;

    // Optimistic update
    onMessagesChange((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, content: trimmed, is_edited: true } : m))
    );
    setEditingId(null);

    const res = await fetch(`/api/messages/${messageId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: trimmed }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || 'Không thể sửa tin nhắn.', 'error');
      onRefresh();
      return;
    }

    onBroadcastDelta({
      type: 'edited',
      messageId,
      senderId: selfUserId,
      content: trimmed,
    });
  };

  const handleRevoke = async (messageId: string) => {
    if (messageId.startsWith('optimistic-')) return;

    onMessagesChange((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? { ...m, content: null, image_url: null, is_revoked: true, reactions: [] }
          : m
      )
    );

    const res = await fetch(`/api/messages/${messageId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || 'Không thể thu hồi tin nhắn.', 'error');
      onRefresh();
      return;
    }

    onBroadcastDelta({
      type: 'revoked',
      messageId,
      senderId: selfUserId,
    });
  };

  const handleToggleReaction = async (msg: ChatMessageItem, emoji: string) => {
    // Disallow reacting to own normal message (allow reacting to @AI replies)
    if ((!msg.is_ai && msg.sender_id === selfUserId) || msg.id.startsWith('optimistic-')) return;

    // Optimistic toggle with reactor display_name included
    const buildOptimisticReactions = (current: MessageReactionSummary[]): MessageReactionSummary[] => {
      const existing = current.find((r) => r.emoji === emoji);
      if (existing) {
        if (existing.reacted_by_me) {
          const nextUsers = existing.users.filter((u) => u.id !== selfUserId);
          return nextUsers.length === 0
            ? current.filter((r) => r.emoji !== emoji)
            : current.map((r) =>
                r.emoji === emoji
                  ? { ...r, count: nextUsers.length, reacted_by_me: false, users: nextUsers }
                  : r
              );
        }
        const nextUsers = [...existing.users, { id: selfUserId, display_name: selfDisplayName }];
        return current.map((r) =>
          r.emoji === emoji
            ? { ...r, count: nextUsers.length, reacted_by_me: true, users: nextUsers }
            : r
        );
      }
      return [
        ...current,
        {
          emoji,
          count: 1,
          reacted_by_me: true,
          users: [{ id: selfUserId, display_name: selfDisplayName }],
        },
      ];
    };

    onMessagesChange((prev) =>
      prev.map((m) =>
        m.id === msg.id ? { ...m, reactions: buildOptimisticReactions(m.reactions) } : m
      )
    );

    try {
      const res = await fetch(`/api/messages/${msg.id}/reactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Không thể thả cảm xúc.', 'error');
        onRefresh();
        return;
      }

      if (Array.isArray(data.reactions)) {
        const synced: MessageReactionSummary[] = data.reactions;
        onMessagesChange((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, reactions: synced } : m))
        );
        // Broadcast directly over WebSocket so peers see the reaction immediately (<80ms)!
        onBroadcastDelta({
          type: 'reaction',
          messageId: msg.id,
          senderId: selfUserId,
          reactions: synced,
        });
      }
    } catch {
      onRefresh();
    }
  };

  const handleCopy = async (content: string | null) => {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      onNotify('Đã sao chép nội dung tin nhắn.');
    } catch {
      onNotify('Không thể sao chép nội dung.', 'error');
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Ephemeral notice + live AI conversation memory bar */}
      <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)]/60 px-3.5 py-2 text-[11px] text-[var(--text-secondary)]">
        <p>
          Tin nhắn trong <strong className="text-[var(--text-primary)]">{roomName}</strong> tự xóa
          khi phòng trống. Gõ <strong className="text-[#F97316]">@AI</strong> (kèm ảnh nếu cần) để
          hỏi Trợ lý AI chung cho cả phòng.
        </p>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[10px] text-[var(--text-secondary)]">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                spokenTranscript.length > 0 || rollingAudioSeconds > 0
                  ? 'bg-emerald-400'
                  : 'bg-amber-400'
              }`}
            />
            <span className="truncate">
              Trí nhớ AI: {Math.min(messages.filter((m) => !m.is_revoked).length, 30)} tin
              {spokenTranscript.length > 0
                ? ` • ${Math.min(spokenTranscript.length, 40)} câu${aiMemoryEnabled ? ' (toàn buổi)' : ''}`
                : ''}
              {rollingAudioReady && rollingAudioSeconds > 0
                ? ` • Ghi âm ${rollingAudioSeconds}s (0đ)`
                : rollingAudioReady
                  ? ' • Đang đệm âm thanh...'
                  : ''}
            </span>
          </span>
          {(messages.length > 0 || spokenTranscript.length > 0 || rollingAudioSeconds > 0) && (
            <button
              type="button"
              onClick={() => {
                setInput('@AI Tóm tắt nhanh cuộc trò chuyện nãy giờ và các ý đã chốt giúp cả phòng.');
                inputRef.current?.focus();
              }}
              className="shrink-0 rounded-md border border-[#F97316]/40 bg-[#F97316]/10 px-2 py-0.5 text-[10px] font-semibold text-[#F97316] transition-colors hover:bg-[#F97316] hover:text-white"
            >
              Tóm tắt
            </button>
          )}
        </div>
      </div>

      {/* Messages feed */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {loading ? (
          <div className="flex h-32 items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[#F97316]" />
            <span>Đang tải tin nhắn phiên gọi...</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-32 items-center justify-center text-center text-xs text-[var(--text-secondary)]">
            Chưa có tin nhắn nào trong phiên này. Hãy gửi lời chào hoặc dán ảnh (Ctrl + V)!
          </div>
        ) : (
          messages.map((msg) => {
            const isAi = Boolean(msg.is_ai);
            const isOwn = !isAi && msg.sender_id === selfUserId;
            const canRevoke = msg.sender_id === selfUserId;
            const canReact = isAi || !isOwn;
            return (
              <div
                key={msg.id}
                className={`group rounded-xl p-1.5 transition-colors ${
                  isAi && !msg.is_revoked
                    ? 'border border-[#F97316]/30 bg-[#F97316]/[0.06] p-2'
                    : 'hover:bg-[var(--bg-elevated)]/60'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {isAi ? (
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#F97316] to-amber-500 text-white shadow-sm">
                      <Sparkles className="h-4 w-4" />
                    </div>
                  ) : (
                    <Avatar
                      src={msg.sender_avatar_url}
                      name={msg.sender_name}
                      size="sm"
                      className="mt-0.5"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`truncate text-xs font-semibold ${
                            isAi ? 'text-[#F97316]' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {msg.sender_name}
                        </span>
                        {isAi && (
                          <span className="shrink-0 rounded bg-[#F97316]/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-[#F97316]">
                            Gemini
                          </span>
                        )}
                        <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                          {formatTime(msg.created_at)}
                        </span>
                        {msg.is_edited && !msg.is_revoked && (
                          <span className="text-[10px] italic text-[var(--text-secondary)]">
                            (đã sửa)
                          </span>
                        )}
                      </div>

                      {!msg.is_revoked && (
                        <div className="flex items-center gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => setReplyTo(msg)}
                            title="Trả lời"
                            className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] hover:text-[#F97316]"
                          >
                            <Reply className="h-3.5 w-3.5" />
                          </button>
                          {msg.content && (
                            <button
                              type="button"
                              onClick={() => {
                                void handleCopy(msg.content);
                              }}
                              title="Sao chép"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] hover:text-[#F97316]"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {isOwn && msg.content && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(msg.id);
                                setEditValue(msg.content ?? '');
                              }}
                              title="Chỉnh sửa"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] hover:text-[#F97316]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canRevoke && (
                            <button
                              type="button"
                              onClick={() => {
                                void handleRevoke(msg.id);
                              }}
                              title="Thu hồi tin nhắn"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-red-500/15 hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Reply preview quote */}
                    {msg.reply_preview && (
                      <div className="mt-1 rounded-lg border-l-2 border-[#F97316] bg-[var(--bg-primary)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {msg.reply_preview.sender_name}:{' '}
                        </span>
                        <span className="line-clamp-1">
                          {msg.reply_preview.is_revoked
                            ? 'Tin nhắn đã được thu hồi'
                            : msg.reply_preview.content ||
                              (msg.reply_preview.has_image ? '[Hình ảnh]' : '')}
                        </span>
                      </div>
                    )}

                    {/* Message body */}
                    {msg.is_revoked ? (
                      <p className="mt-1 text-xs italic text-[var(--text-secondary)]">
                        Tin nhắn đã được thu hồi
                      </p>
                    ) : editingId === msg.id ? (
                      <div className="mt-1.5 flex items-end gap-1.5">
                        <textarea
                          rows={2}
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              void handleSaveEdit(msg.id);
                            }
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          className="max-h-36 min-h-[56px] flex-1 resize-y rounded-lg border border-[#F97316] bg-[var(--bg-primary)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--text-primary)] outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            void handleSaveEdit(msg.id);
                          }}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F97316] text-white"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        {msg.content && (
                          <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--text-primary)]">
                            {renderSafeMessageContent(msg.content)}
                          </p>
                        )}
                        {msg.image_url && (
                          <button
                            type="button"
                            onClick={() => setLightboxSrc(msg.image_url)}
                            className="mt-1.5 block overflow-hidden rounded-xl border border-[var(--border-subtle)] transition-opacity hover:opacity-90"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={msg.image_url}
                              alt="Ảnh đính kèm"
                              className="max-h-52 max-w-full object-cover"
                            />
                          </button>
                        )}
                      </>
                    )}

                    {/* Reactions with delayed hover tooltip listing reactors; self-reactions disabled on normal msgs */}
                    {!msg.is_revoked && (msg.reactions.length > 0 || canReact) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        {msg.reactions.map((r) => {
                          const reactorNames = r.users.map((u) => u.display_name);
                          return (
                            <div key={r.emoji} className="group/react relative">
                              <button
                                type="button"
                                disabled={!canReact}
                                onClick={() => {
                                  if (canReact) void handleToggleReaction(msg, r.emoji);
                                }}
                                title={
                                  reactorNames.length > 0
                                    ? `${r.emoji} ${reactorNames.join(', ')}`
                                    : undefined
                                }
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors ${
                                  r.reacted_by_me
                                    ? 'border-[#F97316] bg-[#F97316]/15 text-[#F97316]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)]'
                                } ${
                                  !canReact
                                    ? 'cursor-default'
                                    : 'hover:border-[#F97316]/60'
                                }`}
                              >
                                <span>{r.emoji}</span>
                                <span>{r.count}</span>
                              </button>

                              {/* Delayed hover tooltip showing list of people who reacted */}
                              {reactorNames.length > 0 && (
                                <div className="pointer-events-none absolute bottom-full left-0 z-30 mb-1.5 w-max max-w-[200px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)] opacity-0 shadow-xl transition-opacity duration-150 delay-300 group-hover/react:opacity-100">
                                  <p className="mb-0.5 font-semibold text-[#F97316]">
                                    {r.emoji} Đã thả cảm xúc:
                                  </p>
                                  <ul className="space-y-0.5 text-[var(--text-secondary)]">
                                    {reactorNames.map((name, idx) => (
                                      <li key={`${name}-${idx}`} className="truncate">
                                        • {name}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {/* Quick-reaction bar shown on other users' & AI messages */}
                        {canReact && (
                          <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                            {REACTION_EMOJIS.map((em) => (
                              <button
                                key={em}
                                type="button"
                                onClick={() => {
                                  void handleToggleReaction(msg, em);
                                }}
                                className="rounded px-1 py-0.5 text-xs hover:bg-[var(--bg-primary)]"
                              >
                                {em}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
        {aiThinkingBy && (
          <div className="flex items-center gap-2.5 rounded-xl border border-[#F97316]/30 bg-[#F97316]/[0.06] px-3 py-2 text-xs text-[var(--text-secondary)]">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#F97316] to-amber-500 text-white">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            </div>
            <span>
              <strong className="text-[#F97316]">Trợ lý AI</strong> đang phân tích câu hỏi của{' '}
              <strong className="text-[var(--text-primary)]">{aiThinkingBy}</strong>...
            </span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer area */}
      <div className="relative border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
        {(showAiSuggestion || mentionSuggestions.length > 0) && (
          <div className="absolute bottom-full left-3 right-3 mb-1.5 max-h-44 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-xl">
            {showAiSuggestion && (
              <button
                type="button"
                onClick={() => handleInsertMention('AI')}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[#F97316]/15"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#F97316] to-amber-500 text-white">
                  <Sparkles className="h-3 w-3" />
                </span>
                <span className="font-semibold text-[#F97316]">@AI</span>
                <span className="truncate text-[11px] text-[var(--text-secondary)]">
                  Trợ lý Gemini (hỏi đáp, sửa code, đọc ảnh)
                </span>
              </button>
            )}
            {mentionSuggestions.map((p) => (
              <button
                key={p.user_id}
                type="button"
                onClick={() => handleInsertMention(p.display_name)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
              >
                <Avatar src={p.avatar_url} name={p.display_name} size="sm" className="h-5 w-5 text-[9px]" />
                <span>{p.display_name}</span>
              </button>
            ))}
          </div>
        )}

        {showEmojiPicker && (
          <div className="absolute bottom-full left-3 mb-1.5 flex flex-wrap gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 shadow-xl">
            {QUICK_EMOJIS.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => {
                  setInput((prev) => prev + em);
                  setShowEmojiPicker(false);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-base hover:bg-[var(--bg-elevated)]"
              >
                {em}
              </button>
            ))}
          </div>
        )}

        {replyTo && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border-l-2 border-[#F97316] bg-[var(--bg-primary)] px-2.5 py-1.5 text-xs">
            <div className="min-w-0">
              <span className="font-semibold text-[#F97316]">
                Đang trả lời {replyTo.sender_name}:{' '}
              </span>
              <span className="truncate text-[var(--text-secondary)]">
                {replyTo.content || '[Hình ảnh]'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {pendingImageUrl && (
          <div className="relative mb-2 inline-block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={pendingImageUrl}
              alt="Ảnh sắp gửi"
              className="max-h-24 rounded-lg border border-[var(--border-subtle)] object-cover"
            />
            <button
              type="button"
              onClick={clearPendingImage}
              aria-label="Bỏ chọn ảnh"
              className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-600 text-white shadow"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <form onSubmit={handleSend} className="flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Chọn ảnh từ máy / điện thoại (≤ 5 MB)"
            aria-label="Chọn ảnh"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:border-[#F97316] hover:text-[#F97316]"
          >
            <ImagePlus className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setShowEmojiPicker((prev) => !prev)}
            title="Chèn biểu tượng cảm xúc"
            aria-label="Chèn biểu tượng cảm xúc"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:border-[#F97316] hover:text-[#F97316]"
          >
            <Smile className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={handleQuickAiPrefix}
            title="Hỏi Trợ lý @AI (hỗ trợ cả văn bản và ảnh)"
            aria-label="Hỏi Trợ lý AI"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#F97316]/40 bg-[#F97316]/10 text-[#F97316] transition-colors hover:bg-[#F97316] hover:text-white"
          >
            <Sparkles className="h-4 w-4" />
          </button>

          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            maxLength={2000}
            placeholder="Nhắn tin, @AI hỏi trợ lý... (Shift+Enter xuống dòng)"
            className="max-h-36 min-h-[40px] min-w-0 flex-1 resize-none overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm leading-5 text-[var(--text-primary)] outline-none focus:border-[#F97316]"
          />

          <button
            type="submit"
            disabled={uploadingImage || (!input.trim() && !pendingImage)}
            aria-label="Gửi tin nhắn"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F97316] text-white transition-colors hover:bg-[#EA580C] disabled:opacity-50"
          >
            {uploadingImage ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </form>
      </div>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
    </div>
  );
}
