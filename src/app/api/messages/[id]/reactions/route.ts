import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { fetchMessageReactions, isUserInRoom } from '@/lib/chat/queries';
import { isAiMessageContent } from '@/lib/ai/gemini';
import { broadcastChannelEvent } from '@/lib/supabase/realtime-server';

const reactionSchema = z.object({
  emoji: z.string().trim().min(1).max(16),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: messageId } = await context.params;

  try {
    const body = await request.json();
    const parsed = reactionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Biểu tượng cảm xúc không hợp lệ.' }, { status: 400 });
    }

    const admin = createAdminSupabaseClient();
    const { data: msg } = await admin
      .from('messages')
      .select('id, room_id, sender_id, content, is_revoked')
      .eq('id', messageId)
      .maybeSingle();

    if (!msg || msg.is_revoked) {
      return NextResponse.json(
        { error: 'Tin nhắn không tồn tại hoặc đã thu hồi.' },
        { status: 404 }
      );
    }

    // Disallow self-reactions on own normal messages (anyone may react to @AI replies)
    const isAi = isAiMessageContent(msg.content);
    if (!isAi && msg.sender_id === guard.profile.id) {
      return NextResponse.json(
        { error: 'Bạn không thể tự thả cảm xúc vào tin nhắn của chính mình.' },
        { status: 400 }
      );
    }

    const inRoom = await isUserInRoom(guard.profile.id, msg.room_id);
    if (!inRoom) {
      return NextResponse.json({ error: 'Bạn không ở trong phòng này.' }, { status: 403 });
    }

    const { data: existing } = await admin
      .from('message_reactions')
      .select('id')
      .eq('message_id', messageId)
      .eq('user_id', guard.profile.id)
      .eq('emoji', parsed.data.emoji)
      .maybeSingle();

    if (existing) {
      await admin.from('message_reactions').delete().eq('id', existing.id);
    } else {
      await admin.from('message_reactions').insert({
        message_id: messageId,
        user_id: guard.profile.id,
        emoji: parsed.data.emoji,
      });
    }

    const reactions = await fetchMessageReactions(messageId, guard.profile.id);

    after(async () => {
      await broadcastChannelEvent(`room:${msg.room_id}:chat`, 'chat-updated', {
        type: 'reaction',
        messageId,
        senderId: guard.profile.id,
        reactions,
      });
    });

    return NextResponse.json({ ok: true, reactions });
  } catch {
    return NextResponse.json({ error: 'Không thể cập nhật cảm xúc.' }, { status: 500 });
  }
}
