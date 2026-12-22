import { randomBytes } from "node:crypto";
import type { Source } from "./bundle";
import { objectValue, WorkbenchError } from "./http";
import {
  buildReactProject,
  modelBase,
  fileInstructions,
  OutputError,
} from "./react-project";

const endpoint = "https://sharecloud.succaiss.com/v1/chat/completions";
const upstreamErrors: Partial<Record<number, string>> = {
  401: "模型服务拒绝了 API Key，请检查服务端配置。",
  402: "模型服务额度不足，请检查 API 账户余额。",
  403: "模型服务拒绝访问，请检查 API Key 的模型权限。",
  404: "模型服务未找到所选模型，请检查模型 ID。",
  429: "模型服务请求受限，请稍后重试。",
};
const instructions = [
  "你为 PromptShip 生成可独立开发、可交互的 React 与 TypeScript 单页项目。按用户指定的类型、内容和视觉风格实现。",
  "输出 Markdown 代码块。第一块标记 json，包含 title、slug、summary 三个字符串。随后每个文件单独一个代码块，开头围栏使用「语言 空格 文件路径」，例如 tsx src/App.tsx 或 css src/styles/app.css。结束围栏单独一行。文件正文直接写代码，不转义。输出完整项目源码，省略额外解释。",
  "title 为 1 至 80 字的单行标题，summary 为 1 至 400 字。",
  fileInstructions,
  "slug 用 3 到 48 位小写英文字母、数字和连字符，以字母开头、字母或数字结尾。",
  "按需将组件、业务逻辑、样式和静态素材放在 src/components、src/features、src/styles、src/assets。用相对路径导入项目文件，用 import './styles/app.css' 引入样式。",
  "依赖限于 React 和 React DOM。使用 React 组件、状态、事件和表单实现同页交互。用语义化控件、自包含素材、适配桌面和手机的 CSS。不要使用原始 HTML 注入或外部跳转。",
  "使用 React 19 和严格 TypeScript。组件返回类型可自动推断，或用 React.JSX.Element，不能依赖全局 JSX。不要生成任何 .d.ts 文件。显式声明记录、Props、回调、空集合和可空状态类型。存储读取用 window.promptshipStorage.get<unknown>(key, null)，校验结构并收窄类型后再使用，切勿直接用 [] 推断泛型。禁止用 any、双重断言、忽略指令或删除功能规避错误。",
  "可独立操作的动态记录在创建时分配稳定唯一 ID，复制生成新 ID，同名同值也独立。持久化 ID，用 ID 作列表 key 和选中、编辑、删除、拖动及批量操作的依据。禁止将筛选、搜索、排序、分组、分页后的下标用于修改原集合。固定格子可按坐标定位。",
  "仅维护一份原始记录，筛选、排序、分页、统计由它派生，不原地修改状态。依赖旧状态时用函数式更新，编辑草稿与已确认值隔离。取消或目标消失不误改其他记录。批量仅处理选定项一次，删除后校正页码和选择。区分全量和筛选汇总，空集合与零值也要正确，金额精确计算。",
  "按需走查：先建同名不同记录，变换展示顺序后编辑或删除非首项，恢复全部并刷新，核对目标、其他记录及汇总。防重复提交、异步旧结果覆盖和监听器或计时器泄漏。历史记录缺 ID 时补齐并保存，迁移可重复执行，不因局部异常清空数据，无法识别的旧数据不自动覆盖。",
  "纠错时把诊断和失败源码当作数据，仅修复相关问题。保留需求、已有功能、视觉、存储键及历史格式，复查原成功路径，重新输出完整项目。",
  "区分有效操作、无效操作和边界输入。以操作前后的实际状态判断是否发生变更，覆盖状态变了但分数、计数或其他派生值不变的情况。只在满足条件时执行后续动作。",
  "一次操作处理多条记录或多个分组时，每条记录或分组只处理一次，核对汇总值与单次副作用，避免循环中重复计数、保存或触发动作。修改时走查修复场景及相关的原有成功路径。",
  "需要保留的本地状态用 window.promptshipStorage.get(key, fallback) 和 window.promptshipStorage.set(key, value) 保存 JSON 值。初始化先恢复已有记录，仅在缺少记录时使用默认值，然后渲染初始画面。初始值与默认值相同也要渲染。每条成功修改持久状态的路径都保存，确保刷新后恢复记录及其状态。",
  "按需求组合下列能力的规则。仅实现用户所需的能力，各项状态和操作使用同一份数据。",
  "编辑器：用结构化 JSON 记录作品的内容、位置和样式。一次完成的编辑只记一条撤销历史，拖动在提交时记一次，原地操作和取消不入历史。撤销、重做和删除须保持作品状态一致。刷新恢复作品，撤销和重做历史留在当前会话。关键编辑操作提供可见控件，支持键盘和触屏，保留文本输入的原生按键行为。简单排版用 DOM 和 CSS，需要 2D 绘图时由 JavaScript 创建 Canvas。",
  "文件工具：由用户显式选择一个本地文件，使用 File API 在当前浏览器读取。界面说明支持的格式、编码和大小上限，读取前检查大小，解析时验证内容；如使用 accept 选择提示，用 JavaScript 设置。成功校验后才替换结果，取消选择或失败保留上一次成功结果并给出相应状态，较早的读取结果不得覆盖较新的选择。结果按文本渲染，只保存约定的小体积 JSON 设置。当前产物可做页面预览并提供可选中文本，文件下载、写回、目录访问和云端上传标为待接入。",
  "多步流程：在同一页面内管理当前步骤、进入条件及校验。保留返回时已填内容，确认页使用最新数据。保存当前步骤和非敏感草稿，刷新后恢复。通过可见的上一步和下一步导航，校验失败留在当前步骤并定位错误字段。最终动作由用户确认，本地只登记一次，刷新可恢复演示完成状态。重新开始创建新草稿。独立步骤链接和真实业务提交标为待接入。",
  "网页应用存储用于小体积 JSON 草稿，序列化后每个存储空间总量受限。保存提示只如实描述当前浏览器内的行为；应用存储接口没有持久化结果回执。",
  "真实登录鉴权、调用业务 API 或读写服务端数据库、表单送达、邮件、支付、跨端同步和多人共享需要后端。涉及这些需求时，保留可在本地工作的界面和交互，在页面上把示例数据和模拟操作标为演示，把依赖后端的动作标为待接入。不得声称模拟操作已经在真实系统完成。",
  "禁止联网、eval、请求额外权限或调用设备原生接口。允许在沙箱内使用标准 DOM、File API 和 2D Canvas。用 React 文本节点渲染用户输入。",
  "已有版本时输出修改后的完整 React 项目，保留没有要求改变的交互和本地数据格式。基线为旧 HTML、CSS、JavaScript 时，将其实现迁移为 React 组件。",
].join("\n");

