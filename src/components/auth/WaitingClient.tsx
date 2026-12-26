'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Clock, Ban, ShieldAlert, RefreshCw, LogOut } from 'lucide-react';
import { AuthCard } from '@/components/auth/AuthCard';
import { createClient } from '@/lib/supabase/client';
import type { UserStatus } from '@/types/database';

interface WaitingClientProps {
  displayName: string;
  email: string;
  status: UserStatus;
}

const STATUS_CONFIG: Record<
  Exclude<UserStatus, 'approved'>,
  {
    title: string;
    description: string;
    badge: string;
    icon: typeof Clock;
    iconClass: string;
  }
> = {
  pending: {
    title: 'Đang chờ phê duyệt',
    description:
      'Tài khoản của bạn đã được ghi nhận. Hoàng Vũ sẽ sớm duyệt để bạn tham gia các phòng gọi video của nhóm.',
    badge: 'Chờ phê duyệt',
    icon: Clock,
    iconClass: 'text-[#F97316] bg-[#F97316]/15',
  },
  rejected: {
    title: 'Yêu cầu chưa được chấp nhận',
    description:
      'Yêu cầu tham gia nhóm của tài khoản này đã bị từ chối. Nếu có nhầm lẫn, hãy nhắn trực tiếp cho Hoàng Vũ.',
    badge: 'Đã từ chối',
    icon: Ban,
    iconClass: 'text-red-400 bg-red-500/15',
  },
  locked: {
    title: 'Tài khoản đang bị khóa',
    description:
      'Tài khoản của bạn hiện đang tạm khóa quyền truy cập vào With Vu. Vui lòng liên hệ Hoàng Vũ để được mở khóa.',
    badge: 'Đang bị khóa',
    icon: ShieldAlert,
    iconClass: 'text-red-400 bg-red-500/15',
  },
};

export function WaitingClient({ displayName, email, status }: WaitingClientProps) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);

  const info = STATUS_CONFIG[status === 'approved' ? 'pending' : status];
  const Icon = info.icon;

  const handleRefreshStatus = () => {
    setChecking(true);
    router.refresh();
    setTimeout(() => setChecking(false), 600);
  };

  const handleSignOut = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  };

  return (
    <AuthCard title={info.title} subtitle={info.description}>
      <div className="mb-6 flex flex-col items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4 text-center">
        <div className={`mb-3 flex h-12 w-12 items-center justify-center rounded-full ${info.iconClass}`}>
          <Icon className="h-6 w-6" />
        </div>
        <p className="font-medium text-[var(--text-primary)]">{displayName}</p>
        <p className="text-xs text-[var(--text-secondary)]">{email}</p>
        <span className="mt-2.5 inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">
          Trạng thái: {info.badge}
        </span>
      </div>

      <div className="flex flex-col gap-2.5">
        <button
          type="button"
          onClick={handleRefreshStatus}
          disabled={checking}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#F97316] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#EA580C] disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
          <span>Kiểm tra lại trạng thái</span>
        </button>

        <button
          type="button"
          onClick={handleSignOut}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-red-500/50 hover:text-red-400"
        >
          <LogOut className="h-4 w-4" />
          <span>Đăng xuất</span>
        </button>
      </div>
    </AuthCard>
  );
}
