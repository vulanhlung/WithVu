import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { cleanupEmptyRoom } from '@/lib/rooms/cleanup';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

const kickSchema = z.object({
  userId: z.string().uuid('Mã thành viên không hợp lệ.'),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  try {
    const body = await request.json();
    const parsed = kickSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Yêu cầu không hợp lệ.' },
        { status: 400 }
      );
    }

    const { userId } = parsed.data;
    const admin = createAdminSupabaseClient();

    const { data, error } = await admin.rpc('leave_room_atomic', {
      p_user_id: userId,
      p_room_id: roomId,
    });

    if (error || !data) {
      return NextResponse.json({ error: 'Không thể mời thành viên ra khỏi phòng.' }, { status: 500 });
    }

    const result = data as {
      left_room_id: string | null;
      room_empty: boolean;
      was_temporary: boolean;
    };

    if (result.room_empty && result.left_room_id) {
      await cleanupEmptyRoom(result.left_room_id, Boolean(result.was_temporary));
    }

    await broadcastWorkspaceEvent('force-kick', {
      targetUserId: userId,
      roomId,
      reason: 'Bạn đã được Hoàng Vũ mời ra khỏi phòng.',
    });
    await broadcastWorkspaceEvent('rooms-updated', { roomId });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi mời thành viên ra khỏi phòng.' },
      { status: 500 }
    );
  }
}
