import { execFile } from "node:child_process";

type Issue = {
  code: string;
  message: string;
  path: string;
  line: number;
  column: number;
};
type Result = { issues: Issue[]; risks: string[] };

// The worker runs two model calls concurrently but shares a memory budget.
// Queue only the compiler process. Cancellation and lease renewal stay async.
let ready = Promise.resolve();
export async function checkProject(
  files: Record<string, string>,
  compilerOptions: object,
  signal: AbortSignal,
) {
  const previous = ready;
  const { promise, resolve: unlock } = Promise.withResolvers<void>();
  ready = promise;
  await previous;
  try {
    signal.throwIfAborted();
    const input = Object.fromEntries(
      Object.entries(files).filter(([name]) => name.startsWith("src/")),
    );
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [
          "--jitless",
          "--max-old-space-size=96",
          "--max-semi-space-size=2",
          "scripts/check-project.mjs",
        ],
        {
          env: { NODE_ENV: "production" },
          signal,
          timeout: 16000,
          maxBuffer: 32768,
          killSignal: "SIGKILL",
        },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
      child
        .stdin!.on("error", reject)
        .end(JSON.stringify({ files: input, compilerOptions }));
    });
    const result: Result = JSON.parse(output);
    if (!Array.isArray(result.issues) || !Array.isArray(result.risks))
      throw Error("Invalid checker response");
    return result;
  } finally {
    unlock();
  }
}
