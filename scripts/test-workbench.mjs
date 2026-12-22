import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { unzipSync, strFromU8 } from "fflate";
import pg from "pg";
import { artifactContent, checkTaskReload } from "./test-generated.mjs";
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
  const renamed = await request(path, "PATCH", { title: "  我的旅行预算  " });
  assert.equal(renamed.status, 200);
  const renamedProject = await renamed.json();
  assert.equal(renamedProject.title, "我的旅行预算");
  assert.equal(renamedProject.publishUrl, live);
  assert.deepEqual(renamedProject.versions, first.versions);
  const edited = await request(path + "/generate", "POST", {
    prompt: "更新",
    baseVersion: 1,
  });
  assert.equal(edited.status, 200);
  const second = await edited.json();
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
    const page = await browser.newPage();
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
  if (server.pid && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}
