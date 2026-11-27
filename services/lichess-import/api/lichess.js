const UPSTREAM_ORIGIN = "https://lichess.org";
const APP_USER_AGENT = "Grounded Chess (https://grounded-chess-hybrid.web.app/)";
const MAX_GAMES = 1000;
const PROFILE_BODY_LIMIT = 64 * 1024;
const GAMES_BODY_LIMIT = 20 * 1024 * 1024;
const PROFILE_TIMEOUT_MS = 15_000;
const GAMES_TIMEOUT_MS = 55_000;
const USERNAME_PATTERN = /^[A-Za-z0-9_-]{2,30}$/;
const PERF_TYPES = "bullet,blitz,rapid,classical";

const ALLOWED_ORIGINS = new Set([
  "https://grounded-chess-hybrid.web.app",
  "https://grounded-chess-hybrid.firebaseapp.com",
  "http://localhost:4173",
  "http://localhost:5173",
  "http://127.0.0.1:4173",
  "http://127.0.0.1:5173",
]);

function isAllowedOrigin(origin) {
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    return (
      parsed.protocol === "http:" &&
      parsed.origin === origin &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      /^\d{1,5}$/.test(parsed.port)
    );
  } catch {
    return false;
  }
}

function headerValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function statusOfUpstream(response) {
  const status = Number(response?.status);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

function validRetryAfter(value) {
  if (typeof value !== "string" || value.length > 120) return undefined;
  const trimmed = value.trim();
  if (/^\d{1,5}$/.test(trimmed)) return trimmed;
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? trimmed : undefined;
}

function projectProfile(payload, requestedUsername) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const profile = {};
  for (const key of ["id", "username", "title"]) {
    const value = payload[key];
    if (typeof value === "string" && value.length <= 64) profile[key] = value;
  }
  if (!profile.username) profile.username = requestedUsername;

  const perfs = payload.perfs;
  if (perfs && typeof perfs === "object" && !Array.isArray(perfs)) {
    const safePerfs = {};
    for (const key of ["bullet", "blitz", "rapid", "classical"]) {
      const perf = perfs[key];
      if (!perf || typeof perf !== "object" || Array.isArray(perf)) continue;
      const safePerf = {};
      if (Number.isFinite(perf.rating)) safePerf.rating = perf.rating;
      if (Number.isFinite(perf.games)) safePerf.games = perf.games;
      if (Number.isFinite(perf.rd)) safePerf.rd = perf.rd;
      safePerfs[key] = safePerf;
    }
    profile.perfs = safePerfs;
  }
  return profile;
}

async function readBodyWithinLimit(response, limit) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        const error = new Error("Upstream response exceeded its size limit.");
        error.code = "BODY_TOO_LARGE";
        throw error;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function jsonProfile(bytes, requestedUsername) {
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  return projectProfile(parsed, requestedUsername);
}

function projectGame(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const game = {};
  if (typeof value.id === "string" && value.id.length <= 128) game.id = value.id;
  if (typeof value.variant === "string" && value.variant.length <= 32) game.variant = value.variant;
  if (typeof value.status === "string" && value.status.length <= 32) game.status = value.status;
  if (value.winner === "white" || value.winner === "black") game.winner = value.winner;
  if (Number.isFinite(value.createdAt)) game.createdAt = value.createdAt;

  if (value.players && typeof value.players === "object") {
    const players = {};
    for (const color of ["white", "black"]) {
      const source = value.players[color];
      if (!source || typeof source !== "object") continue;
      const player = {};
      if (Number.isFinite(source.rating)) player.rating = source.rating;
      if (Number.isFinite(source.aiLevel)) player.aiLevel = source.aiLevel;
      if (source.user && typeof source.user === "object") {
        const user = {};
        for (const key of ["id", "name", "title"]) {
          const text = source.user[key];
          if (typeof text === "string" && text.length <= 64) user[key] = text;
        }
        if (Object.keys(user).length > 0) player.user = user;
      }
      players[color] = player;
    }
    game.players = players;
  }

  if (value.opening && typeof value.opening === "object") {
    const opening = {};
    if (typeof value.opening.eco === "string" && value.opening.eco.length <= 8) opening.eco = value.opening.eco;
    if (typeof value.opening.name === "string" && value.opening.name.length <= 256) opening.name = value.opening.name;
    if (Number.isFinite(value.opening.ply)) opening.ply = value.opening.ply;
    if (Object.keys(opening).length > 0) game.opening = opening;
  }

  if (typeof value.moves === "string" && value.moves.trim()) game.moves = value.moves;
  else if (typeof value.pgn === "string") game.pgn = value.pgn;
  else return null;
  return game;
}

function compactGamesNdjson(bytes) {
  const text = bytes.toString("utf8");
  const lines = text.split("\n");
  const compacted = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const game = projectGame(JSON.parse(line));
      if (game) compacted.push(JSON.stringify(game));
    } catch {
      // Bad upstream rows are skipped; the client also tolerates incomplete exports.
    }
  }
  return Buffer.from(compacted.length ? `${compacted.join("\n")}\n` : "", "utf8");
}

