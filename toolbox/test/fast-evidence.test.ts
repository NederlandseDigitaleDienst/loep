import { tempDir } from "./temp-dir.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseDocument } from "htmlparser2";
import test from "node:test";
import { startFixture } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, newContext } from "../src/browser/session.ts";
import { pageContrast } from "../src/instruments/contrast.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import { collidingTargets, targetsInContainer, verticalTargetPairs } from "../src/instruments/target.ts";
import { coverWalk, focusKeySequence, reverseTabSample, tabWalk } from "../src/instruments/keyboard.ts";
import { nativeControlStyles } from "../src/instruments/native-controls.ts";
import { tableReadingOrder } from "../src/instruments/table-order.ts";
import { binary } from "../src/instruments/methods/registry.ts";
import { assessCriterion, assessPartitionedEvidence, assessTextContrast, reviewAssessmentOverlaps, type Assessment } from "../src/lib/fast-assessment.ts";
import { sha256 } from "../src/lib/canonical.ts";
import { actionAnchorRoles, copyControls, orientation } from "../src/lib/fast-content-probes.ts";
import { evidenceLookup, replayPicture } from "../src/lib/fast-evidence.ts";
import { tabUnderOverlay } from "../src/lib/fast-focus-evidence.ts";
import { expandedNavigation } from "../src/lib/fast-interaction.ts";
import { interactionTrials } from "../src/lib/fast-interaction-probes.ts";
import { clientFormJourneys, passwordPasteTrials, preSubmissionFields } from "../src/lib/fast-form-journeys.ts";
import { formBoundaries } from "../src/lib/fast-form-structure.ts";
import { visibleStateColors } from "../src/lib/fast-state-colors.ts";
import { countdownTrial } from "../src/lib/fast-timer-probes.ts";
import { inPlaceSearchResults } from "../src/lib/fast-local-search.ts";
import { inspectInlineLinkStyles } from "../src/lib/fast-inline-colour.ts";
import { pointerNavigation } from "../src/lib/fast-pointer-navigation.ts";
import { clippedTextAtZoom } from "../src/lib/fast-resize-probes.ts";
import { contentReadingOrder, searchOrderStates } from "../src/lib/fast-search-order.ts";
import { AssessmentTimeout, loadAuditRunner, type AuditRunner, type DraftOptions } from "../src/lib/fast-runner.ts";
import { parsePdfLayout } from "../src/lib/fast-pdf-layout.ts";
import { freshImageDocumentLinks } from "../src/lib/fast-sample.ts";
import { compareNarrowControlZoom, contentDirections, hoverCheck, linkMarkers, newWindowMarkers } from "../src/lib/fast-probes.ts";
import { linkDestinations, linkPurposeContexts, sameNameSearchDestinations } from "../src/lib/fast-link-destinations.ts";
import { mediaFileReader } from "../src/lib/fast-media-evidence.ts";
import { applyFocusedRecheck, FOCUSED_REPLAY_SOURCE, newFocusedCases } from "../src/lib/fast-recheck.ts";
import type { ReplayEvidence } from "../src/lib/fast-replay.ts";
import type { Procedure } from "../src/lib/procedures.ts";
import { loadAllProcedures } from "../src/lib/procedures.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";
import type { Finding } from "../src/lib/verdict.ts";

test("the no-form-submissions scope blocks GET form delivery while ordinary reads still work", async () => {
  const received: string[] = [];
  const server = createServer((request, response) => {
    received.push(request.url ?? "");
    response.writeHead(200, { "content-type": "text/html" });
    response.end(request.url === "/" ? `<form method="get" action="/submitted">
      <label>Term <input name="term" value="test"></label><button>Search</button>
      <label>Address <input type="url" name="address" onblur="if (!this.validity.valid) { notice.textContent = 'Enter a public address'; this.form.submit(); }"></label>
      <p id="notice" role="alert"></p></form><button type="button" onclick="fetch('/read')">Read</button><a href="/view">View</a>` : "<title>View</title>");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  assert(address && typeof address !== "string");
  const browser = await launchBrowser();
  try {
    const context = await newContext(browser, { noFormSubmissions: true });
    const page = await context.newPage();
    await page.addInitScript({ path: INPAGE_PATH });
    const origin = `http://127.0.0.1:${address.port}`;
    await page.goto(origin);
    const [addressTrial] = await preSubmissionFields(page);
    assert.equal(addressTrial?.after?.valid, false);
    assert.deepEqual(addressTrial?.visibleMessages, ["Enter a public address"]);
    assert.deepEqual(addressTrial?.liveMessages, ["Enter a public address"]);
    assert.equal(await page.getByLabel("Address").inputValue(), "");
    await page.getByRole("button", { name: "Search" }).click();
    await page.getByLabel("Term").press("Enter");
    await page.locator("form").evaluate((form: HTMLFormElement) => { form.requestSubmit(); form.submit(); });
    const read = page.waitForResponse((response) => response.url() === `${origin}/read`);
    await page.getByRole("button", { name: "Read" }).click();
    await read;
    await page.getByRole("link", { name: "View" }).click();
    assert.equal(page.url(), `${origin}/view`);
    assert(received.includes("/read"));
    assert(received.includes("/view"));
    assert(!received.some((path) => path.startsWith("/submitted")));
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test("an opened overlay obscures Tab focus only when its painted layers cover the component", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>
      #target { position: absolute; inset: 20px auto auto 20px; }
      #overlay { position: fixed; inset: 10px auto auto 10px; background: white; }
      #layer { width: 240px; height: 55px; background: white; }
      </style><a id="target" href="#topic">Achterliggend onderwerp</a>
      <div id="overlay"><div id="layer"><span id="result">Zoekresultaat</span></div></div>`);
    await page.addScriptTag({ path: INPAGE_PATH });

    const covered = await tabUnderOverlay(page, "#result");
    assert.equal(covered.tabStops, 1);
    assert.equal(covered.target?.text, "Achterliggend onderwerp");
    assert.equal(covered.target?.coveredPoints, 9);
    assert.equal(covered.target?.margin?.overlaid, 9);
    assert.equal(covered.target?.margin?.boundsContained, true);
    assert.equal(covered.target?.margin?.opaque, true);

    await page.locator("#overlay").evaluate((overlay) => { overlay.style.backgroundColor = "transparent"; });
    await page.locator("#layer").evaluate((layer) => { layer.style.backgroundColor = "rgba(255,255,255,0.5)"; });
    const visible = await tabUnderOverlay(page, "#result");
    assert.equal(visible.target, null);
  } finally {
    await browser.close();
  }
});

test("table reflow records whether ordinary text fits before horizontal scrolling", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>table { min-width: 520px; }</style><main>
      <h1>Openbare aanvragen</h1><p>De inleiding gebruikt de gewone paginabreedte.</p>
      <table><tr><th>Kenmerk</th><th>Status</th></tr><tr><td>12</td><td>Ontvangen</td></tr></table>
      </main>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const { rootTableReflow, textSpacing } = await interactionTrials(page, page.url());
    assert(rootTableReflow);
    assert.equal(rootTableReflow.outsideTextMeasured, 2);
    assert.deepEqual(rootTableReflow.outsideAtStart, []);
    assert(rootTableReflow.moved.some(({ text, beforeRight, after }) => text.startsWith("De inleiding") && beforeRight <= 320 && after < 0));
    const narrow = textSpacing.find(({ width, state }) => width === 320 && state === "begintoestand");
    assert.ok(narrow?.horizontalReach?.some(({ text, rightAtStart, rightAfterScroll, to }) => text === "Ontvangen" && rightAtStart > 320 && rightAfterScroll <= 320 && to > 0));
  } finally {
    await browser.close();
  }
});

test("the copy control probe distinguishes visible text, CSS symbols and the browser name", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>
      .icon::before { content: "\\f0c5"; font-family: ExampleIconFont; }
      .caption::after { content: "Kopiëren"; }
      .caption::before { content: "Verborgen"; display: none; }
      </style><button class="copy icon" aria-label="Kopieer code"></button>
      <button class="copy caption" aria-label="Kopieer instelling">Instelling</button>`);
    const result = await copyControls(page);
    assert.equal(result.visible, 2);
    const [icon, caption] = result.names;
    assert.equal(icon?.text, "");
    assert.match(icon?.accessibility ?? "", /button "Kopieer code"/);
    assert.equal(icon?.generated[0]?.content, '"\uf0c5"');
    assert.equal(icon?.generated[0]?.fontFamily, "ExampleIconFont");
    assert.equal(caption?.text, "Instelling");
    assert.deepEqual(caption?.generated.map(({ pseudo, content }) => [pseudo, content]), [['::after', '"Kopiëren"']]);
  } finally {
    await browser.close();
  }
});

test("the interaction sweep records focus moving off-screen and clipped choices still exposed by the browser", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.addInitScript({ path: INPAGE_PATH });
    const address = "https://example.test/filters";
    await page.route(address, (route) => route.fulfill({ contentType: "text/html", body: `
      <style>
        .clipped { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
        .offscreen { position:fixed; top:-200px; left:8px; }
      </style>
      <button aria-controls="filters" aria-expanded="false" onclick="filters.hidden=false;this.setAttribute('aria-expanded','true')">Filters</button>
      <section id="filters" hidden>
        <input id="query" placeholder="Zoek in filters"
          oninput="document.querySelectorAll('.option').forEach(el => el.classList.toggle('clipped', this.value !== ''))">
        <div class="option"><input type="checkbox" id="a"><label for="a">Alpha</label></div>
        <div class="option"><input type="checkbox" id="b"><label for="b">Beta</label></div>
        <button type="button" onclick="extra.hidden=false;less.hidden=false;less.classList.remove('offscreen')">Meer (+1)</button>
        <div id="extra" hidden>Extra keuzes</div>
        <button id="less" type="button" hidden onclick="extra.hidden=true;this.classList.add('offscreen')">Minder</button>
      </section>
    ` }));
    await page.goto(address);
    const { trials } = await interactionTrials(page, address);
    const measured = trials.flatMap((trial) => "error" in trial ? [] : [trial]);
    const collapsed = measured.filter(({ action, focusMovedOffscreen }) => action.label === "Minder" && focusMovedOffscreen);
    assert.deepEqual(collapsed.map(({ width }) => width), [1280, 320]);
    assert.ok(collapsed.every(({ focusMovedOffscreen }) => focusMovedOffscreen?.key === "Enter"
      && focusMovedOffscreen.before?.inViewport && !focusMovedOffscreen.after.inViewport));
    const filtered = measured.find(({ filtered }) => filtered)?.filtered;
    assert.deepEqual(filtered?.before.visible, ["a", "b"]);
    assert.deepEqual(filtered?.after.visible, []);
    assert.deepEqual(filtered?.after.hiddenChoices, [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }]);
    assert.match(filtered?.after.accessibility ?? "", /checkbox "Alpha"/);
    assert.equal(filtered?.cuesBefore?.value, "");
    assert.equal(filtered?.cuesBefore?.placeholder, "Zoek in filters");
    assert.equal(filtered?.cuesAfter?.value, filtered?.term);
    assert.deepEqual(filtered?.cuesAfter?.labels, []);
  } finally {
    await browser.close();
  }
});

