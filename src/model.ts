import Anthropic from "@anthropic-ai/sdk";
import { spawn } from "node:child_process";
import os from "node:os";
import type { Model } from "./types.ts";

export interface ModelOptions {
  provider: "api" | "claude-cli" | "nebius" | "fireworks";
  model: string;
  nebius?: { apiKey: string; baseUrl: string };
  fireworks?: { apiKey: string; baseUrl: string };
  fetchImpl?: typeof fetch;
  /** Sprites connector gateway URL for Anthropic. The gateway adds the key. */
  gatewayUrl?: string;
}

export function createModel(options: ModelOptions): Model {
  if (options.provider === "claude-cli") return cliModel(options);
  if (options.provider === "fireworks") return chatModel("Fireworks", options.fireworks, options);
  return options.provider === "nebius" ? chatModel("Nebius", options.nebius, options) : apiModel(options);
}

/** Fireworks or Nebius: OpenAI-style APIs that hold the reply to our JSON schema. */
function chatModel(name: "Fireworks" | "Nebius", account: ModelOptions["nebius"], { model, fetchImpl = fetch }: ModelOptions): Model {
  if (!account) throw new Error(`Set ${name.toUpperCase()}_API_KEY to use ${name}`);
  // Fireworks asks for JSON to be requested in words as well, and does not document "strict".
  const fireworks = name === "Fireworks";
  return async <T>({ system, prompt, schema }: { system: string; prompt: string; schema: object }) => {
    let problem = "";
    // One more try covers a busy server or a reply that is not valid JSON.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 1500));
      let res: Response;
      try {
        res = await fetchImpl(`${account.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${account.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            max_tokens: 16_000,
            temperature: 0.3,
            messages: [{ role: "system", content: fireworks ? `${system}\nReply with JSON only.` : system }, { role: "user", content: prompt }],
            response_format: { type: "json_schema", json_schema: { name: "reply", ...(fireworks ? {} : { strict: true }), schema } },
          }),
          signal: AbortSignal.timeout(240_000),
        });
      } catch {
        problem = `${name} could not be reached`;
        continue;
      }
      if (!res.ok) {
        problem = `${name} answered with error ${res.status}`;
        console.error(`${problem}: ${(await res.text()).slice(0, 300)}`);
        if (res.status === 429 || res.status >= 500) continue;
        break;
      }
      const body = (await res.json()) as any;
      const choice = body.choices?.[0];
      console.log(`model=${model} via ${name.toLowerCase()} input=${body.usage?.prompt_tokens} output=${body.usage?.completion_tokens}`);
      if (choice?.finish_reason !== "stop") {
        problem = `The model stopped early: ${choice?.finish_reason}`;
        continue;
      }
      try {
        return JSON.parse(String(choice.message?.content).replace(/^\s*```(?:json)?|```\s*$/g, "")) as T;
      } catch {
        problem = "The model did not return usable JSON";
      }
    }
    throw new Error(problem);
  };
}

function apiModel({ model, gatewayUrl }: ModelOptions): Model {
  const client = gatewayUrl ? new Anthropic({ baseURL: gatewayUrl, apiKey: "added-by-gateway" }) : new Anthropic();
  return async <T>({ system, prompt, schema }: { system: string; prompt: string; schema: object }) => {
    const message = await client.beta.messages
      .stream({
        model,
        max_tokens: 32_000,
        // Haiku has no server-side fallback; the larger models retry a declined request on a backup model.
        ...(model.includes("haiku") ? {} : { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const }),
        output_config: { effort: "medium", format: { type: "json_schema", schema: schema as Record<string, unknown> } },
        system,
        messages: [{ role: "user", content: prompt }],
      })
      .finalMessage();
    if (message.stop_reason !== "end_turn") throw new Error(`The model stopped early: ${message.stop_reason}`);
    console.log(`model=${message.model} input=${message.usage.input_tokens} output=${message.usage.output_tokens}`);
    const switched = message.content.map((b) => b.type).lastIndexOf("fallback");
    const text = message.content
      .slice(switched + 1)
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("");
    return JSON.parse(text) as T;
  };
}

/** Local development without an API key: uses your signed-in Claude Code, with every tool off. */
function cliModel({ model }: ModelOptions): Model {
  return <T>({ system, prompt, schema }: { system: string; prompt: string; schema: object }) =>
    new Promise<T>((resolve, reject) => {
      const child = spawn(
        "claude",
        [
          "-p", "--output-format", "json", "--model", model,
          "--tools", "", "--strict-mcp-config", "--safe-mode", "--no-session-persistence",
          "--system-prompt", system, "--json-schema", JSON.stringify(schema),
        ],
        { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      );
      let out = "";
      let err = "";
      const timer = setTimeout(() => child.kill(), 300_000);
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        try {
          const result = JSON.parse(out);
          if (result.is_error || !result.structured_output) throw new Error(result.result || "no structured output");
          console.log(`model=${model} via claude-cli cost_usd=${result.total_cost_usd}`);
          resolve(result.structured_output as T);
        } catch (error) {
          reject(new Error(`claude CLI failed (${code}): ${err.trim() || (error as Error).message}`));
        }
      });
      child.stdin.end(prompt);
    });
}
