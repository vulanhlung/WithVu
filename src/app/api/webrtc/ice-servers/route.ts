import { NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';
import { getDefaultStunServers } from '@/lib/webrtc/ice-config';

interface IceServersResponse {
  iceServers: RTCIceServer[];
  hasTurn: boolean;
}

// Short server-side cache (10 minutes) for Metered TURN credentials to avoid hitting API rate limits
const METERED_CACHE_TTL_MS = 10 * 60 * 1000;
let meteredCache: { iceServers: RTCIceServer[]; expiresAt: number } | null = null;

function getStaticTurnServers(): RTCIceServer[] {
  const turnUrl = (process.env.TURN_URL ?? process.env.NEXT_PUBLIC_TURN_URL)?.trim();
  const turnUsername = (
    process.env.TURN_USERNAME ?? process.env.NEXT_PUBLIC_TURN_USERNAME
  )?.trim();
  const turnCredential = (
    process.env.TURN_CREDENTIAL ?? process.env.NEXT_PUBLIC_TURN_CREDENTIAL
  )?.trim();

  if (!turnUrl) return [];

  const urls = turnUrl
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

  if (urls.length === 0) return [];

  return [
    {
      urls,
      ...(turnUsername ? { username: turnUsername } : {}),
      ...(turnCredential ? { credential: turnCredential } : {}),
    },
  ];
}

async function fetchMeteredTurnServers(): Promise<RTCIceServer[]> {
  const appName = process.env.METERED_APP_NAME?.trim();
  const apiKey = process.env.METERED_API_KEY?.trim();

  if (!appName || !apiKey) return [];

  if (meteredCache && meteredCache.expiresAt > Date.now()) {
    return meteredCache.iceServers;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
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
    return [];
  }
}

export async function GET() {
  const auth = await requireApprovedUser();
  if (!auth.ok) return auth.response;

  const stunServers = getDefaultStunServers();
  const staticTurns = getStaticTurnServers();
  const meteredTurns = await fetchMeteredTurnServers();

  const iceServers: RTCIceServer[] = [...stunServers, ...meteredTurns, ...staticTurns];
  const hasTurn = iceServers.some((server) => {
    const list = Array.isArray(server.urls) ? server.urls : [server.urls];
    return list.some((u) => typeof u === 'string' && /^turns?:/i.test(u));
  });

  const payload: IceServersResponse = {
    iceServers,
    hasTurn,
  };

  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
