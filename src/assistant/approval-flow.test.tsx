// @vitest-environment jsdom
/**
 * From the server's stream to the approved action: the dock over the real
 * client, with only the network scripted. The card says what the server wrote,
 * a deletion takes two answers, and what the action returned reaches the person
 * and the page.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantDock, type AssistantDockProps } from "./AssistantDock";
import { createAssistantClient } from "./client";
import { AssistantClientProvider } from "./client-context";
import { AssistantLauncherProvider } from "./launcher";

const live = createAssistantClient({ baseUrl: "/api/v1/assistant" });

/** Answer the chat with one proposal and every approval with `result`. */
function serve(proposal: Record<string, unknown>, result: Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/tools/execute")) return result.clone();
      if (!url.endsWith("/chat")) return new Response("{}", { status: 503 });
      const event = (name: string, data: unknown) =>
        `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
      return new Response(
        event("thread", { threadId: "t1", turnId: "r1" }) +
          event("tool_proposal", { proposalId: "p1", callId: "c1", ...proposal }) +
          event("done", { turnId: "r1", status: "completed", proposed: true }),
      );
    }),
  );
}

const approvals = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/tools/execute"));

function ask(props: Partial<AssistantDockProps> = {}) {
  render(
    <AssistantClientProvider client={live}>
      <AssistantLauncherProvider>
        <AssistantDock userId="u1" toggleLabel="Ask" {...props} />
      </AssistantLauncherProvider>
    </AssistantClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask the assistant" }));
  const box = screen.getByLabelText("Message input");
  fireEvent.change(box, { target: { value: "Do it" } });
  fireEvent.keyDown(box, { key: "Enter" });
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("approving what the assistant proposes", () => {
  it("shows what changes, asks twice before a deletion, and tells the page", async () => {
    serve(
      {
        name: "delete_sandboxes",
        args: { ids: ["sbx_1"] },
        display: {
          title: "Delete checkout-api",
          confirmLabel: "Delete",
          destructive: true,
          rows: [{ label: "Limit", before: "$5", value: "none" }],
          done: "Deleted checkout-api.",
        },
      },
      Response.json({ success: true, output: { ok: true } }),
    );
    const settled: string[] = [];
    ask({ onActionSettled: (name) => settled.push(name) });

    const first = await screen.findByRole("button", { name: "Delete" });
    expect(screen.getByText("Delete checkout-api")).toBeTruthy();
    expect(screen.getByText("Limit").nextSibling?.textContent).toBe(
      "from $5 →  to none",
    );

    // Enter held down presses a button over and over; only the first counts.
    expect(fireEvent.keyDown(first, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(first, { key: "Enter", repeat: true })).toBe(false);

    fireEvent.click(first, { detail: 1 });
    expect(screen.getByRole("alert").textContent).toBe("This can't be undone.");
    const second = screen.getByRole("button", { name: "Yes, delete" });
    // A double-click answers once.
    fireEvent.click(second, { detail: 2 });
    expect(approvals()).toHaveLength(0);

    fireEvent.click(second, { detail: 1 });
    expect(await screen.findByText("Deleted checkout-api.")).toBeTruthy();
    expect(approvals()).toHaveLength(1);
    expect(settled).toEqual(["delete_sandboxes"]);
  });

  it("shows the whole request, and still asks twice, when the server's card can't be read", async () => {
    serve(
      {
        name: "delete_sandboxes",
        args: { ids: ["sbx_1", "sbx_2"] },
        display: {
          title: "Delete checkout-api",
          confirmLabel: "Delete",
          rows: [{ label: "checkout-api", value: "deleted" }, { label: "ci" }],
        },
      },
      Response.json({ success: true, output: { ok: true } }),
    );
    ask();
    const first = await screen.findByRole("button", { name: "Confirm" });
    expect(screen.queryByText("Delete checkout-api")).toBeNull();
    expect(screen.getByText('["sbx_1","sbx_2"]')).toBeTruthy();
    fireEvent.click(first, { detail: 1 });
    expect(approvals()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Yes, confirm" }));
    await waitFor(() => expect(approvals()).toHaveLength(1));
  });

  it("tells the page about an action that failed part way", async () => {
    serve(
      {
        name: "update_sandbox",
        args: {},
        display: { title: "Change checkout-api", confirmLabel: "Approve" },
      },
      Response.json({
        success: true,
        output: { ok: false, message: "The limit was saved. The network was not." },
      }),
    );
    const settled: string[] = [];
    ask({ onActionSettled: (name) => settled.push(name) });
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("The limit was saved. The network was not."),
    ).toBeTruthy();
    expect(settled).toEqual(["update_sandbox"]);
  });

  it("hands over a new key once, in a host that wires no card", async () => {
    serve(
      { name: "create_api_key", args: { name: "ci" } },
      Response.json({
        success: true,
        output: { name: "ci", prefix: "sk-tan-test", key: "sk-tan-test-only" },
      }),
    );
    ask();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
    const key = (await screen.findByLabelText("New API key")) as HTMLInputElement;
    expect(key.type).toBe("password");
    expect(key.value).toBe("sk-tan-test-only");
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    await waitFor(() => expect(key.type).toBe("text"));
  });
});
