import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isSupabaseConfigured } from '@/lib/env';

type CookieToSet = { name: string; value: string; options?: CookieOptions };

const PUBLIC_AUTH_ROUTES = ['/login', '/register', '/forgot-password', '/reset-password', '/auth/callback'];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // API routes enforce auth/approval/admin directly in each Route Handler (avoids duplicate Supabase round-trips)
  if (pathname.startsWith('/api/')) {
    return NextResponse.next();
  }

  // Graceful fallback when developer hasn't set up .env.local yet
  if (!isSupabaseConfigured()) {
    return NextResponse.next();
  }

  let response = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: CookieToSet[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isAuthRoute = PUBLIC_AUTH_ROUTES.some((route) => pathname.startsWith(route));
  const isWaitingRoute = pathname.startsWith('/waiting');
  const isApiRoute = pathname.startsWith('/api/');

  // Unauthenticated users
  if (!user) {
    if (isApiRoute) {
      return NextResponse.json(
        { error: 'Vui lòng đăng nhập để tiếp tục.' },
        { status: 401 }
      );
    }
    if (!isAuthRoute) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      return NextResponse.redirect(loginUrl);
    }
    return response;
  }

  // Check approval status in public.users
  const { data: profile } = await supabase
    .from('users')
    .select('status, role')
    .eq('id', user.id)
    .maybeSingle();

  const configuredAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const isConfiguredAdmin = Boolean(
    configuredAdminEmail && user.email?.trim().toLowerCase() === configuredAdminEmail
  );

  const isApproved = profile?.status === 'approved' || isConfiguredAdmin;

  // Non-approved users (pending / rejected / locked) are blocked from workspace and APIs
  if (!isApproved) {
    if (isApiRoute) {
      return NextResponse.json(
        { error: 'Tài khoản chưa được phê duyệt hoặc đang bị khóa.' },
        { status: 403 }
      );
    }
    if (!isWaitingRoute && !pathname.startsWith('/auth/callback') && !pathname.startsWith('/reset-password')) {
      const waitingUrl = request.nextUrl.clone();
      waitingUrl.pathname = '/waiting';
      return NextResponse.redirect(waitingUrl);
    }
    return response;
  }

  // Approved users visiting login/register/waiting get routed straight to workspace
  if (isWaitingRoute || pathname === '/login' || pathname === '/register') {
    const homeUrl = request.nextUrl.clone();
    homeUrl.pathname = '/';
    return NextResponse.redirect(homeUrl);
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|offline.html|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
