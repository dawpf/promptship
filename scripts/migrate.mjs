import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  throw new Error("Set DATABASE_URL before running the migration.");
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const directory = new URL("../db/", import.meta.url);
  const migrations = (await readdir(directory))
    .filter((file) => /^\d+_\w+\.sql$/.test(file))
    .sort();
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(18422703)");
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)",
  );
  for (const file of migrations) {
    const migration = await client.query(
      "SELECT 1 FROM schema_migrations WHERE name = $1",
      [file],
    );
    if (migration.rowCount) continue;
    await client.query(await readFile(new URL(file, directory), "utf8"));
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [
      file,
    ]);
  }
  await client.query("COMMIT");
  console.log("PromptShip database is ready.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
