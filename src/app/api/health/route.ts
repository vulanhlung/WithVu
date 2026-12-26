import { NextResponse } from 'next/server';
import { isSupabaseConfigured } from '@/lib/env';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';

/**
 * Keep-alive endpoint called every 3 days by a free cron job
 * so the Supabase Free Tier project never pauses after 7 days of inactivity.
 */
export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      ok: true,
      supabase: 'not_configured',
      timestamp: new Date().toISOString(),
    });
  }

  try {
    if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
      const admin = createAdminSupabaseClient();
      const { error } = await admin.from('rooms').select('id').limit(1);
      if (error) {
        return NextResponse.json(
          { ok: false, supabase: 'error', message: error.message },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({
      ok: true,
      supabase: 'connected',
      timestamp: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json(
      { ok: false, supabase: 'unreachable' },
      { status: 500 }
    );
  }
}
