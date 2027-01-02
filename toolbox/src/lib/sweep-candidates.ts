import type { Candidate } from "./verdict.ts";
import { type DocumentField, formatNotSaid, headersUnclear } from "./documents.ts";
import { isNotMeasured, measuredOr } from "./not-measured.ts";
import type { AppearedText, DialogState, Facts, PageData, RunData } from "./rundata.ts";
import { colourOnly, helpLinksOf, isRepeatedRegion, landmarkSignature, pageOfState, radioSets, regionOrders, type HelpLink, type RadioSet } from "./extractors.ts";
import { seriesRows } from "./series.ts";
import { orderChange, type OrderChange, type OrderVariant } from "./item-order.ts";
import { STAYS_UNKNOWN_NL } from "../instruments/hover.ts";
import { whyCandidateNl } from "./statusmessages.ts";

/**
 * A measured row in the dossier is read only if the judge notices it among everything else, and a row the procedure
 * sets aside as a kind (what an expander shows, a label next to an icon) is easily set aside whole. A candidate gets a
 * ruling of its own, and a verifier looks again at each one it dismissed. So what code measured as a likely defect
 * for one criterion goes to that judge as a candidate, next to the candidates of the walks.
 */

/** A candidate as the sweep finds it; `sweepCandidates` numbers them per source. */
export type SweepCandidate = Omit<Candidate, "id">;

/**
 * Candidates for 4.1.3 from sending a filled-in form: each message whose region was hidden or not in the page before,
 * with the focus elsewhere. The judge listens to them with `loep session voiceover`: the role alone is no proof that the
 * message is read.
 */
export function submitCandidates(run: RunData): SweepCandidate[] {
  const candidates: SweepCandidate[] = [];
  for (const state of run.siteStates?.states ?? []) {
    if (!state.reached) continue;
    const after = run.stateEvidence?.[state.id]?.timeLimitsAfterSubmit;
    if (!after?.submitted || after.navigated || !after.messages || isNotMeasured(after.messages)) continue;
    const page = pageOfState(run, state)?.label;
    if (!page) continue;
    for (const message of after.messages.messages) {
      const why = whyCandidateNl(message);
      if (!why) continue;
      candidates.push({
        criterion: "4.1.3",
        page,
        where: `"${message.text.slice(0, 80)}" in ${message.where}, na versturen van het ingevulde formulier in toestand ${state.id} (${after.submitControl ?? "verzonden zonder knop"})`,
        evidence: state.files["timeLimitsAfterSubmit"] ? [state.files["timeLimitsAfterSubmit"]] : [],
        noteNl: `De melding verschijnt na versturen, maar ${why}; beluister haar met loep session voiceover.`,
        support: "gemeten",
      });
    }
  }
  return candidates;
}

/** Whether the element at `inner` is the element at `outer` or inside it, both as selector chains. */
const within = (inner: string | null, outer: string): boolean => inner !== null && (inner === outer || inner.startsWith(`${outer} > `) || inner.startsWith(`${outer} >>> `));

/**
 * The texts of a pressed button that are message-shaped for 4.1.3: not told by a status region and without focus on them,
 * and either all that the button did (`tekst verschenen`) or added by the page to a part that it showed or that stood already,
 * like the welcome message a chat adds when it opens. Text the page added together with everything around it (a panel or
 * dialog built on opening) is content and does not count. The trigger's own label ("Menu" that becomes "Sluit menu") is
 * neither a message nor a sign that the part stood already. Null when the button showed none.
 */
function messagesOf(dialog: DialogState): AppearedText[] | null {
  // What appeared and was not read stands in the row of the button; there is no text to make a candidate of.
  const appeared = measuredOr(dialog.appeared, null);
  if (!appeared || dialog.requestBlocked) return null;
  const texts = appeared.texts.filter((text) => !within(text.where, dialog.triggerWhere));
  const silent = texts.filter((text) => text.announced === false && text.via === undefined && !within(appeared.focusAfter, text.where));
  if (dialog.kind?.startsWith("tekst verschenen")) return silent.length > 0 ? silent : null;
  if (!texts.some((text) => text.added !== true)) return null;
  const added = silent.filter((text) => text.added === true);
  return added.length > 0 ? added : null;
}

/**
 * Candidates for 4.1.3 from the buttons the sweep pressed (`dialogs`): text that appeared outside a status region,
 * with the focus elsewhere. The procedure tells the judge to set aside what an expander shows; text the page added
 * after the press is no part of what it showed, and without a candidate it was lost in the row (a chat's welcome).
 * One candidate per place: the same message behind two buttons is one.
 */
