import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { sha256 } from "./canonical.ts";
import { buildDossier } from "./dossier.ts";
import type { fastDossier } from "./fast-dossier.ts";
import type { fastFollowups } from "./fast-followups.ts";
import type { EvidenceContent } from "./fast-runner.ts";
import type { Procedure } from "./procedures.ts";
import type { RunData } from "./rundata.ts";

const MAX_EXCERPT = 6500;
const MAX_IMAGE = 1_200_000;
const PAGE_FILES = new Map([
  ["pagina:elementen", "facts.json"], ["pagina:focus", "probes/tabwalk.json"], ["pagina:donkere-focus", "probes/tabwalk-dark.json"],
  ["pagina:smalle-focus", "probes/tabwalk-narrow.json"], ["pagina:zoom", "probes/zoom200.json"], ["pagina:reflow", "probes/reflow.json"],
  ["pagina:stand", "probes/portrait.json"], ["pagina:volgorde", "probes/order.json"], ["pagina:smalle-volgorde", "probes/order-320.json"],
  ["pagina:boom", "aria.yaml"], ["pagina:inhoud", "probes/content.json"],
]);
type Dossier = ReturnType<typeof fastDossier>;
type Image = { page: string; path: string; description: string; sha256?: string };

/** Only return the exact image recorded inside the run. */
export async function replayPicture(run: string, image: { path: string; sha256: string }): Promise<string | null> {
  try {
    const root = await realpath(run);
    const file = await realpath(resolve(root, image.path));
    const inside = relative(root, file);
    const mime = /\.png$/i.test(file) ? "image/png" : /\.jpe?g$/i.test(file) ? "image/jpeg" : null;
    if (!inside || inside.startsWith("..") || isAbsolute(inside) || !mime) return null;
    const { size } = await stat(file);
    if (size === 0 || size > MAX_IMAGE) return null;
    const bytes = await readFile(file);
    return sha256(bytes) === image.sha256 ? `data:${mime};base64,${bytes.toString("base64")}` : null;
  } catch {
    return null;
  }
}

function displayExcerpt(value: string, query: string, offset: number): string {
  if (!query) return value.slice(offset, offset + MAX_EXCERPT) + (value.length > offset + MAX_EXCERPT ? `\nMeer vanaf offset ${offset + MAX_EXCERPT}.` : "");
  const lower = value.toLowerCase();
  const excerpts: string[] = [];
  let at = lower.indexOf(query.toLowerCase(), offset);
  while (at >= 0 && excerpts.length < 5) {
    excerpts.push(value.slice(Math.max(0, at - 480), at + query.length + 690));
    at = lower.indexOf(query.toLowerCase(), at + query.length + 690);
  }
  return excerpts.length ? excerpts.join("\n[…]\n") + (at >= 0 ? `\nMeer vanaf offset ${at}.` : "") : "Zoekterm komt in dit meetbewijs niet voor.";
}

