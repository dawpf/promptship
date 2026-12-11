import { setTimeout as delay } from "node:timers/promises";
import { travelBudgetFixture } from "./travel-budget-fixture.mjs";

const actual = globalThis.fetch;
const idempotencyKeys = new Set();

function modelResponse({ html, css, js, ...metadata }) {
  const sections = [
    ["json", JSON.stringify(metadata)],
    ["html", html],
    ["css", css],
    ["javascript", js],
  ];
  const content = sections
    .map(([language, body]) =>
      ["\x60\x60\x60" + language, body, "\x60\x60\x60"].join("\n"),
    )
    .join("\n\n");
  return globalThis.Response.json({ choices: [{ message: { content } }] });
}

globalThis.fetch = async (input, init) => {
  if (String(input) !== "https://sharecloud.succaiss.com/v1/chat/completions")
    return actual(input, init);
  const headers = new globalThis.Headers(init.headers);
  const idempotencyKey = headers.get("Idempotency-Key");
  if (
    init.method !== "POST" ||
    headers.get("Authorization") !== "Bearer fixture" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      idempotencyKey ?? "",
    ) ||
    idempotencyKeys.has(idempotencyKey)
  ) {
    throw new Error("Unexpected model request");
  }
  idempotencyKeys.add(idempotencyKey);
  const request = JSON.parse(init.body);
  if (request.model !== process.env.PROMPTSHIP_MODEL_ID) {
    throw new Error("Unexpected model ID");
  }
  const { request: prompt, currentVersion } = JSON.parse(
    request.messages[1].content,
  );
  if (prompt === "模拟密钥无效" || prompt === "模拟额度不足") {
    return globalThis.Response.json(
      { error: { message: "upstream-only-detail" } },
      { status: prompt === "模拟密钥无效" ? 401 : 402 },
    );
  }
  if (prompt === "模拟模型只返回说明") {
    return globalThis.Response.json({
      choices: [{ message: { content: "请先安装框架，再创建项目。" } }],
    });
  }
  await delay(350);
  if (request.model === "promptship-travel-budget-fixture") {
    return modelResponse(travelBudgetFixture());
  }
  if (prompt.startsWith("回归任务清单")) {
    return modelResponse({
      title: "回归任务清单",
      slug: "regression-checklist",
      summary: "勾选和恢复任务",
      html: '<form id="add-form"><label for="task-input">任务</label><input id="task-input" required><button>添加</button></form><ul id="task-list"></ul><p id="hidden-part" hidden>仅在需要时显示</p>',
      css: "body{font:16px system-ui}",
      js: `
        const key = "regression-checklist";
        const storage = window.promptshipStorage;
        const tasks = storage.get(key, []);
        const form = document.getElementById("add-form");
        const input = document.getElementById("task-input");
        const list = document.getElementById("task-list");
        function render() {
          list.replaceChildren();
          for (const task of tasks) {
            const item = document.createElement("li");
            const label = document.createElement("label");
            const box = document.createElement("input");
            box.type = "checkbox";
            box.checked = task.done;
            box.addEventListener("change", () => {
              task.done = box.checked;
              storage.set(key, tasks);
            });
            label.append(box, task.text);
            item.append(label);
            list.append(item);
          }
        }
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          tasks.push({ text: input.value, done: false });
          storage.set(key, tasks);
          form.reset();
          render();
        });
        render();
        list.dataset.ready = "true";
      `,
    });
  }
  const revision = currentVersion ? 2 : 1;
  const slug = (prompt.match(/test-[a-f0-9]{10}/) || [
    currentVersion?.slug ?? "test-app",
  ])[0];
  const title = prompt.includes("计分板")
    ? "PromptShip 计分板"
    : "PromptShip 测试预算器";
  const source = {
    title,
    slug,
    summary: "测试版本 " + revision,
    html:
      "<main><h1>" +
      title +
      '</h1><p id="revision">版本 ' +
      revision +
      '</p><label for="amount">支出</label><input id="amount" type="number" value="200"><button id="save" type="button">添加</button><output id="balance">1000</output></main>',
    css: "body{font:16px system-ui;background:#f1f5ee;margin:1rem} input{margin:.4rem} button{margin:.4rem}",
    js: prompt.includes("故障")
      ? "let = ;"
      : [
          'const balance=document.getElementById("balance");',
          'let total=window.promptshipStorage.get("spent",0);',
          "const render=()=>{balance.textContent=String(1000-total)};",
          'document.getElementById("save").addEventListener("click",()=>{',
          'total+=Number(document.getElementById("amount").value);',
          'window.promptshipStorage.set("spent",total);render();});render();',
        ].join(""),
  };
  return modelResponse(source);
};
