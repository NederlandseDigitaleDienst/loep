import { probeForms } from "../instruments/forms.ts";
import type { Surface } from "../session/surface.ts";
import { sendsToMatches } from "./sitemodel.ts";

/** Recheck one reply in the browser, through the guarded socket of a checked local chat. */
export async function chatReplyStatus(surface: Surface, label: string, runDir: string, chat: { selector: string; sendsTo: string }) {
  const { page, guard } = surface;
  const url = page.url();
  const opener = page.locator(chat.selector).filter({ visible: true });
  if (await opener.count() !== 1) return null;
  const panel = await opener.evaluate((element) => {
    const target = document.getElementById(element.getAttribute("aria-controls") ?? "");
    return target && !target.checkVisibility() ? "#" + CSS.escape(target.id) : null;
  });
  if (!panel) return null;
  const opened = page.waitForEvent("websocket", {
    predicate: (socket) => sendsToMatches(chat.sendsTo, socket.url()), timeout: 1_200,
  }).catch(() => null);
  await opener.click({ timeout: 1_200 });
  const socket = await opened;
  const container = page.locator(panel);
  if (!socket || page.url() !== url || !await container.isVisible() || await container.locator("form:visible").count() !== 1) return null;
  let received = 0;
  const receivedTexts = new Set<string>();
  const onFrame = ({ payload }: { payload: string | Buffer }) => {
    received++;
    if (typeof payload === "string" && payload.length <= 1_500) receivedTexts.add(payload.trim());
  };
  socket.on("framereceived", onFrame);
  const sentBefore = guard.passed?.length ?? 0;
  const replayedBefore = guard.replays?.length ?? 0;
  try {
    const forms = await probeForms(page, {
      label, url, outDir: runDir, openedVia: chat.selector, writes: true, validOnly: true,
      socketMessagesBlocked: () => guard.blocked.filter(({ kind }) => kind === "socket").length,
      claim: ({ form }) => form.startsWith(panel + " > "),
    });
    const attempt = forms[0]?.attempts[0];
    if (!attempt?.submitted || attempt.failed || attempt.navigated || attempt.requestBlocked || !received || !attempt.newVisibleMessages.length) return null;
    const replayed = (guard.replays?.length ?? 0) > replayedBefore;
    if (!replayed && (guard.passed?.length ?? 0) <= sentBefore) return null;
    const replyLocations = await container.evaluate((root, { replies, messages }) => {
      const clean = (text: string) => text.replace(/\s+/g, " ").trim();
      const newTexts = messages.map(clean);
      const elements = [...root.querySelectorAll<HTMLElement>("p,li,div,span,[role=listitem]")];
      return replies.map(clean).filter((text) => text.length >= 4 && newTexts.some((message) => message.includes(text))).flatMap((text) => {
        const node = elements.findLast((element) => element.checkVisibility() && clean(element.innerText).includes(text));
        if (!node?.parentElement) return [];
        const describe = (element: Element) => ({ tag: element.localName, id: element.id || null, classes: element.getAttribute("class"),
          role: element.getAttribute("role"), ariaLive: element.getAttribute("aria-live") });
        const ancestors = [];
        for (let ancestor: HTMLElement | null = node.parentElement; ancestor && root.contains(ancestor); ancestor = ancestor.parentElement) {
          ancestors.push(describe(ancestor));
        }
        return [{ message: clean(node.innerText).slice(0, 300), element: describe(node), containers: ancestors }];
      });
    }, { replies: [...receivedTexts], messages: attempt.newVisibleMessages });
    return { panel, width: page.viewportSize()?.width, framesReceived: received, replayed, messages: attempt.newVisibleMessages,
      replyLocations, liveRegionMessages: attempt.liveRegionMessages, notifiedByItself: attempt.spokenByItself?.spoken ?? null, focusAfterSubmit: attempt.focusAfterSubmit };
  } finally { socket.off("framereceived", onFrame); }
}
