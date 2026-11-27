import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { Chess } from "chess.js";

const SAMPLE_PGN_PATH = "../../examples/opponent-twin-endgame.pgn";

async function enterPlay(page: Page) {
  await page.goto("/");
  await page.getByRole("navigation", { name: "Primary" }).waitFor();
  await page.getByRole("radio", { name: "Play Agent" }).click();
}

async function auditR9(page: Page) {
  await page.addInitScript(() => {
    const audit = {
      requests: [] as unknown[],
      results: [] as unknown[],
      stockfishWorkerUrls: [] as string[],
      stockfishCommands: [] as string[],
      stockfishLines: [] as string[],
    };
    Object.defineProperty(window, "__r9Audit", { value: audit });
    const NativeWorker = window.Worker;
    const originalPostMessage = NativeWorker.prototype.postMessage;
    NativeWorker.prototype.postMessage = function (message, transfer) {
      if (
        message &&
        typeof message === "object" &&
        "type" in message &&
        message.type === "search"
      ) {
        audit.requests.push(structuredClone(message));
      }
      if (typeof message === "string") audit.stockfishCommands.push(message);
      Reflect.apply(originalPostMessage, this, [message, transfer]);
    };
    window.Worker = new Proxy(NativeWorker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        const workerUrl = args[0] instanceof URL ? args[0].href : String(args[0]);
        if (workerUrl.includes("/stockfish/")) audit.stockfishWorkerUrls.push(workerUrl);
        worker.addEventListener("message", ({ data }) => {
          if (data?.type === "result") audit.results.push(structuredClone(data));
          if (typeof data === "string") audit.stockfishLines.push(data);
        });
        return worker;
      },
    });
  });
}

async function readR9Audit(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as {
        __r9Audit: {
          requests: unknown[];
          results: unknown[];
          stockfishWorkerUrls: string[];
          stockfishCommands: string[];
          stockfishLines: string[];
        };
      }).__r9Audit,
  );
}

async function blockExternalRequests(
  context: BrowserContext,
  applicationOrigin: string,
) {
  const blocked: string[] = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === applicationOrigin) {
      await route.continue();
    } else {
      blocked.push(`${url.hostname}${url.pathname}`);
      await route.abort("blockedbyclient");
    }
  });
  return blocked;
}

function expectNoGenerativeAiRequests(blocked: readonly string[]) {
  expect(
    blocked.filter((url) =>
      /(?:generativelanguage|firebasevertexai|aiplatform)\.googleapis\.com/i.test(url),
    ),
    "Firebase AI endpoints remained blocked and unused",
  ).toEqual([]);
}

function proofFor(
  audit: Awaited<ReturnType<typeof readR9Audit>>,
  profile: "A" | "B",
  moveSan: string,
  fromResultIndex = 0,
) {
  const proofs = audit.results.slice(fromResultIndex).flatMap((result) => {
    const lines = (result as { lines?: string[] }).lines ?? [];
    return lines
      .filter((line) => line.startsWith("info string proof "))
      .map((line) => JSON.parse(line.slice("info string proof ".length)));
  });
  const proof = proofs.find((item) => item.active === profile);
  expect(proof, `R9 returned an exact endgame proof for profile ${profile}`).toBeDefined();
  const picked = proof.choices.find(
    (choice: { move: string }) => choice.move === proof.profiles[profile],
  );
  expect(picked?.san).toBe(moveSan);
  expect(picked.plies + 1).toBe(proof.plies);
  expect(Math.ceil(proof.plies / 2)).toBe(5);
  return proof;
}

async function expectVisibleMateProof(page: Page) {
  const proofLabel = page.getByRole("button", {
    name: "White mates in 5",
    exact: true,
  });
  await expect(proofLabel).toBeVisible();
  await expect(proofLabel).toHaveAccessibleDescription(
    /position before .* is 9 plies \(half-moves\)/,
  );
}

