// Every URL a user pastes goes through here. On a Sprite, an unguarded fetch could
// reach the connector gateway (sprite.internal), which needs no key.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import zlib from "node:zlib";

export class BlockedUrlError extends Error {}

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(address, prefix, "ipv4");

// Only global unicast IPv6 is allowed, minus the ranges that tunnel to IPv4 or are documentation.
const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new net.BlockList();
blockedV6.addSubnet("2001::", 32, "ipv6");
blockedV6.addSubnet("2001:db8::", 32, "ipv6");
blockedV6.addSubnet("2002::", 16, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) return globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
  return false;
}

export function parsePublicUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new BlockedUrlError("That is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new BlockedUrlError("Only http and https links work");
  if (url.username || url.password) throw new BlockedUrlError("Links with a username or password are not allowed");
  if (url.port && url.port !== "80" && url.port !== "443") throw new BlockedUrlError("Only ports 80 and 443 are allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new BlockedUrlError("That address is private");
  } else if (!host.includes(".") || /\.(internal|local|localhost|lan|home|arpa|flycast)$/.test(host)) {
    throw new BlockedUrlError("That host is not public");
  }
  return url;
}

// Checked at connect time, so a name cannot resolve to one address for the check and another for the request.
const publicLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const list = addresses as dns.LookupAddress[];
    if (!list.length || list.some((entry) => !isPublicAddress(entry.address))) {
      return callback(new BlockedUrlError("That host resolves to a private address"), "", 4);
    }
    if ((options as { all?: boolean }).all) return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

export interface SafeResponse {
  url: string;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export async function safeFetch(
  input: string,
  { maxBytes = 3_000_000, timeoutMs = 15_000 } = {},
): Promise<SafeResponse> {
  let url = parsePublicUrl(input);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await request(url, maxBytes, timeoutMs);
    const location = response.headers.location;
    if (response.status < 300 || response.status >= 400 || !location) return response;
    url = parsePublicUrl(new URL(location, url).href);
  }
  throw new BlockedUrlError("Too many redirects");
}

function request(url: URL, maxBytes: number, timeoutMs: number): Promise<SafeResponse> {
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.get(
      url,
      {
        lookup: publicLookup,
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "user-agent": "LaunchAgent/0.1", accept: "*/*", "accept-encoding": "gzip, br" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) req.destroy(new Error("The response is too large"));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            const headers: Record<string, string> = {};
            for (const [key, value] of Object.entries(res.headers)) {
              if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
            }
            let body: Buffer = Buffer.concat(chunks);
            const encoding = headers["content-encoding"];
            const limit = { maxOutputLength: maxBytes * 4 };
            if (encoding === "gzip") body = zlib.gunzipSync(body, limit);
            else if (encoding === "br") body = zlib.brotliDecompressSync(body, limit);
            delete headers["content-encoding"];
            delete headers["content-length"];
            delete headers["transfer-encoding"];
            resolve({ url: url.href, status: res.statusCode ?? 0, headers, body });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
  });
}
