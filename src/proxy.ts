import { NextResponse, type NextRequest } from "next/server";
import {
  appsOrigin,
  publicIdPattern,
  renderDocument,
  renderPublished,
} from "./workbench/server/hosting";
import { getPublished } from "./workbench/server/repository";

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

  const route = /^\/p\/([^/]+)(\/document)?$/.exec(pathname);
  if (!route || !publicIdPattern.test(route[1])) {
    return new Response(null, { status: 404 });
  }
  const app = await getPublished(route[1]);
  if (!app) return new Response(null, { status: 404 });
  return route[2] ? renderDocument(app.document) : renderPublished(app.title);
}
