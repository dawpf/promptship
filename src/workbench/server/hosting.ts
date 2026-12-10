import { get } from "node:http";
import { slugPattern } from "./bundle";

export function previewUrl(key: string) {
  const pathname = "/preview/" + key;
  const origin = process.env.PROMPTSHIP_PREVIEW_ORIGIN;
  return origin ? new URL(pathname, origin).toString() : pathname;
}

export function publicationUrl(slug: string) {
  const domain = process.env.PROMPTSHIP_PUBLISH_DOMAIN;
  if (
    !domain ||
    !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/i.test(domain) ||
    !slugPattern.test(slug)
  ) {
    return null;
  }
  const workspace = new URL(
    process.env.PROMPTSHIP_ORIGIN ?? "http://localhost:3000",
  );
  const url = new URL("https://" + slug + "." + domain);
  if (domain === "localhost" && workspace.protocol === "http:") {
    url.protocol = "http:";
    url.port = workspace.port;
  }
  return url.origin === workspace.origin ||
    url.origin === process.env.PROMPTSHIP_PREVIEW_ORIGIN
    ? null
    : url;
}

export async function checkPublication(url: URL, slug: string) {
  const probe = new URL("/.well-known/promptship-ready", url);
  const signal = AbortSignal.timeout(5_000);
  if (url.protocol === "http:" && url.hostname.endsWith(".localhost")) {
    return new Promise<boolean>((resolve, reject) => {
      probe.hostname = "127.0.0.1";
      get(probe, { headers: { Host: url.host }, signal }, (response) => {
        response.resume();
        resolve(
          response.statusCode === 204 &&
            response.headers["x-promptship-app"] === slug,
        );
      }).on("error", reject);
    });
  }
  const response = await fetch(probe, {
    redirect: "error",
    cache: "no-store",
    signal,
  });
  return (
    response.status === 204 && response.headers.get("x-promptship-app") === slug
  );
}

export function renderDocument(document: string, preview: boolean) {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=()",
  });
  if (preview) headers.set("Content-Security-Policy", "sandbox allow-scripts");
  return new Response(document, { headers });
}
