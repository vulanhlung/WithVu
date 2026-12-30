import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import {
  AI_DISPLAY_NAME,
  isAiMessageContent,
  stripAiMessagePrefix,
} from '@/lib/ai/gemini';
import type {
  ChatMessageItem,
  MessageReactionSummary,
  ReactionUserInfo,
  ReplyPreview,
} from '@/types/database';

interface RawMessageRow {
  id: string;
  room_id: string;
  sender_id: string;
  reply_to_id: string | null;
  content: string | null;
  image_path: string | null;
  is_edited: boolean;
  is_revoked: boolean;
  created_at: string;
  users:
    | { display_name: string; avatar_url: string | null }
    | Array<{ display_name: string; avatar_url: string | null }>
    | null;
}

interface RawReactionRow {
  message_id: string;
  user_id: string;
  emoji: string;
  users:
    | { display_name: string }
    | Array<{ display_name: string }>
    | null;
}

function unwrapSender(u: RawMessageRow['users']) {
  if (!u) return { display_name: 'Thành viên', avatar_url: null };
  return Array.isArray(u) ? (u[0] ?? { display_name: 'Thành viên', avatar_url: null }) : u;
}

function unwrapReactorName(u: RawReactionRow['users']): string {
  if (!u) return 'Thành viên';
  const obj = Array.isArray(u) ? u[0] : u;
  return obj?.display_name ?? 'Thành viên';
}

export async function isUserInRoom(userId: string, roomId: string): Promise<boolean> {
  const admin = createAdminSupabaseClient();
  const { data } = await admin
    .from('room_participants')
    .select('id')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .maybeSingle();
  return Boolean(data);
}

/**
 * Aggregates reactions (with reactor display names for hover tooltips) for a single message.
 */
export async function fetchMessageReactions(
  messageId: string,
  viewerUserId: string
): Promise<MessageReactionSummary[]> {
  const admin = createAdminSupabaseClient();
  const { data: rows } = await admin
    .from('message_reactions')
    .select('message_id, user_id, emoji, users(display_name)')
    .eq('message_id', messageId)
    .order('created_at', { ascending: true });

  const emojiMap = new Map<string, { reactedByMe: boolean; users: ReactionUserInfo[] }>();
  for (const r of (rows ?? []) as unknown as RawReactionRow[]) {
    const existing = emojiMap.get(r.emoji) ?? { reactedByMe: false, users: [] };
    existing.users.push({ id: r.user_id, display_name: unwrapReactorName(r.users) });
    if (r.user_id === viewerUserId) {
      existing.reactedByMe = true;
    }
    emojiMap.set(r.emoji, existing);
  }

  return Array.from(emojiMap.entries()).map(([emoji, stats]) => ({
    emoji,
    count: stats.users.length,
    reacted_by_me: stats.reactedByMe,
    users: stats.users,
  }));
}

/**
 * Fetches full ephemeral chat history for the current room session (REQ-126)
 * with reactor names and 1-hour Signed URLs for any attached private room images.
 */
