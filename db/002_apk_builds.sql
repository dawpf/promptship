CREATE TABLE IF NOT EXISTS apk_builds (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  version integer NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'building', 'ready', 'failed')),
  lease uuid,
  artifact text,
  detail text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, version) REFERENCES versions (project_id, number) ON DELETE CASCADE,
  UNIQUE (project_id, version)
);

CREATE INDEX IF NOT EXISTS apk_builds_queue ON apk_builds (updated_at)
  WHERE status = 'queued';
