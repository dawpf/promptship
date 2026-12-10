import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  failure,
  requireSession,
  uuid,
  WorkbenchError,
} from "../../../../../../workbench/server/http";
import { getApk } from "../../../../../../workbench/server/repository";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; build: string }> },
) {
  try {
    const owner = await requireSession();
    const { id, build } = await context.params;
    const artifact = await getApk(owner, uuid(id), uuid(build));
    const directory = process.env.PROMPTSHIP_APK_DIR;
    if (!directory) throw new WorkbenchError(503, "Android 打包服务尚未配置。");
    const content = await readFile(join(directory, artifact.artifact));
    return new Response(new Uint8Array(content), {
      headers: {
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Disposition":
          'attachment; filename="' + artifact.filename + '"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return failure(error);
  }
}
