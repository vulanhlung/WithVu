import type { User } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import type { UserProfile } from '@/types/database';

/**
 * Ensures the authenticated user has a profile row in public.users,
 * promotes the configured unique ADMIN_EMAIL to admin + approved,
 * and returns the up-to-date UserProfile.
 */
export async function syncAndGetUserProfile(authUser: User): Promise<UserProfile | null> {
  const supabase = await createServerSupabaseClient();
  const { data: existing } = await supabase
    .from('users')
    .select('*')
    .eq('id', authUser.id)
    .maybeSingle<UserProfile>();

  const configuredAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const userEmail = authUser.email?.trim().toLowerCase() ?? '';
  const isConfiguredAdmin = Boolean(configuredAdminEmail && userEmail === configuredAdminEmail);

  // If the profile row does not exist yet or needs automatic admin promotion, use Service Role
  if (!existing || (isConfiguredAdmin && (existing.role !== 'admin' || existing.status !== 'approved'))) {
    if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
      const adminClient = createAdminSupabaseClient();

      if (!existing) {
        const meta = authUser.user_metadata ?? {};
        const rawName = String(
          meta.display_name || meta.full_name || meta.name || userEmail.split('@')[0] || 'Thành viên'
        ).trim();
        const displayName = rawName.length >= 2 ? rawName.slice(0, 40) : 'Thành viên';
        const avatarUrl =
          typeof meta.avatar_url === 'string'
            ? meta.avatar_url
            : typeof meta.picture === 'string'
              ? meta.picture
              : null;

        const { data: created } = await adminClient
          .from('users')
          .upsert(
            {
              id: authUser.id,
              email: userEmail,
              display_name: displayName,
              avatar_url: avatarUrl,
              role: isConfiguredAdmin ? 'admin' : 'member',
              status: isConfiguredAdmin ? 'approved' : 'pending',
            },
            { onConflict: 'id' }
          )
          .select('*')
          .single<UserProfile>();

        return created ?? null;
      }

      if (isConfiguredAdmin && (existing.role !== 'admin' || existing.status !== 'approved')) {
        const { data: promoted } = await adminClient
          .from('users')
          .update({ role: 'admin', status: 'approved' })
          .eq('id', authUser.id)
          .select('*')
          .single<UserProfile>();

        return promoted ?? existing;
      }
    }
  }

  return existing ?? null;
}

export async function getCurrentSessionAndProfile() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { user: null, profile: null };
  }

  const profile = await syncAndGetUserProfile(user);
  return { user, profile };
}
