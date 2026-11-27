import { describe, expect, it } from "vitest";
import { shortOpeningName } from "../src/opening-names.js";

describe("Short opening names for primary screens", () => {
  it("keeps the family and the main variation", () => {
    expect(shortOpeningName("Scandinavian Defense Mieses Kotrc Main Line 4.Bc4 Nf6")).toBe(
      "Scandinavian Defense: Mieses Kotrc",
    );
    expect(shortOpeningName("Sicilian Defense: Najdorf Variation, English Attack")).toBe(
      "Sicilian Defense: Najdorf Variation",
    );
    expect(shortOpeningName("Queens Gambit Declined Orthodox Defense Main Line")).toBe(
      "Queens Gambit Declined: Orthodox Defense",
    );
    expect(shortOpeningName("Ruy Lopez Opening Morphy Defense Columbus Variation")).toBe(
      "Ruy Lopez Opening: Morphy Defense",
    );
    expect(shortOpeningName("Italian Game Two Knights Defense Fried Liver Attack")).toBe(
      "Italian Game: Two Knights Defense",
    );
    expect(shortOpeningName("English Opening Agincourt Defense...4.b3 Bd6 5.Bb2 O O")).toBe(
      "English Opening: Agincourt Defense",
    );
    expect(shortOpeningName("Modern Defense Standard Line...6.Nxe4 Nf6 7.Nxf6 exf6")).toBe(
      "Modern Defense: Standard",
    );
    expect(shortOpeningName("Caro Kann Defense Advance Variation 3...Bf5")).toBe(
      "Caro Kann Defense: Advance Variation",
    );
  });

  it("drops ECO codes and leaves short names alone", () => {
    expect(shortOpeningName("B01 Scandinavian Defense")).toBe("Scandinavian Defense");
    expect(shortOpeningName("Ruy Lopez: Closed")).toBe("Ruy Lopez: Closed");
    expect(shortOpeningName("Kings Pawn Opening")).toBe("Kings Pawn Opening");
    expect(shortOpeningName("Benoni 3.d5")).toBe("Benoni");
  });
});
