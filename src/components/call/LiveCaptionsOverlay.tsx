'use client';

import { Captions, Download, X } from 'lucide-react';
import type { CaptionLanguage, LiveCaptionLine } from '@/hooks/useLiveCaptions';

interface LiveCaptionsOverlayProps {
  enabled: boolean;
  language: CaptionLanguage;
  speechSupported: boolean;
  listening: boolean;
  micEnabled: boolean;
  deafened: boolean;
  lines: LiveCaptionLine[];
  transcriptCount: number;
  onChangeLanguage: (lang: CaptionLanguage) => void;
  onDownloadTranscript: () => void;
  onClose: () => void;
}

export function LiveCaptionsOverlay({
  enabled,
  language,
  speechSupported,
  listening,
  micEnabled,
  deafened,
  lines,
  transcriptCount,
  onChangeLanguage,
  onDownloadTranscript,
  onClose,
}: LiveCaptionsOverlayProps) {
  if (!enabled) return null;

  const statusLabel = !speechSupported
    ? 'Chế độ xem phụ đề từ phòng'
    : deafened || !micEnabled
      ? 'Mic đang tắt • Chỉ nhận phụ đề'
      : listening
        ? `Đang ghi phụ đề (${language === 'vi-VN' ? 'Tiếng Việt' : 'English'})`
        : 'Đang khởi động nhận diện giọng nói...';

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-20 z-10 flex justify-center sm:inset-x-6 sm:bottom-24">
      <div className="pointer-events-auto w-full max-w-2xl rounded-2xl border border-white/15 bg-black/80 px-3.5 py-2.5 text-white shadow-2xl backdrop-blur-md">
        {/* Compact control strip */}
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-1.5 text-[11px]">
          <div className="flex items-center gap-1.5 text-slate-300">
            <Captions className="h-3.5 w-3.5 text-[#F97316]" />
            <span className="font-semibold text-white">Phụ đề trực tiếp</span>
            <span className="hidden text-white/30 sm:inline">•</span>
            <span className="inline-flex items-center gap-1 text-slate-300">
              {listening && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              )}
              <span>{statusLabel}</span>
            </span>
          </div>

          <div className="flex items-center gap-1">
            {speechSupported && (
              <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[10px] font-semibold">
                <button
                  type="button"
                  onClick={() => onChangeLanguage('vi-VN')}
                  className={`rounded-md px-1.5 py-0.5 transition-colors ${
                    language === 'vi-VN'
                      ? 'bg-[#F97316] text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  VI
                </button>
                <button
                  type="button"
                  onClick={() => onChangeLanguage('en-US')}
                  className={`rounded-md px-1.5 py-0.5 transition-colors ${
                    language === 'en-US'
                      ? 'bg-[#F97316] text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  EN
                </button>
              </div>
            )}

            {transcriptCount > 0 && (
              <button
                type="button"
                onClick={onDownloadTranscript}
                title={`Tải bản ghi phụ đề (${transcriptCount} câu)`}
                className="inline-flex h-6 items-center gap-1 rounded-lg bg-white/10 px-2 text-[10px] font-medium text-slate-200 transition-colors hover:bg-[#F97316] hover:text-white"
              >
                <Download className="h-3 w-3" />
                <span className="hidden sm:inline">Lưu ({transcriptCount})</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              title="Tắt phụ đề trực tiếp"
              aria-label="Tắt phụ đề trực tiếp"
              className="flex h-6 w-6 items-center justify-center rounded-lg bg-white/10 text-slate-300 transition-colors hover:bg-red-500/80 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Live subtitle lines */}
        {lines.length === 0 ? (
          <p className="py-1 text-center text-xs text-slate-400">
            Hãy nói vào micro (hoặc chờ thành viên bật CC nói) — phụ đề sẽ hiện trực tiếp tại đây...
          </p>
        ) : (
          <div className="space-y-1">
            {lines.map((line) => (
              <p
                key={line.id}
                className={`text-sm leading-snug ${
                  line.isFinal ? 'text-white' : 'italic text-slate-300'
                }`}
              >
                <span className="mr-1.5 font-semibold text-[#F97316]">{line.displayName}:</span>
                <span>{line.text}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
