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

/**
 * Runs the SQL RPC to evict participants whose 30-second reconnect window expired,
 * and cleans up any rooms that became empty.
 */
export async function runExpiredParticipantsCleanup(): Promise<number> {
  const admin = createAdminSupabaseClient();
  const { data: emptyRooms } = await admin.rpc('cleanup_expired_participants');

  if (!Array.isArray(emptyRooms) || emptyRooms.length === 0) {
    return 0;
  }

  for (const item of emptyRooms) {
    if (item && typeof item.empty_room_id === 'string') {
      await cleanupEmptyRoom(item.empty_room_id, Boolean(item.was_temporary));
    }
  }

  return emptyRooms.length;
}
