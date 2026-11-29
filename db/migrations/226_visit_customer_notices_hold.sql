-- 226_visit_customer_notices_hold.sql (TASK-261)
--
-- A visit booked by DovetailsOS or an MCP connector app (a service-token
-- request: session.client set) is held from the worker's customer notices
-- (booking_confirmed, visit_reminder) until the owner presses
-- "Confirm & notify customer" in ai-fsm. Visits booked in the app are never
-- held (default false), so nothing changes for them.
--
-- notices_confirmed_at: when the owner released the hold. booking_confirmed's
-- "recently booked" window counts from it, so a visit held for days still
-- gets its confirmation once released.
--
-- Additive. Rollback:
--   ALTER TABLE visits DROP COLUMN IF EXISTS notices_confirmed_at,
--                      DROP COLUMN IF EXISTS customer_notices_held;

ALTER TABLE visits
  ADD COLUMN IF NOT EXISTS customer_notices_held boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS notices_confirmed_at timestamptz;

COMMENT ON COLUMN visits.customer_notices_held IS
  'True for visits booked through /api/mcp or the service token: no booking confirmation or reminder goes to the customer until the owner confirms (TASK-261).';
COMMENT ON COLUMN visits.notices_confirmed_at IS
  'When the owner released customer_notices_held; booking_confirmed''s window counts from here.';
