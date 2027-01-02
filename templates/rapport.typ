// Report template of loep. It reads the evaluation JSON as it is; the few
// values that need the toolbox's own functions (the evaluation hash, the compliance
// status, the fixed sentences shared with the Markdown report) arrive in the file `derived`.
//
//   typst compile --root / --font-path templates/fonts --ignore-system-fonts \
//     --pdf-standard ua-1 --input evaluation=/abs/evaluation.json \
//     --input derived=/abs/derived.json templates/rapport.typ rapport.pdf

#let evaluation = json(sys.inputs.evaluation)
#let derived = json(sys.inputs.derived)
// "short" is the main part alone: the same report without its appendices. A reference to
// something in an appendix is then plain text, so the short report has no link that leads nowhere.
#let short = sys.inputs.at("part", default: "full") == "short"
#let t = derived.text
#let chain = derived.chain
#let status-line = derived.statusLine
#let site = evaluation.site
// The signature stands next to the evaluation, outside the seal; the derived data carries the one that counts.
#let signature = derived.signature
// A signature for an earlier version of the evaluation does not count.
#let unsigned = not derived.signed
#let stale-note = if derived.signatureStale { t.staleSignature } else { none }
#let criteria = evaluation.criteria
#let findings = criteria.map(c => c.findings).flatten()
// Findings grouped into things to repair; absent in an evaluation from before that step existed.
#let grouping = derived.defects
// Who each group is stopped by and at which core task; none when the step that weighs the findings did not run.
#let weighing = derived.weighing
#let cards = derived.cards
#let card-by-id = cards.fold((:), (acc, card) => {
  acc.insert(card.id, card)
  acc
})
#let measured-states = evaluation.at("measuredStates", default: (:))
// Per finding a piece of a screenshot of the run, made by render; absent when the run had no picture with the element's box.
#let cutouts = derived.at("cutouts", default: (:))
#let sample-items = evaluation.sample.items
#let page-labels = derived.pageLabels
// The documents of the sample; none when the site has no documents.
#let documents = derived.at("documents", default: none)

// ---------------------------------------------------------------- identity

#let sans = ("Atkinson Hyperlegible Next", "DejaVu Sans Mono", "Noto Emoji")
#let mono-font = ("Atkinson Hyperlegible Mono", "DejaVu Sans Mono", "Noto Emoji")

#let ink = rgb("#17171c")
#let accent = rgb("#4630b8")
#let accent-soft = rgb("#eeebfa")
#let muted = rgb("#55566a")
#let hairline = rgb("#d5d5de")
#let panel = rgb("#f4f4f8")

// Colours support the shape and the label; none of them carries meaning alone.
#let outcome-color = (
  passed: rgb("#1a6b3c"),
  failed: rgb("#ad1f1f"),
  inapplicable: muted,
  cantTell: rgb("#7a4b00"),
  nothingFound: rgb("#7a4b00"),
  untested: ink,
)

// ---------------------------------------------------------------- helpers

// Break opportunities inside selectors, URLs and paths. An empty box lets the line
// break without adding a character that would end up in copied text.
#let break-after = (".", "/", ">", "[", "]", "#", ":", ",", "=", "&", "?", "_", "(", ")", "+", "~", "|", "@")
#let soft(value) = {
  let parts = ()
  let current = ""
  let clusters = str(value).clusters()
  for (index, cluster) in clusters.enumerate() {
    current += cluster
    // Never between two separators, so "__" and ">>>" stay whole.
    if cluster in break-after and index + 1 < clusters.len() and clusters.at(index + 1) not in break-after {
      parts.push(current)
      current = ""
    }
  }
  if current != "" { parts.push(current) }
  parts.join(box(width: 0pt))
}

#let mono(value, size: 0.9em, fill: auto) = {
  set text(font: mono-font, size: size, hyphenate: false)
  set text(fill: fill) if fill != auto
  soft(value)
}
// A full hash may break after every eighth character.
#let full-hash(value) = text(font: mono-font, size: 8.4pt, range(0, value.len(), step: 8).map(start => value.slice(start, calc.min(start + 8, value.len()))).join(box(width: 0pt)))
#let short-hash(value, length: 8) = if value == none { [geen] } else { mono(value.slice(0, calc.min(length, value.len()))) }
#let url-link(url) = link(url, mono(url))
// Texts from the data write code between backticks, as Markdown does. In the PDF the code is set
// in the mono font and the backticks go; with an odd number of backticks the text stays as it is.
#let prose(value) = {
  if type(value) != str or not value.contains("`") { return value }
  let parts = value.split("`")
  if calc.even(parts.len()) { return value }
  parts.enumerate().map(((index, part)) => if calc.odd(index) { mono(part, size: 0.92em) } else { [#part] }).join()
}
// Where a finding is: a selector in mono, or words with code between backticks.
#let where-text(value) = if value.contains("`") and calc.odd(value.split("`").len()) { text(size: 9pt, prose(value)) } else { mono(value, size: 8.8pt) }
// An identifier stays in one piece where it sits in running text.
#let id-text(value, size: 1em) = box(text(font: mono-font, size: size, hyphenate: false, value))

// What the report shows as the outcome of a criterion: "nothingFound" is "cantTell" in the data, shown apart.
#let shown(criterion) = derived.shown.at(criterion.id)

// The outcome shapes: filled circle, cross, dash, question mark, open ring, and a ring with a dot.
#let mark(outcome, size: 0.72em, fill: auto) = pdf.artifact(box(width: size, height: size, baseline: 6%, {
  let color = if fill == auto { outcome-color.at(outcome) } else { fill }
  let pen = (paint: color, thickness: size * 0.2, cap: "round")
  if outcome == "passed" {
    circle(radius: size / 2, fill: color)
  } else if outcome == "failed" {
    place(line(start: (10%, 10%), end: (90%, 90%), stroke: pen))
    place(line(start: (10%, 90%), end: (90%, 10%), stroke: pen))
  } else if outcome == "inapplicable" {
    place(line(start: (8%, 50%), end: (92%, 50%), stroke: pen))
  } else if outcome == "nothingFound" {
    place(center + horizon, circle(radius: size * 0.4, stroke: size * 0.17 + color))
    place(center + horizon, circle(radius: size * 0.16, fill: color))
  } else if outcome == "cantTell" {
    place(center + horizon, text(font: sans, weight: 800, size: size * 1.45, fill: color, top-edge: "cap-height", bottom-edge: "baseline", "?"))
  } else {
    place(center + horizon, circle(radius: size * 0.4, stroke: size * 0.17 + color))
  }
}))

#let outcome-label(outcome) = derived.outcomeLabel.at(outcome)
#let badge(outcome, weight: 600) = box[#mark(outcome)#h(0.4em)#text(weight: weight, fill: outcome-color.at(outcome), outcome-label(outcome))]
// The same in a table column: the label may wrap, so a long label cannot push the other columns aside.
#let badge-cell(outcome, weight: 600) = grid(columns: (auto, 1fr), column-gutter: 0.4em, mark(outcome), text(weight: weight, fill: outcome-color.at(outcome), outcome-label(outcome)))

// Severity as four bars plus the word. The fourth is for a function that works for nobody.
#let severity-rank = (blokkerend: 4, hoog: 3, midden: 2, laag: 1)
#let severity(level) = box[#pdf.artifact(box(baseline: 0pt, {
    for index in range(4) {
      let on = index < severity-rank.at(level)
      box(width: 2.4pt, height: 3.2pt + index * 1.6pt, fill: if on { ink } else { none }, stroke: 0.5pt + ink)
      h(1.6pt)
    }
  }))#h(0.25em)#text(weight: 600, upper(level.first()) + level.slice(1))]

