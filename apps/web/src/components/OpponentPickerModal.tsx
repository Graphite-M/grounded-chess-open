import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Check, Loader2, Upload, X } from "lucide-react";
import {
  CURATED_OFFLINE_TWINS,
  DEFAULT_IMPORT_GAMES,
  PRESET_AGENTS,
  listPgnPlayers,
  type OpponentImportState,
  type OpponentGameChoice,
  type OpponentTwinProfile,
} from "@grounded-chess/chess-core";
import type { ClonePlatform } from "../play/useOpponentImport";
import exampleGame from "../../../../examples/opponent-twin-endgame.pgn?raw";
import { twinDisplayName, twinRatingLabel, twinTraitLabel } from "../play/playLogic";
import { filterOpponentGameChoices } from "../play/gameSelection";

type PickerTab = "agents" | "clone";

interface OpponentPickerModalProps {
  open: boolean;
  onClose: () => void;
  activeTwinId: string;
  savedTwins: OpponentTwinProfile[];
  onSelectTwin: (twin: OpponentTwinProfile) => void;
  importState: OpponentImportState;
  onClonePlayer: (platform: "lichess" | "chesscom", username: string, maxGames: number) => void;
  onCreateTwinFromGames: (gameIds: string[]) => void;
  onClonePgn: (pgnText: string, playerName: string) => void;
  onCancelImport: () => void;
}

const PLATFORMS: Array<{ id: ClonePlatform; label: string }> = [
  { id: "lichess", label: "Lichess" },
  { id: "chesscom", label: "Chess.com" },
  { id: "pgn", label: "Paste PGN" },
];

const GAME_LIMITS = [30, 100, 300, DEFAULT_IMPORT_GAMES];

function isBusy(state: OpponentImportState): boolean {
  return (
    state.status === "fetching_profile" ||
    state.status === "fetching_games" ||
    state.status === "waiting_for_rate_limit" ||
    state.status === "synthesizing_twin"
  );
}

const countFormat = new Intl.NumberFormat("en-US");

function progressCopy(state: OpponentImportState): {
  label: string;
  pct: number;
} | null {
  switch (state.status) {
    case "selecting_games":
      return null;
    case "fetching_profile":
      return { label: `Finding ${state.username}…`, pct: 4 };
    case "fetching_games": {
      const target = Math.max(1, state.targetCount);
      const byGames = Math.min(state.fetchedCount, target) / target;
      // Chess.com is read month by month: progress also moves with the months read.
      const months =
        state.archiveIndex !== undefined && state.archiveCount !== undefined && state.archiveCount > 0
          ? { index: state.archiveIndex, count: state.archiveCount }
          : null;
      const byMonths = months ? (months.index - 1) / months.count : 0;
      const pct = 6 + Math.round(Math.max(byGames, byMonths) * 84);
      const games = `${countFormat.format(state.fetchedCount)} of up to ${countFormat.format(state.targetCount)} games`;
      return {
        label: months
          ? `Reading month ${months.index} of up to ${months.count} · ${games}`
          : `Downloading games · ${games}`,
        pct,
      };
    }
    case "waiting_for_rate_limit":
      return {
        label: `${state.platform === "lichess" ? "Lichess" : "Chess.com"} asked us to slow down · retrying in ${state.secondsLeft}s with up to ${countFormat.format(state.targetCount)} games`,
        pct: 6,
      };
    case "synthesizing_twin":
      return {
        label:
          state.gameCount > 0
            ? `Building the twin from ${countFormat.format(state.gameCount)} games…`
            : "Building the twin…",
        pct: 94,
      };
    default:
      return null;
  }
}

