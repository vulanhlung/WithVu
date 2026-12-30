import crypto from 'crypto';
import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { isUserInRoom } from '@/lib/chat/queries';
import {
  AI_DISPLAY_NAME,
  askGeminiAssistant,
  checkRoomAiRateLimit,
  formatStoredAiContent,
  isAiMessageContent,
  stripAiMessagePrefix,
  type GeminiAudioClip,
  type GeminiHistoryItem,
  type GeminiSpokenItem,
} from '@/lib/ai/gemini';
import { broadcastChannelEvent } from '@/lib/supabase/realtime-server';
import type { ChatMessageItem, ReplyPreview } from '@/types/database';

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
]);

const askAiSchema = z.object({
  messageId: z.string().uuid(),
  prompt: z.string().trim().max(2000).optional(),
  spokenTranscript: z
    .array(
      z.object({
        speaker: z.string().trim().min(1).max(60),
        text: z.string().trim().min(1).max(400),
        time: z.string().trim().max(16).optional(),
      })
    )
    .max(50)
    .optional(),
  audioClips: z
    .array(
      z.object({
        mimeType: z.string().trim().max(40),
        base64Data: z.string().min(20).max(3_600_000),
      })
    )
    .max(4)
    .optional(),
});

interface RawRecentMessage {
  id: string;
  sender_id: string;
  content: string | null;
  image_path: string | null;
  is_revoked: boolean;
  created_at: string;
  users: { display_name: string } | Array<{ display_name: string }> | null;
}

interface RawParticipantRow {
  users: { display_name: string } | Array<{ display_name: string }> | null;
}

function formatShortTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Ho_Chi_Minh',
    });
  } catch {
    return '';
  }
}

function unwrapName(u: RawRecentMessage['users']): string {
  if (!u) return 'Thành viên';
  const obj = Array.isArray(u) ? u[0] : u;
  return obj?.display_name ?? 'Thành viên';
}

