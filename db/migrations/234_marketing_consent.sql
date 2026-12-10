-- Migration 234: separate marketing consent on clients (TASK-273).
-- Service texts (sms_consent) and marketing are different permissions. This
-- one starts off for everyone and only the customer turns it on: the portal
-- checkbox, or a YES reply to our marketing question. STOP turns it off.
-- Down:
--   ALTER TABLE clients DROP COLUMN IF EXISTS marketing_consent,
--     DROP COLUMN IF EXISTS marketing_consent_at,
--     DROP COLUMN IF EXISTS marketing_consent_source,
--     DROP COLUMN IF EXISTS marketing_consent_text;
-- Idempotent.

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS marketing_consent        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_consent_at     timestamptz,
  ADD COLUMN IF NOT EXISTS marketing_consent_source text,
  ADD COLUMN IF NOT EXISTS marketing_consent_text   text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_marketing_consent_source_check') THEN
    ALTER TABLE clients ADD CONSTRAINT clients_marketing_consent_source_check
      CHECK (marketing_consent_source IS NULL
             OR marketing_consent_source IN ('portal', 'sms_yes', 'portal_opt_out', 'sms_stop'));
  END IF;
END $$;
