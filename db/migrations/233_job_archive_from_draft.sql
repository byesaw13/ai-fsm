-- Migration 233: a draft or quoted job may be archived (TASK-269).
-- Archive sets a job to 'cancelled' (restorable: cancelled -> draft). Until now
-- the database allowed 'cancelled' only from scheduled or in_progress, so a
-- duplicate draft (TASK-268: one text made several jobs) could only be
-- hard-deleted. This adds draft -> cancelled and quoted -> cancelled at the
-- database floor. The app's own transition table (packages/domain
-- jobTransitions) is unchanged, so no new buttons appear; only the archive and
-- merge routes use these edges.
-- Down: re-run the 004 definition (the same function without the two edges).
-- Idempotent.

create or replace function validate_job_transition()
returns trigger language plpgsql as $$
declare
  allowed text[];
begin
  if new.status = old.status then
    return new;
  end if;

  allowed := case old.status
    when 'draft'       then array['quoted', 'scheduled', 'cancelled']
    when 'quoted'      then array['scheduled', 'draft', 'cancelled']
    when 'scheduled'   then array['in_progress', 'cancelled']
    when 'in_progress' then array['completed', 'cancelled']
    when 'completed'   then array['invoiced']
    when 'invoiced'    then array[]::text[]   -- terminal
    when 'cancelled'   then array['draft']
    else                    array[]::text[]
  end;

  if not (new.status = any(allowed)) then
    raise exception
      'invalid job transition: % → % (allowed: %)',
      old.status, new.status, array_to_string(allowed, ', ')
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;
