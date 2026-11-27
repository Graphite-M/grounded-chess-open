import {
  fetchLichessOpponentGames,
  type FetchOpponentGamesOptions,
  type ImportedOpponentResult,
} from "@grounded-chess/chess-core";

const DEFAULT_SERVICE_URL = "";
const USERNAME_PATTERN = /^[A-Za-z0-9_-]{2,30}$/;

function configuredServiceUrl(): string {
  const configured = import.meta.env.VITE_LICHESS_IMPORT_URL?.trim();
  return configured || DEFAULT_SERVICE_URL;
}

function parseLichessRequest(input: RequestInfo | URL): {
  kind: "profile" | "games";
  username: string;
  maxGames?: number;
} {
  const source = input instanceof Request ? input.url : String(input);
  const url = new URL(source);
  if (url.origin !== "https://lichess.org") {
    throw new TypeError("The Lichess relay accepts only Lichess API requests.");
  }

  const profile = url.pathname.match(/^\/api\/user\/([^/]+)$/);
  const games = url.pathname.match(/^\/api\/games\/user\/([^/]+)$/);
  const match = profile ?? games;
  if (!match) throw new TypeError("Unsupported Lichess API path.");

  let username: string;
  try {
    username = decodeURIComponent(match[1]);
  } catch {
    throw new TypeError("Invalid Lichess username.");
  }
  if (!USERNAME_PATTERN.test(username) || encodeURIComponent(username) !== match[1]) {
    throw new TypeError("Invalid Lichess username.");
  }

  if (profile) {
    if (url.search) throw new TypeError("Unexpected Lichess profile parameters.");
    return { kind: "profile", username };
  }

  const allowedParams = new Map([
    ["max", url.searchParams.get("max")],
    ["pgnInJson", url.searchParams.get("pgnInJson")],
    ["opening", url.searchParams.get("opening")],
    ["perfType", url.searchParams.get("perfType")],
  ]);
  if (
    [...url.searchParams.keys()].length !== allowedParams.size ||
    [...allowedParams].some(([key, value]) => value === null || url.searchParams.getAll(key).length !== 1) ||
    allowedParams.get("pgnInJson") !== "true" ||
    allowedParams.get("opening") !== "true" ||
    allowedParams.get("perfType") !== "bullet,blitz,rapid,classical"
  ) {
    throw new TypeError("Unexpected Lichess games parameters.");
  }
  const rawMax = allowedParams.get("max");
  if (!rawMax || !/^\d{1,4}$/.test(rawMax)) throw new TypeError("Invalid game limit.");
  const maxGames = Number(rawMax);
  if (!Number.isInteger(maxGames) || maxGames < 1 || maxGames > 1000) {
    throw new TypeError("Invalid game limit.");
  }
  return { kind: "games", username, maxGames };
}

function serviceEndpoint(baseUrl: string): URL {
  const endpoint = new URL(baseUrl);
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new TypeError("VITE_LICHESS_IMPORT_URL must be an HTTPS endpoint URL.");
  }
  return endpoint;
}

/** Restricts a core Lichess request to one fixed relay endpoint and a validated handle. */
export function createLichessServiceFetch(
  fetchImpl: typeof fetch = globalThis.fetch,
  serviceUrl = configuredServiceUrl(),
): typeof fetch {
  const endpoint = serviceUrl ? serviceEndpoint(serviceUrl) : undefined;
  if (!endpoint) return fetchImpl;

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = parseLichessRequest(input);
    const accept = new Headers(init?.headers).get("Accept") ?? "";
    const expectedAccept = request.kind === "profile" ? "application/json" : "application/x-ndjson";
    if (accept !== expectedAccept) throw new TypeError("Unexpected Lichess response format.");

    const headers = new Headers({
      Accept: expectedAccept,
      "X-Grounded-Chess-Lichess-User": request.username,
    });
    if (request.maxGames !== undefined) {
      headers.set("X-Grounded-Chess-Lichess-Max", String(request.maxGames));
    }
    const target = new URL(endpoint.href);
    target.searchParams.set("kind", request.kind);
    return fetchImpl(target, {
      method: "GET",
      headers,
      signal: init?.signal,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
  };
}

/** Uses the configured relay when present and preserves direct imports otherwise. */
export function fetchLichessOpponentGamesViaService(
  username: string,
  options: FetchOpponentGamesOptions = {},
): Promise<ImportedOpponentResult> {
  const fetchFn = createLichessServiceFetch();
  const maxGames = options.maxGames === undefined
    ? undefined
    : Math.max(1, Math.min(1000, Math.floor(options.maxGames)));
  return fetchLichessOpponentGames(username, { ...options, maxGames, fetchFn });
}
