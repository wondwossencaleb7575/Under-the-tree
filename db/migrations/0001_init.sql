-- =============================================================================
-- Under the Tree: migration 0001 (initial schema)
-- Built from docs/phase-1/schema-draft.sql (proven in Phase 1).
-- Run by scripts/migrate.js as the migration owner, inside one transaction.
--
-- Access model:
--   * private schema "utt", never exposed through the Supabase Data API;
--   * application role utt_app has column-level privileges only;
--   * secrets and sealed content leave the database only through
--     SECURITY DEFINER functions with a pinned search_path;
--   * reveal time, gift window, anonymity and idempotency are enforced here.
-- =============================================================================

CREATE SCHEMA utt;
COMMENT ON SCHEMA utt IS 'Under the Tree. Private: never add to the Supabase exposed schemas.';
REVOKE ALL ON SCHEMA utt FROM PUBLIC;
-- Note: per-schema default privileges cannot remove PostgreSQL's global
-- EXECUTE-to-PUBLIC default for functions, so it is revoked explicitly below.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'utt_app') THEN
    -- LOGIN and its password are set outside migrations (see docs/DEPLOYMENT.md).
    CREATE ROLE utt_app NOLOGIN;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Clock. Production: now(). Only throwaway test databases replace this.
-- scripts/check-prod-db.js asserts this exact definition before every launch.
-- -----------------------------------------------------------------------------
CREATE FUNCTION utt.app_now() RETURNS timestamptz
  LANGUAGE sql STABLE AS $$ SELECT now() $$;

-- -----------------------------------------------------------------------------
-- Timezone allowlist (IANA region zones + UTC). PostgreSQL also accepts POSIX
-- strings such as 'XXX-20' (finding UTT-002), so the trigger checks this list.
-- -----------------------------------------------------------------------------
CREATE TABLE utt.allowed_timezones (name text PRIMARY KEY);
INSERT INTO utt.allowed_timezones (name)
  SELECT name FROM pg_timezone_names
  WHERE name ~ '^(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)/[A-Za-z0-9_+/-]+$'
  UNION SELECT 'UTC';

-- -----------------------------------------------------------------------------
-- Trees
-- -----------------------------------------------------------------------------
CREATE TABLE utt.trees (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug             text NOT NULL UNIQUE CHECK (slug ~ '^[0-9abcdefghjkmnpqrstvwxyz]{12}$'),
  display_name     text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  greeting         text CHECK (greeting IS NULL OR char_length(greeting) BETWEEN 1 AND 160),
  theme            text NOT NULL CHECK (theme IN ('classic','snowy','fantasy','minimal')),
  background       text NOT NULL CHECK (background IN ('forest','cozy_room','village','night_sky')),
  lights           text NOT NULL DEFAULT 'warm'    CHECK (lights IN ('warm','multicolor','twinkle','off')),
  ornaments        text NOT NULL DEFAULT 'classic' CHECK (ornaments IN ('classic','gold','frosted','none')),
  topper           text NOT NULL DEFAULT 'star'    CHECK (topper IN ('star','angel','snowflake','bow')),
  snow             text NOT NULL DEFAULT 'gentle'  CHECK (snow IN ('none','gentle','flurry')),
  gift_decor       text NOT NULL DEFAULT 'ribbons' CHECK (gift_decor IN ('ribbons','sparkles','plain')),
  owner_key_hash   bytea NOT NULL UNIQUE CHECK (octet_length(owner_key_hash) = 32),
  key_confirmed_at timestamptz,
  owner_timezone   text NOT NULL,
  reveal_at        timestamptz NOT NULL
                   CHECK (reveal_at BETWEEN '2026-12-24 10:00:00+00' AND '2026-12-25 12:00:00+00'),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  delete_after     timestamptz NOT NULL DEFAULT '2027-03-31 00:00:00+00'
);

