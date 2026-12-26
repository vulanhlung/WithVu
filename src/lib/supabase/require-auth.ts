import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { syncAndGetUserProfile } from '@/lib/supabase/auth-helpers';
import type { UserProfile } from '@/types/database';

type GuardSuccess = { ok: true; profile: UserProfile };
type GuardFailure = { ok: false; response: NextResponse };
export type AuthGuardResult = GuardSuccess | GuardFailure;

// Short-lived in-memory profile cache (10s) to avoid redundant DB lookups on rapid API clicks.
// Immediately invalidated on profile update or admin status changes (lock/reject/approve).
const PROFILE_CACHE_TTL_MS = 10_000;
const profileCache = new Map<string, { profile: UserProfile; expiresAt: number }>();

export function invalidateProfileCache(userId?: string): void {
  if (!userId) {
    profileCache.clear();
    return;
  }
  profileCache.delete(userId);
}

export async function requireApprovedUser(): Promise<AuthGuardResult> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Vui lòng đăng nhập để tiếp tục.' },
        { status: 401 }
      ),
    };
  }

  const cached = profileCache.get(user.id);
  let profile: UserProfile | null = null;
  if (cached && cached.expiresAt > Date.now()) {
    profile = cached.profile;
  } else {
    profile = await syncAndGetUserProfile(user);
    if (profile && profile.status === 'approved') {
      profileCache.set(user.id, {
        profile,
        expiresAt: Date.now() + PROFILE_CACHE_TTL_MS,
      });
    }
  }

  if (!profile || profile.status !== 'approved') {
    profileCache.delete(user.id);
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Tài khoản chưa được phê duyệt hoặc đang bị khóa.' },
        { status: 403 }
      ),
    };
  }

  return { ok: true, profile };
}

export async function requireAdminUser(): Promise<AuthGuardResult> {
  const result = await requireApprovedUser();
  if (!result.ok) return result;

  if (result.profile.role !== 'admin') {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Chỉ quản trị viên mới có quyền thực hiện thao tác này.' },
        { status: 403 }
      ),
    };
  }

  return result;
}
