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
const MIN_VALID_CLIP_BYTES = 1_800; // Skip empty/header-only clips

function pickSupportedRecorderMime(): { recorderMime: string; geminiMime: string } | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return null;

  const candidates: Array<{ recorderMime: string; geminiMime: string }> = [
    { recorderMime: 'audio/webm;codecs=opus', geminiMime: 'audio/webm' },
    { recorderMime: 'audio/webm', geminiMime: 'audio/webm' },
    { recorderMime: 'audio/ogg;codecs=opus', geminiMime: 'audio/ogg' },
    { recorderMime: 'audio/mp4', geminiMime: 'audio/mp4' },
  ];

  for (const item of candidates) {
    if (typeof MediaRecorder.isTypeSupported !== 'function' || MediaRecorder.isTypeSupported(item.recorderMime)) {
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
 * 60s Opus clips (~180 KB/min). Nothing ever leaves the browser unless someone explicitly asks @AI.
 */
export function useRollingAudioBuffer({
  roomId,
  localAudioTrack,
  remotePeers,
}: UseRollingAudioBufferOptions) {
  const [ready, setReady] = useState(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const destNodeRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const connectedSourcesRef = useRef<Map<string, MediaStreamAudioSourceNode>>(new Map());
  const recorderRef = useRef<MediaRecorder | null>(null);
  const activeChunksRef = useRef<Blob[]>([]);
  const completedClipsRef = useRef<StoredClip[]>([]);
  const mimeRef = useRef<{ recorderMime: string; geminiMime: string } | null>(null);
  const rotationTimerRef = useRef<number | null>(null);
  const stoppingPromiseRef = useRef<Promise<StoredClip | null> | null>(null);
  const mountedRoomRef = useRef<string | null>(null);

  const startFreshRecorder = useCallback(() => {
    const dest = destNodeRef.current;
    const mime = mimeRef.current;
    if (!dest || !mime || !mountedRoomRef.current) return;

    try {
      const options: MediaRecorderOptions = {
        audioBitsPerSecond: 24_000,
        ...(mime.recorderMime ? { mimeType: mime.recorderMime } : {}),
      };
      const recorder = new MediaRecorder(dest.stream, options);
      activeChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          activeChunksRef.current.push(ev.data);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
    } catch {
      recorderRef.current = null;
    }
  }, []);

  const finalizeCurrentRecorder = useCallback((): Promise<StoredClip | null> => {
    if (stoppingPromiseRef.current) return stoppingPromiseRef.current;

    const recorder = recorderRef.current;
    const mime = mimeRef.current;
    if (!recorder || !mime || recorder.state === 'inactive') {
      return Promise.resolve(null);
    }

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
            createdAt: Date.now(),
          };
          completedClipsRef.current = [
            ...completedClipsRef.current.slice(-(MAX_COMPLETED_CLIPS - 1)),
            clip,
          ];
          resolve(clip);
        } else {
          resolve(null);
        }
      };

      const fallbackTimer = window.setTimeout(finish, 800);
      recorder.onstop = () => {
        window.clearTimeout(fallbackTimer);
        finish();
      };

      try {
        recorder.stop();
      } catch {
        window.clearTimeout(fallbackTimer);
        finish();
      }
    }).finally(() => {
      stoppingPromiseRef.current = null;
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
      }
    });

    stoppingPromiseRef.current = promise;
    return promise;
  }, []);

  // Room lifecycle: create mixer AudioContext + rotating 60s recorder
  useEffect(() => {
    mountedRoomRef.current = roomId;

    const teardown = () => {
      if (rotationTimerRef.current !== null) {
        window.clearInterval(rotationTimerRef.current);
        rotationTimerRef.current = null;
      }
      const rec = recorderRef.current;
      recorderRef.current = null;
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
      activeChunksRef.current = [];
      completedClipsRef.current = [];
      destNodeRef.current = null;

      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
      audioCtxRef.current = null;
      setReady(false);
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
      audioCtxRef.current = ctx;
      destNodeRef.current = dest;

      startFreshRecorder();
      setReady(true);

      rotationTimerRef.current = window.setInterval(() => {
        void finalizeCurrentRecorder().then(() => {
          if (mountedRoomRef.current === roomId) {
            startFreshRecorder();
          }
        });
      }, CLIP_ROTATION_MS);
    } catch {
      teardown();
    }

    return teardown;
  }, [finalizeCurrentRecorder, roomId, startFreshRecorder]);

  // Dynamically connect/disconnect local mic track & all remote peers' audio tracks into the mixer
  useEffect(() => {
    const ctx = audioCtxRef.current;
    const dest = destNodeRef.current;
    if (!roomId || !ctx || !dest) return;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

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

    // Disconnect stale sources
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

    // Connect new sources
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
  }, [localAudioTrack, remotePeers, roomId]);

  /**
   * Captures the last 3–4 minutes of room audio on demand (when someone asks @AI).
   * Finalizes the active clip so speech up to the exact millisecond is included,
   * immediately restarts recording, and returns base64 clips capped within Vercel limits.
   */
  const captureRecentAudioClips = useCallback(async (): Promise<CapturedAudioClip[]> => {
    if (!mountedRoomRef.current) return [];

    await finalizeCurrentRecorder();
    startFreshRecorder();

    const clips = [...completedClipsRef.current];
    if (clips.length === 0) return [];

    // Keep most recent clips within MAX_TOTAL_BINARY_BYTES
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
    captureRecentAudioClips,
  };
}