function inferImageMime(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  try {
    const inRoom = await isUserInRoom(guard.profile.id, roomId);
    if (!inRoom) {
      return NextResponse.json(
        { error: 'Bạn cần ở trong phòng để gọi Trợ lý AI.' },
        { status: 403 }
      );
    }

    const rate = checkRoomAiRateLimit(roomId);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Phòng đang hỏi @AI hơi nhanh. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`,
        },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const parsed = askAiSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Yêu cầu @AI không hợp lệ.' }, { status: 400 });
    }

    const admin = createAdminSupabaseClient();

    // Load room name, triggering message, active participants, and up to 35 recent messages in parallel
    const [roomRes, triggerRes, recentRes, participantsRes] = await Promise.all([
      admin.from('rooms').select('name').eq('id', roomId).maybeSingle(),
      admin
        .from('messages')
        .select('id, room_id, sender_id, content, image_path, is_revoked, reply_to_id')
        .eq('id', parsed.data.messageId)
        .eq('room_id', roomId)
        .maybeSingle(),
      admin
        .from('messages')
        .select('id, sender_id, content, image_path, is_revoked, created_at, users(display_name)')
        .eq('room_id', roomId)
        .eq('is_revoked', false)
        .order('created_at', { ascending: false })
        .limit(35),
      admin
        .from('room_participants')
        .select('users(display_name)')
        .eq('room_id', roomId),
    ]);

    const triggerMsg = triggerRes.data;
    if (!triggerMsg || triggerMsg.is_revoked) {
      return NextResponse.json(
        { error: 'Không tìm thấy tin nhắn câu hỏi trong phòng.' },
        { status: 404 }
      );
    }

    // If user sent an image with their @AI question, OR replied to a message that has an image, attach it!
    let imagePathForVision: string | null = triggerMsg.image_path;
    if (!imagePathForVision && triggerMsg.reply_to_id) {
      const { data: replied } = await admin
        .from('messages')
        .select('image_path, is_revoked')
        .eq('id', triggerMsg.reply_to_id)
        .eq('room_id', roomId)
        .maybeSingle();
      if (replied && !replied.is_revoked && replied.image_path) {
        imagePathForVision = replied.image_path;
      }
    }

    let imagePayload: { mimeType: string; base64Data: string } | null = null;
    if (imagePathForVision) {
      const { data: blob } = await admin.storage
        .from('room-images')
        .download(imagePathForVision);
      if (blob) {
        const buffer = Buffer.from(await blob.arrayBuffer());
        if (buffer.length > 0 && buffer.length <= 5 * 1024 * 1024) {
          imagePayload = {
            mimeType: blob.type || inferImageMime(imagePathForVision),
            base64Data: buffer.toString('base64'),
          };
        }
      }
    }

    const recentRows = ((recentRes.data ?? []) as unknown as RawRecentMessage[])
      .filter((m) => m.id !== triggerMsg.id && Boolean(m.content))
      .reverse();

    const history: GeminiHistoryItem[] = recentRows.map((m) => {
      const isAi = isAiMessageContent(m.content);
      return {
        senderName: isAi ? AI_DISPLAY_NAME : unwrapName(m.users),
        isAi,
        text: (stripAiMessagePrefix(m.content) ?? '').slice(0, 600),
        time: formatShortTime(m.created_at),
      };
    });

    const participantNames = ((participantsRes.data ?? []) as unknown as RawParticipantRow[])
      .map((row) => unwrapName(row.users))
      .filter(Boolean);

    const spokenTranscript: GeminiSpokenItem[] = (parsed.data.spokenTranscript ?? []).slice(-40);

    // Filter validated inline audio clips and enforce a strict 3.6MB total base64 cap
    const audioClips: GeminiAudioClip[] = [];
    let totalAudioChars = 0;
    for (const clip of parsed.data.audioClips ?? []) {
      const normalizedMime = clip.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!ALLOWED_AUDIO_MIMES.has(normalizedMime)) continue;
      if (totalAudioChars + clip.base64Data.length > 3_600_000) continue;
      audioClips.push({ mimeType: normalizedMime, base64Data: clip.base64Data });
      totalAudioChars += clip.base64Data.length;
    }

    const rawPrompt = (parsed.data.prompt ?? triggerMsg.content ?? '')
      .replace(/(^|\s)@ai\b[:,-]?/gi, ' ')
      .trim();

    const geminiResult = await askGeminiAssistant({
      roomName: roomRes.data?.name ?? 'Phòng gọi With Vu',
      askerName: guard.profile.display_name,
      prompt: rawPrompt,
      participants: participantNames,
      history,
      spokenTranscript,
      audioClips,
      image: imagePayload,
    });

    if (!geminiResult.ok) {
      return NextResponse.json(
        { error: geminiResult.error },
        { status: geminiResult.status }
      );
    }

    const aiMessageId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const storedContent = formatStoredAiContent(geminiResult.text);
    const displayContent = stripAiMessagePrefix(storedContent) ?? geminiResult.text;

    const { error: insertError } = await admin.from('messages').insert({
      id: aiMessageId,
      room_id: roomId,
      sender_id: guard.profile.id,
      reply_to_id: triggerMsg.id,
      content: storedContent,
      image_path: null,
      created_at: createdAt,
    });

    if (insertError) {
      return NextResponse.json(
        { error: 'Trợ lý AI đã trả lời nhưng không thể lưu vào phòng lúc này.' },
        { status: 500 }
      );
    }

    const replyPreview: ReplyPreview = {
      id: triggerMsg.id,
      sender_name: guard.profile.display_name,
      content: triggerMsg.content,
      has_image: Boolean(triggerMsg.image_path),
      is_revoked: false,
    };

    const message: ChatMessageItem = {
      id: aiMessageId,
      room_id: roomId,
      sender_id: guard.profile.id,
      sender_name: AI_DISPLAY_NAME,
      sender_avatar_url: null,
      reply_to_id: triggerMsg.id,
      reply_preview: replyPreview,
      content: displayContent,
      image_url: null,
      is_edited: false,
      is_revoked: false,
      is_ai: true,
      reactions: [],
      created_at: createdAt,
    };

    after(async () => {
      await broadcastChannelEvent(`room:${roomId}:chat`, 'chat-updated', {
        type: 'created',
        messageId: aiMessageId,
        senderId: 'withvu-ai',
        message,
      });
    });

    return NextResponse.json({ message }, { status: 201 });
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi gọi Trợ lý AI.' },
      { status: 500 }
    );
  }
}
