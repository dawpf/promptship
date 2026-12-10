import { failure, uuid } from "../../../workbench/server/http";
import { renderDocument } from "../../../workbench/server/hosting";
import { getPreview } from "../../../workbench/server/repository";

export async function GET(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  try {
    const previewOrigin = process.env.PROMPTSHIP_PREVIEW_ORIGIN;
    if (
      previewOrigin &&
      request.headers.get("host") !== new URL(previewOrigin).host
    ) {
      return new Response("找不到这个预览。", { status: 404 });
    }
    const document = await getPreview(uuid((await context.params).key));
    return document
      ? renderDocument(document, true)
      : new Response("找不到这个预览。", { status: 404 });
  } catch (error) {
    return failure(error);
  }
}
