/** The style sheet of the two working sites. What differs between them is chosen with `right`. */
export const style = (right: boolean): string => `
*, ::before, ::after { box-sizing: border-box; }
html { scroll-padding-top: 1rem; }
body { margin: 0; font: 1.0625rem/1.6 Arial, Helvetica, sans-serif; color: #1c2321; background: #fff; }
img, svg, canvas { max-width: 100%; }
a { color: #0b4f8a; } a:hover { color: #08335a; }
:focus-visible { outline: 3px solid #b3261e; outline-offset: 2px; }
h1 { font-size: 2rem; line-height: 1.2; } h2 { margin-top: 2.5rem; font-size: 1.5rem; line-height: 1.25; } h3 { font-size: 1.1875rem; }
.u-breedte { max-width: 72rem; margin: 0 auto; padding: 0 1rem; }
.u-alleen-voorlezen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.springlink { position: absolute; left: -100rem; padding: .75rem 1rem; background: #fff; z-index: 20; } .springlink:focus { left: .5rem; top: .5rem; }
.knop { min-height: 2.75rem; padding: .5rem 1.25rem; font: inherit; font-weight: 700; color: #fff; background: #0b4f8a; border: 2px solid #0b4f8a; border-radius: .25rem; cursor: pointer; }
.knop:hover { background: #08335a; } .knop--licht { color: #0b4f8a; background: #fff; } .knop--licht:hover { color: #fff; }
.site-kop__rij { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; justify-content: space-between; padding-block: 1rem; }
.site-kop__logo { font-size: 1.25rem; font-weight: 700; text-decoration: none; }
.zoek { display: flex; flex-wrap: wrap; gap: .5rem; align-items: end; } .zoek label, .veld > label, .veld legend { display: block; font-weight: 700; }
input[type=search], input[type=text], input[type=email], input[type=tel], select { min-height: 2.75rem; max-width: 100%; padding: .5rem; font: inherit; color: inherit; background: #fff; border: 1px solid #595f5d; border-radius: .125rem; }
input[type=checkbox], input[type=radio] { width: 1.5rem; height: 1.5rem; margin: 0 .5rem 0 0; vertical-align: middle; }
.hoofdnav { background: #e9f1f8; }
.hoofdnav__knop { display: none; margin: .5rem 1rem; }
.hoofdnav__lijst { display: flex; flex-wrap: wrap; margin: 0; padding: 0; list-style: none; }
.hoofdnav__item { position: relative; }
.hoofdnav__link { display: block; min-height: 3rem; padding: .75rem 1rem; font: inherit; color: #0b4f8a; text-decoration: none; background: none; border: 0; cursor: pointer; }
.hoofdnav__link:hover { text-decoration: underline; }
.hoofdnav__sub { position: absolute; z-index: 10; top: 100%; left: 0; display: none; width: 20rem; margin: 0; padding: .5rem 0; list-style: none; background: #fff; border: 1px solid #595f5d; }
.hoofdnav__sub a { display: block; padding: .5rem 1rem; }
${right ? ".hoofdnav__link[aria-expanded=true] + .hoofdnav__sub { display: block; }" : ".hoofdnav__item:hover .hoofdnav__sub { display: block; }"}
.kruimel { margin: 1rem 0; } .kruimel ol { display: flex; flex-wrap: wrap; margin: 0; padding: 0; list-style: none; } .kruimel li + li::before { content: "›" / ""; margin: 0 .5rem; }
.inhoud { min-height: 30rem; padding-bottom: 3rem; } .inhoud > p, .inhoud > ul, .inhoud section > p { max-width: 42rem; }
.tegels { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(18rem, 100%), 1fr)); gap: 1rem; padding: 0; list-style: none; }
.tegel { padding: 1rem; background: #f4f6f5; border-top: 4px solid #0b4f8a; } .tegel h2, .tegel h3 { margin-top: 0; }
.bericht { display: grid; grid-template-columns: 10rem 1fr; gap: 1rem; margin: 1.5rem 0; } .bericht h2 { margin: 0; } .bericht p { margin: .25rem 0; } .bericht__datum { color: #4d5654; }
.paginering { display: flex; gap: .25rem; margin: 2rem 0; padding: 0; list-style: none; } .paginering a { display: block; min-width: 2.75rem; padding: .5rem; text-align: center; text-decoration: none; }
${right ? ".paginering [aria-current] { font-weight: 700; color: #1c2321; border: 2px solid #1c2321; }" : ".paginering .is-actief { color: #2f5d1e; }"}
.letters { display: flex; flex-wrap: wrap; gap: ${right ? ".5rem" : "0"}; margin: 1rem 0; padding: 0; list-style: none; }
.letters a, .letters span { display: block; width: ${right ? "2rem" : "18px"}; height: ${right ? "2rem" : "18px"}; font-size: ${right ? "1.0625rem" : ".875rem"}; line-height: ${right ? "2rem" : "18px"}; text-align: center; } .letters span { color: #717674; }
.zoekdeel { display: grid; grid-template-columns: 16rem 1fr; gap: 2rem; margin-top: 1.5rem; } .filter { margin: 0 0 1rem; padding: 0; border: 0; } .filter label { display: block; padding: .25rem 0; } .resultaat { padding: 1rem 0; border-bottom: 1px solid #c3cac7; } .resultaat h3 { margin: 0; }
.vraag { margin: 0; border-top: 1px solid #595f5d; }
.vraag button, h3.vraag[role=button] { display: block; width: 100%; padding: .75rem 2.5rem .75rem 0; font: inherit; font-weight: 700; text-align: left; color: #0b4f8a; background: none; border: 0; cursor: pointer; }
h3.vraag[role=button] { border-top: 1px solid #595f5d; } .antwoord { padding-bottom: 1rem; max-width: 42rem; }
.schuif { overflow-x: auto; } table { border-collapse: collapse; } caption { font-weight: 700; text-align: left; } th, td { padding: .5rem 1rem; text-align: left; border: 1px solid #8a9390; } thead th, .kop { font-weight: 700; background: #e9f1f8; } .getal { text-align: right; }
th button { padding: .25rem; font: inherit; font-weight: 700; color: #0b4f8a; background: none; border: 0; cursor: pointer; } .pijl { display: inline-block; width: 1rem; }
.grafiek { margin: 1.5rem 0; } .legenda { display: flex; flex-wrap: wrap; gap: 1rem; padding: 0; list-style: none; } .legenda i { display: inline-block; width: 1rem; height: 1rem; margin-right: .5rem; vertical-align: middle; }
.adres { ${right ? "overflow-wrap: anywhere;" : ""} }
.veld { margin: 1.5rem 0; padding: 0; border: 0; } .veld .rij { display: flex; flex-wrap: wrap; gap: 1rem; } .hint { margin: 0; color: #4d5654; }
.fout { margin: .25rem 0; padding: .5rem; color: ${right ? "#8c1d18" : "#e0525e"}; background: #fdecee; border-left: 4px solid #8c1d18; }
.neerzetten { max-width: 30rem; padding: 1.5rem; text-align: center; border: 2px dashed #595f5d; cursor: pointer; }
.schakelrij { display: flex; gap: 1rem; align-items: center; justify-content: space-between; max-width: 42rem; padding: 1rem 0; border-bottom: 1px solid #8a9390; } .schakelrij h2 { margin: 0; font-size: 1.1875rem; } .schakelrij p { margin: 0; }
.schakelaar { display: flex; flex: none; gap: .5rem; align-items: center; min-height: 2.75rem; font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
.schakelaar__vlak { position: relative; width: 3.25rem; height: 1.75rem; border-radius: 1rem; background: ${right ? "#595f5d" : "#dcdcdc"}; } .schakelaar__vlak::after { position: absolute; top: .25rem; left: .25rem; width: 1.25rem; height: 1.25rem; border-radius: 50%; background: #fff; content: ""; }
.schakelaar[aria-checked=true] .schakelaar__vlak { background: #0b4f8a; } .schakelaar[aria-checked=true] .schakelaar__vlak::after { left: 1.75rem; } .schakelaar:disabled { cursor: default; }
.site-voet { padding: 2rem 0; color: #fff; background: #08335a; } .site-voet a { color: #fff; } .site-voet h2 { margin: 0 0 .5rem; font-size: 1.1875rem; } .site-voet__kolommen { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(13rem, 100%), 1fr)); gap: 2rem; } .site-voet ul { margin: 0; padding: 0; list-style: none; } .site-voet li { padding: .25rem 0; } .site-voet li a { display: inline-block; min-height: 1.5rem; }
@media (max-width: 60rem) {
  .hoofdnav__knop { display: inline-block; } .hoofdnav__lijst { display: none; } .hoofdnav__knop[aria-expanded=true] + .hoofdnav__lijst { display: block; }
  .hoofdnav__sub { position: static; width: auto; border: 0; background: none; } ${right ? "" : ".hoofdnav__sub { display: block; }"}
  .zoekdeel { grid-template-columns: 1fr; } .bericht { grid-template-columns: 1fr; }
}
`;
