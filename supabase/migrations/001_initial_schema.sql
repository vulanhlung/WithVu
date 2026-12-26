-- =============================================================================
-- With Vu - 001_initial_schema.sql
-- Core PostgreSQL schema for users, rooms (fixed & temporary secret rooms),
-- room_participants, ephemeral messages, reactions, triggers, and seed rooms.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Users table (1-to-1 with auth.users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 2 AND 40),
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'locked')),
  profile_customized BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_status ON public.users(status);
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users(role);

-- Enforce single admin constraint at database level (REQ-015)
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_admin
  ON public.users(role)
  WHERE role = 'admin';

-- -----------------------------------------------------------------------------
-- 2. Rooms table (fixed rooms & temporary secret rooms - CR-01)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 40),
  sort_order INT NOT NULL DEFAULT 0,
  max_participants INT NOT NULL DEFAULT 6 CHECK (max_participants = 6),
  is_temporary BOOLEAN NOT NULL DEFAULT false,
  secret_code_hash TEXT,
  secret_code_enc TEXT,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_temp_room_secret CHECK (
    (is_temporary = false AND secret_code_hash IS NULL AND secret_code_enc IS NULL)
    OR
    (is_temporary = true AND secret_code_hash IS NOT NULL AND secret_code_enc IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_rooms_sort_order ON public.rooms(is_temporary, sort_order, created_at);

-- -----------------------------------------------------------------------------
-- 3. Room Participants table (1 user in at most 1 room + 30s reconnect grace)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.room_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  user_id UUID UNIQUE NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  connection_status TEXT NOT NULL DEFAULT 'connected' CHECK (connection_status IN ('connected', 'reconnecting')),
  is_screen_sharing BOOLEAN NOT NULL DEFAULT false,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  disconnected_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_room_participants_room_id ON public.room_participants(room_id);
CREATE INDEX IF NOT EXISTS idx_room_participants_reconnecting
  ON public.room_participants(disconnected_at)
  WHERE connection_status = 'reconnecting';

-- -----------------------------------------------------------------------------
-- 4. Ephemeral Messages table (deleted when last participant leaves room)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reply_to_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  content TEXT CHECK (content IS NULL OR char_length(content) <= 2000),
  image_path TEXT,
  is_edited BOOLEAN NOT NULL DEFAULT false,
  is_revoked BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_message_payload CHECK (
    is_revoked = true OR content IS NOT NULL OR image_path IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_messages_room_created ON public.messages(room_id, created_at ASC);

-- -----------------------------------------------------------------------------
-- 5. Message Reactions table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.message_reactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 16),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, user_id, emoji)
);

CREATE INDEX IF NOT EXISTS idx_message_reactions_message_id ON public.message_reactions(message_id);

-- -----------------------------------------------------------------------------
-- 6. Triggers: updated_at & automatic profile creation on first signup
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_messages_updated_at ON public.messages;
CREATE TRIGGER trg_messages_updated_at
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Copies Google display name & avatar ONLY on initial signup (REQ-119)
-- Subsequent logins never overwrite user edits.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_raw_name TEXT;
  v_display_name TEXT;
  v_avatar_url TEXT;
BEGIN
  v_raw_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'display_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'name'), ''),
    split_part(COALESCE(NEW.email, 'user'), '@', 1)
  );

  v_display_name := left(v_raw_name, 40);
  IF char_length(v_display_name) < 2 THEN
    v_display_name := 'Thành viên';
  END IF;

  v_avatar_url := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'avatar_url'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'picture'), '')
  );

  INSERT INTO public.users (id, email, display_name, avatar_url, role, status)
  VALUES (
    NEW.id,
    lower(COALESCE(NEW.email, '')),
    v_display_name,
    v_avatar_url,
    'member',
    'pending'
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- 7. Seed 3 default fixed rooms (REQ-130)
-- -----------------------------------------------------------------------------
INSERT INTO public.rooms (name, sort_order, max_participants, is_temporary)
SELECT seed.name, seed.sort_order, 6, false
FROM (
  VALUES
    ('Phòng Chung', 1),
    ('Chơi Game', 2),
    ('Học & Code', 3)
) AS seed(name, sort_order)
WHERE NOT EXISTS (
  SELECT 1 FROM public.rooms WHERE is_temporary = false
);
