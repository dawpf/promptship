import { failure, uuid } from "../../../../workbench/server/http";
import {
  appsOrigin,
  assetKind,
  previewUrl,
  renderAsset,
  renderArtifact,
  renderDocument,
  renderReactDocument,
} from "../../../../workbench/server/hosting";
import {
  getPreview,
  getPreviewAsset,
} from "../../../../workbench/server/repository";

export async function GET(
  request: Request,
  context: { params: Promise<{ key: string; kind?: string[] }> },
) {
  try {
    const previewHost = appsOrigin()?.host;
    const { key, kind } = await context.params;
    if (previewHost && request.headers.get("host") !== previewHost) {
      return new Response("找不到这个预览。", { status: 404 });
    }
    const id = uuid(key);
    const asset =
      kind?.length === 2 && kind[0] === "assets" ? assetKind(kind[1]) : null;
    if (asset) return renderAsset(await getPreviewAsset(id, asset), asset);
    if (kind && (kind.length !== 1 || kind[0] !== "document")) {
      return new Response("找不到这个预览。", { status: 404 });
    }
    const app = await getPreview(id);
    if (!app) return new Response("找不到这个预览。", { status: 404 });
    if (!kind) return renderArtifact(app.title);
    if (!app.assets) return renderDocument(app.document);
    const workspace = new URL(
      process.env.PROMPTSHIP_ORIGIN ?? "http://localhost:3000",
    );
    return renderReactDocument(
      app.title,
      app.assets,
      new URL(previewUrl(id) + "/assets/", workspace.origin),
    );
  } catch (error) {
    return failure(error);
  }
}
