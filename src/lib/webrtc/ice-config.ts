/**
 * ICE Server configuration for 0-cost WebRTC P2P Mesh:
 * - Public Google + Cloudflare STUN servers handle direct P2P NAT traversal.
 * - Optional free TURN credentials (Metered.ca Free 20GB/mo or custom TURN) are loaded
 *   from `/api/webrtc/ice-servers` so symmetric NATs / 4G mobile networks connect reliably.
 */
export function getDefaultStunServers(): RTCIceServer[] {
  return [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
}

export function getRtcConfiguration(customIceServers?: RTCIceServer[]): RTCConfiguration {
  if (customIceServers && customIceServers.length > 0) {
    return {
      iceServers: customIceServers,
      iceCandidatePoolSize: 4,
    };
  }

  const iceServers: RTCIceServer[] = [...getDefaultStunServers()];

  const turnUrl = process.env.NEXT_PUBLIC_TURN_URL?.trim();
  const turnUsername = process.env.NEXT_PUBLIC_TURN_USERNAME?.trim();
  const turnCredential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL?.trim();

  if (turnUrl) {
    iceServers.push({
      urls: turnUrl
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean),
      ...(turnUsername ? { username: turnUsername } : {}),
      ...(turnCredential ? { credential: turnCredential } : {}),
    });
  }

  return {
    iceServers,
    iceCandidatePoolSize: 4,
  };
}

export async function fetchDynamicIceConfig(): Promise<{
  rtcConfig: RTCConfiguration;
  hasTurn: boolean;
}> {
  const fallbackConfig = getRtcConfiguration();
  const fallbackHasTurn = (fallbackConfig.iceServers ?? []).some((server) => {
    const list = Array.isArray(server.urls) ? server.urls : [server.urls];
    return list.some((u) => typeof u === 'string' && /^turns?:/i.test(u));
  });

  if (typeof window === 'undefined') {
    return { rtcConfig: fallbackConfig, hasTurn: fallbackHasTurn };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeoutMs = attempt === 0 ? 6500 : 3500;
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch('/api/webrtc/ice-servers', {
        cache: 'no-store',
        signal: controller.signal,
      });
      window.clearTimeout(timer);

      if (!res.ok) {
        continue;
      }

      const data = (await res.json()) as {
        iceServers?: RTCIceServer[];
        hasTurn?: boolean;
      };

      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        return {
          rtcConfig: getRtcConfiguration(data.iceServers),
          hasTurn: Boolean(data.hasTurn),
        };
      }
    } catch {
      window.clearTimeout(timer);
      // Retry once before falling back to STUN-only config
    }
  }

  return { rtcConfig: fallbackConfig, hasTurn: fallbackHasTurn };
}
