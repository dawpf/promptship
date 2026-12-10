import { failure, uuid } from "../../../workbench/server/http";
import { appsOrigin, renderDocument } from "../../../workbench/server/hosting";
import { getPreview } from "../../../workbench/server/repository";

export async function GET(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  try {
    const previewHost = appsOrigin()?.host;
    if (previewHost && request.headers.get("host") !== previewHost) {
      return new Response("找不到这个预览。", { status: 404 });
    }
    const document = await getPreview(uuid((await context.params).key));
    return document
      ? renderDocument(document)
      : new Response("找不到这个预览。", { status: 404 });
  } catch (error) {
    return failure(error);
  }
}
