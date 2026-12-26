/**
 * Sends a server-side Realtime Broadcast message via Supabase REST Broadcast API
 * so serverless Next.js Route Handlers can notify all connected clients immediately.
 */
export async function broadcastChannelEvent(
  topic: string,
  event: string,
  payload: Record<string, unknown> = {}
): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return;

  try {
    await fetch(`${url}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          {
            topic,
            event,
            payload,
          },
        ],
      }),
    });
  } catch {
    // Non-fatal: clients also reconcile via heartbeat / polling fallback
  }
}

export async function broadcastWorkspaceEvent(
  event: 'rooms-updated' | 'users-updated' | 'force-kick' | 'force-logout',
  payload: Record<string, unknown> = {}
): Promise<void> {
  await broadcastChannelEvent('workspace:presence', event, payload);
}
