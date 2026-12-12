-- Migration 235: map lookups for properties and truck stops, and a once-a-day
-- start-day push.
--
-- The phone app replaced the Home Assistant truck automations (Dec 2026), which
-- had supplied stop street addresses and the "Start your day?" push. Properties
-- only got coordinates from a confirmed visit, so stops matched nobody.
--
-- properties.geocoded_from        the address text last sent to the map lookup
-- properties.geocode_attempted_at when it was last tried (a miss is not retried
--                                  for 30 days unless the address changes)
-- location_segments.place_name     business at a stop (e.g. "Home Depot")
-- location_segments.place_lookup_at when the stop's address lookup ran
-- business_days.start_prompted_at  the day's start-day push was sent
--
-- Down:
--   ALTER TABLE properties DROP COLUMN IF EXISTS geocoded_from,
--     DROP COLUMN IF EXISTS geocode_attempted_at;
--   ALTER TABLE location_segments DROP COLUMN IF EXISTS place_name,
--     DROP COLUMN IF EXISTS place_lookup_at;
--   ALTER TABLE business_days DROP COLUMN IF EXISTS start_prompted_at;
-- Idempotent.

ALTER TABLE properties
  ADD COLUMN IF NOT EXISTS geocoded_from        text,
  ADD COLUMN IF NOT EXISTS geocode_attempted_at timestamptz;

ALTER TABLE location_segments
  ADD COLUMN IF NOT EXISTS place_name      text,
  ADD COLUMN IF NOT EXISTS place_lookup_at timestamptz;

ALTER TABLE business_days
  ADD COLUMN IF NOT EXISTS start_prompted_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_location_segments_place_lookup
  ON location_segments (account_id, started_at)
  WHERE kind = 'stop' AND place_lookup_at IS NULL;
