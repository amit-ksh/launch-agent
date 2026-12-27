import { createApp } from "./app.ts";
import { capture } from "./browser.ts";
import { loadConfig } from "./config.ts";
import { createModel } from "./model.ts";
import { fetchCommits, fetchRepo } from "./sources/github.ts";
import { fetchPage } from "./sources/page.ts";

const config = loadConfig();
const local = ["127.0.0.1", "localhost"].includes(config.host);

if (!local && !process.env.PUBLIC_URL) {
  console.error("Set PUBLIC_URL (the https address people use) before listening beyond this machine.");
  process.exit(1);
}
if (!local && !config.inviteCode && !config.workos) {
  console.warn("Anyone can sign up. Set INVITE_CODE to limit who can spend your model budget.");
}

const model = (name: string) => createModel({ provider: config.model.provider, model: name, gatewayUrl: config.model.gatewayUrl, nebius: config.nebius, fireworks: config.fireworks });
const app = createApp(config, {
  fetchRepo: (repo) => fetchRepo(repo, config.github),
  fetchCommits: (repo) => fetchCommits(repo, config.github),
  fetchPage,
  capture: config.screenshots ? capture : undefined,
  model: model(config.model.main),
  fastModel: model(config.model.fast),
});

// Approved posts go out on time. On a Sprite, add an automation that wakes it, or it sleeps through.
setInterval(() => app.publishDue().catch((error) => console.error(error)), 30_000);

app.server.listen(config.port, config.host, () => console.log(`Launch agent on ${config.publicUrl}`));
