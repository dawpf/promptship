import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import type {
  ApkBuild,
  Generation,
  Project,
  ProjectListItem,
  Version,
} from "../types";
import { buildBundle, documentFormat, type Source } from "./bundle";
import { WorkbenchError } from "./http";
import { checkPublication, previewUrl, publicationUrl } from "./hosting";
import {
  buildReactProject,
  isReactSource,
  type ReactAssets,
} from "./react-project";

let pool: Pool | undefined;

function database() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new WorkbenchError(503, "项目数据库尚未配置。");
  return (pool ??= new Pool({
    connectionString: dbUrl,
    max: 5,
    connectionTimeoutMillis: 5_000,
  }));
}

async function transaction<T>(run: (client: PoolClient) => Promise<T>) {
  const client = await database().connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

type ProjectRow = Pick<ProjectListItem, "id" | "title"> & {
  public_id: string;
  slug: string | null;
  published_version: number | null;
};

type VersionRow = {
  number: number;
  summary: string;
  preview_key: string;
  created_at: Date;
  has_source: boolean;
};

async function ownedProject(
  client: Pool | PoolClient,
  owner: string,
  projectId: string,
  lock = false,
) {
  const result = await client.query<ProjectRow>(
    "SELECT id, public_id, title, slug, published_version FROM projects WHERE id = $1 AND owner_hash = $2" +
      (lock ? " FOR UPDATE" : ""),
    [projectId, owner],
  );
  const project = result.rows[0];
  if (!project) throw new WorkbenchError(404, "找不到这个项目。");
  return project;
}

function makeVersion(row: VersionRow): Version {
  return {
    number: row.number,
    summary: row.summary,
    previewUrl: previewUrl(row.preview_key),
    createdAt: row.created_at.toISOString(),
    hasSource: row.has_source,
  };
}

export async function listProjects(
  owner: string,
  search = "",
  offset = 0,
): Promise<ProjectListItem[]> {
  return (
    await database().query<ProjectListItem>(
      `SELECT id, title, updated_at AS "updatedAt", published_version AS "publishedVersion",
          (SELECT max(number) FROM versions WHERE project_id = projects.id) AS "latestVersion",
          EXISTS (SELECT 1 FROM generations WHERE project_id = projects.id AND status = 'pending'
                    AND created_at >= now() - interval '2 minutes')
          OR EXISTS (SELECT 1 FROM apk_builds WHERE project_id = projects.id AND
              (status = 'queued' OR (status = 'building' AND updated_at >= now() - interval '12 minutes'))) AS busy
       FROM projects WHERE owner_hash = $1 AND strpos(lower(title), lower($2)) > 0
       ORDER BY updated_at DESC, id DESC LIMIT 40 OFFSET $3`,
      [owner, search, offset],
    )
  ).rows;
}

export async function deleteProject(
  owner: string,
  projectId: string,
  title: unknown,
  confirmation: unknown,
) {
  await transaction(async (client) => {
    const project = await ownedProject(client, owner, projectId, true);
    if (title !== project.title)
      throw new WorkbenchError(409, "项目名称已变化，请重新打开项目列表。");
    if (project.published_version !== null && confirmation !== project.title)
      throw new WorkbenchError(
        409,
        "项目已发布，请重新核对并输入完整项目名称。",
      );
    const pending = await client.query(
      `SELECT 1 FROM generations WHERE project_id=$1 AND status='pending'
        AND created_at >= now() - interval '2 minutes'`,
      [projectId],
    );
    const builds = await client.query(
      `SELECT id, status='queued' OR (status='building' AND updated_at >= now() - interval '12 minutes') AS busy
       FROM apk_builds WHERE project_id=$1 FOR UPDATE`,
      [projectId],
    );
    if (pending.rowCount || builds.rows.some((row) => row.busy))
      throw new WorkbenchError(409, "项目正在生成或打包，请等待完成后再删除。");
    await client.query(
      "INSERT INTO apk_cleanup (build_id) SELECT id FROM apk_builds WHERE project_id=$1",
      [projectId],
    );
    await client.query("DELETE FROM projects WHERE id=$1 AND owner_hash=$2", [
      projectId,
      owner,
    ]);
  });
}

export async function createProject(owner: string): Promise<Project> {
  const id = randomUUID();
  await database().query(
    "INSERT INTO projects (id, owner_hash) VALUES ($1, $2)",
    [id, owner],
  );
  return readProject(owner, id);
}

export async function renameProject(
  owner: string,
  projectId: string,
  title: string,
) {
  const result = await database().query(
    "UPDATE projects SET title = $3, title_is_custom = true, updated_at = now() WHERE id = $1 AND owner_hash = $2",
    [projectId, owner, title],
  );
  if (!result.rowCount) throw new WorkbenchError(404, "找不到这个项目。");
  return readProject(owner, projectId);
}

export async function readProject(
  owner: string,
  projectId: string,
): Promise<Project> {
  const db = database();
  const project = await ownedProject(db, owner, projectId);
  const [versions, builds, generations] = await Promise.all([
    db.query<VersionRow>(
      "SELECT number, preview_key, source->>'summary' AS summary, created_at, web_assets IS NOT NULL AS has_source FROM versions WHERE project_id = $1 ORDER BY number DESC",
      [projectId],
    ),
    db.query<ApkBuild>(
      `SELECT id, version,
              CASE WHEN status = 'building' AND updated_at < now() - interval '12 minutes'
                   THEN 'failed' ELSE status END AS status,
              CASE WHEN status = 'building' AND updated_at < now() - interval '12 minutes'
                   THEN '打包任务已超时，可重新尝试。' ELSE detail END AS detail
         FROM apk_builds WHERE project_id = $1 ORDER BY version DESC`,
      [projectId],
    ),
    db.query<Generation>(
      `SELECT id, prompt, version,
              CASE WHEN status = 'pending' AND created_at < now() - interval '2 minutes'
                   THEN 'failed' ELSE status END AS status,
              CASE WHEN status = 'pending' AND created_at < now() - interval '2 minutes'
                   THEN '上一次生成中断，可以重试。' ELSE detail END AS detail
         FROM generations WHERE project_id = $1 ORDER BY created_at, id`,
      [projectId],
    ),
  ]);
  return {
    id: project.id,
    title: project.title,
    slug: project.slug,
    publishedVersion: project.published_version,
    publishUrl: project.slug
      ? (publicationUrl(project.public_id)?.href ?? null)
      : null,
    versions: versions.rows.map(makeVersion),
    generations: generations.rows,
    builds: builds.rows,
  };
}

async function checkQuota(client: PoolClient) {
  await client.query("SELECT pg_advisory_xact_lock(18422701)");
  const quota = await client.query<{ used: number }>(
    "SELECT count(*)::integer AS used FROM model_calls WHERE called_at >= now() - interval '24 hours'",
  );
  if (quota.rows[0].used >= 60) {
    throw new WorkbenchError(
      429,
      "工作台已达到过去 24 小时的生成次数上限，请稍后重试。",
    );
  }
}

export async function reserveCorrection(generationId: string) {
  await transaction(async (client) => {
    const pending = await client.query(
      "SELECT 1 FROM generations WHERE id=$1 AND status='pending' FOR UPDATE",
      [generationId],
    );
    if (!pending.rowCount)
      throw new WorkbenchError(409, "生成请求已失效，请重试。");
    await checkQuota(client);
    await client.query("INSERT INTO model_calls DEFAULT VALUES");
  });
}

export async function reserveGeneration(
  owner: string,
  projectId: string,
  prompt: string,
  baseVersion: number | null,
  id: string = randomUUID(),
) {
  return transaction(async (client) => {
    await ownedProject(client, owner, projectId, true);
    await client.query(
      `UPDATE generations SET status = 'failed', detail = '上一次生成中断，可以重试。'
       WHERE project_id = $1 AND status = 'pending' AND created_at < now() - interval '2 minutes'`,
      [projectId],
    );
    const busy = await client.query(
      "SELECT 1 FROM generations WHERE project_id = $1 AND status = 'pending'",
      [projectId],
    );
    if (busy.rowCount)
      throw new WorkbenchError(409, "项目正在生成，请等待后再试。");

    const base = await client.query<{ source: Source }>(
      `SELECT source FROM versions WHERE project_id = $1 AND ($2::integer IS NULL OR number = $2)
       ORDER BY number DESC LIMIT 1`,
      [projectId, baseVersion],
    );
    if (baseVersion !== null && !base.rowCount) {
      throw new WorkbenchError(404, "找不到所选版本。");
    }
    if (baseVersion === null && base.rowCount) {
      throw new WorkbenchError(400, "请先选择一个已有版本。");
    }
    await checkQuota(client);
    const reserved = await client.query(
      "INSERT INTO generations (id, project_id, prompt, base_version, status) VALUES ($1, $2, $3, $4, 'pending') ON CONFLICT (id) DO NOTHING",
      [id, projectId, prompt, baseVersion],
    );
    if (!reserved.rowCount)
      throw new WorkbenchError(409, "这次生成已提交，请查看项目状态。");
    return { id, source: base.rows[0]?.source ?? null };
  });
}

export async function saveGeneration(
  owner: string,
  projectId: string,
  generationId: string,
  bundle: Awaited<ReturnType<typeof buildReactProject>>,
) {
  await transaction(async (client) => {
    const project = await ownedProject(client, owner, projectId, true);
    const generation = await client.query(
      "SELECT 1 FROM generations WHERE id = $1 AND project_id = $2 AND status = 'pending'",
      [generationId, projectId],
    );
    if (!generation.rowCount)
      throw new WorkbenchError(409, "生成请求已失效，请重试。");
    const next = await client.query<{ number: number }>(
      "SELECT coalesce(max(number), 0) + 1 AS number FROM versions WHERE project_id = $1",
      [projectId],
    );
    const version = next.rows[0].number;
    let slug = project.slug;
    if (!slug) {
      const preferred = bundle.source.slug;
      await client.query("SELECT pg_advisory_xact_lock(18422702)");
      const taken = await client.query(
        "SELECT 1 FROM projects WHERE slug = $1",
        [preferred],
      );
      slug =
        taken.rowCount ||
        ["promptship", "preview", "www", "api", "admin"].includes(preferred)
          ? "app-" + projectId.replaceAll("-", "")
          : preferred;
    }
    await client.query(
      "INSERT INTO versions (project_id, number, preview_key, source, document, digest, web_assets) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [
        projectId,
        version,
        randomUUID(),
        JSON.stringify(bundle.source),
        bundle.document,
        bundle.digest,
        JSON.stringify(bundle.assets),
      ],
    );
    await client.query(
      "UPDATE generations SET status = 'succeeded', version = $2, detail = $3 WHERE id = $1",
      [generationId, version, bundle.source.summary],
    );
    await client.query(
      "UPDATE projects SET title = CASE WHEN title_is_custom THEN title ELSE $2 END, slug = $3, updated_at = now() WHERE id = $1",
      [projectId, bundle.source.title, slug],
    );
  });
}

