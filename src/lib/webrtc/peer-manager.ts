import type { RealtimeChannel } from '@supabase/supabase-js';
import { getRtcConfiguration } from '@/lib/webrtc/ice-config';

export interface PeerMediaFlags {
  micEnabled: boolean;
  cameraEnabled: boolean;
  deafened: boolean;
  speaking: boolean;
  screenSharing: boolean;
  cameraStreamId?: string | null;
  screenStreamId?: string | null;
}

export interface RemotePeerSnapshot {
  userId: string;
  audioStream: MediaStream | null;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  flags: PeerMediaFlags;
  connectionState: RTCPeerConnectionState;
}

interface SignalEnvelope {
  from: string;
  to?: string;
  type:
    | 'peer-hello'
    | 'peer-bye'
    | 'description'
    | 'ice-candidate'
    | 'media-state'
    | 'speaking-state'
    | 'screen-watch-request'
    | 'screen-watch-ack'
    | 'screen-watch-stop';
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  flags?: Partial<PeerMediaFlags>;
  speaking?: boolean;
  screenStreamId?: string | null;
}

interface PeerEntry {
  userId: string;
  pc: RTCPeerConnection;
  audioSender: RTCRtpSender | null;
  cameraSender: RTCRtpSender | null;
  screenSender: RTCRtpSender | null;
  expectedCameraStreamId: string | null;
  expectedScreenStreamId: string | null;
  audioStream: MediaStream | null;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  flags: PeerMediaFlags;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  iceRestartTimer: number | null;
}

const DEFAULT_FLAGS: PeerMediaFlags = {
  micEnabled: false,
  cameraEnabled: false,
  deafened: false,
  speaking: false,
  screenSharing: false,
  cameraStreamId: null,
  screenStreamId: null,
};

/**
 * WebRTC P2P Mesh manager using MDN Perfect Negotiation over Supabase Realtime Broadcast.
 * Key guarantees:
 * 1. Never creates PeerConnections or sends SDP before `markReady()` (after channel is SUBSCRIBED
 *    and initial microphone acquisition has finished), preventing dropped initial SDP offers.
 * 2. Uses explicit `pc.addTrack(track, taggedStream)` so every audio, camera, and screen share
 *    track always negotiates cleanly with `sendrecv` direction and guaranteed `ontrack` delivery.
 * 3. On-Demand Screen Share adds/removes the 720p@60fps track per watching peer only.
 */
export class PeerManager {
  private readonly selfId: string;
  private readonly channel: RealtimeChannel;
  private readonly onPeersChange: (peers: Map<string, RemotePeerSnapshot>) => void;
  private readonly onPeerConnectedEvent?: (userId: string) => void;
  private readonly onPeerDisconnectedEvent?: (userId: string) => void;

  private readonly peers = new Map<string, PeerEntry>();
  private readonly screenWatchers = new Set<string>();
  private ready = false;
  private pendingParticipantIds: string[] = [];

  private localAudioStream: MediaStream | null = null;
  private localAudioTrack: MediaStreamTrack | null = null;
  private localCameraStream: MediaStream | null = null;
  private localCameraTrack: MediaStreamTrack | null = null;
  private localScreenStream: MediaStream | null = null;
  private localScreenTrack: MediaStreamTrack | null = null;
  private localFlags: PeerMediaFlags = { ...DEFAULT_FLAGS };
  private destroyed = false;

  constructor(options: {
    selfId: string;
    channel: RealtimeChannel;
    initialFlags: PeerMediaFlags;
    onPeersChange: (peers: Map<string, RemotePeerSnapshot>) => void;
    onPeerConnectedEvent?: (userId: string) => void;
    onPeerDisconnectedEvent?: (userId: string) => void;
  }) {
    this.selfId = options.selfId;
    this.channel = options.channel;
    this.localFlags = { ...options.initialFlags };
    this.onPeersChange = options.onPeersChange;
    this.onPeerConnectedEvent = options.onPeerConnectedEvent;
    this.onPeerDisconnectedEvent = options.onPeerDisconnectedEvent;
  }

