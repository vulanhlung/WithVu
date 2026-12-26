'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Lock, Loader2, X } from 'lucide-react';
import type { RoomWithParticipants } from '@/types/database';

interface SecretCodeModalProps {
  room: RoomWithParticipants | null;
  onClose: () => void;
  onJoined: (payload: { roomId: string; roomName: string; rooms: RoomWithParticipants[] }) => void;
}

export function SecretCodeModal({ room, onClose, onJoined }: SecretCodeModalProps) {
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (room) {
      setCode('');
      setError('');
    }
  }, [room]);

  if (!room) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const trimmed = code.trim();
    if (!trimmed) {
      setError('Vui lòng nhập mã bí mật.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/rooms/${room.id}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secretCode: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Mã bí mật không đúng hoặc không thể vào phòng.');
        setSubmitting(false);
        return;
      }

      onJoined({
        roomId: data.joined_room_id ?? room.id,
        roomName: room.name,
        rooms: data.rooms ?? [],
      });
      setSubmitting(false);
      onClose();
    } catch {
      setError('Không thể kết nối máy chủ. Vui lòng thử lại.');
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Nhập mã bí mật phòng tạm thời"
    >
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#F97316]/15 text-[#F97316]">
              <Lock className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-[var(--text-primary)]">
                {room.name}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Phòng tạm thời ({room.participant_count}/{room.max_participants})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-400">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="joinSecretCode"
              className="mb-1.5 block text-sm font-medium text-[var(--text-primary)]"
            >
              Nhập mã bí mật từ Hoàng Vũ
            </label>
            <input
              id="joinSecretCode"
              type="text"
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="Ví dụ: K7M9P2"
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 font-mono text-base font-semibold tracking-widest text-[var(--text-primary)] outline-none focus:border-[#F97316]"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-sm font-medium text-[var(--text-primary)]"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#F97316] px-5 text-sm font-semibold text-white hover:bg-[#EA580C] disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{submitting ? 'Đang kiểm tra...' : 'Vào phòng'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
