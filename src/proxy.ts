import { NextResponse, type NextRequest } from "next/server";
import { publicationUrl, renderDocument } from "./workbench/server/hosting";
import { getPublished } from "./workbench/server/repository";

export async function proxy(request: NextRequest) {
  const requestHost = request.headers.get("host")?.toLowerCase() ?? "";
  const host = requestHost.split(":")[0];
  const domain = process.env.PROMPTSHIP_PUBLISH_DOMAIN?.toLowerCase();
  const pathname = request.nextUrl.pathname;
  const workspace = new URL(
    process.env.PROMPTSHIP_ORIGIN ?? "http://localhost:3000",
  );
  const preview =
    process.env.PROMPTSHIP_PREVIEW_ORIGIN &&
    new URL(process.env.PROMPTSHIP_PREVIEW_ORIGIN);
  if (preview && host === preview.hostname && host !== workspace.hostname) {
    return pathname.startsWith("/preview/")
      ? NextResponse.next()
      : new Response(null, { status: 404 });
  }
  if (!domain || !host.endsWith("." + domain) || host === workspace.hostname) {
    return NextResponse.next();
  }
  const slug = host.slice(0, -(domain.length + 1));
  if (request.method !== "GET" || publicationUrl(slug)?.host !== requestHost) {
    return new Response(null, { status: 404 });
  }
  if (pathname === "/.well-known/promptship-ready") {
    return new Response(null, {
      status: 204,
      headers: { "x-promptship-app": slug, "Cache-Control": "no-store" },
    });
  }
  const document = pathname === "/" ? await getPublished(slug) : null;
  return document
    ? renderDocument(document, false)
    : new Response(null, { status: 404 });
}
