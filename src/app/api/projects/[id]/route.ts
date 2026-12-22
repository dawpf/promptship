import {
  failure,
  objectValue,
  readJson,
  requireSameOrigin,
  requireSession,
  uuid,
  WorkbenchError,
} from "../../../../workbench/server/http";
import {
  deleteProject,
  readProject,
  renameProject,
} from "../../../../workbench/server/repository";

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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSameOrigin(request);
    const owner = await requireSession();
    const projectId = uuid((await context.params).id);
    const body = objectValue(await readJson(request));
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 80 || /[\r\n\0]/.test(title))
      throw new WorkbenchError(400, "请输入 1 到 80 字的项目名称。");
    return Response.json(await renameProject(owner, projectId, title));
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
    const body = objectValue(await readJson(request));
    await deleteProject(
      owner,
      uuid((await context.params).id),
      body.title,
      body.confirmation,
    );
    return Response.json({ deleted: true });
  } catch (error) {
    return failure(error);
  }
}
