/**
 * What the sweep heard and saw in each audio and video file (`media/listened.json`), per criterion:
 * only the files a criterion is about, only the fields it reads, and what code can say about
 * them as `signalsNl`. A signal is a fact that points at a possible defect; the judge decides.
 */
import type { ListenedFile } from "../commands/listen-media.ts";
import { burnedInNl, minutes, SPEECH_MARGIN } from "../instruments/listen-media.ts";
import type { RunData } from "./rundata.ts";

/** A still picture tells something only it tells when at least this many of its words are said nowhere: fewer is what text recognition makes of a logo or a frame. */
export const SHOWN_WORDS_MARGIN = 3;
/** Sound that starts by itself and lasts longer than this falls under 1.4.2. */
const AUTOPLAY_SECONDS = 3;

const percent = (share: number | null | undefined): string => `${Math.round((share ?? 0) * 100)}%`;

const place = (seen: ListenedFile["seenOn"][number]): string => `${seen.page ?? `toestand ${seen.state}`}${seen.viewport ? ` (${seen.viewport})` : ""}: ${seen.where}${seen.frame ? ` in venster ${seen.frame}` : ""}`;

/** What every row has: which file, where it stands, whether it was examined, and how. */
function base(file: ListenedFile): Record<string, unknown> {
  return {
    file: file.src,
    element: file.tag,
    seenOn: file.seenOn.map(place),
    status: file.status,
    ...(file.reasonNl ? { reasonNl: file.reasonNl } : {}),
    ...(file.status === "listened" ? { durationSeconds: file.durationSeconds ?? null } : {}),
    ...(file.streamNl ? { streamNl: file.streamNl } : {}),
    ...(file.missedNl ? { missedNl: file.missedNl } : {}),
    ...(file.playerPictures ? { playerPictures: file.playerPictures.map((picture) => `${picture.atSeconds}s ${picture.image}`) } : {}),
    ...(file.cut ? { cut: file.cut } : {}),
    ...(file.partial ? { partial: file.partial } : {}),
    ...(file.noAnswer ? { noAnswer: file.noAnswer } : {}),
  };
}

/** The proof a row rests on: the transcript and the whole result, for a judge who wants to read further. */
const files = (file: ListenedFile): Record<string, unknown> => ({ ...(file.transcript ? { transcript: file.transcript } : {}), ...(file.result ? { result: file.result } : {}) });

const soundOnly = (file: ListenedFile): boolean => file.picture === false || (file.picture === null && file.tag === "audio");
// A few moments without sound say nothing about the rest of a stream; a stream without a sound track has none anywhere.
const silentPicture = (file: ListenedFile): boolean => file.picture === true && (file.soundTrack === false || (!file.sampled && file.sound !== null && file.sound !== undefined && file.sound.soundSeconds === 0));
const pictureWithSound = (file: ListenedFile): boolean => (file.picture === true || (file.picture === null && file.tag === "video")) && !silentPicture(file);
const speaks = (file: ListenedFile): boolean => file.speechPresent === true;

function shownSignals(file: ListenedFile, key: "words" | "alsoNotInPageText", what: string): string[] {
  if ((file.descriptionTracks ?? 0) > 0 || file.languageDiffers) return [];
  // Of the rest of the file the words are not known: they may name it there (#979).
  const unheard = file.partial && !file.partial.wordsKnown ? ` in het deel dat is beluisterd (tot ${minutes(file.partial.heardUntilSeconds)}); wat daarna wordt gezegd is niet bekend, dus dit is geen grond om af te keuren`
    // Of the moments between the recorded ones the words are not known either (#505).
    : file.sampled?.wordsKnown === false ? " in de momenten die zijn opgenomen; wat daarbuiten wordt gezegd is niet bekend, dus dit is geen grond om af te keuren" : "";
  return (file.shownNotSpoken ?? []).filter((still) => still[key].length >= SHOWN_WORDS_MARGIN).map((still) => `kandidaat: op ${still.atSeconds}s staat tekst in beeld die ${what}${unheard}: ${still[key].join(" ")}. Open het beeld (${still.image}) en kijk of het informatie is`);
}

/** When whisper heard another language than the page gives the element, its words are no ground for comparing: said instead of a signal. */
const languageNote = (file: ListenedFile): Record<string, unknown> =>
  file.languageDiffers ? { languageNoteNl: `whisper hoort uit zichzelf ${file.speech?.detected ?? "?"}, de pagina geeft het element ${file.elementLanguage}; het transcript is in ${file.speech?.language ?? "?"} geschreven, zoals media --listen dat doet. De vergelijking van woorden is daarom niet als signaal genomen; lees transcript` } : {};

const UNREAD_TRACK = /^ondertitelspoor niet gelezen: /;
const COVERAGE = /van de gesproken woorden staat in|daarvan staat in de ondertitels|van de woorden in de ondertitels .* is gehoord|komen .* (later|eerder) dan de spraak/;
const NO_CAPTIONS = /het element heeft geen ondertitels$/;

