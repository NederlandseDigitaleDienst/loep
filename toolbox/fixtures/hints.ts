/** Words and patterns that would tell an evaluator where to look or which variant it is on. */
const HINTS: [string, RegExp][] = [
  ["fout", /fout/i],
  ["bug", /bug/i],
  ["defect", /defect/i],
  ["gebrek", /gebrek/i],
  ["wcag", /wcag/i],
  ["a11y", /a11y/i],
  ["kapot", /kapot/i],
  ["broken", /broken/i],
  ["wrong", /wrong/i],
  ["slecht", /\bslecht/i],
  ["fixme or todo", /\b(fixme|todo)\b/i],
  ["valkuil", /valkuil/i],
  ["fixture", /fixture/i],
  ["test", /\btest(?!\()/i],
  ["variant", /(?<!font-)variant/i],
  ["criterion", /criteri(um|on|a)/i],
  ["violation", /violation|overtreding/i],
  ["answer", /antwoordsleutel|answer.?key/i],
  ["build marker", /@(bad|good|end)\b/],
  ["criterion number", /(?<![\d.])[1-4]\.[1-5]\.\d{1,2}(?![\d.])/],
  ["home directory", /\/Users\/|\/home\//],
];

/** What the name or the text of a served file gives away, one line per hit; `text` is null for a file that is not text. */
export function hintsIn(name: string, text: string | null): string[] {
  return [name, ...(text === null ? [] : [text])].flatMap((subject) =>
    HINTS.flatMap(([label, pattern]) => {
      const match = pattern.exec(subject);
      return match ? [`${name}: ${label} ("${subject.slice(Math.max(0, match.index - 30), match.index + 30).replace(/\s+/g, " ")}")`] : [];
    }),
  );
}
