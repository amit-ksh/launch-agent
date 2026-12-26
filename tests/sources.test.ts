import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchRepo, parseRepo, selectFiles } from "../src/sources/github.ts";
import { extractPage } from "../src/sources/page.ts";
import { checkPage } from "../src/review.ts";

test("repo input is parsed strictly", () => {
  for (const input of ["a/b", "https://github.com/a/b", "github.com/a/b.git", "https://www.github.com/a/b/"]) {
    assert.deepEqual(parseRepo(input), { owner: "a", repo: "b" }, input);
  }
  for (const input of ["a", "a/..", "a/b/c", "https://evil.com/a/b", "a/b?x=1"]) assert.throws(() => parseRepo(input), input);
});

test("file selection puts the README first and skips secrets and builds", () => {
  const tree = ["src/util.ts", ".env", "config/secrets.json", "dist/app.js", "pnpm-lock.yaml", "README.md", "package.json", "logo.png"]
    .map((path) => ({ path, type: "blob", size: 10 }));
  assert.deepEqual(selectFiles(tree), ["README.md", "package.json", "src/util.ts"]);
});

test("a private repo is refused even when the connector can see it", async () => {
  const fetchImpl = (async () => Response.json({ private: true })) as typeof fetch;
  await assert.rejects(fetchRepo("me/secret", { apiBase: "http://gateway", fetchImpl }), /private/);
});

test("page text and checks", () => {
  const page = extractPage(
    `<html><head><title>Tom &amp; Co</title><script>var h1 = "<h1>no</h1>"</script></head><body><img src=a><img src=b alt=""><button>Start free</button></body></html>`,
    "https://example.com/",
  );
  assert.equal(page.title, "Tom & Co");
  assert.equal(page.imagesMissingAlt, 1);
  assert.deepEqual(page.actions, ["Start free"]);
  assert.deepEqual(page.headings, []);
  const titles = checkPage(page, true).map((issue) => issue.title).join("; ");
  assert.match(titles, /description/);
  assert.match(titles, /main heading/);
  assert.match(titles, /sideways/);
});
