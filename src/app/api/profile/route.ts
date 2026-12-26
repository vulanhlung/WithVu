import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireApprovedUser, invalidateProfileCache } from '@/lib/supabase/require-auth';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { broadcastWorkspaceEvent } from '@/lib/supabase/realtime-server';
import type { UserProfile } from '@/types/database';

const updateProfileSchema = z.object({
  display_name: z
    .string()
    .trim()
    .min(2, 'Tên hiển thị phải có ít nhất 2 ký tự.')
    .max(40, 'Tên hiển thị tối đa 40 ký tự.')
    .optional(),
  avatar_url: z.string().url('Đường dẫn ảnh đại diện không hợp lệ.').nullable().optional(),
  previous_avatar_path: z.string().nullable().optional(),
});

export async function PATCH(request: Request) {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  try {
    const body = await request.json();
    const parsed = updateProfileSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Dữ liệu hồ sơ không hợp lệ.' },
        { status: 400 }
      );
    }

    const adminClient = createAdminSupabaseClient();

    const updates: Partial<UserProfile> = {
      profile_customized: true,
    };

    if (parsed.data.display_name !== undefined) {
      updates.display_name = parsed.data.display_name;
    }
    if (parsed.data.avatar_url !== undefined) {
      updates.avatar_url = parsed.data.avatar_url;
    }

    const { data: updated, error: updateError } = await adminClient
      .from('users')
      .update(updates)
      .eq('id', guard.profile.id)
      .select('*')
      .single<UserProfile>();

    if (updateError || !updated) {
      return NextResponse.json(
        { error: 'Không thể cập nhật hồ sơ lúc này. Vui lòng thử lại.' },
        { status: 500 }
      );
    }

    invalidateProfileCache(guard.profile.id);

    const prevPath = parsed.data.previous_avatar_path;
    const userId = guard.profile.id;

    // Broadcast to all connected clients & remove old avatar in background without blocking HTTP response
    after(async () => {
      if (prevPath && prevPath.startsWith(`${userId}/`)) {
        await adminClient.storage.from('avatars').remove([prevPath]).catch(() => {});
      }
      await Promise.all([
        broadcastWorkspaceEvent('users-updated', { actorId: userId, userId }),
        broadcastWorkspaceEvent('rooms-updated', { actorId: userId, userId }),
      ]);
    });

    return NextResponse.json({ profile: updated });
  } catch {
    return NextResponse.json(
      { error: 'Đã xảy ra lỗi khi cập nhật hồ sơ.' },
      { status: 500 }
    );
  }
}
