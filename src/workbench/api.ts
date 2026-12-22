export class MissingProject extends Error {}
export class UnconfirmedResponse extends Error {
  constructor() {
    super("服务暂时无法响应，请重试。");
  }
}

export async function api<T>(
  path: string,
  method = "GET",
  value?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/promptship" + path, {
    method,
    signal,
    cache: "no-store",
    ...(value === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        }),
  }).catch(() => {
    throw new UnconfirmedResponse();
  });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new UnconfirmedResponse();
  }
  const body = await response.json().catch(() => {
    throw new UnconfirmedResponse();
  });
  if (response.status === 404 && body.error === "找不到这个项目。")
    throw new MissingProject(body.error);
  if (!response.ok)
    throw new Error(
      typeof body?.error === "string" ? body.error : "操作失败，请重试。",
    );
  return body as T;
}
