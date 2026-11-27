import {
  SPEED_PROFILES,
  type SpeedProfileId,
  type TriptychStep,
} from "@grounded-chess/chess-core";
import type { CoachInferenceSource } from "@grounded-chess/hybrid-ai";
// Firebase-free entry: the panel is bundled into the content script.
import { answerCheckLabel, describeAnswerSource } from "@grounded-chess/hybrid-ai/answer-source";
import { VALID_SPEED_PROFILES, type OverlayView } from "./protocol.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const ALLOWED_PIECE_IDS = new Set(
  ["w", "b"].flatMap((c) => ["p", "r", "n", "b", "q", "k"].map((t) => `${c}${t}`)),
);
const ALLOWED_GRADIENT_IDS = new Set(["pw", "pb"]);

// cburnett pieces by Colin M.L. Burnett, BSD 3-Clause; see NOTICE.
// Mirrors public/pieces.svg (minus its leading XML comment).
const FALLBACK_PIECE_SPRITE = `<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="pw" gradientUnits="userSpaceOnUse" x1="0" y1="6" x2="0" y2="40"><stop offset="0" stop-color="#FFFCF4"/><stop offset="1" stop-color="#E4DACA"/></linearGradient><linearGradient id="pb" gradientUnits="userSpaceOnUse" x1="0" y1="6" x2="0" y2="40"><stop offset="0" stop-color="#3B352F"/><stop offset="1" stop-color="#121010"/></linearGradient>
<symbol id="wp" viewBox="0 0 45 45"><path fill="url(#pw)" stroke="#17130F" stroke-linecap="round" stroke-width="1.5" d="M22.5 9c-2.21 0-4 1.79-4 4 0 .89.29 1.71.78 2.38C17.33 16.5 16 18.59 16 21c0 2.03.94 3.84 2.41 5.03-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47 1.47-1.19 2.41-3 2.41-5.03 0-2.41-1.33-4.5-3.28-5.62.49-.67.78-1.49.78-2.38 0-2.21-1.79-4-4-4z"/></symbol>
<symbol id="wn" viewBox="0 0 45 45"><g fill="none" fill-rule="evenodd" stroke="#17130F" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path fill="url(#pw)" d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21"/><path fill="url(#pw)" d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.042-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4.003 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-.994-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-1.992 2.5-3c1 0 1 3 1 3"/><path fill="#17130F" d="M9.5 25.5a.5.5 0 1 1-1 0 .5.5 0 1 1 1 0m5.433-9.75a.5 1.5 30 1 1-.866-.5.5 1.5 30 1 1 .866.5"/></g></symbol>
<symbol id="wb" viewBox="0 0 45 45"><g fill="none" fill-rule="evenodd" stroke="#17130F" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><g fill="url(#pw)" stroke-linecap="butt"><path d="M9 36c3.39-.97 10.11.43 13.5-2 3.39 2.43 10.11 1.03 13.5 2 0 0 1.65.54 3 2-.68.97-1.65.99-3 .5-3.39-.97-10.11.46-13.5-1-3.39 1.46-10.11.03-13.5 1-1.35.49-2.32.47-3-.5 1.35-1.94 3-2 3-2z"/><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z"/><path d="M25 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z"/></g><path stroke-linejoin="miter" d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5"/></g></symbol>
<symbol id="wr" viewBox="0 0 45 45"><g fill="url(#pw)" fill-rule="evenodd" stroke="#17130F" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path stroke-linecap="butt" d="M9 39h27v-3H9zm3-3v-4h21v4zm-1-22V9h4v2h5V9h5v2h5V9h4v5"/><path d="m34 14-3 3H14l-3-3"/><path stroke-linecap="butt" stroke-linejoin="miter" d="M31 17v12.5H14V17"/><path d="m31 29.5 1.5 2.5h-20l1.5-2.5"/><path fill="none" stroke-linejoin="miter" d="M11 14h23"/></g></symbol>
<symbol id="wq" viewBox="0 0 45 45"><g fill="url(#pw)" fill-rule="evenodd" stroke="#17130F" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path d="M8 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0m16.5-4.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M41 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 8.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M33 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0"/><path stroke-linecap="butt" d="M9 26c8.5-1.5 21-1.5 27 0l2-12-7 11V11l-5.5 13.5-3-15-3 15-5.5-14V25L7 14z"/><path stroke-linecap="butt" d="M9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z"/><path fill="none" d="M11.5 30c3.5-1 18.5-1 22 0M12 33.5c6-1 15-1 21 0"/></g></symbol>
<symbol id="wk" viewBox="0 0 45 45"><g fill="none" fill-rule="evenodd" stroke="#17130F" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path stroke-linejoin="miter" d="M22.5 11.63V6M20 8h5"/><path fill="url(#pw)" stroke-linecap="butt" stroke-linejoin="miter" d="M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5"/><path fill="url(#pw)" d="M11.5 37c5.5 3.5 15.5 3.5 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10z"/><path d="M11.5 30c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0"/></g></symbol>
<symbol id="bp" viewBox="0 0 45 45"><path fill="url(#pb)" stroke="#0A0908" stroke-linecap="round" stroke-width="1.5" d="M22.5 9a4 4 0 0 0-3.22 6.38 6.48 6.48 0 0 0-.87 10.65c-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47a6.46 6.46 0 0 0-.87-10.65A4.01 4.01 0 0 0 22.5 9z"/></symbol>
<symbol id="bn" viewBox="0 0 45 45"><g fill="none" fill-rule="evenodd" stroke="#0A0908" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path fill="url(#pb)" d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21"/><path fill="url(#pb)" d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.04-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-1-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-2 2.5-3c1 0 1 3 1 3"/><path fill="#E9E0CF" stroke="#E9E0CF" d="M9.5 25.5a.5.5 0 1 1-1 0 .5.5 0 1 1 1 0m5.43-9.75a.5 1.5 30 1 1-.86-.5.5 1.5 30 1 1 .86.5"/><path fill="#E9E0CF" stroke="none" d="m24.55 10.4-.45 1.45.5.15c3.15 1 5.65 2.49 7.9 6.75S35.75 29.06 35.25 39l-.05.5h2.25l.05-.5c.5-10.06-.88-16.85-3.25-21.34s-5.79-6.64-9.19-7.16z"/></g></symbol>
<symbol id="bb" viewBox="0 0 45 45"><g fill="none" fill-rule="evenodd" stroke="#0A0908" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><g fill="url(#pb)" stroke-linecap="butt"><path d="M9 36c3.4-1 10.1.4 13.5-2 3.4 2.4 10.1 1 13.5 2 0 0 1.6.5 3 2-.7 1-1.6 1-3 .5-3.4-1-10.1.5-13.5-1-3.4 1.5-10.1 0-13.5 1-1.4.5-2.3.5-3-.5 1.4-2 3-2 3-2z"/><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z"/><path d="M25 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z"/></g><path stroke="#E9E0CF" stroke-linejoin="miter" d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5"/></g></symbol>
<symbol id="br" viewBox="0 0 45 45"><g fill="url(#pb)" fill-rule="evenodd" stroke="#0A0908" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path stroke-linecap="butt" d="M9 39h27v-3H9zm3.5-7 1.5-2.5h17l1.5 2.5zm-.5 4v-4h21v4z"/><path stroke-linecap="butt" stroke-linejoin="miter" d="M14 29.5v-13h17v13z"/><path stroke-linecap="butt" d="M14 16.5 11 14h23l-3 2.5zM11 14V9h4v2h5V9h5v2h5V9h4v5z"/><path fill="none" stroke="#E9E0CF" stroke-linejoin="miter" stroke-width="1" d="M12 35.5h21m-20-4h19m-18-2h17m-17-13h17M11 14h23"/></g></symbol>
<symbol id="bq" viewBox="0 0 45 45"><g fill="url(#pb)" fill-rule="evenodd" stroke="#0A0908" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><g stroke="none"><circle cx="6" cy="12" r="2.75"/><circle cx="14" cy="9" r="2.75"/><circle cx="22.5" cy="8" r="2.75"/><circle cx="31" cy="9" r="2.75"/><circle cx="39" cy="12" r="2.75"/></g><path stroke-linecap="butt" d="M9 26c8.5-1.5 21-1.5 27 0l2.5-12.5L31 25l-.3-14.1-5.2 13.6-3-14.5-3 14.5-5.2-13.6L14 25 6.5 13.5z"/><path stroke-linecap="butt" d="M9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z"/><path fill="none" stroke-linecap="butt" d="M11 38.5a35 35 1 0 0 23 0"/><path fill="none" stroke="#E9E0CF" d="M11 29a35 35 1 0 1 23 0m-21.5 2.5h20m-21 3a35 35 1 0 0 22 0m-23 3a35 35 1 0 0 24 0"/></g></symbol>
<symbol id="bk" viewBox="0 0 45 45"><g fill="none" fill-rule="evenodd" stroke="#0A0908" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path stroke-linejoin="miter" d="M22.5 11.6V6"/><path fill="url(#pb)" stroke-linecap="butt" stroke-linejoin="miter" d="M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5"/><path fill="url(#pb)" d="M11.5 37a22.3 22.3 0 0 0 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10z"/><path stroke-linejoin="miter" d="M20 8h5"/><path stroke="#E9E0CF" d="M32 29.5s8.5-4 6-9.7C34.1 14 25 18 22.5 24.6v2.1-2.1C20 18 9.9 14 7 19.9c-2.5 5.6 4.8 9 4.8 9"/><path stroke="#E9E0CF" d="M11.5 30c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0"/></g></symbol>
</defs></svg>`;

