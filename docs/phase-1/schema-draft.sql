-- =============================================================================
-- Under the Tree: DRAFT database schema (Phase 1 design artefact)
-- -----------------------------------------------------------------------------
-- NOT a production migration. It exists to prove the core design decisions
-- against real PostgreSQL 16 before Phase 2. Phase 2 turns this into
-- versioned migrations (db/migrations/0001_*.sql) with a full SQL test suite.
--
-- Design rules proven here:
--   * every table lives in the private schema "utt" (never "public"), so the
--     Supabase Data API cannot expose it;
--   * the application role (utt_app) has column-level privileges only: it can
--     never SELECT message_enc, sender_name_enc or owner_key_hash;
--   * reveal_at is computed by the database from an allowlisted IANA timezone,
--     cannot be written by the application, and is bounded by a CHECK;
--   * sealed content leaves the database only through SECURITY DEFINER
--     functions that derive the tree from the owner's session token and
--     compare against the database clock.
-- =============================================================================

BEGIN;

CREATE SCHEMA utt;
REVOKE ALL ON SCHEMA utt FROM PUBLIC;

-- Single source of "now" for every time-based rule. Production: now().
-- Test databases replace this function to simulate dates. A deploy check
-- must assert its production definition (see 02-DATABASE-DESIGN.md §6).
CREATE FUNCTION utt.app_now() RETURNS timestamptz
  LANGUAGE sql STABLE AS $$ SELECT now() $$;

-- -----------------------------------------------------------------------------
-- Timezone allowlist (IANA region zones only). PostgreSQL also accepts POSIX
-- strings such as 'XXX-20' or 'UTC+12' (which means UTC-12), so the raw
-- client value must never reach make_timestamptz() unchecked.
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
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           text NOT NULL UNIQUE CHECK (slug ~ '^[0-9abcdefghjkmnpqrstvwxyz]{12}$'),
  display_name   text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  greeting       text CHECK (greeting IS NULL OR char_length(greeting) BETWEEN 1 AND 160),
  theme          text NOT NULL CHECK (theme IN ('classic','snowy','fantasy','minimal')),
  background     text NOT NULL CHECK (background IN ('forest','cozy_room','village','night_sky')),
  lights         text NOT NULL DEFAULT 'warm'    CHECK (lights IN ('warm','multicolor','twinkle','off')),
  ornaments      text NOT NULL DEFAULT 'classic' CHECK (ornaments IN ('classic','gold','frosted','none')),
  topper         text NOT NULL DEFAULT 'star'    CHECK (topper IN ('star','angel','snowflake','bow')),
  snow           text NOT NULL DEFAULT 'gentle'  CHECK (snow IN ('none','gentle','flurry')),
  gift_decor     text NOT NULL DEFAULT 'ribbons' CHECK (gift_decor IN ('ribbons','sparkles','plain')),
  owner_key_hash bytea NOT NULL UNIQUE CHECK (octet_length(owner_key_hash) = 32),
  owner_timezone text NOT NULL,
  reveal_at      timestamptz NOT NULL
                 CHECK (reveal_at BETWEEN '2026-12-24 10:00:00+00' AND '2026-12-25 12:00:00+00'),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  delete_after   timestamptz NOT NULL DEFAULT '2027-03-31 00:00:00+00'
);

-- -----------------------------------------------------------------------------
-- Gifts. Message and sender name are stored encrypted by the application
-- (AES-256-GCM, see 01-ARCHITECTURE.md §6); the database sees only bytes.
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
  abuse_ref       bytea,
  sort_key        integer NOT NULL DEFAULT floor(random() * 2147483647)::integer,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Anonymous gifts can never carry a sender name, whatever the client sends.
  CONSTRAINT gifts_anonymity CHECK (is_anonymous = (sender_name_enc IS NULL)),
  CONSTRAINT gifts_idempotency UNIQUE (tree_id, idempotency_key)
);
CREATE INDEX gifts_render ON utt.gifts (tree_id, sort_key) WHERE status = 'ok';
CREATE INDEX gifts_dedup  ON utt.gifts (tree_id, content_hash, created_at);

-- -----------------------------------------------------------------------------
-- Owner sessions: the browser holds a random token in an HttpOnly cookie; the
-- database holds only SHA-256(token). No IP address or user agent is stored.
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
-- Rate limiting (fixed window, shared by every serverless instance)
-- -----------------------------------------------------------------------------
CREATE TABLE utt.rate_limits (
  key          text NOT NULL CHECK (char_length(key) <= 200),
  window_start timestamptz NOT NULL,
  count        integer NOT NULL,
  PRIMARY KEY (key, window_start)
);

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

