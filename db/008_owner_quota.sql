-- Serialize the cutover with reservations from the previous release.
SELECT pg_advisory_xact_lock(18422701);
ALTER TABLE model_calls ADD COLUMN owner_hash text;

-- Migration 006 copied the exact generation timestamp. Only attribute
-- one-to-one matches. Deleted or ambiguous calls expire without an owner.
WITH matched AS (
  SELECT m.called_at, min(p.owner_hash) AS owner_hash
  FROM model_calls m
  JOIN generations g ON g.created_at = m.called_at AND g.phase IS NULL
  JOIN projects p ON p.id = g.project_id
  WHERE m.called_at >= now() - interval '24 hours'
  GROUP BY m.called_at
  HAVING count(*) = 1
)
UPDATE model_calls m SET owner_hash = matched.owner_hash
FROM matched WHERE m.called_at = matched.called_at;

-- Quota must outlive project deletion. Keep no reference to the project.
CREATE OR REPLACE FUNCTION record_generation_call() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO model_calls (called_at, owner_hash)
  SELECT NEW.created_at, owner_hash FROM projects WHERE id = NEW.project_id;
  RETURN NEW;
END;
$$;
