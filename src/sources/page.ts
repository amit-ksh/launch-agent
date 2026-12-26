import { safeFetch } from "../net/guard.ts";
import type { PageData } from "../types.ts";

const decode = (text: string) =>
  text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

const strip = (html: string) => decode(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

const attr = (tag: string, name: string) => {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? decode(match[1] ?? match[2] ?? match[3] ?? "") : undefined;
};

export function extractPage(html: string, url: string): PageData {
  const clean = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ");
  const metas = clean.match(/<meta\b[^>]*>/gi) ?? [];
  const meta = (name: string) => metas.find((tag) => attr(tag, "name")?.toLowerCase() === name);
  return {
    url,
    title: strip(clean.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""),
    description: attr(meta("description") ?? "", "content")?.trim() ?? "",
    hasViewport: Boolean(meta("viewport")),
    headings: [...clean.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
      .map((m) => ({ level: Number(m[1]), text: strip(m[2]) }))
      .filter((h) => h.text)
      .slice(0, 40),
    actions: [...clean.matchAll(/<(a|button)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
      .map((m) => strip(m[2]))
      .filter((text) => text && text.length < 60)
      .slice(0, 60),
    imagesMissingAlt: (clean.match(/<img\b[^>]*>/gi) ?? []).filter((tag) => !/\salt(\s*=|\s|\/|>)/i.test(tag)).length,
    text: strip(clean.replace(/<head\b[\s\S]*?<\/head>/i, " ")).slice(0, 12_000),
  };
}

export async function fetchPage(input: string): Promise<PageData> {
  const res = await safeFetch(input);
  if (res.status >= 400) throw new Error(`The app link returned ${res.status}`);
  return extractPage(res.body.toString("utf8"), res.url);
}
