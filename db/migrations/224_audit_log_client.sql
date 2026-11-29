-- Migration 224: audit_log.client (TASK-261).
-- Writes made through the MCP endpoint / DovetailsOS service login record which
-- client made them (e.g. 'dovetails-os', 'claude'). trace_id stays a plain uuid.
-- NULL for ordinary browser sessions. Additive.

ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS client text;

-- Rollback:
-- ALTER TABLE audit_log DROP COLUMN IF EXISTS client;
