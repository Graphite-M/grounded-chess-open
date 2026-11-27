import type {
  BoardCaptureResult,
  BoardSnapshot,
  ChessComGameOverEvidence,
  ChessComPageKind,
  LiveAssistContext,
  LiveAssistPolicy,
} from "./types.js";

/**
 * Chess.com Fair Play Policy: https://www.chess.com/legal/fair-play
 *
 * The policy forbids chess engines, browser extensions and any tool that analyses
 * positions during play, in live and daily games alike. Its text does not say
 * anything explicit about analysis after a game has ended. Grounded Chess
 * therefore computes nothing (no engine search, no evaluation, no arrows, no
 * coach text) while a game against a person is in progress, and only offers a
 * review once the page itself shows the final result. Full help stays available
 * against the computer, with Chess.com coach bots, and on the analysis board.
 */
export const CHESS_COM_FAIR_PLAY_URL = "https://www.chess.com/legal/fair-play";

export const UNSUPPORTED_LIVE_PAGE_MESSAGE =
  "Open the analysis board or a game against the computer.";
export const HUMAN_GAME_PAUSED_MESSAGE =
  "Off during games against people. Review opens after the game.";
export const GAME_ANALYSIS_WAITING_MESSAGE =
  "Help starts once this game has a result.";

const TERMINAL_RESULT_TOKENS = new Set(["1-0", "0-1", "1/2-1/2"]);

export function isTerminalResult(
  value: string | null | undefined,
): value is "1-0" | "0-1" | "1/2-1/2" {
  return typeof value === "string" && TERMINAL_RESULT_TOKENS.has(value);
}

const FIGURINE_MAP: Record<string, string> = {
  "♔": "K",
  "♚": "K",
  "♕": "Q",
  "♛": "Q",
  "♖": "R",
  "♜": "R",
  "♗": "B",
  "♝": "B",
  "♘": "N",
  "♞": "N",
  "♙": "",
  "♟": "",
};

const PIECE_NAME_MAP: Record<string, string> = {
  king: "K",
  queen: "Q",
  rook: "R",
  bishop: "B",
  knight: "N",
  pawn: "",
};

const POLISH_PROMOTIONS: Record<string, string> = {
  H: "Q",
  W: "R",
  G: "B",
  S: "N",
};

function normalizePath(pathname: string): string {
  return typeof pathname === "string" ? pathname.trim().toLowerCase() : "";
}

/**
 * Classifies a Chess.com pathname by who the user is playing against.
 * Anything not recognised is "unsupported" and never gets engine help.
 */
export function classifyChessComPage(pathname: string): ChessComPageKind {
  const value = normalizePath(pathname);
  if (
    /^\/play\/(?:computer|coach)(?:\/|$)/.test(value) ||
    /^\/game\/computer(?:\/|$)/.test(value)
  ) {
    return "computer";
  }
  // Analysis of a specific live or daily game: a daily game can still be in
  // progress, so these pages need positive game-over evidence first.
  if (/^\/analysis\/game\/(?:live|daily)(?:\/|$)/.test(value)) {
    return "game_analysis";
  }
  if (/^\/analysis(?:\/|$)/.test(value)) {
    return "analysis";
  }
  if (/^\/(?:game|live|daily|play\/online)(?:\/|$)/.test(value)) {
    return "human_game";
  }
  return "unsupported";
}

/**
 * Single source of truth for what the extension may do on a Chess.com page.
 * `allowed` means the engine and the coach may run at all. Fails closed: only
 * positive game-over evidence from the page unlocks help on human-game pages.
 */
