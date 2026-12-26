import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import type {
  ApprovedMemberSummary,
  RoomParticipantSummary,
  RoomWithParticipants,
  UserProfile,
} from '@/types/database';

interface RawParticipantRow {
  room_id: string;
  user_id: string;
  connection_status: 'connected' | 'reconnecting';
  is_screen_sharing: boolean;
  joined_at: string;
  users:
    | {
        display_name: string;
        avatar_url: string | null;
        role: 'admin' | 'member';
      }
    | Array<{
        display_name: string;
        avatar_url: string | null;
        role: 'admin' | 'member';
      }>
    | null;
}

function unwrapUser(row: RawParticipantRow['users']) {
  if (!row) return null;
  return Array.isArray(row) ? (row[0] ?? null) : row;
}

/**
 * Fetches all rooms with participant counts and member lists.
 * Enforces REQ-136: hides member list inside temporary rooms for anyone who is
 * neither Admin nor currently participating in that temporary room.
 */
export async function fetchRoomsWithParticipants(
  viewer: Pick<UserProfile, 'id' | 'role'>
): Promise<{ rooms: RoomWithParticipants[]; currentRoomId: string | null }> {
  const admin = createAdminSupabaseClient();

  const [{ data: roomRows }, { data: participantRows }] = await Promise.all([
    admin
      .from('rooms')
      .select('id, name, sort_order, max_participants, is_temporary, created_at')
      .order('is_temporary', { ascending: true })
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    admin
      .from('room_participants')
      .select(
        'room_id, user_id, connection_status, is_screen_sharing, joined_at, users(display_name, avatar_url, role)'
      )
      .order('joined_at', { ascending: true }),
  ]);

  const participantsByRoom = new Map<string, RoomParticipantSummary[]>();
  let currentRoomId: string | null = null;

  for (const row of (participantRows ?? []) as unknown as RawParticipantRow[]) {
    if (row.user_id === viewer.id) {
      currentRoomId = row.room_id;
    }
    const u = unwrapUser(row.users);
    if (!u) continue;

    const list = participantsByRoom.get(row.room_id) ?? [];
    list.push({
      user_id: row.user_id,
      display_name: u.display_name,
      avatar_url: u.avatar_url,
      role: u.role,
      connection_status: row.connection_status,
      is_screen_sharing: row.is_screen_sharing,
      joined_at: row.joined_at,
    });
    participantsByRoom.set(row.room_id, list);
  }

  const rooms: RoomWithParticipants[] = (roomRows ?? []).map((room) => {
    const allMembers = participantsByRoom.get(room.id) ?? [];
    const viewerIsInThisRoom = currentRoomId === room.id;
    const hideMembers = room.is_temporary && viewer.role !== 'admin' && !viewerIsInThisRoom;

    return {
      id: room.id,
      name: room.name,
      sort_order: room.sort_order,
      max_participants: room.max_participants,
      is_temporary: room.is_temporary,
      created_at: room.created_at,
      participant_count: allMembers.length,
      participants: hideMembers ? [] : allMembers,
      participants_hidden: hideMembers,
    };
  });

  return { rooms, currentRoomId };
}

/**
 * Fetches approved members with their live room/call status for the right-hand MemberList.
 * Enforces REQ-136 privacy: if a member is inside a temporary room and the viewer is outside
 * (and not Admin), shows "Đang gọi" without leaking the temporary room's name or ID.
 */
export async function fetchApprovedMembers(
  viewer: Pick<UserProfile, 'id' | 'role'>
): Promise<ApprovedMemberSummary[]> {
  const admin = createAdminSupabaseClient();

  const [{ data: members }, { data: participants }, { data: rooms }] = await Promise.all([
    admin
      .from('users')
      .select('id, display_name, avatar_url, role')
      .eq('status', 'approved')
      .order('role', { ascending: true })
      .order('display_name', { ascending: true }),
    admin
      .from('room_participants')
      .select('room_id, user_id, is_screen_sharing'),
    admin.from('rooms').select('id, name, is_temporary'),
  ]);

  const roomMap = new Map<string, { name: string; is_temporary: boolean }>();
  for (const r of rooms ?? []) {
    roomMap.set(r.id, { name: r.name, is_temporary: r.is_temporary });
  }

  const partMap = new Map<string, { room_id: string; is_screen_sharing: boolean }>();
  let viewerRoomId: string | null = null;
  for (const p of participants ?? []) {
    partMap.set(p.user_id, {
      room_id: p.room_id,
      is_screen_sharing: p.is_screen_sharing,
    });
    if (p.user_id === viewer.id) {
      viewerRoomId = p.room_id;
    }
  }

  return (members ?? []).map((m) => {
    const part = partMap.get(m.id);
    if (!part) {
      return {
        id: m.id,
        display_name: m.display_name,
        avatar_url: m.avatar_url,
        role: m.role,
        in_room_id: null,
        in_room_name: null,
        in_temporary_room: false,
        is_screen_sharing: false,
      };
    }

    const room = roomMap.get(part.room_id);
    const isTemp = Boolean(room?.is_temporary);
    const hideRoomDetails = isTemp && viewer.role !== 'admin' && viewerRoomId !== part.room_id;

    return {
      id: m.id,
      display_name: m.display_name,
      avatar_url: m.avatar_url,
      role: m.role,
      in_room_id: hideRoomDetails ? 'hidden-temp' : part.room_id,
      in_room_name: hideRoomDetails ? null : (room?.name ?? null),
      in_temporary_room: isTemp,
      is_screen_sharing: part.is_screen_sharing,
    };
  });
}
