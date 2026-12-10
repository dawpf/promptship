import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

const server = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "--hostname",
    "127.0.0.1",
    "--port",
    "0",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);

let output = "";
server.stderr.on("data", (chunk) => {
  output += chunk;
});

try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Production server did not report its address.")),
      15_000,
    );

    const finish = (callback, value) => {
      clearTimeout(timeout);
      server.stdout.off("data", onOutput);
      server.off("exit", onExit);
      server.off("error", onError);
      callback(value);
    };

    const onOutput = (chunk) => {
      output += chunk;
      const address = output.match(/http:\/\/127\.0\.0\.1:([1-9]\d*)/);
      if (address) finish(resolve, address[0]);
    };
    const onExit = (code) =>
      finish(reject, new Error(`Production server exited with code ${code}.`));
    const onError = (error) => finish(reject, error);

    server.stdout.on("data", onOutput);
    server.once("exit", onExit);
    server.once("error", onError);
  });

  const home = await fetch(new URL("/promptship", url), {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<h1>PromptShip<\/h1>/);

  const health = await fetch(new URL("/promptship/healthz", url), {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {
    service: "promptship",
    status: "ok",
  });
  assert.equal(health.headers.get("cache-control"), "no-store");
  console.log(
    "Production smoke passed for the workbench and its health endpoint.",
  );
} catch (error) {
  console.error(output.trim());
  throw error;
} finally {
  if (server.pid && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}