export interface TriptychPanelOptions {
  doc?: Document;
  piecesSvgMarkup?: string;
  onClose?: () => void;
  onRetry?: () => void;
  onReview?: () => void;
  onProfileChange?: (profile: SpeedProfileId) => void;
}

export interface TriptychPanelHandle {
  host: HTMLElement;
  render: (view: OverlayView) => void;
  setPiecesSprite: (svgMarkup: string) => void;
  destroy: () => void;
}

const STATUS_HEADINGS: Record<OverlayView["status"], string> = {
  pending: "Waiting for board",
  thinking: "Analyzing position",
  ready: "Best move",
  "opponent-turn": "Opponent to move",
  terminal: "Game over",
  unavailable: "Analysis unavailable",
  unsupported: "Unsupported page",
  paused: "Paused for fair play",
  "review-offer": "Game over",
  "needs-sync": "Syncing position",
};

function stepRoleLabel(step: TriptychStep): string {
  if (step.role === "your_move") return "Your Move";
  if (step.role === "opponent_reply") return "Expected Reply";
  return "Follow-Up";
}

function formatFriendlyEval(evalDisplay: string): string {
  const mateMatch = /^[-+−]?M(\d+)$/i.exec(evalDisplay.trim());
  if (mateMatch) {
    const count = Number(mateMatch[1]);
    return count === 0 ? "Checkmate" : `Mate in ${count}`;
  }
  return evalDisplay;
}

