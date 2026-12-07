import type { Locator, Page } from "playwright";
import { call } from "../browser/call.ts";
import { focusKeySequence } from "../instruments/keyboard.ts";
import { TEST_VALUES } from "../session/safety.ts";
import { Slots } from "./atonce.ts";
import { fittingTestValue, readConstraints } from "./fitting-value.ts";
import { openedContentAtZoom } from "./fast-resize-probes.ts";

const NEXT = /^(?:volgende(?: stap)?|ga verder|verder|next(?: step)?|continue|suivant|continuer|weiter|(?:controleer|bekijk) (?:uw|je|de) (?:aanvraag|gegevens|antwoorden)|review (?:your|the) (?:application|details|answers))(?:\s*[:›»→>])?$/i;
const clipboard = new Slots(1);
const FIELD_TYPES: Record<string, string> = { date: "date", email: "email", number: "number", tel: "phone", url: "url" };

/** Record editable fields' response to typing and Tab without trying the submit control. */
export async function preSubmissionFields(page: Page, form?: Locator) {
  const fields = (form ?? page.locator("form")).locator("input:is([type=text],[type=search],[type=email],[type=url],[type=tel],[type=date],[type=number],:not([type])):visible:enabled:not([readonly]),textarea:visible:enabled:not([readonly])");
  const targets = await fields.evaluateAll((elements) => elements.flatMap((element, index) => {
    const field = element as HTMLInputElement | HTMLTextAreaElement;
    if (field.form?.querySelector("input[type=password]")) return [];
    const limit = field instanceof HTMLInputElement ? field.getAttribute("max") : null;
    const entered = field.type === "number" && limit?.trim() && Math.abs(Number(limit)) < 1e12 ? String(Number(limit) + 1)
      : field.type === "url" ? "geen adres" : field.type === "email" ? "geen-emailadres"
        : field.type === "date" ? "2026-11-03" : field.type === "tel" ? "0612345678"
          : field.type === "number" ? "2" : field.required && field.value ? "" : "loep testinvoer";
    const constrained = field.matches("[type=search],[type=email],[type=url],[type=number][max],[pattern],[required],textarea");
    return [{ index, entered, constrained }];
  }).sort((a, b) => Number(b.constrained) - Number(a.constrained)).slice(0, 8));
  const read = (element: Element) => {
    const field = element as HTMLInputElement | HTMLTextAreaElement;
    const labels = [...(field.labels ?? [])].map((label) => label.innerText.trim());
    const describe = (ids: string | null) => (ids ?? "").split(/\s+/).flatMap((id) => document.getElementById(id)?.innerText.trim() || []).join(" ");
    const style = getComputedStyle(field);
    return { id: field.id || null, name: field.name, type: field.type, label: field.getAttribute("aria-label") || labels.join(" ") || field.placeholder,
      required: field.required, value: field.value, valid: field.validity.valid, browserValidationText: field.validationMessage,
      ariaInvalid: field.getAttribute("aria-invalid"), description: describe(field.getAttribute("aria-describedby")), error: describe(field.getAttribute("aria-errormessage")),
      decoration: { border: style.borderColor, background: style.backgroundColor, outline: style.outlineColor, shadow: style.boxShadow } };
  };
  const trials = [];
  for (const { index, entered } of targets) {
    const field = fields.nth(index);
    const before = await field.evaluate(read, undefined, { timeout: 850 }).catch(() => null);
    if (!before) continue;
    const url = page.url();
    const documentStart = await page.evaluate(() => performance.timeOrigin);
    const windowsBefore = page.context().pages().length;
    const beforeText = new Set(await call<string[]>(page, "textChunks"));
    const beforeLive = new Set(await call<string[]>(page, "liveRegionTexts"));
    if (!await field.fill(entered, { timeout: 850 }).then(() => true, () => false)) continue;
    let after;
    try {
      if (page.url() === url) await page.keyboard.press("Tab");
      await page.waitForTimeout(140);
      if (page.url() === url && documentStart === await page.evaluate(() => performance.timeOrigin)) {
        after = await field.evaluate(read, undefined, { timeout: 850 }).catch(() => null);
      }
      const { value: _value, ...initial } = before;
      const visibleMessages = after ? (await call<string[]>(page, "textChunks")).filter((text) => !beforeText.has(text)).slice(0, 10) : [];
      const liveMessages = after ? (await call<string[]>(page, "liveRegionTexts")).filter((text) => !beforeLive.has(text)).slice(0, 10) : [];
      const { path, tag, text } = after ? await call<{ path?: string[]; tag?: string; text?: string } | null>(page, "focusState") ?? {} : {};
      trials.push({ initial, entered, after, visibleMessages, liveMessages, addressChanged: page.url() !== url, sameDocument: !!after,
        windowsBefore, windowsAfter: page.context().pages().length, focusAfterTab: path ? { path, tag, text } : null });
    } finally {
      if (after) await field.fill(before.value, { timeout: 850 }).catch(() => undefined);
    }
    if (!after) break;
  }
  return trials;
}