export function buttonCandidates(run: RunData): SweepCandidate[] {
  const byPlace = new Map<string, SweepCandidate & { triggers: string[] }>();
  for (const dialog of run.states?.dialogs ?? []) {
    const messages = messagesOf(dialog);
    if (!messages) continue;
    // The longest piece says most: the message, rather than the name of who sent it.
    const first = messages.reduce((longest, text) => (text.text.length > longest.text.length ? text : longest));
    const key = `${dialog.page}|${first.where}|${first.text}`;
    const known = byPlace.get(key);
    if (known) {
      if (!known.triggers.includes(dialog.trigger)) known.triggers.push(dialog.trigger);
      continue;
    }
    const added = first.added === true && !dialog.kind?.startsWith("tekst verschenen");
    byPlace.set(key, {
      criterion: "4.1.3",
      page: dialog.page,
      where: `"${first.text.slice(0, 80)}" in ${first.where}`,
      evidence: dialog.screenshot ? [dialog.screenshot] : [],
      noteNl: added
        ? `Na de knop kwam deze tekst nieuw in de pagina, buiten een voorleesgebied, en de focus ging er niet heen. Ga na of het een bericht is, zoals in een chat.`
        : `Na de knop verscheen deze tekst buiten een voorleesgebied, en de focus ging er niet heen. Ga na of het een melding is of inhoud.`,
      support: "gemeten",
      triggers: [dialog.trigger],
    });
  }
  return [...byPlace.values()].map(({ triggers, where, ...candidate }) => ({ ...candidate, where: `${where}, na de knop ${triggers.map((name) => `"${name}"`).join(" of ")}` }));
}

/** What the sweep saw of the name of the button, in words: one button with two names is no button and a close button. */
function changedNameNl(dialog: DialogState): string {
  const change = measuredOr(dialog.triggerChange, null);
  if (!change) return "";
  const before = `"${change.nameBefore ?? ""}"`;
  if (change.element === "weg") return ` Na het bedienen is de knop ${before} zelf niet meer in beeld.`;
  const after = `"${change.nameAfter ?? ""}"`;
  if (change.element === "zelfde") return ` Het is één knop die eerst ${before} heet en daarna ${after}: er is dus geen aparte sluitknop. Leg beide namen naast R4.`;
  return ` Op de plek van de knop ${before} staat daarna een ander element, ${after}.`;
}

/** How what the button showed was kept out of view, when the text of the page never changed. */
function drawnNl(dialog: DialogState): string {
  const how = new Set((measuredOr(dialog.appeared, null)?.texts ?? []).flatMap((text) => (text.via === "drawn" && text.hiddenBefore ? [text.hiddenBefore] : [])));
  return how.size > 0 ? ` Wat verscheen, stond al in de pagina, maar was niet te zien (${[...how].join(", ")}).` : "";
}

/** Whether one of the states the trigger gives assistive technology changed with the press. */
function toldByAttribute(dialog: DialogState): boolean {
  const before = measuredOr(dialog.triggerState?.before, null);
  const after = measuredOr(dialog.triggerState?.after, null);
  return !!before && !!after && (before.expanded !== after.expanded || before.selected !== after.selected || before.pressed !== after.pressed);
}

/**
 * Candidates for 4.1.2 from the buttons the sweep pressed: a button that showed something, hid it and showed it again,
 * while it reported no other state; and a button that opened a panel and then itself got another name, without a state.
 * The row stands in the dossier among everything else, and a judge read past it, or took the new name for a second button.
 * One candidate per button: the same trigger on the same place of two pages is one.
 */
export function silentExpanderCandidates(run: RunData): SweepCandidate[] {
  const byTrigger = new Map<string, SweepCandidate & { places: string[] }>();
  for (const dialog of run.states?.dialogs ?? []) {
    if (dialog.requestBlocked || toldByAttribute(dialog)) continue;
    const toggles = dialog.kind === "uitklapper" && dialog.stateChanged === false && measuredOr(dialog.appeared, null)?.closesAgain === true;
    // A modal dialog holds the visitor and tells that it is open by being there; a panel beside the page does not.
    const renamed = measuredOr(dialog.triggerChange, null)?.element === "zelfde" && (dialog.kind === "dialoog of zijpaneel" || dialog.kind === "tekst verschenen, niet opnieuw bediend");
    if (!toggles && !renamed) continue;
    const key = `${dialog.triggerWhere}|${dialog.trigger}`;
    const known = byTrigger.get(key);
    const place = `${dialog.page}: ${dialog.triggerWhere}`;
    if (known) {
      known.places.push(place);
      continue;
    }
    const what = toggles ? "De knop toont en verbergt iets, en meldt daarbij geen andere toestand. Ga na of hij een andere toestand meldt (loep ax)." : "De knop laat iets verschijnen en krijgt daarna zelf een andere naam, zonder een toestand te melden. Bedien hem nog een keer: sluit hij ook, dan geldt R4.";
    byTrigger.set(key, { criterion: "4.1.2", page: dialog.page, where: `de knop "${dialog.trigger}" (${dialog.triggerWhere})`, places: [place], evidence: dialog.screenshot ? [dialog.screenshot] : [], noteNl: `${what}${changedNameNl(dialog)}${drawnNl(dialog)}`, support: "gemeten" });
  }
  return [...byTrigger.values()].map(({ places, ...candidate }) => ({ ...candidate, ...(places.length > 1 ? { places } : {}) }));
}

/**
 * Candidates for 4.1.2 from the carousels and sliding rows: one per build. A judge that met such a row ruled on one part,
 * often the dots, and left the wrapper, the arrows and the cards; the ruling asked for here is about all of them.
 */