function sourceBadgeClass(source: CoachInferenceSource): string {
  if (source === "on_device") return "badge--on-device";
  if (source === "in_cloud") return "badge--in-cloud";
  return "badge--grounded";
}

function parseFenBoard(fen: string): (string | null)[] | null {
  const placement = fen.trim().split(/\s+/)[0];
  if (!placement) return null;
  const ranks = placement.split("/");
  if (ranks.length !== 8) return null;

  const squares = new Array<string | null>(64).fill(null);
  for (let r = 0; r < 8; r++) {
    const rankIndex = 7 - r; // 7 = rank 8, 0 = rank 1
    let file = 0;
    for (const ch of ranks[r]) {
      if (ch >= "1" && ch <= "8") {
        file += Number(ch);
      } else if (/^[prnbqkPRNBQK]$/.test(ch)) {
        if (file >= 8) return null;
        squares[rankIndex * 8 + file] = ch;
        file++;
      } else {
        return null;
      }
    }
    if (file !== 8) return null;
  }
  return squares;
}

function buildSpriteElement(doc: Document, svgMarkup: string): SVGSVGElement {
  const container = doc.createElementNS(SVG_NS, "svg");
  container.setAttribute("aria-hidden", "true");
  container.setAttribute("width", "0");
  container.setAttribute("height", "0");
  container.style.position = "absolute";
  container.style.width = "0";
  container.style.height = "0";
  container.style.overflow = "hidden";

  const defs = doc.createElementNS(SVG_NS, "defs");
  try {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(svgMarkup, "image/svg+xml");
    for (const grad of parsed.querySelectorAll("linearGradient[id]")) {
      if (!ALLOWED_GRADIENT_IDS.has(grad.getAttribute("id") ?? "")) continue;
      defs.append(doc.importNode(grad, true));
    }
    const symbols = parsed.querySelectorAll("symbol[id]");
    let count = 0;
    for (const sym of symbols) {
      const id = sym.getAttribute("id") ?? "";
      if (!ALLOWED_PIECE_IDS.has(id)) continue;
      const imported = doc.importNode(sym, true) as SVGSymbolElement;
      imported.setAttribute("id", `gc-piece-${id}`);
      defs.append(imported);
      count++;
    }
    if (count === 0 && svgMarkup !== FALLBACK_PIECE_SPRITE) {
      return buildSpriteElement(doc, FALLBACK_PIECE_SPRITE);
    }
  } catch {
    if (svgMarkup !== FALLBACK_PIECE_SPRITE) {
      return buildSpriteElement(doc, FALLBACK_PIECE_SPRITE);
    }
  }
  container.append(defs);
  return container;
}

