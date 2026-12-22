ALTER TABLE generations ADD COLUMN retry_started_at timestamptz;

-- Retrying the identical input never inserts a generation or changes its
-- original creation time (the timestamp used by quota accounting).
CREATE OR REPLACE FUNCTION generation_deadline(g generations) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT coalesce(g.retry_started_at, g.created_at) +
    CASE WHEN g.phase IS NULL THEN interval '2 minutes' ELSE interval '4 minutes' END
$$;

CREATE TABLE sandbox_builds (
  id uuid PRIMARY KEY,
  generation_id uuid NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  attempt smallint NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  details jsonb NOT NULL,
  snapshot jsonb,
  UNIQUE (generation_id, attempt)
);
