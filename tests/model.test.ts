// The API route the Sprite uses, against a stand-in for the connector gateway.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createModel } from "../src/model.ts";
import { loadConfig } from "../src/config.ts";
import { deepgramSpeaker } from "../src/video.ts";

const seen: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];

function reply(res: http.ServerResponse, model: string, text: string, stopReason: string) {
  const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  event("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  // Split in two, so the client has to join the stream itself.
  event("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(0, 5) } });
  event("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(5) } });
  event("content_block_stop", { index: 0 });
  event("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } });
  event("message_stop", {});
  res.end();
}

test("requests through a gateway have the right shape and the reply is parsed", async () => {
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    seen.push({ url: req.url!, headers: req.headers, body });
    reply(res, body.model, '{"ok":true}', body.messages[0].content === "refuse" ? "refusal" : "end_turn");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const gatewayUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/gateway/anthropic/abc`;
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
  try {
    const main = createModel({ provider: "api", model: "claude-sonnet-5-6", gatewayUrl });
    assert.deepEqual(await main({ system: "s", prompt: "p", schema }), { ok: true });
    const [first] = seen;
    assert.match(first.url, /^\/v1\/gateway\/anthropic\/abc\/v1\/messages/, "the gateway path is kept");
    assert.equal(first.body.model, "claude-sonnet-5-6");
    assert.equal(first.body.fallbacks, "default");
    assert.match(String(first.headers["anthropic-beta"]), /server-side-fallback-2026-07-01/);
    assert.equal(first.body.output_config.format.type, "json_schema");
    assert.equal(first.body.stream, true);

    const fast = createModel({ provider: "api", model: "claude-haiku-5-5", gatewayUrl });
    await fast({ system: "s", prompt: "p", schema });
    assert.equal(seen[1].body.fallbacks, undefined);
    assert.doesNotMatch(String(seen[1].headers["anthropic-beta"] ?? ""), /fallback/);

    await assert.rejects(main({ system: "s", prompt: "refuse", schema }), /refusal/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("Nebius gets the JSON schema, retries a busy server and returns the parsed reply", async () => {
  const seen: any[] = [];
  const fetchImpl = (async (url: any, init: any) => {
    seen.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.authorization });
    if (seen.length === 1) return new Response("busy", { status: 429 });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: '```json\n{"ok":true}\n```' } }] });
  }) as typeof fetch;
  const model = createModel({ provider: "nebius", model: "zai-org/GLM-5.4", nebius: { apiKey: "nk", baseUrl: "https://api.tokenfactory.nebius.com/v1" }, fetchImpl });
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
  assert.deepEqual(await model({ system: "s", prompt: "p", schema }), { ok: true });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].url, "https://api.tokenfactory.nebius.com/v1/chat/completions");
  assert.equal(seen[1].auth, "Bearer nk");
  assert.deepEqual(seen[1].body.response_format.json_schema.schema, schema);
});

test("Fireworks is used when its key is set, and is asked for JSON in words too", async () => {
  const config = loadConfig({ FIREWORKS_API_KEY: "fk", NEBIUS_API_KEY: "nk" });
  assert.equal(config.model.provider, "fireworks");
  assert.equal(config.model.main, "accounts/fireworks/models/glm-5p4");
  let sent: any;
  const fetchImpl = (async (url: any, init: any) => {
    sent = { url: String(url), body: JSON.parse(init.body), auth: init.headers.authorization };
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }] });
  }) as typeof fetch;
  const model = createModel({ provider: "fireworks", model: config.model.main, fireworks: config.fireworks, fetchImpl });
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
  assert.deepEqual(await model({ system: "s", prompt: "p", schema }), { ok: true });
  assert.equal(sent.url, "https://api.fireworks.ai/inference/v1/chat/completions");
  assert.equal(sent.auth, "Bearer fk");
  assert.match(sent.body.messages[0].content, /JSON/);
  assert.deepEqual(sent.body.response_format.json_schema, { name: "reply", schema });
});

test("the Deepgram request has no sample rate, which the service rejects for MP3", async () => {
  let asked = "";
  const fetchImpl = (async (url: any) => {
    asked = String(url);
    return new Response(new Uint8Array([1, 2, 3]));
  }) as typeof fetch;
  await deepgramSpeaker({ url: "https://api.deepgram.com", key: "k" }, fetchImpl)("Hello");
  assert.equal(asked, "https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3");
});
