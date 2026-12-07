import type { Page, Request, Response } from "playwright";
import { TEST_VALUES } from "../session/safety.ts";

const MAX_SECONDS = 20 * 60;

function countdown(page: Page) {
  return page.evaluate(() => {
    const region = document.querySelector("main,[role=main]") ?? document.body;
    const shown = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const form = [...region.querySelectorAll("form")].find(shown);
    if (!form) return null;
    const clean = (text: string | null) => (text ?? "").trim().replace(/\s+/g, " ");
    const timer = [...region.querySelectorAll<HTMLElement>("p,time,output,[role=timer],[aria-live],label")].filter(shown)
      .map((node) => clean(node.innerText)).find((text) => text.length <= 280 && /\b\d{1,2}:[0-5]\d\b/.test(text)
        && /\b(nog|resterend\w*|verloopt|minuten?|seconden?|remaining|expires?|minutes?|seconds?)\b/i.test(text));
    if (!timer) return null;
    const clock = /\b(\d{1,2}):([0-5]\d)\b/.exec(timer)!;
    const choices = [...document.querySelectorAll<HTMLElement>("button,a[href],input[type=button],[role=button]")].filter(shown)
      .map((node) => clean(node.getAttribute("aria-label") || (node instanceof HTMLInputElement ? node.value : node.innerText)))
      .filter((text) => /verleng|uitschakel|meer tijd|pauz|tijdslimiet|extend|more time|pause|timeout/i.test(text));
    return { timer, seconds: Number(clock[1]) * 60 + Number(clock[2]), formId: form.id || null, choices };
  });
}

/** Use the browser clock on a disposable page to observe what a visible form countdown does. */
export async function countdownTrial(page: Page) {
  const found = await countdown(page);
  if (!found || found.seconds < 2 || found.seconds > MAX_SECONDS) return null;
  const start = page.url();
  const baseline = Date.now();
  await page.clock.install({ time: baseline });
  await page.clock.pauseAt(baseline + 2_000);
  await page.reload({ waitUntil: "domcontentloaded", timeout: 8_000 });
  if (page.url() !== start) return null;
  const before = await countdown(page);
  if (!before || before.seconds < 2 || before.seconds > MAX_SECONDS) return null;
  const form = before.formId ? page.locator("form").and(page.locator(`[id=${JSON.stringify(before.formId)}]`)) : page.locator("main form:visible,[role=main] form:visible").first();
  const field = form.locator("textarea:visible:enabled:not([readonly]),input[type=text]:visible:enabled:not([readonly]),input:not([type]):visible:enabled:not([readonly])").first();
  if (await field.count() !== 1 || await field.inputValue({ timeout: 800 })) return null;
  await field.fill(TEST_VALUES.name!, { timeout: 1_000 });
  const identity = await field.evaluate((element: HTMLInputElement | HTMLTextAreaElement) => ({ id: element.id, name: element.name, label: [...(element.labels ?? [])].map((label) => label.innerText).join(" ") }));
  let browserError: string | null = null;
  const deadlineMs = (before.seconds + 2) * 1_000;
  let elapsedMs = 0;
  const checkpoints: { elapsedSeconds: number; reading: Awaited<ReturnType<typeof countdown>> }[] = [];
  const navigationRequests: string[] = [];
  const navigationResponses: { url: string; status: number }[] = [];
  const watchNavigation = (request: Request) => {
    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame() || navigationRequests.length >= 5) return;
    const url = new URL(request.url());
    navigationRequests.push(`${url.origin}${url.pathname}`);
  };
  const watchResponse = (response: Response) => {
    const request = response.request();
    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame() || navigationResponses.length >= 5) return;
    const url = new URL(response.url());
    navigationResponses.push({ url: `${url.origin}${url.pathname}`, status: response.status() });
  };
  page.on("request", watchNavigation);
  page.on("response", watchResponse);
  try {
    try {
      for (const seconds of [...new Set([Math.max(1, before.seconds - 20), before.seconds - 1])]) {
        if (page.url() !== start || navigationRequests.length) break;
        const target = seconds * 1_000;
        await page.clock.runFor(target - elapsedMs);
        elapsedMs = target;
        if (page.url() === start && !navigationRequests.length) checkpoints.push({ elapsedSeconds: seconds, reading: await countdown(page).catch(() => null) });
      }
      while (elapsedMs < deadlineMs && page.url() === start && !navigationRequests.length) {
        const request = page.waitForRequest((request) => request.isNavigationRequest() && request.frame() === page.mainFrame(), { timeout: 120 }).catch(() => null);
        await page.clock.runFor(1_000);
        elapsedMs += 1_000;
        await request;
      }
    } catch (error) {
      browserError = String(error).split("\n")[0]!.slice(0, 170);
    }
    if (page.url() === start && (navigationRequests.length || !await countdown(page).catch(() => null))) {
      await page.waitForURL((url) => url.href !== start, { waitUntil: "domcontentloaded", timeout: 4_000 }).catch(() => undefined);
    }
  } finally {
    page.off("request", watchNavigation);
    page.off("response", watchResponse);
  }
  await page.waitForLoadState("domcontentloaded", { timeout: 2_000 }).catch(() => undefined);
  const destination = page.url();
  const sameAddress = destination === start;
  const after = sameAddress ? await countdown(page).catch(() => null) : null;
  const stillFilled = sameAddress && await field.count() ? await field.inputValue({ timeout: 800 }).then((value) => value === TEST_VALUES.name, () => null) : null;
  const destinationUrl = new URL(destination);
  const destinationReached = navigationResponses.some(({ status, url }) => url === `${destinationUrl.origin}${destinationUrl.pathname}` && status >= 200 && status < 300);
  let retainedAfterReopen = null;
  if (!sameAddress && destinationReached && destinationUrl.origin === new URL(start).origin) {
    const reopened = await page.goto(start, { waitUntil: "domcontentloaded", timeout: 5_000 }).then((response) => response?.ok() ?? false, () => false);
    if (reopened && page.url() === start && await field.count() === 1) retainedAfterReopen = await field.inputValue({ timeout: 800 })
      .then((value) => ({ empty: !value, retained: value === TEST_VALUES.name }), () => null);
  }
  return { before, field: identity, checkpoints, syntheticElapsedSeconds: elapsedMs / 1_000, sameAddress, destination, navigationRequests, navigationResponses,
    stillFilled, after, retainedAfterReopen, browserError };
}
