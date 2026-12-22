import { setTimeout as delay } from "node:timers/promises";

const actual = globalThis.fetch;
const idempotencyKeys = new Set();
let retryRequested = false;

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
  console.log("Fixture model called");
  if (prompt === "模拟上游故障")
    return new globalThis.Response(null, { status: 502 });
  if (prompt === "模拟截断")
    return globalThis.Response.json({
      choices: [{ finish_reason: "length", message: { content: "partial" } }],
    });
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
  if (prompt === "手动重试与筛选") {
    if (!retryRequested) {
      retryRequested = true;
      return new globalThis.Response(null, { status: 502 });
    }
    // A type-only mismatch does not prevent React bundling.
    return modelResponse({
      title: "记录操作",
      slug: "test-records",
      summary: "筛选和持久化",
      files: {
        "src/App.tsx": `
        import { useState } from "react";
        const budget: string = 1000;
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
            <output id="total">{Number(budget)-items.reduce((sum,x)=>sum+x.amount,0)}</output>
            {items.filter(x=>filter==="全部"||x.label===filter).map(x=><div key={x.id} className="record">{x.label} {x.amount}
            <button className="remove" onClick={()=>update(items.filter(y=>y.id!==x.id))}>删除</button></div>)}
          </main>
        }`,
      },
    });
  }
  if (prompt.startsWith("校验")) {
    const faults = {
      校验保留: ["src/main.tsx", "x".repeat(65537)],
      校验绝对路径: ["/src/App.tsx"],
      校验反斜杠: ["src\\extra.ts"],
      校验文件数: ["README.md"],
      校验样式路径: ["src/main.tsx", 'import "./../outside.css";'],
      校验目录: ["src/node_modules/pkg/index.ts"],
      校验规范化重复: ["./src/App.tsx"],
      校验数据: ["src/data.json", "{invalid}"],
      校验引用: ["src/note.txt"],
      校验依赖: ["package.json", '{"dependencies":{"other":"1"}}'],
      校验缺少入口: ["src/main.tsx"],
      校验总量: ["README.md", "x".repeat(60000)],
      校验路径: ["src/../private-client.module.css"],
      校验重复: ["src/app.tsx"],
      校验大小: ["src/large.css", "字".repeat(22000)],
      校验空白: ["src/empty.ts", "  "],
      校验字符: ["src/zero.ts", "\0"],
      校验构建: ["src/broken.ts"],
    };
    const [path, value = "invalid"] = faults[prompt];
    const files = {};
    const imports = {
      校验构建: 'import "./unknown";',
      校验引用: 'import "./note.txt";',
      校验依赖: 'import "other";',
    };
    if (prompt !== "校验缺少入口")
      files["src/App.tsx"] =
        (imports[prompt] ?? "") + "export default function App(){return null}";
    files[path] = value;
    if (prompt === "校验文件数") {
      for (let i = 0; i < 47; i++) files["src/extra" + i + ".md"] = "extra";
    }
    if (prompt === "校验总量") {
      for (const name of ["package.json", "index.html", "vite.config.ts"])
        files[name] = value;
    }
    return modelResponse({
      title: "校验初稿",
      slug: "test-bad",
      summary: "失败",
      files,
    });
  }
  await delay(350);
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
  if (
    currentVersion?.files?.["src/components/Revision.tsx"] &&
    (!currentVersion.files["src/data/budget.json"] ||
      currentVersion.files["src/main.tsx"] ||
      currentVersion.files["package.json"] ||
      !currentVersion.files["src/styles/label.module.css"])
  )
    throw new Error("Invalid iteration context");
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
      import styles from "./styles/label.module.css";
      import defaults from "./data/budget.json";
      export default function App() {
        const [amount, setAmount] = useState(200);
        const [spent, setSpent] = useState(() => window.promptshipStorage.get("spent", 0));
        return <main><h1 className={styles.title}>${title}</h1><Revision />
          <label htmlFor="amount">支出</label><input id="amount" type="number" value={amount}
            onChange={event => setAmount(Number(event.target.value))} />
          <button id="save" onClick={() => {
            const next = spent + amount;
            setSpent(next);
            window.promptshipStorage.set("spent", next);
          }}>添加</button><output id="balance">{defaults.limit - spent}</output>
        </main>;
      }
    `;
  return modelResponse({
    title,
    slug,
    summary: "测试版本 " + revision,
    files: {
      "src/main.tsx":
        'import "./styles/reset.css";\nthrow Error("untrusted-entry")',
      "src/promptship.d.ts": "untrusted-types",
      "index.html": "untrusted-html",
      "package.json": '{"scripts":{"postinstall":"untrusted-command"}}',
      "vite.config.ts": "untrusted-config",
      "src/notes.txt": "unused note",
      ...Object.fromEntries(
        Array.from({ length: 14 }, (_, i) => [
          "src/extra" + i + ".md",
          "extra",
        ]),
      ),
      "./src/App.tsx": app,
      "src/styles/reset.css": "body{--base-size:17px}",
      "src/styles/label.module.css": ".title{color:rgb(17,34,51)}",
      "src/data/budget.json": '{"limit":1000}',
      "src/components/Revision.tsx":
        'export function Revision() { return <p id="revision">版本 ' +
        revision +
        "</p>; }",
      "src/styles/app.css":
        "body{font:16px system-ui;background:#f1f5ee;margin:1rem}",
    },
  });
};
