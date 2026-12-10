import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";

export class WorkbenchError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const cookieName = "promptship_session";

export async function session(create = false) {
  const jar = await cookies();
  let token = jar.get(cookieName)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    if (!create) return null;
    token = randomBytes(32).toString("base64url");
    jar.set(cookieName, token, {
      httpOnly: true,
      secure: process.env.PROMPTSHIP_ORIGIN?.startsWith("https:") ?? false,
      sameSite: "lax",
      path: "/promptship",
      maxAge: 60 * 60 * 24 * 90,
    });
  }
  return createHash("sha256").update(token).digest("hex");
}

export async function requireSession() {
  const owner = await session();
  if (!owner) throw new WorkbenchError(404, "找不到这个项目。");
  return owner;
}

export function requireSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const expected = process.env.PROMPTSHIP_ORIGIN ?? new URL(request.url).origin;
  if (origin !== expected) {
    throw new WorkbenchError(403, "请从 PromptShip 工作台操作。");
  }
}

export async function readJson(request: Request): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  ) {
    throw new WorkbenchError(415, "请求应为 JSON。");
  }
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16_384) {
        await reader.cancel();
        throw new WorkbenchError(413, "请求内容过长，请缩短后重试。");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof WorkbenchError) throw error;
    throw new WorkbenchError(400, "请求内容无法读取。");
  } finally {
    reader?.releaseLock();
  }
}

export function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WorkbenchError(400, "请求格式不正确。");
  }
  return value as Record<string, unknown>;
}

export function uuid(value: string) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw new WorkbenchError(404, "找不到这个项目。");
  }
  return value;
}

export function versionNumber(value: unknown) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 2_000_000_000
  ) {
    throw new WorkbenchError(400, "请选择有效的版本。");
  }
  return value;
}

export function failure(error: unknown) {
  if (error instanceof WorkbenchError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  console.error(
    "PromptShip request failed",
    error instanceof Error ? error.name : "UnknownError",
  );
  return Response.json(
    { error: "服务暂时无法完成请求，请重试。" },
    { status: 500 },
  );
}