-- -----------------------------------------------------------------------------
-- Gifts (message and sender name are AES-256-GCM envelopes made by the app)
-- -----------------------------------------------------------------------------
CREATE TABLE utt.gifts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tree_id         uuid NOT NULL REFERENCES utt.trees(id) ON DELETE CASCADE,
  idempotency_key uuid NOT NULL,
  message_enc     bytea NOT NULL CHECK (octet_length(message_enc) BETWEEN 30 AND 4200),
  sender_name_enc bytea CHECK (sender_name_enc IS NULL OR octet_length(sender_name_enc) <= 400),
  is_anonymous    boolean NOT NULL,
  category        text NOT NULL CHECK (category IN ('appreciation','memory','wish','thank_you','blessing','just_because')),
  shape           text NOT NULL CHECK (shape IN ('square','rectangle','tall','round')),
  wrapping_color  text NOT NULL CHECK (wrapping_color IN ('red','green','gold','silver','blue','purple','white','pink')),
  ribbon          text NOT NULL CHECK (ribbon IN ('classic_bow','satin','curly','star_bow')),
  pattern         text NOT NULL DEFAULT 'none' CHECK (pattern IN ('none','stripes','dots','snowflakes','stars')),
  status          text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','hidden_by_owner','removed_by_admin')),
  opened_at       timestamptz,
  content_hash    bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  abuse_ref       bytea CHECK (abuse_ref IS NULL OR octet_length(abuse_ref) = 32),
  sort_key        integer NOT NULL DEFAULT floor(random() * 2147483647)::integer,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gifts_anonymity CHECK (is_anonymous = (sender_name_enc IS NULL)),
  CONSTRAINT gifts_idempotency UNIQUE (tree_id, idempotency_key)
);
CREATE INDEX gifts_render    ON utt.gifts (tree_id, sort_key) WHERE status = 'ok';
CREATE INDEX gifts_dedup     ON utt.gifts (tree_id, content_hash, created_at);
CREATE INDEX gifts_abuse_ref ON utt.gifts (abuse_ref, created_at) WHERE abuse_ref IS NOT NULL;

-- -----------------------------------------------------------------------------
-- Owner sessions (only SHA-256 of the cookie token; no IP, no user agent)
-- -----------------------------------------------------------------------------
CREATE TABLE utt.owner_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tree_id      uuid NOT NULL REFERENCES utt.trees(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz
);
CREATE INDEX owner_sessions_tree ON utt.owner_sessions (tree_id);

-- -----------------------------------------------------------------------------
-- Rate limiting (fixed windows shared by every serverless instance)
-- -----------------------------------------------------------------------------
CREATE TABLE utt.rate_limits (
  key          text NOT NULL CHECK (char_length(key) <= 200),
  window_start timestamptz NOT NULL,
  count        integer NOT NULL,
  PRIMARY KEY (key, window_start)
);

-- =============================================================================
-- Triggers
-- =============================================================================
CREATE FUNCTION utt.trees_set_reveal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.reveal_at  := OLD.reveal_at;            -- never writable directly
    NEW.updated_at := utt.app_now();
    IF NEW.owner_timezone IS NOT DISTINCT FROM OLD.owner_timezone THEN
      RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM utt.gifts g WHERE g.tree_id = NEW.id) OR utt.app_now() >= OLD.reveal_at THEN
      RAISE EXCEPTION 'timezone is locked' USING ERRCODE = '55000', HINT = 'utt:timezone_locked';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM utt.allowed_timezones z WHERE z.name = NEW.owner_timezone) THEN
    RAISE EXCEPTION 'invalid timezone' USING ERRCODE = '22023', HINT = 'utt:invalid_timezone';
  END IF;
  NEW.reveal_at := make_timestamptz(2026, 12, 25, 0, 0, 0, NEW.owner_timezone);
  RETURN NEW;
END $$;
CREATE TRIGGER trees_set_reveal BEFORE INSERT OR UPDATE ON utt.trees
  FOR EACH ROW EXECUTE FUNCTION utt.trees_set_reveal();

CREATE FUNCTION utt.gifts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
DECLARE t record;
BEGIN
  -- explicit columns: this runs as the app role, which cannot read owner_key_hash
  SELECT tr.status, tr.reveal_at INTO t FROM utt.trees tr WHERE tr.id = NEW.tree_id;
  IF TG_OP = 'INSERT' THEN
    IF t.status <> 'active' OR utt.app_now() >= t.reveal_at THEN
      RAISE EXCEPTION 'tree is not accepting gifts' USING ERRCODE = '55000', HINT = 'utt:not_accepting';
    END IF;
  ELSIF NEW.opened_at IS DISTINCT FROM OLD.opened_at AND utt.app_now() < t.reveal_at THEN
    RAISE EXCEPTION 'gift is sealed' USING ERRCODE = '55000', HINT = 'utt:sealed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gifts_guard BEFORE INSERT OR UPDATE ON utt.gifts
  FOR EACH ROW EXECUTE FUNCTION utt.gifts_guard();

