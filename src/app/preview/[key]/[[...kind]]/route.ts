import { failure, uuid } from "../../../../workbench/server/http";
import {
  appsOrigin,
  renderArtifact,
  renderDocument,
} from "../../../../workbench/server/hosting";
import { getPreview } from "../../../../workbench/server/repository";

export async function GET(
  request: Request,
  context: { params: Promise<{ key: string; kind?: string[] }> },
) {
  try {
    const previewHost = appsOrigin()?.host;
    const { key, kind } = await context.params;
    if (
      (previewHost && request.headers.get("host") !== previewHost) ||
      (kind && (kind.length !== 1 || kind[0] !== "document"))
    ) {
      return new Response("找不到这个预览。", { status: 404 });
    }
    const app = await getPreview(uuid(key));
    if (!app) return new Response("找不到这个预览。", { status: 404 });
    return kind ? renderDocument(app.document) : renderArtifact(app.title);
  } catch (error) {
    return failure(error);
  }
}
