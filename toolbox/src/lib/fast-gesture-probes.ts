import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { picturesWithText, type PictureCache } from "../instruments/pictures.ts";
import { execute } from "../session/daemon.ts";
import { Images } from "../session/observations.ts";
import { find, leftScope, type Env, type Surface } from "../session/surface.ts";

/** Record the visible state around a gesture control, including any conventional alternatives. */
function gestureState(area: Locator) {
  return area.evaluate((element) => {
    const show = (node: Element) => node.getClientRects().length > 0 && node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const clean = (text: string | null | undefined) => (text ?? "").trim().replace(/\s+/g, " ");
    const elements = (selector: string) => [...element.querySelectorAll(selector)].filter(show);
    const main = element.closest("main,[role=main]");
    return {
      text: clean((element as HTMLElement).innerText).slice(0, 950),
      images: elements("img").slice(0, 10).map((image) => ({ src: image.getAttribute("src"), alt: image.getAttribute("alt") })),
      alternatives: elements("button,a[href],input,select,[role=button],[role=slider],[tabindex]").slice(0, 24).map((control) => ({
        tag: control.localName, type: control.getAttribute("type"), role: control.getAttribute("role"), text: clean(control.getAttribute("aria-label") || (control as HTMLElement).innerText || control.getAttribute("title")).slice(0, 130),
      })),
      inlineHandlers: Object.fromEntries(["ontouchmove", "onpointermove", "onmousemove", "ongesturestart", "ongesturechange"].map((attribute) =>
        [attribute, Number(element.hasAttribute(attribute)) + elements(`[${attribute}]`).length])),
      results: [...(main?.querySelectorAll("output,[role=status],[aria-live],p") ?? [])].filter(show).map((node) => clean(node.textContent)).filter((text) => /\b\d+\b/.test(text) && text.length <= 110).slice(0, 12),
    };
  });
}

async function candidates(page: Page) {
  return page.evaluate(() => {
    const path = (node: Element): string => {
      if (node.id) return "#" + CSS.escape(node.id);
      const { parentElement: parent, localName: tag } = node;
      if (!parent) return tag;
      return `${path(parent)} > ${tag}:nth-of-type(${[...parent.children].filter((child) => child.localName === tag).indexOf(node) + 1})`;
    };
    const visible = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const gallery = [...document.querySelectorAll("[aria-roledescription*=carousel i],[aria-roledescription*=carrousel i],[class*=carousel i],[class*=galerij i],[class*=gallery i],[class*=swipe i]")]
      .find((el) => visible(el) && el.querySelectorAll("img").length > 1 && el.querySelector("img:not([hidden])"));
    const previous = /^(?:vorige|previous)(?: (?:dia|slide|foto|photo|bericht))?$/i;
    const next = /^(?:volgende|next)(?: (?:dia|slide|foto|photo|bericht))?$/i;
    const label = (button: HTMLButtonElement) => (button.getAttribute("aria-label") || button.innerText).trim();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter((button) =>
      visible(button) && !button.disabled && (button.type === "button" || !button.form));
    const slide = '[aria-roledescription="slide" i],[aria-roledescription="dia" i],[class~="slide" i],[class~="dia" i],[class~="swiper-slide" i]';
    const controls = buttons.flatMap((advance) => {
      if (!next.test(label(advance))) return [];
      const wrapper = advance.parentElement;
      const back = buttons.find((button) => wrapper?.contains(button) && previous.test(label(button)));
      if (!back || !wrapper) return [];
      for (let area: Element | null = wrapper, level = 0; area && level < 3; area = area.parentElement, level++) {
        const slides = [...area.querySelectorAll(slide)];
        if (area === gallery || (slides.length >= 2 && slides.some(visible) && slides.some((item) => !visible(item)))) return [{ area, advance, back }];
      }
      return [];
    });
    const slideshow = controls.find(({ area }) => area === gallery) ?? controls[0];
    const builtIn = (el: Element) => el.closest("input,a[href],button,label,form");
    const handle = [...document.querySelectorAll("[role=slider],[class*=slider-thumb i],[class*=slider-handle i],[class*=schuif-knop i],[class*=drag-handle i]")]
      .find((el) => visible(el) && !builtIn(el) && el.parentElement && el.parentElement.clientWidth > el.clientWidth * 2);
    return {
      gallery: gallery ? path(gallery) : slideshow ? path(slideshow.area) : null,
      slideControls: slideshow && (!gallery || slideshow.area === gallery) ? { advance: path(slideshow.advance), back: path(slideshow.back) } : null,
      slider: handle?.parentElement ? { handle: path(handle), track: path(handle.parentElement), area: path(handle.parentElement.parentElement ?? handle.parentElement) } : null,
    };
  });
}