export function seriesCandidates(run: RunData): SweepCandidate[] {
  return seriesRows(run).map((row) => ({
    criterion: "4.1.2",
    page: row.page,
    where: `de reeks ${row.where}`,
    ...(row.places.length > 1 ? { places: row.places } : {}),
    evidence: row.evidence,
    noteNl: `Een carrousel of schuifreeks met ${row.cardCount} delen. Loop alle onderdelen uit \`series\` na: omhulsel, vorige en volgende, stippen, kaarten en wat daarin te bedienen is.${row.lookAt.length > 0 ? ` Let op: ${row.lookAt.join("; ")}.` : ""}`,
    support: "gemeten",
  }));
}

/**
 * Candidates for 1.1.1 from the picture files a page links to, such as a floor plan or a technical drawing. The file cannot
 * hold an alternative, so all it says has to stand in the link or beside it. A judge saw the sizes in a table and called the
 * drawing covered, while where the parts lie stood nowhere; a ruling of its own asks for the comparison part by part.
 */
export function pictureFileCandidates(run: RunData): SweepCandidate[] {
  return (run.documents ?? []).flatMap(({ label, item, facts }) => {
    if (facts?.status !== "read" || facts.kind !== "image") return [];
    const from = item.linkedFrom.map((link) => ({ text: link.text, page: run.pages.find((page) => page.item.url === link.page)?.label })).sort((a, b) => Number(!a.page) - Number(!b.page))[0];
    return [{
      criterion: "1.1.1",
      page: from?.page ?? label,
      where: `het beeldbestand ${label}${from ? `, achter de link "${from.text}"` : ""}`,
      evidence: facts.files.pageImages.slice(0, 1),
      noteNl: "Dit bestand is zelf een beeld en kan geen tekstalternatief hebben. Noem wat het beeld toont, ook waar de delen liggen, en zoek per deel de tekst bij de link. Alleen een titel of de maten is niet genoeg.",
      support: "gemeten" as const,
    }];
  });
}

/**
 * Candidates for 1.3.1 from what a button revealed: paragraphs that are bold as a whole, one candidate per part. The row
 * stands in the dossier among everything else, and a judge read past two subheadings in the answer to a question.
 */
export function boldInRevealedCandidates(run: RunData): SweepCandidate[] {
  const byPart = new Map<string, Omit<SweepCandidate, "places"> & { places: Set<string> }>();
  for (const dialog of run.states?.dialogs ?? []) {
    const region = measuredOr(dialog.revealed, null);
    if (!dialog.opened || !region || region.boldOnly.length === 0) continue;
    const key = `${dialog.trigger}|${region.boldOnly.join("|")}`;
    const place = `${dialog.page}: ${region.where}`;
    const known = byPart.get(key);
    if (known) known.places.add(place);
    else
      byPart.set(key, {
        criterion: "1.3.1",
        page: dialog.page,
        where: `${region.boldOnly.map((text) => `"${text}"`).join(", ")} in ${region.where}, na de knop "${dialog.trigger}"`,
        places: new Set([place]),
        evidence: dialog.screenshot ? [dialog.screenshot] : [],
        noteNl: "Deze alinea's zijn helemaal vet en geen kop. Ga per alinea na of ze als tussenkop boven een stuk tekst staat.",
        support: "gemeten",
      });
  }
  return [...byPart.values()].map(({ places, ...candidate }) => ({ ...candidate, ...(places.size > 1 ? { places: [...places] } : {}) }));
}

/** At most this many places in one candidate by name: the dossier has the rest. */
const MAX_NAMED = 8;

/**
 * Candidates for 1.3.1 from the pdfs: lines drawn as a heading with another tag, headings drawn as running text, and
 * tables whose header cells are missing or leave open what they belong to. One candidate per document and kind. The
 * counts in the dossier look sound when a heading was never tagged, and a judge passed a long report on them.
 */
export function pdfStructureCandidates(run: RunData): SweepCandidate[] {
  return (run.documents ?? []).flatMap(({ label, facts }) => {
    if (facts?.status !== "read" || !facts.pdf?.tagged) return [];
    const candidate = (rows: { page: number | null; text: string }[], what: string, noteNl: string): SweepCandidate[] => {
      if (rows.length === 0) return [];
      const named = rows.slice(0, MAX_NAMED).map((row) => `${row.page === null ? "" : `pagina ${row.page}: `}"${row.text.slice(0, 80)}"`).join(", ");
      return [{ criterion: "1.3.1", page: label, where: `${what} in ${label}: ${named}${rows.length > MAX_NAMED ? ` en ${rows.length - MAX_NAMED} andere, zie het dossier` : ""}`, evidence: [], noteNl, support: "gemeten" }];
    };
    const tables = facts.tables.map((table) => ({ table, page: table.page, text: table.firstRow.join(" | ") }));
    return [
      ...candidate(facts.pdf.visualHeadings?.notTagged ?? [], "regels die eruitzien als kop en een andere tag hebben", "Groter dan de lopende tekst of helemaal vet, en geen koptag. Bekijk elke pagina en ga per regel na of hij als kop boven een stuk tekst staat."),
      ...candidate(facts.pdf.visualHeadings?.drawnAsText ?? [], "koppen in de tags die eruitzien als lopende tekst", "Deze tekst heeft een koptag en ziet eruit als gewone tekst. Ga na of het een kop is."),
      ...candidate(tables.filter(({ table }) => !table.hasHeader && (table.rows ?? 0) > 1), "tabellen zonder kopcellen", "Bekijk elke tabel. Ga na of ze gegevens bevat die zonder kop niet te begrijpen zijn."),
      ...candidate(tables.filter(({ table }) => headersUnclear(table)), "tabellen met kopcellen zonder richting", "Zowel rijen als kolommen hebben kopcellen, of er zijn meer koprijen, en het bestand zegt niet waar elke kopcel bij hoort. Ga per tabel na of dat uit de plek van de kopcellen duidelijk is."),
    ];
  });
}

