// Plans, limits and Paddle. With no Paddle settings, billing is "off": everything is
// available, capped per day so a public demo cannot run up an unbounded bill.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";
import { now, type Db } from "./db.ts";
import { HttpError, type Router } from "./http.ts";

export type Kind = "analysis" | "video" | "slideshow" | "post" | "linkPost" | "ai";

export interface Plan {
  id: "open" | "free" | "pro" | "studio";
  period: "day" | "month";
  limits: Record<Kind, number>;
  fullKit: boolean;
  inbox: boolean;
  products: number;
}

export const PLANS: Record<Plan["id"], Plan> = {
  open: { id: "open", period: "day", limits: { analysis: 10, video: 6, slideshow: 20, post: 100, linkPost: 20, ai: 40 }, fullKit: true, inbox: true, products: 100 },
  free: { id: "free", period: "month", limits: { analysis: 3, video: 0, slideshow: 1, post: 5, linkPost: 0, ai: 5 }, fullKit: false, inbox: false, products: 1 },
  pro: { id: "pro", period: "month", limits: { analysis: 20, video: 4, slideshow: 20, post: 30, linkPost: 5, ai: 200 }, fullKit: true, inbox: true, products: 1 },
  studio: { id: "studio", period: "month", limits: { analysis: 60, video: 15, slideshow: 60, post: 120, linkPost: 20, ai: 800 }, fullKit: true, inbox: true, products: 3 },
};

const LABELS: Record<Kind, string> = { analysis: "analyses", video: "videos", slideshow: "slideshows", post: "published posts", linkPost: "posts with links on X", ai: "AI actions" };

export function verifyPaddleSignature(raw: string, header: string, secret: string, nowSeconds = Date.now() / 1000): boolean {
  const parts = header.split(";").map((part) => part.split("="));
  const ts = parts.find(([key]) => key === "ts")?.[1];
  if (!ts || Math.abs(nowSeconds - Number(ts)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${ts}:${raw}`).digest();
  return parts
    .filter(([key]) => key === "h1")
    .some(([, value]) => {
      const given = Buffer.from(value ?? "", "hex");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
}

export function createBilling(db: Db, config: Config, fetchImpl: typeof fetch = fetch) {
  const paddle = config.paddle;

  function planFor(userId: string): Plan {
    if (!paddle) return PLANS.open;
    const sub = db.get<{ plan: "pro" | "studio" }>(
      "SELECT plan FROM subscriptions WHERE user_id = ? AND status IN ('active','trialing','past_due') ORDER BY CASE plan WHEN 'studio' THEN 0 ELSE 1 END LIMIT 1",
      userId,
    );
    return sub ? PLANS[sub.plan] : PLANS.free;
  }

  const period = (plan: Plan) => new Date().toISOString().slice(0, plan.period === "day" ? 10 : 7);

  const used = (userId: string, kind: Kind) =>
    db.get<{ n: number }>("SELECT n FROM usage WHERE user_id = ? AND period = ? AND kind = ?", userId, period(planFor(userId)), kind)?.n ?? 0;

  /** Counts one use, or refuses. `bonus` covers one-time purchases. */
  function spend(userId: string, kind: Kind, bonus = 0): void {
    const plan = planFor(userId);
    if (used(userId, kind) >= plan.limits[kind] + bonus) {
      throw new HttpError(402, plan.limits[kind] + bonus === 0 ? `Your plan does not include ${LABELS[kind]} for this` : `You have used all your ${LABELS[kind]} for this ${plan.period}`);
    }
    db.run(
      "INSERT INTO usage (user_id, period, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT(user_id, period, kind) DO UPDATE SET n = n + 1",
      userId, period(plan), kind,
    );
  }

  function refund(userId: string, kind: Kind): void {
    db.run("UPDATE usage SET n = MAX(n - 1, 0) WHERE user_id = ? AND period = ? AND kind = ?", userId, period(planFor(userId)), kind);
  }

  const boughtKit = (userId: string, repo: string) =>
    Boolean(db.get("SELECT 1 FROM purchases WHERE user_id = ? AND lower(repo) = lower(?)", userId, repo));

  function handleEvent(event: any): void {
    if (db.get("SELECT 1 FROM events WHERE id = ?", String(event.event_id))) return;
    const data = event.data ?? {};
    const userId = String(data.custom_data?.userId ?? "");
    const priceIds: string[] = (data.items ?? []).map((item: any) => item.price?.id);
    const known = userId && db.get("SELECT 1 FROM users WHERE id = ?", userId);

    if (String(event.event_type).startsWith("subscription.")) {
      const existing = db.get<{ user_id: string; occurred_at: string; plan: string }>("SELECT user_id, occurred_at, plan FROM subscriptions WHERE id = ?", data.id);
      const owner = existing?.user_id ?? (known ? userId : undefined);
      const plan = priceIds.includes(paddle!.prices.studio) ? "studio" : priceIds.includes(paddle!.prices.pro) ? "pro" : existing?.plan;
      // Deliveries can arrive out of order; an older event never overwrites a newer one.
      if (owner && plan && (!existing || existing.occurred_at <= event.occurred_at)) {
        db.run(
          `INSERT INTO subscriptions (id, user_id, plan, status, customer_id, period_end, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET plan = excluded.plan, status = excluded.status, period_end = excluded.period_end, occurred_at = excluded.occurred_at`,
          data.id, owner, plan, data.status, data.customer_id, data.current_billing_period?.ends_at ?? null, event.occurred_at,
        );
        db.run("INSERT OR IGNORE INTO first_paid (user_id, at) VALUES (?, ?)", owner, event.occurred_at);
      }
    } else if (event.event_type === "transaction.completed" && known && priceIds.includes(paddle!.prices.kit)) {
      db.run(
        "INSERT OR IGNORE INTO purchases (transaction_id, user_id, repo, created_at) VALUES (?, ?, ?, ?)",
        data.id, userId, String(data.custom_data?.repo ?? ""), now(),
      );
    }
    db.run("INSERT OR IGNORE INTO events (id, at) VALUES (?, ?)", String(event.event_id), Date.now());
  }

  function routes(router: Router) {
    router.add("POST", "/webhooks/paddle", async (ctx) => {
      if (!paddle) throw new HttpError(404, "Not found");
      const raw = await ctx.raw();
      if (!verifyPaddleSignature(raw, String(ctx.req.headers["paddle-signature"] ?? ""), paddle.webhookSecret)) {
        throw new HttpError(401, "Bad signature");
      }
      handleEvent(JSON.parse(raw));
      return { received: true };
    }, { open: true, external: true });

    router.add("POST", "/api/billing/portal", async (ctx) => {
      const sub = db.get<{ id: string; customer_id: string }>("SELECT id, customer_id FROM subscriptions WHERE user_id = ? ORDER BY occurred_at DESC", ctx.user.id);
      if (!paddle || !sub) throw new HttpError(400, "You have no subscription to manage");
      const base = paddle.environment === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
      const res = await fetchImpl(`${base}/customers/${encodeURIComponent(sub.customer_id)}/portal-sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${paddle.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ subscription_ids: [sub.id] }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new HttpError(502, "Paddle could not open the billing page");
      const json = (await res.json()) as any;
      return { url: json.data.urls.general.overview };
    });
  }

  /** What the browser needs to open Paddle Checkout. No secrets. */
  const publicConfig = () =>
    paddle ? { clientToken: paddle.clientToken, environment: paddle.environment, prices: paddle.prices } : null;

  return { planFor, spend, refund, used, boughtKit, handleEvent, routes, publicConfig };
}

export type Billing = ReturnType<typeof createBilling>;
