import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Auth, User } from "firebase/auth";
import type { Firestore } from "firebase/firestore";

const authMocks = vi.hoisted(() => ({
  signInAnonymously: vi.fn(),
}));

vi.mock("firebase/auth", async (importOriginal) => {
  const original = await importOriginal<typeof import("firebase/auth")>();
  return {
    ...original,
    signInAnonymously: authMocks.signInAnonymously,
    // Like the real SDK: report "nobody signed in yet" asynchronously.
    onAuthStateChanged: (auth: Auth, next: (user: User | null) => void) => {
      queueMicrotask(() => next(null));
      return () => undefined;
    },
  };
});

import { describeAuthError, GroundedSyncStore, setLogSink } from "../src/index.js";

const fakeAuth = { currentUser: null } as unknown as Auth;
const fakeDb = {} as Firestore;

function anonymousUser(uid: string): User {
  return {
    uid,
    isAnonymous: true,
    displayName: null,
    email: null,
    photoURL: null,
  } as User;
}

beforeEach(() => {
  setLogSink(() => undefined);
  authMocks.signInAnonymously.mockReset();
});

afterEach(() => {
  setLogSink(null);
});

describe("Anonymous sign-in for Firestore sync", () => {
  it("returns the reason when sign-in fails and syncs once a retry succeeds", async () => {
    authMocks.signInAnonymously.mockRejectedValueOnce(
      Object.assign(new Error("Firebase: Error (auth/admin-restricted-operation)."), {
        code: "auth/admin-restricted-operation",
      }),
    );
    authMocks.signInAnonymously.mockResolvedValueOnce({ user: anonymousUser("anon-1") });

    const store = new GroundedSyncStore({ db: fakeDb, auth: fakeAuth, platform: "web" });

    const failed = await store.init();
    expect(failed).toEqual({
      uid: "local-demo-user",
      mode: "local_storage",
      user: null,
      error:
        "Anonymous sign-in is turned off in Firebase Authentication (auth/admin-restricted-operation).",
    });

    const retried = await store.init();
    expect(retried.mode).toBe("firestore");
    expect(retried.uid).toBe("anon-1");
    expect(retried.user?.isAnonymous).toBe(true);
    expect(retried.error).toBeNull();
    expect(authMocks.signInAnonymously).toHaveBeenCalledTimes(2);
  });

  it("reports no error when Firebase is not configured", async () => {
    const store = new GroundedSyncStore({ db: null, auth: null, platform: "web" });
    expect(await store.init()).toMatchObject({ mode: "local_storage", error: null });
    expect(authMocks.signInAnonymously).not.toHaveBeenCalled();
  });

  it("explains common Auth failures in plain English", () => {
    expect(describeAuthError({ code: "auth/network-request-failed" })).toBe(
      "Could not reach Firebase Authentication (auth/network-request-failed).",
    );
    expect(describeAuthError({ code: "auth/operation-not-allowed" })).toContain(
      "Anonymous sign-in is turned off",
    );
    expect(describeAuthError(new Error("boom"))).toBe("Sign-in failed (boom).");
  });
});
