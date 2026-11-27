/**
 * Short opening names for primary screens: the family and its main variation,
 * e.g. "Scandinavian Defense: Mieses Kotrc" for Chess.com's
 * "Scandinavian Defense Mieses Kotrc Main Line 4.Bc4 Nf6", or
 * "Sicilian Defense: Najdorf Variation" for Lichess's
 * "Sicilian Defense: Najdorf Variation, English Attack". The full name stays
 * in the data (and in the help tip).
 */

/** Words that end an opening family name ("… Defense", "… Gambit"). */
const FAMILY_END = /^(?:Defen[cs]e|Opening|Game|Gambit|Attack|System|Countergambit)$/i;
/** Words that continue a family after its end word ("Queen's Gambit Declined"). */
const FAMILY_SUFFIX = /^(?:Declined|Accepted|Refused|Deferred|Reversed)$/i;
/** Where Chess.com's descriptive tail starts: move numbers and "Main Line". */
const TAIL_START = /^(?:Main|Line|Lines|with|and)$/i;
/** Words that close a variation name ("… Variation", "… Defense"). */
const VARIATION_END = /^(?:Variation|Defen[cs]e|Attack|Gambit|System|Countergambit)$/i;
const MAX_VARIATION_WORDS = 3;

export function stripEcoCode(name: string): string {
  return name.replace(/^[A-E]\d{2}\s+/, "").trim();
}

export function shortOpeningName(fullName: string): string {
  const name = stripEcoCode(fullName);
  if (!name) return fullName.trim();

  const colon = name.indexOf(":");
  if (colon > 0) {
    const family = name.slice(0, colon).trim();
    const variation = name.slice(colon + 1).split(",")[0]?.trim() ?? "";
    return variation ? `${family}: ${variation}` : family;
  }

  // Chess.com runs moves into names: "Agincourt Defense...4.b3 Bd6".
  const words = name.replace(/\.{3}|…/g, " ").trim().split(/\s+/);
  let familyEnd = words.findIndex((word) => FAMILY_END.test(word));
  if (familyEnd < 0) {
    const firstMove = words.findIndex((word) => /\d/.test(word));
    return (firstMove > 0 ? words.slice(0, firstMove) : words).join(" ");
  }
  while (familyEnd + 1 < words.length && FAMILY_SUFFIX.test(words[familyEnd + 1])) {
    familyEnd++;
  }
  const family = words.slice(0, familyEnd + 1).join(" ");
  const variation: string[] = [];
  for (const word of words.slice(familyEnd + 1)) {
    if (/\d/.test(word) || TAIL_START.test(word)) break;
    variation.push(word);
    if (VARIATION_END.test(word) || variation.length >= MAX_VARIATION_WORDS) break;
  }
  return variation.length > 0 ? `${family}: ${variation.join(" ")}` : family;
}
