import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { getSiteUrl } from '@/lib/env';

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  const { id: targetUserId } = await context.params;

  try {
    const admin = createAdminSupabaseClient();
    const { data: target } = await admin
      .from('users')
      .select('email')
      .eq('id', targetUserId)
      .maybeSingle();

    if (!target?.email) {
      return NextResponse.json({ error: 'Không tìm thấy email tài khoản.' }, { status: 404 });
    }

    const { error } = await admin.auth.resetPasswordForEmail(target.email, {
      redirectTo: `${getSiteUrl()}/auth/callback?next=/reset-password`,
    });

    if (error) {
      return NextResponse.json(
        { error: 'Không thể gửi email đặt lại mật khẩu lúc này.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      message: `Đã gửi liên kết đặt lại mật khẩu tới ${target.email}.`,
    });
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi gửi yêu cầu đặt lại mật khẩu.' },
      { status: 500 }
    );
  }
}