-- -----------------------------------------------------------------------------
-- Triggers: the database, not the app, decides the reveal time and the
-- gift window.
-- -----------------------------------------------------------------------------
CREATE FUNCTION utt.trees_set_reveal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.reveal_at  := OLD.reveal_at;            -- never writable directly
    NEW.updated_at := utt.app_now();
    IF NEW.owner_timezone IS NOT DISTINCT FROM OLD.owner_timezone THEN
      RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM utt.gifts WHERE tree_id = NEW.id) OR utt.app_now() >= OLD.reveal_at THEN
      RAISE EXCEPTION 'timezone is locked' USING ERRCODE = '55000';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM utt.allowed_timezones WHERE name = NEW.owner_timezone) THEN
    RAISE EXCEPTION 'invalid timezone' USING ERRCODE = '22023';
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
  -- explicit columns: the trigger runs as the app role, which cannot read owner_key_hash
  SELECT status, reveal_at INTO t FROM utt.trees WHERE id = NEW.tree_id;
  IF TG_OP = 'INSERT' THEN
    IF t.status <> 'active' OR utt.app_now() >= t.reveal_at THEN
      RAISE EXCEPTION 'tree is not accepting gifts' USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.opened_at IS DISTINCT FROM OLD.opened_at AND utt.app_now() < t.reveal_at THEN
    RAISE EXCEPTION 'gift is sealed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gifts_guard BEFORE INSERT OR UPDATE ON utt.gifts
  FOR EACH ROW EXECUTE FUNCTION utt.gifts_guard();

-- -----------------------------------------------------------------------------
-- The ONLY way sealed content leaves the database. The tree is derived from
-- the session token hash (no tree id parameter: IDOR is impossible here),
-- and the reveal is checked against the database clock.
-- -----------------------------------------------------------------------------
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

-- Recovery: look up a tree by the HMAC of its recovery key and start a
-- session, without ever granting the app role SELECT on owner_key_hash.
CREATE FUNCTION utt.owner_recover(p_key_hash bytea, p_token_hash bytea, p_expires_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid;
BEGIN
  SELECT id INTO v_tree FROM utt.trees WHERE owner_key_hash = p_key_hash;
  IF v_tree IS NULL THEN RETURN NULL; END IF;
  INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at)
    VALUES (v_tree, p_token_hash, least(p_expires_at, utt.app_now() + interval '60 days'));
  RETURN v_tree;
END $$;

-- -----------------------------------------------------------------------------
-- Least-privilege application role (column-level grants)
-- -----------------------------------------------------------------------------
CREATE ROLE utt_app NOLOGIN;  -- Phase 2: LOGIN with a generated password, set outside migrations
GRANT USAGE ON SCHEMA utt TO utt_app;
GRANT SELECT ON utt.allowed_timezones TO utt_app;

GRANT SELECT (id, slug, display_name, greeting, theme, background, lights, ornaments, topper,
              snow, gift_decor, owner_timezone, reveal_at, status, created_at, delete_after)
  ON utt.trees TO utt_app;
GRANT INSERT (slug, display_name, greeting, theme, background, lights, ornaments, topper, snow,
              gift_decor, owner_key_hash, owner_timezone)
  ON utt.trees TO utt_app;
GRANT UPDATE (display_name, greeting, theme, background, lights, ornaments, topper, snow,
              gift_decor, owner_timezone)
  ON utt.trees TO utt_app;
GRANT DELETE ON utt.trees TO utt_app;

GRANT SELECT (id, tree_id, shape, wrapping_color, ribbon, pattern, status, sort_key,
              idempotency_key, content_hash, created_at)
  ON utt.gifts TO utt_app;
GRANT INSERT (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous, category,
              shape, wrapping_color, ribbon, pattern, content_hash, abuse_ref)
  ON utt.gifts TO utt_app;

GRANT SELECT (id, tree_id, expires_at, revoked_at), INSERT (tree_id, token_hash, expires_at),
      UPDATE (revoked_at, last_seen_at)
  ON utt.owner_sessions TO utt_app;

REVOKE ALL ON FUNCTION utt.consume_rate_limit(text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION utt.owner_open_gifts(bytea, integer, integer)  FROM PUBLIC;
REVOKE ALL ON FUNCTION utt.owner_recover(bytea, bytea, timestamptz)   FROM PUBLIC;
GRANT EXECUTE ON FUNCTION utt.consume_rate_limit(text, integer, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_open_gifts(bytea, integer, integer)  TO utt_app;
GRANT EXECUTE ON FUNCTION utt.owner_recover(bytea, bytea, timestamptz)   TO utt_app;
GRANT EXECUTE ON FUNCTION utt.app_now() TO utt_app;

-- Defence in depth for Supabase: RLS on, no policies => the API roles see nothing
-- even if the schema were ever exposed by mistake.
ALTER TABLE utt.trees          ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.gifts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.owner_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.rate_limits    ENABLE ROW LEVEL SECURITY;
-- The app role is trusted server code: it gets a permissive policy; Phase 2
-- decides whether to keep RLS on app tables or rely on grants + functions.
CREATE POLICY app_all ON utt.trees          TO utt_app USING (true) WITH CHECK (true);
CREATE POLICY app_all ON utt.gifts          TO utt_app USING (true) WITH CHECK (true);
CREATE POLICY app_all ON utt.owner_sessions TO utt_app USING (true) WITH CHECK (true);

COMMIT;
