import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import {
  encryptSecretCode,
  generateSecretCode,
  hashSecretCode,
  normalizeSecretCode,
} from '@/lib/security/room-secret';
import { cleanupEmptyRoom } from '@/lib/rooms/cleanup';
import { fetchRoomsWithParticipants } from '@/lib/rooms/queries';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

const createTempRoomSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Tên phòng tạm thời phải có ít nhất 2 ký tự.')
    .max(40, 'Tên phòng tạm thời tối đa 40 ký tự.')
    .optional(),
  secretCode: z
    .string()
    .trim()
    .min(4, 'Mã bí mật phải có ít nhất 4 ký tự.')
    .max(20, 'Mã bí mật tối đa 20 ký tự.')
    .optional(),
});

/**
 * CR-01 (REQ-133, 134, 135): Admin creates a temporary secret room and is
 * automatically moved into it immediately.
 */
export async function POST(request: Request) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  try {
    const body = await request.json().catch(() => ({}));
    const parsed = createTempRoomSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Thông tin phòng tạm thời không hợp lệ.' },
        { status: 400 }
      );
    }

    const roomName = parsed.data.name || 'Phòng Bí Mật';
    const secretCode = parsed.data.secretCode
      ? normalizeSecretCode(parsed.data.secretCode)
      : generateSecretCode(6);

    const admin = createAdminSupabaseClient();

    const { data: createdRoom, error: createError } = await admin
      .from('rooms')
      .insert({
        name: roomName,
        sort_order: 9999,
        max_participants: 6,
        is_temporary: true,
        secret_code_hash: hashSecretCode(secretCode),
        secret_code_enc: encryptSecretCode(secretCode),
        created_by: guard.profile.id,
      })
      .select('id, name, sort_order, max_participants, is_temporary, created_at')
      .single();

    if (createError || !createdRoom) {
      return NextResponse.json(
        { error: 'Không thể tạo phòng tạm thời lúc này.' },
        { status: 500 }
      );
    }

    // Auto-join Admin immediately (leaving any previous room atomically per REQ-135)
    const { data: joinData, error: joinError } = await admin.rpc('join_room_atomic', {
      p_room_id: createdRoom.id,
      p_user_id: guard.profile.id,
    });

    if (joinError || !joinData?.ok) {
      await admin.from('rooms').delete().eq('id', createdRoom.id);
      return NextResponse.json(
        { error: 'Không thể tự động vào phòng tạm thời vừa tạo.' },
        { status: 500 }
      );
    }

    if (joinData.prev_room_empty && joinData.prev_room_id) {
      await cleanupEmptyRoom(joinData.prev_room_id, Boolean(joinData.prev_room_temporary));
    }

    await broadcastWorkspaceEvent('rooms-updated', { roomId: createdRoom.id });

    const snapshot = await fetchRoomsWithParticipants(guard.profile);
    return NextResponse.json(
      {
        room: createdRoom,
        secretCode,
        joined_room_id: createdRoom.id,
        ...snapshot,
      },
      { status: 201 }
    );
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi tạo phòng tạm thời.' },
      { status: 500 }
    );
  }
}