export function resolveLiveAssistPolicy(
  pathname: string,
  context: LiveAssistContext,
): LiveAssistPolicy {
  const kind = classifyChessComPage(pathname);
  const gameOver = context.gameOver === true;
  const reviewRequested = context.reviewRequested === true;

  switch (kind) {
    case "computer":
      return {
        allowed: true,
        mode: "full_help",
        kind,
        turnGated: true,
        trackLiveMistakes: true,
        message: null,
      };
    case "analysis":
      return {
        allowed: true,
        mode: "full_help",
        kind,
        turnGated: false,
        trackLiveMistakes: false,
        message: null,
      };
    case "game_analysis":
      return gameOver
        ? {
            allowed: true,
            mode: "full_help",
            kind,
            turnGated: false,
            trackLiveMistakes: false,
            message: null,
          }
        : {
            allowed: false,
            mode: "paused",
            kind,
            turnGated: false,
            trackLiveMistakes: false,
            message: GAME_ANALYSIS_WAITING_MESSAGE,
          };
    case "human_game":
      if (!gameOver) {
        return {
          allowed: false,
          mode: "paused",
          kind,
          turnGated: false,
          trackLiveMistakes: false,
          message: HUMAN_GAME_PAUSED_MESSAGE,
        };
      }
      return reviewRequested
        ? {
            allowed: true,
            mode: "review",
            kind,
            turnGated: false,
            trackLiveMistakes: false,
            message: null,
          }
        : {
            allowed: false,
            mode: "review_offer",
            kind,
            turnGated: false,
            trackLiveMistakes: false,
            message: null,
          };
    case "unsupported":
    default:
      return {
        allowed: false,
        mode: "unsupported",
        kind: "unsupported",
        turnGated: false,
        trackLiveMistakes: false,
        message: UNSUPPORTED_LIVE_PAGE_MESSAGE,
      };
  }
}

/**
 * True only for pages where full help needs no game-over evidence
 * (games against the computer and the free analysis board).
 */
export function isLiveAssistPath(pathname: string): boolean {
  return resolveLiveAssistPolicy(pathname, { gameOver: false }).allowed;
}

function isVisible(doc: Document, el: Element): boolean {
  for (
    let node: Element | null = el;
    node && node.nodeType === 1;
    node = node.parentElement
  ) {
    if (
      (node as HTMLElement).hidden ||
      node.getAttribute("aria-hidden") === "true"
    ) {
      return false;
    }
    const style = doc.defaultView?.getComputedStyle?.(node);
    if (
      style &&
      (style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        style.opacity === "0")
    ) {
      return false;
    }
  }
  return true;
}

type MainBoardLookup =
  | { status: "found"; board: Element }
  | { status: "none" }
  | { status: "ambiguous" };

function findMainBoard(doc: Document): MainBoardLookup {
  const candidates = [
    ...doc.querySelectorAll("wc-chess-board, chess-board"),
  ].filter((el) => el.querySelector(".piece"));

  const boards = candidates.filter(
    (el) =>
      ![...el.querySelectorAll("wc-chess-board, chess-board")].some((child) =>
        child.querySelector(".piece"),
      ),
  );

  const visibleBoards = boards.filter((el) => isVisible(doc, el));
  const mainBoards = visibleBoards.filter((el) =>
    el.closest("#board-layout-chessboard"),
  );
  const board =
    mainBoards.length === 1
      ? mainBoards[0]
      : mainBoards.length > 1
        ? null
        : visibleBoards.length === 1
          ? visibleBoards[0]
          : null;

  if (board) return { status: "found", board };
  if (boards.length > 1 && visibleBoards.length > 1) {
    return { status: "ambiguous" };
  }
  return { status: "none" };
}

function findBoundMoveList(doc: Document, board: Element | null): Element | null {
  const lists = [
    ...doc.querySelectorAll("wc-move-list, .vertical-move-list, .move-list"),
  ];
  const matchingList = board?.id
    ? lists.find((el) => el.getAttribute("board-id") === board.id)
    : undefined;
  const unboundLists = lists.filter((el) => !el.getAttribute("board-id"));
  return matchingList ?? (unboundLists.length === 1 ? unboundLists[0] : null);
}

function readResultToken(node: Element): "1-0" | "0-1" | "1/2-1/2" | null {
  const value = node.getAttribute("data-result") || node.textContent || "";
  const token = value.match(/(?:^|\s)(1-0|0-1|1\/2-1\/2|½-½)(?=\s|$)/)?.[1];
  if (!token) return null;
  return token === "½-½" ? "1/2-1/2" : (token as "1-0" | "0-1" | "1/2-1/2");
}

/**
 * Reads positive game-over evidence from the page. Fails closed: only a visible
 * game-over dialog/header, or a result token inside the main board's own move
 * list, counts. Result tokens elsewhere on the page (for example a list of other
 * games in the sidebar) are ignored so they can never unlock the engine
 * during a game in progress.
 */
