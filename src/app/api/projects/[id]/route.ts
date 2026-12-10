import {
  failure,
  requireSession,
  uuid,
} from "../../../../workbench/server/http";
import { readProject } from "../../../../workbench/server/repository";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const owner = await requireSession();
    return Response.json(
      await readProject(owner, uuid((await context.params).id)),
    );
  } catch (error) {
    return failure(error);
  }
}
