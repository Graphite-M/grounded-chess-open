import { describe, expect, it, vi } from "vitest";
import { createLichessServiceFetch } from "./lichessImportService";

describe("Lichess relay fetch adapter", () => {
  it("sends a profile request to the configured endpoint without putting the username in its URL", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return new Response("{}");
    });
    const fetchRelay = createLichessServiceFetch(fetchImpl, "https://relay.example/api/lichess");
    const signal = new AbortController().signal;
    await fetchRelay("https://lichess.org/api/user/Alice", {
      headers: { Accept: "application/json" },
      signal,
    });
    const [target, init] = fetchImpl.mock.calls[0];
    expect(String(target)).toBe("https://relay.example/api/lichess?kind=profile");
    expect(new Headers(init?.headers).get("X-Grounded-Chess-Lichess-User")).toBe("Alice");
    expect(init?.signal).toBe(signal);
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
  });

  it("accepts only the core's fixed games request and preserves its bounded max", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return new Response("");
    });
    const fetchRelay = createLichessServiceFetch(fetchImpl, "https://relay.example/api/lichess");
    await fetchRelay(
      "https://lichess.org/api/games/user/Alice?max=300&pgnInJson=true&opening=true&perfType=bullet,blitz,rapid,classical",
      { headers: { Accept: "application/x-ndjson" } },
    );
    const [target, init] = fetchImpl.mock.calls[0];
    expect(String(target)).toBe("https://relay.example/api/lichess?kind=games");
    expect(new Headers(init?.headers).get("X-Grounded-Chess-Lichess-Max")).toBe("300");
  });

  it("rejects arbitrary origins, paths, encoded handles, and export parameters", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return new Response("");
    });
    const fetchRelay = createLichessServiceFetch(fetchImpl, "https://relay.example/api/lichess");
    const invalid = [
      "https://evil.example/api/user/Alice",
      "https://lichess.org/api/user/Alice%2Fadmin",
      "https://lichess.org/api/users/Alice",
      "https://lichess.org/api/games/user/Alice?max=5000&pgnInJson=true&opening=true&perfType=bullet,blitz,rapid,classical",
      "https://lichess.org/api/games/user/Alice?max=30&url=https://evil.example",
    ];
    for (const url of invalid) await expect(fetchRelay(url, { headers: { Accept: url.includes("/games/") ? "application/x-ndjson" : "application/json" } })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns the injected fetcher unchanged when the optional relay URL is unset", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return new Response("{}");
    });
    expect(createLichessServiceFetch(fetchImpl, "")).toBe(fetchImpl);
  });
});
