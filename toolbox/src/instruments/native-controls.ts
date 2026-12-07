import type { Page } from "playwright";

const NATIVE = "input[type=range],input[type=checkbox],input[type=radio]";
const affectsAppearance = /^(?:appearance|-webkit-appearance|accent-color|color|background(?:-|$)|border(?:-|$)|box-shadow|opacity|filter|outline(?:-|$)|forced-color-adjust)/i;

/** Record author styles that can override the native rendering of small input controls. */
export async function nativeControlStyles(page: Page) {
  const controls = await page.locator(NATIVE).evaluateAll((inputs) => inputs.slice(0, 60).flatMap((element, index) => {
    const input = element as HTMLInputElement;
    if (!input.getClientRects().length || !input.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
    const style = getComputedStyle(input);
    return [{ index, id: input.id || null, type: input.type, label: [...(input.labels ?? [])].map((label) => label.innerText.trim()).join(" "),
      appearance: style.appearance, accentColor: style.accentColor, outline: style.outline, markup: input.outerHTML.slice(0, 260) }];
  }).slice(0, 12));
  if (!controls.length) return [];
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: NATIVE });
    const read = async (index: number) => {
      const nodeId = nodeIds[index];
      if (!nodeId) return { inspected: false, declarations: [] };
      const matched = await cdp.send("CSS.getMatchedStylesForNode", { nodeId }).catch(() => null);
      const properties = (style?: { cssProperties: { name: string; value: string; disabled?: boolean }[] }) =>
        (style?.cssProperties ?? []).filter(({ name, disabled }) => !disabled && affectsAppearance.test(name)).map(({ name, value }) => ({ name, value }));
      if (!matched) return { inspected: false, declarations: [] };
      const changes = (rules: NonNullable<typeof matched.matchedCSSRules>, where = "element") => rules.flatMap(({ rule }) => {
        if (rule.origin === "user-agent") return [];
        const values = properties(rule.style);
        return values.length ? [{ where, selector: rule.selectorList.text, values }] : [];
      });
      const inline = properties(matched.inlineStyle);
      const declarations = [...(inline.length ? [{ where: "element", selector: "style", values: inline }] : []), ...changes(matched.matchedCSSRules ?? []),
        ...(matched.pseudoElements ?? []).flatMap(({ pseudoType, matches }) => changes(matches, pseudoType))];
      return { inspected: true, declarations: declarations.slice(0, 16) };
    };
    const readings = await Promise.all(controls.map(async ({ index, ...control }) => ({ ...control, ...await read(index) })));
    const ranges = controls.flatMap(({ index, type }, row) => type === "range" ? [{ index, row }] : []).slice(0, 2);
    const scroll = ranges.length ? await page.evaluate(() => [scrollX, scrollY]) : null;
    const hovered = new Map<number, Awaited<ReturnType<typeof read>>>();
    try {
      for (const { index, row } of ranges) {
        const moved = await page.locator(NATIVE).nth(index).hover({ timeout: 850 }).then(() => true).catch(() => false);
        if (moved) hovered.set(row, await read(index));
      }
    } finally {
      if (scroll) {
        await page.mouse.move(0, 0).catch(() => undefined);
        await page.evaluate(([left, top]) => window.scrollTo({ left, top, behavior: "instant" }), scroll).catch(() => undefined);
      }
    }
    return readings.map((reading, row) => ({ ...reading, hover: hovered.get(row) ?? null }));
  } finally { await cdp.detach().catch(() => undefined); }
}