#let eyebrow(body) = text(size: 8.5pt, weight: 600, fill: muted, body)
// The short report describes only the main finding of each defect; the others are in appendix A.
#let on-card = cards.map(card => card.findingId)
#let finding-ref(id, body) = if short and id not in on-card { body } else { link(label(id), body) }
#let finding-link(finding) = finding-ref(finding.id, mono(finding.id, size: 0.86em))
#let criterion-link(id, body) = link(label("sc-" + id), body)
#let capitalise(value) = upper(value.first()) + value.slice(1)
#let or-none(value, fallback) = if value == none or value == "" { fallback } else { value }

#let group-criteria(items, depth) = {
  let groups = ()
  for criterion in items {
    let key = criterion.id.split(".").slice(0, depth).join(".")
    if groups.len() > 0 and groups.last().key == key {
      groups.last().criteria.push(criterion)
    } else {
      groups.push((key: key, name: if depth == 1 { criterion.principle } else { criterion.guideline }, criteria: (criterion,)))
    }
  }
  groups
}

// Label and value pairs, read in order: label, value, label, value.
#let facts(..pairs) = {
  let cells = ()
  for (index, pair) in pairs.pos().enumerate() {
    let line = if index == 0 { none } else { (top: 0.5pt + hairline) }
    cells.push(grid.cell(stroke: line, eyebrow(pair.at(0))))
    cells.push(grid.cell(stroke: line, pair.at(1)))
  }
  grid(columns: (38mm, 1fr), column-gutter: 4mm, inset: (y: 6pt), ..cells)
}

#let callout(body, fill: accent-soft, bar: accent) = block(width: 100%, fill: fill, stroke: (left: 3pt + bar), inset: (x: 12pt, y: 10pt), radius: (right: 3pt), body)

// Keep a block together unless it is too tall to fit a page on its own.
#let keep(body, limit: 150mm, above: 0pt, below: 0pt, sticky: false) = {
  if above != 0pt { v(above, weak: true) }
  layout(size => {
    let height = measure(width: size.width, body).height
    block(breakable: height > limit, sticky: sticky, width: 100%, body)
  })
  if below != 0pt { v(below, weak: true) }
}

#let plain-list(items) = list(..items.map(item => [#prose(item)]))


// ---------------------------------------------------------------- document

#let document-title = t.title + " " + site.name + if short { ", " + t.shortVersion } else { "" }
// A link to the entry of a criterion in appendix A; in the short report only the words.
#let appendix-link(id, body) = if short { body } else { link(label("bijlage-" + id), body) }
// Text no bundled font can show stops PDF/UA-1. The toolbox then compiles again with that
// text in `unshown` (see typst.ts), and it is set as its code points.
#show: body => {
  let unshown = sys.inputs.at("unshown", default: none)
  if unshown == none { return body }
  show regex(unshown): it => "[" + it.text.codepoints().map(c => {
    let hex = upper(str(c.to-unicode(), base: 16))
    "U+" + "0" * calc.max(0, 4 - hex.len()) + hex
  }).join(" ") + "]"
  body
}
#set document(
  title: document-title,
  author: or-none(site.organisation, "loep"),
  description: derived.statusSentenceNl,
  // The verdicts were drafted by a language model: said in the metadata too, so a machine can read it.
  keywords: ("toegankelijkheid", "WCAG", "EN 301 549", ..derived.aiKeywords),
)
#set text(font: sans, size: 10.5pt, fill: ink, lang: "nl", region: "NL", hyphenate: false)
#set par(leading: 0.68em, spacing: 0.95em, justify: false)
#set list(marker: pdf.artifact(box(baseline: -32%, square(size: 3.2pt, fill: muted))), indent: 0pt, body-indent: 7pt, spacing: 0.7em)
#set enum(indent: 0pt, body-indent: 7pt)
#show link: set text(fill: accent)
#show link: underline.with(offset: 2pt, stroke: 0.5pt)

#set page(
  paper: "a4",
  margin: (top: 30mm, bottom: 26mm, left: 24mm, right: 22mm),
  header: context {
    if here().page() > 1 {
      set text(size: 8.5pt, fill: muted)
      align(right,
        [#t.title #site.name#if short [, #t.shortVersion]#if unsigned [#h(0.6em)#box(fill: ink, inset: (x: 4pt, y: 2pt), outset: (y: 1pt), radius: 2pt, text(fill: white, weight: 700, size: 7.5pt, "Concept"))]],
      )
      v(-5pt)
      line(length: 100%, stroke: 0.5pt + hairline)
    }
  },
  footer: context {
    if here().page() > 1 {
      set text(size: 8.5pt, fill: muted)
      grid(
        columns: (1fr, auto),
        [Evaluatie #mono(derived.hashShort)#h(0.8em)#derived.dateNl#h(0.8em)#derived.madeWithShortNl],
        text(number-width: "tabular")[Pagina #counter(page).display() van #counter(page).final().first()],
      )
    }
  },
)

// Headings: 1 section, 2 principle or group, 3 guideline, 4 criterion, 5 part of a
// criterion or a finding, 6 part of a finding.
#set heading(numbering: none)
#show heading: set block(sticky: true)
#show heading.where(level: 1): it => block(above: 34pt, below: 16pt, {
  pdf.artifact(block(below: 9pt, rect(width: 26pt, height: 4pt, fill: accent)))
  text(size: 24pt, weight: 800, tracking: -0.015em, it.body)
})
#show heading.where(level: 2): it => block(above: 24pt, below: 10pt, text(size: 16pt, weight: 700, tracking: -0.01em, it.body))
#show heading.where(level: 3): it => block(above: 20pt, below: 4pt, text(size: 10pt, weight: 600, fill: muted, it.body))
#show heading.where(level: 4): it => text(size: 12.5pt, weight: 700, it.body)
#show heading.where(level: 5): it => block(above: 13pt, below: 6pt, text(size: 9pt, weight: 700, fill: ink, it.body))
#show heading.where(level: 6): it => block(above: 9pt, below: 5pt, text(size: 8.5pt, weight: 600, fill: muted, it.body))

// Tables: no vertical rules, a firm line under the header, hairlines between rows.
#set table(
  stroke: (x, y) => (bottom: 0.5pt + hairline),
  inset: (x: 5pt, y: 5.5pt),
  align: left + top,
)
// A row never continues on the next page.
#set table.cell(breakable: false)
#show table: set text(size: 9.5pt, number-width: "tabular")
#show table: set par(leading: 0.55em)
#let th(body, ..args) = table.cell(stroke: (bottom: 0.9pt + ink), align: left + bottom, ..args, text(size: 8.5pt, weight: 600, body))
#let th-right(body) = th(body, align: right + bottom)

// ---------------------------------------------------------------- cover

#let relevant-22 = criteria.filter(c => "2.2" in c.versions)

// One shape per criterion, a row per principle: the evaluation at a glance.
#let fingerprint(size: 10pt, gap: 5pt) = pdf.artifact(grid(
  columns: (32mm, 1fr),
  row-gutter: 9pt,
  ..group-criteria(relevant-22, 1).map(principle => (
    text(size: 9.5pt, weight: 600, principle.key + " " + principle.name),
    box(group-criteria(principle.criteria, 2).map(guideline => guideline.criteria.map(c => mark(shown(c), size: size)).join(h(gap))).join(h(gap * 2.4))),
  )).flatten(),
))

