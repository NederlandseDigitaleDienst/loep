import { STATUS_CODES } from "node:http";
import { isClaude, type Backend } from "./backend.ts";
import { bare400 } from "./model-gate.ts";

/*
 * Not every error of an agent is an outage of the model. A limit of the subscription, a 5xx or a time-out
 * is the service: the workflow counts such an agent as no attempt, and after a few in a row it pauses. A
 * context that ran full, or the maximum number of turns, is the agent itself, and a heavy page, or a page
 * that makes the agent read a lot, can bring that about. Such an agent did attempt its task, and a pause
 * would wait for a model that works (#915).
 *
 * Only what the service itself says counts: the subtype and the status of the result of claude, the
 * name and the status of an error event of opencode. The text of an error is read only for a context
 * that ran full, which neither says by a status of its own. What cannot be placed stays an outage, as
 * before: a pause too many costs time, a task skipped on a model that was down costs a verdict.
 */

/** The subtypes of a result of claude that end a session on a limit of the session itself. */
const OWN_LIMITS: Record<string, string> = {
  error_max_turns: "de agent bereikte het maximum aantal beurten",
  error_max_budget_usd: "de agent bereikte het maximum van zijn budget",
  error_max_structured_output_retries: "de agent gaf te vaak geen antwoord in de vorm die gevraagd was",
};

/** What opencode names an error of the session itself. */
const OWN_ERRORS: Record<string, string> = {
  ContextOverflowError: "de context van de agent liep vol",
  MessageOutputLengthError: "het antwoord van de agent werd te lang",
};

/** A status of the service: too many requests, a time-out, or an error on its side. */
const serviceStatus = (status: unknown): boolean => typeof status === "number" && (status === 408 || status === 429 || status >= 500);

/** A context that ran full, as Anthropic, OpenAI-compatible providers and opencode say it. */
const CONTEXT_TEXT = /prompt is too long|context.?window|context.?limit|context.?length|model_context_window_exceeded|maximum context|context.?overflow|input is too long/i;

const CONTEXT_NL = "de context van de agent liep vol";
const EMPTY_NL = "de agent gaf een leeg antwoord nadat hij werk deed";
/** Everything the model may write in one turn went to thinking: another start with the same task often ends the same way. */
const THOUGHT_NL = "de agent dacht na tot zijn antwoord vol was en schreef niets";

interface Event {
  type?: unknown;
  subtype?: unknown;
  is_error?: unknown;
  result?: unknown;
  api_error_status?: unknown;
  message?: { content?: unknown };
  part?: { text?: unknown; reason?: unknown };
  error?: unknown;
}

const parse = (line: string): Event | null => {
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed !== null && typeof parsed === "object" ? (parsed as Event) : null;
  } catch {
    return null;
  }
};

/** An error of the model, placed: the service, or the agent itself with the reason in Dutch. */
type Placed = { by: "service" } | { by: "agent"; reasonNl: string } | null;

function placeText(text: string, status: unknown): Placed {
  if (serviceStatus(status)) return { by: "service" };
  // Before the words of a service: "context limit reached" is about the context, not about a limit of the service.
  if (status === 413 || CONTEXT_TEXT.test(text)) return { by: "agent", reasonNl: CONTEXT_NL };
  // Busy, limited or gone, and everything else that cannot be placed: the service, as before.
  return { by: "service" };
}

function placeClaude(event: Event): Placed {
  if (event.type !== "result") return null;
  const subtype = typeof event.subtype === "string" ? event.subtype : "";
  const own = OWN_LIMITS[subtype];
  if (own !== undefined) return { by: "agent", reasonNl: own };
  if (event.is_error !== true) return null;
  return placeText(typeof event.result === "string" ? event.result : "", event.api_error_status);
}

function placeOpencode(event: Event): Placed {
  if (event.type !== "error") return null;
  const error = (event.error !== null && typeof event.error === "object" ? event.error : {}) as { name?: unknown; message?: unknown; data?: { message?: unknown; statusCode?: unknown; isRetryable?: unknown } };
  const name = typeof error.name === "string" ? error.name : "";
  const own = OWN_ERRORS[name];
  if (own !== undefined) return { by: "agent", reasonNl: own };
  if (error.data?.isRetryable === true) return { by: "service" };
  const message = [error.data?.message, error.message, typeof event.error === "string" ? event.error : undefined].filter((text): text is string => typeof text === "string").join(" ");
  return placeText(message, error.data?.statusCode);
}

/** Whether a line shows the agent at work: a tool it used. */
function worked(backend: Backend, event: Event): boolean {
  if (!isClaude(backend)) return event.type === "tool_use";
  const content = event.message?.content;
  return Array.isArray(content) && content.some((block) => block !== null && typeof block === "object" && (block as { type?: unknown }).type === "tool_use");
}