export async function failGeneration(generationId: string, detail: string) {
  await database().query(
    "UPDATE generations SET status = 'failed', detail = $2 WHERE id = $1 AND status = 'pending'",
    [generationId, detail],
  );
}

type HostedVersion = {
  document: string;
  source: Source;
  web_assets: ReactAssets | null;
  number: number;
};

function hostedVersion(version: HostedVersion) {
  return {
    number: version.number,
    title: version.source.title,
    assets: version.web_assets,
    document:
      isReactSource(version.source) ||
      version.document.split("\n", 5)[4] === documentFormat
        ? version.document
        : buildBundle(version.source).document,
  };
}

export async function getPreview(key: string) {
  const result = await database().query<HostedVersion>(
    "SELECT number, document, source, web_assets FROM versions WHERE preview_key = $1",
    [key],
  );
  const version = result.rows[0];
  return version ? hostedVersion(version) : null;
}

export async function getPublished(publicId: string) {
  const result = await database().query<HostedVersion>(
    `SELECT versions.number, versions.document, versions.source, versions.web_assets FROM projects
     JOIN versions ON versions.project_id = projects.id AND versions.number = projects.published_version
     WHERE projects.public_id = $1`,
    [publicId],
  );
  const version = result.rows[0];
  return version ? hostedVersion(version) : null;
}