-- Sessions never outlive 60 days or the tree's deletion date.
CREATE FUNCTION utt.owner_sessions_cap_expiry() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
DECLARE v_delete_after timestamptz;
BEGIN
  SELECT tr.delete_after INTO v_delete_after FROM utt.trees tr WHERE tr.id = NEW.tree_id;
  NEW.expires_at := least(NEW.expires_at, utt.app_now() + interval '60 days', v_delete_after);
  RETURN NEW;
END $$;
CREATE TRIGGER owner_sessions_cap_expiry BEFORE INSERT ON utt.owner_sessions
  FOR EACH ROW EXECUTE FUNCTION utt.owner_sessions_cap_expiry();

-- =============================================================================
-- Functions (the only doors to secrets and owner actions)
-- =============================================================================

-- Internal: valid session -> tree id. Not granted to the app role.
CREATE FUNCTION utt.session_tree(p_token_hash bytea) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, utt AS $$
  SELECT s.tree_id FROM utt.owner_sessions s
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > utt.app_now()
$$;

CREATE FUNCTION utt.owner_session(p_token_hash bytea)
RETURNS TABLE (session_id uuid, tree_id uuid, slug text, display_name text, key_confirmed boolean, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE r record;
BEGIN
  SELECT s.id AS sid, s.tree_id AS tid, t.slug AS tslug, t.display_name AS tname,
         (t.key_confirmed_at IS NOT NULL) AS kc, s.expires_at AS exp, s.last_seen_at AS seen
    INTO r
  FROM utt.owner_sessions s JOIN utt.trees t ON t.id = s.tree_id
  WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > utt.app_now();
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF r.seen < utt.app_now() - interval '1 hour' THEN
    UPDATE utt.owner_sessions SET last_seen_at = utt.app_now() WHERE id = r.sid;
  END IF;
  RETURN QUERY SELECT r.sid, r.tid, r.tslug, r.tname, r.kc, r.exp;
END $$;

CREATE FUNCTION utt.owner_update_tree(
  p_token_hash bytea, p_display_name text, p_greeting text, p_theme text, p_background text,
  p_lights text, p_ornaments text, p_topper text, p_snow text, p_gift_decor text, p_timezone text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  UPDATE utt.trees SET
    display_name = p_display_name, greeting = p_greeting, theme = p_theme, background = p_background,
    lights = p_lights, ornaments = p_ornaments, topper = p_topper, snow = p_snow,
    gift_decor = p_gift_decor, owner_timezone = p_timezone
  WHERE id = v_tree;
  RETURN true;
END $$;

CREATE FUNCTION utt.owner_confirm_key_saved(p_token_hash bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  UPDATE utt.trees SET key_confirmed_at = coalesce(key_confirmed_at, utt.app_now()) WHERE id = v_tree;
  RETURN true;
END $$;

-- Re-issue the recovery key: the old key stops working and every other
-- session of this tree is signed out (the old key may have leaked).
CREATE FUNCTION utt.owner_rotate_key(p_token_hash bytea, p_new_key_hash bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  UPDATE utt.trees SET owner_key_hash = p_new_key_hash, key_confirmed_at = NULL WHERE id = v_tree;
  UPDATE utt.owner_sessions SET revoked_at = utt.app_now()
    WHERE tree_id = v_tree AND token_hash <> p_token_hash AND revoked_at IS NULL;
  RETURN true;
END $$;

CREATE FUNCTION utt.owner_sign_out(p_token_hash bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
BEGIN
  UPDATE utt.owner_sessions SET revoked_at = utt.app_now()
    WHERE token_hash = p_token_hash AND revoked_at IS NULL;
  RETURN FOUND;
END $$;

-- Hard delete: gifts and sessions go with the tree (ON DELETE CASCADE).
CREATE FUNCTION utt.owner_delete_tree(p_token_hash bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid := utt.session_tree(p_token_hash);
BEGIN
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM utt.trees WHERE id = v_tree;
  RETURN true;
END $$;

-- Recovery: find the tree by the HMAC of its recovery key and start a session,
-- without ever granting the app role SELECT on owner_key_hash.
CREATE FUNCTION utt.owner_recover(p_key_hash bytea, p_token_hash bytea, p_expires_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid;
BEGIN
  SELECT id INTO v_tree FROM utt.trees WHERE owner_key_hash = p_key_hash;
  IF v_tree IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at)
    VALUES (v_tree, p_token_hash, p_expires_at);
  RETURN v_tree;
END $$;

-- The ONLY way sealed content leaves the database (used from Phase 4).
CREATE FUNCTION utt.owner_open_gifts(p_token_hash bytea, p_limit integer, p_offset integer)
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
    AND utt.app_now() >= t.reveal_at
    AND g.status = 'ok'
  ORDER BY g.sort_key, g.id
  LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0)
$$;

CREATE FUNCTION utt.consume_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
RETURNS TABLE (allowed boolean, hits integer, reset_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE
  w timestamptz := to_timestamp(floor(extract(epoch FROM utt.app_now()) / p_window_seconds) * p_window_seconds);
  c integer;
BEGIN
  INSERT INTO utt.rate_limits AS r (key, window_start, count) VALUES (p_key, w, 1)
  ON CONFLICT (key, window_start) DO UPDATE SET count = r.count + 1
  RETURNING r.count INTO c;
  RETURN QUERY SELECT c <= p_limit, c, w + make_interval(secs => p_window_seconds);
END $$;

-- Several limits in one round trip; returns one row per key, in order.
CREATE FUNCTION utt.consume_rate_limits(p_keys text[], p_limits integer[], p_windows integer[])
RETURNS TABLE (key text, allowed boolean, hits integer, reset_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE i integer;
BEGIN
  IF coalesce(array_length(p_keys, 1), 0) <> coalesce(array_length(p_limits, 1), 0)
     OR coalesce(array_length(p_keys, 1), 0) <> coalesce(array_length(p_windows, 1), 0) THEN
    RAISE EXCEPTION 'array length mismatch' USING ERRCODE = '22023';
  END IF;
  FOR i IN 1 .. coalesce(array_length(p_keys, 1), 0) LOOP
    RETURN QUERY SELECT p_keys[i], c.allowed, c.hits, c.reset_at
                 FROM utt.consume_rate_limit(p_keys[i], p_limits[i], p_windows[i]) c;
  END LOOP;
END $$;

-- =============================================================================
-- Privileges: least privilege, by column
-- =============================================================================
-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default: take it away.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM PUBLIC;

GRANT USAGE ON SCHEMA utt TO utt_app;
GRANT SELECT ON utt.allowed_timezones TO utt_app;

GRANT SELECT (id, slug, display_name, greeting, theme, background, lights, ornaments, topper,
              snow, gift_decor, owner_timezone, reveal_at, status, created_at, delete_after)
  ON utt.trees TO utt_app;
GRANT INSERT (slug, display_name, greeting, theme, background, lights, ornaments, topper, snow,
              gift_decor, owner_key_hash, owner_timezone)
  ON utt.trees TO utt_app;
-- No UPDATE or DELETE on trees: owner changes go through owner_* functions.

GRANT SELECT (id, tree_id, shape, wrapping_color, ribbon, pattern, status, sort_key,
              idempotency_key, content_hash, created_at)
  ON utt.gifts TO utt_app;
GRANT INSERT (id, tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous, category,
              shape, wrapping_color, ribbon, pattern, content_hash, abuse_ref)
  ON utt.gifts TO utt_app;
-- No UPDATE or DELETE on gifts.

GRANT INSERT (tree_id, token_hash, expires_at) ON utt.owner_sessions TO utt_app;
-- Sessions are read and revoked only through functions.

GRANT EXECUTE ON FUNCTION utt.app_now() TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_session(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_update_tree(bytea, text, text, text, text, text, text, text, text, text, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_confirm_key_saved(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_rotate_key(bytea, bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_sign_out(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_delete_tree(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_recover(bytea, bytea, timestamptz) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_open_gifts(bytea, integer, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.consume_rate_limit(text, integer, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.consume_rate_limits(text[], integer[], integer[]) TO utt_app;

-- Row-level security: on for every table. The trusted app role gets explicit
-- per-command policies; Supabase's API roles get none (they also have no
-- schema usage). Definer functions run as the table owner.
ALTER TABLE utt.allowed_timezones ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.trees             ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.gifts             ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.owner_sessions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.rate_limits       ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_read   ON utt.allowed_timezones FOR SELECT TO utt_app USING (true);
CREATE POLICY app_read   ON utt.trees             FOR SELECT TO utt_app USING (true);
CREATE POLICY app_insert ON utt.trees             FOR INSERT TO utt_app WITH CHECK (true);
CREATE POLICY app_read   ON utt.gifts             FOR SELECT TO utt_app USING (true);
CREATE POLICY app_insert ON utt.gifts             FOR INSERT TO utt_app WITH CHECK (true);
CREATE POLICY app_insert ON utt.owner_sessions    FOR INSERT TO utt_app WITH CHECK (true);

-- Supabase API roles (exist only on Supabase): make sure they have nothing.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA utt FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA utt FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM %I', r);
    END IF;
  END LOOP;
END $$;
