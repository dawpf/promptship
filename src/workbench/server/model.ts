import { randomBytes } from "node:crypto";
import { buildBundle, type Source } from "./bundle";
import { WorkbenchError } from "./http";

const endpoint = "https://sharecloud.succaiss.com/v1/chat/completions";
const upstreamErrors: Partial<Record<number, string>> = {
  401: "模型服务拒绝了 API Key，请检查服务端配置。",
  402: "模型服务额度不足，请检查 API 账户余额。",
  403: "模型服务拒绝访问，请检查 API Key 的模型权限。",
  404: "模型服务未找到所选模型，请检查模型 ID。",
  429: "模型服务请求受限，请稍后重试。",
};
const instructions = [
  "你为 PromptShip 生成自包含、可交互的单页网站，包括品牌官网、活动落地页、作品集、管理后台界面、数据看板和交互工具。按用户指定的类型、内容和视觉风格制作页面，避免无关代码。",
  "按顺序输出四个 Markdown 代码块，语言分别标记为 json、html、css、javascript。每个代码块的起止围栏各占一行。json 只含 title、slug、summary 三个字符串。其余三个代码块直接写对应的完整代码，不转义为 JSON 字符串。省略额外的解释和项目文件清单。",
  "slug 用 3 到 48 位小写英文字母、数字和连字符，以字母开头、字母或数字结尾。",
  "html 只写 body 内的普通语义 HTML。不含 script、链接跳转或内联事件。页面使用清晰的视觉层级、自包含资源和适配桌面及手机的 CSS。",
  "js 是普通脚本，通过 DOM 事件和按钮实现同页导航、视图切换、表单校验、计算、筛选、排序和本地状态更新。按需求实现其中适用的交互。",
  "区分有效操作、无效操作和边界输入。以操作前后的实际状态判断是否发生变更，覆盖状态变了但分数、计数或其他派生值不变的情况。只在满足条件时执行后续动作。",
  "一次操作处理多条记录或多个分组时，每条记录或分组只处理一次，核对汇总值与单次副作用，避免循环中重复计数、保存或触发动作。修改时走查修复场景及相关的原有成功路径。",
  "需要保留的本地状态用 window.promptshipStorage.get(key, fallback) 和 window.promptshipStorage.set(key, value) 保存 JSON 值。初始化先恢复已有记录，仅在缺少记录时使用默认值，然后渲染初始画面。初始值与默认值相同也要渲染。每条成功修改持久状态的路径都保存，确保刷新后恢复记录及其状态。",
  "按需求组合下列能力的规则。仅实现用户所需的能力，各项状态和操作使用同一份数据。",
  "编辑器：用结构化 JSON 记录作品的内容、位置和样式。一次完成的编辑只记一条撤销历史，拖动在提交时记一次，原地操作和取消不入历史。撤销、重做和删除须保持作品状态一致。刷新恢复作品，撤销和重做历史留在当前会话。关键编辑操作提供可见控件，支持键盘和触屏，保留文本输入的原生按键行为。简单排版用 DOM 和 CSS，需要 2D 绘图时由 JavaScript 创建 Canvas。",
  "文件工具：由用户显式选择一个本地文件，使用 File API 在当前浏览器读取。界面说明支持的格式、编码和大小上限，读取前检查大小，解析时验证内容；如使用 accept 选择提示，用 JavaScript 设置。成功校验后才替换结果，取消选择或失败保留上一次成功结果并给出相应状态，较早的读取结果不得覆盖较新的选择。结果按文本渲染，只保存约定的小体积 JSON 设置。当前产物可做页面预览并提供可选中文本，文件下载、写回、目录访问和云端上传标为待接入。",
  "多步流程：在同一页面内管理当前步骤、进入条件及校验。保留返回时已填内容，确认页使用最新数据。保存当前步骤和非敏感草稿，刷新后恢复。通过可见的上一步和下一步导航，校验失败留在当前步骤并定位错误字段。最终动作由用户确认，本地只登记一次，刷新可恢复演示完成状态。重新开始创建新草稿。独立步骤链接和真实业务提交标为待接入。",
  "网页应用存储用于小体积 JSON 草稿，序列化后每个存储空间总量受限。保存提示只如实描述当前浏览器内的行为；应用存储接口没有持久化结果回执。",
  "真实登录鉴权、调用业务 API 或读写服务端数据库、表单送达、邮件、支付、跨端同步和多人共享需要后端。涉及这些需求时，保留可在本地工作的界面和交互，在页面上把示例数据和模拟操作标为演示，把依赖后端的动作标为待接入。不得声称模拟操作已经在真实系统完成。",
  "禁止联网、外部依赖、eval、请求额外权限或调用设备原生接口。允许在沙箱内使用标准 DOM、File API 和 2D Canvas。使用 textContent 显示用户输入。",
  "已有版本时输出修改后的完整应用，保留原有交互和本地数据格式。",
].join("\n");

function createIdempotencyKey() {
  // 模型接口要求 UUIDv7，其前 48 位为毫秒时间戳。
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export function modelConfig() {
  const apiKey = process.env.PROMPTSHIP_MODEL_API_KEY?.trim();
  const model = process.env.PROMPTSHIP_MODEL_ID?.trim();
  if (!apiKey || !model) {
    throw new WorkbenchError(
      503,
      "大模型接入尚未配置，请先配置服务端密钥和模型。",
    );
  }
  return { apiKey, model };
}

export async function generateApplication(
  prompt: string,
  base: Source | null,
  config: ReturnType<typeof modelConfig>,
) {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.apiKey,
        "Content-Type": "application/json",
        "Idempotency-Key": createIdempotencyKey(),
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 12_000,
        messages: [
          { role: "system", content: instructions },
          {
            role: "user",
            content: JSON.stringify({ request: prompt, currentVersion: base }),
          },
        ],
      }),
      redirect: "error",
      signal: AbortSignal.timeout(52_000),
      cache: "no-store",
    });
  } catch {
    throw new WorkbenchError(502, "模型连接超时或不可用，请重试。");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new WorkbenchError(
      502,
      upstreamErrors[response.status] ??
        "模型服务暂时无法完成调用，请稍后重试。",
    );
  }

  let data: { choices?: { message?: { content?: unknown } }[] };
  try {
    const body = await response.text();
    if (body.length > 512_000) throw new Error("Oversized response");
    data = JSON.parse(body) as typeof data;
  } catch {
    throw new WorkbenchError(502, "模型返回了无效的数据，请重试。");
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new WorkbenchError(502, "模型没有返回可用内容，请重试。");
  }
  let source: Source;
  try {
    const blocks = Array.from(
      content.matchAll(
        /^\x60\x60\x60([a-z]+)[\t ]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60[\t ]*\r?$/gim,
      ),
    );
    const [metadata, html, css, js] = blocks;
    if (
      blocks.length !== 4 ||
      metadata[1].toLowerCase() !== "json" ||
      html[1].toLowerCase() !== "html" ||
      css[1].toLowerCase() !== "css" ||
      !/^(?:javascript|js)$/i.test(js[1])
    )
      throw new Error("Unexpected model output sections");
    const { title, slug, summary } = JSON.parse(metadata[2]) as Pick<
      Source,
      "title" | "slug" | "summary"
    >;
    source = { title, slug, summary, html: html[2], css: css[2], js: js[2] };
  } catch {
    throw new WorkbenchError(502, "模型没有返回可读取的应用内容，请重试。");
  }
  return buildBundle(source);
}
