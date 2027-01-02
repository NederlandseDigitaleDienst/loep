# Taken voor loep. Een onderzoek in volgorde: install, explore, (verkenner-agent), sweep, tasks, (agents), report, (weegagent), render. De namen volgen de commando's van de toolbox.

toolbox := justfile_directory() / "toolbox"
cli := "node " + toolbox / "src/cli.ts"

# Toon de beschikbare taken
default:
    @just --list

# Installeer alles wat de toolbox zelf nodig heeft: de vastgepinde pakketten en de drie browsers. Controleert daarna wat er verder op de machine staat
install:
    cd {{toolbox}} && npm ci
    cd {{toolbox}} && if [ "$(uname)" = Linux ] && command -v apt-get >/dev/null; then npx playwright install --with-deps chromium firefox webkit; else npx playwright install chromium firefox webkit; fi
    @just doctor

# Installeer de hulpprogramma's voor pdf, documenten van de site, tekst in beeld, video en geluid, op Linux ook bubblewrap voor de grens om een agent, en haal het spraakmodel op. Met Homebrew (macOS) alles; op Debian en Ubuntu wat de pakketbron heeft
tools:
    #!/usr/bin/env sh
    set -e
    if command -v brew >/dev/null; then
      brew install typst poppler qpdf verapdf openjdk ffmpeg tesseract tesseract-lang whisper-cpp ripgrep
    elif command -v apt-get >/dev/null; then
      sudo apt-get update -qq
      sudo apt-get install -y -qq poppler-utils qpdf ffmpeg tesseract-ocr tesseract-ocr-nld default-jre-headless ripgrep bubblewrap
      echo "typst, verapdf en whisper-cpp zitten niet in de pakketbron: zie https://github.com/typst/typst, https://verapdf.org en https://github.com/ggml-org/whisper.cpp. Zonder werkt de rest; just doctor zegt wat ontbreekt."
    else
      echo "Geen Homebrew of apt gevonden. Installeer zelf: typst, poppler, qpdf, verapdf, java, ffmpeg, tesseract (met Nederlands), whisper-cpp, ripgrep en op Linux bubblewrap. just doctor zegt wat ontbreekt."
    fi
    if command -v whisper-cli >/dev/null; then
      mkdir -p "$HOME/.cache/whisper"
      [ -f "${LOEP_WHISPER_MODEL:-$HOME/.cache/whisper/ggml-small.bin}" ] || curl -L --fail -o "$HOME/.cache/whisper/ggml-small.bin" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin
    fi
    just doctor

