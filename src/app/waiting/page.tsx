import { redirect } from 'next/navigation';
import { isSupabaseConfigured } from '@/lib/env';
import { getCurrentSessionAndProfile } from '@/lib/supabase/auth-helpers';
import { WaitingClient } from '@/components/auth/WaitingClient';

export default async function WaitingPage() {
  if (!isSupabaseConfigured()) {
    redirect('/');
  }

  const { user, profile } = await getCurrentSessionAndProfile();
  if (!user) {
    redirect('/login');
  }

  if (profile?.status === 'approved') {
    redirect('/');
  }

  return (
    <WaitingClient
      displayName={profile?.display_name ?? user.email?.split('@')[0] ?? 'Thành viên'}
      email={profile?.email ?? user.email ?? ''}
      status={profile?.status ?? 'pending'}
    />
  );
}
