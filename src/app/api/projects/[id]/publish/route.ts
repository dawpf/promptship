import {
  failure,
  objectValue,
  readJson,
  requireSameOrigin,
  requireSession,
  uuid,
  versionNumber,
} from "../../../../../workbench/server/http";
import { publishVersion } from "../../../../../workbench/server/repository";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSameOrigin(request);
    const owner = await requireSession();
    const projectId = uuid((await context.params).id);
    const body = objectValue(await readJson(request));
    return Response.json(
      await publishVersion(owner, projectId, versionNumber(body.version)),
    );
  } catch (error) {
    return failure(error);
  }
}
