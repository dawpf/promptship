ALTER TABLE generations DROP CONSTRAINT generations_status_check,
  ADD CONSTRAINT generations_status_check CHECK (status IN ('pending','succeeded','failed','cancelled')),
  ADD COLUMN phase text CHECK (phase IN ('queued','requesting','waiting','correcting','building','saving')),
  ADD COLUMN attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  ADD COLUMN run_after timestamptz,
  ADD COLUMN lease uuid,
  ADD COLUMN request_key uuid,
  ADD COLUMN correction text,
  ADD COLUMN checkpoint bytea,
  ADD COLUMN finished_at timestamptz,
  ADD COLUMN failure_code text;

-- Old synchronous submissions have no phase. Never dispatch them a second time.
CREATE FUNCTION generation_deadline(g generations) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT g.created_at + CASE WHEN g.phase IS NULL THEN interval '2 minutes'
                             ELSE interval '4 minutes' END
$$;

-- Keep quota accounting for older releases during activation and rollback.
DROP TRIGGER generation_call ON generations;
CREATE TRIGGER generation_call AFTER INSERT ON generations
FOR EACH ROW WHEN (NEW.phase IS NULL) EXECUTE FUNCTION record_generation_call();

CREATE TABLE generation_attempts (
  generation_id uuid NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  attempt smallint NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  kind text NOT NULL CHECK (kind IN ('initial','retry','correction','recovery')),
  model text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  duration_ms integer,
  http_status integer,
  request_id text,
  finish_reason text,
  input_tokens integer,
  output_tokens integer,
  outcome text NOT NULL DEFAULT 'running',
  PRIMARY KEY (generation_id, attempt)
);
