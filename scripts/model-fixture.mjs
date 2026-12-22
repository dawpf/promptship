import { setTimeout as delay } from "node:timers/promises";

const actual = globalThis.fetch;
let disconnected;
const seen = new Map();
const idempotencyKeys = new Set();

function modelResponse({ files, ...metadata }) {
  const sections = [
    ["json", JSON.stringify(metadata)],
    ...Object.entries(files).map(([path, body]) => [
      path.split(".").at(-1) + " " + path,
      body,
    ]),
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
    (idempotencyKeys.has(idempotencyKey) && idempotencyKey !== disconnected)
  ) {
    throw new Error("Unexpected model request");
  }
  idempotencyKeys.add(idempotencyKey);
  const request = JSON.parse(init.body);
  if (request.model !== process.env.PROMPTSHIP_MODEL_ID) {
    throw new Error("Unexpected model ID");
  }
  const {
    request: prompt,
    currentVersion,
    correction,
  } = JSON.parse(request.messages[1].content);
  const previous = seen.get(prompt) ?? 0;
  seen.set(prompt, previous + 1);
  if (prompt === "模拟停止") {
    await delay(4100);
    console.log("late response delivered");
  }
  if (prompt === "中断恢复" || prompt === "保存恢复") await delay(900);
  if (prompt === "模拟断线") {
    if (!previous) {
      disconnected = idempotencyKey;
      throw new TypeError("socket closed");
    }
    if (idempotencyKey !== disconnected)
      return new globalThis.Response(null, { status: 400 });
  }
  if (prompt === "模拟额度耗尽")
    return globalThis.Response.json(
      { error: { code: "insufficient_quota" } },
      { status: 429 },
    );
  if (prompt === "模拟长限流" || (!previous && prompt === "模拟暂时限流"))
    return globalThis.Response.json(
      {},
      {
        status: 429,
        headers: {
          "retry-after": prompt === "模拟长限流" ? "300" : "2",
          "x-request-id": "fixture-429",
        },
      },
    );
  if (prompt === "模拟波动后截断") {
    if (!previous) return new globalThis.Response(null, { status: 503 });
    if (!correction?.includes("截断"))
      return globalThis.Response.json({
        choices: [{ finish_reason: "length", message: { content: "partial" } }],
        usage: { completion_tokens: 12000 },
      });
  }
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
  if (prompt === "类型纠错与筛选" || prompt === "连续类型错误") {
    // This compiles with esbuild. A new version must not be saved until
    // the checker returns feedback including the failing source location.
    const repaired =
      prompt === "类型纠错与筛选" &&
      correction?.includes("TS2339") &&
      correction.includes("src/App.tsx") &&
      correction.includes("invalidRows.map");
    return modelResponse({
      title: "记录操作",
      slug: "test-records",
      summary: "筛选和持久化",
      files: {
        "src/App.tsx": repaired
          ? `
        import { useState } from "react";
        type Item = {id:string; label:string; amount:number};
        export default function App(){
          const [items,setItems]=useState(()=>window.promptshipStorage.get<Item[]>("items",[]));
          const [filter,setFilter]=useState("全部");
          const options=["餐饮","交通"].map(label=><option key={label}>{label}</option>);
          function update(next:Item[]){setItems(next);window.promptshipStorage.set("items",next)}
          return <main>
            <form onSubmit={event=>{
              event.preventDefault();
              const data=new FormData(event.currentTarget);
              update([...items,{id:crypto.randomUUID(),label:String(data.get("category")),amount:Number(data.get("amount"))}])
            }}>
            <input name="amount" id="amount" type="number"/><select name="category" id="category">{options}</select><button id="add">添加</button></form>
            <select id="filter" value={filter} onChange={e=>setFilter(e.target.value)}><option>全部</option>{options}</select>
            <output id="total">{1000-items.reduce((sum,x)=>sum+x.amount,0)}</output>
            {items.filter(x=>filter==="全部"||x.label===filter).map(x=><div key={x.id} className="record">{x.label} {x.amount}
            <button className="remove" onClick={()=>update(items.filter(y=>y.id!==x.id))}>删除</button></div>)}
          </main>
        }`
          : `
          const invalidRows = window.promptshipStorage.get("items", []);
          export default function App(){return <p>{invalidRows.map(x=>x.amount)}</p>}`,
      },
    });
  }
  if (prompt.startsWith("校验")) {
    const faults = {
      校验保留: ["src/main.tsx", "包含平台预留文件"],
      校验路径: ["src/private-client.module.css", "文件路径或扩展名无效"],
      校验重复: ["src/app.tsx", "文件路径重复"],
      校验大小: ["src/large.css", "单文件超过", "字".repeat(22000)],
      校验空白: ["src/empty.ts", "文件内容为空", "  "],
      校验字符: ["src/zero.ts", "文件包含空字符", "\0"],
      校验构建: ["src/broken.ts", "引用了不存在的文件", "export {}"],
    };
    const [path, reason, value = "invalid"] = faults[prompt];
    if (!correction || !correction.includes(reason)) {
      return modelResponse({
        title: "校验初稿",
        slug: "test-bad",
        summary: "失败",
        files: {
          "src/App.tsx":
            prompt === "校验构建"
              ? 'import "./unknown"; export default function App(){return null}'
              : "export default function App(){return null}",
          [path]: value,
        },
      });
    }
  }
  if (prompt !== "模拟停止") await delay(350);
  if (prompt.startsWith("回归任务清单")) {
    return modelResponse({
      title: "回归任务清单",
      slug: "regression-checklist",
      summary: "勾选和恢复任务",
      files: {
        "src/App.tsx": `
          import { useState } from "react";
          import "./styles/app.css";
          const key = "regression-checklist";
          type Task = { text: string; done: boolean };
          export default function App() {
            const [tasks, setTasks] = useState<Task[]>(() => window.promptshipStorage.get(key, []));
            function save(next: Task[]) {
              setTasks(next);
              window.promptshipStorage.set(key, next);
            }
            return <main>
              <form id="add-form" onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const text = String(new FormData(form).get("task")).trim();
                if (text) save([...tasks, {text, done: false}]);
                form.reset();
              }}>
                <label htmlFor="task-input">任务</label>
                <input name="task" id="task-input" required />
                <button>添加</button>
              </form>
              <ul id="task-list" data-ready="true">{tasks.map((task, index) =>
                <li key={index}><label><input type="checkbox" checked={task.done}
                  onChange={(event) => {
                    const done = event.target.checked;
                    save(tasks.map((item, i) => i === index ? {...item, done} : item));
                  }} />{task.text}</label></li>
              )}</ul>
              <p id="hidden-part" hidden>仅在需要时显示</p>
            </main>;
          }
        `,
        "src/styles/app.css": "body{font:16px system-ui}",
      },
    });
  }
  const revision = currentVersion ? 2 : 1;
  const slug = (prompt.match(/test-[a-f0-9]{10}/) || [
    currentVersion?.slug ?? "test-app",
  ])[0];
  const title = "PromptShip 测试预算器";
  const app =
    prompt === "故障"
      ? 'import "./missing-module"; export default function App() { return <p>无效</p>; }'
      : `
      import { useState } from "react";
      import { Revision } from "./components/Revision";
      import "./styles/app.css";
      export default function App() {
        const [amount, setAmount] = useState(200);
        const [spent, setSpent] = useState(() => window.promptshipStorage.get("spent", 0));
        return <main><h1>${title}</h1><Revision />
          <label htmlFor="amount">支出</label><input id="amount" type="number" value={amount}
            onChange={event => setAmount(Number(event.target.value))} />
          <button id="save" onClick={() => {
            const next = spent + amount;
            setSpent(next);
            window.promptshipStorage.set("spent", next);
          }}>添加</button><output id="balance">{1000 - spent}</output>
        </main>;
      }
    `;
  return modelResponse({
    title,
    slug,
    summary: "测试版本 " + revision,
    files: {
      "src/App.tsx": app,
      "src/components/Revision.tsx":
        'export function Revision() { return <p id="revision">版本 ' +
        revision +
        "</p>; }",
      "src/styles/app.css":
        "body{font:16px system-ui;background:#f1f5ee;margin:1rem}",
    },
  });
};
