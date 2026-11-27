import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../api/lichess.js";

function responseRecorder() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    chunks: [],
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    write(chunk) { this.chunks.push(Buffer.from(chunk)); return true; },
    end(body) {
      if (body !== undefined) this.chunks.push(Buffer.from(body));
      this.body = Buffer.concat(this.chunks);
    },
  };
}

function request({ method = "GET", url = "/api/lichess?kind=profile", headers = {} } = {}) {
  const res = responseRecorder();
  return { req: { method, url, headers }, res };
}

test("profile request uses a fixed Lichess URL and identifying user agent", async () => {
  let called;
  const handler = createHandler({
    fetchImpl: async (url, options) => {
      called = { url, options };
      return new Response(JSON.stringify({
        id: "alice", username: "Alice", title: "WFM", bio: "must not escape",
        perfs: { blitz: { rating: 1800, games: 24, rd: 60 }, chess960: { rating: 9 } },
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const { req, res } = request({
    headers: { origin: "https://grounded-chess-hybrid.web.app", "x-grounded-chess-lichess-user": "Alice" },
  });
  await handler(req, res);
  assert.equal(called.url, "https://lichess.org/api/user/Alice");
  assert.equal(called.options.headers["User-Agent"], "Grounded Chess (https://grounded-chess-hybrid.web.app/)");
  assert.equal(called.options.redirect, "error");
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["access-control-allow-origin"], "https://grounded-chess-hybrid.web.app");
  const payload = JSON.parse(res.body);
  assert.equal(payload.username, "Alice");
  assert.equal(payload.perfs.blitz.rating, 1800);
  assert.equal(payload.bio, undefined);
  assert.equal(payload.perfs.chess960, undefined);
  assert.equal(res.headers["cache-control"], "private, no-store, max-age=0");
});

test("games request bounds count, sends fixed export options, and returns NDJSON", async () => {
  let called;
  const handler = createHandler({
    fetchImpl: async (url, options) => {
      called = { url, options };
      return new Response('{"id":"game-1","variant":"standard","moves":"e4"}\n', { status: 200 });
    },
  });
  const { req, res } = request({
    url: "/api/lichess?kind=games",
    headers: {
      "x-grounded-chess-lichess-user": "Alice_2",
      "x-grounded-chess-lichess-max": "1000",
    },
  });
  await handler(req, res);
  assert.equal(called.url, "https://lichess.org/api/games/user/Alice_2?max=1000&pgnInJson=true&opening=true&perfType=bullet,blitz,rapid,classical");
  assert.equal(called.options.headers.Accept, "application/x-ndjson");
  assert.equal(res.headers["content-type"], "application/x-ndjson; charset=utf-8");
  assert.equal(res.body.toString("utf8"), '{"id":"game-1","variant":"standard","moves":"e4"}\n');
  assert.equal(res.chunks.length, 1);
});

test("keeps PGN when the export has an empty moves field", async () => {
  const pgn = "1. e4 e5 *";
  const handler = createHandler({
    fetchImpl: async () => new Response(JSON.stringify({ variant: "standard", moves: " ", pgn })),
  });
  const { req, res } = request({
    url: "/api/lichess?kind=games",
    headers: { "x-grounded-chess-lichess-user": "Alice", "x-grounded-chess-lichess-max": "1" },
  });
  await handler(req, res);
  assert.deepEqual(JSON.parse(res.body.toString("utf8")), { variant: "standard", pgn });
});

test("rejects invalid origin, username, methods, limits, and unknown query keys before fetch", async () => {
  let calls = 0;
  const handler = createHandler({ fetchImpl: async () => { calls++; throw new Error("unexpected"); } });
  const cases = [
    request({ headers: { origin: "https://evil.example", "x-grounded-chess-lichess-user": "Alice" } }),
    request({ headers: { "x-grounded-chess-lichess-user": "../other" } }),
    request({ method: "POST", headers: { "x-grounded-chess-lichess-user": "Alice" } }),
    request({ url: "/api/lichess?kind=games", headers: { "x-grounded-chess-lichess-user": "Alice", "x-grounded-chess-lichess-max": "1001" } }),
    request({ url: "/api/lichess?kind=profile&url=https://evil.example", headers: { "x-grounded-chess-lichess-user": "Alice" } }),
  ];
  const expected = [403, 400, 405, 400, 400];
  for (let i = 0; i < cases.length; i++) {
    await handler(cases[i].req, cases[i].res);
    assert.equal(cases[i].res.statusCode, expected[i]);
  }
  assert.equal(calls, 0);
});

test("propagates 429 and Retry-After without retrying", async () => {
  let calls = 0;
  const handler = createHandler({
    fetchImpl: async () => {
      calls++;
      return new Response("slow down", { status: 429, headers: { "retry-after": "60" } });
    },
  });
  const { req, res } = request({ headers: { "x-grounded-chess-lichess-user": "Alice" } });
  await handler(req, res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers["retry-after"], "60");
  assert.equal(calls, 1);
});

test("streams a compact games response larger than Vercel's buffered response limit", async () => {
  const moves = "e4 ".repeat(1_700_000);
  const handler = createHandler({
    fetchImpl: async () => new Response(`${JSON.stringify({
      id: "long-game",
      variant: "standard",
      status: "mate",
      createdAt: 1,
      players: { white: { rating: 1800 }, black: { rating: 1700 } },
      moves,
      pgn: "redundant pgn is omitted",
      unrelated: "unneeded upstream metadata is omitted",
    })}\n`, { status: 200 }),
  });
  const { req, res } = request({
    url: "/api/lichess?kind=games",
    headers: { "x-grounded-chess-lichess-user": "Alice", "x-grounded-chess-lichess-max": "1000" },
  });
  await handler(req, res);
  assert.ok(res.body.byteLength > 4.5 * 1024 * 1024);
  assert.ok(res.chunks.length > 1);
  const row = JSON.parse(res.body.toString("utf8"));
  assert.equal(row.pgn, undefined);
  assert.equal(row.unrelated, undefined);
  assert.equal(row.moves, moves);
});

test("handles CORS preflight without contacting Lichess", async () => {
  let calls = 0;
  const handler = createHandler({ fetchImpl: async () => { calls++; } });
  const { req, res } = request({ method: "OPTIONS", headers: { origin: "http://localhost:5300" } });
  await handler(req, res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers["access-control-allow-origin"], "http://localhost:5300");
  assert.equal(calls, 0);
});
