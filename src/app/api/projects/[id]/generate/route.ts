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
import {
  generateApplication,
  modelConfig,
} from "../../../../../workbench/server/model";
import {
  failGeneration,
  readProject,
  reserveGeneration,
  reserveCorrection,
  saveGeneration,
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
    const config = modelConfig();
    const attempt = await reserveGeneration(
      owner,
      projectId,
      prompt,
      baseVersion,
      generationId,
    );
    try {
      const bundle = await generateApplication(
        prompt,
        attempt.source,
        config,
        attempt.id,
        reserveCorrection,
      );
      await saveGeneration(owner, projectId, attempt.id, bundle);
    } catch (error) {
      const detail =
        error instanceof WorkbenchError
          ? error.message
          : "保存生成结果失败，可以重试。";
      await failGeneration(attempt.id, detail);
      throw error;
    }
    return Response.json(await readProject(owner, projectId));
  } catch (error) {
    return failure(error);
  }
}