function endStreamedBody(res, body) {
  const chunkSize = 64 * 1024;
  for (let offset = 0; offset < body.byteLength; offset += chunkSize) {
    res.write(body.subarray(offset, Math.min(offset + chunkSize, body.byteLength)));
  }
  return res.end();
}

/** Creates the Vercel-compatible handler; dependencies can be injected by unit tests. */
export function createHandler({ fetchImpl = globalThis.fetch } = {}) {
  return async function lichessImportHandler(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "private, no-store, max-age=0");

    const origin = headerValue(req.headers?.origin);
    if (origin !== undefined) {
      if (!isAllowedOrigin(origin)) {
        return sendJson(res, 403, { error: "Origin is not allowed." });
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Accept, X-Grounded-Chess-Lichess-User, X-Grounded-Chess-Lichess-Max",
    );
    res.setHeader("Access-Control-Expose-Headers", "Retry-After");
    res.setHeader("Access-Control-Max-Age", "600");

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      return res.end();
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET, OPTIONS");
      return sendJson(res, 405, { error: "Only GET is supported." });
    }

    let requestUrl;
    try {
      requestUrl = new URL(req.url ?? "/api/lichess", "https://service.invalid");
    } catch {
      return sendJson(res, 400, { error: "Invalid request." });
    }
    const kind = requestUrl.searchParams.get("kind");
    if ((kind !== "profile" && kind !== "games") || [...requestUrl.searchParams.keys()].some((key) => key !== "kind")) {
      return sendJson(res, 400, { error: "Choose a supported Lichess import." });
    }

    const username = headerValue(req.headers?.["x-grounded-chess-lichess-user"]);
    if (typeof username !== "string" || !USERNAME_PATTERN.test(username)) {
      return sendJson(res, 400, { error: "Invalid Lichess username." });
    }

    let maxGames;
    if (kind === "games") {
      const rawMax = headerValue(req.headers?.["x-grounded-chess-lichess-max"]);
      if (typeof rawMax !== "string" || !/^\d{1,4}$/.test(rawMax)) {
        return sendJson(res, 400, { error: "Invalid game limit." });
      }
      maxGames = Number(rawMax);
      if (!Number.isInteger(maxGames) || maxGames < 1 || maxGames > MAX_GAMES) {
        return sendJson(res, 400, { error: "Invalid game limit." });
      }
    } else if (headerValue(req.headers?.["x-grounded-chess-lichess-max"]) !== undefined) {
      return sendJson(res, 400, { error: "A game limit is only valid for a games import." });
    }

    const upstreamUrl = kind === "profile"
      ? `${UPSTREAM_ORIGIN}/api/user/${encodeURIComponent(username)}`
      : `${UPSTREAM_ORIGIN}/api/games/user/${encodeURIComponent(username)}?max=${maxGames}&pgnInJson=true&opening=true&perfType=${PERF_TYPES}`;
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error("Lichess request timed out.")),
      kind === "profile" ? PROFILE_TIMEOUT_MS : GAMES_TIMEOUT_MS,
    );

    let upstream;
    try {
      upstream = await fetchImpl(upstreamUrl, {
        method: "GET",
        headers: {
          Accept: kind === "profile" ? "application/json" : "application/x-ndjson",
          "User-Agent": APP_USER_AGENT,
        },
        redirect: "error",
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeout);
      return sendJson(res, controller.signal.aborted ? 504 : 502, {
        error: controller.signal.aborted ? "Lichess request timed out." : "Could not reach Lichess.",
      });
    }

    const status = statusOfUpstream(upstream);
    if (status === 429) {
      clearTimeout(timeout);
      const retryAfter = validRetryAfter(upstream.headers?.get?.("retry-after"));
      if (retryAfter) res.setHeader("Retry-After", retryAfter);
      return sendJson(res, 429, { error: "Lichess is limiting requests right now." });
    }
    if (status === 404) {
      clearTimeout(timeout);
      return sendJson(res, 404, { error: "Lichess player was not found." });
    }
    if (!upstream.ok) {
      clearTimeout(timeout);
      return sendJson(res, status, { error: "Lichess request failed." });
    }

    try {
      const body = await readBodyWithinLimit(
        upstream,
        kind === "profile" ? PROFILE_BODY_LIMIT : GAMES_BODY_LIMIT,
      );
      if (kind === "profile") {
        const profile = jsonProfile(body, username);
        if (!profile) return sendJson(res, 502, { error: "Lichess returned an invalid profile." });
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify(profile));
      }

      const compacted = compactGamesNdjson(body);
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      return endStreamedBody(res, compacted);
    } catch (error) {
      if (controller.signal.aborted) {
        return sendJson(res, 504, { error: "Lichess request timed out." });
      }
      if (error?.code === "BODY_TOO_LARGE") {
        return sendJson(res, 502, { error: "Lichess response exceeded the size limit." });
      }
      return sendJson(res, 502, { error: "Could not read the Lichess response." });
    } finally {
      clearTimeout(timeout);
    }
  };
}

export default createHandler();
