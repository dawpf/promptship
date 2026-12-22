import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdtemp, rmdir, readdir, writeFile } from "node:fs/promises";
import { createServer, get, request as forward } from "node:http";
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
  upstream.on("error", () => response.writeHead(502).end());
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const apps = "http://127.0.0.1:" + gateway.address().port;
const fixture = new URL("./model-fixture.mjs", import.meta.url).href;
const apkDirectory = process.env.PROMPTSHIP_TEST_APK_DIR ?? "";
// Test-only transport faults. No test flags or fault injection API in production.
const directory = await mkdtemp(join(tmpdir(), "ps-ci-"));
const socket = join(directory, "builder.sock");
let fault;
const relay = createServer((req, res) => {
  if (fault) {
    req.resume();
    const report = {
      name: "ps-build-" + req.url.slice(1),
      image: "a".repeat(64),
      elapsed: 15000,
      cleanupMs: 10,
      cleaned: true,
      exitCode: fault === "timeout" ? 255 : 0,
    };
    const error = fault === "timeout" ? "timeout" : undefined;
    fault = undefined;
    return res.end(
      JSON.stringify({
        report,
        error,
        digest: "invalid",
        js: "wrong",
        css: "",
      }),
    );
  }
  const upstream = forward(
    {
      socketPath:
        process.env.PROMPTSHIP_BUILD_SOCKET ||
        "/run/promptship-builder/build.sock",
      agent: false,
      method: "POST",
      path: req.url,
      headers: { "content-length": req.headers["content-length"] },
    },
    (r) => r.pipe(res),
  );
  upstream.on("error", (e) => {
    console.error(e.message);
    res.destroy();
  });
  req.pipe(upstream);
});
relay.listen(socket);
await once(relay, "listening");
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
  {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      PROMPTSHIP_BUILD_SOCKET: socket,
      PROMPTSHIP_MODEL_API_KEY: "fixture",
      PROMPTSHIP_MODEL_ID: "fixture",
      PROMPTSHIP_ORIGIN: workspaceOrigin,
      PROMPTSHIP_APPS_ORIGIN: apps,
      PROMPTSHIP_APK_DIR: apkDirectory,
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let output = "";
for (const stream of [server.stdout, server.stderr])
  stream.on("data", (chunk) => {
    output += chunk;
  });
let cookie = "";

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
    [200, 409],
  );
  const first = await parallel.find((response) => response.ok).json();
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
  assert.match(strFromU8(firstZip["src/components/Revision.tsx"]), /版本 1/);
  assert.ok(firstZip["src/styles/label.module.css"]);
  assert.ok(firstZip["src/data/budget.json"]);
  assert.ok(!firstZip["src/notes.txt"] && !firstZip["./src/App.tsx"]);
  assert.doesNotMatch(
    Object.values(firstZip)
      .map((bytes) => strFromU8(bytes))
      .join(""),
    /untrusted-/,
  );
  assert.doesNotMatch(firstJs, /untrusted-entry/);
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
    const rejected = await request(path + "/generate", "POST", {
      prompt,
      baseVersion: 1,
    });
    assert.equal(rejected.status, 502);
    assert.deepEqual(await rejected.json(), { error: expected });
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

  const invalid = await request(path + "/generate", "POST", {
    prompt: "故障",
    baseVersion: 1,
  });
  assert.equal(invalid.status, 502);
  assert.equal(
    await (await fetch(live + "/document")).text(),
    firstLiveDocument,
  );
  const bad = (await (await request(path)).json()).generations.at(-1);
  assert.equal(bad.retryable, false);
  assert.equal(bad.sandbox[0].report.exitCode, 2);
  const renamed = await request(path, "PATCH", { title: "  我的旅行预算  " });
  assert.equal(renamed.status, 200);
  const renamedProject = await renamed.json();
  assert.equal(renamedProject.title, "我的旅行预算");
  assert.equal(renamedProject.publishUrl, live);
  assert.deepEqual(renamedProject.versions, first.versions);
  // Simulate two infrastructure failures on the transport only. Successful
  // requests, including the final recovery, must use the real build socket.
  const modelCount = () => output.split("Fixture model called").length - 1;
  const modelBefore = modelCount();
  fault = "timeout";
  const timedOut = await request(path + "/generate", "POST", {
    prompt: "更新",
    baseVersion: 1,
  });
  assert.equal(timedOut.status, 503);
  assert.match((await timedOut.json()).error, /超时/);
  const failedBuild = (await (await request(path)).json()).generations.at(-1);
  assert(failedBuild.retryable);
  const retryPath = path + "/retry-build";
  const retryBody = {
    generationId: failedBuild.id,
    buildId: failedBuild.sandbox[0].id,
  };
  assert.equal(
    (await request(retryPath, "POST", retryBody, workspaceOrigin, otherCookie))
      .status,
    404,
  );
  assert.equal(
    (await request(retryPath, "POST", retryBody, "https://other.example"))
      .status,
    403,
  );
  fault = "corrupt";
  const corrupt = await request(retryPath, "POST", retryBody);
  assert.equal(corrupt.status, 503);
  const stable = await (await request(path)).json();
  assert.equal(stable.publishedVersion, 1);
  assert.deepEqual(stable.versions, first.versions);
  assert.equal(
    await (await fetch(live + "/assets/1/application.js")).text(),
    firstJs,
  );
  assert.equal((await request(retryPath, "POST", retryBody)).status, 409);
  const id = stable.generations.at(-1).sandbox.at(-1).id;
  const retries = await Promise.all(
    [1, 2].map(() => request(retryPath, "POST", { ...retryBody, buildId: id })),
  );
  assert.deepEqual(retries.map((r) => r.status).sort(), [200, 409]);
  const edited = retries.find((r) => r.ok);
  assert.equal(modelCount(), modelBefore + 1);

  assert.equal(edited.status, 200);
  const second = await edited.json();
  const attempts = second.generations.at(-1).sandbox;
  assert.equal(attempts.length, 3);
  assert.equal(new Set(attempts.map((b) => b.digest)).size, 1);
  assert.equal(attempts.at(-1).report.exitCode, 0);
  assert(attempts.at(-1).report.cleaned);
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
  const taskV1Response = await request(taskPath + "/generate", "POST", {
    prompt: "回归任务清单",
    baseVersion: null,
  });
  assert.equal(taskV1Response.status, 200);
  const taskV1 = await taskV1Response.json();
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
    await page.getByRole("button", { name: "版本记录", exact: true }).click();
    await page.getByText("构建详情", { exact: true }).click();
    await page
      .getByText(taskV1.generations[0].sandbox[0].id, { exact: true })
      .waitFor();
    await page.getByText(/工作区已清理/).waitFor();
    await page.getByRole("button", { name: "预览 V1", exact: true }).click();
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

    const taskV2Response = await request(taskPath + "/generate", "POST", {
      prompt: "回归任务清单第二版",
      baseVersion: 1,
    });
    assert.equal(taskV2Response.status, 200);
    const taskV2 = await taskV2Response.json();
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
    assert.equal(
      await budget
        .locator("h1")
        .evaluate((el) => globalThis.getComputedStyle(el).color),
      "rgb(17, 34, 51)",
    );
    assert.equal(
      await budget
        .locator("body")
        .evaluate((el) =>
          globalThis
            .getComputedStyle(el)
            .getPropertyValue("--base-size")
            .trim(),
        ),
      "17px",
    );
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
      const {
        rows: [owner],
      } = await audit.query("SELECT owner_hash FROM projects WHERE id=$1", [
        project.id,
      ]);
      const calls = async () =>
        Number(
          (
            await audit.query(
              "SELECT count(*) FROM model_calls WHERE owner_hash=$1 AND called_at >= now()-interval '24 hours'",
              [owner.owner_hash],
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
      const trial = await (await request("/api/projects", "POST")).json();
      const trialPath = "/api/projects/" + trial.id;
      let count = await calls();
      const modelRequests = () =>
        output.split("Fixture model called").length - 1;
      for (const prompt of [
        "模拟密钥无效",
        "模拟额度不足",
        "故障",
        "模拟上游故障",
        "模拟截断",
      ]) {
        const previous = modelRequests();
        assert.equal(
          (
            await request(trialPath + "/generate", "POST", {
              prompt,
              baseVersion: null,
            })
          ).status,
          502,
        );
        count++;
        assert.equal(modelRequests(), previous + 1);
        assert.equal(await calls(), count);
      }
      const failed = await (await request(trialPath)).json();
      assert.equal(failed.versions.length, 0);
      assert.equal(failed.generations.length, 5);
      assert.equal(
        (await request(trialPath, "DELETE", { title: trial.title })).status,
        200,
      );
      const validation = await (await request("/api/projects", "POST")).json();
      const validationPath = "/api/projects/" + validation.id;
      const invalidFiles = [
        ["校验保留", /单文件超过/],
        ["校验绝对路径", /路径/],
        ["校验反斜杠", /路径/],
        ["校验文件数", /超过 48 个文件/],
        ["校验样式路径", /样式引用路径无效/],
        ["校验目录", /路径/],
        ["校验规范化重复", /文件路径重复/],
        ["校验数据", /src\/data\.json.*JSON/],
        ["校验引用", /src\/App\.tsx.*引用了不存在的文件/],
        ["校验依赖", /不支持的依赖/],
        ["校验缺少入口", /src\/App\.tsx/],
        ["校验总量", /项目总大小/],
        ["校验路径", /路径/],
        ["校验重复", /文件路径重复/],
        ["校验大小", /单文件超过/],
        ["校验空白", /文件内容为空/],
        ["校验字符", /文件包含空字符/],
        ["校验构建", /引用了不存在的文件/],
      ];
      for (const [prompt, reason] of invalidFiles) {
        const previous = modelRequests();
        const result = await request(validationPath + "/generate", "POST", {
          prompt,
          baseVersion: null,
        });
        assert.equal(result.status, 502, prompt);
        assert.match((await result.json()).error, reason);
        assert.equal(modelRequests(), previous + 1);
        assert.equal(await calls(), ++count);
      }
      const rejected = await (await request(validationPath)).json();
      assert.equal(rejected.versions.length, 0);
      assert.equal(rejected.generations.length, invalidFiles.length);
      assert.ok(rejected.generations.every((g) => g.status === "failed"));
      const retryInput = { prompt: "手动重试与筛选", baseVersion: null };
      const beforeRetry = modelRequests();
      const unavailable = await request(
        validationPath + "/generate",
        "POST",
        retryInput,
      );
      assert.equal(unavailable.status, 502);
      assert.equal(modelRequests(), beforeRetry + 1);
      assert.equal(await calls(), ++count);
      const manual = await request(
        validationPath + "/generate",
        "POST",
        retryInput,
      );
      assert.equal(manual.status, 200);
      assert.equal(modelRequests(), beforeRetry + 2);
      assert.equal(await calls(), ++count);
      const saved = await manual.json();
      assert.equal(saved.versions.length, 1);
      assert.equal(saved.versions[0].number, 1);
      assert.deepEqual(
        saved.generations.slice(-2).map((g) => g.status),
        ["failed", "succeeded"],
      );
      const recordsPage = await browser.newPage();
      await checkRecords(recordsPage, "budget", saved.versions[0].previewUrl);
      await recordsPage.close();
      assert.doesNotMatch(output, /private-client|upstream-only-detail/);
      const validationTitle = saved.title;
      const pendingId = randomUUID();
      await audit.query(
        "INSERT INTO generations(id,project_id,prompt,status) VALUES($1,$2,'pending','pending')",
        [pendingId, validation.id],
      );
      assert.equal(
        (await request(validationPath, "DELETE", { title: validationTitle }))
          .status,
        409,
      );
      await audit.query(
        "UPDATE generations SET created_at=now()-interval '3 minutes' WHERE id=$1",
        [pendingId],
      );
      const cleanupId = randomUUID();
      await audit.query(
        "INSERT INTO apk_builds(id,project_id,version,status) VALUES($1,$2,1,'building')",
        [cleanupId, validation.id],
      );
      assert.equal(
        (await request(validationPath, "DELETE", { title: validationTitle }))
          .status,
        409,
      );
      await audit.query(
        "UPDATE apk_builds SET updated_at=now()-interval '13 minutes' WHERE id=$1",
        [cleanupId],
      );
      const duplicate = await Promise.all(
        [1, 2].map(() =>
          request(validationPath, "DELETE", { title: validationTitle }),
        ),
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
      assert.equal(
        (
          await audit.query(
            "SELECT 1 FROM sandbox_builds WHERE generation_id=$1",
            [generationId],
          )
        ).rowCount,
        0,
      );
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
                  validation.id,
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
      assert.equal(
        (
          await request(replacementPath + "/generate", "POST", {
            prompt: v1Input.prompt,
            baseVersion: null,
          })
        ).status,
        200,
      );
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
        "INSERT INTO model_calls(owner_hash) SELECT $1 FROM generate_series(1,$2::int)",
        [owner.owner_hash, allowance - 1],
      );
      const limited = await (await request("/api/projects", "POST")).json();
      const sibling = await (await request("/api/projects", "POST")).json();
      const generatePath = (id) => "/api/projects/" + id + "/generate";
      const beforeLimit = modelRequests();
      const race = await Promise.all(
        [limited, sibling].map(({ id }) =>
          request(generatePath(id), "POST", {
            prompt: "故障",
            baseVersion: null,
          }),
        ),
      );
      assert.deepEqual(race.map((r) => r.status).sort(), [429, 502]);
      assert.equal(modelRequests(), beforeLimit + 1);
      assert.equal(await calls(), 60);
      assert.equal(
        (
          await request("/api/projects/" + limited.id, "DELETE", {
            title: limited.title,
          })
        ).status,
        200,
      );
      assert.equal(await calls(), 60);
      const input = { prompt: "预算器", baseVersion: null };
      assert.equal(
        (await request(generatePath(sibling.id), "POST", input)).status,
        429,
      );
      assert.equal(
        (
          await request(
            generatePath(extra.id),
            "POST",
            input,
            workspaceOrigin,
            otherCookie,
          )
        ).status,
        200,
      );
      assert.equal(await calls(), 60);
      assert.equal(modelRequests(), beforeLimit + 2);
      await audit.query(
        `UPDATE model_calls SET called_at=now()-interval '25 hours'
         WHERE ctid=(SELECT ctid FROM model_calls WHERE owner_hash=$1 ORDER BY called_at LIMIT 1)`,
        [owner.owner_hash],
      );
      assert.equal(await calls(), 59);
      assert.equal(
        (await request(generatePath(sibling.id), "POST", input)).status,
        200,
      );
      assert.equal(await calls(), 60);
      assert.equal(
        (
          await request(generatePath(sibling.id), "POST", {
            ...input,
            baseVersion: 1,
          })
        ).status,
        429,
      );
      console.log(
        "Passed single-call generation, manual retry, per-owner rolling quota, project search, pagination, confirmations, browser tabs, cascading cleanup and revoked links.",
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
  await new Promise((resolve) => relay.close(resolve));
  await rmdir(directory);
  gateway.close();
  if (server.pid && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}
