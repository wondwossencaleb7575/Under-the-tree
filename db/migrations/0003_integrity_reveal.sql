-- =============================================================================
-- Under the Tree: migration 0003 (Phase 4: data integrity and the reveal engine)
-- Additive: no row is deleted, and no stored value is rewritten, by this
-- migration. See docs/phase-4/01-PHASE-4-AUDIT.md for the findings it fixes.
--
--   * one reveal rule, utt.reveal_reached(), used by every database check (P4-13);
--   * one clock: every timestamp default uses utt.app_now() (P4-16);
--   * a gift insert locks its tree row FOR SHARE, so a timezone change, pause,
--     suspension or deletion waits for gifts in flight and then sees them (P4-06);
--   * the network-derived content_hash is retired: nullable, never written,
--     cleared by the purge after 30 days (P4-01, P4-04);
--   * request_hash: a short-lived fingerprint of one submission, so a repeated
--     idempotency key with different content is refused instead of silently
--     ignored (P4-08); cleared after 1 day;
--   * a gift report's tree must be its gift's tree (P4-11);
--   * the retention purge works in bounded batches (P4-02);
--   * owner reveal functions: boxes, one gift, open (first time only), memory
--     book, summary (P4-03). Content leaves the database only after the reveal,
--     only for the session's own tree, and only once a gift has been opened.
--
-- Deployment note: this migration revokes the app role's access to
-- content_hash, which the Phase 3 code still writes. Apply it together with the
-- Phase 4 code (before launch nothing is running, so the order doesn't matter).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. One reveal rule (P4-13). Revealed exactly when the database clock reaches
--    the stored instant (local midnight on 25 December, stored in UTC).
--    Plain SQL with schema-qualified calls so the planner can inline it.
-- -----------------------------------------------------------------------------
CREATE FUNCTION utt.reveal_reached(p_reveal_at timestamptz) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT utt.app_now() >= p_reveal_at $$;
COMMENT ON FUNCTION utt.reveal_reached(timestamptz) IS
  'The only reveal rule: true once the database clock is at or past reveal_at. Never trust a client clock.';

-- -----------------------------------------------------------------------------
-- 1b. One clock for every timestamp (P4-16). utt.app_now() is now() in
--     production, so this changes nothing there; it makes every default follow
--     the same clock as every rule, which is what lets tests move time.
-- -----------------------------------------------------------------------------
ALTER TABLE utt.trees          ALTER COLUMN created_at   SET DEFAULT utt.app_now();
ALTER TABLE utt.trees          ALTER COLUMN updated_at   SET DEFAULT utt.app_now();
ALTER TABLE utt.gifts          ALTER COLUMN created_at   SET DEFAULT utt.app_now();
ALTER TABLE utt.owner_sessions ALTER COLUMN created_at   SET DEFAULT utt.app_now();
ALTER TABLE utt.owner_sessions ALTER COLUMN last_seen_at SET DEFAULT utt.app_now();
ALTER TABLE utt.admins         ALTER COLUMN created_at   SET DEFAULT utt.app_now();

-- -----------------------------------------------------------------------------
-- 2. Gifts: retire content_hash, add request_hash, tie reports to their tree
-- -----------------------------------------------------------------------------
ALTER TABLE utt.gifts ALTER COLUMN content_hash DROP NOT NULL;
COMMENT ON COLUMN utt.gifts.content_hash IS
  'Retired in Phase 4 (P4-01, P4-04): never written any more; old values are cleared by purge_expired() after 30 days.';
ALTER TABLE utt.gifts ADD COLUMN request_hash bytea
  CHECK (request_hash IS NULL OR octet_length(request_hash) = 32);
COMMENT ON COLUMN utt.gifts.request_hash IS
  'HMAC of one submission (idempotency key + every field). Lets a retry be told from an edited resubmission. Cleared after 1 day.';

-- The content-based duplicate check is gone (P4-01), so is its index.
DROP INDEX utt.gifts_dedup;

-- Fingerprints to clear, oldest first (purge_expired). Each partial index
-- matches one purge statement exactly.
CREATE INDEX gifts_request_hash_age ON utt.gifts (created_at) WHERE request_hash IS NOT NULL;
CREATE INDEX gifts_network_age ON utt.gifts (created_at) WHERE abuse_ref IS NOT NULL OR content_hash IS NOT NULL;

-- A gift report always points at its own gift's tree (P4-11).
ALTER TABLE utt.gifts ADD CONSTRAINT gifts_id_tree UNIQUE (id, tree_id);
ALTER TABLE utt.gift_reports ADD CONSTRAINT gift_reports_gift_same_tree
  FOREIGN KEY (gift_id, tree_id) REFERENCES utt.gifts (id, tree_id) ON DELETE CASCADE;
-- Foreign-key cascades and per-tree lookups (the existing indexes are partial).
CREATE INDEX gift_reports_gift ON utt.gift_reports (gift_id);
CREATE INDEX gift_reports_tree ON utt.gift_reports (tree_id);
CREATE INDEX tree_reports_tree ON utt.tree_reports (tree_id);

-- The memory book lists a tree's opened gifts in the order they were opened.
CREATE INDEX gifts_opened ON utt.gifts (tree_id, opened_at, id) WHERE status = 'ok' AND opened_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. Triggers
-- -----------------------------------------------------------------------------
-- Gifts. INSERT: the tree must be active, not paused and not yet revealed; the
-- tree row is locked FOR SHARE while that is checked (P4-06). Gift inserts do
-- not block each other; an UPDATE of the tree waits for them and then sees them.
-- (SECURITY DEFINER: row locks need UPDATE rights the app role doesn't have.)
-- UPDATE: content, design, anonymity and tree never change; fingerprints may
-- only be cleared; opened_at is set once, and only after the reveal.
CREATE OR REPLACE FUNCTION utt.gifts_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE t record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT tr.status, tr.reveal_at, tr.gifts_paused INTO t FROM utt.trees tr WHERE tr.id = NEW.tree_id FOR SHARE;
    IF NOT FOUND THEN
      RETURN NEW;  -- the foreign key refuses it (23503)
    END IF;
    IF t.status <> 'active' OR utt.reveal_reached(t.reveal_at) THEN
      RAISE EXCEPTION 'tree is not accepting gifts' USING ERRCODE = '55000', HINT = 'utt:not_accepting';
    END IF;
    IF t.gifts_paused THEN
      RAISE EXCEPTION 'the owner has paused new gifts' USING ERRCODE = '55000', HINT = 'utt:paused';
    END IF;
    IF NEW.opened_at IS NOT NULL THEN
      RAISE EXCEPTION 'a new gift cannot be opened' USING ERRCODE = '55000', HINT = 'utt:sealed';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tree_id IS DISTINCT FROM OLD.tree_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.message_enc IS DISTINCT FROM OLD.message_enc OR NEW.sender_name_enc IS DISTINCT FROM OLD.sender_name_enc
     OR NEW.is_anonymous IS DISTINCT FROM OLD.is_anonymous OR NEW.category IS DISTINCT FROM OLD.category
     OR NEW.shape IS DISTINCT FROM OLD.shape OR NEW.wrapping_color IS DISTINCT FROM OLD.wrapping_color
     OR NEW.ribbon IS DISTINCT FROM OLD.ribbon OR NEW.pattern IS DISTINCT FROM OLD.pattern
     OR NEW.sort_key IS DISTINCT FROM OLD.sort_key OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.abuse_ref IS NOT NULL AND NEW.abuse_ref IS DISTINCT FROM OLD.abuse_ref)
     OR (NEW.content_hash IS NOT NULL AND NEW.content_hash IS DISTINCT FROM OLD.content_hash)
     OR (NEW.request_hash IS NOT NULL AND NEW.request_hash IS DISTINCT FROM OLD.request_hash) THEN
    RAISE EXCEPTION 'gift content is immutable' USING ERRCODE = '55000', HINT = 'utt:immutable';
  END IF;
  IF NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    IF OLD.opened_at IS NOT NULL THEN
      RAISE EXCEPTION 'a gift is opened only once' USING ERRCODE = '55000', HINT = 'utt:immutable';
    END IF;
    SELECT tr.reveal_at INTO t FROM utt.trees tr WHERE tr.id = NEW.tree_id;
    IF NOT utt.reveal_reached(t.reveal_at) THEN
      RAISE EXCEPTION 'gift is sealed' USING ERRCODE = '55000', HINT = 'utt:sealed';
    END IF;
  END IF;
  -- status (moderation) and fingerprint clearing need no tree lookup (P4-02)
  RETURN NEW;
END $$;

-- Trees: same behaviour as 0001, with the shared reveal rule.
CREATE OR REPLACE FUNCTION utt.trees_set_reveal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.reveal_at  := OLD.reveal_at;            -- never writable directly
    NEW.updated_at := utt.app_now();
    IF NEW.owner_timezone IS NOT DISTINCT FROM OLD.owner_timezone THEN
      RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM utt.gifts g WHERE g.tree_id = NEW.id) OR utt.reveal_reached(OLD.reveal_at) THEN
      RAISE EXCEPTION 'timezone is locked' USING ERRCODE = '55000', HINT = 'utt:timezone_locked';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM utt.allowed_timezones z WHERE z.name = NEW.owner_timezone) THEN
    RAISE EXCEPTION 'invalid timezone' USING ERRCODE = '22023', HINT = 'utt:invalid_timezone';
  END IF;
  NEW.reveal_at := make_timestamptz(2026, 12, 25, 0, 0, 0, NEW.owner_timezone);
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Owner functions with the shared reveal rule
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION utt.owner_open_gifts(p_token_hash bytea, p_limit integer, p_offset integer)
RETURNS TABLE (id uuid, message_enc bytea, sender_name_enc bytea, is_anonymous boolean,
               category text, shape text, wrapping_color text, ribbon text, pattern text,
               opened_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT g.id, g.message_enc,
         CASE WHEN g.is_anonymous THEN NULL ELSE g.sender_name_enc END,
         g.is_anonymous, g.category, g.shape, g.wrapping_color, g.ribbon, g.pattern, g.opened_at
  FROM utt.owner_sessions s
  JOIN utt.trees t ON t.id = s.tree_id
  JOIN utt.gifts g ON g.tree_id = t.id
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > utt.app_now()
    AND utt.reveal_reached(t.reveal_at)
    AND g.status = 'ok'
  ORDER BY g.sort_key, g.id
  LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0)
