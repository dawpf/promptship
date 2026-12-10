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
    const config = modelConfig();
    const attempt = await reserveGeneration(
      owner,
      projectId,
      prompt,
      baseVersion,
    );
    try {
      const bundle = await generateApplication(prompt, attempt.source, config);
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
