'use client';

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Camera, Loader2, X } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { createClient } from '@/lib/supabase/client';
import type { UserProfile } from '@/types/database';

interface ProfileModalProps {
  profile: UserProfile;
  open: boolean;
  onClose: () => void;
  onUpdated: (nextProfile: UserProfile) => void;
}

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_BYTES = 5 * 1024 * 1024;

async function compressAvatarToWebp(file: File): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const size = 512;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas not supported'));
        return;
      }

      // Center square crop
      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode avatar'));
        },
        'image/webp',
        0.86
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Invalid image file'));
    };

    img.src = objectUrl;
  });
}

function extractStoragePath(avatarUrl: string | null): string | null {
  if (!avatarUrl) return null;
  const marker = '/storage/v1/object/public/avatars/';
  const idx = avatarUrl.indexOf(marker);
  if (idx === -1) return null;
  return avatarUrl.slice(idx + marker.length);
}

export function ProfileModal({ profile, open, onClose, onUpdated }: ProfileModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [displayName, setDisplayName] = useState(profile.display_name);
  const [previewUrl, setPreviewUrl] = useState<string | null>(profile.avatar_url);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Keep modal inputs synced whenever modal reopens or profile updates
  useEffect(() => {
    if (open) {
      setDisplayName(profile.display_name);
      setPreviewUrl(profile.avatar_url);
      setSelectedFile(null);
      setError('');
    }
  }, [open, profile.avatar_url, profile.display_name]);

  if (!open) return null;

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setError('');
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_TYPES.includes(file.type)) {
      setError('Chỉ hỗ trợ ảnh định dạng PNG, JPG hoặc WebP.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setError('Dung lượng ảnh tối đa là 5 MB.');
      return;
    }

    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmed = displayName.trim();
    if (trimmed.length < 2 || trimmed.length > 40) {
      setError('Tên hiển thị phải từ 2 đến 40 ký tự.');
      return;
    }

    setSaving(true);
    try {
      let nextAvatarUrl = profile.avatar_url;
      const previousAvatarPath = selectedFile ? extractStoragePath(profile.avatar_url) : null;

      if (selectedFile) {
        const supabase = createClient();
        const compressed = await compressAvatarToWebp(selectedFile);
        const filePath = `${profile.id}/${Date.now()}.webp`;

        const { error: uploadError } = await supabase.storage
          .from('avatars')
          .upload(filePath, compressed, {
            contentType: 'image/webp',
            upsert: false,
          });

        if (uploadError) {
          setError('Không thể tải ảnh đại diện lên. Vui lòng thử lại.');
          setSaving(false);
          return;
        }

        const { data: publicUrlData } = supabase.storage
          .from('avatars')
          .getPublicUrl(filePath);
        nextAvatarUrl = publicUrlData.publicUrl;
      }

      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          display_name: trimmed,
          avatar_url: nextAvatarUrl,
          previous_avatar_path: previousAvatarPath,
        }),
      });

      const payload = await res.json();
      if (!res.ok) {
        setError(payload.error || 'Không thể lưu thay đổi hồ sơ.');
        setSaving(false);
        return;
      }

      onUpdated(payload.profile);
      setSelectedFile(null);
      setSaving(false);
      onClose();
    } catch {
      setError('Đã xảy ra lỗi khi lưu hồ sơ. Vui lòng thử lại.');
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Hồ sơ cá nhân"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">Hồ sơ cá nhân</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-400">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="flex flex-col items-center gap-3">
            <div className="relative">
              <Avatar src={previewUrl} name={displayName || profile.display_name} size="xl" />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Đổi ảnh đại diện"
                className="absolute bottom-0 right-0 flex h-9 w-9 items-center justify-center rounded-full border-2 border-[var(--bg-surface)] bg-[#F97316] text-white shadow-md transition-colors hover:bg-[#EA580C]"
              >
                <Camera className="h-4 w-4" />
              </button>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleFileChange}
              className="hidden"
            />
            <p className="text-xs text-[var(--text-secondary)]">
              Hỗ trợ PNG, JPG, WebP (tối đa 5 MB)
            </p>
          </div>

          <div>
            <label
              htmlFor="profileDisplayName"
              className="mb-1.5 block text-sm font-medium text-[var(--text-primary)]"
            >
              Tên hiển thị
            </label>
            <input
              id="profileDisplayName"
              type="text"
              required
              minLength={2}
              maxLength={40}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[#F97316]"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Email tài khoản
            </label>
            <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)]/60 px-3.5 py-2.5 text-sm text-[var(--text-secondary)]">
              {profile.email}
            </p>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--text-secondary)]/40"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#F97316] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#EA580C] disabled:opacity-60"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{saving ? 'Đang lưu...' : 'Lưu thay đổi'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
