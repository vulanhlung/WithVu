import { NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';

type TurnProvider = 'cloudflare' | 'turnix' | 'metered' | 'static' | 'none';

interface IceServersResponse {
  iceServers: RTCIceServer[];
  hasTurn: boolean;
  turnProvider: TurnProvider;
}

// Cache Cloudflare Realtime TURN credentials (TTL 24h from Cloudflare, cached 6h server-side)
const CLOUDFLARE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let cloudflareCache: { iceServers: RTCIceServer[]; expiresAt: number } | null = null;

// Short server-side cache (10 minutes) for Metered TURN credentials
const METERED_CACHE_TTL_MS = 10 * 60 * 1000;
let meteredCache: { iceServers: RTCIceServer[]; expiresAt: number } | null = null;

function parseStaticTurnGroup(
  rawUrl?: string,
  rawUsername?: string,
  rawCredential?: string
): RTCIceServer[] {
  const turnUrl = rawUrl?.trim();
  if (!turnUrl) return [];

  const urls = turnUrl
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

  if (urls.length === 0) return [];

  const turnUsername = rawUsername?.trim();
  const turnCredential = rawCredential?.trim();

  return [
    {
      urls,
      ...(turnUsername ? { username: turnUsername } : {}),
      ...(turnCredential ? { credential: turnCredential } : {}),
    },
  ];
}

function getStaticTurnServers(): RTCIceServer[] {
  const primary = parseStaticTurnGroup(
    process.env.TURN_URL ?? process.env.NEXT_PUBLIC_TURN_URL,
    process.env.TURN_USERNAME ?? process.env.NEXT_PUBLIC_TURN_USERNAME,
    process.env.TURN_CREDENTIAL ?? process.env.NEXT_PUBLIC_TURN_CREDENTIAL
  );
  const backup = parseStaticTurnGroup(
    process.env.BACKUP_TURN_URL,
    process.env.BACKUP_TURN_USERNAME,
    process.env.BACKUP_TURN_CREDENTIAL
  );
  return [...primary, ...backup];
}

async function fetchCloudflareTurnServers(): Promise<RTCIceServer[]> {
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_TURN_API_TOKEN?.trim();

  if (!keyId || !apiToken) return [];

  if (cloudflareCache && cloudflareCache.expiresAt > Date.now()) {
    return cloudflareCache.iceServers;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);

  try {
    const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttl: 86_400 }),
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return [];

    const data = (await res.json().catch(() => ({}))) as {
      iceServers?: RTCIceServer | RTCIceServer[];
    };

    const rawList = Array.isArray(data.iceServers)
      ? data.iceServers
      : data.iceServers
        ? [data.iceServers]
        : [];

    const validServers = rawList.filter(
      (item): item is RTCIceServer =>
        Boolean(item && typeof item === 'object' && 'urls' in item)
    );

    if (validServers.length > 0) {
      cloudflareCache = {
        iceServers: validServers,
        expiresAt: Date.now() + CLOUDFLARE_CACHE_TTL_MS,
      };
    }

    return validServers;
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

async function fetchTurnixTurnServers(
  clientIp: string | null,
  userId: string
): Promise<RTCIceServer[]> {
  const apiToken = process.env.TURNIX_API_TOKEN?.trim();
  if (!apiToken) return [];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);

  try {
    const res = await fetch('https://turnix.io/api/v1/credentials/ice', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
        ...(clientIp ? { 'X-TURN-CLIENT-IP': clientIp } : {}),
      },
      body: JSON.stringify({
        initiator_client: userId,
        ttl: 3600,
        preferred_region: process.env.TURNIX_REGION?.trim() || 'singapore',
      }),
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return [];

    const data = (await res.json().catch(() => ({}))) as {
      iceServers?: RTCIceServer[];
      ice_servers?: RTCIceServer[];
    };

    const rawList = Array.isArray(data.iceServers)
      ? data.iceServers
      : Array.isArray(data.ice_servers)
        ? data.ice_servers
        : [];

    return rawList
      .filter(
        (item): item is RTCIceServer =>
          Boolean(item && typeof item === 'object' && 'urls' in item)
      )
      .map((item) => {
        if (!Array.isArray(item.urls)) return item;
        // Prefer UDP over TCP to avoid TCP head-of-line blocking audio stalls
        const sortedUrls = [...item.urls].sort((a, b) => {
          const score = (u: string) => {
            const lower = u.toLowerCase();
            if (lower.startsWith('stun:')) return 0;
            if (lower.includes('transport=udp') || (!lower.includes('transport=tcp') && lower.startsWith('turn:'))) {
              return 1;
            }
            return 2;
          };
          return score(a) - score(b);
        });
        return { ...item, urls: sortedUrls };
      });
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

async function fetchMeteredTurnServers(): Promise<RTCIceServer[]> {
  const appName = process.env.METERED_APP_NAME?.trim();
  const apiKey = process.env.METERED_API_KEY?.trim();

  if (!appName || !apiKey) return [];

  if (meteredCache && meteredCache.expiresAt > Date.now()) {
    return meteredCache.iceServers;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const endpoint = `https://${encodeURIComponent(appName)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return [];

    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) return [];

    const validServers = data.filter(
      (item): item is RTCIceServer =>
        Boolean(item && typeof item === 'object' && 'urls' in item)
    );

    if (validServers.length > 0) {
      meteredCache = {
        iceServers: validServers,
        expiresAt: Date.now() + METERED_CACHE_TTL_MS,
      };
    }

    return validServers;
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

export async function GET(request: Request) {
  const auth = await requireApprovedUser();
  if (!auth.ok) return auth.response;

  const stunServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  const forwardedFor = request.headers.get('x-forwarded-for');
  const clientIp = forwardedFor ? forwardedFor.split(',')[0]?.trim() || null : null;

  // Fetch configured TURN providers in parallel so ICE can pick the lowest-latency route
  const [cloudflareTurns, turnixTurns, meteredTurns] = await Promise.all([
    fetchCloudflareTurnServers(),
    fetchTurnixTurnServers(clientIp, auth.profile.id),
    fetchMeteredTurnServers(),
  ]);
  const staticTurns = getStaticTurnServers();

  // Keep only actual TURN entries from provider responses (avoid duplicate STUN bloat > 5 servers)
  const extractTurnOnly = (list: RTCIceServer[]) =>
    list.filter((s) => {
      const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
      return urls.some((u) => typeof u === 'string' && /^turns?:/i.test(u));
    });

  // Priority 1: Cloudflare Realtime TURN (1 TB/mo)
  const cfTurnOnly = extractTurnOnly(cloudflareTurns);
  if (cfTurnOnly.length > 0) {
    const payload: IceServersResponse = {
      iceServers: [...stunServers, ...cfTurnOnly],
      hasTurn: true,
      turnProvider: 'cloudflare',
    };
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
  }

  // Priority 2: Race Turnix (Singapore, 10GB/mo) alongside Metered/Static TURN so WebRTC ICE
  // automatically picks whichever relay has the lowest RTT on the user's Vietnam ISP!
  const turnixTurnOnly = extractTurnOnly(turnixTurns);
  const meteredTurnOnly = extractTurnOnly(meteredTurns);
  const staticTurnOnly = extractTurnOnly(staticTurns);

  const combinedTurns: RTCIceServer[] = [
    ...turnixTurnOnly.slice(0, 1),
    ...(meteredTurnOnly.length > 0 ? meteredTurnOnly.slice(0, 1) : staticTurnOnly.slice(0, 1)),
  ];

  const hasTurnix = turnixTurnOnly.length > 0;
  const hasMetered = meteredTurnOnly.length > 0;
  const hasStatic = staticTurnOnly.length > 0;

  const turnProvider: TurnProvider = hasTurnix
    ? 'turnix'
    : hasMetered
      ? 'metered'
      : hasStatic
        ? 'static'
        : 'none';

  const payload: IceServersResponse = {
    iceServers: [...stunServers, ...combinedTurns],
    hasTurn: combinedTurns.length > 0,
    turnProvider,
  };

  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
