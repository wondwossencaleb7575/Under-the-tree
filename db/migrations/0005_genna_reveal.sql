-- =============================================================================
-- Under the Tree: migration 0005. Gifts open on Ethiopian Christmas (Genna).
-- Every tree now opens at midnight on 7 January 2027 in its owner's timezone,
-- instead of 25 December 2026 (the owner's decision, 18 Dec 2026). The rules
-- stay the same: one reveal per tree, computed only here, from the server's
-- clock and the IANA zone the tree was given.
--
-- Forward-only: 0001-0004 are applied and checksummed, so they are not edited.
-- 1. trees_set_reveal() computes 7 January 2027 (the 0004 body, new date).
-- 2. The reveal-window CHECK moves by the same 13 days. The earliest allowed
--    zone (UTC+14) reaches midnight at 6 Jan 10:00 UTC, the latest (UTC-12)
--    at 7 Jan 12:00 UTC.
-- 3. Trees that already exist get the new reveal time. An UPDATE can never
--    write reveal_at (the trigger keeps the old value), so the trigger is off
--    for that one statement, inside this migration's transaction.
-- The new CHECK validates every row when it is added, so a tree left on the
-- old date stops the migration and the whole of it rolls back.
-- =============================================================================

-- Refuse if any tree has already opened: moving a reveal that has happened
-- would re-seal gifts that someone has read.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM utt.gifts WHERE opened_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM utt.trees WHERE utt.reveal_reached(reveal_at)) THEN
    RAISE EXCEPTION 'refusing to move the reveal date: some trees have already opened';
  END IF;
END $$;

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
  NEW.reveal_at := make_timestamptz(2027, 1, 7, 0, 0, 0, NEW.owner_timezone);   -- Genna 2027
  RETURN NEW;
END $$;

ALTER TABLE utt.trees DROP CONSTRAINT trees_reveal_at_check;

ALTER TABLE utt.trees DISABLE TRIGGER trees_set_reveal;
UPDATE utt.trees SET reveal_at = make_timestamptz(2027, 1, 7, 0, 0, 0, owner_timezone);
ALTER TABLE utt.trees ENABLE TRIGGER trees_set_reveal;

ALTER TABLE utt.trees ADD CONSTRAINT trees_reveal_at_check
  CHECK (reveal_at BETWEEN '2027-01-06 10:00:00+00' AND '2027-01-07 12:00:00+00');
