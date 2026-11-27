import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";

/**
 * The Chrome extension at runtime, in the installed Google Chrome.
 *
 * Google Chrome ignores `--load-extension` since Chrome 137, so the built
 * extension (`apps/extension/dist`) is loaded unpacked through the DevTools
 * protocol (`Extensions.loadUnpacked`, which Chrome allows over Playwright's
 * debugging pipe with `--enable-unsafe-extension-debugging`). Then:
 * 1. the real Chess.com analysis board (privacy banner: "Reject All"), with
 *    three moves played on it, is connected the way the popup's Connect
 *    button does it: the panel shows Stockfish's best move from the
 *    extension's offscreen document, and the AI plan;
 * 2. the popup and the options page render (no App Check debug token is
 *    entered: none belongs in a test);
 * 3. a live game against a person, while it is in progress: a
 *    `/game/live/<id>` URL is answered with a local page holding a board in
 *    the middle of a game (logging in to play a real person is not done in a
 *    test), and the panel shows only the fair-play message, with no move.
 */

const EXTENSION_DIR = new URL("../../extension/dist/", import.meta.url).pathname;
const FAIR_PLAY_MESSAGE = "Off during games against people. Review opens after the game.";
const LIVE_GAME_URL = "https://www.chess.com/game/live/100000000001";

/** Chess.com's board squares are "square-<file><rank>" with files 1–8 (a–h). */
function squareCenter(box: { x: number; y: number; width: number; height: number }, square: string) {
  const file = square.charCodeAt(0) - 96;
  const rank = Number(square[1]);
  const size = box.width / 8;
  return { x: box.x + (file - 0.5) * size, y: box.y + (8 - rank + 0.5) * size };
}

async function playMove(page: Page, from: string, to: string): Promise<void> {
  const board = page.locator("wc-chess-board").first();
  const moved = page.locator(`wc-chess-board .piece.square-${to.charCodeAt(0) - 96}${to[1]}`);
  // Click the piece, then its target square, as a player can on Chess.com. A
  // click that lands while the board is still animating is ignored, so retry.
  for (let attempt = 0; attempt < 3 && (await moved.count()) === 0; attempt++) {
    const box = await board.boundingBox();
    if (!box) throw new Error("No Chess.com board on the page.");
    const a = squareCenter(box, from);
    const b = squareCenter(box, to);
    await page.mouse.click(a.x, a.y);
    await page.waitForTimeout(300);
    await page.mouse.click(b.x, b.y);
    await moved.waitFor({ state: "attached", timeout: 3_000 }).catch(() => undefined);
  }
  await expect(moved).toHaveCount(1);
  await page.waitForTimeout(600);
}

/** A board in the middle of a live game (after 1.e4 e5 2.Nf3), as Chess.com marks it up. */
function liveGameFixture(): string {
  const pieces: Array<[string, string]> = [
    ["wr", "11"], ["wn", "21"], ["wb", "31"], ["wq", "41"], ["wk", "51"], ["wb", "61"], ["wr", "81"],
    ["wp", "12"], ["wp", "22"], ["wp", "32"], ["wp", "42"], ["wp", "62"], ["wp", "72"], ["wp", "82"],
    ["wp", "54"], ["wn", "63"],
    ["br", "18"], ["bn", "28"], ["bb", "38"], ["bq", "48"], ["bk", "58"], ["bb", "68"], ["bn", "78"], ["br", "88"],
    ["bp", "17"], ["bp", "27"], ["bp", "37"], ["bp", "47"], ["bp", "67"], ["bp", "77"], ["bp", "87"],
    ["bp", "55"],
  ];
  const pieceDivs = pieces
    .map(([kind, sq]) => `<div class="piece ${kind} square-${sq}" style="left:${(Number(sq[0]) - 1) * 12.5}%;top:${(8 - Number(sq[1])) * 12.5}%"></div>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Live game (test page)</title>
<style>body{margin:0;font:14px system-ui;background:#302e2b;color:#fff}
#board-layout-chessboard{position:absolute;left:24px;top:24px}
wc-chess-board{display:block;position:relative;width:560px;height:560px;background:repeating-conic-gradient(#769656 0 25%,#eeeed2 0 50%) 0 0/140px 140px}
.piece{position:absolute;width:12.5%;height:12.5%;display:flex;align-items:center;justify-content:center}
.piece::after{content:"";width:60%;height:60%;border-radius:50%}
.piece.wp::after,.piece.wr::after,.piece.wn::after,.piece.wb::after,.piece.wq::after,.piece.wk::after{background:#fff;border:2px solid #222}
.piece.bp::after,.piece.br::after,.piece.bn::after,.piece.bb::after,.piece.bq::after,.piece.bk::after{background:#222;border:2px solid #ddd}
.note{position:absolute;left:24px;top:600px;color:#ccc}</style></head>
<body><div id="board-layout-main"><div id="board-layout-chessboard"><wc-chess-board id="board-single" class="board">${pieceDivs}</wc-chess-board></div></div>
<wc-move-list><div class="node white-move">e4</div><div class="node black-move">e5</div><div class="node white-move selected">Nf3</div></wc-move-list>
<div class="clock-component clock-white">4:52</div><div class="clock-component clock-black">4:49</div>
<p class="note">Test page served at a Chess.com live-game URL: a game against a person, in progress.</p></body></html>`;
}

async function loadExtension(context: BrowserContext): Promise<string> {
  const browser = context.browser();
  if (!browser) throw new Error("No browser handle for the persistent context.");
  const session = await browser.newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: EXTENSION_DIR });
  await session.detach();
  return id;
}

