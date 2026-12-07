import type { Locator, Page } from "playwright";
import { blend, contrastRatio, type Rgb } from "./contrast.ts";

const boundarySearchFields = "input[type=search],input[role=searchbox],form[role=search] input:not([type=hidden])";

/** Match the visible framing of a form to its semantic headings, fields and groups. */
export function formStructure(page: Page) {
  return page.evaluate(() => {
    const visible = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const text = (el: Element | null | undefined, limit = 170) => (el?.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, limit);
    const heading = "h1,h2,h3,h4,h5,h6,[role=heading]";
    const readHeading = (el: Element) => ({
      tag: el.localName, id: el.id || null, role: el.getAttribute("role"), level: el.getAttribute("aria-level"), text: text(el),
      size: getComputedStyle(el).fontSize, weight: getComputedStyle(el).fontWeight, link: el.getAttribute("href"),
    });
    const scope = document.querySelector("main,[role=main]") ?? document.body;
    const headingLinks = [...document.querySelectorAll("header a[href],nav a[href],h1 a[href],h2 a[href]")].filter(visible)
      .filter((el) => /brand|title|naam|titel/i.test(el.className.toString()) || Number.parseFloat(getComputedStyle(el).fontSize) >= Number.parseFloat(getComputedStyle(document.body).fontSize) * 1.2)
      .slice(0, 7).map(readHeading);
    return [...document.forms].filter(visible).slice(0, 4).map((form) => {
      const groups = [...form.querySelectorAll("fieldset,[role=group],[role=radiogroup]")];
      const inputs = [...form.elements].filter((el): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
        visible(el) && el.matches("input:not([type=hidden],[type=submit]),select,textarea"));
      return {
        id: form.id || null, action: form.getAttribute("action"), method: form.method, labelledBy: form.getAttribute("aria-labelledby"),
        actions: [...form.elements].filter((el): el is HTMLButtonElement | HTMLInputElement =>
          visible(el) && el.matches("button,input[type=submit],input[type=image]")).slice(0, 12).map((el) => ({
          type: el.type, name: el.getAttribute("aria-label") || (el instanceof HTMLInputElement ? el.value || el.alt : el.innerText).trim(), disabled: el.disabled,
        })),
        preceding: readHeading(form.previousElementSibling ?? form.parentElement ?? scope),
        headings: [...scope.querySelectorAll(heading)].filter(visible).slice(0, 12).map(readHeading),
        headingLinks,
        controls: inputs.slice(0, 16).map((el) => {
          const group = el.closest("fieldset,[role=group],[role=radiogroup]");
          const labelElements = [...(el.labels ?? [])];
          const labels = labelElements.map((label) => text(label));
          const labelPaint = labelElements.filter(visible).map((label) => ({
            text: label.innerText.trim(), color: getComputedStyle(label).color,
            before: getComputedStyle(label, "::before").content, after: getComputedStyle(label, "::after").content,
          }));
          const region = el.closest("tr,.form-group,.row") ?? el.parentElement;
          return {
            id: el.id || null, tag: el.localName, type: el.getAttribute("type"), labels, labelPaint,
            required: el.required || el.getAttribute("aria-required") === "true", name: el.getAttribute("aria-label"),
            labelledby: el.getAttribute("aria-labelledby"), describedby: el.getAttribute("aria-describedby"),
            group: group ? { tag: group.localName, id: group.id || null, index: groups.indexOf(group), role: group.getAttribute("role"),
              legend: text(group.querySelector("legend")), label: group.getAttribute("aria-label"), labelledby: group.getAttribute("aria-labelledby") } : null,
            nearby: text(region, 360), nearbyMarkup: inputs.length < 20 && region !== form ? region?.outerHTML.slice(0, 450) : undefined,
          };
        }),
      };
    });
  });
}

function composite(value: string, background: Rgb): Rgb | null {
  const parsed = value.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
  if (!parsed) return null;
  const [, r, g, b, alpha] = parsed;
  return blend([Number(r), Number(g), Number(b)], alpha === undefined ? 1 : Number(alpha), background);
}

/** CSS colour readings for ordinary field boundaries in each browser colour preference. */
export async function formBoundaries(page: Page) {
  const search = page.locator(boundarySearchFields);
  const fields = page.locator("input:not([type=hidden],[type=submit],[type=button],[type=image],[type=reset]),textarea,select");
  if (!await fields.filter({ visible: true }).count()) return [];
  const rows = [];
  const read = async (target: Locator) => {
    const controls = await target.evaluateAll((elements) => (elements as (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[])
      .filter((el) => !el.disabled && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().width > 3).slice(0, 30).flatMap((el) => {
        const checkbox = el instanceof HTMLInputElement && el.type === "checkbox" ? el : null;
        const checked = checkbox?.checked ?? null;
        if (checkbox) checkbox.checked = false;
        try {
          const style = getComputedStyle(el);
          const layers = [];
          for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
            const background = getComputedStyle(ancestor);
            if (background.backgroundImage !== "none" || Number(background.opacity) !== 1) return [];
            layers.unshift(background.backgroundColor);
          }
          const root = el.closest("header,nav,aside,main,[role=banner],[role=complementary]");
          return [{
            id: el.id, tag: el.localName, type: el.getAttribute("type"), label: [...(el.labels ?? [])].map((label) => label.innerText).join(" "),
            name: el.getAttribute("aria-label") || el.getAttribute("placeholder"), region: root?.localName, regionClasses: root?.getAttribute("class"),
            checked: checkbox ? false : null, appearance: style.appearance, border: style.borderTopColor, borderWidth: style.borderTopWidth,
            fill: style.backgroundColor, layers, backgroundImage: style.backgroundImage, form: el.form?.id, hovered: el.matches(":hover"),
          }];
        } finally {
          if (checkbox && checked !== null) checkbox.checked = checked;
        }
      }));
    return controls.flatMap(({ layers, fill, border, ...control }) => {
      const outside = layers.reduce<Rgb | null>((previous, value) => previous ? composite(value, previous) : null, [255, 255, 255]);
      const inside = outside && composite(fill, outside);
      const edge = outside && composite(border, inside ?? outside);
      if (!outside || !inside || !edge || parseFloat(control.borderWidth) <= 0) return [];
      return [{ ...control, outside, inside, edge, borderRatio: contrastRatio(edge, outside), fillRatio: contrastRatio(inside, outside) }];
    });
  };
  try {
    const scroll = await page.evaluate(() => [scrollX, scrollY] as const);
    const searchCount = Math.min(4, await search.count());
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
      const examples = (await read(fields)).filter(({ borderRatio, fillRatio }) => borderRatio < 3 && fillRatio < 3);
      if (examples.length) rows.push({ scheme, examples });
      if (scheme !== "light") continue;
      const hovered = [];
      for (let index = 0; index < searchCount; index++) {
        const field = search.nth(index);
        if (!await field.isVisible() || !await field.hover({ timeout: 500 }).then(() => true, () => false)) continue;
        hovered.push(...(await read(field)).filter(({ hovered, borderRatio, fillRatio }) => hovered && borderRatio < 3 && fillRatio < 3));
      }
      if (hovered.length) rows.push({ scheme, state: "hover", examples: hovered });
      if (searchCount) {
        await page.mouse.move(0, 0).catch(() => undefined);
        await page.evaluate(([left, top]) => scrollTo({ left, top, behavior: "instant" }), scroll).catch(() => undefined);
      }
    }
  } finally {
    await page.emulateMedia({ colorScheme: "light" });
  }
  return rows;
}