$$;

CREATE OR REPLACE FUNCTION utt.owner_report_gift(p_token_hash bytea, p_gift_id uuid, p_reason text, p_note text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM utt.trees t WHERE t.id = v_tree AND utt.reveal_reached(t.reveal_at)) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM utt.gifts g WHERE g.id = p_gift_id AND g.tree_id = v_tree AND g.status <> 'removed_by_admin') THEN
    RETURN false;
  END IF;
  INSERT INTO utt.gift_reports (gift_id, tree_id, reason, note) VALUES (p_gift_id, v_tree, p_reason, p_note)
    ON CONFLICT (gift_id) WHERE status = 'open' DO NOTHING;
  RETURN true;
END $$;

-- -----------------------------------------------------------------------------
-- 5. The reveal engine (P4-03). Every function: the session's own tree only
--    (derived from the token hash), the shared reveal rule, eligible gifts only
--    (status 'ok'). No placement time is ever returned: for an anonymous gift it
--    could help guess who sent it.
-- -----------------------------------------------------------------------------
-- Counts for the owner page. Before the reveal 'opened' is always 0.
CREATE FUNCTION utt.owner_gift_summary(p_token_hash bytea)
RETURNS TABLE (revealed boolean, total integer, opened integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT utt.reveal_reached(t.reveal_at),
         (SELECT count(*)::int FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok'),
         (SELECT count(*)::int FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok' AND g.opened_at IS NOT NULL)
  FROM utt.trees t WHERE t.id = utt.session_tree(p_token_hash)
$$;

-- The boxes under the tree after the reveal: design and whether opened. No content.
CREATE FUNCTION utt.owner_gift_boxes(p_token_hash bytea, p_limit integer, p_offset integer)
RETURNS TABLE (id uuid, shape text, wrapping_color text, ribbon text, pattern text, opened boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT g.id, g.shape, g.wrapping_color, g.ribbon, g.pattern, g.opened_at IS NOT NULL
  FROM utt.trees t JOIN utt.gifts g ON g.tree_id = t.id
  WHERE t.id = utt.session_tree(p_token_hash) AND utt.reveal_reached(t.reveal_at) AND g.status = 'ok'
  ORDER BY g.sort_key, g.id
  LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0)
$$;

-- One gift after the reveal. Message, sender, anonymity and category only once
-- it has been opened; before that, only its wrapping.
CREATE FUNCTION utt.owner_gift(p_token_hash bytea, p_gift_id uuid)
RETURNS TABLE (id uuid, message_enc bytea, sender_name_enc bytea, is_anonymous boolean, category text,
               shape text, wrapping_color text, ribbon text, pattern text, opened_at timestamptz, reported boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT g.id,
         CASE WHEN g.opened_at IS NOT NULL THEN g.message_enc END,
         CASE WHEN g.opened_at IS NOT NULL AND NOT g.is_anonymous THEN g.sender_name_enc END,
         CASE WHEN g.opened_at IS NOT NULL THEN g.is_anonymous END,
         CASE WHEN g.opened_at IS NOT NULL THEN g.category END,
         g.shape, g.wrapping_color, g.ribbon, g.pattern, g.opened_at,
         EXISTS (SELECT 1 FROM utt.gift_reports r WHERE r.gift_id = g.id AND r.status = 'open')
  FROM utt.trees t JOIN utt.gifts g ON g.tree_id = t.id
  WHERE t.id = utt.session_tree(p_token_hash) AND utt.reveal_reached(t.reveal_at)
    AND g.id = p_gift_id AND g.status = 'ok'
$$;

-- Unwrap: records the first opening (concurrent requests set it once) and
-- returns true when the caller may read the gift.
CREATE FUNCTION utt.owner_open_gift(p_token_hash bytea, p_gift_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL OR p_gift_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE utt.gifts g SET opened_at = utt.app_now()
    FROM utt.trees t
   WHERE g.id = p_gift_id AND g.tree_id = v_tree AND t.id = v_tree
     AND g.status = 'ok' AND g.opened_at IS NULL AND utt.reveal_reached(t.reveal_at);
  IF FOUND THEN
    RETURN true;
  END IF;
  RETURN EXISTS (SELECT 1 FROM utt.gifts g JOIN utt.trees t ON t.id = g.tree_id
                  WHERE g.id = p_gift_id AND g.tree_id = v_tree AND g.status = 'ok'
                    AND g.opened_at IS NOT NULL AND utt.reveal_reached(t.reveal_at));
END $$;

-- The memory book: opened gifts with their content, in the order they were opened.
CREATE FUNCTION utt.owner_memory_book(p_token_hash bytea, p_limit integer, p_offset integer)
RETURNS TABLE (id uuid, message_enc bytea, sender_name_enc bytea, is_anonymous boolean, category text,
               shape text, wrapping_color text, ribbon text, pattern text, opened_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT g.id, g.message_enc, CASE WHEN g.is_anonymous THEN NULL ELSE g.sender_name_enc END,
         g.is_anonymous, g.category, g.shape, g.wrapping_color, g.ribbon, g.pattern, g.opened_at
  FROM utt.trees t JOIN utt.gifts g ON g.tree_id = t.id
  WHERE t.id = utt.session_tree(p_token_hash) AND utt.reveal_reached(t.reveal_at)
    AND g.status = 'ok' AND g.opened_at IS NOT NULL
  ORDER BY g.opened_at, g.id
  LIMIT least(greatest(p_limit, 1), 50) OFFSET greatest(p_offset, 0)
$$;

-- -----------------------------------------------------------------------------
-- 6. Retention purge in bounded batches (P4-02). Each call does at most
--    p_batch rows of each kind (default 5000) and reports "more" when any
--    kind may have more left. Callers repeat until more is false.
-- -----------------------------------------------------------------------------
DROP FUNCTION utt.purge_expired();
CREATE FUNCTION utt.purge_expired(p_batch integer DEFAULT 5000) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE
  v_now timestamptz := utt.app_now();
  b integer := least(greatest(coalesce(p_batch, 5000), 1), 20000);
  out jsonb := '{}'::jsonb;
  more boolean := false;
  n integer;
BEGIN
  DELETE FROM utt.owner_sessions WHERE id IN (
    SELECT s.id FROM utt.owner_sessions s WHERE s.expires_at <= v_now OR s.revoked_at <= v_now - interval '1 day' LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('owner_sessions', n); more := more OR n = b;

  DELETE FROM utt.admin_sessions WHERE id IN (
    SELECT s.id FROM utt.admin_sessions s
     WHERE s.expires_at <= v_now OR s.revoked_at IS NOT NULL OR s.last_activity_at <= v_now - interval '30 minutes' LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('admin_sessions', n); more := more OR n = b;

  DELETE FROM utt.rate_limits WHERE ctid = ANY (ARRAY(
    SELECT r.ctid FROM utt.rate_limits r WHERE r.window_start <= v_now - interval '48 hours' LIMIT b));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('rate_limits', n); more := more OR n = b;

  DELETE FROM utt.used_challenges WHERE challenge_id IN (
    SELECT c.challenge_id FROM utt.used_challenges c WHERE c.expires_at <= v_now LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('used_challenges', n); more := more OR n = b;

  -- submission fingerprints after 1 day
  UPDATE utt.gifts SET request_hash = NULL WHERE id IN (
    SELECT g.id FROM utt.gifts g WHERE g.request_hash IS NOT NULL AND g.created_at <= v_now - interval '1 day'
     ORDER BY g.created_at LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('request_fingerprints_cleared', n); more := more OR n = b;

  -- network-derived codes after 30 days (Privacy Policy)
  UPDATE utt.gifts SET abuse_ref = NULL, content_hash = NULL WHERE id IN (
    SELECT g.id FROM utt.gifts g WHERE (g.abuse_ref IS NOT NULL OR g.content_hash IS NOT NULL)
       AND g.created_at <= v_now - interval '30 days' ORDER BY g.created_at LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('gift_fingerprints_cleared', n); more := more OR n = b;

  UPDATE utt.tree_reports SET reporter_ref = NULL WHERE id IN (
    SELECT r.id FROM utt.tree_reports r WHERE r.reporter_ref IS NOT NULL AND r.created_at <= v_now - interval '30 days' LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('reporter_fingerprints_cleared', n); more := more OR n = b;

  -- trees past their deletion date: their gifts first (in batches), then the
  -- empty trees (sessions, events and reports go with them by cascade)
  DELETE FROM utt.gifts WHERE id IN (
    SELECT g.id FROM utt.trees t JOIN utt.gifts g ON g.tree_id = t.id WHERE t.delete_after <= v_now LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('gifts', n); more := more OR n = b;

  DELETE FROM utt.trees WHERE id IN (
    SELECT t.id FROM utt.trees t
     WHERE t.delete_after <= v_now AND NOT EXISTS (SELECT 1 FROM utt.gifts g WHERE g.tree_id = t.id) LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('trees', n); more := more OR n = b;

  IF v_now >= '2027-03-31 00:00:00+00' THEN
    PERFORM set_config('utt.purging', 'on', true);
    DELETE FROM utt.admin_audit_log WHERE id IN (SELECT l.id FROM utt.admin_audit_log l ORDER BY l.id LIMIT b);
    GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('admin_audit_log', n); more := more OR n = b;
    PERFORM set_config('utt.purging', 'off', true);
  END IF;
  RETURN out || jsonb_build_object('more', more);
END $$;

-- -----------------------------------------------------------------------------
-- 7. Privileges
-- -----------------------------------------------------------------------------
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM PUBLIC;

-- content_hash: the app neither writes nor reads it any more (P4-04)
REVOKE INSERT (content_hash) ON utt.gifts FROM utt_app;
REVOKE SELECT (content_hash) ON utt.gifts FROM utt_app;
GRANT INSERT (request_hash) ON utt.gifts TO utt_app;
GRANT SELECT (request_hash) ON utt.gifts TO utt_app;

GRANT EXECUTE ON FUNCTION utt.reveal_reached(timestamptz) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_gift_summary(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_gift_boxes(bytea, integer, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_gift(bytea, uuid) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_open_gift(bytea, uuid) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_memory_book(bytea, integer, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.purge_expired(integer) TO utt_app;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA utt FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM %I', r);
    END IF;
  END LOOP;
END $$;
