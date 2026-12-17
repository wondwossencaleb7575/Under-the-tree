-- =============================================================================
-- Under the Tree: migration 0002 (Phase 3: security and ownership hardening)
-- Additive only: no existing row is changed or deleted by this migration.
--
--   * owners: pause new gifts, sign out everywhere, key replacement that needs
--     the current key once it has been confirmed, security events they can see;
--   * gifts: content, anonymity and box design are immutable after insert;
--   * moderation: tree reports (anyone), gift reports (owner, after the reveal),
--     administrators (CLI-created, password + TOTP), admin sessions (8 h
--     absolute, 30 min idle) and an append-only admin audit log;
--   * abuse: soft/hard rate limits with read-only checks, single-use
--     proof-of-work challenges;
--   * retention: purge_expired() implements the Privacy Policy deadlines.
-- See docs/phase-3/01-SECURITY-FINDINGS.md (P3-01..P3-09).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Owners: pause new gifts (P3-09). Enforced by gifts_guard below.
-- -----------------------------------------------------------------------------
ALTER TABLE utt.trees ADD COLUMN gifts_paused boolean NOT NULL DEFAULT false;
GRANT SELECT (gifts_paused) ON utt.trees TO utt_app;

-- -----------------------------------------------------------------------------
-- Gifts: refuse while paused; content and anonymity can never change (§6.4).
-- Only status (moderation), opened_at (after the reveal) and abuse_ref (cleared
-- by the purge) may change.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION utt.gifts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
DECLARE t record;
BEGIN
  -- explicit columns: this runs as the app role, which cannot read owner_key_hash
  SELECT tr.status, tr.reveal_at, tr.gifts_paused INTO t FROM utt.trees tr WHERE tr.id = NEW.tree_id;
  IF TG_OP = 'INSERT' THEN
    IF t.status <> 'active' OR utt.app_now() >= t.reveal_at THEN
      RAISE EXCEPTION 'tree is not accepting gifts' USING ERRCODE = '55000', HINT = 'utt:not_accepting';
    END IF;
    IF t.gifts_paused THEN
      RAISE EXCEPTION 'the owner has paused new gifts' USING ERRCODE = '55000', HINT = 'utt:paused';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tree_id IS DISTINCT FROM OLD.tree_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.message_enc IS DISTINCT FROM OLD.message_enc OR NEW.sender_name_enc IS DISTINCT FROM OLD.sender_name_enc
     OR NEW.is_anonymous IS DISTINCT FROM OLD.is_anonymous OR NEW.category IS DISTINCT FROM OLD.category
     OR NEW.shape IS DISTINCT FROM OLD.shape OR NEW.wrapping_color IS DISTINCT FROM OLD.wrapping_color
     OR NEW.ribbon IS DISTINCT FROM OLD.ribbon OR NEW.pattern IS DISTINCT FROM OLD.pattern
     OR NEW.content_hash IS DISTINCT FROM OLD.content_hash OR NEW.sort_key IS DISTINCT FROM OLD.sort_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.abuse_ref IS NOT NULL AND NEW.abuse_ref IS DISTINCT FROM OLD.abuse_ref) THEN
    RAISE EXCEPTION 'gift content is immutable' USING ERRCODE = '55000', HINT = 'utt:immutable';
  END IF;
  IF NEW.opened_at IS DISTINCT FROM OLD.opened_at AND utt.app_now() < t.reveal_at THEN
    RAISE EXCEPTION 'gift is sealed' USING ERRCODE = '55000', HINT = 'utt:sealed';
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- Owner security events (P3-07): what happened to a tree's ownership, shown to
-- that tree's owner. No IP, no user agent, no secret.
-- -----------------------------------------------------------------------------
CREATE TABLE utt.tree_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tree_id    uuid NOT NULL REFERENCES utt.trees(id) ON DELETE CASCADE,
  event      text NOT NULL CHECK (event IN ('created','recovered','key_replaced','signed_out_everywhere',
                                            'gifts_paused','gifts_resumed','suspended','unsuspended','gift_removed')),
  created_at timestamptz NOT NULL DEFAULT utt.app_now()
);
CREATE INDEX tree_events_tree ON utt.tree_events (tree_id, created_at DESC, id DESC);

