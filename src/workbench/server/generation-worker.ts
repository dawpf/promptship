import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PoolClient } from "pg";
import type { Source } from "./bundle";
import { WorkbenchError } from "./http";
import {
  createIdempotencyKey,
  modelConfig,
  ModelFailure,
  requestContent,
  parseProject,
  type CallStats,
} from "./model";
import { OutputError } from "./react-project";
import {
  database,
  transaction,
  expireGenerations,
  checkQuota,
  saveGeneration,
} from "./repository";

const config = modelConfig();
// run_after is the next attempt time or, while leased, the recovery time.
const leaseTime = "12 seconds";
const owned =
  "id=$1 AND lease=$2 AND status='pending' AND generation_deadline(generations)>clock_timestamp()";
type Job = {
  id: string;
  project_id: string;
  owner_hash: string;
  prompt: string;
  source: Source | null;
  attempts: number;
  correction: string | null;
  request_key: string | null;
  checkpoint: Buffer | null;
  remaining: number;
  lease: string | null;
};

async function claim(client: PoolClient) {
  const {
    rows: [job],
  } =
    await client.query<Job>(`SELECT g.id,g.project_id,p.owner_hash,g.prompt,v.source,g.attempts,g.correction,g.request_key,g.checkpoint,g.lease,
 floor(extract(epoch from generation_deadline(g)-clock_timestamp())*1000)::integer AS remaining
 FROM generations g JOIN projects p ON p.id=g.project_id
 LEFT JOIN versions v ON v.project_id=g.project_id AND v.number=g.base_version
 WHERE g.status='pending' AND g.phase IS NOT NULL AND g.run_after<=now() AND generation_deadline(g)>now()
 ORDER BY g.run_after LIMIT 1 FOR UPDATE OF g SKIP LOCKED`);
  if (!job) return;
  const lease = randomUUID();
  const key = job.request_key ?? createIdempotencyKey();
  if (!job.checkpoint) {
    if (job.lease)
      await client.query(
        "UPDATE generation_attempts SET outcome='interrupted',duration_ms=round(extract(epoch from now()-started_at)*1000) WHERE generation_id=$1 AND outcome='running'",
        [job.id],
      );
    try {
      if (job.attempts >= 3)
        throw new WorkbenchError(503, "生成中断，已达尝试上限，请重试。");
      await checkQuota(client, job.attempts > 0);
    } catch (error) {
      if (!(error instanceof WorkbenchError)) throw error;
      await client.query(
        `UPDATE generations SET status='failed',failure_code=$2,detail=$3,finished_at=now(),
      lease=NULL,request_key=NULL,correction=NULL WHERE id=$1`,
        [job.id, error.status === 429 ? "quota" : "interrupted", error.message],
      );
      return;
    }
    const kind = job.lease
      ? "recovery"
      : !job.attempts
        ? "initial"
        : job.correction && !job.request_key
          ? "correction"
          : "retry";
    job.attempts++;
    await client.query("INSERT INTO model_calls DEFAULT VALUES");
    await client.query(
      "INSERT INTO generation_attempts(generation_id,attempt,kind,model) VALUES($1,$2,$3,$4)",
      [job.id, job.attempts, kind, config.model],
    );
  }
  await client.query(
    `UPDATE generations SET lease=$2,detail=NULL,run_after=now()+$3::interval,phase=$4,attempts=$5,request_key=$6 WHERE id=$1`,
    [
      job.id,
      lease,
      leaseTime,
      job.checkpoint
        ? "building"
        : job.correction
          ? "correcting"
          : "requesting",
      job.attempts,
      key,
    ],
  );
  return { ...job, lease, key };
}
type ActiveJob = NonNullable<Awaited<ReturnType<typeof claim>>>;

async function record(
  client: PoolClient,
  job: ActiveJob,
  stats: CallStats,
  outcome: string,
) {
  await client.query(
    `UPDATE generation_attempts SET outcome=$3,duration_ms=COALESCE($4,duration_ms),
 http_status=COALESCE($5,http_status),request_id=COALESCE($6,request_id),finish_reason=COALESCE($7,finish_reason),
 input_tokens=COALESCE($8,input_tokens),output_tokens=COALESCE($9,output_tokens)
 WHERE generation_id=$1 AND attempt=$2`,
    [
      job.id,
      job.attempts,
      outcome,
      stats.durationMs,
      stats.status,
      stats.requestId,
      stats.finishReason,
      stats.inputTokens,
      stats.outputTokens,
    ],
  );
}

