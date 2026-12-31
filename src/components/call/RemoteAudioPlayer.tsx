'use client';

import { useEffect, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import type { RemotePeerSnapshot } from '@/lib/webrtc/peer-manager';

interface PeerAudioElementProps {
  stream: MediaStream | null;
  muted: boolean;
  onAutoplayBlocked: () => void;
  unlockVersion: number;
}

function PeerAudioElement({
  stream,
  muted,
  onAutoplayBlocked,
  unlockVersion,
}: PeerAudioElementProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    if (!stream) {
      el.srcObject = null;
      return;
    }

    el.srcObject = stream;
    el.volume = 1;
    el.muted = muted;

    const tryPlay = () => {
      if (muted) return;
      void el.play().catch((err: unknown) => {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          onAutoplayBlocked();
        }
      });
    };

    tryPlay();

    const track = stream.getAudioTracks()[0];
    if (track) {
      track.addEventListener('unmute', tryPlay);
      return () => {
        track.removeEventListener('unmute', tryPlay);
      };
    }
  }, [stream, muted, onAutoplayBlocked, unlockVersion]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.muted = muted;
    if (!muted && el.srcObject && el.paused) {
      void el.play().catch((err: unknown) => {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          onAutoplayBlocked();
        }
      });
    }
  }, [muted, onAutoplayBlocked, unlockVersion]);

  return <audio ref={audioRef} autoPlay playsInline />;
}

interface RemoteAudioPlayerProps {
  remotePeers: Map<string, RemotePeerSnapshot>;
  localDeafened: boolean;
}

/**
 * Persistent room-level audio renderer for all remote peers.
 * Stays mounted across video layout switches and prompts with a 1-click unlock button
 * if the browser blocks audio autoplay.
 */
export function RemoteAudioPlayer({ remotePeers, localDeafened }: RemoteAudioPlayerProps) {
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [unlockVersion, setUnlockVersion] = useState(0);

  const peersWithAudio = Array.from(remotePeers.values()).filter((p) => Boolean(p.audioStream));

  const handleUnlockAudio = () => {
    setAutoplayBlocked(false);
    setUnlockVersion((v) => v + 1);
  };

  return (
    <>
      <div className="sr-only" aria-hidden="true">
        {peersWithAudio.map((peer) => (
          <PeerAudioElement
            key={peer.userId}
            stream={peer.audioStream}
            muted={localDeafened}
            onAutoplayBlocked={() => setAutoplayBlocked(true)}
            unlockVersion={unlockVersion}
          />
        ))}
      </div>

      {autoplayBlocked && !localDeafened && (
        <div className="mb-2 flex justify-center">
          <button
            type="button"
            onClick={handleUnlockAudio}
            className="inline-flex min-h-[38px] items-center gap-2 rounded-xl bg-[#F97316] px-4 text-xs font-semibold text-white shadow-lg transition-colors hover:bg-[#EA580C]"
          >
            <Volume2 className="h-4 w-4" />
            <span>Trình duyệt đang chặn loa — Bấm vào đây để nghe cuộc gọi</span>
          </button>
        </div>
      )}
    </>
  );
}
