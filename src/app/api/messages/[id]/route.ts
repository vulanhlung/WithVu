import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { isUserInRoom } from '@/lib/chat/queries';
import { isAiMessageContent, stripAiMessagePrefix } from '@/lib/ai/gemini';
import { broadcastChannelEvent } from '@/lib/supabase/realtime-server';

const editSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Nội dung tin nhắn không được để trống.')
    .max(2000, 'Tin nhắn tối đa 2.000 ký tự.'),
});

/** Edit own text message (REQ-071). */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: messageId } = await context.params;

  try {
    const body = await request.json();
    const parsed = editSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Nội dung không hợp lệ.' },
        { status: 400 }
      );
    }

    const admin = createAdminSupabaseClient();
    const { data: existing } = await admin
      .from('messages')
      .select('id, room_id, sender_id, content, is_revoked')
      .eq('id', messageId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: 'Không tìm thấy tin nhắn.' }, { status: 404 });
    }
    if (isAiMessageContent(existing.content)) {
      return NextResponse.json(
        { error: 'Không thể chỉnh sửa tin nhắn của Trợ lý AI.' },
        { status: 400 }
      );
    }
    if (existing.sender_id !== guard.profile.id) {
      return NextResponse.json(
        { error: 'Bạn chỉ có thể chỉnh sửa tin nhắn của chính mình.' },
        { status: 403 }
      );
    }
    if (existing.is_revoked) {
      return NextResponse.json(
        { error: 'Không thể chỉnh sửa tin nhắn đã thu hồi.' },
        { status: 400 }
      );
    }

    const inRoom = await isUserInRoom(guard.profile.id, existing.room_id);
    if (!inRoom) {
      return NextResponse.json({ error: 'Bạn không còn ở trong phòng này.' }, { status: 403 });
    }

    const sanitizedContent =
      stripAiMessagePrefix(parsed.data.content)?.trim() || parsed.data.content;

    const { error } = await admin
      .from('messages')
      .update({
        content: sanitizedContent,
        is_edited: true,
      })
      .eq('id', messageId);

    if (error) {
      return NextResponse.json({ error: 'Không thể sửa tin nhắn lúc này.' }, { status: 500 });
    }

    await broadcastChannelEvent(`room:${existing.room_id}:chat`, 'chat-updated', {
      type: 'edited',
      messageId,
      senderId: guard.profile.id,
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi sửa tin nhắn.' }, { status: 500 });
  }
}

/** Revoke own message (REQ-070) and delete original image file if attached. */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: messageId } = await context.params;

  try {
    const admin = createAdminSupabaseClient();
    const { data: existing } = await admin
      .from('messages')
      .select('id, room_id, sender_id, image_path')
      .eq('id', messageId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: 'Không tìm thấy tin nhắn.' }, { status: 404 });
    }
    if (existing.sender_id !== guard.profile.id) {
      return NextResponse.json(
        { error: 'Bạn chỉ có thể thu hồi tin nhắn của chính mình.' },
        { status: 403 }
      );
    }

    const inRoom = await isUserInRoom(guard.profile.id, existing.room_id);
    if (!inRoom) {
      return NextResponse.json({ error: 'Bạn không còn ở trong phòng này.' }, { status: 403 });
    }

    if (existing.image_path) {
      await admin.storage.from('room-images').remove([existing.image_path]);
    }

    const { error } = await admin
      .from('messages')
      .update({
        content: null,
        image_path: null,
        is_revoked: true,
      })
      .eq('id', messageId);

    if (error) {
      return NextResponse.json({ error: 'Không thể thu hồi tin nhắn lúc này.' }, { status: 500 });
    }

    await broadcastChannelEvent(`room:${existing.room_id}:chat`, 'chat-updated', {
      type: 'revoked',
      messageId,
      senderId: guard.profile.id,
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi thu hồi tin nhắn.' }, { status: 500 });
  }
}
