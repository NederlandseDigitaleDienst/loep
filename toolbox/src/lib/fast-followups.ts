import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { launchBrowser, withinPageTime } from "../browser/session.ts";
import { COMMANDS } from "../session/commands.ts";
import { execute } from "../session/daemon.ts";
import { Images } from "../session/observations.ts";
import { replayEnv } from "../session/recipe.ts";
import { find, leftScope, openSurface, type Env } from "../session/surface.ts";
import { stableId, writeJson } from "./canonical.ts";
import type { RunData } from "./rundata.ts";

const INSTRUMENTS = new Set(["ax", "name", "html", "target", "contrast", "focus", "zoom", "reflow", "distinct", "order"]);
const DEFAULT_WIDTH = 1280;
const MAX_ACTIVE = 6;
const VIEWPORTS = new Set([320, 360, 640, 800, DEFAULT_WIDTH]);

/** Run targeted read-only Loep instruments on sampled URLs, sharing a browser and a small queue. */
export function fastFollowups(run: RunData) {
  let browser: ReturnType<typeof launchBrowser> | undefined;
  let env: Promise<Env> | undefined;
  let active = 0;
  let completed = 0;
  const waiting: (() => void)[] = [];
  const promised = new Map<string, ReturnType<typeof measure>>();
  const pages = new Map(run.pages.map(({ label, item }) => [label, item]));
  const maximum = Math.min(96, Math.max(24, pages.size * 3));

  async function measure(page: string, url: string, command: string, query: string, width: number, scheme: "light" | "dark", hover: boolean, key: string) {
    if (active >= MAX_ACTIVE) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      browser ??= launchBrowser();
      env ??= browser.then(async (instance) => {
        const replay = await replayEnv(instance, run.dir);
        return { ...replay, scope: { ...replay.scope, writes: null, noFormSubmissions: true } };
      });
      const current = await env;
      const path = join("aanvullende-metingen", key);
      await mkdir(join(run.dir, "aanvullende-metingen"), { recursive: true });
      let context: Awaited<ReturnType<typeof openSurface>>["surface"]["context"] | undefined;
      let ended = false;
      const close = async () => { ended = true; await context?.close().catch(() => undefined); };
      try {
        const result = await withinPageTime(25_000, async () => {
          const { surface } = await openSurface(current, { url, width, height: 800, scheme }, (opened) => {
            context = opened;
            if (ended) void opened.close().catch(() => undefined);
          });
          const actual = new URL(surface.page.url());
          const expected = new URL(url);
          if (actual.origin !== expected.origin || actual.pathname.replace(/\/$/, "") !== expected.pathname.replace(/\/$/, "") || actual.search !== expected.search) throw new Error("De pagina navigeerde naar een ander adres.");
          const targetRequired = COMMANDS[command]!.target === "first-argument";
          const matches = targetRequired ? await find(surface, query.startsWith("css:") ? "css" : "text", query.replace(/^css:/, ""), 4) : null;
          const targets = matches?.items.filter((target) => target.box.width > 0 && target.box.height > 0) ?? [];
          if (targetRequired && (targets.length !== 1 || (matches && matches.total - matches.hidden > 1))) throw new Error(`De zoektekst of selector gaf ${matches ? matches.total - matches.hidden : 0} zichtbare doelen. Kies één specifiek doel.`);
          const target = targets[0] ?? null;
          if (hover && target && !target.frame) await surface.page.locator(target.path.at(-1)!).hover({ timeout: 2_000 });
          const images = new Images(run.dir, path);
          const measured = await execute({ env: current, surface, target, images }, command, [], {});
          await leftScope(current, surface);
          const imageFiles = await images.hashed();
          const record = { page, url: surface.page.url(), width, scheme, query, command, target: target ? { path: target.path, text: target.text } : null, result: measured.result, print: measured.print, images: imageFiles };
          const sha256 = await writeJson(join(run.dir, `${path}.json`), record);
          completed++;
          return { path: `${path}.json`, sha256, record };
        }, close);
        return result;
      } finally {
        await close();
      }
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  return {
    request(page: string, command: string, query: string, width: unknown, scheme: unknown, hover: unknown) {
      const item = pages.get(page);
      if (!item || !INSTRUMENTS.has(command)) return { error: "Kies een gemeten webpagina en een toegestane Loep-meting." };
      if (!query && COMMANDS[command]!.target === "first-argument") return { error: "Geef zichtbare tekst of een CSS-selector die precies één element kiest." };
      const pixels = typeof width === "number" && VIEWPORTS.has(width) ? width : DEFAULT_WIDTH;
      const colour = scheme === "dark" ? "dark" : "light";
      const pointer = hover === true && (command === "focus" || command === "contrast");
      const key = stableId(command, page, query, String(pixels), colour, String(pointer));
      if (!promised.has(key)) {
        if (promised.size >= maximum) return { error: "De aanvullende meetcapaciteit voor deze audit is gebruikt." };
        promised.set(key, measure(page, item.url, command, query, pixels, colour, pointer, key));
      }
      return promised.get(key)!;
    },
    count: () => completed,
    async close() { await (await browser?.catch(() => undefined))?.close().catch(() => undefined); },
  };
}