/** A ratio as the report writes it: a decimal comma. */
const ratioNl = (ratio: number): string => String(ratio).replace(".", ",");

/** What was measured of the colours and the letters of a pdf and is likely a defect: one candidate per document and kind. */
export function pdfColourCandidates(run: RunData): SweepCandidate[] {
  return (run.documents ?? []).flatMap(({ label, facts }) => {
    if (facts?.status !== "read" || !facts.pdf) return [];
    const { colours, unreadableText } = facts.pdf;
    const candidate = (criterion: string, rows: string[], total: number, what: string, noteNl: string): SweepCandidate[] =>
      rows.length === 0 ? [] : [{ criterion, page: label, where: `${what} in ${label}: ${rows.slice(0, MAX_NAMED).join(", ")}${total > MAX_NAMED ? ` en ${total - MAX_NAMED} andere, zie het dossier` : ""}`, evidence: [], noteNl, support: "gemeten" }];
    const low = colours?.failed.rows.map(({ foreground, background, ratio, required, pages, examples }) => `pagina ${pages[0]}: "${examples[0]!.text.slice(0, 80)}" (${foreground} op ${background}, ${ratioNl(ratio ?? 0)} op 1, nodig ${ratioNl(required)})`) ?? [];
    const links = colours?.linksByColour.rows.filter((link) => link.ratio < 3) ?? [];
    return [
      ...candidate("1.4.3", low, colours?.failed.total ?? 0, "tekst met te weinig contrast", "Elke rij is een combinatie van kleuren, met de eerste plek. Bekijk de pagina en ga na of de tekst onder een uitzondering valt, zoals een logo of versiering."),
      ...candidate("1.4.1", links.map((link) => `pagina ${link.page}: "${link.text.slice(0, 80)}" (${ratioNl(link.ratio)} op 1 met de tekst ernaast)`), links.length, "links in lopende tekst die alleen in kleur verschillen", "Er loopt geen lijn onder en de letters zijn even dik als die ernaast. Bekijk de pagina en ga na of iets anders de link herkenbaar maakt."),
      ...candidate("1.1.1", (unreadableText?.pages ?? []).map((page) => `pagina ${page.page}: in het bestand staat "${page.textLayer.slice(0, 80)}"`), unreadableText?.pages.length ?? 0, "tekst die hulpsoftware niet kan lezen", "De letters zijn goed te zien, en het bestand zegt niet welke letters het zijn. Bekijk de pagina en leg de tekst van het dossier ernaast."),
    ];
  });
}

/** What was read of the form in a pdf and is likely a defect: one candidate per document and kind. */
export function pdfFormCandidates(run: RunData): SweepCandidate[] {
  return (run.documents ?? []).flatMap(({ label, facts }) => {
    const forms = facts?.status === "read" ? facts.pdf?.forms : null;
    if (!facts || !forms) return [];
    const shown = facts.fields.filter((field) => !field.hidden);
    const called = (field: DocumentField): string => `pagina ${field.page}: ${field.label ? `"${field.label.slice(0, 80)}"` : `veld "${field.name ?? field.id}" zonder tekst erbij`}`;
    const candidate = (criterion: string, rows: string[], what: string, noteNl: string): SweepCandidate[] =>
      rows.length === 0 ? [] : [{ criterion, page: label, where: `${what} in ${label}: ${rows.slice(0, MAX_NAMED).join(", ")}${rows.length > MAX_NAMED ? ` en ${rows.length - MAX_NAMED} andere, zie het dossier` : ""}`, evidence: [], noteNl, support: "gemeten" }];
    const fields = (criterion: string, which: (field: DocumentField) => boolean, what: string, noteNl: string): SweepCandidate[] => candidate(criterion, shown.filter(which).map(called), what, noteNl);
    return [
      ...fields("3.3.2", (field) => field.label === null && !field.labelNotMeasured && !field.readOnly, "velden zonder zichtbaar label", "Loep vond geen tekst bij het veld. Bekijk de pagina en ga na of iets anders zegt wat erin moet."),
      ...fields("3.3.2", (field) => Boolean(field.requiredNotSaid), "verplichte velden zonder aanduiding", "Het bestand zegt dat het veld verplicht is. De tekst bij het veld en zijn naam zeggen dat niet. Ga na of een zin elders in het document het zegt."),
      ...fields("3.3.2", formatNotSaid, "velden die een vorm eisen die er niet bij staat", "Een script keurt een andere vorm af. Ga na of de vorm ergens te lezen is voordat iemand iets invult."),
      ...candidate("3.3.2", forms.groups.filter((group) => group.question === null && !group.questionNotMeasured).map((group) => `pagina ${group.page}: ${group.options.map((option) => `"${option.slice(0, 40)}"`).join(", ")}`), "keuzes zonder vraag erboven", "Bekijk de pagina en ga na of duidelijk is waar de keuze over gaat."),
      ...fields("3.3.1", (field) => field.check?.tells === "nothing" || field.check?.tells === "colourOnly", "velden die invoer afkeuren zonder tekst", "Het script weigert een waarde of geeft het veld een kleur, en zegt niets. Lees het script in het dossier."),
      ...fields("4.1.2", (field) => !field.name, "velden zonder naam", "Hulpsoftware leest alleen de soort veld voor. Bekijk de pagina en neem de tekst bij het veld over."),
      ...fields("4.1.2", (field) => Boolean(field.nameSaysNothing), "velden met een naam die een programma heeft ingevuld", "Leg de naam naast de tekst bij het veld."),
      ...fields("4.1.2", (field) => Boolean(field.looksLikeCheckbox), "velden die eruitzien als een vakje om aan te kruisen", "Het is in het bestand een knop of een tekstveld. Bekijk de pagina en ga na of iemand er een keuze mee maakt."),
      ...fields("2.1.1", (field) => Boolean(field.onlyOnMouse), "velden en knoppen met een script dat alleen op de muis reageert", "Ga na wat het script doet en of dat ook zonder muis te bereiken is."),
      ...candidate("2.4.3", forms.tabOrder.filter((order) => order.back.length > 0 && order.setBy !== "file").map((order) => `pagina ${order.page}: ${order.back.slice(0, 3).join("; ")}`), "pagina's waar Tab terugspringt", "Bekijk de pagina en loop de velden na in de volgorde van het dossier."),
    ];
  });
}

