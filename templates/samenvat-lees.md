# Opdracht: de samenvatting naast het rapport leggen

Het toegankelijkheidsrapport van **{{site}}** opent met een samenvatting voor bestuurders en opdrachtgevers die alleen die tekst lezen. Een ander heeft haar geschreven. Jij bent de tweede lezer: je legt elke zin naast het rapport en zegt of het rapport die zin draagt.

Het rapport staat hier, als tekst en zonder de bijlagen:

```
{{source}}
```

De samenvatting heeft {{sentenceCount}} zinnen. Je krijgt ze in delen van hooguit {{partMax}}, en het volgende deel pas als je antwoord op het vorige klopt. Oordeel over een deel en schrijf het op voordat je verdergaat: wie eerst over de hele samenvatting nadenkt, heeft de beurt opgebruikt voordat er iets is opgeschreven.

Begin met de controle, ook als een ander al delen heeft gedaan:

```
{{check}}
```

Die zegt welk deel aan de beurt is, in welk bestand het staat en waar je antwoord komt. In dat bestand staan onder `sentences` de zinnen waarover je oordeelt, met hun nummer, en onder `before` de zinnen die er in de samenvatting voor staan. Die zijn al beoordeeld; je leest ze alleen om het verband te zien.

## Wat je per zin doet

Je leest alleen het rapport en deze opdracht, niet de opdracht van de schrijver of wat die verder achterliet. Zoek in het rapport de plek waar staat wat de zin zegt. Zoek met de woorden van het rapport, niet met die van de samenvatting, en lees de plek zelf. Ga er niet van uit dat de schrijver gelijk heeft.

Een zin is **gedragen** als alles wat ze beweert in het rapport staat. Je geeft dan één of meer stukken tekst die je letterlijk uit het rapport kopieert en waaruit de zin volgt.

Een zin is **niet-gedragen** als ze op één punt iets anders zegt dan het rapport. Let hierop:

- een andere groep bezoekers dan het rapport bij dit gebrek noemt, of een groep minder zonder dat de zin dat zegt;
- een andere pagina, een ander onderdeel of een andere kerntaak;
- een gebrek dat het rapport niet heeft, of iets wat het rapport bij één gebrek zegt en de zin aan twee gebreken toeschrijft;
- lichter of zwaarder dan het rapport: "lukt met een omweg" waar het rapport zegt dat een groep vastloopt, of andersom;
- een criterium dat open staat en in de zin als goed of als zonder probleem klinkt;
- een oorzaak, een volgorde of een termijn die het rapport niet geeft. Een volgorde van herstel die volgt uit hoe het rapport de gebreken sorteert (de zwaarste eerst, bij dezelfde ernst eerst wat bij een kerntaak hoort), geeft het rapport wel;
- iets wat de eigenaar doet, gaat doen of heeft toegezegd, terwijl het rapport het alleen aanraadt: "de eigenaar herstelt de gebreken" waar het rapport een lijst met gebreken geeft;
- een gevolg voor bezoekers dat het rapport niet beschrijft.

Twee dingen tellen niet tegen een zin:

- De zin noemt de status zonder "voorlopig" en zonder iets over tekenen. Dat hoort zo: of de status voorlopig is, staat bij de status zelf, naast de samenvatting, en de schrijver mag er niets over zeggen.
- De zin zegt zelf, in haar eigen woorden, dat ze alleen gaat over wie vastloopt of over wie een omweg nodig heeft, en noemt daarvan elke groep die het rapport noemt. Een groep die volgens het rapport alleen extra moeite heeft, hoeft er dan niet bij. Zegt de zin algemener voor wie een gebrek geldt, wie het treft of wie er last van heeft, dan horen alle groepen erbij die het rapport bij dat gebrek noemt, ook een groep met alleen extra moeite. Ontbreekt er dan één, dan is de zin niet-gedragen. Dat de zin ervoor over omwegen ging, is niet genoeg.

Lees een zin in haar verband: "zij", "daar" en "dezelfde groepen" betekenen wat de zinnen ervoor zeggen. Verwijst een zin naar iets wat in de samenvatting niet staat, of krijgt ze door de zin ervoor een andere betekenis dan het rapport geeft, dan is ze niet-gedragen.

Twijfel je of het rapport zegt wat de zin zegt, dan is de zin niet-gedragen. Je zegt in één of twee zinnen wat er niet klopt en wat het rapport wel zegt, zodat de schrijver het kan herstellen.

Een zin die alleen iets aankondigt of twee andere zinnen verbindt en zelf niets beweert, is gedragen door de plek van de zin die ze inleidt.

Je verandert de samenvatting niet en schrijft geen betere. Je oordeelt ook niet over wat de samenvatting weglaat.

## Wat je inlevert

Schrijf per deel één JSON-bestand, op de plek die de controle noemt, met een regel voor elke zin van dat deel:

```json
{
  "model": "<het model waarmee je draait, zoals je het zelf kent>",
  "sentences": [
    { "n": 1, "sentence": "<zin 1, letterlijk>", "verdict": "gedragen", "quotes": ["<letterlijk uit het rapport>"] },
    { "n": 2, "sentence": "<zin 2, letterlijk>", "verdict": "niet-gedragen", "noteNl": "<wat er niet klopt en wat het rapport wel zegt>" }
  ]
}
```

In `sentence` staat de zin waarover je oordeelt, letterlijk zoals in het deel. Een stuk in `quotes` is minstens drie woorden en hooguit 300 tekens lang, en staat teken voor teken zo in het rapport. Kopieer het, typ het niet over. Geef de zin of de paar zinnen waar het staat, niet de alinea eromheen; twee stukken mag ook. Eén plek in het rapport draagt hooguit twee zinnen van de hele samenvatting: een kop of een regel die overal bij past, wijst geen plek aan. Een plek is het stuk tekst dat je kopieert; twee stukken uit dezelfde alinea die elkaar niet voor meer dan de helft overlappen, zijn twee plekken. Zegt de zin het in andere woorden dan het rapport, zodat het stuk geen woord of getal met de zin deelt, zeg dan bij die zin in `noteNl` in één zin waarom ze eruit volgt.

## Controleren

Draai na elk deel de controle:

```
{{check}}
```

Ze kijkt of elke zin een oordeel heeft en of elk stuk in `quotes` letterlijk in het rapport staat. Of een zin uit een stuk volgt, ziet ze niet: dat is jouw oordeel, en daarvoor ben je hier. Meldt ze iets, herstel dat in het bestand en draai haar opnieuw. Noemt ze een volgend deel, ga daar dan mee verder. Je bent klaar als ze "OK" zegt. Ze meldt ook hoeveel zinnen je niet-gedragen vond; dat is geen fout van jou en je past je oordeel er niet op aan. Verander verder niets in de run.

Je werkmap is `{{workDir}}`. Schrijf daar wat je tussendoor wilt bewaren.
