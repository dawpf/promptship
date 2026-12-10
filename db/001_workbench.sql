CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY,
  owner_hash text NOT NULL,
  title text NOT NULL DEFAULT '未命名项目',
  slug text UNIQUE,
  published_version integer,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS projects_owner_updated
  ON projects (owner_hash, updated_at DESC);

CREATE TABLE IF NOT EXISTS versions (
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number > 0),
  preview_key uuid NOT NULL UNIQUE,
  source jsonb NOT NULL,
  document text NOT NULL,
  digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, number)
);

CREATE TABLE IF NOT EXISTS generations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  prompt text NOT NULL,
  base_version integer,
  version integer,
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, base_version) REFERENCES versions (project_id, number),
  FOREIGN KEY (project_id, version) REFERENCES versions (project_id, number)
);

CREATE UNIQUE INDEX IF NOT EXISTS generations_active_project
  ON generations (project_id) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS generations_project_created
  ON generations (project_id, created_at);

CREATE INDEX IF NOT EXISTS generations_created ON generations (created_at);
