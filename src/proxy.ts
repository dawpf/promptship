import { NextResponse, type NextRequest } from "next/server";
import {
  appsOrigin,
  assetKind,
  publicIdPattern,
  renderAsset,
  renderDocument,
  renderArtifact,
  renderReactDocument,
} from "./workbench/server/hosting";
import { getPublished, getPublishedAsset } from "./workbench/server/repository";

export async function proxy(request: NextRequest) {
  const apps = appsOrigin();
  const pathname = request.nextUrl.pathname;
  if (!apps || request.headers.get("host")?.toLowerCase() !== apps.host) {
    return NextResponse.next();
  }
  if (request.method !== "GET") return new Response(null, { status: 404 });
  if (pathname === "/.well-known/promptship-ready") {
    return new Response(null, {
      status: 204,
      headers: { "x-promptship-app": "ready", "Cache-Control": "no-store" },
    });
  }
  if (pathname.startsWith("/preview/")) return NextResponse.next();

  const asset = /^\/p\/([^/]+)\/assets\/([1-9]\d{0,9})\/([^/]+)$/.exec(
    pathname,
  );
  if (asset) {
    const kind = assetKind(asset[3]);
    const version = Number(asset[2]);
    if (!kind || !publicIdPattern.test(asset[1]) || version > 2_147_483_647) {
      return new Response(null, { status: 404 });
    }
    return renderAsset(await getPublishedAsset(asset[1], version, kind), kind);
  }
  const route = /^\/p\/([^/]+)(\/document)?$/.exec(pathname);
  if (!route || !publicIdPattern.test(route[1])) {
    return new Response(null, { status: 404 });
  }
  const app = await getPublished(route[1]);
  if (!app) return new Response(null, { status: 404 });
  if (!route[2]) return renderArtifact(app.title);
  if (!app.assets) return renderDocument(app.document);
  return renderReactDocument(
    app.title,
    app.assets,
    new URL("/p/" + route[1] + "/assets/" + app.number + "/", apps),
  );
}