export async function getPreviewAsset(key: string, kind: keyof ReactAssets) {
  const result = await database().query<{ body: string | null }>(
    "SELECT web_assets->>$2 AS body FROM versions WHERE preview_key = $1",
    [key, kind],
  );
  return result.rows[0]?.body ?? null;
}

export async function getPublishedAsset(
  publicId: string,
  version: number,
  kind: keyof ReactAssets,
) {
  const result = await database().query<{ body: string | null }>(
    `SELECT versions.web_assets->>$3 AS body FROM versions
     JOIN projects ON projects.id = versions.project_id
     WHERE projects.public_id = $1 AND versions.number = $2 AND versions.assets_published`,
    [publicId, version, kind],
  );
  return result.rows[0]?.body ?? null;
}

export async function getVersionSource(
  owner: string,
  projectId: string,
  version: number,
) {
  const result = await database().query<{ source: Source }>(
    `SELECT versions.source FROM versions
     JOIN projects ON projects.id = versions.project_id
     WHERE projects.id = $1 AND projects.owner_hash = $2 AND versions.number = $3`,
    [projectId, owner, version],
  );
  const source = result.rows[0]?.source;
  if (!source || !isReactSource(source)) {
    throw new WorkbenchError(404, "这个版本没有可下载的 React 源码。");
  }
  return source;
}

