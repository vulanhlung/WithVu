'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import {
  DeepgramCaptionStreamer,
  type DeepgramLanguage,
  type DeepgramTokenPayload,
} from '@/lib/captions/deepgram-streamer';

export type CaptionLanguage = 'multi' | 'vi-VN' | 'en-US';
export type CaptionEngine = 'deepgram' | 'web-speech';
export type CaptionStatus =
  | 'off'
  | 'muted'
  | 'connecting'
  | 'listening'
  | 'sleeping'
  | 'view-only';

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

function mapToDeepgramLanguage(lang: CaptionLanguage): DeepgramLanguage {
  if (lang === 'en-US') return 'en-US';
  if (lang === 'vi-VN') return 'vi';
  return 'multi';
}

interface UseLiveCaptionsOptions {
  roomId: string | null;
  roomName: string | null;
  selfUserId: string;
  selfDisplayName: string;
  micEnabled: boolean;
  deafened: boolean;
  localAudioTrack: MediaStreamTrack | null;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const CAPTION_TTL_MS = 7500;
const BROADCAST_INTERIM_THROTTLE_MS = 100;

async function fetchDeepgramToken(): Promise<DeepgramTokenPayload> {
  try {
    const res = await fetch('/api/captions/token', { cache: 'no-store' });
    if (!res.ok) {
      return { provider: 'web-speech', configured: false };
    }
    return (await res.json()) as DeepgramTokenPayload;
  } catch {
    return { provider: 'web-speech', configured: false };
  }
}

export function useLiveCaptions({
  roomId,
  roomName,
  selfUserId,
  selfDisplayName,
  micEnabled,
  deafened,
  localAudioTrack,
  onNotify,
}: UseLiveCaptionsOptions) {
  const [captionsVisible, setCaptionsVisible] = useState(false);
  const [aiMemoryEnabled, setAiMemoryEnabled] = useState(false);
  const [language, setLanguage] = useState<CaptionLanguage>('multi');
  const [engine, setEngine] = useState<CaptionEngine>('deepgram');
  const [status, setStatus] = useState<CaptionStatus>('off');
  const [forceFallback, setForceFallback] = useState(false);
  const [activeLines, setActiveLines] = useState<LiveCaptionLine[]>([]);
  const [transcriptLog, setTranscriptLog] = useState<LiveCaptionLine[]>([]);

  const transcribingActive = captionsVisible || aiMemoryEnabled;

  const channelRef = useRef<RealtimeChannel | null>(null);
  const streamerRef = useRef<DeepgramCaptionStreamer | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const trailingBroadcastTimerRef = useRef<number | null>(null);
  const pendingBroadcastLineRef = useRef<LiveCaptionLine | null>(null);
  const lastInterimSentAtRef = useRef(0);
  const currentUtteranceIdRef = useRef(`utt-${Date.now()}`);

  const transcribingActiveRef = useRef(transcribingActive);
  const micEnabledRef = useRef(micEnabled);
  const deafenedRef = useRef(deafened);
  const displayNameRef = useRef(selfDisplayName);
  const notifyRef = useRef(onNotify);

  transcribingActiveRef.current = transcribingActive;
  micEnabledRef.current = micEnabled;
  deafenedRef.current = deafened;
  displayNameRef.current = selfDisplayName;
  notifyRef.current = onNotify;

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

  const broadcastCaptionLine = useCallback((line: LiveCaptionLine) => {
    const sendNow = (target: LiveCaptionLine) => {
      if (!channelRef.current) return;
      void channelRef.current.send({
        type: 'broadcast',
        event: 'caption',
        payload: target,
      });
    };

    if (line.isFinal) {
      if (trailingBroadcastTimerRef.current !== null) {
        window.clearTimeout(trailingBroadcastTimerRef.current);
        trailingBroadcastTimerRef.current = null;
      }
      pendingBroadcastLineRef.current = null;
      lastInterimSentAtRef.current = Date.now();
      sendNow(line);
      return;
    }

    const now = Date.now();
    const elapsed = now - lastInterimSentAtRef.current;
    if (elapsed >= BROADCAST_INTERIM_THROTTLE_MS) {
      if (trailingBroadcastTimerRef.current !== null) {
        window.clearTimeout(trailingBroadcastTimerRef.current);
        trailingBroadcastTimerRef.current = null;
      }
      pendingBroadcastLineRef.current = null;
      lastInterimSentAtRef.current = now;
      sendNow(line);
    } else {
      // Trailing-edge flush so the last interim word is NEVER dropped!
      pendingBroadcastLineRef.current = line;
      if (trailingBroadcastTimerRef.current === null) {
        trailingBroadcastTimerRef.current = window.setTimeout(() => {
          trailingBroadcastTimerRef.current = null;
          const queued = pendingBroadcastLineRef.current;
          pendingBroadcastLineRef.current = null;
          if (queued) {
            lastInterimSentAtRef.current = Date.now();
            sendNow(queued);
          }
        }, BROADCAST_INTERIM_THROTTLE_MS - elapsed);
      }
    }
  }, []);

  const emitLocalTranscript = useCallback(
    (text: string, isFinal: boolean, lang: CaptionLanguage) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const now = Date.now();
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
        lang,
        updatedAt: now,
      };

      // Update local UI immediately at 0ms (never blocked by network throttle!)
      upsertCaptionLine(line);
      broadcastCaptionLine(line);
    },
    [broadcastCaptionLine, selfUserId, upsertCaptionLine]
  );

  // Expire stale floating subtitle lines after 7.5s of silence
  useEffect(() => {
    if (!captionsVisible) return;
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - CAPTION_TTL_MS;
      setActiveLines((prev) => {
        const next = prev.filter((item) => item.updatedAt >= cutoff);
        return next.length === prev.length ? prev : next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [captionsVisible]);

  // Room-scoped Realtime channel for receiving & broadcasting live captions
  useEffect(() => {
    if (!roomId) {
      setCaptionsVisible(false);
      setAiMemoryEnabled(false);
      setStatus('off');
      setForceFallback(false);
      setActiveLines([]);
      setTranscriptLog([]);
      channelRef.current = null;
      return;
    }

    let cancelled = false;
    setActiveLines([]);
    setTranscriptLog([]);
    setForceFallback(false);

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
          lang:
            msg.lang === 'en-US'
              ? 'en-US'
              : msg.lang === 'vi-VN'
                ? 'vi-VN'
                : 'multi',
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

  // Dual-engine speech recognition lifecycle:
  // Primary: Deepgram Nova-3 Streaming (with 15s silence auto-sleep & 650ms pre-buffer)
  // Fallback: Smooth Web Speech API (0ms local UI, trailing flush, parallel final+interim)
  useEffect(() => {
    const cleanupAll = () => {
      if (restartTimerRef.current !== null) {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (trailingBroadcastTimerRef.current !== null) {
        window.clearTimeout(trailingBroadcastTimerRef.current);
        trailingBroadcastTimerRef.current = null;
      }
      pendingBroadcastLineRef.current = null;

      if (streamerRef.current) {
        streamerRef.current.stop();
        streamerRef.current = null;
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
    };

    if (!roomId || !transcribingActive) {
      cleanupAll();
      setStatus('off');
      return;
    }

    if (!micEnabled || deafened) {
      cleanupAll();
      setStatus('muted');
      return;
    }

    let cancelled = false;

    const startSmoothWebSpeech = () => {
      if (cancelled) return;
      setEngine('web-speech');

      const SpeechCtor = getSpeechRecognitionConstructor();
      if (!SpeechCtor) {
        setStatus('view-only');
        return;
      }

      const speechLang = language === 'en-US' ? 'en-US' : 'vi-VN';

      const startInstance = () => {
        if (
          cancelled ||
          !transcribingActiveRef.current ||
          !micEnabledRef.current ||
          deafenedRef.current
        ) {
          return;
        }

        const recognition = new SpeechCtor();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = speechLang;
        recognitionRef.current = recognition;

        recognition.onresult = (event) => {
          if (cancelled) return;
          let finalText = '';
          let interimText = '';

          for (let i = event.resultIndex; i < event.results.length; i += 1) {
            const result = event.results[i];
            const text = result[0]?.transcript ?? '';
            if (result.isFinal) {
              finalText += text;
            } else {
              interimText += text;
            }
          }

          // Emit BOTH finalized sentence AND any continuing interim speech in the same event!
          if (finalText.trim()) {
            emitLocalTranscript(finalText, true, language);
          }
          if (interimText.trim()) {
            emitLocalTranscript(interimText, false, language);
          }
        };

        recognition.onerror = (event) => {
          if (cancelled) return;
          if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            setStatus('view-only');
            notifyRef.current(
              'Trình duyệt chưa cấp quyền nhận diện giọng nói cho Phụ đề trực tiếp.',
              'error'
            );
            cancelled = true;
          }
        };

        recognition.onend = () => {
          if (
            cancelled ||
            !transcribingActiveRef.current ||
            !micEnabledRef.current ||
            deafenedRef.current
          ) {
            return;
          }
          restartTimerRef.current = window.setTimeout(() => {
            restartTimerRef.current = null;
            startInstance();
          }, 150);
        };

        try {
          recognition.start();
          setStatus('listening');
        } catch {
          setStatus('connecting');
        }
      };

      startInstance();
    };

    const boot = async () => {
      if (forceFallback || !localAudioTrack || localAudioTrack.readyState !== 'live') {
        startSmoothWebSpeech();
        return;
      }

      setStatus('connecting');
      const tokenPayload = await fetchDeepgramToken();
      if (cancelled) return;

      if (tokenPayload.provider === 'deepgram' && tokenPayload.token) {
        setEngine('deepgram');
        const streamer = new DeepgramCaptionStreamer({
          fetchToken: fetchDeepgramToken,
          onTranscript: (text, isFinal) => {
            if (!cancelled) {
              emitLocalTranscript(text, isFinal, language);
            }
          },
          onStateChange: (dgState) => {
            if (cancelled) return;
            if (dgState === 'connecting') setStatus('connecting');
            else if (dgState === 'listening') setStatus('listening');
            else if (dgState === 'sleeping') setStatus('sleeping');
          },
          onFallback: (reason) => {
            if (cancelled) return;
            if (reason) {
              notifyRef.current(reason, 'info');
            }
            setForceFallback(true);
          },
        });

        streamerRef.current = streamer;
        await streamer.start(
          localAudioTrack,
          mapToDeepgramLanguage(language),
          tokenPayload.token
        );
        return;
      }

      if (tokenPayload.fallbackReason) {
        notifyRef.current(tokenPayload.fallbackReason, 'info');
      }
      startSmoothWebSpeech();
    };

    void boot();

    return () => {
      cancelled = true;
      cleanupAll();
    };
  }, [
    deafened,
    emitLocalTranscript,
    forceFallback,
    language,
    localAudioTrack,
    micEnabled,
    roomId,
    transcribingActive,
  ]);

  const toggleCaptions = useCallback(() => {
    setCaptionsVisible((prev) => {
      const next = !prev;
      if (next) {
        setForceFallback(false);
        notifyRef.current('Đã bật hiển thị Phụ đề trực tiếp (CC).');
      } else {
        setActiveLines([]);
      }
      return next;
    });
  }, []);

  const toggleAiMemory = useCallback(() => {
    setAiMemoryEnabled((prev) => {
      const next = !prev;
      if (next) {
        setForceFallback(false);
        notifyRef.current(
          'Đã bật AI ghi nhớ toàn buổi gọi (chạy ngầm không che màn hình, tự nghỉ sau 15s im lặng).'
        );
      } else {
        notifyRef.current(
          'Đã tắt AI ghi nhớ toàn buổi (vẫn giữ trí nhớ âm thanh 3–4 phút gần nhất miễn phí).'
        );
      }
      return next;
    });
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

  // Include both finalized transcript lines AND any active in-progress speech so words spoken
  // 1 second before asking @AI are never missed!
  const combinedTranscript = useMemo(() => {
    const existingIds = new Set(transcriptLog.map((l) => l.id));
    const pendingInterim = activeLines.filter(
      (l) => !l.isFinal && !existingIds.has(l.id) && l.text.trim().length > 0
    );
    return [...transcriptLog, ...pendingInterim];
  }, [activeLines, transcriptLog]);

  return {
    captionsVisible,
    aiMemoryEnabled,
    transcribingActive,
    language,
    setLanguage,
    engine,
    status,
    activeLines,
    transcriptLog,
    combinedTranscript,
    transcriptCount: combinedTranscript.length,
    toggleCaptions,
    toggleAiMemory,
    downloadTranscript,
  };
}