/**
 * Speech without a subtitle track, next to what the pictures say. Subtitles may be burned into the
 * picture, and recognition misses them there: only the judge who looked at the pictures can say there are none (#966).
 */
function noCaptionsNl(line: string, file: ListenedFile): string {
  if (file.captionControls?.length) return `mogelijk ondertitels in de speler: ${file.captionControls.every((control) => control.onlyWhilePlaying) ? "tijdens het afspelen toont hij" : "hij toont"} ${file.captionControls.map((control) => `"${control.text}"`).join(", ")}, maar de ondertitels zelf zijn niet gevonden. Speel de video af, bedien die knop en kijk of er ondertitels verschijnen`;
  const seen = file.burnedIn ?? null;
  const ofPlayer = file.playerPictures?.length ? ", ook die van de speler (playerPictures)," : "";
  const count = seen ? ` (${burnedInNl(seen)})` : "";
  if (file.burnedInLikely) return `mogelijk ingebrande ondertitels: de tekst in de meeste stilstaande beelden volgt de spraak, en er is geen ondertitelspoor${count}. Open de beelden uit burnedIn.lines en kijk of het ondertitels zijn`;
  if ((seen?.followSpeech ?? 0) > 0) return `mogelijk ingebrande ondertitels op een deel van de beelden, en er is geen ondertitelspoor${count}. Open de beelden uit burnedIn.lines en kijk of het ondertitels zijn`;
  if ((seen?.withLine ?? 0) > 0) return `${line}. Onderin een deel van de beelden staat tekst die niet past bij wat er gezegd wordt${count}. Open de beelden uit burnedIn.lines en kijk of er ondertitels in staan`;
  return `${line}. Dat tekstherkenning geen ondertitelregel las, bewijst niet dat er geen is: open de beelden${seen ? " uit burnedIn.lines" : " uit result (stills)"}${ofPlayer} en kijk of er ondertitels in staan`;
}

/** The rows of one criterion. */
function rowsFor(criterion: string, all: ListenedFile[]): Record<string, unknown>[] {
  const examined = (file: ListenedFile): boolean => file.status === "listened";
  switch (criterion) {
    case "1.2.1":
      return all
        .filter((file) => !examined(file) ? file.tag === "audio" : soundOnly(file) || silentPicture(file))
        .map((file) => {
          if (!examined(file)) return base(file);
          const signalsNl = soundOnly(file)
            ? !speaks(file) || file.linksNearby
              ? []
              : !file.languageDiffers
                ? (file.pageText?.coverage ?? 0) < SPEECH_MARGIN
                  ? [`spraak (${file.speech!.words} woorden) waarvan ${percent(file.pageText?.coverage)} in de tekst rond het element staat, en geen link naar een tekstversie ernaast`]
                  : []
                : // In another language the words are not compared; without any text or link around it, the candidate stays.
                  (file.pageText?.words ?? 0) === 0
                  ? [`kandidaat: spraak in een andere taal (${file.speech!.detected ?? "?"}) dan de pagina (${file.elementLanguage}), en geen tekst of link naar een tekstversie ernaast. Lees transcript`]
                  : []
            : shownSignals(file, "alsoNotInPageText", "niet in de tekst rond het element staat");
          return { ...base(file), ...languageNote(file), kind: soundOnly(file) ? "alleen geluid" : "alleen beeld", speech: file.speech ?? null, sound: file.sound ?? null, pageText: file.pageText ?? null, linksNearby: file.linksNearby ?? [], ...(soundOnly(file) ? {} : { shownNotSpoken: file.shownNotSpoken ?? [] }), signalsNl, ...files(file) };
        });
    case "1.2.2":
      return all
        .filter((file) => (!examined(file) ? file.tag === "video" : pictureWithSound(file)))
        .map((file) => {
          if (!examined(file)) return base(file);
          // The differences of speech and subtitles that a listening names, for a picture with sound. A track that
          // could not be read is no signal; pictures that follow the speech may be subtitles burned into them.
          const disagree = speaks(file) ? (file.disagree ?? []) : [];
          const signalsNl = disagree
            .filter((line) => !UNREAD_TRACK.test(line) && !(file.languageDiffers && COVERAGE.test(line)))
            .map((line) => (NO_CAPTIONS.test(line) ? noCaptionsNl(line, file) : line));
          const unread = disagree.filter((line) => UNREAD_TRACK.test(line));
          // One file with subtitles on one page and without them on another: the row counts both together.
          const without = file.seenOn.filter((seen) => seen.captionTracks === 0);
          if (without.length > 0 && without.length < file.seenOn.length) signalsNl.push(`kandidaat: niet op elke plek een ondertitelspoor; het ontbreekt op ${without.map(place).join("; ")}. Speel de video daar af en kijk of de speler ondertitels heeft`);
          return { ...base(file), ...languageNote(file), ...(unread.length > 0 ? { tracksNotReadNl: unread } : {}), burnedInLikely: file.burnedInLikely ?? false, burnedIn: file.burnedIn ?? null, speech: file.speech ?? null, tracks: file.tracks ?? [], ...(file.captionControls ? { captionControls: file.captionControls } : {}), captionTracks: file.captionTracks ?? 0, subtitlesInFile: file.subtitlesInFile ?? 0, captions: file.captions ?? null, signalsNl, ...files(file) };
        });
    case "1.2.3":
    case "1.2.5":
      return all
        .filter((file) => (!examined(file) ? file.tag === "video" : file.picture === true && !silentPicture(file)))
        .map((file) => {
          if (!examined(file)) return base(file);
          const signalsNl = criterion === "1.2.3" ? shownSignals(file, "alsoNotInPageText", "niet wordt uitgesproken en niet in de tekst rond het element staat") : shownSignals(file, "words", "niet wordt uitgesproken");
          return { ...base(file), ...languageNote(file), speech: file.speech ?? null, descriptionTracks: file.descriptionTracks ?? 0, tracks: file.tracks ?? [], ...(criterion === "1.2.3" ? { pageText: file.pageText ?? null, linksNearby: file.linksNearby ?? [] } : {}), shownNotSpoken: file.shownNotSpoken ?? [], ...(file.overlayWords ? { overlayWords: file.overlayWords } : {}), signalsNl, ...files(file) };
        });
    case "1.4.2":
      return all
        .filter((file) => file.seenOn.some((seen) => seen.autoplay && !seen.muted))
        .map((file) => {
          if (!examined(file)) return base(file);
          const loops = file.seenOn.some((seen) => seen.loop);
          const seconds = file.sound?.soundSeconds ?? 0;
          const signalsNl = seconds > AUTOPLAY_SECONDS || (loops && seconds > 0) ? [`start vanzelf (autoplay, niet gedempt) met ${seconds}s geluid${loops ? " en herhaalt (loop)" : ""}`] : [];
          return { ...base(file), loop: loops, sound: file.sound ?? null, speech: file.speech ?? null, signalsNl, ...files(file) };
        });
    default:
      return [];
  }
}

