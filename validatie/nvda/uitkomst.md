# Uitkomst van de proef met NVDA

Gemaakt door `toolbox/scripts/nvda-compare.ts`; niet met de hand bijwerken. Wat het betekent staat in [README.md](README.md).

NVDA 2026.3.3 met Chrome 159.0.8154.59 op Windows 10.0.26100, 4 rondes. De nagebootste schermlezer en de toegankelijkheidsboom: Chrome 159.0.8154.59.

## Cijfers

| Wat | Uitkomst |
|---|---|
| Gevallen, elk per site geteld | 64 |
| Mislukte metingen | 0 van 256 |
| Zelfde antwoord in alle rondes | 64 van 64 |
| Ook woord voor woord gelijk in alle rondes | 60 van 64 |
| Voorgelezen regels die in elke ronde gelijk zijn | 677 van 679 (99,7%) |
| NVDA anders dan de opbouw van de pagina doet verwachten | 5 van 64 |
| NVDA anders dan de nagebootste schermlezer | 5 van 50 |
| De nagebootste schermlezer kan het niet zeggen, NVDA wel | 14 |
| NVDA anders dan de toegankelijkheidsboom | 2 van 35 |
| NVDA starten | 2 s, 2 s, 2 s, 2 s |
| Een hele ronde | 453 s, 449 s, 454 s, 448 s |
| Eén pagina van boven naar beneden, middelste waarde | 12 s |
| Eén geval met toetsen, middelste waarde | 7 s |

## Per geval

Krijgt wie luistert het feit? `Verwacht` volgt uit de opbouw van de pagina. Bij NVDA staat het antwoord per ronde als de rondes verschillen.

