import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { decryptSecretCode } from '@/lib/security/room-secret';

/**
 * Admin-only endpoint to retrieve the decrypted secret code of an active temporary room (REQ-134).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireAdminUser();
  if (!guard.ok) return guard.response;

  const { id: roomId } = await context.params;

  try {
    const admin = createAdminSupabaseClient();
    const { data: room } = await admin
      .from('rooms')
      .select('is_temporary, secret_code_enc')
      .eq('id', roomId)
      .maybeSingle();

    if (!room || !room.is_temporary || !room.secret_code_enc) {
      return NextResponse.json(
        { error: 'Không tìm thấy mã bí mật của phòng này.' },
        { status: 404 }
      );
    }

    const secretCode = decryptSecretCode(room.secret_code_enc);
    if (!secretCode) {
      return NextResponse.json(
        { error: 'Không thể giải mã mã bí mật.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ secretCode });
  } catch {
    return NextResponse.json({ error: 'Đã xảy ra lỗi khi lấy mã bí mật.' }, { status: 500 });
  }
}