/** Repeated items that differ only in colour (1.4.1), one candidate per row of `colourOnly` in the dossier. */
export function colourOnlyCandidates(run: RunData): SweepCandidate[] {
  const report = colourOnly(run, "1.4.1") as { groups?: { selector: string; members: { text: string; place: string }[]; ratio: number; screenshot: string | null; seenIn: string[] }[] };
  const labels = new Set(run.pages.map((page) => page.label));
  const states = new Map((run.siteStates?.states ?? []).map((state) => [state.id, state]));
  const pageOf = (place: string): string | null => {
    if (labels.has(place)) return place;
    const state = states.get(place);
    return state ? (pageOfState(run, state)?.label ?? null) : null;
  };
  return (report.groups ?? []).flatMap((row): SweepCandidate[] => {
    const page = [...row.members.map((member) => member.place), ...row.seenIn].map(pageOf).find((label) => label !== null);
    if (!page) return [];
    const examples = [...new Set(row.members.map((member) => member.text).filter(Boolean))].slice(0, 3);
    return [
      {
        criterion: "1.4.1",
        page,
        where: `${row.selector}${examples.length > 0 ? ` (${examples.map((text) => `"${text.slice(0, 40)}"`).join(", ")})` : ""}, in ${row.seenIn.join(", ")}`,
        evidence: row.screenshot ? [row.screenshot] : [],
        noteNl: `Deze onderdelen zijn gelijk in tekst, naam, vorm en maat en verschillen alleen in kleur (het dichtste paar ${ratioNl(row.ratio)} op 1). Ga na wat de kleur zegt en of dat ook ergens anders staat.`,
        support: "gemeten",
      },
    ];
  });
}

const optionName = (option: RadioSet["options"][number]): string => (option.labelText || option.ariaLabel || option.text || option.ax?.name || "").replace(/\s+/g, " ").trim();

/** What is wrong with the group around a choice, as the candidate says it. */
function groupProblemNl({ group, choicesInGroup, named, names }: RadioSet): string {
  if (!group) return "er staat geen groep omheen";
  const problem = named === null ? "of de groep eromheen een naam heeft, was bij de meting niet vast te stellen" : choicesInGroup > 1 ? "de dichtstbijzijnde groep staat om meer dan één keuze" : "de dichtstbijzijnde groep heeft geen naam";
  return names.length > 0 ? `${problem}. Namen van groepen eromheen, van binnen naar buiten: ${names.map((name) => `"${name.slice(0, 120)}"`).join(", ")}` : problem;
}

/**
 * Radio buttons on screen that are one choice without a group that names it (1.3.1), on every page and in every reached
 * state. The judge decides: the question can stand in every label. Choices with the same answers and the same problem
 * are one candidate, whatever their name attribute, and `places` names every one: they can be different questions. A
 * state leaves out only what its own page has: two states can ask different questions in the same place.
 */
