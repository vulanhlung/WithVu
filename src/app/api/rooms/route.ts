import { NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { runExpiredParticipantsCleanup } from '@/lib/rooms/cleanup';
import { fetchRoomsWithParticipants } from '@/lib/rooms/queries';

export async function GET() {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  try {
    await runExpiredParticipantsCleanup();
    const result = await fetchRoomsWithParticipants(guard.profile);
    return NextResponse.json(result);
  } catch {
    return NextResponse.json(
      { error: 'Không thể tải danh sách phòng lúc này.' },
      { status: 500 }
    );
  }
}
