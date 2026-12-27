/** A field as `rules` reads it for 1.3.5: the value of `autocomplete` next to the words that say what the field asks for. */
export interface AutocompleteField {
  where: string;
  type: string;
  autocomplete: string | null;
  /** Label, or the accessible name from the code when there is none. */
  label: string;
  visible: boolean;
}

/** Words on a label, Dutch and English, with the values of `autocomplete` that fit. A label can match more than one line; a value fits when it fits one of them. */
const FITS: [RegExp, string[]][] = [
  [/\b(?:voornaam|voornamen|roepnaam|voorletters?|initialen|first name|given name)\b/, ["given-name", "additional-name", "nickname"]],
  [/\b(?:achternaam|geslachtsnaam|last name|surname|family name)\b/, ["family-name"]],
  [/\b(?:tussenvoegsels?|middle name)\b/, ["additional-name", "family-name"]],
  [/\b(?:gebruikersnaam|inlognaam|username|user name)\b/, ["username", "email"]],
  [/\b(?:organisatie(?:naam)?|bedrijf(?:snaam)?|organi[sz]ation|company)\b/, ["organization"]],
  [/\be-?mail(?:adres)?\b/, ["email", "username"]],
  [/\b(?:telefoon(?:nummer)?|mobiel(?:e nummer|e telefoonnummer)?|tel(?:nr)?|phone(?: number)?|mobile(?: number)?)\b/, ["tel", "tel-national", "username"]],
  [/\b(?:postcode|postal code|zip(?: code)?)\b/, ["postal-code"]],
  [/\b(?:woonplaats|plaatsnaam|city|town)\b|^plaats$/, ["address-level2"]],
  [/\b(?:straat(?:naam)?|huisnummer|adres|street|address)\b/, ["street-address", "address-line1", "address-line2", "address-line3"]],
  [/^(?:land|country)$/, ["country", "country-name"]],
  [/\b(?:geboortedatum|date of birth|birth date)\b/, ["bday"]],
  [/\b(?:wachtwoord|password)\b/, ["current-password", "new-password"]],
];
/** "Naam" by itself; in "naam van uw kind" or "naam van het project" it says too little. */
const NAME = /^(?:uw |je |your )?(?:volledige |full )?(?:naam|name)$/;
const NAME_FITS = ["name", "given-name", "family-name", "nickname", "username", "cc-name"];
/** Parts of a number that a label asks for in these words: the value for the whole number does not fit then, and that is left to the reader. */
const PART_OF_NUMBER = /\b(?:toestel(?:nummer)?|landcode|landnummer|netnummer|extension|country code|area code)\b/;

/** Words that come with a label and say nothing about what is asked. */
const bare = (label: string): string =>
  label
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:verplicht(?: veld)?|optioneel|niet verplicht|required|optional)\b/g, " ")
    .replace(/[*:?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The values that fit what the label asks for; null when the words do not say it. */
export function fittingAutocomplete(label: string): string[] | null {
  const words = bare(label);
  if (PART_OF_NUMBER.test(words)) return null;
  if (NAME.test(words)) return NAME_FITS;
  const fits = FITS.filter(([pattern]) => pattern.test(words)).flatMap(([, values]) => values);
  return fits.length > 0 ? [...new Set(fits)] : null;
}

/** The value itself, without the section and the words for which address or number it is. */
const fieldName = (value: string): string => value.trim().toLowerCase().split(/\s+/).filter((token) => token !== "webauthn").at(-1) ?? "";

/**
 * One line per field for 1.3.5: what the code says and what the label asks for. The rule engines check that
 * a value exists and is allowed on this type of field; `autocomplete="organization"` on the field for a
 * phone number passes all four. The words are a filter, so this is a lead and says so.
 */
export function autocompleteLineNl(field: AutocompleteField): string {
  const label = field.label ? `"${field.label.slice(0, 50)}"` : "een veld zonder label";
  const place = `${field.where}${field.visible ? "" : " [verborgen]"}`;
  const fits = fittingAutocomplete(field.label);
  const value = fieldName(field.autocomplete ?? "");
  const wanted = fits ? `; het label vraagt zo te zien om ${fits.filter((value, index) => index === 0 || value !== "username").slice(0, 3).join(" of ")}` : "";
  if (field.autocomplete === null || value === "") return `${place}: geen autocomplete bij ${label}${wanted}`;
  if (value === "on" || value === "off") return `${place}: ${value} bij ${label}${wanted}`;
  return `${place}: ${field.autocomplete.trim()} bij ${label}${fits && !fits.includes(value) ? `; lijkt niet te passen${wanted}` : ""}`;
}

/** Whether the line of a field is about a likely defect: those come first. */
export function autocompleteDoubt(field: AutocompleteField): boolean {
  const fits = fittingAutocomplete(field.label);
  return fits !== null && !fits.includes(fieldName(field.autocomplete ?? ""));
}
