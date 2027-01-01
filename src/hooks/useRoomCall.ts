'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { soundEffects } from '@/lib/sound/sound-effects';
import { AudioLevelDetector } from '@/lib/webrtc/audio-level';
import { fetchDynamicIceConfig } from '@/lib/webrtc/ice-config';
import {
  acquireCameraTrack,
  acquireMicrophoneTrack,
  acquireScreenShareStream,
  applyScreenSharePresetToTrack,
  getMicrophonePermissionState,
  isMobileBrowser,
  stopStreamSafely,
  stopTrackSafely,
  type MediaPermissionState,
  type ScreenSharePreset,
} from '@/lib/webrtc/media-controller';
import { PeerManager, type RemotePeerSnapshot } from '@/lib/webrtc/peer-manager';
import {
  measureConnectionQuality,
  type ConnectionQualitySnapshot,
} from '@/lib/webrtc/stats-monitor';
import {
  startNativeCallService,
  stopNativeCallService,
} from '@/lib/native-bridge';

interface UseRoomCallOptions {
  roomId: string | null;
  selfUserId: string;
  participantIds: string[];
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const IDLE_QUALITY: ConnectionQualitySnapshot = {
  level: 'idle',
  rttMs: null,
  packetLossPct: null,
  peerCount: 0,
  routeType: 'unknown',
  protocol: 'unknown',
  relayHost: null,
};

export function useRoomCall({
  roomId,
  selfUserId,
  participantIds,
  onNotify,
}: UseRoomCallOptions) {
  const [micEnabled, setMicEnabled] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [localAudioTrack, setLocalAudioTrack] = useState<MediaStreamTrack | null>(null);
  const [localCameraStream, setLocalCameraStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [watchingScreenUserId, setWatchingScreenUserId] = useState<string | null>(null);
  const [remotePeers, setRemotePeers] = useState<Map<string, RemotePeerSnapshot>>(
    () => new Map()
  );
  const [connectionQuality, setConnectionQuality] =
    useState<ConnectionQualitySnapshot>(IDLE_QUALITY);
  const [hasTurn, setHasTurn] = useState(false);
  const [micPermissionState, setMicPermissionState] = useState<MediaPermissionState>('unknown');
  const [screenSharePreset, setScreenSharePresetState] = useState<ScreenSharePreset>('detail');
  const [cameraBusy, setCameraBusy] = useState(false);
  const [screenBusy, setScreenBusy] = useState(false);

  const peerManagerRef = useRef<PeerManager | null>(null);
  const audioTrackRef = useRef<MediaStreamTrack | null>(null);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<AudioLevelDetector | null>(null);
  const deafenedRef = useRef(false);
  const watchingRef = useRef<string | null>(null);
  const notifyRef = useRef(onNotify);
  const participantIdsRef = useRef(participantIds);
  const roomIdRef = useRef(roomId);

  deafenedRef.current = deafened;
  watchingRef.current = watchingScreenUserId;
  notifyRef.current = onNotify;
  participantIdsRef.current = participantIds;
  roomIdRef.current = roomId;

  const syncServerScreenFlag = useCallback((targetRoomId: string, active: boolean) => {
    void fetch(`/api/rooms/${targetRoomId}/media-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isScreenSharing: active }),
    }).catch(() => {});
  }, []);

  // Main lifecycle: connect WebRTC + load ICE/TURN + acquire microphone in parallel
  useEffect(() => {
    if (!roomId) {
      setMicEnabled(false);
      setDeafened(false);
      setCameraEnabled(false);
      setScreenSharing(false);
      setLocalSpeaking(false);
      setLocalAudioTrack(null);
      setLocalCameraStream(null);
      setLocalScreenStream(null);
      setWatchingScreenUserId(null);
      setRemotePeers(new Map());
      setConnectionQuality(IDLE_QUALITY);
      return;
    }

    let cancelled = false;
    const supabase = createClient();
    const detector = new AudioLevelDetector();
    detectorRef.current = detector;

    setCameraEnabled(false);
    setScreenSharing(false);
    setDeafened(false);
    setLocalSpeaking(false);
    setLocalAudioTrack(null);
    setLocalCameraStream(null);
    setLocalScreenStream(null);
    setWatchingScreenUserId(null);
    setRemotePeers(new Map());
    setConnectionQuality(IDLE_QUALITY);

    const signalChannel = supabase.channel(`room:${roomId}:signal`, {
      config: {
        broadcast: { self: false },
      },
    });

    const manager = new PeerManager({
      selfId: selfUserId,
      channel: signalChannel,
      initialFlags: {
        micEnabled: false,
        cameraEnabled: false,
        deafened: false,
        speaking: false,
        screenSharing: false,
      },
      onPeersChange: (nextPeers) => {
        if (!cancelled) {
          setRemotePeers(nextPeers);
        }
      },
      onPeerConnectedEvent: () => {
        if (!cancelled) {
          soundEffects.playJoinRoom(deafenedRef.current);
        }
      },
      onPeerDisconnectedEvent: () => {
        if (!cancelled) {
          soundEffects.playLeaveRoom(deafenedRef.current);
        }
      },
    });

    peerManagerRef.current = manager;

    // Start fetching ICE/TURN config and check microphone permission safely in parallel
    const iceConfigPromise = fetchDynamicIceConfig();
    const micPromise = (async () => {
      const permState = await getMicrophonePermissionState();
      if (cancelled) return { track: null, errorMessage: null, denied: false };

      setMicPermissionState(permState);

      if (permState === 'denied') {
        return { track: null, errorMessage: null, denied: true };
      }

      // On mobile browsers/PWA, if permission hasn't been granted yet ('prompt'),
      // wait for an explicit tap on the in-app Mic prompt button so the OS dialog is never suppressed.
      if (permState === 'prompt' && isMobileBrowser()) {
        return { track: null, errorMessage: null, denied: false };
      }

      return acquireMicrophoneTrack();
    })();

    void micPromise.then(({ track, errorMessage, denied }) => {
      if (cancelled) {
        stopTrackSafely(track);
        return;
      }

      if (track) {
        setMicPermissionState('granted');
        audioTrackRef.current = track;
        setLocalAudioTrack(track);
        track.enabled = !deafenedRef.current;
        setMicEnabled(!deafenedRef.current);
        manager.setLocalAudioTrack(track);
        manager.updateLocalFlags({ micEnabled: !deafenedRef.current });

        detector.start(track, (speaking) => {
          if (cancelled) return;
          setLocalSpeaking(speaking);
          manager.broadcastSpeaking(speaking);
        });
      } else {
        setMicEnabled(false);
        if (denied) {
          setMicPermissionState('denied');
        }
        if (errorMessage) {
          notifyRef.current(errorMessage, 'error');
        }
      }
    });

    signalChannel
      .on('broadcast', { event: 'signal' }, ({ payload }) => {
        void manager.handleSignal(payload);
      })
      .subscribe(async (status) => {
        if (cancelled || status !== 'SUBSCRIBED') return;

        soundEffects.playJoinRoom(false);

        const { rtcConfig, hasTurn: turnAvailable } = await iceConfigPromise;
        if (cancelled) return;

        manager.setRtcConfiguration(rtcConfig);
        setHasTurn(turnAvailable);

        // Give mic up to 600ms to finish if already permitted (1-pass SDP),
        // without blocking signaling if user is still looking at the permission dialog.
        await Promise.race([
          micPromise,
          new Promise<void>((resolve) => window.setTimeout(resolve, 600)),
        ]);

        if (cancelled) return;
        manager.markReady(participantIdsRef.current);
      });

    const statsTimer = window.setInterval(async () => {
      if (cancelled || !peerManagerRef.current) return;
      const snapshot = await measureConnectionQuality(
        peerManagerRef.current.getPeerConnections()
      );
      if (!cancelled) {
        setConnectionQuality(snapshot);
        peerManagerRef.current.adaptToNetworkQuality(snapshot);
      }
    }, 3000);

    return () => {
      cancelled = true;
      window.clearInterval(statsTimer);
      detector.stop();
      detectorRef.current = null;

      manager.destroy();
      peerManagerRef.current = null;

      stopTrackSafely(audioTrackRef.current);
      audioTrackRef.current = null;
      stopTrackSafely(cameraTrackRef.current);
      cameraTrackRef.current = null;
      stopStreamSafely(screenStreamRef.current);
      screenStreamRef.current = null;

      void supabase.removeChannel(signalChannel);
    };
  }, [roomId, selfUserId]);

  useEffect(() => {
    if (!roomId || !peerManagerRef.current) return;
    peerManagerRef.current.syncParticipantIds(participantIds);
  }, [roomId, participantIds]);

  // Keep mobile PWA/browser calls alive in the background:
  // Android Chrome only keeps background tabs unfrozen when there is an ACTIVE audible
  // HTML <audio> element (pure-zero AudioContext gain=0 fails Chromium's IsAudible check!).
  // We generate a tiny 2s sub-audible (-81 dBFS, 25Hz) PCM WAV blob played at low volume
  // paired with MediaSession handlers so Android keeps WebRTC + WebSockets alive on tab switch.
  useEffect(() => {
    if (!roomId || typeof window === 'undefined') return;

    // 0. If running inside the native Android WithVu.apk wrapper, start the Android
    // Foreground Microphone Service (FOREGROUND_SERVICE_MICROPHONE) so Android OS
    // keeps the mic alive even when switching apps or turning off the screen.
    startNativeCallService('Phòng gọi With Vu');

    const createSubAudibleWavBlobUrl = (): string | null => {
      try {
        const sampleRate = 8000;
        const numSamples = sampleRate * 2; // 2 seconds = exact 50 cycles of 25Hz (zero click on loop)
        const buffer = new ArrayBuffer(44 + numSamples * 2);
        const view = new DataView(buffer);
        const writeStr = (offset: number, str: string) => {
          for (let i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
          }
        };
        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + numSamples * 2, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true); // PCM chunk size
        view.setUint16(20, 1, true); // PCM format
        view.setUint16(22, 1, true); // Mono
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeStr(36, 'data');
        view.setUint32(40, numSamples * 2, true);

        for (let i = 0; i < numSamples; i++) {
          // 25Hz sine with ±4/32767 amplitude (~ -78 dBFS): completely inaudible on phone speakers
          // yet non-zero PCM so Chromium Android activates the Foreground Media Session.
          const sample = Math.round(Math.sin((2 * Math.PI * 25 * i) / sampleRate) * 4);
          view.setInt16(44 + i * 2, sample, true);
        }

        const blob = new Blob([buffer], { type: 'audio/wav' });
        return URL.createObjectURL(blob);
      } catch {
        return null;
      }
    };

    const wavBlobUrl = createSubAudibleWavBlobUrl();
    let keepAliveAudio: HTMLAudioElement | null = null;

    if (wavBlobUrl) {
      keepAliveAudio = document.createElement('audio');
      keepAliveAudio.src = wavBlobUrl;
      keepAliveAudio.loop = true;
      keepAliveAudio.volume = 0.08;
      keepAliveAudio.setAttribute('playsinline', 'true');
      keepAliveAudio.className = 'sr-only';
      document.body.appendChild(keepAliveAudio);
    }

    const startKeepAlivePlayback = () => {
      if (!keepAliveAudio) return;
      if (keepAliveAudio.paused) {
        void keepAliveAudio.play().catch(() => {
          // Autoplay will unlock automatically on the first tap/click
        });
      }
    };

    startKeepAlivePlayback();

    // 2. Claim MediaSession status + handlers so Android shows an active call session
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: 'With Vu — Đang trong cuộc gọi',
          artist: 'Cuộc gọi thoại & video đang hoạt động',
          artwork: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          ],
        });
        navigator.mediaSession.playbackState = 'playing';
        navigator.mediaSession.setActionHandler('play', () => {
          startKeepAlivePlayback();
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          // Keep background call session active if OS sends transient pause
          startKeepAlivePlayback();
        });
      } catch {
        // Ignore browsers with partial MediaSession support
      }
    }

    // 3. Keep screen awake while viewing video/screen share in foreground
    let wakeLock: { release: () => Promise<void> } | null = null;
    const navWithWakeLock = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };

    const requestWakeLock = async () => {
      if (document.visibilityState !== 'visible' || !navWithWakeLock.wakeLock) return;
      try {
        wakeLock = await navWithWakeLock.wakeLock.request('screen');
      } catch {
        // Ignore wakeLock denial on low-battery or unsupported devices
      }
    };

    void requestWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        startKeepAlivePlayback();
        void requestWakeLock();
        peerManagerRef.current?.recoverConnections();
      } else {
        // Ensure keepalive audio is running right as the tab transitions to background
        startKeepAlivePlayback();
      }
    };

    const handleOnline = () => {
      startKeepAlivePlayback();
      peerManagerRef.current?.recoverConnections();
    };

    const handleGestureUnlock = () => {
      startKeepAlivePlayback();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    window.addEventListener('pointerdown', handleGestureUnlock, { passive: true });
    window.addEventListener('touchstart', handleGestureUnlock, { passive: true });

    return () => {
      stopNativeCallService();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pointerdown', handleGestureUnlock);
      window.removeEventListener('touchstart', handleGestureUnlock);

      if (keepAliveAudio) {
        try {
          keepAliveAudio.pause();
          keepAliveAudio.removeAttribute('src');
          keepAliveAudio.load();
          keepAliveAudio.remove();
        } catch {
          // Ignore audio element cleanup errors
        }
        keepAliveAudio = null;
      }
      if (wavBlobUrl) {
        URL.revokeObjectURL(wavBlobUrl);
      }

      if (wakeLock) {
        void wakeLock.release().catch(() => {});
        wakeLock = null;
      }
      if ('mediaSession' in navigator) {
        try {
          navigator.mediaSession.setActionHandler('play', null);
          navigator.mediaSession.setActionHandler('pause', null);
          navigator.mediaSession.playbackState = 'none';
          navigator.mediaSession.metadata = null;
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [roomId]);

  // Auto-stop watching if the watched presenter stopped sharing or left the room
  useEffect(() => {
    if (!watchingScreenUserId) return;
    if (watchingScreenUserId === selfUserId) {
      if (!screenSharing) setWatchingScreenUserId(null);
      return;
    }
    const peer = remotePeers.get(watchingScreenUserId);
    if (!peer || !peer.flags.screenSharing) {
      setWatchingScreenUserId(null);
    }
  }, [remotePeers, screenSharing, selfUserId, watchingScreenUserId]);

  const toggleMic = useCallback(async () => {
    if (!roomId || !peerManagerRef.current) return;

    if (!micEnabled && !audioTrackRef.current) {
      const { track, errorMessage, denied } = await acquireMicrophoneTrack();
      if (!track) {
        if (denied) {
          setMicPermissionState('denied');
        }
        if (errorMessage) notifyRef.current(errorMessage, 'error');
        return;
      }
      setMicPermissionState('granted');
      audioTrackRef.current = track;
      setLocalAudioTrack(track);
      track.enabled = true;
      peerManagerRef.current.setLocalAudioTrack(track);

      if (detectorRef.current) {
        detectorRef.current.start(track, (speaking) => {
          setLocalSpeaking(speaking);
          peerManagerRef.current?.broadcastSpeaking(speaking);
        });
      }

      if (deafenedRef.current) {
        setDeafened(false);
      }
      setMicEnabled(true);
      soundEffects.playMicToggle(true);
      peerManagerRef.current.updateLocalFlags({ micEnabled: true, deafened: false });
      return;
    }

    const nextMic = !micEnabled;
    if (audioTrackRef.current) {
      audioTrackRef.current.enabled = nextMic;
    }

    const nextDeafened = nextMic ? false : deafenedRef.current;
    if (nextMic && deafenedRef.current) {
      setDeafened(false);
    }

    setMicEnabled(nextMic);
    if (!nextMic) {
      setLocalSpeaking(false);
      peerManagerRef.current.broadcastSpeaking(false);
    }

    soundEffects.playMicToggle(nextMic);
    peerManagerRef.current.updateLocalFlags({
      micEnabled: nextMic,
      deafened: nextDeafened,
    });
  }, [micEnabled, roomId]);

  const toggleDeafen = useCallback(() => {
    if (!roomId || !peerManagerRef.current) return;

    const nextDeafened = !deafened;
    setDeafened(nextDeafened);

    if (nextDeafened) {
      if (audioTrackRef.current) {
        audioTrackRef.current.enabled = false;
      }
      setMicEnabled(false);
      setLocalSpeaking(false);
      peerManagerRef.current.broadcastSpeaking(false);
      soundEffects.playDeafenToggle(true);
      peerManagerRef.current.updateLocalFlags({ deafened: true, micEnabled: false });
    } else {
      // REQ-121: keep mic muted when exiting Deafen
      soundEffects.playDeafenToggle(false);
      peerManagerRef.current.updateLocalFlags({ deafened: false, micEnabled: false });
    }
  }, [deafened, roomId]);

  const toggleCamera = useCallback(async () => {
    if (!roomId || !peerManagerRef.current || cameraBusy) return;

    if (cameraEnabled) {
      peerManagerRef.current.setLocalCameraTrack(null);
      stopTrackSafely(cameraTrackRef.current);
      cameraTrackRef.current = null;
      setLocalCameraStream(null);
      setCameraEnabled(false);
      peerManagerRef.current.updateLocalFlags({ cameraEnabled: false });
      return;
    }

    setCameraBusy(true);
    try {
      const { track, errorMessage } = await acquireCameraTrack();
      if (!track) {
        if (errorMessage) notifyRef.current(errorMessage, 'error');
        return;
      }

      cameraTrackRef.current = track;
      setLocalCameraStream(new MediaStream([track]));
      setCameraEnabled(true);
      peerManagerRef.current.setLocalCameraTrack(track);
      peerManagerRef.current.updateLocalFlags({ cameraEnabled: true });

      track.onended = () => {
        peerManagerRef.current?.setLocalCameraTrack(null);
        cameraTrackRef.current = null;
        setLocalCameraStream(null);
        setCameraEnabled(false);
        peerManagerRef.current?.updateLocalFlags({ cameraEnabled: false });
      };
    } finally {
      setCameraBusy(false);
    }
  }, [cameraBusy, cameraEnabled, roomId]);

  const stopLocalScreenShare = useCallback(() => {
    peerManagerRef.current?.setLocalScreenStream(null, null);
    stopStreamSafely(screenStreamRef.current);
    screenStreamRef.current = null;
    setLocalScreenStream(null);
    setScreenSharing(false);
    peerManagerRef.current?.updateLocalFlags({
      screenSharing: false,
      screenStreamId: null,
    });

    if (watchingRef.current === selfUserId) {
      setWatchingScreenUserId(null);
    }
    if (roomIdRef.current) {
      syncServerScreenFlag(roomIdRef.current, false);
    }
  }, [selfUserId, syncServerScreenFlag]);

  const toggleScreenShare = useCallback(async () => {
    if (!roomId || !peerManagerRef.current || screenBusy) return;

    if (screenSharing) {
      stopLocalScreenShare();
      notifyRef.current('Đã dừng chia sẻ màn hình.');
      return;
    }

    setScreenBusy(true);
    try {
      const { stream, videoTrack, cancelled, errorMessage } =
        await acquireScreenShareStream(screenSharePreset);
      if (cancelled) return;
      if (!stream || !videoTrack) {
        if (errorMessage) notifyRef.current(errorMessage, 'error');
        return;
      }

      screenStreamRef.current = stream;
      setLocalScreenStream(stream);
      setScreenSharing(true);

      peerManagerRef.current.setLocalScreenStream(stream, videoTrack, screenSharePreset);
      peerManagerRef.current.updateLocalFlags({
        screenSharing: true,
        screenStreamId: stream.id,
      });
      syncServerScreenFlag(roomId, true);
      notifyRef.current(
        screenSharePreset === 'detail'
          ? 'Đang phát màn hình chế độ Sắc nét (ưu tiên chữ rõ 1080p).'
          : 'Đang phát màn hình chế độ Mượt mà (720p 60fps chơi game).'
      );

      videoTrack.onended = () => {
        stopLocalScreenShare();
      };
    } finally {
      setScreenBusy(false);
    }
  }, [roomId, screenBusy, screenSharePreset, screenSharing, stopLocalScreenShare, syncServerScreenFlag]);

  const setScreenSharePreset = useCallback(
    async (preset: ScreenSharePreset) => {
      setScreenSharePresetState(preset);
      const track = screenStreamRef.current?.getVideoTracks()[0] ?? null;
      if (track) {
        await applyScreenSharePresetToTrack(track, preset);
      }
      peerManagerRef.current?.setLocalScreenPreset(preset);
      notifyRef.current(
        preset === 'detail'
          ? 'Đã chuyển chia sẻ màn hình sang Sắc nét (đọc chữ / code 1080p).'
          : 'Đã chuyển chia sẻ màn hình sang Mượt mà (chơi game 60fps).'
      );
    },
    []
  );

  // REQ-040 & REQ-044: each viewer watches at most 1 screen stream at a time, with retry if stream takes >1.5s
  const watchScreen = useCallback(
    (targetUserId: string | null) => {
      const prev = watchingRef.current;
      if (prev && prev !== selfUserId && prev !== targetUserId) {
        peerManagerRef.current?.stopWatchingScreen(prev);
      }

      setWatchingScreenUserId(targetUserId);

      if (targetUserId && targetUserId !== selfUserId) {
        peerManagerRef.current?.requestWatchScreen(targetUserId);
        window.setTimeout(() => {
          if (
            watchingRef.current === targetUserId &&
            !peerManagerRef.current?.hasRemoteScreenStream(targetUserId)
          ) {
            peerManagerRef.current?.requestWatchScreen(targetUserId);
          }
        }, 1500);
      }
    },
    [selfUserId]
  );

  const reconnectPeer = useCallback((targetUserId: string) => {
    peerManagerRef.current?.reconnectPeer(targetUserId);
    notifyRef.current('Đang thử kết nối lại đường truyền P2P...');
  }, []);

  return {
    micEnabled,
    deafened,
    cameraEnabled,
    cameraBusy,
    screenSharing,
    screenBusy,
    localSpeaking,
    localAudioTrack,
    localCameraStream,
    localScreenStream,
    watchingScreenUserId,
    remotePeers,
    connectionQuality,
    hasTurn,
    micPermissionState,
    screenSharePreset,
    toggleMic,
    toggleDeafen,
    toggleCamera,
    toggleScreenShare,
    setScreenSharePreset,
    watchScreen,
    reconnectPeer,
  };
}
