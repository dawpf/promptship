import {
  createProject,
  listProjects,
} from "../../../workbench/server/repository";
import {
  failure,
  requireSameOrigin,
  session,
} from "../../../workbench/server/http";

export async function GET() {
  try {
    const owner = await session();
    return Response.json(owner ? await listProjects(owner) : []);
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