export async function publishVersion(
  owner: string,
  projectId: string,
  version: number,
) {
  const db = database();
  const project = await ownedProject(db, owner, projectId);
  const url = publicationUrl(project.public_id);
  if (!url) throw new WorkbenchError(503, "独立发布域名尚未配置。");
  const exists = await db.query(
    "SELECT 1 FROM versions WHERE project_id = $1 AND number = $2",
    [projectId, version],
  );
  if (!exists.rowCount) throw new WorkbenchError(404, "找不到所选版本。");

  try {
    if (!(await checkPublication(url))) {
      throw new Error("Publish probe did not match");
    }
  } catch {
    throw new WorkbenchError(
      503,
      "应用域名或 HTTPS 尚未就绪，稍后可重新发布。",
    );
  }
  await transaction(async (client) => {
    await ownedProject(client, owner, projectId, true);
    await client.query(
      "UPDATE versions SET assets_published = true WHERE project_id = $1 AND number = $2 AND web_assets IS NOT NULL",
      [projectId, version],
    );
    await client.query(
      "UPDATE projects SET published_version = $2, updated_at = now() WHERE id = $1",
      [projectId, version],
    );
  });
  return readProject(owner, projectId);
}

export async function queueApk(
  owner: string,
  projectId: string,
  version: number,
) {
  if (!process.env.PROMPTSHIP_APK_DIR) {
    throw new WorkbenchError(503, "Android 打包服务尚未配置。");
  }
  await transaction(async (client) => {
    await ownedProject(client, owner, projectId, true);
    const target = await client.query(
      "SELECT 1 FROM versions WHERE project_id = $1 AND number = $2",
      [projectId, version],
    );
    if (!target.rowCount) throw new WorkbenchError(404, "找不到所选版本。");
    await client.query(
      `INSERT INTO apk_builds (id, project_id, version, status) VALUES ($1, $2, $3, 'queued')
       ON CONFLICT (project_id, version) DO UPDATE SET status = 'queued', lease = NULL, detail = NULL, updated_at = now()
       WHERE apk_builds.status = 'failed'
          OR (apk_builds.status = 'building' AND apk_builds.updated_at < now() - interval '12 minutes')`,
      [randomUUID(), projectId, version],
    );
  });
  return readProject(owner, projectId);
}

export async function getApk(
  owner: string,
  projectId: string,
  buildId: string,
) {
  const db = database();
  const project = await ownedProject(db, owner, projectId);
  const result = await db.query<{ version: number; artifact: string }>(
    "SELECT version, artifact FROM apk_builds WHERE project_id = $1 AND id = $2 AND status = 'ready'",
    [projectId, buildId],
  );
  const build = result.rows[0];
  if (
    !build ||
    !build.artifact ||
    !/^[0-9a-f-]{36}-[0-9a-f-]{36}\.apk$/.test(build.artifact)
  ) {
    throw new WorkbenchError(404, "安装包尚未就绪。");
  }
  return {
    ...build,
    filename: (project.slug ?? "promptship") + "-v" + build.version + ".apk",
  };
}
