import { useCallback, useEffect, useRef, useState } from "react";
import { FullBookStorageError } from "@grounded-chess/hybrid-ai";
import {
  DEFAULT_IMPORT_GAMES,
  fetchChessComOpponentGames,
  parseMultiPgn,
  synthesizeOpponentTwin,
  toOpponentImportErrorState,
  type ImportedOpponentResult,
  type OpponentImportState,
  type OpponentTwinProfile,
} from "@grounded-chess/chess-core";
import { fitImportedPlayer } from "../policy/fit";
import { buildOpponentGameChoices, selectGamesById } from "./gameSelection";
import { fetchLichessOpponentGamesViaService } from "./lichessImportService";

export type ClonePlatform = "lichess" | "chesscom" | "pgn";


function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "opponent"
  );
}

function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Explicit `OpponentImportState` machine for cloning a player into an Opponent Twin.
 * Every run owns a monotonic `requestId` + `AbortController`; cancel / reset / a newer
 * run aborts in-flight fetches and stale completions can never mutate state.
 */
export function useOpponentImport(options: {
  saveTwin: (twin: OpponentTwinProfile) => Promise<unknown>;
  onTwinReady: (twin: OpponentTwinProfile) => void;
}) {
  const [importState, setImportState] = useState<OpponentImportState>({
    status: "idle",
  });
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const pendingSelectionRef = useRef<{
    requestId: number;
    platform: "lichess" | "chesscom";
    username: string;
    result: ImportedOpponentResult;
    gameIds: string[];
  } | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const begin = () => {
    abortRef.current?.abort();
    pendingSelectionRef.current = null;
    const controller = new AbortController();
    abortRef.current = controller;
    const requestId = ++requestSeqRef.current;
    const isCurrent = () =>
      requestSeqRef.current === requestId && !controller.signal.aborted;
    return { controller, requestId, isCurrent };
  };

  const finish = async (
    twin: OpponentTwinProfile,
    warnings: string[],
    isCurrent: () => boolean,
  ) => {
    try {
      await optionsRef.current.saveTwin(twin);
    } catch (err: unknown) {
      warnings = [
        ...warnings,
        err instanceof FullBookStorageError ? err.message : "Saved on this device only",
      ];
    }
    if (!isCurrent()) return;
    setImportState({ status: "ready", twin, warnings });
    optionsRef.current.onTwinReady(twin);
  };

  const finishWithPolicy = async (
    twin: OpponentTwinProfile, games: ImportedOpponentResult["games"], name: string,
    warnings: string[], signal: AbortSignal, isCurrent: () => boolean,
  ) => {
    try {
      const policy = await fitImportedPlayer(games, name, twin.style.targetElo, signal);
      if (policy) twin = { ...twin, movePolicy: policy };
    } catch {
      if (!isCurrent()) return;
      warnings = [...warnings, "Player-style model unavailable. This Twin can still play with its repertoire and R9."];
    }
    if (isCurrent()) await finish(twin, warnings, isCurrent);
  };

  const clonePlayer = useCallback(
    async (
      platform: "lichess" | "chesscom",
      rawUsername: string,
      requestedGameCount = 30,
    ) => {
      const username = rawUsername.trim();
      if (!username) return;
      const { controller, requestId, isCurrent } = begin();
      setImportState({
        status: "fetching_profile",
        platform,
        username,
        requestId,
      });

      try {
        const fetcher =
          platform === "lichess"
            ? fetchLichessOpponentGamesViaService
            : fetchChessComOpponentGames;
        const result = await fetcher(username, {
          signal: controller.signal,
          maxGames: Math.min(
            DEFAULT_IMPORT_GAMES,
            Math.max(1, Math.floor(requestedGameCount)),
          ),
          onProgress: (p) => {
            if (!isCurrent()) return;
            if (p.stage === "fetching_profile") {
              setImportState({
                status: "fetching_profile",
                platform,
                username,
                requestId,
              });
            } else if (p.stage === "waiting_for_rate_limit") {
              setImportState({
                status: "waiting_for_rate_limit",
                platform,
                username,
                requestId,
                secondsLeft: p.secondsLeft ?? 0,
                targetCount: p.targetCount,
              });
            } else {
              setImportState({
                status: "fetching_games",
                platform,
                username,
                requestId,
                fetchedCount: p.fetchedCount,
                targetCount: p.targetCount,
                archiveIndex: p.archiveIndex,
                archiveCount: p.archiveCount,
              });
            }
          },
        });
        if (!isCurrent()) return;
        const choices = buildOpponentGameChoices(result.games);
        pendingSelectionRef.current = {
          requestId,
          platform,
          username: result.username || username,
          result,
          gameIds: choices.map((game) => game.id),
        };
        setImportState({
          status: "selecting_games",
          platform,
          username: result.username || username,
          requestId,
          games: choices,
          warnings: result.warnings,
        });
      } catch (err: unknown) {
        if (!isCurrent()) return;
        const errorState = toOpponentImportErrorState(err, platform);
        if (errorState.code === "aborted") {
          setImportState({ status: "idle" });
          return;
        }
        setImportState(errorState);
      }
    },
    [],
  );

  const createTwinFromGames = useCallback(async (selectedIds: string[]) => {
    const pending = pendingSelectionRef.current;
    if (!pending || selectedIds.length === 0) return;

    const games = selectGamesById(
      pending.result.games,
      pending.gameIds,
      selectedIds,
    );
    if (games.length === 0) return;

    const { controller, requestId, isCurrent } = begin();
    pendingSelectionRef.current = null;
    setImportState({
      status: "synthesizing_twin",
      source: pending.platform,
      label: pending.username,
      requestId,
      gameCount: games.length,
    });
    await yieldToPaint();
    if (!isCurrent()) return;

    try {
      const twin = synthesizeOpponentTwin(games, pending.username, {
        id: pending.result.twin.id,
        name: pending.result.twin.name,
        handle: pending.result.twin.handle,
        source: pending.platform,
        fallbackElo: pending.result.fallbackElo,
      });
      await finishWithPolicy(twin, games, pending.username, pending.result.warnings, controller.signal, isCurrent);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      setImportState(toOpponentImportErrorState(err, pending.platform));
    }
  }, []);

  const clonePgn = useCallback(async (pgnText: string, playerName: string) => {
    const { controller, requestId, isCurrent } = begin();
    const label = playerName.trim() || "PGN games";
    setImportState({
      status: "synthesizing_twin",
      source: "pgn",
      label,
      requestId,
      gameCount: 0,
    });
    await yieldToPaint();
    if (!isCurrent()) return;

    try {
      const parsed = parseMultiPgn(pgnText, playerName.trim() || undefined);
      if (parsed.games.length === 0) {
        setImportState({
          status: "error",
          source: "pgn",
          code: parsed.skippedNonStandard > 0 ? "no_standard_games" : "invalid_pgn",
          message:
            parsed.skippedNonStandard > 0
              ? "Only standard chess games can be cloned."
              : "No readable games found.",
          canFallbackToPgn: false,
        });
        return;
      }
      const name =
        playerName.trim() || parsed.detectedPlayerName || "Opponent Twin";
      setImportState({
        status: "synthesizing_twin",
        source: "pgn",
        label: name,
        requestId,
        gameCount: parsed.games.length,
      });
      await yieldToPaint();
      if (!isCurrent()) return;
      const twin = synthesizeOpponentTwin(parsed.games, name, {
        id: `pgn-${slugify(name)}-${Date.now().toString(36)}`,
        name,
        handle: name,
        source: "pgn",
      });
      await finishWithPolicy(twin, parsed.games, name, parsed.warnings, controller.signal, isCurrent);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      const errorState = toOpponentImportErrorState(err, "pgn");
      setImportState({
        ...errorState,
        code: errorState.code === "network" ? "invalid_pgn" : errorState.code,
        canFallbackToPgn: false,
      });
    }
  }, []);

  /** Cancels any in-flight run and returns to `idle`. */
  const cancel = useCallback(() => {
    requestSeqRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    pendingSelectionRef.current = null;
    setImportState({ status: "idle" });
  }, []);

  return { importState, clonePlayer, createTwinFromGames, clonePgn, cancel };
}