export function detectChessComGameOver(
  doc: Document,
  board?: Element | null,
  moveList?: Element | null,
): ChessComGameOverEvidence {
  for (const node of doc.querySelectorAll(".game-over-modal, .game-over-header")) {
    if (!isVisible(doc, node)) continue;
    const result = readResultToken(node);
    if (result) return { over: true, result, source: "game-over-dialog" };
  }

  const mainBoard =
    board === undefined
      ? (() => {
          const lookup = findMainBoard(doc);
          return lookup.status === "found" ? lookup.board : null;
        })()
      : board;
  const list = moveList === undefined ? findBoundMoveList(doc, mainBoard) : moveList;
  if (list) {
    for (const node of list.querySelectorAll(
      "[data-result], .game-result, .result-component",
    )) {
      if (!isVisible(doc, node)) continue;
      const result = readResultToken(node);
      if (result) return { over: true, result, source: "move-list" };
    }
  }

  return { over: false, result: null, source: null };
}

/**
 * Produces a canonical JSON key for deduplicating live Chess.com board updates.
 */
export function canonicalLiveSnapshot(
  snapshot: Partial<BoardSnapshot> | null | undefined,
  pathname: string,
): string {
  const value = snapshot && typeof snapshot === "object" ? snapshot : {};
  const text = (input: unknown): string | null =>
    typeof input === "string" ? input.trim() || null : null;
  const fen = (input: unknown): string | null =>
    text(input)?.replace(/\s+/g, " ") ?? null;

  return JSON.stringify({
    placement: text(value.placement),
    fen: fen(value.fen),
    startFen: fen(value.startFen),
    moves: Array.isArray(value.moves) ? value.moves.map(text) : [],
    historyComplete: value.historyComplete === true,
    selectedPly:
      typeof value.selectedPly === "number" &&
      Number.isSafeInteger(value.selectedPly) &&
      value.selectedPly >= 0
        ? value.selectedPly
        : null,
    orientation: value.orientation === "b" ? "b" : "w",
    boardId: text(value.boardId),
    metadata: {
      gameId: text(value.metadata?.gameId),
      result: text(value.metadata?.result),
    },
    path: text(pathname) ?? "",
  });
}

/**
 * Pure DOM-only Chess.com board reader. Reads only visible board pieces, move
 * list nodes, and explicit game-over DOM tokens — no cookies, private APIs, or
 * page-internal JS globals.
 */