| Geval | Feit | Site | Verwacht | NVDA | Nagebootst | Boom | Wat NVDA zei |
|---|---|---|---|---|---|---|---|
| keuzegroep (1.3.1) | De keuzerondjes horen bij de vraag "Waar gaat uw bericht over?" | met gebreken | nee | nee | nee | nee | Waar gaat uw bericht over? / keuzerondje ingeschakeld Vraag / keuzerondje uitgeschakeld Melding |
| keuzegroep (1.3.1) | De keuzerondjes horen bij de vraag "Waar gaat uw bericht over?" | schoon | ja | ja | ja | ja | groepering Waar gaat uw bericht over? / keuzerondje ingeschakeld Vraag / keuzerondje uitgeschakeld Melding |
| vinkje (4.1.2) | Er is een selectievakje om een kopie te krijgen | met gebreken | nee | nee | nee | nee | invoerveld meerdere regels / buiten invoerveld Stuur mij een kopie van dit bericht |
| vinkje (4.1.2) | Er is een selectievakje om een kopie te krijgen | schoon | ja | ja | ja | ja | buiten invoerveld selectievakje uitgeschakeld / Stuur mij een kopie van dit bericht |
| plaatshouder (3.3.2) | Het veld heet E-mailadres | met gebreken | ja | ja | ja | ja | E-mailadres invoerveld |
| plaatshouder (3.3.2) | Het veld heet E-mailadres | schoon | ja | ja | ja | ja | E-mailadres (verplicht) invoerveld |
| link-zonder-naam (2.4.4) | De link naar Mastodon zegt waar hij heen gaat | met gebreken | nee | ja | nee | nee | knop samengevouwen Chat met ons / inhoudsinformatie oriëntatiepunt Naar boven link / contact linkedin link / contact mastodon link |
| link-zonder-naam (2.4.4) | De link naar Mastodon zegt waar hij heen gaat | schoon | ja | ja | ja | ja | knop samengevouwen Chat met ons / inhoudsinformatie oriëntatiepunt Naar boven zelfde pagina link / Gemeente Berkenveen op LinkedIn link / Gemeente Berkenveen op Mastodon link |
| rol-logo (4.1.2) | Het wapen in de voet is een afbeelding met de naam van de gemeente | met gebreken | ja | ja | ja | ja | link contact linkedin / afbeelding Gemeente Lindewaard / link Naar boven |
| rol-logo (4.1.2) | Het wapen in de voet is een afbeelding met de naam van de gemeente | schoon | ja | ja | ja | ja | link Gemeente Berkenveen op LinkedIn / afbeelding Gemeente Berkenveen / zelfde pagina link Naar boven |
| naar-boven (2.1.1) | Naar boven is een link | met gebreken | nee | ja | nee | ja | link Naar boven |
| naar-boven (2.1.1) | Naar boven is een link | schoon | ja | ja | ja | ja | zelfde pagina link Naar boven |
| zoekknop (2.5.3) | De knop heet Zoeken, zoals erop staat | met gebreken | nee | nee | nee | nee | banner oriëntatiepunt zoeken oriëntatiepunt Opdracht versturen knop |
| zoekknop (2.5.3) | De knop heet Zoeken, zoals erop staat | schoon | ja | ja | ja | ja | banner oriëntatiepunt zoeken oriëntatiepunt Zoeken knop |
| foto-zonder-alt (1.1.1) | Wat er op de foto staat | met gebreken | nee | nee | nee | nee | 12 mei 2026 / Unlabeled graphic To get missing image descriptions, open the context menu. |
| foto-zonder-alt (1.1.1) | Wat er op de foto staat | schoon | ja | ja | ja | ja | 12 mei 2026 / afbeelding De nieuwe fietsenstalling: een rij fietsen onder een overkapping. |
| vette-tussenkop (1.3.1) | "Wat verandert er voor u?" is een kop | met gebreken | nee | nee | nee | nee | Wat verandert er voor u? |
| vette-tussenkop (1.3.1) | "Wat verandert er voor u?" is een kop | schoon | ja | ja | ja | ja | kop niveau 2 Wat verandert er voor u? |
| opsomming (1.3.1) | De drie regels zijn een lijst | met gebreken | nee | nee | nee | nee | brengt de gemeente naar het fietsdepot. / - De stalling is elke dag open van 5 uur tot 1 uur. |
| opsomming (1.3.1) | De drie regels zijn een lijst | schoon | ja | ja | ja | ja | brengt de gemeente naar het fietsdepot. / lijst met 3 items • De stalling is elke dag open van 5 uur tot 1 uur. |
| engels-citaat (3.1.2) | Het citaat wordt met een Engelse stem gelezen | met gebreken | nee | nee | kan niet | kan niet | citaatblok "This bicycle parking is a great example of how a small town can make everyday travel easier for |
| engels-citaat (3.1.2) | Het citaat wordt met een Engelse stem gelezen | schoon | ja | ja | kan niet | kan niet | <en> buiten lijst citaatblok English (niet ondersteund) "This bicycle parking is a great example of how a small town can make everyday travel easier for |
| kadertitel (4.1.2) | Het venster van de speler heeft een naam | met gebreken | nee | nee | nee | nee | In deze korte video vertelt de wethouder over de nieuwe stalling. / frame De bouw van de fietsenstalling |
| kadertitel (4.1.2) | Het venster van de speler heeft een naam | schoon | ja | ja | ja | ja | In deze korte video vertelt de wethouder over de nieuwe stalling. / Videospeler: de bouw van de fietsenstalling frame De bouw van de fietsenstalling |
| schuif (4.1.2) | De hoogste prijs is een schuifregelaar | met gebreken | nee | nee | nee | nee | Hoogste prijs: 150 euro / 6 producten gevonden |
| schuif (4.1.2) | De hoogste prijs is een schuifregelaar | schoon | ja | ja | ja | ja | Hoogste prijs: 150 euro / schuifregelaar 150 |
| productkaart (4.1.2) | De kaart Paspoort is te bedienen | met gebreken | nee | ja | nee | nee | klikbaar kop niveau 2 Paspoort |
| productkaart (4.1.2) | De kaart Paspoort is te bedienen | schoon | ja | ja | ja | ja | lijst met 6 items kop niveau 2 knop Paspoort |
| tabbladen (4.1.2) | Restafval is een tabblad en is gekozen | met gebreken | nee | nee | nee | nee | klikbaar Restafval |
| tabbladen (4.1.2) | Restafval is een tabblad en is gekozen | schoon | ja | ja | ja | ja | tabblad geselecteerd Restafval |
| uitklapper-dicht (4.1.2) | Het antwoord is ingeklapt | met gebreken | nee | nee | nee | nee | knop Hoe geef ik een verhuizing door? |
| uitklapper-dicht (4.1.2) | Het antwoord is ingeklapt | schoon | ja | ja | ja | ja | kop niveau 2 knop samengevouwen Hoe geef ik een verhuizing door? |
| veld-met-fout (3.3.1) | Het veld is fout ingevuld en wat er moet staan | proefpagina | ja | ja | ja | ja | E-mailadres invoerveld vereist ongeldige invoer Vul een geldig e-mailadres in |
| tabelkoppen (1.3.1) | Bij een cel hoort de kop van de rij en van de kolom | met gebreken | nee | nee | nee | nee | kolom 2 9 tot 17 uur / kolom 3 Gesloten / rij 3 10 tot 16 uur |
| tabelkoppen (1.3.1) | Bij een cel hoort de kop van de rij en van de kolom | schoon | ja | ja | ja | ja | Gemeentehuis kolom 2 9 tot 17 uur / Milieustraat kolom 3 Gesloten / Dinsdag rij 3 10 tot 16 uur |
| vragenlijst (4.1.2) | Het eerste keuzerondje heet 1 | met gebreken | nee | nee | nee | nee | hoofdinhoud oriëntatiepunt sectie Hoe tevreden bent u? 1 is zeer ontevreden, 5 is zeer tevreden. groepering keuzerondje uitgeschakeld |
| vragenlijst (4.1.2) | Het eerste keuzerondje heet 1 | schoon | ja | ja | ja | ja | hoofdinhoud oriëntatiepunt sectie Hoe tevreden bent u? 1 is zeer ontevreden, 5 is zeer tevreden. groepering 1 keuzerondje uitgeschakeld |
| uitklapper-open (4.1.2) | Het antwoord is uitgeklapt | met gebreken | nee | nee | kan niet | kan niet | (stil) |
| uitklapper-open (4.1.2) | Het antwoord is uitgeklapt | schoon | ja | ja | kan niet | kan niet | uitgevouwen / uitgevouwen |
| bedankt (4.1.3) | Bedankt voor uw reactie, vanzelf | met gebreken | nee | nee | nee | kan niet | niet beschikbaar / niet beschikbaar |
| bedankt (4.1.3) | Bedankt voor uw reactie, vanzelf | schoon | ja | ja | ja | kan niet | Bedankt voor uw reactie. / niet beschikbaar |
| aantal-producten (4.1.3) | Het aantal gevonden producten, vanzelf | met gebreken | nee | nee | nee | kan niet | hoofdinhoud oriëntatiepunt / Zoek in de producten invoerveld leeg / p / a / s / p / o / o / r / t |
| aantal-producten (4.1.3) | Het aantal gevonden producten, vanzelf | schoon | ja | ja | ja | kan niet | hoofdinhoud oriëntatiepunt / Zoek in de producten invoerveld leeg / p / 3 producten gevonden / a / 2 producten gevonden / s / 1 product gevonden / p / o / o / r / t |
| aantal-afvalsoorten (4.1.3) | Het aantal gevonden afvalsoorten, vanzelf | met gebreken | ja | ja | ja | kan niet | z / 1 afvalsoort gevonden |
| aantal-afvalsoorten (4.1.3) | Het aantal gevonden afvalsoorten, vanzelf | schoon | ja | ja | ja | kan niet | z / 1 afvalsoort gevonden |
| formulier-leeg (3.3.1) | Wat er mis is, na versturen met lege velden | met gebreken | nee | nee | nee | kan niet | (stil) |
| formulier-leeg (3.3.1) | Wat er mis is, na versturen met lege velden | schoon | ja | ja | nee | kan niet | Naam (verplicht) invoerveld ongeldige invoer Vul uw naam in. leeg / bericht Het formulier is nog niet verstuurd. Controleer deze velden: / Vul uw naam in. link zelfde pagina / Vul een e-mailadres in, bijvoorbeeld naam@voorbeeld.nl. link zelfde pagina / Vul ... |
| venster-open (4.1.2) | Er opent een venster over het paspoort | met gebreken | nee | nee | kan niet | kan niet | (stil) |
| venster-open (4.1.2) | Er opent een venster over het paspoort | schoon | ja | ja | kan niet | kan niet | onbekend / Paspoort dialoogvenster U vraagt een paspoort zelf aan bij de balie. Neem een pasfoto en uw oude paspoort mee. Na vijf werkdagen ligt het klaar. Maak een afspraak Maak een afspraak / Maak een afspraak link / Paspoort dialoogvenster U vraagt een p... |
| chat-welkom (4.1.3) | Het eerste bericht in de chat, vanzelf | met gebreken | nee | nee | nee | kan niet | uitgevouwen / formulier oriëntatiepunt / Uw bericht invoerveld leeg |
| chat-welkom (4.1.3) | Het eerste bericht in de chat, vanzelf | schoon | ja | ja | ja | kan niet | uitgevouwen / Chat met de gemeente dialoogvenster / formulier oriëntatiepunt / Chat met de gemeente dialoogvenster / formulier oriëntatiepunt / Uw bericht invoerveld leeg / Gemeente: Welkom bij de chat van de gemeente. Waarmee kunnen wij u helpen? / Bericht... |
| tab-wisselen (4.1.2) | Papier is nu het gekozen tabblad | met gebreken | nee | nee | kan niet | kan niet | (stil) |
| tab-wisselen (4.1.2) | Papier is nu het gekozen tabblad | schoon | ja | ja | kan niet | kan niet | geselecteerd / geselecteerd / Papier tabblad geselecteerd 2 van 3 |
| skiplink (2.4.1) | Na de skiplink leest NVDA verder bij de inhoud | met gebreken | nee | nee | kan niet | kan niet | / banner oriëntatiepunt link afbeelding Gemeente Lindewaard, naar de startpagina |
| skiplink (2.4.1) | Na de skiplink leest NVDA verder bij de inhoud | schoon | ja | ja | kan niet | kan niet | hoofdinhoud oriëntatiepunt Producten en diensten kop niveau 1 Hier vindt u wat u bij de gemeente kunt aanvragen. Voor de meeste producten maakt u eerst een afspraak. Neem naar de afspraak altijd een geldig identiteitsbewijs mee. Betalen kan aan de balie met... |
| cookievenster (4.1.2) | De cookiemelding, bij het openen van de pagina | met gebreken | nee | nee | kan niet | kan niet | Sitemap - Gemeente Lindewaard document / zelfde pagina link Direct naar de inhoud |
| cookievenster (4.1.2) | De cookiemelding, bij het openen van de pagina | schoon | ja | ja | kan niet | kan niet | Sitemap - Gemeente Berkenveen document / Cookies op deze website dialoogvenster / Alles toestaan knop / Cookies op deze website dialoogvenster / knop Alles toestaan |
| melding-status-leeg (4.1.3) | De melding wordt vanzelf voorgelezen (status leeg) | proefpagina | ja | ja | ja | kan niet | Bedankt, uw bericht is verzonden |
| melding-alert-leeg (4.1.3) | De melding wordt vanzelf voorgelezen (alert leeg) | proefpagina | ja | ja | ja | kan niet | Bedankt, uw bericht is verzonden |
| melding-status-verborgen (4.1.3) | De melding wordt vanzelf voorgelezen (status verborgen) | proefpagina | ja | nee | kan niet | kan niet | (stil) |
| melding-alert-verborgen (4.1.3) | De melding wordt vanzelf voorgelezen (alert verborgen) | proefpagina | ja | ja | kan niet | kan niet | bericht Bedankt, uw bericht is verzonden |
| melding-status-nieuw (4.1.3) | De melding wordt vanzelf voorgelezen (status nieuw) | proefpagina | ja | nee | nee | kan niet | (stil) |
| melding-alert-nieuw (4.1.3) | De melding wordt vanzelf voorgelezen (alert nieuw) | proefpagina | ja | ja | nee | kan niet | bericht Bedankt, uw bericht is verzonden |
| melding-gewone-tekst (4.1.3) | De melding wordt vanzelf voorgelezen (gewone tekst) | proefpagina | nee | nee | nee | kan niet | (stil) |

