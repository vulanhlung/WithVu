import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { syncAndGetUserProfile } from '@/lib/supabase/auth-helpers';

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = searchParams.get('next');

  if (code) {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error && data.user) {
      const profile = await syncAndGetUserProfile(data.user);

      // Password recovery redirect if explicitly requested
      if (next && next.startsWith('/reset-password')) {
        return NextResponse.redirect(`${origin}${next}`);
      }

      if (profile?.status === 'approved') {
        return NextResponse.redirect(`${origin}/`);
      }
      return NextResponse.redirect(`${origin}/waiting`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
}
