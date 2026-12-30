/**
 * Embedded players of video services, known by the address of their window. Their single-key shortcuts are documented: the address
 * also says whether the site switched them off. That can be read without the player loading.
 */
const KNOWN_PLAYERS: { name: string; host: RegExp; off: (query: URLSearchParams) => boolean; parameter: string; keys: string }[] = [
  { name: "Vimeo", host: /(^|\.)player\.vimeo\.com$/, off: (query) => ["0", "false"].includes(query.get("keyboard") ?? ""), parameter: "keyboard=0", keys: "onder meer F (volledig scherm), M (geluid uit) en C (ondertiteling)" },
  { name: "YouTube", host: /(^|\.)youtube(-nocookie)?\.com$/, off: (query) => query.get("disablekb") === "1", parameter: "disablekb=1", keys: "onder meer K (afspelen en pauzeren), M (geluid uit), F (volledig scherm), J en L (terug en vooruit), C (ondertiteling) en de cijfers" },
];

export function knownPlayer(src: string | null): { player: string; singleKeyShortcuts: "aan" | "uitgezet"; parameterToSwitchOff: string; keys: string } | null {
  if (!src) return null;
  let url: URL;
  try {
    url = new URL(src, "https://example.invalid/");
  } catch {
    return null;
  }
  const player = KNOWN_PLAYERS.find((entry) => entry.host.test(url.hostname) && (entry.name !== "YouTube" || url.pathname.startsWith("/embed/")));
  return player ? { player: player.name, singleKeyShortcuts: player.off(url.searchParams) ? "uitgezet" : "aan", parameterToSwitchOff: player.parameter, keys: player.keys } : null;
}
