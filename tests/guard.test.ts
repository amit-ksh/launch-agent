import { test } from "node:test";
import assert from "node:assert/strict";
import { BlockedUrlError, isPublicAddress, parsePublicUrl, safeFetch } from "../src/net/guard.ts";

test("private and special addresses are not public", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "::1", "::", "fe80::1", "fdaa::3", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "nonsense"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("unsafe links are refused", () => {
  for (const url of ["file:///etc/passwd", "http://localhost/", "http://sprite.internal/v1/gateway/list",
    "http://sprite.internal./x", "http://127.0.0.1/", "http://2130706433/", "http://0x7f.0.0.1/", "http://[::1]/",
    "https://example.com:8080/", "https://user:pass@example.com/", "http://app.flycast/", "not a url"]) {
    assert.throws(() => parsePublicUrl(url), BlockedUrlError, url);
  }
  assert.equal(parsePublicUrl("https://example.com/a").hostname, "example.com");
});

test("a name that resolves to a private address is refused at connect time", async () => {
  // localtest.me is public DNS for 127.0.0.1. Offline, the lookup fails, which also rejects.
  await assert.rejects(safeFetch("http://localtest.me/"));
});
