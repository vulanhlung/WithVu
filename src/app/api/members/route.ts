import { NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { fetchApprovedMembers } from '@/lib/rooms/queries';

export async function GET() {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  try {
    const members = await fetchApprovedMembers(guard.profile);
    return NextResponse.json({ members });
  } catch {
    return NextResponse.json(
      { error: 'Không thể tải danh sách thành viên.' },
      { status: 500 }
    );
  }
}
