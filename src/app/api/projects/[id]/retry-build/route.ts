import {
  failure,
  objectValue,
  readJson,
  requireSameOrigin,
  requireSession,
  uuid,
} from "../../../../../workbench/server/http";
import {
  buildGeneration,
  readProject,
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
    await buildGeneration(
      owner,
      projectId,
      uuid(String(body.generationId)),
      uuid(String(body.buildId)),
    );
    return Response.json(await readProject(owner, projectId));
  } catch (error) {
    return failure(error);
  }
}
