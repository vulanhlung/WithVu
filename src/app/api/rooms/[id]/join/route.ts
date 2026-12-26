import { after, NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { cleanupEmptyRoom } from '@/lib/rooms/cleanup';
import { fetchRoomsWithParticipants } from '@/lib/rooms/queries';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';
import {
  clearSecretAttempts,
  isSecretAttemptRateLimited,
  recordFailedSecretAttempt,
  verifySecretCode,
} from '@/lib/security/room-secret';

interface JoinRpcResult {
  ok: boolean;
  code?: 'ROOM_NOT_FOUND' | 'ROOM_FULL';
  already_in_room?: boolean;
  room_id?: string;
  prev_room_id?: string | null;
  prev_room_empty?: boolean;
  prev_room_temporary?: boolean;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;
  const admin = createAdminSupabaseClient();

  let secretCodeInput = '';
  try {
    const text = await request.text();
    if (text) {
      const parsed = JSON.parse(text) as { secretCode?: unknown };
      if (typeof parsed.secretCode === 'string') {
        secretCodeInput = parsed.secretCode.trim();
      }
    }
  } catch {
    // Allow empty body for fixed rooms
  }

  try {
    const { data: roomInfo } = await admin
      .from('rooms')
      .select('id, is_temporary, secret_code_hash')
      .eq('id', roomId)
      .maybeSingle();

    if (!roomInfo) {
      return NextResponse.json({ error: 'Phòng không tồn tại hoặc đã bị xóa.' }, { status: 404 });
    }

    // CR-01 (REQ-137 & NFR-04): Require secret code every time for non-admin joining a temporary room
    if (roomInfo.is_temporary && guard.profile.role !== 'admin') {
      if (isSecretAttemptRateLimited(guard.profile.id, roomId)) {
        return NextResponse.json(
          { error: 'Bạn đã nhập sai mã quá 5 lần. Vui lòng thử lại sau 60 giây.' },
          { status: 429 }
        );
      }

      if (!secretCodeInput) {
        return NextResponse.json(
          { error: 'Vui lòng nhập mã bí mật để vào phòng tạm thời này.', requiresSecret: true },
          { status: 403 }
        );
      }

      const valid = Boolean(
        roomInfo.secret_code_hash &&
          verifySecretCode(secretCodeInput, roomInfo.secret_code_hash)
      );

      if (!valid) {
        recordFailedSecretAttempt(guard.profile.id, roomId);
        return NextResponse.json(
          { error: 'Mã bí mật chưa chính xác. Vui lòng kiểm tra lại.' },
          { status: 403 }
        );
      }

      clearSecretAttempts(guard.profile.id, roomId);
    }

    const { data, error } = await admin.rpc('join_room_atomic', {
      p_room_id: roomId,
      p_user_id: guard.profile.id,
    });

    if (error || !data) {
      return NextResponse.json(
        { error: 'Không thể tham gia phòng lúc này. Vui lòng thử lại.' },
        { status: 500 }
      );
    }

    const result = data as JoinRpcResult;

    if (!result.ok) {
      if (result.code === 'ROOM_FULL') {
        return NextResponse.json(
          { error: 'Phòng đã đầy (6/6). Vui lòng chọn phòng khác hoặc chờ có chỗ trống.' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: 'Phòng không tồn tại hoặc đã bị xóa.' },
        { status: 404 }
      );
    }

    after(async () => {
      if (result.prev_room_empty && result.prev_room_id) {
        await cleanupEmptyRoom(result.prev_room_id, Boolean(result.prev_room_temporary));
      }
      await broadcastWorkspaceEvent('rooms-updated', {
        roomId,
        actorId: guard.profile.id,
      });
    });

    const snapshot = await fetchRoomsWithParticipants(guard.profile);
    return NextResponse.json({
      joined_room_id: roomId,
      ...snapshot,
    });
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi tham gia phòng.' },
      { status: 500 }
    );
  }
}