/**
 * Why an agent ended without an answer through a fault of its own, or null when it gave an answer or the
 * service failed. With a reason the agent counts as an attempt without a result; with null, what holds
 * now holds: an answer is an answer, and no answer is an outage of the model. `code` is the exit code of
 * the process: an empty answer counts only from a process that ended by itself.
 */
export function ownFailureOf(backend: Backend, output: string, code: number | null = 0): string | null {
  let ownNl: string | null = null;
  let service = false;
  let didWork = false;
  let answer = "";
  /** What the model wrote in its last turn; opencode gives every turn a step of its own. */
  let lastTurn = "";
  let ended = false;
  let finish: unknown = null;
  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    const event = parse(line);
    if (event === null) continue;
    didWork ||= worked(backend, event);
    const placed = isClaude(backend) ? placeClaude(event) : placeOpencode(event);
    if (placed?.by === "service") service = true;
    else if (placed?.by === "agent") ownNl ??= placed.reasonNl;
    if (isClaude(backend) && event.type === "result") {
      ended = true;
      if (typeof event.result === "string") answer = event.result;
    }
    if (!isClaude(backend) && event.type === "text" && typeof event.part?.text === "string") {
      answer = event.part.text;
      lastTurn += event.part.text;
    }
    if (!isClaude(backend) && event.type === "step_start") lastTurn = "";
    if (!isClaude(backend) && event.type === "step_finish") finish = event.part?.reason;
  }
  // One sign of the service is enough: the service then failed, whatever else the agent ran into.
  if (service) return null;
  if (ownNl !== null) return ownNl;
  // An empty answer after work: the agent stopped by itself, the model answered all the time. claude closes with a
  // result; without one the process broke off, and that can be anything. opencode closes the last step of a model
  // that finished with "stop" or "length"; a stream that broke off mid-answer ends on another reason, or on none.
  // A process that was killed, or ended on an error code, can be anything too.
  const closed = isClaude(backend) ? ended : finish === "stop" || finish === "length";
  // Cut off on its length without a word: a sentence from an earlier turn ("I'll read the task file first") is no answer.
  if (didWork && !isClaude(backend) && finish === "length" && lastTurn.trim() === "" && code === 0) return THOUGHT_NL;
  if (didWork && answer.trim() === "" && closed && code === 0) return EMPTY_NL;
  return null;
}

/** What the workflow gets from an agent that failed through a fault of its own: an answer, so it counts as an attempt. */
export const ownFailureAnswerNl = (reasonNl: string): string => `geen resultaat: ${reasonNl}`;

/** An outage of the model that ended a turn: what the service said, and whether the model answered in the turn before it. */
export interface ModelOutage {
  whyNl: string;
  answered: boolean;
}

/** What the service says stays so until a person does something, such as a key that expired: waiting does not help. */
const forAPerson = (error: unknown, status: unknown, message: string): boolean =>
  // A 400 that does not say what was wrong comes from a balancer whose model is gone, and passes like any outage.
  (typeof status === "number" && status >= 400 && status < 500 && !serviceStatus(status) && !(status === 400 && bare400(message))) || (error as { name?: unknown } | null | undefined)?.name === "ProviderAuthError";

/** The status only, never the words of the service: those can repeat a key. They are in the transcript. */
const serviceNl = (status: unknown): string => {
  if (typeof status !== "number") return "een fout zonder nummer";
  const name = STATUS_CODES[status];
  return `fout ${String(status)}${name === undefined ? "" : ` (${name})`}`;
};

/**
 * The outage of the model a turn of the regie ended on, or null when she ended it herself or failed by
 * herself. The last thing that happened decides: a model that failed once and answered after that was no
 * reason to stop. Unlike for an agent of the waves, an error that needs a person is no outage here,
 * because loep waits for one to pass.
 */
export function outageOf(backend: Backend, output: string): ModelOutage | null {
  let whyNl: string | null = null;
  let answered = false;
  for (const line of output.split("\n")) {
    const event = line.trim() === "" ? null : parse(line);
    if (event === null) continue;
    const claude = isClaude(backend);
    const placed = claude ? placeClaude(event) : placeOpencode(event);
    if (placed !== null) {
      const status = claude ? event.api_error_status : (event.error as { data?: { statusCode?: unknown } } | null | undefined)?.data?.statusCode;
      const message = claude ? event.result : (event.error as { data?: { message?: unknown } } | null | undefined)?.data?.message;
      whyNl = placed.by === "service" && !forAPerson(event.error, status, typeof message === "string" ? message : "") ? serviceNl(status) : null;
    } else if (worked(backend, event) || (claude ? event.type === "result" : event.type === "text")) {
      answered = true;
      whyNl = null;
    }
  }
  return whyNl === null ? null : { whyNl, answered };
}