function expectIndependentStockfishSearch(
  audit: Awaited<ReturnType<typeof readR9Audit>>,
) {
  expect(
    audit.stockfishWorkerUrls.some((url) =>
      url.includes("stockfish-19-lite-single.js"),
    ),
  ).toBe(true);
  expect(audit.stockfishCommands).toContain("uci");
  expect(audit.stockfishLines).toContain("uciok");
  expect(audit.stockfishLines).toContain("readyok");
  expect(audit.stockfishCommands.some((command) => command.startsWith("go "))).toBe(
    true,
  );
  expect(audit.stockfishLines.some((line) => line.startsWith("bestmove "))).toBe(
    true,
  );
}

async function importTwin(page: Page, selectedPlayer = "Blair Example") {
  await page.getByRole("button", { name: "Change / Clone" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Clone Player" }).click();
  await dialog.getByRole("radio", { name: "Paste PGN" }).click();
  await dialog.locator('input[type="file"]').setInputFiles(SAMPLE_PGN_PATH);
  const player = dialog.getByLabel("Player to clone");
  await expect(player).toContainText(`${selectedPlayer} · 1 game`);
  await player.selectOption(selectedPlayer);
  await dialog.getByRole("button", { name: "Clone Player" }).click();
  await expect(dialog).toHaveAttribute("data-import-state", "ready");
  await dialog.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByText(selectedPlayer, { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "White to move" })).toBeVisible();
}

async function readSavedR9Style(page: Page, playerName: string) {
  return page.evaluate((name) => {
    const opponentsKey = Object.keys(localStorage).find(
      (key) => key.startsWith("grounded_chess_v1:") && key.endsWith(":opponents"),
    );
    const raw = opponentsKey ? localStorage.getItem(opponentsKey) : null;
    if (!raw) return null;
    const records = JSON.parse(raw) as Record<
      string,
      { name?: string; r9Style?: { weights: number[]; moves: number } }
    >;
    return Object.values(records).find((record) => record.name === name)?.r9Style ?? null;
  }, playerName);
}

async function playMove(page: Page, from: string, to: string) {
  await page.locator(`[data-square="${from}"]`).click();
  await page.locator(`[data-square="${to}"]`).click();
}

async function moveList(page: Page): Promise<Locator> {
  return page.getByLabel("Moves");
}

async function assertR9AndStockfishLoaded(
  page: Page,
  assetResponses: Map<string, { status: number; fromServiceWorker: boolean }>,
  requireServiceWorker = false,
) {
  await expect.poll(() => assetResponses.get("/r9/lem-chess-lite.wasm")?.status).toBe(200);
  await expect.poll(() => assetResponses.get("/r9/tablice.bin")?.status).toBe(200);
  await expect
    .poll(() => assetResponses.get("/stockfish/stockfish-19-lite-single.wasm")?.status)
    .toBe(200);
  if (requireServiceWorker) {
    await expect
      .poll(() => assetResponses.get("/r9/lem-chess-lite.wasm")?.fromServiceWorker)
      .toBe(true);
    await expect
      .poll(() => assetResponses.get("/r9/tablice.bin")?.fromServiceWorker)
      .toBe(true);
    await expect
      .poll(() => assetResponses.get("/stockfish/stockfish-19-lite-single.wasm")?.fromServiceWorker)
      .toBe(true);
  }
  await expect(page.locator('[data-square]')).toHaveCount(64);
}

test.describe("R9 on the Opponent Twin board", () => {
  test("Twin plays its imported reply, R9 answers outside its book, and the endgame showcase keeps optimal distance", async ({
    page,
    context,
    baseURL,
  }) => {
    const applicationOrigin = new URL(baseURL ?? "http://localhost:4181").origin;
    const assetResponses = new Map<
      string,
      { status: number; fromServiceWorker: boolean }
    >();
    await auditR9(page);
    const blockedExternal = await blockExternalRequests(context, applicationOrigin);

    context.on("response", (response) => {
      const url = new URL(response.url());
      if (url.origin === applicationOrigin) {
        assetResponses.set(url.pathname, {
          status: response.status(),
          fromServiceWorker: response.fromServiceWorker(),
        });
      }
    });
    await enterPlay(page);
    const level = page.getByLabel("R9 level");
    await expect(level.locator("option")).toHaveText([
      "Beginner",
      "Casual",
      "Club",
      "Strong",
    ]);
    await expect(level).toHaveValue("club");
    await importTwin(page);
    await expect(level).toHaveValue("strong");

    await playMove(page, "e2", "e4");
    const moves = await moveList(page);
    await expect
      .poll(() => moves.innerText())
      .toMatch(/1\s+e4\s+e5/);
    const bookDecision = page.locator('[data-decision-source="opening_book"]');
    await expect(bookDecision).toBeVisible();
    const independentBookScore = bookDecision.getByRole("button", {
      name: /^Stockfish ·/,
    });
    await expect(independentBookScore).toBeVisible({ timeout: 60_000 });
    await expect(independentBookScore).toHaveAccessibleDescription(
      /Independent Stockfish evaluation after e5/,
    );
    const coachCard = page.locator("section[data-feedback-state]");
    await expect(coachCard).toHaveAttribute("data-feedback-state", "graded", {
      timeout: 60_000,
    });
    expectIndependentStockfishSearch(await readR9Audit(page));

    await playMove(page, "a2", "a3");
    await expect
      .poll(() => moves.innerText())
      .toMatch(/1\s+e4\s+e5\s+2\s+a3\s+\S+/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    await expect(page.getByRole("img", { name: "White to move" })).toBeVisible();
    const openingAudit = await readR9Audit(page);
    const personalRequest = openingAudit.requests
      .map((item) => item as {
        request: {
          id: number;
          timeMs: number;
          moves: string[];
          mode: string;
          weights?: number[];
        };
      })
      .find(({ request }) =>
        request.timeMs === 100 &&
        request.mode === "Personal" &&
        request.moves.slice(0, 2).join(" ") === "e2e4 e7e5",
      );
    expect(personalRequest, "the imported Twin's off-book turn used R9 Personal mode at 100 ms").toBeDefined();
    const blairStyle = await readSavedR9Style(page, "Blair Example");
    expect(blairStyle?.moves).toBe(13);
    expect(personalRequest?.request.weights).toEqual(blairStyle?.weights);
    expect(personalRequest?.request.weights).toHaveLength(10);
    const personalResult = openingAudit.results.find(
      (item) => (item as { id?: number }).id === personalRequest?.request.id,
    ) as { elapsedMs: number; lines: string[] } | undefined;
    expect(personalResult, "the matching R9 worker request returned a result").toBeDefined();
    const bestMoveLine = personalResult?.lines.find((line) => line.startsWith("bestmove "));
    const bestMoveUci = bestMoveLine?.split(/\s+/)[1];
    expect(bestMoveUci).toMatch(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
    expect(personalResult?.elapsedMs).toBeGreaterThan(0);
    const actualOffBookSan = (await moves.innerText()).match(/2\s+a3\s+(\S+)/)?.[1];
    expect(actualOffBookSan, "the move list exposes the actual R9 reply").toBeTruthy();
    const replay = new Chess();
    replay.move("e4");
    replay.move("e5");
    replay.move("a3");
    const workerMove = replay.move({
      from: bestMoveUci!.slice(0, 2),
      to: bestMoveUci!.slice(2, 4),
      ...(bestMoveUci!.length === 5 ? { promotion: bestMoveUci!.slice(4) } : {}),
    });
    expect(workerMove?.san).toBe(actualOffBookSan);
    console.info(
      `R9 opening acceptance: Twin book e5; off-book R9 chose ${actualOffBookSan} (${bestMoveUci}), 100 ms request, ${personalResult?.elapsedMs.toFixed(1)} ms worker time.`,
    );
    const stockfishAfterR9Move = page
      .locator('[data-decision-source="r9"]')
      .getByRole("button", { name: /^Stockfish ·/ });
    await expect(stockfishAfterR9Move).toBeVisible({ timeout: 60_000 });
    const escapedMoveSan = actualOffBookSan!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await expect(stockfishAfterR9Move).toHaveAccessibleDescription(
      new RegExp(`Independent Stockfish evaluation after ${escapedMoveSan}:?`),
    );
    await assertR9AndStockfishLoaded(page, assetResponses);

    const endgame = page.getByRole("button", { name: "R9 Endgame" });
    await expect(endgame).toBeVisible();
    const beforeProfileA = (await readR9Audit(page)).results.length;
    await endgame.click();

    const profileA = page.getByRole("radio", { name: "Profile A", exact: true });
    const profileB = page.getByRole("radio", { name: "Profile B", exact: true });
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Qf6\+/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    let currentAudit = await readR9Audit(page);
    expect(
      currentAudit.results.length,
      "profile A produced a result after entering the showcase position",
    ).toBeGreaterThan(beforeProfileA);
    const proofA = proofFor(currentAudit, "A", "Qf6+", beforeProfileA);
    await expectVisibleMateProof(page);

    await page.getByRole("radio", { name: "Free Board" }).click();
    const main = page.locator("main");
    const stockfishCard = main
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Best Moves", exact: true }) });
    await expect(stockfishCard.getByTitle(/^Play /).first()).toBeVisible({ timeout: 60_000 });
    await expect(stockfishCard.getByText(/^Depth \d+$/)).toBeVisible({ timeout: 60_000 });
    await page.getByRole("radio", { name: "Play Agent" }).click();
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Qf6\+/);
    await expect(profileA).toHaveAttribute(
      "aria-checked",
      "true",
    );

    const beforeProfileB = (await readR9Audit(page)).results.length;
    await profileB.click();
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Qe4/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    currentAudit = await readR9Audit(page);
    expect(currentAudit.results.length).toBeGreaterThan(beforeProfileB);
    const proofB = proofFor(currentAudit, "B", "Qe4", beforeProfileB);
    await expectVisibleMateProof(page);
    expect(proofA.plies).toBe(proofB.plies);
    console.info(
      `R9 endgame acceptance: profile A Qf6+ and profile B Qe4 each prove mate in five at ${proofA.plies} plies.`,
    );

    await profileA.click();
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Qf6\+/);
    await playMove(page, "f2", "g3");
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Kg3/);
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Ke3/);

    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    expectNoGenerativeAiRequests(blockedExternal);
  });

  test("fits Ava's White moves and restores her Personal R9 weights after reload", async ({
    page,
    context,
    baseURL,
  }) => {
    const applicationOrigin = new URL(baseURL ?? "http://localhost:4181").origin;
    const blockedExternal = await blockExternalRequests(context, applicationOrigin);
    await auditR9(page);
    await enterPlay(page);
    await importTwin(page, "Ava Example");

    await page.getByRole("radio", { name: "Black", exact: true }).click();
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/1\s+e4/);
    await expect(page.locator('[data-decision-source="opening_book"]')).toBeVisible();
    await playMove(page, "c7", "c5");
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/1\s+e4\s+c5\s+2\s+\S+/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();

    const initialAudit = await readR9Audit(page);
    const firstRequest = initialAudit.requests
      .map((item) => item as {
        request: {
          timeMs: number;
          moves: string[];
          mode: string;
          weights?: number[];
        };
      })
      .find(({ request }) =>
        request.timeMs === 100 &&
        request.mode === "Personal" &&
        request.moves.slice(0, 2).join(" ") === "e2e4 c7c5",
      );
    expect(firstRequest, "Ava's off-book turn used her Personal fit at 100 ms").toBeDefined();
    const avaStyle = await readSavedR9Style(page, "Ava Example");
    expect(avaStyle?.moves).toBe(14);
    expect(firstRequest?.request.weights).toEqual(avaStyle?.weights);
    expect(firstRequest?.request.weights).toHaveLength(10);

    await page.reload();
    await page.getByRole("navigation", { name: "Primary" }).waitFor();
    await page.getByRole("radio", { name: "Play Agent" }).click();
    await expect(page.getByText("Ava Example", { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await page.getByRole("radio", { name: "Black", exact: true }).click();
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/1\s+e4/);
    await playMove(page, "c7", "c5");
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/1\s+e4\s+c5\s+2\s+\S+/);
    const reloadedAudit = await readR9Audit(page);
    const reloadedRequest = reloadedAudit.requests
      .map((item) => item as {
        request: { timeMs: number; moves: string[]; mode: string; weights?: number[] };
      })
      .find(({ request }) =>
        request.timeMs === 100 &&
        request.mode === "Personal" &&
        request.moves.slice(0, 2).join(" ") === "e2e4 c7c5",
      );
    expect(reloadedRequest, "the saved Ava Twin is active after reload").toBeDefined();
    expect(reloadedRequest?.request.weights).toEqual(firstRequest?.request.weights);
    expect((await readSavedR9Style(page, "Ava Example"))?.moves).toBe(14);
    expectNoGenerativeAiRequests(blockedExternal);
    console.info(
      "Ava style acceptance: 14 White endgame moves fitted and 10 Personal weights reused after reload.",
    );
  });

  test("loads both local engines from the offline PWA cache after a reload", async ({
    page,
    context,
    baseURL,
  }) => {
    const applicationOrigin = new URL(baseURL ?? "http://localhost:4181").origin;
    const assetResponses = new Map<
      string,
      { status: number; fromServiceWorker: boolean }
    >();
    const blockedExternal = await blockExternalRequests(context, applicationOrigin);
    await auditR9(page);
    context.on("response", (response) => {
      const url = new URL(response.url());
      if (url.origin === applicationOrigin) {
        assetResponses.set(url.pathname, {
          status: response.status(),
          fromServiceWorker: response.fromServiceWorker(),
        });
      }
    });

    await enterPlay(page);
    await expect(page.getByText("Ready to work offline.")).toBeVisible({
      timeout: 60_000,
    });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);

    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(page.getByLabel("Offline", { exact: true })).toBeVisible();
    await importTwin(page);
    await playMove(page, "e2", "e4");
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/1\s+e4\s+e5/);
    await playMove(page, "a2", "a3");
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/1\s+e4\s+e5\s+2\s+a3\s+\S+/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    const offlineAudit = await readR9Audit(page);
    const offlineR9Request = offlineAudit.requests
      .map((item) => item as { request: { timeMs: number; moves: string[] } })
      .find(({ request }) =>
        request.timeMs === 100 && request.moves.slice(0, 2).join(" ") === "e2e4 e7e5",
      );
    expect(offlineR9Request, "offline play sent a 100 ms request to the R9 worker").toBeDefined();
    expect(
      offlineAudit.results.some((item) =>
        ((item as { lines?: string[] }).lines ?? []).some((line) => line.startsWith("bestmove ")),
      ),
      "the offline R9 worker returned a move",
    ).toBe(true);
    await assertR9AndStockfishLoaded(page, assetResponses, true);
    expectNoGenerativeAiRequests(blockedExternal);
  });

  test("R9 still moves when Stockfish assets are unavailable", async ({
    page,
    context,
    baseURL,
  }) => {
    const applicationOrigin = new URL(baseURL ?? "http://localhost:4181").origin;
    const blockedExternal = await blockExternalRequests(context, applicationOrigin);
    const unavailableStockfishAssets: string[] = [];
    await context.route("**/stockfish/**", async (route) => {
      unavailableStockfishAssets.push(new URL(route.request().url()).pathname);
      await route.abort("failed");
    });
    await auditR9(page);
    await enterPlay(page);
    await expect(page.locator('[data-play-state="awaiting_human_move"]')).toBeVisible();
    await expect(page.getByRole("img", { name: "White to move" })).toBeVisible();

    await page.getByRole("button", { name: "R9 Endgame" }).click();
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/Qf6\+/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    const unavailableStockfish = page
      .locator('[data-decision-source="r9"]')
      .getByRole("button", { name: "Stockfish unavailable", exact: true });
    await expect(unavailableStockfish).toBeVisible({ timeout: 30_000 });
    await expect(unavailableStockfish).toHaveAccessibleDescription(
      /Independent Stockfish analysis is unavailable for the position after Qf6\+\. R9 still chose the move locally\./,
    );
    expect(unavailableStockfishAssets.some((path) => path.endsWith(".wasm"))).toBe(true);
    expectNoGenerativeAiRequests(blockedExternal);
    await playMove(page, "f2", "g3");
    await expect(page.getByText("Stockfish analysis unavailable", { exact: true })).toBeVisible();
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/Ke3/);
    const audit = await readR9Audit(page);
    expect(
      audit.results.some((item) =>
        ((item as { lines?: string[] }).lines ?? []).some((line) => line.includes("proof")),
      ),
      "R9 returned its exact endgame proof with Stockfish assets blocked",
    ).toBe(true);
  });
});
