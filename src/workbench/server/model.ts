import { buildBundle, type Source } from "./bundle";
import { WorkbenchError } from "./http";

const endpoint = "https://router.atoms.dev/api/v1/chat/completions";
const instructions = [
  "你为 PromptShip 生成真实可交互的单页工具，拒绝与用户目的无关的代码。",
  "只输出一个 JSON 对象，含 title、slug、summary、html、css、js，六项都是字符串。",
  "slug 用 3 到 48 位小写英文字母、数字和连字符，以字母开头、字母或数字结尾。",
  "html 只写 body 内的普通语义 HTML。不含 script、链接跳转或内联事件。",
  "css 自包含并响应式。js 是普通脚本，通过 DOM 事件实现业务逻辑。",
  "使用 window.promptshipStorage.get(key, fallback) 和 window.promptshipStorage.set(key, value) 保存 JSON 值。",
  "禁止联网、外部依赖、eval、动态权限或原生接口。使用 textContent 显示用户输入。",
  "已有版本时输出修改后的完整应用，保留原有交互和本地数据格式。",
].join("\n");

export function modelConfig() {
  const apiKey = process.env.ATOMS_ROUTER_API_KEY;
  const model = process.env.ATOMS_ROUTER_MODEL;
  if (!apiKey || !model) {
    throw new WorkbenchError(
      503,
      "Atoms Router 尚未配置，请先配置服务端密钥和模型。",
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
      response.status === 429
        ? "模型调用频率过高，请稍后重试。"
        : "Atoms Router 调用失败，请检查额度和模型配置。",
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
  let parsed: unknown;
  try {
    const trimmed = content.trim();
    const fenced = /^\x60\x60\x60(?:json)?\s*([\s\S]+?)\s*\x60\x60\x60$/i.exec(
      trimmed,
    );
    parsed = JSON.parse(fenced?.[1] ?? trimmed) as unknown;
  } catch {
    throw new WorkbenchError(502, "模型没有返回可读取的应用内容，请重试。");
  }
  return buildBundle(parsed);
}
