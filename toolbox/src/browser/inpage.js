// Runs inside the page under test, installed as window.__loep before any page script.
// Plain JavaScript on purpose: it is injected as-is. It only reads; the single
// exception is applyTextSpacing(), which a probe calls on a page it then discards
// or that it gives back with removeTextSpacing().
// The library is fixed to the window, frozen and not writable: a script of the page cannot swap a function of it
// for one that finds nothing (#143). Installed a second time in the same document, it leaves the first in place.
// The same file runs twice in a document (#155). In the page it counts what the page registers and keeps the
// registry of elements. In loep's own world (see world.ts) it reads, with built-in functions the page cannot
// reach; there it asks the copy in the page for what only the page can know (see "bridge" below).
(() => {
  if (Object.getOwnPropertyDescriptor(window, "__loep")) return;
  const ownWorld = globalThis.__loepOwnWorld === true;
  const registry = [];

  // What the page writes to the clipboard, recorded where it asks for it and before any page
  // script runs. The clipboard itself is never read: not that of the browser, not that of the machine.
  const clipboardLog = [];
  const CLIPBOARD_TEXT_LIMIT = 500;
  const noteClipboard = (kind, text) => {
    const entry = { kind, text: text === null ? null : text.slice(0, CLIPBOARD_TEXT_LIMIT), length: text === null ? null : text.length, ok: null, error: null };
    clipboardLog.push(entry);
    return entry;
  };
  const answerClipboard = (entry, call) => {
    let promise;
    try {
      promise = call();
    } catch (error) {
      entry.ok = false;
      entry.error = error?.name ?? String(error);
      throw error;
    }
    Promise.resolve(promise).then(
      () => (entry.ok = true),
      (error) => {
        entry.ok = false;
        entry.error = error?.name ?? String(error);
      },
    );
    return promise;
  };
  // A page without https has no clipboard object; there the old copy command below is all a page can use.
  const clipboardPrototype = navigator.clipboard ? Object.getPrototypeOf(navigator.clipboard) : null;
  // Only the copy in the page watches: in loep's own world no script of the page runs.
  if (!ownWorld && clipboardPrototype?.writeText) {
    const writeText = clipboardPrototype.writeText;
    clipboardPrototype.writeText = function (text) {
      const entry = noteClipboard("writeText", String(text));
      return answerClipboard(entry, () => writeText.call(this, text));
    };
  }
  if (!ownWorld && clipboardPrototype?.write) {
    const write = clipboardPrototype.write;
    clipboardPrototype.write = function (items) {
      const entry = noteClipboard("write", null);
      try {
        const list = [...items];
        entry.types = list.flatMap((item) => [...item.types]);
        const plain = list.find((item) => item.types.includes("text/plain"));
        // The text of what is offered is read from the item the page made, not from the clipboard.
        plain?.getType("text/plain").then((blob) => blob.text()).then((text) => {
          entry.text = text.slice(0, CLIPBOARD_TEXT_LIMIT);
          entry.length = text.length;
        }, () => undefined);
      } catch {
        // Not a list of items: the browser will say so in its own answer.
      }
      return answerClipboard(entry, () => write.call(this, items));
    };
  }
  // The old way: select something and run the copy command, which fires a copy event. A user who
  // presses the copy shortcut fires the same event without the command.
  if (!ownWorld) EventTarget.prototype.addEventListener.call(window, "copy", (event) => {
    let text = "";
    try {
      text = event.clipboardData?.getData("text/plain") ?? "";
    } catch {
      // Not readable in this browser; what is selected is the next best answer.
    }
    if (text === "") {
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      const field = active && typeof active.value === "string" && typeof active.selectionStart === "number" ? active.value.slice(active.selectionStart, active.selectionEnd ?? active.selectionStart) : "";
      text = field || String(document.getSelection?.() ?? "");
    }
    // Whether the browser took it cannot be seen from an event; the command below knows.
    noteClipboard("copy-event", text);
  });
  const execCommand = Document.prototype.execCommand;
  if (!ownWorld) Document.prototype.execCommand = function (command, ...rest) {
    if (String(command).toLowerCase() !== "copy" && String(command).toLowerCase() !== "cut") return execCommand.call(this, command, ...rest);
    const before = clipboardLog.length;
    const done = execCommand.call(this, command, ...rest);
    const entry = clipboardLog[before] ?? noteClipboard("execCommand", null);
    entry.kind = "execCommand";
    entry.ok = done === true;
    if (!entry.ok) entry.error = "het kopieercommando gaf onwaar terug";
    return done;
  };
  const clipboardWrites = () => clipboardLog.map((entry) => ({ ...entry }));

  // What the page asks of full screen, recorded before any page script runs: whether this document
  // may go to full screen, each request, and what the browser answered. A player that may not
  // often says so in its own words; this says why (#322).
  const fullscreenLog = { requests: 0, refused: 0, lastRefusal: null, asked: 0, askedNotAllowed: 0 };
  let fullscreenAllowed = () => document.fullscreenEnabled;
  const noteRefusal = (error) => {
    fullscreenLog.refused++;
    fullscreenLog.lastRefusal = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  };
  if (!ownWorld) {
    for (const name of ["fullscreenEnabled", "webkitFullscreenEnabled"]) {
      const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, name);
      if (!descriptor?.get || !descriptor.configurable) continue;
      const read = descriptor.get;
      // The reading of loep asks the browser itself, so it is not counted as a question of the page.
      if (name === "fullscreenEnabled") fullscreenAllowed = () => read.call(document);
      Object.defineProperty(Document.prototype, name, {
        ...descriptor,
        get() {
          const allowed = read.call(this);
          fullscreenLog.asked++;
          if (!allowed) fullscreenLog.askedNotAllowed++;
          return allowed;
        },
      });
    }
    for (const name of ["requestFullscreen", "webkitRequestFullscreen"]) {
      const original = Element.prototype[name];
      if (typeof original !== "function") continue;
      Element.prototype[name] = function (...args) {
        fullscreenLog.requests++;
        if (!fullscreenAllowed()) fullscreenLog.askedNotAllowed++;
        let answer;
        try {
          answer = original.apply(this, args);
        } catch (error) {
          noteRefusal(error);
          throw error;
        }
        if (answer && typeof answer.then === "function") answer.then(undefined, noteRefusal);
        return answer;
      };
    }
  }
  const fullscreenState = () => ({ ...fullscreenLog, active: document.fullscreenElement !== null });

  // Count what the page registers, before any page script runs. Whether a page uses
  // timers, gestures or key shortcuts cannot be read from the DOM afterwards.
  const listeners = {};
  const timers = { intervals: [], longTimeouts: [] };
  // The counts say how many elements of a kind listen for a click, not which ones.
  // The elements themselves are kept as well, so a clickable div can be pointed at.
  const clickTargets = new WeakSet();
  // The same for a press of the pointer: which elements hear it, so the press probe tries those and not every element of the same tag.
  const DOWN_EVENT_TYPES = ["mousedown", "pointerdown", "touchstart"];
  const downTargets = new WeakSet();
  // What a control does when it is pointed at, gets focus or is pressed, as far as its own code says:
  // per element and event the code of each listener, as a short hash. Two controls whose listeners
  // have the same code behave alike; that is what makes them one kind for the pointer probes.
  const HOVER_FOCUS_TYPES = ["mouseover", "mouseenter", "mouseout", "mouseleave", "pointerover", "pointerenter", "pointerout", "pointerleave", "focus", "focusin", "blur", "focusout"];
  const listenerCode = new WeakMap();
  const functionSource = Function.prototype.toString;
  const codeOf = (listener) => {
    try {
      const handler = typeof listener === "function" ? listener : typeof listener?.handleEvent === "function" ? listener.handleEvent : null;
      return handler ? shortHash(functionSource.call(handler)) : "-";
    } catch {
      return "?";
    }
  };
  let frozenListeners = null;
  const addEventListener = EventTarget.prototype.addEventListener;
  if (!ownWorld) EventTarget.prototype.addEventListener = function (type, ...rest) {
    const target = this === window ? "window" : this === document ? "document" : (this.localName ?? "other");
    listeners[type] ??= {};
    listeners[type][target] = (listeners[type][target] ?? 0) + 1;
    if (type === "click" && frozenListeners === null && this instanceof Element) clickTargets.add(this);
    // Also after the counts were frozen: a component that only starts to listen when it is first drawn or opened is found in the state it is opened in.
    if (DOWN_EVENT_TYPES.includes(type) && this instanceof Element) downTargets.add(this);
    // A click or submit listener too: the form probe leaves a form without fields alone when a script of its own handles the click (WCAG 3.3.4).
    if ((DOWN_EVENT_TYPES.includes(type) || HOVER_FOCUS_TYPES.includes(type) || type === "click" || type === "submit") && this instanceof Element) {
      const known = listenerCode.get(this) ?? new Set();
      known.add(`${type}:${codeOf(rest[0])}`);
      listenerCode.set(this, known);
    }
    return addEventListener.call(this, type, ...rest);
  };

  // The bridge between the two copies (#155). The copy in loep's own world asks with an event on the element it
  // asks about; the copy in the page hears it first, before any script of the page, and stops it there. The answer
  // comes back as an event on the window, and an element as an event on that element: an event is the one thing
  // both worlds see. A script of the page could listen for the answers; it cannot see or change the questions.
  const ASK = "loep:ask";
  const ANSWER = "loep:answer";
  const HANDED = "loep:element";
  const UNWATCHED_NL = "window.__loep is niet de bibliotheek die loep in de pagina zette; wat ermee zou worden gemeten, kan niet worden vastgesteld";
  const dispatch = EventTarget.prototype.dispatchEvent;
  const pathOf = Event.prototype.composedPath;
  const stop = Event.prototype.stopImmediatePropagation;
  const detailOf = Object.getOwnPropertyDescriptor(CustomEvent.prototype, "detail").get;
  const NativeCustomEvent = CustomEvent;
  let replied = false;
  let reply = null;
  let arrived = [];
  function onAsk(event) {
    stop.call(event);
    const handed = [];
    let reply;
    try {
      const { kind, extra } = detailOf.call(event) ?? {};
      reply = { ok: answer(kind, pathOf.call(event)[0], extra, handed) };
    } catch (error) {
      reply = { error: String(error?.message ?? error) };
    }
    for (let index = 0; index < handed.length; index++) dispatch.call(handed[index], new NativeCustomEvent(HANDED, { composed: true }));
    dispatch.call(window, new NativeCustomEvent(ANSWER, { detail: reply }));
  }
  function onAnswer(event) {
    if (replied) return;
    replied = true;
    reply = detailOf.call(event);
  }
  function onHanded(event) {
    arrived.push(pathOf.call(event)[0]);
  }
  /** Listen; the same listener twice is one. Writing a new document into the window (document.open) takes every listener away, so that is listened for too. */
  const arm = () => {
    if (ownWorld) {
      addEventListener.call(window, ANSWER, onAnswer, true);
      addEventListener.call(window, HANDED, onHanded, true);
    } else addEventListener.call(window, ASK, onAsk, true);
  };
  arm();
  new MutationObserver(arm).observe(document, { childList: true });

  /** Ask the copy in the page about an element (connected to the document) or the document. */
  function ask(kind, target = document, extra = null) {
    replied = false;
    reply = null;
    arrived = [];
    target.dispatchEvent(new CustomEvent(ASK, { detail: { kind, extra }, composed: true }));
    if (!replied) throw new Error(UNWATCHED_NL);
    if (reply === null || typeof reply !== "object" || "error" in reply) throw new Error(reply?.error ?? UNWATCHED_NL);
    return reply.ok;
  }

  /** The copy in the page answers what only the page can know. Elements to hand over go in `handed`. */
  function answer(kind, target, extra, handed) {
    if (kind === "ping") return true;
    if (kind === "register") {
      registry[registry.length] = target;
      return registry.length - 1;
    }
    if (kind === "clear") return void (registry.length = 0);
    if (kind === "element") {
      const element = registry[extra.ref];
      if (!element) return null;
      if (!element.isConnected) return "detached";
      handed[handed.length] = element;
      return "handed";
    }
    if (kind === "click") return clickTargets.has(target);
    if (kind === "hearsDown") return hearsDown(target);
    if (kind === "down") return downTargets.has(target);
    if (kind === "signature") return listenerSignature(target, extra.types, extra.labels);
    if (kind === "counts") return watchedCounts();
    if (kind === "handler") return typeof target[extra.name] === "function";
    if (kind === "member") {
      let value = target[extra.name];
      if (extra.call) value = typeof value === "function" ? Boolean(value.call(target)) : undefined;
      if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
      // A list of elements, such as labels, is handed over element by element.
      if (typeof value !== "object" || typeof value.length !== "number") return undefined;
      for (let index = 0; index < value.length; index++) {
        if (!(value[index] instanceof Element) || !value[index].isConnected) return undefined;
        handed[handed.length] = value[index];
      }
      return { list: handed.length };
    }
    throw new Error(`onbekende vraag aan de meethulp in de pagina: ${kind}`);
  }

  /** Whether the copy in the page answers: not where the toolbox could not put it there, or where another library stands. */
  const ping = () => {
    try {
      return ask("ping") === true;
    } catch {
      return false;
    }
  };
  let watched = !ownWorld || ping();

  /**
   * A member of an element as the page defines it. A custom element gets its members (disabled, value, labels)
   * from the code of the page, which only the page's world runs; any other element has the browser's own.
   * With `call`, the member is a function and whether what it returns is true is the answer; undefined when it is no function.
   */
  function member(element, name, call = false) {
    if (ownWorld && watched && element.isConnected && element.localName.includes("-")) {
      const value = ask("member", element, { name, call });
      return value !== null && typeof value === "object" && "list" in value ? [...arrived] : value;
    }
    const value = element[name];
    return call ? (typeof value === "function" ? Boolean(value.call(element)) : undefined) : value;
  }

  /**
   * Where a link goes, as a full address. On a link in an SVG `href` is an object of its own and not a text:
   * the address as written is resolved here, as the browser does for a link in HTML (#990).
   */
  function linkAddress(element) {
    const value = member(element, "href");
    if (typeof value === "string") return value;
    const written = element.getAttribute("href");
    if (written === null || element.namespaceURI !== "http://www.w3.org/2000/svg") return written;
    try {
      return new URL(written, document.baseURI).href;
    } catch {
      return written;
    }
  }

  /** Whether the page set a handler such as onfocus on an element, by an attribute or a property: those are the page's own. */
  function handler(element, name) {
    return ownWorld && watched && element.isConnected ? ask("handler", element, { name }) : typeof element[name] === "function";
  }

  /** The listener counts as the page left them and what its timers ask for. */
  function watchedCounts() {
    return ownWorld ? ask("counts") : { listeners: frozenListeners ?? listeners, timers };
  }

  /** The element under a reference number of the registry, which the page keeps. One that left the document stands in as an element that is nowhere. */
  function registered(ref) {
    if (!ownWorld) return registry[ref];
    const found = ask("element", document, { ref });
    return found === "handed" ? (arrived[0] ?? null) : found === "detached" ? document.createElement("i") : null;
  }

  // Every timer of a second or more is kept with what it did when it went off (WCAG 2.2.1): whether
  // it navigated, opened a window, emptied a form, removed cookies or stored values, or took text
  // away. Shorter timeouts are only counted: they leave the user no time to act in.
  const TIMER_WATCH_FROM_MS = 1000;
  const TIMER_RECORD_LIMIT = 200;
  const TIMER_WATCHED_FIRINGS = 100;
  const timerLog = [];
  const timerByHandle = new Map();
  let timerShortTimeouts = 0;
  let timerDropped = 0;
  let timerWatchedFirings = 0;
  let runningTimer = null;
  let lastTimer = null;
  let forcingTimers = false;
  const storageCalls = { writes: 0, removals: 0, clears: 0, cookieWrites: 0 };
  const timerOf = () => runningTimer ?? (lastTimer && performance.now() <= lastTimer.until ? lastTimer.record : null);
  const noteTimerEffect = (effect, detail) => {
    const record = timerOf();
    if (!record || record.effects.length >= 10) return;
    if (!record.effects.some((entry) => entry.effect === effect)) record.effects.push(detail ? { effect, ...detail } : { effect });
  };
  const storedKeys = (kind) => {
    try {
      const store = window[kind];
      return Array.from({ length: store.length }, (_, index) => store.key(index));
    } catch {
      return null;
    }
  };
  const storageAtStart = { sessionStorage: storedKeys("sessionStorage"), localStorage: storedKeys("localStorage") };
  const textLines = () => new Set(String(document.body?.innerText ?? "").split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean));
  const FILLABLE = 'input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=number],input[type=search],input[type=password],input[type=url],input[type=date],textarea,select';
  const filledFields = () => deepQueryAll(FILLABLE).filter((field) => field.value !== "" && field.value !== undefined).length;
  const openWindows = () => deepQueryAll("dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]").filter(isVisible).length;
  const cookieNames = () => {
    try {
      return new Set(document.cookie.split(";").map((part) => part.split("=")[0].trim()).filter(Boolean));
    } catch {
      return new Set();
    }
  };
  const storedCount = () => (storedKeys("sessionStorage")?.length ?? 0) + (storedKeys("localStorage")?.length ?? 0);
  const timerSnapshot = () => ({ url: location.href, lines: textLines(), filled: filledFields(), windows: openWindows(), cookies: cookieNames(), stored: storedCount() });
  const clip = (line) => (line.length > 120 ? `${line.slice(0, 117)}...` : line);
  function compareTimerSnapshot(record, before) {
    const after = timerSnapshot();
    const added = [...after.lines].filter((line) => !before.lines.has(line));
    const removed = [...before.lines].filter((line) => !after.lines.has(line));
    const length = (lines) => lines.reduce((sum, line) => sum + line.length, 0);
    const note = (effect, detail) => {
      if (!record.effects.some((entry) => entry.effect === effect)) record.effects.push(detail ? { effect, ...detail } : { effect });
    };
    if (after.url !== before.url) note("navigates", { to: after.url, how: "address" });
    if (after.windows > before.windows) note("opensWindow", { how: "element" });
    if (after.filled < before.filled) note("clearsForm", { fieldsEmptied: before.filled - after.filled });
    const goneCookies = [...before.cookies].filter((name) => !after.cookies.has(name));
    if (goneCookies.length > 0) note("endsSession", { how: "cookies", names: goneCookies.slice(0, 5) });
    if (after.stored < before.stored) note("endsSession", { how: "storage" });
    if (added.length > 0 && removed.length === 0) note("shows");
    else if (removed.length > 0 && added.length === 0) note("removes");
    else if (added.length > 0) note(length(added) >= length(removed) ? "replaces" : "removes");
    if (added.length > 0) record.shownText = added.slice(0, 3).map(clip);
    if (removed.length > 0) record.removedText = removed.slice(0, 3).map(clip);
  }
  function runTimer(record, handler, self, args) {
    record.fired++;
    if (record.firstFiredAtMs === null) record.firstFiredAtMs = Math.round(performance.now());
    const watch = record.delayMs >= TIMER_WATCH_FROM_MS && record.fired <= 2 && timerWatchedFirings < TIMER_WATCHED_FIRINGS;
    const before = watch ? timerSnapshot() : null;
    if (watch) timerWatchedFirings++;
    runningTimer = record;
    try {
      return typeof handler === "function" ? handler.apply(self, args) : (0, eval)(String(handler));
    } finally {
      runningTimer = null;
      lastTimer = { record, until: performance.now() + 150 };
      // Frameworks draw after the handler returned: the comparison waits for that.
      if (before) record.pendingCompare = new Promise((resolve) => nativeSetTimeout.call(window, () => resolve(compareTimerSnapshot(record, before)), 150));
    }
  }
  const newTimerRecord = (kind, delay) => {
    if (timerLog.length >= TIMER_RECORD_LIMIT) {
      timerDropped++;
      return null;
    }
    const record = { kind, delayMs: Number(delay) || 0, startedAtMs: Math.round(performance.now()), fired: 0, firstFiredAtMs: null, cleared: false, forced: false, effects: [], handle: null, handler: null, args: null };
    timerLog.push(record);
    return record;
  };
  const nativeSetInterval = window.setInterval;
  if (!ownWorld) window.setInterval = function (handler, delay, ...rest) {
    timers.intervals.push(Number(delay) || 0);
    const record = newTimerRecord("interval", delay);
    if (!record) return nativeSetInterval.call(window, handler, delay, ...rest);
    record.handler = handler;
    record.args = rest;
    record.handle = nativeSetInterval.call(window, function (...args) {
      return runTimer(record, handler, this, args);
    }, delay, ...rest);
    timerByHandle.set(record.handle, record);
    return record.handle;
  };
  const nativeSetTimeout = window.setTimeout;
  if (!ownWorld) window.setTimeout = function (handler, delay, ...rest) {
    if (Number(delay) >= 20000) timers.longTimeouts.push(Number(delay));
    if (!(Number(delay) >= TIMER_WATCH_FROM_MS)) {
      timerShortTimeouts++;
      return nativeSetTimeout.call(window, handler, delay, ...rest);
    }
    const record = newTimerRecord("timeout", delay);
    if (!record) return nativeSetTimeout.call(window, handler, delay, ...rest);
    record.handler = handler;
    record.args = rest;
    record.handle = nativeSetTimeout.call(window, function (...args) {
      timerByHandle.delete(record.handle);
      return runTimer(record, handler, this, args);
    }, delay, ...rest);
    timerByHandle.set(record.handle, record);
    return record.handle;
  };
  const nativeClearTimeout = window.clearTimeout;
  const nativeClearInterval = window.clearInterval;
  const clearTimer = (native) =>
    function (handle) {
      const record = timerByHandle.get(handle);
      if (record) {
        record.cleared = true;
        timerByHandle.delete(handle);
      }
      return native.call(window, handle);
    };
  if (!ownWorld) {
    window.clearTimeout = clearTimer(nativeClearTimeout);
    window.clearInterval = clearTimer(nativeClearInterval);
  }
  // What a timer can do that is gone before a comparison sees it: a navigation, a browser window, a reset form, removed cookies and stored values.
  try {
    if (window.navigation && !ownWorld)
      addEventListener.call(window.navigation, "navigate", (event) => {
        if (!timerOf()) return;
        noteTimerEffect("navigates", { to: event.destination?.url ?? null, how: event.navigationType });
        // When loep sets a waiting timer off itself, the page stays where it is so the next one can be measured.
        if (forcingTimers && event.cancelable) event.preventDefault();
      });
  } catch {
    // No navigation API in this browser: the address comparison above still sees a change within the page.
  }
  for (const name of ownWorld ? [] : ["alert", "confirm", "prompt"]) {
    const native = window[name];
    if (typeof native !== "function") continue;
    window[name] = function (...args) {
      noteTimerEffect("opensWindow", { how: name, text: clip(String(args[0] ?? "")) });
      return native.apply(window, args);
    };
  }
  if (window.HTMLDialogElement && !ownWorld) {
    for (const name of ["showModal", "show"]) {
      const native = HTMLDialogElement.prototype[name];
      HTMLDialogElement.prototype[name] = function (...args) {
        noteTimerEffect("opensWindow", { how: "dialog" });
        return native.apply(this, args);
      };
    }
  }
  if (!ownWorld) {
    const nativeReset = HTMLFormElement.prototype.reset;
    HTMLFormElement.prototype.reset = function (...args) {
      noteTimerEffect("clearsForm", { how: "reset" });
      return nativeReset.apply(this, args);
    };
    const proto = Storage.prototype;
    const [setItem, removeItem, clear] = [proto.setItem, proto.removeItem, proto.clear];
    proto.setItem = function (...args) {
      storageCalls.writes++;
      return setItem.apply(this, args);
    };
    proto.removeItem = function (...args) {
      storageCalls.removals++;
      noteTimerEffect("endsSession", { how: "storage" });
      return removeItem.apply(this, args);
    };
    proto.clear = function (...args) {
      storageCalls.clears++;
      noteTimerEffect("endsSession", { how: "storage" });
      return clear.apply(this, args);
    };
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (cookie?.set && cookie.get)
      Object.defineProperty(Document.prototype, "cookie", {
        configurable: true,
        enumerable: cookie.enumerable,
        get() {
          return cookie.get.call(this);
        },
        set(value) {
          storageCalls.cookieWrites++;
          if (/expires=thu, 01 jan 1970|max-age=(0|-)/i.test(String(value))) noteTimerEffect("endsSession", { how: "cookies", names: [String(value).split("=")[0].trim()] });
          cookie.set.call(this, value);
        },
      });
  }

  /** The wait and target of each meta refresh, as its content attribute says them. */
  const metaRefreshes = () =>
    [...document.querySelectorAll('meta[http-equiv="refresh" i]')].map((meta) => {
      const content = meta.getAttribute("content") ?? "";
      const match = /^\s*(\d+(?:\.\d+)?)?\s*(?:[;,]\s*(?:url\s*=\s*)?['"]?([^'"]*)['"]?)?/i.exec(content);
      const seconds = match?.[1] !== undefined ? Number(match[1]) : null;
      const target = match?.[2]?.trim() || null;
      return { content, seconds, url: target ? new URL(target, location.href).href : null };
    });

  /**
   * The timers of the page with what each did, the meta refreshes, and what the page keeps in its stores.
   * With `fireWaiting`, each timer of a second or more that has not gone off yet is set off now, the
   * shortest first, so what a timer of twenty minutes does is seen without waiting twenty minutes. Empty
   * text fields get a value first, so that emptying them shows. That changes the page: only on a page
   * that is thrown away afterwards.
   */
  async function timerReport(options = {}) {
    const elapsedMs = Math.round(performance.now());
    for (const record of timerLog) await record.pendingCompare;
    let fieldsFilled = 0;
    const waiting = timerLog.filter((record) => !record.cleared && record.fired === 0).sort((a, b) => a.delayMs - b.delayMs);
    if (options.fireWaiting && waiting.length > 0) {
      for (const field of deepQueryAll('input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=search],textarea')) {
        if (field.value === "" && isVisible(field) && !field.disabled && !field.readOnly) {
          field.value = "loep";
          fieldsFilled++;
        }
      }
      forcingTimers = true;
      try {
        for (const record of waiting.slice(0, options.maxFired ?? 20)) {
          if (record.cleared || record.fired > 0) continue;
          (record.kind === "interval" ? nativeClearInterval : nativeClearTimeout).call(window, record.handle);
          timerByHandle.delete(record.handle);
          record.forced = true;
          record.dueInMs = Math.max(0, record.startedAtMs + record.delayMs - elapsedMs);
          const before = timerSnapshot();
          try {
            runTimer(record, record.handler, window, record.args ?? []);
          } catch (error) {
            record.error = String(error?.message ?? error).slice(0, 200);
          }
          record.pendingCompare = undefined;
          await new Promise((resolve) => nativeSetTimeout.call(window, resolve, 150));
          compareTimerSnapshot(record, before);
        }
      } finally {
        forcingTimers = false;
      }
    }
    return {
      elapsedMs,
      shortTimeouts: timerShortTimeouts,
      dropped: timerDropped,
      fieldsFilledBeforeFiring: fieldsFilled,
      timers: timerLog.map((record) => ({
        kind: record.kind,
        delayMs: record.delayMs,
        startedAtMs: record.startedAtMs,
        fired: record.fired,
        firstFiredAtMs: record.firstFiredAtMs,
        cleared: record.cleared,
        forced: record.forced,
        effects: record.effects,
        ...(record.shownText ? { shownText: record.shownText } : {}),
        ...(record.removedText ? { removedText: record.removedText } : {}),
        ...(record.error ? { error: record.error } : {}),
      })),
      metaRefresh: metaRefreshes(),
      storage: { atStart: storageAtStart, now: { sessionStorage: storedKeys("sessionStorage"), localStorage: storedKeys("localStorage") }, ...storageCalls },
    };
  }

  /** Every element in the document, descending into open shadow roots, in tree order. */
  function* deepElements(root = document) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = root.nodeType === Node.ELEMENT_NODE ? root : walker.nextNode();
    while (node) {
      yield node;
      if (node.shadowRoot) yield* deepElements(node.shadowRoot);
      node = walker.nextNode();
    }
  }

  function deepQueryAll(selector) {
    const found = [];
    for (const element of deepElements()) if (element.matches(selector)) found.push(element);
    return found;
  }

  /** Parent across shadow boundaries and slots: what the user perceives as the container. */
  function composedParent(element) {
    if (element.assignedSlot) return element.assignedSlot;
    if (element.parentElement) return element.parentElement;
    const root = element.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  }

  function box(element) {
    const rect = element.getBoundingClientRect();
    return {
      x: Math.round(rect.x + window.scrollX),
      y: Math.round(rect.y + window.scrollY),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    return element.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true, opacityProperty: true });
  }

  const STANDS_IN = 'input[type=checkbox],input[type=radio],input[type=range],input[type=file]';

  /**
   * The element a user sees for a control. A custom checkbox hides its native input and
   * draws its own box: the input is the control, its host or label is what is on screen.
   */
  function shownAs(element) {
    if (isVisible(element)) return element;
    if (!element.matches?.(STANDS_IN)) return null;
    return standIn(element);
  }

  function standIn(element) {
    const root = element.getRootNode();
    const host = root instanceof ShadowRoot ? root.host : null;
    if (host && isVisible(host)) return host;
    const label = element.labels?.[0] ?? element.closest("label");
    return label && isVisible(label) ? label : null;
  }

  /**
   * What draws a checkbox or radio button whose input is clipped to a pixel (a visually hidden
   * class): its host or label. shownAs keeps the input itself, as it is still on the page.
   */
  function drawnBy(element) {
    return element.matches?.(STANDS_IN) && isVisible(element) && visuallyHidden(element) ? standIn(element) : null;
  }

  /**
   * Selector chain that locates the element again: one CSS selector per shadow
   * level, outermost first. Joined with " >>> " for people, chained locators for scripts.
   */
  function path(element) {
    const chain = [];
    let current = element;
    while (current) {
      const root = current.getRootNode();
      const parts = [];
      let node = current;
      while (node && node.nodeType === Node.ELEMENT_NODE) {
        if (node.id && root.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
          parts.unshift(`#${CSS.escape(node.id)}`);
          break;
        }
        const siblings = node.parentNode ? [...node.parentNode.children].filter((s) => s.localName === node.localName) : [];
        parts.unshift(siblings.length > 1 ? `${node.localName}:nth-of-type(${siblings.indexOf(node) + 1})` : node.localName);
        node = node.parentElement;
      }
      chain.unshift(parts.join(" > "));
      current = root instanceof ShadowRoot ? root.host : null;
    }
    return chain;
  }

  /** Rendered text of the flattened tree: follows shadow roots and slots, skips what is not displayed. */
  /** Each text node with text that is shown and given to assistive technology, in reading order. */
  function eachVisibleTextNode(node, visit) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent.trim()) visit(node);
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (["script", "style", "noscript", "template"].includes(node.localName)) return;
      // Not checkVisibility(): an element with display:contents has no box but its children are rendered.
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || node.getAttribute("aria-hidden") === "true") return;
      if (node.localName === "slot") {
        const assigned = node.assignedNodes({ flatten: true });
        for (const child of assigned.length ? assigned : node.childNodes) eachVisibleTextNode(child, visit);
        return;
      }
      if (node.shadowRoot) {
        for (const child of node.shadowRoot.childNodes) eachVisibleTextNode(child, visit);
        return;
      }
    }
    for (const child of node.childNodes) eachVisibleTextNode(child, visit);
  }

  function flatText(node, parts = []) {
    eachVisibleTextNode(node, (text) => parts.push(text.textContent));
    return parts;
  }

  function text(element, limit = 200) {
    const own = (element.innerText ?? "").replace(/\s+/g, " ").trim();
    return (own || flatText(element).join(" ").replace(/\s+/g, " ").trim()).slice(0, limit);
  }

  const HEADING = "h1,h2,h3,h4,h5,h6,[role=heading]";
  const MAX_LINKS_IN_CARD = 3;

  function headingLevel(element) {
    return Number(element.getAttribute("aria-level") ?? element.localName.slice(1)) || null;
  }

  /**
   * The heading a user has as context for an element, and where it was found. Normally the
   * nearest preceding heading. A link that covers a card often comes before the card's title
   * in the code; the preceding heading is then the title of the previous card. So when the
   * smallest block around the element that holds a heading holds exactly one, that one is used.
   * A block with more than a few links is a region of the page, not a card.
   */
  function headingContextOf(element, headings = deepQueryAll(HEADING).filter(isVisible)) {
    let preceding = null;
    for (const heading of headings) {
      if (heading.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) preceding = heading;
    }
    for (let block = composedParent(element); block && block !== document.body && !block.matches("main,[role=main]"); block = composedParent(block)) {
      const inside = headings.filter((heading) => isComposedAncestor(block, heading));
      if (inside.length === 0) continue;
      if (inside.length === 1 && inside[0] !== preceding && block.querySelectorAll("a[href]").length <= MAX_LINKS_IN_CARD) return { text: text(inside[0], 80), from: "block" };
      break;
    }
    return { text: preceding ? text(preceding, 80) : "", from: preceding ? "preceding" : null };
  }

  function headingContext(element, headings) {
    return headingContextOf(element, headings).text;
  }

  function register(element) {
    if (!ownWorld) {
      registry.push(element);
      return registry.length - 1;
    }
    // The registry is the page's: loep's code in the page looks elements up there by number.
    if (!watched) throw new Error(UNWATCHED_NL);
    return element.isConnected ? ask("register", element) : -1;
  }

  function closestComposed(element, selector) {
    let current = element;
    while (current) {
      if (current.matches?.(selector)) return current;
      current = composedParent(current);
    }
    return null;
  }

  const INTERACTIVE =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex],[contenteditable=""],[contenteditable=true],' +
    "[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=combobox],[role=textbox],[role=slider]";

  /** Real controls: what a browser or a role makes operable. Unlike INTERACTIVE, a bare tabindex does not count. */
  const CONTROL =
    "a[href],button,input:not([type=hidden]),select,textarea,summary,label,option," +
    "[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=combobox],[role=textbox],[role=slider]";

  const LANDMARK = "main,nav,header,footer,aside,search,form,dialog,[role=main],[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=search],[role=dialog]";

  /** Nearest enclosing page region, e.g. "nav:Hoofdnavigatie": where on the page an element lives. */
  function region(element) {
    let landmark = closestComposed(composedParent(element) ?? element, LANDMARK);
    // A header or footer inside an article, section or card belongs to that block, not to the page.
    while (landmark && ["header", "footer"].includes(landmark.localName) && !landmark.getAttribute("role") && closestComposed(composedParent(landmark), "article,aside,main,nav,section,[role=main],[role=article]")) {
      landmark = closestComposed(composedParent(landmark), LANDMARK);
    }
    if (!landmark) return null;
    const label = landmark.getAttribute("aria-label");
    return `${landmark.getAttribute("role") ?? landmark.localName}${label ? `:${label}` : ""}`;
  }

  /**
   * What names an element without text of its own, from the DOM alone: the text that
   * aria-labelledby points at, the title, the alt of an image inside it or the label of an icon
   * inside it. The accessibility tree is not asked: behind an open modal it is empty. Empty when
   * the element has text, or none of these.
   */
  function domLabel(element, shown) {
    const root = element.getRootNode();
    const labelled = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => (typeof root.getElementById === "function" ? root.getElementById(id) : document.getElementById(id))?.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (labelled) return labelled.slice(0, 80);
    if (shown) return "";
    const icon = element.querySelector("img[alt]:not([alt='']), svg[aria-label], svg > title");
    const fromIcon = icon ? (icon.localName === "img" ? icon.getAttribute("alt") : icon.localName === "title" ? icon.textContent : icon.getAttribute("aria-label")) : "";
    return ((element.getAttribute("title") ?? "").trim() || (fromIcon ?? "").trim()).slice(0, 80);
  }

  function describe(element) {
    const style = getComputedStyle(element);
    const shown = text(element);
    const label = domLabel(element, shown);
    return {
      region: region(element),
      ref: register(element),
      tag: element.localName,
      path: path(element),
      box: box(shownAs(element) ?? element),
      visible: shownAs(element) !== null,
      text: shown,
      roleAttr: element.getAttribute("role"),
      ariaLabel: element.getAttribute("aria-label"),
      ...(label ? { domLabel: label } : {}),
      ariaHidden: closestComposed(element, '[aria-hidden="true"]') !== null,
      lang: element.getAttribute("lang"),
      fontSizePx: Number.parseFloat(style.fontSize),
    };
  }

  const SENTENCE = "p,li,td,th,dd,figcaption";

  /** The sentence or cell an element stands in, for whoever looks it up in the source of the page. Empty when it stands in none. */
  function sentenceOf(element) {
    const block = closestComposed(element, SENTENCE);
    return block && block !== element ? text(block, 160) : "";
  }

  /**
   * The text of the list item above the one a link stands in, without the lists inside it: a question with its links in a
   * nested list. Assistive technology gives that item with the link (technique H81). Null when the list is not nested.
   */
  function parentItemOf(element) {
    const item = closestComposed(composedParent(element), "li,[role=listitem]");
    const outer = item && closestComposed(composedParent(item), "li,[role=listitem]");
    if (!outer) return null;
    const pieces = [];
    walkFlat(outer, (child) => child === outer || !child.matches("ul,ol,[role=list]"), (node) => pieces.push(squash(node.textContent)));
    return pieces.join(" ").trim().slice(0, 160) || null;
  }

  /** The caption of the figure a link stands in: next to a link to a picture it can describe that picture. Null without one. */
  function figureCaption(element) {
    const caption = closestComposed(element, "figure")?.querySelector("figcaption");
    return (caption && isVisible(caption) && text(caption, 600)) || null;
  }

  /**
   * What a sighted user reads in the clickable area of a link without text of its own: a link
   * stretched over a card shows the card. Null when the link has text or covers nothing.
   */
  function coveredText(element) {
    if (text(element) || !isVisible(element)) return null;
    const container = element.offsetParent;
    if (!container || container === document.body) return null;
    const own = element.getBoundingClientRect();
    const outer = container.getBoundingClientRect();
    if (own.width * own.height < 0.6 * outer.width * outer.height) return null;
    return text(container, 120) || null;
  }

  /** The first background colour that is painted behind an element: its own or that of an ancestor. White when none is set. */
  function paintedBehind(element) {
    for (let current = element; current; current = composedParent(current)) {
      const colour = toRgba(getComputedStyle(current).backgroundColor);
      if (colour[3] >= 0.5) return colour;
    }
    return [255, 255, 255, 1];
  }

  /**
   * An input that is not rendered at all cannot take focus. That differs from an input that
   * is only moved out of sight (see shownAs), which a keyboard still reaches. Records how the
   * input is hidden and whether a label for it is on screen: a rebuilt checkbox or radio button.
   */
  function notRendered(element) {
    if (!element.matches?.("input,select,textarea")) return {};
    const hiddenBy = !element.checkVisibility() ? "display: none" : getComputedStyle(element).visibility !== "visible" ? "visibility: hidden" : null;
    if (!hiddenBy) return { hiddenBy: null };
    const label = [...(element.labels ?? [])].find(isVisible) ?? null;
    if (!label) return { hiddenBy, labelVisible: false };
    // The box a user sees is usually drawn by a pseudo-element of the label.
    const drawn = ["::before", "::after"]
      .map((pseudo) => ({ pseudo, style: getComputedStyle(label, pseudo) }))
      .filter(({ style }) => style.content !== "none" && style.display !== "none")
      .map(({ pseudo, style }) => ({ pseudo, width: style.width, height: style.height, borderStyle: style.borderTopStyle, borderWidth: style.borderTopWidth, borderColour: toRgba(style.borderTopColor), background: toRgba(style.backgroundColor) }));
    return { hiddenBy, labelVisible: true, labelBox: box(label), labelPath: path(label), drawnBox: drawn, labelBackground: paintedBehind(label) };
  }

  const CLICK_ATTRIBUTES = ["data-toggle", "data-bs-toggle", "data-dismiss", "data-bs-dismiss", "data-target", "data-bs-target", "data-fancybox", "data-href"];

  /** Why an element looks clickable; empty when nothing says so. With `withPress`, a listener for a press of the pointer on the element itself counts too. */
  function clickSignals(element, withPress = false) {
    const signals = [];
    if (ownWorld ? ask("click", element) : clickTargets.has(element)) signals.push("click-listener");
    // The thumb of a slider that is dragged listens for the press, not for the click.
    if (withPress && (ownWorld ? ask("down", element) : downTargets.has(element))) signals.push("press-listener");
    if (element.hasAttribute("onclick")) signals.push("onclick");
    for (const name of CLICK_ATTRIBUTES) if (element.hasAttribute(name)) signals.push(name);
    // The cursor is inherited: only the element where the pointer starts is the clickable thing.
    const parent = composedParent(element);
    if (getComputedStyle(element).cursor === "pointer" && (!parent || getComputedStyle(parent).cursor !== "pointer")) signals.push("cursor: pointer");
    if (element.localName === "a" && !element.hasAttribute("href")) signals.push("a-without-href");
    return signals;
  }

  const MAX_CLICKABLES = 150;

  /**
   * Visible elements that respond to a click but are not a control: a div with a click
   * handler, an anchor without href. A keyboard does not reach them and assistive technology
   * does not announce them. Left out are real controls, what sits inside one, and wrappers
   * around one (a card with a handler around its own link).
   */
  function clickables(withPress = false) {
    const found = [];
    for (const element of deepElements(document.body)) {
      if (element.matches(INTERACTIVE) || element.matches(CONTROL) || !isVisible(element)) continue;
      const signals = clickSignals(element, withPress);
      if (signals.length === 0) continue;
      if (closestComposed(composedParent(element), CONTROL)) continue;
      let wrapsControl = false;
      for (const inner of deepElements(element)) {
        if (inner !== element && inner.matches(CONTROL) && inner.localName !== "label" && inner.localName !== "option" && isVisible(inner)) {
          wrapsControl = true;
          break;
        }
      }
      if (wrapsControl) continue;
      // A handler on a list item and a pointer cursor on the span inside it are one clickable thing.
      const outer = found.find((entry) => isComposedAncestor(entry.element, element) && text(entry.element) === text(element));
      if (outer) {
        for (const signal of signals) if (!outer.signals.includes(signal)) outer.signals.push(signal);
        continue;
      }
      found.push({ element, signals });
    }
    return found.slice(0, MAX_CLICKABLES).map(({ element, signals }) => ({
      ...describe(element),
      signals,
      // The opening tag: often the class name is the only thing that says what an empty clickable div is.
      html: element.cloneNode(false).outerHTML.slice(0, 200),
      tabindex: element.getAttribute("tabindex"),
      focusable: element.tabIndex >= 0,
    }));
  }

  /**
   * What looks operable but presents itself as nothing: visible, without a role and without a
   * Tab stop, with a listener for a click or a press, an onclick or a pointer cursor. A slider
   * built from a track and a thumb is one. `operables` cannot name these, and they are often the
   * defect itself, so the explorer gets them apart.
   */
  function looksOperable() {
    return clickables(true).filter((entry) => !entry.focusable);
  }

  /** Walk the flattened tree in reading order, skipping what is not displayed (as flatText does). */
  function walkFlat(node, onElement, onText) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent.trim()) onText(node);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (["script", "style", "noscript", "template"].includes(node.localName)) return;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || node.getAttribute("aria-hidden") === "true") return;
    if (onElement(node) === false) return;
    if (node.localName === "slot") {
      const assigned = node.assignedNodes({ flatten: true });
      for (const child of assigned.length ? assigned : node.childNodes) walkFlat(child, onElement, onText);
      return;
    }
    for (const child of (node.shadowRoot ?? node).childNodes) walkFlat(child, onElement, onText);
  }

  const squash = (value) => value.replace(/\s+/g, " ").trim();
  const MAX_CANDIDATES = 60;
  /** More text than this before a heading is not a date or label that belongs to it. */
  const MAX_LEAD_IN = 160;
  const DASH_LINE = /^[-\u2010-\u2015\u2022\u00b7*]\s*\S/;

  /**
   * Places where the markup may say something else than the page shows. These are
   * candidates for a reviewer, not findings: a script cannot tell a label from a sentence.
   */
  function structureCandidates(headings) {
    // The page as one sequence of headings and pieces of text, in reading order.
    const sequence = [];
    walkFlat(
      document.body,
      (element) => {
        if (!headings.includes(element)) return true;
        sequence.push({ heading: element });
        return false;
      },
      (node) => sequence.push({ text: squash(node.textContent), parent: node.parentElement ?? node.getRootNode().host }),
    );
    const brief = (heading) => ({ tag: heading.localName, path: path(heading), text: text(heading, 80), level: headingLevel(heading), region: region(heading) });

    const beforeHeading = [];
    const headingsWithoutContent = [];
    for (const [position, item] of sequence.entries()) {
      if (!item.heading) continue;
      const heading = item.heading;
      // The block a heading titles: the largest container that holds no other heading.
      let block = null;
      for (let current = composedParent(heading); current && current !== document.body && !current.matches("main,[role=main]"); current = composedParent(current)) {
        if (headings.some((other) => other !== heading && isComposedAncestor(current, other))) break;
        block = current;
      }
      const before = [];
      if (block) {
        for (let index = position - 1; index >= 0 && sequence[index].text !== undefined && isComposedAncestor(block, sequence[index].parent); index--) before.unshift(sequence[index].text);
        if (before.length > 0 && before.join(" ").length <= MAX_LEAD_IN) beforeHeading.push({ ...brief(heading), before, block: path(block) });
      }

      // Text up to the next heading. A button or link after the heading is not content of the section.
      let next = position + 1;
      const after = [];
      const controlsAfter = [];
      for (; next < sequence.length && !sequence[next].heading; next++) {
        const control = closestComposed(sequence[next].parent, "a[href],button,[role=button],[role=link]");
        if (control && !isComposedAncestor(control, heading)) controlsAfter.push(sequence[next].text);
        else after.push(sequence[next].text);
      }
      const following = sequence[next]?.heading ?? null;
      const level = headingLevel(heading);
      const closes = following === null || (level !== null && (headingLevel(following) ?? 0) <= level);
      // The heading of a closed expander has its content one activation away.
      const expands = heading.querySelector("[aria-expanded],button") !== null || closestComposed(heading, "[aria-expanded],summary,button") !== null;
      if (after.length === 0 && closes && !expands) {
        headingsWithoutContent.push({ ...brief(heading), nextHeading: following ? `h${headingLevel(following)} ${text(following, 60)}` : null, controlsAfter: controlsAfter.slice(0, 3), before: before.slice(-3) });
      }
    }

    // A card title on the level of the heading of the section that the cards are in.
    const headingsIn = (container) => headings.filter((other) => isComposedAncestor(container, other));
    const sharesClass = (first, second) => first.localName === second.localName && [...first.classList].some((name) => second.classList.contains(name));
    // The card a heading titles: a list item, article or slide, or one of a row of alike blocks, each with one heading.
    const cardOf = (heading) => {
      for (let current = composedParent(heading); current && current !== document.body && headingsIn(current).length === 1; current = composedParent(current)) {
        if (current.matches("li,article,[role=listitem],[role=article],[aria-roledescription=slide]")) return current;
        const twins = [...(current.parentElement?.children ?? [])].filter((sibling) => sibling !== current && sharesClass(sibling, current) && headingsIn(sibling).length === 1);
        if (twins.length > 0) return current;
      }
      return null;
    };
    const cardTitlesAtSectionLevel = [];
    for (const heading of headings) {
      const card = cardOf(heading);
      if (!card) continue;
      let sectionHeading = null;
      for (const other of headings) {
        if (other === heading || !(other.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        // Not the title of another card, nor a heading inside some other block in the same row of cards.
        const row = card.parentElement;
        if (cardOf(other) !== null || (row && row.contains(other) && other.parentElement !== row)) continue;
        sectionHeading = other;
      }
      if (sectionHeading && headingLevel(heading) !== null && headingLevel(sectionHeading) === headingLevel(heading)) {
        cardTitlesAtSectionLevel.push({ ...brief(heading), sectionHeading: text(sectionHeading, 80), card: path(card) });
      }
    }

    // A paragraph that opens with bold text and a line break, or that is bold as a whole: a heading in disguise?
    const boldLeads = [];
    const meaningful = (element) => [...element.childNodes].filter((node) => node.nodeType === Node.ELEMENT_NODE || node.textContent.trim());
    for (const element of deepQueryAll("p,li,dd")) {
      const children = meaningful(element);
      const first = children[0];
      if (!first || first.nodeType !== Node.ELEMENT_NODE || !first.matches("strong,b") || !isVisible(element)) continue;
      const lead = text(first, 100);
      if (!lead || closestComposed(element, "a[href],button,label")) continue;
      const breaksAfter = children[1]?.nodeName === "BR" || (first.lastElementChild?.localName === "br" && children.length > 1);
      const whole = children.length === 1 && element.localName === "p" && lead.length <= 100;
      if (!breaksAfter && !whole) continue;
      const rest = squash(children.slice(1).map((node) => node.textContent).join(" ")).slice(0, 80);
      boldLeads.push({ tag: element.localName, path: path(element), region: region(element), text: lead, kind: whole ? "whole-paragraph" : "lead-and-break", followedBy: rest });
    }

    // The same in a list item whose term is bold by its style, or stands on its own line without a break (NL-BE #3).
    const onOwnLine = (node) => node?.nodeType === Node.ELEMENT_NODE && !getComputedStyle(node).display.startsWith("inline");
    for (const element of deepQueryAll("li")) {
      if (!isVisible(element) || closestComposed(element, "nav,a[href],button,label")) continue;
      // A wrapper around the whole content of the item is not the term: look inside it.
      let children = meaningful(element);
      while (children.length === 1 && children[0].nodeType === Node.ELEMENT_NODE && children[0].matches("div,section,article,p")) children = meaningful(children[0]);
      const [first, second] = children;
      if (!second || first.nodeType !== Node.ELEMENT_NODE || first.matches(`h1,h2,h3,h4,h5,h6,[role=heading],ul,ol,${INTERACTIVE}`) || first.querySelector(`h1,h2,h3,h4,h5,h6,[role=heading],ul,ol,${INTERACTIVE}`)) continue;
      if (second.nodeName !== "BR" && !onOwnLine(first) && !onOwnLine(second)) continue;
      const after = children.slice(1).filter((node) => node.nodeName !== "BR");
      // Only a nested list below it: the term is the item that holds the list.
      if (after.length === 0 || after.every((node) => node.nodeType === Node.ELEMENT_NODE && node.matches("ul,ol"))) continue;
      const lead = text(first, 101);
      if (lead.length > 100 || !/\p{L}{2}/u.test(lead)) continue;
      const weightAt = (node) => Number(getComputedStyle(node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement).fontWeight);
      let innermost = first;
      while (innermost.childNodes.length === 1 && innermost.firstElementChild) innermost = innermost.firstElementChild;
      if (weightAt(innermost) < 600 || weightAt(after[0]) >= 600) continue;
      const known = [path(element).join(), path(first).join()];
      if (boldLeads.some((entry) => known.includes(entry.path.join()))) continue;
      boldLeads.push({ tag: "li", path: path(element), region: region(element), text: lead, kind: "lead-and-break", followedBy: squash(after.map((node) => node.textContent).join(" ")).slice(0, 80) });
    }

    // A short block that is only styled as a heading: no heading in the code, but bolder or larger than the text it stands above.
    const lookOf = (element) => ({ weight: Number(getComputedStyle(element).fontWeight), size: Number.parseFloat(getComputedStyle(element).fontSize) });
    const naming = new Set(deepQueryAll("[aria-labelledby],[aria-describedby]").flatMap((element) => `${element.getAttribute("aria-labelledby") ?? ""} ${element.getAttribute("aria-describedby") ?? ""}`.split(/\s+/)));
    for (const element of deepQueryAll("div,span,p,section,article")) {
      if (!isVisible(element) || getComputedStyle(element).display.startsWith("inline")) continue;
      const own = text(element, 101);
      if (own.length > 100 || !/\p{L}{3}/u.test(own) || /[.,:;]$/.test(own)) continue;
      // The block itself holds the text, at most with inline parts in it: a container of other blocks is not the title.
      if ([...element.querySelectorAll("*")].some((child) => !getComputedStyle(child).display.startsWith("inline")) || element.querySelector(INTERACTIVE)) continue;
      if (closestComposed(element, `h1,h2,h3,h4,h5,h6,[role=heading],a[href],button,label,legend,table,figure,li,dl,nav,header,footer,[role=tablist],[aria-live],[role=status],[role=alert],${INTERACTIVE}`)) continue;
      if (boldLeads.some((entry) => entry.path.join() === path(element).join())) continue;
      // The name or description of a group, field or table: the code says what it belongs to.
      if (element.id && naming.has(element.id)) continue;
      const position = sequence.findIndex((item) => item.text !== undefined && isComposedAncestor(element, item.parent));
      let next = position;
      while (sequence[next]?.text !== undefined && isComposedAncestor(element, sequence[next].parent)) next++;
      const following = position < 0 ? undefined : sequence[next];
      if (following?.text === undefined || closestComposed(following.parent, "nav,footer")) continue;
      const [mine, theirs] = [lookOf(sequence[position].parent), lookOf(following.parent)];
      if (!(mine.size >= theirs.size * 1.15 || (mine.size >= theirs.size && mine.weight >= 600 && theirs.weight < 600))) continue;
      boldLeads.push({ tag: element.localName, path: path(element), region: region(element), text: own, kind: "styled-block", followedBy: following.text.slice(0, 80) });
    }

    // Lines inside one element that each start with a dash: a list typed by hand.
    const dashLines = [];
    for (const element of deepQueryAll("p,li,dd,td")) {
      if (!element.querySelector(":scope > br") || !isVisible(element)) continue;
      const lines = [""];
      for (const node of element.childNodes) {
        if (node.nodeName === "BR") lines.push("");
        else if (!node.matches?.("ul,ol")) lines[lines.length - 1] += node.textContent;
      }
      const dashed = lines.map(squash).filter((line) => DASH_LINE.test(line));
      if (dashed.length >= 2) dashLines.push({ tag: element.localName, path: path(element), region: region(element), text: squash(lines[0]).slice(0, 80), lines: dashed.slice(0, 6).map((line) => line.slice(0, 60)), lineCount: dashed.length });
    }

    return {
      beforeHeading: beforeHeading.slice(0, MAX_CANDIDATES),
      headingsWithoutContent: headingsWithoutContent.slice(0, MAX_CANDIDATES),
      cardTitlesAtSectionLevel: cardTitlesAtSectionLevel.slice(0, MAX_CANDIDATES),
      boldLeads: boldLeads.slice(0, MAX_CANDIDATES),
      dashLines: dashLines.slice(0, MAX_CANDIDATES),
    };
  }

  const RADIO = "input[type=radio],[role=radio]";
  const CHOICE_GROUP = "fieldset:not([role]),[role~=group],[role~=radiogroup]";

  /**
   * Which radio buttons belong together, and the groups around each: per radio button the number of its set and every
   * group element above it, nearest first, also across shadow boundaries. The role and name of a group are asked of the
   * accessibility tree afterwards (`ref`). A set is what the browser takes as one: the same name in the same form. Radio
   * buttons that each stand in a shadow root of their own have no form; there the form around them counts. Without a name
   * (role=radio, or a script that keeps the choice) it is the radiogroup, or else the smallest part of the page that
   * holds more than one of them.
   */
  function radioChoices(all) {
    // A radio button inside an element with role=radio is that element's own drawing, not a second choice.
    const radios = all.filter((element) => element.matches(RADIO) && !closestComposed(composedParent(element), "[role=radio]"));
    const nameOf = (radio) => radio.getAttribute("name") || null;
    const ancestors = (element) => {
      const chain = [];
      for (let current = composedParent(element); current; current = composedParent(current)) chain.push(current);
      return chain;
    };
    const chains = new Map(radios.map((radio) => [radio, ancestors(radio)]));
    const unnamedWithin = new Map();
    const namedInRoot = new Map();
    for (const radio of radios) {
      const name = nameOf(radio);
      if (name === null) for (const ancestor of chains.get(radio)) unnamedWithin.set(ancestor, (unnamedWithin.get(ancestor) ?? 0) + 1);
      else {
        const names = namedInRoot.get(radio.getRootNode()) ?? new Map();
        namedInRoot.set(radio.getRootNode(), names.set(name, (names.get(name) ?? 0) + 1));
      }
    }
    const holderOf = (radio) => {
      const name = nameOf(radio);
      const chain = chains.get(radio);
      if (name === null) return chain.find((ancestor) => ancestor.matches("[role~=radiogroup]")) ?? chain.find((ancestor) => unnamedWithin.get(ancestor) > 1) ?? radio;
      const root = radio.getRootNode();
      const form = member(radio, "form");
      if (form instanceof Element) return form;
      if (root !== document && namedInRoot.get(root).get(name) > 1) return root;
      return chain.find((ancestor) => ancestor.localName === "form") ?? document;
    };
    const sets = new Map();
    const refs = new Map();
    const choices = new Map();
    let count = 0;
    for (const radio of radios) {
      const holder = holderOf(radio);
      const byName = sets.get(holder) ?? new Map();
      sets.set(holder, byName);
      const name = nameOf(radio);
      if (!byName.has(name)) byName.set(name, count++);
      const groups = chains.get(radio).filter((ancestor) => ancestor.matches(CHOICE_GROUP));
      for (const group of groups) if (!refs.has(group)) refs.set(group, { ref: register(group), path: path(group) });
      choices.set(radio, { set: byName.get(name), groups: groups.map((group) => refs.get(group)) });
    }
    return choices;
  }

  function collectFacts() {
    if (ownWorld) ask("clear");
    else registry.length = 0;
    const all = [...deepElements()];
    const select = (selector) => all.filter((element) => element.matches(selector));

    const headings = select(HEADING).map((element) => ({
      ...describe(element),
      level: headingLevel(element),
    }));
    const visibleHeadings = select(HEADING).filter(isVisible);

    const landmarks = select(
      "main,nav,header,footer,aside,section[aria-label],section[aria-labelledby],form[aria-label],form[aria-labelledby],search," +
        "[role=main],[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=search],[role=region],[role=form]",
    )
      .filter(isVisible)
      .map((element) => ({ ...describe(element), inMain: closestComposed(composedParent(element), "main,[role=main]") !== null }));

    const images = select("img,svg,[role=img],canvas,input[type=image],area,object,embed")
      .filter((element) => element.localName !== "svg" || !element.parentElement?.closest("svg"))
      .map((element) => ({
        ...describe(element),
        alt: element.getAttribute("alt"),
        src: member(element, "currentSrc") || element.getAttribute("src") || null,
        svgTitle: element.localName === "svg" ? (element.querySelector(":scope > title")?.textContent ?? null) : null,
        inInteractive: closestComposed(composedParent(element) ?? element, INTERACTIVE)?.localName ?? null,
        interactiveText: text(closestComposed(composedParent(element) ?? element, INTERACTIVE) ?? document.createElement("i"), 80),
        context: headingContext(element, visibleHeadings),
      }));

    const backgroundImages = all
      .filter((element) => isVisible(element) && getComputedStyle(element).backgroundImage.includes("url("))
      .map((element) => ({ ...describe(element), backgroundImage: getComputedStyle(element).backgroundImage.slice(0, 200) }));

    const links = select("a[href],[role=link]").map((element) => {
      const context = headingContextOf(element, visibleHeadings);
      // Only a sentence, paragraph, list item or table cell is context that assistive technology can give with a link.
      const sentence = closestComposed(composedParent(element), SENTENCE);
      return {
        ...describe(element),
        href: linkAddress(element),
        target: element.getAttribute("target"),
        context: context.text,
        contextFrom: context.from,
        sentence: sentence ? text(sentence, 160) : null,
        sentenceFrom: sentence ? sentence.localName : null,
        parentItem: parentItemOf(element),
        figureCaption: figureCaption(element),
        parentTag: composedParent(element)?.localName ?? null,
        coveredText: coveredText(element),
      };
    });

    const choices = radioChoices(all);
    const controls = select(INTERACTIVE)
      .filter((element) => !element.matches("a[href]"))
      .map((element) => ({
        ...describe(element),
        type: element.getAttribute("type"),
        name: element.getAttribute("name"),
        autocomplete: element.getAttribute("autocomplete"),
        required: member(element, "required") === true || element.getAttribute("aria-required") === "true",
        placeholder: element.getAttribute("placeholder"),
        tabindex: element.getAttribute("tabindex"),
        disabled: member(element, "disabled") === true || element.getAttribute("aria-disabled") === "true",
        labelText: member(element, "labels") ? [...member(element, "labels")].map((label) => text(label, 120)).join(" | ") : null,
        inForm: closestComposed(element, "form,[role=form],nldd-form") !== null,
        ...(choices.has(element) ? { choice: choices.get(element) } : {}),
        ...notRendered(element),
      }));

    const langParts = select("[lang]")
      .filter((element) => element !== document.documentElement)
      .map((element) => ({ ...describe(element), langValue: element.getAttribute("lang") }));

    const iframes = select("iframe,frame").map((element) => ({
      ...describe(element),
      title: element.getAttribute("title"),
      src: element.getAttribute("src"),
    }));

    const tables = select("table,[role=table],[role=grid]").map((element) => ({
      ...describe(element),
      caption: text(element.querySelector("caption") ?? document.createElement("i"), 120),
      headerCells: element.querySelectorAll("th,[role=columnheader],[role=rowheader]").length,
      rows: element.querySelectorAll("tr,[role=row]").length,
      // The widest row, with the columns a cell spans: two columns of pairs are something else than a grid of data.
      columns: Math.max(0, ...[...element.querySelectorAll("tr,[role=row]")].map((row) => [...row.querySelectorAll("td,th,[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]")].filter((cell) => cell.closest("tr,[role=row]") === row).reduce((sum, cell) => sum + (cell.colSpan || Number(cell.getAttribute("aria-colspan")) || 1), 0))),
      layoutRole: element.getAttribute("role") === "presentation" || element.getAttribute("role") === "none",
    }));

    const ids = new Map();
    for (const element of all) {
      if (!element.id) continue;
      const key = `${path(element).length}:${element.id}`;
      ids.set(key, (ids.get(key) ?? 0) + (element.getRootNode() === document ? 1 : 0));
    }

    const viewportMeta = document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? null;
    const mainText = flatText(deepQueryAll("main,[role=main]")[0] ?? document.body).join(" ").replace(/\s+/g, " ").trim().slice(0, 4000);

    return {
      url: location.href,
      title: document.title,
      lang: document.documentElement.getAttribute("lang"),
      dir: document.documentElement.getAttribute("dir"),
      viewportMeta,
      headings,
      landmarks,
      images,
      backgroundImages,
      links,
      controls,
      clickables: clickables(),
      series: seriesParts(),
      structure: structureCandidates(visibleHeadings),
      langParts,
      iframes,
      tables,
      mainText,
      ...watchedCounts(),
      counts: {
        elements: all.length,
        shadowRoots: all.filter((element) => element.shadowRoot).length,
        customElements: [...new Set(all.map((e) => e.localName).filter((name) => name.includes("-")))].sort(),
        audio: select("audio").length,
        video: select("video").length,
        autoplayMedia: select("audio[autoplay],video[autoplay]").length,
        track: select("track").length,
        canvas: select("canvas").length,
        objectEmbed: select("object,embed").length,
        iframe: iframes.length,
        forms: select("form,[role=form],nldd-form").length,
        passwordFields: select('input[type="password"]').length,
        fileInputs: select('input[type="file"]').length,
        draggable: select('[draggable="true"]').length,
        dialogs: select("dialog,[role=dialog],[role=alertdialog]").length,
        details: select("details").length,
        liveRegions: select("[aria-live],[role=status],[role=alert],[role=log],output").length,
        accesskeys: select("[accesskey]").length,
        metaRefresh: document.querySelectorAll('meta[http-equiv="refresh" i]').length,
        marqueeBlink: select("marquee,blink").length,
        positiveTabindex: select("[tabindex]").filter((element) => Number(element.getAttribute("tabindex")) > 0).length,
        duplicateIds: [...ids.values()].filter((count) => count > 1).length,
        runningAnimations: document.getAnimations().filter((animation) => animation.playState === "running").length,
        tables: tables.length,
        lists: select("ul,ol,dl,[role=list]").length,
        images: images.length,
        headings: headings.length,
      },
    };
  }

  /** Tag vocabulary of the page: pages built from the same components share a template. */
  function templateSignature() {
    return [...new Set([...deepElements(document.body)].map((element) => element.localName))].sort().join(" ");
  }

  /** Text and structure without volatile attributes: the fingerprint of what was evaluated. */
  function contentSnapshot() {
    const volatile = new Set(["nonce", "style", "data-hydrated"]);
    const lines = [];
    const visit = (node, depth) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.textContent.replace(/\s+/g, " ").trim();
        if (value) lines.push(`${"  ".repeat(depth)}"${value}"`);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || ["script", "style", "noscript"].includes(node.localName)) return;
      const attributes = [...node.attributes]
        .filter((attribute) => !volatile.has(attribute.name))
        .map((attribute) => `${attribute.name}=${JSON.stringify(attribute.value)}`)
        .sort()
        .join(" ");
      lines.push(`${"  ".repeat(depth)}<${node.localName}${attributes ? ` ${attributes}` : ""}>`);
      if (node.shadowRoot) {
        lines.push(`${"  ".repeat(depth + 1)}#shadow-root`);
        for (const child of node.shadowRoot.childNodes) visit(child, depth + 2);
      }
      for (const child of node.childNodes) visit(child, depth + 1);
    };
    visit(document.documentElement, 0);
    return lines.join("\n");
  }

  // What a visitor reads, hears or operates, with its value: a change here is a change of the page.
  const STEADY_ATTRIBUTES = new Set(["role", "alt", "title", "lang", "dir", "type", "name", "placeholder", "label", "abbr", "scope", "colspan", "rowspan", "autocomplete", "inputmode", "accesskey", "contenteditable", "disabled", "required", "readonly", "multiple", "min", "max", "step", "pattern", "maxlength", "controls", "autoplay", "loop", "muted", "download", "target", "method"]);
  // Addresses: kept without the tokens a new build or a new session puts in them.
  const ADDRESS_ATTRIBUTES = new Set(["href", "src", "poster", "action", "data", "cite"]);
  // References to an id: an id can be made anew on every load, so only that there is a reference counts.
  const REFERENCE_ATTRIBUTES = new Set(["for", "headers", "list", "form", "aria-labelledby", "aria-describedby", "aria-controls", "aria-owns", "aria-activedescendant", "aria-details", "aria-errormessage", "aria-flowto"]);
  // States a script sets after loading, or a slider changes with time: the same page, in another moment.
  const MOMENT_ATTRIBUTES = new Set(["aria-hidden", "aria-expanded", "aria-selected", "aria-pressed", "aria-checked", "aria-current", "aria-busy", "aria-valuenow", "aria-valuetext"]);
  const MONTH = "(?:januari|january|jan|februari|february|feb|maart|march|mrt|mar|april|apr|mei|may|juni|june|jun|juli|july|jul|augustus|august|aug|september|sept|sep|oktober|october|okt|oct|november|nov|december|dec)(?![a-z])\\.?";
  const WEEKDAY = "(?:(?:maan|dins|woens|donder|vrij|zater|zon)dag|(?:mon|tues|wednes|thurs|fri|satur|sun)day|ma|di|wo|do|vr|za|zo|mon|tue|wed|thu|fri|sat|sun)\\.?,?\\s+";
  const MOMENTS = [
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
    new RegExp(`\\b(?:${WEEKDAY})?\\d{1,2}[-/.]\\d{1,2}[-/.](?:\\d{4}|\\d{2})\\b`, "gi"),
    new RegExp(`\\b(?:${WEEKDAY})?\\d{1,2}(?:st|nd|rd|th|e)?\\s+${MONTH}(?:\\s+\\d{4})?`, "gi"),
    new RegExp(`\\b(?:${WEEKDAY})?${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`, "gi"),
    /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:uur|u|am|pm)\b)?/gi,
    /\b\d{1,2}\.\d{2}\s*(?:uur|u)\b/gi,
    /\b\d+\s+(?:seconden?|sec|minuut|minuten|min|uur|uren|dagen|dag|weken|week|maanden|maand|jaren|jaar|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+(?:geleden|ago)\b/gi,
    /\b(?:vandaag|gisteren|morgen|today|yesterday|tomorrow)\b/gi,
  ];

  /** Text without the dates and times that differ from one day or load to the next. */
  function withoutMoments(text) {
    return MOMENTS.reduce((value, pattern) => value.replace(pattern, "{tijd}"), text);
  }

  /** An identifier or token in an address or name: a build hash, a version stamp, a session or a uuid. */
  function withoutTokens(value) {
    return value
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "~")
      .replace(/[A-Za-z0-9]{6,}/g, (run) => (/\d/.test(run) && (run.length >= 8 || /^[0-9a-f]+$/i.test(run)) ? "~" : run));
  }

  /** An address as it points: on the same site without the origin; for a file the page loads (an image, a frame) without the query. */
  function steadyAddress(raw, name) {
    const value = raw.trim();
    if (/^(?:data|blob):/i.test(value)) return value.slice(0, value.indexOf(":") + 1);
    try {
      const url = new URL(value, document.baseURI);
      if (!/^https?:$/.test(url.protocol)) return withoutTokens(value);
      const loaded = name !== "href" && name !== "action" && name !== "cite";
      const place = `${url.origin === location.origin ? "" : url.origin}${url.pathname}${loaded ? "" : url.search}${url.hash}`;
      return withoutTokens(place);
    } catch {
      return withoutTokens(value);
    }
  }

  /**
   * Text, structure and controls of the page as a visitor meets them, without what differs from one
   * load to the next while the page stays the same: the head with its build hashes, class names, ids
   * and the references to them, styles, nonces, data attributes, states a script or a slider sets,
   * tokens in addresses, and dates and times in the text. A later sweep compares this to decide
   * whether a page is still the page that was measured.
   */
  function visitorSnapshot() {
    const lines = [`title "${withoutMoments(document.title.replace(/\s+/g, " ").trim())}"`, `lang ${document.documentElement.getAttribute("lang") ?? ""}`];
    const attributesOf = (element) => {
      const kept = [];
      for (const { name, value } of element.attributes) {
        if (REFERENCE_ATTRIBUTES.has(name)) kept.push(name);
        else if (ADDRESS_ATTRIBUTES.has(name)) kept.push(`${name}=${JSON.stringify(steadyAddress(value, name))}`);
        else if (name === "tabindex") {
          // Only a positive order is part of the page (2.4.3); 0 and -1 move with a slider.
          if (Number(value) > 0) kept.push(`${name}=${JSON.stringify(value)}`);
        } else if (name === "value") {
          // The label of a button; the value of a field is filled in, or a token of the session.
          if (element.localName === "input" && ["button", "submit", "reset"].includes(element.type)) kept.push(`${name}=${JSON.stringify(withoutMoments(value))}`);
        } else if (name === "name") kept.push(`${name}=${JSON.stringify(withoutTokens(value))}`);
        else if (STEADY_ATTRIBUTES.has(name) || (name.startsWith("aria-") && !MOMENT_ATTRIBUTES.has(name))) kept.push(`${name}=${JSON.stringify(withoutMoments(value.replace(/\s+/g, " ").trim()))}`);
      }
      return kept.sort().join(" ");
    };
    const visitChildren = (nodes, depth) => {
      // Text split over several nodes is one text: a script may split it differently on another load.
      let text = "";
      const flush = () => {
        const value = withoutMoments(text.replace(/\s+/g, " ").trim());
        if (value) lines.push(`${"  ".repeat(depth)}"${value}"`);
        text = "";
      };
      for (const child of nodes) {
        if (child.nodeType === Node.TEXT_NODE) text += child.textContent;
        else if (child.nodeType === Node.ELEMENT_NODE) {
          if (["script", "style", "noscript", "template", "link", "meta", "base"].includes(child.localName)) continue;
          flush();
          visit(child, depth);
        }
      }
      flush();
    };
    const visit = (element, depth) => {
      const attributes = attributesOf(element);
      lines.push(`${"  ".repeat(depth)}<${element.localName}${attributes ? ` ${attributes}` : ""}>`);
      if (element.shadowRoot) {
        lines.push(`${"  ".repeat(depth + 1)}#shadow-root`);
        visitChildren(element.shadowRoot.childNodes, depth + 2);
      }
      visitChildren(element.childNodes, depth + 1);
    };
    if (document.body) visit(document.body, 0);
    return lines.join("\n");
  }

  /**
   * The links to follow: those on the origin of the page, and on the other origins of the site
   * when it has more than one (`origins`, given with --also-origin at inventory).
   */
  function sameOriginLinks(origins = []) {
    const own = new Set([location.origin, ...origins]);
    const urls = new Set();
    for (const element of deepElements()) {
      const raw = element.getAttribute?.("href");
      if (!raw || element.localName === "link") continue;
      try {
        const url = new URL(raw, document.baseURI);
        if (!own.has(url.origin)) continue;
        url.hash = "";
        urls.add(url.href);
      } catch {
        // Not a URL (for example "javascript:"); nothing to follow.
      }
    }
    return [...urls].sort();
  }

  function deepActiveElement() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }

  /**
   * The nearest ancestor that clips or scrolls horizontally. Content past the edge of the
   * window can be reached when that container scrolls, and cannot when it only clips.
   * Null when nothing clips: then the page itself scrolls sideways.
   */
  function overflowContainer(element) {
    for (let current = composedParent(element); current; current = composedParent(current)) {
      const overflowX = getComputedStyle(current).overflowX;
      if (overflowX === "visible") continue;
      return { tag: current.localName, path: path(current), overflowX, scrollWidth: current.scrollWidth, clientWidth: current.clientWidth };
    }
    return null;
  }

  /**
   * Whether an element that hides its overflow and overflows holds the text that is cut off:
   * text of its own, or a descendant with text whose box sticks out past its padding box. A
   * tile with a fixed height and overflow:hidden holds its lines in spans, and the line that
   * falls away belongs to a span; an image or a decoration that sticks out does not count.
   */
  function cutsOffText(element) {
    const outer = element.getBoundingClientRect();
    const left = outer.left + element.clientLeft;
    const top = outer.top + element.clientTop;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const holder = node.parentElement;
      if (holder === element) return true;
      if (!isVisible(holder)) continue;
      const rect = holder.getBoundingClientRect();
      if (rect.left < left - 1 || rect.top < top - 1 || rect.right > left + element.clientWidth + 1 || rect.bottom > top + element.clientHeight + 1) return true;
    }
    return false;
  }

  /** A line of text counts as cut off when more than this many pixels of its text box lie outside the box that clips it. */
  const TEXT_CUT_MIN_PX = 2;

  /**
   * How much of the text of an element that hides its overflow lies outside its padding box,
   * measured on the boxes of the lines of text themselves (Range.getClientRects), not on the
   * boxes of the elements that hold them. Padding or line height that runs past the edge moves
   * no letter out of sight; a line whose text box sticks out does. `lost` is whether any text
   * disappears: a line cut off by more than TEXT_CUT_MIN_PX pixels, or a line out of sight.
   * `pixels` is how far text sticks out at most, also when that is too little to count.
   */
  function textCut(element) {
    const outer = element.getBoundingClientRect();
    const box = { left: outer.left + element.clientLeft, top: outer.top + element.clientTop };
    box.right = box.left + element.clientWidth;
    box.bottom = box.top + element.clientHeight;
    let linesCut = 0;
    let linesHidden = 0;
    let pixels = 0;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || !isVisible(node.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width < 1 || rect.height < 1) continue;
        const outside = Math.max(box.left - rect.left, box.top - rect.top, rect.right - box.right, rect.bottom - box.bottom, 0);
        pixels = Math.max(pixels, Math.round(outside));
        if (outside <= TEXT_CUT_MIN_PX) continue;
        linesCut++;
        if (rect.top >= box.bottom || rect.bottom <= box.top || rect.left >= box.right || rect.right <= box.left) linesHidden++;
      }
    }
    return { lost: linesCut > 0, linesCut, linesHidden, pixels };
  }

  /**
   * A short fingerprint of where everything on the page stands: the box of every element in the
   * document and its shadow roots, rounded to whole pixels, and the width the page scrolls to.
   * Two equal fingerprints a while apart mean the layout has come to rest. Reading it forces a
   * layout but needs no frame, so it also answers in a tab that does not paint.
   */
  function layoutSignature() {
    let hash = 0;
    let count = 0;
    const add = (value) => {
      hash = (Math.imul(hash, 31) + Math.round(value)) | 0;
    };
    for (const element of deepElements(document.body)) {
      const rect = element.getBoundingClientRect();
      add(rect.left);
      add(rect.top);
      add(rect.width);
      add(rect.height);
      count++;
    }
    add(document.documentElement.scrollWidth);
    add(document.documentElement.scrollHeight);
    return `${count}:${hash}`;
  }

  /**
   * Takes the focus off the field that has it, before another control is pressed: a field that is checked
   * when it is left shows its message then, and that is not what the press does (WCAG 2.5.2, #973).
   * A field that belongs to the control keeps it: its own, or one whose list closes when it is left.
   * Gives the field back when its focus was taken, to put it back if the control went away with it.
   */
  function leaveField(element) {
    const field = deepActiveElement();
    if (!field?.matches?.(ENTRY) || field === element || [...(field.labels ?? [])].some((label) => isComposedAncestor(label, element))) return null;
    if (field.getAttribute("aria-expanded") === "true" || element.closest("[role=listbox],[role=option],[role=dialog]") !== field.closest("[role=listbox],[role=option],[role=dialog]")) return null;
    field.blur();
    return field;
  }

  const DRAWN_CONTENT = "img,svg,canvas,video,audio,iframe,object,embed,picture,meter,progress,[aria-label],[role=img],[role=meter],[role=progressbar],[role=slider],[role=scrollbar]";

  /**
   * What there is to read, see or operate past the edge of the window the page scrolls to, the left one on a page from right to left:
   * text, a control or a picture, not a surface without content. A white strip drawn by ::before makes a
   * page scroll sideways and hides nothing (#974). At most `max` elements.
   */
  function contentPastEdge(edge, max = 5) {
    const found = [];
    const toLeft = [document.documentElement, document.body].some((root) => getComputedStyle(root).direction === "rtl");
    const past = (rect) => rect.width > 0 && rect.height > 0 && (toLeft ? rect.left < -1 : rect.right > edge + 1);
    for (const element of deepElements(document.body)) {
      if (found.length >= max) break;
      if (!isVisible(element) || visuallyHidden(element)) continue;
      const rects = [];
      if (element.matches(INTERACTIVE) || element.matches(DRAWN_CONTENT)) rects.push(element.getBoundingClientRect());
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...range.getClientRects());
      }
      if (getComputedStyle(element).backgroundImage.includes("url(")) rects.push(element.getBoundingClientRect());
      // Where a pseudo-element with a word, a glyph or a picture stands cannot be read, so its element counts as soon as that sticks out.
      for (const pseudo of ["::before", "::after"]) {
        const { content, backgroundImage } = getComputedStyle(element, pseudo);
        if (["none", "normal"].includes(content)) continue;
        if (content.replace(/["\s]/g, "") !== "" || backgroundImage.includes("url(")) rects.push(element.getBoundingClientRect());
      }
      const out = rects.find(past);
      if (!out) continue;
      const x = toLeft ? Math.min(-2, out.right - 1) : Math.max(edge + 1, out.left);
      const layer = pinnedBox(element);
      // A closed menu that is fixed beside the window does not come nearer when the page scrolls.
      if (layer && getComputedStyle(layer).position === "fixed") continue;
      if (cutOffAt(element, x, (out.top + out.bottom) / 2) === null) {
        const { tag, text, path: place } = describe(element);
        found.push({ tag, text, path: place });
      }
    }
    return found;
  }

  /**
   * Whether a visitor can move the page sideways. The body speaks for the window as long as the root says
   * nothing; once the root has an overflow of its own, the body is a box that can scroll by itself. What
   * `hidden` or `clip` holds still is as wide as it is, and only a script moves it.
   */
  function pageMovesSideways() {
    const root = document.documentElement;
    const own = getComputedStyle(root).overflowX;
    const body = getComputedStyle(document.body).overflowX;
    const moves = (value) => value !== "hidden" && value !== "clip";
    if (root.scrollWidth > root.clientWidth + 1 && moves(own === "visible" ? body : own)) return true;
    return own !== "visible" && body !== "visible" && moves(body) && document.body.scrollWidth > document.body.clientWidth + 1;
  }

  function overflowReport() {
    const viewportWidth = document.documentElement.clientWidth;
    const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    const offenders = [];
    const clipped = [];
    for (const element of deepElements(document.body)) {
      if (!isVisible(element)) continue;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (rect.right > viewportWidth + 1 && rect.width > 0 && style.position !== "fixed") {
        const parent = composedParent(element);
        const parentOverflows = parent && parent.getBoundingClientRect().right > viewportWidth + 1;
        if (!parentOverflows) offenders.push({ ...describe(element), right: Math.round(rect.right), overflowContainer: overflowContainer(element) });
      }
      const hidesOverflow = ["hidden", "clip"].includes(style.overflowX) || ["hidden", "clip"].includes(style.overflowY);
      if (hidesOverflow && (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1) && cutsOffText(element)) {
        clipped.push({
          ...describe(element),
          scroll: [element.scrollWidth, element.scrollHeight],
          client: [element.clientWidth, element.clientHeight],
          textOverflow: style.textOverflow,
          textCut: textCut(element),
        });
      }
    }
    // A page that scrolls sideways to nothing asks nobody to scroll: the width is reported, the scroll is not.
    const wider = scrollWidth > viewportWidth + 1;
    const pastEdge = wider ? contentPastEdge(viewportWidth) : [];
    // A page that holds its content still does not scroll: what stands past the edge is cut off, and a button may still bring it.
    const horizontalScroll = pastEdge.length > 0 && pageMovesSideways();
    const past = horizontalScroll ? { pastEdge } : pastEdge.length > 0 ? { cutOffPastEdge: pastEdge } : wider && pageMovesSideways() ? { scrollsToNothing: true } : {};
    return { viewportWidth, scrollWidth, horizontalScroll, ...past, offenders: offenders.slice(0, 50), clipped: clipped.slice(0, 50) };
  }

  // Fixed and sticky layers. One implementation for what lies under them (`overlays`), for the text
  // they lie over at a size (`textUnderFixedLayers`) and for targets near them (`targetSizes`).
  // Each scrolls the window and puts it back within one script: the browser paints nothing in between,
  // but the page does get one `scroll` event afterwards. A menu, popover or cookie notice that closes
  // on scroll closes then, so these are called only where their answer is read, and in an opened
  // state after the measurements that count most.

  /**
   * The nearest box around an element, or the element itself, that keeps its place in the window
   * while the page scrolls: `position: fixed`, or `sticky` once it sticks. Null for content that
   * scrolls with the page.
   */
  function pinnedBox(element) {
    for (let current = element; current; current = composedParent(current)) {
      const position = getComputedStyle(current).position;
      if (position === "fixed" || position === "sticky") return current;
    }
    return null;
  }

  /** Smaller than this is text that is hidden for the eye, not a line somebody reads. */
  const MIN_LINE_PX = 4;
  const SHOWN_DIALOG = "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]";

  /** Whether a layer is, lies in or holds a dialog that is shown: what a state opened, not something over the page. A closed help dialog in a fixed bar does not count. */
  function modalLayer(element) {
    const shown = (candidate) => (typeof candidate.checkVisibility === "function" ? candidate.checkVisibility() : true);
    if ([...element.querySelectorAll(SHOWN_DIALOG), ...(element.shadowRoot?.querySelectorAll(SHOWN_DIALOG) ?? [])].some(shown)) return true;
    for (let current = element; current; current = composedParent(current)) if (current.matches?.(SHOWN_DIALOG)) return true;
    return false;
  }

  /** Share of the window a rect of the window takes. */
  const windowShare = (rect) => (Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) * Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top))) / (innerWidth * innerHeight);

  /**
   * Every visible element with `position: fixed` or `sticky` that a pointer can reach, with its share
   * of the window now and whether it is a dialog. A sticky element further down the page has share 0
   * at the top and is still here: it covers what scrolls under it later.
   */
  function fixedLayers() {
    const layers = [];
    for (const element of deepElements(document.body)) {
      const style = getComputedStyle(element);
      if ((style.position !== "fixed" && style.position !== "sticky") || style.pointerEvents === "none" || !isVisible(element)) continue;
      layers.push({ element, position: style.position, share: Math.round(windowShare(element.getBoundingClientRect()) * 1000) / 1000, modal: modalLayer(element) });
    }
    return layers;
  }

  /** What is painted on top at a point of the window, also inside a shadow tree. */
  function paintedAt(x, y) {
    let top = document.elementFromPoint(x, y);
    for (let inner = top?.shadowRoot?.elementFromPoint(x, y); top && inner && inner !== top; inner = top.shadowRoot?.elementFromPoint(x, y)) top = inner;
    return top;
  }

  /**
   * Whether the user cannot scroll the window: the root, or the body when its overflow reaches the
   * window, hides its vertical overflow. That is the scroll lock of an open menu, a modal or a cookie
   * wall. `window.scrollTo` still moves such a window; a user cannot.
   */
  function scrollLocked() {
    const locks = (element) => element !== null && ["hidden", "clip"].includes(getComputedStyle(element).overflowY);
    const root = document.documentElement;
    // The overflow of the body applies to the window only when the root's is visible (CSS Overflow 3, propagation).
    return locks(root) || (getComputedStyle(root).overflowY === "visible" && locks(document.body));
  }

  /** How far the user can scroll the window down; 0 when the page does not scroll or is locked. */
  const scrollRoom = () => (scrollLocked() ? 0 : Math.max(0, (document.scrollingElement ?? document.documentElement).scrollHeight - innerHeight));

  /** At most this many scroll positions per question, at least this many pixels apart. */
  const SCROLL_PLACES = 48;
  const SCROLL_STEP = 8;

  /** Scroll positions from `from` to `to`, both included, evenly apart. Empty when `to` lies before `from`. */
  function scrollPlaces(from, to, count = SCROLL_PLACES) {
    if (to < from) return [];
    if (to === from) return [Math.round(from)];
    const step = Math.max(SCROLL_STEP, (to - from) / (count - 1));
    const places = [];
    for (let place = from; place < to; place += step) places.push(Math.round(place));
    places.push(Math.round(to));
    return [...new Set(places)];
  }

  /**
   * Scroll the window to each place, measure there, and put the window back, all within one script.
   * `measure` gets the scroll position the window reached, which at the end of the page can be less, and the place asked for.
   */
  function atScrollPlaces(places, measure) {
    const left = window.scrollX;
    const was = window.scrollY;
    try {
      return places.map((place) => {
        if (Math.round(window.scrollY) !== place) window.scrollTo({ left, top: place, behavior: "instant" });
        return measure(window.scrollY, place);
      });
    } finally {
      if (window.scrollY !== was) window.scrollTo({ left, top: was, behavior: "instant" });
    }
  }

  /** The nearest element around this one that scrolls on its own, not the window: an app shell's `main`, a panel. Null when there is none. */
  function innerScroller(element) {
    for (let current = composedParent(element); current && current !== document.body && current !== document.documentElement; current = composedParent(current)) {
      const style = getComputedStyle(current);
      if (["auto", "scroll", "overlay"].includes(style.overflowY) && current.scrollHeight > current.clientHeight + 1) return current;
    }
    return null;
  }

  /** The layer from `layers` painted over a part of a rect of the window, other than one that holds `owner`; null when none is. The hit-test is at the middle of the overlap. */
  function layerOver(rect, layers, owner) {
    for (const layer of layers) {
      if (isComposedAncestor(layer, owner)) continue;
      const box = layer.getBoundingClientRect();
      const left = Math.max(rect.left, box.left, 0);
      const right = Math.min(rect.right, box.right, innerWidth);
      const top = Math.max(rect.top, box.top, 0);
      const bottom = Math.min(rect.bottom, box.bottom, innerHeight);
      if (right - left < 1 || bottom - top < 1) continue;
      const painted = paintedAt((left + right) / 2, (top + bottom) / 2);
      if (painted && isComposedAncestor(layer, painted)) return layer;
    }
    return null;
  }

  /** Whether a rect of the window lies inside it, from left to right and from top to bottom. */
  const inWindow = (rect) => rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;

  /**
   * The text nodes of the page with something to read, each with the element it belongs to, at most
   * `max`, in tree order. `rest` counts the ones past the limit.
   */
  function pageTextNodes(max) {
    const nodes = [];
    let rest = 0;
    for (const element of deepElements(document.body)) {
      if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(element.tagName)) continue;
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !(node.nodeValue ?? "").trim()) continue;
        if (nodes.length >= max) rest++;
        else nodes.push({ owner: element, node });
      }
    }
    return { nodes, rest };
  }

  const OVERLAY_CONTROLS = "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [role=switch]";
  /** At most this many lines of text and controls are counted under the layers. */
  const OVERLAY_ITEMS = 1500;
  /** At most this many layers, the largest first. */
  const OVERLAY_LAYERS = 10;

  /**
   * Elements that stay in place while the page scrolls, how much of the window each covers, and what
   * of the page lies under it: with the page where it stands, and at half a window, a whole window and
   * the end of the page further down. The largest ten, by their share of the window now.
   */
  function overlays() {
    const kept = fixedLayers()
      .filter((layer) => layer.share > 0)
      .sort((a, b) => b.share - a.share)
      .slice(0, OVERLAY_LAYERS);
    if (kept.length === 0) return [];
    const items = [];
    for (const element of deepElements(document.body)) {
      if (items.length >= OVERLAY_ITEMS) break;
      if (element.matches(OVERLAY_CONTROLS)) items.push({ owner: element, kind: "controls", rects: () => [element.getBoundingClientRect()], label: (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || element.localName });
    }
    for (const { owner, node } of pageTextNodes(Math.max(0, OVERLAY_ITEMS - items.length)).nodes) {
      const range = document.createRange();
      range.selectNodeContents(node);
      items.push({ owner, kind: "text", rects: () => [...range.getClientRects()], label: (node.nodeValue ?? "").replace(/\s+/g, " ").trim().slice(0, 60) });
    }
    const measure = () => {
      const counts = kept.map(() => ({ text: 0, ofText: 0, controls: 0, ofControls: 0, example: null }));
      const boxes = kept.map((entry) => entry.element.getBoundingClientRect());
      for (const item of items) {
        for (const rect of item.rects()) {
          if (rect.width < MIN_LINE_PX || rect.height < MIN_LINE_PX) continue;
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
          let top;
          kept.forEach((entry, index) => {
            if (isComposedAncestor(entry.element, item.owner)) return;
            const count = counts[index];
            if (item.kind === "text") count.ofText++;
            else count.ofControls++;
            const box = boxes[index];
            if (x < box.left || x > box.right || y < box.top || y > box.bottom) return;
            if (top === undefined) top = paintedAt(x, y);
            if (!top || !isComposedAncestor(entry.element, top)) return;
            count[item.kind]++;
            count.example ??= item.label;
          });
        }
      }
      return counts;
    };
    const top = measure();
    const room = scrollRoom();
    const was = Math.round(window.scrollY);
    const places = [...new Set([innerHeight / 2, innerHeight, room].map((place) => Math.round(Math.min(place, room))))].filter((place) => place > was);
    let scrolled = null;
    for (const here of atScrollPlaces(places, (scrollY) => ({ scrollY, counts: measure() }))) {
      scrolled = scrolled === null ? here.counts : scrolled.map((best, index) => (here.counts[index].text + here.counts[index].controls > best.text + best.controls ? here.counts[index] : best));
    }
    return kept.map((entry, index) => {
      const described = describe(entry.element);
      return { tag: described.tag, path: described.path, text: described.text.slice(0, 80), position: entry.position, share: entry.share, covers: { top: top[index], scrolled: scrolled ? scrolled[index] : null }, modal: entry.modal };
    });
  }

  /** The grid of points the cover of the window is read at. */
  const COVER_COLUMNS = 10;
  const COVER_ROWS = 16;
  /** From this share of the window on, what lies over the page covers (nearly) all of it: a menu under a header of 100 pixels does. */
  const COVERS_WINDOW = 0.8;
  const BEHIND_EXAMPLES = 6;

  /** Whether an element is taken out of the flow or is a dialog or popover that is shown: what can lie over the page. */
  function canLieOver(element) {
    return ["fixed", "absolute", "sticky"].includes(getComputedStyle(element).position) || element.matches(SHOWN_DIALOG) || element.matches(":popover-open");
  }

  /** Whether an element lets what is under it shine through: no background of its own up to and with `layer`, or one that is not solid. */
  function seeThrough(element, layer) {
    for (let current = element; current; current = composedParent(current)) {
      const style = getComputedStyle(current);
      if (Number(style.opacity) < 0.95) return true;
      if (current.matches("img,video,canvas") || style.backgroundImage.includes("url(") || toRgba(style.backgroundColor)[3] >= 0.95) {
        for (let up = current; up && up !== layer; up = composedParent(up)) if (Number(getComputedStyle(up).opacity) < 0.95) return true;
        return Number(getComputedStyle(layer).opacity) < 0.95;
      }
      if (current === layer) return true;
    }
    return true;
  }

  /**
   * When something covers (nearly) the whole window, as a menu on a phone does: what of the page lies behind it, and whether
   * assistive technology still gets it (WCAG 1.3.2). Null when nothing does, or nothing lies behind. `behind` counts text and controls
   * that a visitor can not see while the layer is open: `exposed` is still read out, `closedOff` is inert or aria-hidden or outside
   * a modal dialog of the browser. `betweenButtonAndLayer` counts the exposed ones that are read after the button that opened the layer and
   * before the layer (null when it is not known which button that is, or it lies in the layer), `amongLayer` those read in the middle of it.
   * `focusPath` is where opening left the focus; without it, where the focus is now.
   */
  function behindLayer(focusPath = null) {
    const places = new Map();
    const order = [...deepElements(document.body)];
    order.forEach((element, index) => places.set(element, index));
    const items = pageTextNodes(MAX_TEXT_NODES).nodes.map(({ owner, node }) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return { owner, kind: "text", rect: range.getBoundingClientRect(), label: node.nodeValue.replace(/\s+/g, " ").trim() };
    });
    for (const element of order) if (element.matches(OVERLAY_CONTROLS)) items.push({ owner: element, kind: "controls", rect: element.getBoundingClientRect(), label: text(element, 60) || element.localName });
    const shown = items.filter(({ owner, rect }) => rect.width > 0 && rect.height > 0 && isVisible(owner) && !visuallyHidden(owner) && rect.right > 0 && rect.left < innerWidth && rect.bottom + window.scrollY > 0);
    // What is painted in the middle of each item, and with that the layers that hide something: the outermost that does not hold the item itself.
    const layers = new Set();
    for (const item of shown) {
      const x = (Math.max(0, item.rect.left) + Math.min(innerWidth, item.rect.right)) / 2;
      const y = (item.rect.top + item.rect.bottom) / 2;
      if (y < 0 || y >= innerHeight) continue;
      const top = paintedAt(x, y);
      if (!top || isComposedAncestor(item.owner, top) || isComposedAncestor(top, item.owner)) {
        item.seen = true;
        continue;
      }
      let layer = null;
      for (let current = top; current && current !== document.body && !isComposedAncestor(current, item.owner); current = composedParent(current)) if (canLieOver(current)) layer = current;
      if (layer) layers.add(layer);
      else item.seen = true;
    }
    if (layers.size === 0) return null;
    const layerOf = (element) => [...layers].find((layer) => isComposedAncestor(layer, element)) ?? null;
    let covered = 0;
    let solid = 0;
    for (let row = 0; row < COVER_ROWS; row++) {
      for (let column = 0; column < COVER_COLUMNS; column++) {
        const top = paintedAt(((column + 0.5) * innerWidth) / COVER_COLUMNS, ((row + 0.5) * innerHeight) / COVER_ROWS);
        const layer = top && layerOf(top);
        if (!layer) continue;
        covered++;
        if (!seeThrough(top, layer)) solid++;
      }
    }
    const share = (count) => Math.round((count / (COVER_ROWS * COVER_COLUMNS)) * 100) / 100;
    if (share(covered) < COVERS_WINDOW) return null;
    const inside = new Map([...layers].map((layer) => [layer, []]));
    const behind = [];
    for (const item of shown) {
      const layer = layerOf(item.owner);
      if (layer) inside.get(layer).push(item);
      else if (!item.seen) behind.push(item);
    }
    if (behind.length === 0) return null;
    // A dark sheet and the panel on it are two layers: the one with the content is the one a visitor reads.
    const [main, content] = [...inside.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    const modals = order.filter((element) => element.matches(":modal"));
    const closedOff = (element) => closestComposed(element, '[inert],[aria-hidden="true"]') !== null || (modals.length > 0 && !modals.some((modal) => isComposedAncestor(modal, element)));
    const exposed = behind.filter((item) => !closedOff(item.owner));
    const count = (list) => ({ text: list.filter((item) => item.kind === "text").length, controls: list.filter((item) => item.kind === "controls").length });
    const at = (item) => places.get(item.owner);
    const positions = content.map(at);
    const first = positions.length > 0 ? positions.reduce((a, b) => Math.min(a, b)) : places.get(main);
    const last = positions.length > 0 ? positions.reduce((a, b) => Math.max(a, b)) : places.get(main);
    const between = (from, to) => exposed.filter((item) => item.kind === "text" && at(item) > from && at(item) < to).length;
    const focused = focusPath ? resolve(focusPath) : deepActiveElement();
    const focus = focused && focused !== document.body && focused !== document.documentElement ? focused : null;
    const focusInLayer = focus !== null && layerOf(focus) !== null;
    const button = focus && !focusInLayer ? focus : (order.find((element) => element.getAttribute("aria-expanded") === "true" && isVisible(element) && !layerOf(element)) ?? null);
    const buttonAt = button ? places.get(button) : undefined;
    const described = describe(main);
    return {
      viewport: { width: innerWidth, height: innerHeight },
      share: share(covered),
      solidShare: share(solid),
      layer: { tag: described.tag, path: described.path, role: main.getAttribute("role"), ariaLabel: described.ariaLabel, text: described.text.slice(0, 80) },
      ariaModal: [...layers].some((layer) => closestComposed(layer, "[aria-modal=true]") !== null || composedWithin(layer, "[aria-modal=true]").some(isVisible)),
      focusInLayer,
      button: button ? { tag: button.localName, text: text(button, 60) || button.getAttribute("aria-label") || "", path: path(button) } : null,
      behind: { exposed: count(exposed), closedOff: count(behind.filter((item) => closedOff(item.owner))) },
      betweenButtonAndLayer: buttonAt === undefined ? null : buttonAt < first ? between(buttonAt, first) : between(last, buttonAt),
      amongLayer: between(first, last),
      examples: exposed.filter((item) => item.kind === "text").slice(0, BEHIND_EXAMPLES).map((item) => ({ text: item.label.slice(0, 80), region: region(item.owner), path: path(item.owner) })),
    };
  }

  /** What lay over the page before loep did something; null in a document where that was never asked. */
  let layersBefore = null;

  /** Everything that lies over the page or is a dialog that is shown, also one that is placed in the page itself. */
  function layersNow() {
    const layers = fixedLayers();
    const known = new Set(layers.map((layer) => layer.element));
    for (const element of deepElements(document.body)) {
      if (!known.has(element) && element.matches(SHOWN_DIALOG) && isVisible(element)) layers.push({ element, share: Math.round(windowShare(element.getBoundingClientRect()) * 1000) / 1000, modal: true });
    }
    return layers;
  }

  /** Remember what lies over the page now, for `newLayers`. */
  function rememberLayers() {
    layersBefore = new WeakSet(layersNow().map((layer) => layer.element));
  }

  /** Take the focus away and put the window back: a skip link or a menu that only shows on focus is gone after this, a notice stays. */
  function dropFocus() {
    deepActiveElement()?.blur?.();
    if (window.scrollY !== 0) window.scrollTo({ left: 0, top: 0, behavior: "instant" });
  }

  /**
   * What lies over the page now and did not at `rememberLayers`, the outermost of each, the largest first. `known` says
   * whether one of the selectors finds something in it, or something of the page around it, or one of the addresses is of a window in it. Null when the
   * page is another document by now.
   */
  function newLayers(selectors, frames) {
    if (layersBefore === null) return null;
    const added = layersNow().filter((layer) => layer.share > 0 && !layersBefore.has(layer.element));
    const outer = added.filter((layer) => !added.some((other) => other !== layer && isComposedAncestor(other.element, layer.element)));
    const named = selectors.flatMap((selector) => {
      try {
        return deepQueryAll(selector);
      } catch {
        // Not a selector of the browser itself: it cannot name anything here.
        return [];
      }
    });
    const address = (frame) => frame.src.replace(/[?#].*$/, "");
    return outer
      .sort((a, b) => b.share - a.share)
      .slice(0, OVERLAY_LAYERS)
      .map((layer) => {
        const inside = [layer.element, ...deepElements(layer.element)];
        const known = named.some((element) => isComposedAncestor(layer.element, element) || (!element.matches("html,body,main") && isComposedAncestor(element, layer.element))) || inside.some((element) => element.localName === "iframe" && frames.includes(address(element)));
        const described = describe(layer.element);
        return { tag: described.tag, path: described.path, text: text(layer.element, 80), share: layer.share, modal: layer.modal || inside.some((element) => element.matches(SHOWN_DIALOG) && isVisible(element)), known };
      });
  }

  /** Whatever a press of the pointer can operate, or that a page often makes operable. */
  const RESPONDS = "a, button, input, select, textarea, label, summary, area, iframe, embed, object, video, audio, canvas, img, svg, [role], [tabindex], [contenteditable]";

  /**
   * A point of the window where a click operates nothing: no control, picture or embedded window, and nothing with a
   * listener of its own up to the body. Only what listens on the whole page hears a click there. Null when there is none.
   */
  function emptySpot() {
    const inert = (element) => {
      for (let current = element; current && current !== document.body && current !== document.documentElement; current = composedParent(current)) {
        if ((current.matches(RESPONDS) && !current.matches("[role=main], [role=banner], [role=contentinfo], [role=region], [role=presentation], [role=none]")) || clickSignals(current, true).length > 0) return false;
      }
      return true;
    };
    for (let y = innerHeight - 20; y > 0; y -= 40) {
      for (const x of [4, innerWidth - 24, innerWidth / 4, innerWidth / 2, (3 * innerWidth) / 4]) {
        const element = paintedAt(x, y);
        if (element && inert(element)) return { x, y };
      }
    }
    return null;
  }

  /** At most this many lines of text are followed through the scroll positions. */
  const MAX_FOLLOWED_LINES = 20;
  /** At most this many text nodes are looked at. */
  const MAX_TEXT_NODES = 3000;

  /**
   * Lines of text that something fixed or sticky lies over, and for each whether a scroll position
   * shows it whole with nothing fixed over it. WCAG counts text as lost only when no position the
   * user can reach shows it, with the fixed element in place.
   *
   * The page is looked at where it stands and at up to 48 positions from top to end. A line is
   * followed further when a layer lies over it where the page stands (what a screenshot of the whole
   * page shows), or when no position looked at showed it clear. For such a line every position where
   * it can stand whole in the window is tried, up to 48 of them, nearest first:
   * - `readable` with `clearsAt`: a position shows it whole with nothing fixed over it;
   * - `lost`: no position does. With `scrollLocked`, html or body keeps the user from scrolling;
   * - `notMeasured` with a reason: in a region that scrolls on its own, taller or wider than the window.
   * A dialog (`modal`) is left out: it is what a state opened, not a layer over the page. Text inside a
   * fixed or sticky element itself is not followed: it moves with its layer.
   */
  function textUnderFixedLayers() {
    const all = fixedLayers();
    const excluded = all.filter((layer) => layer.modal && !all.some((other) => other !== layer && isComposedAncestor(other.element, layer.element)));
    const layers = all.filter((layer) => !layer.modal).map((layer) => layer.element);
    const outermost = layers.filter((layer) => !layers.some((other) => other !== layer && isComposedAncestor(other, layer)));
    const scrollY = Math.round(window.scrollY);
    const locked = scrollLocked();
    const result = { scrollY, scrollLocked: locked, lines: [], linesNotFollowed: 0, textNodesNotExamined: 0, excludedLayers: excluded.map((layer) => ({ ...describeLayer(layer.element), reasonNl: "dialoog: wat een toestand opende, geen laag over de pagina" })) };
    if (outermost.length === 0) return result;
    // Each line once, in coordinates of the page: content that scrolls with the page keeps them at every position.
    const { nodes, rest } = pageTextNodes(MAX_TEXT_NODES);
    result.textNodesNotExamined = rest;
    const lines = [];
    for (const { owner, node } of nodes) {
      if (pinnedBox(owner) || !isVisible(owner) || visuallyHidden(owner)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      [...range.getClientRects()].forEach((rect, index) => {
        if (rect.width < MIN_LINE_PX || rect.height < MIN_LINE_PX) return;
        lines.push({ owner, range, index, top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY, left: rect.left, right: rect.right, coveredAt: null, coveredAtStart: false, layer: null, clearSeen: false });
      });
    }
    const look = (reached, start) => {
      const rectAt = (line) => new DOMRect(line.left, line.top - reached, line.right - line.left, line.bottom - line.top);
      const boxes = outermost.map((layer) => layer.getBoundingClientRect());
      for (const line of lines) {
        const rect = rectAt(line);
        if (rect.bottom <= 0 || rect.top >= innerHeight) continue;
        const near = boxes.some((box) => box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top);
        const layer = near ? layerOver(rect, outermost, line.owner) : null;
        if (layer) {
          if (line.coveredAt === null || start) {
            line.coveredAt = Math.round(reached);
            line.layer = layer;
          }
          if (start) line.coveredAtStart = true;
        } else if (inWindow(rect)) line.clearSeen = true;
      }
    };
    look(window.scrollY, true);
    // With a scroll lock the page stays where it stands: that is the only position the user has.
    const room = scrollRoom();
    if (!locked) atScrollPlaces(scrollPlaces(0, room).filter((place) => place !== scrollY), (reached) => look(reached, false));
    // Lines under a layer where the page stands first, then lines that no position looked at showed clear.
    const followed = [...lines.filter((line) => line.coveredAtStart), ...lines.filter((line) => !line.coveredAtStart && line.coveredAt !== null && !line.clearSeen)];
    result.linesNotFollowed = Math.max(0, followed.length - MAX_FOLLOWED_LINES);
    for (const line of followed.slice(0, MAX_FOLLOWED_LINES)) {
      const height = line.bottom - line.top;
      const row = { tag: line.owner.localName, text: text(line.owner, 120), path: path(line.owner), region: region(line.owner), layer: describeLayer(line.layer), scrollY, coveredAt: line.coveredAt };
      if (height > innerHeight) {
        result.lines.push({ ...row, outcome: "notMeasured", reasonNl: `de regel is ${Math.round(height)} pixels hoog, hoger dan het venster van ${innerHeight} pixels` });
        continue;
      }
      if (line.left < 0 || line.right > innerWidth) {
        result.lines.push({ ...row, outcome: "notMeasured", reasonNl: `de regel loopt opzij buiten het venster (van ${Math.round(line.left)} tot ${Math.round(line.right)} pixels, het venster is ${innerWidth} breed); opzij scrollen is niet nagegaan` });
        continue;
      }
      // The positions where the whole line stands in the window, nearest to where the page stands first.
      const places = locked ? [] : scrollPlaces(Math.max(0, Math.ceil(line.bottom - innerHeight)), Math.min(room, Math.floor(line.top))).sort((a, b) => Math.abs(a - scrollY) - Math.abs(b - scrollY));
      let clearsAt = null;
      atScrollPlaces(places, (reached) => {
        if (clearsAt !== null) return;
        const rect = line.range.getClientRects()[line.index];
        if (rect && inWindow(rect) && layerOver(rect, outermost, line.owner) === null) clearsAt = Math.round(reached);
      });
      if (clearsAt !== null) {
        // A line that a layer lies over only further down, and that is clear somewhere, tells the judge nothing.
        if (line.coveredAtStart) result.lines.push({ ...row, outcome: "readable", clearsAt });
        continue;
      }
      const scroller = innerScroller(line.owner);
      if (scroller) result.lines.push({ ...row, outcome: "notMeasured", reasonNl: `de regel staat in ${scroller.localName}, dat zelf scrolt; loep scrolt alleen het venster` });
      else if (locked) result.lines.push({ ...row, outcome: "lost", placesTried: 1, scrollLocked: true });
      else if (places.length === 0) result.lines.push({ ...row, outcome: "notMeasured", reasonNl: "de pagina scrolt niet zo ver dat de hele regel in het venster staat" });
      else result.lines.push({ ...row, outcome: "lost", placesTried: places.length });
    }
    return result;
  }

  /** Two lines of text lie over each other when they share at least this many pixels across, and this share of the lower of the two in height: lines close together share less. */
  const OVERLAP_MIN_PX = 4;
  const OVERLAP_MIN_SHARE = 0.4;
  /** At most this many pairs and lines are looked at on the page itself, and at most this many are named. */
  const MAX_OVERLAP_CANDIDATES = 200;
  const MAX_OVERLAPS = 50;

  /**
   * Whether the background of `element` is painted after, so over, the text of `owner`, by the order in which
   * CSS paints (CSS 2, appendix E). The backgrounds of ordinary blocks come before all text. What is painted
   * as a whole comes later: an item of a grid or flex box and an inline block in the order of the code, a
   * positioned element or a stacking context after those, by its z-index.
   */
  function paintedAfter(element, owner) {
    const chain = (from) => {
      const up = [];
      for (let current = from; current; current = composedParent(current)) up.unshift(current);
      return up;
    };
    const [one, two] = [chain(element), chain(owner)];
    let shared = 0;
    while (shared < one.length && one[shared] === two[shared]) shared++;
    /** The outermost part of a chain below what the two share that is painted as a whole: 1 in the order of the code, 2 above that. */
    const whole = (parts) => {
      for (const part of parts.slice(shared)) {
        const style = getComputedStyle(part);
        const z = Number.parseInt(style.zIndex, 10) || 0;
        const item = /^(?:inline-)?(?:grid|flex)$/.test(composedParent(part) ? getComputedStyle(composedParent(part)).display : "");
        if (style.position !== "static" || style.transform !== "none" || Number(style.opacity) < 1 || style.filter !== "none" || (item && style.zIndex !== "auto")) return { layer: 2, z };
        if (item || /^inline-/.test(style.display)) return { layer: 1, z: 0 };
      }
      return { layer: 0, z: 0 };
    };
    const [mine, its] = [whole(one), whole(two)];
    if (mine.layer === 0) return its.z < 0;
    if (mine.z !== its.z) return mine.z > its.z;
    // Text of a block that is not painted as a whole stands in the same layer as an inline block: the order of the code decides.
    if (mine.layer !== its.layer && Math.max(mine.layer, its.layer) === 2) return mine.layer > its.layer;
    return Boolean(owner.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  /**
   * Text that lies over other text, and text that runs out of its own box and is painted over there by
   * something else. Neither makes a page scroll sideways nor is it cut off by its own box, so
   * `overflowReport` says nothing of it: product names in three columns of 80 pixels run into each other.
   * - `over`: two lines in the same place, both painted;
   * - `behind`: a line that sticks out of its box, under the background, picture or control of something else.
   * Text that something opaque lies over while it stands in its own box is left out: that is an open menu or
   * a stack of slides. So are fixed and sticky layers (`textUnderFixedLayers`), text without a colour, and the
   * back of a card that turns. Scrolls the window to look, and puts it back.
   */
  function overlappingText() {
    const { nodes, rest } = pageTextNodes(MAX_TEXT_NODES);
    const result = { over: [], behind: [], notNamed: 0, notExamined: 0, textNodesNotExamined: rest };
    const lines = [];
    const shown = new Map();
    const readable = (owner) => {
      if (!shown.has(owner)) {
        let turned = false;
        for (let current = owner; current; current = composedParent(current)) if (getComputedStyle(current).backfaceVisibility === "hidden") turned = true;
        shown.set(owner, !turned && isVisible(owner) && !pinnedBox(owner) && !visuallyHidden(owner) && toRgba(getComputedStyle(owner).color)[3] > 0.05);
      }
      return shown.get(owner);
    };
    /** The box the text is laid out in: the nearest ancestor that is not inline. */
    const blockOf = (owner) => {
      let current = owner;
      while (composedParent(current) && INLINE_DISPLAY.test(getComputedStyle(current).display) && !/^inline-/.test(getComputedStyle(current).display)) current = composedParent(current);
      return current;
    };
    for (const { owner, node } of nodes) {
      if (!readable(owner)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const block = blockOf(owner);
      const box = block.getBoundingClientRect();
      for (const rect of range.getClientRects()) {
        if (rect.width < MIN_LINE_PX || rect.height < MIN_LINE_PX) continue;
        lines.push({ owner, block, left: rect.left, right: rect.right, top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY, outLeft: box.left - rect.left, outRight: rect.right - box.right });
      }
    }
    lines.sort((a, b) => a.top - b.top);
    const candidates = [];
    const seen = new Map();
    const once = (first, second) => {
      const known = seen.get(first) ?? new Set();
      if (known.has(second)) return false;
      seen.set(first, known.add(second));
      return true;
    };
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      for (let other = index + 1; other < lines.length && lines[other].top < line.bottom; other++) {
        const next = lines[other];
        const across = Math.min(line.right, next.right) - Math.max(line.left, next.left);
        const down = Math.min(line.bottom, next.bottom) - next.top;
        if (across < OVERLAP_MIN_PX || down < OVERLAP_MIN_SHARE * Math.min(line.bottom - line.top, next.bottom - next.top)) continue;
        if (!once(line.owner, next.owner)) continue;
        candidates.push({ line, next, x: Math.max(line.left, next.left) + across / 2, y: next.top + down / 2, across: Math.round(across), down: Math.round(down) });
      }
      const out = Math.max(line.outLeft, line.outRight);
      if (out < OVERLAP_MIN_PX || !once(line.owner, null)) continue;
      // The middle of the part outside the box, and a point just past the edge: a neighbour can begin at either.
      const at = (share) => (line.outRight >= line.outLeft ? line.right - out * share : line.left + out * share);
      for (const share of [0.5, 0.9, 0.1]) candidates.push({ line, next: null, x: at(share), y: (line.top + line.bottom) / 2, across: Math.round(out), down: Math.round(line.bottom - line.top) });
    }
    result.notExamined = Math.max(0, candidates.length - MAX_OVERLAP_CANDIDATES);
    const opaque = (element) => {
      const style = getComputedStyle(element);
      return toRgba(style.backgroundColor)[3] >= 0.9 || style.backgroundImage.includes("url(") || ["img", "video", "canvas", "iframe", "input", "textarea", "select"].includes(element.localName);
    };
    /**
     * The opaque element that hides the text of `owner` at the point, from the elements that lie there; null when the
     * text shows. A browser does not name an element where only its text sticks out of its box, so when `owner` is not
     * among them the order of painting says it.
     */
    const hiddenBy = (stack, owner) => {
      const own = stack.findIndex((element) => isComposedAncestor(owner, element));
      const above = own === -1 ? stack : stack.slice(0, own);
      return above.find((element) => !isComposedAncestor(element, owner) && !isComposedAncestor(owner, element) && opaque(element) && (own !== -1 || paintedAfter(element, owner))) ?? null;
    };
    const named = (element) => {
      const described = describe(element);
      return { tag: described.tag, text: described.text.slice(0, 80), path: described.path };
    };
    const add = (list, entry) => {
      if (list.length < MAX_OVERLAPS) list.push(entry);
      else result.notNamed++;
    };
    const covered = new Set();
    const left = window.scrollX;
    const was = window.scrollY;
    // In the order of the page, so that it is scrolled through once.
    const examined = candidates.slice(0, MAX_OVERLAP_CANDIDATES).sort((a, b) => a.y - b.y);
    try {
      for (const { line, next, x, y, across, down } of examined) {
        if (y - window.scrollY < 1 || y - window.scrollY > innerHeight - 1) window.scrollTo({ left, top: Math.max(0, y - innerHeight / 2), behavior: "instant" });
        const top = y - window.scrollY;
        if (x < 0 || x >= innerWidth || top < 0 || top >= innerHeight) {
          // Past the edge of the window: `overflowReport` names that.
          continue;
        }
        if ([line, next].some((entry) => entry && cutOffAt(entry.owner, x, top) !== null)) continue;
        // A bar or cookie notice that keeps its place in the window happens to lie here now: the text is judged without it.
        const stack = document.elementsFromPoint(x, top).filter((element) => !pinnedBox(element));
        if (next === null) {
          if (covered.has(line.owner)) continue;
          const by = hiddenBy(stack, line.owner);
          if (!by) continue;
          covered.add(line.owner);
          add(result.behind, { ...named(line.owner), by: named(by), sticksOut: across });
          continue;
        }
        // One of the two under something opaque: not two texts to be seen in one place.
        if (hiddenBy(stack, line.owner) || hiddenBy(stack, next.owner)) continue;
        add(result.over, { first: named(line.owner), second: named(next.owner), across, down });
      }
    } finally {
      if (window.scrollY !== was) window.scrollTo({ left, top: was, behavior: "instant" });
    }
    return result;
  }

  /** A fixed or sticky layer by its tag, its first words, its selector chain and its position. */
  function describeLayer(layer) {
    const described = describe(layer);
    return { tag: described.tag, text: described.text.slice(0, 60), path: described.path, position: getComputedStyle(layer).position };
  }

  /** The centre of a target and four points around it, as shares of its box: where nothing else may be painted for it to count as in view. */
  const TARGET_POINTS = [
    [0.5, 0.5],
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];

  /** Whether a target is painted on top at its centre and the points around it: nothing fixed lies over it. */
  function targetOnTop(element, rect) {
    const shown = shownAs(element) ?? element;
    return TARGET_POINTS.every(([across, down]) => {
      const painted = paintedAt(rect.left + rect.width * across, rect.top + rect.height * down);
      return painted !== null && (isComposedAncestor(element, painted) || isComposedAncestor(shown, painted));
    });
  }

  /** Whether an element stands in a box that scrolls sideways, such as a row of cards. */
  function scrollsSideways(element) {
    for (let current = composedParent(element); current && current !== document.body && current !== document.documentElement; current = composedParent(current)) {
      if (current.scrollWidth > current.clientWidth + 1 && ["auto", "scroll", "overlay"].includes(getComputedStyle(current).overflowX)) return true;
    }
    return false;
  }

  /** At most this many scroll positions are tried to find one where a target is not covered. */
  const UNCOVER_PLACES = 12;

  /**
   * Which targets have something else painted over them at every point that is looked at, so nobody can
   * point at them now: the links of the page behind an open menu. With `scroll` a target is only covered
   * when it is so at each scroll position tried, of the window and of the box it stands in; without it, only
   * where nothing around it scrolls. A target outside the window or scrolled out of the box it stands in is
   * not known to be covered, and not counted.
   */
  function coveredTargets(elements, scroll) {
    const room = scrollRoom();
    if (!scroll && room > 0) return new Set();
    /** "free", "covered", or null when no point of the target could be looked at. */
    const stateOf = (element) => {
      const shown = drawnBy(element) ?? shownAs(element) ?? element;
      const labels = [...(element.labels ?? [])];
      let covered = false;
      // A link that runs over two lines is looked at on each of them.
      for (const rect of shown.getClientRects()) {
        for (const [across, down] of TARGET_POINTS) {
          const x = rect.left + rect.width * across;
          const y = rect.top + rect.height * down;
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || cutOffAt(shown, x, y)) continue;
          const painted = paintedAt(x, y);
          if (painted === null) continue;
          // What lies around the target does not lie over it, and its label is part of it.
          if ([element, shown, ...labels].some((part) => isComposedAncestor(part, painted)) || isComposedAncestor(painted, element)) return "free";
          covered = true;
        }
      }
      return covered ? "covered" : null;
    };
    const states = elements.map(stateOf);
    if (scroll && room > 0) {
      const top = window.scrollY;
      const wanted = new Map();
      states.forEach((state, index) => {
        if (state === "free") return;
        const rect = (shownAs(elements[index]) ?? elements[index]).getBoundingClientRect();
        const from = Math.max(0, Math.ceil(rect.bottom + top - innerHeight));
        const to = Math.min(room, Math.floor(rect.top + top));
        const places = pinnedBox(elements[index]) ? scrollPlaces(0, room, UNCOVER_PLACES) : scrollPlaces(from, to, UNCOVER_PLACES);
        for (const place of places) wanted.set(place, [...(wanted.get(place) ?? []), index]);
      });
      atScrollPlaces([...wanted.keys()].sort((a, b) => a - b), (_reached, place) => {
        for (const index of wanted.get(place)) if (states[index] !== "free") states[index] = stateOf(elements[index]) ?? states[index];
      });
    }
    // An app shell or a panel scrolls in a box of its own: there the target can come out from under a bar too.
    const inBoxes = new Map();
    states.forEach((state, index) => {
      if (state !== "covered") return;
      if (scrollsSideways(elements[index])) states[index] = null;
      const box = innerScroller(elements[index]);
      if (box) inBoxes.set(box, [...(inBoxes.get(box) ?? []), index]);
    });
    for (const [box, indexes] of inBoxes) {
      if (!scroll) {
        for (const index of indexes) states[index] = null;
        continue;
      }
      const was = box.scrollTop;
      const end = box.scrollHeight - box.clientHeight;
      const frame = box.getBoundingClientRect();
      const wanted = indexes.flatMap((index) => {
        const rect = (shownAs(elements[index]) ?? elements[index]).getBoundingClientRect();
        return scrollPlaces(Math.max(0, Math.ceil(was + rect.bottom - frame.bottom)), Math.min(end, Math.floor(was + rect.top - frame.top)), UNCOVER_PLACES).map((place) => ({ place, index }));
      });
      for (const { place, index } of wanted.sort((a, b) => a.place - b.place)) {
        if (states[index] !== "covered") continue;
        if (Math.round(box.scrollTop) !== place) box.scrollTo({ left: box.scrollLeft, top: place, behavior: "instant" });
        if (stateOf(elements[index]) === "free") states[index] = "free";
      }
      box.scrollTo({ left: box.scrollLeft, top: was, behavior: "instant" });
    }
    return new Set(elements.filter((_element, index) => states[index] === "covered"));
  }

  /** WCAG 2.5.8: a target smaller than this in width or height needs room around it (instruments/target.ts). */
  const MINIMUM_TARGET_PX = 24;

  /** A rect of the window in coordinates of the page, with the window at `scrollY`. */
  const pageBox = (rect, scrollY) => ({ x: Math.round(rect.x + window.scrollX), y: Math.round(rect.y + scrollY), width: Math.round(rect.width), height: Math.round(rect.height) });

  /** How far from a small target another target in a fixed or sticky layer is still recorded at a scroll position: beyond it no circle of 24 pixels reaches. */
  const NEAR_PX = 48;

  /**
   * Every visible, enabled control with its size. A target in a fixed or sticky box says which
   * (`pinned`). A target inside another target in another layer, such as a fixed button in a
   * focusable wrapper around the whole page, says which (`inside`, indexes into the list).
   *
   * A target that something else lies over entirely (`coveredTargets`) has `covered`: it cannot be
   * pointed at in this state, so it is no target here and no neighbour of one (#982).
   *
   * With `followScroll`, and when some target is in a fixed or sticky box, each small target is looked
   * at again at up to 48 scroll positions of its own: those where it stands whole in the window. At
   * each, `scroll.places` has whether it is painted on top (`onTop`), its own box when it moves with a
   * layer, and the boxes of the targets in a fixed or sticky box near it (`near`). The spacing rule
   * (instruments/target.ts) reads them; nothing else should pay for the scrolling.
   */
  function targetSizes({ followScroll = false } = {}) {
    const lines = new Map();
    const elements = deepQueryAll(INTERACTIVE).filter((element) => shownAs(element) !== null && !member(element, "disabled"));
    const layers = elements.map(pinnedBox);
    const indexOf = new Map(elements.map((element, index) => [element, index]));
    const covered = coveredTargets(elements, followScroll);
    const measured = elements.map((element, index) => {
      const rect = shownAs(element).getBoundingClientRect();
      const entry = { ...describe(element), width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10, inlineInText: inlineInText(element, lines) };
      const layer = layers[index];
      if (layer) entry.pinned = { layer: path(layer), position: getComputedStyle(layer).position };
      const inside = [];
      for (let current = composedParent(element); current; current = composedParent(current)) {
        const other = indexOf.get(current);
        if (other !== undefined && layers[other] !== layer) inside.push(other);
      }
      if (inside.length > 0) entry.inside = inside;
      if (covered.has(element)) entry.covered = true;
      return entry;
    });
    if (!followScroll || layers.every((layer) => layer === null)) return measured;
    // No position the user can reach other than this one: the measurement here decides, as before.
    const room = scrollRoom();
    if (room === 0) return measured;
    const scrollY = Math.round(window.scrollY);
    const small = measured.map((entry, index) => (!entry.covered && !entry.inlineInText && (entry.width < MINIMUM_TARGET_PX || entry.height < MINIMUM_TARGET_PX) ? index : -1)).filter((index) => index >= 0);
    // The positions of each small target: from top to end for one in a layer, those where it stands whole in the window otherwise.
    const own = new Map();
    for (const index of small) {
      const box = (shownAs(elements[index]) ?? elements[index]).getBoundingClientRect();
      own.set(index, layers[index] ? scrollPlaces(0, room) : scrollPlaces(Math.max(0, Math.ceil(box.bottom + scrollY - innerHeight)), Math.min(room, Math.floor(box.top + scrollY))));
    }
    const wanted = new Map();
    for (const [index, places] of own) for (const place of places) wanted.set(place, [...(wanted.get(place) ?? []), index]);
    const pinnedIndexes = layers.map((layer, index) => (layer ? index : -1)).filter((index) => index >= 0);
    const found = new Map(small.map((index) => [index, []]));
    atScrollPlaces([...wanted.keys()].sort((a, b) => a - b), (reached, place) => {
      const at = Math.round(reached);
      const rectOf = (index) => (shownAs(elements[index]) ?? elements[index]).getBoundingClientRect();
      const pinnedBoxes = new Map(pinnedIndexes.map((index) => [index, rectOf(index)]));
      for (const index of wanted.get(place) ?? []) {
        const rect = layers[index] ? pinnedBoxes.get(index) : rectOf(index);
        if (!inWindow(rect)) continue;
        const near = [];
        for (const [other, box] of pinnedBoxes) {
          if (other === index) continue;
          const gap = Math.hypot(Math.max(0, box.left - rect.right, rect.left - box.right), Math.max(0, box.top - rect.bottom, rect.top - box.bottom));
          if (gap < NEAR_PX) near.push({ index: other, box: pageBox(box, at) });
        }
        found.get(index).push({ scrollY: at, onTop: targetOnTop(elements[index], rect), ...(layers[index] ? { box: pageBox(rect, at) } : {}), near });
      }
    });
    for (const index of small) measured[index].scroll = { scrollY, places: found.get(index) };
    return measured;
  }

  /**
   * Force the WCAG 1.4.12 values on all text. A component can pin spacing on slotted
   * content with "::slotted(...) !important", which beats any style from outside the
   * shadow root; a user stylesheet would still win. To see what happens when the text
   * does get the wider spacing, the rule is added inside every shadow root as well,
   * with a selector specific enough to win there.
   *
   * It stays in force for what comes later: a menu that makes its items anew each time it
   * opens gets them in new shadow roots, and a component library assigns its own list of
   * sheets to a root right after creating it. So every shadow root attached from now on gets
   * the sheet, a root that is added to the document later gets it, and an assignment to
   * adoptedStyleSheets keeps it. Calling this again styles what is new and measures again.
   */
  function applyTextSpacing() {
    if (!spacing) startTextSpacing();
    let roots = 0;
    for (const element of deepElements()) {
      if (!element.shadowRoot) continue;
      spacing.style(element.shadowRoot);
      roots++;
    }
    // Which visible text still does not have the spacing: there the measurement says nothing.
    const resistant = [];
    for (const element of deepElements(document.body)) {
      const hasText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (!hasText || !isVisible(element)) continue;
      const style = getComputedStyle(element);
      const expected = Number.parseFloat(style.fontSize) * 0.12;
      if (Math.abs(Number.parseFloat(style.letterSpacing) - expected) > 0.5) resistant.push(describe(element));
    }
    return { shadowRootsStyled: roots, resistant: resistant.slice(0, 40), resistantCount: resistant.length };
  }

  /** The wider text spacing while it is in force: its sheet, and how a shadow root gets it. Null when it is not in force. */
  let spacing = null;
  let spacingHooked = false;
  const nativeAttachShadow = Element.prototype.attachShadow;
  const nativeSheetLists = new Map([Document.prototype, ShadowRoot.prototype].map((proto) => [proto, Object.getOwnPropertyDescriptor(proto, "adoptedStyleSheets")]));
  const sheetListOf = (root) => nativeSheetLists.get(root instanceof ShadowRoot ? ShadowRoot.prototype : Document.prototype);

  function startTextSpacing() {
    const values = "line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important";
    const strong = ":not(#loep-a):not(#loep-b)";
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`*${strong}{${values}}p${strong}{margin-bottom:2em!important}::slotted(${strong}){${values}}`);
    const observed = new WeakSet();
    // A part that is added to the document later, with shadow roots of its own, gets the sheet in each of them.
    const observer = new MutationObserver((records) => {
      if (!spacing) return;
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          for (const element of deepElements(node)) if (element.shadowRoot) spacing.style(element.shadowRoot);
        }
      }
    });
    const adopt = (root) => {
      const list = sheetListOf(root);
      const now = [...list.get.call(root)];
      if (!now.includes(sheet)) list.set.call(root, [...now, sheet]);
    };
    spacing = {
      sheet,
      observer,
      style(root) {
        adopt(root);
        if (observed.has(root)) return;
        observed.add(root);
        observer.observe(root, { childList: true, subtree: true });
      },
    };
    if (!spacingHooked) {
      spacingHooked = true;
      // A root attached from now on gets the sheet at once, also one that is closed; a list assigned to a root or the document keeps it.
      // Both hooks do nothing once the spacing is taken away, so a page that wraps these itself afterwards is left alone.
      Element.prototype.attachShadow = function (init) {
        const root = nativeAttachShadow.call(this, init);
        spacing?.style(root);
        return root;
      };
      for (const [proto, descriptor] of nativeSheetLists) {
        if (!descriptor?.set) continue;
        Object.defineProperty(proto, "adoptedStyleSheets", {
          ...descriptor,
          set(list) {
            const own = spacing?.sheet;
            descriptor.set.call(this, own && !list.includes(own) ? [...list, own] : list);
          },
        });
      }
    }
    adopt(document);
    observer.observe(document, { childList: true, subtree: true });
  }

  /** Take the wider text spacing away again, from the document and from every shadow root. */
  function removeTextSpacing() {
    if (!spacing) return;
    const { sheet, observer } = spacing;
    spacing = null;
    observer.disconnect();
    const strip = (root) => {
      const list = sheetListOf(root);
      list.set.call(root, [...list.get.call(root)].filter((entry) => entry !== sheet));
    };
    strip(document);
    for (const element of deepElements()) if (element.shadowRoot) strip(element.shadowRoot);
  }

  function bodyText() {
    return flatText(document.body).map((chunk) => chunk.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  }

  function frameSources() {
    return deepQueryAll("iframe,frame")
      .map((frame) => frame.src)
      .filter((src) => /^https?:/.test(src));
  }

  /** Text fields and lists to choose from: a ring around such a field and its own buttons belongs to the field. */
  const ENTRY =
    "input:not([type=hidden],[type=checkbox],[type=radio],[type=range],[type=file],[type=button],[type=submit],[type=reset],[type=image],[type=color]),select,textarea," +
    '[contenteditable=""],[contenteditable=true],[role=combobox],[role=textbox],[role=searchbox],[role=spinbutton]';
  /** The surroundings that show the focus of an element take at most this share of the window, lie at most this many levels up and hold at most this many buttons beside a field. */
  const GROUND_SHARE = 1 / 3;
  const GROUND_LEVELS = 8;
  const GROUND_BUTTONS = 3;
  /** At most this many elements are compared with and without focus. */
  const GROUND_PARTS = 60;

  const windowRect = (rect) => ({ x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.right) - Math.round(rect.left), height: Math.round(rect.bottom) - Math.round(rect.top) });

  /**
   * Whether a point of the window lies outside a box around the element that scrolls ("scrolls") or cuts
   * off ("cuts") what sticks out of it: what is painted there does not lie over the element. Null when it does not.
   */
  function cutOffAt(element, x, y) {
    // A fixed element is not cut off by the boxes around it, an absolute one only by those from its containing block on.
    let position = getComputedStyle(element).position;
    for (let current = composedParent(element); current && current !== document.body && current !== document.documentElement; current = composedParent(current)) {
      if (position === "fixed") return null;
      const style = getComputedStyle(current);
      if (position === "absolute" && style.position === "static" && style.transform === "none") continue;
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const rect = current.getBoundingClientRect();
        if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return [style.overflowX, style.overflowY].some((value) => value === "auto" || value === "scroll") ? "scrolls" : "cuts";
      }
      position = style.position;
    }
    return null;
  }

  /**
   * The box in the window in which an element is painted: its own, and that of what is in it when that
   * stands outside its own box, such as a button of 0 by 0 around a pictogram with a place of its own.
   * Null when nothing of it is painted.
   */
  function drawnRect(element) {
    const shown = drawnBy(element) ?? shownAs(element);
    const rects = shown ? [shown.getBoundingClientRect()] : [];
    // An element with a box of its own is that box; an inline element can hold something higher than its line.
    if (!shown || getComputedStyle(element).display === "inline") {
      let count = 0;
      for (const inner of deepElements(element)) {
        if (inner === element || !isVisible(inner)) continue;
        if (++count > GROUND_PARTS) break;
        const rect = inner.getBoundingClientRect();
        if (rect.width > 1 && rect.height > 1 && !cutOffAt(inner, rect.left + rect.width / 2, rect.top + rect.height / 2)) rects.push(rect);
      }
    }
    if (rects.length === 0) return null;
    return { left: Math.min(...rects.map((rect) => rect.left)), top: Math.min(...rects.map((rect) => rect.top)), right: Math.max(...rects.map((rect) => rect.right)), bottom: Math.max(...rects.map((rect) => rect.bottom)) };
  }

  const GENERATED = ["::before", "::after"];
  /** As far as a picture of an element reaches past its box (`FOCUS_MARGIN` in focuspicture.ts): what CSS draws within that is in the picture already. */
  const PICTURE_MARGIN = 8;

  /** The box an absolutely placed part of an element is placed in, in the window: where its `left: 0; top: 0` is. */
  function placedFrom(element) {
    for (let current = element; current; current = composedParent(current)) {
      const style = getComputedStyle(current);
      if (style.position === "static" && style.transform === "none" && style.translate === "none" && style.filter === "none" && style.contain === "none") continue;
      const rect = (style.display === "inline" ? current.getClientRects()[0] : null) ?? current.getBoundingClientRect();
      return { left: rect.left + Number.parseFloat(style.borderLeftWidth) - current.scrollLeft, top: rect.top + Number.parseFloat(style.borderTopWidth) - current.scrollTop };
    }
    return { left: -window.scrollX, top: -window.scrollY };
  }

  /**
   * The box in the window of what CSS draws before or after an element, when that sticks out of the box of the element:
   * the square of a checkbox left of its label, the ring of a link that is stretched over a card. A browser gives no box
   * for a pseudo-element, so it is worked out from its computed style. Null when nothing is drawn, when it lies in the
   * element, or when its place cannot be worked out: an in-flow part, unless a negative margin pulls it out on the left.
   */
  function generatedRect(element, pseudo) {
    const style = getComputedStyle(element, pseudo);
    if (["none", "normal", ""].includes(style.content) || ["none", "contents"].includes(style.display) || style.visibility !== "visible" || Number(style.opacity) === 0) return null;
    const px = (name) => Number.parseFloat(style.getPropertyValue(name)) || 0;
    const inner = style.boxSizing === "border-box";
    const size = (side, edges) => px(side) + (inner ? 0 : edges.reduce((sum, edge) => sum + px(`padding-${edge}`) + px(`border-${edge}-width`), 0));
    const width = size("width", ["left", "right"]);
    const height = size("height", ["top", "bottom"]);
    if (width <= 1 || height <= 1) return null;
    const own = element.getBoundingClientRect();
    let left;
    let top;
    if (style.position === "absolute" || style.position === "fixed") {
      if (style.left === "auto" || style.top === "auto") return null;
      const from = style.position === "fixed" ? { left: 0, top: 0 } : placedFrom(element);
      left = from.left + px("left") + px("margin-left");
      top = from.top + px("top") + px("margin-top");
    } else {
      if (pseudo !== "::before") return null;
      const host = getComputedStyle(element);
      const at = (side) => Number.parseFloat(host.getPropertyValue(`border-${side}-width`)) + Number.parseFloat(host.getPropertyValue(`padding-${side}`)) + px(`margin-${side}`) + (style.position === "relative" ? px(side) : 0);
      left = own.left + at("left");
      top = own.top + at("top");
    }
    if (style.translate && style.translate !== "none") {
      const [x, y = "0"] = style.translate.split(" ");
      const moved = (value, whole) => (value.endsWith("%") ? (Number.parseFloat(value) / 100) * whole : Number.parseFloat(value) || 0);
      left += moved(x, width);
      top += moved(y, height);
    }
    if (style.transform !== "none") {
      const [originX, originY] = style.transformOrigin.split(" ").map(Number.parseFloat);
      const matrix = new DOMMatrix(style.transform);
      const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => matrix.transformPoint({ x: x - originX, y: y - originY }));
      const [xs, ys] = [corners.map((corner) => corner.x + originX + left), corners.map((corner) => corner.y + originY + top)];
      return sticksOut({ left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) });
    }
    return sticksOut({ left, top, right: left + width, bottom: top + height });

    function sticksOut(rect) {
      if (rect.left >= own.left - PICTURE_MARGIN && rect.top >= own.top - PICTURE_MARGIN && rect.right <= own.right + PICTURE_MARGIN && rect.bottom <= own.bottom + PICTURE_MARGIN) return null;
      const middle = [(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2];
      const style = getComputedStyle(element);
      const cut = (style.overflowX !== "visible" || style.overflowY !== "visible") && !(middle[0] >= own.left && middle[0] < own.right && middle[1] >= own.top && middle[1] < own.bottom);
      return cut || cutOffAt(element, middle[0], middle[1]) ? null : rect;
    }
  }

  /** The label that shows a checkbox, radio button or the like whose input is not to be seen, with what is in it. Empty when the input shows itself. */
  function labelParts(element) {
    const shown = drawnBy(element) ?? (isVisible(element) ? null : shownAs(element));
    return shown?.localName === "label" ? [...deepElements(shown)].filter((part) => part !== element).slice(0, GROUND_PARTS) : [];
  }

  const isTabStop = (element) => element.tabIndex >= 0 && element.matches(INTERACTIVE) && !member(element, "disabled") && element.checkVisibility({ visibilityProperty: true });

  /**
   * The largest box around an element that belongs to it alone: no other Tab stop stands in it, so what
   * changes there with focus says that this element has it. A card with one link, the control of a list
   * around its invisible field, the label of a checkbox. Around a field its own few buttons may stand too.
   */
  function focusGround(element) {
    const entry = element.matches(ENTRY);
    let ground = element;
    let level = 0;
    for (let current = composedParent(element); current && current !== document.body && current !== document.documentElement && level < GROUND_LEVELS; current = composedParent(current)) {
      level++;
      const rect = current.getBoundingClientRect();
      if (rect.width * rect.height > innerWidth * innerHeight * GROUND_SHARE || isTabStop(current)) break;
      let buttons = 0;
      let shared = false;
      for (const other of deepElements(current)) {
        if (other === element || !isTabStop(other)) continue;
        if (entry && other.matches("button,[role=button],[type=button],[type=submit]") && ++buttons <= GROUND_BUTTONS) continue;
        shared = true;
        break;
      }
      if (shared) break;
      ground = current;
    }
    return ground;
  }

  /**
   * Bring the transitions and the animations with an end that run on an element, around it or in its
   * surroundings to that end, as a screenshot of the toolbox does too. A skip link that slides into the
   * window in half a second otherwise still stands outside it when its place is read (#981).
   */
  function finishMotion(element) {
    const ground = focusGround(element);
    const roots = new Set([document]);
    for (let root = element.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) roots.add(root);
    if (element.shadowRoot) roots.add(element.shadowRoot);
    // The end of one can start another: a colour that is inherited changes in what is inside after it changed outside.
    for (let round = 0; round < 3; round++) {
      let finished = 0;
      for (const root of roots) {
        for (const animation of root.getAnimations()) {
          const target = animation.effect?.target;
          if (!target || animation.playState !== "running" || !(isComposedAncestor(target, element) || isComposedAncestor(ground, target))) continue;
          if (!Number.isFinite(animation.effect.getComputedTiming().endTime)) continue;
          try {
            animation.finish();
            finished++;
          } catch {
            // Without a speed there is no end to go to.
          }
        }
      }
      if (finished === 0) return;
    }
  }

  const LOOK = [
    "outline-style", "outline-width", "outline-color", "outline-offset", "box-shadow", "background-color", "background-image", "background-size", "background-position", "color", "fill", "stroke", "filter",
    "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "border-top-style", "border-right-style", "border-bottom-style", "border-left-style", "text-decoration-line", "text-decoration-color", "text-decoration-thickness", "font-weight", "opacity", "visibility", "transform",
  ];

  /** How a part looks, with what CSS draws before and after it. With `pseudo`, only that; with `without`, all but those. */
  const look = (part, { pseudo: only, without = [] } = {}) => {
    const read = (pseudo, names) => {
      const style = getComputedStyle(part, pseudo);
      return pseudo && ["none", "normal"].includes(style.content) ? "" : names.map((name) => style.getPropertyValue(name)).join(";");
    };
    // The line under a link is often a pseudo-element that grows.
    const drawn = [...LOOK, "display", "content", "width", "height"];
    if (only) return read(only, drawn);
    return [read(null, LOOK), ...GENERATED.map((pseudo) => (without.includes(pseudo) ? "" : read(pseudo, drawn)))].join("|");
  };

  /** Where an element with a number is painted in the window now: to check that it stood still while a picture was taken. */
  function windowBox(ref) {
    const element = registered(ref);
    return element?.isConnected ? windowRect(drawnRect(element) ?? element.getBoundingClientRect()) : null;
  }

  /** Per element number the parts of the first reading of `focusLook`, and how far each box around the element was scrolled then. */
  const looksKept = new Map();

  const sameBoxes = (first, second) => ["x", "y", "width", "height"].every((side) => Math.abs(first[side] - second[side]) <= 1);

  /**
   * How a part looks and stands now, and apart from that what CSS draws outside it (`generated`): a change in
   * the square left of a label is a change there, and not one in the label. `apart` names what was drawn outside it before.
   */
  const reading = (part, apart) => {
    const visible = isVisible(part);
    const generated = visible ? GENERATED.flatMap((pseudo) => {
      const rect = generatedRect(part, pseudo);
      return rect ? [{ pseudo, look: look(part, { pseudo }), box: windowRect(rect) }] : [];
    }) : [];
    return { part, look: look(part, { without: apart ?? generated.map(({ pseudo }) => pseudo) }), box: windowRect(part.getBoundingClientRect()), visible, generated };
  };

  const pathOfGenerated = (part, pseudo) => {
    const chain = path(part);
    return [...chain.slice(0, -1), `${chain.at(-1)}${pseudo}`];
  };

  const aroundBoxes = (boxes) => {
    const x = Math.min(...boxes.map((box) => box.x));
    const y = Math.min(...boxes.map((box) => box.y));
    return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
  };

  /**
   * Whether an element that is not to be seen without focus comes into sight alone: with a skip link you see
   * where focus is because the link appears, with a submenu of three links you do not, as all three appear.
   */
  function appearsAlone(element) {
    const awayNow = (part) => {
      if (!part.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true, opacityProperty: true }) || visuallyHidden(part)) return true;
      const rect = part.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight);
    };
    let root = element;
    for (let current = composedParent(element); current && current !== document.body && current !== document.documentElement && awayNow(current); current = composedParent(current)) root = current;
    for (const other of deepElements(root)) if (other !== element && other.tabIndex >= 0 && other.matches(INTERACTIVE) && !member(other, "disabled")) return false;
    return true;
  }

  /**
   * How an element and its surroundings (`focusGround`) stand in the window now. Asked twice: with focus
   * and then without. The first time it says how large a picture has to be to show all of it (`around`)
   * and keeps the look of each part; the second time (`again`) it says which parts outside the element look
   * different (`changed`) while they stand in the same place and are painted both times. `shown` is the box with
   * what CSS draws of the control outside it, such as the square left of the label of a checkbox. The boxes around
   * the element are scrolled back to where they were the first time, so the two are of the same place.
   */
  function focusLook(ref, again = false) {
    const element = registered(ref);
    if (!element?.isConnected) return null;
    if (again) {
      for (const { box, left, top } of looksKept.get(ref)?.scrolled ?? []) if (box.scrollLeft !== left || box.scrollTop !== top) box.scrollTo({ left, top, behavior: "instant" });
    }
    finishMotion(element);
    const drawn = drawnRect(element);
    const now = {
      box: windowRect(drawn ?? element.getBoundingClientRect()),
      // Clipped to a pixel it is on the page, and nobody sees it.
      hidden: drawn === null || (!drawnBy(element) && visuallyHidden(element)),
      // A field that is checked when it loses focus changes for another reason than focus.
      invalid: element.getAttribute("aria-invalid") === "true" || element.matches(":user-invalid"),
    };
    if (!again) {
      const ground = focusGround(element);
      const label = labelParts(element);
      const chosen = new Set([element, ...label]);
      for (let current = element; current !== ground; ) chosen.add((current = composedParent(current)));
      for (const inside of [element, ground]) {
        for (const part of deepElements(inside)) {
          if (chosen.size >= GROUND_PARTS) break;
          chosen.add(part);
        }
      }
      const scrolled = [];
      for (let current = composedParent(element); current && current !== document.documentElement; current = composedParent(current)) {
        if (current.scrollWidth > current.clientWidth || current.scrollHeight > current.clientHeight) scrolled.push({ box: current, left: current.scrollLeft, top: current.scrollTop });
      }
      const parts = [...chosen].map((part) => reading(part));
      looksKept.set(ref, { parts, scrolled });
      // What is inside can stick out of it, such as a button that is higher than the bar it stands in.
      const boxes = [now.box, ...parts.filter(({ part, visible }) => visible && isComposedAncestor(ground, part)).map(({ box }) => box), ...parts.flatMap(({ generated }) => generated.map(({ box }) => box))];
      const shown = aroundBoxes([now.box, ...parts.filter(({ part }) => label.includes(part)).flatMap(({ generated }) => generated.map(({ box }) => box))]);
      return { ...now, shown, around: aroundBoxes(boxes) };
    }
    const changed = [];
    for (const before of looksKept.get(ref)?.parts ?? []) {
      if (!before.part.isConnected) continue;
      const after = reading(before.part, before.generated.map(({ pseudo }) => pseudo));
      if (sameBoxes(before.box, after.box)) {
        for (const { pseudo, look: was, box } of before.generated) if (look(before.part, { pseudo }) !== was) changed.push({ path: pathOfGenerated(before.part, pseudo), box });
      }
      if (isComposedAncestor(element, before.part)) continue;
      if (after.look !== before.look && sameBoxes(before.box, after.box) && before.visible && after.visible) changed.push({ path: path(before.part), box: before.box });
    }
    return { ...now, alone: appearsAlone(element), changed };
  }

  /**
   * Which of the parts that `focusLook` gave as changed look as they did the first time, now that the element
   * has focus once more. A border that turned red because the field was left stays red, and is no focus indicator.
   */
  function looksOfFocus(ref) {
    const element = registered(ref);
    if (!element?.isConnected) return [];
    finishMotion(element);
    return (looksKept.get(ref)?.parts ?? []).filter((before) => before.part.isConnected).flatMap((before) => [
      ...(look(before.part, { without: before.generated.map(({ pseudo }) => pseudo) }) === before.look ? [path(before.part)] : []),
      ...before.generated.filter(({ pseudo, look: was }) => look(before.part, { pseudo }) === was).map(({ pseudo }) => pathOfGenerated(before.part, pseudo)),
    ]).map((chain) => chain.join(" >>> "));
  }

  function focusState() {
    const element = deepActiveElement();
    if (!element || element === document.body || element === document.documentElement) return null;
    finishMotion(element);
    const style = getComputedStyle(element);
    const drawn = drawnRect(element);
    const rect = drawn ?? element.getBoundingClientRect();
    const centre = [(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2];
    const top = paintedAt(centre[0], centre[1]);
    // Something else is painted over the centre of the focused element (WCAG 2.4.11). What draws the control for an
    // element that is not painted itself, such as the box of a checkbox or the text of a list, does not lie over it.
    const self = isVisible(element) && !visuallyHidden(element) ? element : focusGround(element);
    const own = [self, shownAs(element), drawnBy(element), ...(element.labels ?? [])].filter(Boolean);
    const covered = top !== null && !own.some((part) => isComposedAncestor(part, top)) && !isComposedAncestor(top, element) && !cutOffAt(element, centre[0], centre[1]);
    const described = describe(element);
    // A link in a closed panel of height 0: focus is on it, and nobody sees it. A field can be drawn by something else.
    const parent = composedParent(element);
    const tuckedAway = parent !== null && !element.matches("input,select,textarea") && visuallyHidden(parent);
    const viewportBox = windowRect(rect);
    return {
      ...described,
      ...(drawn ? { visible: !tuckedAway, box: { ...viewportBox, x: Math.round(rect.left + window.scrollX), y: Math.round(rect.top + window.scrollY) } } : {}),
      scroll: [window.scrollX, window.scrollY],
      inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
      viewportBox,
      outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
      outlineOffset: style.outlineOffset,
      boxShadow: style.boxShadow,
      focusVisible: element.matches(":focus-visible"),
      coveredBy: covered ? describe(top).path : null,
      href: element.getAttribute("href"),
      // The arrow probe tries a radio button, whose group is one Tab stop, and leaves a text field alone.
      inputType: element.localName === "input" ? element.type : null,
    };
  }

  /**
   * Where the focused skip link points, read before it is activated: the element its href names,
   * and the element that follows it in the code, which a component without href moves focus to.
   * For each whether it is rendered at all: a target that is not, such as a <noscript> block,
   * cannot take focus, and the link then does nothing.
   */
  function skipLinkTarget(link = deepActiveElement()) {
    if (!link) return null;
    const brief = (element) => ({ tag: element.localName, id: element.id || null, path: path(element), rendered: element.getClientRects().length > 0, tabindex: element.getAttribute("tabindex") });
    const href = link.getAttribute("href");
    const id = href && href.startsWith("#") ? decodeURIComponent(href.slice(1)) : null;
    const named = id ? (deepQueryAll("[id]").find((element) => element.id === id) ?? null) : null;
    // Out of the shadow tree first: what follows the component is what follows the link for the page.
    let outer = link;
    for (let root = outer.getRootNode(); root instanceof ShadowRoot; root = outer.getRootNode()) outer = root.host;
    const following = outer.nextElementSibling;
    return { href, target: id === null ? null : named ? brief(named) : { missing: id }, following: following ? brief(following) : null };
  }

  /**
   * The links to a place on the page with which the page starts, from the focused first Tab stop up to the first other link
   * or control: a page can start with more than one, and the first need not lead to the content. Read from the code, before
   * any of them is activated. For each its text and where it points.
   */
  function leadingAnchors() {
    const all = deepQueryAll(INTERACTIVE);
    const from = all.slice(Math.max(0, all.indexOf(deepActiveElement())));
    const until = from.findIndex((element) => !/^#[^!/]/.test(element.getAttribute("href") ?? ""));
    return (until < 0 ? from : from.slice(0, until)).slice(0, 6).map((link) => ({ text: text(link, 80), aim: skipLinkTarget(link) }));
  }

  function isComposedAncestor(ancestor, element) {
    let current = element;
    while (current) {
      if (current === ancestor) return true;
      current = composedParent(current);
    }
    return false;
  }

  const INLINE_DISPLAY = /^inline(?:-|$)|^contents$|^ruby/;
  /** How far a target looks along its line for words around it: enough for any sentence. */
  const LINE_REACH = 200;

  /**
   * The inline content of a block in reading order, as one flat list: text, a break where a <br> or a
   * nested block ends the logical line, and each control as one item whose own text is not read.
   * Shadow roots and slots are followed as they are rendered, so the text of a component counts where
   * it shows. Built once per block and measurement.
   */
  function lineItems(block) {
    const items = [];
    const visit = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        items.push({ text: node });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
      if (node.nodeType === Node.ELEMENT_NODE && node !== block) {
        if (node.localName === "br") {
          items.push({ break: true });
          return;
        }
        const style = getComputedStyle(node);
        const display = style.display;
        if (display === "none") return;
        // Out of the flow (positioned or floated) it is not part of the line, and it does not end it either.
        if (style.position === "absolute" || style.position === "fixed" || style.float !== "none") return;
        if (node.matches(CONTROL) && !node.matches("label,option")) {
          items.push({ control: node });
          return;
        }
        // An element that only has a tabindex can be a target too. Its text is read past, but is never
        // sentence text: it belongs to that target.
        if (node.matches(INTERACTIVE)) items.push({ control: node });
        // A nested block is a line of its own: a target in it has that block as its block.
        if (node.localName !== "slot" && !INLINE_DISPLAY.test(display)) {
          items.push({ break: true });
          return;
        }
      }
      const slotted = node.localName === "slot" ? node.assignedNodes({ flatten: true }) : [];
      const children = slotted.length > 0 ? slotted : node.shadowRoot ? node.shadowRoot.childNodes : node.childNodes;
      for (const child of children) visit(child);
    };
    visit(block);
    return items;
  }

  /**
   * The inline exception of WCAG 2.5.8: the target is in a sentence, or its size is constrained by the
   * line-height of text that is not a target. Being inline in a li or span is not enough: a page number
   * alone in its li sits in no sentence. The target counts as inline only when it has visible text of
   * its own and its logical line (the inline content of its block up to a <br> or a nested block) holds
   * a visible word of two letters or more between it and the nearest other control on either side.
   * Digits do not count, so "11 12 13" with the current page as plain text is no sentence; nor does
   * text with aria-current or aria-hidden (an icon ligature), text of an element with a tabindex, or
   * text drawn outside the block. Positioned and floated elements are left out of the line. A logical
   * line does not depend on the width of the window, so a sentence that wraps at 320 pixels keeps its
   * link in it.
   */
  function inlineInText(element, cache) {
    if (getComputedStyle(element).display !== "inline") return false;
    let block = composedParent(element);
    while (block && INLINE_DISPLAY.test(getComputedStyle(block).display)) block = composedParent(block);
    if (!block) return false;
    let items = cache.get(block);
    if (!items) {
      items = lineItems(block);
      cache.set(block, items);
    }
    const at = items.findIndex((item) => item.control === element);
    if (at < 0) return false;
    const range = document.createRange();
    // A target without visible text of its own, such as an icon, is not a word in a sentence.
    const ownText = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let hasOwnText = false;
    for (let node = ownText.nextNode(); node && !hasOwnText; node = ownText.nextNode()) {
      if (!/[\p{L}\p{N}]/u.test(node.data) || !node.parentElement || node.parentElement.closest("[aria-hidden=true]") || !isVisible(node.parentElement)) continue;
      range.selectNodeContents(node);
      const rect = node.parentElement.getBoundingClientRect();
      hasOwnText = rect.width > 1 && rect.height > 1 && [...range.getClientRects()].some((line) => line.width > 0);
    }
    if (!hasOwnText) return false;
    const blockRect = block.getBoundingClientRect();
    const isWord = (node) => {
      if (!/\p{L}{2,}/u.test(node.data) || element.contains(node)) return false;
      const parent = node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
      if (!parent) return false;
      for (let up = parent; up && up !== block; up = composedParent(up)) {
        if (up.matches("[aria-hidden=true],[aria-current]:not([aria-current=false])")) return false;
        // Text of an element with only a tabindex belongs to that element, a target of its own.
        if (up.matches(INTERACTIVE) && !up.matches("label,option")) return false;
      }
      if (block.matches("[aria-hidden=true],[aria-current]:not([aria-current=false])")) return false;
      if (!isVisible(parent)) return false;
      // Text hidden for the eye, such as a 1 pixel "visually hidden" span, constrains no line.
      const own = parent.getBoundingClientRect();
      if (own.width <= 1 || own.height <= 1) return false;
      range.selectNodeContents(node);
      // Text moved off screen (left: -10000px) is not next to the target.
      return [...range.getClientRects()].some((rect) => rect.width > 0 && rect.right > blockRect.left && rect.left < blockRect.right && rect.bottom > blockRect.top && rect.top < blockRect.bottom);
    };
    // Outward from the target, nearest first, up to the end of the logical line on either side.
    let left = true;
    let right = true;
    for (let step = 1; step <= LINE_REACH && (left || right); step++) {
      for (const index of [at - step, at + step]) {
        const goingLeft = index < at;
        if (goingLeft ? !left : !right) continue;
        const item = items[index];
        // Another control ends the search on that side: one label before a row of links is no sentence
        // around each of them ("Volg ons: [icon] [icon]").
        if (!item || item.break || item.control) {
          if (goingLeft) left = false;
          else right = false;
          continue;
        }
        if (isWord(item.text)) return true;
      }
    }
    return false;
  }

  /** Regions that scroll on their own; a keyboard user needs a way to scroll each of them (WCAG 2.1.1). */
  function scrollRegions() {
    const regions = [];
    for (const element of deepElements(document.body)) {
      if (!isVisible(element)) continue;
      const style = getComputedStyle(element);
      const scrollsY = ["auto", "scroll"].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
      const scrollsX = ["auto", "scroll"].includes(style.overflowX) && element.scrollWidth > element.clientWidth + 1;
      if (!scrollsY && !scrollsX) continue;
      let focusableInside = false;
      for (const inner of deepElements(element)) {
        if (inner !== element && inner.matches(INTERACTIVE) && inner.tabIndex >= 0 && isVisible(inner)) {
          focusableInside = true;
          break;
        }
      }
      regions.push({ ...describe(element), scrollsX, scrollsY, selfFocusable: element.tabIndex >= 0, focusableInside });
    }
    return regions;
  }

  /** Content that moves, blinks or plays by itself, measured with motion allowed. */
  function motionReport() {
    const { timers: started } = watchedCounts();
    const animations = document.getAnimations().filter((animation) => animation.playState === "running");
    return {
      runningAnimations: animations.length,
      longOrInfinite: animations
        .map((animation) => {
          const timing = animation.effect?.getComputedTiming?.() ?? {};
          const target = animation.effect?.target;
          return { name: animation.animationName ?? animation.constructor.name, iterations: String(timing.iterations), durationMs: Number(timing.duration) || 0, target: target ? describe(target) : null };
        })
        .filter((animation) => animation.iterations === "Infinity" || animation.durationMs > 5000)
        .slice(0, 20),
      gifImages: deepQueryAll('img[src$=".gif" i]').length,
      autoplayMedia: deepQueryAll("audio[autoplay],video[autoplay]").length,
      marqueeBlink: deepQueryAll("marquee,blink").length,
      intervals: started.intervals,
      longTimeouts: started.longTimeouts,
    };
  }

  /** Find an element again from the selector chain that path() produced. */
  function resolve(chain) {
    let root = document;
    let element = null;
    for (const segment of chain) {
      const parts = segment.split(" > ");
      let current = null;
      for (const [index, part] of parts.entries()) {
        if (part.startsWith("#")) {
          current = (index === 0 ? root : current).querySelector(part);
        } else {
          const [, name, nth] = /^([^:]+)(?::nth-of-type\((\d+)\))?$/.exec(part) ?? [];
          const children = [...(current ?? root).children].filter((child) => child.localName === name);
          current = children[nth ? Number(nth) - 1 : 0] ?? null;
        }
        if (!current) return null;
      }
      element = current;
      root = element.shadowRoot ?? element;
    }
    return element;
  }

  const DIALOG = "dialog,[role=dialog],[role=alertdialog],[popover]";

  function visibleDialogs() {
    return deepQueryAll(DIALOG)
      .filter(isVisible)
      .map((element) => ({
        ...describe(element),
        modal: (element.localName === "dialog" && element.matches(":modal")) || element.getAttribute("aria-modal") === "true",
        labelledBy: element.getAttribute("aria-labelledby"),
      }));
  }

  /** Visible text of the page as separate chunks, to see what appears after an action. */
  function textChunks() {
    return flatText(document.body).map((chunk) => chunk.replace(/\s+/g, " ").trim()).filter(Boolean);
  }

  /** The opacity a node is drawn with: its own and that of everything around it, multiplied. */
  function drawnOpacity(node) {
    let opacity = 1;
    for (let current = node.nodeType === Node.ELEMENT_NODE ? node : composedParent(node); current; current = composedParent(current)) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity) || 0;
      if (opacity === 0) break;
    }
    return opacity;
  }

  /**
   * Where text chunks stand in the window: per chunk (as textChunks gives them) the box of the
   * text nodes that make it up, in window coordinates, with the opacity it is drawn with. Only
   * chunks that are shown get a box. With `insideOf` (the chain of an element), `inside` says
   * whether the text is the element's own: part of it in the tree and within its box, such as a
   * changed label. Both: a tooltip is often a child of the element drawn outside it, and a tooltip
   * in a portal elsewhere in the tree can be drawn over a wide element.
   */
  function chunkBoxes(chunks, insideOf = null) {
    const wanted = new Set(chunks);
    const container = insideOf ? resolve(insideOf) : null;
    const around = container ? container.getBoundingClientRect() : null;
    const boxes = [];
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const chunk = node.textContent.replace(/\s+/g, " ").trim();
        if (!chunk || !wanted.has(chunk)) return;
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return;
        const within = around !== null && box.x >= around.x - 1 && box.y >= around.y - 1 && box.right <= around.right + 1 && box.bottom <= around.bottom + 1;
        const owned = within && isComposedAncestor(container, node);
        boxes.push({ chunk, x: box.x, y: box.y, width: box.width, height: box.height, opacity: drawnOpacity(node), inside: owned });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (["script", "style", "noscript", "template"].includes(node.localName)) return;
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || node.getAttribute("aria-hidden") === "true") return;
        if (node.localName === "slot") {
          const assigned = node.assignedNodes({ flatten: true });
          for (const child of assigned.length ? assigned : node.childNodes) walk(child);
          return;
        }
        if (node.shadowRoot) {
          for (const child of node.shadowRoot.childNodes) walk(child);
          return;
        }
      }
      for (const child of node.childNodes) walk(child);
    };
    walk(document.body);
    return boxes;
  }

  function liveRegionTexts() {
    return deepQueryAll("[aria-live],[role=status],[role=alert],[role=log],output")
      .map((element) => flatText(element).join(" ").replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }

  const FIELD = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]),select,textarea,[role=textbox],[role=combobox],[contenteditable=true]";

  /**
   * Elements a user perceives as inside the container. A dialog in a shadow root shows
   * content that lives outside it and is slotted in, so plain descendants are not enough.
   */
  function composedWithin(container, selector) {
    const found = [];
    for (const element of deepElements()) {
      if (element !== container && element.matches(selector) && shownAs(element) !== null && isComposedAncestor(container, element)) found.push(element);
    }
    return found;
  }

  function fieldsWithin(container) {
    return composedWithin(container, FIELD);
  }

  function describeField(element) {
    return {
      ...describe(element),
      type: element.getAttribute("type"),
      required: member(element, "required") === true || element.getAttribute("aria-required") === "true",
      ariaInvalid: element.getAttribute("aria-invalid") === "true",
      nativeInvalid: member(element, "checkValidity", true) === false,
      validationMessage: member(element, "validationMessage") || null,
      describedBy: element.getAttribute("aria-describedby"),
      autocomplete: element.getAttribute("autocomplete"),
      value: member(element, "value") ?? null,
    };
  }

  /**
   * Visible forms with their fields and the control that submits them. With `withoutFields`, also a
   * visible form that has no field but a control that submits it, such as a form with only a button to withdraw.
   */
  function formsReport(withoutFields = false) {
    const forms = deepQueryAll("form,[role=form]").filter((form) => fieldsWithin(form).length > 0 || (withoutFields && form.localName === "form" && composedWithin(form, "button[type=submit],button:not([type]),input[type=submit],input[type=image]").length > 0));
    return forms.map((form) => {
      const buttons = composedWithin(form, "button,input[type=submit],[role=button]");
      const submit =
        buttons.find((button) => button.getAttribute("type") === "submit") ??
        buttons.find((button) => /verstu|verzend|zoek|opslaan|aanmaken|bewaar|indienen|submit|send|search/i.test(text(button))) ??
        buttons.at(-1) ??
        null;
      return { ...describe(form), fields: fieldsWithin(form).map(describeField), submit: submit ? describe(submit) : null, action: formAction(form, submit) };
    });
  }

  /** Words in a heading or button of a form that announce a step to read back the input before it is sent. */
  const REVIEW_WORDS = /controleer|controleren|overzicht|samenvatting|nalezen|nakijken|bekijk uw|bekijk je/i;
  /** Words of a control that takes the user back to change the input. */
  const EDIT_WORDS = /wijzig|aanpas|corrigeer|bewerk|vorige stap|terug naar (?:de )?(?:vorige )?stap/i;
  /** The label of a checkbox with which the user confirms the input or the consequence before sending. */
  const CHECK_LABEL = /gecontroleerd|nagekeken|naar waarheid|juist en volledig|ik weet dat|ik begrijp dat|ik bevestig|bevestig dat|ik ben me ervan bewust|ik ben mij ervan bewust/i;

  const ownName = (element) =>
    (element.getAttribute("aria-label") || (element.localName === "input" ? element.getAttribute("value") ?? "" : element.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const isSubmitControl = (element) => {
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    return type === "submit" || type === "image" || (element.localName === "button" && type === "");
  };
  const labelOfBox = (box) => ((box.labels?.[0] ?? box.closest("label"))?.textContent ?? box.getAttribute("aria-label") ?? "").replace(/\s+/g, " ").trim().slice(0, 160);

  /**
   * What the markup of a form says about a step before it is sent (WCAG 3.3.4), also in its parts that
   * are hidden now, such as the later steps of a form in steps: the names of the controls that submit it,
   * its headings, the text just before it, a checkbox to confirm, and a part to read back the input with
   * a control to change it. Read from the markup only: nothing is clicked.
   */
  function confirmationFacts(formRef) {
    const form = registered(formRef);
    if (!form) return null;
    const controls = [...form.querySelectorAll("button,input[type=submit],input[type=image],input[type=button],[role=button],a[href]")];
    const submits = controls.filter(isSubmitControl);
    const submitNames = [...new Set(submits.map(ownName).filter(Boolean))].slice(0, 5);
    // The control that submits the form: the first one that is shown, else the first one, as a hidden last step of a form in steps has it.
    const primary = submits.find(isVisible) ?? submits[0] ?? null;
    let actionUrl = null;
    try {
      actionUrl = new URL(primary?.getAttribute("formaction") || form.getAttribute("action") || location.href, document.baseURI).href;
    } catch {
      actionUrl = null;
    }
    const otherNames = [...new Set(controls.filter((control) => !isSubmitControl(control)).map(ownName).filter(Boolean))].slice(0, 10);
    const headings = [...form.querySelectorAll(`${HEADING},legend`)].map((heading) => heading.textContent.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 8);
    const labelledBy = (form.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    const formName = (form.getAttribute("aria-label") || labelledBy || form.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 120);
    // The text just before the form: its earlier siblings back to the nearest heading, else those of its parent.
    const before = [];
    for (let start = form, level = 0; start && level < 2 && before.length === 0; start = start.parentElement, level++) {
      for (let sibling = start.previousElementSibling, count = 0; sibling && count < 6; sibling = sibling.previousElementSibling, count++) {
        if (["script", "style", "template", "nav", "header", "footer"].includes(sibling.localName)) break;
        before.unshift(sibling.textContent.replace(/\s+/g, " ").trim());
        if (sibling.matches(HEADING)) break;
      }
    }
    const checkbox = [...form.querySelectorAll("input[type=checkbox],[role=checkbox]")].map(labelOfBox).find((label) => CHECK_LABEL.test(label)) ?? null;
    const reviewHeading = headings.find((heading) => REVIEW_WORDS.test(heading)) ?? otherNames.find((name) => REVIEW_WORDS.test(name)) ?? null;
    const editControl = otherNames.find((name) => EDIT_WORDS.test(name)) ?? null;
    const handlers = [form.getAttribute("onsubmit") ?? "", ...controls.filter(isSubmitControl).map((control) => control.getAttribute("onclick") ?? "")].join(" ");
    return {
      submitNames,
      primarySubmit: primary ? ownName(primary) : null,
      actionUrl,
      dialogTrigger: primary !== null && (primary.getAttribute("aria-haspopup") === "dialog" || (primary.getAttribute("aria-controls") ?? "").split(/\s+/).some((id) => document.getElementById(id)?.matches?.("dialog,[role=dialog],[role=alertdialog]") === true)),
      headings,
      formName,
      textBefore: before.join(" ").slice(-500),
      checkbox,
      review: reviewHeading && editControl ? `${reviewHeading}; ${editControl}` : null,
      inlineConfirm: /\bconfirm\s*\(/.test(handlers),
      hasPassword: form.querySelector("input[type=password]") !== null,
      search: form.getAttribute("role") === "search" || form.closest("search,[role=search]") !== null,
      method: (form.getAttribute("method") || "get").toLowerCase(),
    };
  }

  /** The visible controls that take the user back to change the input, and which of the given values the page now shows as text. */
  function reviewSignals(values, formRef = null) {
    const form = formRef === null ? null : registered(formRef);
    const edit = deepQueryAll("button,a[href],[role=button],input[type=button],input[type=submit]")
      .filter(isVisible)
      // Only in the main content or in the form itself: a link back in a menu or footer is no step to change the input.
      .filter((element) => closestComposed(element, "main,[role=main]") !== null || (form?.isConnected === true && isComposedAncestor(form, element)))
      .map((element) => text(element, 80) || ownName(element))
      .filter((name) => EDIT_WORDS.test(name));
    const shown = textChunks().join(" | ");
    return { editControls: [...new Set(edit)], valuesShown: values.filter((value) => value.length >= 3 && shown.includes(value)).length };
  }

  /**
   * The control a form probe clicks: whether it submits that form, whether it sends the form elsewhere than the form says or to
   * another window (formmethod, formaction, formtarget, or a target on the form), and whether a script listens for its click or the submission.
   */
  function clickedControlFacts(controlRef, formRef) {
    const control = registered(controlRef);
    const form = registered(formRef);
    if (!control || !form) return null;
    const target = (form.getAttribute("target") ?? "").trim().toLowerCase();
    return {
      submits: isSubmitControl(control) && (control.form === form || isComposedAncestor(form, control)),
      ownRoute: ["formmethod", "formaction", "formtarget"].some((name) => control.hasAttribute(name)) || (target !== "" && target !== "_self"),
      listens: listenerSignature(control, ["click", "submit"]) !== "" || listenerSignature(form, ["click", "submit"]) !== "",
    };
  }

  /** Whether the checkbox of a form with which the user confirms is checked; null when the form has none. */
  function confirmationBoxChecked(formRef) {
    const form = registered(formRef);
    const box = form ? [...form.querySelectorAll("input[type=checkbox],[role=checkbox]")].find((entry) => CHECK_LABEL.test(labelOfBox(entry))) : null;
    if (!box) return null;
    return box.localName === "input" ? box.checked : box.getAttribute("aria-checked") === "true";
  }

  /**
   * Where a form sends to, as its method and the path of its action without the query, such as
   * "post /contact/verzenden". Null when the form names no action: it is handled by a script or
   * sends to the page it is on, which is no address of its own.
   */
  function formAction(form, submit) {
    const named = submit?.getAttribute("formaction") || form.getAttribute("action");
    if (!named) return null;
    const method = (submit?.getAttribute("formmethod") || form.getAttribute("method") || "get").toLowerCase();
    try {
      return `${method} ${new URL(named, document.baseURI).pathname}`;
    } catch {
      return `${method} ${named.split(/[?#]/)[0]}`;
    }
  }

  /**
   * The form that the steps of a recipe filled in, and how it would be sent. The fields are
   * found from the selector chains of those steps; when an id further down a chain changed
   * since the recipe was saved, the deepest element that can still be found is taken. Focus
   * is the last resort. Null when none of them stands in a form.
   */
  function submitTarget(chains) {
    const starts = [];
    for (const chain of [...chains].reverse()) {
      for (let length = chain.length; length > 0; length--) {
        const found = resolve(chain.slice(0, length));
        if (!found) continue;
        starts.push(found);
        break;
      }
    }
    const active = deepActiveElement();
    if (active) starts.push(active);
    for (const start of starts) {
      const form = closestComposed(start, "form");
      if (!form) continue;
      const buttons = composedWithin(form, "button,input[type=submit],input[type=image]").filter((button) => !button.disabled);
      const submit =
        buttons.find((button) => (button.getAttribute("type") ?? "").toLowerCase() === "submit" || button.localName === "input") ??
        buttons.find((button) => /verstu|verzend|zoek|opslaan|aanmaken|bewaar|indienen|submit|send|search/i.test(text(button))) ??
        buttons.find((button) => button.localName === "button" && !button.hasAttribute("type") && button.form === form) ??
        null;
      const method = (submit?.getAttribute("formmethod") || form.getAttribute("method") || "get").toLowerCase();
      const action = submit?.hasAttribute("formaction") ? submit.formAction : form.action;
      return { form: describe(form), submit: submit ? describe(submit) : null, method, action };
    }
    return null;
  }

  const STATUS_REGION = "[aria-live],[role=status],[role=alert],[role=log],output";
  /** Each status region as it was when `markStatusRegions` ran, for `statusMessages` to compare with. */
  let regionsBefore = null;
  let chunksBefore = null;

  /** Why an element is not shown or not given to assistive technology, from itself or an ancestor; null when it is. */
  function hiddenHow(element) {
    for (let node = element; node; node = composedParent(node)) {
      const own = node === element ? "het gebied" : "een omringend element";
      const style = getComputedStyle(node);
      if (style.display === "none") return node.hasAttribute("hidden") ? `hidden op ${own}` : `display:none op ${own}`;
      if (style.visibility === "hidden") return `visibility:hidden op ${own}`;
      if (node.getAttribute("aria-hidden") === "true") return `aria-hidden op ${own}`;
    }
    return null;
  }

  const regionText = (element) => flatText(element).join(" ").replace(/\s+/g, " ").trim();

  const PAGE_LEVEL = "html,body,main,[role=main]";
  const BLOCK = "section,article,aside,details,li,form,dialog,[role=region],[role=dialog],[role=tabpanel]";
  /** A part of the page around a trigger that holds more than this share of the text of the page is the page, not the trigger's block. */
  const MAX_BLOCK_SHARE = 0.3;

  /**
   * The parts of the page that belong to the trigger at the selector chain: the trigger itself, what its
   * aria-controls names, its parent, its neighbours, and the nearest section, article or other block
   * around it. A parent, neighbour or block is left out when it is the page or main, holds a landmark
   * (main, header, nav and the like), or holds more than a third of the text of the page.
   */
  function triggerBlocks(chain) {
    const trigger = chain ? resolve(chain) : null;
    if (!trigger) return [];
    const blocks = [trigger];
    const root = trigger.getRootNode();
    for (const id of (trigger.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean)) {
      const target = root.getElementById?.(id) ?? document.getElementById(id);
      if (target) blocks.push(target);
    }
    const pageText = Math.max(1, flatText(document.body).join("").length);
    const small = (candidate) =>
      candidate !== null &&
      !candidate.matches(PAGE_LEVEL) &&
      candidate.querySelector(LANDMARK) === null &&
      flatText(candidate).join("").length <= pageText * MAX_BLOCK_SHARE;
    const parent = composedParent(trigger);
    const candidates = [parent, trigger.previousElementSibling];
    for (let next = trigger.nextElementSibling, count = 0; next && count < 2; next = next.nextElementSibling, count++) candidates.push(next);
    candidates.push(parent ? closestComposed(parent, BLOCK) : null);
    for (const candidate of candidates) if (small(candidate)) blocks.push(candidate);
    return blocks;
  }

  /**
   * Where each of the given pieces of visible text (as `textChunks` gives them) stands: the
   * element that holds it, its landmark, the status region around it with its role and
   * aria-live, whether it is near the trigger at `chain` (see `triggerBlocks`), and whether its
   * element was not in the page at the last `markShown` (`added`). A piece that is no longer shown has no place.
   */
  function textPlaces(texts, chain, options = {}) {
    const wanted = new Set(texts);
    const places = new Map();
    const blocks = triggerBlocks(chain);
    // What the trigger may have revealed, wherever it stands: a menu at the foot of the page. The caller counts it only
    // when pressing again hides it (see `activate`): a part a timer unhid looks the same.
    const revealed = revealedRegions(chain, options);
    eachVisibleTextNode(document.body, (node) => {
      const chunk = node.textContent.replace(/\s+/g, " ").trim();
      if (!wanted.has(chunk) || places.has(chunk)) return;
      const element = node.parentElement ?? node.parentNode?.host ?? null;
      if (!element) return;
      const status = closestComposed(element, STATUS_REGION);
      places.set(chunk, {
        where: path(element).join(" >>> "),
        region: region(element),
        near: blocks.some((block) => isComposedAncestor(block, element)),
        revealed: revealed.some((root) => isComposedAncestor(root, element)),
        // Not in the page right before the press: the page put it there, like a message a chat adds, rather than showing what it held.
        added: shownMarked && !presentBefore.has(element),
        statusRegion: status ? { where: path(status).join(" >>> "), role: status.getAttribute("role") ?? (status.localName === "output" ? "status" : null), ariaLive: status.getAttribute("aria-live") } : null,
      });
    });
    return texts.map((chunk) => ({ text: chunk, ...(places.get(chunk) ?? { where: null, region: null, near: false, revealed: false, added: false, statusRegion: null }) }));
  }

  /** The pieces of text a status region holds now, without white space around them. */
  const regionPieces = (element) => flatText(element).map((piece) => piece.replace(/\s+/g, " ").trim()).filter(Boolean);

  /** What in a status region is more than text: fields, controls, headings and options of a list, as far as assistive technology meets them. */
  const REGION_PARTS = { fields: FIELD, options: "[role=option]", buttons: "button,[role=button],summary,input[type=submit],input[type=button]", links: "a[href],[role=link]", headings: HEADING };
  function regionParts(element) {
    const any = Object.values(REGION_PARTS).join(",");
    return [...deepElements(element)].filter((inner) => inner !== element && inner.matches(any) && hiddenHow(inner) === null);
  }

  /**
   * How much a status region hands to a screen reader at once after a change. The whole region when it is read as one
   * (`aria-atomic`, or role status or alert or an output element, which have that by themselves); otherwise only what is new in it.
   */
  function readAtOnce(element, was) {
    const own = element.getAttribute("aria-atomic");
    const whole = own === "true" || (own !== "false" && (element.localName === "output" ? !element.hasAttribute("role") || element.getAttribute("role") === "status" : ["status", "alert"].includes(element.getAttribute("role") ?? "")));
    const known = !whole && was && was.hidden === null ? was : null;
    const pieces = regionPieces(element).filter((piece) => !known?.pieces.has(piece));
    const parts = regionParts(element).filter((part) => !known?.parts.has(part));
    const count = (selector) => parts.filter((part) => part.matches(selector)).length;
    return { whole, characters: pieces.join(" ").length, ...Object.fromEntries(Object.entries(REGION_PARTS).map(([name, selector]) => [name, count(selector)])) };
  }

  /** Remember every status region, hidden ones included, and the visible text, before a form is sent. */
  function markStatusRegions() {
    regionsBefore = new Map(deepQueryAll(STATUS_REGION).map((element) => [element, { text: regionText(element), hidden: hiddenHow(element), source: (element.textContent ?? "").replace(/\s+/g, " ").trim(), pieces: new Set(regionPieces(element)), parts: new Set(regionParts(element)) }]));
    chunksBefore = new Set(textChunks());
    return regionsBefore.size;
  }

  /**
   * The messages that stand in a status region after a form was sent: the text, the role and
   * aria-live of the region, and how the region was before sending (hidden, empty in the page,
   * with other text, or not in the page). Only regions with text that is shown now and changed;
   * of nested regions with the same text the innermost. Text that appeared outside every region
   * is listed apart. Without `markStatusRegions` before (a new document) each region is new.
   */
  function statusMessages() {
    const active = deepActiveElement();
    const shown = deepQueryAll(STATUS_REGION).filter((element) => hiddenHow(element) === null && regionText(element) !== "");
    const messages = [];
    for (const element of shown) {
      const now = regionText(element);
      if (shown.some((other) => other !== element && isComposedAncestor(element, other) && regionText(other) === now)) continue;
      const was = regionsBefore?.get(element) ?? null;
      if (was && was.hidden === null && was.text === now) continue;
      const before = !regionsBefore ? "nieuw document" : !was ? "niet in de pagina" : was.hidden !== null ? "verborgen" : was.text === "" ? "leeg" : "andere tekst";
      const roleAttr = element.getAttribute("role");
      messages.push({
        text: now.slice(0, 300),
        role: roleAttr ?? (element.localName === "output" ? "status" : null),
        ariaLive: element.getAttribute("aria-live"),
        where: path(element).join(" >>> "),
        before,
        read: readAtOnce(element, was),
        hiddenBefore: was?.hidden ?? null,
        // What a hidden region already held in its code: a message that was there all along and only shown.
        textBefore: was && was.hidden !== null ? was.source.slice(0, 300) || null : null,
        focusInside: active !== null && (active === element || isComposedAncestor(element, active)),
      });
    }
    const inRegions = messages.map((message) => message.text).join(" ");
    const outside = chunksBefore ? textChunks().filter((chunk) => !chunksBefore.has(chunk) && !inRegions.includes(chunk)) : [];
    const focus = active && active !== document.body ? `${active.localName} "${text(active, 60)}"` : null;
    return { messages, textOutsideRegions: [...new Set(outside)].slice(0, 10), focusAfter: focus };
  }

  function fieldStates(formRef) {
    const form = registered(formRef);
    return form ? fieldsWithin(form).map(describeField) : [];
  }

  /**
   * The group of a field: the largest ancestor, up to four levels and inside the form, that holds
   * no other field. Its text is where an error message for that field would appear.
   */
  function fieldGroup(field, form) {
    let group = field;
    for (let node = composedParent(field), depth = 0; node && node !== form && depth < 4; node = composedParent(node), depth++) {
      if (node.querySelectorAll(FIELD).length > 1) break;
      group = node;
    }
    return group;
  }

  /**
   * How each field of a form looks now, in the order of `fieldStates`: its border, outline, shadow,
   * background, text colour and height, the colour of its label, whether it still has focus, and the
   * visible text of its group and of what it names with aria-describedby. Compared before and after a
   * submission, it shows a field that only changed colour. Focus is taken away first (not with `blur`
   * false: before the first attempt a field with autofocus that checks itself when it is left would turn
   * red, so it keeps focus, is marked so and is not compared), and transitions
   * are run to their end, so that neither a focus ring nor a colour halfway through a fade counts.
   * The width is left out: a scrollbar that comes or goes changes it.
   */
  function fieldLooks(formRef, blur = true) {
    const form = registered(formRef);
    if (!form?.isConnected) return null;
    if (blur) deepActiveElement()?.blur?.();
    const active = deepActiveElement();
    const settled = (element) => {
      for (const animation of element.getAnimations?.() ?? []) {
        // Only a transition: a running animation can be endless, and finishing it throws.
        if (typeof CSSTransition !== "undefined" && animation instanceof CSSTransition) {
          try {
            animation.finish();
          } catch {
            // A transition that cannot finish keeps its look of now.
          }
        }
      }
      return getComputedStyle(element);
    };
    return fieldsWithin(form).filter((field) => field.isConnected).map((field) => {
      const label = field.labels?.[0] ?? null;
      const style = settled(field);
      const labelStyle = label ? settled(label) : null;
      const rect = field.getBoundingClientRect();
      const sides = ["Top", "Right", "Bottom", "Left"];
      const border = sides.map((side) => `${style[`border${side}Width`]} ${style[`border${side}Style`]} ${style[`border${side}Color`]}`);
      const root = field.getRootNode();
      const described = (field.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((id) => root.getElementById?.(id) ?? null).filter(Boolean);
      const texts = [fieldGroup(field, form), ...(label ? [label] : []), ...described].flatMap((element) => flatText(element)).map((chunk) => chunk.replace(/\s+/g, " ").trim()).filter(Boolean);
      return {
        look: {
          border: new Set(border).size === 1 ? border[0] : border.join(" / "),
          outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
          boxShadow: style.boxShadow,
          background: style.backgroundColor,
          color: style.color,
          height: `${Math.round(rect.height)}`,
          labelColor: labelStyle ? labelStyle.color : null,
        },
        focused: active === field,
        text: [...new Set(texts)],
      };
    });
  }

  /** Roles whose items are reached with the arrow keys from one Tab stop. */
  const ARROW_COMPOSITES = "[role=menu],[role=menubar],[role=tablist],[role=listbox],[role=radiogroup],[role=tree],[role=treegrid],[role=grid],[role=toolbar]";

  /**
   * Where an arrow-key walk can start in the page as it is now: per list, menu, tab set or group of
   * radio buttons that is visible, the item that takes focus with Tab (the first one otherwise).
   */
  function arrowStarts() {
    const starts = [];
    const seen = new Set();
    for (const container of deepQueryAll(ARROW_COMPOSITES)) {
      if (!isVisible(container)) continue;
      const items = [...container.querySelectorAll("a[href],button,input,[tabindex],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=tab],[role=option],[role=treeitem],[role=gridcell],[role=radio]")].filter((item) => isVisible(item) && !member(item, "disabled"));
      const first = items.find((item) => item.tabIndex >= 0) ?? null;
      if (!first || seen.has(first)) continue;
      seen.add(first);
      starts.push({ path: path(first), tag: first.localName, inputType: first.getAttribute("type") });
    }
    for (const radio of deepQueryAll("input[type=radio]")) {
      if (!shownAs(radio)) continue;
      const name = radio.getAttribute("name");
      const key = `radio|${radio.form ? path(radio.form).join(">>>") : ""}|${name ?? path(radio).join(">>>")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      starts.push({ path: path(radio), tag: "input", inputType: "radio" });
    }
    return starts;
  }

  function contains(containerRef, element = deepActiveElement()) {
    return element ? isComposedAncestor(registered(containerRef), element) : false;
  }

  // The elements that were visible before a control was activated. What is visible afterwards and not in here, the control revealed.
  let shownBefore = new WeakSet();
  /** The elements that stood in the page with text of their own but were not shown at `markShown`: a closed menu, a hidden answer. */
  let hiddenWithText = new WeakSet();
  /** Whether `markShown` was called on this page: without it, nothing counts as revealed. */
  let shownMarked = false;
  /** The classes of each element at the last `markShown`: a class that changed since is how a carousel marks its slide. */
  let classesBefore = new WeakMap();
  /** How often `markShown` added to the baseline since it was set; the first time closes the window in which the page is left alone. */
  let shownAdds = 0;
  /** The parents of what became visible while the page was left alone (between `markShown` and its first `add`): a carousel turning by itself. */
  let turnedByItself = new WeakSet();
  /** Every element that stood in the page, shown or not, at `markShown` or a later `add`: what is not in here, the page added since. */
  let presentBefore = new WeakSet();
  const MAX_NEWLY_SHOWN = 3000;

  /**
   * Remember every element that is visible now; `newlyShown` then names what became visible since. With `add` the
   * elements visible now are added to those of the earlier call: what showed by itself meanwhile (a carousel, a late banner) is no reveal.
   */
  function markShown(add = false) {
    if (!add) {
      shownBefore = new WeakSet();
      hiddenWithText = new WeakSet();
      turnedByItself = new WeakSet();
      presentBefore = new WeakSet();
      shownAdds = 0;
    } else if (shownAdds++ === 0) {
      for (const element of newlyShown()) {
        const parent = composedParent(element);
        if (parent) turnedByItself.add(parent);
      }
    }
    shownMarked = true;
    classesBefore = new WeakMap();
    let count = 0;
    for (const element of deepElements(document.body)) {
      presentBefore.add(element);
      if (element.classList.length > 0) classesBefore.set(element, new Set(element.classList));
      if (!isVisible(element)) {
        if (!add && (element.textContent ?? "").trim() !== "") hiddenWithText.add(element);
        continue;
      }
      shownBefore.add(element);
      count++;
    }
    return count;
  }

  function newlyShown() {
    const found = [];
    for (const element of deepElements(document.body)) {
      if (shownBefore.has(element) || !isVisible(element)) continue;
      found.push(element);
      if (found.length >= MAX_NEWLY_SHOWN) break;
    }
    return found;
  }

  /** How many elements became visible since `markShown`. */
  function shownSince() {
    return newlyShown().length;
  }

  /** The outermost elements that became visible since `markShown`: each one whose container was visible already. */
  function revealedRoots(limit = 5, triggerChain = null) {
    const trigger = triggerChain ? resolve(triggerChain) : null;
    const fresh = new Set(newlyShown());
    const roots = [];
    for (const element of fresh) {
      let inner = false;
      for (let parent = composedParent(element); parent && !inner; parent = composedParent(parent)) inner = fresh.has(parent);
      // A part that holds the trigger is a re-render of the page around it, not what the trigger opened.
      if (!inner && !(trigger && isComposedAncestor(element, trigger))) roots.push(element);
    }
    // The largest first: a panel before a stray icon that came along.
    const area = (element) => {
      const rect = element.getBoundingClientRect();
      return rect.width * rect.height;
    };
    return roots
      .sort((first, second) => area(second) - area(first))
      .slice(0, limit)
      .map((element) => ({ ...describe(element), focusables: composedWithin(element, INTERACTIVE).filter((inner) => inner.tabIndex >= 0).length }));
  }

  /**
   * The regions the trigger at the selector chain revealed since `markShown`: the outermost elements that stood in the
   * page with their text but hidden, and are shown now. An element that was empty and got text (a late banner, a line
   * far from the trigger) is no revealed region, nor the page, main, or a part that holds the trigger. Nor is a part
   * that took the place of a sibling of the same kind that was shown and is hidden now: that is a carousel turning by itself.
   */
  function revealedRegions(chain, options = {}) {
    if (!shownMarked || !chain) return [];
    const trigger = resolve(chain);
    const fresh = new Set(newlyShown());
    const roots = [];
    for (const element of fresh) {
      if (!hiddenWithText.has(element) || element.matches(PAGE_LEVEL) || (trigger && isComposedAncestor(element, trigger))) continue;
      let inner = false;
      for (let parent = composedParent(element); parent && !inner; parent = composedParent(parent)) inner = fresh.has(parent);
      if (inner) continue;
      const parent = composedParent(element);
      // The siblings of a slotted element are what its slot was given, not the fallback content of the slot.
      const siblings = !parent ? [] : parent.localName === "slot" ? parent.assignedElements() : [...parent.children];
      // A swap is between parts of one kind: the same tag, and a class in common, or one of the two without class, or
      // classes that differ only in what changed since `markShown` (`li.active` against a bare `li`). A part that held the
      // trigger is a swap partner too (a carousel with a button in each slide), unless the trigger went away right after
      // the press (`triggerGoneAtPress`) and nothing under the same parent turned by itself while the page was left alone:
      // then the trigger made way for what it showed, as a "read on" does.
      const changedClasses = (node) => {
        const was = classesBefore.get(node) ?? new Set();
        const now = new Set(node.classList);
        return new Set([...was, ...now].filter((name) => was.has(name) !== now.has(name)));
      };
      const sameKind = (sibling) => {
        if (sibling.localName !== element.localName) return false;
        const mine = new Set(element.classList);
        const theirs = new Set(sibling.classList);
        if (mine.size === 0 || theirs.size === 0 || [...theirs].some((name) => mine.has(name))) return true;
        const changed = new Set([...changedClasses(element), ...changedClasses(sibling)]);
        return [...mine, ...theirs].every((name) => mine.has(name) === theirs.has(name) || changed.has(name));
      };
      const swapped = siblings.some(
        (sibling) => sibling !== element && sameKind(sibling) && !(options.triggerGoneAtPress && !turnedByItself.has(parent) && trigger && isComposedAncestor(sibling, trigger)) && shownBefore.has(sibling) && !isVisible(sibling),
      );
      if (!swapped) roots.push(element);
    }
    return roots;
  }

  /** Whether focus stands in a part that the trigger at the selector chain revealed (see `revealedRegions`): a timer does not move focus. */
  /** A part of the page around which a trigger and what it opens belong together. */
  const SECTION = "section,article,aside,nav,header,footer,form,dialog,details,[role=region],[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=dialog]";

  /**
   * Whether the element or a part around it stays put while the page scrolls: a banner or a notice, not what a button opened
   * in its place. The walk up stops at the first part that also holds the trigger: a menu in a sticky header is the header's.
   */
  function pinned(element, trigger) {
    for (let node = element; node && node !== document.body; node = composedParent(node)) {
      if (isComposedAncestor(node, trigger)) return false;
      const position = getComputedStyle(node).position;
      if (position === "fixed" || position === "sticky") return true;
    }
    return false;
  }

  /**
   * Whether focus stands in a part that the trigger at the selector chain revealed (see `revealedRegions`) and that belongs
   * to the trigger: what its aria-controls or aria-owns names, or a part after it in the same section. A part that stays put
   * while the page scrolls (a cookie or newsletter banner that takes focus by itself) never counts.
   */
  function focusInRevealed(chain, options = {}) {
    const active = deepActiveElement();
    // The trigger as `activate` holds it: looked up again by its chain only when that is gone.
    const trigger = registry[0] ?? (chain ? resolve(chain) : null);
    if (active === null || !trigger) return false;
    const root = revealedRegions(chain, options).find((region) => isComposedAncestor(region, active));
    if (!root) return false;
    const owner = trigger.getRootNode();
    const named = ["aria-controls", "aria-owns"].flatMap((attribute) => (trigger.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean));
    const targets = named.map((id) => owner.getElementById?.(id) ?? document.getElementById(id)).filter(Boolean);
    if (targets.some((target) => isComposedAncestor(target, root) || isComposedAncestor(root, target))) return true;
    if (pinned(root, trigger)) return false;
    const section = closestComposed(trigger, SECTION);
    const after = Boolean(trigger.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING);
    return section !== null && after && isComposedAncestor(section, root);
  }

  /**
   * How each piece of text and each picture was drawn at the last `markDrawn`: null when a visitor saw it, otherwise why
   * not. Text that is hidden this way still stands in the text of the page (`textChunks`) and in the accessibility tree.
   */
  let drawnBefore = new Map();
  /** A part of this many square pixels or less, of a picture or a line of text, is not seen. */
  const DRAWN_MIN_AREA = 16;

  /** The matrix of an element's own transform, its `rotate` property included. */
  function ownMatrix(style) {
    let matrix = new DOMMatrix();
    const turn = style.rotate && style.rotate !== "none" ? /^(?:(x|y|z|[-\d.e]+ [-\d.e]+ [-\d.e]+) )?([-\d.e]+)deg$/.exec(style.rotate) : null;
    if (turn) {
      const axis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[turn[1] ?? "z"] ?? turn[1].split(" ").map(Number);
      matrix = matrix.rotateAxisAngle(...axis, Number(turn[2]));
    }
    return style.transform === "none" ? matrix : matrix.multiply(new DOMMatrix(style.transform));
  }

  /** Whether the element shows its back: turned away, together with the 3D parts around it. */
  function turnedAway(element) {
    let matrix = ownMatrix(getComputedStyle(element));
    for (let parent = composedParent(element); parent && getComputedStyle(parent).transformStyle === "preserve-3d"; parent = composedParent(parent)) matrix = ownMatrix(getComputedStyle(parent)).multiply(matrix);
    return matrix.m33 < -0.01;
  }

  /** Why a visitor does not see what is drawn in `box` inside `element`; null when they do. `seen` keeps the answer per element for one reading. */
  function undrawn(element, box, seen) {
    let { left, top, right, bottom } = box;
    const empty = () => right - left <= 1 || bottom - top <= 1 || (right - left) * (bottom - top) <= DRAWN_MIN_AREA;
    if (empty()) return "afgekapt";
    if (right + window.scrollX <= 0 || bottom + window.scrollY <= 0) return "buiten beeld";
    // An absolute or fixed part is not cut off by a static box around it.
    let held = null;
    for (let node = element; node; node = composedParent(node)) {
      let look = seen.get(node);
      if (!look) {
        const style = getComputedStyle(node);
        look = {
          position: style.position,
          holds: style.position !== "static" || style.transform !== "none",
          transparent: Number.parseFloat(style.opacity) < 0.05,
          back: style.backfaceVisibility === "hidden" && turnedAway(node),
          clips: node !== document.body && node !== document.documentElement && (style.overflowX !== "visible" || style.overflowY !== "visible") ? node.getBoundingClientRect() : null,
          x: style.overflowX !== "visible",
          y: style.overflowY !== "visible",
        };
        seen.set(node, look);
      }
      if (look.back) return "omgedraaid";
      if (look.transparent) return "doorzichtig";
      if (look.clips && (held === null || (held === "absolute" && look.holds))) {
        if (look.x) [left, right] = [Math.max(left, look.clips.left), Math.min(right, look.clips.right)];
        if (look.y) [top, bottom] = [Math.max(top, look.clips.top), Math.min(bottom, look.clips.bottom)];
        if (empty()) return "afgekapt";
      }
      if (look.position === "fixed") held = "fixed";
      else if (look.position === "absolute") held = "absolute";
      else if (held === "absolute" && look.holds) held = null;
    }
    return null;
  }

  const PICTURE = "img,svg,canvas,video,[role=img]";

  /** Every piece of text and every picture in the page, with why a visitor does not see it (null when they do). */
  function drawnNow() {
    const found = new Map();
    const seen = new Map();
    eachVisibleTextNode(document.body, (node) => {
      const element = node.parentElement ?? node.parentNode?.host ?? null;
      if (!element) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      found.set(node, undrawn(element, range.getBoundingClientRect(), seen));
    });
    for (const element of deepQueryAll(PICTURE)) {
      if (closestComposed(composedParent(element), "svg")) continue;
      found.set(element, element.checkVisibility({ visibilityProperty: true }) ? undrawn(element, element.getBoundingClientRect(), seen) : "verborgen");
    }
    return found;
  }

  /** Remember what a visitor sees now; `drawnSince` compares with it. Says whether the control at the selector chain is in view itself. */
  function markDrawn(chain = null) {
    const trigger = chain ? resolve(chain) : null;
    drawnBefore = drawnNow();
    return trigger === null || undrawn(trigger, trigger.getBoundingClientRect(), new Map()) === null;
  }

  /**
   * What came into view since `markDrawn` although the text of the page stayed the same: a card that turned over, an
   * answer that was cut off to no height, a layer that was transparent, a picture. Only what stood in the page before,
   * and never the label of the trigger itself. `was` says how it was kept out of view.
   */
  function drawnSince(chain) {
    const trigger = chain ? resolve(chain) : null;
    const blocks = triggerBlocks(chain);
    const found = [];
    for (const [node, why] of drawnNow()) {
      const was = drawnBefore.get(node);
      if (why !== null || was === null || was === undefined) continue;
      const element = node.nodeType === Node.TEXT_NODE ? (node.parentElement ?? node.parentNode?.host) : node;
      if (trigger && isComposedAncestor(trigger, element)) continue;
      const words = node.nodeType === Node.TEXT_NODE ? node.textContent.replace(/\s+/g, " ").trim() : `(afbeelding${element.getAttribute("alt") || element.getAttribute("aria-label") ? ` "${element.getAttribute("alt") || element.getAttribute("aria-label")}"` : ""})`;
      found.push({ text: words, where: path(element).join(" >>> "), region: region(element), was, near: blocks.some((block) => isComposedAncestor(block, element)) });
    }
    return found.slice(0, 60);
  }

  /** The trigger as it stood before it was pressed, and the middle of where it stood in the page. */
  let pressedTrigger = null;

  function rememberTrigger(chain) {
    const element = resolve(chain);
    if (!element) return -1;
    const rect = element.getBoundingClientRect();
    pressedTrigger = { element, x: rect.x + rect.width / 2 + window.scrollX, y: rect.y + rect.height / 2 + window.scrollY };
    return register(element);
  }

  /**
   * The control that stands now where the trigger stood: the same element, or another one that took its place (the code
   * drew it again, or a second button lies there). Null when there is none.
   */
  function triggerNow(chain) {
    if (!pressedTrigger) return null;
    const { element, x, y } = pressedTrigger;
    const seen = (candidate) => candidate && candidate.isConnected && isVisible(candidate) && undrawn(candidate, candidate.getBoundingClientRect(), new Map()) === null;
    if (seen(element)) return { same: true, ref: register(element) };
    const again = resolve(chain);
    if (again !== element && seen(again) && again.matches(CONTROL)) return { same: false, ref: register(again) };
    let at = document.elementFromPoint(x - window.scrollX, y - window.scrollY);
    while (at?.shadowRoot) {
      const inner = at.shadowRoot.elementFromPoint(x - window.scrollX, y - window.scrollY);
      if (!inner || inner === at) break;
      at = inner;
    }
    const control = at ? closestComposed(at, CONTROL) : null;
    return control && control !== element ? { same: false, ref: register(control) } : null;
  }

  const SERIES_CLASS = /(^|[-_])(carousel|carrousel|slider|slideshow|swiper|slick|splide|glide|flickity|embla|keen|owl|tns|diavoorstelling)([-_]|$)/i;
  const SERIES_DESCRIPTION = /carr?ousel|slider|slideshow|diavoorstelling|diareeks/i;
  const PREVIOUS_NAME = /^(ga naar |naar |toon |bekijk )?(de |het )?(vorige?|previous|prev)\b/i;
  const NEXT_NAME = /^(ga naar |naar |toon |bekijk )?(de |het )?(volgende?|next)\b/i;
  const DOT_NAME = /^((ga |spring )?naar |toon |bekijk |go to |show )?((de |het )?(dia|slide|item|kaart|foto|afbeelding|pagina|bericht|page|groep|group)\s*)?(nummer )?\d{1,2}(\s*(van|\/|of)\s*\d{1,2})?$/i;
  const PRESSABLE = "button,[role=button],[role=tab],a:not([href]),a[href^='#'],input[type=button]";
  const MAX_SERIES = 12;
  const MAX_SERIES_PARTS = 15;

  /** What a control is called in its code, good enough to find the buttons of a series; the name for the dossier comes from the accessibility tree. */
  const calledInCode = (element) => (element.getAttribute("aria-label") || text(element, 60) || element.getAttribute("title") || element.querySelector("img[alt]")?.getAttribute("alt") || "").trim();

  /** The cards of a series inside an element: the largest row of siblings of one kind that a script shows a part of. Null when there is none. */
  function seriesCards(container, buttons) {
    let best = null;
    for (const parent of [container, ...deepElements(container)]) {
      if (parent.matches("table,thead,tbody,tr,select,svg,[role=grid],[role=row],[role=tablist]")) continue;
      const groups = new Map();
      const children = parent.localName === "slot" ? parent.assignedElements() : [...parent.children];
      for (const child of children) {
        if (child.matches("script,style,template,source,track,br,option") || buttons.has(child)) continue;
        // A wrapper around nothing but a button of the series is no card.
        if ([...buttons].some((button) => isComposedAncestor(child, button)) && !child.querySelector("p,h1,h2,h3,h4,h5,h6,img,picture,video")) continue;
        groups.set(child.localName, [...(groups.get(child.localName) ?? []), child]);
      }
      for (const cards of groups.values()) {
        if (cards.length < 2) continue;
        const marked = cards.filter((card) => SERIES_DESCRIPTION.test(card.getAttribute("aria-roledescription") ?? "") || card.getAttribute("aria-roledescription") === "slide" || [...card.classList].some((name) => /(^|[-_])(slide|dia|item|card|kaart|cell)([-_]|$)/i.test(name))).length;
        const content = cards.filter((card) => (card.textContent ?? "").trim() !== "" || card.querySelector("img,picture,video,svg")).length;
        if (content < 2) continue;
        const score = (marked >= 2 ? 1000 : 0) + content;
        if (!best || score > best.score) best = { cards, parent, score };
      }
    }
    return best;
  }

  /** Whether only a part of the cards is in view, or the row scrolls sideways: what makes a row of cards a series to go through. */
  function partlyShown(cards, parent) {
    const seen = new Map();
    const hidden = cards.filter((card) => !isVisible(card) || undrawn(card, card.getBoundingClientRect(), seen) !== null).length;
    const style = getComputedStyle(parent);
    return (hidden > 0 && hidden < cards.length) || (parent.scrollWidth > parent.clientWidth + 8 && style.overflowX !== "visible");
  }

  /**
   * Every carousel or sliding row on the page with all its parts: what stands around it, the buttons for the previous and the
   * next part, the dots, the cards and what can be operated in them (WCAG 4.1.2). Found by what the code calls it, by a pair
   * of buttons for previous and next, or by a row that snaps; a pager of links, a calendar and a range slider are none.
   * Parts that are not in view are in it too. Roles and names are added from the accessibility tree (`instruments/facts.ts`).
   */
  function seriesParts() {
    const pressables = deepQueryAll(PRESSABLE).filter((element) => !closestComposed(element, "table,[role=grid],select"));
    // A button without a name is told by its class: that it has none is what the judge has to see.
    const goes = (element, name, inClass) => (calledInCode(element) === "" ? [...element.classList].some((part) => inClass.test(part)) : name.test(calledInCode(element)));
    const previous = pressables.filter((element) => goes(element, PREVIOUS_NAME, /(^|[-_])(prev|previous|vorige?)([-_]|$)/i));
    const next = pressables.filter((element) => goes(element, NEXT_NAME, /(^|[-_])(next|volgende?)([-_]|$)/i));
    const roots = new Map();
    for (const element of deepElements(document.body)) {
      if (element.matches("input,option,svg *")) continue;
      if (SERIES_DESCRIPTION.test(element.getAttribute("aria-roledescription") ?? "")) roots.set(element, "aria-roledescription");
      else if ([...element.classList, element.localName].some((name) => SERIES_CLASS.test(name))) roots.set(element, "naam in de code");
      else if (getComputedStyle(element).scrollSnapType.startsWith("x") && element.scrollWidth > element.clientWidth + 8) roots.set(element, "schuifreeks");
    }
    for (const button of next) {
      // The nearest part around it that also holds a button for the previous one.
      let around = composedParent(button);
      for (let depth = 0; around && depth < 8 && !around.matches(PAGE_LEVEL); depth++, around = composedParent(around)) {
        if (!previous.some((other) => isComposedAncestor(around, other))) continue;
        for (let up = 0; around && up < 3 && !around.matches(PAGE_LEVEL) && !seriesCards(around, new Set([...previous, ...next])); up++) around = composedParent(around);
        if (around && !around.matches(PAGE_LEVEL) && ![...roots.keys()].some((root) => isComposedAncestor(root, around))) roots.set(around, "knoppen vorige en volgende");
        break;
      }
    }
    const outermost = [...roots.keys()].filter((root) => isVisible(root) && !root.matches(PAGE_LEVEL) && ![...roots.keys()].some((other) => other !== root && isComposedAncestor(other, root)));
    const found = [];
    for (const start of outermost) {
      // Buttons often stand beside the row: take the part around it that holds them and no other series.
      let root = start;
      const holds = (element, buttons) => buttons.some((button) => isComposedAncestor(element, button));
      if (!holds(root, [...previous, ...next])) {
        let up = composedParent(root);
        for (let depth = 0; up && depth < 3 && !up.matches(PAGE_LEVEL); depth++, up = composedParent(up)) {
          if (outermost.some((other) => other !== start && isComposedAncestor(up, other))) break;
          if (holds(up, next)) {
            root = up;
            break;
          }
        }
      }
      const inside = pressables.filter((element) => element !== root && isComposedAncestor(root, element));
      const before = inside.filter((element) => previous.includes(element));
      const after = inside.filter((element) => next.includes(element));
      const first = seriesCards(root, new Set([...before, ...after]));
      if (!first) continue;
      const inCard = (element) => first.cards.some((card) => isComposedAncestor(card, element));
      const rest = inside.filter((element) => !before.includes(element) && !after.includes(element) && !inCard(element));
      // Dots: buttons of one row that only say a number, or nothing, or choose a card as a tab does.
      const dots = rest.filter((element) => {
        const row = composedParent(element)?.localName === "li" ? composedParent(composedParent(element)) : composedParent(element);
        const mates = rest.filter((other) => row && isComposedAncestor(row, other));
        return mates.length >= 2 && (element.getAttribute("role") === "tab" || calledInCode(element) === "" || DOT_NAME.test(calledInCode(element)));
      });
      if (before.length + after.length + dots.length === 0 && !partlyShown(first.cards, first.parent)) continue;
      // What names the whole stands on the series or on a part close around it that holds nothing else to operate.
      let outer = root;
      for (let up = composedParent(root), depth = 0; up && depth < 3 && !up.matches(PAGE_LEVEL); depth++, up = composedParent(up)) {
        if (up.matches("section,article,[role],[aria-label],[aria-labelledby],[aria-roledescription]")) {
          outer = up;
          break;
        }
      }
      const group = [root, ...deepElements(root)].filter((element) => element.matches("[role=region],[role=group],[aria-roledescription]") && !first.cards.includes(element) && !inCard(element));
      const wrappers = [...new Set([...(outer !== root ? [outer] : []), root, ...group])].slice(0, 4);
      const part = (element) => ({ ref: register(element), tag: element.localName, path: path(element), roleAttr: element.getAttribute("role"), roledescription: element.getAttribute("aria-roledescription") });
      const shown = new Map();
      found.push({
        path: path(root),
        foundBy: roots.get(start),
        wrappers: wrappers.map(part),
        previous: before.map(part),
        next: after.map(part),
        dots: dots.slice(0, MAX_SERIES_PARTS).map((element) => ({ ...part(element), current: element.getAttribute("aria-current") })),
        dotCount: dots.length,
        others: rest.filter((element) => !dots.includes(element)).slice(0, MAX_SERIES_PARTS).map(part),
        cardCount: first.cards.length,
        cards: first.cards.slice(0, MAX_SERIES_PARTS).map((card) => ({
          ...part(card),
          inView: isVisible(card) && undrawn(card, card.getBoundingClientRect(), shown) === null,
          inside: [card, ...deepElements(card)].filter((element) => element.matches(INTERACTIVE)).slice(0, 6).map(part),
        })),
      });
      if (found.length >= MAX_SERIES) break;
    }
    return found;
  }

  /** Whether the control at the selector chain goes through a series: its second press shows another part, or with two parts the first again, and hides nothing of its own. */
  function isSeriesControl(chain) {
    const element = resolve(chain);
    if (!element) return false;
    const own = path(element).join(" >>> ");
    return seriesParts().some((series) => [...series.previous, ...series.next, ...series.dots].some((control) => control.path.join(" >>> ") === own));
  }

  /** The element a control names in aria-controls, when it is shown now. */
  function controlledRegion(chain) {
    const trigger = resolve(chain);
    if (!trigger) return null;
    for (const id of (trigger.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean)) {
      const root = trigger.getRootNode();
      const element = (typeof root.getElementById === "function" ? root.getElementById(id) : null) ?? document.getElementById(id);
      if (element && isVisible(element)) return { ...describe(element), focusables: composedWithin(element, INTERACTIVE).filter((inner) => inner.tabIndex >= 0).length, wasShown: shownBefore.has(element), containsTrigger: isComposedAncestor(element, trigger) };
    }
    return null;
  }

  /** The state a control shows assistive technology through its attributes, and an open <details> around a summary. */
  function triggerState(chain) {
    const element = resolve(chain);
    if (!element) return null;
    const details = element.localName === "summary" ? element.closest("details") : null;
    return {
      expanded: details ? String(details.open) : element.getAttribute("aria-expanded"),
      selected: element.getAttribute("aria-selected"),
      pressed: element.getAttribute("aria-pressed"),
    };
  }

  const MAX_REGION_ITEMS = 12;

  /** What an opened region holds for structure and images: headings, paragraphs of only bold text, lists, tables and images. */
  function regionContent(ref) {
    const region = registered(ref);
    if (!region) return null;
    const within = (selector) => [...(region.matches(selector) ? [region] : []), ...composedWithin(region, selector)].filter(isVisible);
    const headings = within(HEADING)
      .slice(0, MAX_REGION_ITEMS)
      .map((element) => ({ level: Number(element.getAttribute("aria-level")) || Number(element.localName.slice(1)) || null, text: text(element, 80), tag: element.localName }));
    // A paragraph whose whole text is bold looks like a heading to a sighted reader, and is none for assistive technology.
    const allBold = (element) => {
      const own = text(element, 120);
      if (!own || own.length > 100 || element.querySelector(HEADING) !== null) return false;
      const bold = [...element.querySelectorAll("b,strong")];
      if (bold.length === 0) return false;
      // Bold by the tag, and drawn bold too: a stylesheet can make a <b> look like any other text.
      return bold.map((inner) => text(inner, 120)).join(" ").trim() === own && bold.every((inner) => Number(getComputedStyle(inner).fontWeight) >= 600);
    };
    const boldBlocks = within("p,div,li").filter(allBold);
    // The innermost block only: a div around the paragraph says the same.
    const boldOnly = [...new Set(boldBlocks.filter((element) => !boldBlocks.some((other) => other !== element && isComposedAncestor(element, other))).map((element) => text(element, 80)))].slice(0, MAX_REGION_ITEMS);
    const images = within("img,svg,[role=img],input[type=image]")
      .filter((element) => !(element.localName === "svg" && closestComposed(composedParent(element) ?? element, "svg")))
      .slice(0, MAX_REGION_ITEMS)
      .map((element) => ({
        ref: register(element),
        tag: element.localName,
        src: (member(element, "currentSrc") || element.getAttribute("src") || "").split("/").pop().split("?")[0] || null,
        alt: element.getAttribute("alt"),
        ariaLabel: element.getAttribute("aria-label"),
        size: `${Math.round(element.getBoundingClientRect().width)}x${Math.round(element.getBoundingClientRect().height)}`,
        inControl: closestComposed(composedParent(element) ?? element, "a[href],button,[role=button],[role=link]") ? text(closestComposed(composedParent(element) ?? element, "a[href],button,[role=button],[role=link]"), 60) : null,
      }));
    return { headings, boldOnly, lists: within("ul,ol,dl,[role=list]").length, tables: within("table,[role=table],[role=grid]").length, images };
  }

  /**
   * The element an engine names, and the frame element in this document it stands in when it is inside an
   * embedded frame (`host`, null otherwise). A deep path of Alfa crosses shadow roots (`#shadow`) and frames
   * (`#document`); a selector chain of axe goes through shadow roots with " >>> " and into frames with " | ";
   * an XPath of Alfa without a deep path is followed step by step as well. A frame this document cannot look
   * into (another origin) settles the question by the frame itself: the element is then the frame. Null when it does not resolve.
   */
  function elementForTarget(target) {
    try {
      const deep = typeof target === "object" && target !== null ? target.deep : null;
      const plain = typeof target === "object" && target !== null ? String(target.target) : String(target);
      // Alfa's own path has the same steps without the shadow roots and frames; followed by local name, an SVG element resolves too, which an XPath does not.
      const steps = deep ?? (plain.startsWith("/") ? plain : null);
      if (steps) {
        let current = document;
        let host = null;
        for (const step of steps.split("/").filter(Boolean)) {
          if (step === "#shadow") {
            current = current.shadowRoot;
          } else if (step === "#document") {
            host ??= current;
            current = current.contentDocument;
            // A frame of another origin: where the frame stands says where what is in it stands.
            if (!current) return { element: host, host };
          } else {
            const [, name, nth] = /^(.+?)\[(\d+)\]$/.exec(step) ?? [];
            current = [...(current?.children ?? [])].filter((child) => child.localName === name)[Number(nth) - 1] ?? null;
          }
          if (!current) return null;
        }
        return { element: current, host };
      }
      // A target in an embedded frame: the frame stands in this document, and where it stands settles it.
      const frames = plain.split(" | ");
      const own = frames.length > 1 ? frames[0] : plain;
      let root = document;
      let element = null;
      for (const part of own.split(" >>> ")) {
        element = root.querySelector(part);
        if (!element) return null;
        root = element.shadowRoot ?? element;
      }
      return { element, host: frames.length > 1 ? element : null };
    } catch {
      return null;
    }
  }

  /**
   * For each engine target: true when it stands inside the registered region, false when it stands elsewhere
   * or is the document itself, and null when it could not be found back. A null is not outside: the caller keeps it.
   * Null for the whole list when the region itself is gone: then nothing can be settled.
   */
  function targetsWithin(ref, targets) {
    const region = registered(ref);
    if (!region || !region.isConnected) return null;
    return targets.map((target) => {
      const plain = typeof target === "object" && target !== null ? String(target.target) : String(target);
      if (plain === "document") return false;
      const found = elementForTarget(target);
      if (!found) return null;
      const element = found.host ?? found.element;
      if (element.nodeType !== Node.ELEMENT_NODE) return null;
      return isComposedAncestor(region, element);
    });
  }

  /** For each selector chain of path(): whether that element stands inside the registered region. */
  function pathsWithin(ref, chains) {
    const region = registered(ref);
    return chains.map((chain) => {
      const element = resolve(chain);
      return region !== undefined && region !== null && element !== null && isComposedAncestor(region, element);
    });
  }

  const CLOSE_GLYPH = /^[×✕✖]$/;

  /** Whether an element lays over the page as a dialog does: a dialog role, aria-modal, or fixed or absolute positioning on it or around it. */
  function overlayLike(element) {
    if (element.matches?.("dialog,[role=dialog],[role=alertdialog],[aria-modal=true]")) return true;
    for (let current = element; current && current !== document.body && current !== document.documentElement; current = composedParent(current)) {
      const position = getComputedStyle(current).position;
      if (position === "fixed" || (current === element && position === "absolute")) return true;
    }
    return false;
  }

  /**
   * Whether activating the element can submit a form or reset one: a submit or reset button, also one inside a web
   * component whose host is a submit button or a form-associated element in a form. A button in a form with
   * method="dialog" only closes its dialog.
   */
  function submitsOrResets(element) {
    for (let current = element; current; current = current.getRootNode() instanceof ShadowRoot ? current.getRootNode().host : null) {
      const type = (current.getAttribute("type") ?? "").toLowerCase();
      const form = current.form ?? closestComposed(current, "form");
      if (type === "reset" || (current.localName === "input" && ["submit", "image", "reset"].includes(type))) return true;
      const native = current.localName === "button" && (type === "" || type === "submit");
      const associated = current.localName.includes("-") && (current.constructor?.formAssociated === true || type === "submit");
      if ((native || associated) && form && (form.getAttribute("method") ?? "").toLowerCase() !== "dialog") return true;
      if (associated && type === "submit") return true;
    }
    return false;
  }

  /**
   * Candidates for the close control of a dialog or overlay: every control that cannot submit, reset or go to another
   * address, and every single close sign (×) that is no control. Whether the accessible name says close is decided
   * outside, from the accessibility tree, so aria-labelledby, aria-label, the text and a title count as a browser counts them.
   */
  function closeCandidates(ref) {
    const region = registered(ref);
    if (!region || !region.isConnected || !overlayLike(region)) return [];
    const found = [];
    for (const element of composedWithin(region, "*")) {
      if (!isVisible(element)) continue;
      const control = element.matches(INTERACTIVE);
      if (control) {
        if (submitsOrResets(element)) continue;
        if (element.localName === "a" && element.hasAttribute("href") && !["", "#"].includes(element.getAttribute("href").trim())) continue;
        found.push({ ...describe(element), glyph: false, keyboard: element.tabIndex >= 0 && !member(element, "disabled") });
      } else if (element.children.length === 0 && CLOSE_GLYPH.test(text(element, 4)) && !closestComposed(composedParent(element) ?? element, INTERACTIVE)) {
        found.push({ ...describe(element), glyph: true, keyboard: false });
      }
    }
    return found.slice(0, 60);
  }

  /** Whether a registered region still stands in the page and is visible; null when it left the document, so nobody can tell. */
  function regionShown(ref) {
    const region = registered(ref);
    if (!region || !region.isConnected) return null;
    return isVisible(region);
  }

  /** Put focus on the first control inside a registered region that takes it; false when there is none. */
  function focusFirstWithin(ref) {
    const region = registered(ref);
    if (!region) return false;
    const first = composedWithin(region, INTERACTIVE).find((element) => element.tabIndex >= 0 && isVisible(element) && !member(element, "disabled"));
    if (!first) return false;
    first.focus();
    return deepActiveElement() === first;
  }

  /** The reference number of the element at a selector chain, registered now; -1 when it is not in the page. */
  function refFor(chain) {
    const element = resolve(chain);
    return element ? register(element) : -1;
  }

  /** Put focus on a registered element and say whether it got there. */
  function focusRef(ref) {
    const element = registered(ref);
    if (!element) return false;
    element.focus({ preventScroll: false });
    return deepActiveElement() === element;
  }

  /** Whether focus stands on a registered element itself. */
  function focusIs(ref) {
    const element = registered(ref);
    return element !== undefined && element !== null && deepActiveElement() === element;
  }

  /** Whether the first registered element holds the second, or is it. */
  function holdsRef(outerRef, innerRef) {
    const outer = registered(outerRef);
    const inner = registered(innerRef);
    return Boolean(outer && inner && isComposedAncestor(outer, inner));
  }

  const ANSWER_BUTTON = "button,[role=button],input[type=button],input[type=submit]";
  /** More buttons than this together are a toolbar or a list, not the answers to one question. */
  const MAX_ANSWERS = 6;
  /** A button that says it opens a part, such as "Chat met ons" below "Hulp nodig?", is no answer, unless its words are one. */
  const opensPart = (button) => (button.hasAttribute("aria-haspopup") || button.hasAttribute("aria-expanded")) && !/^(ja|nee|yes|no)\b/i.test(ownName(button));
  const oneLine = (value) => (value ?? "").replace(/\s+/g, " ").trim();
  /** The last sentence of a piece of text when it is a question, or null. */
  const questionIn = (value) => (/\?["'\u201d\u2019)]*$/.test(oneLine(value)) ? oneLine(value).split(/(?<=[.!])\s+/).at(-1).slice(0, 160) : null);
  const answerButtons = () => deepQueryAll(ANSWER_BUTTON).filter((button) => isVisible(button) && member(button, "disabled") !== true);
  /** The name a group of controls has in its markup: a legend, a label, or the element it points to. */
  function groupName(element) {
    const root = element.getRootNode();
    const byId = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => root.getElementById?.(id)?.textContent ?? "").join(" ");
    return oneLine(byId || element.getAttribute("aria-label") || (element.localName === "fieldset" ? element.querySelector("legend")?.textContent : ""));
  }

  /**
   * The question a button is one of the answers to, such as "Was deze pagina nuttig?" with "Ja" and "Nee": the
   * smallest part of the page, up to four levels up, that holds two to six buttons, and one question in its name, beside the
   * buttons or right before it. Null when there is no question. `question` is empty for the buttons of a form
   * without a field, which are a choice also without the words of a question.
   */
  function answerOf(element, form, all) {
    const buttonsIn = (container) => all.filter((button) => button !== container && isComposedAncestor(container, button));
    for (let node = composedParent(element), depth = 0; node && depth < 4 && !node.matches(PAGE_LEVEL); node = composedParent(node), depth++) {
      const buttons = buttonsIn(node);
      if (buttons.length > MAX_ANSWERS) break;
      if (buttons.length < 2) continue;
      const beside = [];
      eachVisibleTextNode(node, (piece) => {
        if (!closestComposed(piece.parentElement, ANSWER_BUTTON)) beside.push(piece.textContent);
      });
      // Words of one sentence can stand in more than one element: the piece that ends the question is what counts.
      const asked = beside.map(questionIn).filter(Boolean);
      if (asked.length > 1) break;
      const before = node.previousElementSibling;
      const question = questionIn(groupName(node)) ?? asked[0] ?? (beside.every((piece) => oneLine(piece) === "") && before && oneLine(before.textContent).length <= 300 && isVisible(before) ? questionIn(before.textContent) : null);
      if (question) return { question, answers: buttons.length };
      if (node === form) break;
    }
    if (!form || fieldsWithin(form).length > 0) return null;
    const own = buttonsIn(form);
    return own.length >= 2 && own.length <= MAX_ANSWERS ? { question: groupName(form), answers: own.length } : null;
  }

  /**
   * Every control on the page that can show something when it is pressed. A button in a form, or one that submits, is left
   * to the probe of the forms, but for the answers to a question: nobody presses those otherwise. An answer that could
   * send its form has `inForm`; the probe holds back everything that would leave the page.
   */
  function triggers() {
    const all = answerButtons();
    // A tab that is not selected reveals its panel when activated; the selected one has nothing to show.
    return deepQueryAll("button,[role=button],summary,[aria-haspopup],[aria-expanded],[role=tab],input[type=button],input[type=submit]")
      .filter((element) => !(element.getAttribute("role") === "tab" && element.getAttribute("aria-selected") === "true"))
      .filter((element) => isVisible(element) && !member(element, "disabled"))
      .flatMap((element) => {
        const form = closestComposed(element, "form,[role=form]");
        const sends = element.getAttribute("type") === "submit" || form !== null;
        const answer = element.matches(ANSWER_BUTTON) && !opensPart(element) ? answerOf(element, form, all) : null;
        // In a form with fields a button that submits goes with what is filled in: that is the probe of the forms.
        if (sends && (!answer || (form && isSubmitControl(element) && fieldsWithin(form).length > 0))) return [];
        if (element.localName === "input" && !answer) return [];
        return [{ ...describe(element), ...(element.localName === "input" ? { text: ownName(element) } : {}), title: element.getAttribute("title"), expanded: element.getAttribute("aria-expanded"), hasPopup: element.getAttribute("aria-haspopup"), ...(answer ? { question: answer.question, answers: answer.answers } : {}), ...(sends ? { inForm: true } : {}) }];
      });
  }

  /**
   * What an answer brought on screen: the chains of the parts that became visible since `markShown`, with the fields
   * and buttons in them by name. A part that shows other text in the same place is not among them.
   */
  function shownParts(triggerChain) {
    const trigger = resolve(triggerChain);
    const fresh = newlyShown().filter((element) => !(trigger && isComposedAncestor(element, trigger)));
    const known = new Set(fresh);
    const roots = fresh.filter((element) => !known.has(composedParent(element)));
    const nameOfField = (field) => oneLine(field.labels?.[0]?.textContent || groupName(field) || field.getAttribute("placeholder") || field.getAttribute("name")).slice(0, 80);
    return {
      roots: roots.slice(0, 40).map((element) => path(element)),
      fields: fresh.filter((element) => element.matches(FIELD)).map(nameOfField).slice(0, 12),
      buttons: fresh.filter((element) => element.matches(ANSWER_BUTTON)).map(ownName).slice(0, 12),
    };
  }

  const TEXT_FIELD = "input:not([type]),input[type=text],input[type=search],input[type=email],input[type=tel],input[type=url],input[type=number],[role=combobox],[role=searchbox],[role=textbox],textarea";
  const CHOICE = "[role=option],[role=menuitem],[role=treeitem],[role=row]";
  const MAX_CHOICES = 60;
  /** How far below its field a list of suggestions can hang. */
  const MAX_LIST_GAP = 24;
  let choiceList = null;

  /** The choices in a list: what has a role for it, else its list items, else the first level on which it has more than one child with text. */
  function choicesIn(list) {
    const own = composedWithin(list, CHOICE);
    const items = own.length > 0 ? own : composedWithin(list, "li");
    if (items.length > 0) return items.filter((item) => oneLine(item.textContent) !== "").slice(0, MAX_CHOICES);
    for (let level = list, depth = 0; level && depth < 4; depth++) {
      const children = [...(level.shadowRoot ?? level).children].filter((child) => isVisible(child) && oneLine(child.textContent) !== "");
      if (children.length !== 1) return children.slice(0, MAX_CHOICES);
      level = children[0];
    }
    return [];
  }

  /** What `aria-controls` or `aria-owns` of an element names, as far as it is on screen. */
  function namedBy(element) {
    const root = element.getRootNode();
    return ["aria-controls", "aria-owns"]
      .flatMap((name) => (element.getAttribute(name) ?? "").split(/\s+/).filter(Boolean))
      .map((id) => root.getElementById?.(id) ?? document.getElementById(id))
      .filter((named) => named && named !== element && isVisible(named));
  }

  /** A part without a role that floats right under a field: a list of suggestions as many scripts draw it. */
  function hangingUnder(field) {
    const at = field.getBoundingClientRect();
    const floats = (element) => ["absolute", "fixed"].includes(getComputedStyle(element).position);
    return [...deepElements(document.body)].find((element) => {
      if (isComposedAncestor(element, field) || !isVisible(element) || !floats(element)) return false;
      const rect = element.getBoundingClientRect();
      if (rect.top < at.bottom - 4 || rect.top > at.bottom + MAX_LIST_GAP || rect.left >= at.right || rect.right <= at.left) return false;
      return choicesIn(element).length > 0;
    }) ?? null;
  }

  /**
   * The list of choices that is open on the page now, or null: a listbox on screen, what the field with focus names
   * as its list, or what hangs right under that field. `field` takes the arrow keys: the element with focus when it is the
   * field or stands in the list, else the field that names the list, else the list itself.
   */
  function openChoiceList() {
    const active = deepActiveElement();
    const inField = active && active !== document.body && active.matches(TEXT_FIELD);
    const boxes = deepQueryAll("[role=listbox]").filter((list) => list.localName !== "select" && isVisible(list) && choicesIn(list).length > 0);
    const named = active && active !== document.body ? namedBy(active).filter((list) => !list.matches("dialog,[role=dialog]")) : [];
    // A list that holds focus, or that the element with focus names, goes before any other on the page.
    const list = boxes.find((entry) => active && isComposedAncestor(entry, active)) ?? (inField || active?.getAttribute("aria-haspopup") === "listbox" ? named.find((entry) => choicesIn(entry).length > 0) : null) ?? boxes[0] ?? (inField ? hangingUnder(active) : null);
    if (!list) return null;
    const owner = deepQueryAll("[aria-controls],[aria-owns]").find((element) => isVisible(element) && namedBy(element).includes(list)) ?? null;
    const field = active && active !== document.body && (isComposedAncestor(list, active) || active === owner || (inField && !owner)) ? active : (owner ?? list);
    choiceList = { list, field, before: null };
    return { list: path(list), role: list.getAttribute("role"), name: groupName(list).slice(0, 80) || null, field: field === list ? null : { ...describe(field), name: (groupName(field) || oneLine(field.labels?.[0]?.textContent) || ownName(field)).slice(0, 80) }, choices: choicesIn(list).length, focused: active === field, fieldRef: register(field) };
  }

  /** How a choice looks and what it says about itself, as text to compare. */
  function choiceLook(element) {
    const own = (part) => {
      const style = getComputedStyle(part);
      return [style.backgroundColor, style.color, style.outlineStyle === "none" ? "" : `${style.outlineStyle} ${style.outlineColor} ${style.outlineWidth}`, style.boxShadow, style.borderColor, style.fontWeight, style.textDecorationLine].join("|");
    };
    return [element.className?.baseVal ?? element.className ?? "", own(element), ...[...element.children].slice(0, 3).map(own)].join(" / ");
  }

  /** Remember how the choices of the open list look, before an arrow key. Returns how many there are; 0 when the list is gone. */
  function markChoices() {
    if (!choiceList?.list.isConnected || !isVisible(choiceList.list)) return 0;
    const choices = choicesIn(choiceList.list);
    choiceList.before = choices.map((element) => ({ element, look: choiceLook(element), selected: element.getAttribute("aria-selected") }));
    return choices.length;
  }

  /**
   * The choice the arrow key went to since `markChoices`, and how that shows: focus stands in it, the field points to it
   * (`aria-activedescendant`), its `aria-selected` became true, or it alone came to look different from the other choices.
   * `open` is false when the list went away; `choice` is null when no choice can be told apart.
   */
  function chosenChoice() {
    if (!choiceList) return { open: false, choice: null, how: null };
    const { field, before } = choiceList;
    // A script that draws the list anew puts another element in the same place.
    const list = choiceList.list.isConnected ? choiceList.list : (openChoiceList(), choiceList?.list);
    if (!list?.isConnected || !isVisible(list)) return { open: false, choice: null, how: null };
    const choices = choicesIn(list);
    const said = (element, how) => ({ open: true, choice: { ...describe(element), position: choices.indexOf(element) + 1 }, how });
    const active = deepActiveElement();
    const focused = active ? choices.find((element) => isComposedAncestor(element, active)) : undefined;
    if (focused) return said(focused, "focus");
    for (const holder of [active, field, list]) {
      const id = holder?.getAttribute?.("aria-activedescendant");
      const pointed = id ? (holder.getRootNode().getElementById?.(id) ?? document.getElementById(id)) : null;
      const choice = pointed ? choices.find((element) => isComposedAncestor(element, pointed) || isComposedAncestor(pointed, element)) : undefined;
      if (choice) return said(choice, "aria-activedescendant");
    }
    const was = (element, index) => before?.find((entry) => entry.element === element) ?? (before?.length === choices.length ? before[index] : undefined);
    const selected = choices.filter((element, index) => element.getAttribute("aria-selected") === "true" && was(element, index)?.selected !== "true");
    if (selected.length === 1) return said(selected[0], "aria-selected");
    const looks = choices.map(choiceLook);
    const changed = choices.filter((element, index) => {
      const known = was(element, index);
      return known !== undefined && known.look !== looks[index] && (choices.length === 1 || looks.filter((look) => look === looks[index]).length === 1);
    });
    return changed.length === 1 ? said(changed[0], "uiterlijk") : { open: true, choice: null, how: null };
  }

  const OPERABLE =
    'button,input:not([type=hidden]),select,textarea,summary,audio[controls],video[controls],[contenteditable=""],[contenteditable=true],' +
    "[role=button],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=combobox],[role=listbox],[role=textbox],[role=searchbox],[role=slider],[role=spinbutton],[aria-expanded],[aria-haspopup]";
  const OPERABLE_FORM = "form,[role=form],[role=search],search,nldd-form";

  /** What kind of thing a visitor operates here; the names are those of the check that lays them next to the site model. */
  function operableKind(element) {
    const role = element.getAttribute("role");
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    const tag = element.localName;
    if (tag === "audio" || tag === "video") return "player";
    if (role === "tab") return "tabs";
    if (type === "range" || role === "slider") return "slider";
    if (tag === "select" || role === "combobox" || role === "listbox") return "select";
    if (type === "search" || role === "searchbox") return "search";
    if (type === "checkbox" || type === "radio" || role === "checkbox" || role === "radio" || role === "switch") return "choice";
    if (tag === "textarea" || role === "textbox" || role === "spinbutton" || element.isContentEditable || (tag === "input" && !["button", "submit", "reset", "image"].includes(type))) return "field";
    if (tag === "summary" || element.hasAttribute("aria-expanded") || element.hasAttribute("aria-haspopup")) return "disclosure";
    return "button";
  }

  /** Roles a Tab stop can have and still be a thing that shows something, such as the "i" of an explanation: no role, a picture, a term. */
  const REVEAL_ROLES = new Set(["img", "image", "none", "presentation", "generic", "note", "term", "definition", "figure"]);
  /**
   * Elements without a role of their own that can be such a thing. Every other element has a role by
   * itself: a table, a list, a section, a dialog or a block of code with a Tab stop is a container to scroll or read.
   */
  const REVEAL_TAGS = new Set(["span", "div", "i", "b", "em", "strong", "small", "abbr", "dfn", "sup", "sub", "mark", "u", "img", "svg", "figure"]);
  /** Longer visible text than this is a block of content with a Tab stop, not a small thing to point at. */
  const MAX_REVEAL_TEXT = 80;
  /** How many elements around a Tab stop are looked at for what focus shows. */
  const MAX_REVEAL_AROUND = 400;
  const SHOWN = { visibilityProperty: true, opacityProperty: true };
  /** Elements whose text is never shown on the page, whatever has focus: the title of an icon, a script. */
  const NEVER_SHOWN = "script,style,template,noscript,title,desc,metadata";
  /** Whether an element holds text that a page can show. */
  const showableText = (element) => !element.matches(NEVER_SHOWN) && !element.closest?.("svg title,svg desc") && element.textContent.trim() !== "";

  /** The role a Tab stop has: the first word of its own role, or else what its element is. "" for an element without a role of its own. */
  function revealRole(element) {
    const own = (element.getAttribute("role") ?? "").trim().toLowerCase().split(/\s+/)[0];
    if (own) return own;
    return REVEAL_TAGS.has(element.localName) ? "" : element.localName;
  }

  /** The elements under a root, at most `limit`, in tree order and into open shadow roots. */
  function boundedElements(root, limit) {
    const found = [];
    for (const element of deepElements(root)) {
      if (found.length >= limit) break;
      found.push(element);
    }
    return found;
  }

  /** Put focus back on what had it, or nowhere when that is gone or does not take it back. */
  function restoreFocus(before) {
    if (before && before !== document.body && before.isConnected && typeof before.focus === "function") before.focus({ preventScroll: true });
    const now = deepActiveElement();
    const wanted = before && before.isConnected ? before : document.body;
    if (now && now !== wanted && now !== document.body && typeof now.blur === "function") now.blur();
  }

  /**
   * What a Tab stop that presents itself as no control shows when it gets focus: an explanation
   * behind an "i", the meaning of a term, a menu beside a word in the top bar. Only text that was
   * not shown before the focus and is shown with it counts, inside it, referred to by it, or around
   * it; text that is hidden for good, or only for a screen reader, does not. Empty when nothing
   * appears. Focus then goes back to `before`. A tooltip that fades in over a transition is not
   * shown yet at that moment and is missed: a miss here costs a gate return at worst, a false count
   * costs work on every run.
   */
  function revealedBy(element, before) {
    const root = element.getRootNode();
    const referred = ["aria-describedby", "aria-details", "aria-controls"]
      .flatMap((name) => (element.getAttribute(name) ?? "").split(/\s+/).filter(Boolean))
      .map((id) => root.getElementById?.(id) ?? document.getElementById(id))
      .filter(Boolean);
    const around = composedParent(composedParent(element) ?? element) ?? element;
    const candidates = [...new Set([...boundedElements(element, MAX_REVEAL_AROUND), ...referred.flatMap((target) => boundedElements(target, MAX_REVEAL_AROUND)), ...boundedElements(around, MAX_REVEAL_AROUND)])];
    const hidden = candidates.filter((candidate) => !isComposedAncestor(candidate, element) && showableText(candidate) && !candidate.checkVisibility(SHOWN));
    if (hidden.length === 0) return "";
    element.focus({ preventScroll: true });
    const shown = hidden.filter((candidate) => candidate.checkVisibility(SHOWN));
    restoreFocus(before);
    return shown
      .filter((candidate) => !shown.includes(composedParent(candidate)))
      .map((candidate) => candidate.textContent)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
  }

  /**
   * Tab stops that are no control by element or role but show text when they get focus, with that
   * text. Only visible ones, without a shown control in them, and outside a control. This gives each
   * of them focus for a moment, so only a count that may touch the page asks for it: check-site, not the sweep.
   */
  function revealingTabStops() {
    const found = new Map();
    const before = deepActiveElement();
    for (const element of deepQueryAll("[tabindex]")) {
      if (element.tabIndex < 0 || element.matches(OPERABLE) || element.matches(CONTROL)) continue;
      const role = revealRole(element);
      if (role !== "" && !REVEAL_ROLES.has(role)) continue;
      if (!isVisible(element) || text(element, MAX_REVEAL_TEXT + 1).length > MAX_REVEAL_TEXT) continue;
      const parent = composedParent(element);
      if (parent && closestComposed(parent, OPERABLE)) continue;
      if ([...deepElements(element)].some((inner) => inner !== element && inner.matches(CONTROL) && isVisible(inner))) continue;
      const shows = revealedBy(element, before);
      if (shows) found.set(element, shows);
    }
    restoreFocus(before);
    return found;
  }

  /** Selector chain like path(), but without ids: the place of an element whose id differs per page load, and the one a recipe keeps as well. */
  function structuralPath(element) {
    const chain = [];
    let current = element;
    while (current) {
      const root = current.getRootNode();
      const parts = [];
      for (let node = current; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
        const siblings = node.parentNode ? [...node.parentNode.children].filter((sibling) => sibling.localName === node.localName) : [];
        parts.unshift(siblings.length > 1 ? `${node.localName}:nth-of-type(${siblings.indexOf(node) + 1})` : node.localName);
      }
      chain.unshift(parts.join(" > "));
      current = root instanceof ShadowRoot ? root.host : null;
    }
    return chain;
  }

  /**
   * Everything a visitor can operate on the page as it is now, apart from plain links, in
   * groups a person would name as one thing: a form with its fields, a row of tabs, a player
   * with its buttons, and controls of the same kind at the same kind of place (the questions
   * of an accordion, the buttons of a list of cards). Only reads. With `focusProbe`, also a Tab stop
   * that is no control but shows text on focus (see `revealingTabStops`): each gets focus for a
   * moment, which then goes back. The sweep leaves it off, so nothing it measures after is touched.
   */
  function operables(options = {}) {
    const groups = new Map();
    const elements = deepQueryAll(OPERABLE).filter((element) => {
      if (element.matches("a[href],[role=link]") && !element.matches("[aria-expanded],[aria-haspopup]")) return false;
      return shownAs(element) !== null && member(element, "disabled") !== true && element.getAttribute("aria-disabled") !== "true";
    });
    // A Tab stop that presents itself as nothing but shows an explanation or a menu: a visitor operates it too.
    const revealing = options.focusProbe === true ? revealingTabStops() : new Map();
    elements.push(...revealing.keys());
    const nameOf = (element) => {
      const labels = member(element, "labels") ? [...member(element, "labels")].map((label) => text(label, 60)).join(" ") : "";
      return (element.getAttribute("aria-label") || labels || text(element, 60) || element.getAttribute("placeholder") || element.getAttribute("title") || element.getAttribute("value") || element.getAttribute("name") || "").replace(/\s+/g, " ").trim().slice(0, 60);
    };
    // The block a control shares with an audio or video element: its nearest ancestors, short of a region of the page.
    const mediaNear = (element) => {
      let block = composedParent(element);
      for (let depth = 0; block && depth < 3 && !block.matches("main,body,[role=main],header,footer,nav,form,article,section"); depth++, block = composedParent(block)) {
        // A wrapper around the page holds a player too, but is no player.
        if (block.querySelector("main,[role=main],header,footer,nav")) return null;
        const media = block.querySelector("audio,video");
        if (media) return media;
      }
      return null;
    };
    const kindOf = (element) => (revealing.has(element) ? "reveal" : operableKind(element));
    for (const element of elements) {
      let kind = kindOf(element);
      const form = closestComposed(element, OPERABLE_FORM);
      const media = kind === "player" ? element : form ? null : mediaNear(element);
      let key;
      let container = element;
      if (form) {
        kind = "form";
        container = form;
        key = `form ${path(form).join(" >>> ")}`;
      } else if (media) {
        kind = "player";
        container = media;
        key = `player ${path(media).join(" >>> ")}`;
      } else if (kind === "tabs" && closestComposed(element, "[role=tablist]")) {
        container = closestComposed(element, "[role=tablist]");
        key = `tabs ${path(container).join(" >>> ")}`;
      } else {
        // The same kind of control at the same kind of place: the chain of element names up to the document.
        key = `${kind} ${structuralPath(element).join(" >>> ").replace(/:nth-of-type\(\d+\)/g, "")}`;
      }
      const group = groups.get(key) ?? { key, kind, path: path(container).join(" >>> "), region: region(container), inMain: closestComposed(element, "main,[role=main]") !== null, text: "", members: [], names: [] };
      // A form with a search field in it, or in a search region, is a search form.
      if (form && (kindOf(element) === "search" || closestComposed(form, "[role=search],search"))) group.kind = "search";
      // A click on a label operates its control: the way to use a radio button or checkbox that is visually hidden.
      const labels = member(element, "labels") ? [...member(element, "labels")].map((label) => ({ path: path(label).join(" >>> "), structural: structuralPath(label).join(" >>> ") })) : [];
      const name = nameOf(element);
      group.members.push({ path: path(element).join(" >>> "), structural: structuralPath(element).join(" >>> "), kind: kindOf(element), name, ...(labels.length > 0 ? { labels } : {}), ...(revealing.has(element) ? { shows: revealing.get(element) } : {}) });
      if (name && !group.names.includes(name)) group.names.push(name);
      groups.set(key, group);
    }
    return [...groups.values()].map(({ names, ...group }) => ({ ...group, text: names.slice(0, 5).join(", ").slice(0, 160) })).concat(carousels());
  }

  const CAROUSEL_CLASS = /(?:^|[\s_-])(?:swiper|slick|splide|glide|flickity|carousel|carrousel|galerij)(?:$|[\s_-])/i;
  const SLIDE_TAGS = ["img", "picture", "figure", "li", "article"];
  /** A word for one picture or block of a series. A step of a form or a score is no slide. */
  const SLIDE_WORD = "(?:foto|slide|dia|beeld|afbeelding|plaatje|photo|image|picture)(?:'s|’s|s|en)?\\b:?";
  const SLIDE_NUMBERS = "(\\d{1,2})\\s*(?:van|of|\\/)\\s*(\\d{1,2})";
  /** "Foto 1 van 3", "slide 2 / 5", "afbeelding 1 of 4", "1 van 3 foto's": the numbers only next to a slide word. */
  const SLIDE_COUNTER = [new RegExp(`(?:^|\\s)${SLIDE_WORD}\\s{0,3}${SLIDE_NUMBERS}(?!\\d)`, "i"), new RegExp(`(?:^|\\s)${SLIDE_NUMBERS}\\s{0,3}${SLIDE_WORD}`, "i")];
  /** A slide smaller than this is an icon or a dot, not a picture or block of a series. */
  const MIN_SLIDE = { width: 40, height: 20 };

  /**
   * Carousels: one picture or block at a time out of several, changed by swiping, a button or
   * by itself. One that is only swiped has no control with a role or a Tab stop, so it is
   * counted by what it is: an element that hears a press or a click, or has the class of a
   * carousel, with at least two alike slides of which one is in view and one of the same size
   * hidden or outside its box, or with a counter such as "Foto 1 van 3". A control or a form is
   * none: it is counted as what it is. Of carousels inside each other the innermost counts. Each is
   * one group, the element itself its member.
   */
  function carousels() {
    const hears = (element) => {
      try {
        return ownWorld ? ask("down", element) || ask("click", element) : downTargets.has(element) || clickTargets.has(element);
      } catch {
        return false;
      }
    };
    const outside = (rect, box) => rect.right <= box.left || rect.left >= box.right || rect.bottom <= box.top || rect.top >= box.bottom;
    // The size of a slide: as drawn, or for a picture that is not drawn the size its attributes give it.
    const sizeOf = (child) => {
      const rect = child.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return { width: rect.width, height: rect.height, rect };
      const picture = child.localName === "img" ? child : child.querySelector?.("img");
      const width = Number(picture?.getAttribute("width")) || 0;
      const height = Number(picture?.getAttribute("height")) || 0;
      return { width, height, rect: null };
    };
    const comparable = (a, b) => a.width >= b.width / 2 && a.width <= b.width * 2 && a.height >= b.height / 2 && a.height <= b.height * 2;
    // Alike children: the same element and class, pictures, figures, list items or slides; on the element or up to two levels in (a track in a wrapper).
    // One has to be in view and another of about its size waiting: hidden, or beside it outside the box of the carousel or the track.
    const slides = (element) => {
      const box = element.getBoundingClientRect();
      const levels = [element, ...element.children, ...[...element.children].flatMap((child) => [...child.children])].slice(0, 60);
      for (const holder of levels) {
        const alike = new Map();
        for (const child of holder.children) {
          if (!SLIDE_TAGS.includes(child.localName) && !/slide/i.test(child.getAttribute("class") ?? "")) continue;
          // A decorative picture, such as an icon that swaps with another, is no slide.
          if (child.localName === "img" && child.getAttribute("aria-hidden") === "true") continue;
          const key = `${child.localName}.${child.getAttribute("class") ?? ""}`;
          alike.set(key, [...(alike.get(key) ?? []), child]);
        }
        const track = holder.getBoundingClientRect();
        for (const children of alike.values()) {
          if (children.length < 2) continue;
          const sized = children.map((child) => ({ child, ...sizeOf(child) })).filter((entry) => entry.width >= MIN_SLIDE.width && entry.height >= MIN_SLIDE.height);
          const waiting = (entry) => entry.child.hidden || entry.child.getAttribute("aria-hidden") === "true" || !entry.child.checkVisibility() || entry.rect === null || outside(entry.rect, box) || outside(entry.rect, track);
          const inView = sized.filter((entry) => !waiting(entry));
          const away = sized.filter(waiting);
          if (inView.length > 0 && away.some((entry) => inView.some((shown) => comparable(entry, shown)))) return { count: children.length };
        }
      }
      return null;
    };
    const counter = (element) => {
      for (const inner of element.querySelectorAll("*")) {
        if (inner.children.length > 0 || squash(inner.textContent ?? "") === "") continue;
        // The counter in one text, or split over the elements of a short line: "<span>Foto</span> <span>1 van 3</span>".
        for (const holder of [inner, inner.parentElement]) {
          const own = squash(holder?.textContent ?? "");
          if (!holder || own.length > 40) continue;
          for (const pattern of SLIDE_COUNTER) {
            const match = pattern.exec(own);
            if (match && Number(match[1]) >= 1 && Number(match[1]) <= Number(match[2]) && Number(match[2]) >= 2) return own;
          }
        }
      }
      return null;
    };
    const candidates = [];
    for (const element of deepElements(document.body)) {
      if (!CAROUSEL_CLASS.test(element.getAttribute("class") ?? "") && !hears(element)) continue;
      // A control or a form is counted as what it is: a button with two icons or a form of steps is no carousel.
      if (element.matches(`${OPERABLE},${OPERABLE_FORM}`) || closestComposed(element, OPERABLE_FORM)) continue;
      if (element.matches("main,header,footer,nav,[role=main]") || element.querySelector("main,header,footer,nav,[role=main]") || !isVisible(element)) continue;
      const series = slides(element);
      const shown = counter(element);
      if (series === null && shown === null) continue;
      candidates.push({ element, series, shown });
    }
    // Inside each other the innermost counts: an element around a carousel, such as a section that hears a click or the wrapper of a track, only holds it.
    // A counter alone inside a series of slides is a part of that carousel, not one of its own: the footer with "Foto 1 van 3" of a gallery.
    const found = candidates.filter((candidate) => {
      if (candidates.some((inner) => inner !== candidate && isComposedAncestor(candidate.element, inner.element) && (inner.series !== null || candidate.series === null))) return false;
      return candidate.series !== null || !candidates.some((outer) => outer !== candidate && outer.series !== null && isComposedAncestor(outer.element, candidate.element));
    });
    return found.map(({ element, series, shown }) => {
      const name = (element.getAttribute("aria-label") || shown || `${series.count} beelden`).slice(0, 60);
      const at = path(element).join(" >>> ");
      return { key: `carousel ${at}`, kind: "carousel", path: at, region: region(element), inMain: closestComposed(element, "main,[role=main]") !== null, text: name, members: [{ path: at, structural: structuralPath(element).join(" >>> "), kind: "carousel", name }] };
    });
  }

  /** Checkboxes, radio buttons, switches and select lists: controls whose value a user changes in place. */
  function settingControls() {
    return deepQueryAll('input[type=checkbox],input[type=radio],select,[role=checkbox],[role=switch],[role=radio]')
      .filter((element) => shownAs(element) !== null && !member(element, "disabled"))
      .map((element) => ({ ...describe(element), type: element.getAttribute("type"), options: element.localName === "select" ? element.options.length : null }));
  }

  /** Attributes that point at content shown on hover or focus: a control with one of these is never one of many. */
  const SHOWS_MORE = ["title", "aria-describedby", "aria-details", "aria-haspopup", "popovertarget", "data-tooltip", "data-tip", "data-title"];

  /** A short hash of a text, to compare code and style declarations without keeping them. */
  function shortHash(value) {
    let hash = 5381;
    const length = Math.min(value.length, 4000);
    for (let index = 0; index < length; index++) hash = ((hash << 5) + hash + value.charCodeAt(index)) | 0;
    return `${(hash >>> 0).toString(36)}.${value.length}`;
  }

  /** The pseudo-classes of a pointer that rests on an element, of focus and of a press. */
  const INTERACTION_STATE = /:(?:hover|focus-visible|focus-within|focus|active)(?![\w-])/g;

  /** A selector list split at its top-level commas: the commas inside :is() or :not() stay. */
  function selectorParts(selector) {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < selector.length; index++) {
      const char = selector[index];
      if (char === "(" || char === "[") depth++;
      else if (char === ")" || char === "]") depth--;
      else if (char === "," && depth === 0) {
        parts.push(selector.slice(start, index).trim());
        start = index + 1;
      }
    }
    parts.push(selector.slice(start).trim());
    return parts.filter(Boolean);
  }

  /**
   * For one selector with an interaction state in it: the element that has to be pointed at, focused
   * or pressed for the rule to apply, as a selector without that state, and which states. For
   * `.card:hover .title` that is `.card`: pointing at a link inside the card applies the rule.
   */
  function stateHolder(part) {
    INTERACTION_STATE.lastIndex = 0;
    const first = INTERACTION_STATE.exec(part);
    if (!first) return null;
    let end = first.index + first[0].length;
    let depth = 0;
    for (; end < part.length; end++) {
      const char = part[end];
      if (char === "(" || char === "[") depth++;
      else if (char === ")" || char === "]") depth--;
      else if (depth === 0 && /[\s>+~]/.test(char)) break;
    }
    const holder = part.slice(0, end).replace(INTERACTION_STATE, "").replace(/::?(?:before|after|marker|placeholder|selection|first-line|first-letter)\b/g, "").trim();
    const selector = holder === "" || /[\s>+~]$/.test(holder) ? `${holder}*` : holder;
    try {
      document.createDocumentFragment().querySelector(selector);
    } catch {
      return null;
    }
    return { selector, states: [...new Set(part.match(INTERACTION_STATE))].sort().join("") };
  }

  /**
   * What the style sheets change when an element is pointed at, focused or pressed. Per element
   * the declarations of every rule with :hover, :focus, :focus-visible, :focus-within or :active
   * that would apply, by their content: two elements that change in the same way under the pointer
   * and with focus have the same answer, whatever their classes. `opaque` is set when a style sheet
   * could not be read (one of another origin): then what changes is not known from the rules.
   */
  function interactionStyles() {
    const byHolder = new Map();
    let opaque = false;
    const roots = new Set([document]);
    for (const element of deepElements()) if (element.shadowRoot) roots.add(element.shadowRoot);
    for (const root of roots) {
      const sheets = [...(root.styleSheets ?? []), ...(root.adoptedStyleSheets ?? [])];
      const add = (rule, selector) => {
        for (const part of selectorParts(selector)) {
          const holder = stateHolder(part);
          if (!holder) continue;
          const declared = `${holder.states}{${shortHash(rule.style.cssText)}}`;
          let holders;
          try {
            holders = root.querySelectorAll(holder.selector);
          } catch {
            continue;
          }
          for (const node of holders) {
            const known = byHolder.get(node) ?? new Set();
            known.add(declared);
            byHolder.set(node, known);
          }
        }
      };
      const walk = (rules, parent) => {
        for (const rule of rules) {
          if (rule instanceof CSSMediaRule && !matchMedia(rule.media.mediaText).matches) continue;
          if (rule instanceof CSSStyleRule) {
            // A nested rule stands for its parent at the & or, without one, inside it.
            const selector = parent === null ? rule.selectorText : rule.selectorText.includes("&") ? rule.selectorText.replaceAll("&", `:is(${parent})`) : `:is(${parent}) ${rule.selectorText}`;
            add(rule, selector);
            if (rule.cssRules?.length) walk(rule.cssRules, selector);
          } else if (rule.cssRules) walk(rule.cssRules, parent);
        }
      };
      for (const sheet of sheets) {
        if (sheet.disabled || (sheet.media?.mediaText && !matchMedia(sheet.media.mediaText).matches)) continue;
        let rules;
        try {
          rules = sheet.cssRules;
        } catch {
          opaque = true;
          continue;
        }
        walk(rules, null);
      }
    }
    return {
      opaque,
      /** The rules that apply when this element is pointed at, focused or pressed: those on it and on what holds it. */
      of(element) {
        const found = new Set();
        for (let node = element; node; node = composedParent(node)) for (const declared of byHolder.get(node) ?? []) found.add(declared);
        return [...found].sort().join(" ");
      },
    };
  }

  /** The code of the listeners of a set of event types on an element and on what holds it, short of the page itself; with `labels` also on its labels. */
  function listenerSignature(element, types, labels = false) {
    if (ownWorld) return ask("signature", element, { types, labels });
    const parts = [];
    const handlers = types.map((type) => `on${type}`);
    const of = (node, as) => {
      const own = [...(listenerCode.get(node) ?? [])].filter((entry) => types.includes(entry.slice(0, entry.indexOf(":"))));
      // A handler set as an attribute or a property: onfocus="..." or element.onmousedown = ...
      for (const name of handlers) if (typeof node[name] === "function") own.push(`${name}:${codeOf(node[name])}`);
      if (own.length > 0) parts.push(`${as}:${own.sort().join(",")}`);
    };
    for (let node = element; node && node !== document.body && node !== document.documentElement; node = composedParent(node)) of(node, node === element ? "self" : node.localName);
    if (labels) for (const label of element.labels ?? []) of(label, "label");
    return parts.join(";");
  }

  /** What is known before the press about what pressing an element does: the code of the listeners for a press that reach it. */
  function downSignature(element) {
    return listenerSignature(element, DOWN_EVENT_TYPES, true);
  }

  /** The element that holds a control as one part of the page: a list, a form, a table, a card, a component of its own. */
  const COMPONENT = "form,fieldset,dialog,details,table,ul,ol,dl,menu,figure,article,blockquote,p,label,[role=dialog],[role=menu],[role=menubar],[role=tablist],[role=toolbar],[role=grid],[role=listbox],[role=tree],[role=radiogroup]";

  function componentOf(element) {
    for (let node = composedParent(element); node && node !== document.body; node = composedParent(node)) {
      if (node.localName.includes("-") || node.matches(COMPONENT)) return `${node.localName}${node.getAttribute("role") ? `[${node.getAttribute("role")}]` : ""}`;
    }
    return "";
  }

  /** A class that names one element and not a look: a number in it, or a name a build tool made up. */
  const idLikeClass = (name) => /\d/.test(name) || /^(?:css|sc|jsx|svelte|astro|emotion)-/.test(name) || name.startsWith("_");

  /**
   * The size of a target within a margin. The height in three bands: below 24 pixels (the size that
   * matters for a target, WCAG 2.5.8), from 24 to 44 pixels, and 44 or more (WCAG 2.5.5). The width
   * only as narrower than 24 pixels or not: above that it follows the length of the text, not the look.
   */
  function sizeBand(rect) {
    const band = (value) => (value < 24 ? "s" : value < 44 ? "m" : "l");
    return `${rect.width < 24 ? "s" : "-"}${band(rect.height)}`;
  }

  /**
   * What makes two controls the same kind for the probes that point at them and press them: they
   * look and behave alike (WCAG-EM 2.0, 4.1). The element and its role, the region of the page and
   * the component it stands in, the size of the target within a margin, how it looks at rest, what
   * the style sheets change when it is pointed at, focused or pressed, and the code of its listeners
   * for pointing and focus. Classes, ids, data attributes and names a build tool made up do not
   * count: two links that differ only in those look and behave the same. When a style sheet cannot
   * be read, the classes that are no identifier count instead of the rules. A control with only a
   * pictogram, or with an attribute that announces more content, is a kind of its own.
   */
  function hoverKind(element, styles) {
    const shown = shownAs(element) ?? element;
    const style = getComputedStyle(shown);
    const root = element.getRootNode();
    const host = root instanceof ShadowRoot ? root.host.localName : "";
    const visibleText = text(element, 40);
    const iconOnly = visibleText === "" && element.localName !== "input" && element.localName !== "select" && element.localName !== "textarea";
    const showsMore = SHOWS_MORE.filter((name) => element.hasAttribute(name));
    const atRest = [style.color, style.backgroundColor, style.backgroundImage === "none" ? "" : "image", style.textDecorationLine, style.cursor, style.fontSize, style.fontWeight, `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`].join(" ");
    const changes = styles.opaque ? `${styles.of(element)} ${[...element.classList].filter((name) => !idLikeClass(name)).sort().join(".")}` : styles.of(element);
    const editable = ["contenteditable", "draggable"].filter((name) => element.hasAttribute(name)).join(",");
    // A link in running text that wraps is as high as one line, not as the two together.
    const lines = style.display === "inline" ? shown.getClientRects() : [];
    const size = sizeBand(lines.length > 0 ? lines[0] : shown.getBoundingClientRect());
    const look = [element.localName, element.getAttribute("role") ?? element.getAttribute("type") ?? "", region(element) ?? "-", host, componentOf(element), size, atRest, shortHash(changes), listenerSignature(element, HOVER_FOCUS_TYPES), editable].join("|");
    // The name of a control of its own kind is part of the kind: each one is pointed at.
    const own = iconOnly || showsMore.length > 0 ? `|${element.getAttribute("aria-label") ?? element.getAttribute("title") ?? visibleText}|${path(element).join(" ")}` : "";
    return { kind: look + own, look, iconOnly, showsMore, title: element.getAttribute("title"), describedBy: element.getAttribute("aria-describedby") };
  }

  /** Every control a pointer or focus can reach, with its kind; with `kinds: false` without, for who only looks one up. */
  function hoverTargets({ kinds = true } = {}) {
    const found = deepQueryAll(INTERACTIVE).filter((element) => shownAs(element) !== null && !member(element, "disabled"));
    if (!kinds) return found.map(describe);
    const styles = interactionStyles();
    return found.map((element) => ({ ...describe(element), ...hoverKind(element, styles) }));
  }

  /** How much higher than a field the box around it may be to be its boundary: room for padding and a border, not for a label above it. */
  const ENCLOSURE_ROOM = 32;

  /**
   * The elements around a field that can draw its boundary, from the inside out: a search field without a
   * border in a box with one. Such a box belongs to this field alone, apart from a few buttons, closes
   * around it and is filled by it for at least half of its width: a bar across the page is no boundary of a field in it.
   */
  function enclosuresOf(element) {
    if (!element.matches(ENTRY) || !isVisible(element)) return [];
    const found = [];
    const own = element.getBoundingClientRect();
    const ground = focusGround(element);
    for (let current = element; current !== ground; ) {
      current = composedParent(current);
      const rect = current.getBoundingClientRect();
      if (rect.height > own.height + ENCLOSURE_ROOM || rect.width > own.width * 2) break;
      if (!isVisible(current) || rect.left > own.left || rect.right < own.right || rect.top > own.top || rect.bottom < own.bottom) continue;
      const style = getComputedStyle(current);
      const bordered = ["Top", "Right", "Bottom", "Left"].every((side) => style[`border${side}Style`] !== "none" && Number.parseFloat(style[`border${side}Width`]) > 0 && toRgba(style[`border${side}Color`])[3] > 0);
      if (bordered || toRgba(style.backgroundColor)[3] > 0) found.push({ box: box(current), path: path(current) });
    }
    return found;
  }

  /** The controls whose boundary is measured for contrast (WCAG 1.4.11), each with the box of what draws it. */
  function boundaryTargets() {
    return deepQueryAll(INTERACTIVE)
      .filter((element) => shownAs(element) !== null && !member(element, "disabled"))
      .map((element) => {
        const drawn = drawnBy(element) ?? shownAs(element);
        if (drawn !== element) return { ...describe(element), box: box(drawn), drawnBy: path(drawn), ...(element.matches("input[type=range]") ? { customSlider: true } : {}) };
        // A slider the browser draws is recognised by its thumb, which a line across its box does not find (#804). Clipped away, the page draws it.
        if (element.matches("input[type=range]")) return visuallyHidden(element) ? { ...describe(element), customSlider: true } : { ...describe(element), slider: true };
        // A slider the page draws: its box can hold the track as well as the thumb, so the thumb is looked for (#806).
        if (element.matches("[role=slider]")) return { ...describe(element), customSlider: true };
        const enclosures = enclosuresOf(element);
        return { ...describe(element), ...(enclosures.length > 0 ? { enclosures } : {}) };
      });
  }

  const MAX_SLIDER_PARTS = 300;
  const SLIDER_LEVELS = 2;

  /**
   * What a slider the page draws is made of, and where each part stands now: what draws it and
   * every element in it, with their ::before and ::after. Laid next to the same list after one step
   * of the value, it says which part moves with the value (#806). Positions in the window. Read only.
   */
  function sliderParts(chain) {
    const element = resolve(chain);
    if (!element) return null;
    // A range input clipped away stands somewhere inside what the page draws: a few levels around it are looked through.
    let widget = drawnBy(element) ?? element;
    if (widget === element && element.matches("input[type=range]")) for (let level = 0; level < SLIDER_LEVELS && composedParent(widget) && composedParent(widget) !== document.body; level++) widget = composedParent(widget);
    const parts = [];
    const visit = (node, ancestors) => {
      if (parts.length >= MAX_SLIDER_PARTS) return;
      const rect = node.getBoundingClientRect();
      const where = path(node).join(" >>> ");
      const pseudos = [];
      for (const pseudo of ["::before", "::after"]) {
        const style = getComputedStyle(node, pseudo);
        if (style.content === "none" || style.content === "normal" || style.display === "none") continue;
        pseudos.push({
          pseudo,
          place: [style.left, style.top, style.right, style.bottom, style.transform, style.translate, style.marginLeft, style.marginTop].join(" "),
          size: `${style.width} ${style.height}`,
          // Generated text, such as a value shown next to the thumb, is no thumb.
          text: style.content !== '""' && !style.content.startsWith("url("),
        });
      }
      parts.push({ path: path(node), where, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, ancestors, text: isVisible(node) && text(node, 20) !== "", pseudos });
      for (const child of [...node.children, ...(node.shadowRoot ? node.shadowRoot.children : [])]) visit(child, [...ancestors, where]);
    };
    visit(widget, []);
    const value = element.getAttribute("aria-valuenow") ?? (element.localName === "input" ? element.value : null);
    // How far the window and everything around the slider is scrolled: an arrow key a slider does not take scrolls the page, and then everything moves.
    const scrolled = [window.scrollX, window.scrollY];
    for (let node = composedParent(widget); node && node !== document.documentElement; node = composedParent(node)) scrolled.push(node.scrollLeft, node.scrollTop);
    // When the control itself is what is looked through, it can be the thumb; else the whole of what was looked through moving says nothing.
    return { value, scrolled: scrolled.join(" "), widget: path(widget), selfMayMove: widget === element, native: element.matches("input[type=range]") && !visuallyHidden(element) && drawnBy(element) === null, slider: element.matches("input[type=range],[role=slider]"), parts };
  }

  const HINTED = "abbr,dfn,[title],[aria-describedby],[aria-details],[data-tooltip],[data-tip],[data-title]";

  /**
   * Elements that are no control and yet announce more content for whoever points at them: an
   * abbreviation, a term with an explanation, an icon with a description. One kind per element,
   * place and look, as for a control; the hover probe points at a few of each.
   */
  function hoverHints() {
    const styles = interactionStyles();
    return deepQueryAll(HINTED)
      .filter((element) => isVisible(element) && !element.matches(INTERACTIVE) && !closestComposed(composedParent(element) ?? element, INTERACTIVE) && !["html", "body", "iframe", "svg", "img"].includes(element.localName) && !closestComposed(element, "svg"))
      .map((element) => {
        const kind = hoverKind(element, styles);
        // Not the name: an abbreviation is one of many, of which a few are pointed at.
        return { ...describe(element), kind: `geen bediening|${kind.look}`, iconOnly: false, showsMore: kind.showsMore, title: kind.title, describedBy: kind.describedBy, nonControl: true };
      });
  }

  /** Whether a press of the pointer on this element reaches a listener for it: on the element, on something around it, or on its label. */
  function hearsDown(element) {
    if (ownWorld) return ask("hearsDown", element);
    const around = (start) => {
      for (let node = start; node; node = composedParent(node)) if (downTargets.has(node)) return true;
      return false;
    };
    return around(element) || [...(element.labels ?? [])].some((label) => around(label));
  }

  const TEXT_BLOCK = "p,li,dt,dd,td,th,blockquote,figcaption,pre,label,legend,summary,caption";

  /**
   * What a visitor has on the page as it is drawn now: the headings, the images and the blocks of
   * text that are visible, by their own words. Laid next to the same list at another window size
   * it says what a size takes away. Also what is drawn a quarter turn, and whether the
   * stylesheets have rules for one orientation only.
   */
  function contentInventory() {
    const squash = (value) => (value ?? "").replace(/\s+/g, " ").trim();
    // Visible to the eye: an element that is only there for a screen reader is not what a size can take away.
    const shown = (element) => isVisible(element) && !visuallyHidden(element);
    const headings = deepQueryAll(HEADING).filter(shown).map((element) => squash(text(element, 120))).filter(Boolean);
    const images = deepQueryAll("img,svg,picture,canvas,video,[role=img]")
      .filter((element) => shown(element) && !closestComposed(composedParent(element) ?? element, "svg,picture,[role=img]"))
      .filter((element) => element.getBoundingClientRect().width >= 16 && element.getBoundingClientRect().height >= 16)
      .map((element) => `${element.localName}:${squash(element.getAttribute("alt") ?? element.getAttribute("aria-label") ?? "") || (member(element, "currentSrc") ?? element.getAttribute("src") ?? "").split("/").pop().split("?")[0] || squash(text(element, 40)) || "-"}`);
    const blocks = deepQueryAll(TEXT_BLOCK)
      .filter((element) => shown(element) && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()))
      .map((element) => squash(text(element, 80)))
      .filter(Boolean);
    const rotated = [];
    for (const element of deepElements(document.body)) {
      const transform = getComputedStyle(element).transform;
      if (!transform || transform === "none" || !isVisible(element)) continue;
      const matrix = new DOMMatrixReadOnly(transform);
      const angle = Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI);
      const rect = element.getBoundingClientRect();
      // A quarter turn of something that carries content, not of a chevron.
      if (Math.abs(Math.abs(angle) - 90) <= 5 && rect.width * rect.height >= 0.1 * innerWidth * innerHeight) rotated.push({ ...describe(element), angle });
    }
    let orientationRules = 0;
    const count = (rules) => {
      for (const rule of rules) {
        if (rule.media && /orientation/.test(rule.media.mediaText)) orientationRules++;
        if (rule.cssRules && !(rule.media && /orientation/.test(rule.media.mediaText))) count(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        count(sheet.cssRules);
      } catch {
        // A stylesheet from another origin cannot be read.
      }
    }
    return { viewport: { width: innerWidth, height: innerHeight }, headings, images, textBlocks: blocks, rotatedQuarterTurn: rotated.slice(0, 20), orientationRules };
  }

  /**
   * The size at which each visible block of text is drawn, in CSS pixels: its font size times the
   * scale a transform of the block or an ancestor gives it. Text sized to the window or to its
   * container shrinks when the window does, and a slide scaled to fit draws its text smaller.
   */
  function textSizes() {
    const shown = (element) => isVisible(element) && !visuallyHidden(element);
    return deepQueryAll(TEXT_BLOCK)
      .filter((element) => shown(element) && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const scale = element.offsetWidth > 0 ? rect.width / element.offsetWidth : 1;
        const drawn = Number.parseFloat(getComputedStyle(element).fontSize) * scale;
        return { tag: element.localName, text: text(element, 80), path: path(element), region: region(element), drawn: Math.round(drawn * 10) / 10 };
      });
  }

  let colourCanvas = null;

  /** Any CSS colour as sRGB with alpha, resolved by the browser itself (handles oklch, light-dark and the rest). */
  function toRgba(colour) {
    colourCanvas ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    colourCanvas.clearRect(0, 0, 1, 1);
    colourCanvas.fillStyle = "#000";
    colourCanvas.fillStyle = colour;
    colourCanvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = colourCanvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, Math.round((a / 255) * 100) / 100];
  }

  /**
   * Text that is there for assistive technology only: clipped to a pixel or clipped away.
   * Nobody sees it, so its contrast is not a question.
   */
  function visuallyHidden(element) {
    for (let current = element; current && current !== document.body; current = composedParent(current)) {
      const style = getComputedStyle(current);
      const rect = current.getBoundingClientRect();
      const clipsToNothing = style.overflow !== "visible" && (rect.width <= 1 || rect.height <= 1);
      if (clipsToNothing || /inset\(\s*(50|100)%/.test(style.clipPath) || style.clip === "rect(0px, 0px, 0px, 0px)" || style.clip === "rect(1px, 1px, 1px, 1px)") return true;
    }
    return false;
  }

  /** Every piece of visible text with its colour, size and exact position, for measuring contrast on a screenshot. With `root`: only the text inside that element. */
  function textRuns(root = document.body) {
    const runs = [];
    for (const element of deepElements(root)) {
      if (["script", "style", "noscript", "option"].includes(element.localName)) continue;
      const textNodes = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0);
      if (textNodes.length === 0 || !isVisible(element) || visuallyHidden(element)) continue;
      const style = getComputedStyle(element);
      let opacity = 1;
      for (let current = element; current; current = composedParent(current)) opacity *= Number(getComputedStyle(current).opacity);
      const range = document.createRange();
      for (const node of textNodes) {
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width < 4 || rect.height < 4) continue;
          runs.push({
            text: node.textContent.replace(/\s+/g, " ").trim().slice(0, 60),
            colour: toRgba(style.color),
            opacity: Math.round(opacity * 100) / 100,
            fontSizePx: Math.round(Number.parseFloat(style.fontSize) * 10) / 10,
            bold: Number(style.fontWeight) >= 700,
            box: { x: Math.round(rect.x + window.scrollX), y: Math.round(rect.y + window.scrollY), width: Math.round(rect.width), height: Math.round(rect.height) },
            disabled: closestComposed(element, ":disabled,[aria-disabled=true]") !== null,
            ariaHidden: closestComposed(element, '[aria-hidden="true"]') !== null,
            tag: element.localName,
            region: region(element),
            path: path(element),
          });
          break;
        }
      }
    }
    // Placeholder text is not a text node, but it is text a user has to be able to read.
    for (const element of deepQueryAll("input[placeholder],textarea[placeholder]")) {
      if (root !== document.body && !isComposedAncestor(root, element)) continue;
      if (!isVisible(element) || element.value || !element.getAttribute("placeholder").trim()) continue;
      const style = getComputedStyle(element, "::placeholder");
      const own = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const inset = Number.parseFloat(own.paddingLeft) || 0;
      runs.push({
        text: `(voorbeeldtekst) ${element.getAttribute("placeholder").slice(0, 45)}`,
        colour: toRgba(style.color),
        opacity: Number(style.opacity) || 1,
        fontSizePx: Math.round(Number.parseFloat(style.fontSize) * 10) / 10,
        bold: Number(style.fontWeight) >= 700,
        box: { x: Math.round(rect.x + window.scrollX + inset), y: Math.round(rect.y + window.scrollY + 2), width: Math.max(8, Math.round(rect.width - 2 * inset)), height: Math.max(8, Math.round(rect.height - 4)) },
        disabled: element.disabled === true,
        ariaHidden: false,
        tag: element.localName,
        region: region(element),
        path: path(element),
      });
    }
    return runs;
  }

  /** Everything painted at a point of the window, from the top down, also inside shadow trees. */
  function stackAt(x, y, root = document) {
    return root.elementsFromPoint(x, y).filter((element) => element.getRootNode() === root).flatMap((element) => (element.shadowRoot ? [...stackAt(x, y, element.shadowRoot), element] : [element]));
  }

  /** The widest box around an element that keeps its place in the window (`pinnedBox`) and does not hold `other`. */
  function layerWithout(element, other) {
    let layer = null;
    for (let box = pinnedBox(element); box && box !== other && !isComposedAncestor(box, other); box = pinnedBox(composedParent(box))) layer = box;
    return layer;
  }

  /** Points across a line of text or a control where `hideFloatingOver` looks what lies over it. */
  const OVER_COLUMNS = 9;
  const OVER_ROWS = 3;
  let floatingStyles = [];

  /**
   * Hides what floats over the given items (`position: fixed` or `sticky`: a chat button, a bar), so that a
   * picture shows them as they are once the user scrolls them free. What lies behind an item is its background
   * and what holds it is where it stands: both stay. `covered` holds the items whose layers are hidden now.
   * An item that needs a layer hidden in which another one stands is in `later`, for a next picture.
   * `showFloating` puts everything back.
   */
  function hideFloatingOver(items) {
    const remember = (element, properties) => {
      if (!floatingStyles.some((entry) => entry.element === element)) floatingStyles.push({ element, style: element.getAttribute("style") });
      for (const [name, value] of Object.entries(properties)) element.style.setProperty(name, value, "important");
    };
    const pinned = [...deepElements(document.body)].filter((element) => isVisible(element) && pinnedBox(element) !== null);
    const boxes = pinned.map((element) => element.getBoundingClientRect());
    const candidates = items.flatMap((item, index) => {
      const box = { left: item.box.x - window.scrollX, top: item.box.y - window.scrollY, width: item.box.width, height: item.box.height };
      const near = boxes.some((rect) => rect.left < box.left + box.width && rect.right > box.left && rect.top < box.top + box.height && rect.bottom > box.top);
      const element = near ? resolve(item.path) : null;
      return element ? [{ index, element, box }] : [];
    });
    if (candidates.length === 0) return { covered: [], later: [] };
    // What lets the pointer through is painted too, but does not show in the stack at a point.
    for (const element of new Set([...pinned, ...candidates.map((candidate) => candidate.element)])) if (getComputedStyle(element).pointerEvents === "none") remember(element, { "pointer-events": "auto" });
    const over = candidates.map(({ index, element, box }) => {
      const layers = new Set();
      for (let column = 0; column < OVER_COLUMNS; column++) {
        for (let row = 0; row < OVER_ROWS; row++) {
          const stack = stackAt(box.left + (box.width * (column + 0.5)) / OVER_COLUMNS, box.top + (box.height * (row + 0.5)) / OVER_ROWS);
          for (const above of stack.slice(0, Math.max(0, stack.indexOf(element)))) {
            const layer = layerWithout(above, element);
            if (layer) layers.add(layer);
          }
        }
      }
      return { index, element, layers: [...layers] };
    });
    showFloating();
    const hidden = new Set();
    const kept = [];
    const covered = [];
    const later = [];
    for (const { index, element, layers } of over) {
      if (layers.length === 0) continue;
      if (layers.some((layer) => kept.some((other) => isComposedAncestor(layer, other))) || [...hidden].some((layer) => layer === element || isComposedAncestor(layer, element))) later.push(index);
      else {
        for (const layer of layers) hidden.add(layer);
        kept.push(element);
        covered.push(index);
      }
    }
    for (const layer of hidden) remember(layer, { opacity: "0", transition: "none" });
    return { covered, later };
  }

  /** Puts back what `hideFloatingOver` changed. */
  function showFloating() {
    for (const { element, style } of floatingStyles) {
      // Chromium writes the attribute lazily: unread, it comes back as an empty one after it is removed.
      if (style === null && element.getAttribute("style") !== null) element.removeAttribute("style");
      else if (style !== null) element.setAttribute("style", style);
    }
    floatingStyles = [];
  }

  /** Text inside the element that has focus now: for content that only shows on focus, such as a skip link. */
  function focusedTextRuns() {
    const active = deepActiveElement();
    if (!active || active === document.body) return [];
    const prefix = path(active).join(" >>> ");
    return textRuns().filter((run) => run.path.join(" >>> ").startsWith(prefix));
  }

  /** Keep the listener counts as they are now, before the test browser adds listeners of its own. */
  function freezeListeners() {
    frozenListeners ??= JSON.parse(JSON.stringify(listeners));
  }

  /** Small images and icons with their position, for measuring their contrast on a screenshot. */
  function graphicBoxes() {
    return deepQueryAll("svg,img,[role=img]")
      .filter((element) => {
        if (!isVisible(element) || (element.localName === "svg" && element.parentElement?.closest("svg"))) return false;
        const rect = element.getBoundingClientRect();
        return rect.width >= 8 && rect.height >= 8 && rect.width <= 96 && rect.height <= 96;
      })
      .map((element) => {
        const control = closestComposed(composedParent(element) ?? element, INTERACTIVE);
        return { ...describe(element), inControl: control ? `${control.localName}: "${text(control, 60)}"` : null, controlHasText: control ? text(control, 60).length > 0 : null };
      });
  }

  const SHAPES = "path,line,polyline,polygon,rect,circle,ellipse";
  const MAX_SHAPES = 400;

  /**
   * The drawn shapes of the svg drawings in or around an element: per shape the colour of its
   * line and of its area as the browser paints them, with the opacity of the shape and of
   * everything around it. A colour from a gradient or pattern has no single value and is a
   * reason instead.
   */
  function svgShapes(root) {
    let own = root.closest?.("svg") ?? null;
    while (own?.ownerSVGElement) own = own.ownerSVGElement;
    const drawings = own ? [own] : [...deepElements(root)].filter((element) => element.localName === "svg" && !element.parentElement?.closest("svg"));
    const shapes = [];
    for (const drawing of drawings) {
      for (const shape of drawing.querySelectorAll(SHAPES)) {
        if (shapes.length >= MAX_SHAPES) break;
        if (own && root !== own && !root.contains(shape)) continue;
        if (shape.closest("defs,clipPath,mask,marker,pattern,symbol")) continue;
        const style = getComputedStyle(shape);
        if (style.display === "none" || style.visibility !== "visible") continue;
        const rect = shape.getBoundingClientRect();
        if (rect.width < 1 && rect.height < 1) continue;
        let opacity = 1;
        for (let node = shape; node && node !== drawing.parentElement; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        const paint = (value, partOpacity) => {
          if (!value || value === "none") return null;
          if (value.startsWith("url(")) return { colour: null, alpha: 0, reason: "een verloop of patroon" };
          const rgba = toRgba(value);
          return { colour: rgba.slice(0, 3), alpha: rgba[3] * partOpacity * opacity, reason: null };
        };
        const scale = shape.getScreenCTM?.()?.a ?? 1;
        const strokeWidth = Number.parseFloat(style.strokeWidth) * Math.abs(scale);
        const stroke = strokeWidth > 0 ? paint(style.stroke, Number(style.strokeOpacity)) : null;
        // A line has no area, and neither has a path that is drawn as a single stroke; black is only their default fill.
        const flat = shape.localName === "line" || (typeof shape.getBBox === "function" && (shape.getBBox().width < 1 || shape.getBBox().height < 1));
        // An area that covers the drawing is its background, not a part of it.
        const whole = drawing.getBoundingClientRect();
        const backdrop = rect.width * rect.height >= 0.9 * whole.width * whole.height;
        const fill = flat || backdrop ? null : paint(style.fill, Number(style.fillOpacity));
        if (!stroke && !fill) continue;
        shapes.push({ tag: shape.localName, path: path(shape), box: box(shape), stroke, fill, strokeWidth: Math.round(strokeWidth * 10) / 10, dashed: style.strokeDasharray !== "none" });
      }
    }
    return shapes;
  }

  /**
   * The widths at which the stylesheets change the layout: every length in a media or container
   * query about the width, in CSS pixels. Read from the document, from stylesheets that a link
   * restricts to a width, and from every shadow root. A stylesheet of another origin cannot be read.
   */
  function layoutBreakpoints() {
    const widths = new Set();
    const read = (condition) => {
      if (!condition || !/width/.test(condition)) return;
      for (const match of condition.matchAll(/([\d.]+)(px|em|rem)\b/g)) widths.add(Math.round(Number(match[1]) * (match[2] === "px" ? 1 : 16)));
    };
    const walk = (rules) => {
      for (const rule of rules) {
        read(rule.conditionText ?? rule.media?.mediaText);
        if (rule.cssRules) walk(rule.cssRules);
      }
    };
    const sheetsOf = (root) => [...root.styleSheets, ...(root.adoptedStyleSheets ?? [])];
    const sheets = sheetsOf(document);
    for (const element of deepElements()) if (element.shadowRoot) sheets.push(...sheetsOf(element.shadowRoot));
    for (const sheet of sheets) {
      read(sheet.media?.mediaText);
      try {
        walk(sheet.cssRules);
      } catch {
        // A stylesheet from another origin cannot be read.
      }
    }
    return [...widths].filter((width) => width > 0).sort((a, b) => a - b);
  }

  /** The controls that are on screen now, by where they are: for laying the window sizes next to each other. */
  function shownControls() {
    return deepQueryAll(INTERACTIVE)
      .filter((element) => !member(element, "disabled") && shownAs(element) !== null)
      .map((element) => ({ tag: element.localName, text: text(element, 60), ariaLabel: element.getAttribute("aria-label"), region: region(element), path: path(element) }));
  }

  const SPACED_LETTERS = /(?:^|[\s(])((?:\p{L}[  ]){3,}\p{L})(?=$|[\s).,:;!?])/u;
  const WIDE_GAP = /\S(?:[  ]{3,}|\t+| {2,})\S/;
  const CODE = "code,pre code,kbd,samp,var";

  /**
   * Text laid out with spaces or hard line breaks instead of markup (WCAG 1.3.2): a word with its
   * letters apart ("W e l k o m"), and lines with columns made by a run of spaces, tabs or
   * non-breaking spaces where the page keeps the spaces, or between line breaks. Candidates: text
   * in code is marked as such, an address or a poem with line breaks and no gaps is not listed.
   */
  function spacedText() {
    const found = [];
    const seen = new Set();
    const add = (element, kind, lines) => {
      if (seen.has(element) || found.length >= 60) return;
      seen.add(element);
      found.push({ kind, tag: element.localName, region: region(element), path: path(element), inCode: closestComposed(element, CODE) !== null || (element.localName === "pre" && element.querySelector("code") !== null), lines: lines.slice(0, 6).map((line) => line.slice(0, 120)) });
    };
    for (const element of deepElements(document.body)) {
      if (["script", "style", "noscript", "template"].includes(element.localName) || !isVisible(element)) continue;
      const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()).map((node) => node.textContent);
      if (own.length === 0) continue;
      const raw = own.join("");
      const letters = raw.replace(/\s+/g, " ").match(SPACED_LETTERS);
      if (letters) {
        add(element, "losse letters", [letters[1]]);
        continue;
      }
      const keeps = /^(pre|pre-wrap|break-spaces)$/.test(getComputedStyle(element).whiteSpace);
      const lines = keeps ? raw.split("\n") : element.querySelectorAll(":scope > br").length >= 2 ? (element.innerText ?? raw).split("\n") : [raw];
      const aligned = lines.filter((line) => WIDE_GAP.test(keeps || lines.length > 1 ? line : line.replace(/ {3,}/g, " ")));
      if (aligned.length >= 2 || (aligned.length === 1 && / {2,}|\t/.test(aligned[0]))) add(element, keeps ? "uitgelijnd met spaties" : lines.length > 1 ? "uitgelijnd met harde regeleinden" : "uitgelijnd met harde spaties", aligned);
    }
    return found;
  }

  /** The language that holds for an element: its own lang attribute, or that of the nearest element around it that has one. */
  function declaredLang(element) {
    const from = closestComposed(element, "[lang]");
    return from ? from.getAttribute("lang") : null;
  }

  /**
   * The words that assistive technology reads and a sighted user does not see as text: the text
   * alternative of an image, aria-label, a title, the title of a drawing, a description and the value of
   * an input button, with the language that holds for each (WCAG 3.1.2). Hidden elements are left out.
   */
  function textAlternatives() {
    const pieces = [];
    const seen = new Set();
    const add = (element, kind, value) => {
      const squashed = (value ?? "").replace(/\s+/g, " ").trim();
      if (!squashed || seen.has(`${kind}|${squashed}`)) return;
      seen.add(`${kind}|${squashed}`);
      pieces.push({ kind, text: squashed.slice(0, 300), words: squashed.split(" ").length, declared: declaredLang(element), tag: element.localName, region: region(element), path: path(element) });
    };
    for (const element of deepElements(document.body)) {
      if (["script", "style", "noscript", "template"].includes(element.localName)) continue;
      if (closestComposed(element, '[aria-hidden="true"]')) continue;
      const shown = shownAs(element) !== null || element.localName === "title";
      if (!shown) continue;
      if (element.matches("img,area,input[type=image]")) add(element, "alt", element.getAttribute("alt"));
      if (element.hasAttribute("aria-label")) add(element, "aria-label", element.getAttribute("aria-label"));
      if (element.hasAttribute("title")) add(element, "title", element.getAttribute("title"));
      if (element.hasAttribute("aria-description")) add(element, "aria-description", element.getAttribute("aria-description"));
      if (element.localName === "svg") add(element, "svg-title", element.querySelector(":scope > title")?.textContent);
      if (element.matches("input[type=submit],input[type=button],input[type=reset]")) add(element, "value", element.value);
      if (element.matches("input[placeholder],textarea[placeholder]")) add(element, "placeholder", element.getAttribute("placeholder"));
    }
    return pieces;
  }

  const NAMED_CONTROL = "a[href],button,summary,input[type=submit],input[type=button],[role=button],[role=link],[role=menuitem],[role=menuitemradio],[role=tab]";

  /**
   * The words of every link and button that is shown, each part with the language that holds for it: the aria-label when
   * there is one, otherwise its text and the alt of an image in it. A part has one language, so a link with its text in a
   * `<span lang="en">` has that one. `hreflang` is the language of the destination; it says nothing about the text.
   */
  function controlNames(maxWords) {
    const parts = [];
    const seen = new Set();
    let examined = 0;
    const add = (control, element, kind, value) => {
      const squashed = (value ?? "").replace(/\s+/g, " ").trim();
      if (!squashed || squashed.split(" ").length > maxWords) return;
      const declared = declaredLang(element);
      const place = region(control);
      const key = [squashed, declared, place].join("|");
      if (seen.has(key)) return;
      seen.add(key);
      parts.push({ kind, text: squashed, declared, tag: control.localName, region: place, path: path(control), ...(control.getAttribute("hreflang") ? { hreflang: control.getAttribute("hreflang") } : {}) });
    };
    for (const control of deepQueryAll(NAMED_CONTROL)) {
      if (!isVisible(control) || closestComposed(control, '[aria-hidden="true"]')) continue;
      examined++;
      if ((control.getAttribute("aria-label") ?? "").trim()) {
        add(control, control, "aria-label", control.getAttribute("aria-label"));
        continue;
      }
      if (control.localName === "input") {
        add(control, control, "value", control.value);
        continue;
      }
      let run = null;
      eachVisibleTextNode(control, (node) => {
        const element = node.parentElement ?? control;
        const declared = declaredLang(element);
        if (run && run.declared === declared) run.text += ` ${node.textContent}`;
        else {
          if (run) add(control, run.element, "tekst", run.text);
          run = { element, declared, text: node.textContent };
        }
      });
      if (run) add(control, run.element, "tekst", run.text);
      for (const image of control.querySelectorAll("img[alt]")) if (isVisible(image)) add(control, image, "alt", image.getAttribute("alt"));
    }
    return { examined, parts };
  }

  /**
   * Blocks of visible text with the language that holds for each: what a component shows when it
   * is open. With `minWords` only blocks of at least that many words count towards `max`, so a long
   * page with many short labels still yields the paragraphs deep in its content.
   */
  function textBlocksWithLang(max = 300, minWords = 0) {
    const blocks = [];
    for (const element of deepElements(document.body)) {
      if (blocks.length >= max) break;
      if (["script", "style", "noscript", "template", "option"].includes(element.localName)) continue;
      const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()).map((node) => node.textContent).join(" ").replace(/\s+/g, " ").trim();
      if (!own || own.split(" ").length < minWords || !isVisible(element) || visuallyHidden(element)) continue;
      blocks.push({ kind: "tekst", text: own.slice(0, 300), words: own.split(" ").length, declared: declaredLang(element), tag: element.localName, region: region(element), path: path(element) });
    }
    return blocks;
  }

  /**
   * Every picture on the page that can hold text: images, drawings, canvases, embedded objects and
   * elements with a background image, with where they are and their own text, for recognising the
   * text in them (WCAG 1.4.5). Drawings inside a drawing are part of it.
   */
  function pictures() {
    const out = [];
    for (const element of deepElements(document.body)) {
      const background = getComputedStyle(element).backgroundImage;
      const isPicture = element.matches("img,svg,[role=img],canvas,input[type=image],object,embed,video[poster]") && !(element.localName === "svg" && element.parentElement?.closest("svg"));
      const hasBackground = background.includes("url(");
      if ((!isPicture && !hasBackground) || !isVisible(element)) continue;
      out.push({
        ...describe(element),
        kind: isPicture ? element.localName : "achtergrond",
        src: isPicture ? (member(element, "currentSrc") || element.getAttribute("src") || element.getAttribute("data") || element.getAttribute("poster") || null) : background.slice(0, 200),
        alt: element.getAttribute("alt") ?? element.getAttribute("aria-label") ?? (element.localName === "svg" ? (element.querySelector(":scope > title")?.textContent ?? null) : null),
        ownText: hasBackground && !isPicture ? text(element, 200) : "",
      });
    }
    return out;
  }

  /**
   * The text inside one element with the colours the browser paints it in now, for an element that
   * is pointed at or has focus. Running transitions are finished first. A piece of text gets a
   * background only when that is one plain colour: the first opaque background colour around it,
   * with no image, gradient, filter or transparency on the way and nothing painted over the text.
   * Otherwise `complexNl` says why, and the text has to be measured on a picture.
   */
  function plainTextColours(chain) {
    const element = resolve(chain);
    if (!element) return null;
    for (const animation of document.getAnimations()) if (animation instanceof CSSTransition) animation.finish();
    return textRuns(element).map((run) => {
      const owner = resolve(run.path);
      const base = { ...run, background: null, complexNl: null };
      if (!owner) return { ...base, complexNl: "het element van de tekst is niet terug te vinden" };
      if (run.opacity < 1) return { ...base, complexNl: "de tekst of iets eromheen is deels doorzichtig" };
      const centre = [run.box.x - window.scrollX + run.box.width / 2, run.box.y - window.scrollY + run.box.height / 2];
      let top = document.elementFromPoint(centre[0], centre[1]);
      for (let inner = top?.shadowRoot?.elementFromPoint(centre[0], centre[1]); inner && inner !== top; inner = top.shadowRoot?.elementFromPoint(centre[0], centre[1])) top = inner;
      if (!top || !(top === owner || isComposedAncestor(owner, top) || isComposedAncestor(top, owner))) return { ...base, complexNl: "er ligt iets over de tekst" };
      for (let current = owner; current; current = composedParent(current)) {
        const style = getComputedStyle(current);
        if (style.backgroundImage !== "none") return { ...base, complexNl: "een achtergrondafbeelding of kleurverloop" };
        if (style.filter !== "none" || style.mixBlendMode !== "normal" || style.backdropFilter !== "none") return { ...base, complexNl: "een filter of mengmodus" };
        const colour = toRgba(style.backgroundColor);
        if (colour[3] === 0) continue;
        if (colour[3] < 1) return { ...base, complexNl: "een doorzichtige achtergrondkleur" };
        return { ...base, background: colour.slice(0, 3) };
      }
      return { ...base, complexNl: "geen achtergrondkleur gevonden: de achtergrond is die van de browser" };
    });
  }

  const library = {
    plainTextColours,
    layoutBreakpoints,
    shownControls,
    spacedText,
    textAlternatives,
    textBlocksWithLang,
    controlNames,
    pictures,
    clipboardWrites,
    fullscreenState,
    clickables,
    focusLook,
    labelParts,
    windowBox,
    looksOfFocus,
    leaveField,
    cutOffAt,
    settingControls,
    bodyText,
    frameSources,
    graphicBoxes,
    textRuns,
    hideFloatingOver,
    showFloating,
    resolve,
    visibleDialogs,
    textChunks,
    chunkBoxes,
    liveRegionTexts,
    formsReport,
    confirmationFacts,
    reviewSignals,
    confirmationBoxChecked,
    clickedControlFacts,
    submitTarget,
    markStatusRegions,
    statusMessages,
    textPlaces,
    fieldStates,
    fieldLooks,
    arrowStarts,
    contains,
    markShown,
    shownSince,
    revealedRoots,
    focusInRevealed,
    controlledRegion,
    triggerState,
    markDrawn,
    drawnSince,
    rememberTrigger,
    triggerNow,
    isSeriesControl,
    regionContent,
    targetsWithin,
    pathsWithin,
    closeCandidates,
    regionShown,
    focusFirstWithin,
    refFor,
    focusRef,
    focusIs,
    holdsRef,
    triggers,
    shownParts,
    openChoiceList,
    markChoices,
    chosenChoice,
    hoverTargets,
    boundaryTargets,
    sliderParts,
    hoverHints,
    hearsDown,
    downSignature,
    contentInventory,
    textSizes,
    svgShapes: (chain) => {
      const element = resolve(chain);
      return element ? svgShapes(element) : [];
    },
    interactiveWithin: (ref) => composedWithin(registered(ref), INTERACTIVE).map(describe),
    freezeListeners,
    /** Listen on the window without being counted among the listeners of the page: for what loep itself has to hear. */
    listenUncounted: (type, listener) => addEventListener.call(window, type, listener, { capture: true, passive: true }),
    listenerCounts: () => JSON.parse(JSON.stringify(listeners)),
    // What the document registered itself: the counts as they were frozen, or as they are when nothing froze them.
    ownListeners: () => JSON.parse(JSON.stringify(frozenListeners ?? listeners)),
    focusedTextRuns,
    motionReport,
    timerReport,
    // A wait of the toolbox inside the page, on the browser's own timer: it is not counted as a timer of the site.
    wait: (ms) => new Promise((resolve) => nativeSetTimeout.call(window, resolve, ms)),
    flatText,
    scrollRegions,
    // In the page: the registry, which a script of the page can add to or empty but whose elements it cannot replace.
    registry: ownWorld
      ? undefined
      : new Proxy(registry, {
          get: (list, key) =>
            key === "push"
              ? (...elements) => {
                  for (let index = 0; index < elements.length; index++) list[list.length] = elements[index];
                  return list.length;
                }
              : list[key],
          set: (list, key, value) => {
            if (key !== "length" || !(value <= list.length)) return false;
            list.length = value;
            return true;
          },
          defineProperty: () => false,
          deleteProperty: () => false,
        }),
    watched: () => watched || (watched = ping()),
    member,
    handler,
    deepElements,
    deepQueryAll,
    collectFacts,
    operables,
    looksOperable,
    templateSignature,
    contentSnapshot,
    visitorSnapshot,
    sameOriginLinks,
    deepActiveElement,
    overflowReport,
    layoutSignature,
    applyTextSpacing,
    removeTextSpacing,
    focusState,
    targetSizes,
    overlays,
    rememberLayers,
    dropFocus,
    newLayers,
    emptySpot,
    behindLayer,
    textUnderFixedLayers,
    overlappingText,
    isVisible,
    describe,
    headingContextOf,
    sentenceOf,
    skipLinkTarget: () => skipLinkTarget(),
    leadingAnchors,
  };
  // What only the copy in the page knows or does is not there in loep's own world: a call there would find nothing.
  if (ownWorld) for (const name of ["freezeListeners", "listenerCounts", "ownListeners", "timerReport", "clipboardWrites", "fullscreenState", "applyTextSpacing", "removeTextSpacing"]) delete library[name];
  Object.defineProperty(window, "__loep", { value: Object.freeze(library), writable: false, configurable: false, enumerable: false });
})();
