import type { RealtimeChannel } from '@supabase/supabase-js';
import { getRtcConfiguration } from '@/lib/webrtc/ice-config';
import type { ScreenSharePreset } from '@/lib/webrtc/media-controller';
import type { ConnectionQualitySnapshot } from '@/lib/webrtc/stats-monitor';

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
  iceConnectionState: RTCIceConnectionState;
}

interface SignalEnvelope {
  from: string;
  to?: string;
  sessionId?: string;
  forceReset?: boolean;
  type:
    | 'peer-hello'
    | 'peer-hello-ack'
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
  remoteSessionId: string | null;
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
  renegotiateAfterStable: boolean;
  pendingIceCandidates: RTCIceCandidateInit[];
  signalQueue: Promise<void>;
  iceRestartTimer: number | null;
  syncedOnConnect: boolean;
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

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Ensures Opus audio uses In-Band FEC + DTX + 48kbps voice target so speech stays clear
 * even during 4G/Wi-Fi packet loss or jitter spikes.
 */
function enhanceOpusSdp(sdp: string | undefined): string | undefined {
  if (!sdp) return sdp;
  const opusMatch = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000\/2/i);
  if (!opusMatch) return sdp;
  const payloadType = opusMatch[1];
  const fmtpRegex = new RegExp(`(a=fmtp:${payloadType}\\s+[^\\r\\n]+)`, 'i');
  const desiredParams = [
    ['useinbandfec', '1'],
    ['usedtx', '1'],
    ['maxaveragebitrate', '48000'],
  ];

  if (fmtpRegex.test(sdp)) {
    return sdp.replace(fmtpRegex, (line) => {
      let updated = line;
      for (const [key, val] of desiredParams) {
        if (!new RegExp(`(?:^|[;\\s])${key}=`, 'i').test(updated)) {
          updated += `;${key}=${val}`;
        }
      }
      return updated;
    });
  }

  return sdp.replace(
    opusMatch[0],
    `${opusMatch[0]}\r\na=fmtp:${payloadType} minptime=10;useinbandfec=1;usedtx=1;maxaveragebitrate=48000`
  );
}

/**
 * WebRTC P2P Mesh manager using deterministic initial handshake + MDN Perfect Negotiation
 * over Supabase Realtime Broadcast.
 *
 * Key guarantees:
 * 1. Unique `sessionId` + `peer-hello` / `peer-hello-ack` handshake ensures neither peer sends
 *    an initial SDP Offer into an unsubscribed channel (eliminates join-time offer deadlock).
 * 2. Per-peer serialized `signalQueue` + `pendingIceCandidates` buffer ensures early ICE
 *    candidates arriving before `setRemoteDescription` are never dropped over high-latency ISPs.
 * 3. Deterministic initial offerer (`selfId > remoteId`) prevents initial glare while full
 *    Perfect Negotiation + `renegotiateAfterStable` handles mid-call camera/screen toggles.
 * 4. On-Demand Screen Share adds/removes the 720p@60fps track per watching peer only.
 */
export class PeerManager {
  private readonly selfId: string;
  private readonly sessionId: string;
  private readonly channel: RealtimeChannel;
  private readonly onPeersChange: (peers: Map<string, RemotePeerSnapshot>) => void;
  private readonly onPeerConnectedEvent?: (userId: string) => void;
  private readonly onPeerDisconnectedEvent?: (userId: string) => void;

  private rtcConfig: RTCConfiguration;
  private readonly peers = new Map<string, PeerEntry>();
  private readonly screenWatchers = new Set<string>();
  private ready = false;
  private knownParticipantIds = new Set<string>();
  private handshakeTimer: number | null = null;

  private localAudioStream: MediaStream | null = null;
  private localAudioTrack: MediaStreamTrack | null = null;
  private localCameraStream: MediaStream | null = null;
  private localCameraTrack: MediaStreamTrack | null = null;
  private localScreenStream: MediaStream | null = null;
  private localScreenTrack: MediaStreamTrack | null = null;
  private localScreenPreset: ScreenSharePreset = 'detail';
  private networkTier: 'good' | 'fair' | 'poor' = 'good';
  private localFlags: PeerMediaFlags = { ...DEFAULT_FLAGS };
  private destroyed = false;