// The cover has two parts: the coloured top and the white bottom. The bottom is at least 42% of the
// page and grows with its text (a long status, a grouping line, a long organisation name); the top
// takes what is left. So no text can run past the rule or off the page.
#let cover-bottom-upper = {
  eyebrow[Uitkomst per criterium, WCAG 2.2 niveau A en AA]
  v(9pt)
  fingerprint()
  v(12pt)
  {
    set text(size: 9pt)
    let tally = derived.tally.at("2.2")
    derived.outcomeOrder.map(outcome => box[#mark(outcome, fill: ink)#h(0.4em)#text(weight: 700, number-width: "tabular", str(tally.at(outcome))) #outcome-label(outcome)]).join(h(14pt))
    v(7pt)
    text(weight: 700, derived.cardsNl)
  }
  v(12pt)
  text(size: 11pt, weight: 700, status-line.headingNl)
  linebreak()
  text(size: 9pt, weight: if status-line.unfinished { 700 } else { 400 }, status-line.openNl)
  if status-line.noteNl != none {
    linebreak()
    text(size: 9pt, status-line.noteNl)
  }
}
#let cover-bottom-lower = {
  line(length: 100%, stroke: 0.9pt + ink)
  v(8pt)
  grid(
    columns: (1.3fr, 1fr, 1fr, 1.5fr),
    column-gutter: 6mm,
    ..(
      ("Organisatie", or-none(site.organisation, "Niet opgegeven")),
      ("Datum", derived.dateNl),
      ("Versie", mono(derived.hashShort)),
      ("Status", if unsigned { text(weight: 700, t.concept) + if stale-note != none [\ #text(size: 9pt, stale-note)] } else [Afgetekend door #signature.role (#signature.organisation) op #derived.signedDateNl]),
    ).map(pair => stack(spacing: 6pt, eyebrow(pair.at(0)), pair.at(1))),
  )
  v(9pt)
  // Where the report came from, small: the report is of the organisation that brings it out.
  text(size: 8.5pt, fill: muted, derived.madeWithNl)
}

#page(margin: 0pt, header: none, footer: none, layout(size => {
  let side = 24mm
  let (bottom-top, bottom-bottom, gap) = (13mm, 16mm, 10mm)
  let inner = size.width - 2 * side
  let needed = bottom-top + measure(width: inner, cover-bottom-upper).height + gap + measure(width: inner, cover-bottom-lower).height + bottom-bottom
  let bottom-height = calc.max(size.height * 0.42, needed)
  block(width: 100%, height: size.height - bottom-height, fill: accent, inset: (x: side, top: 20mm, bottom: 15mm), spacing: 0pt, {
    set text(fill: white)
    grid(
      columns: (1fr, auto),
      align: (left + horizon, right + horizon),
      [],
      box(fill: white, radius: 20pt, inset: (x: 11pt, y: 6pt), text(fill: accent, size: 9.5pt, weight: 700, if unsigned { t.concept } else { "Afgetekend" })),
    )
    v(1fr)
    title({
      set par(leading: 14pt)
      text(size: 13pt, weight: 600, t.title + if short { ", " + t.shortVersion + " zonder bijlagen" } else { "" })
      linebreak()
      text(size: if site.name.len() > 28 { 32pt } else { 44pt }, weight: 800, tracking: -0.02em, site.name)
    })
    v(10pt)
    link(derived.siteAddress, text(fill: white, mono(derived.siteAddress, size: 10.5pt)))
  })
  block(width: 100%, height: bottom-height, inset: (x: side, top: bottom-top, bottom: bottom-bottom), spacing: 0pt, {
    cover-bottom-upper
    v(1fr)
    cover-bottom-lower
  })
}))

// ---------------------------------------------------------------- contents

#heading(level: 1, outlined: false, bookmarked: true)[Inhoud]
#{
  set outline.entry(fill: repeat(text(fill: hairline, "."), gap: 3pt))
  show outline.entry.where(level: 1): set block(above: 13pt)
  show outline.entry.where(level: 1): set text(weight: 700)
  show outline.entry: set text(number-width: "tabular")
  show link: set text(fill: ink)
  show link: it => it.body
  outline(title: none, depth: 2, indent: 14pt)
}

// ---------------------------------------------------------------- summary

#pagebreak(weak: true)
= #t.chapter.summary

// A summary written for the leadership opens the report; without one the sentence loep makes itself does.
#let executive = derived.at("executive", default: none)
#if executive != none {
  for paragraph in executive.paragraphs { par(text(size: 11pt, prose(paragraph))) }
  // The summary is sealed with the evaluation; the decisions came after it.
  if executive.at("beforeDecisions", default: false) { par(text(size: 9.5pt, fill: muted)[#t.executiveBeforeDecisions #t.measures.title.]) }
} else {
  text(size: 13.5pt, weight: 600, derived.statusSentenceNl)
}

#callout(fill: panel, bar: ink, {
  text(weight: 700, status-line.headingNl)
  if status-line.noteNl != none {
    linebreak()
    text(size: 9.5pt, status-line.noteNl)
  }
  linebreak()
  text(size: 9.5pt, weight: if status-line.unfinished { 700 } else { 400 }, status-line.openNl)
})

#if derived.forB != none {
  callout(fill: panel, bar: ink, {
    text(weight: 700, derived.forB.headingNl)
    linebreak()
    text(size: 9.5pt)[Waarop de uitkomsten rusten: #derived.forB.basisNl]
    if derived.forB.doneNl != none {
      linebreak()
      text(size: 9.5pt, derived.forB.doneNl)
      if derived.forB.decided { text(size: 9.5pt)[ #t.forB.chapter #t.measures.title.] }
    } else {
      set text(size: 9.5pt)
      for row in derived.forB.openNl [
        - #row.criterion: #row.closesNl
      ]
    }
  })
}

#if grouping != none and weighing != none [
  == #t.weighing.stopped

  #weighing.headlineNl

  #weighing.introNl

  #for task in weighing.stopped [
    #heading(level: 3, outlined: false, task.taskNl)
    #for cause in task.causes [
      // One defect closes the paragraph as a sentence; more of them stand under it as a list, each with its own reason when they differ.
      #let causes = cause.defects.map(defect => [#link(label(defect.id), defect.titleNl)#if defect.whyNl != "" [. #prose(defect.whyNl)]])
      #let (one, more) = if cause.together { (t.weighing.togetherOne, t.weighing.togetherMore) } else { (t.weighing.becauseOne, t.weighing.becauseMore) }
      #if causes.len() == 1 [
        #par[#cause.whoNl #prose(cause.whyNl) #one #link(label(cause.defects.first().id), cause.defects.first().titleNl).]
      ] else [
        #par[#cause.whoNl #prose(cause.whyNl) #more]
        #list(..causes)
      ]
    ]
  ]

  #if weighing.notStoppedNl != none { par(weighing.notStoppedNl) }
]

#derived.cardsNl

// ---------------------------------------------------------------- the defects

// The piece of a screenshot with the element of the finding outlined, at half a point per pixel; nothing when there is none.
#let cutout-of(id) = {
  let cut = cutouts.at(id, default: none)
  if cut != none {
    block(above: 9pt, below: 9pt, breakable: false, image(cut.path, alt: cut.altNl, width: calc.min(cut.width * 0.5, 400) * 1pt))
  }
}

// Places: the page by name and address, the words of the page, and the spot as recorded.
#let place-list(places) = list(..places.map(place => {
  let page = derived.pageNames.at(place.page, default: none)
  text(weight: 700, number-width: "tabular", place.page)
  if page != none [ #link(page.url, or-none(page.titleNl, "(geen titel)"))]
  [: ]
  if place.wordsNl != "" [#place.wordsNl, ]
  where-text(place.where)
}))

#let also-criteria(card) = [raakt ook #card.alsoCriteria.map(id => criterion-link(id, id)).join(", ")]

#let history = derived.at("history", default: none)

