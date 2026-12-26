import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import type { UserProfile } from '@/types/database';

export async function GET(request: Request) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  const status = searchParams.get('status');
  const q = searchParams.get('q')?.trim().toLowerCase() ?? '';

  try {
    const admin = createAdminSupabaseClient();
    let query = admin
      .from('users')
      .select('*')
      .order('created_at', { ascending: false });

    if (status && ['pending', 'approved', 'rejected', 'locked'].includes(status)) {
      query = query.eq('status', status);
    }

    const { data, error } = await query.returns<UserProfile[]>();
    if (error) {
      return NextResponse.json(
        { error: 'Không thể tải danh sách tài khoản.' },
        { status: 500 }
      );
    }

    let users = data ?? [];
    if (q) {
      users = users.filter(
        (u) =>
          u.display_name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q)
      );
    }

    // Sort pending accounts to the top for fast review
    const orderWeight: Record<UserProfile['status'], number> = {
      pending: 0,
      approved: 1,
      locked: 2,
      rejected: 3,
    };
    users.sort((a, b) => orderWeight[a.status] - orderWeight[b.status]);

    return NextResponse.json({ users });
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi tải danh sách thành viên.' },
      { status: 500 }
    );
  }
}
