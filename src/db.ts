import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass TEXT, workos_id TEXT UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, run_id TEXT, channel TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, status TEXT NOT NULL, scheduled_at INTEGER, published_at INTEGER, external_id TEXT, url TEXT, error TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, post_id TEXT, source TEXT NOT NULL, external_id TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, category TEXT, reply TEXT, reply_status TEXT NOT NULL DEFAULT 'open', idea_id TEXT, created_at TEXT NOT NULL, UNIQUE(user_id, source, external_id));
CREATE TABLE IF NOT EXISTS ideas (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, detail TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS links (code TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, url TEXT NOT NULL, label TEXT NOT NULL, signups INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS clicks (code TEXT NOT NULL REFERENCES links(code) ON DELETE CASCADE, at INTEGER NOT NULL, referrer TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS videos (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, run_id TEXT NOT NULL, format TEXT NOT NULL, status TEXT NOT NULL, step TEXT NOT NULL, error TEXT, seconds REAL, voice INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS video_posts (video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, provider TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS post_ideas (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS slideshows (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, data TEXT NOT NULL, status TEXT NOT NULL, step TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS slideshow_posts (slideshow_id TEXT NOT NULL REFERENCES slideshows(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, provider TEXT NOT NULL, external_id TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS week_items (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', ref_id TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS results (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, ref TEXT NOT NULL, views INTEGER, likes INTEGER, comments INTEGER, shares INTEGER, typed INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL DEFAULT '', url TEXT, at TEXT NOT NULL, PRIMARY KEY (user_id, ref));
CREATE TABLE IF NOT EXISTS activity (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, PRIMARY KEY (user_id, day));
CREATE TABLE IF NOT EXISTS first_paid (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS connections (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, provider TEXT NOT NULL, label TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (user_id, provider));
CREATE TABLE IF NOT EXISTS subscriptions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, plan TEXT NOT NULL, status TEXT NOT NULL, customer_id TEXT NOT NULL, period_end TEXT, occurred_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS purchases (transaction_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, repo TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS usage (user_id TEXT NOT NULL, period TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (user_id, period, kind));
CREATE INDEX IF NOT EXISTS runs_user ON runs(user_id, created_at);
CREATE INDEX IF NOT EXISTS posts_due ON posts(status, scheduled_at);
CREATE INDEX IF NOT EXISTS clicks_code ON clicks(code, at);
`;

/** Columns added after a table was first made. Existing databases get them on start. */
const ADDED: [string, string, string][] = [
  ["video_posts", "external_id", "TEXT"],
  ["slideshows", "publish_at", "INTEGER"],
  ["slideshows", "publish_to", "TEXT"],
  ["slideshows", "publish_error", "TEXT"],
  ["sessions", "sso", "TEXT"],
];

type Value = string | number | null;

export class Db {
  readonly dir: string;
  #db: DatabaseSync;
  #key: Buffer;

  constructor(dir: string, secret?: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.#db = new DatabaseSync(path.join(dir, "app.db"));
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.#db.exec(SCHEMA);
    for (const [table, column, type] of ADDED) {
      const has = this.#db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
      if (!has) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
    if (!secret) {
      const file = path.join(dir, "secret.key");
      if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
      secret = readFileSync(file, "utf8").trim();
    }
    this.#key = createHash("sha256").update(secret).digest();
  }

  run(sql: string, ...args: Value[]): number {
    return Number(this.#db.prepare(sql).run(...args).changes);
  }
  get<T>(sql: string, ...args: Value[]): T | undefined {
    const row = this.#db.prepare(sql).get(...args);
    return row ? ({ ...row } as T) : undefined;
  }
  all<T>(sql: string, ...args: Value[]): T[] {
    return this.#db.prepare(sql).all(...args).map((row) => ({ ...row }) as T);
  }
  close(): void {
    this.#db.close();
  }

  /** AES-256-GCM, for access tokens at rest */
  seal(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
  }
  open<T>(sealed: string): T {
    const raw = Buffer.from(sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.#key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as T;
  }
}

export const now = () => new Date().toISOString();