export function captureChessComBoard(doc: Document): BoardCaptureResult {
  const lookup = findMainBoard(doc);
  if (lookup.status === "ambiguous") {
    return {
      ok: false,
      error: "Multiple chessboards detected. Open the game in the main view.",
    };
  }
  if (lookup.status === "none") {
    return { ok: false, error: "Open a tab with a chessboard." };
  }
  const board = lookup.board;

  const squares = new Map<string, string>();
  for (const el of board.querySelectorAll(".piece")) {
    const htmlEl = el as HTMLElement;
    if (
      el.closest(".element-pool") ||
      el.classList.contains("ghost") ||
      htmlEl.style?.display === "none"
    ) {
      continue;
    }
    const pieceClass = [...el.classList].find((c) => /^[wb][prnbqk]$/.test(c));
    const squareClass = [...el.classList].find((c) =>
      /^square-[1-8][1-8]$/.test(c),
    );
    if (!pieceClass || !squareClass) continue;
    const key = squareClass.slice(7);
    if (squares.has(key)) {
      return { ok: false, error: "Pieces are currently being moved." };
    }
    squares.set(
      key,
      pieceClass[0] === "w" ? pieceClass[1].toUpperCase() : pieceClass[1],
    );
  }

  const pieces = [...squares.values()];
  if (
    pieces.filter((x) => x === "K").length !== 1 ||
    pieces.filter((x) => x === "k").length !== 1
  ) {
    return { ok: false, error: "Incomplete piece read." };
  }

  const rows: string[] = [];
  for (let rank = 8; rank >= 1; rank--) {
    let row = "";
    let empty = 0;
    for (let file = 1; file <= 8; file++) {
      const piece = squares.get(`${file}${rank}`);
      if (!piece) {
        empty++;
      } else {
        if (empty) row += String(empty);
        empty = 0;
        row += piece;
      }
    }
    if (empty) row += String(empty);
    rows.push(row);
  }
  const placement = rows.join("/");

  const list = findBoundMoveList(doc, board);

  const primaryNodes = list ? [...list.querySelectorAll(".main-line-ply")] : [];
  const nodes = (
    primaryNodes.length
      ? primaryNodes
      : list
        ? [...list.querySelectorAll(".move-node")]
        : []
  ).filter((el) => !el.closest(".variation"));

  const polishNotation = /^pl(?:-|$)/i.test(doc.documentElement?.lang ?? "");

  function extractNotation(node: Element): string {
    const original = node.querySelector(".node-highlight-content") ?? node;
    const copy = original.cloneNode(true) as Element;

    copy
      .querySelectorAll(
        '[data-figurine], [data-piece], .icon-font-chess, .figurine, [class*="chess-king"], [class*="chess-queen"], [class*="chess-rook"], [class*="chess-bishop"], [class*="chess-knight"]',
      )
      .forEach((icon) => {
        const attribute =
          icon.getAttribute("data-figurine") ||
          icon.getAttribute("data-piece") ||
          "";
        const classes = icon.getAttribute("class") || "";
        const pieceKey = Object.keys(PIECE_NAME_MAP).find(
          (name) =>
            classes.includes(name) || attribute.toLowerCase() === name,
        );
        const raw = /^[wb]?[prnbqk]$/i.test(attribute)
          ? attribute.slice(-1).toUpperCase()
          : null;
        const letter = pieceKey
          ? PIECE_NAME_MAP[pieceKey]
          : raw === "P"
            ? ""
            : raw;
        if (letter !== null && letter !== undefined) {
          icon.replaceWith(doc.createTextNode(letter));
        }
      });

    copy
      .querySelectorAll(
        ".move-time, .time, .annotation, .annotation-icon, .evaluation",
      )
      .forEach((el) => el.remove());

    const text = (copy.textContent ?? "")
      .replace(/[♔♚♕♛♖♜♗♝♘♞♙♟]/g, (ch) => FIGURINE_MAP[ch] ?? ch)
      .replace(/\d+\.(?:\.\.)?/g, "")
      .replace(/[!?]/g, "")
      .replace(/\s+/g, "")
      .replace(/0/g, "O")
      .trim();

    return polishNotation
      ? text.replace(
          /=([HWGS])(?=[+#]?$)/g,
          (whole: string, p: string) => `=${POLISH_PROMOTIONS[p] ?? p}`,
        )
      : text;
  }

  function extractOrdinal(node: Element): number | null {
    const dataNode = node.getAttribute("data-node");
    if (/^0-\d+$/.test(dataNode ?? "")) {
      return Number(dataNode!.slice(2));
    }
    const row = node.closest("[data-whole-move-number]");
    if (
      row &&
      (node.classList.contains("white-move") ||
        node.classList.contains("black-move"))
    ) {
      return (
        (Number(row.getAttribute("data-whole-move-number")) - 1) * 2 +
        (node.classList.contains("black-move") ? 1 : 0)
      );
    }
    return null;
  }

  const moves = nodes.map(extractNotation);
  const historyComplete =
    nodes.length > 0 && nodes.every((el, idx) => extractOrdinal(el) === idx);
  const selected = nodes.findIndex(
    (el) =>
      el.classList.contains("selected") || Boolean(el.querySelector(".selected")),
  );

  const fenAttribute =
    board.getAttribute("data-fen") || board.getAttribute("fen");
  const startFen =
    board.getAttribute("data-start-fen") || board.getAttribute("start-fen");
  const locationUrl = doc.location?.href ?? "";
  const gameId =
    locationUrl.match(
      /\/(?:game\/(?:live|daily)|analysis\/game\/(?:live|daily))\/(\d+)/,
    )?.[1] ?? null;

  const { result } = detectChessComGameOver(doc, board, list);

  return {
    ok: true,
    placement,
    moves,
    historyComplete,
    selectedPly: selected < 0 ? null : selected + 1,
    fen:
      fenAttribute && fenAttribute.trim().split(/\s+/).length === 6
        ? fenAttribute.trim()
        : null,
    startFen:
      startFen && startFen.trim().split(/\s+/).length === 6
        ? startFen.trim()
        : null,
    orientation:
      board.classList.contains("flipped") ||
      board.getAttribute("orientation") === "black"
        ? "b"
        : "w",
    boardId: board.id || board.tagName.toLowerCase(),
    metadata: {
      gameId,
      result,
      url: locationUrl.slice(0, 500),
    },
  };
}
