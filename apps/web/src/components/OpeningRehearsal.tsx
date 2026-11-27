import { useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";
import { X } from "lucide-react";
import type { OpponentTwinProfile, RehearsalPosition } from "@grounded-chess/chess-core";
import { ChessBoard } from "./ChessBoard";

type Guess = { uci: string; san: string };
type Props = { twin: OpponentTwinProfile; deck: RehearsalPosition[]; onClose: () => void };

function legalGuess(fen: string, uci: string): Guess | undefined {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return;
  try {
    const move = new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return { uci, san: move.san };
  } catch {
    return;
  }
}

function previousGuesses(key: string, version: string, deck: RehearsalPosition[]): Guess[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved?.version !== version || !Array.isArray(saved.moves)) return [];
    const guesses: Guess[] = [];
    for (const position of deck) {
      const uci = saved.moves[guesses.length];
      if (typeof uci !== "string") break;
      const move = legalGuess(position.fen, uci);
      if (!move) break;
      guesses.push(move);
    }
    return guesses;
  } catch {
    return [];
  }
}

export function OpeningRehearsal({ twin, deck, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const storageKey = "grounded-chess:opening-rehearsal:" + twin.id;
  const version = JSON.stringify(deck.map(p => [p.key, p.choices.map(c => [c.uci, c.count])]));
  const [guesses, setGuesses] = useState(() => previousGuesses(storageKey, version, deck));
  const [index, setIndex] = useState(guesses.length);
  const position = deck[index];
  const guess = guesses[index];
  const preferred = position?.choices[0];
  const correct = guesses.filter((move, i) => move.uci === deck[i].choices[0].uci).length;
  const player = twin.handle || twin.name;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (guess) nextButton.current?.focus();
  }, [guess]);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify({ version, moves: guesses.map(g => g.uci) })); }
    catch { /* Practice is also available when browser storage is disabled. */ }
  }, [guesses, storageKey, version]);

  const answer = (move: { from: string; to: string; promotion?: string }) => {
    if (!position || guess) return;
    const checked = legalGuess(position.fen, move.from + move.to + (move.promotion ?? ""));
    if (checked) setGuesses(current => current.length === index ? [...current, checked] : current);
  };
  const buttonStyle = "h-9 px-4 rounded-[7px] text-[13px] font-semibold bg-[var(--ink)] text-[var(--surface-1)]";
  return (
    <dialog ref={dialog} onCancel={onClose} aria-labelledby="opening-rehearsal-heading"
      className="m-auto w-[min(94vw,27rem)] max-h-[90dvh] overflow-y-auto rounded-[12px] border border-[var(--hairline-2)] bg-[var(--surface-1)] p-4 text-[var(--ink)] shadow-[var(--shadow-pop)] backdrop:bg-black/55">
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="label">{position ? `Opening preparation · ${index + 1} of ${deck.length}` : "Opening preparation"}</span>
          <h2 id="opening-rehearsal-heading" className="mt-1 text-lg font-semibold leading-tight">
            {position ? `What did ${player} play most often as ${position.color === "w" ? "White" : "Black"}?` : `Your preparation for ${player}`}
          </h2>
        </div>
        <button type="button" autoFocus onClick={onClose} className="icon-btn shrink-0" aria-label="Close opening preparation"><X size={18}/></button>
      </div>
      {position && preferred ? (
        <div className="mt-3 space-y-3">
          <ChessBoard key={position.key} fen={position.fen} orientation={position.color} interactive={!guess}
            onMove={answer} showEvalBar={false}
            arrows={guess ? [{ from: preferred.uci.slice(0, 2), to: preferred.uci.slice(2, 4), kind: "confirmed" }] : []}/>
          {guess ? (
            <div className="space-y-2.5" role="status">
              <p className="text-[14px] font-medium">{guess.uci === preferred.uci ? `You predicted ${preferred.san}.` : `You chose ${guess.san}. ${player} usually played ${preferred.san}.`}</p>
              <ul aria-label="Recorded moves" className="max-h-28 space-y-1 overflow-y-auto text-[13px]">
                {position.choices.map(c => <li key={c.uci} className="flex justify-between gap-3 border-b border-[var(--hairline)] pb-1">
                  <span className="font-medium">{c.san}</span><span className="num text-[var(--ink-2)]">{c.count} of {position.visits} visits</span>
                </li>)}
              </ul>
              <button type="button" ref={nextButton} className={buttonStyle} onClick={() => setIndex(i => i + 1)}>
                {index + 1 === deck.length ? "See result" : "Next position"}
              </button>
            </div>
          ) : <p className="text-[13px] text-[var(--ink-2)]">Play your prediction on the board.</p>}
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <p className="text-[15px]"><strong>{correct} of {deck.length}</strong> first predictions matched the most frequent recorded move.</p>
          <ul className="space-y-1 text-[13px]">
            {guesses.map((g, i) => <li key={deck[i].key} className="flex justify-between border-b border-[var(--hairline)] py-1">
              <span>{i + 1}. {deck[i].color === "w" ? "White" : "Black"}</span>
              <span>{g.uci === deck[i].choices[0].uci ? g.san + " · matched" : g.san + " → " + deck[i].choices[0].san}</span>
            </li>)}
          </ul>
          <div className="flex gap-3">
            <button type="button" className={buttonStyle} onClick={onClose}>Done</button>
            <button type="button" className="text-[13px] underline" onClick={() => { setGuesses([]); setIndex(0); }}>Start again</button>
          </div>
        </div>
      )}
    </dialog>
  );
}
