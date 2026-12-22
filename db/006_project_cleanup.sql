-- Keep only the rolling cost of model calls, independent of project lifetime.
CREATE TABLE model_calls (called_at timestamptz NOT NULL DEFAULT now());

-- Count first calls from either side of a rolling deployment, including rollback.
CREATE FUNCTION record_generation_call() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO model_calls (called_at) VALUES (NEW.created_at);
  RETURN NEW;
END;
$$;
CREATE TRIGGER generation_call AFTER INSERT ON generations
FOR EACH ROW EXECUTE FUNCTION record_generation_call();

INSERT INTO model_calls (called_at)
SELECT created_at FROM generations WHERE created_at >= now() - interval '24 hours';

-- No FK: these jobs must outlive cascading deletion of the source build.
CREATE TABLE apk_cleanup (
  build_id uuid PRIMARY KEY,
  retry_at timestamptz NOT NULL DEFAULT now()
);
