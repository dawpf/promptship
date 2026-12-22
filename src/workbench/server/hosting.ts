import { createHash } from "node:crypto";
import { safeText, storageBootstrap } from "./bundle";
import {
  appDocument,
  integrity,
  reactPolicy,
  type ReactAssets,
} from "./react-project";

export const publicIdPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function appsOrigin() {
  const value = process.env.PROMPTSHIP_APPS_ORIGIN;
  if (!value) return null;
  const url = new URL(value);
  const workspace = new URL(
    process.env.PROMPTSHIP_ORIGIN ?? "http://localhost:3000",
  );
  if (
    url.origin === workspace.origin ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname)
      ))
  ) {
    return null;
  }
  return url;
}

export function previewUrl(key: string) {
  const host = appsOrigin();
  const path = "/preview/" + key;
  return host ? new URL(path, host).href : "/promptship" + path;
}

export function publicationUrl(id: string) {
  const origin = appsOrigin();
  return origin && publicIdPattern.test(id)
    ? new URL("/p/" + id, origin)
    : null;
}

export async function checkPublication(url: URL) {
  const response = await fetch(new URL("/.well-known/promptship-ready", url), {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  });
  return (
    response.status === 204 &&
    response.headers.get("x-promptship-app") === "ready"
  );
}

function htmlHeaders(csp: string) {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=()",
    "Content-Security-Policy": csp,
  };
}

function frameAncestors() {
  const workspace = new URL(
    process.env.PROMPTSHIP_ORIGIN ?? "http://localhost:3000",
  );
  return "frame-ancestors 'self' " + workspace.origin;
}

export function renderDocument(document: string) {
  return new Response(document, {
    headers: htmlHeaders(
      "sandbox allow-scripts allow-forms; " + frameAncestors(),
    ),
  });
}

const externalProgram = storageBootstrap(`
    const script = document.createElement("script");
    script.crossOrigin = "anonymous";
    script.integrity = boot.dataset.integrity;
    script.src = boot.dataset.src;
    document.body.append(script);`);

export function renderReactDocument(
  title: string,
  assets: ReactAssets,
  base: URL,
) {
  const scriptHash = integrity(assets.js);
  const scriptUrl = new URL("application.js", base).href;
  const cssUrl = assets.css ? new URL("application.css", base).href : null;
  const css = cssUrl
    ? '<link rel="stylesheet" crossorigin="anonymous" href="' +
      safeText(cssUrl) +
      '" integrity="' +
      integrity(assets.css) +
      '">'
    : "";
  const policy = reactPolicy(
    [integrity(externalProgram), scriptHash],
    cssUrl ?? undefined,
  );
  return renderDocument(
    appDocument(
      title,
      '<meta http-equiv="Content-Security-Policy" content="' +
        policy +
        '">' +
        css,
      '<script data-src="' +
        safeText(scriptUrl) +
        '" data-integrity="' +
        scriptHash +
        '">' +
        externalProgram +
        "</script>",
    ),
  );
}

export function assetKind(name: string | undefined) {
  if (name === "application.js") return "js";
  if (name === "application.css") return "css";
  return null;
}

export function renderAsset(value: string | null, kind: keyof ReactAssets) {
  if (!value) return new Response(null, { status: 404 });
  return new Response(value, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Type":
        kind === "js"
          ? "text/javascript; charset=utf-8"
          : "text/css; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const bridge = `(() => {
  const frame = document.querySelector("iframe");
  const storageKey = "promptship:" + location.pathname;
  const maxSize = 131072;
  function read() {
    try {
      return Object.assign(Object.create(null), JSON.parse(localStorage.getItem(storageKey) || "{}"));
    } catch {
      return Object.create(null);
    }
  }
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.origin !== "null") return;
    const message = event.data;
    if (message?.type === "promptship:ready") {
      frame.contentWindow.postMessage({ type: "promptship:load", storage: read() }, "*");
    } else if (message?.type === "promptship:save" &&
               typeof message.key === "string" && message.key.length <= 128 &&
               typeof message.serialized === "string" && message.serialized.length <= maxSize) {
      const storage = read();
      storage[message.key] = message.serialized;
      const updated = JSON.stringify(storage);
      if (updated.length <= maxSize) {
        try { localStorage.setItem(storageKey, updated); } catch {}
      }
    }
  });
  frame.src = location.pathname + "/document";
})();`;

const bridgeHash = createHash("sha256").update(bridge).digest("base64");

export function renderArtifact(title: string) {
  const label = safeText(title);
  const document = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${label}</title>
<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
</head><body><iframe sandbox="allow-scripts allow-forms" title="应用内容"></iframe>
<script>${bridge}</script></body></html>`;
  return new Response(document, {
    headers: htmlHeaders(
      "default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'; script-src 'sha256-" +
        bridgeHash +
        "'; base-uri 'none'; " +
        frameAncestors(),
    ),
  });
}
