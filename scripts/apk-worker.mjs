import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";

const { DATABASE_URL: url, PROMPTSHIP_APK_DIR: artifacts } = process.env;
if (!url || !artifacts)
  throw new Error("Set DATABASE_URL and PROMPTSHIP_APK_DIR.");
const signingValues = [
  process.env.PROMPTSHIP_APK_SIGNING_KEYSTORE,
  process.env.PROMPTSHIP_APK_SIGNING_STORE_PASSWORD,
  process.env.PROMPTSHIP_APK_SIGNING_ALIAS,
  process.env.PROMPTSHIP_APK_SIGNING_KEY_PASSWORD,
];
const release = signingValues.every(Boolean);
if (
  !release &&
  (signingValues.some(Boolean) || process.env.NODE_ENV === "production")
)
  throw new Error("Configure all four APK signing values for the worker.");
const variant = release ? "release" : "debug";
const pool = new pg.Pool({ connectionString: url, max: 1 });
const command = promisify(execFile);
const template = fileURLToPath(new URL("../android/", import.meta.url));
const templateFiles = [
  "settings.gradle.kts",
  "gradlew",
  "gradle/wrapper",
  "app/build.gradle.kts",
  "app/src/main",
];
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopping = true;
  });
}

async function claim() {
  const lease = randomUUID();
  const result = await pool.query(
    `WITH picked AS (
       SELECT id FROM apk_builds WHERE status = 'queued'
       ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 1
     )
     UPDATE apk_builds b SET status = 'building', lease = $1, updated_at = now()
       FROM picked, versions v
       WHERE b.id = picked.id AND v.project_id = b.project_id AND v.number = b.version
       RETURNING b.id, b.project_id, b.version, b.lease, v.document, v.digest, v.source->>'title' AS title`,
    [lease],
  );
  return result.rows[0];
}

async function build(job) {
  const temp = await mkdtemp(join(tmpdir(), "promptship-apk-"));
  const artifact = job.id + "-" + job.lease + ".apk";
  const candidate = join(artifacts, artifact + ".tmp");
  try {
    if (
      createHash("sha256").update(job.document).digest("hex") !== job.digest
    ) {
      throw new Error("Artifact digest mismatch");
    }
    for (const file of templateFiles) {
      await cp(join(template, file), join(temp, file), { recursive: true });
    }
    const assets = join(temp, "app/src/main/assets");
    await mkdir(assets, { recursive: true });
    await writeFile(join(assets, "index.html"), job.document);
    const appId = "dev.promptship.p" + job.project_id.replaceAll("-", "");
    const label =
      job.title
        .replace(/^[@?]+/, "")
        .replace(/\p{Cc}/gu, "")
        .trim() || "PromptShip";
    await command(
      "sh",
      [
        "gradlew",
        release ? ":app:assembleRelease" : ":app:assembleDebug",
        "--no-daemon",
        "-PpromptshipAppId=" + appId,
        "-PpromptshipVersion=" + job.version,
        "-PpromptshipTitle=" + label,
      ],
      { cwd: temp, timeout: 8 * 60_000, maxBuffer: 8 * 1024 * 1024 },
    );
    await cp(
      join(temp, "app/build/outputs/apk", variant, "app-" + variant + ".apk"),
      candidate,
    );
    await rename(candidate, join(artifacts, artifact));
    const result = await pool.query(
      "UPDATE apk_builds SET status = 'ready', artifact = $3, updated_at = now() WHERE id = $1 AND lease = $2",
      [job.id, job.lease, artifact],
    );
    if (!result.rowCount) await rm(join(artifacts, artifact), { force: true });
  } catch (error) {
    console.error(
      "PromptShip APK build failed",
      job.id,
      error instanceof Error ? error.name : "UnknownError",
    );
    await pool.query(
      "UPDATE apk_builds SET status = 'failed', detail = $3, updated_at = now() WHERE id = $1 AND lease = $2",
      [job.id, job.lease, "Android 打包失败，可重新尝试。"],
    );
  } finally {
    await rm(candidate, { force: true });
    await rm(temp, { recursive: true, force: true });
  }
}

// Clean only files produced by the deleted builds, including abandoned leases.
async function cleanDeletedBuilds() {
  const { rows } = await pool.query(
    "SELECT build_id FROM apk_cleanup WHERE retry_at<=now() ORDER BY retry_at LIMIT 20",
  );
  if (!rows.length) return;
  let names;
  for (const { build_id: id } of rows) {
    try {
      names ??= await readdir(artifacts);
      for (const name of names) {
        if (
          name.startsWith(id + "-") &&
          /^[a-f0-9-]{36}\.apk(?:\.tmp)?$/.test(name.slice(id.length + 1))
        )
          await rm(join(artifacts, name), { force: true });
      }
      await pool.query("DELETE FROM apk_cleanup WHERE build_id=$1", [id]);
    } catch (error) {
      console.error("PromptShip APK cleanup failed", id, error.code);
      await pool.query(
        "UPDATE apk_cleanup SET retry_at=now()+interval '1 minute' WHERE build_id=$1",
        [id],
      );
    }
  }
}

try {
  await mkdir(artifacts, { recursive: true });
  console.log("PromptShip APK worker is ready.");
  let nextPrune = 0;
  while (!stopping) {
    if (Date.now() >= nextPrune) {
      await pool.query(
        "DELETE FROM model_calls WHERE called_at < now() - interval '24 hours'",
      );
      await pool.query(
        "UPDATE sandbox_builds b SET snapshot=NULL FROM generations g WHERE g.id=b.generation_id AND b.snapshot IS NOT NULL AND g.created_at <= now()-interval '24 hours'",
      );
      nextPrune = Date.now() + 60_000;
    }
    await cleanDeletedBuilds();
    const job = await claim();
    if (job) await build(job);
    else await delay(1_500);
  }
} finally {
  await pool.end();
}
