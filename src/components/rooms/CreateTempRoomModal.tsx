'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Lock, RefreshCw, Copy, Check, Loader2, X } from 'lucide-react';
import type { RoomWithParticipants } from '@/types/database';

interface CreateTempRoomModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (payload: {
    roomId: string;
    roomName: string;
    secretCode: string;
    rooms: RoomWithParticipants[];
  }) => void;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateClientCode(length = 6): string {
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return result;
}

export function CreateTempRoomModal({ open, onClose, onCreated }: CreateTempRoomModalProps) {
  const [name, setName] = useState('Phòng Bí Mật');
  const [secretCode, setSecretCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setName('Phòng Bí Mật');
      setSecretCode(generateClientCode(6));
      setCopied(false);
      setError('');
    }
  }, [open]);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(secretCode.trim().toUpperCase());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedName = name.trim();
    const trimmedCode = secretCode.trim().toUpperCase();

    if (trimmedName.length < 2 || trimmedName.length > 40) {
      setError('Tên phòng tạm thời phải từ 2 đến 40 ký tự.');
      return;
    }
    if (trimmedCode.length < 4 || trimmedCode.length > 20) {
      setError('Mã bí mật phải từ 4 đến 20 ký tự.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/rooms/temporary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          secretCode: trimmedCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Không thể tạo phòng tạm thời.');
        setSubmitting(false);
        return;
      }

      onCreated({
        roomId: data.joined_room_id,
        roomName: data.room?.name ?? trimmedName,
        secretCode: data.secretCode ?? trimmedCode,
        rooms: data.rooms ?? [],
      });
      setSubmitting(false);
      onClose();
    } catch {
      setError('Không thể kết nối máy chủ để tạo phòng tạm thời.');
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Tạo phòng tạm thời bảo mật"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#F97316]/15 text-[#F97316]">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                Tạo phòng tạm thời
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Tự đưa bạn vào phòng • Tự xóa khi phòng trống
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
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
              htmlFor="tempRoomName"
              className="mb-1.5 block text-sm font-medium text-[var(--text-primary)]"
            >
              Tên phòng tạm thời
            </label>
            <input
              id="tempRoomName"
              type="text"
              required
              minLength={2}
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-sm text-[var(--text-primary)] outline-none focus:border-[#F97316]"
            />
          </div>

          <div>
            <label
              htmlFor="tempRoomSecret"
              className="mb-1.5 block text-sm font-medium text-[var(--text-primary)]"
            >
              Mã bí mật (Secret Code)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="tempRoomSecret"
                type="text"
                required
                minLength={4}
                maxLength={20}
                value={secretCode}
                onChange={(e) => setSecretCode(e.target.value.toUpperCase())}
                className="min-h-[44px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 font-mono text-base font-semibold tracking-widest text-[#F97316] outline-none focus:border-[#F97316]"
              />
              <button
                type="button"
                onClick={() => setSecretCode(generateClientCode(6))}
                title="Tạo mã ngẫu nhiên khác"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleCopy();
                }}
                title="Sao chép mã"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[#F97316]"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
              </button>
            </div>
            <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
              Chỉ thành viên có mã này mới vào được phòng (tối đa 6 người). Bạn có thể tự sửa mã nếu muốn.
            </p>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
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
              <span>{submitting ? 'Đang tạo...' : 'Tạo & Vào ngay'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
