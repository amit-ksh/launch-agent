import http from "node:http";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Ctx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  params: Record<string, string>;
  /** Set on routes that require sign-in */
  user: User;
  ip: string;
  /** Streams the request body to a file, up to the route's limit */
  save: (file: string) => Promise<number>;
  raw: () => Promise<string>;
  body: <T = Record<string, unknown>>() => Promise<T>;
  json: (value: unknown, status?: number) => void;
  redirect: (to: string) => void;
}

type Handler = (ctx: Ctx) => unknown | Promise<unknown>;
interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
  open: boolean;
  /** Webhooks are authenticated by signature, so the browser checks do not apply */
  external: boolean;
  maxBytes: number;
  /** A route that takes a file instead of JSON: the content types it accepts */
  accept?: RegExp;
}

export class Router {
  routes: Route[] = [];
  add(method: string, pattern: string, handler: Handler, options: { open?: boolean; external?: boolean; maxBytes?: number; accept?: RegExp } = {}): void {
    const keys: string[] = [];
    const source = pattern.replace(/:(\w+)/g, (_, key: string) => (keys.push(key), "([\\w.-]+)"));
    this.routes.push({ method, pattern: new RegExp(`^${source}$`), keys, handler, open: Boolean(options.open), external: Boolean(options.external), maxBytes: options.maxBytes ?? 200_000, accept: options.accept });
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".txt": "text/plain; charset=utf-8",
};

const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const PADDLE_CSP = "default-src 'self'; script-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com; style-src 'self' 'unsafe-inline' https://cdn.paddle.com https://sandbox-cdn.paddle.com; img-src 'self' data: blob: https://*.paddle.com; media-src 'self' blob:; connect-src 'self' https://*.paddle.com; frame-src https://*.paddle.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export interface ServerOptions {
  router: Router;
  publicDir: string;
  publicUrl: string;
  currentUser: (req: http.IncomingMessage) => User | undefined;
  paddle: boolean;
}

export function createServer({ router, publicDir, publicUrl, currentUser, paddle }: ServerOptions): http.Server {
  const pages: Record<string, string> = { "/": "index.html", "/login": "login.html", "/app": "app.html", "/privacy": "privacy.html", "/terms": "terms.html" };
  const secure = publicUrl.startsWith("https:");

  async function serveStatic(pathname: string, res: http.ServerResponse): Promise<boolean> {
    const name = pages[pathname] ?? pathname.slice(1);
    // Segments may not start with a dot, which also rules out "..".
    if (!/^([\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(name)) return false;
    const type = TYPES[path.extname(name)];
    if (!type) return false;
    try {
      const content = await readFile(path.join(publicDir, name));
      res.writeHead(200, {
        "content-type": type,
        "cache-control": /\.(woff2)$/.test(name) ? "public, max-age=31536000, immutable" : "no-cache",
        ...(name === "app.html" && paddle ? { "content-security-policy": PADDLE_CSP } : {}),
      });
      res.end(content);
      return true;
    } catch {
      return false;
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://internal");
    // Without a public URL this is a local server: refuse other Host names (DNS rebinding).
    if (/^http:\/\/(localhost|127\.0\.0\.1)/.test(publicUrl) && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "")) {
      throw new HttpError(421, "Unknown host");
    }
    for (const route of router.routes) {
      const match = route.pattern.exec(url.pathname);
      if (!match || route.method !== req.method) continue;

      if (req.method !== "GET" && !route.external) {
        // JSON forces a preflight on cross-site requests; the Origin check is a second lock.
        // So does a video type, which no plain web form can send.
        const type = req.headers["content-type"] ?? "";
        if (route.accept) {
          if (!route.accept.test(type)) throw new HttpError(415, "Send a video file");
        } else if (req.method !== "DELETE" && !type.startsWith("application/json")) throw new HttpError(415, "Send JSON");
        const origin = req.headers.origin;
        // Behind a proxy the Host header can be an internal name, so our own public address also counts.
        if (origin && origin !== new URL(publicUrl).origin && URL.parse(origin)?.host !== req.headers.host) throw new HttpError(403, "Cross-site request refused");
      }

      let cached: string | undefined;
      const raw = async () => {
        if (cached !== undefined) return cached;
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > route.maxBytes) throw new HttpError(413, "Too large");
          chunks.push(chunk);
        }
        return (cached = Buffer.concat(chunks).toString("utf8"));
      };
      const user = currentUser(req);
      if (!route.open && !user) throw new HttpError(401, "Sign in first");

      const ctx: Ctx = {
        req,
        res,
        url,
        user: user as User,
        ip: String(req.headers["fly-client-ip"] ?? req.socket.remoteAddress ?? ""),
        params: Object.fromEntries(route.keys.map((key, i) => [key, match[i + 1]])),
        raw,
        // Written to disk as it arrives, so a large upload never sits in memory.
        save: async (file: string) => {
          let size = 0;
          await pipeline(req, async function* (chunks) {
            for await (const chunk of chunks) {
              size += chunk.length;
              if (size > route.maxBytes) throw new HttpError(413, `The file is larger than ${Math.round(route.maxBytes / 1_000_000)} MB`);
              yield chunk;
            }
          }, createWriteStream(file));
          return size;
        },
        body: async () => {
          const text = await raw();
          try {
            const value = text ? JSON.parse(text) : {};
            if (value && typeof value === "object") return value;
          } catch {}
          throw new HttpError(400, "That is not valid JSON");
        },
        json: (value, status = 200) => {
          res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify(value));
        },
        redirect: (to) => {
          res.writeHead(302, { location: to });
          res.end();
        },
      };
      const result = await route.handler(ctx);
      if (!res.headersSent && result !== undefined) ctx.json(result);
      if (!res.writableEnded && !res.headersSent) ctx.json({ ok: true });
      return;
    }
    if (req.method === "GET" && (await serveStatic(url.pathname, res))) return;
    throw new HttpError(404, "Not found");
  }

  return http.createServer((req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", CSP);
    res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
    res.setHeader("x-frame-options", "DENY");
    if (secure) res.setHeader("strict-transport-security", "max-age=31536000");
    handle(req, res).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error(error);
      if (res.headersSent) return res.end();
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: status === 500 ? "Something went wrong" : error.message }));
    });
  });
}

export async function sendFile(res: http.ServerResponse, file: string, type: string, download?: string): Promise<void> {
  const info = await stat(file).catch(() => undefined);
  if (!info) throw new HttpError(404, "File not found");
  res.writeHead(200, {
    "content-type": type,
    "content-length": info.size,
    "cache-control": "private, no-cache",
    ...(download ? { "content-disposition": `attachment; filename="${download}"` } : {}),
  });
  createReadStream(file).pipe(res);
}

/** In-memory sliding window; enough for one server */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const time = Date.now();
    const recent = (hits.get(key) ?? []).filter((at) => at > time - windowMs);
    if (recent.length >= limit) throw new HttpError(429, "Too many attempts. Wait a little and try again");
    recent.push(time);
    hits.set(key, recent);
    if (hits.size > 10_000) hits.clear();
  };
}

export const cookie = (req: http.IncomingMessage, name: string): string | undefined =>
  req.headers.cookie?.split(";").map((part) => part.trim().split("=")).find(([key]) => key === name)?.[1];
