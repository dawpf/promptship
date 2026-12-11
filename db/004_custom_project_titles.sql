ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS title_is_custom boolean NOT NULL DEFAULT false;
