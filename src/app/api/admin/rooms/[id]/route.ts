import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { cleanupEmptyRoom } from '@/lib/rooms/cleanup';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

const renameRoomSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Tên phòng phải có ít nhất 2 ký tự.')
    .max(40, 'Tên phòng tối đa 40 ký tự.'),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  try {
    const body = await request.json();
    const parsed = renameRoomSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Tên phòng không hợp lệ.' },
        { status: 400 }
      );
    }

    const admin = createAdminSupabaseClient();
    const { data: updated, error } = await admin
      .from('rooms')
      .update({ name: parsed.data.name })
      .eq('id', roomId)
      .select('id, name, sort_order, max_participants, is_temporary, created_at')
      .maybeSingle();

    if (error || !updated) {
      return NextResponse.json(
        { error: 'Không tìm thấy phòng hoặc không thể đổi tên.' },
        { status: 404 }
      );
    }

    await broadcastWorkspaceEvent('rooms-updated', { roomId });
    return NextResponse.json({ room: updated });
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi đổi tên phòng.' }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  try {
    const admin = createAdminSupabaseClient();

    // Notify any active participants before removing the room
    const { data: activeParticipants } = await admin
      .from('room_participants')
      .select('user_id')
      .eq('room_id', roomId);

    // Wipe ephemeral messages and storage images first
    await cleanupEmptyRoom(roomId, false);

    // Delete room (cascades room_participants and remaining records)
    const { error } = await admin.from('rooms').delete().eq('id', roomId);
    if (error) {
      return NextResponse.json({ error: 'Không thể xóa phòng lúc này.' }, { status: 500 });
    }

    for (const p of activeParticipants ?? []) {
      await broadcastWorkspaceEvent('force-kick', {
        targetUserId: p.user_id,
        roomId,
        reason: 'Phòng bạn đang tham gia đã bị quản trị viên xóa.',
      });
    }

    await broadcastWorkspaceEvent('rooms-updated', { roomId });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi xóa phòng.' }, { status: 500 });
  }
}
