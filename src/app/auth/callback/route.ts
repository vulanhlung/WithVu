import { after, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { syncAndGetUserProfile } from '@/lib/supabase/auth-helpers';
import { broadcastChannelEvent } from '@/lib/supabase/realtime-server';

function resolveRedirectOrigin(request: Request): string {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get('x-forwarded-host');
  const forwardedProto = request.headers.get('x-forwarded-proto') || 'https';
  if (forwardedHost && process.env.NODE_ENV === 'production') {
    return `${forwardedProto}://${forwardedHost}`;
  }
  return url.origin;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const origin = resolveRedirectOrigin(request);
  const code = searchParams.get('code');
  const next = searchParams.get('next');
  const oauthError = searchParams.get('error_description') || searchParams.get('error');

  if (oauthError) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent(oauthError)}`
    );
  }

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

      // Notify Admin's live member dashboard when a new Google signup enters pending queue
      if (profile?.status === 'pending') {
        after(async () => {
          await broadcastChannelEvent('workspace:presence', 'users-updated', {
            actorId: profile.id,
          });
        });
      }

      return NextResponse.redirect(`${origin}/waiting`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
}