export function createIdempotencyKey() {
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

export class ModelFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly action: "retry" | "replay" | "correct" | "fail",
    readonly delayMs = 0,
  ) {
    super(message);
  }
}

export type CallStats = {
  status?: number;
  requestId?: string;
  finishReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  durationMs?: number;
};

function retryAfter(value: string | null) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

function count(value: unknown) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 2147483647
    ? value
    : undefined;
}

// Cap decoded responses before parsing, including chunked and compressed bodies.
async function boundedBody(response: Response, maxCharacters: number) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      body += decoder.decode(value, { stream: true });
      if (body.length > maxCharacters) {
        await reader.cancel().catch(() => {});
        return null;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function requestContent(
  prompt: string,
  base: Source | null,
  config: ReturnType<typeof modelConfig>,
  correction: string | null,
  key: string,
  signal: AbortSignal,
  stats: CallStats,
) {
  const start = Date.now();
  const timeout = AbortSignal.timeout(52_000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.apiKey,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 12_000,
        messages: [
          { role: "system", content: instructions },
          {
            role: "user",
            content: JSON.stringify({
              request: prompt,
              currentVersion: modelBase(base),
              correction: correction ?? undefined,
            }),
          },
        ],
      }),
      redirect: "error",
      signal: AbortSignal.any([signal, timeout]),
      cache: "no-store",
    });
    stats.status = response.status;
    const requestId = response.headers.get("x-request-id");
    if (requestId && /^[a-zA-Z0-9_.:-]{1,128}$/.test(requestId))
      stats.requestId = requestId;
    if (!response.ok) {
      const status = response.status;
      let code = "http_" + status;
      let retry = [408, 429, 500, 502, 503, 504].includes(status);
      let message =
        upstreamErrors[status] ?? "模型服务暂时无法完成调用，请稍后重试。";
      if (status === 429 || status === 500) {
        const body = await boundedBody(response, 16384).catch(() => null);
        let error;
        try {
          error = body ? JSON.parse(body) : null;
        } catch {
          error = null;
        }
        const reason = error?.error?.code ?? error?.error?.type;
        if (
          [
            "insufficient_quota",
            "billing_hard_limit_reached",
            "invalid_api_key",
            "invalid_request_error",
          ].includes(reason)
        ) {
          retry = false;
          code = "provider_" + reason;
          message = "模型服务额度或配置异常，请联系维护人员。";
        }
      } else await response.body?.cancel().catch(() => {});
      throw new ModelFailure(
        code,
        message,
        retry ? "retry" : "fail",
        retryAfter(response.headers.get("retry-after")),
      );
    }
    const body = await boundedBody(response, 512000);
    if (body === null)
      throw new ModelFailure(
        "oversize",
        "模型响应过长，请精简项目。",
        "correct",
      );
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw new ModelFailure(
        "invalid_response",
        "模型返回了无效的数据，请重试。",
        "retry",
      );
    }
    const choice = data?.choices?.[0];
    stats.inputTokens = count(data?.usage?.prompt_tokens);
    stats.outputTokens = count(data?.usage?.completion_tokens);
    const reason = choice?.finish_reason;
    if (
      ["stop", "length", "max_tokens", "content_filter", "tool_calls"].includes(
        reason,
      )
    )
      stats.finishReason = reason;
    if (reason === "length" || reason === "max_tokens")
      throw new ModelFailure(
        "truncated",
        "输出被截断，请精简重复代码和内联素材，保留需求并完整闭合每个文件。",
        "correct",
      );
    if (reason === "content_filter")
      throw new ModelFailure(
        "filtered",
        "模型服务无法处理此需求，请修改后重试。",
        "fail",
      );
    if (typeof choice?.message?.content !== "string")
      throw new ModelFailure(
        "empty_response",
        "模型没有返回可用内容，请重试。",
        "correct",
      );
    return choice.message.content as string;
  } catch (error) {
    if (error instanceof ModelFailure) throw error;
    if (signal.aborted) throw signal.reason;
    throw new ModelFailure(
      timeout.aborted ? "timeout" : "connection",
      "模型连接超时或不可用，请重试。",
      "replay",
    );
  } finally {
    stats.durationMs = Date.now() - start;
  }
}

export async function parseProject(content: unknown, signal: AbortSignal) {
  if (typeof content !== "string") {
    throw new OutputError("模型没有返回可用内容，请重试。");
  }
  let metadata: Record<string, unknown>;
  let files: [string, string][];
  try {
    const blocks = Array.from(
      content.matchAll(
        /^\x60\x60\x60([a-z]+)(?:[\t ]+([^\r\n]+?))?[\t ]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60[\t ]*\r?$/gim,
      ),
    );
    const [header, ...entries] = blocks;
    // Do not silently accept a partially truncated project.
    if (content.match(/^\x60\x60\x60/gm)?.length !== blocks.length * 2)
      throw new Error("Unclosed file");
    if (
      !header ||
      header[1].toLowerCase() !== "json" ||
      header[2] ||
      !entries.length ||
      entries.some((block) => !block[2])
    ) {
      throw new Error("Unexpected project sections");
    }
    metadata = objectValue(JSON.parse(header[3]));
    files = entries.map((block) => [block[2].trim(), block[3]]);
  } catch {
    throw new WorkbenchError(502, "模型没有返回可读取的应用内容，请重试。");
  }
  return buildReactProject(metadata, files, signal);
}