async function extensionWorker(context: BrowserContext, id: string): Promise<Worker> {
  const prefix = `chrome-extension://${id}/`;
  const existing = context.serviceWorkers().find((w) => w.url().startsWith(prefix));
  return existing ?? context.waitForEvent("serviceworker", (w) => w.url().startsWith(prefix));
}

/** The two extension APIs the test calls from an extension page. */
interface ExtensionPageApi {
  tabs: { query(filter: { url: string }): Promise<Array<{ id?: number }>> };
  runtime: { sendMessage(message: object): Promise<{ attachOk?: boolean; error?: string }> };
}

/** Sends the message the popup's Connect button sends, for the given Chess.com tab. */
async function connectTab(extensionPage: Page, tabUrlPattern: string): Promise<void> {
  const result = await extensionPage.evaluate(async (pattern) => {
    const api = (globalThis as unknown as { chrome: ExtensionPageApi }).chrome;
    const [tab] = await api.tabs.query({ url: pattern });
    if (tab?.id === undefined) return { ok: false, error: "No Chess.com tab." };
    const res = await api.runtime.sendMessage({ type: "POPUP_CONNECT_TAB", tabId: tab.id });
    return { ok: res.attachOk !== false, error: res.error ?? null };
  }, tabUrlPattern);
  expect(result, result.error ?? "").toMatchObject({ ok: true });
}

test("the extension runs on Chess.com: engine and coach on the analysis board, nothing during a live game", async () => {
  const context = await chromium.launchPersistentContext("", {
    channel: "chrome",
    headless: true,
    viewport: { width: 1440, height: 900 },
    args: ["--enable-unsafe-extension-debugging"],
    ignoreDefaultArgs: ["--disable-extensions"],
  });
  try {
    const id = await loadExtension(context);
    await extensionWorker(context, id);

    // 1. The real analysis board.
    const board = context.pages()[0] ?? (await context.newPage());
    await board.goto("https://www.chess.com/analysis", { waitUntil: "domcontentloaded" });
    // First Chess.com's own welcome dialog (it covers the page), then the privacy banner: Reject All.
    const shows = (locator: ReturnType<Page["locator"]>, timeout: number) =>
      locator.waitFor({ state: "visible", timeout }).then(
        () => true,
        () => false,
      );
    const intro = board.locator("#first-time-modal").getByRole("button", { name: "Ok" });
    if (await shows(intro, 15_000)) await intro.click();
    const reject = board.locator("#onetrust-reject-all-handler");
    if (await shows(reject, 10_000)) await reject.click();
    await expect(board.locator("#onetrust-banner-sdk")).toBeHidden();
    await expect(board.locator("wc-chess-board")).toHaveCount(1);
    await playMove(board, "e2", "e4");
    await playMove(board, "e7", "e5");
    await playMove(board, "g1", "f3");

    const options = await context.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    await connectTab(options, "https://www.chess.com/analysis*");

    const panel = board.locator("section[data-grounded-chess-overlay]");
    await expect(panel.locator(".decision-move")).toHaveText(/^(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?)$/, {
      timeout: 60_000,
    });
    await panel.locator(".plan-toggle").click();
    // The coach answers from the cloud, a saved answer or the offline coach; each is labelled.
    await expect(panel.locator("#gc-ai-plan-drawer")).toContainText(/\S/, { timeout: 60_000 });
    await expect(panel).not.toContainText("Preparing move explanation…", { timeout: 60_000 });
    // 2. The popup and the options page render.
    await options.reload();
    await expect(options.locator("body")).toContainText(/debug token/i);
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 640 });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.locator("#app")).toContainText(/Stockfish|Engine/i);

    // 3. A live game against a person, in progress: nothing is computed or shown.
    await context.route(LIVE_GAME_URL, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: liveGameFixture() }),
    );
    await board.goto(LIVE_GAME_URL, { waitUntil: "domcontentloaded" });
    await expect(board.locator("wc-chess-board .piece")).toHaveCount(32);
    await connectTab(popup, `${LIVE_GAME_URL}*`);
    await expect(panel).toContainText(FAIR_PLAY_MESSAGE);
    await expect(panel.locator(".decision-move")).toHaveCount(0);
    await expect(panel).not.toContainText("AI Plan");
    // Still nothing after the engine would have had time to answer.
    await board.waitForTimeout(4_000);
    await expect(panel.locator(".decision-move")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
