import {
  createProject,
  listProjects,
} from "../../../workbench/server/repository";
import {
  failure,
  requireSameOrigin,
  session,
  WorkbenchError,
} from "../../../workbench/server/http";

export async function GET(request: Request) {
  try {
    const owner = await session();
    const params = new URL(request.url).searchParams;
    const search = (params.get("q") ?? "").trim();
    const offset = Number(params.get("offset") ?? 0);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      search.length > 80 ||
      search.includes("\0")
    )
      throw new WorkbenchError(400, "请检查搜索条件。");
    return Response.json(
      owner ? await listProjects(owner, search, offset) : [],
    );
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const owner = (await session(true))!;
    return Response.json(await createProject(owner), { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