// A defect: what is wrong, who suffers, what to do and where. What else is known about it is in appendix A.
#let defect-card(card) = keep(limit: 130mm, above: 12pt, block(width: 100%, fill: panel, radius: 4pt, inset: 12pt, {
  let part(name, body) = (text(size: 9pt, weight: 700, name), body)
  block(breakable: false, sticky: true, below: 10pt, {
    show heading.where(level: 3): it => block(above: 0pt, below: 7pt, text(size: 12pt, weight: 700, fill: ink, it.body))
    [#heading(level: 3, outlined: false, bookmarked: true, card.titleNl) #label(card.id)]
    set text(size: 9pt)
    severity(card.severity)
    [ · Eigenaar: #card.owner · Criterium #criterion-link(card.criterion, card.criterion)]
    if card.alsoCriteria.len() > 0 [, #also-criteria(card)]
    [ · Pagina's: #card.pagesNl]
    if card.taskNl != none [ · #t.weighing.task: #card.taskNl]
    [ · ]
    if card.findingId == card.id { id-text(card.id, size: 0.95em) } else [#id-text(card.id, size: 0.95em) #label(card.findingId)]
  })
  cutout-of(card.findingId)
  set text(size: 10pt)
  set par(leading: 0.6em)
  grid(
    columns: (25mm, 1fr),
    column-gutter: 4mm,
    row-gutter: 9pt,
    ..part(t.card.wrong, prose(card.wrongNl)),
    ..part(t.card.who, prose(card.whoNl)),
    ..part(t.card.fix, prose(card.fixNl)),
    ..part(t.card.where, {
      set text(size: 9pt)
      place-list(card.places)
      if card.morePlacesNl != none { par(card.morePlacesNl) }
    }),
    ..if history != none {
      let entry = history.ofCard.at(card.id)
      part(t.history.onCard, { if entry.returned [*#t.history.returnedTag.* ]; prose(entry.textNl) })
    } else { () },
  )
  if card.others.len() > 0 {
    block(above: 9pt, below: 0pt, text(size: 9pt)[#t.card.also #card.others.map(other => [#other.criterion: #finding-ref(other.id, prose(other.titleNl))]).join("; ").#if card.severityFromNl != none [ #card.severityFromNl]])
  }
}))

// The rounds of a follow-up: their counts, and what became of the defects of the round before this one.
#if history != none [
  = #t.chapter.history

  #par(t.history.intro)
  #table(
    columns: (auto,) * 3 + (1fr,) * 5,
    inset: (x: 5pt, y: 4.5pt),
    align: (x, y) => if x < 2 { left + top } else { right + top },
    table.header(..t.history.head.enumerate().map(((index, label)) => if index < 2 { th(label) } else { th-right(label) })),
    ..history.rows.map(row => (row.dateNl, row.madeWithNl, row.pagesNl, str(row.failed), str(row.passed), str(row.inapplicable), str(row.open), if row.defects == none { t.history.notCounted } else { str(row.defects) })).flatten(),
  )
  #if history.cautionsNl.len() > 0 {
    callout(fill: panel, bar: ink, { text(weight: 700, t.history.caution); plain-list(history.cautionsNl) })
  }
  #par(history.countsNl)
  #if history.returned.len() > 0 [
    == #t.history.returned
    #list(..history.returned.map(entry => [#link(label(entry.cardId), entry.titleNl). #prose(entry.textNl)]))
  ]
  #if history.gone.len() > 0 [
    == #t.history.gone
    #par(t.history.goneIntro)
    #list(..history.gone.map(entry => [#criterion-link(entry.criterion, entry.criterion) #prose(entry.titleNl). #prose(entry.textNl)]))
  ]
]

#pagebreak(weak: true)
#if grouping != none [= #t.chapter.defects] else [= #t.chapter.findings]

#if derived.todo.person.len() > 0 [
  == #t.personFailed

  #par(t.personFailedIntro)
  #list(..derived.todo.person.map(item => [#criterion-link(item.criterion, item.criterion): #prose(item.textNl)]))
]

#if cards.len() == 0 { par(t.noDefects) } else {
  if grouping != none {
    block(sticky: true, par(t.defectIntro))
    if grouping.notWeighedNl != none { block(sticky: true, par(grouping.notWeighedNl)) }
  }
  table(
    columns: (1fr, auto, auto, 24mm, 27mm),
    inset: (x: 5pt, y: 4.5pt),
    table.header(if grouping != none { th[Gebrek] } else { th[Bevinding] }, th[Ernst], th[Eigenaar], th[Criterium], th[Pagina's]),
    ..cards.map(card => (
      link(label(card.id), text(weight: 600, card.titleNl)),
      severity(card.severity),
      card.owner,
      {
        criterion-link(card.criterion, card.criterion)
        if card.alsoCriteria.len() > 0 { text(size: 8.5pt, fill: muted)[\ #also-criteria(card)] }
      },
      card.pagesNl,
    )).flatten(),
  )
  par(t.adviceNote)
  for (index, card) in cards.enumerate() {
    if index == 0 or cards.at(index - 1).severity != card.severity { heading(level: 2, derived.severityHeadingNl.at(card.severity)) }
    defect-card(card)
  }
}

// Findings on a reading the audit firms disagree on: whoever signs sees which those are.
#if derived.disputed.len() > 0 [
  == #t.disputed

  #par(t.disputedIntro)
  #list(..derived.disputed.map(item => [#criterion-link(item.criterion, item.criterion): #link(label(item.cardId), prose(item.titleNl)). #item.readings.map(reading => [#link(reading.url, reading.nameNl), #reading.statusNl]).join("; ")]))
]

// ---------------------------------------------------------------- what is still open

= #t.chapter.investigate

#let open-points = derived.todo.investigate
// The criterion an open point belongs to, with its outcome; the first time it stands in the list, links to its open points land here.
#let open-head(item) = {
  let criterion = criteria.find(c => c.id == item.criterion)
  let name = text(weight: 700, criterion-link(criterion.id)[#criterion.id #criterion.titleNl])
  if item.anchor [#name #label("open-" + criterion.id)] else { name }
  [ #text(fill: muted)[(#item.outcomeNl)]]
}
// What waits only for permission to send; how to give it is in appendix B.
#let not-sent = open-points.at("notSent", default: none)
#let open-groups = (
  (t.investigate.owner, t.investigate.ownerIntro, open-points.owner),
  // Places passed on to a failed criterion that nobody ruled on: work for whoever repairs it.
  (t.investigate.toCheck, t.investigate.toCheckIntro, open-points.toCheck),
  ..if not-sent != none { ((not-sent.at("headingNl", default: t.investigate.notSent), not-sent.at("introNl", default: t.investigate.notSentIntro), not-sent.items),) },
  // A part of the site that did not load: in full, because each point says what and when.
  (t.investigate.unreachable, t.investigate.unreachableIntro, open-points.unreachable),
  (t.investigate.unsorted, t.investigate.unsortedIntro, open-points.unsorted),
).filter(group => group.at(2).len() > 0)
#if open-groups.len() == 0 and open-points.toolboxNl == none [Er zijn geen open punten.]
#for (title, intro, items) in open-groups {
  heading(level: 2, title)
  par(intro)
  // Over the full width: these lists are long, and a narrow column would double their length.
  set text(size: 9.5pt)
  set par(leading: 0.55em)
  for item in items {
    block(above: 11pt, below: 6pt, sticky: true, width: 100%, stroke: (top: 0.5pt + hairline), inset: (top: 5pt), open-head(item))
    plain-list(item.pointsNl)
  }
}
#if open-points.toolboxNl != none { par(open-points.toolboxNl) }

// A recommendation is no part of an outcome: its own part, after everything that is wrong or open.
#if derived.recommendations.len() > 0 [
  = #t.recommendations

  #par(t.recommendationsIntro)
  #for item in derived.recommendations {
    let criterion = criteria.find(c => c.id == item.criterion)
    block(above: 11pt, below: 6pt, sticky: true, width: 100%, stroke: (top: 0.5pt + hairline), inset: (top: 5pt), {
      [#text(weight: 700, prose(item.titleNl)) #label(item.id)]
      linebreak()
      set text(size: 8.5pt, fill: muted)
      [#id-text(item.id) · bij #criterion-link(criterion.id)[#criterion.id #criterion.titleNl], aanbeveling #item.rule van de procedure]
    })
    {
      set text(size: 9.5pt)
      plain-list(("Gezien: " + item.observedNl, "Aanbeveling: " + item.recommendationNl, "Waar: " + item.placesNl.join("; ")))
    }
  }
]

// ---------------------------------------------------------------- measures

// What the organisation decided per defect: only in a signed report, from the layer of decisions next to the seal.
#let measures = derived.at("measures", default: none)
#if measures != none [
  #pagebreak(weak: true)
  = #t.measures.title

  #par(t.measures.intro)
  #par(measures.countsNl)
  #for row in measures.rows {
    block(above: 11pt, below: 6pt, sticky: true, width: 100%, stroke: (top: 0.5pt + hairline), inset: (top: 5pt), {
      [#link(label(row.defectId), text(weight: 700, prose(row.titleNl)))]
      linebreak()
      text(weight: 600, row.decisionNl)
      linebreak()
      set text(size: 8.5pt, fill: muted)
      [#id-text(row.defectId) · #row.severity · #row.criteriaNl]
    })
    if row.remeasured.len() > 0 {
      set text(size: 9.5pt)
      par[#t.measures.remeasured.lead: #row.remeasured.map(entry => { let id = id-text(entry.findingId, size: 0.95em); if short { id } else { link(label(entry.anchor), id) } }).join(", "). #t.measures.remeasured.clause]
    }
    if row.linesNl.len() > 0 {
      set text(size: 9.5pt)
      plain-list(row.linesNl)
    }
  }
  #par(text(size: 9pt, fill: muted, measures.layerNl))
]

// ---------------------------------------------------------------- the outcome per criterion

= #t.chapter.criteria

#let count-cell(value) = text(fill: if value == 0 { muted } else { ink }, str(value))

#table(
  // The outcome with the long name gets a wider column; the others make room for it.
  columns: (1fr,) + (if "nothingFound" in derived.outcomeOrder { derived.outcomeOrder.map(outcome => if outcome == "nothingFound" { 29mm } else { 18mm }) } else { (21mm,) * 5 }) + (14mm,),
  inset: (x: 5pt, y: 3.8pt),
  align: (x, y) => if x == 0 { left + top } else { right + top },
  table.header(
    th[Niveau A en AA],
    ..derived.outcomeOrder.map(outcome => th-right[#mark(outcome)#h(0.35em)#outcome-label(outcome)]),
    th-right[Totaal],
  ),
  ..("2.2", "2.1").map(version => (
    [WCAG #version],
    ..derived.outcomeOrder.map(outcome => count-cell(derived.tally.at(version).at(outcome))),
    count-cell(derived.tally.at(version).total),
  )).flatten(),
)
#text(size: 9pt, fill: muted, derived.scoreNoteNl)

// What stands next to an outcome: the defects behind a failure, that a person established it, and in one line what is still open.
#let outcome-note(criterion) = {
  let brief = derived.briefs.at(criterion.id)
  let notes = criterion.findings.map(finding => derived.details.at(finding.id).cardId).dedup().map(id => link(label(id), card-by-id.at(id).titleNl))
  if brief.personNl != none { notes.push(brief.personNl) }
  if brief.withdrawnCountNl != none { notes.push(appendix-link(criterion.id)[#brief.withdrawnCountNl]) }
  if brief.openWhyNl != none { notes.push(if brief.openListedNl != none { link(label("open-" + criterion.id), brief.openWhyNl) } else { brief.openWhyNl }) }
  notes.join(linebreak())
}

#table(
  // Fixed widths for the name and the outcome: as auto columns their longest text took the room of the note.
  columns: (50mm, auto, 34mm, 1fr),
  inset: (x: 5pt, y: 4pt),
  table.header(th[Criterium], th[Niveau], th[Uitkomst], th[Toelichting]),
  ..criteria.map(criterion => (
    [#appendix-link(criterion.id)[#criterion.id #criterion.titleNl] #label("sc-" + criterion.id)],
    criterion.level,
    badge-cell(shown(criterion)),
    text(size: 9pt, outcome-note(criterion)),
  )).flatten(),
)

// ---------------------------------------------------------------- about the evaluation

= #t.chapter.about

#for paragraph in derived.aboutNl { par(paragraph) }

// The short report says where the appendices are; the full report has them here.
#if short { callout(fill: panel, bar: ink, t.appendixApart) } else [

#pagebreak(weak: true)
= #t.chapter.appendixA <bijlage-a>

#callout(fill: panel, bar: ink, t.appendixIntro)

#let version-note(criterion) = if "2.2" not in criterion.versions { "Alleen in WCAG 2.1" } else if "2.1" not in criterion.versions { "Nieuw in WCAG 2.2" } else { none }

// Level, clause, version and the explanation of W3C: what is fixed about a criterion.
#let criterion-facts(criterion) = {
  [Niveau #criterion.level · EN 301 549: #criterion.en301549]
  let note = version-note(criterion)
  if note != none [ · #note]
  [ · ]
  link(criterion.understandingUrl)[Uitleg van dit criterium bij W3C]
}

// A finding in full, or for one that a card describes only what the card leaves out.
#let finding-detail(finding) = {
  let detail = derived.details.at(finding.id)
  let label-text(body) = text(weight: 700, body)
  block(above: 8pt, below: 8pt, fill: panel, inset: 6pt, width: 100%, {
    let name = label-text[#t.detail.finding #finding.id: #finding.titleNl]
    par(if detail.onCard { name } else [#name #label(finding.id)])
    list(
      ..if grouping != none or detail.onCard { ([#t.detail.onCard: #link(label(detail.cardId), id-text(detail.cardId, size: 0.95em))],) },
      ..detail.factsNl.map(((name, value)) => [#name: #prose(value)]),
      ..if detail.movedNl != none { (prose(detail.movedNl),) },
    )
    if not detail.onCard { cutout-of(finding.id) }
    if detail.wrongNl != none { par[#label-text[#t.card.wrong:] #prose(detail.wrongNl)] }
    if detail.whoNl.len() > 0 { par[#label-text[#t.card.who:] #detail.whoNl.map(prose).join(" ")] }
    if detail.fixNl != none { par[#label-text[#t.card.fix:] #prose(detail.fixNl)] }
    if detail.places.len() > 0 {
      par(label-text[#t.detail.places:])
      place-list(detail.places)
    }
  })
}

// Reference material: smaller, tighter, in two columns.
#let appendix-entry(criterion) = {
  let label-text(body) = text(weight: 700, body)
  [#heading(level: 2, outlined: false, bookmarked: true)[#criterion.id #criterion.titleNl] #label("bijlage-" + criterion.id)]
  // Heading, outcome and facts stay with the first observation, so no heading is left at the foot of a column.
  block(above: 4pt, below: 6pt, sticky: true)[#badge(shown(criterion)) #h(4pt) #link(label("sc-" + criterion.id))[Terug naar de uitkomst]]
  block(sticky: true, par(text(fill: muted, criterion-facts(criterion))))
  par(prose(criterion.summaryNl))
  let brief = derived.briefs.at(criterion.id)
  par[#label-text[Zekerheid:] #brief.certaintyNl]
  if brief.coverageNl != none { par[#label-text[#t.measured:] #brief.coverageNl] }
  for finding in criterion.findings { finding-detail(finding) }
  for entry in brief.adjustedNl {
    par(label-text(prose(entry.titleNl)))
    plain-list(entry.linesNl)
  }
  for (index, observation) in criterion.observations.enumerate() {
    // What the place came to stands first, in words; a place from before verdicts said so has none.
    let place = derived.briefs.at(criterion.id).placesNl.at(index, default: none)
    block(above: 7pt, below: 7pt, stroke: (left: 1.2pt + hairline), inset: (left: 6pt), {
      if place != none {
        par[#label-text[#(index + 1). #t.ruling.outcome:] #place.labelNl#if place.findingId != none [, #t.ruling.seeFinding #link(label(place.findingId), id-text(place.findingId, size: 0.95em))]]
        par[#label-text[Onderzocht:] #prose(observation.checkedNl)]
      } else {
        par[#label-text[#(index + 1). Onderzocht:] #prose(observation.checkedNl)]
      }
      par[#label-text[Hoe:] #prose(observation.howNl)]
      par[#label-text[Waargenomen:] #prose(observation.observedNl)]
      par[#label-text[Bewijs:] #observation.evidence.map(reference => mono(reference, size: 7.4pt)).join(", ")]
    })
  }
  par[#label-text[Oordeel:] #derived.briefs.at(criterion.id).roundsNl]
  if derived.briefs.at(criterion.id).answersNl.len() > 0 {
    par(label-text[#t.answers:])
    plain-list(derived.briefs.at(criterion.id).answersNl)
  }
  if derived.briefs.at(criterion.id).beforeNl.len() > 0 {
    par(label-text[#t.before:])
    plain-list(derived.briefs.at(criterion.id).beforeNl)
  }
  if criterion.challengeNl != none { par[#label-text[#chain.challengeLabel:] #prose(criterion.challengeNl)] }
  if criterion.droppedNl.len() > 0 {
    par(label-text[#chain.droppedLabel:])
    plain-list(criterion.droppedNl)
  }
  if derived.briefs.at(criterion.id).loopsNl.len() > 0 {
    par(label-text[#t.loops:])
    plain-list(derived.briefs.at(criterion.id).loopsNl)
  }
  par({
    label-text[Grondslag: ]
    if criterion.rule != none [beslisregel #criterion.rule, ]
    if criterion.procedure != none [procedure versie #criterion.procedure.version (#criterion.procedure.class).] else [geen procedure vastgelegd.]
  })
  if criterion.procedure != none and criterion.procedure.limitsNl != none {
    par[#label-text[Beperking van de procedure:] #criterion.procedure.limitsNl]
  }
  let later = derived.briefs.at(criterion.id).toolboxPointsNl
  if later.len() > 0 {
    par(label-text[#t.investigate.appendix:])
    plain-list(later)
  }
  let limits = derived.briefs.at(criterion.id).limitsNl
  if limits.len() > 0 {
    par(label-text[#t.investigate.limits:])
    plain-list(limits)
  }
  // The open points for the owner stand once, in their own chapter; here a line points there.
  if brief.openListedNl != none { par[#label-text[Open:] #brief.openListedNl, zie #link(label("open-" + criterion.id), t.openLink).] }
}

#{
  set text(size: 8.5pt)
  set par(leading: 0.52em, spacing: 0.5em)
  set list(spacing: 0.5em, body-indent: 5pt)
  show heading.where(level: 2): it => block(above: 12pt, below: 0pt, sticky: true, stroke: (top: 0.7pt + ink), inset: (top: 5pt), width: 100%, text(size: 9.5pt, weight: 700, fill: ink, it.body))
  columns(2, gutter: 7mm, for criterion in criteria { appendix-entry(criterion) })
}

// ---------------------------------------------------------------- how the evaluation was made

#pagebreak(weak: true)
= #t.chapter.appendixB

// ---------------------------------------------------------------- about the site

// What the site is: it opens the account of how the evaluation was made.
#if site.at("descriptionNl", default: none) != none [
  == Over deze website

  #for paragraph in site.descriptionNl.split(regex("\n\s*\n")) { par(paragraph) }
]

// ---------------------------------------------------------------- facts

== Onderzoeksgegevens

#facts(
  ("Site", site.name),
  ("URL", url-link(derived.siteAddress)),
  // A site on more than one origin (inventory --also-origin), or named by an address on none of them: the further origins it covers.
  ..if derived.furtherOrigins.len() > 0 { (("Ook onderdeel van de site", derived.furtherOrigins.map(url-link).join(linebreak())),) },
  ("Organisatie", or-none(site.organisation, "Niet opgegeven")),
  ("Datum", derived.dateNl),
  ("Norm", (..evaluation.standards.wcag, evaluation.standards.en301549).join(linebreak())),
  ("Methode", link(evaluation.method.url)[#evaluation.method.name #evaluation.method.version]),
  ("Type onderzoek", evaluation.method.typeNl),
  (t.madeWith, derived.instrumentNl),
  ("Uitgevoerd door", t.performedBy),
  ..if derived.followsUpNl != none { ((t.followsUp, derived.followsUpNl),) },
  ..if chain.writesNl != none { (("Versturen van formulieren", chain.writesNl),) },
  ..if chain.at("readsNl", default: none) != none { (("Leesverzoeken", chain.readsNl),) },
  (
    "Afgetekend door",
    if unsigned { text(weight: 700, t.notSigned) + if stale-note != none [. #stale-note] } else [#signature.role, #signature.organisation, op #derived.signedDateNl#if derived.at("signatureRecordedNl", default: none) != none [, #derived.signatureRecordedNl]],
  ),
  ..if unsigned { () } else {
    (("Verklaring", [#signature.statementNl\ Getekend voor evaluatie #mono(signature.evaluationSha256.slice(0, calc.min(12, signature.evaluationSha256.len()))), verzegeld als #mono(signature.sealSha256.slice(0, calc.min(12, signature.sealSha256.len()))).]),)
  },
)

#if evaluation.method.deviationsNl.len() > 0 [
  === Afwijkingen van de methode
  #plain-list(evaluation.method.deviationsNl)
]

== #t.statusMeaning

#for paragraph in derived.meaningNl { par(prose(paragraph)) }

#if not-sent != none [
  == #t.investigate.howToSend

  #not-sent.declarationNl #mono(not-sent.flags)

  #not-sent.originNl
]

== Scope

#grid(
  columns: (1fr, 1fr),
  column-gutter: 10mm,
  [
    #heading(level: 3, outlined: false)[Binnen de scope]
    #plain-list(evaluation.scope.includedNl)
  ],
  [
    #heading(level: 3, outlined: false)[Buiten de scope]
    #if evaluation.scope.excludedNl.len() > 0 { plain-list(evaluation.scope.excludedNl) } else [Niets uitgesloten.]
  ],
)

#if derived.scopeFramesNl.len() > 0 [
  #heading(level: 3, outlined: false)[#t.scopeFrames]
  #plain-list(derived.scopeFramesNl)
]

== Basisniveau van ondersteuning

#facts(
  (
    "Browsers",
    evaluation.baseline.browsers.map(browser => [#browser.name #or-none(browser.version, "(versie onbekend)"), motor #browser.engine]).join(linebreak()),
  ),
  (
    "Hulpsoftware",
    {
      let tools = evaluation.baseline.assistiveTechnology
      if tools.len() == 0 {
        text(weight: 700, "Geen. ")
        or-none(evaluation.baseline.noteNl, t.noAssistiveTechnology)
      } else {
        tools.map(tool => [#tool.name #tool.version]).join(linebreak())
        if evaluation.baseline.noteNl != "" {
          linebreak()
          evaluation.baseline.noteNl
        }
      }
    },
  ),
  ("Technologieën", evaluation.technologies.join(", ")),
)

// ---------------------------------------------------------------- sample

== Steekproef

#evaluation.sample.note

#facts(
  ("Werkwijze", t.sampleMethod.at(evaluation.sample.method)),
  ("Unieke pagina's in de inventaris", str(evaluation.sample.populationSize)),
  ("Onderzochte pagina's", derived.examinedPagesNl),
  ("Seed voor de willekeurige keuze", mono(evaluation.sample.seed)),
)

#v(6pt)
#table(
  columns: (auto, 1fr, auto, 27%),
  table.header(th[Nr.], th[Pagina], th[Soort], th[Reden]),
  ..sample-items.enumerate().map(((index, item)) => (
    text(weight: 700, page-labels.at(index)),
    {
      text(weight: 600, or-none(item.title, "(geen titel)"))
      linebreak()
      link(item.url, mono(item.url, size: 0.88em))
      if item.aliases.len() > 0 {
        linebreak()
        text(size: 0.9em, fill: muted)[Dezelfde inhoud staat ook op: #item.aliases.map(alias => mono(alias, size: 0.95em)).join(", ")]
      }
      let unmeasured = derived.unmeasuredNl.at(page-labels.at(index), default: none)
      if unmeasured != none {
        linebreak()
        text(size: 0.9em, weight: 600, unmeasured)
      }
      let states = measured-states.at(page-labels.at(index), default: ())
      if states.len() > 0 {
        linebreak()
        text(size: 0.9em, fill: muted)[#t.measuredStates: #states.join(", ")]
      }
    },
    t.sampleKind.at(item.kind),
    item.reason,
  )).flatten(),
)

#if evaluation.sample.at("pageTypes", default: none) != none [
  === Paginatypen

  #t.samplePageTypes

  #v(6pt)
  #table(
    columns: (1fr, auto, auto, 40%),
    table.header(th[Paginatype], th-right[Pagina's], th-right[Bekeken], th[Waarom deze]),
    ..evaluation.sample.pageTypes.map(type => (
      {
        text(weight: 600, type.id)
        if type.descriptionNl != "" {
          linebreak()
          text(size: 0.9em, fill: muted, type.descriptionNl)
        }
      },
      align(right, str(type.pages)),
      align(right, str(type.examined)),
      type.reasonNl,
    )).flatten(),
  )
]

#if documents != none [
  === Documenten

  #facts(..documents.factsNl.map(pair => (pair.at(0), pair.at(1))))

  #v(6pt)
  #table(
    columns: (auto, 1fr, auto, 27%),
    table.header(th[Nr.], th[Document], th[Soort], th[Ingelezen]),
    ..documents.rows.map(row => (
      text(weight: 700, row.label),
      {
        text(weight: 600, row.title)
        linebreak()
        link(row.url, mono(row.url, size: 0.88em))
        linebreak()
        text(size: 0.9em, fill: muted, row.reasonNl)
      },
      row.kindNl,
      row.statusNl,
    )).flatten(),
  )
]

// ---------------------------------------------------------------- tools

== Gereedschap

#{
  let toolchain = evaluation.toolchain
  let rendering = toolchain.rendering
  let agent-models = derived.at("agentModels", default: none)
  facts(
    ("Toolbox", [loep, versie #toolchain.toolbox.version, commit #if derived.toolboxCommit == none { t.commitUnknown } else { short-hash(derived.toolboxCommit, length: 12) }]),
    ..if derived.at("sweepNl", default: none) != none { (("Toolbox van de veegronde", derived.sweepNl),) } else { () },
    ("Lockfile", short-hash(toolchain.toolbox.lockfileSha256)),
    ("Runtime", [Node #toolchain.runtime.node op #toolchain.runtime.platform #toolchain.runtime.osRelease (#toolchain.runtime.arch)]),
    ("Pakketten", toolchain.packages.keys().sorted().map(name => [#mono(name) #toolchain.packages.at(name)]).join(linebreak())),
    (if derived.browsersNl.len() > 1 { "Browsers" } else { "Browser" }, derived.browsersNl.join(linebreak())),
    (
      "Weergave",
      [venster #rendering.viewport.width × #rendering.viewport.height, schaalfactor #rendering.deviceScaleFactor, taal #rendering.locale, tijdzone #rendering.timezoneId, voorkeur voor minder beweging: #if rendering.reducedMotion == "reduce" [aan] else [uit]],
    ),
    (
      "Wachttijden",
      [#(rendering.navigationTimeoutMs / 1000) seconden voor het laden van een pagina, #(rendering.settleTimeoutMs / 1000) seconden voor het tot rust komen],
    ),
    (t.model, [#evaluation.judgment.model (#if agent-models != none { t.modelNoteOperator } else { t.modelNote })]),
    ..if agent-models != none {
      ((t.agentModels, [#agent-models.perRoleNl.join(linebreak())\ #t.agentModelsNote#if agent-models.differsNl != none [ #agent-models.differsNl]]),)
    },
    ..if derived.at("executive", default: none) != none {
      ((t.executiveLabel, derived.executive.noteNl),)
    } else if derived.at("executiveAbsentNl", default: none) != none {
      ((t.executiveLabel, derived.executiveAbsentNl),)
    },
    ("Rondes", evaluation.judgment.rounds.join(", ")),
    ..if derived.at("extensionsNl", default: none) != none {
      ((t.extensions, [#derived.extensionsNl. #t.extensionsNote]),)
    },
    (
      "Opdrachtsjablonen",
      evaluation.judgment.promptTemplates.keys().sorted().map(name => [#name #short-hash(evaluation.judgment.promptTemplates.at(name))]).join(", "),
    ),
  )
  let instruments = evaluation.at("instruments", default: ())
  if instruments.len() > 0 {
    block(sticky: true, par(text(weight: 700)[Meetmethoden van de agents]))
    block(sticky: true, par(t.instrumentsIntro))
    set text(size: 8.8pt)
    table(
      // A long name or version would otherwise squeeze what the tool was used for.
      columns: (28%, 20%, 1fr, auto),
      table.header(th[Hulpmiddel], th[Versie], th[Gebruikt voor], th[Metingen]),
      ..instruments.enumerate().map(((index, tool)) => (mono(tool.implementation, size: 8.4pt), derived.instrumentVersions.at(index), tool.usedForNl.join(", "), str(tool.measurements))).flatten(),
    )
  }
  if derived.toolboxChanged { callout(fill: panel, bar: ink, text(weight: 600, t.dirty)) }
}

#chain.enginesNl

// ---------------------------------------------------------------- reliability

== Betrouwbaarheid en beperkingen

=== #t.versionAccuracy

#derived.versionAccuracyNl

#if chain.stepsNl.len() > 0 [
  === Werkwijze
  #enum(..chain.stepsNl.map(step => [#text(weight: 700, step.nameNl + ".") #step.textNl]))
]

#derived.disagreementNl

#{
  let gate = evaluation.at("chain", default: (:)).at("gate", default: none)
  if gate != none and gate.acceptedNl.len() + gate.limitationsNl.len() > 0 {
    par[Wat de bewijspoort heeft vastgesteld:]
    plain-list((..gate.acceptedNl, ..gate.limitationsNl))
  }
}

#if grouping != none { grouping.mergeNl }

#if grouping != none { grouping.severityNl }

#if grouping != none and weighing != none { weighing.limitsNl }

#if derived.generalLimitationsNl.len() > 0 [
  === Beperkingen van dit onderzoek
  #plain-list(derived.generalLimitationsNl)
]

#if derived.procedureLimitations > 0 [
  Bij #derived.procedureLimitations #if derived.procedureLimitations == 1 [criterium] else [criteria] heeft de procedure een eigen beperking. #t.procedureLimits
]

// Only a run on a test site carries a key to lay its judgement next to (#781).

#{
  let check = derived.at("keyCheck", default: none)
  if check != none [
    == #check.titleNl
    Deze site is een testsite van loep: de gebreken erin zijn met opzet aangebracht, en de sleutel noemt ze. Zo staat deze uitkomst ernaast.
    #for line in check.linesNl [
      #par(line)
    ]
    De sleutel staat in #raw(check.referenceNl).
  ]
}

// ---------------------------------------------------------------- traceability

== Herleidbaarheid

#t.traceIntro

#facts(
  ("Hash van de evaluatie", full-hash(derived.hash)),
  (
    "Commit van de toolbox",
    if derived.toolboxCommit == none { t.commitUnknown } else [#full-hash(derived.toolboxCommit)#if derived.toolboxChanged [ (met niet vastgelegde wijzigingen)]],
  ),
  ("Hash van de lockfile", full-hash(evaluation.toolchain.toolbox.lockfileSha256)),
  ..derived.speechModels.map(model => ([Hash van het spraakmodel #model.name], full-hash(model.sha256))),
)

#v(6pt)
#table(
  // One judge and a verifier: the two verdicts that exist.
  columns: (auto, 1fr, 1fr, 1fr, 1fr),
  table.header(th[Criterium], th[Procedure], th[Dossier], th(t.trace.judge), th(t.trace.final)),
  ..criteria.map(criterion => (
    criterion-link(criterion.id, criterion.id),
    if criterion.procedure == none [geen] else [v#criterion.procedure.version #short-hash(criterion.procedure.sha256)],
    short-hash(criterion.provenance.dossierSha256),
    short-hash(criterion.provenance.verdictSha256.at("a", default: none)),
    short-hash(criterion.provenance.verdictSha256.at("final", default: none)),
  )).flatten(),
)

// ---------------------------------------------------------------- the same defects, ordered in other ways

#pagebreak(weak: true)
= #t.chapter.appendixC

#if grouping != none and weighing != none [
  == #t.weighing.perTask

  #weighing.tasksIntroNl

  #table(
    columns: (1fr, 22mm, 18mm, 16mm),
    inset: (x: 5pt, y: 3.8pt),
    align: (x, y) => if x == 0 { left + top } else { right + top },
    table.header(th(t.weighing.taskColumns.at(0)), ..t.weighing.taskColumns.slice(1).map(th-right)),
    ..weighing.tasks.map(row => (row.taskNl, ..row.counts.map(count-cell))).flatten(),
  )

  == #t.weighing.perGroup

  #t.weighing.perGroupIntro

  #list(..t.weighing.consequences.enumerate().map(((index, meaning)) => [#t.weighing.columns.at(index + 1): #meaning]))

  #t.weighing.perGroupNote

  #table(
    columns: (1fr, 20mm, 26mm, 24mm, 22mm),
    inset: (x: 5pt, y: 3.8pt),
    align: (x, y) => if x == 0 { left + top } else { right + top },
    table.header(th(t.weighing.columns.at(0)), ..t.weighing.columns.slice(1).map(th-right)),
    ..weighing.groups.map(row => (row.groupNl, count-cell(row.cannot), count-cell(row.detour), count-cell(row.effort), if row.open == none [] else { count-cell(row.open) })).flatten(),
  )
]

#if derived.todo.vendor != none and derived.todo.vendor.elements.len() > 0 [
  == Raakt een component van #derived.todo.vendor.nameNl

  #block(sticky: true, par(t.vendorIntro))
  #table(
    columns: (34%, 1fr),
    table.header(th[Element], th[Bevindingen]),
    ..derived.todo.vendor.elements.map(element => (mono(element.tag, size: 8.8pt), element.findingIds.map(id => finding-ref(id, id-text(id))).join(", "))).flatten(),
  )
]

== Bevindingen per onderdeel

#if findings.len() == 0 [Er zijn geen bevindingen.] else {
  // The introduction stays with its table, so the heading does not stand alone at the foot of a page.
  block(sticky: true, par(t.componentIntro))
  let groups = (:)
  let names = (:)
  let loose = ()
  for finding in findings {
    if finding.component == none or finding.component.trim() == "" {
      loose.push(finding)
    } else {
      let key = lower(finding.component).replace(regex("\s+"), " ").trim()
      if key not in groups {
        groups.insert(key, ())
        names.insert(key, finding.component.trim())
      }
      groups.at(key).push(finding)
    }
  }
  // A name that starts with an element of the site, such as nldd-card, keeps that element as it is written.
  let elements = findings.map(finding => finding.at("vendorTags", default: ())).flatten()
  let section-name(name) = if name.split(" ").first() in elements { name } else { capitalise(name) }
  let sections = groups.keys().sorted().map(key => (name: section-name(names.at(key)), items: groups.at(key)))
  if loose.len() > 0 { sections.push((name: "Zonder onderdeel", items: loose)) }
  table(
    columns: (34%, 1fr),
    table.header(th[Onderdeel], th[Bevindingen]),
    ..sections.map(section => (text(weight: 700, section.name), section.items.map(finding => finding-link(finding)).join(", "))).flatten(),
  )
}

#if grouping != none [== Gebreken per pagina] else [== Bevindingen per pagina]

#if findings.len() == 0 [Er zijn geen bevindingen.] else {
  block(sticky: true, par(if grouping != none { t.defectPageIntro } else { t.pageIntro }))
  table(
    columns: (auto, 40%, 1fr),
    table.header(th[Nr.], th[Pagina], if grouping != none { th[Gebreken] } else { th[Bevindingen] }),
    ..sample-items.enumerate().map(((index, item)) => {
      let page-label = page-labels.at(index)
      let here = if grouping != none {
        grouping.byPage.at(page-label).map(id => link(label(id), card-by-id.at(id).titleNl))
      } else {
        findings.filter(finding => finding.locations.any(location => location.page == page-label)).map(finding => link(label(finding.id), finding.titleNl))
      }
      (
        text(weight: 700, page-label),
        text(weight: 600, or-none(item.title, "(geen titel)")),
        if here.len() == 0 { text(fill: muted, if grouping != none [Geen gebrek met een plek op deze pagina.] else [Geen bevinding met een plek op deze pagina.]) } else { here.join(linebreak()) },
      )
    }).flatten(),
    ..(if documents == none { () } else {
      documents.rows.map(row => (
        text(weight: 700, row.label),
        text(weight: 600, row.title),
        if row.here.len() > 0 { row.here.map(entry => link(label(entry.id), entry.titleNl)).join(linebreak()) } else if row.statusNl.starts-with("Ingelezen") { text(fill: muted, if grouping != none [Geen gebrek met een plek in dit document.] else [Geen bevinding met een plek in dit document.]) } else { text(fill: muted, row.statusNl) },
      )).flatten()
    }),
  )
}

// ---------------------------------------------------------------- rechecks

// Appendix D: the rechecks of findings after the evaluation, only in a signed report. Outside the seal and the signature.
#let rechecks = derived.at("rechecks", default: none)
#if rechecks != none [
  #pagebreak(weak: true)
  = #t.rechecks.title

  #par(t.rechecks.intro)
  #for entry in rechecks.entries {
    block(above: 11pt, below: 6pt, sticky: true, width: 100%, stroke: (top: 0.5pt + hairline), inset: (top: 5pt), {
      [#link(label(entry.findingId), text(weight: 700, prose(entry.titleNl))) #label(entry.anchor)]
      linebreak()
      text(weight: 600, entry.outcome)
      linebreak()
      set text(size: 8.5pt, fill: muted)
      [#id-text(entry.findingId) · #entry.criterion]
    })
    set text(size: 9.5pt)
    plain-list(entry.linesNl)
  }
  #for note in rechecks.notesNl { par(text(size: 9pt, fill: muted, note)) }
]
]
