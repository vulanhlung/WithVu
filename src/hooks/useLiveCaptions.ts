'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';

export type CaptionLanguage = 'vi-VN' | 'en-US';

export interface LiveCaptionLine {
  id: string;
  userId: string;
  displayName: string;
  text: string;
  isFinal: boolean;
  lang: CaptionLanguage;
  updatedAt: number;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

interface UseLiveCaptionsOptions {
  roomId: string | null;
  roomName: string | null;
  selfUserId: string;
  selfDisplayName: string;
  micEnabled: boolean;
  deafened: boolean;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const CAPTION_TTL_MS = 7500;
const INTERIM_THROTTLE_MS = 220;

export function useLiveCaptions({
  roomId,
  roomName,
  selfUserId,
  selfDisplayName,
  micEnabled,
  deafened,
  onNotify,
}: UseLiveCaptionsOptions) {
  const [enabled, setEnabled] = useState(false);
  const [language, setLanguage] = useState<CaptionLanguage>('vi-VN');
  const [speechSupported, setSpeechSupported] = useState(true);
  const [listening, setListening] = useState(false);
  const [activeLines, setActiveLines] = useState<LiveCaptionLine[]>([]);
  const [transcriptLog, setTranscriptLog] = useState<LiveCaptionLine[]>([]);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const lastInterimSentAtRef = useRef(0);
  const currentUtteranceIdRef = useRef(`utt-${Date.now()}`);
  const enabledRef = useRef(enabled);
  const micEnabledRef = useRef(micEnabled);
  const deafenedRef = useRef(deafened);
  const displayNameRef = useRef(selfDisplayName);
  const notifyRef = useRef(onNotify);

  enabledRef.current = enabled;
  micEnabledRef.current = micEnabled;
  deafenedRef.current = deafened;
  displayNameRef.current = selfDisplayName;
  notifyRef.current = onNotify;

  useEffect(() => {
    setSpeechSupported(Boolean(getSpeechRecognitionConstructor()));
  }, []);

  const upsertCaptionLine = useCallback((line: LiveCaptionLine) => {
    setActiveLines((prev) => {
      const filtered = prev.filter(
        (item) => item.id !== line.id && !(item.userId === line.userId && !item.isFinal)
      );
      return [...filtered, line].slice(-3);
    });

    if (line.isFinal && line.text.trim().length > 0) {
      setTranscriptLog((prev) => {
        if (prev.some((item) => item.id === line.id)) return prev;
        return [...prev.slice(-199), line];
      });
    }
  }, []);

  // Expire stale floating subtitle lines after 7.5s of silence
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - CAPTION_TTL_MS;
      setActiveLines((prev) => {
        const next = prev.filter((item) => item.updatedAt >= cutoff);
        return next.length === prev.length ? prev : next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [enabled]);

  // Room-scoped Realtime channel for receiving & broadcasting live captions (0 VND)
  useEffect(() => {
    if (!roomId) {
      setEnabled(false);
      setListening(false);
      setActiveLines([]);
      setTranscriptLog([]);
      channelRef.current = null;
      return;
    }

    let cancelled = false;
    setActiveLines([]);
    setTranscriptLog([]);

    const supabase = createClient();
    const channel = supabase.channel(`room:${roomId}:captions`, {
      config: { broadcast: { self: false } },
    });
    channelRef.current = channel;

    channel
      .on('broadcast', { event: 'caption' }, ({ payload }) => {
        if (cancelled || !payload || typeof payload !== 'object') return;
        const msg = payload as Partial<LiveCaptionLine>;
        if (!msg.id || !msg.userId || !msg.displayName || typeof msg.text !== 'string') return;
        const trimmed = msg.text.trim();
        if (!trimmed) return;

        upsertCaptionLine({
          id: msg.id,
          userId: msg.userId,
          displayName: msg.displayName,
          text: trimmed,
          isFinal: Boolean(msg.isFinal),
          lang: msg.lang === 'en-US' ? 'en-US' : 'vi-VN',
          updatedAt: Date.now(),
        });
      })
      .subscribe();

    return () => {
      cancelled = true;
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [roomId, upsertCaptionLine]);

  // Local Web Speech API recognition lifecycle (runs only when CC + Mic are ON and not Deafened)
  useEffect(() => {
    const cleanupRecognition = () => {
      if (restartTimerRef.current !== null) {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (recognitionRef.current) {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore abort errors
        }
        recognitionRef.current = null;
      }
      setListening(false);
    };

    if (!roomId || !enabled || !micEnabled || deafened) {
      cleanupRecognition();
      return;
    }

    const SpeechCtor = getSpeechRecognitionConstructor();
    if (!SpeechCtor) {
      setSpeechSupported(false);
      return;
    }

    let stopped = false;

    const startInstance = () => {
      if (stopped || !enabledRef.current || !micEnabledRef.current || deafenedRef.current) return;

      const recognition = new SpeechCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = language;
      recognitionRef.current = recognition;

      recognition.onresult = (event) => {
        if (stopped) return;
        let interimText = '';
        let finalText = '';

        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result[0]?.transcript ?? '';
          if (result.isFinal) {
            finalText += text;
          } else {
            interimText += text;
          }
        }

        const broadcastLine = (text: string, isFinal: boolean) => {
          const trimmed = text.trim();
          if (!trimmed) return;

          const now = Date.now();
          if (!isFinal && now - lastInterimSentAtRef.current < INTERIM_THROTTLE_MS) {
            return;
          }
          lastInterimSentAtRef.current = now;

          const lineId = isFinal
            ? `${selfUserId}-${now}-${Math.random().toString(36).slice(2, 6)}`
            : currentUtteranceIdRef.current;

          if (isFinal) {
            currentUtteranceIdRef.current = `utt-${now + 1}`;
          }

          const line: LiveCaptionLine = {
            id: lineId,
            userId: selfUserId,
            displayName: displayNameRef.current,
            text: trimmed,
            isFinal,
            lang: language,
            updatedAt: now,
          };

          upsertCaptionLine(line);

          if (channelRef.current) {
            void channelRef.current.send({
              type: 'broadcast',
              event: 'caption',
              payload: line,
            });
          }
        };

        if (finalText.trim()) {
          broadcastLine(finalText, true);
        } else if (interimText.trim()) {
          broadcastLine(interimText, false);
        }
      };

      recognition.onerror = (event) => {
        if (stopped) return;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setListening(false);
          notifyRef.current(
            'Trình duyệt chưa cấp quyền nhận diện giọng nói cho Phụ đề trực tiếp.',
            'error'
          );
          stopped = true;
        }
      };

      recognition.onend = () => {
        setListening(false);
        if (stopped || !enabledRef.current || !micEnabledRef.current || deafenedRef.current) {
          return;
        }
        // Chrome automatically stops SpeechRecognition after silence; restart smoothly
        restartTimerRef.current = window.setTimeout(() => {
          restartTimerRef.current = null;
          startInstance();
        }, 350);
      };

      try {
        recognition.start();
        setListening(true);
      } catch {
        setListening(false);
      }
    };

    startInstance();

    return () => {
      stopped = true;
      cleanupRecognition();
    };
  }, [deafened, enabled, language, micEnabled, roomId, selfUserId, upsertCaptionLine]);

  const toggleCaptions = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      if (next) {
        if (!getSpeechRecognitionConstructor()) {
          notifyRef.current(
            'Đã bật Phụ đề (chế độ chỉ xem — trình duyệt này chưa hỗ trợ nhận diện giọng nói).'
          );
        } else {
          notifyRef.current(
            'Đã bật Phụ đề trực tiếp (CC). Giọng nói của bạn sẽ hiện phụ đề cho cả phòng.'
          );
        }
      } else {
        setActiveLines([]);
      }
      return next;
    });
  }, []);

  const clearCaptions = useCallback(() => {
    setActiveLines([]);
  }, []);

  const downloadTranscript = useCallback(() => {
    if (transcriptLog.length === 0) {
      notifyRef.current('Chưa có câu phụ đề nào được ghi lại trong phiên này.', 'error');
      return;
    }

    const header = `With Vu — Bản ghi Phụ đề trực tiếp (${roomName || 'Phòng gọi'})\nThời điểm xuất: ${new Date().toLocaleString('vi-VN')}\n${'='.repeat(48)}\n\n`;
    const body = transcriptLog
      .map((line) => {
        const time = new Date(line.updatedAt).toLocaleTimeString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        return `[${time}] ${line.displayName}: ${line.text}`;
      })
      .join('\n');

    const blob = new Blob([header + body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `WithVu_PhuDe_${(roomName || 'phong').replace(/\s+/g, '_')}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notifyRef.current('Đã tải xuống bản ghi phụ đề (.txt).');
  }, [roomName, transcriptLog]);

  return {
    enabled,
    language,
    setLanguage,
    speechSupported,
    listening,
    activeLines,
    transcriptCount: transcriptLog.length,
    toggleCaptions,
    clearCaptions,
    downloadTranscript,
  };
}
