import { createHash } from "node:crypto";
import { posix } from "node:path";
import { build, type Plugin } from "esbuild";
import { strToU8, zipSync } from "fflate";
import {
  documentFormat,
  safeText,
  slugPattern,
  storageBootstrap,
  textField,
  type ReactSource,
  type Source,
} from "./bundle";
import { WorkbenchError } from "./http";
import { checkProject } from "./project-check";
import manifest from "./react-template/package.json";
import lockfile from "./react-template/package-lock.json";

export type ReactAssets = { js: string; css: string };

const maxFiles = 24;
const maxBytes = 65536;
const maxTotal = 228000;
const maxPath = 160;
const entry = "src/main.tsx";
const declaration = "src/promptship.d.ts";
export const fileInstructions = `仅提交 src/ 下的应用代码，必须有默认导出组件 src/App.tsx。路径大小写准确，目录和文件主名只用英文字母、数字、下划线和连字符，扩展名限 tsx、ts、jsx、js、css、svg。路径最多 ${maxPath} 字符，不区分大小写禁止重复。禁止输出平台提供的 ${entry}、${declaration}、HTML、依赖清单、锁文件和构建配置。最多 ${maxFiles} 个非空文件，不含空字符，UTF-8 单文件不超过 ${maxBytes} 字节，合计不超过 ${maxTotal} 字节。输出前检查相对导入都能解析，不能遗漏代码块。`;

export class OutputError extends WorkbenchError {
  constructor(
    message: string,
    readonly diagnostic: {
      file?: number;
      path?: string;
      bytes?: number;
      total?: number;
      line?: number;
      code?: string;
      risks?: string[];
    } = {},
    readonly stage = "output_files",
    readonly feedback?: string,
  ) {
    super(502, message);
  }
}
const modelFile =
  /^src\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:tsx?|jsx?|css|svg)$/i;
const reactImports = new Set([
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
]);
const entrySource = `import { createRoot } from "react-dom/client";
import App from "./App";

if (!window.promptshipStorage) {
  window.promptshipStorage = {
    get<T>(key: string, fallback: T): T {
      try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : JSON.parse(value) as T;
      } catch {
        return fallback;
      }
    },
    set(key: string, value: unknown) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    },
  };
}

createRoot(document.getElementById("root")!).render(<App />);
`;
const storageTypes = `declare module "*.svg" { const url: string; export default url; }
interface Window {
  promptshipStorage: {
    get<T>(key: string, fallback: T): T;
    set(key: string, value: unknown): void;
  };
}
`;
const tsconfig = {
  compilerOptions: {
    target: "ES2022",
    lib: ["ES2022", "DOM", "DOM.Iterable"],
    module: "ESNext",
    moduleResolution: "Bundler",
    jsx: "react-jsx",
    strict: true,
    noEmit: true,
    allowJs: true,
    checkJs: true,
    skipLibCheck: true,
    types: ["react", "react-dom"],
  },
  include: ["src"],
};

const offlineBootstrap = storageBootstrap(`
    const bytes = Uint8Array.from(atob(boot.previousElementSibling.textContent), character => character.charCodeAt(0));
    const script = document.createElement("script");
    script.textContent = new TextDecoder().decode(bytes);
    document.body.append(script);`);

export function integrity(text: string) {
  return "sha256-" + createHash("sha256").update(text).digest("base64");
}

export function appDocument(title: string, head: string, body: string) {
  return [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "",
    documentFormat,
    head,
    "<title>" + safeText(title) + "</title></head>",
    '<body><div id="root"></div>' + body + "</body></html>",
  ].join("\n");
}

export function reactPolicy(scripts: string[], stylesheet?: string) {
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'" + (stylesheet ? " " + stylesheet : ""),
    "img-src data:",
    "script-src " + scripts.map((script) => "'" + script + "'").join(" "),
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join("; ");
}

export function isReactSource(source: Source): source is ReactSource {
  return "files" in source;
}

function allowedFile(path: string) {
  return (
    path.length <= maxPath &&
    modelFile.test(path) &&
    path.toLowerCase() !== entry &&
    path.toLowerCase() !== declaration
  );
}

