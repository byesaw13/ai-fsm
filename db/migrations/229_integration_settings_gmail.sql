-- 229_integration_settings_gmail.sql (TASK-264)
--
-- Allow provider 'gmail' in integration_settings (migration 119 only allowed
-- 'square'). No new table: the Gmail connection is one row per account
-- (config {email, history_id, connected_by}, secrets = encrypted refresh token).
--
-- Additive (widens a CHECK). Rollback (after deleting any gmail rows):
--   ALTER TABLE integration_settings DROP CONSTRAINT integration_settings_provider_check;
--   ALTER TABLE integration_settings ADD CONSTRAINT integration_settings_provider_check
--     CHECK (provider IN ('square'));

ALTER TABLE integration_settings DROP CONSTRAINT IF EXISTS integration_settings_provider_check;
ALTER TABLE integration_settings ADD CONSTRAINT integration_settings_provider_check
  CHECK (provider IN ('square', 'gmail'));