export async function fetchRoomMessages(
  roomId: string,
  viewerUserId: string
): Promise<ChatMessageItem[]> {
  const admin = createAdminSupabaseClient();

  const { data: msgRows } = await admin
    .from('messages')
    .select(
      'id, room_id, sender_id, reply_to_id, content, image_path, is_edited, is_revoked, created_at, users(display_name, avatar_url)'
    )
    .eq('room_id', roomId)
    .order('created_at', { ascending: true });

  const messages = (msgRows ?? []) as unknown as RawMessageRow[];
  if (messages.length === 0) return [];

  const messageIds = messages.map((m) => m.id);
  const { data: reactionRows } = await admin
    .from('message_reactions')
    .select('message_id, user_id, emoji, users(display_name)')
    .in('message_id', messageIds)
    .order('created_at', { ascending: true });

  const imagePaths = messages
    .map((m) => (!m.is_revoked ? m.image_path : null))
    .filter((p): p is string => Boolean(p));

  const signedUrlMap = new Map<string, string>();
  if (imagePaths.length > 0) {
    const { data: signedList } = await admin.storage
      .from('room-images')
      .createSignedUrls(imagePaths, 3600);
    for (const item of signedList ?? []) {
      if (item.path && item.signedUrl) {
        signedUrlMap.set(item.path, item.signedUrl);
      }
    }
  }

  const reactionsByMessage = new Map<
    string,
    Map<string, { reactedByMe: boolean; users: ReactionUserInfo[] }>
  >();

  for (const r of (reactionRows ?? []) as unknown as RawReactionRow[]) {
    let emojiMap = reactionsByMessage.get(r.message_id);
    if (!emojiMap) {
      emojiMap = new Map();
      reactionsByMessage.set(r.message_id, emojiMap);
    }
    const existing = emojiMap.get(r.emoji) ?? { reactedByMe: false, users: [] };
    existing.users.push({ id: r.user_id, display_name: unwrapReactorName(r.users) });
    if (r.user_id === viewerUserId) {
      existing.reactedByMe = true;
    }
    emojiMap.set(r.emoji, existing);
  }

  const messageMap = new Map<string, RawMessageRow>();
  for (const m of messages) {
    messageMap.set(m.id, m);
  }

  return messages.map((m) => {
    const sender = unwrapSender(m.users);
    let replyPreview: ReplyPreview | null = null;
    if (m.reply_to_id) {
      const target = messageMap.get(m.reply_to_id);
      if (target) {
        const targetIsAi = !target.is_revoked && isAiMessageContent(target.content);
        const targetSender = unwrapSender(target.users);
        replyPreview = {
          id: target.id,
          sender_name: targetIsAi ? AI_DISPLAY_NAME : targetSender.display_name,
          content: target.is_revoked ? null : stripAiMessagePrefix(target.content),
          has_image: Boolean(!target.is_revoked && target.image_path),
          is_revoked: target.is_revoked,
        };
      }
    }

    const emojiMap = reactionsByMessage.get(m.id);
    const reactions: MessageReactionSummary[] = emojiMap
      ? Array.from(emojiMap.entries()).map(([emoji, stats]) => ({
          emoji,
          count: stats.users.length,
          reacted_by_me: stats.reactedByMe,
          users: stats.users,
        }))
      : [];

    const isAi = !m.is_revoked && isAiMessageContent(m.content);

    return {
      id: m.id,
      room_id: m.room_id,
      sender_id: m.sender_id,
      sender_name: isAi ? AI_DISPLAY_NAME : sender.display_name,
      sender_avatar_url: isAi ? null : sender.avatar_url,
      reply_to_id: m.reply_to_id,
      reply_preview: replyPreview,
      content: m.is_revoked ? null : stripAiMessagePrefix(m.content),
      image_url: !m.is_revoked && m.image_path ? (signedUrlMap.get(m.image_path) ?? null) : null,
      is_edited: m.is_edited,
      is_revoked: m.is_revoked,
      is_ai: isAi,
      reactions,
      created_at: m.created_at,
    };
  });
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Server-side validation of uploaded chat images using BOTH MIME and binary magic bytes (NFR-05).
 */
export function validateUploadedImage(
  buffer: Buffer,
  declaredMime: string
): { ok: true; ext: 'png' | 'jpg' | 'webp'; mime: string } | { ok: false; error: string } {
  if (buffer.length === 0) {
    return { ok: false, error: 'Tệp ảnh rỗng.' };
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    return { ok: false, error: 'Dung lượng ảnh tối đa là 5 MB.' };
  }

  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;

  const isJpeg =
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;

  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (isPng && (declaredMime === 'image/png' || !declaredMime)) {
    return { ok: true, ext: 'png', mime: 'image/png' };
  }
  if (isJpeg && (declaredMime === 'image/jpeg' || declaredMime === 'image/jpg' || !declaredMime)) {
    return { ok: true, ext: 'jpg', mime: 'image/jpeg' };
  }
  if (isWebp && (declaredMime === 'image/webp' || !declaredMime)) {
    return { ok: true, ext: 'webp', mime: 'image/webp' };
  }

  return { ok: false, error: 'Chỉ hỗ trợ ảnh định dạng PNG, JPG hoặc WebP hợp lệ.' };
}
