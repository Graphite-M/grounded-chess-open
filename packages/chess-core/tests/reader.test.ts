import { describe, expect, it } from "vitest";
import {
  canonicalLiveSnapshot,
  captureChessComBoard,
  CHESS_COM_FAIR_PLAY_URL,
  classifyChessComPage,
  detectChessComGameOver,
  isLiveAssistPath,
  resolveLiveAssistPolicy,
} from "../src/reader.js";

class FakeElement {
  tagName: string;
  id: string;
  nodeType = 1;
  hidden = false;
  style: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  attrs: Record<string, string> = {};
  classListSet: Set<string>;
  private ownText = "";

  constructor(
    tagName: string,
    opts: {
      id?: string;
      classes?: string[];
      attrs?: Record<string, string>;
      text?: string;
      hidden?: boolean;
      style?: Record<string, string>;
    } = {},
  ) {
    this.tagName = tagName.toUpperCase();
    this.id = opts.id ?? "";
    this.classListSet = new Set(opts.classes ?? []);
    this.attrs = { ...(opts.attrs ?? {}) };
    if (this.id) this.attrs.id = this.id;
    this.ownText = opts.text ?? "";
    this.hidden = opts.hidden ?? false;
    this.style = { ...(opts.style ?? {}) };
  }

  get classList() {
    const set = this.classListSet;
    return {
      contains: (c: string) => set.has(c),
      [Symbol.iterator]: () => set.values(),
    };
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }

  append(...nodes: FakeElement[]): this {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
    return this;
  }

  getAttribute(name: string): string | null {
    if (name === "class") return [...this.classListSet].join(" ");
    return this.attrs[name] ?? null;
  }

  matches(selector: string): boolean {
    return selector
      .split(",")
      .map((s) => s.trim())
      .some((part) => {
        if (part.startsWith("#")) return this.id === part.slice(1);
        if (part.startsWith(".")) return this.classListSet.has(part.slice(1));
        if (part.startsWith("[") && part.endsWith("]")) {
          const inner = part.slice(1, -1);
          if (inner.includes("*=")) {
            const [k, rawVal] = inner.split("*=");
            const val = rawVal.replace(/^["']|["']$/g, "");
            return (this.getAttribute(k) ?? "").includes(val);
          }
          return this.getAttribute(inner) !== null;
        }
        return this.tagName.toLowerCase() === part.toLowerCase();
      });
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement) => {
      for (const child of el.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  cloneNode(): FakeElement {
    const copy = new FakeElement(this.tagName, {
      id: this.id,
      classes: [...this.classListSet],
      attrs: { ...this.attrs },
      text: this.ownText,
      hidden: this.hidden,
      style: { ...this.style },
    });
    for (const child of this.children) {
      copy.append(child.cloneNode());
    }
    return copy;
  }

  replaceWith(replacement: FakeElement | { textContent: string }): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx < 0) return;
    const node =
      replacement instanceof FakeElement
        ? replacement
        : new FakeElement("#text", { text: replacement.textContent });
    node.parentElement = this.parentElement;
    this.parentElement.children.splice(idx, 1, node);
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
  }
}

function makeFakeDoc(root: FakeElement, url = "https://www.chess.com/game/live/123456789"): Document {
  return {
    documentElement: { lang: "en" },
    location: { href: url },
    defaultView: {
      getComputedStyle: () => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
      }),
    },
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    querySelector: (sel: string) => root.querySelector(sel),
    createTextNode: (text: string) => ({ textContent: text }),
  } as unknown as Document;
}

function buildBoardRoot(extra: FakeElement[] = []): FakeElement {
  const root = new FakeElement("div");
  const layout = new FakeElement("div", { id: "board-layout-chessboard" });
  const board = new FakeElement("wc-chess-board", { id: "board-single" });
  board.append(
    new FakeElement("div", { classes: ["piece", "wk", "square-51"] }),
    new FakeElement("div", { classes: ["piece", "bk", "square-58"] }),
  );
  layout.append(board);
  const moveList = new FakeElement("wc-move-list", {
    attrs: { "board-id": "board-single" },
  });
  moveList.append(
    new FakeElement("div", {
      classes: ["main-line-ply"],
      attrs: { "data-node": "0-0" },
      text: "e4",
    }),
  );
  root.append(layout, moveList, ...extra);
  return root;
}