CREATE FUNCTION utt.trees_created_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
BEGIN
  INSERT INTO utt.tree_events (tree_id, event) VALUES (NEW.id, 'created');
  RETURN NULL;
END $$;
CREATE TRIGGER trees_created_event AFTER INSERT ON utt.trees
  FOR EACH ROW EXECUTE FUNCTION utt.trees_created_event();

-- -----------------------------------------------------------------------------
-- Administrators (created only with scripts/admin.js as the database owner).
-- -----------------------------------------------------------------------------
CREATE TABLE utt.admins (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username        text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  password_hash   text NOT NULL CHECK (password_hash ~ '^scrypt\$' AND char_length(password_hash) <= 300),
  totp_secret_enc bytea NOT NULL CHECK (octet_length(totp_secret_enc) BETWEEN 30 AND 200),
  totp_last_step  bigint NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  disabled_at     timestamptz,
  last_login_at   timestamptz
);

CREATE TABLE utt.admin_sessions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id         uuid NOT NULL REFERENCES utt.admins(id) ON DELETE CASCADE,
  token_hash       bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at       timestamptz NOT NULL,
  expires_at       timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  revoked_at       timestamptz,
  CONSTRAINT admin_sessions_max_8h CHECK (expires_at <= created_at + interval '8 hours')
);
CREATE INDEX admin_sessions_admin ON utt.admin_sessions (admin_id);

-- Append-only: no role is granted UPDATE or DELETE, and this trigger refuses
-- them (and TRUNCATE) even for the table owner. Only purge_expired() may delete,
-- on the retention date, by setting a transaction-local flag.
CREATE TABLE utt.admin_audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id       uuid REFERENCES utt.admins(id),
  admin_username text NOT NULL,
  action         text NOT NULL CHECK (action IN ('admin_created','admin_disabled','login','login_failed','logout',
                                                 'view_reported_gift','tree_suspended','tree_unsuspended','tree_deleted',
                                                 'tree_reports_dismissed','gift_removed','gift_restored','gift_report_dismissed')),
  target_type    text CHECK (target_type IN ('tree','gift','gift_report','admin')),
  target_id      uuid,
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb
                 CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 2000),
  created_at     timestamptz NOT NULL DEFAULT utt.app_now()
);
CREATE INDEX admin_audit_recent ON utt.admin_audit_log (created_at DESC, id DESC);

CREATE FUNCTION utt.audit_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('utt.purging', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'the admin audit log is append-only' USING ERRCODE = '42501', HINT = 'utt:append_only';
END $$;
CREATE TRIGGER admin_audit_append_only BEFORE UPDATE OR DELETE ON utt.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION utt.audit_append_only();
CREATE TRIGGER admin_audit_no_truncate BEFORE TRUNCATE ON utt.admin_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION utt.audit_append_only();

-- -----------------------------------------------------------------------------
-- Reports
-- -----------------------------------------------------------------------------
CREATE TABLE utt.tree_reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tree_id      uuid NOT NULL REFERENCES utt.trees(id) ON DELETE CASCADE,
  reason       text NOT NULL CHECK (reason IN ('harassment','hate','sexual','threat','spam','self_harm','other')),
  note         text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  reporter_ref bytea CHECK (reporter_ref IS NULL OR octet_length(reporter_ref) = 32),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','actioned','dismissed')),
  created_at   timestamptz NOT NULL DEFAULT utt.app_now(),
  resolved_at  timestamptz,
  resolved_by  uuid REFERENCES utt.admins(id)
);
-- one open report per tree per reporter network: repeats change nothing
CREATE UNIQUE INDEX tree_reports_one_open ON utt.tree_reports (tree_id, reporter_ref)
  WHERE status = 'open' AND reporter_ref IS NOT NULL;
CREATE INDEX tree_reports_queue ON utt.tree_reports (status, created_at);

