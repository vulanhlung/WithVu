'use client';

import { Video, Database, KeyRound, CheckCircle2 } from 'lucide-react';
import { ThemeToggle } from '@/components/ui/ThemeToggle';

export function SetupGuide() {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-12">
      <div className="fixed right-4 top-4">
        <ThemeToggle compact />
      </div>

      <div className="w-full max-w-xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F97316] text-white">
            <Video className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[var(--text-primary)]">
              With Vu • Cấu hình Supabase lần đầu
            </h1>
            <p className="text-sm text-[var(--text-secondary)]">
              Ứng dụng đã khởi chạy thành công — chỉ cần nối dự án Supabase Free để dùng ngay.
            </p>
          </div>
        </div>

        <ol className="space-y-4 text-sm text-[var(--text-primary)]">
          <li className="flex gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4">
            <Database className="mt-0.5 h-5 w-5 shrink-0 text-[#F97316]" />
            <div>
              <p className="font-semibold">Bước 1: Tạo dự án Supabase miễn phí & chạy SQL</p>
              <p className="mt-1 text-[var(--text-secondary)]">
                Mở SQL Editor trong Supabase và chạy lần lượt 2 tệp{' '}
                <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">
                  supabase/migrations/001_initial_schema.sql
                </code>{' '}
                và{' '}
                <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">
                  002_rls_and_storage.sql
                </code>
                .
              </p>
            </div>
          </li>

          <li className="flex gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4">
            <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-[#F97316]" />
            <div>
              <p className="font-semibold">Bước 2: Tạo tệp .env.local từ .env.example</p>
              <p className="mt-1 text-[var(--text-secondary)]">
                Điền <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">NEXT_PUBLIC_SUPABASE_URL</code>,{' '}
                <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>,{' '}
                <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">SUPABASE_SERVICE_ROLE_KEY</code> và{' '}
                <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">ADMIN_EMAIL</code> của Hoàng Vũ.
              </p>
            </div>
          </li>

          <li className="flex gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
            <div>
              <p className="font-semibold">Bước 3: Khởi động lại server phát triển</p>
              <p className="mt-1 text-[var(--text-secondary)]">
                Chạy lại <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">npm run dev</code> và mở lại trang này để đăng nhập bằng tài khoản Admin của anh Vũ. Xem hướng dẫn đầy đủ trong <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs">README.md</code>.
              </p>
            </div>
          </li>
        </ol>
      </div>
    </div>
  );
}
