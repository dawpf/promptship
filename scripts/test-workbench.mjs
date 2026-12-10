import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { get } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const databaseUrl = process.env.PROMPTSHIP_TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error(
    "Set PROMPTSHIP_TEST_DATABASE_URL to a migrated test database.",
  );
const port = process.env.PROMPTSHIP_TEST_PORT ?? "4180";
const workspace = "http://127.0.0.1:" + port;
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
      ATOMS_ROUTER_API_KEY: "fixture",
      ATOMS_ROUTER_MODEL: "fixture",
      PROMPTSHIP_ORIGIN: workspace,
      PROMPTSHIP_PREVIEW_ORIGIN: "",
      PROMPTSHIP_PUBLISH_DOMAIN: "localhost",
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
  origin = workspace,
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

function publicRequest(url, path = "/") {
  return new Promise((resolve, reject) => {
    const options = {
      headers: { Host: new URL(url).host },
      signal: AbortSignal.timeout(5_000),
    };
    get(workspace + path, options, async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({
          status: response.statusCode,
          document: Buffer.concat(chunks).toString(),
        });
      } catch (error) {
        reject(error);
      }
    }).on("error", reject);
  });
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
    (await request(path, "GET", undefined, workspace, "")).status,
    404,
  );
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
  const v1Input = { prompt: "生成预算器 " + slug, baseVersion: null };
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
  const preview = await fetch(workspace + first.versions[0].previewUrl);
  assert.equal(preview.status, 200);
  assert.equal(
    preview.headers.get("content-security-policy"),
    "sandbox allow-scripts",
  );
  const firstDocument = await preview.text();
  assert.match(firstDocument, /版本 1/);

  const published = await request(path + "/publish", "POST", { version: 1 });
  assert.equal(
    published.status,
    200,
    "V1 publish failed: " + (await published.clone().text()),
  );
  const live = (await published.json()).publishUrl;
  assert.equal((await publicRequest(live)).document, firstDocument);
  assert.equal((await publicRequest(live, "/api/projects")).status, 404);
  assert.equal((await request("/public-app/" + slug)).status, 404);
  const forgedHost = await fetch(workspace + "/public-app/" + slug, {
    headers: { "x-promptship-app-host": new URL(live).host },
  });
  assert.equal(forgedHost.status, 404);

  const invalid = await request(path + "/generate", "POST", {
    prompt: "故障",
    baseVersion: 1,
  });
  assert.equal(invalid.status, 502);
  assert.equal((await publicRequest(live)).document, firstDocument);
  const edited = await request(path + "/generate", "POST", {
    prompt: "更新",
    baseVersion: 1,
  });
  assert.equal(edited.status, 200);
  const second = await edited.json();
  assert.equal(second.versions[0].number, 2);
  assert.equal(second.publishedVersion, 1);
  assert.equal((await publicRequest(live)).document, firstDocument);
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
      (await request(apkPath, "GET", undefined, workspace, "")).status,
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
      embedded,
      await (await fetch(workspace + second.versions[0].previewUrl)).text(),
    );
    console.log(
      "APK passed: idempotent job, authorized download, and exact V2 asset bytes.",
    );
  }
  const updated = await request(path + "/publish", "POST", { version: 2 });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).publishUrl, live);
  assert.match((await publicRequest(live)).document, /版本 2/);

  const reopen = await (await request(path)).json();
  assert.equal(
    reopen.generations.some((item) => item.status === "failed"),
    true,
  );
  assert.equal(reopen.versions.length, 2);
  assert.equal(reopen.publishedVersion, 2);
  console.log(
    "Workbench passed: ownership, origin guard, concurrent generation, immutable versions, publishing, and recovery.",
  );
} catch (error) {
  console.error(output.trim());
  throw error;
} finally {
  if (server.pid && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}