function pageRows(value: unknown, page: string): unknown[] {
  if (Array.isArray(value)) return value.flatMap((entry) => pageRows(entry, page));
  if (!value || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  if ([row.page, row.label, row.firstPage, row.document].includes(page) || (Array.isArray(row.pages) && row.pages.includes(page))) return [value];
  return [...(page in row ? [row[page]] : []), ...Object.entries(row).filter(([key]) => key !== page).flatMap(([, entry]) => pageRows(entry, page))];
}

/** Give the assessment bounded access to original evidence from this run through one tool. */
export function evidenceLookup(run: RunData, procedure: Procedure, dossier: Dossier, followups?: ReturnType<typeof fastFollowups>, allowImages = true, readLimit = 3) {
  const notes: string[] = [];
  const attached: string[] = [];
  const attachedDigests = new Set<string>();
  const pages = new Map(run.pages.map((item) => [item.label, item]));
  const documents = new Map((run.documents ?? []).map((item) => [item.label, item]));
  const states = new Map((run.siteStates?.states ?? []).filter(({ reached }) => reached).map((state) => [state.id, state]));
  const pageOf = (url: string | null) => run.pages.find(({ item }) => item.url === url)?.label;
  let raw: Record<string, unknown> | undefined;
  let calls = 0;
  let live = 0;
  let images: Image[] | undefined;
  let realRun: Promise<string> | undefined;

  const interactionImages = (): Image[] => {
    const probes = dossier.sources.find(({ ref }) => ref === "sharedBrowserProbes")?.data;
    if (!Array.isArray(probes)) return [];
    return probes.flatMap(({ page, copy, copyWide, copyDark, copyVariants, copyDarkVariants }) => [copyWide, copyDark, copy, ...(copyVariants ?? []), ...(copyDarkVariants ?? [])].flatMap((reading) => {
      const { before, after } = reading?.screenshots ?? {};
      if (typeof page !== "string" || !pages.has(page) || typeof before !== "string" || typeof after !== "string") return [];
      return [{ page, path: before, description: "Kopieerknop met aanwijzer vóór echte Tab" }, { page, path: after, description: "Kopieerknop met aanwijzer na echte Tab" }];
    }));
  };

  type FocusFiles = { text: string; index: number; screenshot?: string; coverage?: { opaque: boolean; points: number; overlaid: number; boundsContained?: boolean } };
  const focusProbes = dossier.sources.find(({ ref }) => ref === "focusObscurationReadings")?.data as {
    escaped?: { page?: string; coverage?: { target?: { text?: string } }; screenshot?: string }[];
    backward?: { page: string; width: number; walk?: { stops?: FocusFiles[]; covered?: FocusFiles[] } }[];
    blockerFocus?: { page: string; width: number; blocker: string; coverage: { target: { text?: string } | null }; screenshot?: string }[];
  } | undefined;
  const backTabImages = (complete: boolean): Image[] => (focusProbes?.backward ?? []).flatMap(({ page, width, walk }) => pages.has(page)
    ? (walk?.covered ?? walk?.stops ?? []).flatMap(({ text, index, screenshot, coverage }) => {
      const fullyCovered = !!coverage?.opaque && coverage.boundsContained !== false && coverage.points === coverage.overlaid;
      return screenshot && fullyCovered === complete ? [{ page, path: screenshot, description: `Bedekte focus · Shift+Tab ${index + 1} · ${width}px · ${text}` }] : [];
    }) : []);
  const coveredFocusImages = (): Image[] => !["2.4.3", "2.4.11"].includes(procedure.id) ? [] : [
    ...backTabImages(true),
    ...(focusProbes?.blockerFocus ?? []).flatMap(({ page, width, blocker, coverage, screenshot }) => screenshot && pages.has(page) ? [{
      page, path: screenshot, description: `Bedekte focus onder ${blocker} · ${width}px · ${coverage.target?.text ?? ""}`,
    }] : []),
    ...(focusProbes?.escaped ?? []).flatMap(({ page, coverage, screenshot }) => page && screenshot && pages.has(page) ? [{ page, path: screenshot, description: `Bedekte focus onder geopend paneel · ${coverage?.target?.text ?? ""}` }] : []),
    ...backTabImages(false),
    ...run.pages.flatMap(({ label, dir, tabwalk, tabwalkNarrow }) => [tabwalk, tabwalkNarrow].flatMap((walk) =>
      (walk?.stops ?? []).flatMap(({ coveredBy, focusScreenshot, text }) => coveredBy && focusScreenshot
        ? [{ page: label, path: join(dir, focusScreenshot), description: `Bedekte focus ${text.slice(0, 100)}` }] : []))),
    ...[...states.values()].flatMap(({ id, url }) => {
      const state = run.stateEvidence?.[id];
      const page = pageOf(url);
      if (!state || !page) return [];
      return [...(state.tabwalk?.stops ?? []).flatMap(({ coveredBy, focusScreenshot, text }) => coveredBy && focusScreenshot ? [{ page, path: focusScreenshot, description: `Bedekte focus in toestand ${id}: ${text.slice(0, 100)}` }] : []),
        ...(state.focusCovered?.walks ?? []).flatMap(({ stops }) => stops.flatMap(({ coveredBy, screenshot, text }) => coveredBy && screenshot ? [{ page, path: screenshot, description: `Bedekte focus in toestand ${id}: ${text.slice(0, 100)}` }] : []))];
    }),
  ];

  const indexImages = (): Image[] => [
    ...interactionImages(),
    ...coveredFocusImages(),
    ...unchangedFocusImages(),
    ...openedNavigationFocusImages(),
    ...portraitStateImages(),
    ...orientationSheets(),
    ...mediaImages(),
    ...gestureImages(),
    ...searchImages(),
    ...diagramImages(),
    ...focusIndicatorImages(),
    ...graphicLabelImages(),
    ...openedImageFiles(),
    ...titleLayoutImages(),
    ...recordedInteractionImages(),
    ...run.pages.flatMap(({ label, dir, pictures }) => [
      ...(pictures?.pictures ?? []).flatMap((picture) => picture.crop ? [{ page: label, path: join(dir, picture.crop), description: `Uitsnede ${picture.where} · ${picture.src ?? ""} · alt ${picture.alt ?? ""}`, ...(picture.sha256 ? { sha256: picture.sha256 } : {}) }] : []),
      ...["screenshot-light.png", "screenshot-dark.png", "screenshot-narrow.png", "probes/zoom200.png", "probes/reflow.png", "probes/textspacing.png", "probes/portrait.png"].map((name) => ({ page: label, path: join(dir, name), description: name === "probes/portrait.png" ? "Staande weergave (portrait) · 800 × 1280" : name })),
    ]),
    ...[...documents.values()].flatMap(({ label, facts }) => facts?.status === "read" ? facts.files.pageImages.map((path, index) => ({ page: label, path, description: `Documentpagina ${index + 1}` })) : []),
    ...[...states.values()].flatMap(({ id, url, files }) => {
      const page = pageOf(url);
      return page && files ? Object.entries(files).flatMap(([name, path]) => typeof path === "string" && path.endsWith(".png") ? [{ page, path, description: `Toestand ${id} · ${name}` }] : []) : [];
    }),
  ];

  function orientationSheets(): Image[] {
    const readings = dossier.sources.find(({ ref }) => ref === "orientationImageReadings")?.data;
    if (!Array.isArray(readings)) return [];
    return readings.flatMap(({ page, sheet, row }) => typeof page === "string" && pages.has(page) && typeof sheet === "string" ? [{
      page, path: sheet, description: `Oriëntatie van ${page} · rij ${row}, liggend links en staand rechts`,
    }] : []);
  }

  function portraitStateImages(): Image[] {
    if (procedure.id !== "1.3.4") return [];
    const instances = [...states.values()].flatMap(({ id, perPageType }) => (perPageType ?? []).flatMap(({ reached, url, viewport, screenshot }) => {
      const page = pageOf(url);
      return reached && page && screenshot && viewport.height > viewport.width ? [{
        page, path: screenshot, description: `Geopende toestand ${id} in staand venster · ${viewport.width} × ${viewport.height}`,
      }] : [];
    }));
    const filters = dossier.sources.find(({ ref }) => ref === "portraitFilterStates")?.data;
    return [...instances, ...(Array.isArray(filters) ? filters.flatMap(({ page, label, viewport, screenshot }) => pages.has(page) && typeof screenshot?.path === "string" ? [{
      page, path: screenshot.path, sha256: screenshot.sha256, description: `Geopende toestand ${label} in staand venster · ${viewport.width} × ${viewport.height}`,
    }] : []) : [])];
  }

  function unchangedFocusImages(): Image[] {
    const source = dossier.sources.find(({ ref }) => ref === "unchangedFocusIndicator")?.data as {
      readings: { page: string; state: string | null; width: number | null; region: string | null; examples: { text: string; focusScreenshot?: string }[] }[];
    } | undefined;
    return (source?.readings ?? []).flatMap(({ page, state, width, region, examples }) => {
      const sample = pages.get(page);
      return sample ? examples.flatMap(({ text, focusScreenshot }) => focusScreenshot ? [{
        page, path: state ? focusScreenshot : join(sample.dir, focusScreenshot),
        description: `Toetsenbordfocus ${width ?? ""} · ${region ?? ""} · ${text.slice(0, 100)}`,
      }] : []) : [];
    });
  }

  function searchImages(): Image[] {
    type SearchImages = { viewport?: { width: number; height: number } | null; trials: { search: string; screenshot?: { path: string; sha256: string } }[] }[];
    const source = dossier.sources.find(({ ref }) => ref === "localSearchResults")?.data as { page: string; rows: SearchImages; portrait?: SearchImages }[] | undefined;
    return (source ?? []).flatMap(({ page, rows, portrait }) => pages.has(page) ? [...rows, ...(portrait ?? [])].flatMap(({ trials, viewport }) =>
      trials.flatMap(({ search, screenshot }) => screenshot ? [{ page, ...screenshot,
        description: `${viewport && viewport.height > viewport.width ? "Geopende toestand · " : ""}Zoekresultaten voor ${search}${viewport ? ` · ${viewport.width} × ${viewport.height}` : ""}`,
      }] : [])) : []);
  }

  function openedNavigationFocusImages(): Image[] {
    if (procedure.id !== "2.4.7") return [];
    const source = dossier.sources.find(({ ref }) => ref === "openedNavigationKeyboardRoutes")?.data as {
      page: string; width: number; focusMeasurements?: { text: string; screenshot?: string }[];
    }[] | undefined;
    return (source ?? []).flatMap(({ page, width, focusMeasurements }) => pages.has(page) ? (focusMeasurements ?? []).flatMap(({ text, screenshot }) => screenshot ? [{
      page, path: screenshot, description: `Toetsenbordfocus in geopend menu · ${width}px · ${text}`,
    }] : []) : []);
  }

  function gestureImages(): Image[] {
    const rows = dossier.sources.find(({ ref }) => ref === "gestureTrials")?.data as { page: string; observed: { action: { images: { path: string; sha256: string }[] } } }[] | undefined;
    return (rows ?? []).flatMap(({ page, observed }) => pages.has(page) ? observed.action.images.map(({ path, sha256 }) => ({ page, path, sha256, description: `Gebarenproef · ${basename(path)}` })) : []);
  }

  function recordedInteractionImages(): Image[] {
    const { states } = run;
    if (!states) return [];
    if (procedure.id === "1.4.13") return states.hover.flatMap(({ page, control, newContent, trigger, screenshot, state, viewport }) => screenshot && pages.has(page)
      ? [{ page, path: screenshot, description: `${trigger === "hover" ? "Aanwijzen" : "Focus"} · ${control} · ${newContent.slice(0, 100)}${state ? ` · ${state}` : ""}${viewport ? ` · ${viewport}` : ""}` }] : []);
    if (["2.4.2", "3.1.1", "3.3.1", "3.3.3", "3.3.4", "3.3.7", "4.1.3"].includes(procedure.id)) {
      return states.formErrors.flatMap(({ page, form, openedVia, attempts }) => pages.has(page)
        ? attempts.flatMap(({ input, screenshot }) => screenshot ? [{ page, path: screenshot, description: `Formulier ${form} · ${input}${openedVia ? ` · ${openedVia}` : ""}` }] : []) : []);
    }
    return [];
  }

  function mediaImages(): Image[] {
    const readings = dossier.sources.find(({ ref }) => ref === "decodedMedia")?.data as { page: string; elements: { id: string | null; reading?: { images?: { file: string; sha256: string; atSeconds: number }[] } }[] }[] | undefined;
    return (readings ?? []).flatMap(({ page, elements }) => pages.has(page) ? elements.flatMap(({ id, reading }) =>
      (reading?.images ?? []).map(({ file, sha256, atSeconds }) => ({ page, path: file, sha256, description: `Videobeeld ${id ?? ""} op ${atSeconds} s` }))) : []);
  }

  function titleLayoutImages(): Image[] {
    const pictures = dossier.sources.find(({ ref }) => ref === "pageTitleLayoutImages")?.data as { page: string; path: string; sha256: string }[] | undefined;
    return (pictures ?? []).filter(({ page }) => pages.has(page)).map((picture) => ({ ...picture, description: "Bovenkant van pagina en werkgebied bij 1280 pixels" }));
  }

  function untaggedDocumentImages(): Image[] {
    if (!dossier.sources.some(({ ref }) => ref === "documents") || procedure.id !== "1.3.1") return [];
    return [...documents.values()].flatMap(({ label, facts }) => {
      const path = facts?.status === "read" && facts.pdf?.tagged === false ? facts.files.pageImages[0] : undefined;
      return path ? [{ page: label, path, description: "Eerste pagina van de gemeten PDF zonder tags" }] : [];
    });
  }

  function diagramImages(): Image[] {
    const readings = dossier.sources.find(({ ref }) => ref === "diagramThemeContrast")?.data as {
      page: string; alt: string | null; context: string | null; images: { path: string; sha256: string; scheme: string }[];
    }[] | undefined;
    return (readings ?? []).filter(({ page }) => pages.has(page)).flatMap(({ page, alt, context, images }) =>
      images.map((image) => ({ page, ...image, description: `Diagramcontrast · ${image.scheme} · ${alt ?? context ?? ""}` })));
  }

  function focusIndicatorImages(): Image[] {
    const readings = dossier.sources.find(({ ref }) => ref === "keyboardFocusIndicators")?.data as {
      page: string; readings: { name: string; scheme: string; width: number; screenshot: string | null };
    }[] | undefined;
    return (readings ?? []).flatMap(({ page, readings: { name, scheme, width, screenshot } }) => screenshot && pages.has(page)
      ? [{ page, path: screenshot, description: `Focuscontrast · ${scheme} · ${width}px · ${name}` }] : []);
  }

  function graphicLabelImages(): Image[] {
    const readings = dossier.sources.find(({ ref }) => ref === "linkedGraphicLabels")?.data as {
      page: string; control: { name: string }; graphic: { width: number; height: number }; picture: { path: string; sha256: string };
    }[] | undefined;
    return (readings ?? []).toSorted((a, b) => a.graphic.width * a.graphic.height - b.graphic.width * b.graphic.height).flatMap(({ page, control, picture }) => pages.has(page)
      ? [{ page, ...picture, description: `Grafisch tekstlabel · ${control.name}` }] : []);
  }

  function openedImageFiles(): Image[] {
    const readings = dossier.sources.find(({ ref }) => ref === "openedImageAlternatives")?.data as {
      page: string; state: string; path: string[]; picture: { path: string; sha256: string };
    }[] | undefined;
    return (readings ?? []).flatMap(({ page, state, path, picture }) => pages.has(page)
      ? [{ page, ...picture, description: `Afbeelding in ${state} · ${path.join(" > ")}` }] : []);
  }

  function captionedRasterImages(): Image[] {
    const readings = dossier.sources.find(({ ref }) => ref === "rasterCaptionPairs")?.data as {
      page: string; caption: string; picture: { path: string; sha256: string };
    }[] | undefined;
    return (readings ?? []).flatMap(({ page, caption, picture }) => pages.has(page)
      ? [{ page, ...picture, description: `Rasterafbeelding naast bijschrift «${caption}»` }] : []);
  }

  async function artifact(requested: string): Promise<{ path: string; within: string } | null> {
    const path = await realpath(resolve(run.dir, requested)).catch(() => null);
    if (!path) return null;
    const within = relative(await (realRun ??= realpath(run.dir)), path);
    return within && !within.startsWith("..") && !isAbsolute(within) ? { path, within } : null;
  }

  async function attach(image: Image): Promise<string> {
    if (!allowImages) return "Deze beoordeling kan geen beeldbijlagen lezen.";
    const found = await artifact(image.path);
    if (!found?.path.endsWith(".png")) return "Dit beeldbestand is niet opgenomen in deze run.";
    const { path, within } = found;
    const { size } = await stat(path);
    if (size === 0 || size > MAX_IMAGE) return "Dit beeld is te groot voor de bijlage. Vraag een specifieke uitsnede via beelden.";
    const bytes = await readFile(path);
    const digest = sha256(bytes);
    if (image.sha256 && digest !== image.sha256) return "Beeld komt niet overeen met de opgenomen uitsnede.";
    if (!attachedDigests.has(digest)) {
      if (attached.length >= 4) return "Het maximum van vier verschillende beeldbijlagen voor dit criterium is bereikt.";
      attached.push(`data:image/png;base64,${bytes.toString("base64")}`);
      attachedDigests.add(digest);
    }
    return `${image.page} ${image.description}. Bestand ${within}. SHA-256 ${digest}.`;
  }

  return {
    async priority(): Promise<string> {
      if (!allowImages) return "";
      const primary = procedure.id === "1.4.11" ? diagramImages().slice(0, 2)
        : procedure.id === "2.5.3" ? graphicLabelImages().slice(0, 2)
        : procedure.id === "2.4.11" ? backTabImages(true).slice(0, 3)
        : [...captionedRasterImages().slice(0, 2), ...untaggedDocumentImages(), ...titleLayoutImages()].slice(0, 3);
      const readings = [];
      for (const image of primary) readings.push(await attach(image));
      const reading = readings.join("\n");
      if (reading) notes.push(reading);
      return reading;
    },
    async read(input: unknown): Promise<EvidenceContent[]> {
      const request = input as { requests?: unknown } | null;
      if (++calls > readLimit || !Array.isArray(request?.requests)) return [{ type: "inputText", text: `Bundel concrete verzoeken. Het maximum van ${readLimit} inzages is bereikt of de verzoeken ontbreken.` }];
      const output: EvidenceContent[] = [];
      for (const item of request.requests.slice(0, 5)) {
        const { source, page, query = "", offset = 0, width, scheme, hover } = item ?? {};
        if (typeof source !== "string" || (page !== null && !pages.has(page) && !documents.has(page))) continue;
        const term = typeof query === "string" ? query.slice(0, source === "beeldbestand" ? 512 : 150) : "";
        const start = Number.isSafeInteger(offset) && offset > 0 ? Number(offset) : 0;
        let value: string;
        const imageCount = attached.length;
        if (source.startsWith("live:") && page && followups && live < 3) {
          live++;
          const result = await Promise.resolve(followups.request(page, source.slice(5), term, width, scheme, hover)).catch((error: unknown) => ({ error: String(error).split("\n")[0] }));
          if ("record" in result) {
            value = `Verse meting ${result.path} · SHA-256 ${result.sha256}\n${JSON.stringify(result.record.print)}\n${displayExcerpt(JSON.stringify(result.record.result), source === "live:zoom" ? term : "", start)}`;
            if (source === "live:focus") {
              for (const { path, sha256 } of result.record.images) value += "\n" + await attach({ page, path, sha256, description: "actuele focusmeting" });
            }
          } else value = String(result.error);
        } else if (source === "paginatekst" && page) {
          const web = pages.get(page);
          const doc = documents.get(page);
          const found = await artifact(join(web?.dir ?? doc!.dir, "text.txt"));
          value = found ? displayExcerpt(await readFile(found.path, "utf8"), term, start) : "Geen tekstbestand opgenomen.";
        } else if (page && pages.has(page) && PAGE_FILES.has(source)) {
          const found = await artifact(join(pages.get(page)!.dir, PAGE_FILES.get(source)!));
          if (found) {
            const contents = await readFile(found.path, "utf8");
            value = `Bestand ${found.within} · SHA-256 ${sha256(contents)}\n${displayExcerpt(contents, term, start)}`;
          } else value = "Geen meetbestand opgenomen.";
        } else if (source.startsWith("toestand:")) {
          const [, id, kind] = source.split(":");
          const state = states.get(id ?? "");
          const filename = Object.entries(state?.files ?? {}).find(([name, path]) => name === kind || (typeof path === "string" && basename(path) === kind))?.[1];
          const found = typeof filename === "string" && (!page || page === pageOf(state!.url)) ? await artifact(filename) : null;
          if (found?.path.endsWith(".png")) value = await attach({ page: page ?? pageOf(state!.url) ?? "", path: found.path, description: source });
          else if (found && /\.(json|txt|yaml)$/.test(found.path)) {
            const contents = await readFile(found.path, "utf8");
            value = `Bestand ${found.within} · SHA-256 ${sha256(contents)}\n${displayExcerpt(contents, term, start)}`;
          } else value = "Geen overeenkomstig bestand voor die opgenomen toestand.";
        } else if (source === "beelden") {
          const index = (images ??= indexImages()).flatMap(({ page: label, description, path }, i) => (!page || page === label) && (!term || `${description} ${path}`.toLowerCase().includes(term.toLowerCase())) ? [`beeld:${i + 1} ${label} ${description} · ${path}`] : []);
          value = displayExcerpt(index.join("\n") || "Geen bijbehorend beeld opgenomen.", "", start);
        } else if (source === "beeldbestand" && term) {
          const image = (images ??= indexImages()).find((image) => image.path === term && (!page || image.page === page));
          value = image ? await attach(image) : "Dit bestand staat niet tussen de opgenomen beelden van dit criterium.";
        } else if (/^beeld:[1-9]\d*$/.test(source)) {
          const image = (images ??= indexImages())[Number(source.slice(6)) - 1];
          value = image && (!page || image.page === page) ? await attach(image) : "Beeldnummer valt buiten deze pagina of documenten.";
        } else if (dossier.sources.some(({ ref }) => ref === source)) {
          if (!raw) {
            const full = buildDossier(run, procedure);
            raw = { ...full.evidence as Record<string, unknown>, siteStates: full.siteStates };
          }
          const full = raw[source] ?? dossier.sources.find(({ ref }) => ref === source)?.data;
          const matching = page ? pageRows(full, page) : [];
          value = displayExcerpt(JSON.stringify(matching.length ? matching : full) ?? "Geen bestand opgenomen.", term, start);
        } else {
          value = "Kies een dossierbron, paginatekst, beelden of een beschikbaar beeldnummer.";
        }
        const line = `${source}${page ? ` ${page}` : ""}${term ? ` zoekterm ${JSON.stringify(term)}` : ""}\n${value}`;
        notes.push(line);
        output.push({ type: "inputText", text: `ref aanvullendMeetbewijs — ${line}` });
        output.push(...attached.slice(imageCount).map((imageUrl) => ({ type: "inputImage" as const, imageUrl })));
      }
      return output.length ? output : [{ type: "inputText", text: "Geen geldig verzoek voor deze steekproef." }];
    },
    summary: () => notes.join("\n\n"),
    images: () => attached,
    live: !!followups,
    nextRound: () => { calls = 0; },
  };
}
