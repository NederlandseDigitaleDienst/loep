import type { Page, Request } from "playwright";
import type { Blockade } from "../session/blockade.ts";

/*
 * How fast loep asks a site for the pictures of a page. The pace of a run spaces navigations, and one page with a
 * hundred and fifty photos still asked for all of them within half a second. So a picture waits here for its turn:
 * at most `PICTURES_AT_ONCE` to one origin, for all pages of this process together, and after a 429 of that origin
 * no more than `PICTURES_AFTER_429` a second. Nothing is left out. The time a picture waits here is not the time of
 * the site, so what waits for the page to be quiet does not count it (settle.ts).
 */

/** What a browser itself keeps to over HTTP/1.1. */
export const PICTURES_AT_ONCE = 6;
export const PICTURES_AFTER_429 = 20;
/** A picture that takes longer gives its place away: a server that never answers one must not hold the rest. */
export const PLACE_MS = 2000;
/** How much longer a page may take, at most, because its pictures waited here. */
export const MAX_QUEUED_MS = 45_000;

interface Waiting {
  /** Whether the site is asked nothing now, or nobody wants the picture any more: then it does not wait for a place. */
  skip: () => boolean;
  /** Whether the origin answered 429 in this run. */
  slowed: () => boolean;
  go: (leave: () => void) => void;
}

export class PictureQueue {
  private readonly origins = new Map<string, { busy: number; next: number; timer: NodeJS.Timeout | null; waiting: Waiting[] }>();

  /** Wait for a place at this origin; the function that comes back gives it free, and may be called more than once. */
  turn(origin: string, skip: () => boolean, slowed: () => boolean): Promise<() => void> {
    const place = this.origins.get(origin) ?? { busy: 0, next: 0, timer: null, waiting: [] };
    this.origins.set(origin, place);
    return new Promise((go) => {
      place.waiting.push({ skip, slowed, go });
      this.advance(origin);
    });
  }

  private advance(origin: string): void {
    const place = this.origins.get(origin)!;
    for (let first = place.waiting[0]; first; first = place.waiting[0]) {
      if (first.skip()) {
        place.waiting.shift();
        first.go(() => undefined);
        continue;
      }
      if (place.busy >= PICTURES_AT_ONCE) return;
      if (first.slowed()) {
        const now = performance.now();
        if (now < place.next) {
          place.timer ??= setTimeout(() => {
            place.timer = null;
            this.advance(origin);
          }, place.next - now);
          return;
        }
        place.next = now + 1000 / PICTURES_AFTER_429;
      }
      place.waiting.shift();
      place.busy++;
      let left = false;
      const leave = (): void => {
        if (left) return;
        left = true;
        clearTimeout(late);
        place.busy--;
        this.advance(origin);
      };
      const late = setTimeout(leave, PLACE_MS);
      late.unref();
      first.go(leave);
    }
  }
}

const queue = new PictureQueue();
/** The pictures that wait here now, and when one that waited went on. */
const queued = new WeakSet<Request>();
const wentOn = new WeakMap<Request, number>();
/** The place a picture holds until it is there. */
const places = new WeakMap<Request, () => void>();
/** Per page how many wait now, since when, and how long pictures of it waited before that. */
const waits = new WeakMap<Page, { count: number; since: number; total: number }>();

export const isQueued = (request: Request): boolean => queued.has(request);
/** When a request really left for the site, when it waited here. */
export const leftQueueAt = (request: Request): number | undefined => wentOn.get(request);

/** How long, in all, at least one picture of this page waited here. */
export function queuedMs(page: Page): number {
  const wait = waits.get(page);
  return wait === undefined ? 0 : wait.total + (wait.count > 0 ? performance.now() - wait.since : 0);
}

function pageOf(request: Request): Page | null {
  try {
    return request.frame().page();
  } catch {
    // A request without a frame, or of one that is gone.
    return null;
  }
}

/** Let a picture wait for its turn; any other request goes on at once. After it, ask again whether the site may be asked: a 429 can have come in between. */
export async function pictureTurn(request: Request, blockade?: Blockade | null): Promise<void> {
  const url = request.url();
  if (request.resourceType() !== "image" || !/^https?:/i.test(url)) return;
  const page = pageOf(request);
  const wait = page === null ? null : (waits.get(page) ?? { count: 0, since: 0, total: 0 });
  if (wait !== null) {
    waits.set(page!, wait);
    if (wait.count++ === 0) wait.since = performance.now();
  }
  queued.add(request);
  places.get(request)?.();
  const { origin } = new URL(url);
  const leave = await queue.turn(origin, () => page?.isClosed() === true || (blockade ?? null)?.refuses(url) != null, () => blockade?.hadTooMany(origin) ?? false);
  places.set(request, leave);
  queued.delete(request);
  wentOn.set(request, performance.now());
  if (wait !== null && --wait.count === 0) wait.total += performance.now() - wait.since;
}

/** A request is over: give its place to the next. */
export const pictureDone = (request: Request): void => places.get(request)?.();
