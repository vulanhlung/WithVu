import { createAdminSupabaseClient } from '@/lib/supabase/admin';

/**
 * Deletes all ephemeral messages, attached storage image files in `room-images`,
 * and removes the room itself if it is a temporary room (REQ-068, 124, 138).
 */
export async function cleanupEmptyRoom(roomId: string, deleteIfTemporary = true): Promise<void> {
  const admin = createAdminSupabaseClient();

  // Collect any image paths belonging to messages in this room
  const { data: imageRows } = await admin
    .from('messages')
    .select('image_path')
    .eq('room_id', roomId)
    .not('image_path', 'is', null);

  const paths = (imageRows ?? [])
    .map((row) => row.image_path)
    .filter((p): p is string => typeof p === 'string' && p.length > 0);

  if (paths.length > 0) {
    await admin.storage.from('room-images').remove(paths);
  }

  // Delete all messages (message_reactions cascade automatically)
  await admin.from('messages').delete().eq('room_id', roomId);

  // If this is a temporary room and now empty, remove the room permanently
  if (deleteIfTemporary) {
    const { data: room } = await admin
      .from('rooms')
      .select('is_temporary')
      .eq('id', roomId)
      .maybeSingle();

    if (room?.is_temporary) {
      await admin.from('rooms').delete().eq('id', roomId);
    }
  }
}

const STALE_CONNECTED_TIMEOUT_MS = 180_000; // 3 min grace (handles Android/iOS 60s background timer throttling)

/**
 * Evicts both:
 * 1. Participants stuck in 'reconnecting' for >30s (via SQL RPC).
 * 2. Ghost 'connected' participants whose tab crashed or closed without reaching /leave
 *    (no heartbeat for >60s, tracked via disconnected_at / joined_at).
 * Cleans up any rooms that became empty as a result.
 */
export async function runExpiredParticipantsCleanup(): Promise<number> {
  const admin = createAdminSupabaseClient();
  let evictedRoomsCount = 0;

  // 1. Evict expired 30s reconnecting slots
  const { data: emptyRooms } = await admin.rpc('cleanup_expired_participants');

  if (Array.isArray(emptyRooms) && emptyRooms.length > 0) {
    for (const item of emptyRooms) {
      if (item && typeof item.empty_room_id === 'string') {
        await cleanupEmptyRoom(item.empty_room_id, Boolean(item.was_temporary));
        evictedRoomsCount += 1;
      }
    }
  }

  // 2. Evict ghost 'connected' participants who stopped sending 15s heartbeats (>60s stale)
  const { data: connectedRows } = await admin
    .from('room_participants')
    .select('id, room_id, joined_at, disconnected_at')
    .eq('connection_status', 'connected');

  const now = Date.now();
  const staleRows = (connectedRows ?? []).filter((row) => {
    const lastAliveIso = row.disconnected_at ?? row.joined_at;
    const lastAliveMs = Date.parse(lastAliveIso);
    return Number.isFinite(lastAliveMs) && now - lastAliveMs > STALE_CONNECTED_TIMEOUT_MS;
  });

  if (staleRows.length > 0) {
    const staleIds = staleRows.map((r) => r.id);
    const affectedRoomIds = Array.from(new Set(staleRows.map((r) => r.room_id)));

    await admin.from('room_participants').delete().in('id', staleIds);
    evictedRoomsCount += staleIds.length;

    for (const roomId of affectedRoomIds) {
      const { count } = await admin
        .from('room_participants')
        .select('id', { count: 'exact', head: true })
        .eq('room_id', roomId);

      if ((count ?? 0) === 0) {
        await cleanupEmptyRoom(roomId, true);
      }
    }
  }

  return evictedRoomsCount;
}
