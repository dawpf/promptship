import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdir, writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { unzipSync, strFromU8 } from "fflate";
import pg from "pg";
import { artifactContent, checkTaskReload } from "./test-generated.mjs";
import { checkRecords } from "./test-records.mjs";
import { travelBudgetFixture } from "./travel-budget-fixture.mjs";

const databaseUrl = process.env.PROMPTSHIP_TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error(
    "Set PROMPTSHIP_TEST_DATABASE_URL to a migrated test database.",
  );
const port = process.env.PROMPTSHIP_TEST_PORT ?? "4180";
const workspaceOrigin = "http://127.0.0.1:" + port;
const workspace = workspaceOrigin + "/promptship";
const gateway = createServer((request, response) => {
  const upstream = get(
    workspace + request.url,
    {
      headers: { Host: request.headers.host },
      signal: AbortSignal.timeout(5_000),
    },
    (result) => {
      response.writeHead(result.statusCode, result.headers);
      result.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502).end();
    else if (!response.writableEnded) response.destroy();
  });
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const apps = "http://127.0.0.1:" + gateway.address().port;
const fixture = new URL("./model-fixture.mjs", import.meta.url).href;
const apkDirectory = process.env.PROMPTSHIP_TEST_APK_DIR ?? "";
const options = {
  cwd: fileURLToPath(new URL("../", import.meta.url)),
  env: {
    ...process.env,
    DATABASE_URL: databaseUrl,
    PROMPTSHIP_MODEL_API_KEY: "fixture",
    PROMPTSHIP_MODEL_ID: "fixture",
    PROMPTSHIP_ORIGIN: workspaceOrigin,
    PROMPTSHIP_APPS_ORIGIN: apps,
    PROMPTSHIP_APK_DIR: apkDirectory,
  },
  stdio: ["ignore", "pipe", "pipe"],
};
function startWorker() {
  const child = spawn(
    process.execPath,
    ["--import", fixture, ".next/generation-worker.cjs"],
    options,
  );
  collect(child);
  return child;
}
const server = spawn(
  process.execPath,
  [
    "--import",
    fixture,
    "node_modules/next/dist/bin/next",
    "start",
    "--hostname",
    "127.0.0.1",
    "--port",
    port,
  ],
  options,
);
let output = "";
function collect(child) {
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += chunk;
    });
}
collect(server);
let worker = startWorker();
let cookie = "";
async function waitForGeneration(
  path,
  id,
  until = (g) => g.status !== "pending",
) {
  for (let i = 0; i < 200; i++) {
    const latest = await (await request(path)).json();
    const generation = latest.generations.find((g) => g.id === id);
    assert.ok(generation);
    if (until(generation)) return latest;
    await delay(100);
  }
  throw new Error("Generation did not reach the expected state");
}
async function generate(path, body, status = "succeeded") {
  const generationId = randomUUID();
  const response = await request(path + "/generate", "POST", {
    ...body,
    generationId,
  });
  assert.equal(response.status, 202);
  const project = await waitForGeneration(path, generationId);
  assert.equal(project.generations.at(-1).status, status, body.prompt);
  return project;
}