test("the interaction sweep measures separate tabs, nested choices and copy actions without submitting forms", async () => {
  const server = createServer((request, response) => {
    if (request.url === "/start") {
      response.writeHead(302, { location: "/overzicht" }).end();
      return;
    }
    if (request.url === "/bijlagen/kaart.pdf") {
      response.writeHead(404, { "content-type": "text/html" }).end("<h1>Niet gevonden</h1>");
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end(`
      <nav><a href="#" class="navbar-brand" style="font-size:20px">Producteditor</a><a href="#" title="Copy page link" onclick="document.dispatchEvent(new Event('copy'))">Vaste link</a></nav>
      <h2>Product</h2><div role="tablist"><button role="tab" aria-selected="true" aria-controls="introduction">Inleiding</button>
      <button role="tab" aria-selected="false" aria-controls="spec" onclick="document.getElementById('spec').hidden=false; this.setAttribute('aria-selected','true')">Eigenschappen</button></div>
      <section id="spec" role="tabpanel" hidden><h2>Veldwaarden</h2><p>Opgemaakt voorbeeld.</p>
        <button id="act-a" style="width:17px;height:20px;padding:0">A</button><button id="act-b" style="width:17px;height:20px;padding:0">B</button>
        <h3>Taalinstelling</h3><div><div class="field-label">Taal</div><div class="field-value"><a href="/waarden/nld">Nederlands</a></div></div>
      </section>
      <div class="tabs"><div class="tab" data-paneel="extra-tab" id="clicktab" onclick="document.getElementById('extra-tab').hidden=false">Extra tab</div></div>
      <section id="extra-tab" hidden><p><strong>Vet onderwerp</strong></p><p>Tekst onder het onderwerp.</p></section>
      <aside><button id="open-filter" aria-expanded="false" aria-controls="filter" onclick="document.getElementById('filter').hidden=false; this.setAttribute('aria-expanded','true')">Filter openen</button>
      <section id="filter" hidden><fieldset><legend>Filter</legend><input id="zoeken" placeholder="Zoek in filter">
      <button type="button" onclick="document.getElementById('opties').hidden=false">Meer (+1)</button>
      <div id="opties" hidden><input type="checkbox" id="optie" tabindex="-1"><label for="optie">Extra voorbeeld</label></div></fieldset></section></aside>
      <input type="checkbox" id="filter-locatie" style="position:absolute;width:0;height:0"
        onchange="if (location.pathname !== '/keuze') location.href='/keuze'">
      <label for="filter-locatie">Filterlocatie</label>
      <label for="notities">Notities</label><textarea id="notities">Oorspronkelijk</textarea>
      <label for="hoofdzoeken">Zoeken</label>
      <input id="hoofdzoeken" type="search" hx-get="/resultaten" hx-target="#resultaten"
        oninput="document.querySelector('#resultaten h2').textContent=this.value==='data'?'Resultaten (1)':'Resultaten (0)'">
      <section id="resultaten"><h2>Resultaten (2)</h2></section>
      <form method="post"><button aria-controls="onbekend">Verzenden</button></form>
      <main><p>Download de kaart als <a href="bijlagen/kaart.pdf">PDF</a>.</p><div class="card-grid"><div class="card"><h2>Afval</h2><p>Informatie over afval.</p></div>
        <div class="card"><h2>Nieuws</h2><p>Actuele berichten.</p></div><div class="card"><h2>Contact</h2><p>Stel uw vraag.</p></div></div></main>
      <section id="introduction" role="tabpanel"><p><strong>In het kort</strong></p><p>Beschrijving</p></section>
      <footer><div><span class="footer-title">Contact</span><p>Raadhuisplein</p></div></footer>
      <form action="/resultaten" id="zoekformulier"><input type="search" name="q"><button aria-label="Zoek op de site">Vind</button></form>
      <button type="button" aria-controls="opmerking-paneel" onclick="document.getElementById('opmerking-paneel').hidden=false">Opmerking</button>
      <section id="opmerking-paneel" hidden><label for="opmerking">Uw opmerking</label>
        <input id="opmerking" onkeydown="if(event.key==='Tab')event.preventDefault()">
        <div class="panel-close" style="display:inline-block;padding:8px" onclick="this.parentElement.hidden=true">&times;</div></section>
    `);
  });
  await new Promise<void>((complete) => server.listen(0, "127.0.0.1", complete));
  const socket = server.address();
  assert.ok(socket && typeof socket === "object");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.addInitScript({ path: INPAGE_PATH });
    const url = `http://127.0.0.1:${socket.port}/overzicht`;
    const address = `http://127.0.0.1:${socket.port}/start`;
    await page.goto(address);
    const { trials, openedZoom, searches, exits, narrow, spaced, openedUrl, initialPanels, initialTabControls, structure, filterNames } = await interactionTrials(page, address);
    assert.equal(openedUrl, url);
    assert.equal(initialPanels[0]?.visualLeads[0]?.label.text, "In het kort");
    assert.equal(structure.cardCollections[0]?.container.list, false);
    assert.equal(structure.cardCollections[0]?.unmarkedItems, 3);
    assert.deepEqual(structure.cardCollections[0]?.examples.map(({ heading }) => heading), ["Afval", "Nieuws", "Contact"]);
    assert.equal(structure.workspaceTitles[0]?.text, "Producteditor");
    assert.equal(structure.workspaceTitles[0]?.font, "20px");
    const filterGraphics = filterNames.find(({ label }) => label === "Filter openen")?.graphics;
    assert.ok(filterGraphics && filterGraphics.elementsMeasured > 0);
    assert.equal(filterGraphics.imageCount, 0);
    const filterRoute = filterNames.find(({ label, scheme }) => label === "Filter openen" && scheme === "light")?.keyboardRoute;
    assert.equal(filterRoute?.firstInsideAt, 0);
    assert.equal(filterRoute?.forward.at(-1)?.inside, false);
    assert.equal(filterRoute?.backward.at(-1)?.inside, false);
    assert.equal(filterRoute?.changedUrl, false);
    const expandedFilter = filterNames.find(({ label, scheme }) => label === "Filter openen" && scheme === "light")?.expandedChoices;
    assert.deepEqual(expandedFilter?.unvisited.map(({ label }) => label), ["Extra voorbeeld"]);
    assert.ok(expandedFilter?.pointerTargets && expandedFilter.pointerTargets.targetsMeasured > 0);
    assert.deepEqual(structure.footerLabels.map(({ tag, text, following }) => ({ tag, text, following })), [{ tag: "span", text: "Contact", following: "Raadhuisplein" }]);
    assert.deepEqual(structure.searchControls.map(({ action, field, label, accessibleLabel }) => ({ action, field, label, accessibleLabel })), [
      { action: new URL("/resultaten", url).href, field: "q", label: "Vind", accessibleLabel: "Zoek op de site" },
    ]);
    const observed = trials.filter((trial): trial is Exclude<typeof trial, { error: string }> => !("error" in trial));
    assert.ok(observed.some((trial) => trial.action.type === "copy" && trial.clipboard?.occurred));
    assert.ok(observed.some((trial) => trial.action.type === "tab" && trial.after.panel?.id === "spec" && trial.after.panel.shown));
    const specification = observed.find(({ after }) => after.panel?.id === "spec" && after.panel.shown);
    assert.equal(specification?.after.headingContext?.preceding?.text, "Product");
    assert.equal(specification?.after.headingContext?.inside[0]?.level, 2);
    assert.match(specification?.panelAccessibility ?? "", /^- tabpanel\b/);
    assert.match(specification?.openedAccessibility?.tree ?? "", /link "Nederlands"/);
    const resizedPanel = openedZoom.find(({ panel }) => panel === "spec")?.reading;
    assert.equal(resizedPanel?.zoom.width, 640);
    assert.equal(resizedPanel?.at200?.controls, 3);
    const fieldPair = specification?.after.pairs.find(({ label }) => label.text === "Taal");
    assert.equal(fieldPair?.heading?.text, "Taalinstelling");
    assert.equal(fieldPair?.links[0]?.href, "/waarden/nld");
    const trap = observed.find(({ panelExit }) => panelExit?.field.id === "opmerking")?.panelExit;
    assert.deepEqual(trap && [trap.tabStayed, trap.shiftTabStayed, trap.escapeStayed, trap.escapeClosedPanel], [true, true, true, false]);
    assert.equal(trap?.pointerClose?.closedByClick, true);
    assert.equal(trap?.pointerClose?.tabIndex, -1);
    const pointerTab = observed.find(({ action }) => action.path === "#clicktab");
    assert.equal(pointerTab?.activation, "pointer");
    assert.equal(pointerTab?.after.visualLeads[0]?.label.text, "Vet onderwerp");
    const pointerTabInitial = initialTabControls.find(({ path }) => path === "#clicktab");
    assert.equal(pointerTabInitial?.focusReached, false);
    assert.equal(pointerTabInitial?.role, null);
    assert.equal(initialTabControls.find(({ label }) => label === "Inleiding")?.visuallySelected, true);
    assert.ok(observed.some((trial) => trial.action.type === "tab" && trial.newTargetCollisions.some(({ name, neighbour }) => name === "A" && neighbour.text === "B")));
    assert.ok(observed.some((trial) => trial.action.label.includes("Meer") && trial.before.visibleChoices === 0 && trial.after.skippedChoices.some(({ id }) => id === "optie")));
    assert.ok(observed.some((trial) => trial.action.label === "Filter openen" && trial.fields?.examined));
    assert.ok(observed.some((trial) => trial.action.type === "choice" && trial.action.path === "#filter-locatie" && new URL(trial.afterUrl).pathname === "/keuze" && trial.before.document !== trial.after.document));
    assert.ok(exits.some(({ markup, receivedInput, shiftTab }) => markup.id === "notities" && receivedInput && shiftTab?.id === "filter-locatie"));
    assert.deepEqual(searches.map(({ before, after, sameDocument }) => [before.result, after.result, sameDocument]), [
      ["Resultaten (2)", "Resultaten (1)", true], ["Resultaten (1)", "Resultaten (0)", true],
    ]);
    assert.equal(await page.locator("#notities").inputValue(), "Oorspronkelijk");
    assert.ok(trials.every((trial) => trial.action.label !== "Verzenden"));
    assert.equal(narrow.width, 320);
    assert.equal(spaced.width, 320);
    const scope = { hosts: [new URL(address).host], baseUrl: address, strict: true };
    const destinations = await linkDestinations(page, scope);
    assert.deepEqual(destinations.map(({ caption, status }) => [caption, status]), [["PDF", 404]]);
    assert.deepEqual(await linkDestinations(page, { ...scope, excludedPaths: [new URL("/bijlagen", address).href] }), []);
  } finally {
    await browser.close();
    await new Promise<void>((complete) => server.close(() => complete()));
  }
});

