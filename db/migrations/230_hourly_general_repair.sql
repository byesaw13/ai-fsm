-- TASK-266: General repair — hourly (owner decision 2026-12-04).
-- The catalog had no small or hourly repair service, so a one-hour patch could
-- only land on a project minimum (9005 at $750, 9099 at $395). The AI draft
-- prices per_hour services at the account's labor_billing_cents_per_hour x
-- hours (quarter hours, one hour minimum); the cents here are display copies
-- of the rate at the time of this migration.
-- Reverse: DELETE FROM price_book WHERE code = '1018';

INSERT INTO price_book (
  code, name, category, tier, price_min_cents, price_max_cents, default_price_cents,
  unit_type, pricing_method, description, scope_description, notes,
  default_labor_hours, labor_hours_low, labor_hours_typical, labor_hours_high,
  requires_materials, material_inclusion
) VALUES (
  '1018', 'General repair — hourly', 'general_repairs', 'core', 11500, NULL, 11500,
  'per_hour', 'hourly',
  'Small repairs and odd jobs billed by the hour on site: one-hour minimum, then quarter hours.',
  'Set scope_values.hours to realistic on-site hours. Use when no specific catalog service fits, or when the only fit is a project-sized minimum far larger than the work.',
  'Billed at the hourly labor rate in pricing settings. Materials are billed separately as named products.',
  1, 1, 1, 3,
  false, 'billed_separately'
)
ON CONFLICT (code) DO NOTHING;

-- An "Hours on site" field on the general-repairs scope template, so the
-- estimate screen keeps the draft's hours for 1018 and the owner can change them.
-- Reverse: DELETE FROM scope_components WHERE key = 'hours'
--   AND template_id IN (SELECT id FROM scope_templates WHERE category = 'general_repairs');
INSERT INTO scope_components (template_id, key, label, unit, input_type, required, sort_order)
SELECT id, 'hours', 'Hours on site (hourly repair)', 'hours', 'number', false, 3
FROM scope_templates
WHERE category = 'general_repairs'
ON CONFLICT (template_id, key) DO NOTHING;