  /** Must be called ONLY after Realtime channel is SUBSCRIBED and initial mic check finished. */
  markReady(participantIds: string[]): void {
    if (this.destroyed) return;
    this.ready = true;
    this.pendingParticipantIds = participantIds;
    this.syncParticipantIds(participantIds);
    this.announceJoin();
  }

  private sendSignal(envelope: Omit<SignalEnvelope, 'from'>): void {
    if (this.destroyed || !this.ready) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'signal',
      payload: {
        ...envelope,
        from: this.selfId,
      },
    });
  }

  announceJoin(): void {
    this.sendSignal({
      type: 'peer-hello',
      flags: this.localFlags,
    });
  }

  setLocalAudioTrack(track: MediaStreamTrack | null): void {
    this.localAudioTrack = track;
    this.localAudioStream = track ? new MediaStream([track]) : null;
    if (!this.ready) return;
    for (const entry of this.peers.values()) {
      void this.syncAudioSender(entry);
    }
  }

  setLocalCameraTrack(track: MediaStreamTrack | null): void {
    this.localCameraTrack = track;
    this.localCameraStream = track ? new MediaStream([track]) : null;
    this.localFlags = {
      ...this.localFlags,
      cameraEnabled: Boolean(track),
      cameraStreamId: this.localCameraStream?.id ?? null,
    };
    if (!this.ready) return;
    for (const entry of this.peers.values()) {
      void this.syncCameraSender(entry);
    }
    this.applyAdaptiveCameraBitrate();
  }

  setLocalScreenStream(stream: MediaStream | null, videoTrack: MediaStreamTrack | null): void {
    this.localScreenStream = stream;
    this.localScreenTrack = videoTrack;
    this.localFlags = {
      ...this.localFlags,
      screenSharing: Boolean(stream && videoTrack),
      screenStreamId: stream?.id ?? null,
    };

    if (!stream || !videoTrack) {
      this.screenWatchers.clear();
    }

    if (!this.ready) return;
    for (const entry of this.peers.values()) {
      void this.syncScreenSender(entry);
    }
  }

  requestWatchScreen(targetUserId: string): void {
    if (!this.ready || targetUserId === this.selfId) return;
    this.ensurePeer(targetUserId, false);
    this.sendSignal({
      to: targetUserId,
      type: 'screen-watch-request',
    });
  }

  stopWatchingScreen(targetUserId: string): void {
    if (targetUserId === this.selfId) return;
    const entry = this.peers.get(targetUserId);
    if (entry) {
      entry.screenStream = null;
      this.emitSnapshots();
    }
    this.sendSignal({
      to: targetUserId,
      type: 'screen-watch-stop',
    });
  }

  hasRemoteScreenStream(targetUserId: string): boolean {
    return Boolean(this.peers.get(targetUserId)?.screenStream);
  }

  updateLocalFlags(patch: Partial<PeerMediaFlags>): void {
    this.localFlags = { ...this.localFlags, ...patch };
    this.sendSignal({
      type: 'media-state',
      flags: this.localFlags,
    });
  }

  broadcastSpeaking(speaking: boolean): void {
    if (this.localFlags.speaking === speaking) return;
    this.localFlags = { ...this.localFlags, speaking };
    this.sendSignal({
      type: 'speaking-state',
      speaking,
    });
  }

  syncParticipantIds(remoteUserIds: string[]): void {
    this.pendingParticipantIds = remoteUserIds;
    if (!this.ready) return;

    const activeSet = new Set(remoteUserIds.filter((id) => id !== this.selfId));

    for (const existingId of Array.from(this.peers.keys())) {
      if (!activeSet.has(existingId)) {
        this.removePeer(existingId, true);
      }
    }

    for (const remoteId of activeSet) {
      if (!this.peers.has(remoteId)) {
        this.ensurePeer(remoteId, false);
      }
    }
  }

  async handleSignal(raw: unknown): Promise<void> {
    if (this.destroyed || !this.ready || !raw || typeof raw !== 'object') return;
    const msg = raw as SignalEnvelope;
    if (!msg.from || msg.from === this.selfId) return;
    if (msg.to && msg.to !== this.selfId) return;

    if (msg.type === 'peer-hello') {
      const isNew = !this.peers.has(msg.from);
      const entry = this.ensurePeer(msg.from, isNew);
      if (msg.flags) {
        this.applyRemoteFlags(entry, msg.flags);
      }
      this.sendSignal({
        to: msg.from,
        type: 'media-state',
        flags: this.localFlags,
      });
      // If we are impolite and connection hasn't negotiated yet, kick off an offer cleanly
      if (this.selfId > msg.from && entry.pc.signalingState === 'stable' && !entry.pc.remoteDescription) {
        void this.triggerOffer(entry);
      }
      return;
    }

    if (msg.type === 'peer-bye') {
      this.removePeer(msg.from, true);
      return;
    }

    if (msg.type === 'media-state') {
      const entry = this.ensurePeer(msg.from, false);
      if (msg.flags) {
        this.applyRemoteFlags(entry, msg.flags);
      }
      return;
    }

    if (msg.type === 'speaking-state') {
      const entry = this.peers.get(msg.from);
      if (entry && typeof msg.speaking === 'boolean') {
        entry.flags = { ...entry.flags, speaking: msg.speaking };
        this.emitSnapshots();
      }
      return;
    }

    if (msg.type === 'screen-watch-request') {
      this.screenWatchers.add(msg.from);
      const entry = this.ensurePeer(msg.from, false);
      if (this.localScreenStream && this.localScreenTrack) {
        this.sendSignal({
          to: msg.from,
          type: 'screen-watch-ack',
          screenStreamId: this.localScreenStream.id,
        });
        await this.syncScreenSender(entry);
      }
      return;
    }

    if (msg.type === 'screen-watch-ack') {
      const entry = this.ensurePeer(msg.from, false);
      if (msg.screenStreamId) {
        entry.expectedScreenStreamId = msg.screenStreamId;
      }
      return;
    }

    if (msg.type === 'screen-watch-stop') {
      this.screenWatchers.delete(msg.from);
      const entry = this.peers.get(msg.from);
      if (entry) {
        await this.syncScreenSender(entry);
      }
      return;
    }

    const entry = this.ensurePeer(msg.from, false);
    const polite = this.selfId < msg.from;

    if (msg.type === 'description' && msg.description) {
      const description = msg.description;
      try {
        const readyForOffer =
          !entry.makingOffer &&
          (entry.pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;

        entry.ignoreOffer = !polite && offerCollision;
        if (entry.ignoreOffer) return;

        entry.isSettingRemoteAnswerPending = description.type === 'answer';
        await entry.pc.setRemoteDescription(description);
        entry.isSettingRemoteAnswerPending = false;

        if (description.type === 'offer') {
          await entry.pc.setLocalDescription();
          if (entry.pc.localDescription) {
            this.sendSignal({
              to: msg.from,
              type: 'description',
              description: entry.pc.localDescription.toJSON(),
            });
          }
        }
      } catch {
        entry.isSettingRemoteAnswerPending = false;
      }
      return;
    }

    if (msg.type === 'ice-candidate' && msg.candidate) {
      try {
        await entry.pc.addIceCandidate(msg.candidate);
      } catch {
        // Ignore stale candidates
      }
    }
  }

  getPeerConnections(): RTCPeerConnection[] {
    return Array.from(this.peers.values()).map((e) => e.pc);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.sendSignal({ type: 'peer-bye' });
    this.destroyed = true;
    this.ready = false;
    this.screenWatchers.clear();

    for (const userId of Array.from(this.peers.keys())) {
      this.removePeer(userId, false);
    }
  }

  private applyRemoteFlags(entry: PeerEntry, flags: Partial<PeerMediaFlags>): void {
    entry.flags = { ...entry.flags, ...flags };
    if (flags.cameraStreamId) {
      entry.expectedCameraStreamId = flags.cameraStreamId;
    }
    if (flags.screenStreamId) {
      entry.expectedScreenStreamId = flags.screenStreamId;
    }
    if (flags.screenSharing === false) {
      entry.screenStream = null;
      entry.expectedScreenStreamId = null;
    }
    this.emitSnapshots();
  }

  private async triggerOffer(entry: PeerEntry): Promise<void> {
    if (this.destroyed || entry.makingOffer) return;
    try {
      entry.makingOffer = true;
      await entry.pc.setLocalDescription();
      if (entry.pc.localDescription) {
        this.sendSignal({
          to: entry.userId,
          type: 'description',
          description: entry.pc.localDescription.toJSON(),
        });
      }
    } catch {
      // Ignore transient negotiation errors
    } finally {
      entry.makingOffer = false;
    }
  }

  private ensurePeer(remoteUserId: string, notifyJoin: boolean): PeerEntry {
    const existing = this.peers.get(remoteUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(getRtcConfiguration());
    const entry: PeerEntry = {
      userId: remoteUserId,
      pc,
      audioSender: null,
      cameraSender: null,
      screenSender: null,
      expectedCameraStreamId: null,
      expectedScreenStreamId: null,
      audioStream: null,
      cameraStream: null,
      screenStream: null,
      flags: { ...DEFAULT_FLAGS },
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      iceRestartTimer: null,
    };

    this.peers.set(remoteUserId, entry);

    pc.onnegotiationneeded = () => {
      void this.triggerOffer(entry);
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.sendSignal({
          to: remoteUserId,
          type: 'ice-candidate',
          candidate: candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (event) => {
      const track = event.track;
      const incomingStream = event.streams[0] ?? null;
      const streamId = incomingStream?.id ?? null;

      if (track.kind === 'audio') {
        entry.audioStream = new MediaStream([track]);
        track.onunmute = () => {
          entry.audioStream = new MediaStream([track]);
          this.emitSnapshots();
        };
      } else if (track.kind === 'video') {
        const isScreenById = Boolean(
          streamId && entry.expectedScreenStreamId && streamId === entry.expectedScreenStreamId
        );
        const isCameraById = Boolean(
          streamId && entry.expectedCameraStreamId && streamId === entry.expectedCameraStreamId
        );
        // Fallback when streamId hasn't arrived yet: if screenSharing is active and camera isn't (or camera already exists)
        const isScreenFallback =
          !isCameraById &&
          entry.flags.screenSharing &&
          (!entry.flags.cameraEnabled || Boolean(entry.cameraStream));
        const isScreenTrack = isScreenById || isScreenFallback;

        if (isScreenTrack) {
          entry.screenStream = new MediaStream([track]);
          track.onunmute = () => {
            entry.screenStream = new MediaStream([track]);
            this.emitSnapshots();
          };
          track.onended = () => {
            entry.screenStream = null;
            this.emitSnapshots();
          };
        } else {
          entry.cameraStream = new MediaStream([track]);
          track.onunmute = () => {
            entry.cameraStream = new MediaStream([track]);
            this.emitSnapshots();
          };
          track.onended = () => {
            entry.cameraStream = null;
            this.emitSnapshots();
          };
        }
      }

      this.emitSnapshots();
    };

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed) return;
      const state = pc.iceConnectionState;

      if (state === 'connected' || state === 'completed') {
        if (entry.iceRestartTimer !== null) {
          window.clearTimeout(entry.iceRestartTimer);
          entry.iceRestartTimer = null;
        }
      } else if (state === 'failed') {
        pc.restartIce();
      } else if (state === 'disconnected') {
        if (entry.iceRestartTimer === null) {
          entry.iceRestartTimer = window.setTimeout(() => {
            entry.iceRestartTimer = null;
            if (
              !this.destroyed &&
              (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')
            ) {
              pc.restartIce();
            }
          }, 2500);
        }
      }
      this.emitSnapshots();
    };

    pc.onconnectionstatechange = () => {
      this.emitSnapshots();
    };

    // Attach our active local tracks immediately via addTrack (guarantees sendrecv negotiation!)
    void this.syncAudioSender(entry);
    void this.syncCameraSender(entry);
    void this.syncScreenSender(entry);

    // If we have NO local tracks yet (e.g. mic permission denied), add a recvonly audio transceiver
    // so we can still receive remote peers' voices cleanly.
    if (!this.localAudioTrack && this.selfId > remoteUserId) {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    this.applyAdaptiveCameraBitrate();
    this.emitSnapshots();

    if (notifyJoin) {
      this.onPeerConnectedEvent?.(remoteUserId);
    }

    return entry;
  }

  private async syncAudioSender(entry: PeerEntry): Promise<void> {
    try {
      if (this.localAudioTrack && this.localAudioStream) {
        if (entry.audioSender) {
          await entry.audioSender.replaceTrack(this.localAudioTrack);
        } else {
          entry.audioSender = entry.pc.addTrack(this.localAudioTrack, this.localAudioStream);
        }
      } else if (entry.audioSender) {
        await entry.audioSender.replaceTrack(null);
      }
    } catch {
      // Ignore closed peer
    }
  }

  private async syncCameraSender(entry: PeerEntry): Promise<void> {
    try {
      if (this.localCameraTrack && this.localCameraStream) {
        if (entry.cameraSender) {
          await entry.cameraSender.replaceTrack(this.localCameraTrack);
        } else {
          entry.cameraSender = entry.pc.addTrack(this.localCameraTrack, this.localCameraStream);
        }
      } else if (entry.cameraSender) {
        entry.pc.removeTrack(entry.cameraSender);
        entry.cameraSender = null;
      }
    } catch {
      // Ignore closed peer
    }
  }

  private async syncScreenSender(entry: PeerEntry): Promise<void> {
    const shouldSend = Boolean(
      this.localScreenStream &&
        this.localScreenTrack &&
        this.screenWatchers.has(entry.userId)
    );

    try {
      if (shouldSend && this.localScreenStream && this.localScreenTrack) {
        if (entry.screenSender) {
          await entry.screenSender.replaceTrack(this.localScreenTrack);
        } else {
          entry.screenSender = entry.pc.addTrack(
            this.localScreenTrack,
            this.localScreenStream
          );
        }

        const params = entry.screenSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = 3_000_000;
        params.encodings[0].maxFramerate = 60;
        await entry.screenSender.setParameters(params).catch(() => {});
      } else if (entry.screenSender) {
        entry.pc.removeTrack(entry.screenSender);
        entry.screenSender = null;
      }
    } catch {
      // Ignore closed peer
    }
  }

  private applyAdaptiveCameraBitrate(): void {
    const peerCount = this.peers.size;
    if (peerCount === 0) return;

    const maxBitrate =
      peerCount <= 2 ? 1_400_000 : peerCount === 3 ? 1_000_000 : 750_000;

    for (const entry of this.peers.values()) {
      const sender = entry.cameraSender;
      if (!sender || !this.localCameraTrack) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = maxBitrate;
        params.encodings[0].maxFramerate = 30;
        void sender.setParameters(params).catch(() => {});
      } catch {
        // Ignore before negotiation completes
      }
    }
  }

  private removePeer(remoteUserId: string, notifyLeave: boolean): void {
    const entry = this.peers.get(remoteUserId);
    if (!entry) return;

    this.screenWatchers.delete(remoteUserId);
    if (entry.iceRestartTimer !== null) {
      window.clearTimeout(entry.iceRestartTimer);
    }
    try {
      entry.pc.close();
    } catch {
      // Ignore close errors
    }
    this.peers.delete(remoteUserId);
    this.emitSnapshots();

    if (notifyLeave) {
      this.onPeerDisconnectedEvent?.(remoteUserId);
    }
  }

  private emitSnapshots(): void {
    const map = new Map<string, RemotePeerSnapshot>();
    for (const [userId, entry] of this.peers.entries()) {
      map.set(userId, {
        userId,
        audioStream: entry.audioStream,
        cameraStream: entry.cameraStream,
        screenStream: entry.screenStream,
        flags: { ...entry.flags },
        connectionState: entry.pc.connectionState,
      });
    }
    this.onPeersChange(map);
  }
}
