import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { IncomingMessage } from "node:http";
import type { Config } from "./config.ts";
import { now, type Db } from "./db.ts";
import { cookie, HttpError, rateLimiter, type Ctx, type Router, type User } from "./http.ts";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const MONTH = 30 * 24 * 3600 * 1000;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scryptAsync(password, salt, 64)).toString("hex")}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  const actual = await scryptAsync(password, Buffer.from(salt, "hex"), 64);
  return timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

/** The session id inside a WorkOS access token. The token came straight from WorkOS, so it is only read. */
function workosSession(token: string | undefined): string | null {
  try {
    const sid = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8")).sid;
    return typeof sid === "string" && /^[\w-]{1,100}$/.test(sid) ? sid : null;
  } catch {
    return null;
  }
}

export function createAuth(db: Db, config: Config, fetchImpl: typeof fetch = fetch) {
  const secure = config.publicUrl.startsWith("https:") ? "; Secure" : "";
  const attempts = rateLimiter(10, 10 * 60_000);
  const signups = rateLimiter(10, 3600_000);
  // Also per account, because the client address can be spoofed behind some proxies.
  const perAccount = rateLimiter(30, 10 * 60_000);

  /** `sso` is WorkOS's own session, kept so that signing out can end it too */
  function startSession(ctx: Ctx, userId: string, sso: string | null = null) {
    const token = randomBytes(32).toString("base64url");
    db.run("DELETE FROM sessions WHERE expires < ?", Date.now());
    db.run("INSERT INTO sessions (hash, user_id, expires, sso) VALUES (?, ?, ?, ?)", sha(token), userId, Date.now() + MONTH, sso);
    ctx.res.setHeader("set-cookie", `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MONTH / 1000}${secure}`);
  }

  function currentUser(req: IncomingMessage): User | undefined {
    const token = cookie(req, "sid");
    if (!token) return undefined;
    const user = db.get<User>(
      "SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ? AND s.expires > ?",
      sha(token), Date.now(),
    );
    // Only the day is noted: enough to tell whether people come back.
    if (user) db.run("INSERT OR IGNORE INTO activity (user_id, day) VALUES (?, ?)", user.id, now().slice(0, 10));
    return user;
  }

  function routes(router: Router) {
    const credentials = async (ctx: Ctx) => {
      if (config.workos) throw new HttpError(400, "Use the sign-in button");
      const body = await ctx.body();
      const email = String(body.email ?? "").trim().toLowerCase();
      const password = String(body.password ?? "");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw new HttpError(400, "Enter a valid email address");
      return { email, password, body };
    };

    router.add("POST", "/api/auth/signup", async (ctx) => {
      signups(ctx.ip);
      const { email, password, body } = await credentials(ctx);
      if (password.length < 10 || password.length > 200) throw new HttpError(400, "Use a password of at least 10 characters");
      if (config.inviteCode && body.invite !== config.inviteCode) throw new HttpError(403, "That invite code is not right");
      if (db.get("SELECT 1 FROM users WHERE email = ?", email)) throw new HttpError(409, "That email already has an account. Sign in instead");
      const id = randomUUID();
      const name = String(body.name ?? "").trim().slice(0, 60) || email.split("@")[0];
      db.run("INSERT INTO users (id, email, name, pass, created_at) VALUES (?, ?, ?, ?, ?)", id, email, name, await hashPassword(password), now());
      startSession(ctx, id);
      return { ok: true };
    }, { open: true });

    router.add("POST", "/api/auth/login", async (ctx) => {
      const { email, password } = await credentials(ctx);
      attempts(`${ctx.ip}|${email}`);
      perAccount(email);
      const row = db.get<{ id: string; pass: string | null }>("SELECT id, pass FROM users WHERE email = ?", email);
      // Hash even for unknown emails so timing does not reveal which exist.
      const ok = row?.pass ? await checkPassword(password, row.pass) : (await hashPassword(password), false);
      if (!ok) throw new HttpError(401, "Wrong email or password");
      startSession(ctx, row!.id);
      return { ok: true };
    }, { open: true });

    router.add("POST", "/api/auth/logout", (ctx) => {
      const token = cookie(ctx.req, "sid");
      const sso = token ? db.get<{ sso: string | null }>("SELECT sso FROM sessions WHERE hash = ?", sha(token))?.sso : null;
      if (token) db.run("DELETE FROM sessions WHERE hash = ?", sha(token));
      ctx.res.setHeader("set-cookie", `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
      // Without this, WorkOS still knows the browser and "Continue" signs straight back in.
      return { ok: true, next: sso ? `https://api.workos.com/user_management/sessions/logout?${new URLSearchParams({ session_id: sso, return_to: `${config.publicUrl}/` })}` : "/" };
    }, { open: true });

    if (!config.workos) return;
    const { apiKey, clientId } = config.workos;
    const redirectUri = `${config.publicUrl}/auth/workos/callback`;

    router.add("GET", "/auth/workos", (ctx) => {
      const screen = ["sign-in", "sign-up"].find((s) => s === ctx.url.searchParams.get("screen"));
      const typed = (ctx.url.searchParams.get("invite") ?? "").trim().slice(0, 100);
      // A wrong code is said so at once, not after the whole trip through WorkOS.
      if (screen === "sign-up" && config.inviteCode) {
        signups(ctx.ip);
        if (typed !== config.inviteCode) return ctx.redirect("/login?mode=signup&error=badinvite");
      }
      const state = randomBytes(16).toString("base64url");
      // The invite code, if one was typed, waits in a cookie until WorkOS sends the person back.
      const keep = (name: string, value: string) => `${name}=${value}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${secure}`;
      ctx.res.setHeader("set-cookie", [keep("wos_state", state), keep("wos_invite", encodeURIComponent(typed))]);
      const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, provider: "authkit", state, ...(screen ? { screen_hint: screen } : {}) });
      ctx.redirect(`https://api.workos.com/user_management/authorize?${query}`);
    }, { open: true });

    router.add("GET", "/auth/workos/callback", async (ctx) => {
      const state = ctx.url.searchParams.get("state");
      const code = ctx.url.searchParams.get("code");
      if (!code || !state || state !== cookie(ctx.req, "wos_state")) return ctx.redirect("/login?error=expired");
      const res = await fetchImpl("https://api.workos.com/user_management/authenticate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: clientId, client_secret: apiKey, grant_type: "authorization_code", code }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return ctx.redirect("/login?error=failed");
      const { user, access_token } = (await res.json()) as { user: { id: string; email: string; email_verified?: boolean; first_name?: string }; access_token?: string };
      const email = user.email.toLowerCase();
      let row = db.get<{ id: string }>("SELECT id FROM users WHERE workos_id = ?", user.id);
      if (!row) {
        const byEmail = db.get<{ id: string }>("SELECT id FROM users WHERE email = ?", email);
        // Only a verified address may take over an existing account.
        if (byEmail && !user.email_verified) return ctx.redirect("/login?error=unverified");
        // A new account needs the same invite code as a password sign-up, or anyone could spend the AI budget.
        if (!byEmail && config.inviteCode && cookie(ctx.req, "wos_invite") !== encodeURIComponent(config.inviteCode)) return ctx.redirect("/login?mode=signup&error=invite");
        if (byEmail) db.run("UPDATE users SET workos_id = ?, pass = NULL WHERE id = ?", user.id, byEmail.id);
        row = byEmail ?? { id: randomUUID() };
        if (!byEmail) {
          db.run("INSERT INTO users (id, email, name, workos_id, created_at) VALUES (?, ?, ?, ?, ?)", row.id, email, user.first_name || email.split("@")[0], user.id, now());
        }
      }
      startSession(ctx, row.id, workosSession(access_token));
      ctx.redirect("/app");
    }, { open: true });
  }

  return { currentUser, routes };
}