async function request(
  path,
  method = "GET",
  body,
  origin = workspaceOrigin,
  credential = cookie,
) {
  const response = await fetch(workspace + path, {
    method,
    headers: {
      Origin: origin,
      Cookie: credential,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(12_000),
  }).catch((cause) => {
    throw new Error(method + " " + path + " failed", { cause });
  });
  return response;
}

try {
  let ready = false;
  for (let i = 0; i < 50 && server.exitCode === null; i++) {
    try {
      ready = (await request("/healthz")).ok;
    } catch {
      // Wait for the local fixture server to start.
    }
    if (ready) break;
    await delay(200);
  }
  assert.equal(ready, true, "Fixture server did not become ready");

  const created = await request("/api/projects", "POST");
  assert.equal(created.status, 201);
  cookie = created.headers.get("set-cookie").split(";")[0];
  const project = await created.json();
  const path = "/api/projects/" + project.id;
  assert.equal(
    (await request(path, "GET", undefined, workspaceOrigin, "")).status,
    404,
  );
  assert.equal(
    (await request(path, "PATCH", { title: "其他项目" }, workspaceOrigin, ""))
      .status,
    404,
  );
  assert.equal((await request(path, "PATCH", { title: "  " })).status, 400);
  assert.equal(
    (
      await request(
        path + "/generate",
        "POST",
        { prompt: "a", baseVersion: null },
        "https://other.example",
      )
    ).status,
    403,
  );

  const slug = "test-" + randomBytes(5).toString("hex");
  const generationId = randomUUID();
  const v1Input = {
    prompt: "生成预算器 " + slug,
    baseVersion: null,
    generationId,
  };
  const parallel = await Promise.all([
    request(path + "/generate", "POST", v1Input),
    request(path + "/generate", "POST", v1Input),
  ]);
  assert.deepEqual(
    parallel.map((response) => response.status).sort(),
    [202, 409],
  );
  const first = await waitForGeneration(path, generationId);
  assert.equal(first.versions[0].number, 1);
  assert.equal(first.versions[0].hasSource, true);
  assert.equal(first.generations[0].id, generationId);
  assert.equal(
    (await request(path + "/generate", "POST", { ...v1Input, baseVersion: 1 }))
      .status,
    409,
  );
  const previewUrl = first.versions[0].previewUrl;
  const preview = await fetch(previewUrl);
  assert.equal(preview.status, 200);
  assert.match(
    await preview.text(),
    /<iframe sandbox="allow-scripts allow-forms"/,
  );
  assert.equal((await fetch(previewUrl + "/other")).status, 404);
  assert.equal(
    (await fetch(workspace + new URL(previewUrl).pathname)).status,
    404,
  );
  const previewDocument = await fetch(previewUrl + "/document");
  assert.equal(previewDocument.status, 200);
  assert.match(
    previewDocument.headers.get("content-security-policy"),
    /^sandbox allow-scripts allow-forms;/,
  );
  const firstDocument = await previewDocument.text();
  assert.match(firstDocument, /\/assets\/application\.js/);
  const previewJs = await fetch(previewUrl + "/assets/application.js");
  assert.equal(previewJs.status, 200);
  assert.equal(previewJs.headers.get("access-control-allow-origin"), "*");
  const firstJs = await previewJs.text();
  const archivePath = (version) => path + "/versions/" + version + "/source";
  const zipResponse = await request(archivePath(1));
  assert.equal(zipResponse.status, 200);
  assert.match(zipResponse.headers.get("content-disposition"), /-v1\.zip/);
  assert.match(zipResponse.headers.get("cache-control"), /private, no-store/);
  const firstZip = unzipSync(new Uint8Array(await zipResponse.arrayBuffer()));
  for (const name of [
    "package.json",
    "package-lock.json",
    "index.html",
    "src/main.tsx",
    "src/App.tsx",
    "src/styles/app.css",
  ]) {
    assert.ok(firstZip[name], "Archive includes " + name);
  }
  const manifest = JSON.parse(strFromU8(firstZip["package.json"]));
  assert.equal(manifest.scripts.typecheck, "tsc --noEmit");
  const compilerOptions = JSON.parse(
    strFromU8(firstZip["tsconfig.json"]),
  ).compilerOptions;
  const checkSource = (source) =>
    JSON.parse(
      execFileSync(process.execPath, ["scripts/check-project.mjs"], {
        input: JSON.stringify({
          compilerOptions,
          files: {
            "src/App.tsx": source,
            "src/promptship.d.ts": strFromU8(firstZip["src/promptship.d.ts"]),
          },
        }),
        encoding: "utf8",
      }),
    );
  const risky = checkSource(`
    import {useState} from "react";
    export function Rows(){
      const [items,setItems]=useState(["a","b"]);
      items.sort();
      return items.filter(Boolean).map((x,i)=><button key={i} onClick={()=>setItems(items.slice(i))}>{x}</button>);
    }`);
  assert.deepEqual(risky.issues, []);
  assert.deepEqual(risky.risks.sort(), [
    "index_action",
    "index_key",
    "state_mutation",
  ]);
  const safe = checkSource(`
    import icon from "./icon.svg";
    const items=[{id:"1"}];
    export default function Rows(){
      return [...items].sort().map(item=><img key={item.id} src={icon} alt="@ts-ignore" />);
    }`);
  assert.deepEqual(safe, { issues: [], risks: [] });
  const ignored = checkSource(
    "// @ts-nocheck\nexport const example:number='bad'",
  );
  assert.equal(ignored.issues[0].code, "directive");
  const restricted = checkSource(
    'import fs from "node:fs"; export default fs;',
  );
  assert.ok(restricted.issues.some((issue) => issue.code === "TS2307"));

  assert.equal(manifest.scripts.build, "npm run typecheck && vite build");
  assert.equal(compilerOptions.strict, true);
  assert.match(strFromU8(firstZip["src/components/Revision.tsx"]), /版本 1/);
  assert.equal(
    (await request(archivePath(1), "GET", undefined, workspaceOrigin, ""))
      .status,
    404,
  );
  assert.equal((await request(archivePath(9))).status, 404);
  const otherOwner = await request(
    "/api/projects",
    "POST",
    undefined,
    workspaceOrigin,
    "",
  );
  assert.equal(otherOwner.status, 201);
  const extra = await otherOwner.json();
  const otherCookie = otherOwner.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await request(
        archivePath(1),
        "GET",
        undefined,
        workspaceOrigin,
        otherCookie,
      )
    ).status,
    404,
  );

  const published = await request(path + "/publish", "POST", { version: 1 });
  assert.equal(
    published.status,
    200,
    "V1 publish failed: " + (await published.clone().text()),
  );
  const live = (await published.json()).publishUrl;
  assert.match(
    live,
    new RegExp("^" + apps.replaceAll(".", "\\.") + "/p/[0-9a-f-]{36}$"),
  );
  assert.ok(!live.includes(project.id));
  const shell = await fetch(live);
  assert.equal(shell.status, 200);
  assert.match(
    await shell.text(),
    /<iframe sandbox="allow-scripts allow-forms"/,
  );
  const raw = await fetch(live + "/document");
  assert.match(
    raw.headers.get("content-security-policy"),
    /^sandbox allow-scripts allow-forms;/,
  );
  const firstLiveDocument = await raw.text();
  assert.match(firstLiveDocument, /\/assets\/1\/application\.js/);
  assert.equal(
    await (await fetch(live + "/assets/1/application.js")).text(),
    firstJs,
  );
  assert.equal((await fetch(apps + "/api/projects")).status, 404);
  assert.equal((await fetch(apps + "/p/invalid")).status, 404);
  assert.equal((await fetch(workspace + new URL(live).pathname)).status, 404);

  for (const [prompt, expected] of [
    ["模拟密钥无效", "模型服务拒绝了 API Key，请检查服务端配置。"],
    ["模拟额度不足", "模型服务额度不足，请检查 API 账户余额。"],
    ["模拟模型只返回说明", "模型没有返回可读取的应用内容，请重试。"],
  ]) {
    const rejected = await generate(
      path,
      {
        prompt,
        baseVersion: 1,
      },
      "failed",
    );
    assert.equal(rejected.generations.at(-1).detail, expected);
    const unchanged = await (await request(path)).json();
    assert.equal(unchanged.versions.length, 1);
    assert.equal(unchanged.publishedVersion, 1);
    assert.equal(
      await (await fetch(live + "/document")).text(),
      firstLiveDocument,
    );
    assert.ok(
      unchanged.generations.some(
        (generation) =>
          generation.prompt === prompt && generation.status === "failed",
      ),
    );
  }

  const invalid = await generate(
    path,
    {
      prompt: "故障",
      baseVersion: 1,
    },
    "failed",
  );
  assert.equal(invalid.generations.at(-1).attempts, 3);
  assert.equal(
    await (await fetch(live + "/document")).text(),
    firstLiveDocument,
  );
  const renamed = await request(path, "PATCH", { title: "  我的旅行预算  " });
  assert.equal(renamed.status, 200);
  const renamedProject = await renamed.json();
  assert.equal(renamedProject.title, "我的旅行预算");
  assert.equal(renamedProject.publishUrl, live);
  assert.deepEqual(renamedProject.versions, first.versions);
  const second = await generate(path, {
    prompt: "更新",
    baseVersion: 1,
  });
  assert.equal(second.versions[0].number, 2);
  assert.equal(second.title, "我的旅行预算");
  assert.equal(second.publishedVersion, 1);
  assert.equal(
    await (await fetch(live + "/document")).text(),
    firstLiveDocument,
  );
  assert.equal((await fetch(live + "/assets/2/application.js")).status, 404);
  const secondZip = unzipSync(
    new Uint8Array(await (await request(archivePath(2))).arrayBuffer()),
  );
  assert.match(strFromU8(secondZip["src/components/Revision.tsx"]), /版本 2/);
  assert.equal(
    strFromU8(
      unzipSync(
        new Uint8Array(await (await request(archivePath(1))).arrayBuffer()),
      )["src/components/Revision.tsx"],
    ),
    strFromU8(firstZip["src/components/Revision.tsx"]),
  );
  if (apkDirectory) {
    const queued = await request(path + "/apk", "POST", { version: 2 });
    assert.equal(queued.status, 202);
    const appended = (await queued.json()).builds[0];
    const repeated = await request(path + "/apk", "POST", { version: 2 });
    assert.equal((await repeated.json()).builds[0].id, appended.id);
    let build;
    for (let i = 0; i < 90; i++) {
      build = (await (await request(path)).json()).builds[0];
      if (build.status === "ready" || build.status === "failed") break;
      await delay(2_000);
    }
    assert.equal(build.status, "ready", build.detail ?? "APK build timed out");
    const apkPath = path + "/apk/" + build.id;
    assert.equal(
      (await request(apkPath, "GET", undefined, workspaceOrigin, "")).status,
      404,
    );
    const apk = await request(apkPath);
    assert.equal(apk.status, 200);
    assert.match(apk.headers.get("content-disposition"), /-v2\.apk/);
    const localApk = join(apkDirectory, "v2-smoke.apk");
    await writeFile(localApk, new Uint8Array(await apk.arrayBuffer()));
    const embedded = execFileSync(
      "unzip",
      ["-p", localApk, "assets/index.html"],
      { encoding: "utf8" },
    );
    assert.equal(
      Buffer.from(
        /<script type="text\/plain">([^<]+)<\/script>/.exec(embedded)[1],
        "base64",
      ).toString(),
      await (
        await fetch(second.versions[0].previewUrl + "/assets/application.js")
      ).text(),
    );
    console.log(
      "APK passed: idempotent job, authorized download, and exact V2 asset bytes.",
    );
  }
  const updated = await request(path + "/publish", "POST", { version: 2 });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).publishUrl, live);
  assert.match(
    await (await fetch(live + "/document")).text(),
    /\/assets\/2\/application\.js/,
  );
  assert.equal(
    await (await fetch(live + "/assets/2/application.js")).text(),
    await (
      await fetch(second.versions[0].previewUrl + "/assets/application.js")
    ).text(),
  );
  assert.equal(
    await (await fetch(live + "/assets/1/application.js")).text(),
    firstJs,
  );

  const reopen = await (await request(path)).json();
  assert.equal(
    reopen.generations.some((item) => item.status === "failed"),
    true,
  );
  assert.equal(reopen.versions.length, 2);
  assert.equal(reopen.publishedVersion, 2);
  assert.equal(reopen.title, "我的旅行预算");
  const projects = await (await request("/api/projects")).json();
  assert.ok(
    projects.some(
      (item) => item.id === project.id && item.title === reopen.title,
    ),
  );

  const taskProjectResponse = await request("/api/projects", "POST");
  assert.equal(taskProjectResponse.status, 201);
  const taskPath = "/api/projects/" + (await taskProjectResponse.json()).id;
  const taskV1 = await generate(taskPath, {
    prompt: "回归任务清单",
    baseVersion: null,
  });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const separator = cookie.indexOf("=");
    await page.context().addCookies([
      {
        name: cookie.slice(0, separator),
        value: cookie.slice(separator + 1),
        url: workspaceOrigin,
      },
    ]);
    await page.goto(workspace);
    const draft = artifactContent(
      page.frameLocator('iframe[title="草稿预览 V1"]'),
    );
    const downloadEvent = page.waitForEvent("download");
    await page.getByRole("link", { name: "下载源码 V1" }).click();
    assert.match((await downloadEvent).suggestedFilename(), /-v1\.zip/);
    await checkTaskReload(page, draft, async (done) => {
      const shell = page.frame({ url: taskV1.versions[0].previewUrl });
      assert.ok(shell);
      await shell.waitForFunction((expected) => {
        const storageKey = "promptship:" + globalThis.location.pathname;
        const stored = JSON.parse(
          globalThis.localStorage.getItem(storageKey) || "{}",
        );
        const tasks = JSON.parse(stored["regression-checklist"] || "[]");
        return (
          tasks.find(({ text }) => text === "复测已完成任务")?.done === expected
        );
      }, done);
    });
    const hiddenPart = draft.locator("#hidden-part");
    assert.equal(await hiddenPart.getAttribute("hidden"), "");
    assert.equal(await hiddenPart.isVisible(), false);
    const sandboxErrors = await draft.locator("body").evaluate(() => {
      const errors = [];
      for (const access of [
        () => globalThis.localStorage.length,
        () => globalThis.parent.document,
      ]) {
        try {
          access();
        } catch (error) {
          errors.push(error.name);
        }
      }
      return errors;
    });
    assert.deepEqual(sandboxErrors, ["SecurityError", "SecurityError"]);

    const taskV2 = await generate(taskPath, {
      prompt: "回归任务清单第二版",
      baseVersion: 1,
    });
    const taskPublishedResponse = await request(taskPath + "/publish", "POST", {
      version: 1,
    });
    assert.equal(taskPublishedResponse.status, 200);
    const taskPublished = await taskPublishedResponse.json();
    for (const isolated of [
      taskV2.versions[0].previewUrl,
      taskPublished.publishUrl,
    ]) {
      await page.goto(isolated);
      const checklist = artifactContent(page).locator(
        '#task-list[data-ready="true"]',
      );
      await checklist.waitFor({ state: "attached" });
      assert.equal(await checklist.getByRole("checkbox").count(), 0);
    }
    await page.goto(taskV1.versions[0].previewUrl);
    const original = artifactContent(page).getByRole("checkbox", {
      name: "复测已完成任务",
    });
    assert.equal(await original.isChecked(), false);

    await page.goto(live);
    const budget = artifactContent(page);
    await budget.locator("#revision").waitFor();
    assert.equal(await budget.locator("#revision").textContent(), "版本 2");
    await budget.getByRole("button", { name: "添加" }).click();
    assert.equal(await budget.locator("#balance").textContent(), "800");

    const legacy = await (await request("/api/projects", "POST")).json();
    const legacySource = travelBudgetFixture();
    const legacyKey = randomUUID();
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query(
        "INSERT INTO versions (project_id, number, preview_key, source, document, digest) VALUES ($1, 1, $2, $3, 'legacy', 'legacy')",
        [legacy.id, legacyKey, JSON.stringify(legacySource)],
      );
    } finally {
      await db.end();
    }
    const legacyPath = "/api/projects/" + legacy.id;
    const legacyData = await (await request(legacyPath)).json();
    assert.equal(legacyData.versions[0].hasSource, false);
    assert.equal(
      (await request(legacyPath + "/versions/1/source")).status,
      404,
    );
    await page.goto(legacyData.versions[0].previewUrl);
    await artifactContent(page)
      .getByRole("heading", { name: legacySource.title })
      .waitFor();
    // Only fixtures created in this run are eligible for deletion.
    const audit = new pg.Client({ connectionString: databaseUrl });
    await audit.connect();
    try {
      const calls = async () =>
        Number(
          (
            await audit.query(
              "SELECT count(*) FROM model_calls WHERE called_at >= now()-interval '24 hours'",
            )
          ).rows[0].count,
        );
      assert.equal(
        (await request(legacyPath, "DELETE", { title: legacy.title })).status,
        200,
      );
      assert.equal(
        (await fetch(legacyData.versions[0].previewUrl)).status,
        404,
      );
      const removeBody = { title: reopen.title, confirmation: reopen.title };
      for (const [given, origin, session, status] of [
        [removeBody, "https://other.example", cookie, 403],
        [removeBody, workspaceOrigin, otherCookie, 404],
        [{ title: reopen.title }, workspaceOrigin, cookie, 409],
        [
          { ...removeBody, confirmation: "不匹配" },
          workspaceOrigin,
          cookie,
          409,
        ],
        [{ ...removeBody, title: "旧名称" }, workspaceOrigin, cookie, 409],
      ])
        assert.equal(
          (await request(path, "DELETE", given, origin, session)).status,
          status,
        );
      assert.equal((await fetch(live)).status, 200);
      const testProject = await (await request("/api/projects", "POST")).json();
      const jobPath = "/api/projects/" + testProject.id;
      const attempts = async (id) =>
        (
          await audit.query(
            "SELECT * FROM generation_attempts WHERE generation_id=$1 ORDER BY attempt",
            [id],
          )
        ).rows;
      let version = null;
      for (const [prompt, outcomes] of [
        ["模拟暂时限流", ["http_429", "success"]],
        ["模拟断线", ["connection", "success"]],
        ["模拟波动后截断", ["http_503", "truncated", "success"]],
      ]) {
        const result = await generate(jobPath, {
          prompt,
          baseVersion: version,
        });
        version = (version ?? 0) + 1;
        assert.equal(result.versions.length, version);
        const logs = await attempts(result.generations.at(-1).id);
        assert.deepEqual(
          logs.map((a) => a.outcome),
          outcomes,
        );
        if (prompt === "模拟暂时限流") {
          assert.ok(logs[1].started_at - logs[0].started_at >= 2000);
          assert.equal(logs[0].request_id, "fixture-429");
        }
        if (prompt === "模拟波动后截断") {
          assert.equal(logs[1].finish_reason, "length");
          assert.equal(logs[1].output_tokens, 12000);
          assert.equal(logs[2].kind, "correction");
        }
      }
      for (const prompt of ["模拟额度耗尽", "模拟长限流"]) {
        const failedJob = await generate(
          jobPath,
          { prompt, baseVersion: version },
          "failed",
        );
        assert.equal(failedJob.generations.at(-1).attempts, 1);
      }
      async function submit(prompt) {
        const id = randomUUID();
        assert.equal(
          (
            await request(jobPath + "/generate", "POST", {
              prompt,
              generationId: id,
              baseVersion: version,
            })
          ).status,
          202,
        );
        await waitForGeneration(jobPath, id, (g) => g.phase === "requesting");
        return id;
      }
      const abandoned = await submit("模拟停止");
      const cancel = { generationId: abandoned };
      assert.equal(
        (
          await request(
            jobPath + "/generate",
            "DELETE",
            cancel,
            workspaceOrigin,
            otherCookie,
          )
        ).status,
        404,
      );
      assert.equal(
        (
          await request(
            jobPath + "/generate",
            "DELETE",
            cancel,
            "https://other.example",
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await request(jobPath + "/generate", "DELETE", {
            generationId: randomUUID(),
          })
        ).status,
        409,
      );
      assert.equal(
        (await request(jobPath, "DELETE", { title: "PromptShip 测试预算器" }))
          .status,
        409,
      );
      await page.goto(workspace);
      await page
        .getByRole("button", { name: "切换项目，当前为 " + taskV1.title })
        .waitFor();
      await page.evaluate(
        (id) => globalThis.localStorage.setItem("promptship:last-project", id),
        testProject.id,
      );
      await page.reload();
      await page.getByText(/^已用 \d+ 秒$/).waitFor();
      assert.equal(await page.getByText(/第\s*\d+\s*\/\s*\d+\s*次/).count(), 0);
      await page.getByRole("button", { name: "停止生成" }).click();
      await page.getByRole("button", { name: /重新生成/ }).waitFor();
      assert.equal((await attempts(abandoned))[0].outcome, "cancelled");
      assert.equal(
        (await request(jobPath + "/generate", "DELETE", cancel)).status,
        409,
      );
      await page.evaluate(
        (id) => globalThis.localStorage.setItem("promptship:last-project", id),
        taskV1.id,
      );
      for (
        let n = 0;
        n < 90 && !output.includes("late response delivered");
        n++
      )
        await delay(100);
      assert.match(output, /late response delivered/);
      const afterStop = await (await request(jobPath)).json();
      assert.equal(afterStop.versions.length, version);
      assert.equal(afterStop.generations.at(-1).status, "cancelled");
      const interrupted = await submit("中断恢复");
      async function restart(id) {
        const exited = once(worker, "exit");
        worker.kill("SIGKILL");
        await exited;
        worker = startWorker();
        return waitForGeneration(jobPath, id);
      }
      const resumed = await restart(interrupted);
      assert.equal(resumed.versions.length, ++version);
      assert.deepEqual(
        (await attempts(interrupted)).map((a) => a.outcome),
        ["interrupted", "success"],
      );
      // Hold the project row to interrupt version saving after the checkpoint.
      const saving = await submit("保存恢复");
      await audit.query("BEGIN");
      try {
        await audit.query("SELECT id FROM projects WHERE id=$1 FOR UPDATE", [
          testProject.id,
        ]);
        await waitForGeneration(jobPath, saving, (g) => g.phase === "saving");
        const exited = once(worker, "exit");
        worker.kill("SIGKILL");
        await exited;
        assert.equal((await attempts(saving))[0].outcome, "received");
      } finally {
        await audit.query("ROLLBACK");
      }
      await audit.query("UPDATE generations SET run_after=now() WHERE id=$1", [
        saving,
      ]);
      worker = startWorker();
      const recovered = await waitForGeneration(jobPath, saving);
      assert.equal(recovered.versions.length, ++version);
      assert.deepEqual(
        (await attempts(saving)).map((a) => a.outcome),
        ["success"],
      );
      assert.equal(
        (
          await audit.query(
            "SELECT 1 FROM generations WHERE project_id=$1 AND checkpoint IS NOT NULL",
            [testProject.id],
          )
        ).rowCount,
        0,
      );
      const timedOut = await submit("模拟停止");
      await audit.query(
        "UPDATE generations SET created_at=now()-interval '5 minutes' WHERE id=$1",
        [timedOut],
      );
      const expired = await waitForGeneration(jobPath, timedOut);
      assert.equal(
        expired.generations.find((g) => g.id === timedOut).status,
        "failed",
      );
      assert.equal(
        (await request(jobPath, "DELETE", { title: expired.title })).status,
        200,
      );
      assert.equal((await attempts(saving)).length, 0);
      assert.equal((await attempts(timedOut)).length, 0);
      console.log(
        "Passed transient retry, Retry-After, connection replay, truncated output, cancellation, deadline and worker restart before/after checkpoint.",
      );
      const records = await (await request("/api/projects", "POST")).json();
      const recordsPath = "/api/projects/" + records.id;
      const fixed = await generate(recordsPath, {
        prompt: "类型纠错与筛选",
        baseVersion: null,
      });
      const [initial, correction] = await attempts(fixed.generations[0].id);
      assert.equal(initial.outcome, "typecheck");
      assert.equal(correction.kind, "correction");
      assert.equal(correction.outcome, "success");
      assert.equal(fixed.versions.length, 1);
      const recordsPage = await browser.newPage();
      await checkRecords(recordsPage, "budget", fixed.versions[0].previewUrl);
      await recordsPage.close();
      const rejected = await generate(
        recordsPath,
        { prompt: "连续类型错误", baseVersion: 1 },
        "failed",
      );
      assert.equal(rejected.versions.length, 1);
      assert.deepEqual(
        (await attempts(rejected.generations.at(-1).id)).map((a) => a.outcome),
        ["typecheck", "typecheck", "typecheck"],
      );
      assert.match(output, /index_key/);
      assert.doesNotMatch(output, /invalidRows/);
      assert.equal(
        (await request(recordsPath, "DELETE", { title: fixed.title })).status,
        200,
      );
      console.log(
        "Passed type feedback, filtered deletion, reload and version preservation.",
      );
      const trial = await (await request("/api/projects", "POST")).json();
      const trialPath = "/api/projects/" + trial.id;
      let count = await calls();
      for (const prompt of ["模拟密钥无效", "模拟额度不足", "故障"]) {
        await generate(trialPath, { prompt, baseVersion: null }, "failed");
        count += prompt === "故障" ? 3 : 1;
        assert.equal(await calls(), count);
      }
      const failed = await (await request(trialPath)).json();
      assert.equal(failed.versions.length, 0);
      assert.equal(failed.generations.length, 3);
      assert.equal(
        (await request(trialPath, "DELETE", { title: trial.title })).status,
        200,
      );
      const repair = await (await request("/api/projects", "POST")).json();
      const repairPath = "/api/projects/" + repair.id;
      let baseVersion = null;
      for (const prompt of [
        "校验保留",
        "校验路径",
        "校验重复",
        "校验大小",
        "校验空白",
        "校验字符",
        "校验构建",
      ]) {
        const saved = await generate(repairPath, {
          prompt,
          baseVersion,
        });
        baseVersion = (baseVersion ?? 0) + 1;
        count += 2;
        assert.equal(await calls(), count);
        assert.equal(saved.generations.length, baseVersion);
        assert.equal(saved.versions.length, baseVersion);
        assert.equal(saved.versions[0].number, baseVersion);
      }
      assert.match(output, /文件路径重复/);
      assert.doesNotMatch(output, /private-client|upstream-only-detail/);
      const repairTitle = (await (await request(repairPath)).json()).title;
      const pendingId = randomUUID();
      await audit.query(
        "INSERT INTO generations(id,project_id,prompt,status) VALUES($1,$2,'pending','pending')",
        [pendingId, repair.id],
      );
      assert.equal(
        (await request(repairPath, "DELETE", { title: repairTitle })).status,
        409,
      );
      await audit.query(
        "UPDATE generations SET created_at=now()-interval '3 minutes' WHERE id=$1",
        [pendingId],
      );
      const cleanupId = randomUUID();
      await audit.query(
        "INSERT INTO apk_builds(id,project_id,version,status) VALUES($1,$2,1,'building')",
        [cleanupId, repair.id],
      );
      assert.equal(
        (await request(repairPath, "DELETE", { title: repairTitle })).status,
        409,
      );
      await audit.query(
        "UPDATE apk_builds SET updated_at=now()-interval '13 minutes' WHERE id=$1",
        [cleanupId],
      );
      const duplicate = await Promise.all(
        [1, 2].map(() => request(repairPath, "DELETE", { title: repairTitle })),
      );
      assert.deepEqual(duplicate.map((r) => r.status).sort(), [200, 404]);
      if (!apkDirectory)
        assert.equal(
          (
            await audit.query("SELECT 1 FROM apk_cleanup WHERE build_id=$1", [
              cleanupId,
            ])
          ).rowCount,
          1,
        );

      // Populate a separate browser session with more than a page of empty projects.
      const extraPath = "/api/projects/" + extra.id;
      await request(
        extraPath,
        "PATCH",
        { title: "最早的项目" },
        workspaceOrigin,
        otherCookie,
      );
      await audit.query(
        `INSERT INTO projects(id,owner_hash,title)
         SELECT gen_random_uuid(), owner_hash, '分页测试 '||n FROM projects CROSS JOIN generate_series(1,41) n WHERE id=$1`,
        [extra.id],
      );
      const later = await (
        await request(
          "/api/projects?offset=40",
          "GET",
          undefined,
          workspaceOrigin,
          otherCookie,
        )
      ).json();
      assert.equal(later.at(-1).id, extra.id);
      assert.deepEqual(
        await (
          await request("/api/projects?q=" + encodeURIComponent("最早"))
        ).json(),
        [],
      );
      const small = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      small.setDefaultTimeout(8000);
      await small.context().addCookies([
        {
          name: otherCookie.split("=")[0],
          value: otherCookie.split("=")[1],
          url: workspaceOrigin,
        },
      ]);
      await small.goto(workspace);
      await small.getByRole("button", { name: /切换项目/ }).click();
      await small.getByRole("button", { name: "查看更多项目" }).click();
      await small
        .getByRole("button", { name: "管理项目 最早的项目" })
        .waitFor();
      await small.getByRole("searchbox").fill("最早");
      await small.getByRole("button", { name: /^最早的项目/ }).click();
      await small
        .getByRole("button", { name: "切换项目，当前为 最早的项目" })
        .waitFor();
      await small.reload();
      await small
        .getByRole("button", { name: "切换项目，当前为 最早的项目" })
        .waitFor();
      assert.ok(
        await small.evaluate(
          () =>
            globalThis.document.documentElement.scrollWidth <=
            globalThis.innerWidth,
        ),
      );
      await small.close();

      await page.goto(workspace);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const manage = async (title, action = "删除项目") => {
        await page.getByRole("button", { name: /切换项目/ }).click();
        await button("管理项目 " + title).click();
        await button(action).click();
      };
      const activeTitle = taskV1.title;
      await button("切换项目，当前为 " + activeTitle).waitFor();
      const draftInput = page.getByLabel("应用需求");
      await draftInput.fill("保留我的未发送内容");
      const empty = await (await request("/api/projects", "POST")).json();
      await manage(empty.title, "重命名");
      await page.getByRole("dialog").getByLabel("项目名称").fill("空项目验收");
      await button("保存").click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await manage("空项目验收");
      assert.equal(
        await button("取消").evaluate(
          (el) => el === el.ownerDocument.activeElement,
        ),
        true,
      );
      await button("取消").click();
      assert.equal((await request("/api/projects/" + empty.id)).status, 200);
      await manage("空项目验收");
      await button("永久删除").click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.equal((await request("/api/projects/" + empty.id)).status, 404);
      assert.equal(await draftInput.inputValue(), "保留我的未发送内容");
      const beforeDelete = await calls();
      const secondTab = await page.context().newPage();
      secondTab.setDefaultTimeout(8000);
      await secondTab.goto(workspace);
      await secondTab
        .getByRole("button", { name: "切换项目，当前为 " + activeTitle })
        .waitFor();
      await manage(activeTitle);
      const confirmation = page.getByLabel("输入完整项目名称以确认删除");
      await confirmation.fill("错误");
      assert.ok(await button("永久删除").isDisabled());
      await confirmation.fill(activeTitle);
      await button("永久删除").click();
      await button("切换项目，当前为 " + reopen.title).waitFor();
      await secondTab
        .getByText("当前项目已在其他页面删除。", { exact: false })
        .first()
        .waitFor();
      await secondTab.close();
      assert.equal((await fetch(taskPublished.publishUrl)).status, 404);
      assert.equal((await fetch(live)).status, 200);
      await manage(reopen.title);
      await confirmation.fill(reopen.title);
      await button("永久删除").click();
      await page.getByRole("heading", { name: "从一句需求开始" }).waitFor();
      await page.reload();
      await page.getByRole("heading", { name: "从一句需求开始" }).waitFor();
      assert.equal(
        await page.evaluate(() =>
          globalThis.localStorage.getItem("promptship:last-project"),
        ),
        null,
      );
      assert.deepEqual(await (await request("/api/projects")).json(), []);
      for (const url of [
        live,
        live + "/document",
        live + "/assets/1/application.js",
        live + "/assets/2/application.css",
        previewUrl,
        previewUrl + "/assets/application.js",
        second.versions[0].previewUrl,
      ]) {
        assert.equal((await fetch(url)).status, 404, url);
      }
      for (const url of [path, archivePath(1), archivePath(2)])
        assert.equal((await request(url)).status, 404);
      for (const [table, key] of [
        ["projects", "id"],
        ["versions", "project_id"],
        ["generations", "project_id"],
        ["apk_builds", "project_id"],
      ]) {
        assert.equal(
          (
            await audit.query(
              "SELECT 1 FROM " + table + " WHERE " + key + "=ANY($1::uuid[])",
              [
                [
                  project.id,
                  legacy.id,
                  trial.id,
                  repair.id,
                  taskV1.id,
                  empty.id,
                ],
              ],
            )
          ).rowCount,
          0,
        );
      }
      if (apkDirectory) {
        const id = reopen.builds[0].id;
        assert.equal((await request(path + "/apk/" + id)).status, 404);
        for (let i = 0; i < 30; i++) {
          if (
            !(
              await audit.query("SELECT 1 FROM apk_cleanup WHERE build_id=$1", [
                id,
              ])
            ).rowCount
          )
            break;
          await delay(200);
        }
        assert.ok(
          !(await readdir(apkDirectory)).some((name) =>
            name.startsWith(id + "-"),
          ),
        );
      }
      assert.equal(await calls(), beforeDelete);
      const replacement = await (await request("/api/projects", "POST")).json();
      const replacementPath = "/api/projects/" + replacement.id;
      assert.equal(
        (await request(replacementPath, "PATCH", { title: reopen.title }))
          .status,
        200,
      );
      await generate(replacementPath, {
        prompt: v1Input.prompt,
        baseVersion: null,
      });
      const replacementLive = await (
        await request(replacementPath + "/publish", "POST", { version: 1 })
      ).json();
      assert.equal(replacementLive.title, reopen.title);
      assert.notEqual(replacementLive.publishUrl, live);
      assert.equal((await fetch(replacementLive.publishUrl)).status, 200);
      assert.equal((await fetch(live)).status, 404);
      assert.equal(
        (await request(replacementPath, "DELETE", removeBody)).status,
        200,
      );
      const allowance = 60 - (await calls());
      assert.ok(allowance > 1);
      await audit.query(
        "INSERT INTO model_calls(called_at) SELECT now() FROM generate_series(1,$1::int)",
        [allowance - 1],
      );
      const limited = await (await request("/api/projects", "POST")).json();
      const limitedPath = "/api/projects/" + limited.id;
      const outOfQuota = await generate(
        limitedPath,
        { prompt: "故障", baseVersion: null },
        "failed",
      );
      assert.equal(outOfQuota.generations.at(-1).attempts, 1);
      assert.match(outOfQuota.generations.at(-1).detail, /上限/);
      assert.equal(
        (
          await request(limitedPath + "/generate", "POST", {
            prompt: "预算器",
            baseVersion: null,
          })
        ).status,
        429,
      );
      assert.equal(
        (await request(limitedPath, "DELETE", { title: limited.title })).status,
        200,
      );
      assert.equal(await calls(), 60);
      console.log(
        "Passed bounded model repair, quota, project search, pagination, confirmations, browser tabs, cascading cleanup and revoked links.",
      );
    } finally {
      await audit.end();
    }
  } finally {
    await browser.close();
  }
  console.log(
    "Workbench passed: ownership, origin guard, concurrent generation, immutable versions, publishing, sandbox isolation, and draft storage recovery.",
  );
} catch (error) {
  console.error(output.trim());
  throw error;
} finally {
  gateway.close();
  for (const child of [server, worker])
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
}
