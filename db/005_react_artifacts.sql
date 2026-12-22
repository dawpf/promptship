ALTER TABLE versions
  ADD COLUMN web_assets jsonb,
  ADD COLUMN assets_published boolean NOT NULL DEFAULT false;
