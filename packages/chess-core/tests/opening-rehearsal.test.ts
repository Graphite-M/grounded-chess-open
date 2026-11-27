import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { CURATED_OFFLINE_TWINS, openingRehearsal, repetitionKey, type OpeningBookEdge } from "../src/index.js";

const base = CURATED_OFFLINE_TWINS[0];
const initial = new Chess();
const key = repetitionKey(initial);
const reply = new Chess();
reply.move("e4");
const blackKey = repetitionKey(reply);
function edge(uci: string, count: number): OpeningBookEdge {
  return { uci, san:"incorrect legacy SAN", count, wins:count, draws:0, losses:0 };
}

describe("the real opponent's opening rehearsal", () => {
  it("counts observed visits, uses legal SAN and starts with the better-supported side", () => {
    const deck = openingRehearsal({ ...base,
      openingBookWhite:{ [key]:[edge("d2d4",2),edge("e2e4",3)] },
      openingBookBlack:{ [blackKey]:[edge("c7c5",6)] },
    });
    expect(deck.map(p => [p.color,p.visits,p.choices[0].san])).toEqual([["b",6,"c5"],["w",5,"e4"]]);
    expect(deck[1].choices[1]).toEqual({uci:"d2d4",san:"d4",count:2});
    expect(new Chess(deck[0].fen).turn()).toBe("b");
  });

  it("omits ties, single sightings, invalid positions, and invented agent counts", () => {
    const twin = { ...base,
      openingBookWhite:{ [key]:[edge("d2d4",2), edge("e2e4",2)], "broken w - -":[edge("e2e4",4)] },
      openingBookBlack:{ [blackKey]:[edge("c7c5",1)] },
    };
    expect(openingRehearsal(twin)).toEqual([]);
    expect(openingRehearsal({ ...base, source:"preset" })).toEqual([]);
    expect(openingRehearsal({ ...twin, openingBookWhite:{ [key]:[edge("e2e8",7)] } })).toEqual([]);
  });

  it("provides distinct, legal positions for both offline historical opponents", () => {
    for (const twin of CURATED_OFFLINE_TWINS) {
      const deck = openingRehearsal(twin);
      expect(deck.length).toBeGreaterThan(0);
      expect(deck.length).toBeLessThanOrEqual(5);
      expect(new Set(deck.map(p => p.key)).size).toBe(deck.length);
      for (const p of deck) {
        expect(p.visits).toBe(p.choices.reduce((sum,c) => sum+c.count,0));
        expect(new Chess(p.fen).moves()).toContain(p.choices[0].san);
      }
    }
  });
});
