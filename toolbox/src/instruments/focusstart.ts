import type { Page } from "playwright";

/**
 * Put the starting point of the Tab key at the top of the document, as on a page that was just loaded. A browser goes on
 * from where focus last was, also after a blur, so focus is put on the body for a moment.
 *
 * On a page just loaded, Tab goes to the elements with a positive tabindex first. From a body with tabindex -1 a browser
 * takes the next element in the code instead, and leaves the document without ever having come to them. With such elements
 * on the page the body therefore stands at the front of that order until the first Tab. Call what this returns right
 * after that key: it gives the page its own body back.
 */
export async function startAtTop(page: Page): Promise<() => Promise<void>> {
  const held = await page.evaluate(() => {
    window.scrollTo({ left: 0, top: 0, behavior: "instant" });
    const library = (window as unknown as { __loep?: { deepQueryAll: (selector: string) => HTMLElement[] } }).__loep;
    const numbered = library ? library.deepQueryAll("[tabindex]") : [...document.querySelectorAll<HTMLElement>("[tabindex]")];
    // An element in a shadow root or a frame has an order of its own there; only those of the document itself come first.
    const first = numbered.some((element) => element.tabIndex > 0 && element.getRootNode() === document && element.getClientRects().length > 0);
    const previous = document.body.getAttribute("tabindex");
    document.body.setAttribute("tabindex", first ? "1" : "-1");
    document.body.focus({ preventScroll: true });
    if (first) return { previous };
    if (previous === null) document.body.removeAttribute("tabindex");
    else document.body.setAttribute("tabindex", previous);
    return null;
  });
  return async () => {
    if (held === null) return;
    await page.evaluate((previous) => {
      if (previous === null) document.body.removeAttribute("tabindex");
      else document.body.setAttribute("tabindex", previous);
    }, held.previous);
  };
}
