export type ConnectionQualityLevel = 'good' | 'fair' | 'poor' | 'idle';

export interface ConnectionQualitySnapshot {
  level: ConnectionQualityLevel;
  rttMs: number | null;
  packetLossPct: number | null;
  peerCount: number;
}

/**
 * Samples RTCPeerConnection.getStats() across active peer connections
 * to compute average RTT (ms) and inbound packet loss (%) per REQ-038 & NFR-01.
 */
export async function measureConnectionQuality(
  peers: Iterable<RTCPeerConnection>
): Promise<ConnectionQualitySnapshot> {
  const list = Array.from(peers);
  if (list.length === 0) {
    return { level: 'idle', rttMs: null, packetLossPct: null, peerCount: 0 };
  }

  let rttSum = 0;
  let rttSamples = 0;
  let packetsReceived = 0;
  let packetsLost = 0;

  await Promise.all(
    list.map(async (pc) => {
      if (pc.connectionState === 'closed') return;
      try {
        const stats = await pc.getStats();
        stats.forEach((report) => {
          if (
            report.type === 'candidate-pair' &&
            'state' in report &&
            report.state === 'succeeded' &&
            'currentRoundTripTime' in report &&
            typeof report.currentRoundTripTime === 'number'
          ) {
            rttSum += report.currentRoundTripTime * 1000;
            rttSamples += 1;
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
  if ((rttMs !== null && rttMs > 300) || packetLossPct > 5) {
    level = 'poor';
  } else if ((rttMs !== null && rttMs >= 120) || packetLossPct >= 2) {
    level = 'fair';
  }

  return {
    level,
    rttMs,
    packetLossPct,
    peerCount: list.length,
  };
}
