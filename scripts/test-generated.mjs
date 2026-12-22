import assert from "node:assert/strict";
import { chromium } from "playwright";

export function artifactContent(page) {
  return page.frameLocator('iframe[title="应用内容"]');
}

export async function checkTaskReload(page, content, waitForSave) {
  const input = content.locator("#add-form #task-input");
  const list = content.locator("#task-list");
  const done = list.getByRole("checkbox", {
    name: "复测已完成任务",
    exact: true,
  });
  const pending = list.getByRole("checkbox", {
    name: "复测未完成任务",
    exact: true,
  });
  for (const task of ["复测已完成任务", "复测未完成任务"]) {
    await input.fill(task);
    await input.press("Enter");
  }
  // In standalone tests the parent page handles saves asynchronously. Wait
  // for a real storage transition, without assuming any model-specific schema.
  if (!waitForSave) {
    const key = "promptship:" + new URL(page.url()).pathname;
    await page.waitForFunction((key) => {
      const state = globalThis.localStorage.getItem(key);
      return (
        state?.includes("复测已完成任务") && state.includes("复测未完成任务")
      );
    }, key);
    const read = () =>
      page.evaluate((k) => globalThis.localStorage.getItem(k), key);
    let previous = await read();
    waitForSave = async () => {
      await page.waitForFunction(
        ({ key, previous }) =>
          globalThis.localStorage.getItem(key) !== previous,
        { key, previous },
      );
      previous = await read();
    };
  }
  await done.check();
  assert.equal(await done.isChecked(), true);
  assert.equal(await pending.isChecked(), false);

  await waitForSave(true);
  await page.reload();
  assert.equal(await done.isChecked(), true);
  assert.equal(await pending.isChecked(), false);

  await done.uncheck();
  await waitForSave(false);
  await page.reload();
  assert.equal(await done.isChecked(), false);
}

export async function checkGame(page, url) {
  const { origin, pathname } = new URL(url);
  const game = artifactContent(page);
  const cells = game.locator("#board [data-cell]");
  const score = game.locator("#score");

  async function move(key) {
    await game.locator("#board").click();
    await page.keyboard.press(key);
  }

  async function seed(grid) {
    await page.goto("about:blank");
    await page.context().setStorageState({
      cookies: [],
      origins: [
        {
          origin,
          localStorage: [
            {
              name: "promptship:" + pathname,
              value: JSON.stringify({
                "promptship.2048.state": JSON.stringify({
                  grid,
                  score: 0,
                  best: 0,
                }),
              }),
            },
          ],
        },
      ],
    });
    await page.goto(url);
    assert.deepEqual(await board(), grid.flat(), "Seeded board should restore");
  }

  async function board() {
    await cells.last().waitFor();
    return cells.evaluateAll((elements) =>
      [...elements]
        .sort((a, b) => Number(a.dataset.cell) - Number(b.dataset.cell))
        .map((cell) => Number(cell.dataset.value)),
    );
  }

  const empty = [0, 0, 0, 0];
  const scenarios = [
    {
      key: "ArrowLeft",
      before: [[0, 2, 4, 0], empty, empty, empty],
      after: [[2, 4, 0, 0], empty, empty, empty],
      score: 0,
    },
    {
      key: "ArrowRight",
      before: [[0, 2, 4, 0], empty, empty, empty],
      after: [[0, 0, 2, 4], empty, empty, empty],
      score: 0,
    },
    {
      key: "ArrowUp",
      before: [empty, [2, 0, 0, 0], [4, 0, 0, 0], empty],
      after: [[2, 0, 0, 0], [4, 0, 0, 0], empty, empty],
      score: 0,
    },
    {
      key: "ArrowDown",
      before: [empty, [2, 0, 0, 0], [4, 0, 0, 0], empty],
      after: [empty, empty, [2, 0, 0, 0], [4, 0, 0, 0]],
      score: 0,
    },
    {
      key: "ArrowLeft",
      before: [[2, 2, 2, 2], [0, 2, 4, 0], empty, empty],
      after: [[4, 4, 0, 0], [2, 4, 0, 0], empty, empty],
      score: 8,
    },
  ];

  for (const { key, before, after, score: points } of scenarios) {
    await seed(before);
    await move(key);
    const actual = await board();
    const expected = after.flat();
    const spawns = actual.filter((value, index) => value && !expected[index]);
    assert.deepEqual(
      actual.map((value, index) => (expected[index] ? value : 0)),
      expected,
      key + " should move all tiles and merge each tile at most once",
    );
    assert.equal(spawns.length, 1, key + " should spawn exactly one tile");
    assert.ok([2, 4].includes(spawns[0]));
    assert.equal(Number(await score.textContent()), points, key + " score");
  }

  await game.locator("#undo").click();
  assert.deepEqual(await board(), scenarios.at(-1).before.flat(), "Undo board");
  assert.equal(Number(await score.textContent()), 0);
  await seed([[2, 4, 0, 0], empty, empty, empty]);
  const unchanged = await board();
  await move("ArrowLeft");
  assert.deepEqual(await board(), unchanged, "No-op board");
  assert.equal(Number(await score.textContent()), 0);

  await seed(scenarios.at(-1).before);
  await move("ArrowLeft");
  assert.equal(Number(await score.textContent()), 8);
  await game.locator("#new-game").click();
  assert.equal((await board()).filter(Boolean).length, 2);
  assert.equal(Number(await score.textContent()), 0);
}

if (import.meta.main) {
  const [gameUrl, tasksUrl] = process.argv.slice(2);
  if (!gameUrl || !tasksUrl)
    throw new Error("Pass the 2048 and task checklist preview URLs.");
  const browser = await chromium.launch();
  try {
    for (const [url, check] of [
      [gameUrl, checkGame],
      [
        tasksUrl,
        async (page, url) => {
          await page.goto(url);
          await checkTaskReload(page, artifactContent(page));
        },
      ],
    ]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(8_000);
      try {
        await check(page, url);
      } finally {
        await page.close();
      }
    }
    console.log(
      "Generated 2048 moves and checklist refresh passed in Chromium.",
    );
  } finally {
    await browser.close();
  }
}
