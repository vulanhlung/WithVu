import { redirect } from 'next/navigation';
import { isSupabaseConfigured } from '@/lib/env';
import { getCurrentSessionAndProfile } from '@/lib/supabase/auth-helpers';
import { fetchApprovedMembers, fetchRoomsWithParticipants } from '@/lib/rooms/queries';
import { runExpiredParticipantsCleanup } from '@/lib/rooms/cleanup';
import { SetupGuide } from '@/components/workspace/SetupGuide';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';

export default async function HomePage() {
  if (!isSupabaseConfigured()) {
    return <SetupGuide />;
  }

  const { user, profile } = await getCurrentSessionAndProfile();

  if (!user) {
    redirect('/login');
  }

  if (!profile || profile.status !== 'approved') {
    redirect('/waiting');
  }

  await runExpiredParticipantsCleanup();

  const [{ rooms, currentRoomId }, members] = await Promise.all([
    fetchRoomsWithParticipants(profile),
    fetchApprovedMembers(profile),
  ]);

  return (
    <WorkspaceShell
      initialProfile={profile}
      initialRooms={rooms}
      initialCurrentRoomId={currentRoomId}
      initialMembers={members}
    />
  );
}
