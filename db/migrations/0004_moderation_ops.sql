-- =============================================================================
-- Under the Tree: migration 0004 (Phase 5: moderation, admin dashboard and
-- operations). Additive: no row is deleted and no stored value is rewritten.
-- See docs/phase-5/01-PHASE-5-AUDIT-AND-PLAN.md (P5-01 .. P5-11).
--
--   * reports: two new categories, an "under review" state, review and
--     resolution timestamps, a moderation reason and an internal note (P5-03);
--   * a closed report keeps a history page and a removed gift can be restored
--     from it (P5-01); its message is readable only while a report is active;
--   * moderators can pause new gifts to a tree separately from its owner (P5-04);
--   * maintenance mode, enforced by the database for new trees and gifts (P5-05);
--   * aggregate daily counts with no identifiers, and a short list of recent
--     server errors with no request content (P5-02, P5-11);
--   * admin functions for the overview, tree list, report list, activity log.
--
-- Every admin function re-checks the admin session (utt.admin_check) and
-- writes its audit row in the same transaction as the change. No admin
-- function returns message text except utt.admin_reported_gift, which still
-- requires an active report and is audited. Nothing here returns owner keys,
-- sessions or anything that identifies an anonymous sender.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Moderation vocabulary
-- -----------------------------------------------------------------------------
-- What someone can report.
CREATE FUNCTION utt.report_reason_ok(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, utt AS $$
  SELECT p IN ('harassment','hate','sexual','threat','spam','self_harm','personal_info','impersonation','other')
$$;

-- Why a moderator acted: a broken rule, or (for dismissals and reversals) why not.
CREATE FUNCTION utt.mod_reason_ok(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, utt AS $$
  SELECT utt.report_reason_ok(p) OR p IN ('no_violation','resolved','mistake')
$$;

-- -----------------------------------------------------------------------------
-- 2. Reports: categories, states, timestamps, reason and note (P5-03)
--    open (Pending) -> reviewing (Under review) -> actioned / dismissed
-- -----------------------------------------------------------------------------
ALTER TABLE utt.tree_reports DROP CONSTRAINT tree_reports_reason_check;
ALTER TABLE utt.tree_reports ADD CONSTRAINT tree_reports_reason_check CHECK (utt.report_reason_ok(reason));
ALTER TABLE utt.tree_reports DROP CONSTRAINT tree_reports_status_check;
ALTER TABLE utt.tree_reports ADD CONSTRAINT tree_reports_status_check CHECK (status IN ('open','reviewing','actioned','dismissed'));
ALTER TABLE utt.gift_reports DROP CONSTRAINT gift_reports_reason_check;
ALTER TABLE utt.gift_reports ADD CONSTRAINT gift_reports_reason_check CHECK (utt.report_reason_ok(reason));
ALTER TABLE utt.gift_reports DROP CONSTRAINT gift_reports_status_check;
ALTER TABLE utt.gift_reports ADD CONSTRAINT gift_reports_status_check CHECK (status IN ('open','reviewing','actioned','dismissed'));

ALTER TABLE utt.tree_reports
  ADD COLUMN review_started_at timestamptz,
  ADD COLUMN review_started_by uuid REFERENCES utt.admins(id),
  ADD COLUMN resolution_reason text CHECK (resolution_reason IS NULL OR utt.mod_reason_ok(resolution_reason)),
  ADD COLUMN resolution_note   text CHECK (resolution_note IS NULL OR char_length(resolution_note) BETWEEN 1 AND 300);
ALTER TABLE utt.gift_reports
  ADD COLUMN review_started_at timestamptz,
  ADD COLUMN review_started_by uuid REFERENCES utt.admins(id),
  ADD COLUMN resolution_reason text CHECK (resolution_reason IS NULL OR utt.mod_reason_ok(resolution_reason)),
  ADD COLUMN resolution_note   text CHECK (resolution_note IS NULL OR char_length(resolution_note) BETWEEN 1 AND 300);

-- A closed report always says when; an under-review report always says since when.
ALTER TABLE utt.tree_reports ADD CONSTRAINT tree_reports_resolved_when CHECK (status IN ('open','reviewing') OR resolved_at IS NOT NULL);
ALTER TABLE utt.tree_reports ADD CONSTRAINT tree_reports_review_when CHECK (status <> 'reviewing' OR review_started_at IS NOT NULL);
ALTER TABLE utt.gift_reports ADD CONSTRAINT gift_reports_resolved_when CHECK (status IN ('open','reviewing') OR resolved_at IS NOT NULL);
ALTER TABLE utt.gift_reports ADD CONSTRAINT gift_reports_review_when CHECK (status <> 'reviewing' OR review_started_at IS NOT NULL);

-- "One open report" now means one *active* report (pending or under review).
DROP INDEX utt.gift_reports_one_open;
CREATE UNIQUE INDEX gift_reports_one_active ON utt.gift_reports (gift_id) WHERE status IN ('open','reviewing');
DROP INDEX utt.tree_reports_one_open;
CREATE UNIQUE INDEX tree_reports_one_active ON utt.tree_reports (tree_id, reporter_ref)
  WHERE status IN ('open','reviewing') AND reporter_ref IS NOT NULL;
CREATE INDEX gift_reports_list ON utt.gift_reports (created_at DESC, id DESC);
CREATE INDEX tree_reports_list ON utt.tree_reports (created_at DESC, id DESC);

-- New audit actions; the log itself stays append-only.
ALTER TABLE utt.admin_audit_log DROP CONSTRAINT admin_audit_log_action_check;
ALTER TABLE utt.admin_audit_log ADD CONSTRAINT admin_audit_log_action_check CHECK (action IN (
  'admin_created','admin_disabled','login','login_failed','logout',
  'view_reported_gift','tree_suspended','tree_unsuspended','tree_deleted',
  'tree_reports_dismissed','gift_removed','gift_restored','gift_report_dismissed',
  'tree_reports_reviewing','gift_report_reviewing','tree_gifts_paused','tree_gifts_resumed',
  'maintenance_on','maintenance_off'));
ALTER TABLE utt.admin_audit_log DROP CONSTRAINT admin_audit_log_target_type_check;
ALTER TABLE utt.admin_audit_log ADD CONSTRAINT admin_audit_log_target_type_check
  CHECK (target_type IN ('tree','gift','gift_report','admin','settings'));
CREATE INDEX admin_audit_target ON utt.admin_audit_log (target_id, id DESC) WHERE target_id IS NOT NULL;

-- The owner sees on My tree when moderators paused or resumed new gifts.
ALTER TABLE utt.tree_events DROP CONSTRAINT tree_events_event_check;
ALTER TABLE utt.tree_events ADD CONSTRAINT tree_events_event_check CHECK (event IN (
  'created','recovered','key_replaced','signed_out_everywhere','gifts_paused','gifts_resumed',
  'suspended','unsuspended','gift_removed','gifts_paused_by_moderators','gifts_resumed_by_moderators'));

-- -----------------------------------------------------------------------------
-- 3. Moderator pause of new gifts (P5-04). Separate from the owner's pause, so
--    the owner can't undo it, and enforced by gifts_guard below.
-- -----------------------------------------------------------------------------
ALTER TABLE utt.trees ADD COLUMN gifts_paused_by_admin boolean NOT NULL DEFAULT false;
CREATE INDEX trees_created ON utt.trees (created_at DESC, id DESC);

-- -----------------------------------------------------------------------------
-- 4. Maintenance mode (P5-05). One row. While it is on, the database refuses
--    new trees and new gifts, whatever any app instance has cached.
-- -----------------------------------------------------------------------------
CREATE TABLE utt.settings (
  id                  boolean PRIMARY KEY DEFAULT true CHECK (id),
  maintenance         boolean NOT NULL DEFAULT false,
  maintenance_message text CHECK (maintenance_message IS NULL OR char_length(maintenance_message) BETWEEN 1 AND 200),
  updated_at          timestamptz NOT NULL DEFAULT utt.app_now(),
  updated_by          uuid REFERENCES utt.admins(id)
);
INSERT INTO utt.settings DEFAULT VALUES;

CREATE FUNCTION utt.maintenance_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT coalesce((SELECT s.maintenance FROM utt.settings s WHERE s.id), false)
$$;

-- What the app shows the public (no admin identity).
CREATE FUNCTION utt.service_state() RETURNS TABLE (maintenance boolean, message text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  SELECT s.maintenance, s.maintenance_message FROM utt.settings s WHERE s.id
$$;

-- Gifts: the Phase 4 guard plus the moderator pause and maintenance mode.
CREATE OR REPLACE FUNCTION utt.gifts_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE t record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT tr.status, tr.reveal_at, tr.gifts_paused, tr.gifts_paused_by_admin INTO t
      FROM utt.trees tr WHERE tr.id = NEW.tree_id FOR SHARE;
    IF NOT FOUND THEN
      RETURN NEW;  -- the foreign key refuses it (23503)
    END IF;
    IF utt.maintenance_on() THEN
      RAISE EXCEPTION 'the service is in maintenance' USING ERRCODE = '55000', HINT = 'utt:maintenance';
    END IF;
    IF t.status <> 'active' OR utt.reveal_reached(t.reveal_at) THEN
      RAISE EXCEPTION 'tree is not accepting gifts' USING ERRCODE = '55000', HINT = 'utt:not_accepting';
    END IF;
    IF t.gifts_paused OR t.gifts_paused_by_admin THEN
      RAISE EXCEPTION 'new gifts are paused' USING ERRCODE = '55000', HINT = 'utt:paused';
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
  RETURN NEW;
END $$;

-- Trees: the Phase 4 trigger plus maintenance mode for new trees.
CREATE OR REPLACE FUNCTION utt.trees_set_reveal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, utt AS $$
BEGIN
  IF TG_OP = 'INSERT' AND utt.maintenance_on() THEN
    RAISE EXCEPTION 'the service is in maintenance' USING ERRCODE = '55000', HINT = 'utt:maintenance';
  END IF;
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
-- 5. Aggregate daily counts (privacy-conscious analytics): a UTC day, an event
--    name and a number, nothing else. No tree, gift, network or session is ever
--    recorded. Most counts come from triggers, so they can't be skipped.
--
--    Append-only on purpose: each counted statement adds its own small row
--    instead of updating one shared row per day. An upsert on (day, metric)
--    would hold that row's lock until the transaction commits, so every gift
--    being placed would wait for every other one (found by the Phase 4
--    concurrency test). Inserts never wait for each other. Readers sum the
--    rows; the daily purge folds each past day into one row per event.
-- -----------------------------------------------------------------------------
CREATE TABLE utt.daily_metrics (
  id     bigserial PRIMARY KEY,
  day    date NOT NULL,
  metric text NOT NULL CHECK (metric IN ('tree_created','tree_deleted','gift_accepted','gift_rejected','gift_opened',
                                         'gift_report','tree_report','reveal_visit','server_error')),
  count  bigint NOT NULL CHECK (count > 0)
);
CREATE INDEX daily_metrics_day ON utt.daily_metrics (day, metric);

-- Internal (not granted).
CREATE FUNCTION utt.metric_add(p_metric text, p_n bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
  INSERT INTO utt.daily_metrics (day, metric, count)
  SELECT (utt.app_now() AT TIME ZONE 'UTC')::date, p_metric, p_n WHERE p_n > 0
$$;

-- Folds every past day into one row per event (run by the daily purge). Today's
-- rows are left alone, so this never waits for, or blocks, anything being counted.
CREATE FUNCTION utt.metrics_compact() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE n bigint;
BEGIN
  WITH g AS (
    SELECT m.day, m.metric FROM utt.daily_metrics m
     WHERE m.day < (utt.app_now() AT TIME ZONE 'UTC')::date
     GROUP BY m.day, m.metric HAVING count(*) > 1
  ), gone AS (
    DELETE FROM utt.daily_metrics m USING g WHERE m.day = g.day AND m.metric = g.metric
    RETURNING m.day, m.metric, m.count
  )
  INSERT INTO utt.daily_metrics (day, metric, count)
  SELECT gone.day, gone.metric, sum(gone.count) FROM gone GROUP BY gone.day, gone.metric;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- The few events only the app can see (a refused gift, a visit to the opening page).
CREATE FUNCTION utt.count_event(p_metric text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
BEGIN
  IF p_metric NOT IN ('gift_rejected','reveal_visit') THEN
    RAISE EXCEPTION 'unknown metric' USING ERRCODE = '22023';
  END IF;
  PERFORM utt.metric_add(p_metric, 1);
END $$;

CREATE FUNCTION utt.metrics_count_rows() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE n bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT count(*) INTO n FROM old_rows;
  ELSE
    SELECT count(*) INTO n FROM new_rows;
  END IF;
  PERFORM utt.metric_add(TG_ARGV[0], n);
  RETURN NULL;
END $$;

CREATE TRIGGER metrics_tree_created AFTER INSERT ON utt.trees REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION utt.metrics_count_rows('tree_created');
CREATE TRIGGER metrics_tree_deleted AFTER DELETE ON utt.trees REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION utt.metrics_count_rows('tree_deleted');
-- ON CONFLICT DO NOTHING retries insert nothing, so they are not counted
CREATE TRIGGER metrics_gift_accepted AFTER INSERT ON utt.gifts REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION utt.metrics_count_rows('gift_accepted');
CREATE TRIGGER metrics_gift_report AFTER INSERT ON utt.gift_reports REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION utt.metrics_count_rows('gift_report');
CREATE TRIGGER metrics_tree_report AFTER INSERT ON utt.tree_reports REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION utt.metrics_count_rows('tree_report');

CREATE FUNCTION utt.metrics_gift_opened() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
BEGIN
  PERFORM utt.metric_add('gift_opened', 1);
  RETURN NULL;
END $$;
CREATE TRIGGER metrics_gift_opened AFTER UPDATE OF opened_at ON utt.gifts
  FOR EACH ROW WHEN (OLD.opened_at IS NULL AND NEW.opened_at IS NOT NULL)
  EXECUTE FUNCTION utt.metrics_gift_opened();

-- -----------------------------------------------------------------------------
-- 6. Recent server errors (P5-11): what failed and the request id to find it in
--    the logs. No URL, query, body, IP, cookie or message. Kept 30 days. A flood
--    of errors is counted but not stored past 300 rows in 10 minutes.
-- -----------------------------------------------------------------------------
CREATE TABLE utt.error_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT utt.app_now(),
  status     smallint NOT NULL CHECK (status BETWEEN 500 AND 599),
  code       text NOT NULL CHECK (code ~ '^[a-z0-9_]{1,40}$'),
  route      text NOT NULL CHECK (route ~ '^(unmatched|/[A-Za-z0-9/:._{}*-]{0,119})$'),
  req_id     uuid NOT NULL
);
CREATE INDEX error_events_recent ON utt.error_events (created_at DESC, id DESC);

CREATE FUNCTION utt.record_error(p_status integer, p_code text, p_route text, p_req_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
BEGIN
  PERFORM utt.metric_add('server_error', 1);
  IF (SELECT count(*) FROM (SELECT 1 FROM utt.error_events e
        WHERE e.created_at > utt.app_now() - interval '10 minutes' LIMIT 300) x) < 300 THEN
    INSERT INTO utt.error_events (status, code, route, req_id) VALUES (p_status, p_code, p_route, p_req_id);
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 7. Reports filed by owners and visitors: the same answers as before, with an
--    "active" report meaning pending or under review.
-- -----------------------------------------------------------------------------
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
    ON CONFLICT (gift_id) WHERE status IN ('open','reviewing') DO NOTHING;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION utt.report_tree(p_slug text, p_reason text, p_note text, p_reporter_ref bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE v_tree uuid;
BEGIN
  SELECT t.id INTO v_tree FROM utt.trees t WHERE t.slug = p_slug AND t.status = 'active';
  IF v_tree IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO utt.tree_reports (tree_id, reason, note, reporter_ref) VALUES (v_tree, p_reason, p_note, p_reporter_ref)
    ON CONFLICT (tree_id, reporter_ref) WHERE status IN ('open','reviewing') AND reporter_ref IS NOT NULL DO NOTHING;
  RETURN true;
END $$;

-- -----------------------------------------------------------------------------
-- 8. Admin: overview, trees, reports, activity, settings
-- -----------------------------------------------------------------------------
-- Live figures from real rows, all-time totals and the last 14 days from the
-- daily counts. Numbers only.
CREATE FUNCTION utt.admin_overview(p_token_hash bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE out jsonb; v_today date := (utt.app_now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN NULL;
  END IF;
  SELECT jsonb_build_object(
    'trees', (SELECT jsonb_build_object(
        'total', count(*),
        'active', count(*) FILTER (WHERE t.status = 'active'),
        'hidden', count(*) FILTER (WHERE t.status = 'suspended'),
        'accepting', count(*) FILTER (WHERE t.status = 'active' AND NOT t.gifts_paused AND NOT t.gifts_paused_by_admin
                                         AND NOT utt.reveal_reached(t.reveal_at)),
        'paused_by_owner', count(*) FILTER (WHERE t.gifts_paused),
        'paused_by_moderators', count(*) FILTER (WHERE t.gifts_paused_by_admin),
        'revealed', count(*) FILTER (WHERE utt.reveal_reached(t.reveal_at)))
      FROM utt.trees t),
    'gifts', (SELECT jsonb_build_object(
        'stored', count(*),
        'visible', count(*) FILTER (WHERE g.status = 'ok'),
        'removed', count(*) FILTER (WHERE g.status = 'removed_by_admin'),
        'opened', count(*) FILTER (WHERE g.opened_at IS NOT NULL))
      FROM utt.gifts g),
    'gift_reports', (SELECT jsonb_build_object(
        'open', count(*) FILTER (WHERE r.status = 'open'), 'reviewing', count(*) FILTER (WHERE r.status = 'reviewing'),
        'actioned', count(*) FILTER (WHERE r.status = 'actioned'), 'dismissed', count(*) FILTER (WHERE r.status = 'dismissed'))
      FROM utt.gift_reports r),
    'tree_reports', (SELECT jsonb_build_object(
        'open', count(*) FILTER (WHERE r.status = 'open'), 'reviewing', count(*) FILTER (WHERE r.status = 'reviewing'),
        'actioned', count(*) FILTER (WHERE r.status = 'actioned'), 'dismissed', count(*) FILTER (WHERE r.status = 'dismissed'))
      FROM utt.tree_reports r),
    'totals', coalesce((SELECT jsonb_object_agg(x.metric, x.n) FROM (
        SELECT m.metric, sum(m.count) AS n FROM utt.daily_metrics m GROUP BY m.metric) x), '{}'::jsonb),
    'daily', coalesce((SELECT jsonb_agg(jsonb_build_object('day', x.day, 'metric', x.metric, 'count', x.n) ORDER BY x.day DESC, x.metric)
        FROM (SELECT m.day, m.metric, sum(m.count) AS n FROM utt.daily_metrics m WHERE m.day > v_today - 14 GROUP BY m.day, m.metric) x), '[]'::jsonb),
    'errors_24h', (SELECT count(*) FROM utt.error_events e WHERE e.created_at > utt.app_now() - interval '24 hours'),
    'maintenance', utt.maintenance_on(),
    'now', utt.app_now()
  ) INTO out;
  RETURN out;
END $$;

CREATE FUNCTION utt.admin_recent_errors(p_token_hash bytea, p_limit integer)
RETURNS TABLE (created_at timestamptz, status smallint, code text, route text, req_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT e.created_at, e.status, e.code, e.route, e.req_id FROM utt.error_events e
    ORDER BY e.created_at DESC, e.id DESC LIMIT least(greatest(p_limit, 1), 100);
END $$;

-- Trees: search by code or display name, filter, newest first. Public fields,
-- status and counts only. Returns up to p_limit rows (max 101: one more than a
-- page, so the caller knows whether there is a next page).
CREATE FUNCTION utt.admin_trees(p_token_hash bytea, p_query text, p_filter text, p_limit integer, p_offset integer)
RETURNS TABLE (slug text, display_name text, status text, gifts_paused boolean, gifts_paused_by_admin boolean,
               gift_count integer, active_reports integer, created_at timestamptz, reveal_at timestamptz, revealed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
DECLARE q text := nullif(lower(btrim(coalesce(p_query, ''))), ''); pat text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  IF p_filter NOT IN ('all','active','hidden','paused','reported') OR char_length(coalesce(q, '')) > 60 THEN
    RETURN;
  END IF;
  pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN QUERY
    SELECT t.slug, t.display_name, t.status, t.gifts_paused, t.gifts_paused_by_admin,
           (SELECT count(*)::int FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok'),
           ((SELECT count(*) FROM utt.tree_reports r WHERE r.tree_id = t.id AND r.status IN ('open','reviewing'))
            + (SELECT count(*) FROM utt.gift_reports r WHERE r.tree_id = t.id AND r.status IN ('open','reviewing')))::int,
           t.created_at, t.reveal_at, utt.reveal_reached(t.reveal_at)
      FROM utt.trees t
     WHERE (q IS NULL OR t.slug = q OR lower(t.display_name) LIKE pat ESCAPE '\')
       AND (p_filter = 'all'
         OR (p_filter = 'active' AND t.status = 'active')
         OR (p_filter = 'hidden' AND t.status = 'suspended')
         OR (p_filter = 'paused' AND (t.gifts_paused OR t.gifts_paused_by_admin))
         OR (p_filter = 'reported' AND (
               EXISTS (SELECT 1 FROM utt.tree_reports r WHERE r.tree_id = t.id AND r.status IN ('open','reviewing'))
            OR EXISTS (SELECT 1 FROM utt.gift_reports r WHERE r.tree_id = t.id AND r.status IN ('open','reviewing')))))
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT least(greatest(p_limit, 1), 101) OFFSET least(greatest(p_offset, 0), 100000);
END $$;

-- One tree: public fields, state, counts, its reports and its moderation
-- history. No message, key, session or event of the owner.
DROP FUNCTION utt.admin_tree_detail(bytea, text);
CREATE FUNCTION utt.admin_tree_detail(p_token_hash bytea, p_slug text)
RETURNS TABLE (slug text, display_name text, greeting text, status text, gifts_paused boolean, gifts_paused_by_admin boolean,
               gift_count integer, removed_count integer, created_at timestamptz, reveal_at timestamptz, revealed boolean,
               owner_timezone text, reports jsonb, gift_reports jsonb, history jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT t.slug, t.display_name, t.greeting, t.status, t.gifts_paused, t.gifts_paused_by_admin,
           (SELECT count(*)::int FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok'),
           (SELECT count(*)::int FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'removed_by_admin'),
           t.created_at, t.reveal_at, utt.reveal_reached(t.reveal_at), t.owner_timezone,
           coalesce((SELECT jsonb_agg(jsonb_build_object('reason', r.reason, 'note', r.note, 'status', r.status, 'at', r.created_at,
                                                         'review_started_at', r.review_started_at, 'resolved_at', r.resolved_at,
                                                         'resolution_reason', r.resolution_reason) ORDER BY r.created_at DESC)
                       FROM (SELECT * FROM utt.tree_reports r0 WHERE r0.tree_id = t.id ORDER BY r0.created_at DESC LIMIT 50) r), '[]'::jsonb),
           coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'reason', r.reason, 'status', r.status, 'at', r.created_at) ORDER BY r.created_at DESC)
                       FROM (SELECT * FROM utt.gift_reports r0 WHERE r0.tree_id = t.id ORDER BY r0.created_at DESC LIMIT 50) r), '[]'::jsonb),
           coalesce((SELECT jsonb_agg(jsonb_build_object('at', l.created_at, 'by', l.admin_username, 'action', l.action, 'detail', l.detail) ORDER BY l.id DESC)
                       FROM (SELECT * FROM utt.admin_audit_log l0 WHERE l0.target_id = t.id ORDER BY l0.id DESC LIMIT 50) l), '[]'::jsonb)
      FROM utt.trees t WHERE t.slug = p_slug;
END $$;

-- Tree actions. Every one but 'review' needs a moderation reason; 'delete' also
-- needs the code typed again. Audited in the same transaction.
-- Returns the result ('reviewing','suspended','active','dismissed','paused',
-- 'resumed','deleted') or NULL when it doesn't apply.
DROP FUNCTION utt.admin_tree_action(bytea, text, text, text);
CREATE FUNCTION utt.admin_tree_action(p_token_hash bytea, p_slug text, p_action text, p_confirm text, p_reason text, p_note text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE a record; v_tree uuid; v_status text; v_admin_paused boolean; v_gifts integer; v_now timestamptz := utt.app_now();
        v_detail jsonb; n integer;
BEGIN
  SELECT c.admin_id, c.username INTO a FROM utt.admin_check(p_token_hash) c;
  IF a.admin_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_action <> 'review' AND (p_reason IS NULL OR NOT utt.mod_reason_ok(p_reason)) THEN
    RETURN NULL;
  END IF;
  IF p_note IS NOT NULL AND char_length(p_note) NOT BETWEEN 1 AND 300 THEN
    RETURN NULL;
  END IF;
  SELECT t.id, t.status, t.gifts_paused_by_admin INTO v_tree, v_status, v_admin_paused
    FROM utt.trees t WHERE t.slug = p_slug FOR UPDATE;
  IF v_tree IS NULL THEN
    RETURN NULL;
  END IF;
  v_detail := jsonb_build_object('slug', p_slug) || jsonb_strip_nulls(jsonb_build_object('reason', p_reason, 'note', p_note));

  IF p_action = 'review' THEN
    UPDATE utt.tree_reports SET status = 'reviewing', review_started_at = v_now, review_started_by = a.admin_id
      WHERE tree_id = v_tree AND status = 'open';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN
      RETURN NULL;
    END IF;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_reports_reviewing', 'tree', v_tree, v_detail || jsonb_build_object('reports', n));
    RETURN 'reviewing';
  ELSIF p_action = 'suspend' AND v_status = 'active' THEN
    UPDATE utt.trees SET status = 'suspended' WHERE id = v_tree;
    UPDATE utt.tree_reports SET status = 'actioned', resolved_at = v_now, resolved_by = a.admin_id,
                                resolution_reason = p_reason, resolution_note = p_note
      WHERE tree_id = v_tree AND status IN ('open','reviewing');
    -- owner sessions stay valid: the owner can still see the notice and delete the tree
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'suspended');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_suspended', 'tree', v_tree, v_detail || jsonb_build_object('was', v_status));
    RETURN 'suspended';
  ELSIF p_action = 'unsuspend' AND v_status = 'suspended' THEN
    UPDATE utt.trees SET status = 'active' WHERE id = v_tree;
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'unsuspended');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_unsuspended', 'tree', v_tree, v_detail || jsonb_build_object('was', v_status));
    RETURN 'active';
  ELSIF p_action = 'dismiss' THEN
    UPDATE utt.tree_reports SET status = 'dismissed', resolved_at = v_now, resolved_by = a.admin_id,
                                resolution_reason = p_reason, resolution_note = p_note
      WHERE tree_id = v_tree AND status IN ('open','reviewing');
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN
      RETURN NULL;
    END IF;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_reports_dismissed', 'tree', v_tree, v_detail || jsonb_build_object('reports', n));
    RETURN 'dismissed';
  ELSIF p_action = 'pause_gifts' AND NOT v_admin_paused THEN
    UPDATE utt.trees SET gifts_paused_by_admin = true WHERE id = v_tree;
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'gifts_paused_by_moderators');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_gifts_paused', 'tree', v_tree, v_detail);
    RETURN 'paused';
  ELSIF p_action = 'resume_gifts' AND v_admin_paused THEN
    UPDATE utt.trees SET gifts_paused_by_admin = false WHERE id = v_tree;
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'gifts_resumed_by_moderators');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_gifts_resumed', 'tree', v_tree, v_detail);
    RETURN 'resumed';
  ELSIF p_action = 'delete' THEN
    IF p_confirm IS DISTINCT FROM p_slug THEN
      RETURN NULL;
    END IF;
    SELECT count(*)::int INTO v_gifts FROM utt.gifts g WHERE g.tree_id = v_tree;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'tree_deleted', 'tree', v_tree, v_detail || jsonb_build_object('gifts', v_gifts));
    DELETE FROM utt.trees WHERE id = v_tree;
    RETURN 'deleted';
  END IF;
  RETURN NULL;
END $$;

-- Reports, tree and gift, newest first, with filters. Never message text.
CREATE FUNCTION utt.admin_reports(p_token_hash bytea, p_kind text, p_status text, p_reason text, p_limit integer, p_offset integer)
RETURNS TABLE (kind text, id uuid, tree_slug text, tree_name text, reason text, note text, status text,
               created_at timestamptz, review_started_at timestamptz, resolved_at timestamptz, resolved_by text,
               resolution_reason text, gift_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  IF p_kind NOT IN ('all','tree','gift')
     OR p_status NOT IN ('active','open','reviewing','actioned','dismissed','closed','all')
     OR (p_reason <> 'all' AND NOT utt.report_reason_ok(p_reason)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT x.* FROM (
      SELECT 'tree'::text AS kind, r.id, t.slug, t.display_name, r.reason, r.note, r.status, r.created_at,
             r.review_started_at, r.resolved_at, ad.username, r.resolution_reason, NULL::text AS gift_status
        FROM utt.tree_reports r JOIN utt.trees t ON t.id = r.tree_id LEFT JOIN utt.admins ad ON ad.id = r.resolved_by
       WHERE p_kind IN ('all','tree')
      UNION ALL
      SELECT 'gift'::text, r.id, t.slug, t.display_name, r.reason, r.note, r.status, r.created_at,
             r.review_started_at, r.resolved_at, ad.username, r.resolution_reason, g.status
        FROM utt.gift_reports r JOIN utt.trees t ON t.id = r.tree_id JOIN utt.gifts g ON g.id = r.gift_id
        LEFT JOIN utt.admins ad ON ad.id = r.resolved_by
       WHERE p_kind IN ('all','gift')
    ) x
    WHERE (p_status = 'all'
        OR (p_status = 'active' AND x.status IN ('open','reviewing'))
        OR (p_status = 'closed' AND x.status IN ('actioned','dismissed'))
        OR x.status = p_status)
      AND (p_reason = 'all' OR x.reason = p_reason)
    ORDER BY (x.status IN ('open','reviewing')) DESC,
             CASE WHEN x.status IN ('open','reviewing') THEN x.created_at END ASC,
             x.created_at DESC, x.id
    LIMIT least(greatest(p_limit, 1), 101) OFFSET least(greatest(p_offset, 0), 100000);
END $$;

-- One gift report without its message: facts, state and history. Works for
-- closed reports, so a removed gift can be restored (P5-01). Not audited as a
-- view because it shows no content.
CREATE FUNCTION utt.admin_gift_report(p_token_hash bytea, p_report_id uuid)
RETURNS TABLE (report_id uuid, gift_id uuid, tree_slug text, tree_name text, reason text, note text, status text,
               created_at timestamptz, review_started_at timestamptz, review_started_by text, resolved_at timestamptz,
               resolved_by text, resolution_reason text, resolution_note text, gift_status text, history jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT r.id, r.gift_id, t.slug, t.display_name, r.reason, r.note, r.status, r.created_at,
           r.review_started_at, rv.username, r.resolved_at, rs.username, r.resolution_reason, r.resolution_note, g.status,
           coalesce((SELECT jsonb_agg(jsonb_build_object('at', l.created_at, 'by', l.admin_username, 'action', l.action, 'detail', l.detail) ORDER BY l.id DESC)
                       FROM (SELECT * FROM utt.admin_audit_log l0 WHERE l0.target_id IN (r.id, r.gift_id) ORDER BY l0.id DESC LIMIT 50) l), '[]'::jsonb)
      FROM utt.gift_reports r JOIN utt.gifts g ON g.id = r.gift_id JOIN utt.trees t ON t.id = r.tree_id
      LEFT JOIN utt.admins rv ON rv.id = r.review_started_by LEFT JOIN utt.admins rs ON rs.id = r.resolved_by
     WHERE r.id = p_report_id;
END $$;

-- Read one reported gift's content: only while its report is active (pending or
-- under review). Audited. Anonymous gifts never return a name.
DROP FUNCTION utt.admin_reported_gift(bytea, uuid);
CREATE FUNCTION utt.admin_reported_gift(p_token_hash bytea, p_report_id uuid)
RETURNS TABLE (gift_id uuid, tree_id uuid, tree_slug text, message_enc bytea, sender_name_enc bytea, is_anonymous boolean,
               category text, gift_status text, reason text, note text, reported_at timestamptz, report_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
DECLARE a record; r record;
BEGIN
  SELECT c.admin_id, c.username INTO a FROM utt.admin_check(p_token_hash) c;
  IF a.admin_id IS NULL THEN
    RETURN;
  END IF;
  SELECT g.id AS gid, g.tree_id AS tid, t.slug AS tslug, g.message_enc AS m, g.sender_name_enc AS s, g.is_anonymous AS anon,
         g.category AS cat, g.status AS gstatus, rp.reason AS reason, rp.note AS note, rp.created_at AS at, rp.status AS rstatus
    INTO r
    FROM utt.gift_reports rp JOIN utt.gifts g ON g.id = rp.gift_id JOIN utt.trees t ON t.id = g.tree_id
   WHERE rp.id = p_report_id AND rp.status IN ('open','reviewing');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM utt.admin_audit(a.admin_id, a.username, 'view_reported_gift', 'gift_report', p_report_id, jsonb_build_object('gift', r.gid));
  RETURN QUERY SELECT r.gid, r.tid, r.tslug, r.m, CASE WHEN r.anon THEN NULL ELSE r.s END, r.anon, r.cat, r.gstatus,
                      r.reason, r.note, r.at, r.rstatus;
END $$;

-- Gift actions. review: pending -> under review. remove / dismiss: only while
-- the report is active. restore: whenever the gift is removed (P5-01). Every
-- action but review needs a reason. Returns the new state or NULL.
DROP FUNCTION utt.admin_gift_action(bytea, uuid, text);
CREATE FUNCTION utt.admin_gift_action(p_token_hash bytea, p_report_id uuid, p_action text, p_reason text, p_note text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE a record; v_gift uuid; v_tree uuid; v_status text; v_report_status text; v_now timestamptz := utt.app_now(); v_detail jsonb;
BEGIN
  SELECT c.admin_id, c.username INTO a FROM utt.admin_check(p_token_hash) c;
  IF a.admin_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_action <> 'review' AND (p_reason IS NULL OR NOT utt.mod_reason_ok(p_reason)) THEN
    RETURN NULL;
  END IF;
  IF p_note IS NOT NULL AND char_length(p_note) NOT BETWEEN 1 AND 300 THEN
    RETURN NULL;
  END IF;
  SELECT rp.gift_id, rp.tree_id, g.status, rp.status INTO v_gift, v_tree, v_status, v_report_status
    FROM utt.gift_reports rp JOIN utt.gifts g ON g.id = rp.gift_id WHERE rp.id = p_report_id FOR UPDATE OF g, rp;
  IF v_gift IS NULL THEN
    RETURN NULL;
  END IF;
  v_detail := jsonb_build_object('report', p_report_id) || jsonb_strip_nulls(jsonb_build_object('reason', p_reason, 'note', p_note));

  IF p_action = 'review' AND v_report_status = 'open' THEN
    UPDATE utt.gift_reports SET status = 'reviewing', review_started_at = v_now, review_started_by = a.admin_id WHERE id = p_report_id;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'gift_report_reviewing', 'gift_report', p_report_id, v_detail || jsonb_build_object('gift', v_gift));
    RETURN 'reviewing';
  ELSIF p_action = 'remove' AND v_status <> 'removed_by_admin' AND v_report_status IN ('open','reviewing') THEN
    UPDATE utt.gifts SET status = 'removed_by_admin' WHERE id = v_gift;
    UPDATE utt.gift_reports SET status = 'actioned', resolved_at = v_now, resolved_by = a.admin_id,
                                resolution_reason = p_reason, resolution_note = p_note
      WHERE gift_id = v_gift AND status IN ('open','reviewing');
    INSERT INTO utt.tree_events (tree_id, event) VALUES (v_tree, 'gift_removed');
    PERFORM utt.admin_audit(a.admin_id, a.username, 'gift_removed', 'gift', v_gift, v_detail || jsonb_build_object('was', v_status));
    RETURN 'removed_by_admin';
  ELSIF p_action = 'restore' AND v_status = 'removed_by_admin' THEN
    UPDATE utt.gifts SET status = 'ok' WHERE id = v_gift;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'gift_restored', 'gift', v_gift, v_detail);
    RETURN 'ok';
  ELSIF p_action = 'dismiss' AND v_report_status IN ('open','reviewing') THEN
    UPDATE utt.gift_reports SET status = 'dismissed', resolved_at = v_now, resolved_by = a.admin_id,
                                resolution_reason = p_reason, resolution_note = p_note
      WHERE id = p_report_id;
    PERFORM utt.admin_audit(a.admin_id, a.username, 'gift_report_dismissed', 'gift_report', p_report_id, v_detail || jsonb_build_object('gift', v_gift));
    RETURN 'dismissed';
  END IF;
  RETURN NULL;
END $$;

-- Activity log: newest first, paged by id, optionally one kind of action.
CREATE FUNCTION utt.admin_audit_page(p_token_hash bytea, p_before bigint, p_action text, p_limit integer)
RETURNS TABLE (id bigint, admin_username text, action text, target_type text, target_id uuid, detail jsonb, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM utt.admin_check(p_token_hash)) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT l.id, l.admin_username, l.action, l.target_type, l.target_id, l.detail, l.created_at
    FROM utt.admin_audit_log l
   WHERE (p_before IS NULL OR l.id < p_before) AND (p_action IS NULL OR l.action = p_action)
   ORDER BY l.id DESC LIMIT least(greatest(p_limit, 1), 101);
END $$;

-- Maintenance mode on or off, with an optional public message. Audited.
CREATE FUNCTION utt.admin_set_maintenance(p_token_hash bytea, p_on boolean, p_message text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
DECLARE a record;
BEGIN
  SELECT c.admin_id, c.username INTO a FROM utt.admin_check(p_token_hash) c;
  IF a.admin_id IS NULL OR p_on IS NULL THEN
    RETURN false;
  END IF;
  IF p_message IS NOT NULL AND char_length(p_message) NOT BETWEEN 1 AND 200 THEN
    RETURN false;
  END IF;
  UPDATE utt.settings SET maintenance = p_on, maintenance_message = CASE WHEN p_on THEN p_message END,
                          updated_at = utt.app_now(), updated_by = a.admin_id
   WHERE id;
  PERFORM utt.admin_audit(a.admin_id, a.username, CASE WHEN p_on THEN 'maintenance_on' ELSE 'maintenance_off' END,
                          'settings', NULL, jsonb_strip_nulls(jsonb_build_object('message', CASE WHEN p_on THEN p_message END)));
  RETURN true;
END $$;

-- The Phase 3 queue, counting "under review" as still to do.
CREATE OR REPLACE FUNCTION utt.admin_queue(p_token_hash bytea)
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
     WHERE r.status IN ('open','reviewing')
     GROUP BY t.id, t.slug, t.display_name
    UNION ALL
    SELECT 'gift'::text, r.id::text, t.display_name, r.reason, 1, r.created_at
      FROM utt.gift_reports r JOIN utt.trees t ON t.id = r.tree_id
     WHERE r.status IN ('open','reviewing')
    ORDER BY 6
    LIMIT 200;
END $$;

-- -----------------------------------------------------------------------------
-- 9. Retention: the Phase 4 purge, plus error records after 30 days and the
--    daily counts with everything else on 31 March 2027.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION utt.purge_expired(p_batch integer DEFAULT 5000) RETURNS jsonb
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

  -- fold past days' counts into one row per day and event
  out := out || jsonb_build_object('metrics_compacted', utt.metrics_compact());

  -- server error records after 30 days
  DELETE FROM utt.error_events WHERE id IN (
    SELECT e.id FROM utt.error_events e WHERE e.created_at <= v_now - interval '30 days' LIMIT b);
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('error_events', n); more := more OR n = b;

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
    DELETE FROM utt.daily_metrics WHERE id IN (SELECT m.id FROM utt.daily_metrics m LIMIT b);
    GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('daily_metrics', n); more := more OR n = b;
  END IF;
  RETURN out || jsonb_build_object('more', more);
END $$;

-- -----------------------------------------------------------------------------
-- 10. Privileges. New tables: no table privileges at all (functions only).
-- -----------------------------------------------------------------------------
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM PUBLIC;

GRANT SELECT (gifts_paused_by_admin) ON utt.trees TO utt_app;

-- called by trigger functions that run as the app role
GRANT EXECUTE ON FUNCTION utt.maintenance_on() TO utt_app;
GRANT EXECUTE ON FUNCTION utt.report_reason_ok(text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.mod_reason_ok(text) TO utt_app;

GRANT EXECUTE ON FUNCTION utt.service_state() TO utt_app;
GRANT EXECUTE ON FUNCTION utt.count_event(text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.record_error(integer, text, text, uuid) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_overview(bytea) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_recent_errors(bytea, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_trees(bytea, text, text, integer, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_tree_detail(bytea, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_tree_action(bytea, text, text, text, text, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_reports(bytea, text, text, text, integer, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_gift_report(bytea, uuid) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_reported_gift(bytea, uuid) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_gift_action(bytea, uuid, text, text, text) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_audit_page(bytea, bigint, text, integer) TO utt_app;
GRANT EXECUTE ON FUNCTION utt.admin_set_maintenance(bytea, boolean, text) TO utt_app;
-- unchanged signatures keep their Phase 3/4 grants: owner_report_gift,
-- report_tree, admin_queue, purge_expired.
-- Not granted (internal): metric_add, metrics_compact, metrics_count_rows, metrics_gift_opened.

ALTER TABLE utt.settings      ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.daily_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE utt.error_events  ENABLE ROW LEVEL SECURITY;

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
