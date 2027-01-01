import { NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';

type TurnProvider = 'cloudflare' | 'xirsys' | 'turnix' | 'metered' | 'static' | 'none';

interface IceServersDiagnostics {
  cloudflareStatus: string;
  turnixOnlineRegions: string[];
  turnixPickedRegion: string | null;
  turnixIsAsia: boolean;
}

interface IceServersResponse {
  iceServers: RTCIceServer[];
  hasTurn: boolean;
  turnProvider: TurnProvider;
  diagnostics?: IceServersDiagnostics;
}

// Cache Cloudflare Realtime TURN credentials (TTL 24h from Cloudflare, cached 6h server-side)
const CLOUDFLARE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let cloudflareCache: { iceServers: RTCIceServer[]; expiresAt: number } | null = null;

// Short server-side cache (10 minutes) for Metered & Xirsys TURN credentials
const METERED_CACHE_TTL_MS = 10 * 60 * 1000;
let meteredCache: { iceServers: RTCIceServer[]; expiresAt: number } | null = null;
let xirsysCache: { iceServers: RTCIceServer[]; expiresAt: number } | null = null;

// Cache Turnix online regions list (15 minutes) so we never route Vietnam users to Germany
// if Singapore is temporarily offline while Korea/Australia is online.
const TURNIX_REGIONS_CACHE_TTL_MS = 15 * 60 * 1000;
let turnixRegionsCache: { onlineSlugs: string[]; expiresAt: number } | null = null;

const ASIA_PACIFIC_REGION_PRIORITY = ['singapore', 'korea', 'australia'] as const;

function isAsiaPacificTurnUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('singapore') ||
    lower.includes('korea') ||
    lower.includes('australia') ||
    lower.includes('asia') ||
    lower.includes('tokyo') ||
    lower.includes('seoul') ||
    lower.includes('hongkong') ||
    lower.includes('sg.relay') ||
    lower.includes('jp.relay') ||
    lower.includes('in.relay')
  );
}

function sortTurnUrlsPreferUdp(urls: string[]): string[] {
  return [...urls].sort((a, b) => {
    const score = (u: string) => {
      const lower = u.toLowerCase();
      if (lower.startsWith('stun:')) return 0;
      const isTcp = lower.includes('transport=tcp');
      const isTls = lower.startsWith('turns:');
      if (!isTcp && !isTls) {
        // Prefer UDP 3478 / 443 over UDP 80 (many ISP/school routers drop UDP 80)
        if (lower.includes(':3478') || lower.includes(':443')) return 1;
        return 2;
      }
      if (!isTcp && isTls) return 3;
      if (lower.includes(':443')) return 4;
      return 5;
    };
    return score(a) - score(b);
  });
}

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
      urls: sortTurnUrlsPreferUdp(urls),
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

async function fetchCloudflareTurnServers(): Promise<{
  servers: RTCIceServer[];
  status: string;
}> {
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_TURN_API_TOKEN?.trim();

  if (!keyId || !apiToken) {
    return { servers: [], status: 'missing-env' };
  }

  if (cloudflareCache && cloudflareCache.expiresAt > Date.now()) {
    return { servers: cloudflareCache.iceServers, status: 'ok-cached' };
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

    if (!res.ok) {
      return { servers: [], status: `http-${res.status}` };
    }

    const data = (await res.json().catch(() => ({}))) as {
      iceServers?: RTCIceServer | RTCIceServer[];
    };

    const rawList = Array.isArray(data.iceServers)
      ? data.iceServers
      : data.iceServers
        ? [data.iceServers]
        : [];

    const validServers = rawList
      .filter(
        (item): item is RTCIceServer =>
          Boolean(item && typeof item === 'object' && 'urls' in item)
      )
      .map((item) => {
        if (!Array.isArray(item.urls)) return item;
        return { ...item, urls: sortTurnUrlsPreferUdp(item.urls) };
      });

    if (validServers.length > 0) {
      cloudflareCache = {
        iceServers: validServers,
        expiresAt: Date.now() + CLOUDFLARE_CACHE_TTL_MS,
      };
      return { servers: validServers, status: 'ok' };
    }

    return { servers: [], status: 'empty-response' };
  } catch (err) {
    clearTimeout(timeout);
    const msg = err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'fetch-error';
    return { servers: [], status: msg };
  }
}

interface TurnixRegionEntry {
  slug?: string;
  is_online?: boolean;
  is_operational?: boolean;
}