function readFormStep(form: Locator) {
  return form.evaluate((element) => {
    const show = (node: Element) => node.getClientRects().length > 0 && node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const clean = (text: string | null | undefined) => (text ?? "").trim().replace(/\s+/g, " ");
    const rows = <T extends HTMLElement>(selector: string) => [...element.querySelectorAll<T>(selector)].filter(show);
    const pictures = rows("img,svg,canvas,object,embed,[role=img]");
    const backgrounds = [element, ...element.querySelectorAll("*")].filter(show).slice(0, 300);
    return {
      heading: rows("h1,h2,h3,h4,legend,[role=heading]").slice(0, 6).map((node) => clean(node.innerText)),
      text: clean((element as HTMLElement).innerText).slice(0, 1_700),
      language: element.closest("[lang]")?.getAttribute("lang") ?? null,
      order: rows("h1,h2,h3,h4,legend,label,input:not([type=hidden]),select,textarea,button").slice(0, 32).map((node) => {
        const box = node.getBoundingClientRect();
        return { tag: node.localName, id: node.id || null, text: clean(node.innerText || node.getAttribute("aria-label")).slice(0, 120), lang: node.closest("[lang]")?.getAttribute("lang") ?? null,
          x: Math.round(box.left), y: Math.round(box.top), focused: node === document.activeElement };
      }),
      fields: rows<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input,select,textarea").slice(0, 25).map((field) => ({
        id: field.id || null, name: field.name || null, type: field.type, required: field.required, disabled: field.disabled,
        label: clean(field.getAttribute("aria-label") || [...(field.labels ?? [])].map((label) => label.innerText).join(" ")),
        autocomplete: field.getAttribute("autocomplete"), filled: field.value !== "", checked: field instanceof HTMLInputElement && /^(checkbox|radio)$/.test(field.type) ? field.checked : null,
      })),
      actions: rows<HTMLButtonElement | HTMLInputElement>("button,input[type=submit]").slice(0, 10).map((button) => ({
        label: clean(button.getAttribute("aria-label") || (button instanceof HTMLInputElement ? button.value : button.innerText)),
        type: button.type, disabled: button.disabled,
      })),
      images: pictures.slice(0, 20).map((image) => ({
        tag: image.localName, src: image.getAttribute("src") ?? image.getAttribute("data"),
        alternate: image.getAttribute("alt"), label: image.getAttribute("aria-label"),
      })),
      pictureCount: pictures.length,
      backgrounds: backgrounds.flatMap((node) => {
        const image = getComputedStyle(node).backgroundImage;
        return /\burl\(/.test(image) ? [{ tag: node.localName, id: node.id || null, image: image.slice(0, 350) }] : [];
      }).slice(0, 20),
      backgroundsMeasured: backgrounds.length,
    };
  });
}

async function fillPageStep(form: Locator): Promise<{ filled: number; leftEmpty: number }> {
  const fields = form.locator("input:visible:enabled:not([readonly]):not([type=hidden],[type=password],[type=submit],[type=reset],[type=button],[type=file],[type=radio],[type=checkbox],[type=range],[type=color]),textarea:visible:enabled:not([readonly])");
  let filled = 0;
  let leftEmpty = 0;
  const count = Math.min(await fields.count(), 12);
  for (let index = 0; index < count; index++) {
    const field = fields.nth(index);
    if (await field.inputValue({ timeout: 800 })) continue;
    const handle = await field.elementHandle({ timeout: 800 });
    const hint = (await field.getAttribute("autocomplete") ?? "").toLowerCase();
    const constraints = await readConstraints(handle);
    await handle.dispose();
    const kind = FIELD_TYPES[constraints?.type ?? ""] ?? (hint.includes("postal-code") ? "postcode" : hint.includes("name") ? "name" : "text");
    const value = constraints ? fittingTestValue(kind, TEST_VALUES, constraints) : TEST_VALUES[kind]!;
    if (await field.fill(value, { timeout: 850 }).then(() => true, () => false)) filled++;
    else leftEmpty++;
  }
  return { filled, leftEmpty };
}