test("target spacing accounts for a pointer-only navigation arrow and the clipped link after scrolling", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
    await page.addInitScript({ path: INPAGE_PATH });
    const html = `<!doctype html><style>
      body{margin:0} nav{display:flex;width:100%;margin-top:30px;align-items:center}
      #arrow{flex:0 0 20px;min-width:0;height:18px;pointer-events:none;opacity:0;cursor:pointer}
      #arrow::before{content:'←'} #arrow.visible{pointer-events:auto;opacity:1}
      #track{display:flex;flex:1;min-width:0;overflow-x:auto} #track a{display:block;flex:0 0 180px;height:36px}
    </style><nav><div id="arrow"></div><div id="track"><a href="#home">Start</a><a href="#more">Meer pagina’s</a></div></nav>
    <script>const track=document.getElementById('track');const arrow=document.getElementById('arrow');
      track.addEventListener('scroll',()=>arrow.classList.toggle('visible',track.scrollLeft>0));
      arrow.onclick=()=>track.scrollTo(0,0);
    </script>`;
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    await page.goto(url);
    assert.ok(!(await collidingTargets(page, true)).some(({ path }) => path === "#arrow"));
    await page.locator("#track").evaluate((element) => { element.scrollLeft = element.scrollWidth - element.clientWidth; });
    await page.locator("#arrow.visible").waitFor({ timeout: 1_000 });
    const collisions = await collidingTargets(page, true);
    assert.ok(collisions.some(({ path, neighbour }) => path === "#arrow" && neighbour.text === "Start"));
  } finally {
    await browser.close();
  }
});

test("the link-purpose reading preserves differently capitalized search and direct links", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<main><p>Volg de organisatie op <a href="https://netwerk.example/search/results/?keywords=organisatie">Netwerk</a>.</p>
      <p>Volg de organisatie op <a href="https://netwerk.example/company/organisatie/">NetWerk</a>.</p>
      <a href="https://netwerk.example/search/">Netwerk</a>
    </main><aside><span>Bewerk met <a href="https://project.example/edit/hoofdstuk">Project</a></span></aside>
      <footer><ul><li><a href="https://project.example/" aria-label="PROJECT">↗</a></li></ul></footer>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const facts = await collectFacts(page) as unknown as PageData["facts"];
    const pairs = sameNameSearchDestinations(facts.links);
    assert.equal(pairs.length, 1);
    assert.deepEqual(pairs[0]?.searches.map(({ name, context }) => [name, context]), [["Netwerk", "Volg de organisatie op Netwerk."]]);
    assert.deepEqual(pairs[0]?.direct.map(({ name, href }) => [name, href]), [["NetWerk", "https://netwerk.example/company/organisatie/"]]);
    const contexts = await linkPurposeContexts(page);
    const project = contexts.repeatedNames.find(({ name }) => name === "project");
    assert.deepEqual(project?.links.map(({ name, region, href, nearbyText, textBlock, description }) =>
      [name, region, href, nearbyText?.text, textBlock?.tag, description]), [
      ["Project", "aside", "https://project.example/edit/hoofdstuk", "Bewerk met Project", undefined, []],
      ["PROJECT", "footer", "https://project.example/", "↗", "li", []],
    ]);
  } finally {
    await browser.close();
  }
});

test("target spacing retains the pair of vertically stacked non-inline links", () => {
  const top = { tag: "a", text: "Documentatie", path: ["#doc"], box: { x: 10, y: 10, width: 94, height: 19 }, width: 94, height: 19, inlineInText: false };
  const bottom = { ...top, text: "Voorbeelden", path: ["#examples"], box: { ...top.box, y: 32 } };
  assert.equal(verticalTargetPairs([top, bottom])[0]?.centreDistance, 22);
  assert.deepEqual(verticalTargetPairs([top, { ...bottom, inlineInText: true }]), []);
  assert.deepEqual(verticalTargetPairs([top, { ...bottom, box: { ...bottom.box, y: 38 } }]), []);
});

test("target measurement counts panel choices and excludes fully clipped links", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.addInitScript({ path: INPAGE_PATH });
    const markup = `<style>.clipped{position:absolute;clip:rect(0,0,0,0);clip-path:inset(50%)}
      button{width:24px;height:24px}</style>
      <section id="filters"><button id="choice">A</button><button id="other-choice">B</button>
      <span class="clipped"><a href="#next">Volgende</a></span></section>
      <button id="outside">C</button>`;
    await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`);
    const targets = await targetsInContainer(page, "#filters");
    assert.deepEqual(targets, { targetsMeasured: 2, smallNonInline: 0, collisions: [] });
  } finally {
    await browser.close();
  }
});

test("the form probe records repeated fields and trusted paste without submitting either form", async () => {
  let submissions = 0;
  const server = createServer((request, response) => {
    if (request.method !== "GET") submissions++;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html>
      <form method="post" id="aanvraag"><div id="step1"><h2>Uw adres</h2><label>Straat <input id="street" autocomplete="address-line1"></label>
        <button type="button" onclick="document.getElementById('step1').hidden=true; document.getElementById('step2').hidden=false">Volgende stap</button></div>
        <div id="step2" hidden><h2>Factuuradres</h2><label>Straat <input id="billing"></label><button type="submit">Betalen</button></div></form>
      <form method="post"><label>Wachtwoord <input id="blocked" type="password" onpaste="event.preventDefault()"></label>
        <label>Tweede wachtwoord <input id="allowed" type="password"></label><button type="submit">Aanmelden</button></form>`);
  });
  await new Promise<void>((complete) => server.listen(0, "127.0.0.1", complete));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/`);
    const [journey] = await clientFormJourneys(page);
    const [step] = journey?.steps ?? [];
    assert.deepEqual(step?.before.fields.map(({ id, label, filled }) => [id, label, filled]), [["street", "Straat", true]]);
    assert.deepEqual(step?.after.fields.map(({ id, label, filled }) => [id, label, filled]), [["billing", "Straat", false]]);
    assert.deepEqual(step?.after.actions.map(({ label, type }) => [label, type]), [["Betalen", "submit"]]);
    const paste = await passwordPasteTrials(page);
    assert.deepEqual(paste.map(({ id, trusted, prevented, entered }) => [id, trusted, prevented, entered]), [
      ["blocked", true, true, false], ["allowed", true, false, true],
    ]);
    assert.equal(submissions, 0);
  } finally {
    await browser.close();
    await new Promise<void>((complete) => server.close(() => complete()));
  }
});

test("the selected-state reading measures the brightness of both tab backgrounds", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div role="tablist">
      <button role="tab" aria-selected="true" style="color:#fff;background:#154273">Huidig</button>
      <button role="tab" aria-selected="false" style="color:#154273;background:#fff">Andere keuze</button></div>`);
    const [measurement] = await visibleStateColors(page);
    assert.ok(measurement?.unselected && measurement.contrast);
    assert.equal(measurement.selected.name, "Huidig");
    assert.equal(measurement.unselected.name, "Andere keuze");
    assert.ok((measurement.contrast.background ?? 0) >= 3);
    assert.equal(measurement.contrast.background, measurement.contrast.foreground);
  } finally {
    await browser.close();
  }
});

test("the countdown reading records a departure from the filled form at expiry", async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (request.url === "/klaar") {
      setTimeout(() => response.end("<h1>Startpagina</h1>"), 1_200);
      return;
    }
    response.end(`<main><p>U hebt nog <span id="timer">0:04</span> seconden.</p>
      <form id="contact"><label>Naam <input id="naam" type="text"></label></form></main>
      <script>let left=4;setInterval(()=>{if(--left<=0) location.href='/klaar'; else document.getElementById('timer').textContent='0:0'+left},1000)</script>`);
  });
  await new Promise<void>((complete) => server.listen(0, "127.0.0.1", complete));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/`);
    const trial = await countdownTrial(page);
    assert.equal(trial?.before.seconds, 4);
    assert.equal(trial?.field.id, "naam");
    assert.equal(trial?.sameAddress, false);
    assert.match(trial?.destination ?? "", /\/klaar$/);
    assert.equal(trial?.syntheticElapsedSeconds, 4);
    assert.deepEqual(trial?.navigationRequests, [trial?.destination]);
    assert.deepEqual(trial?.navigationResponses, [{ url: trial?.destination, status: 200 }]);
  } finally {
    await browser.close();
    await new Promise<void>((complete) => server.close(() => complete()));
  }
});

test("the hover probe captures an inline help bubble that stays open after Escape", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>.info{position:relative}.uitleg{display:none;position:absolute;left:2px;top:16px;width:180px;background:#fff}.info:hover .uitleg{display:block}</style>
      <span class="info" role="img" tabindex="0" aria-label="Uitleg">i<span class="uitleg">Op dinsdag is de balie dicht.</span></span>
      <p>Openingstijden</p>`);
    const [trial] = await hoverCheck(page, "inline");
    assert.ok(trial);
    assert.equal(trial.tooltip.text, "Op dinsdag is de balie dicht.");
    assert.ok(trial.afterEscape.some(({ text }) => text === trial.tooltip.text));
  } finally {
    await browser.close();
  }
});

test("the inline search captures result icons and restores the original query", async () => {
  const dir = tempDir("loep-inline-search-test-");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const icon = (fill: string) => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="${fill}"/></svg>`);
    await page.setContent(`<main><section id="zoekgebied"><label for="zoek">Waar gaat dit heen?</label>
      <input type="search" id="zoek" oninput="document.getElementById('aantal').textContent=this.value?'2 resultaten':'';document.getElementById('resultaat').hidden=!this.value">
      <p role="status" id="aantal"></p><ul hidden id="resultaat">
        <li><a id="voorbeeld" href="#details">Voorbeeld</a> <img src="${icon("#327031")}"></li><li>Volgend <img src="${icon("#447e40")}"></li>
      </ul></section><a id="verder" href="#verder">Verder</a></main>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const [measurement] = await inPlaceSearchResults(page, "pa", { run: dir, page: "P01" });
    const [trial] = measurement?.trials ?? [];
    assert.deepEqual(trial?.after.notices, ["2 resultaten"]);
    assert.equal(measurement?.viewport?.width, page.viewportSize()?.width);
    assert.equal(trial?.after.items[0]?.images[0]?.alt, null);
    assert.deepEqual(trial?.after.statusRegions.map(({ role, text }) => [role, text]), [["status", "2 resultaten"]]);
    assert.ok(trial?.accessibility?.includes('link "Voorbeeld"'));
    assert.equal(trial?.keyboard?.afterInput.selector, "#zoek");
    assert.deepEqual(trial?.keyboard?.forward.map(({ selector, inside }) => [selector, inside]), [["#voorbeeld", true], ["#verder", false]]);
    assert.equal(trial?.keyboard?.backward?.selector, "#voorbeeld");
    assert.equal(trial?.zoom?.at200?.missing, 0);
    assert.deepEqual(trial?.after.items[0]?.images[0]?.colors, [[50, 112, 49]]);
    assert.ok(trial?.iconLuminance.length && trial.iconLuminance[0]!.ratio > 1 && trial.iconLuminance[0]!.ratio < 1.4);
    assert.ok(trial?.screenshot && await replayPicture(dir, trial.screenshot));
    assert.equal(await page.locator("#zoek").inputValue(), "");
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the inline link probe measures colour-only links without requiring a hover colour change", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>main{color:#1a1a1a} a{color:#154273;text-decoration:none} .bordered{border-bottom:1px solid}</style>
      <main><p>Lees ook <a href="/contact">de contactpagina</a> voor meer informatie.</p>
      <p>Zie <a class="bordered" href="/hulp">de hulppagina</a> voor uitleg.</p></main>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const { restContrasts } = await inspectInlineLinkStyles(page, undefined, false);
    assert.deepEqual(restContrasts.map(({ text, ratio, nonColourCuesFound }) => ({ text, ratio, nonColourCuesFound })), [
      { text: "de contactpagina", ratio: 1.7, nonColourCuesFound: false },
    ]);
  } finally {
    await browser.close();
  }
});

