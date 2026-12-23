import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { checkGame } from "./test-generated.mjs";

const [receiptPath, dir] = process.argv.slice(2);
if (!dir) throw Error("Pass the build receipt JSON and output directory.");
const { build, version, preview, published } = JSON.parse(
  await readFile(receiptPath, "utf8"),
);
assert.equal(build.report.exitCode, 0);
assert.equal(build.report.cleaned, true);
assert.equal(build.report.name, "ps-build-" + build.id);
assert.ok(build.outputs.some((f) => f.path === "application.js"));
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({
  slowMo: process.env.RECORD_VIDEO ? 500 : 0,
});
try {
  for (const [kind, url] of Object.entries({ preview, published })) {
    const size = { width: 1280, height: 900 };
    const context = await browser.newContext({
      viewport: size,
      locale: "zh-CN",
      recordVideo: process.env.RECORD_VIDEO ? { dir, size } : undefined,
    });
    const startedAt = new Date().toISOString();
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    const video = page.video();
    try {
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      const prefix =
        url + "/assets/" + (kind === "published" ? version + "/" : "");
      const resources = [];
      page.on("response", (response) => {
        if (response.status() >= 400)
          errors.push(response.url() + " " + response.status());
        if (response.url().includes("/assets/")) {
          // Capture the actual bytes while the frame is alive, including cached loads.
          resources.push(
            response
              .body()
              .then((body) => ({
                url: response.url(),
                bytes: body.length,
                sha256: createHash("sha256").update(body).digest("hex"),
              }))
              .catch((error) => ({ error: error.message })),
          );
        }
      });
      const actions = await checkGame(page, url);
      assert.deepEqual(errors, []);
      const fetched = await Promise.all(resources);
      const expected = build.outputs.map(({ path, bytes, sha256 }) => ({
        url: prefix + path,
        bytes,
        sha256,
      }));
      for (const file of expected)
        assert.ok(
          fetched.some((asset) => asset.url === file.url),
          file.url,
        );
      for (const entry of fetched)
        assert.deepEqual(
          entry,
          expected.find((asset) => asset.url === entry.url),
        );
      const record = {
        startedAt,
        browser: browser.version(),
        url,
        version,
        buildId: build.id,
        assets: expected,
        actions,
      };
      await writeFile(
        dir + "/" + kind + ".json",
        JSON.stringify(record, null, 2) + "\n",
      );
      console.log(kind, build.id, actions.length, "actions passed");
    } finally {
      await context.close();
      if (video) {
        await video.saveAs(dir + "/" + kind + ".webm");
        await video.delete();
      }
    }
  }
} finally {
  await browser.close();
}