## Hoe gelijk de rondes zijn, per pagina

| Pagina | Site | Regels per ronde | Gelijk |
|---|---|---|---|
| /contact.html | met gebreken | 60, 59, 59, 59 | 59 van 60 |
| /contact.html | schoon | 70, 70, 70, 70 | 70 van 70 |
| /nieuws/nieuwe-fietsenstalling.html | met gebreken | 67, 67, 67, 67 | 67 van 67 |
| /nieuws/nieuwe-fietsenstalling.html | schoon | 78, 77, 77, 77 | 77 van 78 |
| /producten.html | met gebreken | 46, 46, 46, 46 | 46 van 46 |
| /producten.html | schoon | 48, 48, 48, 48 | 48 van 48 |
| /afval.html | met gebreken | 42, 42, 42, 42 | 42 van 42 |
| /afval.html | schoon | 44, 44, 44, 44 | 44 van 44 |
| /veelgestelde-vragen.html | met gebreken | 48, 48, 48, 48 | 48 van 48 |
| /veelgestelde-vragen.html | schoon | 49, 49, 49, 49 | 49 van 49 |
| /meldingen.html | proefpagina | 9, 9, 9, 9 | 9 van 9 |
| /openingstijden.html | met gebreken | 58, 58, 58, 58 | 58 van 58 |
| /openingstijden.html | schoon | 60, 60, 60, 60 | 60 van 60 |
