import type { Candidate } from "./verdict.ts";
import { isNotMeasured, measuredOr } from "./not-measured.ts";
import type { AppearedText, DialogState, Facts, RunData } from "./rundata.ts";
import { colourOnly, pageOfState, radioSets, type RadioSet } from "./extractors.ts";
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

/** A ratio as the report writes it: a decimal comma. */
const ratioNl = (ratio: number): string => String(ratio).replace(".", ",");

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

/**
 * The sources, each with its own prefix: a change in one source leaves the numbers of the others, and so the stamps
 * of their verdicts, as they were. `S-K` is the oldest and keeps its numbers.
 */
const SOURCES: [prefix: string, find: (run: RunData) => SweepCandidate[]][] = [
  ["S-K", submitCandidates],
  ["S-M", buttonCandidates],
  ["S-C", colourOnlyCandidates],
  ["S-G", radioGroupCandidates],
];

/** Every candidate that code found in the sweep, numbered per source: `S-K01`, `S-M01`, `S-C01`, `S-G01` and on. */
export function sweepCandidates(run: RunData): Candidate[] {
  return SOURCES.flatMap(([prefix, find]) => find(run).map((candidate, index) => ({ id: `${prefix}${String(index + 1).padStart(2, "0")}`, ...candidate })));
}
