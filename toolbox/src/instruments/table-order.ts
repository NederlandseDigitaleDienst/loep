import type { Page } from "playwright";

/** Lay out the visible cells of each table in the same order the markup gives them. */
export function tableReadingOrder(page: Page, scope = "html") {
  return page.locator(scope).locator("table:visible").evaluateAll((tables) => tables.slice(0, 40).map((table) => {
    const element = table as HTMLTableElement;
    const clean = (node: Element | null): string => node?.textContent?.trim().replace(/\s+/g, " ").slice(0, 160) ?? "";
    const section = element.closest("section,main,[role=tabpanel]") ?? element.parentElement;
    const heading = section && [...section.querySelectorAll("h1,h2,h3,h4,h5,h6")].findLast((candidate) => element.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_PRECEDING);
    const rtl = getComputedStyle(element).direction === "rtl";
    const visible = (el: Element): boolean => el.getClientRects().length > 0 && el.checkVisibility({ visibilityProperty: true });
    const rows = [...element.querySelectorAll<HTMLTableRowElement>(":scope > tr,:scope > :is(thead,tbody,tfoot) > tr")].filter(visible);
    let rowsOutOfSequence = 0;
    let cellsOutOfSequence = 0;
    let previousTop = Number.NEGATIVE_INFINITY;
    const examples = [];
    let columns: string[] = [];
    let previousLabel = "";
    let previousGroup: Element | null = null;
    const labels: { row: number; label: string; value: string; headers: string | null }[] = [];
    const continuations: { row: number; previousLabel: string; value: string; headers: string | null }[] = [];
    for (const [index, row] of rows.entries()) {
      const top = row.getBoundingClientRect().top;
      if (top < previousTop - 1) rowsOutOfSequence++;
      previousTop = top;
      let previousLeft = Number.NEGATIVE_INFINITY;
      const cells = [...row.cells].filter(visible).map((cell) => {
        const { left, right } = cell.getBoundingClientRect();
        const position = rtl ? -right : left;
        if (position < previousLeft - 1) cellsOutOfSequence++;
        previousLeft = position;
        const language = cell.closest("[lang]");
        const parts = [...cell.querySelectorAll("[lang]")].filter(visible).slice(0, 4).map((part) => ({ text: clean(part), lang: part.getAttribute("lang") }));
        return { tag: cell.localName, text: clean(cell), scope: cell.getAttribute("scope"), span: [cell.colSpan, cell.rowSpan], left: Math.round(left),
          language: { value: language?.getAttribute("lang") ?? null, from: language ? `${language.localName}${language.id ? `#${language.id}` : ""}` : null, parts } };
      });
      if (row.parentElement !== previousGroup) previousLabel = "";
      previousGroup = row.parentElement;
      const [lead, value] = cells;
      if (row.cells.length === 2 && cells.length === 2 && lead && value && cells.every(({ span }) => span.every((size) => size === 1))) {
        const headers = row.cells[1]?.getAttribute("headers") ?? null;
        if (index === 0 && lead.tag === "th" && value.tag === "th") columns = [lead.text, value.text];
        if (lead.tag === "td" && value.tag === "td" && lead.text && lead.text.length <= 95 && row.cells[0]?.getAttribute("role") !== "rowheader") {
          previousLabel = lead.text;
          labels.push({ row: index + 1, label: lead.text, value: value.text, headers });
        } else if (lead.tag === "td" && value.tag === "td" && !lead.text && previousLabel && value.text) {
          continuations.push({ row: index + 1, previousLabel, value: value.text, headers });
        } else {
          previousLabel = "";
        }
      } else {
        previousLabel = "";
      }
      if (index < 3 || index === rows.length - 1) examples.push({ row: index + 1, cells: cells.slice(0, 10) });
    }
    return { id: element.id || null, classes: element.className, role: element.getAttribute("role"), caption: clean(element.caption), heading: clean(heading || null),
      rows: rows.length, rowsOutOfSequence, cellsOutOfSequence, examples, direction: rtl ? "rtl" : "ltr",
      ...(labels.length >= 2 && labels.length + continuations.length + Number(!!columns.length) >= rows.length * .8
        ? { twoColumnLabels: { columns, labels: labels.slice(0, 6), count: labels.length, continuations: continuations.slice(0, 7) } } : {}) };
  }));
}
