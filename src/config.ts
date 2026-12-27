// Every integration is optional. What is not configured is reported to the UI, never faked.
export interface Config {
  port: number;
  host: string;
  publicUrl: string;
  dataDir: string;
  secret?: string;
  inviteCode?: string;
  dailyRunCap: number;
  model: { provider: "api" | "claude-cli" | "nebius" | "fireworks"; main: string; fast: string; gatewayUrl?: string };
  fireworks?: { apiKey: string; baseUrl: string };
  nebius?: { apiKey: string; baseUrl: string };
  composio?: { apiKey: string; baseUrl: string };
  github: { apiBase: string; token?: string };
  screenshots: boolean;
  workos?: { apiKey: string; clientId: string };
  paddle?: {
    apiKey: string;
    clientToken: string;
    webhookSecret: string;
    environment: "sandbox" | "production";
    prices: { kit: string; pro: string; studio: string };
  };
  x?: { clientId: string; clientSecret?: string };
  linkedin?: { clientId: string; clientSecret: string };
  youtubeKey?: string;
  deepgram?: { url: string; key?: string };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = Number(env.PORT ?? 8080);
  const host = env.HOST ?? "127.0.0.1";
  const paddleReady =
    env.PADDLE_API_KEY && env.PADDLE_CLIENT_TOKEN && env.PADDLE_WEBHOOK_SECRET &&
    env.PADDLE_PRICE_KIT && env.PADDLE_PRICE_PRO && env.PADDLE_PRICE_STUDIO;
  // A Fireworks key, then a Nebius key, selects that service unless MODEL_PROVIDER says otherwise.
  const provider = env.MODEL_PROVIDER === "claude-cli" ? "claude-cli"
    : env.MODEL_PROVIDER === "fireworks" || (!env.MODEL_PROVIDER && env.FIREWORKS_API_KEY) ? "fireworks"
    : env.MODEL_PROVIDER === "nebius" || (!env.MODEL_PROVIDER && env.NEBIUS_API_KEY) ? "nebius" : "api";
  const defaults = {
    fireworks: { main: "accounts/fireworks/models/glm-5p4", fast: "accounts/fireworks/models/glm-5p3-flash" },
    nebius: { main: "zai-org/GLM-5.4", fast: "openai/gpt-oss-120b" },
    api: { main: "claude-sonnet-5-6", fast: "claude-haiku-5-5" },
    "claude-cli": { main: "claude-sonnet-5-6", fast: "claude-haiku-5-5" },
  }[provider];
  return {
    port,
    host,
    publicUrl: (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, ""),
    dataDir: env.DATA_DIR ?? "data",
    secret: env.APP_SECRET || undefined,
    inviteCode: env.INVITE_CODE || undefined,
    dailyRunCap: Number(env.DAILY_RUN_CAP ?? 50),
    model: {
      provider,
      main: env.MODEL || defaults.main,
      fast: env.MODEL_FAST || defaults.fast,
      gatewayUrl: env.ANTHROPIC_GATEWAY_URL || undefined,
    },
    fireworks: env.FIREWORKS_API_KEY ? { apiKey: env.FIREWORKS_API_KEY, baseUrl: (env.FIREWORKS_BASE_URL || "https://api.fireworks.ai/inference/v1").replace(/\/+$/, "") } : undefined,
    nebius: env.NEBIUS_API_KEY ? { apiKey: env.NEBIUS_API_KEY, baseUrl: (env.NEBIUS_BASE_URL || "https://api.tokenfactory.nebius.com/v1").replace(/\/+$/, "") } : undefined,
    composio: env.COMPOSIO_API_KEY ? { apiKey: env.COMPOSIO_API_KEY, baseUrl: (env.COMPOSIO_BASE_URL || "https://backend.composio.dev").replace(/\/+$/, "") } : undefined,
    github: { apiBase: env.GITHUB_API_BASE || "https://api.github.com", token: env.GITHUB_TOKEN || undefined },
    screenshots: env.SCREENSHOTS !== "off",
    workos: env.WORKOS_API_KEY && env.WORKOS_CLIENT_ID ? { apiKey: env.WORKOS_API_KEY, clientId: env.WORKOS_CLIENT_ID } : undefined,
    paddle: paddleReady
      ? {
          apiKey: env.PADDLE_API_KEY!,
          clientToken: env.PADDLE_CLIENT_TOKEN!,
          webhookSecret: env.PADDLE_WEBHOOK_SECRET!,
          environment: env.PADDLE_ENV === "production" ? "production" : "sandbox",
          prices: { kit: env.PADDLE_PRICE_KIT!, pro: env.PADDLE_PRICE_PRO!, studio: env.PADDLE_PRICE_STUDIO! },
        }
      : undefined,
    // Off unless asked for: X charges for every post and reply read, so keys alone do not switch it on.
    x: env.X_ENABLED === "yes" && env.X_CLIENT_ID ? { clientId: env.X_CLIENT_ID, clientSecret: env.X_CLIENT_SECRET || undefined } : undefined,
    linkedin: env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET
      ? { clientId: env.LINKEDIN_CLIENT_ID, clientSecret: env.LINKEDIN_CLIENT_SECRET }
      : undefined,
    youtubeKey: env.YOUTUBE_API_KEY || undefined,
    deepgram: env.DEEPGRAM_GATEWAY_URL
      ? { url: env.DEEPGRAM_GATEWAY_URL }
      : env.DEEPGRAM_API_KEY
        ? { url: "https://api.deepgram.com", key: env.DEEPGRAM_API_KEY }
        : undefined,
  };
}