describe("Chess.com fair-play policy", () => {
  const HUMAN_GAME_PATHS = [
    "/game/live/42",
    "/game/daily/77",
    "/game/123456789",
    "/live",
    "/play/online",
    "/daily",
  ];

  it("cites the Chess.com fair-play policy", () => {
    expect(CHESS_COM_FAIR_PLAY_URL).toBe("https://www.chess.com/legal/fair-play");
  });

  it("classifies pages by who the user is playing", () => {
    expect(classifyChessComPage("/play/computer")).toBe("computer");
    expect(classifyChessComPage("/play/coach/123")).toBe("computer");
    expect(classifyChessComPage("/game/computer/55")).toBe("computer");
    expect(classifyChessComPage("/analysis")).toBe("analysis");
    expect(classifyChessComPage("/ANALYSIS/ ")).toBe("analysis");
    expect(classifyChessComPage("/analysis/game/live/99")).toBe("game_analysis");
    expect(classifyChessComPage("/analysis/game/daily/99")).toBe("game_analysis");
    for (const path of HUMAN_GAME_PATHS) {
      expect(classifyChessComPage(path)).toBe("human_game");
    }
    expect(classifyChessComPage("/puzzles/rated")).toBe("unsupported");
    expect(classifyChessComPage("/home")).toBe("unsupported");
    expect(classifyChessComPage("/gameplay-tips")).toBe("unsupported");
  });

  it("keeps full help against the computer, with coach bots and on the analysis board", () => {
    for (const gameOver of [false, true]) {
      const computer = resolveLiveAssistPolicy("/play/computer", { gameOver });
      expect(computer).toMatchObject({
        allowed: true,
        mode: "full_help",
        turnGated: true,
        trackLiveMistakes: true,
      });
      expect(resolveLiveAssistPolicy("/play/coach", { gameOver }).allowed).toBe(true);
      expect(resolveLiveAssistPolicy("/analysis", { gameOver })).toMatchObject({
        allowed: true,
        mode: "full_help",
        turnGated: false,
        trackLiveMistakes: false,
      });
    }
    expect(isLiveAssistPath("/play/computer")).toBe(true);
    expect(isLiveAssistPath("/analysis")).toBe(true);
  });

  it("computes nothing during a game against a person, even if review was requested", () => {
    for (const path of HUMAN_GAME_PATHS) {
      for (const reviewRequested of [false, true]) {
        const policy = resolveLiveAssistPolicy(path, {
          gameOver: false,
          reviewRequested,
        });
        expect(policy).toMatchObject({
          allowed: false,
          mode: "paused",
          kind: "human_game",
          trackLiveMistakes: false,
        });
        expect(policy.message).toBe(
          "Off during games against people. Review opens after the game.",
        );
      }
      expect(isLiveAssistPath(path)).toBe(false);
    }
  });

  it("offers review only after the game ends and starts it only on request", () => {
    for (const path of HUMAN_GAME_PATHS) {
      expect(resolveLiveAssistPolicy(path, { gameOver: true })).toMatchObject({
        allowed: false,
        mode: "review_offer",
      });
      expect(
        resolveLiveAssistPolicy(path, { gameOver: true, reviewRequested: true }),
      ).toMatchObject({
        allowed: true,
        mode: "review",
        turnGated: false,
        trackLiveMistakes: false,
      });
    }
  });

  it("requires a result before helping on the analysis view of a live or daily game", () => {
    expect(
      resolveLiveAssistPolicy("/analysis/game/daily/9", { gameOver: false }),
    ).toMatchObject({ allowed: false, mode: "paused" });
    expect(
      resolveLiveAssistPolicy("/analysis/game/live/9", { gameOver: true }),
    ).toMatchObject({ allowed: true, mode: "full_help", trackLiveMistakes: false });
  });

  it("never helps on unknown pages", () => {
    for (const gameOver of [false, true]) {
      expect(
        resolveLiveAssistPolicy("/puzzles/rated", { gameOver, reviewRequested: true }),
      ).toMatchObject({ allowed: false, mode: "unsupported" });
    }
  });
});