function gameDateLabel(timestamp: number | undefined): string {
  return timestamp === undefined
    ? "Date unknown"
    : new Intl.DateTimeFormat("en", {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(timestamp);
}

function gameOutcomeLabel(result: OpponentGameChoice["result"]): string {
  switch (result) {
    case "1-0":
      return "White won";
    case "0-1":
      return "Black won";
    case "1/2-1/2":
      return "Draw";
    default:
      return "Unfinished";
  }
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T;
  options: Array<{ id: T; label: string }>;
  onChange: (id: T) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex h-8 rounded-[8px] bg-[var(--surface-2)] border border-[var(--hairline)] p-0.5"
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(opt.id)}
            className={`px-3 rounded-[6px] text-[12.5px] font-medium transition-colors disabled:opacity-50 ${
              active
                ? "bg-[var(--surface-3)] text-[var(--ink)]"
                : "text-[var(--ink-3)] hover:text-[var(--ink-2)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function TwinRow({
  twin,
  active,
  onSelect,
}: {
  twin: OpponentTwinProfile;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`w-full h-11 grid grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-3 px-3 rounded-[8px] border text-left transition-colors ${
        active
          ? "bg-[var(--surface-3)] border-[var(--hairline-2)]"
          : "bg-transparent border-transparent hover:bg-[var(--surface-2)]"
      }`}
    >
      <span className="flex items-baseline gap-2 min-w-0">
        <span className="text-[13.5px] font-medium text-[var(--ink)] truncate">
          {twinDisplayName(twin)}
        </span>
        {twinRatingLabel(twin) && (
          <span className="num text-[11.5px] text-[var(--ink-3)] shrink-0">
            {twinRatingLabel(twin)}
          </span>
        )}
      </span>
      <span className="pill truncate max-w-[150px]">{twinTraitLabel(twin)}</span>
      {active ? (
        <Check className="w-4 h-4 text-[var(--on-device)]" />
      ) : (
        <span />
      )}
    </button>
  );
}

function SourceGameRow({
  game,
  selected,
  username,
  onToggle,
}: {
  game: OpponentGameChoice;
  selected: boolean;
  username: string;
  onToggle: () => void;
}) {
  const targetName = username.toLocaleLowerCase();
  const playedAs =
    game.white.toLocaleLowerCase() === targetName
      ? "White"
      : game.black.toLocaleLowerCase() === targetName
        ? "Black"
        : "Opponent";

  return (
    <div className="px-3 py-2.5 space-y-1.5">
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          aria-label={`Select ${gameDateLabel(game.playedAt)} game ${game.white} against ${game.black}`}
          className="mt-0.5 accent-[var(--on-device)]"
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] text-[var(--ink)]">
            <span className="font-medium">{game.white} vs {game.black}</span>
            <span className="text-[var(--ink-3)]">{gameDateLabel(game.playedAt)}</span>
            <span className="text-[var(--ink-3)]">{playedAs}</span>
            <span className="text-[var(--ink-3)]">{gameOutcomeLabel(game.result)}</span>
          </span>
          <span className="block text-[11.5px] text-[var(--ink-2)]">
            {game.opening ?? game.eco ?? `${game.moveCount} moves`}
          </span>
        </span>
      </label>
      {game.previewMoves && (
        <details className="pl-[22px] text-[11.5px] text-[var(--ink-3)]">
          <summary className="cursor-pointer">Moves</summary>
          <p className="mt-1 leading-relaxed">{game.previewMoves}</p>
        </details>
      )}
    </div>
  );
}

export function OpponentPickerModal({
  open,
  onClose,
  activeTwinId,
  savedTwins,
  onSelectTwin,
  importState,
  onClonePlayer,
  onCreateTwinFromGames,
  onClonePgn,
  onCancelImport,
}: OpponentPickerModalProps) {
  const [tab, setTab] = useState<PickerTab>("agents");
  const [platform, setPlatform] = useState<ClonePlatform>("lichess");
  const [username, setUsername] = useState("");
  const [gameLimit, setGameLimit] = useState(String(GAME_LIMITS[0]));
  const [pgnText, setPgnText] = useState("");
  const [playerName, setPlayerName] = useState("");
  const [selectedGameIds, setSelectedGameIds] = useState<string[]>([]);
  const [gameFilter, setGameFilter] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  // Whose games become the twin: the players named in the PGN headers.
  const pgnPlayers = useMemo(() => listPgnPlayers(pgnText), [pgnText]);
  const chosenPlayer = pgnPlayers.some((p) => p.name === playerName)
    ? playerName
    : (pgnPlayers[0]?.name ?? playerName);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectionRequestId =
    importState.status === "selecting_games" ? importState.requestId : null;
  const visibleGames = useMemo(
    () =>
      importState.status === "selecting_games"
        ? filterOpponentGameChoices(importState.games, gameFilter)
        : [],
    [importState, gameFilter],
  );

  useEffect(() => {
    if (selectionRequestId !== null && importState.status === "selecting_games") {
      setSelectedGameIds(importState.games.map((game) => game.id));
      setGameFilter("");
    }
  }, [selectionRequestId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Keep the Clone tab visible while a clone is running or has a result.
  useEffect(() => {
    if (open && importState.status !== "idle") setTab("clone");
  }, [open, importState.status]);

  if (!open) return null;

  const busy = isBusy(importState);
  const progress = progressCopy(importState);
  const selectingGames = importState.status === "selecting_games";
  const allVisibleGamesSelected =
    visibleGames.length > 0 &&
    visibleGames.every((game) => selectedGameIds.includes(game.id));
  const builtInIds = new Set(
    [...PRESET_AGENTS, ...CURATED_OFFLINE_TWINS].map((t) => t.id),
  );
  const saved = savedTwins.filter((t) => !builtInIds.has(t.id));

  const selectAndClose = (twin: OpponentTwinProfile) => {
    onSelectTwin(twin);
    onClose();
  };

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setPgnText(text);
      setFileError(null);
    } catch {
      setFileError("Could not read file");
    }
  };

  const submitClone = () => {
    if (busy) return;
    if (platform === "pgn") {
      if (!pgnText.trim()) return;
      onClonePgn(pgnText, chosenPlayer);
    } else {
      if (!username.trim()) return;
      onClonePlayer(platform, username, Number(gameLimit));
    }
  };

  const canSubmit =
    !busy && (platform === "pgn" ? pgnText.trim().length > 0 : username.trim().length > 0);

  const inputClass =
    "h-9 w-full rounded-[8px] border border-[var(--hairline-2)] bg-[var(--surface-2)] px-3 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:outline-none focus:border-[rgba(242,243,245,0.35)] disabled:opacity-50";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[4px] p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="opponent-picker-title"
        data-import-state={importState.status}
        className="fade-up w-full max-w-[560px] max-h-[calc(100dvh-32px)] flex flex-col rounded-[10px] bg-[var(--surface-1)] border border-[var(--hairline-2)] shadow-[var(--shadow-pop)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-[52px] shrink-0 pl-5 pr-3.5 flex items-center justify-between gap-3 border-b border-[var(--hairline)]">
          <h3
            id="opponent-picker-title"
            className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink)]"
          >
            Opponent
          </h3>
          <div className="flex items-center gap-2">
            <Segmented
              label="Opponent source"
              value={tab}
              onChange={setTab}
              options={[
                { id: "agents", label: "Agents" },
                { id: "clone", label: "Clone Player" },
              ]}
            />
            <button
              type="button"
              onClick={onClose}
              className="icon-btn"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 overflow-y-auto">
          {tab === "agents" ? (
            <div className="space-y-4">
              <div className="space-y-1">
                <div className="label px-1 pb-1">AI Agents</div>
                {PRESET_AGENTS.map((twin) => (
                  <TwinRow
                    key={twin.id}
                    twin={twin}
                    active={twin.id === activeTwinId}
                    onSelect={() => selectAndClose(twin)}
                  />
                ))}
              </div>
              <div className="space-y-1">
                <div className="label px-1 pb-1">Offline Twins</div>
                {CURATED_OFFLINE_TWINS.map((twin) => (
                  <TwinRow
                    key={twin.id}
                    twin={twin}
                    active={twin.id === activeTwinId}
                    onSelect={() => selectAndClose(twin)}
                  />
                ))}
              </div>
              {saved.length > 0 && (
                <div className="space-y-1">
                  <div className="label px-1 pb-1">Saved Twins</div>
                  {saved.map((twin) => (
                    <TwinRow
                      key={twin.id}
                      twin={twin}
                      active={twin.id === activeTwinId}
                      onSelect={() => selectAndClose(twin)}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3.5">
              <Segmented
                label="Platform"
                value={platform}
                disabled={busy}
                onChange={(id) => {
                  setPlatform(id);
                  if (importState.status !== "idle") {
                    onCancelImport();
                  }
                }}
                options={PLATFORMS}
              />

              {platform === "pgn" ? (
                <div className="space-y-2.5">
                  <textarea
                    value={pgnText}
                    onChange={(e) => setPgnText(e.target.value)}
                    disabled={busy}
                    rows={7}
                    spellCheck={false}
                    placeholder="Paste games"
                    aria-label="Games in PGN format"
                    className="num block w-full resize-y rounded-[8px] border border-[var(--hairline-2)] bg-[var(--surface-2)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:outline-none focus:border-[rgba(242,243,245,0.35)] disabled:opacity-50"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pgn,text/plain"
                      className="hidden"
                      onChange={(e) => void handleFile(e)}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                      className="h-9 px-3 shrink-0 inline-flex items-center gap-1.5 rounded-[8px] text-[12.5px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] disabled:opacity-50 transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload .pgn</span>
                    </button>
                    {!pgnText.trim() && (
                      <button
                        type="button"
                        disabled={busy}
                        className="shrink-0 text-[12.5px] underline text-[var(--ink-2)] hover:text-[var(--ink)]"
                        onClick={() => {
                          setFileError(null);
                          setPgnText(exampleGame);
                          setPlayerName("Blair Example");
                        }}
                      >
                        Use example game
                      </button>
                    )}
                    {pgnPlayers.length > 0 ? (
                      <select
                        value={chosenPlayer}
                        onChange={(e) => setPlayerName(e.target.value)}
                        disabled={busy}
                        aria-label="Player to clone"
                        className={inputClass}
                      >
                        {pgnPlayers.map((p) => (
                          <option key={p.name} value={p.name}>
                            Clone {p.name} · {p.games} {p.games === 1 ? "game" : "games"}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={playerName}
                        onChange={(e) => setPlayerName(e.target.value)}
                        disabled={busy}
                        placeholder="Player name (optional)"
                        aria-label="Player name"
                        className={inputClass}
                      />
                    )}
                  </div>
                  {fileError && (
                    <div className="text-[12px] text-[var(--blunder)]">
                      {fileError}
                    </div>
                  )}
                </div>
              ) : (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitClone();
                  }}
                >
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={busy}
                    placeholder={
                      platform === "lichess"
                        ? "Lichess username"
                        : "Chess.com username"
                    }
                    aria-label="Username"
                    autoComplete="off"
                    spellCheck={false}
                    className={`${inputClass} min-w-0 flex-1`}
                  />
                  <select
                    value={gameLimit}
                    onChange={(event) => setGameLimit(event.target.value)}
                    disabled={busy}
                    aria-label="Number of recent games"
                    className={`${inputClass} w-[124px] shrink-0 px-2`}
                  >
                    {GAME_LIMITS.map((limit) => (
                      <option key={limit} value={limit}>
                        {countFormat.format(limit)} games
                      </option>
                    ))}
                  </select>
                </form>
              )}

              {selectingGames && (
                <section aria-labelledby="source-games-title" className="space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <h4 id="source-games-title" className="label">
                      Select games
                    </h4>
                    <div className="flex items-center gap-3">
                      <span className="num text-[11.5px] text-[var(--ink-3)]">
                        {selectedGameIds.length} / {importState.games.length}
                      </span>
                      <button
                        type="button"
                        className="text-[12px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)]"
                        onClick={() => {
                          const visibleIds = new Set(visibleGames.map((game) => game.id));
                          setSelectedGameIds((selected) =>
                            allVisibleGamesSelected
                              ? selected.filter((id) => !visibleIds.has(id))
                              : [...new Set([...selected, ...visibleIds])],
                          );
                        }}
                      >
                        {allVisibleGamesSelected
                          ? gameFilter.trim()
                            ? "Clear visible"
                            : "Clear all"
                          : gameFilter.trim()
                            ? "Select visible"
                            : "Select all"}
                      </button>
                    </div>
                  </div>
                  <input
                    value={gameFilter}
                    onChange={(event) => setGameFilter(event.target.value)}
                    aria-label="Filter games by player, date, opening, or moves"
                    placeholder="Filter games"
                    className={inputClass}
                  />
                  {importState.warnings.map((warning) => (
                    <p key={warning} className="text-[12px] text-[var(--ink-2)]">
                      {warning}
                    </p>
                  ))}
                  <div
                    role="group"
                    aria-labelledby="source-games-title"
                    className="max-h-[300px] overflow-y-auto rounded-[8px] border border-[var(--hairline)] divide-y divide-[var(--hairline)]"
                  >
                    {visibleGames.length === 0 ? (
                      <div className="px-3 py-3 text-[12px] text-[var(--ink-3)]">
                        No matching games
                      </div>
                    ) : visibleGames.map((game) => (
                      <SourceGameRow
                        key={game.id}
                        game={game}
                        selected={selectedGameIds.includes(game.id)}
                        username={importState.username}
                        onToggle={() =>
                          setSelectedGameIds((ids) =>
                            ids.includes(game.id)
                              ? ids.filter((id) => id !== game.id)
                              : [...ids, game.id],
                          )
                        }
                      />
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={onCancelImport}
                      className="h-9 px-3 rounded-[8px] text-[12.5px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={selectedGameIds.length === 0}
                      onClick={() => onCreateTwinFromGames(selectedGameIds)}
                      className="h-9 px-4 rounded-[8px] text-[13px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white disabled:opacity-40 transition-colors"
                    >
                      Create Twin
                    </button>
                  </div>
                </section>
              )}

              {progress ? (
                <div className="space-y-2" aria-live="polite">
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 text-[12.5px] text-[var(--ink-2)]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="num">{progress.label}</span>
                    </span>
                    <button
                      type="button"
                      onClick={onCancelImport}
                      className="h-7 px-2.5 rounded-[6px] text-[12px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="h-1 rounded-full bg-[var(--surface-3)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--ink)] transition-all duration-300"
                      style={{ width: `${progress.pct}%` }}
                    />
                  </div>
                </div>
              ) : importState.status === "error" ? (
                <div
                  role="alert"
                  className="p-3 rounded-[8px] bg-[var(--blunder-bg)] border border-[var(--blunder-line)] space-y-2.5"
                >
                  <div className="text-[13px] text-[var(--ink)]">
                    {importState.message}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {importState.canFallbackToPgn &&
                      importState.source !== "pgn" && (
                        <button
                          type="button"
                          onClick={() => {
                            onCancelImport();
                            setPlatform("pgn");
                          }}
                          className="h-8 px-3 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
                        >
                          Switch to Paste PGN
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={submitClone}
                      className="h-8 px-3 rounded-[7px] text-[12.5px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
                    >
                      Try again
                    </button>
                  </div>
                </div>
              ) : importState.status === "ready" ? (
                <div className="p-3 rounded-[8px] bg-[var(--on-device-bg)] border border-[var(--on-device-line)] flex items-center justify-between gap-3">
                  <div className="min-w-0 flex items-center gap-2">
                    <Check className="w-4 h-4 text-[var(--on-device)] shrink-0" />
                    <span className="text-[13.5px] font-medium text-[var(--ink)] truncate">
                      {twinDisplayName(importState.twin)}
                    </span>
                    <span className="num text-[11.5px] text-[var(--ink-3)] shrink-0">
                      {[
                        twinRatingLabel(importState.twin),
                        `${countFormat.format(importState.twin.gameCount)} games`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    className="h-8 px-3.5 shrink-0 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
                  >
                    Play
                  </button>
                </div>
              ) : null}

              {!busy && importState.status !== "ready" && !selectingGames && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={submitClone}
                    className="h-9 px-4 rounded-[8px] text-[13px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white disabled:opacity-40 transition-colors"
                  >
                    Clone Player
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
