-- Phase 1 design checks for schema-draft.sql (run against a throwaway PostgreSQL 16).
-- Each check prints PASS or FAIL. Any unexpected error stops the script (ON_ERROR_STOP).
\set ON_ERROR_STOP on
\pset footer off
\pset tuples_only on

-- Test-only clock: lets checks simulate dates. Production keeps SELECT now().
CREATE OR REPLACE FUNCTION utt.app_now() RETURNS timestamptz LANGUAGE sql STABLE AS
$$ SELECT coalesce(nullif(current_setting('utt.test_now', true), '')::timestamptz, now()) $$;

CREATE FUNCTION pg_temp.expect_error(sql text, expected_state text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RETURN 'FAIL (no error)';
EXCEPTION WHEN OTHERS THEN
  RETURN CASE WHEN SQLSTATE = expected_state THEN 'PASS' ELSE 'FAIL (' || SQLSTATE || ' ' || SQLERRM || ')' END;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.expect_error(text, text) TO utt_app;

SET utt.test_now = '2026-12-17 12:00:00+00';

-- C01: every allowlisted zone yields a reveal inside the CHECK bounds
SELECT 'C01 all ' || count(*) || ' allowlisted zones inside bounds: ' ||
       CASE WHEN bool_and(make_timestamptz(2026,12,25,0,0,0,name) BETWEEN '2026-12-24 10:00+00' AND '2026-12-25 12:00+00')
            THEN 'PASS' ELSE 'FAIL' END
FROM utt.allowed_timezones;

SELECT 'C02 POSIX string XXX-20 not allowlisted: ' ||
       CASE WHEN NOT EXISTS (SELECT 1 FROM utt.allowed_timezones WHERE name IN ('XXX-20','UTC+12','EST','Etc/GMT+12'))
            THEN 'PASS' ELSE 'FAIL' END;

-- Act as the application role from here on.
SET ROLE utt_app;

INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
VALUES ('aaaaaaaaaaaa', 'Abebe', 'classic', 'forest', decode(repeat('11', 32), 'hex'), 'Africa/Addis_Ababa'),
       ('bbbbbbbbbbbb', 'Sara',  'snowy',   'village', decode(repeat('22', 32), 'hex'), 'America/New_York');

SELECT 'C03 Addis reveal = 2026-12-24 21:00Z: ' ||
       CASE WHEN reveal_at = '2026-12-24 21:00:00+00' THEN 'PASS' ELSE 'FAIL ' || reveal_at END
FROM utt.trees WHERE slug = 'aaaaaaaaaaaa';
SELECT 'C04 New York reveal = 2026-12-25 05:00Z: ' ||
       CASE WHEN reveal_at = '2026-12-25 05:00:00+00' THEN 'PASS' ELSE 'FAIL ' || reveal_at END
FROM utt.trees WHERE slug = 'bbbbbbbbbbbb';

SELECT 'C05 POSIX timezone rejected on insert: ' || pg_temp.expect_error(
  $q$INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
     VALUES ('cccccccccccc','Eve','classic','forest',decode(repeat('33',32),'hex'),'XXX-20')$q$, '22023');

SELECT 'C06 app cannot write reveal_at: ' || pg_temp.expect_error(
  $q$UPDATE utt.trees SET reveal_at = '2026-12-17 00:00+00' WHERE slug = 'aaaaaaaaaaaa'$q$, '42501');

SELECT 'C07 app cannot read owner_key_hash: ' || pg_temp.expect_error(
  $q$SELECT owner_key_hash FROM utt.trees$q$, '42501');

-- Gifts (ciphertext stand-ins: 40 random-looking bytes)
INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous,
                       category, shape, wrapping_color, ribbon, content_hash)
SELECT id, '00000000-0000-4000-8000-000000000001', decode(repeat('ab', 40), 'hex'),
       decode(repeat('cd', 20), 'hex'), false, 'memory', 'square', 'red', 'satin',
       decode(repeat('01', 32), 'hex')
FROM utt.trees WHERE slug = 'aaaaaaaaaaaa';
INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous,
                       category, shape, wrapping_color, ribbon, content_hash)
SELECT id, '00000000-0000-4000-8000-000000000002', decode(repeat('ef', 40), 'hex'),
       NULL, true, 'wish', 'round', 'gold', 'curly', decode(repeat('02', 32), 'hex')
FROM utt.trees WHERE slug = 'aaaaaaaaaaaa';

SELECT 'C08 anonymous gift with a sender name rejected: ' || pg_temp.expect_error(
  $q$INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous,
                            category, shape, wrapping_color, ribbon, content_hash)
     SELECT id, gen_random_uuid(), decode(repeat('ab',40),'hex'), decode(repeat('cd',20),'hex'), true,
            'wish','round','gold','curly', decode(repeat('03',32),'hex')
     FROM utt.trees WHERE slug = 'aaaaaaaaaaaa'$q$, '23514');

-- Idempotent retry: same key, ON CONFLICT DO NOTHING -> still one row
INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous,
                       category, shape, wrapping_color, ribbon, content_hash)
SELECT id, '00000000-0000-4000-8000-000000000001', decode(repeat('ab', 40), 'hex'),
       decode(repeat('cd', 20), 'hex'), false, 'memory', 'square', 'red', 'satin',
       decode(repeat('01', 32), 'hex')
