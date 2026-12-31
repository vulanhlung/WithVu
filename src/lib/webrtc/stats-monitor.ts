export type ConnectionQualityLevel = 'good' | 'fair' | 'poor' | 'idle';
export type ConnectionRouteType = 'direct' | 'relay' | 'unknown';
export type TransportProtocol = 'udp' | 'tcp' | 'unknown';

export interface ConnectionQualitySnapshot {
  level: ConnectionQualityLevel;
  rttMs: number | null;
  packetLossPct: number | null;
  peerCount: number;
  routeType: ConnectionRouteType;
  protocol: TransportProtocol;
  relayHost: string | null;
}

interface CandidateStatLike {
  id: string;
  type: string;
  candidateType?: string;
  protocol?: string;
  relayProtocol?: string;
  url?: string;
  address?: string;
  ip?: string;
}

function extractHostFromTurnUrl(url?: string): string | null {
  if (!url) return null;
  const cleaned = url.replace(/^turns?:/i, '').split('?')[0] ?? '';
  const host = cleaned.split(':')[0]?.trim();
  return host || null;
}

/**
 * Samples RTCPeerConnection.getStats() across active peer connections using the W3C
 * `transport.selectedCandidatePairId` source of truth for accurate RTT, packet loss,
 * P2P vs TURN relay detection, UDP/TCP protocol, and active relay server hostname.
 */
export async function measureConnectionQuality(
  peers: Iterable<RTCPeerConnection>
): Promise<ConnectionQualitySnapshot> {
  const list = Array.from(peers);
  if (list.length === 0) {
    return {
      level: 'idle',
      rttMs: null,
      packetLossPct: null,
      peerCount: 0,
      routeType: 'unknown',
      protocol: 'unknown',
      relayHost: null,
    };
  }

  let rttSum = 0;
  let rttSamples = 0;
  let packetsReceived = 0;
  let packetsLost = 0;
  let sawRelay = false;
  let sawDirect = false;
  let sawTcp = false;
  let sawUdp = false;
  let activeRelayHost: string | null = null;

  await Promise.all(
    list.map(async (pc) => {
      if (pc.connectionState === 'closed') return;
      try {
        const stats = await pc.getStats();
        const candidates = new Map<string, CandidateStatLike>();
        const candidatePairs = new Map<string, Record<string, unknown>>();
        let selectedPairId: string | null = null;
        let nominatedPair: Record<string, unknown> | null = null;
        let fallbackPair: Record<string, unknown> | null = null;

        stats.forEach((report) => {
          if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
            candidates.set(report.id, report as unknown as CandidateStatLike);
          }

          if (report.type === 'transport') {
            const rec = report as unknown as Record<string, unknown>;
            if (typeof rec.selectedCandidatePairId === 'string') {
              selectedPairId = rec.selectedCandidatePairId;
            }
          }

          if (report.type === 'candidate-pair') {
            const rec = report as unknown as Record<string, unknown>;
            candidatePairs.set(report.id, rec);
            if (rec.state === 'succeeded') {
              if (rec.nominated === true) {
                nominatedPair = rec;
              } else if (!fallbackPair) {
                fallbackPair = rec;
              }
            }
          }

          if (report.type === 'inbound-rtp') {
            if ('packetsReceived' in report && typeof report.packetsReceived === 'number') {
              packetsReceived += report.packetsReceived;
            }
            if ('packetsLost' in report && typeof report.packetsLost === 'number') {
              packetsLost += Math.max(0, report.packetsLost);
            }
          }
        });

        const pair =
          (selectedPairId ? candidatePairs.get(selectedPairId) : null) ??
          nominatedPair ??
          fallbackPair;

        if (pair) {
          if (typeof pair.currentRoundTripTime === 'number') {
            rttSum += pair.currentRoundTripTime * 1000;
            rttSamples += 1;
          }

          const localCand =
            typeof pair.localCandidateId === 'string'
              ? candidates.get(pair.localCandidateId)
              : undefined;
          const remoteCand =
            typeof pair.remoteCandidateId === 'string'
              ? candidates.get(pair.remoteCandidateId)
              : undefined;

          const isRelay =
            localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay';
          if (isRelay) {
            sawRelay = true;
            if (!activeRelayHost) {
              activeRelayHost =
                extractHostFromTurnUrl(localCand?.url) ??
                extractHostFromTurnUrl(remoteCand?.url) ??
                (localCand?.candidateType === 'relay'
                  ? (localCand.address ?? localCand.ip ?? null)
                  : (remoteCand?.address ?? remoteCand?.ip ?? null));
            }
          } else if (localCand || remoteCand) {
            sawDirect = true;
          }

          const proto = (
            localCand?.relayProtocol ||
            localCand?.protocol ||
            remoteCand?.protocol ||
            ''
          ).toLowerCase();
          if (proto === 'tcp' || proto === 'tls') sawTcp = true;
          else if (proto === 'udp') sawUdp = true;
        }
      } catch {
        // Ignore transient stats errors while renegotiating
      }
    })
  );

  const rttMs = rttSamples > 0 ? Math.round(rttSum / rttSamples) : null;
  const totalPackets = packetsReceived + packetsLost;
  const packetLossPct =
    totalPackets > 0 ? Number(((packetsLost / totalPackets) * 100).toFixed(1)) : 0;

  let level: ConnectionQualityLevel = 'good';
  if ((rttMs !== null && rttMs > 250) || packetLossPct > 5) {
    level = 'poor';
  } else if ((rttMs !== null && rttMs >= 120) || packetLossPct >= 2) {
    level = 'fair';
  }

  const routeType: ConnectionRouteType = sawRelay
    ? 'relay'
    : sawDirect
      ? 'direct'
      : 'unknown';
  const protocol: TransportProtocol = sawTcp ? 'tcp' : sawUdp ? 'udp' : 'unknown';

  return {
    level,
    rttMs,
    packetLossPct,
    peerCount: list.length,
    routeType,
    protocol,
    relayHost: activeRelayHost,
  };
}