/** Walk steps exposed by non-submitting controls, taking a fresh reading of filled, hidden and new fields. */
export async function clientFormJourneys(page: Page, checkInput = false) {
  const next = page.locator("button[type=button]:visible:enabled").filter({ hasText: NEXT });
  const candidates = page.locator("form").filter({ has: next });
  const results = [];
  const paths = await candidates.evaluateAll((nodes) => {
    const pathOf = (element: Element): string => {
      if (element.id) return "#" + CSS.escape(element.id);
      const { parentElement: parent, localName: tag } = element;
      if (!parent) return tag;
      return `${pathOf(parent)} > ${tag}:nth-of-type(${[...parent.children].filter((sibling) => sibling.localName === tag).indexOf(element) + 1})`;
    };
    return nodes.slice(0, 2).map(pathOf);
  });
  for (const path of paths) {
    const form = page.locator(path);
    const start = page.url();
    if (await form.locator("input[type=password]").count()) continue;
    const steps = [];
    for (let step = 0; step < 3; step++) {
      const button = form.locator("button[type=button]:visible:enabled").filter({ hasText: NEXT });
      if (await button.count() !== 1) break;
      const label = (await button.innerText()).trim().slice(0, 100);
      const entered = await fillPageStep(form);
      const before = await readFormStep(form);
      const loadedAt = await page.evaluate(() => performance.timeOrigin);
      await button.focus({ timeout: 850 });
      const focused = await button.evaluate((element) => element === document.activeElement);
      if (!focused) break;
      await page.keyboard.press("Enter");
      // The button may disappear before the next layout and script are observable together.
      await page.waitForTimeout(210);
      if (page.url() !== start || await page.evaluate(() => performance.timeOrigin) !== loadedAt) break;
      if (await form.count() !== 1) break;
      const after = await readFormStep(form);
      const state = ({ heading, text, fields, actions }: typeof before) => JSON.stringify([heading, text, fields, actions]);
      if (state(before) === state(after)) break;
      const accessibility = (await form.ariaSnapshot({ timeout: 700 }).catch(() => "")).slice(0, 3000);
      const focus = await focusKeySequence(page, "Tab", 5).catch(() => null);
      const zoom = await openedContentAtZoom(page, form).catch(() => null);
      const subsequentInput = checkInput && after.fields.length ? await preSubmissionFields(page, form).catch(() => []) : undefined;
      steps.push({ label, entered, activation: "Enter" as const, before, after, accessibility, focus, zoom, subsequentInput });
    }
    if (steps.length) results.push({ form: path, steps });
  }
  return results;
}

