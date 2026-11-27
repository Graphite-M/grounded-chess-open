import { afterEach, describe, expect, it, vi } from "vitest";
import { readFirebaseConfigFromHosting } from "../src/hosting-config.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubLocation(protocol: string, hostname: string): void {
  const origin = `${protocol}//${hostname}`;
  vi.stubGlobal("window", {
    location: { protocol, hostname, origin },
    setTimeout,
    clearTimeout,
  });
}

describe("readFirebaseConfigFromHosting", () => {
  it("does not request runtime configuration outside Firebase Hosting", async () => {
    stubLocation("https:", "public-demo.example.org");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(readFirebaseConfigFromHosting()).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads only bounded Firebase client fields from the same Hosting origin", async () => {
    const origin = "https://jury-preview.web.app";
    stubLocation("https:", "jury-preview.web.app");
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          apiKey: "public-firebase-client-key",
          projectId: "jury-project",
          appId: "1:web:app",
          authDomain: "jury-project.firebaseapp.com",
          databaseURL: "https://jury-project-default-rtdb.firebaseio.com",
          storageBucket: "jury-project.firebasestorage.app",
          messagingSenderId: "123456",
          measurementId: "ignored",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);

    await expect(readFirebaseConfigFromHosting()).resolves.toEqual({
      apiKey: "public-firebase-client-key",
      projectId: "jury-project",
      appId: "1:web:app",
      authDomain: "jury-project.firebaseapp.com",
      storageBucket: "jury-project.firebasestorage.app",
      messagingSenderId: "123456",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toEqual(
      new URL("/__/firebase/init.json", origin),
    );
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({
      method: "GET",
      mode: "same-origin",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  });

  it("completes the Hosting response with explicit project and app IDs when omitted", async () => {
    stubLocation("https:", "missing-app-id.web.app");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ apiKey: "client-key", projectId: "jury-project" }), {
          status: 200,
        }),
      ),
    );

    await expect(
      readFirebaseConfigFromHosting({
        projectId: "jury-project",
        appId: "1:web:app",
      }),
    ).resolves.toMatchObject({
      apiKey: "client-key",
      projectId: "jury-project",
      appId: "1:web:app",
    });
  });

  it("rejects Hosting configuration for a different project or app", async () => {
    stubLocation("https:", "wrong-project.web.app");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            apiKey: "client-key",
            projectId: "other-project",
            appId: "1:web:other",
          }),
          { status: 200 },
        ),
      ),
    );

    await expect(
      readFirebaseConfigFromHosting({
        projectId: "jury-project",
        appId: "1:web:app",
      }),
    ).resolves.toBeNull();
  });

  it("rejects oversized runtime configuration", async () => {
    stubLocation("https:", "oversized-preview.web.app");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(" ".repeat(16_385), { status: 200 })),
    );

    await expect(readFirebaseConfigFromHosting()).resolves.toBeNull();
  });

  it("stops waiting when the runtime configuration request times out", async () => {
    stubLocation("https:", "slow-preview.web.app");
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: URL, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
    );

    const request = readFirebaseConfigFromHosting();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(request).resolves.toBeNull();
  });

  it("does not request runtime configuration over HTTP", async () => {
    stubLocation("http:", "insecure-preview.web.app");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(readFirebaseConfigFromHosting()).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
