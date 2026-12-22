import {
  failure,
  objectValue,
  readJson,
  requireSameOrigin,
  requireSession,
  uuid,
  versionNumber,
  WorkbenchError,
} from "../../../../../workbench/server/http";
import { modelConfig } from "../../../../../workbench/server/model";
import {
  readProject,
  reserveGeneration,
  stopGeneration,
} from "../../../../../workbench/server/repository";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSameOrigin(request);
    const owner = await requireSession();
    const projectId = uuid((await context.params).id);
    const body = objectValue(await readJson(request));
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > 2_000) {
      throw new WorkbenchError(400, "请输入 1 到 2000 字的需求。");
    }
    const baseVersion =
      body.baseVersion === null ? null : versionNumber(body.baseVersion);
    const generationId = body.generationId;
    if (
      generationId !== undefined &&
      (typeof generationId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          generationId,
        ))
    )
      throw new WorkbenchError(400, "生成请求标识无效。");
    modelConfig();
    await reserveGeneration(
      owner,
      projectId,
      prompt,
      baseVersion,
      generationId,
    );
    return Response.json(await readProject(owner, projectId), { status: 202 });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSameOrigin(request);
    const owner = await requireSession();
    const projectId = uuid((await context.params).id);
    const body = objectValue(await readJson(request));
    await stopGeneration(
      owner,
      projectId,
      uuid(typeof body.generationId === "string" ? body.generationId : ""),
    );
    return Response.json(await readProject(owner, projectId));
  } catch (error) {
    return failure(error);
  }
}
