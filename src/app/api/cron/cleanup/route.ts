import { NextResponse } from 'next/server';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { cleanupEmptyRoom, runExpiredParticipantsCleanup } from '@/lib/rooms/cleanup';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';

function isAuthorizedCron(request: Request): boolean {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) return true; // Local dev fallback when CRON_SECRET is unset
  const authHeader = request.headers.get('authorization');
  const cronHeader = request.headers.get('x-cron-secret');
  return authHeader === `Bearer ${expected}` || cronHeader === expected;
}

/**
 * Tier-2 Zero-Orphan Cleanup Cron (REQ-068, 124, 138, NFR-05):
 * 1. Evicts participants stuck in 'reconnecting' > 30s and cleans emptied rooms.
 * 2. Deletes any stranded temporary rooms with 0 participants older than 30s.
 * 3. Sweeps orphan messages and storage folders in `room-images` for empty rooms.
 */
async function executeCleanup(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: 'Unauthorized cron request.' }, { status: 401 });
  }

  try {
    const admin = createAdminSupabaseClient();

    // 1. Evict expired 30s reconnecting participants
    const expiredCleaned = await runExpiredParticipantsCleanup();

    // 2. Find all rooms and active participant counts
    const [{ data: allRooms }, { data: activeParts }] = await Promise.all([
      admin.from('rooms').select('id, is_temporary, created_at'),
      admin.from('room_participants').select('room_id'),
    ]);

    const occupiedRoomIds = new Set((activeParts ?? []).map((p) => p.room_id));
    const cutoff = Date.now() - 30_000;
    let emptyRoomsSwept = 0;

    for (const room of allRooms ?? []) {
      if (occupiedRoomIds.has(room.id)) continue;
      const isOldEnoughTemp =
        room.is_temporary && new Date(room.created_at).getTime() < cutoff;
      await cleanupEmptyRoom(room.id, isOldEnoughTemp);
      emptyRoomsSwept += 1;
    }

    // 3. Sweep orphan top-level room folders in `room-images` Storage
    let orphanFilesRemoved = 0;
    const { data: folders } = await admin.storage.from('room-images').list('', { limit: 100 });
    for (const folder of folders ?? []) {
      if (!folder.name || occupiedRoomIds.has(folder.name)) continue;
      const { data: files } = await admin.storage
        .from('room-images')
        .list(folder.name, { limit: 100 });
      const paths = (files ?? [])
        .filter((f) => Boolean(f.name))
        .map((f) => `${folder.name}/${f.name}`);
      if (paths.length > 0) {
        await admin.storage.from('room-images').remove(paths);
        orphanFilesRemoved += paths.length;
      }
    }

    if (expiredCleaned > 0 || emptyRoomsSwept > 0) {
      await broadcastWorkspaceEvent('rooms-updated', {});
    }

    return NextResponse.json({
      ok: true,
      expiredCleaned,
      emptyRoomsSwept,
      orphanFilesRemoved,
      timestamp: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json({ ok: false, error: 'Cleanup failed' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return executeCleanup(request);
}

export async function GET(request: Request) {
  return executeCleanup(request);
}
