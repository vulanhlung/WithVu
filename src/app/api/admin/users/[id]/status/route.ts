import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser, invalidateProfileCache } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { cleanupEmptyRoom } from '@/lib/rooms/cleanup';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';
import type { UserProfile } from '@/types/database';

const statusSchema = z.object({
  status: z.enum(['approved', 'rejected', 'locked']),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  const { id: targetUserId } = await context.params;

  try {
    const body = await request.json();
    const parsed = statusSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Trạng thái tài khoản không hợp lệ.' },
        { status: 400 }
      );
    }

    // Never allow self-locking or demoting the unique Admin (REQ-015)
    if (targetUserId === guard.profile.id) {
      return NextResponse.json(
        { error: 'Không thể tự thay đổi trạng thái của tài khoản quản trị viên duy nhất.' },
        { status: 400 }
      );
    }

    const admin = createAdminSupabaseClient();
    const { data: targetUser } = await admin
      .from('users')
      .select('*')
      .eq('id', targetUserId)
      .maybeSingle<UserProfile>();

    if (!targetUser) {
      return NextResponse.json({ error: 'Không tìm thấy tài khoản.' }, { status: 404 });
    }

    if (targetUser.role === 'admin') {
      return NextResponse.json(
        { error: 'Không thể khóa tài khoản quản trị viên.' },
        { status: 400 }
      );
    }

    const nextStatus = parsed.data.status;
    const { data: updated, error: updateError } = await admin
      .from('users')
      .update({ status: nextStatus })
      .eq('id', targetUserId)
      .select('*')
      .single<UserProfile>();

    if (updateError || !updated) {
      return NextResponse.json(
        { error: 'Không thể cập nhật trạng thái tài khoản.' },
        { status: 500 }
      );
    }

    invalidateProfileCache(targetUserId);

    // If locked or rejected: immediately remove from any active room & force logout (REQ-084, 127)
    if (nextStatus === 'locked' || nextStatus === 'rejected') {
      const { data: leaveData } = await admin.rpc('leave_room_atomic', {
        p_user_id: targetUserId,
        p_room_id: null,
      });

      const leaveResult = leaveData as {
        left_room_id?: string | null;
        room_empty?: boolean;
        was_temporary?: boolean;
      } | null;

      after(async () => {
        if (leaveResult?.room_empty && leaveResult.left_room_id) {
          await cleanupEmptyRoom(leaveResult.left_room_id, Boolean(leaveResult.was_temporary));
        }
        await broadcastWorkspaceEvent('force-logout', {
          targetUserId,
          reason:
            nextStatus === 'locked'
              ? 'Tài khoản của bạn đã bị khóa bởi quản trị viên.'
              : 'Yêu cầu tham gia của bạn đã bị từ chối.',
        });
        if (leaveResult?.left_room_id) {
          await broadcastWorkspaceEvent('rooms-updated', { roomId: leaveResult.left_room_id });
        }
        await broadcastWorkspaceEvent('users-updated', { targetUserId, status: nextStatus });
      });
    } else {
      after(async () => {
        await broadcastWorkspaceEvent('users-updated', { targetUserId, status: nextStatus });
      });
    }

    return NextResponse.json({ user: updated });
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi cập nhật trạng thái tài khoản.' },
      { status: 500 }
    );
  }
}
