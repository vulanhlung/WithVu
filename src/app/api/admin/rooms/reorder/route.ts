import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

const reorderSchema = z.object({
  roomIds: z.array(z.string().uuid()).min(1),
});

export async function PATCH(request: Request) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  try {
    const body = await request.json();
    const parsed = reorderSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Danh sách thứ tự phòng không hợp lệ.' }, { status: 400 });
    }

    const admin = createAdminSupabaseClient();

    // Update each room's sort_order sequentially (1-based)
    await Promise.all(
      parsed.data.roomIds.map((roomId, index) =>
        admin
          .from('rooms')
          .update({ sort_order: index + 1 })
          .eq('id', roomId)
          .eq('is_temporary', false)
      )
    );

    await broadcastWorkspaceEvent('rooms-updated', {});
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Không thể lưu thứ tự phòng.' }, { status: 500 });
  }
}
