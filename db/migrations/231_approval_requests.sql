-- Migration 231: owner-approval requests for risky MCP actions (TASK-267).
-- A risky MCP tool call (customer send, pricing change, delete) is parked here
-- until the owner approves it by notification, screen, or a chat code.
-- Only the SHA-256 code_hash is stored; the raw code never reaches the DB.
--
-- RLS: account-scoped like the rest of ai-fsm. Runtime grants for ai_fsm_web
-- come from scripts/db-provision-runtime.sh, which grants CRUD on every
-- RLS-enabled public table, so none are needed here.
-- Additive.

CREATE TABLE IF NOT EXISTS approval_requests (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  tool_name            TEXT        NOT NULL,
  input                JSONB       NOT NULL,
  risk                 TEXT        NOT NULL CHECK (risk IN ('customer_send', 'pricing', 'delete')),
  summary_title        TEXT        NOT NULL,
  summary_body         TEXT        NOT NULL,
  entity_type          TEXT        NOT NULL,
  entity_id            UUID,
  revision             TEXT,
  requested_by_client  TEXT        NOT NULL,
  requested_by_user    UUID        REFERENCES users(id) ON DELETE SET NULL,
  code_hash            TEXT        NOT NULL,
  failed_code_attempts INT         NOT NULL DEFAULT 0,
  status               TEXT        NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'failed', 'locked')),
  decided_by           UUID        REFERENCES users(id) ON DELETE SET NULL,
  decided_via          TEXT        CHECK (decided_via IN ('notification', 'screen', 'chat_code')),
  result               JSONB,
  error                TEXT,
  expires_at           TIMESTAMPTZ NOT NULL DEFAULT now() + interval '72 hours',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_approval_requests_account_status
  ON approval_requests (account_id, status, created_at DESC);

ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS approval_requests_account ON approval_requests;
CREATE POLICY approval_requests_account ON approval_requests
  USING (account_id = app_account_id())
  WITH CHECK (account_id = app_account_id());

-- Rollback:
-- DROP TABLE IF EXISTS approval_requests;