describe("Chess.com game-over detection", () => {
  it("reports no game over while the game is running", () => {
    expect(detectChessComGameOver(makeFakeDoc(buildBoardRoot()))).toEqual({
      over: false,
      result: null,
      source: null,
    });
  });

  it("detects a visible game-over dialog", () => {
    const dialog = new FakeElement("div", {
      classes: ["game-over-header"],
      text: "White won 1-0",
    });
    expect(detectChessComGameOver(makeFakeDoc(buildBoardRoot([dialog])))).toEqual({
      over: true,
      result: "1-0",
      source: "game-over-dialog",
    });
  });

  it("ignores a hidden game-over dialog", () => {
    const dialog = new FakeElement("div", {
      classes: ["game-over-modal"],
      text: "0-1",
      hidden: true,
    });
    expect(detectChessComGameOver(makeFakeDoc(buildBoardRoot([dialog]))).over).toBe(
      false,
    );
  });

  it("detects the result in the main board's own move list", () => {
    const root = buildBoardRoot();
    const list = root.querySelector("wc-move-list");
    list?.append(new FakeElement("div", { classes: ["game-result"], text: "½-½" }));
    expect(detectChessComGameOver(makeFakeDoc(root))).toEqual({
      over: true,
      result: "1/2-1/2",
      source: "move-list",
    });
  });

  it("ignores result tokens elsewhere on the page, such as other games in the sidebar", () => {
    const sidebar = new FakeElement("div", { id: "board-layout-sidebar" });
    sidebar.append(
      new FakeElement("div", { classes: ["game-result"], text: "1-0" }),
      new FakeElement("div", { attrs: { "data-result": "0-1" } }),
      new FakeElement("div", { classes: ["result-component"], text: "1/2-1/2" }),
    );
    expect(detectChessComGameOver(makeFakeDoc(buildBoardRoot([sidebar]))).over).toBe(
      false,
    );
    const captured = captureChessComBoard(makeFakeDoc(buildBoardRoot([sidebar])));
    expect(captured.ok && captured.metadata.result).toBe(null);
  });
});

describe("Chess.com DOM reader", () => {
  it("extracts board placement, moves, selection, orientation, and game metadata from DOM", () => {
    const root = new FakeElement("div");
    const layout = new FakeElement("div", { id: "board-layout-chessboard" });
    const board = new FakeElement("wc-chess-board", {
      id: "board-single",
      classes: ["flipped"],
    });

    // Place White King e1 (51), Black King e8 (58), White Pawn e4 (54), Black Pawn e5 (55)
    board.append(
      new FakeElement("div", { classes: ["piece", "wk", "square-51"] }),
      new FakeElement("div", { classes: ["piece", "bk", "square-58"] }),
      new FakeElement("div", { classes: ["piece", "wp", "square-54"] }),
      new FakeElement("div", { classes: ["piece", "bp", "square-55"] }),
      // Ghost piece must be ignored
      new FakeElement("div", { classes: ["piece", "wq", "square-44", "ghost"] }),
    );
    layout.append(board);

    const moveList = new FakeElement("wc-move-list", {
      attrs: { "board-id": "board-single" },
    });
    const ply0 = new FakeElement("div", {
      classes: ["main-line-ply"],
      attrs: { "data-node": "0-0" },
      text: "e4",
    });
    const ply1 = new FakeElement("div", {
      classes: ["main-line-ply", "selected"],
      attrs: { "data-node": "0-1" },
      text: "e5",
    });
    moveList.append(ply0, ply1);

    const resultBanner = new FakeElement("div", {
      classes: ["game-over-header"],
      text: "Game over 1-0",
    });

    root.append(layout, moveList, resultBanner);

    const captured = captureChessComBoard(makeFakeDoc(root));
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;

    expect(captured.placement).toBe("4k3/8/8/4p3/4P3/8/8/4K3");
    expect(captured.moves).toEqual(["e4", "e5"]);
    expect(captured.historyComplete).toBe(true);
    expect(captured.selectedPly).toBe(2);
    expect(captured.orientation).toBe("b");
    expect(captured.boardId).toBe("board-single");
    expect(captured.metadata.gameId).toBe("123456789");
    expect(captured.metadata.result).toBe("1-0");

    // Canonical snapshot deduplication
    const key1 = canonicalLiveSnapshot(captured, "/game/live/123456789");
    const key2 = canonicalLiveSnapshot(
      { ...captured, moves: [" e4 ", "e5"] },
      " /game/live/123456789 ",
    );
    expect(key1).toBe(key2);
  });

  it("returns crisp English error when no board is present", () => {
    const emptyDoc = makeFakeDoc(new FakeElement("div"));
    expect(captureChessComBoard(emptyDoc)).toEqual({
      ok: false,
      error: "Open a tab with a chessboard.",
    });
  });
});
