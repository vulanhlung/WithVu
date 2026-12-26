-- =============================================================================
-- With Vu - 002_rls_and_storage.sql
-- Row-Level Security policies, safe public rooms view, and Storage buckets.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Security Helper Functions (SECURITY DEFINER avoids RLS recursion)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_approved_user()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users
    WHERE id = auth.uid()
      AND status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin_user()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users
    WHERE id = auth.uid()
      AND role = 'admin'
      AND status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_in_room(target_room_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.room_participants
    WHERE room_id = target_room_id
      AND user_id = auth.uid()
  );
$$;

-- -----------------------------------------------------------------------------
-- 2. Enable RLS on all application tables
-- -----------------------------------------------------------------------------
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 3. Policies: users
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "users_select_own" ON public.users;
CREATE POLICY "users_select_own"
  ON public.users FOR SELECT
  USING (id = auth.uid());

DROP POLICY IF EXISTS "users_select_approved_members" ON public.users;
CREATE POLICY "users_select_approved_members"
  ON public.users FOR SELECT
  USING (public.is_approved_user() AND status = 'approved');

DROP POLICY IF EXISTS "users_select_admin_all" ON public.users;
CREATE POLICY "users_select_admin_all"
  ON public.users FOR SELECT
  USING (public.is_admin_user());

-- Note: Profile updates go through /api/profile (server-validated),
-- while status/role changes go strictly through /api/admin/* via Service Role.

-- -----------------------------------------------------------------------------
-- 4. Policies: rooms & safe public view (never exposes secret_code_hash/enc)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "rooms_select_admin_only" ON public.rooms;
CREATE POLICY "rooms_select_admin_only"
  ON public.rooms FOR SELECT
  USING (public.is_admin_user());

CREATE OR REPLACE VIEW public.rooms_public
WITH (security_invoker = false)
AS
SELECT
  r.id,
  r.name,
  r.sort_order,
  r.max_participants,
  r.is_temporary,
  r.created_at,
  (SELECT count(*)::int FROM public.room_participants rp WHERE rp.room_id = r.id) AS participant_count
FROM public.rooms r
WHERE public.is_approved_user();

GRANT SELECT ON public.rooms_public TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. Policies: room_participants (hides temporary room members from outsiders)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "room_participants_select_visible" ON public.room_participants;
CREATE POLICY "room_participants_select_visible"
  ON public.room_participants FOR SELECT
  USING (
    public.is_admin_user()
    OR (
      public.is_approved_user()
      AND (
        EXISTS (
          SELECT 1 FROM public.rooms r
          WHERE r.id = room_participants.room_id
            AND r.is_temporary = false
        )
        OR public.is_in_room(room_participants.room_id)
      )
    )
  );

-- -----------------------------------------------------------------------------
-- 6. Policies: messages & message_reactions (only members currently in room)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "messages_select_in_room" ON public.messages;
CREATE POLICY "messages_select_in_room"
  ON public.messages FOR SELECT
  USING (public.is_approved_user() AND public.is_in_room(room_id));

DROP POLICY IF EXISTS "message_reactions_select_in_room" ON public.message_reactions;
CREATE POLICY "message_reactions_select_in_room"
  ON public.message_reactions FOR SELECT
  USING (
    public.is_approved_user()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_reactions.message_id
        AND public.is_in_room(m.room_id)
    )
  );

-- -----------------------------------------------------------------------------
-- 7. Storage Buckets: avatars (public read) & room-images (private)
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('avatars', 'avatars', true, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp']),
  ('room-images', 'room-images', false, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "avatars_public_read" ON storage.objects;
CREATE POLICY "avatars_public_read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'avatars');

DROP POLICY IF EXISTS "avatars_owner_write" ON storage.objects;
CREATE POLICY "avatars_owner_write"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'avatars'
    AND public.is_approved_user()
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "avatars_owner_delete" ON storage.objects;
CREATE POLICY "avatars_owner_delete"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