CREATE TABLE utt.gift_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id     uuid NOT NULL REFERENCES utt.gifts(id) ON DELETE CASCADE,
  tree_id     uuid NOT NULL REFERENCES utt.trees(id) ON DELETE CASCADE,
  reason      text NOT NULL CHECK (reason IN ('harassment','hate','sexual','threat','spam','self_harm','other')),
  note        text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','actioned','dismissed')),
  created_at  timestamptz NOT NULL DEFAULT utt.app_now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES utt.admins(id)
);
CREATE UNIQUE INDEX gift_reports_one_open ON utt.gift_reports (gift_id) WHERE status = 'open';
CREATE INDEX gift_reports_queue ON utt.gift_reports (status, created_at);

-- -----------------------------------------------------------------------------
-- Proof-of-work replay protection (D9)
-- -----------------------------------------------------------------------------
CREATE TABLE utt.used_challenges (
  challenge_id text PRIMARY KEY CHECK (char_length(challenge_id) BETWEEN 8 AND 64),
  expires_at   timestamptz NOT NULL
);

-- =============================================================================
-- Functions: owners
-- =============================================================================
-- Security events of the session's tree, newest first.
CREATE FUNCTION utt.owner_events(p_token_hash bytea, p_limit integer)
RETURNS TABLE (event text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT e.event, e.created_at FROM utt.tree_events e
  WHERE e.tree_id = utt.session_tree(p_token_hash)
  ORDER BY e.created_at DESC, e.id DESC
  LIMIT least(greatest(p_limit, 1), 50)
$$;

CREATE FUNCTION utt.owner_set_gifts_paused(p_token_hash bytea, p_paused boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL OR p_paused IS NULL THEN
    RETURN false;
  END IF;
  UPDATE utt.trees SET gifts_paused = p_paused WHERE id = v_tree AND gifts_paused IS DISTINCT FROM p_paused;
  IF FOUND THEN
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, CASE WHEN p_paused THEN 'gifts_paused' ELSE 'gifts_resumed' END);
  END IF;
  RETURN true;
END $$;

-- Ends every session of the caller's tree, the caller's own included.
-- Returns the number of sessions ended, or NULL when the caller is not an owner.
CREATE FUNCTION utt.owner_sign_out_everywhere(p_token_hash bytea) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash); n integer;
BEGIN
  IF v_tree IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE utt.owner_sessions SET revoked_at = utt.app_now() WHERE tree_id = v_tree AND revoked_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'signed_out_everywhere');
  RETURN n;
END $$;

-- Replaces the recovery key (P3-08). Once the owner has confirmed saving the
-- current key, the caller must also present it, so a borrowed or stolen
-- browser session cannot lock the real owner out.
-- Returns 'ok', 'not_owner' or 'wrong_key'.
CREATE FUNCTION utt.owner_replace_key(p_token_hash bytea, p_new_key_hash bytea, p_current_key_hash bytea) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash); t record;
BEGIN
  IF v_tree IS NULL THEN
    RETURN 'not_owner';
  END IF;
  SELECT tr.key_confirmed_at, tr.owner_key_hash INTO t FROM utt.trees tr WHERE tr.id = v_tree FOR UPDATE;
  IF t.key_confirmed_at IS NOT NULL AND (p_current_key_hash IS NULL OR p_current_key_hash <> t.owner_key_hash) THEN
    RETURN 'wrong_key';
  END IF;
  UPDATE utt.trees SET owner_key_hash = p_new_key_hash, key_confirmed_at = NULL WHERE id = v_tree;
  UPDATE utt.owner_sessions SET revoked_at = utt.app_now()
    WHERE tree_id = v_tree AND token_hash <> p_token_hash AND revoked_at IS NULL;
  INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'key_replaced');
  RETURN 'ok';
END $$;

-- Recovery now records a security event the owner can see (P3-07).
CREATE OR REPLACE FUNCTION utt.owner_recover(p_key_hash bytea, p_token_hash bytea, p_expires_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid;
BEGIN
  SELECT id INTO v_tree FROM utt.trees WHERE owner_key_hash = p_key_hash;
  IF v_tree IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES (v_tree, p_token_hash, p_expires_at);
  INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'recovered');
  RETURN v_tree;
END $$;

