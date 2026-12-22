import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { podman, run } from "./runtime.mjs";

const [image, socket] = process.argv.slice(2);
if (
  !/^[a-f0-9]{64}$/.test(image) ||
  !socket?.startsWith("/") ||
  process.getuid() === 0
)
  throw Error("Rootless builder configuration required");
const info = await podman(["info", "--format", "json"]);
const security = JSON.parse(info.stdout).host.security;
if (
  !security.rootless ||
  !security.seccompEnabled ||
  (await podman(["image", "exists", image])).code !== 0
)
  throw Error("Rootless Podman with seccomp and pinned image required");
// This account runs a single builder. Recover interrupted runs before accepting work.
const pending = await podman([
  "ps",
  "-aq",
  "--filter",
  "label=promptship.builder=1",
]);
if (pending.code !== 0) throw Error("Cannot inspect leftover builds");
for (const id of pending.stdout.trim().split(/\s+/).filter(Boolean)) {
  if ((await podman(["rm", "--force", id])).code !== 0)
    throw Error("Cannot clean up interrupted build");
}

let queue = Promise.resolve();
let depth = 0;
const server = createServer(
  { maxHeaderSize: 4096, requestTimeout: 5000 },
  async (req, res) => {
    const end = (data) => res.end(JSON.stringify(data));
    const id = req.url.slice(1);
    if (
      req.method !== "POST" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) ||
      !Number.isSafeInteger(Number(req.headers["content-length"])) ||
      Number(req.headers["content-length"]) > 1500000
    )
      return end({ error: "protocol" });
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = Buffer.concat(chunks);
      if (depth >= 4) return end({ error: "busy" });
      const queued = Date.now();
      const last = queue;
      let release;
      queue = new Promise((r) => {
        release = r;
      });
      depth++;
      try {
        await last;
        const available = Number(
          readFileSync("/proc/meminfo", "utf8").match(
            /MemAvailable:\s+(\d+)/,
          )?.[1],
        );
        if (
          res.destroyed ||
          Date.now() - queued > 6000 ||
          !(available >= 384 * 1024)
        )
          return end({ error: "busy" });
        const result = await run(image, id, input);
        console.log(
          JSON.stringify({ id, ...result.report, error: result.error }),
        );
        end(result);
        if (!result.report.cleaned) process.exitCode = 1;
      } finally {
        depth--;
        release();
        if (process.exitCode) server.close();
      }
    } catch {
      end({ error: "runtime" });
    }
  },
);
server.maxConnections = 8;
server.setTimeout(30000);
rmSync(socket, { force: true });
server.listen(socket, () => {
  chmodSync(socket, 0o660);
  console.log("Rootless builder ready", image);
});
