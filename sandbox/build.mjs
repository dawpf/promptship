import { posix } from "node:path";
import { build } from "esbuild";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
const entry = "src/main.tsx";
const reactImports = new Set([
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
]);
function virtualProject(files) {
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
            resolveDir: "/opt/builder",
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
              Object.hasOwn(files, candidate) && candidate !== entry,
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

// Refuse a misconfigured runtime before reading project bytes.
const limit = (name) => readFileSync("/sys/fs/cgroup/" + name, "utf8").trim();
if (
  process.getuid() !== 10001 ||
  process.pid !== 1 ||
  limit("memory.max") !== "268435456" ||
  limit("memory.swap.max") !== "0" ||
  limit("pids.max") !== "64" ||
  limit("cpu.max") !== "50000 100000"
) {
  throw Error("Sandbox limits unavailable");
}
const input = readFileSync(0);
const digest = createHash("sha256").update(input).digest("hex");
const files = JSON.parse(input);
for (const [path, body] of Object.entries(files)) {
  if (
    !/^src\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/i.test(path) ||
    typeof body !== "string"
  )
    throw Error("Invalid input");
  mkdirSync(posix.dirname(path), { recursive: true });
  writeFileSync(path, body, { flag: "wx" });
}
const started = Date.now();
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

  if (!js || Buffer.byteLength(js + css) > 1000000 || /<\/style/i.test(css)) {
    process.exitCode = 2;
    console.log(JSON.stringify({ digest, error: "output" }));
  } else {
    mkdirSync("dist");
    writeFileSync("dist/application.js", js);
    if (css) writeFileSync("dist/application.css", css);
    const peak = Number(readFileSync("/sys/fs/cgroup/memory.peak", "utf8"));
    console.log(
      JSON.stringify({
        digest,
        js,
        css,
        peak,
        compileMs: Date.now() - started,
      }),
    );
  }
} catch (error) {
  const issue = error.errors?.[0];
  if (!issue) throw error;
  const file = issue.location?.file?.replace(/^project:/, "");
  process.exitCode = 2;
  console.log(
    JSON.stringify({
      digest,
      error:
        issue.text === "Only project files and React may be imported"
          ? "dependency"
          : "syntax",
      file: Object.hasOwn(files, file) ? file : undefined,
      line: issue.location?.line,
    }),
  );
}