async function fetchTurnixOnlineRegions(apiToken: string): Promise<string[]> {
  if (turnixRegionsCache && turnixRegionsCache.expiresAt > Date.now()) {
    return turnixRegionsCache.onlineSlugs;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1200);

  try {
    const res = await fetch('https://turnix.io/api/v1/regions', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiToken}`,
      },
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return [];

    const data = (await res.json().catch(() => null)) as
      | TurnixRegionEntry[]
      | { regions?: TurnixRegionEntry[]; data?: TurnixRegionEntry[] }
      | null;

    const list = Array.isArray(data)
      ? data
      : Array.isArray(data?.regions)
        ? data.regions
        : Array.isArray(data?.data)
          ? data.data
          : [];

    const onlineSlugs = list
      .filter((r) => Boolean(r?.slug) && r.is_online !== false && r.is_operational !== false)
      .map((r) => r.slug!.trim().toLowerCase());

    if (onlineSlugs.length > 0) {
      turnixRegionsCache = {
        onlineSlugs,
        expiresAt: Date.now() + TURNIX_REGIONS_CACHE_TTL_MS,
      };
    }

    return onlineSlugs;
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

async function requestTurnixIceCredentials(
  apiToken: string,
  clientIp: string | null,
  userId: string,
  preferredRegion: string | null,
  timeoutMs = 2500
): Promise<RTCIceServer[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const requestBody: Record<string, unknown> = {
      initiator_client: userId,
      ttl: 3600,
      ...(preferredRegion ? { preferred_region: preferredRegion } : {}),
    };

    const res = await fetch('https://turnix.io/api/v1/credentials/ice', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
        ...(clientIp ? { 'X-TURN-CLIENT-IP': clientIp } : {}),
      },
      body: JSON.stringify(requestBody),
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
        return { ...item, urls: sortTurnUrlsPreferUdp(item.urls) };
      });
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

async function fetchTurnixTurnServers(
  clientIp: string | null,
  userId: string
): Promise<{
  servers: RTCIceServer[];
  onlineRegions: string[];
  pickedRegion: string | null;
  isAsia: boolean;
}> {
  const apiToken = process.env.TURNIX_API_TOKEN?.trim();
  if (!apiToken) {
    return { servers: [], onlineRegions: [], pickedRegion: null, isAsia: false };
  }

  const envRegion = process.env.TURNIX_REGION?.trim().toLowerCase();
  const desiredRegions = [
    ...(envRegion ? [envRegion] : []),
    ...ASIA_PACIFIC_REGION_PRIORITY,
  ];

  // Use cached online Asia region immediately if warm; otherwise default to 'singapore'
  // and query /regions IN PARALLEL so we never add sequential latency that triggers client timeouts!
  const cachedOnline =
    turnixRegionsCache && turnixRegionsCache.expiresAt > Date.now()
      ? turnixRegionsCache.onlineSlugs
      : [];
  const initialRegion =
    cachedOnline.length > 0
      ? (desiredRegions.find((slug) => cachedOnline.includes(slug)) ?? null)
      : envRegion || 'singapore';

  const [initialServers, onlineRegions] = await Promise.all([
    requestTurnixIceCredentials(apiToken, clientIp, userId, initialRegion, 2500),
    fetchTurnixOnlineRegions(apiToken),
  ]);

  let servers = initialServers;
  let pickedRegion = initialRegion;

  const hasAsiaUrl = (list: RTCIceServer[]) =>
    list
      .flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]))
      .some((u) => typeof u === 'string' && isAsiaPacificTurnUrl(u));

  // If the first request fell back to Europe/US, check if another Asia-Pacific region
  // (e.g. korea or australia) is online and retry once — ALWAYS keeping initialServers as fallback.
  if (!hasAsiaUrl(servers) && onlineRegions.length > 0) {
    const altAsiaRegion = desiredRegions.find(
      (slug) => slug !== initialRegion && onlineRegions.includes(slug)
    );
    if (altAsiaRegion) {
      const retryServers = await requestTurnixIceCredentials(
        apiToken,
        clientIp,
        userId,
        altAsiaRegion,
        1500
      );
      if (retryServers.length > 0) {
        servers = retryServers;
        pickedRegion = altAsiaRegion;
      }
    }
  }

  return {
    servers,
    onlineRegions,
    pickedRegion,
    isAsia: hasAsiaUrl(servers),
  };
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

async function fetchXirsysTurnServers(): Promise<RTCIceServer[]> {
  const ident = process.env.XIRSYS_IDENT?.trim();
  const secret = process.env.XIRSYS_SECRET?.trim();
  const channel = process.env.XIRSYS_CHANNEL?.trim();

  if (!ident || !secret || !channel) return [];

  if (xirsysCache && xirsysCache.expiresAt > Date.now()) {
    return xirsysCache.iceServers;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const basicAuth = Buffer.from(`${ident}:${secret}`).toString('base64');
    const endpoint = `https://global.xirsys.net/_turn/${encodeURIComponent(channel)}`;
    const res = await fetch(endpoint, {
      method: 'PUT',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ format: 'urls' }),
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return [];

    const data = (await res.json().catch(() => null)) as {
      v?: { iceServers?: RTCIceServer | RTCIceServer[] };
    } | null;
    const raw = data?.v?.iceServers;
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];

    const validServers = list
      .filter(
        (item): item is RTCIceServer =>
          Boolean(item && typeof item === 'object' && 'urls' in item)
      )
      .map((item) => {
        if (!Array.isArray(item.urls)) return item;
        return { ...item, urls: sortTurnUrlsPreferUdp(item.urls) };
      });

    if (validServers.length > 0) {
      xirsysCache = {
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
  const [cloudflareResult, xirsysTurns, turnixResult, meteredTurns] = await Promise.all([
    fetchCloudflareTurnServers(),
    fetchXirsysTurnServers(),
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

  // Priority 1: Cloudflare Realtime TURN (1 TB/mo, Vietnam/Singapore PoPs)
  const cfTurnOnly = extractTurnOnly(cloudflareResult.servers);
  if (cfTurnOnly.length > 0) {
    const payload: IceServersResponse = {
      iceServers: [...stunServers, ...cfTurnOnly],
      hasTurn: true,
      turnProvider: 'cloudflare',
      diagnostics: {
        cloudflareStatus: cloudflareResult.status,
        turnixOnlineRegions: turnixResult.onlineRegions,
        turnixPickedRegion: turnixResult.pickedRegion,
        turnixIsAsia: turnixResult.isAsia,
      },
    };
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
  }

  // Priority 2: Xirsys TURN (Singapore/Tokyo/Hong Kong PoPs)
  const xirsysTurnOnly = extractTurnOnly(xirsysTurns);
  if (xirsysTurnOnly.length > 0) {
    const payload: IceServersResponse = {
      iceServers: [...stunServers, ...xirsysTurnOnly.slice(0, 1)],
      hasTurn: true,
      turnProvider: 'xirsys',
    };
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
  }

  // Priority 3: Prefer Asia-Pacific relays first.
  // If Turnix's Singapore/Korea/Australia node is online, put Turnix first.
  // If Turnix fell back to Europe/US (e.g. eu-central.turnix.io ~350-395ms from Vietnam),
  // put Metered/Static TURN (e.g. ExpressTURN / Metered) FIRST so closer relays win over Germany!
  const turnixTurnOnly = extractTurnOnly(turnixResult.servers);
  const meteredTurnOnly = extractTurnOnly(meteredTurns);
  const staticTurnOnly = extractTurnOnly(staticTurns);
  const secondaryTurn =
    meteredTurnOnly.length > 0 ? meteredTurnOnly.slice(0, 1) : staticTurnOnly.slice(0, 1);

  const combinedTurns: RTCIceServer[] = turnixResult.isAsia
    ? [...turnixTurnOnly.slice(0, 1), ...secondaryTurn]
    : [...secondaryTurn, ...turnixTurnOnly.slice(0, 1)];

  const hasTurnix = turnixTurnOnly.length > 0;
  const hasMetered = meteredTurnOnly.length > 0;
  const hasStatic = staticTurnOnly.length > 0;

  const turnProvider: TurnProvider =
    turnixResult.isAsia && hasTurnix
      ? 'turnix'
      : hasMetered
        ? 'metered'
        : hasStatic
          ? 'static'
          : hasTurnix
            ? 'turnix'
            : 'none';

  const payload: IceServersResponse = {
    iceServers: [...stunServers, ...combinedTurns],
    hasTurn: combinedTurns.length > 0,
    turnProvider,
    diagnostics: {
      cloudflareStatus: cloudflareResult.status,
      turnixOnlineRegions: turnixResult.onlineRegions,
      turnixPickedRegion: turnixResult.pickedRegion,
      turnixIsAsia: turnixResult.isAsia,
    },
  };

  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