export function modelBase(source: Source | null) {
  if (!source || !isReactSource(source)) return source;
  const { title, slug, summary, files } = source;
  return {
    title,
    slug,
    summary,
    files: Object.fromEntries(
      Object.entries(files).filter(([path]) => allowedFile(path)),
    ),
  };
}

function virtualProject(files: Record<string, string>): Plugin {
  return {
    name: "promptship-project",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === "entry-point") {
          return { path: entry, namespace: "project" };
        }
        if (args.namespace !== "project") return;
        if (reactImports.has(args.path)) {
          return builder.resolve(args.path, {
            resolveDir: process.cwd(),
            kind: args.kind,
          });
        }
        if (args.kind === "url-token" && args.path.startsWith("data:")) {
          return { path: args.path, external: true };
        }
        if (args.path.startsWith("./") || args.path.startsWith("../")) {
          const path = posix.normalize(
            posix.join(posix.dirname(args.importer), args.path),
          );
          const resolved = [
            path,
            ...[".tsx", ".ts", ".jsx", ".js", ".css"].flatMap((extension) => [
              path + extension,
              path + "/index" + extension,
            ]),
          ].find(
            (candidate) =>
              candidate.startsWith("src/") && Object.hasOwn(files, candidate),
          );
          if (resolved) return { path: resolved, namespace: "project" };
        }
        return {
          errors: [{ text: "Only project files and React may be imported" }],
        };
      });
      builder.onLoad({ filter: /.*/, namespace: "project" }, (args) => {
        const extension = posix.extname(args.path).slice(1);
        const loader = extension === "svg" ? "dataurl" : extension;
        if (
          loader !== "tsx" &&
          loader !== "ts" &&
          loader !== "jsx" &&
          loader !== "js" &&
          loader !== "css" &&
          loader !== "dataurl"
        ) {
          return { errors: [{ text: "Unsupported file format" }] };
        }
        return { contents: files[args.path], loader };
      });
    },
  };
}

