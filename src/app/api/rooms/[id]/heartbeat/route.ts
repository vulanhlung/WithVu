import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { runExpiredParticipantsCleanup } from '@/lib/rooms/cleanup';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

const heartbeatSchema = z.object({
  action: z.enum(['ping', 'reconnecting']).default('ping'),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  let action: 'ping' | 'reconnecting' = 'ping';
  try {
    const text = await request.text();
    if (text) {
      const parsed = heartbeatSchema.safeParse(JSON.parse(text));
      if (parsed.success) {
        action = parsed.data.action;
      }
    }
  } catch {
    // Allow empty POST body from sendBeacon / simple pings
  }

  const admin = createAdminSupabaseClient();

  try {
    const cleanedCount = await runExpiredParticipantsCleanup();

    if (action === 'reconnecting') {
      await admin
        .from('room_participants')
        .update({
          connection_status: 'reconnecting',
          disconnected_at: new Date().toISOString(),
        })
        .eq('room_id', roomId)
        .eq('user_id', guard.profile.id);
    } else {
      // Stamp disconnected_at as last-alive heartbeat timestamp while connection_status = 'connected'
      // (cleanup_expired_participants RPC only checks 'reconnecting', while ghost sweep checks >60s stale)
      await admin
        .from('room_participants')
        .update({
          connection_status: 'connected',
          disconnected_at: new Date().toISOString(),
        })
        .eq('room_id', roomId)
        .eq('user_id', guard.profile.id);
    }

    if (cleanedCount > 0) {
      await broadcastWorkspaceEvent('rooms-updated', { roomId });
    }

    return NextResponse.json({ ok: true, action });
  } catch {
    return NextResponse.json({ error: 'Không thể cập nhật tín hiệu phòng.' }, { status: 500 });
  }
}
