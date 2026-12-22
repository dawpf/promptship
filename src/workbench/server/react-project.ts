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
import manifest from "./react-template/package.json";
import lockfile from "./react-template/package-lock.json";

export type ReactAssets = { js: string; css: string };

const maxFiles = 48;
const maxBytes = 65536;
const maxTotal = 228000;
const maxPath = 160;
const entry = "src/main.tsx";
const declaration = "src/promptship.d.ts";
// Only these relative names may enter the virtual project or a source ZIP.
const relativeFile = /^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/i;
const rootExtra =
  /^(?:index\.html|package(?:-lock)?\.json|tsconfig(?:\.[\w-]+)?\.json|vite\.config\.[cm]?[jt]s|[\w-]+\.(?:md|txt)|\.gitignore)$/i;
const modelExtension = /\.(?:tsx?|jsx?|css|svg|json)$/;
const reactImports = new Set([
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
]);
const entrySource = `import { createRoot } from "react-dom/client";
import App from "./App.tsx";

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
declare module "*.module.css" { const classes: Record<string, string>; export default classes; }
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
    resolveJsonModule: true,
    allowImportingTsExtensions: true,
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

function safeRelativeFile(path: string) {
  return (
    path.length <= maxPath &&
    relativeFile.test(path) &&
    !/(?:^|\/)node_modules\//i.test(path)
  );
}

function allowedFile(path: string) {
  return (
    path.startsWith("src/") &&
    safeRelativeFile(path) &&
    modelExtension.test(path) &&
    path.toLowerCase() !== entry &&
    !/\.d\.ts$/i.test(path) &&
    !/\/(?:package|tsconfig|jsconfig)\.json$/i.test(path)
  );
}

function prepareFiles(generated: [string, string][]) {
  if (generated.length > maxFiles)
    throw new WorkbenchError(502, `项目超过 ${maxFiles} 个文件，请精简。`);
  const files: Record<string, string> = Object.create(null);
  const paths = new Set<string>();
  let size = 0;
  let entryStyles = "";
  for (const [index, [raw, value]] of generated.entries()) {
    const path = raw.replace(/^(?:\.\/)+/, "");
    const key = path.toLowerCase();
    const bytes = Buffer.byteLength(value);
    size += bytes;
    const safe =
      raw.length <= maxPath && (safeRelativeFile(path) || rootExtra.test(path));
    function reject(reason: string): never {
      // Invalid paths can contain arbitrary model output. Never echo them.
      const label = safe ? `（${path}）` : "";
      throw new WorkbenchError(
        502,
        `第 ${index + 1} 个项目文件${label}校验失败，${reason}。`,
      );
    }
    // Count and validate the original response, including files we will discard.
    if (!safe || (!path.startsWith("src/") && !rootExtra.test(path)))
      reject("文件路径无效，请使用 src/ 下的相对路径");
    if (paths.has(key)) reject("文件路径重复（忽略大小写）");
    if (value.includes("\0")) reject("文件包含空字符");
    if (bytes > maxBytes) reject(`单文件超过 ${maxBytes} 字节`);
    if (size > maxTotal) reject(`项目总大小超过 ${maxTotal} 字节`);
    paths.add(key);

    if (key === entry) {
      // Preserve plain stylesheet imports without executing a model-supplied bootstrap.
      for (const match of value.matchAll(
        /^[ \t]*import\s*['"](\.\/[\w./-]+\.css)['"]\s*;?\s*$/gm,
      )) {
        if (!safeRelativeFile("src/" + match[1].slice(2)))
          reject("样式引用路径无效");
        entryStyles += `import ${JSON.stringify(match[1])};\n`;
      }
    }
    // Missing imports still fail resolution. Never copy arbitrary extras to the ZIP.
    if (!allowedFile(path)) continue;
    if (!value.trim()) reject("文件内容为空");
    if (path.endsWith(".json")) {
      try {
        JSON.parse(value);
      } catch {
        reject("JSON 数据格式无效，请使用标准 JSON");
      }
    }
    files[path] = value.replace(/\r\n?/g, "\n").trim() + "\n";
  }
  if (!files["src/App.tsx"]) {
    throw new WorkbenchError(
      502,
      "模型没有返回 React 入口组件 src/App.tsx，请重试。",
    );
  }
  // Keep the style dependency in the app snapshot used for subsequent iterations.
  files["src/App.tsx"] = entryStyles + files["src/App.tsx"];
  return files;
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
              Object.hasOwn(files, candidate) && allowedFile(candidate),
          );
          if (resolved) return { path: resolved, namespace: "project" };
        }
        return {
          errors: [{ text: "Only project files and React may be imported" }],
        };
      });
      builder.onLoad({ filter: /.*/, namespace: "project" }, (args) => {
        const extension = posix.extname(args.path).slice(1);
        const loader = args.path.endsWith(".module.css")
          ? "local-css"
          : extension === "svg"
            ? "dataurl"
            : extension;
        if (
          loader !== "tsx" &&
          loader !== "ts" &&
          loader !== "jsx" &&
          loader !== "js" &&
          loader !== "css" &&
          loader !== "local-css" &&
          loader !== "json" &&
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
) {
  const title = textField(metadata, "title", 80);
  const slug = textField(metadata, "slug", 48).toLowerCase();
  const summary = textField(metadata, "summary", 400);
  if (!slugPattern.test(slug))
    throw new WorkbenchError(502, "项目 slug 格式无效，请使用小写英文短名。");
  if (/\n/.test(title)) throw new WorkbenchError(502, "项目标题必须为单行。");
  const files = prepareFiles(generated);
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
      "## 本地开发\n\n使用 Node.js 24。执行 `npm ci` 安装依赖，再运行 `npm run dev`。执行 `npm run build` 生成 dist/，使用 `npm run preview` 预览。\n",
  });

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
      throw new WorkbenchError(
        502,
        "构建产物为空、过大或样式无效，请精简项目。",
      );
    }
    assets = { js, css };
  } catch (error) {
    if (error instanceof WorkbenchError) throw error;
    if (
      !(error instanceof Error) ||
      !("errors" in error) ||
      !Array.isArray(error.errors) ||
      !error.errors.length
    )
      throw error;
    const issue = error.errors[0];
    const reason =
      issue.text === "Only project files and React may be imported"
        ? "引用了不存在的文件或不支持的依赖"
        : "请检查组件语法、导出和导入";
    const file = issue.location?.file?.replace(/^project:/, "");
    const location =
      file && Object.hasOwn(files, file)
        ? `（${file} 第 ${issue.location.line} 行）`
        : "";
    throw new WorkbenchError(502, `React 项目构建失败${location}，${reason}。`);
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
