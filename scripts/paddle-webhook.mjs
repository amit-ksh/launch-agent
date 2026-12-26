// Point Paddle's payment notices at the app. Prints ONLY the signing secret on stdout.
//   node --env-file=.env scripts/paddle-webhook.mjs https://host/webhooks/paddle [--delete]
const [destination, flag] = process.argv.slice(2);
const key = process.env.PADDLE_API_KEY;
if (!key || !/^https:\/\/[^/]+\/webhooks\/paddle$/.test(destination ?? "")) {
  console.error("Needs PADDLE_API_KEY and an https://.../webhooks/paddle address");
  process.exit(1);
}
const base = process.env.PADDLE_ENV === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";

async function paddle(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const json = await res.json();
  if (!res.ok) {
    console.error(`Paddle ${method} ${path} -> ${res.status}: ${json.error?.detail ?? json.error?.code}`);
    process.exit(1);
  }
  return json.data;
}

const existing = (await paddle("GET", "/notification-settings?per_page=50")).find((s) => s.destination === destination);
if (flag === "--delete") {
  if (existing) await paddle("DELETE", `/notification-settings/${existing.id}`);
  console.error(existing ? "Removed the destination" : "There was no destination to remove");
} else {
  const setting = existing ?? (await paddle("POST", "/notification-settings", {
    description: "Launch agent",
    destination,
    type: "url",
    subscribed_events: ["subscription.created", "subscription.activated", "subscription.updated", "subscription.canceled", "subscription.past_due", "subscription.paused", "subscription.resumed", "transaction.completed"],
  }));
  console.error(existing ? "Using the existing destination" : "Created the destination");
  process.stdout.write(setting.endpoint_secret_key);
}
