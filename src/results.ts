// How published posts did: views, likes and comments, fetched where a connected account
// can say, typed in by the person where it cannot.
import type { Db } from "./db.ts";
import { now } from "./db.ts";

export interface Numbers { views: number | null; likes: number | null; comments: number | null; shares: number | null }
export interface Result extends Numbers {
  ref: string;
  provider: string;
  /** What kind of post it was: a slide format, "Demo video", or "Text post" */
  format: string;
  label: string;
  url: string | null;
  externalId: string;
  publishedAt: string;
  typed: boolean;
  checkedAt: string | null;
}

const NAMES: Record<string, string> = { x: "X", linkedin: "LinkedIn", reddit: "Reddit", youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok", "indie hackers": "Indie Hackers" };
export const providerName = (provider: string) => NAMES[provider] ?? provider;

export const youtubeId = (url: string) => url.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{11})/)?.[1];

const clip = (text: string) => (text.length > 90 ? `${text.slice(0, 89)}…` : text);

interface Saved { ref: string; views: number | null; likes: number | null; comments: number | null; shares: number | null; typed: number; label: string; url: string | null; at: string }

/** Everything this person has published, newest first, with what is known about each */
export function listResults(db: Db, userId: string, formatNames: Record<string, { name: string }>): Result[] {
  const saved = new Map(db.all<Saved>("SELECT ref, views, likes, comments, shares, typed, label, url, at FROM results WHERE user_id = ?", userId).map((row) => [row.ref, row]));
  const items: Omit<Result, keyof Numbers | "typed" | "checkedAt">[] = [];

  for (const p of db.all<{ id: string; channel: string; title: string; body: string; external_id: string | null; url: string | null; published_at: number }>(
    "SELECT id, channel, title, body, external_id, url, published_at FROM posts WHERE user_id = ? AND status = 'published' ORDER BY published_at DESC LIMIT 60", userId)) {
    items.push({ ref: `post:${p.id}`, provider: p.channel.toLowerCase(), format: "Text post", label: clip(p.title || p.body), url: p.url, externalId: p.external_id ?? "", publishedAt: new Date(p.published_at).toISOString() });
  }
  for (const v of db.all<{ row: number; provider: string; url: string; external_id: string | null; created_at: string; format: string; run: string | null }>(
    `SELECT vp.rowid AS row, vp.provider, vp.url, vp.external_id, vp.created_at, v.format, r.data AS run FROM video_posts vp
     JOIN videos v ON v.id = vp.video_id LEFT JOIN runs r ON r.id = v.run_id WHERE vp.user_id = ? ORDER BY vp.created_at DESC LIMIT 60`, userId)) {
    const name = v.run ? (JSON.parse(v.run).profile?.name ?? "") : "";
    const format = v.format === "demo" ? "Screen demo" : "Demo video";
    items.push({ ref: `video:${v.row}`, provider: v.provider, format, label: [name, format.toLowerCase()].filter(Boolean).join(" "), url: v.url, externalId: v.external_id || youtubeId(v.url) || "", publishedAt: v.created_at });
  }
  for (const s of db.all<{ row: number; provider: string; url: string; external_id: string; created_at: string; data: string }>(
    `SELECT sp.rowid AS row, sp.provider, sp.url, sp.external_id, sp.created_at, s.data FROM slideshow_posts sp
     JOIN slideshows s ON s.id = sp.slideshow_id WHERE sp.user_id = ? ORDER BY sp.created_at DESC LIMIT 60`, userId)) {
    const show = JSON.parse(s.data) as { format: string; slides: { text: string }[] };
    items.push({ ref: `slides:${s.row}`, provider: s.provider, format: formatNames[show.format]?.name ?? "Slides", label: clip(show.slides[0]?.text ?? "Slides"), url: s.url, externalId: s.external_id, publishedAt: s.created_at });
  }
  // Videos read from the account itself: drafts finished in TikTok's app have no record here.
  for (const [ref, row] of saved) {
    if (ref.startsWith("tiktok:")) items.push({ ref, provider: "tiktok", format: "TikTok video", label: clip(row.label), url: row.url, externalId: ref.slice(7), publishedAt: row.at });
  }

  return items
    .map((item) => {
      const found = saved.get(item.ref);
      return { ...item, views: found?.views ?? null, likes: found?.likes ?? null, comments: found?.comments ?? null, shares: found?.shares ?? null, typed: Boolean(found?.typed), checkedAt: found?.at ?? null };
    })
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

export function saveResult(db: Db, userId: string, ref: string, numbers: Partial<Numbers>, extra: { typed?: boolean; label?: string; url?: string } = {}): void {
  db.run(
    `INSERT INTO results (user_id, ref, views, likes, comments, shares, typed, label, url, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, ref) DO UPDATE SET views = excluded.views, likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, typed = excluded.typed, label = excluded.label, url = excluded.url, at = excluded.at`,
    userId, ref, numbers.views ?? null, numbers.likes ?? null, numbers.comments ?? null, numbers.shares ?? null, extra.typed ? 1 : 0, extra.label ?? "", extra.url ?? null, now(),
  );
}

/** Kinds of post ordered by what they got on average, for the plan and for new ideas */
export function bestFormats(results: Result[]): { format: string; where: string; posts: number; averageViews: number | null; averageLikes: number | null }[] {
  const groups = new Map<string, Result[]>();
  for (const r of results) {
    if (r.views === null && r.likes === null) continue;
    const key = `${r.format}|${providerName(r.provider)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const average = (values: (number | null)[]) => {
    const known = values.filter((v): v is number => v !== null);
    return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
  };
  return [...groups]
    .map(([key, list]) => {
      const [format, where] = key.split("|");
      return { format, where, posts: list.length, averageViews: average(list.map((r) => r.views)), averageLikes: average(list.map((r) => r.likes)) };
    })
    .sort((a, b) => (b.averageViews ?? -1) - (a.averageViews ?? -1) || (b.averageLikes ?? -1) - (a.averageLikes ?? -1));
}