FROM utt.trees WHERE slug = 'aaaaaaaaaaaa'
ON CONFLICT (tree_id, idempotency_key) DO NOTHING;
SELECT 'C09 duplicate submission stored once: ' ||
       CASE WHEN count(*) = 2 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.gifts g JOIN utt.trees t ON t.id = g.tree_id WHERE t.slug = 'aaaaaaaaaaaa';

SELECT 'C10 app cannot read message_enc: ' || pg_temp.expect_error(
  $q$SELECT message_enc FROM utt.gifts$q$, '42501');
SELECT 'C11 app cannot read sender_name_enc: ' || pg_temp.expect_error(
  $q$SELECT sender_name_enc FROM utt.gifts$q$, '42501');
SELECT 'C12 app cannot read category before reveal (column not granted): ' || pg_temp.expect_error(
  $q$SELECT category FROM utt.gifts$q$, '42501');

SELECT 'C13 timezone locked once gifts exist: ' || pg_temp.expect_error(
  $q$UPDATE utt.trees SET owner_timezone = 'Pacific/Kiritimati' WHERE slug = 'aaaaaaaaaaaa'$q$, '55000');

-- Sessions for both owners (token hashes are stand-ins)
INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at)
SELECT id, decode(repeat('a1', 32), 'hex'), '2027-02-01+00' FROM utt.trees WHERE slug = 'aaaaaaaaaaaa';
INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at)
SELECT id, decode(repeat('b2', 32), 'hex'), '2027-02-01+00' FROM utt.trees WHERE slug = 'bbbbbbbbbbbb';

-- Before reveal: nothing comes out
SELECT 'C14 sealed on Dec 17: ' ||
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.owner_open_gifts(decode(repeat('a1', 32), 'hex'), 50, 0);

SET utt.test_now = '2026-12-24 20:59:59+00';   -- 23:59:59 in Addis Ababa
SELECT 'C15 sealed one second before Addis midnight: ' ||
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.owner_open_gifts(decode(repeat('a1', 32), 'hex'), 50, 0);

INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous,
                       category, shape, wrapping_color, ribbon, content_hash)
SELECT id, '00000000-0000-4000-8000-000000000003', decode(repeat('ab', 40), 'hex'), true,
       'blessing', 'tall', 'green', 'star_bow', decode(repeat('05', 32), 'hex')
FROM utt.trees WHERE slug = 'aaaaaaaaaaaa';
SELECT 'C16 gift still accepted one second before reveal: ' ||
       CASE WHEN count(*) = 3 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.gifts g JOIN utt.trees t ON t.id = g.tree_id WHERE t.slug = 'aaaaaaaaaaaa';

SET utt.test_now = '2026-12-24 21:00:00+00';   -- 00:00 on 25 Dec in Addis Ababa
SELECT 'C17 opens at Addis midnight (3 gifts): ' ||
       CASE WHEN count(*) = 3 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.owner_open_gifts(decode(repeat('a1', 32), 'hex'), 50, 0);
SELECT 'C18 anonymous gift returns no sender data: ' ||
       CASE WHEN bool_and(sender_name_enc IS NULL) THEN 'PASS' ELSE 'FAIL' END
FROM utt.owner_open_gifts(decode(repeat('a1', 32), 'hex'), 50, 0) WHERE is_anonymous;
SELECT 'C19 New York owner gets 0 gifts (own tree only, still sealed): ' ||
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.owner_open_gifts(decode(repeat('b2', 32), 'hex'), 50, 0);
SELECT 'C20 unknown session token gets nothing: ' ||
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.owner_open_gifts(decode(repeat('ff', 32), 'hex'), 50, 0);

SELECT 'C21 gifts refused after the reveal: ' || pg_temp.expect_error(
  $q$INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous,
                            category, shape, wrapping_color, ribbon, content_hash)
     SELECT id, gen_random_uuid(), decode(repeat('ab',40),'hex'), true,
            'wish','round','gold','curly', decode(repeat('04',32),'hex')
     FROM utt.trees WHERE slug = 'aaaaaaaaaaaa'$q$, '55000');

-- Revoked session: nothing
UPDATE utt.owner_sessions SET revoked_at = utt.app_now() WHERE tree_id = (SELECT id FROM utt.trees WHERE slug = 'aaaaaaaaaaaa');
SELECT 'C22 revoked session gets nothing: ' ||
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM utt.owner_open_gifts(decode(repeat('a1', 32), 'hex'), 50, 0);

-- Recovery with the right / wrong key hash
SELECT 'C23 recovery with correct key hash starts a session: ' ||
       CASE WHEN utt.owner_recover(decode(repeat('11', 32), 'hex'), decode(repeat('a3', 32), 'hex'), '2027-02-01+00') IS NOT NULL
            THEN 'PASS' ELSE 'FAIL' END;
SELECT 'C24 recovery with wrong key hash returns nothing: ' ||
       CASE WHEN utt.owner_recover(decode(repeat('99', 32), 'hex'), decode(repeat('a4', 32), 'hex'), '2027-02-01+00') IS NULL
            THEN 'PASS' ELSE 'FAIL' END;

-- Rate limiting
SELECT 'C25 rate limit allows 2 then refuses the 3rd: ' ||
       CASE WHEN string_agg(allowed::text, ',' ORDER BY n) = 'true,true,false' THEN 'PASS'
            ELSE 'FAIL ' || string_agg(allowed::text, ',' ORDER BY n) END
FROM (SELECT n, (utt.consume_rate_limit('test:key', 2, 600)).allowed FROM generate_series(1, 3) n) x;

RESET ROLE;
