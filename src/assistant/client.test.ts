import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "./client";

// One client for every case: the transport config is irrelevant to these tests
// (they stub `fetch`), so a same-origin base is fine. The point under test is the
// request shaping and the defensive wire parsing, which are config-independent.
const client = createAssistantClient({ baseUrl: "/api/v1/assistant" });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("confirmProposal", () => {
  it("returns the tool output on a successful confirmation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, output: { created: true } }),
      }),
    );
    const result = await client.confirmProposal("prop_1");
    expect(result).toEqual({ ok: true, output: { created: true } });
  });

  it("returns the server's error message when the proposal can't be run", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({
          success: false,
          error: {
            code: "PROPOSAL_EXPIRED",
            message: "This proposal has expired",
          },
        }),
      }),
    );
    const result = await client.confirmProposal("prop_1");
    expect(result).toEqual({ ok: false, error: "This proposal has expired" });
  });
});

describe("headers a host has to look up first", () => {
  it("are waited for, and a failed look-up is a failed request", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ threads: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const signedIn = createAssistantClient({
      baseUrl: "/api/v1/assistant",
      headers: async () => ({ "X-Session": "s1" }),
    });
    expect(await signedIn.fetchThreads()).toEqual([]);
    expect(fetchMock.mock.calls[0]![1].headers).toEqual({ "X-Session": "s1" });

    const signedOut = createAssistantClient({
      baseUrl: "/api/v1/assistant",
      headers: () => Promise.reject(new Error("Session changed.")),
    });
    expect(await signedOut.fetchThreads()).toBeNull();
    expect(await signedOut.fetchThreadHistory("t1")).toEqual({ status: "error" });
    expect(await signedOut.cancelProposal!("p1")).toEqual({ ok: false });
    expect(await signedOut.confirmProposal("p1")).toEqual({
      ok: false,
      error: "Session changed.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
