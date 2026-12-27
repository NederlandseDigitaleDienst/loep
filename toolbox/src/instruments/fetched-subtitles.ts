/**
 * The subtitle files a player fetches by itself while it plays. A player that draws its subtitles over the picture gives the
 * element no text track: what it fetched is then the only place where all the words are.
 */
import type { BrowserContext, Frame, Response } from "playwright";
import { charsetOf, decodeText } from "../lib/documents.ts";
import { FETCHED_SUBTITLES, type PageTrack } from "./listen-media.ts";
import { parseWebVtt, type Timed } from "./methods/listen.ts";

const SUBTITLE_FILE = /\.(srt|vtt)$/i;
const SUBTITLE_TYPE = /text\/vtt|subrip/i;
/** How long a file that the player fetched gets to arrive in full. */
const BODY_LIMIT_MS = 2000;

/** Subtitles of a video service, known by the address they come from: what is fetched there is nothing else. */
interface ServiceSubtitles {
  language: string;
  label: string;
  automatic: boolean;
  /** The address without what differs per visit, such as a signature and a time. */
  src: string;
}

/** YouTube's subtitles: `lang` is their language, `tlang` the one they were translated to, and `kind=asr` says that recognition made them. */
function serviceSubtitles(url: URL): ServiceSubtitles | null {
  if (!/(^|\.)youtube(-nocookie)?\.com$/.test(url.hostname) || url.pathname !== "/api/timedtext") return null;
  const automatic = url.searchParams.get("kind") === "asr";
  const src = new URL(url.origin + url.pathname);
  for (const name of ["v", "lang", "tlang", "kind", "name"]) if (url.searchParams.get(name)) src.searchParams.set(name, url.searchParams.get(name)!);
  return { language: url.searchParams.get("tlang") || url.searchParams.get("lang") || "", label: [url.searchParams.get("name"), automatic ? "automatisch gemaakt" : null].filter(Boolean).join(", "), automatic, src: src.href };
}

/** Whether this is the address of subtitles of a video service. */
export const isServiceSubtitles = (src: string): boolean => URL.canParse(src) && serviceSubtitles(new URL(src)) !== null;

/** The lines of a subtitle file: WebVTT or srt, or the JSON in which YouTube's player gets them. Null when it is none of these. */
export function parseSubtitles(source: string): Timed[] | null {
  if (source.includes("-->")) return parseWebVtt(source);
  let events: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[] | undefined;
  try {
    events = (JSON.parse(source) as { events?: typeof events }).events;
  } catch {
    return null;
  }
  if (!Array.isArray(events)) return null;
  return events
    .map((event) => ({ from: (event.tStartMs ?? 0) / 1000, to: ((event.tStartMs ?? 0) + (event.dDurationMs ?? 0)) / 1000, text: (event.segs ?? []).map((part) => part.utf8 ?? "").join("").replace(/\s+/g, " ").trim() }))
    .filter((cue) => cue.text !== "");
}

/** Listens to what `frame` fetches from now until `stop`. A player in another window fetches its own files. */
export class SubtitleWatch {
  /** Set once a button for subtitles was used: a file that comes after that is subtitles. */
  buttonUsed = false;
  private readonly context: BrowserContext;
  private readonly frame: Frame;
  private readonly fetched = new Map<string, { service: ServiceSubtitles | null; afterButton: boolean; cues: Promise<Timed[] | null> }>();

  constructor(context: BrowserContext, frame: Frame) {
    this.context = context;
    this.frame = frame;
    context.on("response", this.onResponse);
  }

  stop(): void {
    this.context.off("response", this.onResponse);
  }

  /** Whether subtitles came that are certain to be so. */
  async certain(): Promise<boolean> {
    return (await this.tracks("")).some((track) => track.kind === "captions" && (track.cues ?? []).length > 0);
  }

  /** What came, as tracks. `label` names the ones that came after the button. Files in `named` are those of a track of the page. */
  async tracks(label: string, named: ReadonlySet<string> = new Set()): Promise<PageTrack[]> {
    const files = await Promise.all([...this.fetched].map(async ([src, file]) => ({ src, ...file, cues: await file.cues })));
    return files
      // Thumbnails of the time line come as WebVTT too: a file whose cues are addresses of pictures is no subtitle.
      .filter((file) => !named.has(file.src) && !(file.cues?.length && file.cues.every((cue) => /\.(jpe?g|png|webp)(#|\?|$)/i.test(cue.text))))
      // Only what came from a service's address for subtitles, or after the button for them was used, is known to be subtitles; the rest may be chapters or of another video.
      .map(({ src, service, afterButton, cues }) => ({
        kind: service || afterButton ? "captions" : FETCHED_SUBTITLES,
        language: service?.language ?? "",
        label: service?.label || (afterButton ? label : ""),
        src,
        cues,
        ...(service?.automatic ? { automatic: true } : {}),
      }));
  }

  private readonly onResponse = (response: Response): void => {
    let url: URL;
    try {
      if (response.frame() !== this.frame) return;
      url = new URL(response.url());
    } catch {
      // A request of a service worker or of a window that is gone has no frame.
      return;
    }
    const type = response.headers()["content-type"] ?? null;
    const service = serviceSubtitles(url);
    if (!response.ok() || (!service && !SUBTITLE_FILE.test(url.pathname) && !SUBTITLE_TYPE.test(type ?? ""))) return;
    const read = response.body().then((body) => (service ? parseSubtitles : parseWebVtt)(decodeText(body, charsetOf(type)).text), () => null); // empty: a track without cues says that they were not read
    const key = service?.src ?? response.url();
    // A service that answers with nothing gave no subtitles: that is not a file without lines.
    const cues = Promise.race([read, new Promise<null>((resolve) => setTimeout(() => resolve(null), BODY_LIMIT_MS).unref())]).then((lines) => (service && lines?.length === 0 ? null : lines));
    this.fetched.set(key, { service, afterButton: this.fetched.get(key)?.afterButton || this.buttonUsed, cues });
  };
}
