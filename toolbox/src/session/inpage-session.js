// Runs inside a page of an interactive session, installed as window.__loeps next to window.__loep.
// Plain JavaScript on purpose: it is injected as-is. It only reads. What it adds to the
// read-only library is a reference number per element that stays the same for as long as
// the document lives, so an agent can point at an element again in a later command.
(() => {
  const byRef = new Map();
  const refOf = new WeakMap();
  let next = 1;
  // Identifies this document: a reference from a previous page must never land on an element of this one.
  const doc = `${performance.timeOrigin}`;
  const loep = () => window.__loep;

  const HEADING = "h1,h2,h3,h4,h5,h6,[role=heading]";
  const OPERABLE = 'a[href],button,input,select,textarea,summary,[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=combobox],[role=textbox],[role=slider]';
  const MEDIA = "img,svg,[role=img],canvas,video,audio,iframe,object,embed";
  /** Roles that HTML gives an element whatever stands around it (HTML-AAM). What depends on more is in `implicitRole`. */
  const IMPLICIT_ROLE = {
    a: "link", area: "link", button: "button", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", nav: "navigation", main: "main",
    aside: "complementary", form: "form", table: "table", caption: "caption", thead: "rowgroup", tbody: "rowgroup", tfoot: "rowgroup", tr: "row", ul: "list", ol: "list", menu: "list", li: "listitem",
    dt: "term", dfn: "term", dd: "definition", dialog: "dialog", textarea: "textbox", summary: "button", iframe: "iframe", search: "search", article: "article", option: "option", optgroup: "group",
    datalist: "listbox", fieldset: "group", details: "group", address: "group", hgroup: "group", progress: "progressbar", meter: "meter", output: "status", hr: "separator", figure: "figure", math: "math",
    p: "paragraph", blockquote: "blockquote", code: "code", em: "emphasis", strong: "strong", del: "deletion", s: "deletion", ins: "insertion", sub: "subscript", sup: "superscript", time: "time", mark: "mark",
  };
  const INPUT_ROLE = { checkbox: "checkbox", radio: "radio", range: "slider", button: "button", submit: "button", reset: "button", image: "button", search: "searchbox", number: "spinbutton" };
  const LISTED_INPUTS = new Set(["text", "search", "email", "tel", "url"]);
  /** Two names of one role. */
  const SAME_ROLE = { image: "img", none: "presentation", directory: "list" };
  const SECTIONING = "article,aside,main,nav,section,[role=article],[role=complementary],[role=main],[role=navigation],[role=region]";

  function composedParent(element) {
    if (element.assignedSlot) return element.assignedSlot;
    if (element.parentElement) return element.parentElement;
    const root = element.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  }

  function within(ancestor, element) {
    for (let current = element; current; current = composedParent(current)) if (current === ancestor) return true;
    return false;
  }

  function refFor(element) {
    let ref = refOf.get(element);
    if (!ref) {
      ref = next++;
      refOf.set(element, ref);
      byRef.set(ref, element);
    }
    return ref;
  }

  /** Continue numbering after the references handed out on earlier pages of this session. */
  function sync(base) {
    if (next <= base) next = base + 1;
    // The read-only library registers every element it describes; nothing in a session holds on to those numbers.
    loep().registry.length = 0;
    return { doc, next };
  }

  /**
   * Call a function of this library with the numbering continued after `base`. Every embedded
   * frame has a library and a counter of its own; the session keeps the numbers apart by telling
   * each call where the others have got to.
   */
  function numbered(base, name, parameters) {
    if (next <= base) next = base + 1;
    const value = api[name](...parameters);
    return { value, next };
  }

  const isFrame = (element) => element.localName === "iframe" || element.localName === "frame";

  /**
   * A selector chain goes into an embedded frame the way it goes into a shadow root. How many
   * parts of the chain lead to the first frame element with more of the chain after it; 0 when
   * the whole chain stays in this document.
   */
  function frameHop(chain) {
    for (let length = 1; length < chain.length; length++) {
      const element = loep().resolve(chain.slice(0, length));
      if (!element) return 0;
      if (isFrame(element)) return length;
    }
    return 0;
  }

  /** The embedded frames a visitor sees in this document. */
  function frames() {
    return loep().deepQueryAll("iframe,frame").filter((element) => {
      const rect = element.getBoundingClientRect();
      return loep().isVisible(element) && rect.width >= 8 && rect.height >= 8;
    }).map(identity);
  }

  function get(ref) {
    const element = byRef.get(ref);
    return element?.isConnected ? element : null;
  }

  /**
   * A page that redraws itself replaces its elements; find the element again from its selector
   * chain. When the caller says what the element was (tag and text), the element found there
   * must be that: a block that rotates by itself puts another element at the same place.
   */
  function rebind(ref, chain, tag, text) {
    const element = loep().resolve(chain);
    if (!element) return false;
    if (tag !== undefined && tag !== null && element.localName !== tag) return false;
    if (text !== undefined && text !== null && loep().describe(element).text.slice(0, 80) !== text) return false;
    byRef.set(ref, element);
    refOf.set(element, ref);
    return true;
  }

  /** The nearest ancestor that matches, also outside the shadow root an element stands in. */
  function around(element, selector) {
    for (let current = composedParent(element); current; current = composedParent(current)) if (current.matches(selector)) return current;
    return null;
  }

  /** A header cell heads a column or a row: its `scope` says so, and without one its place in the table (the algorithm of HTML). */
  function headerRole(cell) {
    const scope = (cell.getAttribute("scope") ?? "").toLowerCase();
    if (scope === "row" || scope === "rowgroup") return "rowheader";
    if (scope === "col" || scope === "colgroup") return "columnheader";
    const row = cell.parentElement;
    if (row?.localName !== "tr" || row.parentElement?.localName === "thead") return "columnheader";
    // A row with data in it is headed by its header cells; a row of only header cells heads the columns.
    return [...row.children].some((other) => other.localName === "td") ? "rowheader" : "columnheader";
  }

  /** The role an element has without a `role` attribute; null when it has none. */
  function implicitRole(element) {
    const tag = element.localName;
    const named = () => ["aria-label", "aria-labelledby", "title"].some((name) => (element.getAttribute(name) ?? "").trim() !== "");
    if (tag === "input") return element.hasAttribute("list") && LISTED_INPUTS.has(element.type) ? "combobox" : (INPUT_ROLE[element.type] ?? "textbox");
    if ((tag === "a" || tag === "area") && !element.hasAttribute("href")) return null;
    if (tag === "select") return element.multiple || element.size > 1 ? "listbox" : "combobox";
    if (tag === "img") return element.getAttribute("alt") === "" && !named() ? "presentation" : "img";
    if (tag === "header" || tag === "footer") return around(element, SECTIONING) ? null : tag === "header" ? "banner" : "contentinfo";
    if (tag === "section") return named() ? "region" : null;
    if (tag === "td" || tag === "th") {
      const table = around(element, "table,[role]");
      // Cells of a table that is there for the layout only are no cells to assistive technology.
      if (table?.localName === "table" && ["none", "presentation"].includes(explicitRoles(table)[0])) return null;
      if (tag === "th") return headerRole(element);
      return ["grid", "treegrid"].includes(explicitRoles(around(element, "table") ?? element)[0]) ? "gridcell" : "cell";
    }
    return IMPLICIT_ROLE[tag] ?? null;
  }

  const explicitRoles = (element) => (element.getAttribute("role") ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);

  function role(element) {
    return element.getAttribute("role") || implicitRole(element);
  }

  function viewportBox(element) {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  }

  const inViewport = (box) => box.x + box.width > 0 && box.y + box.height > 0 && box.x < innerWidth && box.y < innerHeight;

  /** Who an element is: enough to find it again on a fresh page and to recognise it in a record. */
  function identity(element) {
    const described = loep().describe(element);
    return { ref: refFor(element), doc, tag: described.tag, role: role(element), text: described.text.slice(0, 80), heading: loep().headingContextOf(element).text || null, around: loep().sentenceOf(element) || null, path: described.path, region: described.region, box: described.box, visible: described.visible, viewportBox: viewportBox(element) };
  }

  function info(ref) {
    const element = get(ref);
    return element ? identity(element) : null;
  }

  function refForPath(chain) {
    const element = loep().resolve(chain);
    return element ? identity(element) : null;
  }

  const nameOf = (element) => (element.getAttribute("aria-label") ?? loep().describe(element).text ?? "").replace(/\s+/g, " ").trim().slice(0, 80);

  /** Selector chain like path(), but without ids: an id that changes with every page load leads nowhere the next time. */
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

  const sameRoleAndName = (tag, wantedRole, name) => [...loep().deepElements()].filter((element) => element.localName === tag && role(element) === wantedRole && nameOf(element) === name);

  /** Everything that can find an element again besides its selector chain; recorded with a step of a recipe. */
  function locatorsFor(ref) {
    const element = get(ref);
    if (!element) return null;
    const name = nameOf(element);
    return { tag: element.localName, role: role(element), name, nth: sameRoleAndName(element.localName, role(element), name).indexOf(element), structural: structuralPath(element) };
  }

  /**
   * Find the element of a recorded step: by its selector chain when the element there is
   * still the same kind of thing, else by role, name and place among equals, else by the
   * chain without ids. Says which one matched.
   */
  function resolveStep(chain, locators) {
    const byChain = loep().resolve(chain);
    if (!locators) return byChain ? { ...identity(byChain), matchedBy: "selector" } : null;
    if (byChain && byChain.localName === locators.tag && (locators.name === "" || nameOf(byChain) === locators.name)) return { ...identity(byChain), matchedBy: "selector" };
    if (locators.name !== "") {
      const equals = sameRoleAndName(locators.tag, locators.role, locators.name);
      const byName = equals[locators.nth] ?? (equals.length === 1 ? equals[0] : null);
      if (byName) return { ...identity(byName), matchedBy: "role-and-name" };
    }
    const byStructure = loep().resolve(locators.structural);
    if (byStructure && byStructure.localName === locators.tag) return { ...identity(byStructure), matchedBy: "structure" };
    return byChain ? { ...identity(byChain), matchedBy: "selector-only" } : null;
  }

  /** References for a list of selector chains at once; null where the chain no longer leads anywhere. */
  function refsForPaths(chains) {
    return chains.map((chain) => {
      const element = loep().resolve(chain);
      return element ? refFor(element) : null;
    });
  }

  /** Put the element in the read-only library's registry, for the functions that take a registry number. */
  function toRegistry(ref) {
    const element = get(ref);
    return element ? loep().registry.push(element) - 1 : -1;
  }

  /** How far up is looked for what a piece of text names. */
  const NAMES_LEVELS = 8;
  /** What in a group is named, for whoever has to tell what the words above it belong to. */
  const IN_GROUP = "input:not([type=hidden]),select,textarea,button,iframe,[role=checkbox],[role=radio],[role=combobox],[role=textbox]";

  /**
   * What an element, or an element around it, gives a name or a description to: the group of a `legend`, the field of a
   * `label`, the table of a `caption`, whatever points at it with `aria-labelledby` or `aria-describedby`. The text of a
   * legend often stands in a span without a role, and that span says nothing of its own about what it belongs to. A
   * `target` of null: the element has the tag for it and names nothing, such as a label without a field.
   */
  function namesWhat(ref) {
    const element = get(ref);
    if (!element) return [];
    const found = [];
    const add = (by, target, holds) => found.push({ by, target: target ? loep().registry.push(target) - 1 : null, path: target ? loep().describe(target).path : null, ...(holds ? { holds } : {}) });
    let level = 0;
    for (let current = element; current && level < NAMES_LEVELS; current = composedParent(current), level++) {
      const parent = current.parentElement;
      if (current.localName === "legend") {
        // Only the first legend that is a child of the fieldset itself names it.
        const group = parent?.localName === "fieldset" && parent.querySelector(":scope > legend") === current ? parent : null;
        const holds = group ? [...group.querySelectorAll(IN_GROUP)].slice(0, 6).map((part) => [part.localName, part.getAttribute("type"), part.getAttribute("title")].filter(Boolean).join(" ").slice(0, 60)) : null;
        add("legend", group, holds);
      } else if (current.localName === "label") add("label", current.control);
      else if (current.localName === "caption") add("caption", current.closest("table"));
      else if (current.localName === "figcaption") add("figcaption", current.closest("figure"));
      if (!current.id) continue;
      for (const attribute of ["aria-labelledby", "aria-describedby"]) {
        for (const other of current.getRootNode().querySelectorAll(`[${attribute}~="${CSS.escape(current.id)}"]`)) if (found.length < 10) add(attribute, other);
      }
    }
    return found;
  }

  /** Something else is painted over the centre of the element, such as a cookie notice. */
  function coveredBy(element) {
    const rect = element.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    let top = document.elementFromPoint(x, y);
    for (let inner = top?.shadowRoot?.elementFromPoint(x, y); inner && inner !== top; inner = top.shadowRoot?.elementFromPoint(x, y)) top = inner;
    if (!top || top === element || within(element, top) || within(top, element) || loep().cutOffAt(element, x, y)) return null;
    // A label paints over the input it belongs to; that is the control itself, not a cover.
    if (element.labels && [...element.labels].some((label) => within(label, top))) return null;
    return top;
  }

  /** Whether the centre of the element is scrolled out of ("scrolls") or cut off by ("cuts") a box around it, such as a menu that scrolls (#981). */
  function outOfBox(element) {
    const rect = element.getBoundingClientRect();
    return loep().cutOffAt(element, rect.x + rect.width / 2, rect.y + rect.height / 2);
  }

  /** Whether a visitor can scroll the window to a box in the coordinates of the document: scripts can also move what `overflow: hidden` holds still. */
  function canScrollTo(box) {
    const root = document.documentElement;
    const holds = (axis) => {
      const own = getComputedStyle(root)[`overflow${axis}`];
      // The body speaks for the window as long as the root says nothing.
      const value = own === "visible" && document.body ? getComputedStyle(document.body)[`overflow${axis}`] : own;
      return value === "hidden" || value === "clip";
    };
    const right = holds("X") ? innerWidth : Math.max(innerWidth, root.scrollWidth);
    const bottom = holds("Y") ? innerHeight : Math.max(innerHeight, root.scrollHeight);
    return box.x + box.width > 0 && box.y + box.height > 0 && box.x < right && box.y < bottom;
  }

  /**
   * What an agent can point at: controls, clickable elements that are not a control, headings,
   * images, frames, dialogs and tables, in document order. Limited to the window unless `full`,
   * and to what is in the open modal dialog when there is one.
   */
  function outline(options) {
    const library = loep();
    const kinds = new Map();
    const mark = (element, kind) => {
      if (element && !kinds.has(element)) kinds.set(element, kind);
    };
    const modal = library.deepQueryAll("dialog").find((dialog) => dialog.matches(":modal")) ?? library.deepQueryAll("[aria-modal=true]").find(library.isVisible) ?? null;
    for (const described of library.hoverTargets()) {
      const element = library.registry[described.ref];
      // A region that scripts can move focus to (tabindex -1) is not something a user operates.
      if (element.getAttribute("tabindex") === "-1" && !element.matches(OPERABLE)) continue;
      mark(element, "control");
    }
    for (const described of library.clickables()) mark(library.registry[described.ref], "clickable");
    for (const described of library.visibleDialogs()) mark(library.registry[described.ref], "dialog");
    for (const element of library.deepQueryAll(HEADING)) if (library.isVisible(element)) mark(element, "heading");
    for (const element of library.deepQueryAll(MEDIA)) {
      if (!library.isVisible(element) || (element.localName === "svg" && element.parentElement?.closest("svg"))) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) continue;
      // An icon inside a control is part of that control; the control is what gets the number.
      let inControl = false;
      for (let current = composedParent(element); current; current = composedParent(current)) if (kinds.get(current) === "control") inControl = true;
      if (!inControl) mark(element, element.localName === "iframe" ? "frame" : "image");
    }
    for (const element of library.deepQueryAll("table,[role=table],[role=grid]")) if (library.isVisible(element)) mark(element, "table");

    const items = [];
    let outside = 0;
    let outOfReach = 0;
    let behindDialog = 0;
    for (const element of library.deepElements(document.body)) {
      const kind = kinds.get(element);
      if (!kind) continue;
      if (modal && element !== modal && !within(modal, element)) {
        behindDialog++;
        continue;
      }
      const described = library.describe(element);
      const shown = { x: described.box.x - window.scrollX, y: described.box.y - window.scrollY, width: described.box.width, height: described.box.height };
      if (!options.full && !inViewport(shown)) {
        outside++;
        if (!canScrollTo(described.box)) outOfReach++;
        continue;
      }
      const cover = coveredBy(element);
      items.push({
        ref: refFor(element),
        reg: described.ref,
        kind,
        tag: described.tag,
        role: role(element),
        text: described.text.slice(0, 80),
        path: described.path,
        region: described.region,
        box: options.full ? described.box : shown,
        level: kind === "heading" ? Number(element.getAttribute("aria-level") ?? element.localName.slice(1)) || null : undefined,
        alt: kind === "image" ? element.getAttribute("alt") : undefined,
        type: element.localName === "input" ? element.type : undefined,
        value: element.matches("input:not([type=password]),textarea,select") && element.value ? String(element.value).slice(0, 40) : undefined,
        coveredBy: cover ? `${cover.localName}${cover.id ? `#${cover.id}` : ""}` : undefined,
        outOfBox: outOfBox(element) ?? undefined,
        fixedFrame: kind === "frame" && /^(no|off|noscroll)$/i.test(element.getAttribute("scrolling") ?? "") ? true : undefined,
        inset: kind === "frame" ? ["Left", "Top"].map((side) => (parseFloat(getComputedStyle(element)[`border${side}Width`]) || 0) + (parseFloat(getComputedStyle(element)[`padding${side}`]) || 0)) : undefined,
        scale: kind === "frame" ? [element.offsetWidth > 0 ? element.getBoundingClientRect().width / element.offsetWidth : 1, element.offsetHeight > 0 ? element.getBoundingClientRect().height / element.offsetHeight : 1] : undefined,
      });
    }
    const focused = library.deepActiveElement();
    return {
      items: items.slice(0, options.max),
      notShown: Math.max(0, items.length - options.max),
      outsideWindow: outside,
      outOfReach,
      behindDialog,
      modal: modal ? refFor(modal) : null,
      focus: focused && focused !== document.body && focused !== document.documentElement ? refFor(focused) : null,
    };
  }

  /** What has focus in this document; for focus inside an embedded frame that is the frame element. */
  function focused() {
    const element = loep().deepActiveElement();
    return element && element !== document.body && element !== document.documentElement ? identity(element) : null;
  }

  /** Where the session is: the facts every record carries. */
  function pageState() {
    const library = loep();
    return {
      url: location.href,
      title: document.title,
      viewport: { width: innerWidth, height: innerHeight },
      scroll: [Math.round(window.scrollX), Math.round(window.scrollY)],
      pageHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
      focus: focused(),
      dialogs: library.visibleDialogs().length,
      snapshot: library.contentSnapshot(),
      doc,
      next,
    };
  }

  /** What an action can change, taken before and after it. */
  function changeState() {
    const library = loep();
    return {
      url: location.href,
      doc,
      dialogs: library.visibleDialogs().length,
      expanded: library.deepQueryAll('[aria-expanded="true"]').length,
      chunks: library.textChunks(),
      live: library.liveRegionTexts(),
      scroll: [Math.round(window.scrollX), Math.round(window.scrollY)],
    };
  }

  /**
   * Where the Tab key goes on from: the last element that got focus or was pressed. It outlasts a blur, and no
   * browser tells it. A measurement that gives every control focus moves it, and the next Tab then starts at
   * the end of the page: `holdStart` before such a measurement, `restoreStart` after it.
   */
  let start = null;
  let heldStart = null;
  /** The start was the top of the document and a measurement moved it. The next Tab puts it back (`takeLostStart`): a page with a positive tabindex can only be started from the top at that moment. */
  let lostStart = false;
  const startsAt = (event) => {
    start = event.composedPath()[0] ?? null;
    lostStart = false;
  };
  // Not with `window.addEventListener`: the sweep counts that as a listener of the page, and a press on `mousedown` is evidence for 2.5.2.
  for (const type of ["focusin", "mousedown"]) loep().listenUncounted(type, startsAt);

  function holdStart() {
    // Lost to an earlier measurement and not put back yet: it still is the top.
    heldStart = lostStart ? null : start;
  }

  /** Call this when focus itself is back where it was. */
  function restoreStart() {
    const focus = loep().deepActiveElement();
    if (start === heldStart || (focus && focus !== document.body && focus !== document.documentElement)) return;
    const target = heldStart;
    if (!target?.isConnected || target === document.body || target === document.documentElement) {
      start = null;
      lostStart = true;
      return;
    }
    target.focus({ preventScroll: true });
    if (loep().deepActiveElement() !== target) {
      // Pressed, but not something that takes focus, such as a paragraph.
      const before = target.getAttribute("tabindex");
      target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
      if (before === null) target.removeAttribute("tabindex");
      else target.setAttribute("tabindex", before);
    }
    target.blur();
  }

  /** Whether the next Tab has to start at the top of the document; asked right before that key. */
  function takeLostStart() {
    const lost = lostStart;
    lostStart = false;
    return lost;
  }

  const matchers = {
    // Any of the roles in the attribute counts, also one that does not exist: that is what an agent may be looking for.
    role: (wanted) => {
      const one = (name) => SAME_ROLE[name] ?? name;
      const sought = one(wanted.toLowerCase());
      return (element) => {
        const explicit = explicitRoles(element);
        return explicit.length > 0 ? explicit.some((name) => one(name) === sought) : one(implicitRole(element)) === sought;
      };
    },
    tag: (wanted) => (element) => element.localName.toLowerCase() === wanted.toLowerCase(),
    css: (selector) => (element) => element.matches(selector),
    text: (wanted) => {
      // A soft hyphen or a zero-width space is not to be seen, so nobody who reads the page types it.
      const plain = (words) => words.replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "").replace(/\s+/g, " ").toLowerCase();
      const needle = plain(wanted);
      const textOf = (element) => plain(element.textContent ?? "");
      // The innermost elements that hold the text: not every ancestor up to body.
      return (element) => {
        // The words on <input type=submit> are its value, those of an option or a group of options its label.
        const shown = element.localName === "input" && ["submit", "button", "reset"].includes(element.type) ? element.value : ["option", "optgroup"].includes(element.localName) ? (element.getAttribute("label") ?? "") : "";
        const label = plain([...["aria-label", "alt", "title", "placeholder"].map((name) => element.getAttribute(name) ?? ""), shown].join(" "));
        if (label.includes(needle)) return true;
        if (!textOf(element).includes(needle)) return false;
        return ![...element.children].some((child) => textOf(child).includes(needle));
      };
    },
  };

  /** Elements that belong to the document and its head rather than to the page a visitor sees. */
  const HEAD_TAGS = new Set(["html", "head", "title", "meta", "link", "base"]);

  function find(kind, wanted, max) {
    const library = loep();
    const matches = matchers[kind](wanted);
    const collect = (root) => {
      const hits = [];
      if (!root) return hits;
      for (const element of library.deepElements(root)) {
        if (["script", "style", "noscript", "template"].includes(element.localName)) continue;
        if (matches(element)) hits.push(element);
      }
      return hits;
    };
    // The body is where an agent acts, and a css: ref must match exactly one element, so a selector
    // that was unique in the body stays unique. html itself and what is in head are searched only
    // when asked for (#535): a tag of the document head, or a selector that matches nothing in the body.
    let found = collect(document.body);
    const outsideBody = () => [document.documentElement, ...collect(document.head)].filter((element) => element && matches(element));
    if (kind === "tag" && HEAD_TAGS.has(wanted)) found = [...outsideBody(), ...found];
    else if (kind === "css" && found.length === 0) found = outsideBody();
    // What is on screen comes first; hidden matches still count, an agent may be looking for exactly those.
    const visible = found.filter((element) => library.isVisible(element));
    const hidden = found.filter((element) => !library.isVisible(element));
    return { total: found.length, hidden: hidden.length, items: [...visible, ...hidden].slice(0, max).map(identity) };
  }

  const STYLE_PROPERTIES = [
    "display", "position", "visibility", "opacity", "color", "background-color", "background-image", "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "word-spacing",
    "text-align", "text-decoration-line", "text-transform", "border-top-width", "border-top-style", "border-top-color", "outline-style", "outline-width", "outline-color", "outline-offset",
    "box-shadow", "cursor", "overflow-x", "overflow-y", "text-overflow", "white-space", "order", "flex-direction", "float", "z-index", "width", "height", "pointer-events",
  ];

  function style(ref, properties) {
    const element = get(ref);
    if (!element) return null;
    const computed = getComputedStyle(element);
    const values = {};
    for (const name of properties.length > 0 ? properties : STYLE_PROPERTIES) values[name] = computed.getPropertyValue(name).slice(0, 200);
    // Generated content is invisible in the markup: an icon font or a required-marker lives here.
    const generated = {};
    for (const pseudo of ["::before", "::after"]) {
      const content = getComputedStyle(element, pseudo).content;
      if (content && content !== "none" && content !== "normal") generated[pseudo] = content.slice(0, 80);
    }
    return { values, generated, matchesFocusVisible: element.matches(":focus-visible"), matchesHover: element.matches(":hover") };
  }

  function html(ref, max) {
    const element = get(ref);
    if (!element) return null;
    const outer = element.outerHTML;
    const shadow = element.shadowRoot ? element.shadowRoot.innerHTML : null;
    return { length: outer.length, html: outer.slice(0, max), truncated: outer.length > max, shadowRoot: shadow ? shadow.slice(0, max) : null };
  }

  const api = { sync, get, rebind, info, refFor, refForPath, refsForPaths, locatorsFor, resolveStep, toRegistry, namesWhat, identity, outline, pageState, changeState, find, style, html, role, coveredBy, within, composedParent, frameHop, frames, focused, holdStart, restoreStart, takeLostStart };
  window.__loeps = { ...api, numbered };
})();
