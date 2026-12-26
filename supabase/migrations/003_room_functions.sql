-- =============================================================================
-- With Vu - 003_room_functions.sql
-- Atomic PostgreSQL RPC functions for race-free 6-person room join (FOR UPDATE),
-- room leave, and 30-second disconnect grace-period cleanup.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Clean up participants stuck in 'reconnecting' for more than 30 seconds
-- Returns room IDs that became empty as a result so the API can wipe chat/images.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_expired_participants()
RETURNS TABLE (
  empty_room_id UUID,
  was_temporary BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH expired AS (
    DELETE FROM public.room_participants
    WHERE connection_status = 'reconnecting'
      AND disconnected_at IS NOT NULL
      AND disconnected_at < now() - INTERVAL '30 seconds'
    RETURNING room_id
  ),
  distinct_rooms AS (
    SELECT DISTINCT room_id FROM expired
  )
  SELECT r.id AS empty_room_id, r.is_temporary AS was_temporary
  FROM distinct_rooms dr
  JOIN public.rooms r ON r.id = dr.room_id
  WHERE NOT EXISTS (
    SELECT 1 FROM public.room_participants rp WHERE rp.room_id = r.id
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Atomic Join / Switch Room with FOR UPDATE row lock (REQ-027, 028, 046, 048)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_room_atomic(
  p_room_id UUID,
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room RECORD;
  v_existing RECORD;
  v_count INT;
  v_prev_room_id UUID := NULL;
  v_prev_room_empty BOOLEAN := false;
  v_prev_room_temp BOOLEAN := false;
  v_prev_count INT := 0;
BEGIN
  -- Lock target room row to prevent concurrent 6th/7th seat race conditions
  SELECT id, name, max_participants, is_temporary
  INTO v_room
  FROM public.rooms
  WHERE id = p_room_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ROOM_NOT_FOUND');
  END IF;

  -- Evict expired (>30s) reconnecting slots in target room before counting
  DELETE FROM public.room_participants
  WHERE room_id = p_room_id
    AND connection_status = 'reconnecting'
    AND disconnected_at IS NOT NULL
    AND disconnected_at < now() - INTERVAL '30 seconds';

  -- Check if user is already in this exact room
  SELECT id, room_id INTO v_existing
  FROM public.room_participants
  WHERE user_id = p_user_id;

  IF FOUND AND v_existing.room_id = p_room_id THEN
    UPDATE public.room_participants
    SET connection_status = 'connected',
        disconnected_at = NULL
    WHERE id = v_existing.id;

    RETURN jsonb_build_object(
      'ok', true,
      'already_in_room', true,
      'room_id', p_room_id,
      'prev_room_id', NULL,
      'prev_room_empty', false,
      'prev_room_temporary', false
    );
  END IF;

  -- Count active + held (<30s) seats in target room
  SELECT count(*)::int INTO v_count
  FROM public.room_participants
  WHERE room_id = p_room_id;

  IF v_count >= v_room.max_participants THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ROOM_FULL',
      'max_participants', v_room.max_participants
    );
  END IF;

  -- Remove from previous room if user is switching rooms (REQ-028, REQ-123)
  IF FOUND AND v_existing.room_id IS NOT NULL THEN
    v_prev_room_id := v_existing.room_id;
    DELETE FROM public.room_participants WHERE id = v_existing.id;

    SELECT count(*)::int INTO v_prev_count
    FROM public.room_participants
    WHERE room_id = v_prev_room_id;

    IF v_prev_count = 0 THEN
      v_prev_room_empty := true;
      SELECT is_temporary INTO v_prev_room_temp
      FROM public.rooms
      WHERE id = v_prev_room_id;
    END IF;
  END IF;

  -- Insert user into target room
  INSERT INTO public.room_participants (room_id, user_id, connection_status, is_screen_sharing, joined_at, disconnected_at)
  VALUES (p_room_id, p_user_id, 'connected', false, now(), NULL);

  RETURN jsonb_build_object(
    'ok', true,
    'already_in_room', false,
    'room_id', p_room_id,
    'prev_room_id', v_prev_room_id,
    'prev_room_empty', v_prev_room_empty,
    'prev_room_temporary', COALESCE(v_prev_room_temp, false)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Atomic Leave Room (also used by Kick and Forced Lockout)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.leave_room_atomic(
  p_user_id UUID,
  p_room_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_left_room_id UUID;
  v_remaining INT := 0;
  v_was_temp BOOLEAN := false;
BEGIN
  IF p_room_id IS NOT NULL THEN
    DELETE FROM public.room_participants
    WHERE user_id = p_user_id AND room_id = p_room_id
    RETURNING room_id INTO v_left_room_id;
  ELSE
    DELETE FROM public.room_participants
    WHERE user_id = p_user_id
    RETURNING room_id INTO v_left_room_id;
  END IF;

  IF v_left_room_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'left_room_id', NULL,
      'room_empty', false,
      'was_temporary', false
    );
  END IF;

  SELECT count(*)::int INTO v_remaining
  FROM public.room_participants
  WHERE room_id = v_left_room_id;

  IF v_remaining = 0 THEN
    SELECT is_temporary INTO v_was_temp
    FROM public.rooms
    WHERE id = v_left_room_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'left_room_id', v_left_room_id,
    'room_empty', (v_remaining = 0),
    'was_temporary', COALESCE(v_was_temp, false)
  );
END;
$$;
