import assert from "node:assert/strict";
import { chromium } from "playwright";
import { artifactContent } from "./test-generated.mjs";

// Selectors belong to the acceptance prompts, never the system prompt.
export async function checkRecords(page, name, url) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  const app = artifactContent(page);
  const el = (selector) => app.locator(selector);
  const rows = el(".record");
  const row = (text) => rows.filter({ hasText: text });
  const click = (selector) => el(selector).click();
  const fill = (selector, value) => el(selector).fill(value);
  const select = (value) => el("#filter").selectOption({ label: value });
  const total = async (n) => {
    const value = (await el("#total").innerText()).trim();
    assert.match(value, /^-?\d+(\.\d+)?$/);
    assert.equal(Number(value), n);
  };
  const add = async (name, number, field = "#amount") => {
    await fill("#name", name);
    if (number) await fill(field, number);
    await click("#add");
  };
  async function check(checkbox) {
    const label = checkbox.locator("xpath=ancestor::label[1]");
    if (await label.isVisible()) await label.click();
    else await checkbox.check();
    assert.equal(await checkbox.isChecked(), true);
  }
  const edit = async (text, value, confirm = true) => {
    await row(text).locator(".edit").click();
    await fill("#draft", value);
    await click(confirm ? "#save" : "#cancel");
  };
  const exactly = async (...patterns) => {
    assert.equal(
      await rows.count(),
      patterns.length,
      JSON.stringify(await rows.allTextContents()),
    );
    for (const pattern of patterns)
      assert.equal(await row(pattern).count(), 1, String(pattern));
  };
  // A category may also be the last selected form value. Wait for a write,
  // then assert restored records in the UI, independently of the JSON schema.
  const stored = () =>
    page.evaluate(() =>
      globalThis.localStorage.getItem(
        "promptship:" + globalThis.location.pathname,
      ),
    );
  async function reload(before) {
    await page.waitForFunction((previous) => {
      const value = globalThis.localStorage.getItem(
        "promptship:" + globalThis.location.pathname,
      );
      return value !== null && value !== previous;
    }, before);
    await page.reload();
    await el("#total").waitFor();
  }
  await el("#total").waitFor();
  switch (name) {
    case "budget": {
      for (const [category, amount] of [
        ["餐饮", "100"],
        ["交通", "250"],
      ]) {
        await fill("#amount", amount);
        await el("#category").selectOption({ label: category });
        await click("#add");
      }
      await total(650);
      await select("交通");
      await exactly("交通");
      await total(650);
      const before = await stored();
      await click(".remove");
      await select("全部");
      await exactly("餐饮");
      await total(900);
      await reload(before);
      await exactly("餐饮");
      await total(900);
      await click(".remove");
      await total(1000);
      await exactly();
      break;
    }
    case "task": {
      await add("读书");
      await add("散步");
      await check(row("散步").locator(".done"));
      await select("已完成");
      await exactly("散步");
      await edit("散步", "骑行", false);
      await exactly("散步");
      const before = await stored();
      await edit("散步", "跑步");
      await select("全部");
      await exactly("读书", "跑步");
      await reload(before);
      await exactly("读书", "跑步");
      assert.equal(await row("跑步").locator(".done").isChecked(), true);
      await select("已完成");
      await click(".remove");
      await select("全部");
      await exactly("读书");
      await total(1);
      break;
    }
    case "stock": {
      await add("布包", "40");
      await add("文具", "12");
      await click("#sort");
      assert.match(await rows.first().innerText(), /文具/);
      await fill("#search", "文");
      await exactly("文具");
      await edit("文具", "15");
      await fill("#search", "");
      await exactly("文具", "布包");
      assert.match(await row("文具").innerText(), /15/);
      assert.match(await row("布包").innerText(), /40/);
      await total(55);
      const before = await stored();
      await row("文具").locator(".remove").click();
      await exactly("布包");
      await total(40);
      await reload(before);
      await exactly("布包");
      await total(40);
      break;
    }
    case "order": {
      await exactly("A01", "A02", "A03");
      await click("#next");
      await exactly("A04", "A05", "A06");
      for (const id of ["A04", "A06"]) await check(row(id).locator(".pick"));
      const before = await stored();
      await click("#batch");
      await total(2);
      for (const id of ["A04", "A06"])
        assert.match(await row(id).innerText(), /已完成/);
      assert.match(await row("A05").innerText(), /待处理/);
      await click("#prev");
      for (const id of ["A01", "A02", "A03"])
        assert.match(await row(id).innerText(), /待处理/);
      await reload(before);
      await total(2);
      await click("#next");
      assert.match(await row("A06").innerText(), /已完成/);
      break;
    }
    case "cart": {
      for (const button of ["#tea", "#sugar", "#tea"]) await click(button);
      await exactly("茶", "糖");
      await total(40);
      assert.equal(await row("茶").locator(".qty").innerText(), "2");
      await row("茶").locator(".minus").click();
      await total(30);
      await row("糖").locator(".plus").click();
      await total(50);
      const before = await stored();
      await row("茶").locator(".remove").click();
      await exactly("糖");
      await total(40);
      await reload(before);
      await exactly("糖");
      await total(40);
      break;
    }
    case "contact": {
      for (const phone of ["13800000001", "13800000002"])
        await add("小林", phone, "#phone");
      await fill("#search", "13800000002");
      await exactly("13800000002");
      await edit("13800000002", "13800000003");
      await fill("#search", "");
      await exactly("13800000001", "13800000003");
      const before = await stored();
      await row("13800000003").locator(".remove").click();
      await exactly("13800000001");
      await total(1);
      await reload(before);
      await exactly("13800000001");
      await total(1);
      break;
    }
    case "board": {
      await add("整理");
      await add("校对");
      await row("校对").locator(".move").click();
      const before = await stored();
      await edit("校对", "审核");
      await total(1);
      await reload(before);
      assert.match(await el("#done, .column-done").innerText(), /审核/);
      assert.match(await el("#todo, .column-todo").innerText(), /整理/);
      await row("审核").locator(".remove").click();
      await exactly("整理");
      await total(0);
      break;
    }
    default:
      throw Error("Unknown sample " + name);
  }
  assert.deepEqual(errors, []);
}

if (import.meta.main) {
  const entries = process.argv.slice(2);
  assert.ok(entries.length, "Pass name=previewURL arguments");
  const browser = await chromium.launch();
  try {
    for (const entry of entries) {
      const [name, url] = entry.split(/=(.*)/);
      for (const width of [1280, 390]) {
        const page = await browser.newPage({
          viewport: { width, height: 860 },
          hasTouch: width === 390,
        });
        page.setDefaultTimeout(6000);
        try {
          await checkRecords(page, name, url);
          console.log(name, width, "passed");
        } catch (error) {
          console.error(name, width, error);
          process.exitCode = 1;
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}
