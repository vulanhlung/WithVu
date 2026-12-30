'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemotePeerSnapshot } from '@/lib/webrtc/peer-manager';

export interface CapturedAudioClip {
  mimeType: string;
  base64Data: string;
}

interface StoredClip {
  blob: Blob;
  mimeType: string;
  durationSec: number;
  createdAt: number;
}

interface UseRollingAudioBufferOptions {
  roomId: string | null;
  localAudioTrack: MediaStreamTrack | null;
  remotePeers: Map<string, RemotePeerSnapshot>;
}

const CLIP_ROTATION_MS = 60_000; // 60s per standalone valid clip
const MAX_COMPLETED_CLIPS = 3; // 3 completed + 1 active = 3–4 minutes rolling memory
const MAX_TOTAL_BINARY_BYTES = 2_500_000; // Keep base64 payload safely under Vercel 4.5 MB limit
const MIN_VALID_CLIP_BYTES = 500;

function pickSupportedRecorderMime(): { recorderMime: string; geminiMime: string } | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return null;

  const candidates: Array<{ recorderMime: string; geminiMime: string }> = [
    { recorderMime: 'audio/webm;codecs=opus', geminiMime: 'audio/webm' },
    { recorderMime: 'audio/webm', geminiMime: 'audio/webm' },
    { recorderMime: 'audio/ogg;codecs=opus', geminiMime: 'audio/ogg' },
    { recorderMime: 'audio/mp4', geminiMime: 'audio/mp4' },
  ];

  for (const item of candidates) {
    if (
      typeof MediaRecorder.isTypeSupported !== 'function' ||
      MediaRecorder.isTypeSupported(item.recorderMime)
    ) {
      return item;
    }
  }

  return { recorderMime: '', geminiMime: 'audio/webm' };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : '');
    };
    reader.onerror = () => reject(new Error('Failed to read audio clip'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Instant Audio Replay (Solution 1 — 0 VND, 0 Deepgram usage):
 * Mixes local mic + all remote peers' audio into a local RAM-only rolling buffer of rotating
 * 60s Opus clips (~180 KB/min).
 *
 * Reliability guarantees:
 * - Never starts MediaRecorder on an empty or suspended AudioContext (auto-resumes on first gesture).
 * - Feeds a zero-gain silent clock source into the mixer so WebM frames stay valid across mute/peer changes.
 * - Falls back directly to recording the local mic stream if AudioContext is still suspended right after F5.
 */
export function useRollingAudioBuffer({
  roomId,
  localAudioTrack,
  remotePeers,
}: UseRollingAudioBufferOptions) {
  const [ready, setReady] = useState(false);
  const [bufferedSeconds, setBufferedSeconds] = useState(0);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const destNodeRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const silentSourceRef = useRef<ConstantSourceNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const connectedSourcesRef = useRef<Map<string, MediaStreamAudioSourceNode>>(new Map());
  const localTrackRef = useRef<MediaStreamTrack | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderModeRef = useRef<'mixer' | 'direct-mic' | null>(null);
  const recorderStartedAtRef = useRef(0);
  const activeChunksRef = useRef<Blob[]>([]);
  const completedClipsRef = useRef<StoredClip[]>([]);
  const mimeRef = useRef<{ recorderMime: string; geminiMime: string } | null>(null);
  const rotationTimerRef = useRef<number | null>(null);
  const stoppingPromiseRef = useRef<Promise<StoredClip | null> | null>(null);
  const mountedRoomRef = useRef<string | null>(null);

  localTrackRef.current = localAudioTrack;

  const recomputeBufferedSeconds = useCallback(() => {
    const completedSec = completedClipsRef.current.reduce((acc, c) => acc + c.durationSec, 0);
    const activeSec =
      recorderRef.current && recorderRef.current.state === 'recording' && activeChunksRef.current.length > 0
        ? Math.max(1, Math.round((Date.now() - recorderStartedAtRef.current) / 1000))
        : 0;
    setBufferedSeconds(Math.min(240, completedSec + activeSec));
  }, []);

  const startFreshRecorder = useCallback(() => {
    const mime = mimeRef.current;
    if (!mime || !mountedRoomRef.current) return;

    const ctx = audioCtxRef.current;
    const dest = destNodeRef.current;
    const hasMixerSources = connectedSourcesRef.current.size > 0;

    let targetStream: MediaStream | null = null;
    let mode: 'mixer' | 'direct-mic' | null = null;

    if (ctx && dest && ctx.state === 'running' && hasMixerSources) {
      targetStream = dest.stream;
      mode = 'mixer';
    } else if (localTrackRef.current && localTrackRef.current.readyState === 'live') {
      // Fallback before first user gesture unlocks AudioContext (e.g., immediately after F5)
      targetStream = new MediaStream([localTrackRef.current]);
      mode = 'direct-mic';
    }

    if (!targetStream || !mode) {
      setReady(false);
      return;
    }

    try {
      const options: MediaRecorderOptions = {
        audioBitsPerSecond: 24_000,
        ...(mime.recorderMime ? { mimeType: mime.recorderMime } : {}),
      };
      const recorder = new MediaRecorder(targetStream, options);
      activeChunksRef.current = [];
      recorderStartedAtRef.current = Date.now();
      recorderModeRef.current = mode;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          activeChunksRef.current.push(ev.data);
          recomputeBufferedSeconds();
        }
      };

      recorderRef.current = recorder;
      // Use 1s timeslice so chunks flush continuously & live duration updates every second
      recorder.start(1000);
      setReady(true);
    } catch {
      recorderRef.current = null;
      recorderModeRef.current = null;
    }
  }, [recomputeBufferedSeconds]);

  const finalizeCurrentRecorder = useCallback((): Promise<StoredClip | null> => {
    if (stoppingPromiseRef.current) return stoppingPromiseRef.current;

    const recorder = recorderRef.current;
    const mime = mimeRef.current;
    if (!recorder || !mime || recorder.state === 'inactive') {
      return Promise.resolve(null);
    }

    const durationSec = Math.max(
      1,
      Math.round((Date.now() - recorderStartedAtRef.current) / 1000)
    );

    const promise = new Promise<StoredClip | null>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        const chunks = activeChunksRef.current.splice(0, activeChunksRef.current.length);
        const rawType = recorder.mimeType || mime.geminiMime;
        const cleanMime = rawType.split(';')[0]?.trim() || mime.geminiMime;
        const blob = new Blob(chunks, { type: cleanMime });

        if (blob.size >= MIN_VALID_CLIP_BYTES) {
          const clip: StoredClip = {
            blob,
            mimeType: cleanMime,
            durationSec,
            createdAt: Date.now(),
          };
          completedClipsRef.current = [
            ...completedClipsRef.current.slice(-(MAX_COMPLETED_CLIPS - 1)),
            clip,
          ];
          recomputeBufferedSeconds();
          resolve(clip);
        } else {
          recomputeBufferedSeconds();
          resolve(null);
        }
      };

      const fallbackTimer = window.setTimeout(finish, 900);
      recorder.onstop = () => {
        window.clearTimeout(fallbackTimer);
        finish();
      };

      try {
        if (recorder.state === 'recording') {
          recorder.requestData();
        }
        recorder.stop();
      } catch {
        window.clearTimeout(fallbackTimer);
        finish();
      }
    }).finally(() => {
      stoppingPromiseRef.current = null;
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
        recorderModeRef.current = null;
      }
    });

    stoppingPromiseRef.current = promise;
    return promise;
  }, [recomputeBufferedSeconds]);

  // Room lifecycle: create mixer AudioContext + silent clock + gesture unlocker + 60s rotation
  useEffect(() => {
    mountedRoomRef.current = roomId;

    const teardown = () => {
      if (rotationTimerRef.current !== null) {
        window.clearInterval(rotationTimerRef.current);
        rotationTimerRef.current = null;
      }
      const rec = recorderRef.current;
      recorderRef.current = null;
      recorderModeRef.current = null;
      if (rec && rec.state !== 'inactive') {
        rec.onstop = null;
        rec.ondataavailable = null;
        try {
          rec.stop();
        } catch {
          // Ignore stop errors
        }
      }
      for (const node of connectedSourcesRef.current.values()) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
      connectedSourcesRef.current.clear();

      try {
        silentSourceRef.current?.stop();
        silentSourceRef.current?.disconnect();
        silentGainRef.current?.disconnect();
      } catch {
        // Ignore teardown errors
      }
      silentSourceRef.current = null;
      silentGainRef.current = null;

      activeChunksRef.current = [];
      completedClipsRef.current = [];
      destNodeRef.current = null;

      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
      audioCtxRef.current = null;
      setReady(false);
      setBufferedSeconds(0);
    };

    if (!roomId) {
      teardown();
      return;
    }

    const mime = pickSupportedRecorderMime();
    const AudioCtxCtor =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;

    if (!mime || !AudioCtxCtor) {
      setReady(false);
      return;
    }

    mimeRef.current = mime;

    try {
      const ctx = new AudioCtxCtor();
      const dest = ctx.createMediaStreamDestination();

      // Feed an inaudible constant clock into dest so WebM recording stays continuous
      if (typeof ctx.createConstantSource === 'function') {
        const silentSrc = ctx.createConstantSource();
        silentSrc.offset.value = 0;
        const silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        silentSrc.connect(silentGain);
        silentGain.connect(dest);
        silentSrc.start();
        silentSourceRef.current = silentSrc;
        silentGainRef.current = silentGain;
      }

      audioCtxRef.current = ctx;
      destNodeRef.current = dest;

      // Unlock suspended AudioContext on any user interaction and upgrade recorder from direct-mic -> mixer
      const tryResumeMixer = () => {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') return;
        if (audioCtxRef.current.state === 'suspended') {
          void audioCtxRef.current
            .resume()
            .then(() => {
              if (
                mountedRoomRef.current === roomId &&
                connectedSourcesRef.current.size > 0 &&
                recorderModeRef.current !== 'mixer'
              ) {
                void finalizeCurrentRecorder().then(() => {
                  if (mountedRoomRef.current === roomId) startFreshRecorder();
                });
              }
            })
            .catch(() => {});
        } else if (
          connectedSourcesRef.current.size > 0 &&
          recorderModeRef.current !== 'mixer'
        ) {
          void finalizeCurrentRecorder().then(() => {
            if (mountedRoomRef.current === roomId) startFreshRecorder();
          });
        }
      };

      window.addEventListener('pointerdown', tryResumeMixer, { passive: true });
      window.addEventListener('keydown', tryResumeMixer, { passive: true });

      rotationTimerRef.current = window.setInterval(() => {
        if (!recorderRef.current) {
          startFreshRecorder();
          return;
        }
        void finalizeCurrentRecorder().then(() => {
          if (mountedRoomRef.current === roomId) {
            startFreshRecorder();
          }
        });
      }, CLIP_ROTATION_MS);

      return () => {
        window.removeEventListener('pointerdown', tryResumeMixer);
        window.removeEventListener('keydown', tryResumeMixer);
        teardown();
      };
    } catch {
      teardown();
      return;
    }
  }, [finalizeCurrentRecorder, roomId, startFreshRecorder]);

  // Connect local mic + remote peer audio tracks and start/upgrade recorder once tracks are live
  useEffect(() => {
    const ctx = audioCtxRef.current;
    const dest = destNodeRef.current;
    if (!roomId || !ctx || !dest) return;

    const desiredTracks = new Map<string, MediaStreamTrack>();
    if (localAudioTrack && localAudioTrack.readyState === 'live') {
      desiredTracks.set(`local:${localAudioTrack.id}`, localAudioTrack);
    }

    for (const [peerId, snapshot] of remotePeers.entries()) {
      const remoteTrack = snapshot.audioStream?.getAudioTracks()[0] ?? null;
      if (remoteTrack && remoteTrack.readyState === 'live') {
        desiredTracks.set(`remote:${peerId}:${remoteTrack.id}`, remoteTrack);
      }
    }

    for (const [key, node] of Array.from(connectedSourcesRef.current.entries())) {
      if (!desiredTracks.has(key)) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        connectedSourcesRef.current.delete(key);
      }
    }

    for (const [key, track] of desiredTracks.entries()) {
      if (connectedSourcesRef.current.has(key)) continue;
      try {
        const source = ctx.createMediaStreamSource(new MediaStream([track]));
        source.connect(dest);
        connectedSourcesRef.current.set(key, source);
      } catch {
        // Ignore transient track attach errors
      }
    }

    if (connectedSourcesRef.current.size === 0) return;

    const ensureRecording = () => {
      if (mountedRoomRef.current !== roomId) return;
      if (!recorderRef.current) {
        startFreshRecorder();
      } else if (ctx.state === 'running' && recorderModeRef.current === 'direct-mic') {
        // Upgrade smoothly from solo direct-mic to full mixed room audio once AudioContext is running
        void finalizeCurrentRecorder().then(() => {
          if (mountedRoomRef.current === roomId) startFreshRecorder();
        });
      }
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(ensureRecording)
        .catch(() => {
          // Still start direct-mic fallback immediately so speech right after F5 is never lost
          ensureRecording();
        });
    } else {
      ensureRecording();
    }
  }, [finalizeCurrentRecorder, localAudioTrack, remotePeers, roomId, startFreshRecorder]);

  /**
   * Captures the last 3–4 minutes of room audio on demand when someone asks @AI.
   */
  const captureRecentAudioClips = useCallback(async (): Promise<CapturedAudioClip[]> => {
    if (!mountedRoomRef.current) return [];

    await finalizeCurrentRecorder();
    startFreshRecorder();

    const clips = [...completedClipsRef.current];
    if (clips.length === 0) return [];

    const selected: StoredClip[] = [];
    let totalBytes = 0;
    for (let i = clips.length - 1; i >= 0; i -= 1) {
      const c = clips[i];
      if (totalBytes + c.blob.size > MAX_TOTAL_BINARY_BYTES) continue;
      selected.unshift(c);
      totalBytes += c.blob.size;
    }

    const encoded = await Promise.all(
      selected.map(async (c) => ({
        mimeType: c.mimeType,
        base64Data: await blobToBase64(c.blob),
      }))
    );

    return encoded.filter((c) => c.base64Data.length > 0);
  }, [finalizeCurrentRecorder, startFreshRecorder]);

  return {
    ready,
    bufferedSeconds,
    captureRecentAudioClips,
  };
}
