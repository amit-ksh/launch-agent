// The numbers behind the plan's targets. Run: pnpm stats
import path from "node:path";
import { loadConfig } from "./config.ts";
import { Db } from "./db.ts";

const DAY = 86_400_000;
const ACTIVE = "status IN ('active','trialing','past_due')";

export function stats(db: Db, at = Date.now()) {
  const count = (sql: string, ...args: (string | number)[]) => db.get<{ n: number }>(sql, ...args)!.n;
  const weekAgo = new Date(at - 7 * DAY).toISOString().slice(0, 10);
  const twoWeeksAgo = new Date(at - 14 * DAY).toISOString();
  // Subscribers who started two weeks or more ago: are they still paying and still using it?
  const established = `SELECT DISTINCT f.user_id FROM first_paid f JOIN subscriptions s ON s.user_id = f.user_id WHERE f.at <= ?`;
  return {
    accounts: count("SELECT COUNT(*) AS n FROM users"),
    triedIt: count("SELECT COUNT(DISTINCT user_id) AS n FROM runs"),
    paying: count(`SELECT COUNT(*) AS n FROM (SELECT user_id FROM subscriptions WHERE ${ACTIVE} UNION SELECT user_id FROM purchases)`),
    subscribers: count(`SELECT COUNT(DISTINCT user_id) AS n FROM subscriptions WHERE ${ACTIVE}`),
    usedThisWeek: count("SELECT COUNT(DISTINCT user_id) AS n FROM activity WHERE day >= ?", weekAgo),
    subscribedTwoWeeksAgo: count(`SELECT COUNT(*) AS n FROM (${established})`, twoWeeksAgo),
    ofThoseStillActive: count(
      `SELECT COUNT(*) AS n FROM (${established}) e WHERE EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = e.user_id AND s.${ACTIVE}) AND EXISTS (SELECT 1 FROM activity a WHERE a.user_id = e.user_id AND a.day >= ?)`,
      twoWeeksAgo, weekAgo,
    ),
    usage: Object.fromEntries(db.all<{ kind: string; n: number }>("SELECT kind, SUM(n) AS n FROM usage GROUP BY kind ORDER BY kind").map((r) => [r.kind, r.n])),
  };
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const config = loadConfig();
  const db = new Db(config.dataDir, config.secret);
  const s = stats(db);
  console.log(`Accounts: ${s.accounts} | ran an analysis: ${s.triedIt} (week 4 target: 30) | used this week: ${s.usedThisWeek}`);
  console.log(`Paying: ${s.paying} (week 4 target: 3) | subscribers: ${s.subscribers} (week 8 target: 20)`);
  console.log(`Subscribed 2+ weeks ago: ${s.subscribedTwoWeeksAgo} | still active: ${s.ofThoseStillActive} (target: half)`);
  console.log(`Used so far: ${Object.entries(s.usage).map(([kind, n]) => `${kind} ${n}`).join(", ") || "nothing"}`);
  db.close();
}