export async function buildReactProject(
  metadata: Record<string, unknown>,
  generated: [string, string][],
  signal: AbortSignal,
) {
  const title = textField(metadata, "title", 80);
  const slug = textField(metadata, "slug", 48).toLowerCase();
  const summary = textField(metadata, "summary", 400);
  const files: Record<string, string> = Object.create(null);
  const paths = new Set<string>();
  let size = 0;
  if (!slugPattern.test(slug))
    throw new OutputError("项目 slug 格式无效，请使用小写英文短名。");
  if (/\n/.test(title)) throw new OutputError("项目标题必须为单行。");
  if (generated.length > maxFiles)
    throw new OutputError(`项目超过 ${maxFiles} 个文件，请精简。`);
  for (const [index, [path, value]] of generated.entries()) {
    const bytes = Buffer.byteLength(value);
    size += bytes;
    const key = path.toLowerCase();
    let problem;
    if (key === entry || key === declaration)
      problem = "包含平台预留文件，请移除";
    else if (!allowedFile(path)) problem = "文件路径或扩展名无效";
    else if (paths.has(key)) problem = "文件路径重复（忽略大小写）";
    else if (!value.trim()) problem = "文件内容为空";
    else if (value.includes("\0")) problem = "文件包含空字符";
    else if (bytes > maxBytes) problem = `单文件超过 ${maxBytes} 字节`;
    else if (size > maxTotal) problem = `项目总大小超过 ${maxTotal} 字节`;
    if (problem) {
      const masked =
        key === entry || key === declaration || key === "src/app.tsx"
          ? key
          : "sha256:" +
            createHash("sha256").update(path).digest("hex").slice(0, 12);
      throw new OutputError(
        `第 ${index + 1} 个项目文件校验失败，${problem}。`,
        { file: index + 1, path: masked, bytes, total: size },
      );
    }
    paths.add(key);
    files[path] = value.replace(/\r\n?/g, "\n").trim() + "\n";
  }
  if (!files["src/App.tsx"]) {
    throw new OutputError("模型没有返回 React 入口组件 src/App.tsx，请重试。");
  }
  Object.assign(files, {
    [entry]: entrySource,
    [declaration]: storageTypes,
    "index.html": appDocument(
      title,
      "",
      '<script type="module" src="/src/main.tsx"></script>',
    ),
    "package.json": JSON.stringify(manifest, null, 2) + "\n",
    "package-lock.json": JSON.stringify(lockfile, null, 2) + "\n",
    "tsconfig.json": JSON.stringify(tsconfig, null, 2) + "\n",
    "vite.config.ts":
      'import { defineConfig } from "vite";\n\nexport default defineConfig({ base: "./" });\n',
    "README.md":
      "## 本地开发\n\n使用 Node.js 24。执行 `npm ci` 安装依赖，再运行 `npm run dev`。执行 `npm run typecheck` 检查类型，`npm run build` 会先检查类型再生成 dist/，使用 `npm run preview` 预览。\n",
  });

  let checked;
  try {
    checked = await checkProject(files, tsconfig.compilerOptions, signal);
  } catch {
    signal.throwIfAborted();
    throw new WorkbenchError(503, "项目检查服务暂时不可用，请稍后重试。");
  }
  if (checked.issues.length) {
    const first = checked.issues[0];
    throw new OutputError(
      "React 项目类型检查失败，请检查类型声明与数据读取。",
      {
        code: first.code,
        risks: checked.risks,
        line: first.line,
        file:
          generated.findIndex(([path]) => path === first.path) + 1 || undefined,
      },
      "typecheck",
      JSON.stringify({
        stage: "typecheck",
        issues: checked.issues,
        source: excerpt(first.path, first.line),
      }),
    );
  }
  function excerpt(path: string | undefined, line: number | undefined) {
    if (!path || !Object.hasOwn(files, path) || !allowedFile(path)) return;
    return files[path]
      .split("\n")
      .slice(Math.max(0, (line ?? 1) - 6), (line ?? 1) + 4)
      .join("\n")
      .slice(0, 1800);
  }
  let assets: ReactAssets;
  try {
    const { outputFiles } = await build({
      entryPoints: [entry],
      outfile: "application.js",
      write: false,
      bundle: true,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      target: "es2022",
      define: { "process.env.NODE_ENV": '"production"' },
      minify: true,
      logLevel: "silent",
      plugins: [virtualProject(files)],
    });
    const js = outputFiles.find(({ path }) =>
      path.endsWith("/application.js"),
    )?.text;
    const css =
      outputFiles.find(({ path }) => path.endsWith("/application.css"))?.text ??
      "";
    if (
      !js ||
      /<\/style/i.test(css) ||
      Buffer.byteLength(js + css) > 1_000_000
    ) {
      throw new OutputError(
        "构建产物为空、过大或样式无效，请精简项目。",
        {},
        "build",
      );
    }
    assets = { js, css };
  } catch (error) {
    if (error instanceof OutputError) throw error;
    if (
      !(error instanceof Error) ||
      !("errors" in error) ||
      !Array.isArray(error.errors) ||
      !error.errors.length
    )
      throw error;
    const issue = error.errors[0];
    const path = issue.location?.file?.replace(/^project:/, "");
    const file = generated.findIndex(([name]) => name === path) + 1;
    const reason =
      issue.text === "Only project files and React may be imported"
        ? "引用了不存在的文件或不支持的依赖"
        : "请检查组件语法、导出和导入";
    throw new OutputError(
      `React 项目构建失败，${reason}。`,
      {
        file: file || undefined,
        line: issue.location?.line,
      },
      "build",
      JSON.stringify({
        stage: "build",
        file,
        line: issue.location?.line,
        source: excerpt(path, issue.location?.line),
      }),
    );
  }
  const source: ReactSource = { title, slug, summary, files };
  const document = appDocument(
    title,
    '<meta http-equiv="Content-Security-Policy" content="' +
      reactPolicy([integrity(offlineBootstrap), integrity(assets.js)]) +
      '"><style>' +
      assets.css +
      "</style>",
    '<script type="text/plain">' +
      Buffer.from(assets.js).toString("base64") +
      "</script><script>" +
      offlineBootstrap +
      "</script>",
  );
  return {
    source,
    risks: checked.risks,
    document,
    assets,
    digest: createHash("sha256").update(document).digest("hex"),
  };
}

export function sourceZip(source: ReactSource) {
  return zipSync(
    Object.fromEntries(
      Object.entries(source.files).map(([path, contents]) => [
        path,
        strToU8(contents),
      ]),
    ),
  );
}
