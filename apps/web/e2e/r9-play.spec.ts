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
  expectedMateIn = 5,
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
  expect(Math.ceil(proof.plies / 2)).toBe(expectedMateIn);
  return proof;
}

async function expectVisibleMateProof(page: Page, mateIn = 5, afterSan?: string) {
  const label = afterSan
    ? new RegExp(`^R9 · After ${afterSan} · ${mateIn} moves? left$`)
    : `R9 · Mate in ${mateIn} from the start`;
  const proofLabel = page.getByRole("button", { name: label, exact: true });
  await expect(proofLabel).toBeVisible();
  await expect(proofLabel).toHaveAccessibleDescription(
    new RegExp(`distance from the position before .* is ${2 * mateIn - 1} plies`),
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

async function playMoveByKeyboard(page: Page, from: string, to: string) {
  const source = page.locator(`[data-square="${from}"]`);
  const destination = page.locator(`[data-square="${to}"]`);
  await source.focus();
  await page.keyboard.press("Enter");
  for (let step = 0; step < 2; step += 1) await page.keyboard.press("ArrowUp");
  await expect(destination).toBeFocused();
  await page.keyboard.press("Enter");
}

async function readPlayedGameSnapshot(page: Page) {
  return page.locator("main").evaluate((main) => {
    const activeColor = [...main.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((radio) =>
        ["White", "Black"].includes(radio.innerText.trim()) &&
        radio.getAttribute("aria-checked") === "true",
      )?.innerText.trim();
    return {
      moves:
        (main.querySelector('[aria-label="Moves"]') as HTMLElement | null)?.innerText.trim() ?? "",
      activeColor,
      turn: main.querySelector("[data-play-state]")?.getAttribute("data-play-state"),
      squares: [...main.querySelectorAll<HTMLElement>("[data-square]")]
        .map((square) => [square.dataset.square, square.getAttribute("aria-label")])
        .sort(([left], [right]) => (left ?? "").localeCompare(right ?? "")),
    };
  });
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
  test("Colab policy selects an off-book middlegame reply for a PGN Twin", async ({ page }) => {
    await auditR9(page);
    await enterPlay(page);
    await importTwin(page);
    const book = page.locator('[data-decision-source="opening_book"]');
    const moves = await moveList(page);
    for (const [from, to, reply] of [
      ["e2", "e4", "e5"],
      ["g1", "f3", "Nc6"],
      ["f1", "b5", "a6"],
      ["b5", "c6", "bxc6"],
    ]) {
      await playMove(page, from, to);
      await expect(moves).toContainText(reply);
      await expect(book).toBeVisible();
    }
    await playMove(page, "d2", "d3");
    await expect(page.locator('[data-decision-source="r9"]')).toContainText("R9 · Player style");
    const { results, requests } = await readR9Audit(page);
    const decision = results.map(item => item as {
      policy?: { candidates: number; uci: string; styleExamples?: number };
    }).find(item => item.policy)?.policy;
    expect(decision?.candidates).toBeGreaterThan(1);
    expect(decision?.styleExamples).toBeGreaterThan(0);
    const position = new Chess();
    for (const move of ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Bxc6", "bxc6", "d3"]) position.move(move);
    await expect(moves).toContainText(position.move(decision!.uci).san);
    expect(requests.some(item => {
      const input = (item as {request?: {policy?: {vector: number[]; traits?: {examples: number; coefficients: string}}}}).request?.policy;
      return input?.vector.length === 64 && input.vector.every(Number.isFinite) &&
        input.traits?.examples === decision?.styleExamples && Boolean(input.traits?.coefficients);
    })).toBe(true);
  });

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

    const originalGame = await readPlayedGameSnapshot(page);
    expect(originalGame.activeColor).toBe("White");
    expect(originalGame.turn).toBe("awaiting_human_move");
    expect(originalGame.moves).toMatch(/1\s+e4\s+e5/);

    const compareStyles = page.getByRole("button", {
      name: "Compare R9 styles",
      exact: true,
    });
    await expect(compareStyles).toBeVisible();
    const beforeProfileA = (await readR9Audit(page)).results.length;
    await compareStyles.click();

    const profileA = page.getByRole("radio", { name: "Profile A", exact: true });
    const profileB = page.getByRole("radio", { name: "Profile B", exact: true });
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Qf6\+/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    let currentAudit = await readR9Audit(page);
    expect(
      currentAudit.results.length,
      "profile A produced a result after entering the style comparison",
    ).toBeGreaterThan(beforeProfileA);
    const proofA = proofFor(currentAudit, "A", "Qf6+", beforeProfileA);
    await expectVisibleMateProof(page);
    const initialStyleDecision = page.locator('[data-decision-source="r9"]');
    await expect(profileA).toHaveAttribute("aria-checked", "true");
    await expect(initialStyleDecision.getByRole("button", { name: /^Stockfish · after Qf6\+/ }))
      .toHaveAccessibleDescription(/Independent Stockfish evaluation after Qf6\+/);

    const beforeProfileB = (await readR9Audit(page)).results.length;
    await profileB.click();
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Qe4/);
    await expect(profileB).toHaveAttribute("aria-checked", "true");
    const profileBDecision = page.locator('[data-decision-source="r9"]');
    await expect(profileBDecision).toContainText("Profile B");
    await expect(profileBDecision.getByRole("button", { name: /^Stockfish · after Qe4/ }))
      .toHaveAccessibleDescription(/Independent Stockfish evaluation after Qe4/);
    currentAudit = await readR9Audit(page);
    expect(currentAudit.results.length).toBeGreaterThan(beforeProfileB);
    const proofB = proofFor(currentAudit, "B", "Qe4", beforeProfileB);
    await expectVisibleMateProof(page);
    expect(proofA.plies).toBe(proofB.plies);

    await profileA.click();
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Qf6\+/);
    await expect(profileA).toHaveAttribute("aria-checked", "true");
    const beforeDefense = (await readR9Audit(page)).results.length;
    await playMove(page, "f2", "g3");
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Kg3/);
    await expect
      .poll(() => moves.innerText())
      .toMatch(/Ke3/);

    const afterDefenseAudit = await readR9Audit(page);
    const defenseProof = proofFor(
      afterDefenseAudit,
      "A",
      "Ke3",
      beforeDefense,
      4,
    );
    expect(defenseProof.plies).toBeLessThan(proofA.plies);
    await expectVisibleMateProof(page, 4, "Kg3");
    const defendedDecision = page.locator('[data-decision-source="r9"]');
    await expect(defendedDecision.getByRole("button", { name: /^Stockfish · after Ke3/ }))
      .toHaveAccessibleDescription(/Independent Stockfish evaluation after Ke3/);

    await page.getByRole("button", { name: "Back to my game", exact: true }).click();
    await expect(moves).toHaveText(originalGame.moves, { useInnerText: true });
    expect(await readPlayedGameSnapshot(page)).toEqual(originalGame);
    const restoredBookDecision = page.locator('[data-decision-source="opening_book"]');
    await expect(restoredBookDecision).toBeVisible();
    await expect(restoredBookDecision.getByRole("button", { name: /^Stockfish · after e5/ }))
      .toHaveAccessibleDescription(/Independent Stockfish evaluation after e5/);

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

    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    console.info(
      `R9 endgame acceptance: profile A Qf6+ and profile B Qe4 each prove mate in five at ${proofA.plies} plies. Profile A answered the legal Kg3 defense with Ke3.`,
    );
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
    // Let the worker script start so the test always exercises the missing WASM.
    await context.route(/\/stockfish\/[^?#]+\.wasm(?:[?#].*)?$/, async (route) => {
      unavailableStockfishAssets.push(new URL(route.request().url()).pathname);
      await route.abort("failed");
    });
    await auditR9(page);
    await enterPlay(page);
    await expect(page.locator('[data-play-state="awaiting_human_move"]')).toBeVisible();
    await expect(page.getByRole("img", { name: "White to move" })).toBeVisible();

    await page.getByRole("button", { name: "Compare R9 styles", exact: true }).click();
    await expect
      .poll(() => moveList(page).then((moves) => moves.innerText()))
      .toMatch(/Qf6\+/);
    await expect(page.locator('[data-decision-source="r9"]')).toBeVisible();
    const unavailableStockfish = page
      .locator('[data-decision-source="r9"]')
      .getByRole("button", { name: /^Stockfish · unavailable after Qf6\+$/ });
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

  test("keyboard play and Coach remain accessible without horizontal overflow at desktop and mobile widths", async ({
    page,
    context,
    baseURL,
  }) => {
    const applicationOrigin = new URL(baseURL ?? "http://localhost:4181").origin;
    const blockedExternal = await blockExternalRequests(context, applicationOrigin);
    const viewports = [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ];

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await enterPlay(page);
      await importTwin(page);

      const liveCoach = page.getByRole("switch", { name: "Live Coach" });
      if ((await liveCoach.getAttribute("aria-checked")) === "true") {
        await liveCoach.click();
      }

      await playMoveByKeyboard(page, "e2", "e4");
      const moves = await moveList(page);
      await expect
        .poll(() => moves.innerText())
        .toMatch(/1\s+e4\s+e5/);
      await expect(page.locator('[data-decision-source="opening_book"]')).toBeVisible();

      const coachCard = page.locator("section[data-feedback-state]");
      await expect(coachCard).toHaveAttribute("data-feedback-state", "graded", {
        timeout: 60_000,
      });
      const coachHeading = coachCard.getByRole("heading", { name: "Coach", exact: true });
      if (viewport.width <= 390) {
        const colorGroup = page.getByRole("radiogroup", { name: "Play as" });
        for (const color of ["White", "Black"]) {
          const target = await colorGroup.getByRole("radio", { name: color }).boundingBox();
          expect(target?.width, `${color} target width at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
          expect(target?.height, `${color} target height at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
        }

        const coachJump = page.getByRole("button", { name: "Jump to Coach", exact: true });
        await expect(coachJump).toBeVisible();
        await coachJump.focus();
        await coachJump.press("Enter");
        await expect(coachHeading).toBeFocused();
        await expect
          .poll(() =>
            coachHeading.evaluate((heading) => {
              const bounds = heading.getBoundingClientRect();
              return bounds.top >= 0 && bounds.top < window.innerHeight;
            }),
          )
          .toBe(true);
      } else {
        await coachHeading.scrollIntoViewIfNeeded();
      }
      await expect(coachCard.getByRole("button", { name: "Explain my move" })).toBeVisible();
      const layout = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        boardSquares: [...document.querySelectorAll<HTMLElement>("[data-square]")].map((square) => {
          const bounds = square.getBoundingClientRect();
          return { left: bounds.left, right: bounds.right };
        }),
      }));
      expect(layout.documentWidth, `document overflow at ${viewport.width}px`).toBeLessThanOrEqual(
        layout.viewportWidth,
      );
      expect(layout.bodyWidth, `body overflow at ${viewport.width}px`).toBeLessThanOrEqual(
        layout.viewportWidth,
      );
      expect(
        layout.boardSquares.every((square) => square.left >= 0 && square.right <= layout.viewportWidth),
        `all board squares fit at ${viewport.width}px`,
      ).toBe(true);
    }

    expectNoGenerativeAiRequests(blockedExternal);
  });
});
