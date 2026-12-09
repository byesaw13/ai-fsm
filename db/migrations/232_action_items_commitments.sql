-- Migration 232: commitments on action_items (TASK-267).
-- Claude's management "brains" record the owner's commitments ("call Sarah back
-- Thursday") as action_items with action_type = 'commitment'. A commitment may
-- hang on a client / property / visit, or on nothing at all (entity_type 'none',
-- entity_id NULL), so widen the entity_type check, allow a NULL entity_id and add
-- a free-text notes column. RLS (084) is untouched.
-- Idempotent: safe to run twice. One transaction so the index swap is atomic.

BEGIN;

ALTER TABLE action_items DROP CONSTRAINT IF EXISTS action_items_entity_type_check;
ALTER TABLE action_items
  ADD CONSTRAINT action_items_entity_type_check
  CHECK (entity_type IN ('booking_request', 'estimate', 'job', 'invoice', 'client', 'property', 'visit', 'none'));

ALTER TABLE action_items ALTER COLUMN entity_id DROP NOT NULL;
ALTER TABLE action_items ADD COLUMN IF NOT EXISTS notes TEXT;

-- Several commitments may legitimately be open against one entity, so the
-- one-open-item-per-entity rule must not apply to them. The partial index keeps
-- its original shape plus the commitment exclusion; deposit-request.ts's
-- ON CONFLICT repeats the exclusion so the index is still inferred.
DROP INDEX IF EXISTS action_items_open_unique;
CREATE UNIQUE INDEX action_items_open_unique
  ON action_items (account_id, entity_id, action_type)
  WHERE resolved_at IS NULL AND source_capture_id IS NULL AND action_type <> 'commitment';

COMMIT;

-- Rollback (only works once no commitment rows exist: delete or migrate rows with
-- action_type = 'commitment', entity_type in ('client','property','visit','none')
-- or entity_id IS NULL first):
-- DROP INDEX IF EXISTS action_items_open_unique;
-- CREATE UNIQUE INDEX action_items_open_unique
--   ON action_items (account_id, entity_id, action_type)
--   WHERE resolved_at IS NULL AND source_capture_id IS NULL;
-- ALTER TABLE action_items DROP COLUMN IF EXISTS notes;
-- ALTER TABLE action_items ALTER COLUMN entity_id SET NOT NULL;
-- ALTER TABLE action_items DROP CONSTRAINT IF EXISTS action_items_entity_type_check;
-- ALTER TABLE action_items ADD CONSTRAINT action_items_entity_type_check
--   CHECK (entity_type IN ('booking_request', 'estimate', 'job', 'invoice'));
