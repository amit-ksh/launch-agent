// Account connections through Composio (REST v3.1). Composio holds the sign-in
// tokens; this app keeps only the id of each connected account.
import { createHash } from "node:crypto";
import type { Config } from "./config.ts";

export const COMPOSIO_APPS = ["linkedin", "reddit", "youtube", "instagram", "tiktok"] as const;
export type ComposioApp = (typeof COMPOSIO_APPS)[number];

/** One Composio project can serve several apps, so user ids carry our name. */
export const composioUser = (userId: string) => `launch-agent-${userId}`;

/** Only Composio's own https pages may be opened by the visitor's browser. */
export function isComposioUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && (url.hostname === "composio.dev" || url.hostname.endsWith(".composio.dev"));
  } catch {
    return false;
  }
}

export interface ComposioAccount {
  id: string;
  app: string;
  userId: string;
  active: boolean;
}

export function createComposio(options: NonNullable<Config["composio"]>, fetchImpl: typeof fetch = fetch) {
  const authConfigs = new Map<string, string>();

  async function call(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<any> {
    const res = await fetchImpl(`${options.baseUrl}/api/v3.1/${path}`, {
      method,
      headers: { "x-api-key": options.apiKey, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => {
      throw new Error("The connection service could not be reached. Try again");
    });
    if (!res.ok) {
      console.error(`composio ${method} ${path.split("?")[0]} -> ${res.status}`);
      throw new Error(`The connection service answered with error ${res.status}`);
    }
    return res.json().catch(() => ({}));
  }

  /** The project's sign-in setup for an app, made with Composio's own credentials the first time. */
  async function authConfig(app: ComposioApp): Promise<string> {
    const cached = authConfigs.get(app);
    if (cached) return cached;
    const found = await call("GET", `auth_configs?${new URLSearchParams({ toolkit_slug: app })}`);
    let id: string | undefined = found.items?.find((c: any) => c.status !== "DISABLED" && c.toolkit?.slug === app)?.id;
    if (!id) {
      const made = await call("POST", "auth_configs", { toolkit: { slug: app }, auth_config: { type: "use_composio_managed_auth" } });
      id = made.auth_config?.id;
    }
    if (!id) throw new Error("This app cannot be connected yet");
    authConfigs.set(app, id);
    return id;
  }

  /** A Composio page where this person signs in to their own account. */
  async function link(userId: string, app: ComposioApp, callbackUrl: string): Promise<string> {
    const made = await call("POST", "connected_accounts/link", { auth_config_id: await authConfig(app), user_id: composioUser(userId), callback_url: callbackUrl });
    if (!isComposioUrl(made.redirect_url)) throw new Error("The connection service sent an address that was not trusted");
    return made.redirect_url;
  }

  /** With a verifier URL set in Composio, only this call, made as the signed-in user, finishes a connection. */
  async function completeAuth(userId: string, sessionUri: string): Promise<string> {
    const done = await call("POST", "connected_accounts/complete_auth", { session_uri: sessionUri, user_id: composioUser(userId) });
    const id = done.connected_account_id ?? done.id;
    if (typeof id !== "string") throw new Error("The connection was not confirmed");
    return id;
  }

  async function account(id: string): Promise<ComposioAccount> {
    const found = await call("GET", `connected_accounts/${encodeURIComponent(id)}`);
    return { id: String(found.id), app: String(found.toolkit?.slug), userId: String(found.user_id), active: found.status === "ACTIVE" };
  }

  const remove = (id: string) => call("DELETE", `connected_accounts/${encodeURIComponent(id)}`);

  /** Puts a file where an action can read it, and returns the reference to pass as that argument */
  async function upload(app: ComposioApp, tool: string, filename: string, mimetype: string, data: Buffer) {
    const slot = await call("POST", "files/upload/request", { toolkit_slug: app, tool_slug: tool, filename, mimetype, md5: createHash("md5").update(data).digest("hex") });
    const url = slot.new_presigned_url ?? slot.newPresignedUrl;
    // A file Composio already holds comes back without an upload address.
    if (url) {
      const res = await fetchImpl(url, { method: "PUT", headers: { "content-type": mimetype }, body: new Uint8Array(data), signal: AbortSignal.timeout(180_000) });
      if (!res.ok) throw new Error(`The video could not be uploaded (${res.status})`);
    }
    if (typeof slot.key !== "string") throw new Error("The video could not be uploaded");
    return { name: filename, mimetype, s3key: slot.key };
  }

  async function execute(userId: string, accountId: string, tool: string, args: Record<string, unknown>, timeoutMs?: number): Promise<any> {
    const out = await call("POST", `tools/execute/${tool}`, { user_id: composioUser(userId), connected_account_id: accountId, version: "latest", arguments: args }, timeoutMs);
    if (out.successful !== true) throw new Error(String(out.error ?? "The app refused the request").slice(0, 200));
    return out.data ?? {};
  }

  /** A read through the connected account, for things no action covers */
  async function get(accountId: string, endpoint: string): Promise<any> {
    const out = await call("POST", "tools/execute/proxy", { connected_account_id: accountId, endpoint, method: "GET" });
    if (!(out.status >= 200 && out.status < 300)) throw new Error(`The app answered with error ${out.status}`);
    return out.data;
  }

  return { link, completeAuth, account, remove, execute, get, upload };
}

export type Composio = ReturnType<typeof createComposio>;
