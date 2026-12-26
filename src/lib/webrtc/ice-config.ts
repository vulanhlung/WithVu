/**
 * ICE Server configuration for 0-cost WebRTC P2P Mesh:
 * - Public Google STUN servers handle direct P2P NAT traversal for 90%+ of broadband links.
 * - Optional free TURN credentials (e.g. OpenRelay / Metered Free) can be provided via env vars
 *   for strict symmetric NATs / 4G mobile networks.
 */
export function getRtcConfiguration(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];

  const turnUrl = process.env.NEXT_PUBLIC_TURN_URL?.trim();
  const turnUsername = process.env.NEXT_PUBLIC_TURN_USERNAME?.trim();
  const turnCredential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL?.trim();

  if (turnUrl) {
    iceServers.push({
      urls: turnUrl.split(',').map((u) => u.trim()).filter(Boolean),
      ...(turnUsername ? { username: turnUsername } : {}),
      ...(turnCredential ? { credential: turnCredential } : {}),
    });
  }

  return {
    iceServers,
    iceCandidatePoolSize: 4,
  };
}
