import {
  failure,
  objectValue,
  readJson,
  requireSameOrigin,
  requireSession,
  uuid,
  versionNumber,
} from "../../../../../workbench/server/http";
import { queueApk } from "../../../../../workbench/server/repository";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSameOrigin(request);
    const owner = await requireSession();
    const id = uuid((await context.params).id);
    const body = objectValue(await readJson(request));
    return Response.json(
      await queueApk(owner, id, versionNumber(body.version)),
      { status: 202 },
    );
  } catch (error) {
    return failure(error);
  }
}