export function radioGroupCandidates(run: RunData): SweepCandidate[] {
  const states = (run.siteStates?.states ?? []).filter((state) => state.reached);
  const sources: { page: string | undefined; state: string | null; facts: Facts | undefined; screenshot: string | null }[] = [
    ...run.pages.map((page) => ({ page: page.label, state: null, facts: page.facts, screenshot: `${page.dir}/screenshot-light.png` })),
    ...states.map((state) => ({ page: pageOfState(run, state)?.label, state: state.id, facts: run.stateEvidence?.[state.id]?.facts, screenshot: state.files.screenshotFullPage ?? state.files.screenshot ?? null })),
  ];
  const choices = sources.flatMap(({ page, state, facts, screenshot }) =>
    page === undefined || !facts?.controls
      ? []
      : radioSets(facts, (control) => control.visible)
          .filter((set) => set.options.length > 1)
          .map((set) => {
            const answers = set.options.map(optionName);
            const where = set.options[0]!.path.join(" >>> ");
            return { set, answers, page, state, screenshot, where, same: JSON.stringify([page, where, set.options[0]!.name, answers]) };
          }),
  );
  const onPage = new Map(choices.filter((choice) => choice.state === null).map((choice) => [choice.same, choice.set.named]));
  const found = new Map<string, typeof choices>();
  for (const choice of choices) {
    if (choice.set.named) continue;
    // Behind an open dialog the group is unknown; what the page itself said about it counts.
    if (choice.state !== null && onPage.has(choice.same) && (choice.set.named === null || onPage.get(choice.same) === false)) continue;
    const key = JSON.stringify([groupProblemNl(choice.set), choice.answers]);
    found.set(key, [...(found.get(key) ?? []), choice]);
  }
  return [...found.values()].map((alike) => {
    const first = alike[0]!;
    const places = alike.map(({ page, state, where }) => `${page}${state ? ` in toestand ${state}` : ""}: ${where}`);
    const shown = first.answers.filter(Boolean).slice(0, 4).map((name) => `"${name.slice(0, 40)}"`).join(", ");
    return {
      criterion: "1.3.1",
      page: first.page,
      where: `${first.answers.length} keuzerondjes${shown ? ` (${shown}${first.answers.length > 4 ? ", ..." : ""})` : ""}, ${places[0]}${places.length > 1 ? `, en op ${places.length - 1} andere ${places.length > 2 ? "plekken" : "plek"} (zie places)` : ""}`,
      ...(places.length > 1 ? { places } : {}),
      evidence: first.screenshot ? [first.screenshot] : [],
      noteNl: `Deze keuzerondjes zijn samen één keuze, maar ${groupProblemNl(first.set)}. Ga na welke vraag erbij staat en of een groep eromheen of elk label die vraag noemt.${places.length > 1 ? " De vraag kan per plek verschillen." : ""}`,
      support: first.set.named === null ? "afgeleid" : "gemeten",
    };
  });
}

const quotedNl = (names: string[], most = 4): string => `${names.slice(0, most).map((name) => `"${name.slice(0, 60)}"`).join(", ")}${names.length > most ? ` en ${names.length - most} andere` : ""}`;
const pagesNl = (pages: string[]): string => `${pages.slice(0, 6).join(", ")}${pages.length > 6 ? ` en ${pages.length - 6} andere` : ""}`;

/** The pages that can be compared with each other: with the facts of the sweep, and not an embedded window, which is no page of its own. */
const comparablePages = (run: RunData): PageData[] => run.pages.filter((page) => page.item.kind !== "embedded" && page.facts?.links && page.facts.controls);
/** The screenshots of the first page on each side of a comparison. */
const shotsOf = (run: RunData, sides: string[][]): string[] => sides.flatMap(([first]) => run.pages.filter((page) => page.label === first).map((page) => `${page.dir}/screenshot-light.png`));

/** A navigation whose items change places between pages: in its region of the page, or in what a component shows when it is open. */
interface MovedNavigation {
  whereNl: string;
  change: OrderChange;
  /** The same change seen elsewhere, such as in the menu of the narrow window. */
  also: string[];
}

const movedNavigations = (run: RunData): MovedNavigation[] => {
  const found: MovedNavigation[] = [];
  const add = (whereNl: string, variants: OrderVariant[]): void => {
    const change = orderChange(variants);
    if (!change) return;
    // One menu, seen in the wide and in the narrow window: one candidate, with both places.
    const known = found.find((entry) => entry.change.moved.length === change.moved.length && entry.change.moved.every((item) => change.moved.includes(item)));
    if (known) known.also.push(whereNl);
    else found.push({ whereNl, change, also: [] });
  };
  for (const [region, variants] of [...regionOrders({ pages: comparablePages(run) })].sort(([a], [b]) => a.localeCompare(b))) add(region, variants);
  for (const state of run.siteStates?.states ?? []) {
    if (!state.reached || state.kind !== "component") continue;
    const opened = (state.perPageType ?? []).filter((row) => row.reached).flatMap((row): OrderVariant[] => {
      const page = pageOfState(run, { url: row.url })?.label;
      return page ? [{ items: row.opened, pages: [page] }] : [];
    });
    add(`het geopende onderdeel ${state.id}`, opened);
  }
  return found;
};

const changeNl = ({ moved, usual, other }: OrderChange): string => `Op ${pagesNl(other.pages)} staat ${quotedNl(moved, 2)} op een andere plek tussen dezelfde items dan op ${pagesNl(usual.pages)}`;

/**
 * Navigation whose shared items stand in another order on some pages (3.2.3), one candidate per navigation. The code
 * knows this for certain; whether the region is navigation that comes back, and not the content of the page, is for the judge.
 */