export function createTriptychPanel({
  doc = globalThis.document,
  piecesSvgMarkup = FALLBACK_PIECE_SPRITE,
  onClose = () => {},
  onRetry = () => {},
  onReview = () => {},
  onProfileChange = () => {},
}: TriptychPanelOptions = {}): TriptychPanelHandle {
  const host = doc.createElement("section");
  host.setAttribute("data-grounded-chess-overlay", "");
  host.setAttribute("aria-label", "Grounded Chess — Hybrid AI Coach");

  const shadow = host.attachShadow({ mode: "open" });

  const style = doc.createElement("style");
  style.textContent = `
    :host {
      --bg: #111214;
      --surface-1: #18191C;
      --surface-2: #202226;
      --surface-3: #282B30;
      --hairline: rgba(255, 255, 255, 0.08);
      --hairline-2: rgba(255, 255, 255, 0.14);
      --ink: #F2F3F5;
      --ink-2: #9BA1A6;
      --ink-3: #686E75;
      --on-device: #2EA075;
      --on-device-bg: rgba(46, 160, 117, 0.12);
      --on-device-line: rgba(46, 160, 117, 0.28);
      --cloud: #4E80EE;
      --cloud-bg: rgba(78, 128, 238, 0.12);
      --cloud-line: rgba(78, 128, 238, 0.28);
      --fallback: #9BA1A6;
      --sq-light: #E6D4B8;
      --sq-dark: #A97A53;
      --font-ui: "Inter Tight Variable", system-ui, -apple-system, sans-serif;
      --font-mono: "JetBrains Mono Variable", ui-monospace, monospace;
      display: block;
      width: 100%;
      max-width: 344px;
      min-width: min(244px, 100%);
      color: var(--ink);
      color-scheme: dark;
      font: 13px/1.4 var(--font-ui);
    }
    *, *::before, *::after { box-sizing: border-box; }
    button { color: inherit; font: inherit; }
    button:focus-visible { outline: 1.5px solid rgba(242, 243, 245, 0.55); outline-offset: 2px; }
    [hidden] { display: none !important; }

    .panel {
      width: 100%;
      max-width: 344px;
      min-width: 0;
      margin-inline: auto;
      padding: 14px;
      border: 1px solid var(--hairline);
      border-radius: 10px;
      background: var(--surface-1);
      color: var(--ink);
      box-shadow: 0 16px 40px -12px rgba(0, 0, 0, 0.72);
    }

    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 10px;
    }
    .brand {
      margin: 0;
      color: var(--ink);
      font: 600 15px/1.2 var(--font-ui);
      letter-spacing: -0.015em;
    }
    .close-btn {
      display: inline-flex;
      min-height: 28px;
      align-items: center;
      gap: 4px;
      border: 1px solid var(--hairline);
      border-radius: 6px;
      padding: 3px 8px;
      background: var(--surface-2);
      color: var(--ink-2);
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
    }
    .close-btn:hover { background: var(--surface-3); color: var(--ink); }

    .profile-bar {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 3px;
      margin-bottom: 11px;
      padding: 3px;
      border: 1px solid var(--hairline);
      border-radius: 7px;
      background: var(--surface-2);
    }
    .profile-pill {
      min-height: 26px;
      border: 0;
      border-radius: 5px;
      padding: 3px 4px;
      background: transparent;
      color: var(--ink-2);
      cursor: pointer;
      font-size: 11.5px;
      font-weight: 500;
      transition: background 120ms ease, color 120ms ease;
    }
    .profile-pill:hover { color: var(--ink); }
    .profile-pill[aria-pressed="true"] {
      background: var(--surface-3);
      color: var(--ink);
      font-weight: 600;
    }

    .decision {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 8px;
      padding: 2px 0 10px 0;
      border-bottom: 1px solid var(--hairline);
    }
    .decision-main {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
    }
    .decision-move {
      color: var(--ink);
      font: 600 20px/1.1 var(--font-mono);
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.02em;
    }
    .decision-eval {
      padding: 2px 6px;
      border-radius: 5px;
      background: var(--surface-2);
      border: 1px solid var(--hairline);
      color: var(--ink-2);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }

    .plan-toggle {
      display: inline-flex;
      min-height: 28px;
      align-items: center;
      gap: 6px;
      flex: 0 0 auto;
      border: 1px solid var(--hairline);
      border-radius: 6px;
      padding: 4px 9px;
      background: var(--surface-2);
      color: var(--ink-2);
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
    }
    .plan-toggle:hover { background: var(--surface-3); color: var(--ink); }
    .plan-toggle[aria-expanded="true"] {
      border-color: var(--hairline-2);
      background: var(--surface-3);
      color: var(--ink);
    }
    .chevron {
      width: 6px;
      height: 6px;
      border-right: 1.5px solid currentColor;
      border-bottom: 1.5px solid currentColor;
      transform: rotate(45deg) translateY(-1.5px);
      transition: transform 160ms ease;
    }
    .plan-toggle[aria-expanded="true"] .chevron {
      transform: rotate(225deg) translate(-1px, -1px);
    }

    .badge-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-bottom: 10px;
      color: var(--ink-2);
      font-size: 11.5px;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 1.3;
      color: var(--ink-2);
    }
    .badge-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--ink-3);
      flex: 0 0 auto;
    }
    .badge--on-device .badge-dot { background: var(--on-device); }
    .badge--in-cloud .badge-dot { background: var(--cloud); }
    .badge--grounded .badge-dot { background: var(--ink-3); }
    .badge--pending .badge-dot { background: var(--ink-3); }
    .badge-sep { color: var(--ink-3); }
    .badge--verified { color: var(--ink-2); }

    .plan-drawer {
      margin-bottom: 10px;
      padding: 10px 11px;
      border: 1px solid var(--hairline);
      border-radius: 8px;
      background: var(--surface-2);
    }
    .plan-headline {
      margin: 0 0 5px;
      color: var(--ink);
      font: 600 13.5px/1.3 var(--font-ui);
    }
    .plan-body {
      margin: 0 0 6px;
      color: var(--ink-2);
      font-size: 12px;
      line-height: 1.5;
    }
    .plan-tactic {
      margin: 0 0 7px;
      padding: 6px 8px;
      border: 1px solid var(--hairline);
      border-radius: 6px;
      background: var(--surface-1);
      color: var(--ink-2);
      font-size: 11.5px;
      line-height: 1.4;
    }
    .plan-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding-top: 6px;
      border-top: 1px solid var(--hairline);
      color: var(--ink-3);
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
    }

    .position-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      align-items: start;
      gap: 8px;
    }
    .position-card {
      display: flex;
      min-width: 0;
      align-items: stretch;
      flex-direction: column;
      gap: 6px;
      border: 1px solid var(--hairline);
      border-radius: 8px;
      padding: 7px;
      background: var(--surface-2);
      text-align: left;
      cursor: pointer;
      transition: border-color 120ms ease, background 120ms ease;
    }
    .position-card:hover { background: var(--surface-3); }
    .position-card[aria-pressed="true"] {
      grid-column: 1 / -1;
      border-color: var(--hairline-2);
      background: var(--surface-2);
    }
    .position-heading {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-height: 18px;
    }
    .position-role {
      color: var(--ink-3);
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .position-card[aria-pressed="true"] .position-role {
      color: var(--ink-2);
    }
    .position-san {
      color: var(--ink);
      font: 600 13.5px/1.1 var(--font-mono);
      font-variant-numeric: tabular-nums;
    }

    .board {
      display: grid;
      width: 100%;
      aspect-ratio: 1;
      grid-template-columns: repeat(8, minmax(0, 1fr));
      grid-template-rows: repeat(8, minmax(0, 1fr));
      overflow: hidden;
      border-radius: 6px;
      border: 1px solid var(--hairline-2);
      background: var(--surface-1);
      user-select: none;
    }
    .position-card[aria-pressed="true"] .board {
      max-width: var(--gc-board-max, 224px);
      align-self: center;
    }
    .position-card[aria-pressed="false"] .board {
      max-width: var(--gc-thumb-max, 114px);
      align-self: center;
    }

    .square {
      position: relative;
      display: grid;
      min-width: 0;
      min-height: 0;
      place-items: center;
      aspect-ratio: 1;
    }
    .square--light { background: var(--sq-light); }
    .square--dark { background: var(--sq-dark); }
    .square--move-from::after,
    .square--move-to::after {
      position: absolute;
      z-index: 0;
      inset: 0;
      content: "";
      pointer-events: none;
    }
    .square--move-from::after {
      background: rgba(205, 210, 106, 0.36);
    }
    .square--move-to::after {
      background: rgba(205, 210, 106, 0.52);
    }

    .piece-svg {
      position: relative;
      z-index: 1;
      width: 86%;
      height: 86%;
      display: block;
      overflow: visible;
      pointer-events: none;
      filter: drop-shadow(0 0.75px 0.75px rgba(0, 0, 0, 0.28));
    }

    .coordinate {
      position: absolute;
      z-index: 2;
      font: 600 7px/1 var(--font-mono);
      opacity: 0.8;
      pointer-events: none;
    }
    .square--light .coordinate { color: var(--sq-dark); }
    .square--dark .coordinate { color: var(--sq-light); }
    .coordinate--rank { top: 1.5px; left: 2px; }
    .coordinate--file { right: 2px; bottom: 1.5px; }

    .state {
      border: 1px solid var(--hairline);
      border-radius: 8px;
      padding: 12px;
      background: var(--surface-2);
      color: var(--ink);
      font-size: 13px;
      font-weight: 600;
    }
    .state-detail {
      margin: 5px 0 0;
      color: var(--ink-2);
      font-size: 12px;
      font-weight: 400;
    }
    .retry-btn, .review-btn {
      display: block;
      width: 100%;
      min-height: 32px;
      margin-top: 10px;
      border: 1px solid #F2F3F5;
      border-radius: 7px;
      padding: 6px 12px;
      background: #F2F3F5;
      color: #111214;
      cursor: pointer;
      font-size: 12.5px;
      font-weight: 600;
    }
    .retry-btn:hover, .review-btn:hover { background: #FFFFFF; border-color: #FFFFFF; }

    @media (max-width: 240px) {
      .panel { padding: 10px; }
      .position-grid { gap: 6px; }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition-duration: 0.01ms !important; }
    }
  `;

  let spriteEl = buildSpriteElement(doc, piecesSvgMarkup);
  const app = doc.createElement("div");
  app.className = "panel";

  // Topbar
  const topbar = doc.createElement("header");
  topbar.className = "topbar";
  const brand = doc.createElement("h1");
  brand.className = "brand";
  brand.textContent = "Grounded Chess";
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "close-btn";
  closeBtn.setAttribute("aria-label", "Hide panel");
  closeBtn.textContent = "× Hide";
  topbar.append(brand, closeBtn);

  // Speed profile bar
  const profileBar = doc.createElement("div");
  profileBar.className = "profile-bar";
  profileBar.setAttribute("role", "group");
  profileBar.setAttribute("aria-label", "Speed profile");
  const profileButtons = new Map<SpeedProfileId, HTMLButtonElement>();
  for (const id of VALID_SPEED_PROFILES) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "profile-pill";
    btn.dataset.profile = id;
    btn.textContent = SPEED_PROFILES[id].label;
    btn.setAttribute("aria-pressed", "false");
    profileButtons.set(id, btn);
    profileBar.append(btn);
  }

  const viewBody = doc.createElement("div");
  app.append(topbar, profileBar, viewBody);
  shadow.append(style, spriteEl, app);

  let currentView: OverlayView | null = null;
  let activeKey = "";
  let selectedIndex = 0;
  let planExpanded = false;
  let destroyed = false;

  function renderMiniBoard(
    step: TriptychStep,
    orientation: "w" | "b",
  ): HTMLSpanElement {
    const board = doc.createElement("span");
    board.className = "board";
    board.setAttribute("aria-hidden", "true");
    const squares = parseFenBoard(step.fenAfter);
    if (!squares) return board;

    const ranks =
      orientation === "w" ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
    const files =
      orientation === "w" ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
    const leftFile = orientation === "w" ? 0 : 7;
    const bottomRank = orientation === "w" ? 0 : 7;

    for (const rank of ranks) {
      for (const file of files) {
        const sq = doc.createElement("span");
        const rankNum = rank + 1;
        const fileChar = String.fromCharCode(97 + file);
        const sqName = `${fileChar}${rankNum}`;
        const isLight = (file + rank) % 2 === 1;
        sq.className = `square ${isLight ? "square--light" : "square--dark"}`;
        if (sqName === step.from) sq.classList.add("square--move-from");
        if (sqName === step.to) sq.classList.add("square--move-to");

        const piece = squares[rank * 8 + file];
        if (piece) {
          const isWhite = piece === piece.toUpperCase();
          const svg = doc.createElementNS(SVG_NS, "svg");
          svg.setAttribute("viewBox", "0 0 45 45");
          svg.setAttribute("class", "piece-svg");
          const use = doc.createElementNS(SVG_NS, "use");
          use.setAttribute(
            "href",
            `#gc-piece-${isWhite ? "w" : "b"}${piece.toLowerCase()}`,
          );
          svg.append(use);
          sq.append(svg);
        }

        if (file === leftFile) {
          const coord = doc.createElement("span");
          coord.className = "coordinate coordinate--rank";
          coord.textContent = String(rankNum);
          sq.append(coord);
        }
        if (rank === bottomRank) {
          const coord = doc.createElement("span");
          coord.className = "coordinate coordinate--file";
          coord.textContent = fileChar;
          sq.append(coord);
        }
        board.append(sq);
      }
    }
    return board;
  }

  function renderState(view: OverlayView): void {
    const state = doc.createElement("section");
    state.className = "state";
    state.setAttribute("role", "status");
    state.setAttribute("aria-live", "polite");

    const title = doc.createElement("div");
    title.textContent =
      view.status === "terminal" && view.terminalLabel
        ? `Game over · ${view.terminalLabel}`
        : STATUS_HEADINGS[view.status];
    state.append(title);

    if (view.message) {
      const detail = doc.createElement("p");
      detail.className = "state-detail";
      detail.textContent = view.message;
      state.append(detail);
    }

    const nodes: HTMLElement[] = [state];
    if (view.canReview) {
      const reviewBtn = doc.createElement("button");
      reviewBtn.type = "button";
      reviewBtn.className = "review-btn";
      reviewBtn.textContent = "Review game";
      nodes.push(reviewBtn);
    }
    if (view.canRetry) {
      const retryBtn = doc.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "retry-btn";
      retryBtn.textContent = "Retry Analysis";
      nodes.push(retryBtn);
    }
    viewBody.replaceChildren(...nodes);
  }

  function render(view: OverlayView): void {
    if (destroyed) return;
    currentView = view;

    // Reset expanded card when the position changes
    if (view.key !== activeKey) {
      activeKey = view.key;
      selectedIndex = 0;
    }

    for (const [id, btn] of profileButtons) {
      btn.setAttribute("aria-pressed", String(id === view.speedProfile));
    }

    if (view.status !== "ready" || !view.bestMove || !view.steps?.length) {
      renderState(view);
      return;
    }

    if (selectedIndex >= view.steps.length) {
      selectedIndex = 0;
    }

    const nodes: HTMLElement[] = [];

    // 1. Decision header
    const decision = doc.createElement("section");
    decision.className = "decision";

    const decisionMain = doc.createElement("div");
    decisionMain.className = "decision-main";
    const moveEl = doc.createElement("span");
    moveEl.className = "decision-move";
    moveEl.textContent = view.bestMove.san;
    const evalEl = doc.createElement("span");
    evalEl.className = "decision-eval";
    evalEl.textContent = formatFriendlyEval(view.bestMove.evalDisplay);
    decisionMain.append(moveEl, evalEl);

    const planToggle = doc.createElement("button");
    planToggle.type = "button";
    planToggle.className = "plan-toggle";
    planToggle.setAttribute("aria-expanded", String(planExpanded));
    planToggle.setAttribute("aria-controls", "gc-ai-plan-drawer");
    const planLabel = doc.createElement("span");
    planLabel.textContent = "AI Plan";
    const chevron = doc.createElement("span");
    chevron.className = "chevron";
    planToggle.append(planLabel, chevron);

    decision.append(decisionMain, planToggle);
    nodes.push(decision);

    // 2. Live Hybrid AI Source + 0-Hallucination Badge Row
    const badgeRow = doc.createElement("div");
    badgeRow.className = "badge-row";

    const sourceBadge = doc.createElement("span");
    if (view.coach) {
      sourceBadge.className = `badge ${sourceBadgeClass(view.coach.inferenceSource)}`;
      const dot = doc.createElement("span");
      dot.className = "badge-dot";
      sourceBadge.append(
        dot,
        doc.createTextNode(
          describeAnswerSource(view.coach),
        ),
      );
      // Why the first choice did not answer, as in the web app's route log.
      if (view.coach.fallbackReason) sourceBadge.title = view.coach.fallbackReason;
    } else if (view.coachPending) {
      sourceBadge.className = "badge badge--pending";
      const dot = doc.createElement("span");
      dot.className = "badge-dot";
      sourceBadge.append(dot, doc.createTextNode("Coaching…"));
    }
    if (sourceBadge.childNodes.length > 0) badgeRow.append(sourceBadge);

    const checkLabel = view.coach
      ? answerCheckLabel({
          inferenceSource: view.coach.inferenceSource,
          savedAnswer: view.coach.savedAnswer,
          groundedCheck: { passed: view.coach.groundedPassed },
          rejectedModelAnswer: view.coach.rejectedModelAnswer,
        })
      : null;
    if (view.coach && checkLabel) {
      const sep = doc.createElement("span");
      sep.className = "badge-sep";
      sep.textContent = "·";
      const verifyBadge = doc.createElement("span");
      verifyBadge.className = "badge badge--verified";
      verifyBadge.textContent = checkLabel;
      if (checkLabel === "AI reply rejected" && view.coach.flaggedMoves.length > 0) {
        verifyBadge.title = `Named moves the engine did not check: ${view.coach.flaggedMoves.join(", ")}`;
      }
      badgeRow.append(sep, verifyBadge);
    }
    nodes.push(badgeRow);

    // 3. Collapsible AI Plan Drawer
    if (planExpanded) {
      const drawer = doc.createElement("section");
      drawer.className = "plan-drawer";
      drawer.id = "gc-ai-plan-drawer";

      if (view.coach) {
        const headline = doc.createElement("p");
        headline.className = "plan-headline";
        headline.textContent = view.coach.headline;

        const explanation = doc.createElement("p");
        explanation.className = "plan-body";
        explanation.textContent = view.coach.explanation;

        const tactic = doc.createElement("p");
        tactic.className = "plan-tactic";
        tactic.textContent = view.coach.tacticalPlan;

        const meta = doc.createElement("div");
        meta.className = "plan-meta";
        const modelSpan = doc.createElement("span");
        modelSpan.textContent = view.coach.modelLabel;
        meta.append(modelSpan);
        // Latency is a real measurement only when a model answered now (a
        // saved answer's label already says it is saved, with its date).
        if (view.coach.inferenceSource !== "deterministic_fallback" && view.coach.savedAnswer === null) {
          const latencySpan = doc.createElement("span");
          latencySpan.textContent = `${view.coach.latencyMs} ms`;
          meta.append(latencySpan);
        }

        drawer.append(headline, explanation, tactic, meta);
      } else {
        const pending = doc.createElement("p");
        pending.className = "plan-body";
        pending.textContent = "Preparing move explanation…";
        drawer.append(pending);
      }
      nodes.push(drawer);
    }

    // 4. 3-Board Visual Triptych Grid (click any mini-board to expand)
    const grid = doc.createElement("div");
    grid.className = "position-grid";
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", "Expected sequence");

    const indexedSteps = view.steps.map((step, index) => ({ step, index }));
    const ordered = [
      indexedSteps[selectedIndex],
      ...indexedSteps.filter((entry) => entry.index !== selectedIndex),
    ];

    for (const { step, index } of ordered) {
      const isSelected = index === selectedIndex;
      const card = doc.createElement("button");
      card.type = "button";
      card.className = "position-card";
      card.dataset.stepIndex = String(index);
      card.setAttribute("aria-pressed", String(isSelected));
      card.setAttribute("aria-label", `${stepRoleLabel(step)}: ${step.san}`);

      const heading = doc.createElement("span");
      heading.className = "position-heading";
      const roleSpan = doc.createElement("span");
      roleSpan.className = "position-role";
      roleSpan.textContent = stepRoleLabel(step);
      const sanSpan = doc.createElement("span");
      sanSpan.className = "position-san";
      sanSpan.textContent = step.san;
      heading.append(roleSpan, sanSpan);

      card.append(heading, renderMiniBoard(step, view.orientation));
      grid.append(card);
    }
    nodes.push(grid);

    viewBody.replaceChildren(...nodes);
  }

  function handleClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    const button = target?.closest?.("button");
    if (!button || !app.contains(button)) return;

    if (button.classList.contains("close-btn")) {
      onClose();
      return;
    }
    if (button.classList.contains("retry-btn")) {
      onRetry();
      return;
    }
    if (button.classList.contains("review-btn")) {
      onReview();
      return;
    }
    if (button.classList.contains("plan-toggle")) {
      planExpanded = !planExpanded;
      if (currentView) render(currentView);
      return;
    }
    if (button.classList.contains("profile-pill")) {
      const id = button.dataset.profile as SpeedProfileId | undefined;
      if (id && VALID_SPEED_PROFILES.includes(id)) {
        onProfileChange(id);
      }
      return;
    }
    if (button.dataset.stepIndex !== undefined) {
      const idx = Number(button.dataset.stepIndex);
      if (Number.isInteger(idx) && idx >= 0) {
        selectedIndex = idx;
        if (currentView) render(currentView);
      }
    }
  }

  app.addEventListener("click", handleClick);

  return {
    host,
    render,
    setPiecesSprite(svgMarkup: string) {
      if (destroyed) return;
      const nextSprite = buildSpriteElement(doc, svgMarkup);
      spriteEl.replaceWith(nextSprite);
      spriteEl = nextSprite;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      app.removeEventListener("click", handleClick);
      host.remove();
    },
  };
}