test("the pointer probe verifies the card destination and the footer scroll separately from keyboard focus", async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(request.url !== "/lijst/" ? "<h1>Bestemming</h1>" : `
      <main style="height:1300px"><div data-destination="/lijst/bericht" onclick="location.href=this.dataset.destination">
        <h2>Bericht</h2></div><div data-destination="/lijst/nieuws" onclick="location.href=this.dataset.destination"><h2>Nieuws</h2></div></main>
      <footer><a style="cursor:pointer" onclick="window.scrollTo(0,0)">Naar boven</a></footer>
    `);
  });
  await new Promise<void>((complete) => server.listen(0, "127.0.0.1", complete));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(url + "/lijst/");
    const [scroll] = await pointerNavigation(page, []);
    assert.equal(scroll?.focusReached, false);
    assert.ok(scroll && scroll.before > 0);
    assert.ok((scroll.pointer?.scroll ?? Infinity) < 2);
    assert.ok((scroll.standardScrollKey?.scroll ?? Infinity) < 2);
    const [card, sibling] = await pointerNavigation(page, [url + "/lijst/bericht"]);
    assert.equal(card?.focusReached, false);
    assert.equal(card?.pointer?.address, url + "/lijst/bericht");
    assert.equal(sibling?.pointer?.address, url + "/lijst/nieuws");
  } finally {
    await browser.close();
    await new Promise<void>((complete) => server.close(() => complete()));
  }
});

test("the reading order probe compares the search page with a result URL it links to", async () => {
  const server = createServer((request, response) => {
    const hasResult = new URL(request.url!, "http://127.0.0.1").searchParams.has("q");
    response.writeHead(200, { "content-type": "text/html" }).end(`
      <main><div style="display:flex;flex-direction:column">
        <form><input type="search" name="q"><button>Zoeken</button></form>
        <ul><li>${hasResult ? "Afvalkalender" : "Geen resultaat"}</li></ul>
        <p style="order:-1">${hasResult ? "1 resultaat" : "0 resultaten"}</p>
        <nav style="order:-1"><h2>Veel gezocht</h2><a href="?q=afval">Afval</a></nav>
      </div></main>`);
  });
  await new Promise<void>((complete) => server.listen(0, "127.0.0.1", complete));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/zoeken`;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(url);
    const [initial, result] = await searchOrderStates(page);
    assert.deepEqual(initial?.visualOrder, [2, 3, 0, 1]);
    assert.deepEqual(result?.visualOrder, initial?.visualOrder);
    assert.equal(initial?.address, url);
    assert.equal(result?.rows[1]?.text, "Afvalkalender");
    assert.equal(result?.rows[3]?.heading, "Veel gezocht");
    assert.deepEqual(result?.rows[3]?.links.map(({ name }) => name), ["Afval"]);
    assert.equal(page.url(), url);
  } finally {
    await browser.close();
    await new Promise<void>((complete) => server.close(() => complete()));
  }
});

test("the field boundary probe measures standalone filters", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent('<main style="background:white"><label for="filter">Filter</label><input id="filter" style="border:1px solid #d9d9d9;background:white"></main>');
    const rows = await formBoundaries(page);
    const field = rows.find(({ scheme }) => scheme === "light")?.examples.find(({ id }) => id === "filter");
    assert.equal(field?.region, "main");
    assert.deepEqual(field?.edge, [217, 217, 217]);
    assert.equal(Math.round((field?.borderRatio ?? 0) * 100), 141);
  } finally {
    await browser.close();
  }
});

test("the reading order probe compares headings and paragraphs inside fragment targets on a page without a main landmark", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div><h2>Inleiding</h2><p>Een beschrijving van de verschillende opslagplaatsen.</p>
      <a id="eerste"><h3>Eerste opslagplaats</h3><p>Voor gegevens die standaard worden geopend.</p></a>
      <a id="tweede"><h3>Tweede opslagplaats</h3><p>Uitleg: "Voor gegevens die een dienst op verzoek laadt."</p></a></div>`);
    const reading = await contentReadingOrder(page);
    assert.ok(reading?.treeRead);
    const rows = reading.sections[0]?.examples ?? [];
    assert.deepEqual(rows.map(({ title }) => title), ["Inleiding", "Eerste opslagplaats", "Tweede opslagplaats"]);
    for (const { treeHeadingTextAt, treeLeadTextAt } of rows) {
      assert.ok(treeHeadingTextAt !== null && treeLeadTextAt !== null && treeHeadingTextAt < treeLeadTextAt);
    }
  } finally {
    await browser.close();
  }
});

test("the resize probe compares newly clipped text with text-only scaling at the original width", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(`<main><p id="informatie" style="font:16px/20px monospace;max-height:61px;overflow:hidden">${"Naam en informatie ".repeat(18)}</p></main>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const observed = await clippedTextAtZoom(page);
    const paragraph = observed?.candidates.find(({ path }) => path[0] === "#informatie");
    assert.equal(observed?.zoom.width, 640);
    assert.ok(paragraph?.textCut?.lost);
    assert.equal(paragraph.atDefault, 16);
    assert.equal(paragraph.withStandardFontDoubled, 16);
    assert.equal(page.viewportSize()?.width, 1280);
  } finally { await browser.close(); }
});

test("the resize probe retains clamped text when scaling hides additional characters", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(`<p id="card" style="font:1.2rem/1.5 monospace;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden">${"Informatie in het zoekresultaat. ".repeat(18)}</p>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const observed = (await clippedTextAtZoom(page))?.candidates.find(({ path }) => path[0] === "#card");
    assert.ok(observed?.clippingAtDefault?.hiddenCharacters);
    assert.ok((observed.textCut?.hiddenCharacters ?? 0) > observed.clippingAtDefault.hiddenCharacters);
    assert.ok((observed.clippingWithStandardFontDoubled?.hiddenCharacters ?? 0) > observed.clippingAtDefault.hiddenCharacters);
  } finally { await browser.close(); }
});

test("the narrow zoom probe records unclipped control text and its font size in the paired baseline", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
    await page.setContent(`<style>body{background:white} button{background:#242424;color:white;font:16px/24px monospace;height:28px;width:100%;padding:0;border:0}</style>
      <button>Meld u bij de balie aan</button>`);
    const result = await compareNarrowControlZoom(page, 320);
    assert.ok(Array.isArray(result.base) && Array.isArray(result.zoom) && Array.isArray(result.largerFont));
    assert.equal(result.base[0]?.text, "Meld u bij de balie aan");
    assert.deepEqual(result.base[0]?.beyond, []);
    assert.equal(result.base[0]?.font, "16px");
    assert.equal(result.largerFont[0]?.font, "16px");
    assert.ok(result.zoom[0]?.beyond.length);
    assert.equal(result.zoom[0]?.enclosingBackground, "rgb(255, 255, 255)");
    assert.equal(result.zoom[0]?.disabled, false);
    assert.equal(page.viewportSize()?.width, 320);
  } finally { await browser.close(); }
});

test("the orientation probe finds a hidden table with the viewport width held constant", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>.hint{display:none}@media (orientation:portrait){.table{display:none}.hint{display:block}}</style>
      <main><h1>Balie</h1><p class="hint">Draai het scherm om de openingstijden te lezen.</p>
      <div class="table"><table><caption>Openingstijden</caption><tbody><tr><th>Dag</th><td>Maandag</td></tr></tbody></table></div></main>`);
    const measured = await orientation(page);
    assert.equal(measured.portrait.visibleHeadings, measured.landscape.visibleHeadings);
    assert.equal(measured.sameWidth.width, 800);
    assert.deepEqual(measured.sameWidth.hiddenInPortrait.map(({ label }) => label), ["Openingstijden"]);
    assert.deepEqual(measured.sameWidth.portraitMessages, ["Draai het scherm om de openingstijden te lezen."]);
    assert.deepEqual(measured.sameWidth.landscapeMessages, []);
  } finally { await browser.close(); }
});

test("table reading evidence reports row positions and column order", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<section><h2>Bronnen</h2><table><thead><tr><th scope="col">Prefix</th><th scope="col">URI</th></tr></thead>
      <tbody><tr><td>bron</td><td>https://voorbeeld.nl/</td></tr></tbody></table></section>
      <section hidden><table><tr><td>Verborgen</td></tr></table></section>`);
    const [table, extra] = await tableReadingOrder(page);
    assert.equal(extra, undefined);
    assert.equal(table?.heading, "Bronnen");
    assert.equal(table?.rows, 2);
    assert.equal(table?.rowsOutOfSequence, 0);
    assert.equal(table?.cellsOutOfSequence, 0);
    assert.deepEqual(table?.examples[1]?.cells.map(({ text }) => text), ["bron", "https://voorbeeld.nl/"]);
  } finally { await browser.close(); }
});

test("the anchor probe reads the browser roles of print actions and visually disabled pagination", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<main><h1>Nieuws</h1><a href="#" onclick="window.print();return false">Deze lijst afdrukken</a>
      <a class="disabled">← Vorige</a><a href="?page=2">Volgende →</a></main>`);
    const [print, previous] = await actionAnchorRoles(page);
    assert.match(print?.browserAccessibility ?? "", /link "Deze lijst afdrukken"/);
    assert.match(print?.handler ?? "", /window\.print/);
    assert.equal(previous?.disabledStyle, true);
    assert.equal(previous?.href, null);
    assert.equal(previous?.ariaDisabled, null);
    assert.doesNotMatch(previous?.browserAccessibility ?? "", /link|button/);
  } finally { await browser.close(); }
});

test("native control evidence distinguishes a browser slider from a styled pointing state", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<section style="background:black;color:white"><label>Volume <input type="range" id="native"></label>
      <label>Snelheid <input type="range" id="adjusted"></label></section><style>#adjusted:hover{accent-color:#345}</style>`);
    const [normal, adjusted] = await nativeControlStyles(page);
    assert.equal(normal?.appearance, "auto");
    assert.equal(normal?.label, "Volume");
    assert.equal(normal?.hover?.inspected, true);
    assert.deepEqual(normal?.hover?.declarations, []);
    assert.deepEqual(adjusted?.declarations, []);
    assert.ok(adjusted?.hover?.declarations.some(({ values }) => values.some(({ name }) => name === "accent-color")));
  } finally { await browser.close(); }
});

