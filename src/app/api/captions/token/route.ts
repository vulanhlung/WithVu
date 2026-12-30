import { NextResponse } from 'next/server';
import { requireApprovedUser } from '@/lib/supabase/require-auth';

interface DeepgramGrantResponse {
  access_token?: string;
  expires_in?: number;
  err_code?: string;
  err_msg?: string;
}

/**
 * Issues a short-lived Deepgram JWT (60s TTL) via `/v1/auth/grant` so the master
 * DEEPGRAM_API_KEY never leaves the server. Gracefully instructs the browser to use
 * smooth Web Speech API fallback when DEEPGRAM_API_KEY is unset or quota is exhausted.
 */
export async function GET() {
  const guard = await requireApprovedUser();
  if (!guard.ok) return guard.response;

  const apiKey = process.env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        provider: 'web-speech',
        configured: false,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch('https://api.deepgram.com/v1/auth/grant', {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttl_seconds: 60 }),
      cache: 'no-store',
      signal: controller.signal,
    });

    clearTimeout(timeout);

    const data = (await res.json().catch(() => ({}))) as DeepgramGrantResponse;

    if (!res.ok || !data.access_token) {
      const reason =
        res.status === 402
          ? 'Tín dụng miễn phí Deepgram đã dùng hết — tự chuyển về phụ đề trình duyệt.'
          : res.status === 401 || res.status === 403
            ? 'Khóa DEEPGRAM_API_KEY chưa hợp lệ hoặc chưa có quyền Member — dùng tạm phụ đề trình duyệt.'
            : 'Deepgram tạm thời bận — dùng tạm phụ đề trình duyệt.';

      return NextResponse.json(
        {
          provider: 'web-speech',
          configured: true,
          fallbackReason: reason,
        },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        provider: 'deepgram',
        configured: true,
        token: data.access_token,
        expiresIn: data.expires_in ?? 60,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    clearTimeout(timeout);
    return NextResponse.json(
      {
        provider: 'web-speech',
        configured: true,
        fallbackReason: 'Không kết nối được Deepgram — dùng tạm phụ đề trình duyệt.',
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
