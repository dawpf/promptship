import { execFile } from "node:child_process";
import { performance } from "node:perf_hooks";
import { Buffer } from "node:buffer";

export function podman(args, input = "", timeout = 5000) {
  return new Promise((resolve) => {
    const child = execFile(
      "/usr/bin/podman",
      args,
      { timeout, killSignal: "SIGKILL", maxBuffer: 2400000, encoding: "utf8" },
      (error, stdout) => {
        resolve({
          code: error ? (error.code ?? null) : 0,
          signal: error?.signal,
          stdout,
        });
      },
    );
    child.stdin.on("error", () => {
      /* Exit status below covers an early close. */
    });
    child.stdin.end(input);
  });
}

export async function run(
  image,
  id,
  input,
  command = ["/bin/node", "/opt/builder/build.mjs"],
  limit = 15,
) {
  const name = "ps-build-" + id;
  const start = performance.now();
  const result = await podman(
    [
      "run",
      "--label=promptship.builder=1",
      "--name",
      name,
      "--pull=never",
      "--network=none",
      "--http-proxy=false",
      "--read-only",
      "--read-only-tmpfs=false",
      "--cap-drop=all",
      "--userns=auto:size=16384",
      "--user=10001:10001",
      "--security-opt=no-new-privileges",
      "--cpus=0.5",
      "--memory=256m",
      "--memory-swap=256m",
      "--pids-limit=64",
      "--tmpfs=/workspace:rw,noexec,nosuid,nodev,size=32m,mode=1777",
      "--workdir=/workspace",
      "--log-driver=none",
      "--timeout=" + limit,
      "--env=GOMAXPROCS=1",
      "-i",
      image,
      ...command,
    ],
    input,
    (limit + 2) * 1000,
  );
  const elapsed = Math.round(performance.now() - start);
  const cleanup = await podman(["rm", "--force", "--ignore", name]);
  const report = {
    name,
    image,
    exitCode: Number.isInteger(result.code) ? result.code : null,
    elapsed,
    cleaned: cleanup.code === 0,
    cleanupMs: Math.round(performance.now() - start) - elapsed,
  };
  if (!report.cleaned) return { report, error: "cleanup" };
  if (
    result.signal ||
    ([137, 255].includes(result.code) && elapsed >= limit * 1000)
  )
    return { report, error: "timeout" };
  if (result.code !== 0 && result.code !== 2)
    return { report, error: result.code === 137 ? "killed" : "runtime" };
  try {
    const data = JSON.parse(result.stdout);
    if (
      result.code === 2 &&
      ["syntax", "dependency", "output"].includes(data.error)
    )
      return { report, error: data.error, file: data.file, line: data.line };
    if (
      result.code === 0 &&
      typeof data.js === "string" &&
      typeof data.css === "string" &&
      Buffer.byteLength(data.js + data.css) <= 1000000
    )
      return {
        report: { ...report, peak: data.peak, compileMs: data.compileMs },
        js: data.js,
        css: data.css,
        digest: data.digest,
      };
  } catch {
    /* Non-protocol output never leaves the builder. */
  }
  return { report, error: "protocol" };
}
