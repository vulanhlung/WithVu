import { after, NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { cleanupEmptyRoom } from '@/lib/rooms/cleanup';
import { fetchRoomsWithParticipants } from '@/lib/rooms/queries';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

interface LeaveRpcResult {
  ok: boolean;
  left_room_id: string | null;
  room_empty: boolean;
  was_temporary: boolean;
}

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;
  const admin = createAdminSupabaseClient();

  try {
    const { data, error } = await admin.rpc('leave_room_atomic', {
      p_user_id: guard.profile.id,
      p_room_id: roomId === 'current' ? null : roomId,
    });

    if (error || !data) {
      return NextResponse.json({ error: 'Không thể rời phòng lúc này.' }, { status: 500 });
    }

    const result = data as LeaveRpcResult;

    after(async () => {
      if (result.room_empty && result.left_room_id) {
        await cleanupEmptyRoom(result.left_room_id, Boolean(result.was_temporary));
      }
      if (result.left_room_id) {
        await broadcastWorkspaceEvent('rooms-updated', {
          roomId: result.left_room_id,
          actorId: guard.profile.id,
        });
      }
    });

    const snapshot = await fetchRoomsWithParticipants(guard.profile);
    return NextResponse.json(snapshot);
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi rời phòng.' }, { status: 500 });
  }
}