export function orderCandidates(run: RunData): SweepCandidate[] {
  const found = movedNavigations(run).map(({ whereNl, change, also }): SweepCandidate => {
    const sides = [change.usual.pages, change.other.pages];
    return {
      criterion: "3.2.3",
      page: change.other.pages[0]!,
      where: `${quotedNl(change.moved)} in ${whereNl}`,
      ...(also.length > 0 ? { places: [whereNl, ...also] } : {}),
      evidence: shotsOf(run, sides),
      noteNl: `${changeNl(change)}. Ga na of dit navigatie is die op meer pagina's terugkomt. Dat een item de huidige pagina aanwijst, maakt een andere plek niet goed.`,
      support: "gemeten",
      sides,
    };
  });
  // The regions of the page themselves, such as the search before the menu on one page and after it on another.
  const areas = new Map<string, OrderVariant>();
  for (const page of comparablePages(run)) {
    const items = (page.facts.landmarks ? landmarkSignature(page.facts) : "").split(" | ").filter((item) => /^(banner|navigation|search|contentinfo)\b/.test(item));
    const known = areas.get(items.join(" | "));
    if (known) known.pages.push(page.label);
    else areas.set(items.join(" | "), { items, pages: [page.label] });
  }
  const change = orderChange([...areas.values()], () => true);
  if (change) {
    const sides = [change.usual.pages, change.other.pages];
    found.push({ criterion: "3.2.3", page: change.other.pages[0]!, where: `paginagebieden ${change.moved.slice(0, 4).join(", ")}`, evidence: shotsOf(run, sides), noteNl: `${changeNl(change)}. Ga na of deze gebieden op het scherm ook van plaats wisselen.`, support: "gemeten", sides });
  }
  return found;
}

/**
 * Help that stands in another place on some pages (3.2.6): an item of a navigation that changed places and points at
 * help, and a help link that no region has in common between two pages, such as the header on the one and the footer on
 * the other. A mention in the running text next to a fixed place in the header or footer is none.
 */
export function helpCandidates(run: RunData): SweepCandidate[] {
  const help = helpLinksOf({ ...run, pages: comparablePages(run) });
  const helpNames = new Set(help.map((row) => row.name.slice(0, 40)));
  const inOrder = movedNavigations(run).flatMap(({ whereNl, change, also }): SweepCandidate[] => {
    const moved = change.moved.filter((item) => helpNames.has(item.slice(0, 40)));
    if (moved.length === 0) return [];
    const sides = [change.usual.pages, change.other.pages];
    return [{ criterion: "3.2.6", page: change.other.pages[0]!, where: `${quotedNl(moved)} in ${whereNl}`, ...(also.length > 0 ? { places: [whereNl, ...also] } : {}), evidence: shotsOf(run, sides), noteNl: `${changeNl({ ...change, moved })}. Ga na of dit een hulpmiddel is.`, support: "gemeten", sides }];
  });
  const byMechanism = new Map<string, HelpLink[]>();
  for (const row of help) {
    const key = JSON.stringify([row.name, row.href]);
    byMechanism.set(key, [...(byMechanism.get(key) ?? []), row]);
  }
  const elsewhere = new Map<string, { names: string[]; regions: [string, string]; sides: string[][] }>();
  for (const rows of byMechanism.values()) {
    const regionsOf = new Map<string, Set<string>>();
    for (const row of rows) for (const page of row.pages) regionsOf.set(page, (regionsOf.get(page) ?? new Set()).add(row.region ?? "buiten elk gebied"));
    // The usual place: the region that has it on the most pages, of those that come back on every page.
    const usual = rows.filter((row) => isRepeatedRegion(row.region)).sort((a, b) => b.pages.length - a.pages.length)[0];
    if (!usual) continue;
    const others = [...regionsOf].filter(([, regions]) => !regions.has(usual.region!));
    if (others.length === 0) continue;
    const other = [...new Set(others.flatMap(([, regions]) => [...regions]))].sort().join(", ");
    const sides = [usual.pages, others.map(([page]) => page)];
    // A block with a telephone number and an address moves as one: one candidate.
    const key = JSON.stringify([usual.region, other, sides]);
    const known = elsewhere.get(key);
    if (known) known.names.push(usual.name);
    else elsewhere.set(key, { names: [usual.name], regions: [usual.region!, other], sides });
  }
  return [
    ...inOrder,
    ...[...elsewhere.values()].map(({ names, regions, sides }): SweepCandidate => ({
      criterion: "3.2.6",
      page: sides[1]![0]!,
      where: `${quotedNl([...new Set(names)])} in ${regions[1]}`,
      evidence: shotsOf(run, sides),
      noteNl: `Op ${pagesNl(sides[1]!)} staat dit in ${regions[1]}, op ${pagesNl(sides[0]!)} in ${regions[0]}. Ga na of het hetzelfde hulpmiddel is en of de plek op het scherm verschilt.`,
      support: "gemeten",
      sides,
    })),
  ];
}

/** Reasons the probe gave that say the text did not come from pointing: the page changed by itself, or the element only changed its own text. */
const NOT_FROM_POINTING = new Set<string>([STAYS_UNKNOWN_NL.notAgain, STAYS_UNKNOWN_NL.ownTextOnly]);

/** Text with its numbers left open: a clock says "9:58" at one control and "9:55" at the next. */
const withoutNumbers = (text: string): string => text.replace(/\d+/g, "#");

/**
 * The texts that the page changes by itself: one that did not come back on pointing again, such as a clock, and one that
 * showed at several controls and stayed without the pointer, such as a block of news that moves on. On focus the probe
 * has no such reason, and the text is known by what it did on hover, anywhere in the run.
 */