async function reject(
  job: ActiveJob,
  error: ModelFailure,
  stats: CallStats,
  feedback?: string,
) {
  const wait = Math.max(
    error.delayMs,
    1000 * 2 ** (job.attempts - 1) + Math.floor(Math.random() * 500),
  );
  const retry = job.attempts < 3 && error.action !== "fail" && wait < 240000;
  await transaction(async (client) => {
    const result = await client.query(
      `WITH decision AS (
 SELECT id, ($3 AND clock_timestamp()+$4*interval '1 millisecond'<generation_deadline(generations)) AS again
 FROM generations WHERE ${owned} FOR UPDATE)
 UPDATE generations g SET lease=NULL,checkpoint=NULL,
 status=CASE WHEN again THEN 'pending' ELSE 'failed' END,
 phase=CASE WHEN again THEN 'waiting' ELSE phase END,
 run_after=CASE WHEN again THEN clock_timestamp()+$4*interval '1 millisecond' END,
 request_key=CASE WHEN again AND $5 THEN request_key END,
 correction=CASE WHEN again THEN $6 END,
 finished_at=CASE WHEN NOT again THEN clock_timestamp() END,
 failure_code=CASE WHEN NOT again THEN $7 END,
 detail=CASE WHEN again THEN $9 ELSE $8 END
 FROM decision d WHERE g.id=d.id RETURNING again`,
      [
        job.id,
        job.lease,
        retry,
        retry ? wait : 0,
        error.action === "replay",
        error.action === "correct"
          ? `上次输出未通过校验，原因为${error.message} ${feedback ?? ""}。请按原需求和文件规范重新输出修正后的完整项目。`
          : job.correction,
        error.code,
        error.message,
        error.action === "correct"
          ? error.code === "typecheck"
            ? "类型检查未通过，准备纠错"
            : "输出未通过校验，准备纠错"
          : stats.status === 429
            ? "模型服务限流，等待重试"
            : "模型服务暂时不可用，等待重试",
      ],
    );
    if (result.rowCount) await record(client, job, stats, error.code);
  });
}

async function execute(job: ActiveJob, signal: AbortSignal) {
  const stats: CallStats = {};
  let content = job.checkpoint?.toString();
  if (content === undefined) {
    try {
      content = await requestContent(
        job.prompt,
        job.source,
        config,
        job.correction,
        job.key,
        signal,
        stats,
      );
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ModelFailure) return reject(job, error, stats);
      throw error;
    }
    // A durable response can be rebuilt locally without spending another call.
    const checkpoint = Buffer.from(content);
    const saved = await transaction(async (client) => {
      const result = await client.query(
        `UPDATE generations SET phase='building',checkpoint=$3 WHERE ${owned}`,
        [job.id, job.lease, checkpoint],
      );
      if (result.rowCount) await record(client, job, stats, "received");
      return result.rowCount;
    });
    if (!saved) return;
  }
  let bundle;
  try {
    bundle = await parseProject(content, signal);
  } catch (error) {
    if (signal.aborted) return;
    if (!(error instanceof WorkbenchError)) throw error;
    if (error.status === 503)
      return reject(
        job,
        new ModelFailure("validation_infra", error.message, "fail"),
        stats,
      );
    if (error.status !== 502) throw error;
    const diagnostic = error instanceof OutputError ? error.diagnostic : {};
    console.warn(
      "PromptShip model output rejected",
      JSON.stringify({
        generationId: job.id,
        attempt: job.attempts,
        reason: error.message,
        ...diagnostic,
      }),
    );
    return reject(
      job,
      new ModelFailure(
        error instanceof OutputError ? error.stage : "output_format",
        error.message,
        "correct",
      ),
      stats,
      error instanceof OutputError && error.feedback
        ? error.feedback
        : JSON.stringify(diagnostic),
    );
  }
  if (signal.aborted) return;
  if (bundle.risks.length)
    console.info(
      "PromptShip logic risk",
      JSON.stringify({
        generationId: job.id,
        attempt: job.attempts,
        risks: bundle.risks,
      }),
    );
  const saving = await database().query(
    `UPDATE generations SET phase='saving' WHERE ${owned}`,
    [job.id, job.lease],
  );
  if (saving.rowCount)
    await saveGeneration(
      job.owner_hash,
      job.project_id,
      job.id,
      job.lease,
      bundle,
    );
}

function report(error: unknown) {
  console.error(
    "Generation worker error",
    error instanceof Error ? error.name : "unknown",
    error instanceof Error && "code" in error ? error.code : "",
  );
}
async function processJob(job: ActiveJob) {
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(Math.max(1, job.remaining)),
  ]);
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing || signal.aborted) return;
    renewing = true;
    try {
      const result = await database().query(
        `UPDATE generations SET run_after=clock_timestamp()+$3::interval WHERE ${owned}`,
        [job.id, job.lease, leaseTime],
      );
      if (!result.rowCount) controller.abort();
    } catch (error) {
      controller.abort();
      report(error);
    } finally {
      renewing = false;
    }
  }, 2000);
  try {
    await execute(job, signal);
  } catch (error) {
    console.error("Unable to finish generation", job.id, job.attempts);
    report(error);
  } finally {
    clearInterval(timer);
  }
}

let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("SIGINT", () => {
  stopping = true;
});
async function run() {
  while (!stopping) {
    try {
      const job = await transaction(claim);
      if (job) {
        await processJob(job);
        continue;
      }
    } catch (error) {
      report(error);
    }
    await delay(600);
  }
}
async function main() {
  database().on("error", report);
  await database().query(
    "SELECT generation_deadline(generations) FROM generations LIMIT 0",
  );
  if (process.env.NOTIFY_SOCKET)
    execFileSync("/usr/bin/systemd-notify", ["--ready"], {
      env: {
        NODE_ENV: process.env.NODE_ENV,
        NOTIFY_SOCKET: process.env.NOTIFY_SOCKET,
      },
    });
  console.log("PromptShip generation worker ready");
  const sweep = setInterval(() => {
    void transaction((client) => expireGenerations(client)).catch(report);
  }, 5000);
  await Promise.all([run(), run()]);
  clearInterval(sweep);
  await database().end();
}
main().catch((error) => {
  report(error);
  process.exit(1);
});