export async function gestureTrials(env: Env, surface: Surface, label: string) {
  const { page } = surface;
  const start = page.url();
  const { gallery, slider, slideControls } = await candidates(page);
  if (!gallery && !slider) return null;
  const dir = "interactie-gebaren";
  await mkdir(join(env.runDir, dir), { recursive: true });
  const run = async (selector: string, command: "swipe" | "drag", args: string[]) => {
    const { items, total, hidden } = await find(surface, "css", selector, 2);
    if (total - hidden !== 1 || items.length !== 1 || items[0]!.frame) return null;
    const images = new Images(env.runDir, join(dir, `${label}-${command}`));
    const outcome = await execute({ env, surface, target: items[0]!, images }, command, args, {});
    await leftScope(env, surface);
    return { result: outcome.result, images: await images.hashed() };
  };
  let swipe = null;
  const galleryPictures = [];
  if (gallery) {
    const target = page.locator(gallery);
    const before = await gestureState(target);
    const sameSlide = (first: typeof before, second: typeof before) => first.text === second.text && JSON.stringify(first.images) === JSON.stringify(second.images);
    const action = await run(gallery, "swipe", ["left"]);
    if (action && page.url() === start && await target.count() === 1) {
      const after = await gestureState(target);
      let button;
      if (slideControls) {
        const previous = page.locator(slideControls.back);
        if (!sameSlide(before, after)) {
          await previous.click({ timeout: 900 }).catch(() => undefined);
          await leftScope(env, surface);
          await page.waitForTimeout(170);
        }
        const next = page.locator(slideControls.advance);
        const beforeClick = page.url() === start && await target.count() === 1 ? await gestureState(target) : null;
        const activated = beforeClick && await next.click({ timeout: 900 }).then(() => true, () => false);
        if (activated) {
          await leftScope(env, surface);
          await page.waitForTimeout(170);
          if (page.url() === start && await target.count() === 1) {
            const afterClick = await gestureState(target);
            const changed = !sameSlide(afterClick, beforeClick);
            if (changed) await previous.click({ timeout: 900 }).catch(() => undefined);
            button = { path: slideControls.advance, changed, fromSameSlide: sameSlide(before, beforeClick), reachesSameSlide: sameSlide(after, afterClick), after: afterClick };
          }
        }
      }
      swipe = { gallery, before, action, after, button };
    }
    if (slideControls && page.url() === start && await target.locator("img").count() > 1) {
      const direction = page.locator(slideControls.advance);
      const previous = page.locator(slideControls.back);
      const drawn = new Set((await gestureState(target)).images.map(({ src }) => src));
      const cache: PictureCache = new Map();
      const relative = join(dir, `${label}-afbeeldingen`);
      const still = await page.evaluate(() => [scrollX, scrollY] as const);
      let advanced = 0;
      try {
        for (let index = 0, count = Math.min(7, await target.locator("img").count() - 1); index < count; index++) {
          if (!await direction.isVisible() || !await direction.isEnabled()) break;
          await direction.press("Enter", { timeout: 750 });
          advanced++;
          await leftScope(env, surface);
          if (page.url() !== start) break;
          const newImages = await target.locator("img:visible").evaluateAll((images, known) => {
            const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
            return images.flatMap((image) => {
              const src = image.getAttribute("src");
              return known.includes(src) ? [] : [{ src, path: describe(image).path.join(" >>> ") }];
            });
          }, [...drawn]);
          if (!newImages.length) break;
          for (const { src } of newImages) drawn.add(src);
          const reading = await picturesWithText(page, join(env.runDir, relative), relative, cache, new Set(newImages.map(({ path }) => path)));
          galleryPictures.push({ step: index + 1, openedWith: await direction.ariaSnapshot({ timeout: 500 }).catch(() => ""), ...reading });
        }
      } finally {
        for (let index = 0; index < advanced && page.url() === start; index++) {
          if (!await previous.isVisible() || !await previous.press("Enter", { timeout: 600 }).then(() => true, () => false)) break;
        }
        if (page.url() === start) await page.evaluate(([left, top]) => scrollTo({ left, top, behavior: "instant" }), still).catch(() => undefined);
      }
    }
  }
  let drag = null;
  if (slider && page.url() === start) {
    const area = page.locator(slider.area);
    const thumb = page.locator(slider.handle);
    const rail = page.locator(slider.track);
    const before = await gestureState(area);
    await rail.scrollIntoViewIfNeeded({ timeout: 1_500 });
    const railBox = await rail.boundingBox();
    const thumbBox = await thumb.boundingBox();
    if (railBox && thumbBox) {
      const part = thumbBox.x - railBox.x < railBox.width / 2 ? 0.75 : 0.20;
      // The control was identified outside forms and links. Confirm the point hits only the track.
      const trackPoint = { x: railBox.x + railBox.width * part, y: railBox.y + railBox.height / 2 };
      const onTrack = await rail.evaluate((node, at) => document.elementFromPoint(at.x, at.y) === node, trackPoint);
      if (onTrack) await page.mouse.click(trackPoint.x, trackPoint.y);
      await page.waitForTimeout(170);
      if (page.url() === start) {
        const afterClick = await gestureState(area);
        const focusTrial = await thumb.evaluate((element) => {
          if (!(element instanceof HTMLElement)) return null;
          const previous = document.activeElement;
          element.focus({ preventScroll: true });
          const reached = document.activeElement === element;
          if (reached && previous !== element) {
            element.blur();
            if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
          }
          return { reached, tabIndex: element.tabIndex, attribute: element.getAttribute("tabindex") };
        });
        const focusable = focusTrial != null && focusTrial.tabIndex >= 0;
        if (page.url() !== start) return { swipe, drag, galleryPictures };
        const dx = Math.round(trackPoint.x - thumbBox.x - thumbBox.width / 2);
        const action = await run(slider.handle, "drag", [String(dx), "0"]);
        if (action && page.url() === start && await area.count() === 1) drag = { ...slider, before, trackClick: onTrack, afterClick, focusable, focusTrial, action, after: await gestureState(area) };
      }
    }
  }
  return { swipe, drag, galleryPictures };
}
