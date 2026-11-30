-- 227_events_since_indexes.sql (TASK-261 review)
--
-- events_since (lib/mcp/tools/events-since.ts) reads three feeds per account,
-- ordered by (created_at, id), every 30 seconds:
--   - workflow_events had no account index at all (only an unprocessed
--     partial index and an entity index): add (account_id, created_at, id).
--   - communications_log is read for inbound rows only: a partial index on
--     (account_id, created_at, id) WHERE direction = 'inbound'.
--   - attention_events already has (account_id, created_at DESC), which a
--     backward scan serves. The workflow anti-join looks it up by
--     (account_id, type, entity_id): add that.
--
-- Additive. The tables are small, so a plain CREATE INDEX (brief write lock)
-- is fine. Rollback:
--   DROP INDEX IF EXISTS workflow_events_account_created_id_idx;
--   DROP INDEX IF EXISTS comms_log_account_inbound_created_id_idx;
--   DROP INDEX IF EXISTS attention_events_account_type_entity_idx;

CREATE INDEX IF NOT EXISTS workflow_events_account_created_id_idx
  ON workflow_events (account_id, created_at, id);

CREATE INDEX IF NOT EXISTS comms_log_account_inbound_created_id_idx
  ON communications_log (account_id, created_at, id)
  WHERE direction = 'inbound';

CREATE INDEX IF NOT EXISTS attention_events_account_type_entity_idx
  ON attention_events (account_id, type, entity_id);
