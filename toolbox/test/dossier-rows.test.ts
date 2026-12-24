import assert from "node:assert/strict";
import { test } from "node:test";
import { headings, keyboard, links, siteStates, tables } from "../src/lib/extractors.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

// What the dossier says with the facts of dossier-facts.test.ts: the rows a judge reads. An older run, without the fact, gives no claim.

const box = { x: 0, y: 0, width: 100, height: 20 };
const element = (tag: string, path: string, role: string, name: string, extra: Record<string, unknown> = {}) => ({ tag, path: [path], box, visible: true, text: name, region: "main", roleAttr: null, ariaLabel: null, ariaHidden: false, lang: null, ax: { role, name, description: null, ignored: false, properties: { focusable: true } }, ...extra });
const link = (path: string, text: string, href: string, extra: Record<string, unknown> = {}) => element("a", path, "link", text, { href, target: null, context: "", sentence: null, sentenceFrom: null, ...extra });
const control = (path: string, role: string, name: string, extra: Record<string, unknown> = {}) => element("button", path, role, name, { type: "button", autocomplete: null, required: false, placeholder: null, disabled: false, labelText: null, inForm: false, tabindex: null, ...extra });
const facts = (extra: Record<string, unknown> = {}) => ({ url: "", title: "", lang: "nl", headings: [], landmarks: [], images: [], backgroundImages: [], links: [], controls: [], langParts: [], iframes: [], tables: [], counts: {}, listeners: {}, timers: { intervals: [], longTimeouts: [] }, mainText: "", ...extra });
const walk = (extra: Record<string, unknown> = {}) => ({ outcome: "completed", stopCount: 0, stops: [], ...extra });

function runOf(pageFacts: Record<string, unknown>, rest: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): RunData {
  const page = { label: "P1", item: { url: "https://site.nl/", kind: "structured", status: 200, slug: "P1", templateHash: "P1", reason: "" }, dir: "pages/P1", facts: facts(pageFacts), tabwalk: walk(), scrollRegions: [], ...rest } as unknown as PageData;
  return { pages: [page], states: null, contrast: null, dir: "", inventory: { totals: {}, pages: [] }, sample: { items: [] }, siteModel: null, siteStates: null, stateEvidence: {}, ...extra } as unknown as RunData;
}
const modelled = (closings?: unknown[]) => runOf({}, {}, {
  siteModel: { blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Melding", recipe: "r" }], pageTypes: [], components: [{ id: "filter", descriptionNl: "Filter", recipe: "f" }], processes: [], frames: [], notesNl: [] },
  siteStates: {
    siteSha256: "", seeded: { blockers: ["cookies"], cookies: 0, storedValues: 0 }, dismissals: [], ...(closings ? { closings } : {}),
    states: [{ id: "component-filter", kind: "component", modelId: "filter", url: "https://site.nl/", viewport: { width: 1280, height: 800 }, reached: true, files: {}, pageTypes: [], textOnOpening: { appeared: ["3 routes gevonden"], more: 0, focus: null } }],
  },
  stateEvidence: { "component-filter": { facts: facts(), tabwalk: walk(), engines: { results: [] }, contrast: { measurements: [], controls: [], graphics: [] } } },
});
const json = (value: unknown): string => JSON.stringify(value);

test("a tab outside the Tab order that no arrow key reaches is a candidate for 2.1.1 alone, and one that is reached is none", () => {
  const tabs = { controls: [control("#een", "tab", "Zomer", { tabindex: "0" }), control("#twee", "tab", "Winter", { tabindex: "-1" }), control("#menu", "button", "Los", { tabindex: "-1" })] };
  const stop = { path: ["#een"], tag: "button", text: "Zomer", region: "main", visible: true, inViewport: true, coveredBy: null, focusPixelShare: 0.1 };
  const found = (criterion: string, arrowReach: unknown) => (keyboard(runOf(tabs, { tabwalk: walk({ stopCount: 1, stops: [stop], arrowReach }) }), criterion) as { widgetItemsNotReached?: { name: string }[] }).widgetItemsNotReached;
  assert.deepEqual(found("2.1.1", [])!.map((row) => row.name), ["Winter"]);
  assert.deepEqual(found("2.1.1", [{ from: "#een", key: "ArrowRight", reached: [{ where: "#twee", tag: "button", text: "Winter" }] }]), []);
  assert.deepEqual(found("2.1.1", undefined), [], "arrow keys that were not tried prove nothing; arrowKeysExamined says so");
  assert.equal(found("2.4.7", []), undefined);
});
