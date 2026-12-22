import {
  failure,
  requireSession,
  uuid,
  versionNumber,
} from "../../../../../../../workbench/server/http";
import { sourceZip } from "../../../../../../../workbench/server/react-project";
import { getVersionSource } from "../../../../../../../workbench/server/repository";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; version: string }> },
) {
  try {
    const owner = await requireSession();
    const { id, version } = await context.params;
    const number = versionNumber(
      /^[1-9]\d{0,9}$/.test(version) ? Number(version) : null,
    );
    const source = await getVersionSource(owner, uuid(id), number);
    return new Response(Buffer.from(sourceZip(source)), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition":
          'attachment; filename="' + source.slug + "-v" + number + '.zip"',
        "Content-Type": "application/zip",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return failure(error);
  }
}