/** Record the last native POST of a multi-step form on the declared test origin. */
export async function testFinalFormSubmission(page: Page, allowedOrigin: string, journey: Awaited<ReturnType<typeof clientFormJourneys>>[number]) {
  if (new URL(page.url()).origin !== allowedOrigin) return null;
  const form = page.locator(journey.form);
  const submit = form.locator("button:visible:enabled[type=submit],button:visible:enabled:not([type]),input[type=submit]:visible:enabled");
  if (await submit.count() !== 1) return null;
  const plan = await submit.evaluate((element) => {
    if (!(element instanceof HTMLButtonElement || element instanceof HTMLInputElement) || !element.form) return null;
    const form = element.form;
    const method = element.hasAttribute("formmethod") ? element.formMethod : form.method;
    const target = element.hasAttribute("formtarget") ? element.formTarget : form.target;
    const address = URL.parse(element.hasAttribute("formaction") ? element.formAction : form.action, location.href);
    if (method !== "post" || target && target !== "_self" || !address || address.origin !== location.origin) return null;
    const label = element.getAttribute("aria-label") || (element instanceof HTMLButtonElement ? element.innerText.trim() : element.value);
    return { address: address.href, label };
  }, undefined, { timeout: 850 });
  if (!plan) return null;
  const entered = await fillPageStep(form);
  const input = await readFormStep(form);
  await submit.focus({ timeout: 850 });
  if (!await submit.evaluate((element) => element === document.activeElement)) return null;
  const documentBefore = await page.evaluate(() => performance.timeOrigin);
  const response = page.waitForResponse((response) => response.request().method() === "POST" && response.url() === plan.address, { timeout: 2_500 }).catch(() => null);
  const activated = await page.keyboard.press("Enter").then(() => true, () => false);
  const sent = await response;
  const redirectHeader = sent?.headers().location;
  const redirect = redirectHeader ? URL.parse(redirectHeader, plan.address) : null;
  if (redirect?.origin === allowedOrigin && redirect.href !== page.url()) await page.waitForURL(redirect.href, { waitUntil: "domcontentloaded", timeout: 1_500 }).catch(() => undefined);
  if (sent) await page.waitForLoadState("domcontentloaded", { timeout: 1_500 }).catch(() => undefined);
  const finalUrl = page.url();
  const onTestOrigin = new URL(finalUrl).origin === allowedOrigin;
  const main = page.locator("main:visible,[role=main]:visible").first();
  const content = !onTestOrigin || await main.count() ? main : page.locator("body");
  const finalText = onTestOrigin ? await content.innerText({ timeout: 500 }).then((text) => text.trim().replace(/\s+/gu, " ").slice(0, 620), () => null) : null;
  const navigated = onTestOrigin ? (await page.evaluate(() => performance.timeOrigin)) !== documentBefore : null;
  const finalContent = sent && onTestOrigin && navigated ? await readFormStep(content).catch(() => null) : null;
  const focus = finalContent ? await focusKeySequence(page, "Tab", 8).catch(() => null) : null;
  return { action: plan, before: input, entered, activated, activation: "Enter" as const, response: sent ? { status: sent.status(), url: sent.url() } : null,
    finalUrl, finalText, navigated, finalContent, focus };
}

/** Try trusted paste in initially empty fields of an authentication form. */
export async function passwordPasteTrials(page: Page) {
  const passwords = page.locator("input[type=password]:visible:enabled:not([readonly])");
  const identifier = page.locator("form").filter({ has: passwords }).locator(
    "input:is([autocomplete~=username],[name*=username i],[name*=gebruikersnaam i],[type=email]):visible:enabled:not([readonly])",
  );
  const fields = passwords.or(identifier);
  const count = Math.min(await fields.count(), 3);
  if (!count) return [];
  return clipboard.run(async () => {
    const origin = new URL(page.url()).origin;
    const value = "LoepPaste-8742";
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    const trials = [];
    try {
      for (let index = 0; index < count; index++) {
        const field = fields.nth(index);
        if (await field.inputValue({ timeout: 800 })) continue;
        await field.focus({ timeout: 900 });
        if (!await field.evaluate((element) => element === document.activeElement)) continue;
        const identity = await field.evaluate((element: HTMLInputElement) => ({ id: element.id, autocomplete: element.autocomplete,
          label: element.getAttribute("aria-label") || [...(element.labels ?? [])].map((label) => label.innerText.trim()).join(" ") }));
        await page.evaluate((text) => navigator.clipboard.writeText(text), value);
        const arrived = await field.evaluateHandle((element) => {
          const record = { event: null as Event | null };
          element.addEventListener("paste", (event) => { record.event = event; }, { once: true, capture: true });
          return record;
        });
        try {
          await page.keyboard.press("ControlOrMeta+V");
          await page.waitForTimeout(110);
          const observed = await arrived.evaluate(({ event }) => ({ trusted: event?.isTrusted ?? null, prevented: event?.defaultPrevented ?? null }));
          trials.push({ ...identity, ...observed, entered: await field.inputValue({ timeout: 800 }) === value });
        } finally {
          await arrived.dispose();
          await field.fill("").catch(() => undefined);
        }
      }
      return trials;
    } finally {
      await page.evaluate(() => navigator.clipboard.writeText("")).catch(() => undefined);
    }
  });
}
