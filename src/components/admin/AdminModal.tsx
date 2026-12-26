'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  X,
  Users,
  Volume2,
  Search,
  Check,
  Ban,
  Lock,
  Unlock,
  KeyRound,
  Plus,
  ArrowUp,
  ArrowDown,
  Pencil,
  Trash2,
  UserMinus,
  Loader2,
  Shield,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import type { RoomWithParticipants, UserProfile, UserStatus } from '@/types/database';

interface AdminModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onRoomsMutated: () => void;
}

type AdminTab = 'members' | 'rooms';
type StatusFilter = 'all' | UserStatus;

const STATUS_BADGE: Record<UserStatus, { label: string; cls: string }> = {
  pending: {
    label: 'Chờ duyệt',
    cls: 'border-[#F97316]/40 bg-[#F97316]/15 text-[#F97316]',
  },
  approved: {
    label: 'Hoạt động',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400',
  },
  locked: {
    label: 'Đã khóa',
    cls: 'border-red-500/40 bg-red-500/15 text-red-400',
  },
  rejected: {
    label: 'Đã từ chối',
    cls: 'border-slate-500/40 bg-slate-500/15 text-slate-400',
  },
};

export function AdminModal({ open, onClose, onNotify, onRoomsMutated }: AdminModalProps) {
  const [tab, setTab] = useState<AdminTab>('members');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [rooms, setRooms] = useState<RoomWithParticipants[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Member filters
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Room forms
  const [newRoomName, setNewRoomName] = useState('');
  const [renamingRoomId, setRenamingRoomId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [usersRes, roomsRes] = await Promise.all([
        fetch('/api/admin/users'),
        fetch('/api/admin/rooms'),
      ]);
      if (usersRes.ok) {
        const uData = await usersRes.json();
        setUsers(uData.users ?? []);
      }
      if (roomsRes.ok) {
        const rData = await roomsRes.json();
        setRooms(rData.rooms ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadData();
    }
  }, [open, loadData]);

  if (!open) return null;

  const pendingCount = users.filter((u) => u.status === 'pending').length;

  const filteredUsers = users.filter((u) => {
    if (statusFilter !== 'all' && u.status !== statusFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return u.display_name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q);
  });

  const fixedRooms = rooms.filter((r) => !r.is_temporary);
  const tempRooms = rooms.filter((r) => r.is_temporary);

  const handleChangeStatus = async (user: UserProfile, nextStatus: 'approved' | 'rejected' | 'locked') => {
    if (nextStatus === 'locked') {
      const ok = window.confirm(
        `Khóa tài khoản "${user.display_name}"? Người này sẽ bị ngắt cuộc gọi và đăng xuất ngay lập tức.`
      );
      if (!ok) return;
    }

    setBusyId(user.id);
    try {
      const res = await fetch(`/api/admin/users/${user.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Không thể cập nhật trạng thái tài khoản.', 'error');
      } else {
        const verb =
          nextStatus === 'approved'
            ? 'Đã duyệt / mở khóa'
            : nextStatus === 'locked'
              ? 'Đã khóa'
              : 'Đã từ chối';
        onNotify(`${verb} tài khoản ${user.display_name}.`);
        await loadData();
        onRoomsMutated();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleResetPassword = async (user: UserProfile) => {
    setBusyId(user.id);
    try {
      const res = await fetch(`/api/admin/users/${user.id}/reset-password`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Không thể gửi email đặt lại mật khẩu.', 'error');
      } else {
        onNotify(data.message || `Đã gửi liên kết đặt lại mật khẩu cho ${user.display_name}.`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newRoomName.trim();
    if (trimmed.length < 2) {
      onNotify('Tên phòng phải có ít nhất 2 ký tự.', 'error');
      return;
    }
    setBusyId('create-room');
    try {
      const res = await fetch('/api/admin/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Không thể tạo phòng mới.', 'error');
      } else {
        setNewRoomName('');
        onNotify(`Đã tạo phòng "${trimmed}".`);
        await loadData();
        onRoomsMutated();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRenameRoom = async (roomId: string) => {
    const trimmed = renameValue.trim();
    if (trimmed.length < 2) {
      onNotify('Tên phòng phải có ít nhất 2 ký tự.', 'error');
      return;
    }
    setBusyId(roomId);
    try {
      const res = await fetch(`/api/admin/rooms/${roomId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Không thể đổi tên phòng.', 'error');
      } else {
        setRenamingRoomId(null);
        onNotify('Đã đổi tên phòng.');
        await loadData();
        onRoomsMutated();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRoom = async (room: RoomWithParticipants) => {
    const warn =
      room.participant_count > 0
        ? `Phòng "${room.name}" hiện đang có ${room.participant_count} người. Xóa phòng sẽ ngắt kết nối họ và xóa toàn bộ tin nhắn tạm. Tiếp tục?`
        : `Xóa vĩnh viễn phòng "${room.name}"?`;
    if (!window.confirm(warn)) return;

    setBusyId(room.id);
    try {
      const res = await fetch(`/api/admin/rooms/${room.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Không thể xóa phòng.', 'error');
      } else {
        onNotify(`Đã xóa phòng "${room.name}".`);
        await loadData();
        onRoomsMutated();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleMoveRoom = async (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= fixedRooms.length) return;

    const reordered = [...fixedRooms];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(nextIndex, 0, moved);

    setBusyId(moved.id);
    try {
      const res = await fetch('/api/admin/rooms/reorder', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomIds: reordered.map((r) => r.id) }),
      });
      if (!res.ok) {
        onNotify('Không thể cập nhật thứ tự phòng.', 'error');
      } else {
        await loadData();
        onRoomsMutated();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleKick = async (roomId: string, userId: string, displayName: string) => {
    setBusyId(`kick-${userId}`);
    try {
      const res = await fetch(`/api/admin/rooms/${roomId}/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Không thể mời thành viên ra khỏi phòng.', 'error');
      } else {
        onNotify(`Đã mời ${displayName} ra khỏi phòng.`);
        await loadData();
        onRoomsMutated();
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Bảng quản lý của Hoàng Vũ"
    >
      <div className="flex h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#F97316]/15 text-[#F97316]">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                Quản lý With Vu
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Khu vực quản trị riêng của Hoàng Vũ
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng quản lý"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 border-b border-[var(--border-subtle)] px-5 pt-3">
          <button
            type="button"
            onClick={() => setTab('members')}
            className={`inline-flex min-h-[44px] items-center gap-2 border-b-2 px-3 text-sm font-medium transition-colors ${
              tab === 'members'
                ? 'border-[#F97316] text-[#F97316]'
                : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Users className="h-4 w-4" />
            <span>Thành viên ({users.length})</span>
            {pendingCount > 0 && (
              <span className="rounded-full bg-[#F97316] px-2 py-0.5 text-xs font-semibold text-white">
                {pendingCount} chờ duyệt
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('rooms')}
            className={`inline-flex min-h-[44px] items-center gap-2 border-b-2 px-3 text-sm font-medium transition-colors ${
              tab === 'rooms'
                ? 'border-[#F97316] text-[#F97316]'
                : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Volume2 className="h-4 w-4" />
            <span>Phòng & Giám sát ({rooms.length})</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin text-[#F97316]" />
              <span>Đang tải dữ liệu quản trị...</span>
            </div>
          ) : tab === 'members' ? (
            <div className="space-y-4">
              {/* Filter + Search bar */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['all', 'Tất cả'],
                      ['pending', 'Chờ duyệt'],
                      ['approved', 'Hoạt động'],
                      ['locked', 'Đã khóa'],
                      ['rejected', 'Từ chối'],
                    ] as Array<[StatusFilter, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setStatusFilter(val)}
                      className={`min-h-[36px] rounded-lg px-3 text-xs font-medium transition-colors ${
                        statusFilter === val
                          ? 'bg-[#F97316] text-white'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Tìm theo tên hoặc email..."
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] pl-9 pr-3 text-sm text-[var(--text-primary)] outline-none focus:border-[#F97316]"
                  />
                </div>
              </div>

              {/* Member rows */}
              <div className="space-y-2">
                {filteredUsers.length === 0 ? (
                  <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-6 text-center text-sm text-[var(--text-secondary)]">
                    Không có thành viên nào khớp bộ lọc.
                  </p>
                ) : (
                  filteredUsers.map((u) => {
                    const badge = STATUS_BADGE[u.status];
                    const isSelfAdmin = u.role === 'admin';
                    const isBusy = busyId === u.id;

                    return (
                      <div
                        key={u.id}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3.5 sm:flex-row sm:items-center"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <Avatar src={u.avatar_url} name={u.display_name} size="md" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate font-medium text-[var(--text-primary)]">
                                {u.display_name}
                              </span>
                              {isSelfAdmin && (
                                <span className="rounded-md bg-[#F97316]/15 px-2 py-0.5 text-[11px] font-semibold text-[#F97316]">
                                  Quản trị viên
                                </span>
                              )}
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                            </div>
                            <p className="truncate text-xs text-[var(--text-secondary)]">
                              {u.email}
                            </p>
                          </div>
                        </div>

                        {!isSelfAdmin && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {u.status === 'pending' && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleChangeStatus(u, 'approved')}
                                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                  <span>Duyệt</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleChangeStatus(u, 'rejected')}
                                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-3 text-xs font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50"
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  <span>Từ chối</span>
                                </button>
                              </>
                            )}

                            {u.status === 'approved' && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleResetPassword(u)}
                                  title="Gửi email hỗ trợ đặt lại mật khẩu"
                                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[#F97316]/60 disabled:opacity-50"
                                >
                                  <KeyRound className="h-3.5 w-3.5" />
                                  <span>Đặt lại MK</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleChangeStatus(u, 'locked')}
                                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-3 text-xs font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50"
                                >
                                  <Lock className="h-3.5 w-3.5" />
                                  <span>Khóa</span>
                                </button>
                              </>
                            )}

                            {(u.status === 'locked' || u.status === 'rejected') && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleChangeStatus(u, 'approved')}
                                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#F97316] px-3 text-xs font-semibold text-white hover:bg-[#EA580C] disabled:opacity-50"
                              >
                                <Unlock className="h-3.5 w-3.5" />
                                <span>{u.status === 'locked' ? 'Mở khóa' : 'Duyệt lại'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Create fixed room */}
              <form
                onSubmit={handleCreateRoom}
                className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4 sm:flex-row"
              >
                <input
                  type="text"
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  maxLength={40}
                  placeholder="Tên phòng cố định mới (ví dụ: Xem Phim)..."
                  className="min-h-[44px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-sm text-[var(--text-primary)] outline-none focus:border-[#F97316]"
                />
                <button
                  type="submit"
                  disabled={busyId === 'create-room'}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#F97316] px-5 text-sm font-semibold text-white hover:bg-[#EA580C] disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  <span>Tạo phòng</span>
                </button>
              </form>

              {/* Fixed rooms list with reorder, rename, delete & Kick */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Phòng thoại cố định ({fixedRooms.length})
                </h3>
                {fixedRooms.map((room, index) => (
                  <div
                    key={room.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {renamingRoomId === room.id ? (
                        <div className="flex flex-1 items-center gap-2">
                          <input
                            type="text"
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            maxLength={40}
                            className="min-h-[38px] flex-1 rounded-lg border border-[#F97316] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleRenameRoom(room.id)}
                            className="min-h-[38px] rounded-lg bg-[#F97316] px-3 text-xs font-semibold text-white"
                          >
                            Lưu
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingRoomId(null)}
                            className="min-h-[38px] rounded-lg border border-[var(--border-subtle)] px-3 text-xs text-[var(--text-secondary)]"
                          >
                            Hủy
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <Volume2 className="h-4 w-4 text-[#F97316]" />
                          <span className="font-semibold text-[var(--text-primary)]">
                            {room.name}
                          </span>
                          <span className="rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
                            {room.participant_count}/{room.max_participants}
                          </span>
                        </div>
                      )}

                      {renamingRoomId !== room.id && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={index === 0 || busyId === room.id}
                            onClick={() => handleMoveRoom(index, -1)}
                            title="Đưa lên trên"
                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
                          >
                            <ArrowUp className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            disabled={index === fixedRooms.length - 1 || busyId === room.id}
                            onClick={() => handleMoveRoom(index, 1)}
                            title="Đưa xuống dưới"
                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
                          >
                            <ArrowDown className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingRoomId(room.id);
                              setRenameValue(room.name);
                            }}
                            title="Đổi tên phòng"
                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[#F97316]"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRoom(room)}
                            title="Xóa phòng"
                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-red-500/40 hover:text-red-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Active participants inside this room with Kick action (REQ-090, 091) */}
                    {room.participants.length > 0 && (
                      <div className="mt-3 space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                        {room.participants.map((p) => (
                          <div
                            key={p.user_id}
                            className="flex items-center justify-between rounded-lg bg-[var(--bg-surface)] px-3 py-2"
                          >
                            <div className="flex items-center gap-2.5">
                              <Avatar src={p.avatar_url} name={p.display_name} size="sm" />
                              <span className="text-sm text-[var(--text-primary)]">
                                {p.display_name}
                              </span>
                              {p.connection_status === 'reconnecting' && (
                                <span className="text-xs text-amber-400">(đang kết nối lại)</span>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={busyId === `kick-${p.user_id}`}
                              onClick={() => handleKick(room.id, p.user_id, p.display_name)}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 text-xs font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                              <span>Mời ra</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {tempRooms.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#F97316]">
                    Phòng tạm thời đang hoạt động ({tempRooms.length})
                  </h3>
                  {tempRooms.map((room) => (
                    <div
                      key={room.id}
                      className="rounded-xl border border-[#F97316]/30 bg-[var(--bg-primary)] p-4"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Lock className="h-4 w-4 text-[#F97316]" />
                          <span className="font-semibold text-[var(--text-primary)]">
                            {room.name}
                          </span>
                          <span className="text-xs text-[var(--text-secondary)]">
                            {room.participant_count}/{room.max_participants}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteRoom(room)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 text-xs text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Đóng phòng</span>
                        </button>
                      </div>
                      {room.participants.length > 0 && (
                        <div className="mt-3 space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                          {room.participants.map((p) => (
                            <div
                              key={p.user_id}
                              className="flex items-center justify-between rounded-lg bg-[var(--bg-surface)] px-3 py-2"
                            >
                              <div className="flex items-center gap-2.5">
                                <Avatar src={p.avatar_url} name={p.display_name} size="sm" />
                                <span className="text-sm text-[var(--text-primary)]">
                                  {p.display_name}
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={busyId === `kick-${p.user_id}`}
                                onClick={() => handleKick(room.id, p.user_id, p.display_name)}
                                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 text-xs text-red-400"
                              >
                                <UserMinus className="h-3.5 w-3.5" />
                                <span>Mời ra</span>
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
