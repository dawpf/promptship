import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL first.");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const id = process.argv[2];
  if (id) {
    console.table(
      (
        await client.query(
          `SELECT g.id,g.status,g.phase,g.failure_code,a.attempt,a.kind,a.model,a.started_at,
    a.duration_ms,a.http_status,a.request_id,a.finish_reason,a.input_tokens,a.output_tokens,a.outcome
    FROM generations g LEFT JOIN generation_attempts a ON a.generation_id=g.id
    WHERE g.id=$1 ORDER BY a.attempt`,
          [id],
        )
      ).rows,
    );
  } else {
    console.log(
      "近 24 小时提交且仍保留的异步任务，成功率排除进行中和已停止的任务",
    );
    console.table(
      (
        await client.query(`WITH jobs AS (
      SELECT g.*, extract(epoch FROM finished_at-created_at) AS seconds,
        status='succeeded' AS ok, status IN ('succeeded','failed') AS done,
        EXISTS (SELECT 1 FROM generations old WHERE old.project_id=g.project_id
          AND old.status='failed' AND old.prompt=g.prompt AND old.base_version IS NOT DISTINCT FROM g.base_version
          AND old.created_at<g.created_at AND old.created_at>=g.created_at-interval '10 minutes') AS resubmitted
      FROM generations g WHERE phase IS NOT NULL AND created_at>=now()-interval '24 hours')
    SELECT count(*) AS total, count(*) FILTER(WHERE status='pending') AS pending,
      count(*) FILTER(WHERE status='cancelled') AS cancelled,
      count(*) FILTER(WHERE status='failed') AS failed,
      count(*) FILTER(WHERE ok) AS succeeded,
      round(100*avg((ok AND attempts=1)::int) FILTER(WHERE done),1) AS first_pct,
      round(100*avg(ok::int) FILTER(WHERE done),1) AS final_pct,
      count(*) FILTER(WHERE ok AND attempts>1) AS recovered,
      count(*) FILTER(WHERE resubmitted) AS repeated_after_failure,
      round(avg(seconds) FILTER(WHERE done),1) AS avg_s,
      round((percentile_cont(.95) WITHIN GROUP (ORDER BY seconds) FILTER(WHERE done))::numeric,1) AS p95_s,
      round(avg(attempts) FILTER(WHERE done),2) AS avg_calls
    FROM jobs`)
      ).rows,
    );
    console.table(
      (
        await client.query(`SELECT a.model,a.kind,a.outcome,a.http_status,a.finish_reason,count(*) AS calls,
    round(avg(a.duration_ms)) AS avg_ms,sum(a.input_tokens) AS input_tokens,sum(a.output_tokens) AS output_tokens
    FROM generation_attempts a JOIN generations g ON g.id=a.generation_id
    WHERE g.created_at>=now()-interval '24 hours' GROUP BY 1,2,3,4,5 ORDER BY 1,2,3`)
      ).rows,
    );
    console.log(
      "近 24 小时校验失败的任务，按每种原因去重。同一任务可能有多种原因。",
    );
    console.table(
      (
        await client.query(`SELECT a.outcome,
      count(DISTINCT g.id) AS affected,
      count(DISTINCT g.id) FILTER (WHERE g.status='succeeded') AS recovered,
      count(DISTINCT g.id) FILTER (WHERE g.status='failed') AS failed
      FROM generation_attempts a JOIN generations g ON g.id=a.generation_id
      WHERE g.created_at>=now()-interval '24 hours'
        AND a.outcome IN ('output_format','output_files','typecheck','build','validation_infra')
      GROUP BY a.outcome ORDER BY a.outcome`)
      ).rows,
    );
    console.table(
      (
        await client.query(`SELECT failure_code,count(*) AS failures FROM generations
    WHERE created_at>=now()-interval '24 hours' AND phase IS NOT NULL AND status='failed' GROUP BY failure_code`)
      ).rows,
    );
  }
  await client.query("COMMIT");
} finally {
  await client.end();
}
