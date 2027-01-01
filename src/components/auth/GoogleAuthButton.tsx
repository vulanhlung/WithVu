'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { getSiteUrl } from '@/lib/env';
import { mapAuthErrorToVietnamese } from '@/lib/auth-errors';
import { isWithVuNativeApp, openNativeExternalAuth } from '@/lib/native-bridge';

interface GoogleAuthButtonProps {
  label?: string;
  onError: (msg: string) => void;
}

export function GoogleAuthButton({
  label = 'Tiếp tục với Google',
  onError,
}: GoogleAuthButtonProps) {
  const [loading, setLoading] = useState(false);

  const handleGoogleLogin = async () => {
    setLoading(true);
    onError('');
    try {
      const supabase = createClient();
      const nativeApp = isWithVuNativeApp();

      if (nativeApp) {
        // Inside WithVu.apk WebView, Google blocks embedded WebViews (403 disallowed_useragent).
        // Open OAuth in Chrome Custom Tabs and return via withvu://auth/callback deep link.
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: 'withvu://auth/callback',
            skipBrowserRedirect: true,
            queryParams: {
              prompt: 'select_account',
            },
          },
        });
        if (error || !data?.url) {
          onError(error ? mapAuthErrorToVietnamese(error.message) : 'Không thể mở đăng nhập Google.');
          setLoading(false);
          return;
        }
        openNativeExternalAuth(data.url);
        setLoading(false);
        return;
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${getSiteUrl()}/auth/callback`,
          queryParams: {
            prompt: 'select_account',
          },
        },
      });
      if (error) {
        onError(mapAuthErrorToVietnamese(error.message));
        setLoading(false);
      }
    } catch {
      onError('Chưa cấu hình kết nối Supabase hoặc đã xảy ra lỗi mạng.');
      setLoading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleGoogleLogin}
      disabled={loading}
      className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-sm font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[#F97316]/60 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="#EA4335"
          d="M12 10.2v3.9h5.5c-.2 1.2-1.4 3.6-5.5 3.6-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.1 14.6 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12S6.6 21.8 12 21.8c6.9 0 9.6-4.8 9.6-7.3 0-.5-.1-.9-.1-1.3H12z"
        />
      </svg>
      <span>{loading ? 'Đang chuyển tới Google...' : label}</span>
    </button>
  );
}
