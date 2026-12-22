import { createHash } from "node:crypto";
import { request } from "node:http";
import type { BuildDetails, SandboxReport } from "../types";
import type { ReactSource } from "./bundle";
import { WorkbenchError, objectValue } from "./http";
import { finishReactProject } from "./react-project";

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function buildInput(source: ReactSource) {
  const files = Object.keys(source.files)
    .filter((path) => path.startsWith("src/") && !path.endsWith(".d.ts"))
    .sort();
  const body = JSON.stringify(
    Object.fromEntries(files.map((path) => [path, source.files[path]])),
  );
  return { body, details: { digest: hash(body), inputs: files } };
}

function send(id: string, body: string) {
  return new Promise<string>((resolve, reject) => {
    const req = request(
      {
        socketPath:
          process.env.PROMPTSHIP_BUILD_SOCKET ||
          "/run/promptship-builder/build.sock",
        method: "POST",
        path: "/" + id,
        agent: false,
        headers: { "content-length": Buffer.byteLength(body) },
        signal: AbortSignal.timeout(30000),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("error", reject);
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2500000) res.destroy(new Error("Large response"));
          else chunks.push(chunk);
        });
        res.on("end", () =>
          res.statusCode === 200
            ? resolve(Buffer.concat(chunks).toString())
            : reject(new Error("Bad response")),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function metric(n: unknown) {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
    throw new Error("Invalid build metric");
  return n;
}
function reportOf(value: unknown, id: string): SandboxReport {
  const r = objectValue(value);
  if (
    r.name !== "ps-build-" + id ||
    typeof r.image !== "string" ||
    !/^[a-f0-9]{64}$/.test(r.image) ||
    typeof r.cleaned !== "boolean"
  )
    throw new Error("Invalid receipt");
  return {
    name: r.name,
    image: r.image,
    exitCode: r.exitCode === null ? null : metric(r.exitCode),
    cleaned: r.cleaned,
    elapsed: metric(r.elapsed),
    cleanupMs: metric(r.cleanupMs),
  };
}

export class BuildFailure extends WorkbenchError {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(retryable ? 503 : 502, message);
  }
}
export async function compile(
  id: string,
  source: ReactSource,
  body: string,
  details: BuildDetails,
) {
  let raw: string;
  try {
    raw = await send(id, body);
  } catch {
    throw new BuildFailure("无法连接构建沙箱或等待超时。");
  }
  try {
    const value = objectValue(JSON.parse(raw));
    if (value.error === "busy")
      throw new BuildFailure("构建资源紧张，请稍后重试。");
    const report = reportOf(value.report, id);
    details.report = report;
    if (!report.cleaned)
      throw new BuildFailure("构建环境清理未确认，本次结果未保存。");
    if (value.error === "timeout")
      throw new BuildFailure("沙箱构建超时，已终止。");
    if (
      report.exitCode === 2 &&
      ["syntax", "dependency", "output"].includes(String(value.error))
    ) {
      const location =
        typeof value.file === "string" &&
        details.inputs.includes(value.file) &&
        typeof value.line === "number"
          ? `（${value.file} 第 ${metric(value.line)} 行）`
          : "";
      const reason =
        value.error === "dependency"
          ? "引用了不存在的文件或不支持的依赖"
          : value.error === "output"
            ? "构建产物为空、过大或样式无效"
            : "请检查组件语法、导出和导入";
      throw new BuildFailure(
        `React 项目构建失败${location}，${reason}。`,
        false,
      );
    }
    if (report.exitCode !== 0)
      throw new BuildFailure("沙箱异常退出，未保存本次构建。");
    const { js, css } = value;
    if (
      value.error ||
      value.digest !== details.digest ||
      typeof js !== "string" ||
      !js.trim() ||
      typeof css !== "string" ||
      /<\/style/i.test(css) ||
      Buffer.byteLength(js + css) > 1000000
    )
      throw new Error("Invalid artifacts");
    report.peak = metric(objectValue(value.report).peak);
    report.compileMs = metric(objectValue(value.report).compileMs);
    const bundle = finishReactProject(source, { js, css });
    details.outputs = Object.entries({
      "application.js": js,
      "application.css": css,
    })
      .filter(([, text]) => text)
      .map(([path, text]) => ({
        path,
        bytes: Buffer.byteLength(text),
        sha256: hash(text),
      }));
    return bundle;
  } catch (e) {
    if (e instanceof BuildFailure) throw e;
    throw new BuildFailure("沙箱返回的构建结果未通过校验。");
  }
}