  constructor(options: {
    selfId: string;
    channel: RealtimeChannel;
    initialFlags: PeerMediaFlags;
    rtcConfig?: RTCConfiguration;
    onPeersChange: (peers: Map<string, RemotePeerSnapshot>) => void;
    onPeerConnectedEvent?: (userId: string) => void;
    onPeerDisconnectedEvent?: (userId: string) => void;
  }) {
    this.selfId = options.selfId;
    this.sessionId = createSessionId();
    this.channel = options.channel;
    this.localFlags = { ...options.initialFlags };
    this.rtcConfig = options.rtcConfig ?? getRtcConfiguration();
    this.onPeersChange = options.onPeersChange;
    this.onPeerConnectedEvent = options.onPeerConnectedEvent;
    this.onPeerDisconnectedEvent = options.onPeerDisconnectedEvent;
  }

  setRtcConfiguration(config: RTCConfiguration): void {
    this.rtcConfig = config;
  }

  /** Must be called ONLY after Realtime channel is SUBSCRIBED. */
  markReady(participantIds: string[]): void {
    if (this.destroyed || this.ready) return;
    this.ready = true;
    this.syncParticipantIds(participantIds);
    this.announceJoin();
    this.startHandshakeLoop();
  }

  private startHandshakeLoop(): void {
    if (this.handshakeTimer !== null || typeof window === 'undefined') return;
    // Periodically nudge any room participant whose peer handshake hasn't completed yet
    this.handshakeTimer = window.setInterval(() => {
      if (this.destroyed || !this.ready) return;
      for (const remoteId of this.knownParticipantIds) {
        const entry = this.peers.get(remoteId);
        if (!entry) {
          this.sendSignal({
            to: remoteId,
            type: 'peer-hello',
            flags: this.localFlags,
          });
        } else if (
          !entry.pc.remoteDescription &&
          entry.pc.signalingState === 'stable' &&
          this.selfId > remoteId
        ) {
          void this.triggerOffer(entry);
        }
      }
    }, 2500);
  }

