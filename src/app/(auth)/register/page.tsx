'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2, Mail, Lock, User } from 'lucide-react';
import { AuthCard } from '@/components/auth/AuthCard';
import { GoogleAuthButton } from '@/components/auth/GoogleAuthButton';
import { createClient } from '@/lib/supabase/client';
import { getSiteUrl } from '@/lib/env';
import { mapAuthErrorToVietnamese } from '@/lib/auth-errors';

export default function RegisterPage() {
  const router = useRouter();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMessage('');

    const trimmedName = displayName.trim();
    if (trimmedName.length < 2 || trimmedName.length > 40) {
      setError('Tên hiển thị phải từ 2 đến 40 ký tự.');
      return;
    }
    if (password.length < 8) {
      setError('Mật khẩu phải có ít nhất 8 ký tự.');
      return;
    }

    setLoading(true);
    try {
      const supabase = createClient();
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          emailRedirectTo: `${getSiteUrl()}/auth/callback`,
          data: {
            display_name: trimmedName,
          },
        },
      });

      if (signUpError) {
        setError(mapAuthErrorToVietnamese(signUpError.message));
        setLoading(false);
        return;
      }

      if (data.session) {
        router.push('/waiting');
        router.refresh();
      } else {
        setSuccessMessage(
          'Đăng ký thành công! Vui lòng xác nhận email (nếu được yêu cầu) và chờ Hoàng Vũ phê duyệt để vào nhóm.'
        );
        setLoading(false);
      }
    } catch {
      setError('Chưa cấu hình kết nối Supabase hoặc không thể kết nối máy chủ.');
      setLoading(false);
    }
  };

  return (
    <AuthCard
      title="Đăng ký tài khoản"
      subtitle="Tài khoản mới cần được Hoàng Vũ phê duyệt trước khi vào nhóm"
      footer={
        <span>
          Đã có tài khoản?{' '}
          <Link
            href="/login"
            className="font-medium text-[#F97316] transition-colors hover:text-[#EA580C]"
          >
            Đăng nhập
          </Link>
        </span>
      }
    >
      {error && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-400"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-400">
          {successMessage}
        </div>
      )}

      <GoogleAuthButton label="Đăng ký nhanh với Google" onError={setError} />

      <div className="my-5 flex items-center gap-3 text-xs text-[var(--text-secondary)]">
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
        <span>hoặc đăng ký bằng email</span>
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="displayName"
            className="mb-1.5 block text-sm font-medium text-[var(--text-primary)]"
          >
            Tên hiển thị
          </label>
          <div className="relative">
            <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              id="displayName"
              type="text"
              required
              minLength={2}
              maxLength={40}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Ví dụ: Minh Tuấn"
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] pl-10 pr-3.5 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[#F97316]"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="email"
            className="mb-1.5 block text-sm font-medium text-[var(--text-primary)]"
          >
            Email
          </label>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ban@example.com"
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] pl-10 pr-3.5 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[#F97316]"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="password"
            className="mb-1.5 block text-sm font-medium text-[var(--text-primary)]"
          >
            Mật khẩu
          </label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              id="password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Tối thiểu 8 ký tự"
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] pl-10 pr-3.5 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[#F97316]"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#F97316] px-4 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#EA580C] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading && <Loader2 className="h-4 w-4 animate-spin" />}
          <span>{loading ? 'Đang gửi yêu cầu...' : 'Gửi yêu cầu tham gia'}</span>
        </button>
      </form>
    </AuthCard>
  );
}