function changingByItself(rows: { control: string; newContent: string; staysUnknownNl?: string | null }[]): Set<string> {
  const byText = new Map<string, { controls: Set<string>; reasons: Set<string> }>();
  for (const row of rows) {
    const key = withoutNumbers(row.newContent);
    const known = byText.get(key) ?? { controls: new Set<string>(), reasons: new Set<string>() };
    byText.set(key, known);
    known.controls.add(row.control);
    if (row.staysUnknownNl) known.reasons.add(row.staysUnknownNl);
  }
  return new Set([...byText].filter(([, { controls, reasons }]) => controls.size > 1 && (reasons.has(STAYS_UNKNOWN_NL.notAgain) || reasons.has(STAYS_UNKNOWN_NL.stayedAway))).map(([key]) => key));
}

/**
 * Content that appears on hover or focus and breaks one of the requirements of 1.4.13 the probe measures: Escape does not
 * close it, or it goes away when the pointer moves onto it. One candidate per requirement and content, so each gets a
 * ruling: a finding that named only Escape left the other half unsaid while the dossier had both. The same content on
 * more pages, widths and states is one. Whether it covers anything, which decides on Escape, is for looking.
 */
export function hoverCandidates(run: RunData): SweepCandidate[] {
  const rows = run.states?.hover ?? [];
  const same = (a: (typeof rows)[number], b: (typeof rows)[number]): boolean => a.page === b.page && a.control === b.control && a.state === b.state && a.viewport === b.viewport;
  const byItself = changingByItself(rows);
  const counts = rows.filter((row) => row.newContent !== "" && !byItself.has(withoutNumbers(row.newContent)) && !rows.some((other) => same(row, other) && NOT_FROM_POINTING.has(other.staysUnknownNl ?? "")));
  const states = new Map((run.siteStates?.states ?? []).map((state) => [state.id, state]));
  const labels = new Set(run.pages.map((page) => page.label));
  const pageOf = (row: (typeof rows)[number]): string | null => {
    const state = states.get(row.state ?? row.page);
    return labels.has(row.page) ? row.page : state ? (pageOfState(run, state)?.label ?? null) : null;
  };
  const ASPECTS = [
    { aspect: "escape", broken: (row: (typeof rows)[number]) => row.dismissedByEscape === false, noteNl: "Escape sluit deze content niet. Ga na of ze tekst of bediening bedekt en geen invoerfout meldt: dan is dat een gebrek." },
    { aspect: "pointer", broken: (row: (typeof rows)[number]) => row.trigger === "hover" && row.staysWhenPointerMovesOntoIt === false, noteNl: "Deze content verdwijnt als de muis van het element naar de content beweegt. Dat staat los van Escape: een bevinding noemt beide als beide zo zijn." },
  ] as const;
  return ASPECTS.flatMap(({ aspect, broken, noteNl }) => {
    const byContent = new Map<string, SweepCandidate & { places: string[] }>();
    for (const row of counts.filter(broken)) {
      const page = pageOf(row);
      if (!page) continue;
      const place = `${row.state ?? row.page}: ${row.control}, bij ${row.trigger === "hover" ? "aanwijzen" : "focus"}${row.viewport ? ", smal venster" : ""}`;
      const known = byContent.get(row.newContent);
      if (known) known.places.push(place);
      else byContent.set(row.newContent, { criterion: "1.4.13", page, where: `"${row.newContent.slice(0, 80)}" bij ${row.control}`, places: [place], evidence: row.screenshot ? [row.screenshot] : [], noteNl, support: "gemeten", aspect });
    }
    return [...byContent.values()].map(({ places, ...candidate }): SweepCandidate => ({ ...candidate, ...(places.length > 1 ? { places } : {}) }));
  });
}

/**
 * The sources, each with its own prefix: a change in one source leaves the numbers of the others, and so the stamps
 * of their verdicts, as they were. `S-K` is the oldest and keeps its numbers.
 */
const SOURCES: [prefix: string, find: (run: RunData) => SweepCandidate[]][] = [
  ["S-K", submitCandidates],
  ["S-M", buttonCandidates],
  ["S-C", colourOnlyCandidates],
  ["S-G", radioGroupCandidates],
  ["S-V", orderCandidates],
  ["S-H", helpCandidates],
  ["S-A", hoverCandidates],
  ["S-T", silentExpanderCandidates],
  ["S-B", pictureFileCandidates],
  ["S-U", boldInRevealedCandidates],
  ["S-P", pdfStructureCandidates],
  ["S-Q", pdfColourCandidates],
  ["S-F", pdfFormCandidates],
  ["S-W", seriesCandidates],
];

/** Every candidate that code found in the sweep, numbered per source: `S-K01`, `S-M01`, `S-C01`, `S-G01`, `S-V01`, `S-H01`, `S-A01`, `S-T01`, `S-B01`, `S-U01`, `S-P01`, `S-Q01`, `S-F01`, `S-W01` and on. */
export function sweepCandidates(run: RunData): Candidate[] {
  return SOURCES.flatMap(([prefix, find]) => find(run).map((candidate, index) => ({ id: `${prefix}${String(index + 1).padStart(2, "0")}`, ...candidate })));
}