  private sendSignal(envelope: Omit<SignalEnvelope, 'from' | 'sessionId'>): void {
    if (this.destroyed || !this.ready) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'signal',
      payload: {
        ...envelope,
        from: this.selfId,
        sessionId: this.sessionId,
      },
    });
  }

  announceJoin(targetUserId?: string, forceReset = false): void {
    this.sendSignal({
      ...(targetUserId ? { to: targetUserId } : {}),
      type: 'peer-hello',
      flags: this.localFlags,
      ...(forceReset ? { forceReset: true } : {}),
    });
  }

  reconnectPeer(targetUserId: string): void {
    if (this.destroyed || !this.ready || targetUserId === this.selfId) return;
    this.removePeer(targetUserId, false);
    this.announceJoin(targetUserId, true);
  }

  /**
   * Called when a mobile browser/PWA returns to foreground (`visibilitychange === 'visible'`)
   * or network comes back online — immediately restarts any stalled/disconnected ICE links
   * and re-handshakes any participants that dropped while backgrounded.
   */
  recoverConnections(): void {
    if (this.destroyed || !this.ready) return;
    for (const remoteId of this.knownParticipantIds) {
      const entry = this.peers.get(remoteId);
      if (!entry) {
        this.announceJoin(remoteId, false);
        continue;
      }
      const ice = entry.pc.iceConnectionState;
      const conn = entry.pc.connectionState;
      if (ice === 'failed' || conn === 'failed' || ice === 'closed' || conn === 'closed') {
        this.reconnectPeer(remoteId);
      } else if (ice === 'disconnected' || conn === 'disconnected' || ice === 'new') {
        if (this.selfId > remoteId) {
          void this.triggerOffer(entry, { iceRestart: true });
        } else {
          this.announceJoin(remoteId, false);
        }
      }
    }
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

  setLocalScreenStream(
    stream: MediaStream | null,
    videoTrack: MediaStreamTrack | null,
    preset: ScreenSharePreset = this.localScreenPreset
  ): void {
    this.localScreenStream = stream;
    this.localScreenTrack = videoTrack;
    this.localScreenPreset = preset;
    if (videoTrack) {
      videoTrack.contentHint = preset === 'detail' ? 'detail' : 'motion';
    }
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

  setLocalScreenPreset(preset: ScreenSharePreset): void {
    this.localScreenPreset = preset;
    if (this.localScreenTrack) {
      this.localScreenTrack.contentHint = preset === 'detail' ? 'detail' : 'motion';
    }
    if (!this.ready) return;
    for (const entry of this.peers.values()) {
      if (entry.screenSender) {
        void this.applyScreenSenderParameters(entry);
      }
    }
  }

  requestWatchScreen(targetUserId: string): void {
    if (!this.ready || targetUserId === this.selfId) return;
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
    const activeSet = new Set(remoteUserIds.filter((id) => id !== this.selfId));
    this.knownParticipantIds = activeSet;
    if (!this.ready) return;

    for (const existingId of Array.from(this.peers.keys())) {
      if (!activeSet.has(existingId)) {
        this.removePeer(existingId, true);
      }
    }

    // Say hello to any newly seen participant without sending a premature SDP offer
    for (const remoteId of activeSet) {
      if (!this.peers.has(remoteId)) {
        this.announceJoin(remoteId);
      }
    }
  }

  async handleSignal(raw: unknown): Promise<void> {
    if (this.destroyed || !this.ready || !raw || typeof raw !== 'object') return;
    const msg = raw as SignalEnvelope;
    if (!msg.from || msg.from === this.selfId) return;
    if (msg.to && msg.to !== this.selfId) return;

    if (msg.type === 'peer-bye') {
      this.removePeer(msg.from, true);
      return;
    }

    if (msg.type === 'peer-hello' || msg.type === 'peer-hello-ack') {
      const existing = this.peers.get(msg.from);
      const isNewSession =
        Boolean(existing) &&
        (Boolean(msg.forceReset) ||
          (Boolean(msg.sessionId) && existing!.remoteSessionId !== msg.sessionId) ||
          existing!.pc.connectionState === 'failed' ||
          existing!.pc.iceConnectionState === 'failed' ||
          (existing!.pc.signalingState !== 'stable' && !existing!.pc.remoteDescription));

      if (isNewSession) {
        this.removePeer(msg.from, false);
      }

      const isBrandNew = !this.peers.has(msg.from);
      const entry = this.ensurePeer(msg.from, msg.sessionId ?? null, isBrandNew);
      if (msg.flags) {
        this.applyRemoteFlags(entry, msg.flags);
      }

      if (msg.type === 'peer-hello') {
        this.sendSignal({
          to: msg.from,
          type: 'peer-hello-ack',
          flags: this.localFlags,
        });
      }

      // Deterministic initial offerer (impolite peer) kicks off negotiation once both sides are live
      if (
        this.selfId > msg.from &&
        !entry.pc.remoteDescription &&
        entry.pc.signalingState === 'stable'
      ) {
        void this.triggerOffer(entry);
      }
      return;
    }

    if (msg.type === 'media-state') {
      const entry = this.peers.get(msg.from);
      if (entry && msg.flags) {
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
      const entry = this.ensurePeer(msg.from, msg.sessionId ?? null, false);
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
      const entry = this.peers.get(msg.from);
      if (entry && msg.screenStreamId) {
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

    // For SDP / ICE signals: handle session rotation if a fresh offer arrived before peer-hello
    const existingForMedia = this.peers.get(msg.from);
    if (
      existingForMedia &&
      msg.sessionId &&
      existingForMedia.remoteSessionId &&
      existingForMedia.remoteSessionId !== msg.sessionId
    ) {
      if (msg.type === 'description' && msg.description?.type === 'offer') {
        this.removePeer(msg.from, false);
      } else {
        // Ignore stale ICE candidates or answers from an old peer session
        return;
      }
    }

    const entry = this.ensurePeer(msg.from, msg.sessionId ?? null, false);

    // Serialize all SDP and ICE operations per peer so setRemoteDescription & addIceCandidate never race
    entry.signalQueue = entry.signalQueue
      .then(async () => {
        if (this.destroyed || this.peers.get(msg.from) !== entry) return;
        await this.processMediaSignal(entry, msg);
      })
      .catch(() => {});
  }

  private async processMediaSignal(entry: PeerEntry, msg: SignalEnvelope): Promise<void> {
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

        if (offerCollision && entry.pc.signalingState === 'have-local-offer') {
          // Explicit rollback for full cross-browser Perfect Negotiation compatibility
          await entry.pc.setLocalDescription({ type: 'rollback' });
          entry.renegotiateAfterStable = true;
        }

        entry.isSettingRemoteAnswerPending = description.type === 'answer';
        const enhancedDescription: RTCSessionDescriptionInit = description.sdp
          ? { type: description.type, sdp: enhanceOpusSdp(description.sdp) }
          : description;
        await entry.pc.setRemoteDescription(enhancedDescription);
        entry.isSettingRemoteAnswerPending = false;

        // Flush any ICE candidates that arrived while remoteDescription was null/pending
        await this.flushPendingIceCandidates(entry);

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

        if (entry.pc.signalingState === 'stable') {
          void this.applyAudioSenderPriority(entry);
          void this.applyScreenSenderParameters(entry);
          this.applyAdaptiveCameraBitrate();
          if (entry.renegotiateAfterStable || this.hasUnnegotiatedTracks(entry)) {
            entry.renegotiateAfterStable = false;
            void this.triggerOffer(entry);
          }
        }
      } catch {
        entry.isSettingRemoteAnswerPending = false;
      }
      return;
    }

    if (msg.type === 'ice-candidate' && msg.candidate) {
      if (entry.ignoreOffer) return;
      if (!entry.pc.remoteDescription || entry.isSettingRemoteAnswerPending) {
        entry.pendingIceCandidates.push(msg.candidate);
        return;
      }
      try {
        await entry.pc.addIceCandidate(msg.candidate);
      } catch {
        // Ignore stale candidates
      }
    }
  }

  private hasUnnegotiatedTracks(entry: PeerEntry): boolean {
    try {
      return entry.pc
        .getTransceivers()
        .some((t) => Boolean(t.sender.track) && (t.mid === null || t.currentDirection === 'recvonly'));
    } catch {
      return false;
    }
  }

  private async flushPendingIceCandidates(entry: PeerEntry): Promise<void> {
    if (entry.pendingIceCandidates.length === 0) return;
    const queued = entry.pendingIceCandidates.splice(0, entry.pendingIceCandidates.length);
    for (const candidate of queued) {
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch {
        // Ignore invalid/stale queued candidates
      }
    }
  }

  getPeerConnections(): RTCPeerConnection[] {
    return Array.from(this.peers.values()).map((e) => e.pc);
  }

  destroy(): void {
    if (this.destroyed) return;
    if (this.handshakeTimer !== null) {
      window.clearInterval(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    this.sendSignal({ type: 'peer-bye' });
    this.destroyed = true;
    this.ready = false;
    this.knownParticipantIds.clear();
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
    if (flags.cameraEnabled === false) {
      entry.cameraStream = null;
      entry.expectedCameraStreamId = null;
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

  private async triggerOffer(entry: PeerEntry, options?: { iceRestart?: boolean }): Promise<void> {
    if (this.destroyed || this.peers.get(entry.userId) !== entry) return;
    if (entry.makingOffer || entry.pc.signalingState !== 'stable') {
      entry.renegotiateAfterStable = true;
      return;
    }

    try {
      entry.makingOffer = true;
      if (options?.iceRestart) {
        const offer = await entry.pc.createOffer({ iceRestart: true });
        await entry.pc.setLocalDescription(offer);
      } else {
        await entry.pc.setLocalDescription();
      }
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

  private ensurePeer(
    remoteUserId: string,
    remoteSessionId: string | null,
    notifyJoin: boolean
  ): PeerEntry {
    const existing = this.peers.get(remoteUserId);
    if (existing) {
      if (remoteSessionId && !existing.remoteSessionId) {
        existing.remoteSessionId = remoteSessionId;
      }
      return existing;
    }

    const pc = new RTCPeerConnection(this.rtcConfig);
    const entry: PeerEntry = {
      userId: remoteUserId,
      remoteSessionId,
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
      renegotiateAfterStable: false,
      pendingIceCandidates: [],
      signalQueue: Promise.resolve(),
      iceRestartTimer: null,
      syncedOnConnect: false,
    };

    this.peers.set(remoteUserId, entry);

    pc.onnegotiationneeded = () => {
      // Before initial handshake completes, only the impolite peer (selfId > remoteId) sends the initial Offer.
      // Once remoteDescription is set, either peer can initiate mid-call renegotiations freely.
      if (!pc.remoteDescription && this.selfId < remoteUserId) {
        return;
      }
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
          if (!entry.flags.cameraEnabled) {
            entry.flags = { ...entry.flags, cameraEnabled: true };
          }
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
      if (this.destroyed || this.peers.get(remoteUserId) !== entry) return;
      const state = pc.iceConnectionState;

      if (state === 'connected' || state === 'completed') {
        if (entry.iceRestartTimer !== null) {
          window.clearTimeout(entry.iceRestartTimer);
          entry.iceRestartTimer = null;
        }
        void this.applyAudioSenderPriority(entry);
        void this.applyScreenSenderParameters(entry);
        this.applyAdaptiveCameraBitrate();
        if (!entry.syncedOnConnect) {
          entry.syncedOnConnect = true;
          this.sendSignal({
            to: remoteUserId,
            type: 'media-state',
            flags: this.localFlags,
          });
        }
      } else if (state === 'failed') {
        if (this.selfId > remoteUserId) {
          void this.triggerOffer(entry, { iceRestart: true });
        }
      } else if (state === 'disconnected') {
        if (entry.iceRestartTimer === null) {
          entry.iceRestartTimer = window.setTimeout(() => {
            entry.iceRestartTimer = null;
            if (
              !this.destroyed &&
              this.peers.get(remoteUserId) === entry &&
              (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') &&
              this.selfId > remoteUserId
            ) {
              void this.triggerOffer(entry, { iceRestart: true });
            }
          }, 3000);
        }
      }
      this.emitSnapshots();
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed || this.peers.get(remoteUserId) !== entry) return;
      if (pc.connectionState === 'connected' && !entry.syncedOnConnect) {
        entry.syncedOnConnect = true;
        this.sendSignal({
          to: remoteUserId,
          type: 'media-state',
          flags: this.localFlags,
        });
      }
      this.emitSnapshots();
    };

    // Attach active local tracks immediately via addTrack
    void this.syncAudioSender(entry);
    void this.syncCameraSender(entry);
    void this.syncScreenSender(entry);

    // If we are the initial offerer and have NO local tracks yet (e.g. mic denied),
    // add a recvonly audio transceiver so the initial SDP offer still negotiates cleanly.
    if (!this.localAudioTrack && !this.localCameraTrack && this.selfId > remoteUserId) {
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
          this.preferSharpScreenCodec(entry.pc, entry.screenSender);
        }

        await this.applyScreenSenderParameters(entry);
      } else if (entry.screenSender) {
        entry.pc.removeTrack(entry.screenSender);
        entry.screenSender = null;
      }
    } catch {
      // Ignore closed peer
    }
  }

  private preferSharpScreenCodec(pc: RTCPeerConnection, sender: RTCRtpSender): void {
    try {
      if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') {
        return;
      }
      const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
      if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') return;

      const capabilities = RTCRtpSender.getCapabilities('video');
      if (!capabilities?.codecs?.length) return;

      const rank = (mimeType: string): number => {
        const lower = mimeType.toLowerCase();
        if (lower === 'video/vp9') return 0;
        if (lower === 'video/h264') return 1;
        if (lower === 'video/av1') return 2;
        if (lower === 'video/vp8') return 3;
        return 4;
      };

      const sorted = [...capabilities.codecs].sort((a, b) => rank(a.mimeType) - rank(b.mimeType));
      transceiver.setCodecPreferences(sorted);
    } catch {
      // Fall back to default browser codec selection
    }
  }

  private async applyScreenSenderParameters(entry: PeerEntry): Promise<void> {
    const sender = entry.screenSender;
    if (!sender || !this.localScreenTrack) return;

    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        return;
      }

      const isDetail = this.localScreenPreset === 'detail';
      params.degradationPreference = isDetail ? 'maintain-resolution' : 'maintain-framerate';
      params.encodings[0].scaleResolutionDownBy = 1;
      params.encodings[0].maxBitrate = isDetail ? 4_000_000 : 3_500_000;
      params.encodings[0].maxFramerate = isDetail ? 30 : 60;
      params.encodings[0].priority = 'high';

      try {
        await sender.setParameters(params);
      } catch {
        // Retry without optional priority/degradation fields on stricter browser builds
        const fallback = sender.getParameters();
        if (fallback.encodings && fallback.encodings.length > 0) {
          fallback.degradationPreference = isDetail ? 'maintain-resolution' : 'maintain-framerate';
          fallback.encodings[0].scaleResolutionDownBy = 1;
          fallback.encodings[0].maxBitrate = isDetail ? 4_000_000 : 3_500_000;
          fallback.encodings[0].maxFramerate = isDetail ? 30 : 60;
          await sender.setParameters(fallback).catch(() => {});
        }
      }
    } catch {
      // Ignore before negotiation completes
    }
  }

  /**
   * Congestion-aware Voice-First QoS: dynamically throttles camera bitrate/resolution
   * when RTT or packet loss spikes (eliminating 90ms -> 400ms upload bufferbloat) so voice stays clear.
   */
  adaptToNetworkQuality(snapshot: ConnectionQualitySnapshot): void {
    if (snapshot.peerCount === 0) {
      this.networkTier = 'good';
      return;
    }

    const rtt = snapshot.rttMs ?? 0;
    const loss = snapshot.packetLossPct ?? 0;

    let nextTier = this.networkTier;
    if (rtt >= 240 || loss >= 5) {
      nextTier = 'poor';
    } else if (rtt >= 130 || loss >= 2) {
      nextTier = 'fair';
    } else if (rtt > 0 && rtt < 110 && loss < 1.5) {
      nextTier = 'good';
    }

    if (nextTier !== this.networkTier) {
      this.networkTier = nextTier;
      this.applyAdaptiveCameraBitrate();
    }
  }

  private async applyAudioSenderPriority(entry: PeerEntry): Promise<void> {
    const sender = entry.audioSender;
    if (!sender || !this.localAudioTrack) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) return;
      params.encodings[0].maxBitrate = 48_000;
      params.encodings[0].priority = 'high';
      try {
        await sender.setParameters(params);
      } catch {
        const fallback = sender.getParameters();
        if (fallback.encodings && fallback.encodings.length > 0) {
          fallback.encodings[0].maxBitrate = 48_000;
          await sender.setParameters(fallback).catch(() => {});
        }
      }
    } catch {
      // Ignore before negotiation completes
    }
  }

  private applyAdaptiveCameraBitrate(): void {
    const peerCount = this.peers.size;
    if (peerCount === 0) return;

    // Conservative base camera bitrate avoids ISP router bufferbloat while keeping 720p sharp;
    // drops smoothly under congestion so Voice ALWAYS has priority.
    let maxBitrate =
      peerCount <= 2 ? 950_000 : peerCount === 3 ? 750_000 : 550_000;
    let maxFramerate = 30;
    let scaleDown = 1;

    if (this.networkTier === 'fair') {
      maxBitrate = Math.min(maxBitrate, 450_000);
      maxFramerate = 24;
      scaleDown = 1.5;
    } else if (this.networkTier === 'poor') {
      maxBitrate = Math.min(maxBitrate, 220_000);
      maxFramerate = 15;
      scaleDown = 2;
    }

    for (const entry of this.peers.values()) {
      const sender = entry.cameraSender;
      if (!sender || !this.localCameraTrack) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) continue;
        params.degradationPreference = 'balanced';
        params.encodings[0].maxBitrate = maxBitrate;
        params.encodings[0].maxFramerate = maxFramerate;
        params.encodings[0].scaleResolutionDownBy = scaleDown;
        params.encodings[0].priority = 'low';
        void sender.setParameters(params).catch(() => {
          const fallback = sender.getParameters();
          if (fallback.encodings && fallback.encodings.length > 0) {
            fallback.encodings[0].maxBitrate = maxBitrate;
            fallback.encodings[0].maxFramerate = maxFramerate;
            void sender.setParameters(fallback).catch(() => {});
          }
        });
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
        iceConnectionState: entry.pc.iceConnectionState,
      });
    }
    this.onPeersChange(map);
  }
}
