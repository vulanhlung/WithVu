import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

const mediaStateSchema = z.object({
  isScreenSharing: z.boolean(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  try {
    const body = await request.json();
    const parsed = mediaStateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Trạng thái phát màn hình không hợp lệ.' }, { status: 400 });
    }

    const admin = createAdminSupabaseClient();
    await admin
      .from('room_participants')
      .update({ is_screen_sharing: parsed.data.isScreenSharing })
      .eq('room_id', roomId)
      .eq('user_id', guard.profile.id);

    await broadcastWorkspaceEvent('rooms-updated', { roomId });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: 'Không thể cập nhật trạng thái phát màn hình.' },
      { status: 500 }
    );
  }
}
