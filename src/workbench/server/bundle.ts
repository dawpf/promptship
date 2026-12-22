import { createHash } from "node:crypto";
import { Script } from "node:vm";
import sanitizeHtml from "sanitize-html";
import { objectValue, WorkbenchError } from "./http";

export type LegacySource = {
  title: string;
  slug: string;
  summary: string;
  html: string;
  css: string;
  js: string;
};

export type ReactSource = Pick<LegacySource, "title" | "slug" | "summary"> & {
  files: Record<string, string>;
};

export type Source = LegacySource | ReactSource;

const tags = [
  ...sanitizeHtml.defaults.allowedTags,
  "button",
  "input",
  "select",
  "option",
  "optgroup",
  "textarea",
  "label",
  "fieldset",
  "legend",
  "form",
  "output",
  "progress",
  "meter",
  "details",
  "summary",
  "time",
];

export const slugPattern = /^[a-z][a-z0-9-]{1,46}[a-z0-9]$/;
export const documentFormat = '<meta name="promptship-document" content="2">';

export function storageBootstrap(start: string) {
  return `(() => {
  const boot = document.currentScript;
  const relayed = window.parent !== window && location.pathname.endsWith("/document");
  const memory = new Map();
  function run() {
    ${start}
  }
  window.promptshipStorage = {
    get(key, fallback = null) {
      try {
        const value = memory.has(key) ? memory.get(key) : relayed ? null : localStorage.getItem(key);
        return value == null ? fallback : JSON.parse(value);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      const serialized = JSON.stringify(value);
      if (typeof key !== "string" || serialized === undefined) return;
      memory.set(key, serialized);
      if (relayed) {
        window.parent.postMessage({ type: "promptship:save", key, serialized }, location.origin);
        return;
      }
      try { localStorage.setItem(key, serialized); } catch {}
    },
  };
  if (!relayed) {
    run();
    return;
  }
  function initialize(event) {
    if (event.source !== window.parent || event.origin !== location.origin ||
        event.data?.type !== "promptship:load") return;
    window.removeEventListener("message", initialize);
    for (const [key, value] of Object.entries(event.data.storage)) memory.set(key, value);
    run();
  }
  window.addEventListener("message", initialize);
  window.parent.postMessage({ type: "promptship:ready" }, location.origin);
})();`;
}

export const inlineProgram = storageBootstrap(`
    const script = document.createElement("script");
    script.textContent = boot.previousElementSibling.textContent;
    document.body.append(script);`);

export function textField(
  record: Record<string, unknown>,
  key: string,
  max: number,
) {
  const value = record[key];
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    value.includes("\0")
  ) {
    throw new WorkbenchError(502, "模型输出不完整或过长，请缩小需求后重试。");
  }
  return value.replace(/\r\n?/g, "\n").trim();
}

export function safeText(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function buildBundle(value: unknown) {
  const record = objectValue(value);
  const source: LegacySource = {
    title: textField(record, "title", 80),
    slug: textField(record, "slug", 48).toLowerCase(),
    summary: textField(record, "summary", 400),
    html: textField(record, "html", 65_536),
    css: textField(record, "css", 48_000),
    js: textField(record, "js", 72_000),
  };
  if (
    !slugPattern.test(source.slug) ||
    /<\/script/i.test(source.js) ||
    /<\/style/i.test(source.css)
  ) {
    throw new WorkbenchError(502, "模型返回了无效的网页文件，请重试。");
  }
  try {
    new Script(source.js);
  } catch {
    throw new WorkbenchError(502, "模型生成的脚本有语法错误，请重试。");
  }

  const body = sanitizeHtml(source.html, {
    allowedTags: tags,
    nonBooleanAttributes: sanitizeHtml.defaults.nonBooleanAttributes.filter(
      (attribute) => attribute !== "hidden",
    ),
    allowedAttributes: {
      "*": [
        "id",
        "class",
        "role",
        "title",
        "hidden",
        "aria-*",
        "data-*",
        "tabindex",
        "style",
      ],
      input: [
        "name",
        "type",
        "value",
        "checked",
        "placeholder",
        "required",
        "min",
        "max",
        "step",
        "maxlength",
        "disabled",
        "autocomplete",
        "inputmode",
      ],
      button: ["type", "name", "value", "disabled"],
      label: ["for"],
      option: ["value", "selected", "disabled"],
      select: ["name", "required", "multiple", "disabled"],
      textarea: [
        "name",
        "rows",
        "placeholder",
        "required",
        "maxlength",
        "disabled",
      ],
      details: ["open"],
      progress: ["value", "max"],
      meter: ["value", "min", "max", "low", "high", "optimum"],
      time: ["datetime"],
      td: ["colspan", "rowspan"],
      th: ["scope", "colspan", "rowspan"],
    },
    allowedSchemes: [],
    allowProtocolRelative: false,
  });
  if (!body.trim())
    throw new WorkbenchError(502, "模型没有生成可显示的内容，请重试。");

  const hashes = [inlineProgram, source.js].map(
    (script) =>
      "'sha256-" + createHash("sha256").update(script).digest("base64") + "'",
  );
  const csp = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "script-src " + hashes.join(" "),
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join("; ");
  const document = [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="' + csp + '">',
    documentFormat,
    "<title>" + safeText(source.title) + "</title>",
    "<style>" + source.css + "</style></head><body>",
    body,
    '<script type="text/plain">' + source.js + "</script>",
    "<script>" + inlineProgram + "</script></body></html>",
  ].join("\n");
  return {
    source,
    document,
    digest: createHash("sha256").update(document).digest("hex"),
  };
}
