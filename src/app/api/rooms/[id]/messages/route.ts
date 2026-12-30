import crypto from 'crypto';
import { after, NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import {
  fetchRoomMessages,
  isUserInRoom,
  validateUploadedImage,
} from '@/lib/chat/queries';
import {
  AI_DISPLAY_NAME,
  isAiMessageContent,
  stripAiMessagePrefix,
} from '@/lib/ai/gemini';
import { broadcastChannelEvent } from '@/lib/supabase/realtime-server';
import type { ChatMessageItem, ReplyPreview } from '@/types/database';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  try {
    const inRoom = await isUserInRoom(guard.profile.id, roomId);
    if (!inRoom) {
      return NextResponse.json(
        { error: 'Bạn cần ở trong phòng để xem tin nhắn.' },
        { status: 403 }
      );
    }

    const messages = await fetchRoomMessages(roomId, guard.profile.id);
    return NextResponse.json({ messages });
  } catch {
    return NextResponse.json({ error: 'Không thể tải tin nhắn của phòng.' }, { status: 500 });
  }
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
        { error: 'Bạn cần ở trong phòng để gửi tin nhắn.' },
        { status: 403 }
      );
    }

    const contentType = request.headers.get('content-type') || '';
    let textContent: string | null = null;
    let replyToId: string | null = null;
    let imagePath: string | null = null;
    let signedImageUrl: string | null = null;
    const messageId = crypto.randomUUID();
    const admin = createAdminSupabaseClient();

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const rawContent = formData.get('content');
      const rawReply = formData.get('replyToId');
      const rawImage = formData.get('image');

      if (typeof rawContent === 'string' && rawContent.trim().length > 0) {
        textContent = rawContent.trim();
      }
      if (typeof rawReply === 'string' && rawReply.trim().length > 0) {
        replyToId = rawReply.trim();
      }

      if (rawImage instanceof File && rawImage.size > 0) {
        const buffer = Buffer.from(await rawImage.arrayBuffer());
        const checked = validateUploadedImage(buffer, rawImage.type);
        if (!checked.ok) {
          return NextResponse.json({ error: checked.error }, { status: 400 });
        }

        const storagePath = `${roomId}/${messageId}.${checked.ext}`;
        const { error: uploadError } = await admin.storage
          .from('room-images')
          .upload(storagePath, buffer, {
            contentType: checked.mime,
            upsert: false,
          });

        if (uploadError) {
          return NextResponse.json(
            { error: 'Không thể tải ảnh lên lúc này. Vui lòng thử lại.' },
            { status: 500 }
          );
        }

        imagePath = storagePath;
        const { data: signed } = await admin.storage
          .from('room-images')
          .createSignedUrl(storagePath, 3600);
        signedImageUrl = signed?.signedUrl ?? null;
      }
    } else {
      const body = (await request.json().catch(() => ({}))) as {
        content?: unknown;
        replyToId?: unknown;
      };
      if (typeof body.content === 'string' && body.content.trim().length > 0) {
        textContent = body.content.trim();
      }
      if (typeof body.replyToId === 'string' && body.replyToId.trim().length > 0) {
        replyToId = body.replyToId.trim();
      }
    }

    if (textContent && isAiMessageContent(textContent)) {
      textContent = stripAiMessagePrefix(textContent)?.trim() || null;
    }

    if (!textContent && !imagePath) {
      return NextResponse.json(
        { error: 'Tin nhắn cần có nội dung văn bản hoặc hình ảnh.' },
        { status: 400 }
      );
    }

    if (textContent && textContent.length > 2000) {
      return NextResponse.json(
        { error: 'Tin nhắn văn bản tối đa 2.000 ký tự.' },
        { status: 400 }
      );
    }

    const createdAt = new Date().toISOString();

    // Insert message and (if replying) load reply preview in parallel — avoids refetching whole room history!
    const [insertRes, replyRes] = await Promise.all([
      admin.from('messages').insert({
        id: messageId,
        room_id: roomId,
        sender_id: guard.profile.id,
        reply_to_id: replyToId,
        content: textContent,
        image_path: imagePath,
        created_at: createdAt,
      }),
      replyToId
        ? admin
            .from('messages')
            .select('id, content, image_path, is_revoked, users(display_name)')
            .eq('id', replyToId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    if (insertRes.error) {
      if (imagePath) {
        await admin.storage.from('room-images').remove([imagePath]);
      }
      return NextResponse.json({ error: 'Không thể gửi tin nhắn lúc này.' }, { status: 500 });
    }

    let replyPreview: ReplyPreview | null = null;
    if (replyRes.data) {
      const target = replyRes.data as unknown as {
        id: string;
        content: string | null;
        image_path: string | null;
        is_revoked: boolean;
        users: { display_name: string } | Array<{ display_name: string }> | null;
      };
      const senderObj = Array.isArray(target.users) ? target.users[0] : target.users;
      const targetIsAi = !target.is_revoked && isAiMessageContent(target.content);
      replyPreview = {
        id: target.id,
        sender_name: targetIsAi ? AI_DISPLAY_NAME : (senderObj?.display_name ?? 'Thành viên'),
        content: target.is_revoked ? null : stripAiMessagePrefix(target.content),
        has_image: Boolean(!target.is_revoked && target.image_path),
        is_revoked: target.is_revoked,
      };
    }

    const message: ChatMessageItem = {
      id: messageId,
      room_id: roomId,
      sender_id: guard.profile.id,
      sender_name: guard.profile.display_name,
      sender_avatar_url: guard.profile.avatar_url,
      reply_to_id: replyToId,
      reply_preview: replyPreview,
      content: textContent,
      image_url: signedImageUrl,
      is_edited: false,
      is_revoked: false,
      reactions: [],
      created_at: createdAt,
    };

    after(async () => {
      await broadcastChannelEvent(`room:${roomId}:chat`, 'chat-updated', {
        type: 'created',
        messageId,
        senderId: guard.profile.id,
        message,
      });
    });

    return NextResponse.json({ message }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi gửi tin nhắn.' }, { status: 500 });
  }
}
