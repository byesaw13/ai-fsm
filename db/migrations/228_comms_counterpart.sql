-- 228_comms_counterpart.sql (TASK-264)
--
-- Record who each communication was with, so DovetailsOS can group a
-- conversation by person even when no client row matches:
--   counterpart_address  sms/phone: the 10-digit phoneDigits() form;
--                        email: the lowercased address.
--   thread_ref           email: the Gmail threadId.
--   recipient_address    email: the alias the message was sent to.
-- No backfill: older rows with client_id still group by client.
--
-- Also adds:
--   logged_at     when the row was written. created_at stays the real time
--                 (calls and texts from the phone's logs and Gmail mail are
--                 back-dated), so events_since pages and settles on
--                 logged_at instead: a back-dated row written after the
--                 cursor passed its time is still delivered. Existing rows
--                 get logged_at = created_at, so existing cursors carry on.
--   is_automated  a templated or system send (estimate, invoice, report,
--                 on-my-way, auto-replies). Never counts as Nick answering.
--
-- Additive. The table is small, so a plain CREATE INDEX is fine. Rollback:
--   DROP INDEX IF EXISTS comms_log_account_counterpart_created_idx;
--   DROP INDEX IF EXISTS comms_log_account_logged_idx;
--   ALTER TABLE communications_log
--     DROP COLUMN IF EXISTS logged_at,
--     DROP COLUMN IF EXISTS is_automated,
--     DROP COLUMN IF EXISTS counterpart_address,
--     DROP COLUMN IF EXISTS thread_ref,
--     DROP COLUMN IF EXISTS recipient_address;

ALTER TABLE communications_log
  ADD COLUMN IF NOT EXISTS counterpart_address text,
  ADD COLUMN IF NOT EXISTS thread_ref text,
  ADD COLUMN IF NOT EXISTS recipient_address text;

CREATE INDEX IF NOT EXISTS comms_log_account_counterpart_created_idx
  ON communications_log (account_id, counterpart_address, created_at DESC);

ALTER TABLE communications_log
  ADD COLUMN IF NOT EXISTS logged_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_automated boolean NOT NULL DEFAULT false;

UPDATE communications_log SET logged_at = created_at WHERE logged_at IS NULL;

ALTER TABLE communications_log
  ALTER COLUMN logged_at SET DEFAULT now(),
  ALTER COLUMN logged_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS comms_log_account_logged_idx
  ON communications_log (account_id, logged_at, id);
