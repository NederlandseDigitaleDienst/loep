/** What a status region hands to a screen reader at once after a change: the whole region, or only what is new in it. */
export interface ReadAtOnce {
  /** The region is read as one (`aria-atomic`, or role status or alert, or an output element), also what did not change. */
  whole: boolean;
  characters: number;
  fields: number;
  options: number;
  buttons: number;
  links: number;
  headings: number;
}

/** A status region that reads much at once, with where and when it was seen. */
export interface MuchRead {
  where: string;
  role: string | null;
  ariaLive: string | null;
  text: string;
  read: ReadAtOnce;
  /** What makes it much. */
  whyNl: string;
}

/**
 * More characters than this at once is much for a message: about twenty seconds of speech, without a way to go back in it.
 * The norm has no limit: a region that reads much is no fault under 4.1.3, and only a reason for a recommendation.
 */
export const MUCH_TEXT = 300;
/** A message can have a way to undo it and one to close it; with more controls it is a part of the page. */
const MESSAGE_BUTTONS = 2;

/**
 * Why a status region reads too much at once to be a message, or null when it does not. Links do not count: a summary of
 * errors has one per field. A log (role log) is meant to read each entry, however long, and a region that is off reads nothing.
 */
export function muchReadNl(message: Pick<StatusMessage, "role" | "ariaLive" | "read">): string | null {
  const { read } = message;
  if (!read || message.role === "log" || message.ariaLive === "off") return null;
  const parts = [
    ...(read.characters > MUCH_TEXT ? [`${read.characters} tekens tekst`] : []),
    ...(read.fields > 0 ? [`${read.fields} ${read.fields === 1 ? "invoerveld" : "invoervelden"}`] : []),
    ...(read.options > 0 ? [`${read.options} ${read.options === 1 ? "keuze" : "keuzes"} uit een lijst`] : []),
    ...(read.buttons > MESSAGE_BUTTONS ? [`${read.buttons} knoppen`] : []),
  ];
  return parts.length > 0 ? `het gebied leest in één keer voor: ${parts.join(", ")}${read.whole ? " (het hele gebied, ook wat niet veranderde)" : ""}` : null;
}

/** The regions among these messages that read much at once. */
export const muchRead = (messages: StatusMessage[]): MuchRead[] =>
  messages.flatMap((message) => {
    const whyNl = muchReadNl(message);
    return whyNl && message.read ? [{ where: message.where, role: message.role, ariaLive: message.ariaLive, text: message.text.slice(0, 120), read: message.read, whyNl }] : [];
  });

/** A message that stood in a status region after a filled-in form was sent (4.1.3). */
export interface StatusMessage {
  text: string;
  /** The role of the region, "status" for an output element; null when only aria-live makes it a region. */
  role: string | null;
  ariaLive: string | null;
  where: string;
  /** How the region was before sending. */
  before: "verborgen" | "leeg" | "andere tekst" | "niet in de pagina" | "nieuw document";
  /** With "verborgen": how, for example "hidden op het gebied". */
  hiddenBefore: string | null;
  /** With "verborgen": the text the hidden region already held in its code. */
  textBefore: string | null;
  /** How much the region reads at once. Absent in older runs. */
  read?: ReadAtOnce;
  /** The focus stands on the region or in it. */
  focusInside: boolean;
}

/** What appeared after a filled-in form was sent, as `statusMessages` in the page reports it. */
export interface MessagesAfterSubmit {
  messages: StatusMessage[];
  /** Visible text that appeared outside every status region. */
  textOutsideRegions: string[];
  /** Where the focus stands after sending, as tag and text. */
  focusAfter: string | null;
}

/**
 * Why a message is a candidate for 4.1.3, or null when it is not. A region that was hidden is
 * the measured case: VoiceOver with Safari said nothing when a hidden region with role status
 * was shown (validatie/voiceover). A region added together with its message is read by part of
 * the assistive technology only, unless it is an alert. The role alone settles neither.
 */
export function whyCandidateNl(message: StatusMessage): string | null {
  if (message.focusInside) return null;
  if (message.before === "verborgen") return `het gebied (rol ${message.role ?? "geen"}${message.ariaLive ? `, aria-live ${message.ariaLive}` : ""}) was voor het versturen verborgen (${message.hiddenBefore}) en werd pas toen zichtbaar`;
  if (message.before === "niet in de pagina" && message.role !== "alert") return `het gebied (rol ${message.role ?? "geen"}${message.ariaLive ? `, aria-live ${message.ariaLive}` : ""}) kwam pas met de melding in de pagina`;
  return null;
}