# Zeg wat er op deze machine staat en wat ontbreekt. Zonder een hulpprogramma werkt de rest gewoon; de meting die het nodig heeft meldt zich dan als niet beschikbaar
doctor:
    #!/usr/bin/env sh
    ok() { printf '  aanwezig   %s\n' "$1"; }
    oud() { printf '  TE OUD     %s\n             %s\n' "$1" "$2"; }
    # Is version $1 lower than $2? The first two numbers count.
    lager() { awk -v a="$1" -v b="$2" 'BEGIN { split(a, x, "."); split(b, y, "."); exit !((x[1] + 0 < y[1] + 0) || (x[1] + 0 == y[1] + 0 && x[2] + 0 < y[2] + 0)) }'; }
    # A tool with a lowest version: only where the code shows it needs one. $1 name and what for, $2 found version, $3 lowest, $4 why.
    vanaf() { if [ -n "$2" ] && lager "$2" "$3"; then oud "$1: versie $2" "$4"; else ok "$1: versie ${2:-onbekend}"; fi; }
    eerste() { "$@" 2>&1 | head -1; }
    mist() { printf '  ONTBREEKT  %s\n             %s\n' "$1" "$2"; }
    echo "Nodig:"
    # Node: toolbox/package.json asks for 22.18, the first version that runs TypeScript without a flag.
    if command -v node >/dev/null; then vanaf "node" "$(node --version | sed 's/^v//')" 22.18 "de toolbox draait TypeScript direct met node en heeft Node.js 22.18 of nieuwer nodig (engines in toolbox/package.json)"; else mist "node" "installeer Node.js 22.18 of nieuwer"; fi
    # npm ls fails when a package is missing or has another version than package.json asks for, such as after an update of the plugin or a pull.
    if [ -d "{{toolbox}}/node_modules" ] && (cd "{{toolbox}}" && npm ls --depth=0 >/dev/null 2>&1); then ok "pakketten van de toolbox"; else mist "pakketten van de toolbox, in de versies die deze versie van loep vraagt" "just install"; fi
    # The Playwright of the toolbox itself: npx would fetch the newest one when node_modules is missing, and report on its browsers instead.
    browsers_present() {
      playwright="{{toolbox}}/node_modules/.bin/playwright"
      [ -x "$playwright" ] || return 1
      locations="$("$playwright" install --dry-run chromium firefox webkit 2>/dev/null | awk '/Install location/ {print $3}')"
      [ -n "$locations" ] || return 1
      printf '%s\n' "$locations" | while read -r location; do [ -d "$location" ] || exit 1; done
    }
    if browsers_present; then ok "Chromium, Firefox en WebKit voor de metingen"; else mist "Chromium, Firefox en WebKit voor de metingen, in de versies van deze Playwright" "just install"; fi
    echo "Voor een deel van het werk:"
    # typst: the report is compiled with --pdf-standard ua-1 and the template uses pdf.artifact; both came with typst 0.14.
    if command -v typst >/dev/null; then vanaf "typst (rapport en verklaring als pdf)" "$(eerste typst --version | awk '{print $2}')" 0.14 "het rapport wordt gemaakt als PDF/UA-1 (--pdf-standard ua-1, pdf.artifact); dat kan vanaf typst 0.14"; else mist "typst (rapport en verklaring als pdf)" "just tools; zonder typst krijg je alleen Markdown"; fi
    if command -v pdfinfo >/dev/null && command -v pdftotext >/dev/null && command -v pdftoppm >/dev/null; then ok "poppler: pdfinfo, pdftotext en pdftoppm (pdf-bestanden van de site: tekst, tags en beeld; controle van het eigen rapport): versie $(eerste pdfinfo -v | awk '{print $3}')"; else mist "poppler: pdfinfo, pdftotext en pdftoppm (pdf-bestanden van de site)" "just tools; zonder poppler is van een pdf geen tekst, geen tekst per tag en geen beeld gelezen"; fi
    # qpdf: a pdf is read with --json --json-stream-data=none; that option came with qpdf 11.
    if command -v qpdf >/dev/null; then vanaf "qpdf (pdf-bestanden van de site: tags, tekstalternatieven, formuliervelden, bladwijzers)" "$(eerste qpdf --version | awk '{print $3}')" 11.0 "een pdf wordt gelezen met --json-stream-data; dat kan vanaf qpdf 11"; else mist "qpdf (pdf-bestanden van de site)" "just tools; zonder qpdf is van een pdf alleen gelezen wat pdfinfo zegt"; fi
    if command -v verapdf >/dev/null; then ok "verapdf (PDF/UA-1 van pdf-bestanden van de site en van het eigen rapport): versie $(eerste verapdf --version | awk '{print $2}')"; else mist "verapdf (PDF/UA-1)" "just tools; zonder verapdf is PDF/UA niet gecontroleerd"; fi
    # java: the classes in vnu.jar are built for Java 11.
    if command -v java >/dev/null; then vanaf "java (geldige HTML met de Nu-validator, en verapdf)" "$(eerste java -version | sed -n 's/.*version "\([^"]*\)".*/\1/p')" 11.0 "de Nu-validator (vnu.jar) is gebouwd voor Java 11 of hoger"; else mist "java (geldige HTML met de Nu-validator, en verapdf)" "just tools"; fi
    if command -v tesseract >/dev/null; then ok "tesseract (tekst in afbeeldingen, contrast van tekst in beeld, scans in pdf-bestanden): versie $(eerste tesseract --version | awk '{print $2}')"; else mist "tesseract (tekst in afbeeldingen, scans in pdf-bestanden)" "just tools"; fi
    if command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null; then ok "ffmpeg en ffprobe (video en geluid): versie $(eerste ffmpeg -version | awk '{print $3}')"; else mist "ffmpeg en ffprobe (video en geluid)" "just tools"; fi
    if command -v rg >/dev/null; then ok "ripgrep (OpenCode doorzoekt er bestanden mee): versie $(eerste rg --version | awk '{print $2}')"; else mist "ripgrep (OpenCode doorzoekt er bestanden mee)" "just tools; alleen nodig als loep OpenCode start en OpenCode het zelf nog niet ophaalde"; fi
    # On macOS sandbox-exec is part of the system. Whether the fence holds, loep doctor tries.
    if [ "$(uname)" = Linux ]; then if command -v bwrap >/dev/null; then ok "bubblewrap (de grens om een agent die loep start): versie $(eerste bwrap --version | awk '{print $2}')"; else mist "bubblewrap (de grens om een agent die loep start)" "just tools; zonder bubblewrap start loep geen agent, zie docs/harnas.md"; fi; fi
    if command -v whisper-cli >/dev/null; then ok "whisper-cli (spraak uitschrijven): versie $(whisper-cli --version 2>&1 | sed -n 's/.*version:* *v*\([0-9][0-9A-Za-z.-]*\).*/\1/p' | head -1)"; else mist "whisper-cli (spraak uitschrijven)" "just tools"; fi
    model="${LOEP_WHISPER_MODEL:-$HOME/.cache/whisper/ggml-small.bin}"
    # The name of a model says little: the sha256 says which file it is. A run records the same hash with every measurement that listens.
    if [ -f "$model" ]; then ok "spraakmodel voor whisper: $(basename "$model"), sha256 $( (command -v sha256sum >/dev/null && sha256sum "$model" || shasum -a 256 "$model") | awk '{print $1}')"; else mist "spraakmodel voor whisper" "just tools, of zet LOEP_WHISPER_MODEL op het pad van een model"; fi
    echo "Optioneel:"
    # A real screen reader in a virtual Mac: never missing, a run works the same without it.
    vm="${LOEP_VOICEOVER_VM:-loep-voiceover}"
    if ! command -v lume >/dev/null; then printf '  niet ingericht  %s\n                  %s\n' "virtuele Mac met VoiceOver (loep audit voiceover): lume staat niet op deze machine" "alleen nodig voor een echte schermlezer naast de nagebootste; zie docs/voiceover.md en just voiceover-setup"
    elif ! lume get "$vm" >/dev/null 2>&1; then printf '  niet ingericht  %s\n                  %s\n' "virtuele Mac met VoiceOver (loep audit voiceover): lume $(eerste lume --version) is er, de virtuele Mac $vm niet" "just voiceover-setup"
    else
      ok "virtuele Mac met VoiceOver (loep audit voiceover): $vm, lume $(eerste lume --version)"
      # A running guest the host keeps this process from: said here, before a start waits for it.
      if {{cli}} audit voiceover status 2>/dev/null | grep -q '"refused":'; then printf '  LET OP     %s\n             %s\n' "de virtuele Mac $vm draait, maar is vanuit dit proces niet bereikbaar: de host weigert het verkeer (No route to host)" "kijk onder Systeeminstellingen > Privacy en beveiliging > Lokaal netwerk of het programma waarin je dit draait daar aan staat"; fi
    fi
    echo "Een run legt zelf vast waarmee is gemeten; zie het rapport onder Gereedschap en Herleidbaarheid. TE OUD staat er alleen waar de toolbox aantoonbaar een versie nodig heeft; van de andere hulpprogramma's is geen laagste versie bekend."

# Richt de optionele virtuele Mac met VoiceOver in (loep audit voiceover): controleert lume en de virtuele Mac, zet in de virtuele Mac wat zonder mens kan en zegt per stap wat je zelf moet doen. Installeert niets op deze machine; zie docs/voiceover.md
voiceover-setup:
    {{cli}} audit voiceover setup

# Draai de unittests
test *flags:
    cd {{toolbox}} && node --test {{flags}} 'test/**/*.test.ts'

# Draai het i-de van n delen van de unittests, verdeeld op gemeten duur (toolbox/test/durations.json), zoals de volledige controle op GitHub doet
test-shard i n:
    cd {{toolbox}} && node scripts/run-tests.ts $(node scripts/test-shard.ts {{i}} {{n}})

# Bewust zonder --test-force-exit: die vlag verbergt een fout die na de laatste test valt en een handle die blijft openstaan. Dan is het voorstel groen en hangt of faalt hetzelfde bestand in de queue, waar de delen zonder die vlag draaien

# Draai alle tests behalve die in toolbox/test/heavy-tests.txt (browser, testsite of veraPDF): een paar minuten, voor tussendoor en voor de snelle controle op een voorstel. Een nieuw testbestand hoort er vanzelf bij
test-quick:
    cd {{toolbox}} && node --test $(node scripts/test-shard.ts --light)

# Controleer de types, dat een mislukte meting geen lege uitkomst wordt (toolbox/scripts/empty-catch.ts), en dat elke pagina via de laag opent (toolbox/scripts/page-layer.ts)
check:
    cd {{toolbox}} && npx tsc --noEmit
    cd {{toolbox}} && node scripts/empty-catch.ts
    cd {{toolbox}} && node scripts/page-layer.ts

# Controleer de procedurecatalogus
procedures:
    {{cli}} dev procedures

# Vind de pagina's van een site en schrijf de opdracht voor de verkenner; start daarna één agent met <run>/explore/verken.md
explore url run:
    {{cli}} audit inventory {{url}} --out {{run}}
    {{cli}} audit sample --run {{run}}
    {{cli}} audit explore --run {{run}}

# Een snelle meting zonder taalmodel, voor een pipeline: de regelsets in licht en donker, reflow en zoom, op de pagina's in --urls <bestand> of op een kleine steekproef. Met --baseline <summary.json> vergelijkt het met een eerdere meting en faalt het als iets slechter is. Los van een onderzoek: explore weigert zo'n run
quick url run *flags:
    {{cli}} quick {{url}} --out {{run}} {{flags}}

# Tel hoeveel ingebouwde gebreken van de testsite de vergelijking van quick vangt: de run van de variant met gebreken, gemeten met --baseline van de schone tweeling. Zie validatie/snelle-meting/README.md
quick-key run:
    node {{toolbox}}/scripts/quick-key.ts {{run}}

# De vergelijking met onderzoeken van deskundigen: package maakt een blind formulier en een sleutel, check controleert een ingevuld formulier, outcome rekent de uitkomst uit. Zie validatie/deskundigen/README.md
[no-cd]
expert-comparison *args:
    node {{toolbox}}/scripts/expert-comparison.ts {{args}}

# Vergelijk de lijst met de gedeelde lezing van de onderzoeksbureaus (toolbox/data/shared-readings.json) met de issues van WCAG-Audit-Discussions op GitHub. Faalt als een status veranderde of een issue nieuw is
shared-readings:
    node {{toolbox}}/scripts/shared-readings.ts

# Meet op de testsite wat de poort van een afgerond onderzoek (quick --from) vangt en hoeveel ze meldt als er niets veranderde. Met --quick ook wat gewoon quick op dezelfde pagina's vangt. Zie validatie/snelle-meting/README.md
gate-key out *flags:
    node {{toolbox}}/scripts/gate-key.ts {{out}} {{flags}}

# Na de verkenner: controleer het sitemodel, trek de steekproef opnieuw (vensters van derden vallen eruit), meet alles, ook de documenten, en vraag de poort. Een tweede keer meet alleen wat veranderd is en slaat de controle over als niets veranderde sinds een geslaagde controle in de laatste zes uur; met --fresh alles opnieuw, ook de controle. De veegronde meet drie pagina's tegelijk; met --at-once <n> zijn het er n, meer dan drie alleen als de eigenaar van de site meer agents toestaat: nooit meer dan het sessieproces van de run toelaat, met dezelfde tijd tussen twee navigaties
sweep run *flags:
    {{cli}} audit check-site --run {{run}} $(case " {{flags}} " in (*" --fresh "*) echo --fresh;; esac)
    {{cli}} audit sample --run {{run}}
    {{cli}} audit sweep --run {{run}} {{flags}}
    -{{cli}} audit gate --run {{run}}

# Zet de opdrachten voor de agents klaar en zeg welke nog open staan (rondgangen, beoordelingen, verificaties)
tasks run:
    {{cli}} audit tasks --run {{run}}
    {{cli}} audit pending --run {{run}}

# Zeg in welke fase een run is, zonder iets te schrijven
status run:
    {{cli}} audit pending --run {{run}}

# Reken de verwachte duur per onderdeel en in totaal uit, naast wat de run al heeft gemeten. Kan vanaf de inventaris en zegt halverwege wat er nog komt; schrijft niets. Met --at-once <n> voor het aantal agents tegelijk en de pagina's tegelijk in de veegronde, --json voor wie verder rekent
estimate run *flags:
    {{cli}} audit estimate --run {{run}} {{flags}}

# Verzamel de open punten van een of meer runs per soort en per criterium: de werklijst voor wie de veegronde verbetert. Schrijft niets; met --json voor wie verder rekent
gaps run *meer:
    {{cli}} audit gaps --run {{run}} {{meer}}

# Schrijf voor elk criterium dat open bleef door loep zelf een tekst voor een issue op de repository van loep, zonder adres of naam van de site. Verstuurt niets; met --out <map> een bestand per tekst, --json voor wie verder rekent
feedback run *flags:
    {{cli}} audit feedback --run {{run}} {{flags}}

# Zet het rapport van een run als voorbeeld op de site van loep: het fragment komt tussen <!-- rapport --> en <!-- /rapport --> in site/rapport/index.html, in de kop en voet van de site
site-rapport run:
    #!/usr/bin/env sh
    set -e
    fragment="$(mktemp)"
    {{cli}} audit render --run "{{run}}" --embedded > "$fragment"
    node -e 'const fs = require("node:fs"); const [page, fragment] = process.argv.slice(1); const html = fs.readFileSync(page, "utf8"); const start = "<!-- rapport -->\n", end = "<!-- /rapport -->"; const from = html.indexOf(start), to = html.indexOf(end); if (from < 0 || to < from) throw new Error(page + " heeft geen <!-- rapport --> en <!-- /rapport -->"); fs.writeFileSync(page, html.slice(0, from + start.length) + fs.readFileSync(fragment, "utf8") + html.slice(to));' "{{justfile_directory()}}/site/rapport/index.html" "$fragment"
    rm -f "$fragment"
    echo "site/rapport/index.html bijgewerkt"

# Controleer site/afgespeeld/ na een wijziging: per moment wat er over het podium staat, tegen de opgeslagen telling, en of springen hetzelfde beeld geeft als afspelen. Beide spelen op het tempo van de browser en duren elk zo'n tien minuten. Met --live speelt het daarna de hele weergave in echte tijd met de stem af (zo lang als de weergave duurt) en meldt het afgebroken of overgeslagen zinnen; momenten die minder tonen dan .github/scripts/site-proef-afspelen.json noemt het om na te kijken
afgespeeld-check *args:
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{justfile_directory()}}"
    python3 -m http.server 8790 --bind 127.0.0.1 --directory site >/dev/null 2>&1 &
    server=$!
    trap 'kill $server' EXIT
    sleep 1
    url="http://127.0.0.1:8790/afgespeeld/"
    status=0
    node .github/scripts/site-proef-beelden.mjs "$url" --against .github/scripts/site-proef-beelden.json || status=1
    node .github/scripts/site-proef-sprong.mjs "$url" || status=1
    if [[ " {{args}} " == *" --live "* ]]; then node .github/scripts/site-proef-afspelen.mjs "$url" --against .github/scripts/site-proef-afspelen.json || status=1; fi
    exit $status

# Maak de evaluatie van een run waarvan alle opdrachten klaar zijn, en de opdracht voor de agent die de bevindingen weegt. Het rapport maakt daarna just render
report run naam organisatie model:
    {{cli}} audit evaluate --run {{run}} --name "{{naam}}" --organisation "{{organisatie}}" --model "{{model}}"
    @echo "Start nu één agent met {{run}}/tasks/weeg/taak.md: hij legt per bevinding vast wie ze hindert, en daaruit volgt de ernst. Draai daarna just render {{run}}. Zonder weging houdt elke bevinding de ernst van haar beoordelaar, en het rapport zegt dat."

# Pas de weging toe als de weegagent een antwoord schreef, maak het rapport en verzegel de run. Is de run al afgetekend, dan maakt het alleen het afgetekende rapport opnieuw: wegen en verzegelen zou de handtekening laten vervallen
render run:
    #!/usr/bin/env sh
    set -e
    if [ -f "{{run}}/signed/signature.json" ]; then
      {{cli}} audit render --run "{{run}}"
      echo "De run is afgetekend: alleen het afgetekende rapport in {{run}}/signed/ is opnieuw gemaakt. Er is niet gewogen en niet verzegeld."
      exit 0
    fi
    if [ -n "$(ls "{{run}}/verdicts/weging" 2>/dev/null)" ]; then {{cli}} audit check-weigh --run "{{run}}"; fi
    {{cli}} audit weigh --run "{{run}}"
    {{cli}} audit render --run "{{run}}"
    {{cli}} audit seal --run "{{run}}"
    echo "Rapport: {{run}}/report/rapport.pdf, rapport-kort.pdf (zonder bijlage A) en rapport.md. Het is een verzegeld concept tot iemand het leest en tekent met: {{cli}} audit sign --run {{run}} --name ... --role ... --organisation ... Daarna maakt just render {{run}} het afgetekende rapport in {{run}}/signed/"

# Leg twee evaluaties van dezelfde site naast elkaar (opgelost, gebleven, nieuw) en schrijf het werkdocument verschil.md in de map uit
diff vorige nieuwe uit:
    {{cli}} dev diff --previous {{vorige}} --current {{nieuwe}} --out {{uit}}

# IJk de instrumenten op de testgevallen van de ACT-regels van W3C: per instrument en per regel terecht gevonden, gemist en onterecht gemeld. Geen stap van een onderzoek. Haalt de gevallen één keer op naar een map buiten de repository en serveert ze lokaal; de uitkomst komt in validatie/ijkset/<datum>
calibrate *flags:
    {{cli}} dev calibrate {{flags}}

# Maak het regelregister: per regel van elke regelset wat de ijkmeting en afgeronde onderzoeken erover zeggen. Met --runs <bestand> een lijst mappen van afgeronde onderzoeken, één per regel; zonder alleen de ijkmeting. Geen stap van een onderzoek en niets leest het; de uitkomst komt in validatie/regelregister/<datum>
rule-register *flags:
    node {{toolbox}}/scripts/rule-register.ts {{flags}}

# Controleer dat elk bestand een rechthebbende en een licentie heeft (REUSE); nieuwe bestandstypes komen in REUSE.toml
reuse:
    uvx --from 'reuse[charset-normalizer]' reuse lint

# Reken alle hashes van een run na
verify run:
    {{cli}} audit verify --run {{run}}

# Serveer de testsite met ingebouwde gebreken en de schone tweeling (poorten 4710, 4711 en 4712)
testsite *args:
    node {{toolbox}}/fixtures/serve.ts {{args}}

# Serveer de testsite met lastige pagina's: een kant die fout lijkt en goed is, en dezelfde pagina's echt fout (poorten 4720, 4721 en 4722)
testsite-lastig *args:
    node {{toolbox}}/fixtures/lastig/serve.ts {{args}}

# Serveer de testsite met een lange pdf: een jaarverslag waarin alles klopt en een waarin beelden en tekst zonder tag staan (poorten 4730 en 4731)
testsite-pdf *args:
    node {{toolbox}}/fixtures/pdf/serve.ts {{args}}

# Serveer de testsite voor de structuur van een lange pdf: een woonplan waarvan de tags kloppen en een met fouten in koppen, tabellen, lijsten en volgorde (poorten 4732 en 4733)
testsite-pdf-structuur *args:
    node {{toolbox}}/fixtures/pdf-structure/serve.ts {{args}}

# Serveer de testsite voor kleur in een pdf: een groenplan waarin alles klopt en een met te weinig contrast, betekenis door kleur alleen en onleesbare letters (poorten 4734 en 4735)
testsite-pdf-kleur *args:
    node {{toolbox}}/fixtures/pdf-colour/serve.ts {{args}}

# Serveer de testsite voor een formulier in een pdf: een aanvraag waarin alles klopt en een met fouten in labels, meldingen, toetsenbord, tabvolgorde en namen (poorten 4738 en 4739)
testsite-pdf-formulier *args:
    node {{toolbox}}/fixtures/pdf-forms/serve.ts {{args}}

# Serveer de testsite waar een gebrek pas na een tweede handeling te zien is: een waarin alles klopt en een met vijf gebreken (poorten 4740 en 4741)
testsite-tweede-handeling *args:
    node {{toolbox}}/fixtures/tweede-handeling/serve.ts {{args}}

# Serveer de testsite met samengestelde onderdelen (4.1.2): knoppen die van naam wisselen, kaarten die omdraaien en carrousels, een keer goed en een keer fout (poorten 4745 en 4746)
testsite-samengesteld *args:
    node {{toolbox}}/fixtures/composed/serve.ts {{args}}

# Toets zonder taalmodel op die pagina's: per geval of het dossier de feiten bevat waarop goed en fout uit elkaar te houden zijn (toolbox/fixtures/lastig/evidence.ts). Faalt als een feit ontbreekt dat er hoort te zijn, en als een bekend gat dicht blijkt. Met --out <map>, --variant clean of defect, --runs <map> om bestaande runs opnieuw te lezen
lastig-check *flags:
    node {{toolbox}}/scripts/lastig-check.ts {{flags}}

# Meet de regie op testsites die iets onverwachts doen (toolbox/fixtures/onverwacht/README.md): run --label <naam> --agent <agent> --model <model> [--loep <checkout>], compare <voor> <na>, of serve <id>
scenarios *args:
    node {{toolbox}}/scripts/scenarios.ts {{args}}

# Toets zonder taalmodel of elke uitkomst uit die scenario's haalbaar is, en of een bekende foute aanpak zakt. Ruim een uur; met --only <id> een deel
scenarios-check *flags:
    node {{toolbox}}/scripts/scenarios-check.ts {{flags}}

# Regressietoets van de veegronde op de testsite, zonder taalmodel: inventory, het vaste sitemodel uit toolbox/fixtures/sweep, collect, contrast, states en documents op beide varianten, en per gebrek uit de sleutel of het bewijs in het dossier staat (toolbox/fixtures/evidence.ts), en of elk dossier onder de grens van toolbox/src/lib/dossier-size.ts blijft. Faalt als iets uit de basislijn ontbreekt of de tweeling bewijs krijgt. Met --out <map>, --at-once <n>, --variant defect of clean, --fixed-ports om de testsite op 4710 tot en met 4712 te serveren zodat de runs in <out>/runs een bevroren veegronde voor een meting kunnen zijn, --allow-writes [--max-writes <n>] om elke inventaris te maken met toestemming om te versturen naar de site van de variant en naar Kijkpunt, elk met een eigen budget, voor een meting die mag versturen, --disruptions om ook de storingen uit toolbox/fixtures/disruptions.ts te meten en te toetsen, --only-disruptions om hetzelfde alleen op de pagina's van de storingen en de pagina met de vragenlijst te doen en de sleutel alleen daar te toetsen (zo draait de merge queue ze), --runs <map> om bestaande runs opnieuw te lezen, --from-report <sweep-check.json> (twee keer, de artefacten van de CI) en --update-baseline om de basislijn bij te werken
sweep-check *flags:
    node {{toolbox}}/scripts/sweep-check.ts {{flags}}

# De regressietoets zoals de CI hem draait: Lindewaard en Berkenveen elk in een eigen proces tegelijk, met --at-once 3, in <out>/lindewaard en <out>/berkenveen. Ongeveer 17 minuten in plaats van ruim een half uur. Extra vlaggen gaan naar beide mee. Faalt als een van de twee faalt
sweep-check-fast out *flags:
    #!/usr/bin/env bash
    set -uo pipefail
    mkdir -p "{{out}}"
    node {{toolbox}}/scripts/sweep-check.ts --variant defect --at-once 3 --out "{{out}}/lindewaard" {{flags}} > "{{out}}/lindewaard.log" 2>&1 & defect=$!
    node {{toolbox}}/scripts/sweep-check.ts --variant clean --at-once 3 --out "{{out}}/berkenveen" {{flags}} > "{{out}}/berkenveen.log" 2>&1 & clean=$!
    wait $defect; a=$?
    wait $clean; b=$?
    tail -n 2 "{{out}}/lindewaard.log" "{{out}}/berkenveen.log"
    exit $(( a || b ))

# Log een run in op de testsite met het testaccount van de testsite, voor een meting met agents: de code vult het inlogformulier, alleen op 127.0.0.1. Het wachtwoord blijft in toolbox/fixtures/account.ts
testsite-login run:
    node {{toolbox}}/fixtures/login.ts --run {{run}}

# Hoe vaak de testsite iemand uitlogde, uit het log van just testsite (standaard toolbox/runs/fixture-server.log). Faalt boven nul
testsite-logouts log=(toolbox / "runs/fixture-server.log"):
    node {{toolbox}}/fixtures/login.ts --logouts {{log}}

# Bouw de testsite opnieuw uit de bronnen in toolbox/fixtures/src
testsite-build:
    node {{toolbox}}/fixtures/build.ts
    node {{toolbox}}/fixtures/lastig/build.ts

# Zet een nieuwe versie klaar op een branch: alle versienummers en het deel in CHANGELOG.md (met de fragmenten uit changelog.d/, via towncrier), als één commit. Daarna een voorstel naar main. Weigert zonder meting in validatie/versies/<versie>.json, tenzij met --unmeasured "<reden>"; die reden komt in CHANGELOG.md
[positional-arguments]
release-prepare version *flags:
    node {{toolbox}}/scripts/release.ts prepare "$@"

# Na de merge, op main: tag de versie, zet de tag op GitHub en maak de release met de tekst uit CHANGELOG.md
release-tag:
    node {{toolbox}}/scripts/release.ts tag
