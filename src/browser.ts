// Screenshots with a real browser. The browser never touches the network itself:
// every request is served by safeFetch, only GET is allowed, and no form is submitted.
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { safeFetch } from "./net/guard.ts";
import type { Capture } from "./types.ts";

export async function launch(): Promise<Browser> {
  const options = { args: ["--host-resolver-rules=MAP * ~NOTFOUND"] };
  let last: unknown;
  for (const channel of [undefined, "chrome", "msedge"]) {
    try {
      return await chromium.launch({ ...options, channel });
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

async function guardNetwork(context: BrowserContext) {
  let requests = 0;
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "GET" || ++requests > 150) return route.abort();
    try {
      const res = await safeFetch(request.url(), { timeoutMs: 10_000 });
      await route.fulfill({ status: res.status, headers: res.headers, body: res.body });
    } catch {
      await route.abort();
    }
  });
  await context.routeWebSocket("**/*", (socket) => socket.close());
}

export async function capture(url: string): Promise<Capture> {
  const browser = await launch();
  try {
    const shoot = async (width: number, height: number, isMobile: boolean) => {
      const context = await browser.newContext({ viewport: { width, height }, isMobile, deviceScaleFactor: isMobile ? 2 : 1, serviceWorkers: "block" });
      await guardNetwork(context);
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "load", timeout: 30_000 });
      await page.waitForTimeout(1500);
      const image = await page.screenshot({ type: "png" });
      const info = await page.evaluate(
        `({ text: document.body.innerText.slice(0, 12000), width: document.documentElement.scrollWidth })`,
      );
      await context.close();
      return { image, ...(info as { text: string; width: number }) };
    };
    const desktop = await shoot(1280, 800, false);
    const phone = await shoot(390, 844, true);
    return { text: desktop.text, phoneOverflow: phone.width > 400, desktop: desktop.image, phone: phone.image };
  } finally {
    await browser.close();
  }
}