-- The owner reports one of their own gifts after the reveal (UI in Phase 4).
CREATE FUNCTION utt.owner_report_gift(p_token_hash bytea, p_gift_id uuid, p_reason text, p_note text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM utt.trees t WHERE t.id = v_tree AND utt.app_now() >= t.reveal_at) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM utt.gifts g WHERE g.id = p_gift_id AND g.tree_id = v_tree AND g.status <> 'removed_by_admin') THEN
    RETURN false;
  END IF;
  INSERT INTO utt.gift_reports (gift_id, tree_id, reason, note) VALUES (p_gift_id, v_tree, p_reason, p_note)
    ON CONFLICT (gift_id) WHERE status = 'open' DO NOTHING;
  RETURN true;
END $$;

-- =============================================================================
-- Functions: visitors
-- =============================================================================
-- Anyone may report an active tree. A repeat from the same network while a
-- report is open changes nothing (and is answered the same way).
CREATE FUNCTION utt.report_tree(p_slug text, p_reason text, p_note text, p_reporter_ref bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid;
BEGIN
  SELECT t.id INTO v_tree FROM utt.trees t WHERE t.slug = p_slug AND t.status = 'active';
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO utt.tree_reports (tree_id, reason, note, reporter_ref) VALUES (v_tree, p_reason, p_note, p_reporter_ref)
    ON CONFLICT (tree_id, reporter_ref) WHERE status = 'open' AND reporter_ref IS NOT NULL DO NOTHING;
  RETURN true;
END $$;

-- Single-use proof-of-work challenges: true the first time, false on replay.
CREATE FUNCTION utt.use_challenge(p_id text, p_expires_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
BEGIN
  IF p_expires_at <= utt.app_now() THEN
    RETURN false;
  END IF;
  INSERT INTO utt.used_challenges (challenge_id, expires_at) VALUES (p_id, p_expires_at) ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;

-- Rate limits in one round trip. For each key: count this request (increment)
-- or only read the current window (peek). The app compares hits with its soft
-- and hard limits.
CREATE FUNCTION utt.apply_rate_limits(p_keys text[], p_windows integer[], p_increment boolean[])
RETURNS TABLE (limit_key text, hits integer, reset_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE
  n integer := coalesce(array_length(p_keys, 1), 0);
  i integer;
  w timestamptz;
  c integer;
BEGIN
  IF n <> coalesce(array_length(p_windows, 1), 0) OR n <> coalesce(array_length(p_increment, 1), 0) OR n > 20 THEN
    RAISE EXCEPTION 'bad rate limit arguments' USING ERRCODE = '22023';
  END IF;
  FOR i IN 1 .. n LOOP
    IF p_windows[i] IS NULL OR p_windows[i] < 1 OR p_windows[i] > 604800 OR char_length(p_keys[i]) > 200 THEN
      RAISE EXCEPTION 'bad rate limit arguments' USING ERRCODE = '22023';
    END IF;
    w := to_timestamp(floor(extract(epoch FROM utt.app_now()) / p_windows[i]) * p_windows[i]);
    IF p_increment[i] THEN
      INSERT INTO utt.rate_limits AS r (key, window_start, count) VALUES (p_keys[i], w, 1)
      ON CONFLICT ON CONSTRAINT rate_limits_pkey DO UPDATE SET count = r.count + 1
      RETURNING r.count INTO c;
    ELSE
      SELECT r.count INTO c FROM utt.rate_limits r WHERE r.key = p_keys[i] AND r.window_start = w;
      c := coalesce(c, 0);
    END IF;
    limit_key := p_keys[i];
    hits := c;
    reset_at := w + make_interval(secs => p_windows[i]);
    RETURN NEXT;
  END LOOP;
END $$;

-- =============================================================================
-- Functions: administrators. Every call re-checks the admin session in the
-- database; the browser's view of who is an admin is never trusted.
-- =============================================================================
-- Internal (not granted): valid admin session -> admin. Touches activity.
CREATE FUNCTION utt.admin_check(p_token_hash bytea)
RETURNS TABLE (admin_id uuid, username text)
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
DECLARE r record; v_now timestamptz := utt.app_now();
BEGIN
  SELECT s.id AS sid, a.id AS aid, a.username AS uname INTO r
  FROM utt.admin_sessions s JOIN utt.admins a ON a.id = s.admin_id
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > v_now
    AND s.last_activity_at > v_now - interval '30 minutes'
    AND a.disabled_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE utt.admin_sessions SET last_activity_at = v_now WHERE id = r.sid;
  RETURN QUERY SELECT r.aid, r.uname;
END $$;

-- Internal (not granted): one audit row.
CREATE FUNCTION utt.admin_audit(p_admin uuid, p_username text, p_action text, p_target_type text, p_target uuid, p_detail jsonb)
RETURNS void
LANGUAGE sql SET search_path = pg_catalog, utt AS $$
  INSERT INTO utt.admin_audit_log (admin_id, admin_username, action, target_type, target_id, detail)
  VALUES (p_admin, p_username, p_action, p_target_type, p_target, coalesce(p_detail, '{}'::jsonb));
$$;

CREATE FUNCTION utt.admin_session(p_token_hash bytea)
RETURNS TABLE (admin_id uuid, username text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT c.admin_id, c.username FROM utt.admin_check(p_token_hash) c
$$;

-- Login step 1: the stored verifier for a username (the app verifies the
-- scrypt hash and the TOTP code; nothing is returned for unknown names).
CREATE FUNCTION utt.admin_login_material(p_username text)
RETURNS TABLE (admin_id uuid, password_hash text, totp_secret_enc bytea, totp_last_step bigint, disabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT a.id, a.password_hash, a.totp_secret_enc, a.totp_last_step, a.disabled_at IS NOT NULL
  FROM utt.admins a WHERE a.username = p_username
$$;

-- Login step 2: after the password and code checked out. The TOTP time step
-- must be newer than the last one used (no code replay). Other sessions of
-- this admin end; the new session lasts at most 8 hours.
CREATE FUNCTION utt.admin_start_session(p_admin_id uuid, p_token_hash bytea, p_totp_step bigint, p_expires_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_now timestamptz := utt.app_now(); v_name text;
BEGIN
  UPDATE utt.admins SET totp_last_step = p_totp_step, last_login_at = v_now
    WHERE id = p_admin_id AND disabled_at IS NULL AND totp_last_step < p_totp_step
    RETURNING username INTO v_name;
  IF v_name IS NULL THEN
    RETURN false;
  END IF;
  UPDATE utt.admin_sessions SET revoked_at = v_now WHERE admin_id = p_admin_id AND revoked_at IS NULL;
  INSERT INTO utt.admin_sessions (admin_id, token_hash, created_at, expires_at, last_activity_at)
    VALUES (p_admin_id, p_token_hash, v_now, least(p_expires_at, v_now + interval '8 hours'), v_now);
  PERFORM utt.admin_audit(p_admin_id, v_name, 'login', 'admin', p_admin_id, '{}'::jsonb);
  RETURN true;
END $$;

-- A failed login for an existing admin (unknown names are never stored: people
-- sometimes type a password into the username field).
CREATE FUNCTION utt.admin_log_failure(p_admin_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_name text;
BEGIN
  SELECT a.username INTO v_name FROM utt.admins a WHERE a.id = p_admin_id;
  IF v_name IS NOT NULL THEN
    PERFORM utt.admin_audit(p_admin_id, v_name, 'login_failed', 'admin', p_admin_id, '{}'::jsonb);
  END IF;
END $$;

CREATE FUNCTION utt.admin_sign_out(p_token_hash bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE r record;
BEGIN
  SELECT s.id, a.id AS aid, a.username INTO r FROM utt.admin_sessions s JOIN utt.admins a ON a.id = s.admin_id
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE utt.admin_sessions SET revoked_at = utt.app_now() WHERE id = r.id;
  PERFORM utt.admin_audit(r.aid, r.username, 'logout', 'admin', r.aid, '{}'::jsonb);
  RETURN true;
END $$;

-- The moderation queue: open reports only. No message text here.
CREATE FUNCTION utt.admin_queue(p_token_hash bytea)
RETURNS TABLE (kind text, ref text, title text, reasons text, open_count integer, oldest_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'tree'::text, t.slug, t.display_name, string_agg(DISTINCT r.reason, ', '), count(*)::int, min(r.created_at)
      FROM utt.tree_reports r JOIN utt.trees t ON t.id = r.tree_id
     WHERE r.status = 'open'
     GROUP BY t.id, t.slug, t.display_name
    UNION ALL
    SELECT 'gift'::text, r.id::text, t.display_name, r.reason, 1, r.created_at
      FROM utt.gift_reports r JOIN utt.trees t ON t.id = r.tree_id
     WHERE r.status = 'open'
    ORDER BY 6
    LIMIT 200;
END $$;

-- A tree's public fields, status and open reports (public information only).
CREATE FUNCTION utt.admin_tree_detail(p_token_hash bytea, p_slug text)
RETURNS TABLE (slug text, display_name text, greeting text, status text, gifts_paused boolean, gift_count integer,
               created_at timestamptz, reveal_at timestamptz, open_reports jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT t.slug, t.display_name, t.greeting, t.status, t.gifts_paused,
           (SELECT count(*)::int FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok'),
           t.created_at, t.reveal_at,
           coalesce((SELECT jsonb_agg(jsonb_build_object('reason', r.reason, 'note', r.note, 'at', r.created_at) ORDER BY r.created_at)
                       FROM utt.tree_reports r WHERE r.tree_id = t.id AND r.status = 'open'), '[]'::jsonb)
      FROM utt.trees t WHERE t.slug = p_slug;
END $$;

-- Suspend / unsuspend / dismiss reports / delete. Every action is audited in
-- the same transaction. Delete needs the slug typed again as confirmation.
-- Returns the new state ('suspended','active','dismissed','deleted') or NULL.
CREATE FUNCTION utt.admin_tree_action(p_token_hash bytea, p_slug text, p_action text, p_confirm text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE a record; v_tree uuid; v_status text; v_gifts integer; v_now timestamptz := utt.app_now();
BEGIN
  SELECT c.admin_id, c.username INTO a FROM utt.admin_check(p_token_hash) c;
  IF a.admin_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT t.id, t.status INTO v_tree, v_status FROM utt.trees t WHERE t.slug = p_slug FOR UPDATE;
  IF v_tree IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_action = 'suspend' THEN
    UPDATE utt.trees SET status = 'suspended' WHERE id = v_tree;
    UPDATE utt.tree_reports SET status = 'actioned', resolved_at = v_now, resolved_by = a.admin_id
      WHERE tree_id = v_tree AND status = 'open';
    -- owner sessions stay valid: the owner can still see the notice and delete the tree
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'suspended');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_suspended', 'tree', v_tree, jsonb_build_object('slug', p_slug, 'was', v_status));
    RETURN 'suspended';
  ELSIF p_action = 'unsuspend' THEN
    UPDATE utt.trees SET status = 'active' WHERE id = v_tree;
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'unsuspended');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_unsuspended', 'tree', v_tree, jsonb_build_object('slug', p_slug, 'was', v_status));
    RETURN 'active';
  ELSIF p_action = 'dismiss' THEN
    UPDATE utt.tree_reports SET status = 'dismissed', resolved_at = v_now, resolved_by = a.admin_id
      WHERE tree_id = v_tree AND status = 'open';
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_reports_dismissed', 'tree', v_tree, jsonb_build_object('slug', p_slug));
    RETURN 'dismissed';
  ELSIF p_action = 'delete' THEN
    IF p_confirm IS DISTINCT FROM p_slug THEN
      RETURN NULL;
    END IF;
    SELECT count(*)::int INTO v_gifts FROM utt.gifts g WHERE g.tree_id = v_tree;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_deleted', 'tree', v_tree, jsonb_build_object('slug', p_slug, 'gifts', v_gifts));
    DELETE FROM utt.trees WHERE id = v_tree;
    RETURN 'deleted';
  END IF;
  RETURN NULL;
END $$;

-- Read one reported gift, only while its report is open. Audited.
CREATE FUNCTION utt.admin_reported_gift(p_token_hash bytea, p_report_id uuid)
RETURNS TABLE (gift_id uuid, tree_id uuid, tree_slug text, message_enc bytea, sender_name_enc bytea, is_anonymous boolean,
               category text, gift_status text, reason text, note text, reported_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
DECLARE a record; r record;
BEGIN
  SELECT c.admin_id, c.username INTO a FROM utt.admin_check(p_token_hash) c;
  IF a.admin_id IS NULL THEN
    RETURN;
  END IF;
  SELECT g.id AS gid, g.tree_id AS tid, t.slug AS tslug, g.message_enc AS m, g.sender_name_enc AS s, g.is_anonymous AS anon,
         g.category AS cat, g.status AS gstatus, rp.reason AS reason, rp.note AS note, rp.created_at AS at
    INTO r
    FROM utt.gift_reports rp JOIN utt.gifts g ON g.id = rp.gift_id JOIN utt.trees t ON t.id = g.tree_id
   WHERE rp.id = p_report_id AND rp.status = 'open';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM utt.admin_audit(a.admin_id, a.username, 'view_reported_gift', 'gift_report', p_report_id, jsonb_build_object('gift', r.gid));
  RETURN QUERY SELECT r.gid, r.tid, r.tslug, r.m, CASE WHEN r.anon THEN NULL ELSE r.s END, r.anon, r.cat, r.gstatus, r.reason, r.note, r.at;
END $$;

-- Remove or restore the reported gift, or dismiss the report. Audited.
-- Returns the gift's new status, 'dismissed', or NULL when not allowed.
CREATE FUNCTION utt.admin_gift_action(p_token_hash bytea, p_report_id uuid, p_action text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE a record; v_gift uuid; v_tree uuid; v_status text; v_report_status text; v_now timestamptz := utt.app_now();
BEGIN
  SELECT c.admin_id, c.username INTO a FROM utt.admin_check(p_token_hash) c;
  IF a.admin_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT rp.gift_id, rp.tree_id, g.status, rp.status INTO v_gift, v_tree, v_status, v_report_status
    FROM utt.gift_reports rp JOIN utt.gifts g ON g.id = rp.gift_id WHERE rp.id = p_report_id FOR UPDATE OF g;
  IF v_gift IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_action = 'remove' AND v_status <> 'removed_by_admin' THEN
    UPDATE utt.gifts SET status = 'removed_by_admin' WHERE id = v_gift;
    UPDATE utt.gift_reports SET status = 'actioned', resolved_at = v_now, resolved_by = a.admin_id
      WHERE gift_id = v_gift AND status = 'open';
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'gift_removed');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'gift_removed', 'gift', v_gift, jsonb_build_object('report', p_report_id, 'was', v_status));
    RETURN 'removed_by_admin';
  ELSIF p_action = 'restore' AND v_status = 'removed_by_admin' THEN
    UPDATE utt.gifts SET status = 'ok' WHERE id = v_gift;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'gift_restored', 'gift', v_gift, jsonb_build_object('report', p_report_id));
    RETURN 'ok';
  ELSIF p_action = 'dismiss' AND v_report_status = 'open' THEN
    UPDATE utt.gift_reports SET status = 'dismissed', resolved_at = v_now, resolved_by = a.admin_id WHERE id = p_report_id;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'gift_report_dismissed', 'gift_report', p_report_id, jsonb_build_object('gift', v_gift));
    RETURN 'dismissed';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION utt.admin_audit_recent(p_token_hash bytea, p_limit integer)
RETURNS TABLE (id bigint, admin_username text, action text, target_type text, target_id uuid, detail jsonb, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT l.id, l.admin_username, l.action, l.target_type, l.target_id, l.detail, l.created_at
    FROM utt.admin_audit_log l ORDER BY l.created_at DESC, l.id DESC LIMIT least(greatest(p_limit, 1), 500);
END $$;

-- CLI only (database owner; never granted to the app role).
CREATE FUNCTION utt.admin_cli_create(p_id uuid, p_username text, p_password_hash text, p_totp_secret_enc bytea) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
BEGIN
  INSERT INTO utt.admins (id, username, password_hash, totp_secret_enc) VALUES (p_id, p_username, p_password_hash, p_totp_secret_enc);
  PERFORM utt.admin_audit(p_id, p_username, 'admin_created', 'admin', p_id, '{"via":"cli"}'::jsonb);
END $$;

CREATE FUNCTION utt.admin_cli_disable(p_username text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE utt.admins SET disabled_at = coalesce(disabled_at, utt.app_now()) WHERE username = p_username RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE utt.admin_sessions SET revoked_at = utt.app_now() WHERE admin_id = v_id AND revoked_at IS NULL;
  PERFORM utt.admin_audit(v_id, p_username, 'admin_disabled', 'admin', v_id, '{"via":"cli"}'::jsonb);
  RETURN true;
END $$;

-- =============================================================================
-- Retention (decision D8, Privacy Policy). Run daily by /cron/purge.
-- =============================================================================
CREATE FUNCTION utt.purge_expired() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_now timestamptz := utt.app_now(); out jsonb := '{}'::jsonb; n integer;
BEGIN
  DELETE FROM utt.owner_sessions WHERE expires_at <= v_now OR revoked_at <= v_now - interval '1 day';
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('owner_sessions', n);
  DELETE FROM utt.admin_sessions
   WHERE expires_at <= v_now OR revoked_at IS NOT NULL OR last_activity_at <= v_now - interval '30 minutes';
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('admin_sessions', n);
  DELETE FROM utt.rate_limits WHERE window_start <= v_now - interval '48 hours';
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('rate_limits', n);
  DELETE FROM utt.used_challenges WHERE expires_at <= v_now;
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('used_challenges', n);
  UPDATE utt.gifts SET abuse_ref = NULL WHERE abuse_ref IS NOT NULL AND created_at <= v_now - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('gift_fingerprints_cleared', n);
  UPDATE utt.tree_reports SET reporter_ref = NULL WHERE reporter_ref IS NOT NULL AND created_at <= v_now - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('reporter_fingerprints_cleared', n);
  -- trees, gifts, sessions, reports and events (cascade) on their deletion date
  DELETE FROM utt.trees WHERE delete_after <= v_now;
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('trees', n);
  IF v_now >= '2027-03-31 00:00:00+00' THEN
    PERFORM set_config('utt.purging', 'on', true);
    DELETE FROM utt.admin_audit_log;
    GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('admin_audit_log', n);
    PERFORM set_config('utt.purging', 'off', true);
  END IF;
  RETURN out;
END $$;

-- =============================================================================
-- Privileges
-- =============================================================================
-- New functions are executable by PUBLIC by default: take that away again.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM PUBLIC;

-- Replaced by owner_replace_key and apply_rate_limits.
REVOKE EXECUTE ON FUNCTION utt.owner_rotate_key(bytea, bytea) FROM utt_app;
REVOKE EXECUTE ON FUNCTION utt.consume_rate_limit(text, integer, integer) FROM utt_app;
REVOKE EXECUTE ON FUNCTION utt.consume_rate_limits(text[], integer[], integer[]) FROM utt_app;

GRANT EXECUTE ON FUNCTION utt.owner_events(bytea, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_set_gifts_paused(bytea, boolean) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_sign_out_everywhere(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_replace_key(bytea, bytea, bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_report_gift(bytea, uuid, text, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.report_tree(text, text, text, bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.use_challenge(text, timestamptz) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.apply_rate_limits(text[], integer[], boolean[]) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_session(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_login_material(text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_start_session(uuid, bytea, bigint, timestamptz) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_log_failure(uuid) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_sign_out(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_queue(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_tree_detail(bytea, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_tree_action(bytea, text, text, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_reported_gift(bytea, uuid) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_gift_action(bytea, uuid, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_audit_recent(bytea, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.purge_expired() TO utt_app;
-- Not granted (internal or CLI-only): admin_check, admin_audit, admin_cli_create,
-- admin_cli_disable, trees_created_event, audit_append_only.
-- No table privileges at all on the new tables: functions are the only door.

ALTER TABLE utt.tree_events     ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.admins          ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.admin_sessions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.admin_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.tree_reports    ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.gift_reports    ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.used_challenges ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA utt FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA utt FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM %I', r);
    END IF;
  END LOOP;
END $$;
