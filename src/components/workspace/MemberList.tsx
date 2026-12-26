'use client';

import { Monitor, PhoneCall, Shield } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import type { ApprovedMemberSummary } from '@/types/database';

interface MemberListProps {
  members: ApprovedMemberSummary[];
  onlineUserIds: Set<string>;
}

export function MemberList({ members, onlineUserIds }: MemberListProps) {
  const inCall = members.filter((m) => Boolean(m.in_room_id));
  const onlineIdle = members.filter((m) => !m.in_room_id && onlineUserIds.has(m.id));
  const offline = members.filter((m) => !m.in_room_id && !onlineUserIds.has(m.id));

  const renderRow = (member: ApprovedMemberSummary, statusType: 'call' | 'online' | 'offline') => {
    const dotColor =
      statusType === 'call'
        ? 'bg-[#F97316]'
        : statusType === 'online'
          ? 'bg-emerald-500'
          : 'bg-slate-500';

    let statusLabel = 'Ngoại tuyến';
    if (statusType === 'online') {
      statusLabel = 'Trực tuyến';
    } else if (statusType === 'call') {
      if (member.is_screen_sharing) {
        statusLabel = member.in_room_name
          ? `Đang phát màn hình • ${member.in_room_name}`
          : 'Đang phát màn hình';
      } else {
        statusLabel = member.in_room_name ? `Đang gọi • ${member.in_room_name}` : 'Đang gọi';
      }
    }

    return (
      <div
        key={member.id}
        className={`flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-[var(--bg-elevated)] ${
          statusType === 'offline' ? 'opacity-65' : ''
        }`}
      >
        <div className="relative shrink-0">
          <Avatar src={member.avatar_url} name={member.display_name} size="sm" />
          <span
            className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[var(--bg-surface)] ${dotColor}`}
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-[var(--text-primary)]">
              {member.display_name}
            </span>
            {member.role === 'admin' && (
              <span title="Quản trị viên">
                <Shield className="h-3.5 w-3.5 shrink-0 text-[#F97316]" />
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
            {member.is_screen_sharing ? (
              <Monitor className="h-3 w-3 shrink-0 text-[#F97316]" />
            ) : statusType === 'call' ? (
              <PhoneCall className="h-3 w-3 shrink-0 text-[#F97316]" />
            ) : null}
            <span className="truncate">{statusLabel}</span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex-1 space-y-5 overflow-y-auto p-3">
      {inCall.length > 0 && (
        <section>
          <p className="mb-1.5 px-2 text-xs font-semibold uppercase tracking-wider text-[#F97316]">
            Đang gọi — {inCall.length}
          </p>
          <div className="space-y-0.5">{inCall.map((m) => renderRow(m, 'call'))}</div>
        </section>
      )}

      <section>
        <p className="mb-1.5 px-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Trực tuyến — {onlineIdle.length}
        </p>
        {onlineIdle.length === 0 ? (
          <p className="px-2 text-xs text-[var(--text-secondary)]">Chưa có thành viên nào khác.</p>
        ) : (
          <div className="space-y-0.5">{onlineIdle.map((m) => renderRow(m, 'online'))}</div>
        )}
      </section>

      <section>
        <p className="mb-1.5 px-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Ngoại tuyến — {offline.length}
        </p>
        {offline.length === 0 ? (
          <p className="px-2 text-xs text-[var(--text-secondary)]">Không có ai ngoại tuyến.</p>
        ) : (
          <div className="space-y-0.5">{offline.map((m) => renderRow(m, 'offline'))}</div>
        )}
      </section>
    </div>
  );
}
