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
-- Additive. The table is small, so a plain CREATE INDEX is fine. Rollback:
--   DROP INDEX IF EXISTS comms_log_account_counterpart_created_idx;
--   ALTER TABLE communications_log
--     DROP COLUMN IF EXISTS counterpart_address,
--     DROP COLUMN IF EXISTS thread_ref,
--     DROP COLUMN IF EXISTS recipient_address;

ALTER TABLE communications_log
  ADD COLUMN IF NOT EXISTS counterpart_address text,
  ADD COLUMN IF NOT EXISTS thread_ref text,
  ADD COLUMN IF NOT EXISTS recipient_address text;

CREATE INDEX IF NOT EXISTS comms_log_account_counterpart_created_idx
  ON communications_log (account_id, counterpart_address, created_at DESC);
