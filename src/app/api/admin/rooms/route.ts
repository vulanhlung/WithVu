import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { fetchRoomsWithParticipants } from '@/lib/rooms/queries';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

const createRoomSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Tên phòng phải có ít nhất 2 ký tự.')
    .max(40, 'Tên phòng tối đa 40 ký tự.'),
});

export async function GET() {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  try {
    const snapshot = await fetchRoomsWithParticipants(guard.profile);
    return NextResponse.json(snapshot);
  } catch {
    return NextResponse.json({ error: 'Không thể tải danh sách phòng.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  try {
    const body = await request.json();
    const parsed = createRoomSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Tên phòng không hợp lệ.' },
        { status: 400 }
      );
    }

    const admin = createAdminSupabaseClient();

    // Place new fixed room at the end of existing fixed rooms
    const { data: maxRow } = await admin
      .from('rooms')
      .select('sort_order')
      .eq('is_temporary', false)
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextOrder = (maxRow?.sort_order ?? 0) + 1;

    const { data: created, error } = await admin
      .from('rooms')
      .insert({
        name: parsed.data.name,
        sort_order: nextOrder,
        max_participants: 6,
        is_temporary: false,
        created_by: guard.profile.id,
      })
      .select('id, name, sort_order, max_participants, is_temporary, created_at')
      .single();

    if (error || !created) {
      return NextResponse.json({ error: 'Không thể tạo phòng mới.' }, { status: 500 });
    }

    await broadcastWorkspaceEvent('rooms-updated', { roomId: created.id });

    return NextResponse.json({ room: created }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi tạo phòng.' }, { status: 500 });
  }
}