test("the keyboard walk records the control border at rest and at an actual Tab stop", async () => {
  const dir = tempDir("loep-focus-border-test-");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>body{background:white}button{border:2px solid #444;background:white;color:black}
      button:focus-visible{border-color:#abc;outline:none}</style><button>Query uitvoeren</button>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const walk = await tabWalk(page, { focusDir: dir, focusPath: "focus", fromTop: true });
    const stop = (walk.stops as PageData["tabwalk"]["stops"]).find((row) => row.text === "Query uitvoeren");
    assert.ok(stop?.clipVerified);
    assert.match(String(stop?.unfocusedBorder), /rgb\(68, 68, 68\)/);
    assert.match(JSON.stringify(stop?.borderAtFocus), /rgb\(170, 187, 204\)/);
    assert.deepEqual(walk.contextChanges, { presses: 2, popupAtPress: [], navigationAtPress: [] });
    await page.setContent(`<style>body{background:white}input{opacity:0;position:absolute;width:22px;height:22px;margin:0}
      #vakje{display:inline-block;width:22px;height:22px;border:2px solid #154273}
      input:focus-visible + #vakje{outline:3px solid #b45309;outline-offset:2px}</style>
      <label><input id="kopie" type="checkbox"><span id="vakje"></span>Kopie ontvangen</label>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const choices = await tabWalk(page, { focusDir: dir, focusPath: "focus", fromTop: true });
    const choice = (choices.stops as PageData["tabwalk"]["stops"])[0];
    assert.deepEqual(choice?.path, ["#kopie"]);
    assert.deepEqual(choice?.focusDrawnBy, ["#vakje"]);
    assert.equal(choice?.clipVerified, true);
    assert.ok((choice?.focusPixelShare ?? 0) > 0);
    assert.ok((choice?.indicatorRatio ?? 0) > 3);
    await page.setContent(`<button onfocus="window.open('about:blank')">Open</button>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const opens = await tabWalk(page, { focusDir: dir, focusPath: "focus", fromTop: true, maxStops: 1 });
    assert.deepEqual(opens.contextChanges, { presses: 1, popupAtPress: [1], navigationAtPress: [] });
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the first and reverse Tab presses measure the browser's positive tabindex order", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<button id="regular">Menu</button><button id="later" tabindex="2">Later</button><button id="earlier" tabindex="1">Earlier</button>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const forward = await focusKeySequence(page, "Tab", 3);
    assert.equal(forward.initial, null);
    const stops = forward.after.flatMap(({ focus }) => focus ? [focus] : []);
    assert.deepEqual(stops.map(({ text }) => text), ["Earlier", "Later", "Menu"]);
    const reverse = await reverseTabSample(page, stops);
    assert.equal(reverse?.initial?.text, "Later");
    assert.equal(reverse?.after[0]?.focus?.text, "Earlier");
  } finally { await browser.close(); }
});

test("the reverse Tab check distinguishes full from partial coverage by a fixed header", async () => {
  const dir = tempDir("loep-covered-reverse-tab-");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>header{position:fixed;z-index:2;inset:10px auto auto 0;width:160px;height:40px;background:#222}
      #target{position:absolute;top:18px;left:15px;height:20px}#after{position:absolute;top:70px;left:15px}</style>
      <header></header><button id="target">Afgedekt</button><button id="after">Laatste</button>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const walk = async (prefix: string) => {
      await page.locator("#after").focus();
      return (await coverWalk(page, "Shift+Tab", { max: 1, dir, relative: "terug", prefix })).stops[0];
    };
    const full = await walk("volledig");
    assert.equal(full?.coverage?.opaque, true);
    assert.equal(full?.coverage?.overlaid, 9);
    assert.deepEqual(full?.coveragePoints, { examined: 9, targetHits: 0 });
    await page.locator("header").evaluate((header) => { header.style.height = "23px"; });
    const partial = await walk("gedeeltelijk");
    assert.ok(partial?.coverage && partial.coverage.overlaid > 0 && partial.coverage.overlaid < 9);
    assert.deepEqual(partial?.coveragePoints, { examined: 9, targetHits: 3 });
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the media probe decodes actual file tracks and subtitles and reuses the recorded reading", async (context) => {
  if (!(await binary("ffmpeg")).available) return context.skip("ffmpeg is optional");
  const media = await readFile(new URL("../fixtures/src/media/raadsvergadering.b.webm", import.meta.url));
  const captions = await readFile(new URL("../fixtures/src/media/raadsvergadering.vtt", import.meta.url));
  let downloads = 0;
  const server = createServer((request, response) => {
    downloads++;
    if (request.url === "/media/video.webm") response.writeHead(200, { "content-type": "video/webm" }).end(media);
    else response.writeHead(200, { "content-type": "text/vtt" }).end(captions);
  });
  await new Promise<void>((complete) => server.listen(0, "127.0.0.1", complete));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const host = `127.0.0.1:${address.port}`;
  const dir = tempDir("loep-fast-media-test-");
  try {
    const url = `http://${host}`;
    const scope = { hosts: [host], baseUrl: url, strict: true };
    const read = mediaFileReader(dir, scope);
    const element = { frame: url, id: null, title: "", tag: "video", src: `${url}/media/video.webm`, language: "nl", nearbyText: "", nearbyLinks: [],
      tracks: [{ kind: "captions", src: `${url}/media/captions.vtt`, language: "nl", label: "Nederlands" }] };
    const [first, repeated] = await Promise.all([read(element), read(element)]);
    assert.equal(first, repeated);
    assert.equal(downloads, 2);
    assert.ok("streams" in first && first.streams && first.streams.video.length === 1);
    assert.ok(first.captions?.[0]?.cues?.length);
    assert.ok("error" in await mediaFileReader(dir, { ...scope, excludedPaths: [`${url}/media`] })(element));
    assert.equal(downloads, 2);
  } finally {
    await new Promise<void>((complete) => server.close(() => complete()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("contrast is read from the text after scrolling it away from a fixed chat button", async () => {
  const dir = tempDir("loep-fast-contrast-test-");
  const fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(dir, "access.jsonl") });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
    await page.addInitScript({ path: INPAGE_PATH });
    await page.goto(`${fixture.origins.clean}/openingstijden.html`);
    await page.getByRole("button", { name: "Weigeren", exact: true }).click();
    const place = "#inhoud > div:nth-of-type(1) > table > tbody > tr:nth-of-type(2) > td:nth-of-type(1)";
    const { measurements } = await pageContrast(page);
    const time = measurements.find(({ where, text }) => where === place && text === "9 tot 17 uur");
    assert.equal(time?.background, "#ffffff");
    assert.equal(time?.ratio, 17.4);
    assert.equal(time?.outcome, "passed");
  } finally {
    await browser.close();
    await fixture.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("nearby text colours are separated when the CSS background and both colours are painted", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<section style="padding:16px;background:#cce0f1"><h3 style="font: bold 16px Arial;color:#dee2e6">Definities lezen</h3></section>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const contrast = await pageContrast(page);
    const result = contrast.measurements.find(({ text }) => text === "Definities lezen");
    assert.equal(result?.foreground, "#dee2e6");
    assert.equal(result?.background, "#cce0f1");
    assert.equal(result?.outcome, "failed");
  } finally { await browser.close(); }
});

test("a fixed image-document sample uses the current link text and its nearby content", async () => {
  const server = createServer((request, response) => {
    assert.equal(request.url, "/artikel/");
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end('<p>Cijfers over meldingen: <a href="../kaart.png">huidig overzicht</a>.</p>');
  });
  const address = await new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => {
    resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  }));
  try {
    const url = `${address}/kaart.png`;
    const result = await freshImageDocumentLinks([{
      label: "D01", url, kind: "image", slug: "kaart", reason: "in de steekproef", bytes: null, lastModified: null,
      linkedFrom: [{ page: `${address}/artikel/`, text: "oude verwijzing" }],
    }], address);
    assert.deepEqual(result.get(url), [{ page: `${address}/artikel/`, text: "huidig overzicht", context: "Cijfers over meldingen: huidig overzicht." }]);
  } finally { await new Promise<void>((complete) => server.close(() => complete())); }
});

test("targeted review retains existing findings and requires current evidence verified independently", async () => {
  const finding: Finding = {
    titleNl: "Laag contrast", observedNl: "Eerdere meting 2:1.", impactNl: "De tekst is lastig te lezen.",
    fixNl: "Gebruik een donkerdere tekstkleur.", severity: "midden", owner: "design", component: null,
    locations: [{ page: "P01", where: "Kop", text: "Welkom" }], evidence: ["contrast"], pagesAffected: "P01",
  };
  const existing = { ...finding, key: "F1", titleNl: "Een andere kop" };
  const verdict: Assessment["final"] = { criterion: "1.4.3", rule: "1.4.3", outcome: "failed", summaryNl: "Voldoet niet.", observations: [], missingNl: [], findings: [existing] };
  const check = { outcome: true, contradicted: false, rejected: [], contradictions: [], seconds: 0, usage: null };
  const previous: Assessment = { first: verdict, final: verdict, check, modelSeconds: 0, usage: [] };
  const cases = ["matched", "uncited", "covered", "rejected"].map((id) => ({
    candidate: id, hypothesis: "De eerdere meting is een aanknopingspunt.", findingId: id, finding,
    measured: [{ ref: id + "-ref", page: "P01", unchanged: false, result: { ratio: 2.4 } }],
  }));
  const independentlyChecked: string[] = [];
  const runner: AuditRunner = {
    async draft<T>(_instructions: string, input: string) {
      const { hypothesis: { candidate } } = JSON.parse(input);
      return { value: { status: candidate === "covered" ? "alreadyCovered" : "confirmed", reasonNl: "Actueel contrast 2,4:1.", refs: [candidate === "uncited" ? "unknown" : candidate + "-ref"] } as T, seconds: 1, usage: null };
    },
    async decide(input) {
      const matched = input.includes("matched-ref");
      independentlyChecked.push(matched ? "matched" : "rejected");
      return { value: [{ type: "choice", name: "outcome", choice: matched ? "confirmed" : "insufficient", confidence: .9 }], seconds: 1, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.4.3")!;
  const reviewed = await applyFocusedRecheck(".", runner, procedure, {
    context: { fullInventoryCounts: {}, failedPages: [] }, sources: [{ ref: FOCUSED_REPLAY_SOURCE, data: cases }],
    scope: [{ label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" }], trimmed: false,
  }, previous);
  assert.deepEqual(reviewed.final.findings.map(({ key, observedNl }) => [key, observedNl]), [["F1", "Eerdere meting 2:1."], ["G1", "Actueel contrast 2,4:1."]]);
  assert.deepEqual(reviewed.final.findings[1]?.evidence, [FOCUSED_REPLAY_SOURCE, "hermeting/matched-ref"]);
  assert.deepEqual(reviewed.recheck?.map(({ status }) => status), ["confirmed", "insufficient", "alreadyCovered", "insufficient"]);
  assert.deepEqual(independentlyChecked.sort(), ["matched", "rejected"]);
});

test("additional targeted cases reuse earlier reviews only when their evidence is unchanged", () => {
  const first: ReplayEvidence["criteria"][string][number] = { candidate: "Eerste", findingId: "first", hypothesis: "Eerder gezien", measured: [] };
  const next = { ...first, candidate: "Tweede", findingId: "next" };
  const reviews = [{ id: "first", status: "confirmed" as const, refs: [], reasonNl: "Eerder gecontroleerd" }];
  assert.deepEqual(newFocusedCases([first], [first, next], reviews), [next]);
  assert.equal(newFocusedCases([first], [{ ...first, hypothesis: "Ander bewijs" }, next], reviews), null);
  assert.equal(newFocusedCases([first], [next], reviews), null);
});

test("targeted review adds site evidence to an existing finding and keeps observations out of the findings", async () => {
  const finding: Finding = {
    key: "F1", titleNl: "Laag contrast", observedNl: "Eerste vindplaats.", impactNl: "Tekst is lastig leesbaar.", fixNl: "Verhoog het contrast.",
    severity: "midden", owner: "design", component: null, locations: [{ page: "P01", where: "Kop" }], evidence: ["contrast"], pagesAffected: "P01",
  };
  const measure = (ref: string) => ({ ref, page: "P02", url: "https://voorbeeld.nl/voorbeeld", width: 1280, scheme: "light", command: "contrast", state: [], target: null });
  const supplementary = { ...finding, locations: [{ page: "P02", where: "Zoekveld" }] };
  const cases: ReplayEvidence["criteria"][string] = [
    { candidate: "Nog een vindplaats", findingId: "eerste", reviewId: "eerste-aanvulling", extendFinding: "F1", hypothesis: "Zoekveld bij focus", finding: supplementary, measured: [measure("focus-ref")] },
    { candidate: "Uitzondering", findingId: "tweede", reviewId: "tweede-aanvulling", recordObservation: true, hypothesis: "Hoog contrast in rust", finding: supplementary, measured: [measure("rust-ref")] },
  ];
  const verdict: Assessment["final"] = { criterion: "1.4.3", rule: "1.4.3", outcome: "failed", summaryNl: "Voldoet niet.", observations: [], findings: [finding] };
  const check = { outcome: true, contradicted: false, rejected: [], contradictions: [], seconds: 0, usage: null };
  const runner: AuditRunner = {
    async draft<T>(_instructions: string, input: string) {
      const { measured: [{ ref }] } = JSON.parse(input);
      return { value: { status: ref === "focus-ref" ? "alreadyCovered" : "observed", reasonNl: "Actuele meting.", refs: [ref] } as T, seconds: 1, usage: null };
    },
    async decide() {
      return { value: [{ type: "choice", name: "outcome", choice: "confirmed", confidence: .9 }], seconds: 1, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.4.3")!;
  const reviewed = await applyFocusedRecheck(".", runner, procedure, {
    context: { fullInventoryCounts: {}, failedPages: [] }, sources: [{ ref: FOCUSED_REPLAY_SOURCE, data: cases }],
    scope: [{ label: "P02", url: "https://voorbeeld.nl/voorbeeld", title: "Voorbeeld" }], trimmed: false,
  }, { first: verdict, final: verdict, check, modelSeconds: 0, usage: [] });
  assert.deepEqual(reviewed.final.findings.map(({ key, pagesAffected, evidence }) => [key, pagesAffected, evidence]), [["F1", "P01, P02", ["contrast", FOCUSED_REPLAY_SOURCE, "hermeting/focus-ref"]]]);
  assert.deepEqual(reviewed.final.observations.map(({ evidence }) => evidence), [[FOCUSED_REPLAY_SOURCE, "hermeting/rust-ref"]]);
  assert.deepEqual(reviewed.recheck?.map(({ id, findingId, status }) => [id, findingId, status]), [
    ["eerste-aanvulling", "eerste", "confirmed"], ["tweede-aanvulling", "tweede", "observed"],
  ]);
});

test("the fast audit loads a caller-supplied assessment adapter and hashes its settings", async () => {
  const tmp = tempDir("loep-assessment-adapter-");
  try {
    const adapter = (revision: string) => `export default async ({ cwd }) => ({
      revision: ${JSON.stringify(revision)}, capabilities: { evidence: true },
      async draft(_, input, schema, options) { return { value: { cwd, input, role: options.role }, seconds: 0, usage: null }; },
      async decide() { return { value: [], seconds: 0, usage: null }; },
    });`;
    const one = join(tmp, "adapter.mjs");
    const two = join(tmp, "updated.mjs");
    await Promise.all([writeFile(one, adapter("test revision")), writeFile(two, adapter("updated revision"))]);
    const { runner, checkpoint } = await loadAuditRunner(one);
    const draft = await runner.draft("", "test input", {}, { role: "planning" });
    assert.deepEqual(draft.value, { cwd: process.cwd(), input: "test input", role: "planning" });
    assert.equal(runner.capabilities?.evidence, true);
    assert.match(checkpoint, /^[a-f0-9]{64}$/);
    assert.equal((await loadAuditRunner(one)).checkpoint, checkpoint);
    assert.notEqual((await loadAuditRunner(two)).checkpoint, checkpoint);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("PDF position evidence retains links and source order even without a tag tree", () => {
  const pages = parsePdfLayout(`<pdf2xml><page number="1" width="900" height="500">
    <fontspec id="0" size="18" family="DejaVu" color="#3478ff" />
    <text top="120" left="310" width="50" height="15" font="0"><a href="https://voorbeeld.nl/">SKOS</a></text>
    <text top="100" left="280" width="90" height="14" font="0">Definiëren begrippen</text>
  </page></pdf2xml>`);
  assert.equal(pages.length, 1);
  const [link, label] = pages[0]!.rows;
  assert.deepEqual(link, { text: "SKOS", top: 120, left: 310, width: 50, height: 15, colour: "#3478ff", fontSizePt: 6, fontFamily: "DejaVu", hrefs: ["https://voorbeeld.nl/"] });
  assert.equal(label?.text, "Definiëren begrippen");
});

test("generated link icons include background images and distinct styles after repeated links", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>.common::before { content: "A" }
      .mandatory::before { content: ""; display:inline-block; width:12px; height:12px; background-image:url('/icon.svg') }</style>
      <main>${'<a class="common" href="#">Een afspraak</a>'.repeat(30)}
      <p>Legenda: verplicht</p><a class="mandatory" href="#spec">Standaard</a>
      <section id="details"><h2><a class="mandatory" target="_blank" href="#resultaat">Dataset</a></h2></section></main>`);
    const result = await linkMarkers(page);
    assert.equal(result.generated.find(({ context }) => context === "Een afspraak")?.count, 30);
    assert.match(result.generated.find(({ context }) => context === "Standaard")?.graphic ?? "", /icon\.svg/);
    assert.deepEqual(result.legend, ["Legenda: verplicht"]);
    const [external] = await newWindowMarkers(page, "#details");
    assert.equal(external?.heading, "h2");
    assert.equal(external?.text, "Dataset");
    assert.match(external?.browserAccessibility ?? "", /link "Dataset"/);
    assert.match(external?.graphic.source ?? "", /icon\.svg/);
  } finally {
    await browser.close();
  }
});

test("The assessment reads captured evidence relative to the run and rejects files outside it", async () => {
  const tmp = tempDir("loep-fast-evidence-");
  try {
    const dir = join(tmp, "run");
    const pageDir = "pages/example";
    await mkdir(join(dir, pageDir), { recursive: true });
    await writeFile(join(dir, pageDir, "text.txt"), "De originele paginatekst staat in de run.");
    await writeFile(join(dir, pageDir, "facts.json"), '{"name":"Ga verder"}');
    await mkdir(join(dir, "site-states/example"), { recursive: true });
    await writeFile(join(dir, "site-states/example/zoom200.json"), '{"viewport":640}');
    await writeFile(join(tmp, "outside.png"), "outside evidence");
    await symlink(join(tmp, "outside.png"), join(dir, pageDir, "screenshot-light.png"));
    await writeFile(join(dir, pageDir, "screenshot-dark.png"), "inside evidence");
    const picture = { path: join(pageDir, "screenshot-dark.png"), sha256: sha256("inside evidence") };
    assert.match(await replayPicture(dir, picture) ?? "", /^data:image\/png;base64,/);
    await writeFile(join(dir, "measurement.jpg"), "recorded photo");
    assert.match(await replayPicture(dir, { path: "measurement.jpg", sha256: sha256("recorded photo") }) ?? "", /^data:image\/jpeg;base64,/);
    assert.equal(await replayPicture(dir, { ...picture, sha256: sha256("another image") }), null);
    assert.equal(await replayPicture(dir, { path: join(pageDir, "screenshot-light.png"), sha256: sha256("outside evidence") }), null);
    const url = "https://voorbeeld.nl/";
    // This fixture supplies the archive paths and labels used by the evidence reader.
    const run = {
      dir, pages: [{ label: "P01", dir: pageDir, item: { url } }],
      siteStates: { states: [{ id: "example", reached: true, url, files: { zoom200: "site-states/example/zoom200.json" } }] },
    } as unknown as RunData;
    const dossier = { context: {}, sources: [], scope: [], trimmed: false };
    const lookup = evidenceLookup(run, { id: "1.1.1" } as Procedure, dossier);
    const result = await lookup.read({ requests: [
      { source: "paginatekst", page: "P01" },
      { source: "pagina:elementen", page: "P01" },
      { source: "beeld:1", page: "P01" },
      { source: "toestand:example:zoom200.json", page: "P01" },
      { source: "paginatekst", page: "P02" },
    ] });
    assert.equal(result.length, 4);
    assert.match(JSON.stringify(result[0]), /De originele paginatekst staat in de run/);
    assert.match(JSON.stringify(result[1]), /Ga verder/);
    assert.match(JSON.stringify(result[2]), /niet opgenomen in deze run/);
    const reverse = evidenceLookup(run, { id: "2.4.11" } as Procedure, { ...dossier, sources: [{ ref: "focusObscurationReadings", data: {
      backward: [{ page: "P01", width: 320, walk: { stops: [{ index: 1, screenshot: picture.path, text: "Vorige", coverage: { opaque: true, points: 9, overlaid: 9 } }] } }],
    } }] });
    assert.match(await reverse.priority(), /Shift\+Tab 2.*320px.*Vorige/);
    assert.equal(reverse.images().length, 1);
    assert.match(reverse.summary(), /SHA-256/);
    assert.match(JSON.stringify(result[3]), /640/);
    assert.equal(lookup.images().length, 0);
    await mkdir(join(dir, pageDir, "probes"));
    await writeFile(join(dir, pageDir, "probes/portrait.png"), "captured portrait image");
    const orientation = evidenceLookup(run, { id: "1.3.4" } as Procedure, dossier);
    const images = await orientation.read({ requests: [
      { source: "beeldbestand", page: "P01", query: `${pageDir}/probes/portrait.png` },
      { source: "beeldbestand", page: "P01", query: `${pageDir}/probes/portrait.png` },
      { source: "beeldbestand", page: "P01", query: `${pageDir}/screenshot-light.png` },
      { source: "beeldbestand", page: "P01", query: "../outside.png" },
    ] });
    assert.equal(images.filter(({ type }) => type === "inputImage").length, 1);
    assert.equal(orientation.images().length, 1);
    assert.match(JSON.stringify(images), /Staande weergave/);
    assert.match(JSON.stringify(images), /niet tussen de opgenomen beelden/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("a reassessment retains a finding the independent check already accepted", async () => {
  const finding = (titleNl: string) => ({
    titleNl, observedNl: "Gemeten contrast onder de drempel.", impactNl: "De tekst is lastig te lezen.", fixNl: "Gebruik een donkerdere tekstkleur.",
    severity: "middel", owner: "design", component: null, locations: [{ page: "P01", where: titleNl, text: titleNl }], evidence: ["contrast"],
  });
  let draft = 0;
  let check = 0;
  const runner: AuditRunner = {
    capabilities: { evidence: true, images: true },
    async draft<T>(_instructions: string, input: string) {
      if (draft === 0) assert.match(input, /Een niet aangehaalde meting/);
      else {
        assert.doesNotMatch(input, /Een niet aangehaalde meting|Andere pagina/);
        assert.match(input, /Gemeten op de genoemde pagina/);
        assert.match(input, /Tweede/);
        assert.match(input, /F2: De donkere ondergrond ontbreekt/);
      }
      const findings = ++draft === 1 ? [finding("Eerste"), finding("Tweede")] : [finding("Tweede herzien")];
      return { value: { outcome: "failed", summaryNl: "Voldoet niet.", missingNl: [], observations: [], findings } as T, seconds: 0, usage: null };
    },
    async decide(input, questions) {
      check++;
      assert.match(input, /Gemeten op de genoemde pagina|Bevinding voor beide pagina's/);
      assert.doesNotMatch(input, /Andere pagina/);
      return { value: questions.map(({ name }) => check === 1 && name === "f1"
        ? { type: "choice", name, choice: "insufficient", reason: "De donkere ondergrond ontbreekt." }
        : { type: "choice", name, choice: "supported" }), seconds: 0, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.4.3")!;
  const result = await assessCriterion(runner, procedure, {
    context: { fullInventoryCounts: {}, failedPages: [] },
    sources: [
      { ref: "contrast", data: { rows: [
        { page: "P01", reading: "Gemeten op de genoemde pagina" },
        { page: "P02", reading: "Andere pagina" },
        { pages: "P01,P02", reading: "Bevinding voor beide pagina's" },
      ] } },
      { ref: "inventory", data: "Een niet aangehaalde meting" },
    ],
    scope: [
      { label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" },
      { label: "P02", url: "https://voorbeeld.nl/tweede", title: "Tweede pagina" },
    ], trimmed: false,
  });
  assert.equal(result.final.outcome, "failed");
  assert.deepEqual(result.final.findings.map(({ key, titleNl }) => [key, titleNl]), [["F1", "Eerste"], ["F2", "Tweede herzien"]]);
});

test("the same criterion outcome cannot confirm a different finding with insufficient proof", async () => {
  let draft = 0;
  const runner: AuditRunner = {
    async draft<T>() {
      const titleNl = ++draft === 1 ? "Oorspronkelijke plaats" : "Andere plaats";
      const finding = { titleNl, observedNl: "Mogelijke afwijking.", impactNl: "Moeilijk leesbaar.",
        fixNl: "Pas de tekstkleur aan.", severity: "midden", owner: "design", component: null,
        locations: [{ page: "P01", where: titleNl, text: titleNl }], evidence: ["contrast"] };
      return { value: { outcome: "failed", summaryNl: "Voldoet niet.", observations: [], missingNl: [], findings: [finding] } as T, seconds: 0, usage: null };
    },
    async decide(_input, questions) {
      return { value: questions.map(({ name }) => name === "outcome"
        ? { type: "choice", name, choice: "supported" }
        : { type: "choice", name, choice: "insufficient", reason: "Het gemeten contrastpaar ontbreekt." }), seconds: 0, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.4.3")!;
  const result = await assessCriterion(runner, procedure, {
    context: { fullInventoryCounts: {}, failedPages: [] },
    sources: [{ ref: "contrast", data: [{ page: "P01", needsComparison: true }] }],
    scope: [{ label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" }], trimmed: false,
  });
  assert.equal(result.first.outcome, "failed");
  assert.equal(result.final.outcome, "cantTell");
  assert.deepEqual(result.final.findings, []);
  assert.deepEqual(result.final.missingNl, ["veegronde mist: Andere plaats: Het gemeten contrastpaar ontbreekt."]);
});

test("parsing uses measured HTML and data response formats, keeping Markdown open", async () => {
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "4.1.1")!;
  const formats = [{ page: "P01", category: "markup" }, { page: "P02", category: "data" }];
  const scope = [
    { label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" },
    { label: "P02", url: "https://voorbeeld.nl/gegevens", title: "Gegevens" },
  ];
  const context = { fullInventoryCounts: {}, failedPages: [] };
  let drafts = 0;
  const runner: AuditRunner = {
    async draft<T>() {
      drafts++;
      return { value: { outcome: "cantTell", summaryNl: "Markdown vraagt beoordeling.", observations: [], missingNl: ["mens nodig: Markdown"], findings: [] } as T, seconds: 1, usage: null };
    },
    async decide(_input, questions) {
      return { value: questions.map(({ name }) => ({ type: "choice", name, choice: "supported" })), seconds: 1, usage: null };
    },
  };
  const assess = (markdown: string[], missingPages = 0) => assessCriterion(runner, procedure, {
    context, scope, trimmed: false, sources: [{ ref: "parsingFormats", data: { formats, missingPages, markdown, unavailableDocuments: ["D01"] } }],
  });
  const complete = await assess([]);
  assert.equal(complete.final.outcome, "passed");
  assert.match(complete.final.summaryNl, /zonder opmaaktaal \(P02\)/);
  assert.match(complete.final.summaryNl, /1 niet-ingelezen document staat/);
  assert.equal(drafts, 0);
  assert.equal((await assess(["D02"])).final.outcome, "cantTell");
  assert.equal((await assess([], 1)).final.outcome, "cantTell");
  assert.equal(drafts, 2);
});

test("repeated heading sequences keep both the chapter and the marked parent heading", () => {
  const chapter = (title: string, text: string) => `<section><h1>${title}</h1><div><h1>Diagram</h1></div>
    <h2>Beschrijving</h2><p>${text}</p><h2>Kenmerken</h2><p>Onderdeel</p><h2>Relaties</h2><p>Inhoud</p></section>`;
  const details = contentDirections(parseDocument(`<main>${chapter("Eerste", "Gegevens delen")}${chapter("Tweede", "Gegevens herleiden")}
    <h2 id="bijlage-1">Bijlage 1</h2><h3>Ouder beleid</h3><p>Dit beleid staat hier ter vergelijking.</p>
    <h2>Slot</h2><p>Dit is alleen het slot.</p></main>`));
  assert.deepEqual(details.sectionSeries[0]?.map(({ section, rows }) => [section, rows[0]?.outlinedParent, rows[0]?.next]), [
    ["Eerste", "Diagram", "Gegevens delen"], ["Tweede", "Diagram", "Gegevens herleiden"],
  ]);
  assert.deepEqual(details.generic.map(({ id, subheading, firstParagraph }) => [id, subheading, firstParagraph]), [
    ["bijlage-1", "Ouder beleid", "Dit beleid staat hier ter vergelijking."],
  ]);
});

test("dense criteria independently retain an extra supported finding", async () => {
  const groupedSources: string[][] = [];
  const runner: AuditRunner = {
    async draft<T>(_instructions: string, input: string, _schema: object, options?: DraftOptions) {
      if (options?.role === "screening") {
        const { sources } = JSON.parse(input) as { sources: { ref: string }[] };
        const refs = sources.map(({ ref }) => ref);
        groupedSources.push(refs);
        const sample = { locationNl: "Voorbeeld", evidenceNl: "Gemeten toestand." };
        return { value: { candidates: [
          { ...sample, page: "P01", source: refs[0] },
          { ...sample, page: "P99", source: refs[0], locationNl: "Buiten de steekproef" },
          { ...sample, page: "P01", source: "bestaatNiet", locationNl: "Onbekende bron" },
        ] } as T, seconds: 1, usage: null };
      }
      if (_instructions.startsWith("Controleer de resterende meetpunten")) {
        return { value: { edits: [{ existing: null, finding: {
          titleNl: "Extra probleem", observedNl: "Een volgende proef toont de afwijking.", impactNl: "Bediening is lastig.",
          fixNl: "Geef de bediening een duidelijke naam.", severity: "midden", owner: "techniek", component: null,
          locations: [{ page: "P01", where: "Voorbeeld", text: "Voorbeeld" }], evidence: ["measuredInteractions"],
        } }] } as T, seconds: 1, usage: null };
      }
      const shortlist = input.slice(input.indexOf("Per groep geïndexeerde kandidaten"));
      assert.match(shortlist, /measuredFormStructure/);
      assert.match(shortlist, /measuredInteractions/);
      assert.doesNotMatch(shortlist, /Buiten de steekproef|Onbekende bron/);
      return { value: { outcome: "cantTell", summaryNl: "Er ontbreekt bewijs.", missingNl: ["veegronde mist: een andere toestand."], observations: [], findings: [] } as T, seconds: 2, usage: null };
    },
    async decide(_input, questions) {
      return { value: questions.map(({ name }) => ({ type: "choice", name, choice: "supported" })), seconds: 1, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.3.1")!;
  const result = await assessCriterion(runner, procedure, {
    context: { fullInventoryCounts: {}, failedPages: [] },
    sources: [
      { ref: "measuredFormStructure", data: "a".repeat(45_000) },
      { ref: "measuredInteractions", data: { examples: { tab: "b".repeat(45_000) } } },
    ],
    scope: [{ label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" }], trimmed: false,
  });
  assert.deepEqual(groupedSources, [["measuredFormStructure"], ["measuredInteractions"]]);
  assert.equal(result.first.outcome, "cantTell");
  assert.equal(result.final.outcome, "failed");
  assert.deepEqual(result.final.findings.map(({ titleNl, evidence }) => [titleNl, evidence]), [["Extra probleem", ["measuredInteractions"]]]);
  assert.equal(result.modelSeconds, 6);
});

test("large assessments verify each finding independently in bounded batches", async () => {
  const refs = ["contrast", "hoverReadings", "focusReadings", "darkReadings"];
  const findings = Array.from({ length: 10 }, (_, index) => ({
    titleNl: `Defect ${index + 1}`, observedNl: "Gemeten contrast onder de drempel.", impactNl: "Slecht leesbare tekst.", fixNl: "Verhoog het contrast.",
    severity: "midden", owner: "design", component: null, locations: [{ page: "P01", where: `Voorbeeld ${index + 1}`, text: "Voorbeeld" }],
    evidence: [refs[Math.floor(index / 4)]!],
  }));
  findings.push({ ...findings[0]!, titleNl: "Apart groot bewijs", evidence: [refs[3]!] });
  const batches: string[][] = [];
  const reviewInputs: string[] = [];
  const runner: AuditRunner = {
    capabilities: { evidence: true, images: true },
    async draft<T>() {
      return { value: { outcome: "failed", summaryNl: "Voldoet niet.", missingNl: [], observations: [], findings } as T, seconds: 0, usage: null };
    },
    async decide(input, questions) {
      batches.push(questions.map(({ name }) => name));
      reviewInputs.push(input);
      return { value: questions.map(({ name }) => ({ type: "choice", name, choice: "supported" })), seconds: 0, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.4.3")!;
  const result = await assessCriterion(runner, procedure, {
    context: { fullInventoryCounts: {}, failedPages: [] }, sources: [
      { ref: "contrast", data: {} }, { ref: "hoverReadings", data: "small hover reading" }, { ref: "focusReadings", data: "small focus reading" },
      { ref: "darkReadings", data: "large dark reading ".repeat(2_100) }, { ref: "irrelevant", data: "Unrelated sentinel" },
    ],
    scope: [{ label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" }], trimmed: false,
  });
  assert.deepEqual(batches, [["outcome", "f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7"], ["f8", "f9"], ["f10"]]);
  assert.match(reviewInputs[0]!, /small hover reading/);
  assert.doesNotMatch(reviewInputs[0]!, /small focus reading|large dark reading/);
  assert.match(reviewInputs[1]!, /small focus reading/);
  assert.doesNotMatch(reviewInputs[1]!, /large dark reading/);
  assert.ok(reviewInputs.every((input) => !input.includes("Unrelated sentinel")));
  assert.equal(result.final.findings.length, findings.length);
});

test("partition review combines a confirmed duplicate and retains a different failure on the same field", async () => {
  const [semantic, form] = ["metadataLabelRelationships", "measuredFormStructure"];
  const finding = (titleNl: string, evidence: string, text: string) => ({
    titleNl, observedNl: titleNl, impactNl: "De relatie gaat verloren.", fixNl: titleNl,
    severity: "midden", owner: "techniek", component: null,
    locations: [{ page: "P01", where: "Veld #tijdsgrens", text }], evidence: [evidence],
  });
  const runner: AuditRunner = {
    async draft<T>(_instructions: string, input: string) {
      const findings = input.includes(`"ref":"${semantic}"`) ? [
        finding("Eenheid is niet gekoppeld", semantic, "milliseconden"),
        finding("Veld valt buiten de benoemde groep", semantic, "Wachttijd"),
      ] : [finding("De eenheid milliseconden mist een relatie", form, "Wachttijd in milliseconden")];
      return { value: { outcome: "failed", summaryNl: "Voldoet niet.", missingNl: [], observations: [], findings } as T, seconds: 1, usage: null };
    },
    async decide(_input, questions) {
      return { value: questions.map(({ name }) => ({ type: "choice", name, confidence: 1,
        choice: name === "overlap_0_2" ? "second" : name.startsWith("overlap_") ? "separate" : "supported" })), seconds: 1, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.3.1")!;
  const result = await assessPartitionedEvidence(runner, procedure, {
    context: { fullInventoryCounts: {}, failedPages: [] }, scope: [{ label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" }], trimmed: false,
    sources: [{ ref: semantic, data: "a".repeat(100_000) }, { ref: form, data: "b".repeat(100_000) }],
  });
  assert.deepEqual(result?.final.findings.map(({ titleNl, evidence, locations }) => [titleNl, evidence, locations.length]), [
    ["De eenheid milliseconden mist een relatie", [form, semantic], 2],
    ["Veld valt buiten de benoemde groep", [semantic], 1],
  ]);
  assert.ok(result);
  const ordinary = await reviewAssessmentOverlaps(runner, { ...result, final: { ...result.first, summaryNl: "Er zijn 3 bevindingen." } });
  assert.equal(ordinary.final.summaryNl, "Er zijn 2 bevindingen.");
  assert.deepEqual(ordinary.final.findings, result.final.findings);
});

test("a timed-out partition is retried without discarding independently verified findings", async () => {
  const drafts: string[] = [];
  const finding = { titleNl: "Afbeelding zonder beschrijving", observedNl: "De inhoudelijke afbeelding heeft geen tekstalternatief.",
    impactNl: "De afbeelding wordt niet beschreven.", fixNl: "Beschrijf de informatie in de afbeelding.",
    severity: "midden", owner: "content", component: null, locations: [{ page: "P01", where: "Hoofdinhoud" }], evidence: ["images"] };
  const runner: AuditRunner = {
    async draft<T>(_instructions: string, input: string) {
      if (input.includes('"ref":"newWindowLinkIcons"')) {
        drafts.push("links");
        throw new AssessmentTimeout();
      }
      drafts.push("images");
      return { value: { outcome: "failed", summaryNl: "Voldoet niet.", observations: [], missingNl: [], findings: [finding] } as T, seconds: 1, usage: null };
    },
    async decide(_input, questions) {
      return { value: questions.map(({ name }) => ({ type: "choice", name, choice: "supported" })), seconds: 1, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.1.1")!;
  const assessed = await assessPartitionedEvidence(runner, procedure, {
    context: {}, sources: [{ ref: "images", data: "x".repeat(181_000) }, { ref: "newWindowLinkIcons", data: "Een link met een pictogram." }],
    scope: [{ label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" }], trimmed: false,
  });
  assert.deepEqual(drafts.sort(), ["images", "links", "links"]);
  assert.deepEqual(assessed?.final.findings.map(({ titleNl }) => titleNl), [finding.titleNl]);
  assert.match(assessed?.final.missingNl?.join(" ") ?? "", /newWindowLinkIcons.*niet worden afgerond/);
});

test("contrast reviews keep the same colour pair together across interaction states", async () => {
  const failed = Array.from({ length: 25 }, (_, index) => ({ foreground: `#1111${index.toString(16).padStart(2, "0")}`, background: "#224422", required: 4.5 }));
  const hover = { ...failed[3], trigger: "hover" };
  const drafts: string[] = [];
  const runner: AuditRunner = {
    capabilities: { evidence: true, images: true },
    async draft<T>(_instructions: string, input: string) {
      drafts.push(input);
      const finding = { titleNl: "Onvoldoende contrast", observedNl: "De verhouding ligt onder de drempel.", impactNl: "Moeilijk te lezen.", fixNl: "Pas de tekstkleur aan.",
        severity: "midden", owner: "design", component: null, locations: [{ page: "P01", where: "Link", text: "Voorbeeld" }], evidence: ["contrast"] };
      return { value: { outcome: "failed", summaryNl: "Voldoet niet.", missingNl: [], observations: [], findings: [finding] } as T, seconds: 0, usage: null };
    },
    async decide(_input, questions) {
      return { value: questions.map(({ name }) => ({ type: "choice", name, choice: "supported" })), seconds: 0, usage: null };
    },
  };
  const procedure = loadAllProcedures().procedures.find(({ id }) => id === "1.4.3")!;
  const result = await assessTextContrast(runner, procedure, {
    context: {}, sources: [{ ref: "contrast", data: { failed, hoverAndFocus: { failed: [hover] }, states: [{ failedDark: [failed[3]] }] } }],
    scope: [{ label: "P01", url: "https://voorbeeld.nl/", title: "Voorbeeld" }], trimmed: false,
  });
  assert.equal(drafts.length, 2);
  assert.equal(drafts.filter((input) => input.includes('"foreground":"#111103"')).length, 1);
  assert.equal(drafts.find((input) => input.includes('"trigger":"hover"'))?.match(/"foreground":"#111103"/g)?.length, 3);
  assert.deepEqual(result?.final.findings.map(({ key }) => key), ["F1", "F2"]);
});

test("the narrow navigation probe measures the panel field and the field in its toggle's form", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    await page.setContent(`<nav aria-label="Sectie">
      <form><label for="sidebar">Doorzoek de sectie</label><input id="sidebar" type="search">
      <button type="button" aria-controls="section" aria-expanded="false" onclick="section.hidden = !section.hidden; this.setAttribute('aria-expanded', String(!section.hidden))">Menu</button></form>
      <div id="section" hidden><label for="zoek">Doorzoek de site</label><input id="zoek" type="search" value="loep"><a href="#inhoud">Inhoud</a></div>
    </nav><label for="global">Algemeen zoeken</label><input id="global" type="search">`);
    const panels = await expandedNavigation(page);
    assert.equal(panels.length, 1);
    const panel = panels[0]!;
    assert.ok("fields" in panel && panel.fields);
    assert.match(panel.accessibility, /button "Menu" \[expanded\]/);
    assert.equal(panel.fields.examined, 2);
    assert.deepEqual(panel.fields.rows.map(({ typed }) => typed?.labels), [["Doorzoek de sectie"], ["Doorzoek de site"]]);
    const field = panel.fields.rows[1]!;
    assert.ok(field.typed);
    assert.equal(field.before?.value, "loep");
    assert.notEqual(field.typed.value, field.before?.value);
    assert.deepEqual(field.typed.labels, ["Doorzoek de site"]);
    assert.equal(field.afterTab?.text, "Inhoud");
    assert.equal(field.changedUrl, false);
    assert.equal(await page.locator("#zoek").inputValue(), "loep");
    assert.equal(await page.locator("#section").isVisible(), false);
  } finally {
    await browser.close();
  }
});

test("the narrow navigation probe records an inoperative toggle whose target is absent", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    await page.setContent(`<nav><button type="button" aria-controls="missing" aria-expanded="false">Menu</button></nav>`);
    const [reading] = await expandedNavigation(page);
    assert.ok(reading && "reached" in reading);
    assert.equal(reading.panelPresent, false);
    assert.equal(reading.reached, false);
    assert.match(reading.accessibility, /button "Menu"/);
    assert.doesNotMatch(reading.accessibility, /\[expanded\]/);
    assert.equal(reading.changedUrl, false);
  } finally { await browser.close(); }
});

test("the narrow navigation probe keeps the input trial when the new panel replaces its opener", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    await page.setContent(`<nav><button type="button" aria-controls="section" aria-expanded="false" onclick="section.hidden=false;this.remove()">Open menu</button>
      <div id="section" hidden><label for="zoek">Doorzoek de site</label><input id="zoek" type="search"><a href="#inhoud">Inhoud</a></div></nav>`);
    const [reading] = await expandedNavigation(page);
    assert.ok(reading && "fields" in reading && reading.fields);
    assert.equal(reading.reached, true);
    assert.equal(reading.fields.rows[0]?.typed?.value, "loep");
    assert.equal(reading.fields.rows[0]?.afterTab?.text, "Inhoud");
    assert.equal(reading.fields.rows[0]?.changedUrl, false);
    assert.deepEqual(reading.fields.rows[0]?.requests, []);
  } finally { await browser.close(); }
});