const NOTE_NL: Record<string, string> = {
  "1.2.1": "Bestanden met alleen geluid, en video zonder geluid. Bij geluid zegt pageText welk deel van de gesproken woorden in de tekst rond het element staat (onder dezelfde kop); bij beeld zonder geluid noemt shownNotSpoken de tekst in stilstaande beelden.",
  "1.2.2": "Video met geluid. captions zet de spraak naast het beste ondertitelspoor: coverage is het deel van de gesproken woorden dat in de ondertitels staat, heard het deel van de ondertitels dat is gehoord.",
  "1.2.3": "Video met geluid. shownNotSpoken noemt per stilstaand beeld de woorden in beeld die nergens worden uitgesproken, en daarvan in alsoNotInPageText de woorden die ook niet in de tekst rond het element staan.",
  "1.2.5": "Video met geluid. shownNotSpoken noemt per stilstaand beeld de woorden in beeld die nergens worden uitgesproken; descriptionTracks telt sporen met kind=descriptions.",
  "1.4.2": "Bestanden van een element met autoplay dat niet gedempt is. sound zegt hoeveel seconden geluid het bestand heeft (de eerste 10 minuten), niet of de browser het afspeelde.",
};

/** The extractor `listening`. */
export function listening(run: RunData, criterion: string): Record<string, unknown> {
  if (!run.listened) return { examined: false, note: "In deze run zijn audio en video niet beluisterd: de run is van voor dit deel van de veegronde. `loep media <ref> --listen` meet één element." };
  const rows = rowsFor(criterion, run.listened.files);
  return {
    examined: true,
    method: `${run.listened.method} signalsNl noemt wat de code als mogelijk gebrek ziet (bij stilstaande beelden vanaf ${SHOWN_WORDS_MARGIN} woorden, zonder woorden die in de meeste beelden blijven staan zoals een logo: overlayWords); het oordeel blijft bij de beoordelaar. Whisper schrijft uit in de taal die de pagina het element geeft, zoals loep media --listen; daarnaast zegt het welke taal het uit zichzelf hoort (speech.detected). Wijkt die af, dan staat er languageNoteNl en rust er geen signaal op een vergelijking van woorden. Op muziek zonder zang kan whisper woorden verzinnen: lees transcript na bij weinig woorden.`,
    noteNl: NOTE_NL[criterion] ?? "",
    filesInRun: run.listened.files.length,
    files: rows,
    ...(rows.length === 0 ? { emptyNl: "Geen bestand in deze run hoort bij dit criterium." } : {}),
  };
}
